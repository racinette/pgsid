// ---------------------------------------------------------------------------
// Looking a type name up as PostgreSQL does.
//
// The parser reads a type name in two ways (gram.y). A keyword type — bigint,
// integer, smallint, real, double precision, numeric, decimal, boolean,
// character, varchar, bit, the time, timestamp and interval forms, json — is a
// SystemTypeName, qualified to pg_catalog whatever the catalog holds. Any other
// name is a GenericType, which LookupTypeName resolves (parse_type.c): a
// qualified name in its schema, an unqualified one by TypenameGetTypid, which
// takes the first schema on the active search path holding a type of that name
// (namespace.c). The active path is the explicit one with pg_catalog put in
// front where the explicit one does not name it (finalNamespacePath), so a
// built-in type wins over a table's row type of the same name unless the path
// places the table's schema before pg_catalog explicitly.
//
// format_type prints the name back the same way: a keyword type as its
// keyword, any other type unqualified exactly where TypeIsVisible says the path
// finds it, double-quoted where it matches a keyword. A printed name therefore
// names one type under the search path it was printed with, and reading it
// back is the lookup above. The catalog snapshot is printed with an empty
// search path, under which only pg_catalog is searched.
// ---------------------------------------------------------------------------

import { parseIfSql } from '../sql-parser.js'
import { PG18_TYPE_IO } from '../postgres/builtins/type-io.generated.js'
import { splitQualifiedName } from './qualified-name.js'

/** A type, by the schema that holds it and its pg_type.typname. */
export interface TypeReference {
  readonly schema: string
  readonly name: string
}

/** The search path the catalog snapshot prints its type names with. */
export const SNAPSHOT_SEARCH_PATH: readonly string[] = []

/**
 * The schemas searched for an unqualified type name, in order, as
 * finalNamespacePath gives them: pg_catalog first unless the path names it.
 * The session's temporary schema, where the path names it or in front of
 * everything where it does not, holds no type or relation of the deployment's,
 * which the snapshot does not read from it. `$user` stands for the schema named as the
 * connecting role (preprocessNamespacePath), which is the session's: it adds
 * nothing here, and roleDependentNames tells where that reading would be a
 * guess. The same path finds a relation; a function or an operator is never
 * looked up in the temporary schema.
 */
export function typeSearchPath(searchPath: readonly string[]): readonly string[] {
  const explicit = [
    ...new Set(searchPath.filter((schema) => schema !== 'pg_temp' && schema !== '$user')),
  ]
  return explicit.includes('pg_catalog') ? explicit : ['pg_catalog', ...explicit]
}

/**
 * Whether a schema could be the one `$user` names: a role may not be named
 * `public` or `none`, nor begin with `pg_` (the grammar's RoleSpec and
 * IsReservedName).
 */
const roleSchemaCandidate = (schema: string): boolean =>
  schema !== 'public' && schema !== 'none' && !schema.startsWith('pg_')

/**
 * RelnameGetRelid: the schema of the first one on the path, which is the type
 * path above, that holds a relation of the name, or null where none does.
 * pg_catalog's relations are PostgreSQL's own, `builtinRelation` tells them.
 */
export function relationSchema(
  name: string,
  searchPath: readonly string[],
  holds: (schema: string, name: string) => boolean,
  builtinRelation: (name: string) => boolean,
): string | null {
  for (const schema of typeSearchPath(searchPath))
    if (schema === 'pg_catalog' ? builtinRelation(name) : holds(schema, name)) return schema
  return null
}

/** The names a project's search path resolves differently when `$user` names a schema of it. */
export interface RoleDependentNames {
  readonly types: readonly string[]
  readonly relations: readonly string[]
  readonly routines: readonly string[]
}

/** The parts of a catalog whose names a search path resolves. */
export interface DeploymentNames extends DeploymentTypes {
  readonly sequences?: readonly { readonly schema: string; readonly name: string }[]
  readonly functions?: readonly { readonly schema: string; readonly name: string }[]
  readonly operators?: readonly { readonly schema: string; readonly name: string }[]
  /** Every pg_catalog type's typtype by its printed name; a relation's row type is `c`. */
  readonly builtinTypeKinds?: Readonly<Record<string, string>>
}

