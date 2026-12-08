import {
  projectCases,
  tableCheckCases,
  type OutputCaseGroup,
  type OutputCheckCases,
  type OutputLiterals,
} from '../../query/check-cases.js'
import type { CheckCaseCatalog } from '../../query/types.js'
import type { Node } from 'libpg-query'
import type { CatalogSnapshot, ColumnInfo, DomainInfo, TableInfo } from '../../catalog/types.js'
import type { WriteValueLineage } from '../../query/value-lineage.js'
import type { DescribedType } from '../../contract-gate.js'
import { catalogCheckGroups, catalogRoutedEntries } from '../../sql-semantics/catalog-checks.js'
import {
  catalogCompositeArrayType,
  catalogCompositeType,
} from '../../sql-semantics/composite-profiles.js'
import {
  catalogPointType,
  catalogLineType,
  catalogLsegType,
  catalogMoneyType,
  catalogTsvectorType,
  catalogTsqueryType,
  catalogAclitemType,
  catalogXidType,
  catalogCidType,
  catalogPgLsnType,
  catalogTidType,
  catalogInternalCharType,
  catalogXid8Type,
  catalogSnapshotType,
  catalogRangeType,
  catalogMultirangeType,
  catalogJsonType,
  catalogJsonbType,
  catalogJsonpathType,
  catalogXmlType,
  catalogOidType,
  catalogPolygonType,
  catalogPathType,
  catalogCircleType,
  catalogBoxType,
  catalogTemporalType,
  catalogArrayType,
  catalogVectorType,
  catalogTypeNames,
} from '../../sql-semantics/catalog-types.js'
import { catalogScalarType } from '../../sql-semantics/expressions.js'

export type CheckColumnSource =
  | { kind: 'parameter'; number: number }
  | { kind: 'sql-null' }
  | { kind: 'default' }
  | { kind: 'previous' }
  | { kind: 'generated' }
  | { kind: 'unknown' }

// Where the server checks a written row: in the relation the statement writes to, or, for a row
// written through a partitioned table, the partition its key routes it to, which the table's
// validation decides; or in whichever relation of an inheritance tree stores the row an UPDATE
// changes, which only the stored data decides.
export type CheckRelation = 'written' | 'stored'

export interface CheckWritePlan {
  table: TableInfo
  operation: 'insert' | 'update'
  relation: CheckRelation
  // The columns the table's CHECKs read; none for a row the statement can never write.
  columns: readonly { name: string; source: CheckColumnSource }[]
  // The columns whose domain has CHECKs, in column order, which the server checks as it reads
  // each value, whether or not a table CHECK reads the column; for a row the statement can never
  // write, only those given a parameter, which the server converts as it binds it.
  domainColumns: readonly { name: string; source: CheckColumnSource }[]
  canPrevalidate: boolean
}

export interface CheckInputPlan {
  table: TableInfo
  operation: 'insert' | 'update'
  relation: CheckRelation
  // The parameters the table's CHECKs read, by the column each is written to.
  columns: readonly { name: string; parameter: number }[]
  // The columns the table's CHECKs or their domains' read that the statement writes as NULL, a NOT
  // NULL one aside, which the server refuses before any check.
  nulls: readonly string[]
  // The parameters written to a column whose domain has CHECKs, in column order.
  domainColumns: readonly { name: string; parameter: number }[]
}

// The name the server's messages print for a domain (format_type_be), as the search path the
// catalog was read under shows it; a domain read without that name is printed qualified, as the
// server prints one its search path does not show.
export const domainMessageName = (domain: DomainInfo): string =>
  domain.printedName ?? domain.quotedName

// Whether a domain or a domain beneath it declares a CHECK, so that its checks are evaluated.
export function domainChecked(domain: DomainInfo, domains: readonly DomainInfo[]): boolean {
  const seen = new Set<number>()
  for (
    let layer: DomainInfo | undefined = domain;
    layer && !seen.has(layer.oid);
    layer = domains.find((item) => item.oid === layer!.baseTypeOid)
  ) {
    seen.add(layer.oid)
    if (layer.checks.length) return true
  }
  return false
}

