import {
  columnLiterals,
  projectCases,
  tableCheckCases,
  type OutputCaseGroup,
  type OutputCheckCases,
  type OutputLiterals,
} from '../../query/check-cases.js'
import type { CheckCaseCatalog } from '../../query/types.js'
import type { Node } from 'libpg-query'
import type {
  CatalogSnapshot,
  ColumnInfo,
  CompositeTypeGraph,
  DomainInfo,
  EnumInfo,
  RangeTypeInfo,
  TableInfo,
} from '../../catalog/types.js'
import type { WriteValueLineage } from '../../query/value-lineage.js'
import type { DescribedType } from '../../contract-gate.js'
import {
  catalogCheckGroups,
  catalogRoutedEntries,
  planningFirst,
  type CatalogCheckGroup,
  type CatalogCheckPlan,
  type CatalogRoute,
} from '../../sql-semantics/catalog-checks.js'
import { parseIfSql } from '../../sql-parser.js'
import { STRICT_TOTAL_BUILTINS } from '../../query/builtin-totality-tables.js'
import { ALWAYS_NOT_NULL_BUILTINS } from '../../query/nullability-walk.js'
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
  catalogBaseScalarType,
  catalogEnumDefinition,
  catalogVectorType,
  catalogTypeNames,
  compositeDomainBaseType,
} from '../../sql-semantics/catalog-types.js'
import {
  catalogScalarType,
  enumType,
  type EnumDefinition,
  type ScalarType,
} from '../../sql-semantics/expressions.js'
import { checkRustValueTypeOrNull } from './check-rust-value-types.js'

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
  // The columns a NOT NULL constraint of a relation the row may be checked in holds, which the
  // server checks before any CHECK; `filled` where the value the statement leaves to the database
  // there is never NULL. None for a row the statement can never write.
  notNull: readonly { name: string; source: CheckColumnSource; filled: boolean }[]
  // The non-generated columns an UPDATE leaves unchanged from the stored row: never read through
  // their domain, and validated immutable CHECKs reading only them already hold.
  kept: readonly string[]
  // Every column given a parameter of the column's own type; none for a row the statement can
  // never write.
  written: readonly { name: string; parameter: number }[]
  canPrevalidate: boolean
}

export interface CheckInputPlan {
  table: TableInfo
  operation: 'insert' | 'update'
  relation: CheckRelation
  // The parameters the table's CHECKs read, by the column each is written to.
  columns: readonly { name: string; parameter: number }[]
  // The columns the table's CHECKs or their domains' read that the statement writes as NULL, and
  // those a NOT NULL constraint holds, which the server refuses before any check.
  nulls: readonly string[]
  // The parameters written to a column whose domain has CHECKs, in column order.
  domainColumns: readonly { name: string; parameter: number }[]
  // The parameters written to a column a NOT NULL constraint holds, whose value decides it.
  notNullColumns: readonly { name: string; parameter: number }[]
  // The columns a NOT NULL constraint holds whose value the statement leaves to the database where
  // it is never NULL.
  filled: readonly string[]
  // The non-generated columns an UPDATE leaves unchanged from the stored row.
  kept: readonly string[]
  // Every column the target's input takes that is given a parameter of the column's own type,
  // which the server reads as that type's input reads it.
  written: readonly { name: string; parameter: number }[]
}

// The relations a row written to a table is checked in: the table, or the partitions storing rows
// below a partitioned one, which routing picks from.
export const checkedRelations = (table: TableInfo, tables: readonly TableInfo[]): TableInfo[] =>
  table.relkind !== 'p'
    ? [table]
    : tables
        .filter(
          (item) =>
            item.partitionBound?.parent.schema === table.schema &&
            item.partitionBound.parent.name === table.name,
        )
        .flatMap((partition) => checkedRelations(partition, tables))

const quoteIdentifierAlways = (name: string): string => `"${name.replaceAll('"', '""')}"`

// The name the server's messages print for a domain (format_type_be), as the search path the
// catalog was read under shows it and quote_all_identifiers quotes it; a domain read without that
// name is printed qualified, as the server prints one its search path does not show.
export const domainMessageName = (domain: DomainInfo, quoteAllIdentifiers = false): string => {
  if (!quoteAllIdentifiers) return domain.printedName ?? domain.quotedName
  const visible = domain.printedName !== undefined && domain.printedName !== domain.quotedName
  return visible
    ? quoteIdentifierAlways(domain.name)
    : `${quoteIdentifierAlways(domain.schema)}.${quoteIdentifierAlways(domain.name)}`
}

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

