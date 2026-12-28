import type { Node } from 'libpg-query'
import type { CatalogSnapshot, FunctionInfo } from '../catalog/types.js'
import { functionOutputColumns, rowTypeColumns } from '../query/function-columns.js'
import type { NullabilityCatalog } from '../query/types.js'
import { parseIfSql } from '../sql-parser.js'
import { concluded, type FunctionConclusions, type ReturnedColumn } from './conclusions.js'
import {
  declarationsOf,
  declaredBody,
  recordMark,
  scalarMark,
  type Declaration,
  type DeclaredBody,
} from './declarations.js'
import {
  BudgetExceeded,
  ExpressionReader,
  soleValue,
  withScalar,
  type OutputColumn,
  type RowCase,
} from './expressions.js'
import {
  bindStatement,
  columnVariable,
  variableColumn,
  type CreatedRelations,
  type VariableColumn,
} from './names.js'
import type { PlpgsqlParser } from './parser.js'
import {
  lookupName,
  readTree,
  UnreadTree,
  type Block,
  type Expression,
  type Statement,
  type Statements,
  type Target,
  type Targets,
  type Tree,
} from './tree.js'
import { TypeReader, UNKNOWN_TYPE, type VariableType } from './types.js'
import {
  ANY_ROW,
  ANY_SCALAR,
  isRow,
  joinStates,
  MAX_CASES,
  NEVER,
  NULL_SCALAR,
  PRESENT_SCALAR,
  stateCovers,
  UNKNOWN,
  type ArgumentFact,
  type Case,
  type Row,
  type Scalar,
  type State,
  type Value,
} from './values.js'

/** A function whose body has been read, with what its analysis needs. */
export interface ReadFunction {
  readonly fn: FunctionInfo
  readonly tree: Tree
  readonly body: DeclaredBody
  readonly args: FunctionInfo['args']
}

const PSEUDO_TRIGGERS = new Set(['trigger', 'event_trigger'])

/** Whether conclusions are asked of a function at all. */
export const isAnalysed = (fn: FunctionInfo): boolean =>
  fn.language === 'plpgsql' &&
  !fn.isProcedure &&
  !fn.isAggregate &&
  !fn.isWindow &&
  !PSEUDO_TRIGGERS.has(fn.returnType) &&
  typeof fn.body === 'string'

const outputs = (fn: FunctionInfo) =>
  fn.args.filter((arg) => arg.mode === 'out' || arg.mode === 'inout' || arg.mode === 'table')

const quoted = (name: string): string => `"${name.replaceAll('"', '""')}"`

/**
 * Reads a function's body, or null where the parser refuses it or its tree has a form this reading
 * does not know. The parser knows no type of the schema, so it is given a statement that tells it
 * of each argument only whether it is a record.
 */
export function readFunction(
  fn: FunctionInfo,
  parser: PlpgsqlParser,
  types: TypeReader,
): ReadFunction | null {
  const source = fn.body ?? ''
  const tokens = parser.scan(source)
  const body =
    tokens && declaredBody(source, tokens, (type) => types.written(type, () => null).kind === 'row')
  if (!body) return null
  const marks = fn.args.map((arg, index) => {
    const mode =
      arg.mode === 'out' || arg.mode === 'table' ? 'OUT' : arg.mode === 'inout' ? 'INOUT' : 'IN'
    const type = types.printed(arg.typeName).kind === 'row' ? recordMark(index) : scalarMark(index)
    return `${mode} ${arg.name ? quoted(arg.name) : ''} ${type}`
  })
  const setof = fn.returnsSet ? 'SETOF ' : ''
  const out = outputs(fn)
  const single =
    out.length === 1
      ? types.printed(out[0]!.typeName).kind === 'row'
        ? recordMark(fn.args.indexOf(out[0]!))
        : scalarMark(fn.args.indexOf(out[0]!))
      : 'record'
  const returned = fn.returnType.replace(/^setof\s+/iu, '')
  const returns =
    out.length > 0
      ? single
      : returned === 'void'
        ? 'void'
        : types.printed(returned).kind === 'row'
          ? 'record'
          : 'text'
  let tag = 'body'
  while (body.source.includes(`$${tag}$`)) tag += '_'
  const parsed = parser.parse(
    `CREATE FUNCTION ${quoted(fn.name)}(${marks.join(', ')}) RETURNS ${setof}${returns} ` +
      `LANGUAGE plpgsql AS $${tag}$${body.source}$${tag}$`,
  )
  if (parsed === null) return null
  try {
    const names = fn.args.map((arg) => arg.name ?? '')
    const tree = readTree(parsed, body, fn.name, names, (text) => parser.scan(text))
    return { fn, tree, body, args: fn.args }
  } catch (error) {
    if (error instanceof UnreadTree) return null
    throw error
  }
}

interface Jump {
  readonly kind: 'exit' | 'continue'
  readonly label: string | null
  readonly state: State
}

/** Where a statement leaves to: the next one, or an enclosing loop or block. */
interface Flow {
  readonly next: State
  readonly jumps: readonly Jump[]
}

// The largest share of the walk's work one function has, and of steps through its statements.
const MAXIMUM_READS = 4000
const MAXIMUM_STATEMENTS = 20_000
const MAXIMUM_OUTCOMES = 64
const LOOP_ROUNDS_IN_FULL = 5

/**
 * Concludes what a function returns, or null where its body is not followed. Throws
 * `BudgetExceeded` where that takes more work than one function has.
 */