const hasDefault = (column: ColumnInfo, catalog: CatalogSnapshot): boolean => {
  if (column.hasDefault || column.identity !== null) return true
  let oid = column.typeOid
  const seen = new Set<number>()
  while (!seen.has(oid)) {
    seen.add(oid)
    const domain = catalog.domains.find((item) => item.oid === oid)
    if (!domain) break
    if (domain.default !== null) return true
    oid = domain.baseTypeOid
  }
  return false
}

const defaultSource = (column: ColumnInfo, catalog: CatalogSnapshot): CheckColumnSource =>
  hasDefault(column, catalog) ? { kind: 'default' } : { kind: 'sql-null' }

type Assignment =
  { kind: 'value'; node: Node } | { kind: 'default' } | { kind: 'previous' } | { kind: 'unknown' }

interface CandidateRow {
  operation: 'insert' | 'update'
  relation: CheckRelation
  // Whether the statement can reach a row here at all.
  reached: boolean
  rewritten: boolean
  identityDefaults: boolean
  assignment(name: string): Assignment
  excluded?: CandidateRow
}

interface ResTargetNode {
  name?: string
  val?: Node
  indirection?: unknown[]
}

const resTarget = (node: Node): ResTargetNode | undefined =>
  (node as { ResTarget?: ResTargetNode }).ResTarget

const isDefault = (node: Node | undefined): boolean =>
  Boolean((node as { SetToDefault?: unknown } | undefined)?.SetToDefault)

const insertRow = (
  names: readonly string[],
  partial: ReadonlySet<string>,
  values: readonly (Node | undefined)[] | 'defaults' | 'unknown',
  rewritten: boolean,
  identityDefaults: boolean,
): CandidateRow => ({
  operation: 'insert',
  relation: 'written',
  reached: true,
  rewritten,
  identityDefaults,
  assignment(name) {
    const index = names.indexOf(name)
    if (index < 0 || values === 'defaults') return { kind: 'default' }
    if (values === 'unknown' || partial.has(name)) return { kind: 'unknown' }
    const node = values[index]
    if (!node) return { kind: 'unknown' }
    return isDefault(node) ? { kind: 'default' } : { kind: 'value', node }
  },
})

const updateRow = (
  targets: readonly Node[],
  relation: CheckRelation,
  reached: boolean,
  rewritten: boolean,
  excluded?: CandidateRow,
): CandidateRow => ({
  operation: 'update',
  relation,
  reached,
  rewritten,
  identityDefaults: false,
  ...(excluded ? { excluded } : {}),
  assignment(name) {
    const matches = targets.flatMap((node) => {
      const target = resTarget(node)
      return target?.name === name ? [target] : []
    })
    if (!matches.length) return { kind: 'previous' }
    const target = matches[0]!
    if (matches.length > 1 || target.indirection?.length || !target.val) return { kind: 'unknown' }
    if (isDefault(target.val)) return { kind: 'default' }
    const multi = (target.val as { MultiAssignRef?: { source?: Node; colno?: number } })
      .MultiAssignRef
    if (!multi) return { kind: 'value', node: target.val }
    const value = (multi.source as { RowExpr?: { args?: Node[] } } | undefined)?.RowExpr?.args?.[
      (multi.colno ?? 0) - 1
    ]
    if (!value) return { kind: 'unknown' }
    return isDefault(value) ? { kind: 'default' } : { kind: 'value', node: value }
  },
})

