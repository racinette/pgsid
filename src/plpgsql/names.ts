import type { Node } from 'libpg-query'
import { figureColumnName } from '../query/column-names.js'
import { callShape } from '../query/function-columns.js'
import type { NullabilityCatalog } from '../query/types.js'
import { lookupName, type Binding, type Names } from './tree.js'
import type { VariableConflict } from './declarations.js'

type Fields = Record<string, unknown>

/** The relation the variables of a body are columns of, where a statement of it is read. */
export const VARIABLES = 'pgsid_variables'

/** A variable, or a field of a record by its place. */
export interface VariableColumn {
  readonly slot: number
  readonly field: number | null
}

/** What is known of the relations a body creates itself, whose columns the catalog lacks. */
export interface CreatedRelations {
  /** Whether an unqualified name may be one of them. */
  has(name: string): boolean
}

export interface BoundStatement {
  readonly statement: Node
  /** Whether a star stands for columns that are not known. */
  readonly openStar: boolean
}

export const PRESENT_COLUMN = 'present'
export const UNKNOWN_COLUMN = 'unknown'

const SYSTEM_COLUMNS = ['ctid', 'tableoid', 'xmin', 'xmax', 'cmin', 'cmax']

const isObject = (value: unknown): value is Fields => !!value && typeof value === 'object'
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : [])
const string = (value: unknown): string | undefined =>
  (value as { String?: { sval?: string } } | undefined)?.String?.sval

const columnRef = (column: string): Fields => ({
  ColumnRef: { fields: [{ String: { sval: VARIABLES } }, { String: { sval: column } }] },
})

const columnName = ({ slot, field }: VariableColumn): string =>
  field === null ? `s${slot}` : `s${slot}_${field}`

/** The variable a column of the variables' relation stands for, or null for the unknown value. */
export function columnVariable(column: string): VariableColumn | null {
  const match = /^s(\d+)(?:_(\d+))?$/u.exec(column)
  return match
    ? { slot: Number(match[1]), field: match[2] === undefined ? null : Number(match[2]) }
    : null
}

/** The column of the variables' relation that a node is, or null for any other node. */
export function variableColumn(node: unknown): string | null {
  const fields = list((node as { ColumnRef?: { fields?: unknown } } | undefined)?.ColumnRef?.fields)
  return fields.length === 2 && string(fields[0]) === VARIABLES ? (string(fields[1]) ?? null) : null
}

/** The names a statement's own relations give the expressions in it. */
interface Visible {
  readonly columns: ReadonlySet<string>
  readonly relations: ReadonlySet<string>
  /** Whether a relation has columns that are not known. */
  readonly open: boolean
  readonly ctes: ReadonlyMap<
    string,
    { readonly columns: readonly string[]; readonly open: boolean }
  >
}

const NOTHING_VISIBLE: Visible = {
  columns: new Set(),
  relations: new Set(),
  open: false,
  ctes: new Map(),
}

/**
 * Binds the names of a statement as PL/pgSQL does: a name that is a variable's and no column's of
 * the statement becomes a column of the variables' relation. A name that is both is an error by
 * default and otherwise the one the directive says; where that is not certain, the reference
 * becomes a value nothing is known of.
 */
