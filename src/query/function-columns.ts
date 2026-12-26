// The columns a function call in FROM declares, read from the catalog alone. Which of them can be
// NULL on a given row, and what a function's body adds to that, is the caller's question.

import { splitQualifiedName } from '../catalog/qualified-name.js'
import type { FunctionInfo } from '../catalog/types.js'
import type { NullabilityCatalog } from './types.js'

export interface DeclaredColumn {
  name: string
  /** A NOT NULL domain types the column, which function output still enforces. */
  notNull: boolean
  /** The type declared for the column, or null where candidates declare several. */
  type: string | null
}

export type FunctionColumnsCatalog = Pick<
  NullabilityCatalog,
  | 'resolveTable'
  | 'resolveColumnTypeOid'
  | 'resolveColumnTypeName'
  | 'resolveCompositeType'
  | 'isNotNullDomain'
  | 'isNotNullDomainByName'
  | 'resolveFunctionMetadata'
  | 'resolveFunctionShapes'
  | 'resolveFunctionCandidates'
  | 'resolveBuiltinFunctionShape'
>

/**
 * What decides one call's columns:
 *
 * - `function`: the name's one candidate, with its declared columns;
 * - `overloads`: every candidate, or every one accepting this many arguments, declares the same;
 * - `builtin`: a pg_catalog function with named output columns, which renders as `SETOF record`;
 * - `unnest`, `populate-record`: pg_catalog forms whose columns follow an argument's type;
 * - `scalar`: one column, named `scalarName`;
 * - `refused`: candidates that disagree, so the columns depend on the one PostgreSQL picks.
 */
export type CallShape =
  | { kind: 'function'; meta: FunctionInfo; columns: DeclaredColumn[] }
  | { kind: 'overloads'; columns: DeclaredColumn[] }
  | { kind: 'builtin'; columns: DeclaredColumn[] }
  | { kind: 'unnest' }
  | { kind: 'populate-record' }
  | { kind: 'scalar' }
  | { kind: 'refused'; reason: string }

/**
 * The record-populating builtins return their first argument's composite type. A curated name set
 * because the property is the anyelement-in/anyelement-out signature pattern, which no catalog flag
 * isolates.
 */
export const POPULATE_RECORD_NAMES: ReadonlySet<string> = new Set([
  'json_populate_record',
  'jsonb_populate_record',
  'json_populate_recordset',
  'jsonb_populate_recordset',
])

export function callShape(
  catalog: FunctionColumnsCatalog,
  schema: string | undefined,
  name: string,
  argCount: number,
  scalarName: string,
): CallShape {
  const meta = catalog.resolveFunctionMetadata(schema, name)
  if (meta)
    return { kind: 'function', meta, columns: functionOutputColumns(catalog, meta, scalarName) }
  // A user-defined unnest or populate function has metadata, and is read as declared above.
  if (name === 'unnest' && argCount >= 1) return { kind: 'unnest' }
  if (POPULATE_RECORD_NAMES.has(name) && argCount >= 1) return { kind: 'populate-record' }
  // No single candidate means the name is overloaded, and PostgreSQL picks by argument types. When
  // every candidate declares the same columns, those hold whichever one runs. Arity can only narrow
  // the set, so it is asked only when the whole set disagrees: its variadic refusal would otherwise
  // block a shape that needed no narrowing.
  const shapeOf = (candidate: FunctionInfo) => functionOutputColumns(catalog, candidate, scalarName)
  const all = catalog.resolveFunctionShapes(schema, name)
  if (all.length > 0) {
    const shapes = all.map(shapeOf)
    if (agree(shapes)) return { kind: 'overloads', columns: agreed(shapes) }
    const candidates = catalog.resolveFunctionCandidates(schema, name, argCount)
    if (candidates && candidates.length > 0) {
      const narrowed = candidates.map(shapeOf)
      if (agree(narrowed)) return { kind: 'overloads', columns: agreed(narrowed) }
    }
    return {
      kind: 'refused',
      reason: `overloaded function ${name} whose candidates return different shapes`,
    }
  }
  const builtin = catalog.resolveBuiltinFunctionShape(schema, name)
  if (builtin) return { kind: 'builtin', columns: returnTypeColumns(catalog, builtin, scalarName) }
  return { kind: 'scalar' }
}

const agree = (shapes: readonly DeclaredColumn[][]): boolean => {
  const first = shapes[0]!
  return shapes.every(
    (shape) =>
      shape.length === first.length &&
      shape.every(
        (column, index) =>
          column.name === first[index]!.name && column.notNull === first[index]!.notNull,
      ),
  )
}

const agreed = (shapes: readonly DeclaredColumn[][]): DeclaredColumn[] =>
  shapes[0]!.map((column, index) => ({
    ...column,
    type: shapes.every((shape) => shape[index]!.type === column.type) ? column.type : null,
  }))