/**
 * The names of the deployment whose lookup under the search path turns on
 * which schema `$user` names, the connecting role's: for each schema that
 * could be the role's, the names it holds that the path finds elsewhere or
 * not at all without it. A type or a relation is the first schema's that
 * holds one (TypenameGetTypid, RelnameGetRelid); a function or an operator is
 * chosen among every schema's of its name in path order (FuncnameGetCandidates,
 * OpernameGetCandidates), so a change in the schemas that hold it is one. All
 * are empty where the path has no `$user`.
 */
export function roleDependentNames(
  searchPath: readonly string[],
  catalog: DeploymentNames,
): RoleDependentNames {
  const none = { types: [], relations: [], routines: [] }
  if (!searchPath.includes('$user')) return none
  const keyed = (items: readonly { readonly schema: string; readonly name: string }[]) => {
    const keys = new Set(items.map((item) => JSON.stringify([item.schema, item.name])))
    return (schema: string, name: string) => keys.has(JSON.stringify([schema, name]))
  }
  const relations = [
    ...(catalog.tables ?? []),
    ...(catalog.views ?? []),
    ...(catalog.materializedViews ?? []),
    ...(catalog.sequences ?? []),
  ]
  const routines = [...(catalog.functions ?? []), ...(catalog.operators ?? [])]
  const builtinRelations = new Set(
    Object.entries(catalog.builtinTypeKinds ?? {})
      .filter(([, kind]) => kind === 'c')
      .map(([printed]) => splitQualifiedName(printed).name),
  )
  const holdsType = deploymentTypeHolder(catalog)
  const holdsRelation = keyed(relations)
  const holdsRoutine = keyed(routines)
  const routineSchemas = (name: string, path: readonly string[]) =>
    typeSearchPath(path)
      .filter((schema) => schema !== 'pg_catalog' && holdsRoutine(schema, name))
      .join('\0')
  const dependent = {
    types: new Set<string>(),
    relations: new Set<string>(),
    routines: new Set<string>(),
  }
  const candidates = new Set(
    [...deploymentTypeEntries(catalog), ...relations, ...routines]
      .map((item) => item.schema)
      .filter(roleSchemaCandidate),
  )
  for (const schema of candidates) {
    const asRole = searchPath.map((entry) => (entry === '$user' ? schema : entry))
    for (const item of deploymentTypeEntries(catalog))
      if (
        item.schema === schema &&
        typenameSchema(item.name, asRole, holdsType) !==
          typenameSchema(item.name, searchPath, holdsType)
      )
        dependent.types.add(item.name)
    const builtin = (name: string) => builtinRelations.has(name)
    for (const item of relations)
      if (
        item.schema === schema &&
        relationSchema(item.name, asRole, holdsRelation, builtin) !==
          relationSchema(item.name, searchPath, holdsRelation, builtin)
      )
        dependent.relations.add(item.name)
    for (const item of routines)
      if (
        item.schema === schema &&
        routineSchemas(item.name, asRole) !== routineSchemas(item.name, searchPath)
      )
        dependent.routines.add(item.name)
  }
  return {
    types: [...dependent.types].sort(),
    relations: [...dependent.relations].sort(),
    routines: [...dependent.routines].sort(),
  }
}

/** Every pg_type.typname in pg_catalog. */
const builtinTypeNames: ReadonlySet<string> = new Set(
  Object.keys(PG18_TYPE_IO).map((identity) => splitQualifiedName(identity).name),
)

/** Whether pg_catalog holds a type of this typname. */
export const isBuiltinTypeName = (name: string): boolean => builtinTypeNames.has(name)

/**
 * TypenameGetTypid: the schema of the first one on the path that holds a type
 * of the name, or null where none does. `holds` answers for the deployment's
 * schemas; pg_catalog's types are PostgreSQL's own.
 */
export function typenameSchema(
  name: string,
  searchPath: readonly string[],
  holds: (schema: string, name: string) => boolean,
): string | null {
  for (const schema of typeSearchPath(searchPath))
    if (schema === 'pg_catalog' ? isBuiltinTypeName(name) : holds(schema, name)) return schema
  return null
}

/** A type name as the parser reads it: its names, whether it has array bounds. */
interface ParsedTypeName {
  readonly names: readonly string[]
  readonly array: boolean
}

const parsedNames = new Map<string, ParsedTypeName | null>()

