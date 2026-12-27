import type { Node } from 'libpg-query'
import { sameTypeName, splitQualifiedName } from '../catalog/qualified-name.js'
import { parsedTypeName } from '../catalog/type-lookup.js'
import type { CatalogSnapshot } from '../catalog/types.js'
import {
  inferEmbeddedStatement,
  NestingTooDeepError,
  UnsupportedNodeError,
  type EmbeddedStatement,
} from '../query/nullability-walk.js'
import type { NullabilityCatalog } from '../query/types.js'
import { parseSync } from '../sql-parser.js'
import {
  columnVariable,
  PRESENT_COLUMN,
  UNKNOWN_COLUMN,
  variableColumn,
  VARIABLES,
  type CreatedRelations,
  type VariableColumn,
} from './names.js'
import type { TypeReader, VariableType } from './types.js'
import {
  ANY_SCALAR,
  isRow,
  MAX_CASES,
  NEVER,
  NULL_SCALAR,
  PRESENT_SCALAR,
  UNKNOWN,
  withArgument,
  type Case,
  type Nullness,
  type Scalar,
  type Value,
} from './values.js'

type Fields = Record<string, unknown>

/** The value of an expression on the ways of one case. */
export interface Evaluated {
  readonly item: Case
  readonly value: Scalar
  readonly type: string | null
}

export interface OutputColumn {
  readonly name: string
  readonly type: string | null
  readonly value: Scalar
}

/** What one case of a statement's rows holds; `columns` is null where they are not known. */
export interface RowCase {
  readonly item: Case
  readonly columns: readonly OutputColumn[] | null
}

export type Truth = 'true' | 'false' | 'null'

// The most conditions of a value of which each is tried as one it does without.
const MAXIMUM_TRIED = 6

/** The analysis of a function asks more work than its share. */
export class BudgetExceeded extends Error {}

const isObject = (value: unknown): value is Fields => !!value && typeof value === 'object'
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : [])
const string = (value: unknown): string | undefined =>
  (value as { String?: { sval?: string } } | undefined)?.String?.sval

const statementOf = (sql: string): Node => parseSync(sql).stmts![0]!.stmt as Node
const variablesFrom = statementOf(`SELECT FROM ${VARIABLES}`)
const variablesItem = (variablesFrom as { SelectStmt: { fromClause: unknown[] } }).SelectStmt
  .fromClause
const emptySelect = (statementOf('SELECT') as { SelectStmt: Fields }).SelectStmt

const targetOf = (value: unknown): unknown => ({ ResTarget: { val: value } })

/** The one value a SELECT of nothing but it gives, or null for any other statement. */
export function soleValue(statement: Node): Node | null {
  const select = (statement as { SelectStmt?: Fields }).SelectStmt
  if (!select || !isBare(select) || select['whereClause']) return null
  const targets = list(select['targetList'])
  const value = (targets[0] as { ResTarget?: { val?: Node } } | undefined)?.ResTarget?.val
  if (targets.length !== 1 || !value || isStar(value)) return null
  return value
}

const isStar = (value: unknown): boolean => {
  if (!isObject(value)) return false
  const steps = list(
    (value['ColumnRef'] as Fields | undefined)?.['fields'] ??
      (value['A_Indirection'] as Fields | undefined)?.['indirection'],
  )
  const last = steps.at(-1)
  return isObject(last) && 'A_Star' in last
}

// A SELECT of a target list alone, but for a WHERE.
const isBare = (select: Fields): boolean =>
  !select['larg'] &&
  !list(select['valuesLists']).length &&
  ![
    'fromClause',
    'groupClause',
    'havingClause',
    'windowClause',
    'withClause',
    'distinctClause',
    'limitCount',
    'limitOffset',
  ].some((key) => select[key] !== undefined)

const constant = (node: unknown): { text: string; quoted: boolean } | 'null' | null => {
  const value = (node as { A_Const?: Fields } | undefined)?.A_Const
  if (!value) return null
  if (value['isnull']) return 'null'
  if (isObject(value['sval'])) return { text: String(value['sval']['sval'] ?? ''), quoted: true }
  if (isObject(value['boolval']))
    return { text: value['boolval']['boolval'] === true ? 'true' : 'false', quoted: false }
  if (isObject(value['ival'])) return { text: String(value['ival']['ival'] ?? 0), quoted: false }
  return null
}

// Whether no collation takes two texts for one: their letters and digits differ.
const letters = (text: string) =>
  text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]/gu, '')
const apart = (left: string, right: string): boolean => letters(left) !== letters(right)

/**
 * Reads the expressions and statements of one body, bound to its variables, for a case of what the
 * variables hold.
 */
export class ExpressionReader {
  private readonly answers = new WeakMap<object, Map<string, EmbeddedStatement | null>>()
  private readonly derived = new WeakMap<object, Map<string, Node>>()
  private readonly reads = new WeakMap<object, readonly string[]>()
  /** The casts that can answer NULL for a value, `source->target`, and the types they are to. */
  private readonly nullableCasts = new Set<string>()
  private readonly nullableTargets = new Set<string>()
  private readonly equalityOf = new Set<string | null>()
  private steps = 0

  constructor(
    private readonly catalog: NullabilityCatalog,
    snapshot: CatalogSnapshot,
    private readonly types: TypeReader,
    private readonly slotTypes: readonly VariableType[],
    private readonly created: CreatedRelations,
    /** Whether a comparison of texts may be made under a collation that takes some for equal. */
    private readonly collated: boolean,
    private readonly maximumSteps: number,
  ) {
    for (const cast of snapshot.builtinCasts ?? [])
      if (catalog.resolveCastTotality([cast.source], cast.target) === 'nullable') {
        this.nullableCasts.add(`${bareName(cast.source)}->${bareName(cast.target)}`)
        this.nullableTargets.add(bareName(cast.target))
      }
    for (const operator of snapshot.operators)
      if (operator.name === '=' || operator.name === '<>') {
        this.equalityOf.add(operator.leftType)
        this.equalityOf.add(operator.rightType)
      }
  }