export function analyseFunction(
  read: ReadFunction,
  options: {
    readonly snapshot: CatalogSnapshot
    readonly catalog: NullabilityCatalog
    readonly types: TypeReader
    readonly created: CreatedRelations
  },
): FunctionConclusions | null {
  try {
    return new Analysis(read, options).run()
  } catch (error) {
    if (error instanceof UnreadTree) return null
    throw error
  }
}

class Analysis {
  private readonly tree: Tree
  private readonly slotTypes: readonly VariableType[]
  private readonly reader: ExpressionReader
  private readonly catalog: NullabilityCatalog
  private readonly types: TypeReader
  private readonly statements = new Map<string, Node | null>()
  private readonly bound = new WeakMap<
    Expression,
    Map<string, { statement: Node; openStar: boolean } | null>
  >()
  private readonly returned: Case[] = []
  /** The states a statement of each block being run may fail in. */
  private readonly watched: State[] = []
  private readonly sameAs = new Map<number, VariableColumn>()
  private readonly columns: readonly ReturnedColumn[]
  private steps = 0

  constructor(
    private readonly read: ReadFunction,
    private readonly options: {
      readonly snapshot: CatalogSnapshot
      readonly catalog: NullabilityCatalog
      readonly types: TypeReader
      readonly created: CreatedRelations
    },
  ) {
    this.tree = read.tree
    this.catalog = options.catalog
    this.types = options.types
    this.slotTypes = this.typesOfSlots()
    this.reader = new ExpressionReader(
      options.catalog,
      options.snapshot,
      options.types,
      this.slotTypes,
      options.created,
      this.mayBeCollated(),
      MAXIMUM_READS,
    )
    this.columns = functionOutputColumns(options.catalog, read.fn, read.fn.name).map((column) => ({
      name: column.name,
      type: column.type === null ? null : (options.types.printed(column.type).name ?? column.type),
    }))
  }

  run(): FunctionConclusions | null {
    const { fn } = this.read
    const out = outputs(fn)
    // A record without declared columns has the columns of the call.
    if (out.length === 0 && /^(setof\s+)?record$/iu.test(fn.returnType)) return null
    const flow = this.sequence(this.tree.body, [this.entry()])
    // The end of the body returns where the function has nothing to say by RETURN.
    if (!fn.returnsSet && (out.length > 0 || fn.returnType === 'void')) this.returnState(flow.next)
    const single = out.length === 0 && this.columns.length === 1 && !this.returnsRow()
    const notRun = this.notRun()
    const returned = [...joinStates([this.returned], MAXIMUM_OUTCOMES), ...notRun]
    return concluded(this.columns, returned, {
      notRun,
      single: single && !/^table\b/iu.test(fn.returnType),
      argumentNames: fn.args.map((arg) => arg.name ?? ''),
      literal: this.types.literal,
    })
  }

  // Of a STRICT function that returns no set, the NULL it is for each argument that is NULL. A row
  // of NULLs is not NULL to the call, though a test finds it so: such an argument tells nothing.
  private notRun(): State {
    const { fn, args } = this.read
    if (!fn.strict || fn.returnsSet) return []
    return args.flatMap(({ mode, typeName }, index): State =>
      mode === 'out' || mode === 'table'
        ? []
        : [
            {
              arguments: new Map(this.isTold(typeName) ? [[index, 'null']] : []),
              values: this.columns.map(() => NULL_SCALAR),
            },
          ],
    )
  }

  // Whether IS NULL says of an argument of a type what the call finds.
  private isTold(typeName: string): boolean {
    const type = this.types.printed(typeName)
    return type.kind === 'scalar' && type.name !== null && !/^any/u.test(type.name)
  }

  private returnsRow(): boolean {
    return rowTypeColumns(this.catalog, this.read.fn.returnType.replace(/^setof\s+/iu, '')) !== null
  }

  // A parameter or a variable of a collatable type takes the collation the call derives.
  private mayBeCollated(): boolean {
    const { fn, body } = this.read
    return (
      /\bcollate\b/iu.test(fn.body ?? '') ||
      declarationsOf(body).some((each) => each.kind === 'variable' && each.collation !== null) ||
      fn.args.some((arg) => {
        if (arg.mode === 'out' || arg.mode === 'table') return false
        const kind = this.types.literalKind(this.types.printed(arg.typeName).name)?.kind
        return (
          !(kind === 'integer' || kind === 'boolean' || kind === 'enum') &&
          !NOT_COLLATABLE.has(this.types.printed(arg.typeName).name ?? '')
        )
      })
    )
  }

  // -- The variables ------------------------------------------------------------------------------

  private typesOfSlots(): readonly VariableType[] {
    const declarations = declarationsOf(this.read.body)
    const types: VariableType[] = this.tree.slots.map(({ record }) =>
      record ? { kind: 'row', name: null, fields: null } : UNKNOWN_TYPE,
    )
    this.tree.slots.forEach(({ origin }, slot) => {
      if (origin.kind === 'argument')
        types[slot] = this.types.printed(this.read.args[origin.index]!.typeName)
      if (origin.kind === 'found') types[slot] = { kind: 'scalar', name: 'boolean', limit: null }
      if (origin.kind === 'integer') types[slot] = { kind: 'scalar', name: 'integer', limit: null }
      if (origin.kind === 'cursor') types[slot] = { kind: 'scalar', name: 'refcursor', limit: null }
    })
    const isRecord = (slot: number) => this.tree.slots[slot]!.record
    for (const [slot, names] of this.tree.declared) {
      const { origin } = this.tree.slots[slot]!
      const declaration: Declaration | undefined =
        origin.kind === 'declared' ? declarations[origin.declaration] : undefined
      if (declaration?.kind !== 'variable') continue
      const type = this.types.written(declaration.type, (parts) => {
        const found = lookupName(names, parts, isRecord)
        return found?.binding.kind === 'slot' && found.used === parts.length
          ? types[found.binding.slot]!
          : null
      })
      // The two readings of a declaration must agree on what a field of it is.
      if ((type.kind === 'row') !== isRecord(slot)) throw new UnreadTree('a type')
      types[slot] = type
    }
    return types
  }