// A column's domain where that domain or one beneath it declares NOT NULL, and none in the chain
// declares a CHECK (which would otherwise evaluate it as a checked domain column).
export function notNullOnlyDomain(
  column: ColumnInfo,
  domains: readonly DomainInfo[],
): { readonly domain: DomainInfo; readonly filled: boolean } | null {
  const top = domains.find((item) => item.oid === column.typeOid)
  if (!top || domainChecked(top, domains)) return null
  const seen = new Set<number>()
  let notNull = false
  for (
    let layer: DomainInfo | undefined = top;
    layer && !seen.has(layer.oid);
    layer = domains.find((item) => item.oid === layer!.baseTypeOid)
  ) {
    seen.add(layer.oid)
    if (layer.notNull) notNull = true
  }
  if (!notNull) return null
  return { domain: top, filled: columnDefaultNeverNull(column, domains) }
}

// The evaluator type and Rust value kind of a table column, matching catalog-check-binder's
// resolution of column references. Returns null for types the evaluator does not represent.
export function resolveColumnCheckType(
  column: Pick<ColumnInfo, 'typeName' | 'typeOid'>,
  domains: readonly DomainInfo[],
  enums: readonly EnumInfo[] = [],
  rangeTypes: readonly RangeTypeInfo[] = [],
  compositeGraph?: CompositeTypeGraph,
): {
  readonly type: ScalarType
  readonly rustType: string
  readonly enum?: EnumDefinition
} | null {
  const definition = catalogEnumDefinition(column.typeName, enums, column.typeOid, domains)
  if (definition) {
    const type = enumType(definition)
    const rustType = checkRustValueTypeOrNull(type)
    return rustType ? { type, rustType, enum: definition } : null
  }
  const domain = domains.find((item) => item.oid === column.typeOid)
  const type =
    catalogArrayType(
      column.typeName,
      column.typeOid,
      domains,
      enums,
      rangeTypes,
      undefined,
      compositeGraph,
    ) ??
    catalogBaseScalarType(column.typeName, column.typeOid, domains, rangeTypes) ??
    catalogCompositeType(column.typeName, compositeGraph, rangeTypes) ??
    compositeDomainBaseType(domain, domains, compositeGraph, rangeTypes)
  if (!type) return null
  const rustType = checkRustValueTypeOrNull(type)
  return rustType ? { type, rustType } : null
}

// Whether the server plans a check before it reaches any check's verdict and may fail there: one
// whose planning fails, or one the evaluator leaves wholly undecided where a part the planner
// computes may fail.
export const plannedFirst = (plan: CatalogCheckPlan): boolean => planningFirst(plan)
// Whether a check has planning-time constant parts computed only at run time (not statically
// failing or wholly undecided): its planning probe runs at the planning position, and on success
// its verdict runs at the verdict position.
export const hasRuntimePlanning = (plan: CatalogCheckPlan): boolean =>
  !planningFirst(plan) && plan.planningExpression !== undefined

// PostgreSQL orders a relation's CHECKs by strcmp of their names, the bytes of their encoding.
const byName = (
  left: { readonly plan: CatalogCheckPlan },
  right: { readonly plan: CatalogCheckPlan },
): number => Buffer.compare(Buffer.from(left.plan.name), Buffer.from(right.plan.name))

// A group's checks in the order the server meets them. It plans every check before it reaches any
// verdict: a table's in the order of their names, as ExecRelCheck prepares them for the first row;
// a domain's in the order the group gives, as it loads the domain's constraints. The verdicts
// follow in the group's order.
const planningOrder = <Check extends { readonly plan: CatalogCheckPlan }>(
  kind: 'table' | 'domain',
  checks: readonly Check[],
): Check[] => {
  const planned = checks.filter(({ plan }) => plannedFirst(plan))
  return [
    ...(kind === 'table' ? planned.sort(byName) : planned),
    ...checks.filter(({ plan }) => !plannedFirst(plan)),
  ]
}

// The check groups, each table's, each partition's a routed row may land in and each domain's
// checks in the order the server meets them.
export function serverCheckGroups(
  ...args: Parameters<typeof catalogCheckGroups>
): CatalogCheckGroup[] {
  const route = (node: CatalogRoute): CatalogRoute => {
    if (node.kind === 'leaf')
      return {
        ...node,
        checks: { ...node.checks, checks: planningOrder('table', node.checks.checks) },
      }
    if (node.kind !== 'level') return node
    return {
      ...node,
      partitions: node.partitions.map((partition) => ({
        ...partition,
        route: route(partition.route),
      })),
      otherwise: route(node.otherwise),
      undecided: node.undecided && {
        ...node.undecided,
        checks: planningOrder('table', node.undecided.checks),
      },
    }
  }
  return catalogCheckGroups(...args).map((group) => ({
    ...group,
    checks: planningOrder(group.kind, group.checks),
    ...(group.routing ? { routing: route(group.routing) } : {}),
  }))
}