// A user-defined type by the schema and name the catalog holds, read from its spelling with any
// array brackets after it, so that a name quoted or not compares as the same type. The server
// names such a type without its schema where the search path finds it; such a name is the type of
// the one user-defined type that has it. Any other spelling is kept as it is.
const userTypeIdentity = (name: string, catalog: CatalogSnapshot): string => {
  const base = name.replace(/(?:\[\])+$/u, '')
  const parts = catalogScalarType(base) === null ? catalogTypeNames(base) : null
  if (parts === null || parts.length < 1 || parts.length > 2) return name
  const identities = new Set(
    [
      ...[
        ...catalog.enums,
        ...catalog.domains,
        ...catalog.compositeTypes,
        ...catalog.rangeTypes,
        ...catalog.tables,
        ...catalog.views,
        ...catalog.materializedViews,
      ].map((item) => [item.schema, item.name] as const),
      ...catalog.rangeTypes.map((item) => [item.multirangeSchema, item.multirangeName] as const),
    ]
      .filter(([schema, type]) =>
        parts.length === 2 ? schema === parts[0] && type === parts[1] : type === parts[0],
      )
      .map((identity) => JSON.stringify(identity)),
  )
  return identities.size === 1 ? [...identities][0]! + name.slice(base.length) : name
}

// A statement's parameter types as the server describes them: their names, and with them their
// OIDs where the description gives them. A name a search path shows unqualified can belong to types
// of several schemas; the OID is the one type.
export type CheckParameterTypes =
  readonly string[] | { readonly names: readonly string[]; readonly oids: readonly number[] }

// The parameter types with their OIDs, where the description gives one for each.
export const checkParameterTypes = (
  names: readonly string[],
  oids: readonly number[] | undefined,
): CheckParameterTypes => (oids?.length === names.length ? { names, oids } : names)

const parameterSource = (
  number: number,
  column: ColumnInfo,
  parameterTypes: CheckParameterTypes | undefined,
  catalog: CatalogSnapshot,
): CheckColumnSource => {
  const described = parameterTypes && 'names' in parameterTypes ? parameterTypes : undefined
  const parameterType =
    (described?.names ?? (parameterTypes as readonly string[] | undefined))?.[number - 1] ?? ''
  const oid = described?.oids[number - 1]
  const type = catalogScalarType(column.typeName)
  // Composites are the same type when their definitions are.
  const composite = (name: string) =>
    catalogCompositeType(name, catalog.compositeTypeGraph, catalog.rangeTypes) ??
    catalogCompositeArrayType(name, catalog.compositeTypeGraph, catalog.rangeTypes)
  const same =
    oid !== undefined
      ? oid === column.typeOid
      : type !== null
        ? type === catalogScalarType(parameterType)
        : userTypeIdentity(column.typeName, catalog) === userTypeIdentity(parameterType, catalog) ||
          (composite(column.typeName) !== null &&
            composite(column.typeName) === composite(parameterType))
  return same ? { kind: 'parameter', number } : { kind: 'unknown' }
}

const columnSource = (
  table: TableInfo,
  column: ColumnInfo,
  row: CandidateRow,
  catalog: CatalogSnapshot,
  parameterTypes: CheckParameterTypes | undefined,
): CheckColumnSource => {
  if (row.rewritten) return { kind: 'unknown' }
  if (column.generated !== 'none') return { kind: 'generated' }
  if (row.identityDefaults && column.identity !== null) return defaultSource(column, catalog)
  const assignment = row.assignment(column.name)
  if (assignment.kind === 'default') return defaultSource(column, catalog)
  if (assignment.kind !== 'value') return { kind: assignment.kind }
  const node = assignment.node as {
    ParamRef?: { number?: number }
    A_Const?: { isnull?: boolean }
    ColumnRef?: { fields?: Node[] }
  }
  if (node.ParamRef?.number)
    return parameterSource(node.ParamRef.number, column, parameterTypes, catalog)
  if (node.A_Const?.isnull) return { kind: 'sql-null' }
  const fields = (node.ColumnRef?.fields ?? []).map(
    (field) => (field as { String?: { sval?: string } }).String?.sval,
  )
  const proposed = fields.length === 2 && fields[0] === 'excluded' ? fields[1] : undefined
  const proposedColumn = table.columns.find((item) => item.name === proposed)
  if (!row.excluded || !proposedColumn) return { kind: 'unknown' }
  const source = columnSource(table, proposedColumn, row.excluded, catalog, parameterTypes)
  if (source.kind === 'parameter')
    return parameterSource(source.number, column, parameterTypes, catalog)
  return source.kind === 'sql-null' ? source : { kind: 'unknown' }
}