  private anyValue(type: VariableType, scalar: Scalar): Value {
    if (type.kind === 'scalar') return scalar
    if (!type.fields) return ANY_ROW
    return {
      fields: type.fields.map((field) => ({
        name: field.name,
        type: this.typeName(field.type),
        value: scalar,
      })),
    }
  }

  private typeName(type: string | null): string | null {
    return type === null ? null : this.types.printed(type).name
  }

  private entry(): Case {
    const { fn } = this.read
    return {
      arguments: new Map(
        this.read.args.flatMap(({ mode, typeName }, index): [number, ArgumentFact][] =>
          fn.strict && mode !== 'out' && mode !== 'table' && this.isTold(typeName)
            ? [[index, 'not-null']]
            : [],
        ),
      ),
      values: this.tree.slots.map(({ origin }, slot): Value => {
        const type = this.slotTypes[slot]!
        if (origin.kind === 'found') return { nullness: NEVER, literals: ['false'] }
        if (origin.kind === 'message') return PRESENT_SCALAR
        if (origin.kind === 'other') return this.anyValue(type, ANY_SCALAR)
        if (origin.kind !== 'argument') return this.anyValue(type, NULL_SCALAR)
        const { mode } = this.read.args[origin.index]!
        if (mode === 'out' || mode === 'table') return this.anyValue(type, NULL_SCALAR)
        if (type.kind === 'row') return this.anyValue(type, ANY_SCALAR)
        return fn.strict
          ? PRESENT_SCALAR
          : {
              nullness: { kind: 'arguments', of: [origin.index], exact: true },
              literals: null,
            }
      }),
    }
  }

  private put(item: Case, slot: number, value: Value): Case {
    const values = [...item.values]
    values[slot] = value
    return { arguments: item.arguments, values }
  }

  private setFound(state: State, found: boolean | null): State {
    return state.map((item) =>
      this.put(item, this.tree.found, {
        nullness: NEVER,
        literals: found === null ? ['false', 'true'] : [String(found)],
      }),
    )
  }

  // -- Expressions --------------------------------------------------------------------------------

  private parsed(text: string): Node | null {
    const cached = this.statements.get(text)
    if (cached !== undefined) return cached
    const tree = parseIfSql(text)
    const statement =
      tree?.stmts?.length === 1
        ? ((this.catalog.qualifyTypeNames(tree.stmts[0]!.stmt) as Node | undefined) ?? null)
        : null
    this.statements.set(text, statement)
    return statement
  }

  /** A statement with its names bound for a case; null where it cannot be read. */
  private bind(
    expression: Expression,
    item: Case,
    sole: boolean,
  ): { statement: Node; openStar: boolean } | null {
    const shape = this.slotTypes
      .map((type, slot) => {
        if (type.kind !== 'row' || type.fields) return ''
        const { fields } = item.values[slot] as Row
        return fields ? JSON.stringify(fields.map(({ name, type }) => [name, type])) : '-'
      })
      .join('|')
    const key = `${shape}#${[...this.sameAs].map(([slot, to]) => `${slot}=${to.slot}.${to.field}`).join()}`
    let known = this.bound.get(expression)
    if (!known) this.bound.set(expression, (known = new Map()))
    const cached = known.get(key)
    if (cached !== undefined) return cached
    const parsed = this.parsed(sole ? `SELECT ${expression.text}` : expression.text)
    const fieldsOf = (slot: number) => (item.values[slot] as Row).fields
    const bound =
      parsed &&
      bindStatement(parsed, expression.names, {
        conflict: this.read.body.conflict,
        catalog: this.catalog,
        created: this.options.created,
        isRecord: (slot) => this.tree.slots[slot]!.record,
        fieldsOf: (slot) => fieldsOf(slot)?.map((field) => field.name) ?? null,
        plainFields: (slot) =>
          fieldsOf(slot)?.every(
            (field) => field.type !== null && this.types.printed(field.type).kind === 'scalar',
          ) ?? false,
        replaced: this.sameAs,
      })
    known.set(key, bound)
    return bound
  }

  /** The one value of an expression, on the ways of a case. */
  private evaluate(
    expression: Expression,
    item: Case,
  ): readonly { item: Case; value: Scalar; type: string | null }[] {
    const bound = this.bind(expression, item, true)
    if (!bound || bound.openStar) return [{ item, value: ANY_SCALAR, type: null }]
    const { cases, certain } = this.reader.rows(bound.statement, item)
    const values = cases.map((row) => {
      const column = row.columns?.length === 1 ? row.columns[0]! : null
      return {
        item: row.item,
        value: column?.value ?? ANY_SCALAR,
        type: column?.type ?? null,
      }
    })
    // An expression that gives no row is NULL.
    return certain ? values : [...values, { item, value: NULL_SCALAR, type: null }]
  }