  // -- The variables ------------------------------------------------------------------------------

  scalar(item: Case, { slot, field }: VariableColumn): Scalar {
    const value = item.values[slot]!
    if (!isRow(value)) return field === null ? value : ANY_SCALAR
    return field === null ? ANY_SCALAR : (value.fields?.[field]?.value ?? ANY_SCALAR)
  }

  private typeOf(item: Case, { slot, field }: VariableColumn): string | null {
    const value = item.values[slot]!
    if (field !== null) return isRow(value) ? (value.fields?.[field]?.type ?? null) : null
    return this.slotTypes[slot]!.name
  }

  private readonly columnType = (item: Case, column: string): string | null => {
    if (column === PRESENT_COLUMN) return 'text'
    const variable = columnVariable(column)
    return variable && this.typeOf(item, variable)
  }

  private columnScalar(item: Case, column: string): Scalar {
    if (column === PRESENT_COLUMN) return PRESENT_SCALAR
    const variable = columnVariable(column)
    return variable ? this.scalar(item, variable) : ANY_SCALAR
  }

  /** The variables a tree reads, by their columns. */
  columnsIn(node: object): readonly string[] {
    const cached = this.reads.get(node)
    if (cached) return cached
    const found = new Set<string>()
    const visit = (value: unknown): void => {
      if (Array.isArray(value)) value.forEach(visit)
      else if (isObject(value)) {
        const column = variableColumn(value)
        if (column !== null) found.add(column)
        else Object.values(value).forEach(visit)
      }
    }
    visit(node)
    const columns = [...found]
    this.reads.set(node, columns)
    return columns
  }

  // -- The walk -----------------------------------------------------------------------------------

  private derive(node: object, key: string, make: () => Node): Node {
    let made = this.derived.get(node)
    if (!made) this.derived.set(node, (made = new Map()))
    const existing = made.get(key)
    if (existing) return existing
    const result = make()
    made.set(key, result)
    return result
  }

  /** The walk's reading of a statement where each column is what `kinds` says, never or always NULL. */
  private ask(
    statement: Node,
    item: Case,
    kindOf: (column: string) => 'never' | 'always' | 'unknown',
  ): EmbeddedStatement | null {
    const columns = this.columnsIn(statement)
    const facts = columns.map((column) => {
      const type = this.columnType(item, column)
      const kind = kindOf(column)
      // No constant is a NULL of a NOT NULL domain: the cast that would make it one refuses it.
      const writable = kind !== 'always' || type === null || !this.isNotNullDomain(type)
      return [column, writable ? kind : 'unknown', type] as const
    })
    const key = JSON.stringify(facts)
    let answers = this.answers.get(statement)
    if (!answers) this.answers.set(statement, (answers = new Map()))
    const cached = answers.get(key)
    if (cached !== undefined) return cached
    if (++this.steps > this.maximumSteps) throw new BudgetExceeded()
    const typeOf = new Map(facts.map(([column, , type]) => [column, type]))
    const absent = new Set(facts.filter(([, kind]) => kind === 'always').map(([column]) => column))
    const present = new Set(facts.filter(([, kind]) => kind === 'never').map(([column]) => column))
    let answer: EmbeddedStatement | null
    try {
      answer = inferEmbeddedStatement(
        absent.size === 0 ? statement : (withNulls(statement, absent, typeOf) as Node),
        variablesFrom,
        this.overlay(typeOf, present),
      )
    } catch (error) {
      if (!(error instanceof UnsupportedNodeError || error instanceof NestingTooDeepError))
        throw error
      answer = null
    }
    answers.set(key, answer)
    return answer
  }

  private overlay(
    types: ReadonlyMap<string, string | null>,
    present: ReadonlySet<string>,
  ): NullabilityCatalog {
    const { catalog, created } = this
    const own = <T>(schema: string, answer: () => T, otherwise: () => T): T =>
      schema === VARIABLES ? answer() : otherwise()
    const columns = [...types.keys(), PRESENT_COLUMN, UNKNOWN_COLUMN]
    const overlay: Partial<NullabilityCatalog> = {
      resolveTable: (schema, name) => {
        if (schema === undefined && name === VARIABLES)
          return { kind: 'table', schema: VARIABLES, name: VARIABLES, columns }
        if ((schema === undefined && created.has(name)) || schema === 'pg_temp')
          return { kind: 'table', schema: 'pg_temp', name, columns: [] }
        return catalog.resolveTable(schema, name)
      },
      resolveColumnNotNull: (schema, table, column) =>
        own(
          schema,
          () => present.has(column),
          () => catalog.resolveColumnNotNull(schema, table, column),
        ),
      resolveColumnNotNullTree: (schema, table, column) =>
        own(
          schema,
          () => present.has(column),
          () => catalog.resolveColumnNotNullTree(schema, table, column),
        ),
      resolveColumnTypeName: (schema, table, column) =>
        own(
          schema,
          () => types.get(column) ?? null,
          () => catalog.resolveColumnTypeName(schema, table, column),
        ),
      // A cast from a type that is not known, or by a function a deployment gives, may be one that
      // answers NULL.
      resolveCastTotality: (sources, target) => {
        const totality = catalog.resolveCastTotality(sources, target)
        if (totality !== 'unknown') return totality
        return (sources ?? [null]).some((source) => this.castMayAnswerNull(source, target))
          ? 'nullable'
          : 'unknown'
      },
    }
    return Object.assign(Object.create(catalog) as NullabilityCatalog, overlay)
  }