const inputNeedsCoercion = (column: ColumnInfo, catalog: CatalogSnapshot): boolean => {
  let name = column.typeName
  let oid = column.typeOid
  let typeMod = column.typeMod ?? -1
  let unknownModifier = false
  const seen = new Set<number>()
  while (!seen.has(oid)) {
    seen.add(oid)
    const domain = catalog.domains.find((domain) => domain.oid === oid)
    if (!domain) break
    if (domain.baseTypeMod === undefined) unknownModifier = true
    else if (domain.baseTypeMod >= 0) typeMod = domain.baseTypeMod
    name = domain.baseTypeName
    oid = domain.baseTypeOid
  }
  const type = catalogScalarType(name)
  return (
    catalogRangeType(name, oid, catalog.domains, catalog.rangeTypes) !== null ||
    catalogMultirangeType(name, oid, catalog.domains, catalog.rangeTypes) !== null ||
    type === 'pg_catalog.name' ||
    type === 'pg_catalog."bit"' ||
    type === 'pg_catalog.varbit' ||
    type === 'pg_catalog.float4' ||
    type === 'pg_catalog.bpchar' ||
    ((type === 'pg_catalog."varchar"' || type === 'pg_catalog."numeric"') &&
      (unknownModifier || typeMod >= 0 || name.includes('(')))
  )
}

export function planCheckWrite(
  statement: Node,
  writes: readonly WriteValueLineage[],
  catalog: CatalogSnapshot | undefined,
  parameterTypes: CheckParameterTypes | undefined,
): CheckWritePlan | null {
  return planCheckWrites(statement, writes, catalog, parameterTypes)[0] ?? null
}