/** The names the grammar gives a type name, keyword types qualified to pg_catalog. */
export function parsedTypeName(printed: string): ParsedTypeName | null {
  const cached = parsedNames.get(printed)
  if (cached !== undefined) return cached
  const parsed = parseIfSql(`SELECT NULL::${printed}`)
  const statement = parsed?.stmts?.length === 1 ? parsed.stmts[0]?.stmt : undefined
  const select = (statement as { SelectStmt?: { targetList?: unknown[] } } | undefined)?.SelectStmt
  const target = select?.targetList?.length === 1 ? select.targetList[0] : undefined
  const typeName = (
    target as
      | {
          ResTarget?: {
            val?: { TypeCast?: { typeName?: { names?: unknown[]; arrayBounds?: unknown[] } } }
          }
        }
      | undefined
  )?.ResTarget?.val?.TypeCast?.typeName
  const names = typeName?.names?.map(
    (part) => (part as { String?: { sval?: unknown } }).String?.sval,
  )
  const result =
    names && names.length > 0 && names.every((part): part is string => typeof part === 'string')
      ? { names, array: (typeName?.arrayBounds?.length ?? 0) > 0 }
      : null
  parsedNames.set(printed, result)
  return result
}

/**
 * The type a printed type name names under the search path it was printed
 * with — its element type where it is an array — or null where it is not a
 * type name or the path finds no type of that name. Each array bound, type
 * modifier and keyword spelling is read by the grammar itself.
 */
export function printedTypeReference(
  printed: string,
  searchPath: readonly string[],
  holds: (schema: string, name: string) => boolean,
): (TypeReference & { readonly array: boolean }) | null {
  const parsed = parsedTypeName(printed)
  if (parsed === null) return null
  const { names, array } = parsed
  if (names.length === 2) return { schema: names[0]!, name: names[1]!, array }
  // A catalog-qualified name (catalog.schema.type) names the current database's.
  if (names.length === 3) return { schema: names[1]!, name: names[2]!, array }
  if (names.length !== 1) return null
  const schema = typenameSchema(names[0]!, searchPath, holds)
  return schema === null ? null : { schema, name: names[0]!, array }
}

/** The parts of a catalog that hold types of the deployment's. */
export interface DeploymentTypes {
  readonly domains?: readonly { readonly schema: string; readonly name: string }[]
  readonly enums?: readonly { readonly schema: string; readonly name: string }[]
  readonly externalTypes?: readonly { readonly schema: string; readonly name: string }[]
  readonly compositeTypes?: readonly { readonly schema: string; readonly name: string }[]
  readonly rangeTypes?: readonly {
    readonly schema: string
    readonly name: string
    readonly multirangeSchema: string
    readonly multirangeName: string
  }[]
  readonly tables?: readonly { readonly schema: string; readonly name: string }[]
  readonly views?: readonly { readonly schema: string; readonly name: string }[]
  readonly materializedViews?: readonly { readonly schema: string; readonly name: string }[]
}

// Each type of the deployment, by schema and name.
const deploymentTypeEntries = (
  catalog: DeploymentTypes,
): readonly { readonly schema: string; readonly name: string }[] => [
  ...(catalog.domains ?? []),
  ...(catalog.enums ?? []),
  ...(catalog.externalTypes ?? []),
  ...(catalog.compositeTypes ?? []),
  ...(catalog.rangeTypes ?? []),
  ...(catalog.rangeTypes ?? []).map((range) => ({
    schema: range.multirangeSchema,
    name: range.multirangeName,
  })),
  ...(catalog.tables ?? []),
  ...(catalog.views ?? []),
  ...(catalog.materializedViews ?? []),
]

const holdersByCatalog = new WeakMap<DeploymentTypes, (schema: string, name: string) => boolean>()

/**
 * Whether a schema of the deployment holds a type of the name: a domain, an
 * enum, a composite, a range or its multirange, or the row type of a table, a
 * view or a materialized view (heap_create_with_catalog makes one for every
 * relation but a sequence, a TOAST table or an index).
 */
export function deploymentTypeHolder(
  catalog: DeploymentTypes,
): (schema: string, name: string) => boolean {
  const cached = holdersByCatalog.get(catalog)
  if (cached) return cached
  const keys = new Set<string>()
  for (const item of deploymentTypeEntries(catalog))
    keys.add(JSON.stringify([item.schema, item.name]))
  const holds = (schema: string, name: string) => keys.has(JSON.stringify([schema, name]))
  holdersByCatalog.set(catalog, holds)
  return holds
}

const bareIdentifiers = new Map<string, boolean>()