  // A type as the parser or the catalog spells it, under the name `nullableCasts` has it by.
  private canonical(type: string): string {
    return type.includes('.') ? bareName(type) : (this.types.printed(type).name ?? type)
  }

  // -- Values -------------------------------------------------------------------------------------

  /** Where an output of a statement is NULL, for the case. */
  private nullness(statement: Node, item: Case, index: number, reads: readonly string[]): Nullness {
    const kinds = (from: Case, assumed: ReadonlySet<string>) => (column: string) => {
      const { kind } = this.columnScalar(from, column).nullness
      return assumed.has(column) ? 'never' : kind === 'arguments' ? 'unknown' : kind
    }
    const none = new Set<string>()
    const answer = this.ask(statement, item, kinds(item, none))?.outputs[index]
    if (!answer) return UNKNOWN
    if (answer.notNull) return NEVER
    if (answer.alwaysNull) return { kind: 'always' }
    const conditional = reads.flatMap((column) => {
      const { nullness } = this.columnScalar(item, column)
      return nullness.kind === 'arguments' ? [{ column, of: nullness.of }] : []
    })
    if (conditional.length === 0) return UNKNOWN
    const suffices = (assumed: ReadonlySet<string>) =>
      this.ask(statement, item, kinds(item, assumed))?.outputs[index]?.notNull === true
    const assumed = new Set(conditional.map(({ column }) => column))
    if (!suffices(assumed)) return UNKNOWN
    if (assumed.size <= MAXIMUM_TRIED)
      for (const { column } of conditional) {
        assumed.delete(column)
        if (assumed.size === 0 || !suffices(assumed)) assumed.add(column)
      }
    const of = [
      ...new Set(conditional.flatMap((entry) => (assumed.has(entry.column) ? entry.of : []))),
    ].sort((left, right) => left - right)
    const exact = of.every((argument) => {
      const without = withArgument(item, argument, 'null')
      return (
        !without ||
        this.ask(statement, without, kinds(without, none))?.outputs[index]?.alwaysNull === true
      )
    })
    return { kind: 'arguments', of, exact }
  }

  /** The values an expression can have, where they are constants, as texts of its type. */
  private literals(node: unknown, item: Case): readonly string[] | null {
    if (!isObject(node)) return null
    const value = constant(node)
    if (value) return value === 'null' ? [] : [value.text]
    const column = variableColumn(node)
    if (column !== null) return this.columnScalar(item, column).literals
    const all = (nodes: readonly unknown[]): readonly string[] | null => {
      const sets = nodes.map((each) => this.literals(each, item))
      return sets.every((set) => set !== null) ? [...new Set(sets.flat())].sort() : null
    }
    if ('CoalesceExpr' in node) return all(list((node['CoalesceExpr'] as Fields)['args']))
    if ('CaseExpr' in node) {
      const { args, defresult } = node['CaseExpr'] as Fields
      return all([
        ...list(args).map((arm) => (arm as { CaseWhen?: Fields }).CaseWhen?.['result']),
        ...(defresult ? [defresult] : []),
      ])
    }
    if ('TypeCast' in node) {
      const { arg } = node['TypeCast'] as Fields
      const literals = this.literals(arg, item)
      return literals && this.types.fitted(literals, this.castType(node))
    }
    return null
  }

  /** The type a cast is to. */
  castType(node: Fields): VariableType {
    const type = (node['TypeCast'] as { typeName?: Fields }).typeName
    const names = list(type?.['names']).map((name) => string(name) ?? '')
    const array = list(type?.['arrayBounds']).length > 0
    const quoted = names.map((name) => `"${name.replaceAll('"', '""')}"`).join('.')
    const modifiers = list(type?.['typmods'])
    const limit = modifiers.length === 1 ? constant(modifiers[0]) : null
    const read = this.types.printed(quoted + (array ? '[]' : ''))
    return read.kind === 'scalar' && limit !== null
      ? { ...read, limit: limit === 'null' ? 0 : Number(limit.text) }
      : read
  }

  private statementFor(node: Node): Node {
    return this.derive(
      node,
      'value',
      () => ({ SelectStmt: { ...emptySelect, targetList: [targetOf(node)] } }) as unknown as Node,
    )
  }

  /**
   * The values of an expression on the ways of a case, split where the expression itself chooses
   * by what the variables hold.
   */
  values(node: Node, item: Case): readonly Evaluated[] {
    const split = this.splitValues(node, item)
    if (split && split.length <= MAX_CASES) return split
    return [{ item, value: this.value(node, item), type: this.valueType(node, item) }]
  }

  private value(node: Node, item: Case): Scalar {
    const column = variableColumn(node)
    if (column !== null) return this.columnScalar(item, column)
    const value = constant(node)
    if (value === 'null') return NULL_SCALAR
    if (value) return { nullness: NEVER, literals: [value.text] }
    return {
      nullness: this.nullness(this.statementFor(node), item, 0, this.columnsIn(node)),
      literals: this.literals(node, item),
    }
  }

  private valueType(node: Node, item: Case): string | null {
    const column = variableColumn(node)
    if (column !== null) return this.columnType(item, column)
    const answer = this.ask(this.statementFor(node), item, (name) => {
      const { kind } = this.columnScalar(item, name).nullness
      return kind === 'arguments' ? 'unknown' : kind
    })
    return answer?.types[0] ?? null
  }