// Every row a statement can write is checked, even one it may never reach: a value that violates
// a CHECK is rejected before the server decides whether a row matched or an action fired. A row
// the statement can never reach meets no CHECK: an UPDATE of a partitioned table's ONLY scans
// none of its partitions, so neither it nor a MERGE's UPDATE action there changes any row.
export function planCheckWrites(
  statement: Node,
  writes: readonly WriteValueLineage[],
  catalog: CatalogSnapshot | undefined,
  parameterTypes: CheckParameterTypes | undefined,
): CheckWritePlan[] {
  if (!catalog) return []
  const insert = (
    statement as {
      InsertStmt?: {
        relation?: { relname?: string; schemaname?: string }
        cols?: Node[]
        selectStmt?: Node
        override?: string
        onConflictClause?: { action?: string; targetList?: Node[] }
      }
    }
  ).InsertStmt
  const update = (
    statement as {
      UpdateStmt?: {
        relation?: { relname?: string; schemaname?: string; inh?: boolean }
        targetList?: Node[]
      }
    }
  ).UpdateStmt
  const merge = (
    statement as {
      MergeStmt?: {
        relation?: { relname?: string; schemaname?: string; inh?: boolean }
        mergeWhenClauses?: Node[]
      }
    }
  ).MergeStmt
  const relation = insert?.relation ?? update?.relation ?? merge?.relation
  if (!relation?.relname) return []
  const matches = catalog.tables.filter(
    (item) =>
      item.name === relation.relname &&
      (relation.schemaname === undefined || item.schema === relation.schemaname),
  )
  const writtenMatches = matches.filter((item) =>
    writes.some(
      (write) => write.target.schema === item.schema && write.target.relation === item.name,
    ),
  )
  const resolved = writtenMatches.length === 1 ? writtenMatches : matches
  if (resolved.length !== 1) return []
  const table = resolved[0]!
  const groups = catalogCheckGroups(
    [table],
    catalog.domains,
    [],
    catalog.enums,
    catalog.rangeTypes,
    catalog.compositeTypeGraph,
    {},
    catalog.functions,
    catalog.tables,
  )
  // The columns the checks read, and the partition key where a written row is routed.
  const used = new Set(
    groups.flatMap((group) =>
      [...group.checks, ...catalogRoutedEntries(group)].flatMap(({ plan }) => plan.inputs),
    ),
  )
  // An UPDATE through an inheritance parent changes rows of its children too, each checked in the
  // child that stores it; a partitioned table's rows are routed by their new key, except a row a
  // foreign partition stores, which its wrapper changes in place unchecked; ONLY keeps to the
  // parent's own rows, of which a partitioned table has none.
  const reached = (relation: { inh?: boolean } | undefined): boolean =>
    relation?.inh === true || table.relkind !== 'p'
  const updated = (relation: { inh?: boolean } | undefined): CheckRelation =>
    (relation?.inh === true && table.relkind !== 'p' && table.hasDescendants) ||
    (table.relkind === 'p' && table.foreignInTree)
      ? 'stored'
      : 'written'
  const domainColumns = table.columns.filter((column) => {
    const domain = catalog.domains.find((item) => item.oid === column.typeOid)
    return domain !== undefined && domainChecked(domain, catalog.domains)
  })
  if (!used.size && !domainColumns.length) return []

  const rewrites = table.writeRewritesTree
  const rewritten = (operation: 'insert' | 'update') =>
    rewrites.insteadOf.includes(operation) || rewrites.insteadRules.includes(operation)
  const insertNames = (cols: readonly Node[] | undefined) => {
    const explicit = (cols ?? []).flatMap((node) => {
      const name = resTarget(node)?.name
      return name ? [name] : []
    })
    return explicit.length ? explicit : table.columns.map((column) => column.name)
  }
  const partialNames = (cols: readonly Node[] | undefined) =>
    new Set(
      (cols ?? []).flatMap((node) => {
        const target = resTarget(node)
        return target?.name && target.indirection?.length ? [target.name] : []
      }),
    )
  const rows: CandidateRow[] = []
  if (insert) {
    const names = insertNames(insert.cols)
    const partial = partialNames(insert.cols)
    const identityDefaults = insert.override === 'OVERRIDING_USER_VALUE'
    const select = (
      insert.selectStmt as
        | {
            SelectStmt?: {
              valuesLists?: Node[]
              targetList?: Node[]
              op?: string
            }
          }
        | undefined
    )?.SelectStmt
    const row = (values: Parameters<typeof insertRow>[2]) =>
      insertRow(names, partial, values, rewritten('insert'), identityDefaults)
    const proposed = !insert.selectStmt
      ? [row('defaults')]
      : select?.valuesLists?.length
        ? select.valuesLists.map((list) =>
            row((list as { List?: { items?: Node[] } }).List?.items ?? []),
          )
        : select?.op === 'SETOP_NONE' &&
            select.targetList?.every((node) => {
              const value = resTarget(node)?.val as { ColumnRef?: { fields?: Node[] } } | undefined
              return !value?.ColumnRef?.fields?.some((field) => 'A_Star' in field)
            })
          ? [row(select.targetList.map((node) => resTarget(node)?.val))]
          : [row('unknown')]
    rows.push(...proposed)
    // The row a conflict updates is the one the proposed row conflicts with, stored where the
    // proposed row would be; through a partitioned table, the update fails unless the new row
    // stays in that partition.
    if (insert.onConflictClause?.action === 'ONCONFLICT_UPDATE')
      for (const excluded of proposed)
        rows.push(
          updateRow(
            insert.onConflictClause.targetList ?? [],
            table.relkind === 'p' ? 'stored' : 'written',
            true,
            rewritten('insert') || rewritten('update'),
            excluded,
          ),
        )
  } else if (update)
    rows.push(
      updateRow(
        update.targetList ?? [],
        updated(update.relation),
        reached(update.relation),
        rewritten('update'),
      ),
    )
  else if (merge)
    for (const node of merge.mergeWhenClauses ?? []) {
      const arm = (
        node as {
          MergeWhenClause?: {
            commandType?: string
            override?: string
            targetList?: Node[]
            values?: Node[]
          }
        }
      ).MergeWhenClause
      if (arm?.commandType === 'CMD_UPDATE')
        rows.push(
          updateRow(
            arm.targetList ?? [],
            updated(merge.relation),
            reached(merge.relation),
            rewritten('update'),
          ),
        )
      else if (arm?.commandType === 'CMD_INSERT')
        rows.push(
          insertRow(
            insertNames(arm.targetList),
            partialNames(arm.targetList),
            arm.values?.length ? arm.values : 'defaults',
            rewritten('insert'),
            arm.override === 'OVERRIDING_USER_VALUE',
          ),
        )
    }
  return rows.map((row) => ({
    table,
    operation: row.operation,
    relation: row.relation,
    columns: (row.reached ? [...used] : []).map((name) => ({
      name,
      source: columnSource(
        table,
        table.columns.find((item) => item.name === name)!,
        row,
        catalog,
        parameterTypes,
      ),
    })),
    domainColumns: domainColumns
      .map((column) => ({
        name: column.name,
        source: columnSource(table, column, row, catalog, parameterTypes),
      }))
      .filter(({ source }) => row.reached || source.kind === 'parameter'),
    canPrevalidate: !row.rewritten,
  }))
}