  private condition(expression: Expression, item: Case): Node | null {
    const bound = this.bind(expression, item, true)
    return bound && this.soleRow(bound.statement, item)
  }

  // The one value of a statement that gives one row: a set-returning call gives any number, and an
  // expression of no row is NULL.
  private soleRow(statement: Node, item: Case): Node | null {
    const node = soleValue(statement)
    return node && this.reader.givesRow(statement, item) ? node : null
  }

  private whenTrue(expression: Expression, state: State): State {
    return state.flatMap((item) => {
      const node = this.condition(expression, item)
      return node ? this.reader.refine(node, item, 'true') : [item]
    })
  }

  private whenNotTrue(expression: Expression, state: State): State {
    return state.flatMap((item) => {
      const node = this.condition(expression, item)
      return node ? this.reader.refineNot(node, item) : [item]
    })
  }

  /** The rows of a statement, and whether there is at least one. */
  private rows(
    expression: Expression | null,
    item: Case,
  ): { cases: readonly RowCase[]; certain: boolean } {
    const bound = expression && this.bind(expression, item, false)
    if (!bound) return { cases: [{ item, columns: null }], certain: false }
    const { cases, certain } = this.reader.rows(bound.statement, item)
    return {
      cases: bound.openStar ? cases.map((row) => ({ item: row.item, columns: null })) : cases,
      certain: certain || this.insertsRow(bound.statement, item),
    }
  }

  // Whether an INSERT is certain to put a row in its table and to return it: nothing that runs
  // before the row is stored can leave it out.
  private insertsRow(statement: Node, item: Case): boolean {
    const insert = (statement as { InsertStmt?: Record<string, unknown> }).InsertStmt
    if (!insert) return false
    const relation = insert['relation'] as { schemaname?: string; relname: string }
    const { schemaname, relname } = relation
    if (schemaname === undefined && this.options.created.has(relname)) return false
    const table = this.catalog.resolveTable(schemaname, relname)
    if (table?.kind !== 'table') return false
    const conflict = insert['onConflictClause'] as
      { action?: string; whereClause?: unknown } | undefined
    const updates = conflict?.action === 'ONCONFLICT_UPDATE' && !conflict.whereClause
    if (conflict && !updates) return false
    const hooks = this.catalog.resolveWriteRewritesTree(table.schema, table.name)
    const commands = updates ? ['insert', 'update'] : ['insert']
    if (
      commands.some(
        (command) =>
          hooks.beforeRow.has(command) ||
          hooks.insteadOf.has(command) ||
          hooks.insteadRules.has(command),
      ) ||
      this.catalog.resolveWriteReachesForeign(table.schema, table.name, 'insert')
    )
      return false
    const source = insert['selectStmt'] as Node | undefined
    return source === undefined || this.reader.rows(source, item).certain
  }

  // Whether a rule gives a statement's rows, and its count of them, to another.
  private isRewritten(statement: Node | undefined): boolean {
    const [kind, body] = Object.entries(statement ?? {})[0] ?? ['', {}]
    if (kind === 'SelectStmt') return false
    const relation = (body as { relation?: { schemaname?: string; relname: string } }).relation
    if (!relation) return true
    const table = this.catalog.resolveTable(relation.schemaname, relation.relname)
    return (
      !table ||
      this.catalog.resolveWriteRewritesTree(table.schema, table.name).insteadRules.size > 0
    )
  }

  // -- Assignment ---------------------------------------------------------------------------------

  private assign(item: Case, target: Target, value: Scalar, type: string | null): Case {
    if (target.kind === 'none') return item
    const current = item.values[target.slot]!
    if (target.kind === 'slot') {
      const slotType = this.slotTypes[target.slot]!
      return isRow(current)
        ? this.put(
            item,
            target.slot,
            this.anyValue(slotType, value.nullness.kind === 'always' ? NULL_SCALAR : ANY_SCALAR),
          )
        : this.put(
            item,
            target.slot,
            this.held(target.slot, this.reader.assigned(value, type, slotType)),
          )
    }
    if (target.kind === 'field') {
      const field = this.fieldAt(current, target.field)
      if (field === null) return item
      const fieldType = (current as Row).fields![field]!.type
      const into = fieldType === null ? UNKNOWN_TYPE : this.types.printed(fieldType)
      // A field of a row type is not followed into.
      const put = into.kind === 'row' ? ANY_SCALAR : this.reader.assigned(value, type, into)
      return withScalar(item, { slot: target.slot, field }, put)
    }
    // An element or a part: the value that holds it is not NULL after if it was not before.
    const field = target.field === null ? null : this.fieldAt(current, target.field)
    if (isRow(current) && field === null)
      return this.put(item, target.slot, this.anyValue(this.slotTypes[target.slot]!, ANY_SCALAR))
    const column = { slot: target.slot, field }
    const { nullness } = this.reader.scalar(item, column)
    return withScalar(item, column, {
      nullness: nullness.kind === 'never' ? NEVER : UNKNOWN,
      literals: null,
    })
  }

  private fieldAt(value: Value, name: string): number | null {
    const at = isRow(value) ? (value.fields?.findIndex((field) => field.name === name) ?? -1) : -1
    return at < 0 ? null : at
  }