  private splitValues(node: Node, item: Case): readonly Evaluated[] | null {
    if (!isObject(node)) return null
    if ('CaseExpr' in node) {
      const expression = node['CaseExpr'] as { arg?: Node; args?: unknown; defresult?: Node }
      if (expression.arg && variableColumn(expression.arg) === null) return null
      const results: Evaluated[] = []
      let rest: readonly Case[] = [item]
      for (const arm of list(expression.args)) {
        const when = (arm as { CaseWhen?: { expr?: Node; result?: Node } }).CaseWhen
        if (!when?.expr || !when.result) return null
        const test = expression.arg
          ? this.derive(arm as object, 'test', () => equality(expression.arg!, when.expr!))
          : when.expr
        results.push(
          ...rest
            .flatMap((from) => this.refine(test, from, 'true'))
            .flatMap((from) => this.values(when.result!, from)),
        )
        rest = rest.flatMap((from) => this.refineNot(test, from))
        if (results.length > MAX_CASES || rest.length > MAX_CASES) return null
      }
      results.push(
        ...rest.flatMap((from) =>
          expression.defresult
            ? this.values(expression.defresult, from)
            : [{ item: from, value: NULL_SCALAR, type: null }],
        ),
      )
      return results
    }
    if ('CoalesceExpr' in node) {
      const results: Evaluated[] = []
      let rest: readonly Case[] = [item]
      for (const arg of list((node['CoalesceExpr'] as Fields)['args']) as Node[]) {
        if (rest.length === 0) break
        const column = variableColumn(arg)
        const next: Case[] = []
        for (const from of rest)
          for (const each of this.values(arg, from)) {
            if (each.value.nullness.kind === 'never') results.push(each)
            else if (each.value.nullness.kind === 'always') next.push(each.item)
            else if (column !== null) {
              const type = each.type
              for (const present of this.present(each.item, column))
                results.push({ item: present, value: this.columnScalar(present, column), type })
              next.push(...this.absent(each.item, column))
            } else {
              results.push({ ...each, value: { ...each.value, nullness: NEVER } })
              next.push(each.item)
            }
          }
        rest = next
        if (results.length > MAX_CASES || rest.length > MAX_CASES) return null
      }
      return [...results, ...rest.map((from) => ({ item: from, value: NULL_SCALAR, type: null }))]
    }
    if ('TypeCast' in node) {
      const { arg } = node['TypeCast'] as { arg?: Node }
      if (!arg || !isObject(arg) || !('CaseExpr' in arg || 'CoalesceExpr' in arg)) return null
      const target = this.castType(node)
      if (target.kind !== 'scalar' || target.name === null) return null
      return (
        this.splitValues(arg, item)?.map((each) => ({
          item: each.item,
          value: this.assigned(each.value, each.type, target),
          type: target.name,
        })) ?? null
      )
    }
    if (this.splitsByTruth(node))
      return [
        ...this.refine(node, item, 'true').map((from) => truthValue(from, 'true')),
        ...this.refine(node, item, 'false').map((from) => truthValue(from, 'false')),
        ...this.refine(node, item, 'null').map((from) => ({
          item: from,
          value: NULL_SCALAR,
          type: 'boolean',
        })),
      ]
    return null
  }

  // A test of one variable, whose answer tells what the variable holds.
  private splitsByTruth(node: Fields): boolean {
    if ('NullTest' in node) return variableColumn((node['NullTest'] as Fields)['arg']) !== null
    if ('BoolExpr' in node)
      return list((node['BoolExpr'] as Fields)['args']).every(
        (arg) => isObject(arg) && (variableColumn(arg) !== null || this.splitsByTruth(arg)),
      )
    return this.comparison(node) !== null
  }

  /** A value put into a variable of a type, from an expression of `source`, null where not known. */
  assigned(value: Scalar, source: string | null, target: VariableType): Scalar {
    if (value.nullness.kind === 'always') return NULL_SCALAR
    return {
      nullness: this.refusesNull(source, target.name)
        ? NEVER
        : this.castMayAnswerNull(source, target.name)
          ? UNKNOWN
          : value.nullness,
      literals: value.literals && this.types.fitted(value.literals, target),
    }
  }

  // A NOT NULL domain is checked where a value of another type is converted to it. One of the domain
  // itself is not checked again, and may be NULL.
  private refusesNull(source: string | null, target: string | null): boolean {
    if (source === null || target === null || !this.isNotNullDomain(target)) return false
    const from = this.types.printed(source).name
    return from !== null && !sameTypeName(from, target)
  }

  private isNotNullDomain(type: string): boolean {
    const { schema, name } = splitQualifiedName(type)
    return !type.endsWith('[]') && this.catalog.isNotNullDomainByName(schema, name)
  }

  private castMayAnswerNull(source: string | null, target: string | null): boolean {
    if (target === null) return true
    if (source === target) return false
    const into = [target, this.baseOf(target)].map((type) => this.canonical(type))
    if (source === null) return into.some((to) => this.nullableTargets.has(to))
    return [source, this.baseOf(source)].some((from) =>
      into.some((to) => this.nullableCasts.has(`${this.canonical(from)}->${to}`)),
    )
  }

  private baseOf(type: string): string {
    let current = type
    for (;;) {
      const { schema, name } = splitQualifiedName(current)
      const base =
        schema === undefined || current.endsWith('[]')
          ? null
          : this.catalog.resolveDomainBaseTypeName(schema, name)
      if (base === null || base === current) return current.replace(/\(\d+(,\s*-?\d+)?\)$/u, '')
      current = base
    }
  }

  // -- Rows ---------------------------------------------------------------------------------------