// A table's NOT NULL constraint on a column, as ExecConstraints checks a row against it, with what
// the column holds where a statement leaves it to the database: an INSERT computes its default or
// its identity, an UPDATE keeps the stored value.
export interface NotNullColumn {
  readonly name: string
  // The constraint's name, as the catalog holds it.
  readonly constraint: string
  // The server's message refusing NULL in the column (ReportNotNullViolationError).
  readonly message: string
  // Whether the value an INSERT computes for the column is never NULL.
  readonly computed: boolean
  // Whether the value a stored row holds is never NULL: the constraint is validated.
  readonly kept: boolean
}

// Whether a TypeName AST node names a built-in pg_catalog type (not a user type or custom cast).
const isBuiltinCastTarget = (typeName: unknown): boolean => {
  const tn = typeName as { names?: Node[] } | undefined
  const parts = (tn?.names ?? []).map(
    (part) => (part as { String?: { sval?: string } }).String?.sval,
  )
  const base =
    parts.length === 1
      ? parts[0]
      : parts.length === 2 && parts[0] === 'pg_catalog'
        ? parts[1]
        : undefined
  return base !== undefined && catalogScalarType(base) !== null
}

// What an expression the catalog renders, a column's or a domain's default, is never NULL as: a
// constant that is not NULL, or a quoted one read as its type (InputFunctionCall refuses to make
// NULL), or a built-in cast / array constructor / boolean/null test / COALESCE / total CASE /
// unary sign over never-NULL operands; a session clock/identity SQLValueFunction; or a call of a
// builtin that never returns NULL, or none for arguments that are not NULL. Anything else may be
// NULL.
const neverNull = (node: Node | undefined): boolean => {
  if (!node) return false
  const fields = node as {
    A_Const?: { isnull?: boolean }
    TypeCast?: { arg?: Node; typeName?: unknown }
    SQLValueFunction?: { op?: string }
    A_ArrayExpr?: { elements?: Node[] }
    NullTest?: { arg?: Node }
    BooleanTest?: { arg?: Node }
    CoalesceExpr?: { args?: Node[] }
    CaseExpr?: { args?: Node[]; defresult?: Node }
    BoolExpr?: { boolop?: string; args?: Node[] }
    A_Expr?: { kind?: string; name?: Node[]; lexpr?: Node; rexpr?: Node }
    FuncCall?: { funcname?: Node[]; args?: Node[]; over?: unknown }
  }
  if (fields.A_Const) return fields.A_Const.isnull !== true
  if (fields.A_ArrayExpr) return true
  if (fields.NullTest || fields.BooleanTest) return true
  if (fields.CoalesceExpr) return (fields.CoalesceExpr.args ?? []).some((arg) => neverNull(arg))
  if (fields.CaseExpr) {
    if (!neverNull(fields.CaseExpr.defresult)) return false
    return (fields.CaseExpr.args ?? []).every((arm) =>
      neverNull((arm as { CaseWhen?: { result?: Node } }).CaseWhen?.result),
    )
  }
  if (fields.BoolExpr) {
    const args = fields.BoolExpr.args ?? []
    if (fields.BoolExpr.boolop === 'NOT_EXPR') return neverNull(args[0])
    return args.length > 0 && args.every((arg) => neverNull(arg))
  }
  if (fields.A_Expr) {
    const op =
      fields.A_Expr.name?.length === 1
        ? (fields.A_Expr.name[0] as { String?: { sval?: string } }).String?.sval
        : undefined
    if (
      fields.A_Expr.kind === 'AEXPR_OP' &&
      fields.A_Expr.lexpr === undefined &&
      (op === '-' || op === '+')
    )
      return neverNull(fields.A_Expr.rexpr)
    return false
  }
  if (fields.TypeCast) {
    const arg = fields.TypeCast.arg
    const quoted = (arg as { A_Const?: { sval?: unknown } } | undefined)?.A_Const
    if (quoted?.sval !== undefined) return true
    if ((arg as { A_ArrayExpr?: unknown } | undefined)?.A_ArrayExpr) return true
    return isBuiltinCastTarget(fields.TypeCast.typeName) && neverNull(arg)
  }
  if (fields.SQLValueFunction)
    return [
      'SVFOP_CURRENT_DATE',
      'SVFOP_CURRENT_TIME',
      'SVFOP_CURRENT_TIME_N',
      'SVFOP_CURRENT_TIMESTAMP',
      'SVFOP_CURRENT_TIMESTAMP_N',
      'SVFOP_LOCALTIME',
      'SVFOP_LOCALTIME_N',
      'SVFOP_LOCALTIMESTAMP',
      'SVFOP_LOCALTIMESTAMP_N',
      'SVFOP_CURRENT_USER',
      'SVFOP_USER',
      'SVFOP_SESSION_USER',
      'SVFOP_CURRENT_CATALOG',
      'SVFOP_CURRENT_ROLE',
    ].includes(fields.SQLValueFunction.op ?? '')
  const call = fields.FuncCall
  if (!call || call.over !== undefined) return false
  const name = (call.funcname ?? []).map(
    (part) => (part as { String?: { sval?: string } }).String?.sval,
  )
  const builtin =
    name.length === 1
      ? name[0]
      : name.length === 2 && name[0] === 'pg_catalog'
        ? name[1]
        : undefined
  if (builtin === undefined) return false
  if (ALWAYS_NOT_NULL_BUILTINS.has(builtin) || builtin === 'uuidv4') return true
  if (builtin === 'uuidv7') return (call.args ?? []).every((arg) => neverNull(arg))
  return STRICT_TOTAL_BUILTINS.has(builtin) && (call.args ?? []).every((arg) => neverNull(arg))
}