export function bindStatement(
  statement: Node,
  names: Names,
  options: {
    readonly conflict: VariableConflict | null
    readonly catalog: NullabilityCatalog
    readonly created: CreatedRelations
    readonly isRecord: (slot: number) => boolean
    /** The fields of a record as it stands where the statement runs, or null where not known. */
    readonly fieldsOf: (slot: number) => readonly string[] | null
    /** Whether each field of a record is of a type without fields of its own. */
    readonly plainFields: (slot: number) => boolean
    /** The variables that hold the value another one does. */
    readonly replaced: ReadonlyMap<number, VariableColumn>
  },
): BoundStatement {
  const { catalog, created } = options
  let openStar = false

  const place = (column: VariableColumn): unknown => columnRef(columnName(column))
  const reference = (slot: number, field: string | null): unknown => {
    const replaced = field === null ? options.replaced.get(slot) : undefined
    if (replaced) return place(replaced)
    const at = field === null ? null : (options.fieldsOf(slot)?.indexOf(field) ?? -1)
    return at === -1 ? columnRef(UNKNOWN_COLUMN) : place({ slot, field: at })
  }

  const standIn = (binding: Binding, field: string | null): unknown =>
    binding.kind === 'slot'
      ? reference(binding.slot, field)
      : columnRef(binding.kind === 'text' ? PRESENT_COLUMN : UNKNOWN_COLUMN)

  /** What a reference's names stand for, or null for a column of the statement. */
  const variable = (
    parts: readonly string[],
    visible: Visible,
  ): { binding: Binding; field: string | null } | 'unknown' | null => {
    const found = lookupName(names, parts, options.isRecord)
    if (!found) return null
    const rest = parts.slice(found.used)
    const record = found.binding.kind === 'slot' && options.isRecord(found.binding.slot)
    if (rest.length > (record ? 1 : 0)) return null
    const both =
      visible.open && parts.length === 1
        ? true
        : parts.length === 1
          ? visible.columns.has(parts[0]!) || visible.relations.has(parts[0]!)
          : visible.relations.has(parts[parts.length - 2]!) || visible.relations.has(parts[0]!)
    if (both && options.conflict === 'use_column') return null
    if (both && options.conflict !== 'use_variable') return 'unknown'
    return { binding: found.binding, field: rest[0] ?? null }
  }

  const partsOf = (node: unknown): { parts: string[]; star: boolean } | null => {
    const fields = list((node as { ColumnRef?: { fields?: unknown } }).ColumnRef?.fields)
    const star = isObject(fields.at(-1)) && 'A_Star' in (fields.at(-1) as Fields)
    const parts = (star ? fields.slice(0, -1) : fields).map(string)
    return parts.every((part): part is string => part !== undefined) ? { parts, star } : null
  }

  /** The variable a node names as a whole record, or null. */
  const wholeRecord = (node: unknown, visible: Visible): number | null => {
    if (!isObject(node) || !('ColumnRef' in node)) return null
    const reference = partsOf(node)
    if (!reference || reference.star) return null
    const found = variable(reference.parts, visible)
    return found && found !== 'unknown' && found.field === null && found.binding.kind === 'slot'
      ? options.isRecord(found.binding.slot)
        ? found.binding.slot
        : null
      : null
  }

  /** The columns a star over a record stands for, or null for a node that is no such star. */
  const starred = (
    node: unknown,
    visible: Visible,
  ): readonly { name: string; node: unknown }[] | null => {
    if (!isObject(node)) return null
    let slot: number | null = null
    if ('ColumnRef' in node) {
      const reference = partsOf(node)
      if (!reference?.star || reference.parts.length === 0) return null
      slot = wholeRecord(
        { ColumnRef: { fields: reference.parts.map((part) => ({ String: { sval: part } })) } },
        visible,
      )
    } else if ('A_Indirection' in node) {
      const { arg, indirection } = node['A_Indirection'] as { arg?: unknown; indirection?: unknown }
      const steps = list(indirection)
      if (steps.length !== 1 || !isObject(steps[0]) || !('A_Star' in steps[0])) return null
      slot = wholeRecord(arg, visible)
    }
    if (slot === null) return null
    const fields = options.fieldsOf(slot)
    if (!fields) {
      openStar = true
      return []
    }
    return fields.map((name, field) => ({ name, node: place({ slot, field }) }))
  }

  const visitList = (nodes: readonly unknown[], visible: Visible): unknown[] =>
    nodes.flatMap((node) => {
      const target = isObject(node) ? (node['ResTarget'] as Fields | undefined) : undefined
      const star = starred(target ? target['val'] : node, visible)
      if (!star) return [visit(node, visible)]
      return star.map((column) =>
        target ? { ResTarget: { name: column.name, val: column.node } } : column.node,
      )
    })

  const visit = (node: unknown, visible: Visible): unknown => {
    if (Array.isArray(node)) return visitList(node, visible)
    if (!isObject(node)) return node
    if ('ColumnRef' in node) {
      const reference = partsOf(node)
      if (!reference || reference.star) return node
      const found = variable(reference.parts, visible)
      if (found === null) return node
      return found === 'unknown' ? columnRef(UNKNOWN_COLUMN) : standIn(found.binding, found.field)
    }
    if ('ParamRef' in node) {
      const number = (node['ParamRef'] as { number?: number }).number ?? 0
      const found = lookupName(names, [`$${number}`], options.isRecord)
      return found ? standIn(found.binding, null) : columnRef(UNKNOWN_COLUMN)
    }
    if ('A_Indirection' in node) {
      const { arg, indirection } = node['A_Indirection'] as { arg?: unknown; indirection?: unknown }
      const slot = wholeRecord(arg, visible)
      const steps = list(indirection)
      const field = string(steps[0])
      if (slot !== null && field !== undefined) {
        const value = reference(slot, field)
        return steps.length === 1
          ? value
          : { A_Indirection: { arg: value, indirection: visit(steps.slice(1), visible) } }
      }
    }
    if ('NullTest' in node) {
      const test = node['NullTest'] as { arg?: unknown; nulltesttype?: string }
      const slot = wholeRecord(test.arg, visible)
      if (slot !== null) {
        const fields = options.fieldsOf(slot)
        if (!fields || fields.length === 0 || !options.plainFields(slot))
          return columnRef(UNKNOWN_COLUMN)
        const tests = fields.map((_, field) => ({
          NullTest: { ...test, arg: place({ slot, field }) },
        }))
        return tests.length === 1 ? tests[0] : { BoolExpr: { boolop: 'AND_EXPR', args: tests } }
      }
    }
    if ('SelectStmt' in node) return { SelectStmt: select(node['SelectStmt'] as Fields, visible) }
    for (const kind of ['InsertStmt', 'UpdateStmt', 'DeleteStmt', 'MergeStmt'])
      if (kind in node) return { [kind]: write(node[kind] as Fields, visible) }
    return visitFields(node, visible)
  }

  const visitFields = (
    node: Fields,
    visible: Visible,
    except: ReadonlySet<string> = new Set(),
  ): Fields =>
    Object.fromEntries(
      Object.entries(node).map(([key, value]) => [
        key,
        except.has(key) ? value : visit(value, visible),
      ]),
    )

  const named = (targets: unknown): unknown =>
    list(targets).map((node) => {
      const target = isObject(node) ? (node['ResTarget'] as Fields | undefined) : undefined
      const value = target?.['val']
      if (!target || target['name'] !== undefined || !value) return node
      const reference = isObject(value) && 'ColumnRef' in value ? partsOf(value) : { star: false }
      const indirection = isObject(value)
        ? list((value['A_Indirection'] as Fields | undefined)?.['indirection']).at(-1)
        : undefined
      const star = reference?.star || (isObject(indirection) && 'A_Star' in indirection)
      return star ? node : { ResTarget: { ...target, name: figureColumnName(value as Node) } }
    })

  const select = (node: Fields, outer: Visible): Fields => {
    if (node['larg'] && node['rarg']) {
      const visible = withCtes(node, outer)
      return {
        ...visitFields(node, visible, new Set(['larg', 'rarg', 'sortClause'])),
        larg: select(node['larg'] as Fields, visible),
        rarg: select(node['rarg'] as Fields, visible),
      }
    }
    const ctes = withCtes(node, outer)
    const visible = withRelations(list(node['fromClause']), ctes)
    if (hasOpenStar(node, visible)) openStar = true
    return visitFields(
      { ...node, ...(node['targetList'] ? { targetList: named(node['targetList']) } : {}) },
      visible,
      // A bare name there is first the name of an output.
      new Set(['sortClause', 'groupClause', 'distinctClause']),
    )
  }

  const write = (node: Fields, outer: Visible): Fields => {
    const ctes = withCtes(node, outer)
    const relation = node['relation'] as Fields | undefined
    const visible = withRelations(
      [
        ...(relation ? [{ RangeVar: relation }] : []),
        ...list(node['fromClause']),
        ...list(node['usingClause']),
        ...(node['sourceRelation'] ? [node['sourceRelation']] : []),
      ],
      ctes,
    )
    const inside: Visible = {
      ...visible,
      relations: new Set([...visible.relations, 'excluded', 'old', 'new']),
    }
    const returning = isObject(node['returningClause'])
      ? {
          returningClause: {
            ...node['returningClause'],
            exprs: named(node['returningClause']['exprs']),
          },
        }
      : {}
    const starredReturning = list((node['returningClause'] as Fields | undefined)?.['exprs']).some(
      (target) => isPlainStar(target),
    )
    if (starredReturning && inside.open) openStar = true
    // The row an INSERT takes is read before its relation is in sight.
    const source =
      node['selectStmt'] === undefined ? {} : { selectStmt: visit(node['selectStmt'], ctes) }
    const read = visitFields(
      { ...node, ...returning },
      inside,
      new Set(['relation', 'selectStmt', 'withClause']),
    )
    return {
      ...read,
      ...source,
      ...(node['withClause'] === undefined ? {} : { withClause: visit(node['withClause'], ctes) }),
    }
  }

  const isPlainStar = (target: unknown): boolean => {
    const value = isObject(target)
      ? (target['ResTarget'] as Fields | undefined)?.['val']
      : undefined
    return isObject(value) && 'ColumnRef' in value && partsOf(value)?.star === true
  }
  const hasOpenStar = (node: Fields, visible: Visible): boolean =>
    visible.open && list(node['targetList']).some(isPlainStar)

  const withCtes = (node: Fields, outer: Visible): Visible => {
    const ctes = list((node['withClause'] as Fields | undefined)?.['ctes'])
    if (ctes.length === 0) return outer
    const known = new Map(outer.ctes)
    const visible = { ...outer, ctes: known }
    for (const item of ctes) {
      const cte = (item as { CommonTableExpr?: Fields }).CommonTableExpr ?? {}
      const renamed = list(cte['aliascolnames']).map(string)
      // Its own name in it is itself, whose columns are what is asked.
      known.set(String(cte['ctename']), { columns: [], open: true })
      const output = outputNames(cte['ctequery'], visible)
      known.set(String(cte['ctename']), {
        columns: [
          ...output.columns,
          ...renamed.filter((name): name is string => name !== undefined),
        ],
        // A SEARCH or CYCLE clause adds columns of its own.
        open: output.open || 'search_clause' in cte || 'cycle_clause' in cte,
      })
    }
    return visible
  }

  const withRelations = (from: readonly unknown[], outer: Visible): Visible => {
    const own = {
      columns: new Set(outer.columns),
      relations: new Set(outer.relations),
      open: outer.open,
    }
    const add = (found: { readonly columns: readonly string[]; readonly open: boolean }) => {
      for (const column of found.columns) own.columns.add(column)
      if (found.open) own.open = true
    }
    const alias = (value: unknown): string | undefined => {
      if (!isObject(value)) return undefined
      add({
        columns: list(value['colnames'])
          .map(string)
          .filter((name): name is string => name !== undefined),
        open: false,
      })
      const name = value['aliasname']
      if (typeof name === 'string') own.relations.add(name)
      return typeof name === 'string' ? name : undefined
    }
    const item = (node: unknown): void => {
      if (!isObject(node)) return
      const [kind, value] = Object.entries(node)[0] as [string, Fields]
      switch (kind) {
        case 'RangeVar': {
          const name = String(value['relname'])
          if (alias(value['alias']) === undefined) own.relations.add(name)
          for (const column of SYSTEM_COLUMNS) own.columns.add(column)
          add(relationColumns(value['schemaname'] as string | undefined, name, outer))
          return
        }
        case 'JoinExpr':
          item(value['larg'])
          item(value['rarg'])
          alias(value['alias'])
          alias(value['join_using_alias'])
          return
        case 'RangeSubselect':
          alias(value['alias'])
          add(outputNames(value['subquery'], outer))
          return
        case 'RangeFunction': {
          const name = alias(value['alias'])
          for (const part of list(value['functions'])) {
            const items = list((part as { List?: { items?: unknown } }).List?.items)
            const call = (items[0] as { FuncCall?: Fields } | undefined)?.FuncCall
            if (!call) {
              add({ columns: [], open: true })
              continue
            }
            const parts = list(call['funcname']).map(string)
            const bare = parts.at(-1) ?? ''
            own.relations.add(bare)
            const shape = callShape(
              catalog,
              parts.at(-2),
              bare,
              list(call['args']).length,
              name ?? bare,
            )
            const named = 'columns' in shape ? shape.columns.map((column) => column.name) : [bare]
            const defined = [
              ...list(value['coldeflist']),
              ...list((items[1] as { List?: { items?: unknown } } | undefined)?.List?.items),
            ]
            add({
              columns: [
                ...named,
                'ordinality',
                ...defined.map((column) =>
                  String((column as { ColumnDef?: Fields }).ColumnDef?.['colname']),
                ),
              ],
              open:
                shape.kind === 'refused' ||
                shape.kind === 'unnest' ||
                shape.kind === 'populate-record',
            })
          }
          return
        }
        case 'RangeTableSample':
          item(value['relation'])
          return
        default:
          alias(value['alias'])
          add({ columns: [], open: true })
      }
    }
    for (const node of from) item(node)
    return { ...own, ctes: outer.ctes }
  }

  const relationColumns = (
    schema: string | undefined,
    name: string,
    visible: Visible,
  ): { readonly columns: readonly string[]; readonly open: boolean } => {
    const cte = schema === undefined ? visible.ctes.get(name) : undefined
    if (cte) return cte
    if (schema === undefined && created.has(name)) return { columns: [], open: true }
    const table = catalog.resolveTable(schema, name)
    return table ? { columns: table.columns, open: false } : { columns: [], open: true }
  }

  /** The names of a query's columns, as far as they are certain. */
  const outputNames = (
    query: unknown,
    visible: Visible,
  ): { readonly columns: readonly string[]; readonly open: boolean } => {
    const [kind, value] = (isObject(query) ? Object.entries(query)[0] : undefined) ?? ['', {}]
    const fields = value as Fields
    const scope = withCtes(fields, visible)
    if (kind === 'SelectStmt') {
      let branch = fields
      while (branch['larg']) branch = branch['larg'] as Fields
      const rows = list(branch['valuesLists'])
      if (rows.length > 0)
        return {
          columns: list((rows[0] as { List?: { items?: unknown } }).List?.items).map(
            (_, index) => `column${index + 1}`,
          ),
          open: false,
        }
      return targetNames(branch['targetList'], list(branch['fromClause']), scope)
    }
    return targetNames(
      (fields['returningClause'] as Fields | undefined)?.['exprs'],
      [
        { RangeVar: fields['relation'] },
        ...list(fields['fromClause']),
        ...list(fields['usingClause']),
      ],
      scope,
    )
  }

  const targetNames = (targets: unknown, from: readonly unknown[], visible: Visible) => {
    const columns: string[] = []
    let open = false
    for (const node of named(targets) as readonly unknown[]) {
      const name = (node as { ResTarget?: Fields }).ResTarget?.['name']
      // The name of a star's first column is the empty one.
      if (typeof name === 'string' && name !== '') columns.push(name)
      else {
        const own = withRelations(from, { ...NOTHING_VISIBLE, ctes: visible.ctes })
        columns.push(...own.columns)
        open ||= own.open || !isPlainStar(node)
      }
    }
    return { columns, open }
  }

  const bound = visit(statement, NOTHING_VISIBLE) as Node
  return { statement: bound, openStar }
}