  /** The rows a query gives, in cases, and whether it gives at least one. */
  rows(
    statement: Node,
    item: Case,
  ): { readonly cases: readonly RowCase[]; readonly certain: boolean } {
    const select = (statement as { SelectStmt?: Fields }).SelectStmt
    if (select && select['larg'] && select['op'] === 'SETOP_UNION' && !select['withClause']) {
      const arms = [select['larg'], select['rarg']].map((arm, index) =>
        this.rows(
          this.derive(select, `arm${index}`, () => ({ SelectStmt: arm }) as unknown as Node),
          item,
        ),
      )
      const names = arms[0]!.cases[0]?.columns?.map((column) => column.name)
      const cases = arms.flatMap((arm) => arm.cases)
      // An arm gives the values, the first one the names, and both the types.
      const width = names?.length
      const known = cases.every((each) => each.columns?.length === width)
      const types = known
        ? names!.map((_, index) => {
            const each = new Set(cases.map((row) => row.columns![index]!.type))
            return each.size === 1 ? [...each][0]! : null
          })
        : []
      return {
        cases: cases.map((row) => ({
          item: row.item,
          columns: known
            ? row.columns!.map((column, index) => ({
                ...column,
                name: names![index]!,
                type: types[index]!,
              }))
            : null,
        })),
        certain: !select['limitCount'] && !select['limitOffset'] && arms.some((arm) => arm.certain),
      }
    }
    const values = list(select?.['valuesLists'])
    if (select && values.length > 0) {
      const cases = values.flatMap((row, index) => {
        const items = list((row as { List?: Fields }).List?.['items'])
        const rowSelect = this.derive(
          select,
          `row${index}`,
          () =>
            ({
              SelectStmt: {
                ...emptySelect,
                targetList: items.map((value, at) => ({
                  ResTarget: { name: `column${at + 1}`, val: value },
                })),
              },
            }) as unknown as Node,
        )
        return this.rows(rowSelect, item).cases
      })
      return { cases, certain: !select['limitCount'] && !select['limitOffset'] }
    }
    if (select && isBare(select)) {
      const single = this.bareRow(select, item)
      if (single) return single
    }
    return this.walkedRows(statement, item)
  }

  /** Whether a statement gives a row whatever the variables hold. */
  givesRow(statement: Node, item: Case): boolean {
    return this.ask(statement, item, () => 'unknown')?.returnsRow === true
  }

  // A SELECT of expressions over the variables alone: one row, or none where its WHERE says so.
  private bareRow(
    select: Fields,
    item: Case,
  ): { readonly cases: readonly RowCase[]; readonly certain: boolean } | null {
    const targets = list(select['targetList']).map(
      (target) => (target as { ResTarget?: { name?: string; val?: Node } }).ResTarget,
    )
    if (targets.length === 0 || targets.some((target) => !target?.val || isStar(target.val)))
      return null
    const where = select['whereClause'] as Node | undefined
    const statement = this.derive(select, 'unfiltered', () => {
      const { whereClause: _, ...rest } = select
      return { SelectStmt: rest } as unknown as Node
    })
    // A set-returning call gives any number of rows, and pads beside another.
    if (!this.givesRow(statement, item)) return null
    let cases: { item: Case; columns: OutputColumn[] }[] = (
      where ? this.refine(where, item, 'true') : [item]
    ).map((from) => ({ item: from, columns: [] }))
    for (const target of targets) {
      const next = cases.flatMap((row) =>
        this.values(target!.val!, row.item).map(({ item: from, value, type }) => ({
          item: from,
          columns: [...row.columns, { name: target!.name ?? '', type, value }],
        })),
      )
      cases =
        next.length <= 2 * MAX_CASES
          ? next
          : cases.map((row) => ({
              item: row.item,
              columns: [
                ...row.columns,
                {
                  name: target!.name ?? '',
                  type: this.valueType(target!.val!, row.item),
                  value: this.value(target!.val!, row.item),
                },
              ],
            }))
    }
    return { cases, certain: !where }
  }

  private walkedRows(
    statement: Node,
    item: Case,
  ): { readonly cases: readonly RowCase[]; readonly certain: boolean } {
    const answer = this.ask(statement, item, (column) => {
      const { kind } = this.columnScalar(item, column).nullness
      return kind === 'arguments' ? 'unknown' : kind
    })
    if (!answer) return { cases: [{ item, columns: null }], certain: false }
    const [kind, body] = Object.entries(statement)[0] as [string, Fields]
    const targets =
      kind === 'SelectStmt'
        ? body['larg']
          ? []
          : list(body['targetList'])
        : list((body['returningClause'] as Fields | undefined)?.['exprs'])
    const written = targets.map(
      (target) => (target as { ResTarget?: { val?: Node } }).ResTarget?.val,
    )
    const placed =
      written.length === answer.outputs.length && !written.some((value) => !value || isStar(value))
    const reads = this.columnsIn(statement)
    const columns = answer.outputs.map((output, index): OutputColumn => {
      const target = placed ? written[index]! : null
      const column = target && variableColumn(target)
      if (column) {
        return {
          name: output.name,
          type: this.columnType(item, column),
          value: this.columnScalar(item, column),
        }
      }
      return {
        name: output.name,
        type: answer.types[index] ?? (target ? this.targetType(target, kind, body) : null),
        value: {
          nullness: output.notNull
            ? NEVER
            : this.nullness(statement, item, index, target ? this.columnsIn(target) : reads),
          literals: target ? this.literals(target, item) : null,
        },
      }
    })
    const starred = this.starTypes(kind, body, targets.length, columns)
    const split = answer.presenceGroups.reduce<OutputColumn[][]>(
      (rows, group) =>
        rows.length >= MAX_CASES
          ? rows
          : rows.flatMap((row) => [
              row.map((column, index) =>
                group.columns.includes(index) ? { ...column, value: NULL_SCALAR } : column,
              ),
              row.map((column, index) =>
                group.discriminants.includes(index) && column.value.nullness.kind !== 'always'
                  ? { ...column, value: { ...column.value, nullness: NEVER } }
                  : column,
              ),
            ]),
      [starred],
    )
    return { cases: split.map((row) => ({ item, columns: row })), certain: answer.returnsRow }
  }