export function planCheckInputs(
  statement: Node,
  writes: readonly WriteValueLineage[],
  catalog: CatalogSnapshot | undefined,
  parameterTypes: CheckParameterTypes | undefined,
  inputMode: (column: ColumnInfo) => 'public' | 'skip' | undefined = () => undefined,
): CheckInputPlan[] {
  const plans = new Map<string, CheckInputPlan>()
  for (const plan of planCheckWrites(statement, writes, catalog, parameterTypes)) {
    if (!plan.canPrevalidate) continue
    const columns = parameterColumns(plan.table, plan.columns, catalog, inputMode)
    const domainColumns = parameterColumns(plan.table, plan.domainColumns, catalog, inputMode)
    if (!columns.length && !domainColumns.length) continue
    const nulls = [
      ...new Map(
        [...plan.domainColumns, ...plan.columns].map((item) => [item.name, item]),
      ).values(),
    ].flatMap(({ name, source }) => {
      const column = plan.table.columns.find((item) => item.name === name)!
      return source.kind === 'sql-null' &&
        !column.notNull &&
        takesColumn(column, catalog, inputMode)
        ? [name]
        : []
    })
    const key = JSON.stringify([plan.operation, plan.relation, columns, domainColumns, nulls])
    if (!plans.has(key))
      plans.set(key, {
        table: plan.table,
        operation: plan.operation,
        relation: plan.relation,
        columns,
        nulls,
        domainColumns,
      })
  }
  return [...plans.values()]
}

// The checks of domain parameters across a statement's rows, in the order the server meets them:
// it converts each bound parameter through its type's input, first to last and before the
// statement runs, so before any table CHECK, and a parameter has one type however many columns
// it is written to.
export function inParameterOrder<Item extends { parameter: number }>(
  items: readonly Item[],
): Item[] {
  const first = new Map<number, Item>()
  for (const item of items) if (!first.has(item.parameter)) first.set(item.parameter, item)
  return [...first.values()].sort((left, right) => left.parameter - right.parameter)
}