  /**
   * A row put into the targets. A value the type of its target refuses leaves those before it
   * assigned. `null` puts no row, which is NULL in each.
   */
  private take(targets: Targets, row: RowCase | null, item: Case): State {
    const from = row?.item ?? item
    if (targets.kind === 'record') {
      const type = this.slotTypes[targets.slot]!
      return [this.put(from, targets.slot, this.rowValue(type, row))]
    }
    const columns = row?.columns
    let current = from
    targets.targets.forEach((target, index) => {
      const column = columns?.[index]
      const value = row && !columns ? ANY_SCALAR : (column?.value ?? NULL_SCALAR)
      if (index > 0) this.watch([current])
      current = this.assign(current, target, value, column?.type ?? null)
    })
    return [current]
  }

  private rowValue(type: VariableType, row: RowCase | null): Value {
    const columns = row?.columns ?? null
    if (type.kind === 'row' && type.fields) {
      if (!row) return this.anyValue(type, NULL_SCALAR)
      if (!columns) return this.anyValue(type, ANY_SCALAR)
      return this.fieldsInto(type.fields, columns)
    }
    return columns
      ? {
          fields: columns.map((column) => ({
            name: column.name,
            type: this.typeName(column.type),
            value: column.value,
          })),
        }
      : ANY_ROW
  }

  private fieldsInto(
    fields: readonly { readonly name: string; readonly type: string | null }[],
    columns: readonly OutputColumn[],
  ): Row {
    return {
      fields: fields.map((field, index) => {
        const column = columns[index]
        const type = field.type === null ? UNKNOWN_TYPE : this.types.printed(field.type)
        return {
          name: field.name,
          type: this.typeName(field.type),
          value: !column
            ? NULL_SCALAR
            : type.kind === 'row'
              ? ANY_SCALAR
              : this.reader.assigned(column.value, column.type, type),
        }
      }),
    }
  }

  /** The row a record takes where a query gives none: its columns, each NULL. */
  private emptyRow(targets: Targets, cases: readonly RowCase[], item: Case): State {
    const columns = cases[0]?.columns
    if (targets.kind === 'record' && columns)
      return this.take(
        targets,
        { item, columns: columns.map((column) => ({ ...column, value: NULL_SCALAR })) },
        item,
      )
    return this.take(targets, null, item)
  }

  // An assignment of a whole record, whose fields are the source's in order.
  private assignRecord(item: Case, slot: number, value: Expression): State {
    const type = this.slotTypes[slot]!
    const bound = this.bind(value, item, true)
    const node = bound && this.soleRow(bound.statement, item)
    const row = node && this.recordOf(node, item, type.kind === 'row' && type.fields !== null)
    if (!row) return [this.put(item, slot, this.anyValue(type, ANY_SCALAR))]
    if (type.kind === 'row' && type.fields)
      return row.map((each) =>
        this.put(each.item, slot, this.fieldsInto(type.fields!, each.columns)),
      )
    return row.map((each) =>
      this.put(each.item, slot, {
        fields: each.columns.map((column) => ({
          name: column.name,
          type: this.typeName(column.type),
          value: column.value,
        })),
      }),
    )
  }

  /** The fields of an expression that is a record: a variable, a ROW, or NULL for a known type. */
  private recordOf(
    node: Node,
    item: Case,
    known: boolean,
  ): readonly { item: Case; columns: readonly OutputColumn[] }[] | null {
    const name = variableColumn(node)
    const variable = name === null ? null : columnVariable(name)
    if (variable) {
      const value = item.values[variable.slot]!
      return variable.field === null && isRow(value) && value.fields
        ? [{ item, columns: value.fields }]
        : null
    }
    const fields = node as {
      RowExpr?: { args?: Node[] }
      TypeCast?: { arg?: Node }
      A_Const?: { isnull?: boolean }
    }
    if (fields.TypeCast?.arg) {
      const type = this.reader.castType(node as unknown as Record<string, unknown>)
      if (type.kind !== 'row' || !type.fields) return null
      const cast = this.recordOf(fields.TypeCast.arg, item, true)
      const into = type.fields
      return (
        cast?.map((row) => ({
          item: row.item,
          columns: this.fieldsInto(into, row.columns).fields!,
        })) ?? null
      )
    }
    if (known && fields.A_Const?.isnull) return [{ item, columns: [] }]
    const args = fields.RowExpr?.args
    if (!args) return null
    let rows: { item: Case; columns: OutputColumn[] }[] = [{ item, columns: [] }]
    for (const [index, arg] of args.entries()) {
      const next = rows.flatMap((row) =>
        this.reader.values(arg, row.item).map(({ item: from, value, type }) => ({
          item: from,
          columns: [...row.columns, { name: `f${index + 1}`, type, value }],
        })),
      )
      if (next.length > 2 * MAX_CASES) return null
      rows = next
    }
    return rows
  }

  // -- Statements ---------------------------------------------------------------------------------

  private watch(state: State): void {
    for (let index = 0; index < this.watched.length; index++)
      this.watched[index] = joinStates([this.watched[index]!, state])
  }

  private sequence(statements: Statements, state: State): Flow {
    let current = joinStates([state])
    const jumps: Jump[] = []
    for (const statement of statements) {
      if (current.length === 0) break
      if (++this.steps > MAXIMUM_STATEMENTS) throw new BudgetExceeded()
      this.watch(current)
      const flow = this.statement(statement, current)
      jumps.push(...flow.jumps)
      current = joinStates([flow.next])
    }
    return { next: current, jumps }
  }