  // A column of the relation a statement writes, by its name in the RETURNING list.
  private targetType(target: unknown, kind: string, body: Fields): string | null {
    if (kind === 'SelectStmt') return null
    const fields = list((target as { ColumnRef?: Fields }).ColumnRef?.['fields']).map(string)
    const name = fields.at(-1)
    const relation = body['relation'] as Fields | undefined
    if (name === undefined || !relation || list(body['fromClause']).length > 0) return null
    if (list(body['usingClause']).length > 0 || body['sourceRelation']) return null
    return this.relationColumnType(relation, name)
  }

  private relationColumnType(relation: Fields, column: string): string | null {
    const schema = relation['schemaname'] as string | undefined
    const name = String(relation['relname'])
    if (schema === undefined && this.created.has(name)) return null
    const table = this.catalog.resolveTable(schema, name)
    const type = table && this.catalog.resolveColumnTypeName(table.schema, table.name, column)
    return type ? this.types.printed(type).name : null
  }

  // The types behind a lone star over one table.
  private starTypes(
    kind: string,
    body: Fields,
    targets: number,
    columns: readonly OutputColumn[],
  ): OutputColumn[] {
    const from = list(body['fromClause'])
    const relation = (
      kind === 'SelectStmt'
        ? from.length === 1
          ? (from[0] as { RangeVar?: Fields }).RangeVar
          : undefined
        : from.length === 0 && !body['usingClause'] && !body['sourceRelation']
          ? body['relation']
          : undefined
    ) as Fields | undefined
    if (
      !relation ||
      targets !== 1 ||
      body['withClause'] ||
      (relation['alias'] && isObject(relation['alias']) && relation['alias']['colnames'])
    )
      return [...columns]
    return columns.map((column) => ({
      ...column,
      type: column.type ?? this.relationColumnType(relation, column.name),
    }))
  }

  // -- Conditions ---------------------------------------------------------------------------------

  /** The case where a condition is false or NULL. */
  refineNot(node: Node, item: Case): readonly Case[] {
    return [...this.refine(node, item, 'false'), ...this.refine(node, item, 'null')]
  }

  /** What is known where a condition has a truth value; nothing where it cannot have it. */
  refine(node: Node, item: Case, truth: Truth): readonly Case[] {
    const fields = node as unknown as Fields
    const value = constant(node)
    if (value === 'null') return truth === 'null' ? [item] : []
    if (value && !value.quoted) return value.text === truth ? [item] : []
    const column = variableColumn(node)
    if (column !== null) return this.refineVariable(column, item, truth)
    if ('BoolExpr' in fields) {
      const { boolop, args } = fields['BoolExpr'] as { boolop?: string; args?: Node[] }
      return this.refineConnective(boolop ?? '', args ?? [], item, truth)
    }
    if ('NullTest' in fields) {
      const { arg, nulltesttype } = fields['NullTest'] as { arg?: Node; nulltesttype?: string }
      if (truth === 'null' || !arg) return []
      const absent = (nulltesttype === 'IS_NULL') === (truth === 'true')
      return this.refineNull(arg, item, absent) ?? this.refineAtom(node, item, truth)
    }
    if ('BooleanTest' in fields) {
      const { arg, booltesttype } = fields['BooleanTest'] as { arg?: Node; booltesttype?: string }
      const asked = /^IS_(NOT_)?(TRUE|FALSE|UNKNOWN)$/u.exec(booltesttype ?? '')
      if (!asked || !arg) return this.refineAtom(node, item, truth)
      if (truth === 'null') return []
      const of: Truth = asked[2] === 'UNKNOWN' ? 'null' : (asked[2]!.toLowerCase() as Truth)
      const holds = (asked[1] === undefined) === (truth === 'true')
      const truths = (['true', 'false', 'null'] as const).filter((each) => (each === of) === holds)
      return truths.flatMap((each) => this.refine(arg, item, each))
    }
    const comparison = this.comparison(fields)
    if (comparison) return this.refineComparison(comparison, item, truth)
    return this.refineAtom(node, item, truth)
  }

  private refineConnective(
    operator: string,
    args: readonly Node[],
    item: Case,
    truth: Truth,
  ): readonly Case[] {
    if (operator === 'NOT_EXPR') {
      const opposite = truth === 'true' ? 'false' : truth === 'false' ? 'true' : 'null'
      return args[0] ? this.refine(args[0], item, opposite) : [item]
    }
    // AND is true where all are; OR is false where all are.
    const all: Truth = operator === 'AND_EXPR' ? 'true' : 'false'
    const each = (from: readonly Case[], arg: Node, of: Truth) =>
      from.flatMap((one) => this.refine(arg, one, of))
    if (truth === all)
      return args.reduce<readonly Case[]>((from, arg) => each(from, arg, all), [item])
    if (truth === 'null') {
      let [without, having]: [readonly Case[], readonly Case[]] = [[item], []]
      for (const arg of args) {
        having = [
          ...each(without, arg, 'null'),
          ...each(having, arg, all),
          ...each(having, arg, 'null'),
        ]
        without = each(without, arg, all)
        if (having.length > MAX_CASES || without.length > MAX_CASES) return [item]
      }
      return having
    }
    const cases: Case[] = []
    let before: readonly Case[] = [item]
    for (const arg of args) {
      cases.push(...each(before, arg, truth))
      before = [...each(before, arg, all), ...each(before, arg, 'null')]
      if (before.length > MAX_CASES) return [item]
    }
    return this.limited(cases, item)
  }