/**
 * quote_identifier (ruleutils.c): the name bare where it is a lowercase
 * identifier that is no keyword but an unreserved one, double-quoted
 * otherwise. The keyword test is the grammar's: a name both a column
 * reference (ColId) and a type name (type_function_name) take is a plain
 * identifier or an unreserved keyword, the only names in both.
 */
export function quotedIdentifier(name: string): string {
  let bare = bareIdentifiers.get(name)
  if (bare === undefined) {
    bare = /^[a-z_][a-z0-9_]*$/u.test(name) && parseIfSql(`SELECT ${name}.x::${name}.x`) !== null
    bareIdentifiers.set(name, bare)
  }
  return bare ? name : `"${name.replaceAll('"', '""')}"`
}

/**
 * A type name printed under a search path as format_type prints it under the
 * snapshot's empty one: a type of pg_catalog unqualified, any other qualified
 * by its schema. A name that names no type is kept as it is.
 */
export function snapshotTypeName(
  printed: string,
  searchPath: readonly string[],
  holds: (schema: string, name: string) => boolean,
): string {
  const parsed = parsedTypeName(printed)
  if (parsed === null) return printed
  if (parsed.names.length !== 1)
    return parsed.names[0] === 'pg_catalog' && printed.startsWith('pg_catalog.')
      ? printed.slice('pg_catalog.'.length)
      : printed
  const schema = typenameSchema(parsed.names[0]!, searchPath, holds)
  return schema === null || schema === 'pg_catalog'
    ? printed
    : `${quotedIdentifier(schema)}.${printed}`
}

/**
 * Whether a type name as the grammar gives it may name this type of the
 * deployment: a qualified name in its schema, an unqualified one only where
 * pg_catalog, which the path searches first unless it names it, has no type of
 * the name. An unqualified name of a type pg_catalog has is pg_catalog's,
 * whatever the deployment holds of that name. Among the deployment's schemas
 * the caller tells which one an unqualified name reaches; an expression the
 * server stores, printed under the snapshot's empty path, qualifies every type
 * of the deployment it names.
 */
export function typeNamed(
  names: readonly string[] | null | undefined,
  type: { readonly schema: string; readonly name: string },
): boolean {
  if (!names) return false
  if (names.length === 1) return names[0] === type.name && !isBuiltinTypeName(type.name)
  return names.length === 2 && names[0] === type.schema && names[1] === type.name
}

/**
 * A parse tree with each type name of one name qualified by the schema
 * `schemaOf` gives it, where it gives one: a tree whose names were written
 * under a search path, read as the snapshot reads its own, where an
 * unqualified name is pg_catalog's. A `%TYPE` reference names a column and is
 * kept. The tree is copied only along the paths to a name that changes.
 */
export function qualifiedTypeNameTree<T>(root: T, schemaOf: (name: string) => string | null): T {
  const qualify = (type: unknown): unknown => {
    if (!type || typeof type !== 'object' || Array.isArray(type)) return type
    const fields = type as { names?: unknown; pct_type?: unknown }
    if (fields.pct_type === true || !Array.isArray(fields.names) || fields.names.length !== 1)
      return type
    const name = (fields.names[0] as { String?: { sval?: unknown } } | undefined)?.String?.sval
    const schema = typeof name === 'string' ? schemaOf(name) : null
    return schema === null
      ? type
      : { ...fields, names: [{ String: { sval: schema } }, ...fields.names] }
  }
  const visit = (node: unknown): unknown => {
    if (!node || typeof node !== 'object') return node
    if (Array.isArray(node)) {
      const items = node.map(visit)
      return items.some((item, index) => item !== node[index]) ? items : node
    }
    let copy: Record<string, unknown> | null = null
    for (const [key, child] of Object.entries(node)) {
      const visited = visit(child)
      const next = key === 'TypeName' || key === 'typeName' ? qualify(visited) : visited
      if (next !== child) (copy ??= { ...(node as Record<string, unknown>) })[key] = next
    }
    return copy ?? node
  }
  return visit(root) as T
}

/**
 * A parse tree written under the search path, with each type name the path
 * reaches in a schema of the deployment qualified by it and every other one
 * left to pg_catalog, as the snapshot names types.
 */
export function writtenTypeNameTree<T>(
  root: T,
  searchPath: readonly string[],
  holds: (schema: string, name: string) => boolean,
): T {
  return qualifiedTypeNameTree(root, (name) => {
    const schema = typenameSchema(name, searchPath, holds)
    return schema === null || schema === 'pg_catalog' ? null : schema
  })
}