// Whether the default an INSERT computes for a column (its own, else its domain chain's nearest)
// is never NULL.
export function columnDefaultNeverNull(
  column: ColumnInfo,
  domains: readonly DomainInfo[],
): boolean {
  if (column.identity !== null) return true
  let computed: string | null = column.generated === 'none' ? column.defaultExpr : null
  if (column.generated === 'none' && !column.hasDefault) {
    computed = null
    const seen = new Set<number>()
    for (
      let domain = domains.find((item) => item.oid === column.typeOid);
      domain && !seen.has(domain.oid) && computed === null;
      domain = domains.find((item) => item.oid === domain!.baseTypeOid)
    ) {
      seen.add(domain.oid)
      computed = domain.default
    }
  }
  return computed !== null && neverNull(defaultExpression(computed))
}

// A default as the catalog renders it, parsed.
const defaultExpression = (text: string): Node | undefined =>
  (
    parseIfSql(`SELECT ${text}`)?.stmts?.[0]?.stmt as
      { SelectStmt?: { targetList?: { ResTarget?: { val?: Node } }[] } } | undefined
  )?.SelectStmt?.targetList?.[0]?.ResTarget?.val

// The NOT NULL constraint the catalog holds for a column, which PostgreSQL 18 renders as one.
const notNullConstraint = (table: TableInfo, column: string) =>
  table.constraints.find((constraint) => {
    if (constraint.type !== 'check' || constraint.columns.length !== 1) return false
    if (constraint.columns[0] !== column) return false
    const parsed = parseIfSql(
      `ALTER TABLE _pgsid_host ADD CONSTRAINT _pgsid_constraint ${constraint.definition}`,
    )?.stmts?.[0]?.stmt as
      | {
          AlterTableStmt?: {
            cmds?: { AlterTableCmd?: { def?: { Constraint?: { contype?: string } } } }[]
          }
        }
      | undefined
    return (
      parsed?.AlterTableStmt?.cmds?.[0]?.AlterTableCmd?.def?.Constraint?.contype ===
      'CONSTR_NOTNULL'
    )
  })