  // More cases than are kept say no more than the one they come from.
  private limited(cases: readonly Case[], item: Case): readonly Case[] {
    return cases.length > MAX_CASES ? [item] : cases
  }

  private refineVariable(column: string, item: Case, truth: Truth): readonly Case[] {
    if (truth === 'null') return this.absent(item, column)
    return this.present(item, column).flatMap((from) =>
      this.columnType(from, column) === 'boolean'
        ? this.among(from, column, (text) => text === truth, truth)
        : [from],
    )
  }

  private refineNull(arg: Node, item: Case, absent: boolean): readonly Case[] | null {
    const column = variableColumn(arg)
    if (column === null) return null
    // A row whose fields are NULL is NULL to the test and not to anything else, and one with some
    // of them NULL is neither.
    const type = this.columnType(item, column)
    if (type === null || this.types.printed(type).kind === 'row')
      return absent ? [item] : this.present(item, column)
    return absent ? this.absent(item, column) : this.present(item, column)
  }

  /** The case with a variable not NULL. */
  private present(item: Case, column: string): readonly Case[] {
    const { nullness, literals } = this.columnScalar(item, column)
    if (nullness.kind === 'always' || literals?.length === 0) return []
    const variable = settable(item, column)
    if (nullness.kind === 'never' || !variable) return [item]
    let from: Case | null = withScalar(item, variable, { nullness: NEVER, literals })
    if (nullness.kind === 'arguments' && nullness.exact)
      for (const argument of nullness.of) from &&= withArgument(from, argument, 'not-null')
    return from ? [from] : []
  }

  /** The cases with a variable NULL. */
  private absent(item: Case, column: string): readonly Case[] {
    const { nullness } = this.columnScalar(item, column)
    if (nullness.kind === 'never') return []
    const variable = settable(item, column)
    if (nullness.kind === 'always' || !variable) return [item]
    const from = withScalar(item, variable, NULL_SCALAR)
    if (nullness.kind !== 'arguments' || nullness.of.length > 3) return [from]
    return nullness.of.flatMap((argument) => withArgument(from, argument, 'null') ?? [])
  }

  // The case with a value among those `keep` takes, or `certain` where none were known.
  private among(
    item: Case,
    column: string,
    keep: (text: string) => boolean,
    certain: string | null,
  ): readonly Case[] {
    const variable = settable(item, column)
    if (!variable) return [item]
    const { nullness, literals } = this.columnScalar(item, column)
    if (!literals)
      return certain === null
        ? [item]
        : [withScalar(item, variable, { nullness, literals: [certain] })]
    const kept = literals.filter(keep)
    if (kept.length === 0) return []
    return kept.length === literals.length
      ? [item]
      : [withScalar(item, variable, { nullness, literals: kept })]
  }

  /**
   * A comparison of a variable with constants whose answer tells which of them it is: `=`, `<>`,
   * IN, NOT IN and IS [NOT] DISTINCT FROM.
   */
  private comparison(node: Fields): {
    column: string
    values: readonly string[]
    withNull: boolean
    negated: boolean
    distinct: boolean
    /** The type each constant is cast to, null for one written without. */
    casts: readonly (string | null)[]
  } | null {
    const expression = node['A_Expr'] as
      { kind?: string; name?: unknown; lexpr?: unknown; rexpr?: unknown } | undefined
    if (!expression) return null
    const names = list(expression.name).map(string)
    const operator = names.length === 1 ? names[0] : undefined
    if (operator !== '=' && operator !== '<>') return null
    let [left, right] = [expression.lexpr, expression.rexpr]
    if (variableColumn(left) === null) [left, right] = [right, left]
    const column = variableColumn(left)
    if (column === null) return null
    const kind = expression.kind
    if (kind === 'AEXPR_IN' && left !== expression.lexpr) return null
    if (!['AEXPR_OP', 'AEXPR_IN', 'AEXPR_DISTINCT', 'AEXPR_NOT_DISTINCT'].includes(kind ?? ''))
      return null
    const items =
      kind === 'AEXPR_IN'
        ? list((right as { List?: Fields } | undefined)?.List?.['items'])
        : [right]
    const written = items.map((item) =>
      isObject(item) && 'TypeCast' in item
        ? { value: (item['TypeCast'] as Fields)['arg'], cast: this.castType(item).name ?? '' }
        : { value: item, cast: null },
    )
    const constants = written.map(({ value }) => constantText(value))
    if (constants.length === 0 || constants.some((each) => each === null)) return null
    return {
      column,
      values: constants.filter((each): each is string => each !== null && each !== NULL_TEXT),
      withNull: constants.includes(NULL_TEXT),
      negated: kind === 'AEXPR_DISTINCT' || (kind !== 'AEXPR_NOT_DISTINCT' && operator === '<>'),
      distinct: kind === 'AEXPR_DISTINCT' || kind === 'AEXPR_NOT_DISTINCT',
      casts: written.map(({ cast }) => cast),
    }
  }