// The domain constraints the server meets reading a statement's parameter as its described type:
// the domain the type is, if it is one, whether that domain or one beneath it declares a CHECK,
// and whether one declares NOT NULL; and whether a domain declaring either lies within the type,
// as an array's element, a composite's field or a range's bound, which the server reads through
// that domain's input.
export function parameterDomainConstraints(
  oid: number | undefined,
  types: readonly DescribedType[] | undefined,
  domains: readonly DomainInfo[],
): { domain: DomainInfo | null; checked: boolean; notNull: boolean; within: boolean } {
  const described = new Map((types ?? []).map((type) => [type.oid, type]))
  const chain = (start: number): DomainInfo[] => {
    const layers: DomainInfo[] = []
    for (
      let layer = domains.find((item) => item.oid === start);
      layer && !layers.includes(layer);
      layer = domains.find((item) => item.oid === layer!.baseTypeOid)
    )
      layers.push(layer)
    return layers
  }
  const constrained = (layers: readonly DomainInfo[]) =>
    layers.some((layer) => layer.notNull || layer.checks.length > 0)
  // Whether a constrained domain lies at or below the type; a type not described may hold one.
  const reaches = (typeOid: number, seen: ReadonlySet<number>): boolean => {
    if (seen.has(typeOid)) return false
    const type = described.get(typeOid)
    if (!type) return true
    const inner = new Set([...seen, typeOid])
    switch (type.kind) {
      case 'domain':
        return constrained(chain(typeOid)) || reaches(type.base, inner)
      case 'array':
        return reaches(type.element, inner)
      case 'composite':
        return type.fields.some((field) => reaches(field.type, inner))
      case 'range':
        return reaches(type.subtype, inner)
      case 'multirange':
        return reaches(type.range, inner)
    }
    return false
  }
  if (oid === undefined) return { domain: null, checked: false, notNull: false, within: false }
  const layers = chain(oid)
  const top = described.get(oid)
  return {
    domain: layers[0] ?? null,
    checked: layers.some((layer) => layer.checks.length > 0),
    notNull: layers.some((layer) => layer.notNull),
    within:
      top?.kind === 'domain'
        ? reaches(top.base, new Set([oid]))
        : top === undefined || reaches(oid, new Set()),
  }
}

const parameterColumns = (
  table: TableInfo,
  written: CheckWritePlan['columns'],
  catalog: CatalogSnapshot | undefined,
  inputMode: (column: ColumnInfo) => 'public' | 'skip' | undefined,
): CheckInputPlan['columns'] =>
  written.flatMap(({ name, source }) => {
    if (source.kind !== 'parameter') return []
    const column = table.columns.find((column) => column.name === name)!
    return takesColumn(column, catalog, inputMode) ? [{ name, parameter: source.number }] : []
  })

// Whether the target's CHECK input reads a written column's value.
const takesColumn = (
  column: ColumnInfo,
  catalog: CatalogSnapshot | undefined,
  inputMode: (column: ColumnInfo) => 'public' | 'skip' | undefined,
): boolean => {
  // A target whose parameters take a public value converts it for the evaluator itself, and
  // leaves to the database a column whose public value its CHECK adapter does not read yet.
  const mode = inputMode(column)
  if (mode === 'public') return true
  if (mode === 'skip') return false
  if (
    catalogArrayType(
      column.typeName,
      column.typeOid,
      catalog?.domains ?? [],
      catalog?.enums ?? [],
      catalog?.rangeTypes ?? [],
      undefined,
      catalog?.compositeTypeGraph,
    )
  )
    return false
  if (catalogVectorType(column.typeName, column.typeOid, catalog?.domains ?? [])) return false
  if (catalogTemporalType(column.typeName, column.typeOid, catalog?.domains ?? [])) return false
  if (catalogPointType(column.typeName, column.typeOid, catalog?.domains ?? [])) return false
  if (catalogLineType(column.typeName, column.typeOid, catalog?.domains ?? [])) return false
  if (catalogLsegType(column.typeName, column.typeOid, catalog?.domains ?? [])) return false
  if (catalogMoneyType(column.typeName, column.typeOid, catalog?.domains ?? [])) return false
  if (catalogTsvectorType(column.typeName, column.typeOid, catalog?.domains ?? [])) return false
  if (catalogTsqueryType(column.typeName, column.typeOid, catalog?.domains ?? [])) return false
  if (catalogAclitemType(column.typeName, column.typeOid, catalog?.domains ?? [])) return false
  if (catalogXidType(column.typeName, column.typeOid, catalog?.domains ?? [])) return false
  if (catalogCidType(column.typeName, column.typeOid, catalog?.domains ?? [])) return false
  if (catalogPgLsnType(column.typeName, column.typeOid, catalog?.domains ?? [])) return false
  if (catalogInternalCharType(column.typeName, column.typeOid, catalog?.domains ?? [])) return false
  if (catalogTidType(column.typeName, column.typeOid, catalog?.domains ?? [])) return false
  if (catalogXid8Type(column.typeName, column.typeOid, catalog?.domains ?? [])) return false
  if (catalogSnapshotType(column.typeName, column.typeOid, catalog?.domains ?? [])) return false
  if (catalogRangeType(column.typeName, column.typeOid, catalog?.domains ?? [])) return false
  if (catalogMultirangeType(column.typeName, column.typeOid, catalog?.domains ?? [])) return false
  if (catalogJsonType(column.typeName, column.typeOid, catalog?.domains ?? [])) return false
  if (catalogJsonbType(column.typeName, column.typeOid, catalog?.domains ?? [])) return false
  if (catalogXmlType(column.typeName, column.typeOid, catalog?.domains ?? [])) return false
  if (catalogJsonpathType(column.typeName, column.typeOid, catalog?.domains ?? [])) return false
  if (catalogOidType(column.typeName, column.typeOid, catalog?.domains ?? [])) return false
  if (catalogPolygonType(column.typeName, column.typeOid, catalog?.domains ?? [])) return false
  if (catalogPathType(column.typeName, column.typeOid, catalog?.domains ?? [])) return false
  if (catalogCircleType(column.typeName, column.typeOid, catalog?.domains ?? [])) return false
  if (catalogBoxType(column.typeName, column.typeOid, catalog?.domains ?? [])) return false
  if (catalog && inputNeedsCoercion(column, catalog)) return false
  return true
}