/** The columns a function's OUT, INOUT or TABLE parameters declare, else its return type's. */
export function functionOutputColumns(
  catalog: FunctionColumnsCatalog,
  meta: FunctionInfo,
  scalarName: string,
): DeclaredColumn[] {
  const outs = meta.args.filter(
    (arg) => arg.mode === 'out' || arg.mode === 'table' || arg.mode === 'inout',
  )
  if (outs.length === 0 || (outs.length === 1 && !outs[0]!.name)) {
    return returnTypeColumns(catalog, meta.returnType, scalarName)
  }
  if (outs.length === 1) {
    const only = outs[0]!
    return (
      rowTypeColumns(catalog, only.typeName) ?? [
        { name: only.name, notNull: catalog.isNotNullDomain(only.typeOid), type: only.typeName },
      ]
    )
  }
  // Two or more OUT positions are two or more columns whether or not the author named them:
  // `f(out int, out int)` is PostgreSQL's column1, column2. An unnamed position keeps the empty
  // name, and the consumer's RowDescription names it.
  return outs.map((arg) => ({
    name: arg.name ?? '',
    notNull: catalog.isNotNullDomain(arg.typeOid),
    type: arg.typeName,
  }))
}

/** The columns of a return type as `pg_get_function_result` renders it. */
export function returnTypeColumns(
  catalog: FunctionColumnsCatalog,
  returnType: string,
  scalarName: string,
): DeclaredColumn[] {
  const type = returnType.replace(/^setof\s+/i, '').trim()
  const table = /^table\s*\((.*)\)$/is.exec(type)
  if (table) {
    return splitTopLevel(table[1]!).flatMap((part) => {
      const definition = splitColumnDefinition(part)
      return definition
        ? [
            {
              name: definition.name,
              notNull: isNotNullDomainType(catalog, definition.type),
              type: definition.type,
            },
          ]
        : []
    })
  }
  return (
    rowTypeColumns(catalog, type) ?? [
      { name: scalarName, notNull: isNotNullDomainType(catalog, type), type },
    ]
  )
}

/**
 * The columns of a table's or composite's row type, or null for any other type. The snapshot is
 * taken with an empty search_path, so a type outside pg_catalog arrives schema-qualified, and an
 * unqualified name is pg_catalog's, never a relation or a composite of the deployment's.
 */
export function rowTypeColumns(
  catalog: FunctionColumnsCatalog,
  rendered: string,
): DeclaredColumn[] | null {
  const type = rendered.trim()
  if (type.endsWith('[]')) return null
  const { schema, name } = splitQualifiedName(type)
  if (schema === undefined) return null
  const table = catalog.resolveTable(schema, name)
  if (table) {
    return table.columns.map((column) => {
      const oid = catalog.resolveColumnTypeOid(table.schema, table.name, column)
      return {
        name: column,
        notNull: oid != null && catalog.isNotNullDomain(oid),
        type: catalog.resolveColumnTypeName(table.schema, table.name, column),
      }
    })
  }
  const composite = catalog.resolveCompositeType(schema, name)
  return composite
    ? composite.fields.map((field) => ({
        name: field.name,
        notNull: catalog.isNotNullDomain(field.typeOid),
        type: field.typeName,
      }))
    : null
}

/** Whether a type name as PostgreSQL prints it is a NOT NULL domain. */
export function isNotNullDomainType(catalog: FunctionColumnsCatalog, typeName: string): boolean {
  const { schema, name } = splitQualifiedName(typeName.replace(/\[\]$/, '').trim())
  return catalog.isNotNullDomainByName(schema, name)
}

/**
 * Split a comma-separated type list on top-level commas only, so that `numeric(10,2)` inside
 * `TABLE(a numeric(10,2), b text)` stays intact, and so does a quoted identifier: PostgreSQL renders
 * these names with `quote_ident`, and a quoted one may contain commas and brackets as text.
 */
function splitTopLevel(input: string): string[] {
  const out: string[] = []
  let depth = 0
  let start = 0
  let quoted = false
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (ch === '"') {
      // `""` is an escaped quote inside a quoted identifier; skipping the pair leaves the state
      // unchanged either way.
      if (quoted && input[i + 1] === '"') i++
      else quoted = !quoted
    } else if (quoted) continue
    else if (ch === '(' || ch === '[') depth++
    else if (ch === ')' || ch === ']') depth--
    else if (ch === ',' && depth === 0) {
      out.push(input.slice(start, i))
      start = i + 1
    }
  }
  out.push(input.slice(start))
  return out
}

/**
 * Split one `TABLE(…)` part into its column name and its type text. The name is an identifier,
 * quoted where `pg_get_function_result` quoted it, not everything up to the first space. Null for a
 * part with no type text.
 */
function splitColumnDefinition(part: string): { name: string; type: string } | null {
  const s = part.trim()
  if (!s.startsWith('"')) {
    const gap = s.indexOf(' ')
    return gap < 0 ? null : { name: s.slice(0, gap), type: s.slice(gap + 1).trim() }
  }
  let name = ''
  let i = 1
  for (; i < s.length; i++) {
    if (s[i] !== '"') {
      name += s[i]
      continue
    }
    if (s[i + 1] === '"') {
      name += '"'
      i++
      continue
    }
    i++
    break
  }
  const type = s.slice(i).trim()
  return type ? { name, type } : null
}