  private refineComparison(
    comparison: NonNullable<ReturnType<ExpressionReader['comparison']>>,
    item: Case,
    truth: Truth,
  ): readonly Case[] {
    const { column, values, withNull, negated, distinct, casts } = comparison
    const equal = negated
      ? truth === 'true'
        ? 'false'
        : truth === 'false'
          ? 'true'
          : truth
      : truth
    if (distinct) {
      if (truth === 'null') return []
      if (withNull) return equal === 'true' ? this.absent(item, column) : this.present(item, column)
    }
    if (equal === 'null') return withNull ? [item] : this.absent(item, column)
    const type = this.columnType(item, column)
    const kind = this.types.literalKind(type)
    const usual =
      kind !== null &&
      casts.every((cast) => cast === null || cast === type) &&
      !this.equalityOf.has(type) &&
      !this.equalityOf.has(this.baseOf(type!)) &&
      this.types.fitted(values, { kind: 'scalar', name: type, limit: null }) !== null
    const settled = usual ? values : null
    // Texts a collation takes for equal are one to it.
    const exact = kind?.kind !== 'text' || !this.collated
    if (equal === 'true')
      return this.present(item, column).flatMap((from) => {
        if (!settled) return [from]
        const may = (text: string) =>
          settled.some((value) => value === text || (!exact && !apart(value, text)))
        const known = this.columnScalar(from, column).literals
        if (known || (exact && settled.length === 1))
          return this.among(from, column, may, exact ? settled[0]! : null)
        const variable = settable(from, column)
        return exact && variable
          ? [withScalar(from, variable, { nullness: NEVER, literals: [...settled].sort() })]
          : [from]
      })
    // Not equal: false for a value, and with IS DISTINCT FROM so for NULL.
    if (withNull && !distinct) return []
    const others = this.present(item, column).flatMap((from) =>
      settled ? this.among(from, column, (text) => !settled.includes(text), null) : [from],
    )
    return distinct ? [...others, ...this.absent(item, column)] : others
  }

  /** A condition of any other form, by the walk: which variables it needs not NULL. */
  private refineAtom(node: Node, item: Case, truth: Truth): readonly Case[] {
    const { nullness } = this.value(node, item)
    if (truth === 'null') return nullness.kind === 'never' ? [] : [item]
    if (nullness.kind === 'always') return []
    const open = this.columnsIn(node).filter((column) => {
      const { kind } = this.columnScalar(item, column).nullness
      return columnVariable(column) !== null && (kind === 'unknown' || kind === 'arguments')
    })
    if (open.length === 0) return [item]
    const statement = this.derive(
      node,
      `${truth}:${open.join()}`,
      () =>
        ({
          SelectStmt: {
            ...emptySelect,
            targetList: open.map((column) => targetOf(columnNode(column))),
            fromClause: variablesItem,
            whereClause:
              truth === 'true' ? node : { BoolExpr: { boolop: 'NOT_EXPR', args: [node] } },
          },
        }) as unknown as Node,
    )
    const answer = this.ask(statement, item, (column) => {
      const { kind } = this.columnScalar(item, column).nullness
      return kind === 'arguments' ? 'unknown' : kind
    })
    return open.reduce<readonly Case[]>(
      (cases, column, index) =>
        answer?.outputs[index]?.notNull
          ? cases.flatMap((from) => this.present(from, column))
          : cases,
      [item],
    )
  }
}

const NULL_TEXT = '\0'

// The variable of a column whose value a case can be told, which a whole record is not.
const settable = (item: Case, column: string): VariableColumn | null => {
  const variable = columnVariable(column)
  return variable?.field === null && isRow(item.values[variable.slot]!) ? null : variable
}

function constantText(node: unknown): string | null {
  const value = constant(node)
  if (value) return value === 'null' ? NULL_TEXT : value.text
  return null
}

const bareName = (type: string): string => {
  const { schema, name } = splitQualifiedName(type)
  return schema === undefined ? type : `${schema}.${name}`
}

const truthValue = (item: Case, truth: 'true' | 'false'): Evaluated => ({
  item,
  value: { nullness: NEVER, literals: [truth] },
  type: 'boolean',
})

const columnNode = (column: string): Node =>
  ({
    ColumnRef: { fields: [{ String: { sval: VARIABLES } }, { String: { sval: column } }] },
  }) as unknown as Node

const equality = (left: Node, right: Node): Node =>
  ({
    A_Expr: { kind: 'AEXPR_OP', name: [{ String: { sval: '=' } }], lexpr: left, rexpr: right },
  }) as unknown as Node

/** The case with a variable, or a field of a record, holding a value. */
export function withScalar(item: Case, { slot, field }: VariableColumn, value: Scalar): Case {
  const values: Value[] = [...item.values]
  const current = values[slot]!
  if (field === null) values[slot] = value
  else if (isRow(current) && current.fields)
    values[slot] = {
      fields: current.fields.map((each, index) => (index === field ? { ...each, value } : each)),
    }
  return { arguments: item.arguments, values }
}

const typeNames = new Map<string, unknown>()

function typeNameNode(type: string): unknown {
  const cached = typeNames.get(type)
  if (cached) return cached
  const statement = statementOf(`SELECT NULL::${type}`) as { SelectStmt: Fields }
  const target = list(statement.SelectStmt['targetList'])[0] as { ResTarget: { val: Fields } }
  const node = (target.ResTarget.val['TypeCast'] as Fields)['typeName']
  typeNames.set(type, node)
  return node
}

// The tree with each of the columns replaced by a NULL of its type.
function withNulls(
  node: unknown,
  columns: ReadonlySet<string>,
  types: ReadonlyMap<string, string | null>,
): unknown {
  if (Array.isArray(node)) return node.map((item) => withNulls(item, columns, types))
  if (!isObject(node)) return node
  const column = variableColumn(node)
  if (column !== null) {
    if (!columns.has(column)) return node
    const type = types.get(column) ?? null
    const empty = { A_Const: { isnull: true } }
    return type !== null && parsedTypeName(type) !== null
      ? { TypeCast: { arg: empty, typeName: typeNameNode(type) } }
      : empty
  }
  return Object.fromEntries(
    Object.entries(node).map(([key, value]) => [key, withNulls(value, columns, types)]),
  )
}