  private statement(statement: Statement, state: State): Flow {
    const on = (next: State): Flow => ({ next, jumps: [] })
    switch (statement.kind) {
      case 'nothing':
        return on(state)
      case 'block': {
        const { next, jumps } = this.block(statement.block, state)
        const { label } = statement
        const left = (jump: Jump) => jump.kind === 'exit' && label !== null && jump.label === label
        return {
          next: [...next, ...jumps.filter(left).flatMap((jump) => jump.state)],
          jumps: jumps.filter((jump) => !left(jump)),
        }
      }
      case 'assign': {
        const { target, value } = statement
        if (target.kind === 'slot' && this.tree.slots[target.slot]!.record)
          return on(state.flatMap((item) => this.assignRecord(item, target.slot, value)))
        return on(
          state.flatMap((item) =>
            this.evaluate(value, item).map((each) =>
              this.assign(each.item, target, each.value, each.type),
            ),
          ),
        )
      }
      case 'if':
        return this.branches(statement.branches, statement.otherwise, state)
      case 'case':
        return this.caseStatement(statement, state)
      case 'loop':
        return this.loop(
          statement.label,
          state,
          (head) => this.sequence(statement.body, head),
          () => [],
        )
      case 'while':
        return this.loop(
          statement.label,
          state,
          (head) => this.sequence(statement.body, this.whenTrue(statement.condition, head)),
          (head) => this.whenNotTrue(statement.condition, head),
        )
      case 'for-integer':
        return this.iterate(
          statement.label,
          state,
          (head) =>
            this.sequence(
              statement.body,
              head.map((item) => this.put(item, statement.slot, PRESENT_SCALAR)),
            ),
          (start) => start,
          false,
        )
      case 'for-query':
        return this.forQuery(statement, state)
      case 'foreach': {
        const into = (item: Case): Case =>
          this.assign(item, statement.target, statement.slice ? PRESENT_SCALAR : ANY_SCALAR, null)
        return this.iterate(
          statement.label,
          state,
          (head) => this.sequence(statement.body, head.map(into)),
          (start) => start,
          false,
        )
      }
      case 'exit':
      case 'continue': {
        const { when, kind, label } = statement
        const left = when ? this.whenTrue(when, state) : state
        return {
          next: when ? this.whenNotTrue(when, state) : [],
          jumps: left.length > 0 ? [{ kind, label, state: left }] : [],
        }
      }
      case 'return':
        this.returnStatement(statement, state)
        return on([])
      case 'return-next':
        this.returnStatement(statement, state)
        return on(state)
      case 'return-query': {
        const next = state.flatMap((item) => {
          const { cases, certain } = this.rows(statement.query, item)
          for (const row of cases) this.returnColumns(row.item, row.columns)
          return this.setFound([item], certain ? true : null)
        })
        return on(next)
      }
      case 'raise':
        return on(statement.ends ? [] : state)
      case 'sql':
        return on(state.flatMap((item) => this.sql(statement, item)))
      case 'execute': {
        const { into } = statement
        // What a statement made at run time gives is not known, not even whether it gives a row.
        return on(
          into === null
            ? state
            : state.flatMap((item) => this.take(into, { item, columns: null }, item)),
        )
      }
      case 'perform':
        return on(
          state.flatMap((item) =>
            this.setFound([item], this.rows(statement.query, item).certain ? true : null),
          ),
        )
      case 'call':
        return on(state.map((item) => this.called(statement.query, item)))
      case 'diagnostics':
        return on(
          state.map((item) =>
            statement.targets.reduce(
              (from, target) => this.assign(from, target, PRESENT_SCALAR, 'text'),
              item,
            ),
          ),
        )
      case 'fetch': {
        const { into } = statement
        return on(
          state.flatMap((item) =>
            this.setFound(into ? this.take(into, { item, columns: null }, item) : [item], null),
          ),
        )
      }
      case 'open':
        return on(state.map((item) => this.put(item, statement.cursor, PRESENT_SCALAR)))
    }
  }

  private branches(
    branches: readonly { readonly when: Expression; readonly then: Statements }[],
    otherwise: Statements | null,
    state: State,
  ): Flow {
    const next: Case[] = []
    const jumps: Jump[] = []
    let rest = state
    const run = (statements: Statements, from: State) => {
      const flow = this.sequence(statements, from)
      next.push(...flow.next)
      jumps.push(...flow.jumps)
    }
    for (const branch of branches) {
      run(branch.then, this.whenTrue(branch.when, rest))
      rest = joinStates([this.whenNotTrue(branch.when, rest)])
    }
    // A CASE that no branch takes and that has no ELSE is an error.
    if (otherwise) run(otherwise, rest)
    return { next, jumps }
  }

  private caseStatement(statement: Extract<Statement, { kind: 'case' }>, state: State): Flow {
    const { subject, branches, otherwise } = statement
    if (!subject) return this.branches(branches, otherwise, state)
    // A subject that is a variable is what the branches tell of; any other is a value of its own.
    const name = state.length > 0 ? this.condition(subject.value, state[0]!) : null
    const column = name && variableColumn(name)
    const variable = column ? columnVariable(column) : null
    if (variable && (variable.field === null || state.length === 1)) {
      this.sameAs.set(subject.slot, variable)
      try {
        return this.withSubject(branches, otherwise, state, subject.slot)
      } finally {
        this.sameAs.delete(subject.slot)
      }
    }
    const evaluated = state.flatMap((item) =>
      this.evaluate(subject.value, item).map((each) =>
        this.put(each.item, subject.slot, { nullness: each.value.nullness, literals: null }),
      ),
    )
    return this.branches(branches, otherwise, evaluated)
  }