// The NOT NULL constraints the server checks a row of a relation against, in its order: each
// column's in column order, a virtual generated column's after the rest, as ExecConstraints
// computes those apart. None for a foreign table, whose rows the server hands to its wrapper
// unchecked, nor for a partitioned one, which stores no row. What an INSERT computes for a column is
// the written table's, the one the statement names, whose defaults a routed row takes.
export function notNullColumns(
  table: TableInfo,
  domains: readonly DomainInfo[],
  written: TableInfo = table,
): NotNullColumn[] {
  if (table.relkind === 'f' || table.relkind === 'p') return []
  const columns = table.columns.filter((column) => column.notNull)
  return [
    ...columns.filter((column) => column.generated !== 'virtual'),
    ...columns.filter((column) => column.generated === 'virtual'),
  ].map((own) => {
    const constraint = notNullConstraint(table, own.name)
    const column = written.columns.find((item) => item.name === own.name) ?? own
    return {
      name: own.name,
      constraint: constraint?.name ?? '',
      message: `null value in column "${own.name}" of relation "${table.name}" violates not-null constraint`,
      computed: columnDefaultNeverNull(column, domains),
      kept: own.identity !== null || constraint?.validated === true,
    }
  })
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
  const groups = serverCheckGroups(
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
  // The NOT NULL columns of the relations a row may be checked in, in the first's order. A value
  // the statement leaves to the database is never NULL there where an INSERT computes one that is
  // not, or an UPDATE keeps a stored one every such relation's constraint has validated.
  const relations = checkedRelations(table, catalog.tables)
  const notNull = new Map<string, { computed: boolean; kept: boolean }>()
  for (const relation of relations)
    for (const column of notNullColumns(relation, catalog.domains, table)) {
      const known = notNull.get(column.name)
      notNull.set(column.name, {
        computed: column.computed && (known?.computed ?? true),
        kept: column.kept && (known?.kept ?? true),
      })
    }
  for (const column of table.columns) {
    const info = notNullOnlyDomain(column, catalog.domains)
    if (!info) continue
    const known = notNull.get(column.name)
    notNull.set(column.name, {
      computed: info.filled && (known?.computed ?? true),
      kept: known?.kept ?? true,
    })
  }
  return rows.map((row) => ({
    table,
    operation: row.operation,
    relation: row.relation,
    notNull:
      row.reached && row.relation === 'written'
        ? [...notNull].map(([name, { computed, kept }]) => {
            const source = columnSource(
              table,
              table.columns.find((item) => item.name === name)!,
              row,
              catalog,
              parameterTypes,
            )
            return {
              name,
              source,
              filled:
                (source.kind === 'default' && computed) || (source.kind === 'previous' && kept),
            }
          })
        : [],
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
    kept:
      row.operation === 'update' && row.reached && !row.rewritten
        ? table.columns
            .filter(
              (column) =>
                columnSource(table, column, row, catalog, parameterTypes).kind === 'previous',
            )
            .map((column) => column.name)
        : [],
    written: row.reached
      ? table.columns.flatMap((column) => {
          const source = columnSource(table, column, row, catalog, parameterTypes)
          return source.kind === 'parameter'
            ? [{ name: column.name, parameter: source.number }]
            : []
        })
      : [],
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
    // A value's NULL-ness is all a NOT NULL constraint reads, which every input reads alike.
    const notNullColumns = plan.notNull.flatMap(({ name, source }) =>
      source.kind === 'parameter' ? [{ name, parameter: source.number }] : [],
    )
    const writtenNull = plan.notNull.filter(({ source }) => source.kind === 'sql-null')
    if (!columns.length && !domainColumns.length && !notNullColumns.length && !writtenNull.length)
      continue
    const nulls = [
      ...new Set([
        ...[
          ...new Map(
            [...plan.domainColumns, ...plan.columns].map((item) => [item.name, item]),
          ).values(),
        ].flatMap(({ name, source }) => {
          const column = plan.table.columns.find((item) => item.name === name)!
          return source.kind === 'sql-null' && takesColumn(column, catalog, inputMode) ? [name] : []
        }),
        ...writtenNull.map(({ name }) => name),
      ]),
    ]
    const filled = plan.notNull.flatMap(({ name, filled }) => (filled ? [name] : []))
    const key = JSON.stringify([
      plan.operation,
      plan.relation,
      columns,
      domainColumns,
      nulls,
      notNullColumns,
      filled,
      plan.kept,
    ])
    if (!plans.has(key))
      plans.set(key, {
        table: plan.table,
        operation: plan.operation,
        relation: plan.relation,
        columns,
        nulls,
        domainColumns,
        notNullColumns,
        filled,
        kept: plan.kept,
        written: plan.written.filter(({ name }) =>
          takesColumn(
            plan.table.columns.find((item) => item.name === name)!,
            catalog,
            inputMode,
          ),
        ),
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
      const admitted = columnLiterals(cases.columns.get(name))
      if (!admitted) continue
      const list = restrictions.get(parameter - 1) ?? []
      list.push(admitted)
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
    return {
      kind: list[0]!.kind,
      values,
      written: list[0]!.written.filter((value) => values.includes(value)),
    }
  })
  if (groups.length === 0 && literals.every((item) => item === null)) return undefined
  return { literals, groups }
}