/**
 * What the enforced CHECKs of the written tables say about a statement's
 * parameters, by parameter index: a parameter written to a column takes the
 * literals the column admits, and parameters written to one row together
 * take the cases of that row, projected onto the columns they supply. The
 * columns they leave to defaults or to the stored row may hold anything, so
 * dropping them only widens the cases.
 */
export function checkInputCases(
  plans: readonly CheckInputPlan[],
  catalog: CheckCaseCatalog,
  parameterCount: number,
): OutputCheckCases | undefined {
  const restrictions = new Map<number, OutputLiterals[]>()
  const groups: OutputCaseGroup[] = []
  for (const plan of plans) {
    const cases = tableCheckCases(catalog, plan.table.schema, plan.table.name, 'written')
    for (const { name, parameter } of plan.columns) {
      const column = cases.columns.get(name)
      if (!column?.kind || column.summary.values === null) continue
      const list = restrictions.get(parameter - 1) ?? []
      list.push({ kind: column.kind, values: column.summary.values })
      restrictions.set(parameter - 1, list)
    }
    for (const group of cases.groups) {
      const selected = plan.columns.flatMap(({ name, parameter }) => {
        const position = group.columns.indexOf(name)
        return position < 0 ? [] : [{ index: parameter - 1, position }]
      })
      const indices = new Set(selected.map(({ index }) => index))
      if (selected.length < 2 || indices.size < selected.length) continue
      selected.sort((left, right) => left.index - right.index)
      const merged = projectCases(
        group,
        selected.map(({ position }) => position),
        cases,
      )
      if (merged.length < 2) continue
      groups.push({
        columns: selected.map(({ index }) => index),
        kinds: selected.map(({ position }) => cases.columns.get(group.columns[position]!)!.kind),
        cases: merged,
      })
    }
  }
  // A parameter written to several columns must pass each one's CHECKs.
  const literals = Array.from({ length: parameterCount }, (_, index): OutputLiterals | null => {
    const list = restrictions.get(index)
    if (!list?.length || list.some((item) => item.kind !== list[0]!.kind)) return null
    const values = list
      .slice(1)
      .reduce<readonly string[]>(
        (kept, item) => kept.filter((value) => item.values.includes(value)),
        list[0]!.values,
      )
    return { kind: list[0]!.kind, values }
  })
  if (groups.length === 0 && literals.every((item) => item === null)) return undefined
  return { literals, groups }
}