  // The tests are of the subject; the statements a branch runs are not.
  private withSubject(
    branches: readonly { readonly when: Expression; readonly then: Statements }[],
    otherwise: Statements | null,
    state: State,
    slot: number,
  ): Flow {
    const subject = this.sameAs.get(slot)!
    const taken: State[] = []
    let rest = state
    for (const branch of branches) {
      taken.push(this.whenTrue(branch.when, rest))
      rest = joinStates([this.whenNotTrue(branch.when, rest)])
    }
    this.sameAs.delete(slot)
    const flows = branches.map((branch, index) => this.sequence(branch.then, taken[index]!))
    if (otherwise) flows.push(this.sequence(otherwise, rest))
    this.sameAs.set(slot, subject)
    return {
      next: flows.flatMap((flow) => flow.next),
      jumps: flows.flatMap((flow) => flow.jumps),
    }
  }

  /**
   * A loop, run until what holds at its head no longer grows. `leave` gives the states in which the
   * head ends it.
   */
  private loop(
    label: string | null,
    state: State,
    body: (head: State) => Flow,
    leave: (head: State) => State,
  ): Flow {
    const mine = (jump: Jump) => jump.label === null || jump.label === label
    let head = joinStates([state])
    for (let round = 0; ; round++) {
      // What the loop takes next, or its condition, may fail.
      this.watch(head)
      const flow = body(head)
      const again = [
        ...flow.next,
        ...flow.jumps
          .filter((jump) => jump.kind === 'continue' && mine(jump))
          .flatMap((jump) => jump.state),
      ]
      if (stateCovers(head, again)) {
        return {
          next: [
            ...leave(head),
            ...flow.jumps
              .filter((jump) => jump.kind === 'exit' && mine(jump))
              .flatMap((jump) => jump.state),
          ],
          jumps: flow.jumps.filter((jump) => !mine(jump)),
        }
      }
      head = joinStates([head, again], round < LOOP_ROUNDS_IN_FULL ? MAX_CASES : 1)
    }
  }

  /**
   * A FOR or FOREACH loop, which sets FOUND as it ends, by whether it ran at all. `without` gives
   * the state where it does not run.
   */
  private iterate(
    label: string | null,
    state: State,
    body: (head: State) => Flow,
    without: (state: State) => State,
    certain: boolean,
  ): Flow {
    let ran: State = []
    const flow = this.loop(
      label,
      state,
      (head) => {
        const once = body(head)
        ran = joinStates([
          ran,
          once.next,
          once.jumps
            .filter(
              (jump) => jump.kind === 'continue' && (jump.label === null || jump.label === label),
            )
            .flatMap((jump) => jump.state),
        ])
        return once
      },
      () => [],
    )
    return {
      next: [
        ...(certain ? [] : this.setFound(without(state), false)),
        ...this.setFound([...ran, ...flow.next], true),
      ],
      jumps: flow.jumps.map((jump) => ({ ...jump, state: this.setFound(jump.state, null) })),
    }
  }

  private forQuery(statement: Extract<Statement, { kind: 'for-query' }>, before: State): Flow {
    const { targets, query, cursor } = statement
    // A cursor without a name has that of its portal while the loop runs, and none again after it.
    const state =
      cursor === null ? before : before.map((item) => this.put(item, cursor, ANY_SCALAR))
    const results = state.map((item) => ({ item, ...this.rows(query, item) }))
    // The query runs once, before the loop: its rows are what they are as the loop starts.
    const rows = results.flatMap(({ cases }) => cases.map((row) => row.columns))
    return this.iterate(
      statement.label,
      state,
      (head) =>
        this.sequence(
          statement.body,
          head.flatMap((item) =>
            rows.flatMap((columns) => this.take(targets, { item, columns }, item)),
          ),
        ),
      () =>
        results.flatMap(({ item, cases, certain }) =>
          certain ? [] : this.emptyRow(targets, cases, item),
        ),
      results.every(({ certain }) => certain),
    )
  }

  private sql(statement: Extract<Statement, { kind: 'sql' }>, item: Case): State {
    const { query, into, strict } = statement
    const bound = this.bind(query, item, false)
    // Only a statement that reads or writes rows says by FOUND whether it did.
    if (!into && bound && !ROW_STATEMENTS.has(Object.keys(bound.statement)[0] ?? '')) return [item]
    const { cases, certain } = this.rows(query, item)
    if (!into) {
      return this.setFound([item], certain ? true : null)
    }
    if (!bound || this.isRewritten(bound.statement))
      return this.setFound(this.take(into, { item, columns: null }, item), null)
    // FOUND is set before the row is put in its targets, one of which may refuse its value.
    this.watch(this.setFound([item], null))
    const some = cases.flatMap((row) => this.setFound(this.take(into, row, row.item), true))
    return certain || strict
      ? some
      : [...some, ...this.setFound(this.emptyRow(into, cases, item), false)]
  }

  // CALL gives its output arguments, each a variable, values that are not known.
  private called(query: Expression, item: Case): Case {
    const bound = this.bind(query, item, false)
    if (!bound || !('CallStmt' in bound.statement)) {
      return {
        arguments: item.arguments,
        values: item.values.map((_, slot) => this.anyValue(this.slotTypes[slot]!, ANY_SCALAR)),
      }
    }
    return this.reader.columnsIn(bound.statement).reduce<Case>((from, column) => {
      const variable = columnVariable(column)
      if (!variable) return from
      return variable.field === null
        ? this.put(from, variable.slot, this.anyValue(this.slotTypes[variable.slot]!, ANY_SCALAR))
        : withScalar(from, variable, ANY_SCALAR)
    }, item)
  }

  private block(block: Block, state: State): Flow {
    let entered = state
    for (const { slot, value } of block.initials) {
      this.watch(entered)
      entered = value
        ? this.tree.slots[slot]!.record
          ? entered.flatMap((item) => this.assignRecord(item, slot, value))
          : entered.flatMap((item) =>
              this.evaluate(value, item).map((each) =>
                this.assign(each.item, { kind: 'slot', slot }, each.value, each.type),
              ),
            )
        : entered.map((item) =>
            this.put(item, slot, this.anyValue(this.slotTypes[slot]!, NULL_SCALAR)),
          )
      entered = joinStates([entered])
    }
    if (!block.handlers) return this.sequence(block.body, entered)
    // A handler starts with the variables as the statement that failed left them.
    this.watched.push([])
    const flow = this.sequence(block.body, entered)
    const failed = this.watched.pop()!
    const flows = [flow, ...block.handlers.map((handler) => this.sequence(handler, failed))]
    return {
      next: flows.flatMap((each) => each.next),
      jumps: flows.flatMap((each) => each.jumps),
    }
  }

  private declarationOf(slot: number): Declaration | undefined {
    const { origin } = this.tree.slots[slot]!
    return origin.kind === 'declared'
      ? declarationsOf(this.read.body)[origin.declaration]
      : undefined
  }

  // A NOT NULL variable refuses a NULL whenever it is given one.
  private held(slot: number, value: Scalar): Scalar {
    const declaration = this.declarationOf(slot)
    return declaration?.kind === 'variable' && declaration.notNull
      ? { ...value, nullness: NEVER }
      : value
  }

  // -- Returning ----------------------------------------------------------------------------------

  private returnStatement(
    statement: {
      readonly value: Expression | null
      readonly slot: number | null
      readonly kind: string
    },
    state: State,
  ): void {
    const { fn } = this.read
    const { value, slot, kind } = statement
    if (outputs(fn).length > 0 || fn.returnType === 'void') {
      // In a set-returning function RETURN ends the call and gives no row.
      if (kind === 'return-next' || !fn.returnsSet) this.returnState(state)
      return
    }
    if (kind === 'return' && fn.returnsSet) return
    // The parser ends every body with a RETURN of nothing, which is an error to reach.
    if (value === null && slot === null) return
    for (const item of state) {
      if (!this.returnsRow()) {
        if (value) {
          for (const each of this.evaluate(value, item))
            this.returnColumns(each.item, [{ name: '', value: each.value, type: each.type }])
        } else {
          const own = item.values[slot!]!
          this.returnColumns(item, [
            {
              name: '',
              value: isRow(own) ? ANY_SCALAR : own,
              type: this.slotTypes[slot!]!.name,
            },
          ])
        }
        continue
      }
      if (value) {
        const bound = this.bind(value, item, true)
        const node = bound && this.soleRow(bound.statement, item)
        const rows = node && this.recordOf(node, item, true)
        if (!rows) this.returnColumns(item, null)
        else
          for (const row of rows)
            this.returnColumns(row.item, row.columns.length === 0 ? this.nullRow() : row.columns)
      } else {
        const own = item.values[slot!]!
        this.returnColumns(item, isRow(own) ? own.fields : null)
      }
    }
  }

  private nullRow(): readonly OutputColumn[] {
    return this.columns.map(({ name, type }) => ({ name, type, value: NULL_SCALAR }))
  }

  /** What a function returns that says no value of its own: its output columns, or void. */
  private returnState(state: State): void {
    const { fn } = this.read
    const out = outputs(fn)
    for (const item of state) {
      if (out.length === 0) {
        this.returnColumns(item, [{ name: '', type: 'void', value: PRESENT_SCALAR }])
        continue
      }
      const values = out.map((arg) => item.values[fn.args.indexOf(arg)]!)
      const [only] = values
      if (out.length === 1 && only && isRow(only)) this.returnColumns(item, only.fields)
      else
        this.returnColumns(
          item,
          values.map((value, index) => ({
            name: '',
            type: this.slotTypes[fn.args.indexOf(out[index]!)]!.name,
            value: isRow(value) ? ANY_SCALAR : value,
          })),
        )
    }
  }

  private returnColumns(item: Case, columns: readonly OutputColumn[] | null): void {
    const known = columns?.length === this.columns.length ? columns : null
    const values = this.columns.map(({ type }, index): Scalar => {
      const column = known?.[index]
      if (!column) return ANY_SCALAR
      const into = type === null ? UNKNOWN_TYPE : this.types.printed(type)
      if (type === 'void') return column.value
      return into.kind === 'row'
        ? ANY_SCALAR
        : this.reader.assigned(column.value, column.type, into)
    })
    const kept = joinStates(
      [this.returned, [{ arguments: item.arguments, values }]],
      MAXIMUM_OUTCOMES,
    )
    this.returned.splice(0, this.returned.length, ...kept)
  }
}

const NOT_COLLATABLE = new Set([
  'numeric',
  'real',
  'double precision',
  'uuid',
  'date',
  'timestamp without time zone',
  'timestamp with time zone',
  'time without time zone',
  'time with time zone',
  'interval',
  'json',
  'jsonb',
  'bytea',
  'inet',
])

const ROW_STATEMENTS = new Set([
  'SelectStmt',
  'InsertStmt',
  'UpdateStmt',
  'DeleteStmt',
  'MergeStmt',
])
