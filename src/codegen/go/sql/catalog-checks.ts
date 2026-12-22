import {
  catalogCompositeType,
  compositeContainerProfile,
} from '../../../sql-semantics/composite-profiles.js'
import { compositeNodes } from '../../shared/check-composite-types.js'
import {
  firstSettingRangeComparison,
  multirangeTypeProfile,
  rangeTypeProfile,
} from '../../../sql-semantics/range-profiles.js'
import {
  arrayElementFamily,
  arrayRangeProfile,
  arrayMultirangeProfile,
  rangeBoundProfiles,
  arrayElementIdentity,
  arrayInputPlan,
} from '../../shared/check-array-types.js'
import type { CatalogSnapshot, ColumnInfo, DomainInfo, TableInfo } from '../../../catalog/types.js'
import type { Config, GoTypeImport } from '../../../config/schema.js'
import {
  catalogRoutedEntries,
  type CatalogCheckGroup,
  type CatalogRoute,
} from '../../../sql-semantics/catalog-checks.js'
import { unknownRouteMessage } from '../../../sql-semantics/partition-routing.js'
import {
  catalogTemporalType,
  catalogArrayType,
  catalogVectorType,
  catalogRangeType,
  catalogMultirangeType,
  catalogNumericType,
  catalogJsonType,
  catalogJsonbType,
  catalogJsonpathType,
  catalogXmlType,
  catalogPointType,
  catalogLineType,
  catalogLsegType,
  catalogMoneyType,
  catalogTsvectorType,
  catalogTsqueryType,
  catalogAclitemType,
  catalogXidType,
  catalogUuidType,
  catalogCidType,
  catalogPgLsnType,
  catalogTidType,
  catalogInternalCharType,
  catalogXid8Type,
  catalogSnapshotType,
  catalogOidType,
  catalogPolygonType,
  catalogPathType,
  catalogCircleType,
  catalogBoxType,
} from '../../../sql-semantics/catalog-types.js'
import {
  enumType,
  isCatalogVectorType,
  isArrayLikeType,
  arrayLikeElementType,
} from '../../../sql-semantics/expressions.js'
import { portableCheckAtoms } from '../../shared/check-atom-support.js'
import { rangeComparisonSettings, type SettingName } from '../../shared/check-settings.js'
import { checkDatabaseHintParts, checkUnknownMessage } from '../../shared/check-diagnostics.js'
import {
  checkRustCallableNames,
  prepareCheckRustGroupParts,
  type CheckRustParts,
} from '../../shared/check-rust-source.js'
import { checkRustValueTypeOrNull } from '../../shared/check-rust-value-types.js'
import { checkTypeModifierCoercion } from '../../shared/check-type-modifiers.js'
import { arrayDimensionsMapping } from '../../shared/array-dimensions.js'
import { goDeclaredNames, translateGoEvaluatorChecks } from '../../shared/check-rust-transpile.js'
import { combineCheckRustParts } from '../../typescript/sql/check-rust-parts.js'
import { shippedGoEvaluator } from '../evaluator.js'
import { goRuntimeModule } from '../runtime-source.js'
import {
  go,
  goValueNames,
  printGoFile,
  type GoDeclaration,
  type GoExpression,
  type GoField,
  type GoStatement,
} from '../ast.js'
import { normalizeGoImports } from '../imports.js'
import {
  goHint,
  goMessageName,
  goSettingArgument,
  goSettings,
  withGoSettingsParameter,
} from '../setting-parameter.js'
import { goCheckValueTypes } from '../nulls.js'
import { assertUniqueGoNames, goName } from '../names.js'
import {
  addGoNullImport,
  GoValuePackageError,
  nullableGoType,
  resolveGoColumnType,
  resolveGoRelationType,
  localGoTypeContext,
  resolveGoPgType,
  storedGoColumnNotNull,
  storedGoDomainNotNull,
  type GoTypeContext,
  type ResolvedGoType,
} from '../type-mapping.js'
import {
  checkedRelations,
  domainChecked,
  domainMessageName,
  hasRuntimePlanning,
  notNullColumns,
  notNullOnlyDomain,
  plannedFirst,
  resolveColumnCheckType,
  serverCheckGroups,
} from '../../shared/check-inputs.js'
import { goCheckInputSource } from './check-inputs.js'
import {
  goCheckBaseOid,
  goCheckPublicConversion,
  goCheckCatalogVectorConversion,
  goCheckUnreadConversion,
  goCheckMappedFamily,
  goCallable,
  goCheckPublicSource,
  goMalformableAdapter,
  type GoCheckPublicConversion,
} from './check-public-inputs.js'
import { createGoCheckPublicContainers } from './check-public-containers.js'

// Whether CHECK inputs name the schema packages' types: without them a domain is its base type and
// the catalog's other types are named in the checks' own package.
const goCheckSchemaTypes = (config: Config, context: GoTypeContext | undefined): boolean =>
  Boolean(config.sql.codegen?.go?.schema && context)

// The config with domains typed as their base types.
const goWithoutDomainTypes = (config: Config): Config =>
  config.sql.codegen?.go
    ? {
        ...config,
        sql: {
          ...config.sql,
          codegen: { ...config.sql.codegen, go: { ...config.sql.codegen.go, domains: false } },
        },
      }
    : config

const goCheckTypeConfig = (config: Config, context: GoTypeContext | undefined): Config =>
  goCheckSchemaTypes(config, context) ? config : goWithoutDomainTypes(config)

// The catalog CHECK input types are resolved in: none where the context's package has no schema
// package beside it, so that the inputs take the types the queries there declare (a domain its base
// type, an enum or composite no type of its own).
const goCheckTypeCatalog = (
  catalog: CatalogSnapshot,
  context: GoTypeContext | undefined,
): CatalogSnapshot | undefined => (context?.baseDomains ? undefined : catalog)

const goCheckLocalContext = (context: GoTypeContext | undefined): GoTypeContext | undefined => {
  const local = localGoTypeContext(context)
  return local && context?.baseDomains ? { ...local, baseDomains: context.baseDomains } : local
}

// The type a table's CHECK input takes a column's value in, NULL aside.
export const goCheckColumnType = (
  table: TableInfo,
  column: ColumnInfo,
  catalog: CatalogSnapshot,
  config: Config,
  context: GoTypeContext | undefined,
): ResolvedGoType =>
  goCheckSchemaTypes(config, context)
    ? resolveGoColumnType(table.schema, table.name, column, catalog, config, context)
    : resolveGoPgType(
        column.typeName,
        goCheckTypeConfig(config, context),
        goCheckTypeCatalog(catalog, context),
        column.typeOid,
        goCheckLocalContext(context),
      )

// The type a domain's CHECK input takes its value in, NULL aside.
export const goCheckDomainType = (
  domain: DomainInfo,
  catalog: CatalogSnapshot,
  config: Config,
  context: GoTypeContext | undefined,
): ResolvedGoType =>
  resolveGoPgType(
    `${domain.schema}.${domain.name}`,
    goCheckTypeConfig(config, context),
    goCheckTypeCatalog(catalog, context),
    domain.oid,
    goCheckSchemaTypes(config, context) ? context : goCheckLocalContext(context),
  )

// The Go type a table's CHECK input holds a column's value in beneath any domain type naming it:
// the type a mapping gives the column, its type or its domain's base type, or else pgsid's own.
const goCheckColumnBase = (
  table: TableInfo,
  column: ColumnInfo,
  catalog: CatalogSnapshot,
  config: Config,
  context: GoTypeContext | undefined,
): GoExpression => {
  const schemaTypes = goCheckSchemaTypes(config, context)
  const mapping = schemaTypes
    ? config.sql.codegen?.go?.mappings.column[`${table.schema}.${table.name}.${column.name}`]
    : undefined
  if (
    mapping &&
    !arrayDimensionsMapping(mapping) &&
    !(typeof mapping === 'object' && 'jsonSchema' in mapping)
  )
    return resolveGoColumnType(table.schema, table.name, column, catalog, config, context).type
  return resolveGoPgType(
    column.typeName,
    goWithoutDomainTypes(config),
    schemaTypes ? catalog : goCheckTypeCatalog(catalog, context),
    column.typeOid,
    schemaTypes ? context : goCheckLocalContext(context),
  ).type
}

// The Go type a domain's CHECK input holds its value in beneath any domain type naming it.
const goCheckDomainBase = (
  domain: DomainInfo,
  catalog: CatalogSnapshot,
  config: Config,
  context: GoTypeContext | undefined,
): GoExpression =>
  resolveGoPgType(
    `${domain.schema}.${domain.name}`,
    goWithoutDomainTypes(config),
    goCheckTypeCatalog(catalog, context),
    domain.oid,
    goCheckSchemaTypes(config, context) ? context : goCheckLocalContext(context),
  ).type

// The public input of a CHECK validator holding a value of a type.
const goCheckValueType = (type: GoExpression): GoExpression =>
  go.index(go.selector(go.ident('pgsid'), 'CheckValue'), type)
// A field as callers supply it, beside the field the evaluator reads, of the same type.
const goExposedField = (internal: GoField): GoField => ({
  ...internal,
  type: goCheckValueType((internal.type as Extract<GoExpression, { kind: 'index' }>).right),
})

// The evaluation taking a caller's input, beside the exported one, for the package's own callers.
const goCheckFrom = (exported: string): string =>
  `${exported.charAt(0).toLowerCase()}${exported.slice(1)}From`

interface GoCheckInputField {
  name: string
  // The field as the evaluator reads it.
  internal: GoField
  // The field as callers supply it; the same field where no conversion stands between them.
  exposed: GoField
  portable?: string
  conversion?: GoCheckPublicConversion
  // A public field no check reads, which the evaluator's input leaves unset.
  unread?: boolean
  // An unread public field whose type cannot be read by the evaluator; a supplied non-null value
  // leaves the row undecided (unsupported).
  unreadUnsupported?: boolean
  type?: GoExpression
  notNull?: boolean
}
const containerTypes: ReadonlySet<string> = new Set([
  'RangeValue',
  'MultirangeValue',
  'ArrayValue',
  'CompositeValue',
])
// An input converted from its public value with the server's message for the error reading it
// raises: a container, whose message is for the error a part fails it with, or a type sent as text.
const convertedWithMessage = (field: GoCheckInputField | undefined): boolean =>
  Boolean(field?.conversion && (containerTypes.has(field.portable!) || field.conversion.message))
// The adapters that read text, which give the server's message for the error refusing it beside
// the value they read.
const goTextAdapters: ReadonlySet<string> = new Set([
  'checkRustName',
  'checkRustRefcursor',
  'checkRustText',
])
import { goSqlRuntime } from './runtime.js'

// The runtime value types a CHECK input can be read as.
// Statements that read a check's inputs in order and return as soon as a reading fails the check,
// with the given results ahead of the failure: an adapter's malformed value, or a read fault.
type GoReadSteps = ReturnType<typeof goReadSteps>
const goReadSteps = (results: GoExpression[]) => {
  const statements: GoStatement[] = []
  // The server's message for the error reading an input's text raises, by input.
  const messages = new Map<string, GoExpression>()
  let count = 0
  return {
    statements,
    messages,
    checked(expression: GoExpression, input: string): GoExpression {
      if (!goMalformableAdapter(expression)) return expression
      const text =
        expression.kind === 'call' &&
        expression.expression.kind === 'ident' &&
        goTextAdapters.has(expression.expression.name)
      const name = go.ident(`value${count}`)
      if (text) messages.set(input, go.ident(`message${count}`))
      count++
      statements.push(
        go.assign(text ? [name, messages.get(input)!, go.ident('ok')] : [name, go.ident('ok')], [
          expression,
        ]),
        go.if(go.not(go.ident('ok')), [
          go.return(
            ...results,
            go.address(
              go.composite(go.ident('checkReadFault'), [
                go.keyValue('input', go.string(input)),
                go.keyValue('malformed', go.ident('true')),
              ]),
            ),
          ),
        ]),
      )
      return name
    },
    read(expression: GoExpression): GoExpression {
      const name = go.ident(`read${count++}`)
      statements.push(
        go.assign([name, go.ident('fault')], [expression]),
        go.if(go.notEqual(go.ident('fault'), go.ident('nil')), [
          go.return(...results, go.ident('fault')),
        ]),
      )
      return name
    },
  }
}

const goCheckReadTypes: ReadonlySet<string> = new Set([
  'Int2Value',
  'Int4Value',
  'Int8Value',
  'Float4Value',
  'Float8Value',
  'PointValue',
  'LineValue',
  'LsegValue',
  'MoneyValue',
  'TsvectorValue',
  'TsqueryValue',
  'AclitemValue',
  'XidValue',
  'CidValue',
  'PgLsnValue',
  'TidValue',
  'InternalCharValue',
  'Xid8Value',
  'SnapshotValue',
  'RangeValue',
  'MultirangeValue',
  'CompositeValue',
  'JsonValue',
  'JsonbValue',
  'JsonpathValue',
  'XmlValue',
  'ArrayValue',
  'OidValue',
  'PolygonValue',
  'PathValue',
  'CircleValue',
  'BoxValue',
  'NetworkValue',
  'UuidValue',
  'MacaddrValue',
  'Macaddr8Value',
  'ByteaValue',
  'BitValue',
  'NumericValue',
  'TimeValue',
  'TimetzValue',
  'IntervalValue',
  'DateValue',
  'TimestampValue',
  'TimestamptzValue',
  'EnumValue',
  'TextValue',
  'BoolValue',
])

export function renderGoSchemaCheckArtifacts(
  tables: readonly TableInfo[],
  packageName: string,
  domains: readonly DomainInfo[],
  selectedDomains: readonly DomainInfo[],
  catalog: CatalogSnapshot,
  config: Config,
  context?: GoTypeContext,
  rustImportPath?: string,
  // Whether the evaluator needs the regular expression engine beyond what the inputs show.
  regex = false,
  // Runtime callables the inputs' reads call, which the checks themselves may not.
  callables: readonly string[] = [],
  // The value directory the project's own package lies in: the type context's, else one beneath
  // the check file's own package.
  valueImportPath?: string,
  // Whether statements read their parameters' text before running them.
  parameterReads = false,
): {
  checks: string
  // The pgsid value package's types the checks name.
  values: ReadonlySet<string>
  // The exported names the check file declares for its tables and domains, each with the one it
  // is made from.
  names: readonly GoCheckName[]
  // What the checks are translated from.
  parts: CheckRustParts | null
  rust: string | null
  // The checks translated against the runtime module's evaluator, for a caller that writes the
  // check file on its own.
  rustFiles: { checks: string } | null
} {
  const portableValueType = (name: string, oid: number | undefined): string | null => {
    if (catalogCompositeType(name, catalog.compositeTypeGraph, catalog.rangeTypes))
      return 'CompositeValue'
    if (
      catalogArrayType(
        name,
        oid,
        domains,
        catalog.enums,
        catalog.rangeTypes,
        undefined,
        catalog.compositeTypeGraph,
      )
    )
      return 'ArrayValue'
    if (catalogRangeType(name, oid, domains, catalog.rangeTypes)) return 'RangeValue'
    if (catalogMultirangeType(name, oid, domains, catalog.rangeTypes)) return 'MultirangeValue'
    if (catalogJsonType(name, oid, domains)) return 'JsonValue'
    if (catalogJsonbType(name, oid, domains)) return 'JsonbValue'
    if (catalogXmlType(name, oid, domains)) return 'XmlValue'
    if (catalogJsonpathType(name, oid, domains)) return 'JsonpathValue'
    if (catalogNumericType(name, oid, domains)) return 'NumericValue'
    if (catalogPointType(name, oid, domains)) return 'PointValue'
    if (catalogLineType(name, oid, domains)) return 'LineValue'
    if (catalogLsegType(name, oid, domains)) return 'LsegValue'
    if (catalogMoneyType(name, oid, domains)) return 'MoneyValue'
    if (catalogTsvectorType(name, oid, domains)) return 'TsvectorValue'
    if (catalogTsqueryType(name, oid, domains)) return 'TsqueryValue'
    if (catalogAclitemType(name, oid, domains)) return 'AclitemValue'
    if (catalogXidType(name, oid, domains)) return 'XidValue'
    if (catalogUuidType(name, oid, domains)) return 'UuidValue'
    if (catalogCidType(name, oid, domains)) return 'CidValue'
    if (catalogPgLsnType(name, oid, domains)) return 'PgLsnValue'
    if (catalogInternalCharType(name, oid, domains)) return 'InternalCharValue'
    if (catalogVectorType(name, oid, domains)) return 'ArrayValue'
    if (catalogTidType(name, oid, domains)) return 'TidValue'
    if (catalogXid8Type(name, oid, domains)) return 'Xid8Value'
    if (catalogSnapshotType(name, oid, domains)) return 'SnapshotValue'
    if (catalogOidType(name, oid, domains)) return 'OidValue'
    if (catalogPolygonType(name, oid, domains)) return 'PolygonValue'
    if (catalogPathType(name, oid, domains)) return 'PathValue'
    if (catalogCircleType(name, oid, domains)) return 'CircleValue'
    if (catalogBoxType(name, oid, domains)) return 'BoxValue'
    const type = catalogTemporalType(name, oid, domains)
    return type === 'pg_catalog."time"'
      ? 'TimeValue'
      : type === 'pg_catalog.timetz'
        ? 'TimetzValue'
        : type === 'pg_catalog."interval"'
          ? 'IntervalValue'
          : type === 'pg_catalog.date'
            ? 'DateValue'
            : type === 'pg_catalog."timestamp"'
              ? 'TimestampValue'
              : type === 'pg_catalog.timestamptz'
                ? 'TimestamptzValue'
                : null
  }
  const catalogGroups = serverCheckGroups(
    tables,
    domains,
    selectedDomains,
    catalog.enums,
    catalog.rangeTypes,
    catalog.compositeTypeGraph,
    {},
    catalog.functions,
    catalog.tables,
  )
  // A table without CHECKs of its own still has its domain columns' checks to evaluate.
  const groups = [
    ...tables.flatMap((table): CatalogCheckGroup[] => {
      const own = catalogGroups.find(
        (group) =>
          group.kind === 'table' &&
          group.source.schema === table.schema &&
          group.source.name === table.name,
      )
      if (own) return [own]
      return table.columns.some((column) => {
        const domain = domains.find((item) => item.oid === column.typeOid)
        return domain !== undefined && domainChecked(domain, domains)
      })
        ? [
            {
              name: `${table.schema}_${table.name}`,
              kind: 'table',
              source: { schema: table.schema, name: table.name },
              checks: [],
            },
          ]
        : []
    }),
    ...catalogGroups.filter((group) => group.kind === 'domain'),
  ]
  if (!groups.length)
    return { checks: '', values: new Set(), names: [], parts: null, rust: null, rustFiles: null }
  // Each group's names are made from its own: two groups whose names are made alike would declare
  // the same validators.
  assertUniqueGoNames(
    groups.map((group) => ({
      source: `${group.kind} ${group.source.schema}.${group.source.name}`,
      generated: goName(group.name),
    })),
    'CHECK input',
  )
  // A group's checks, then what its route runs beyond them.
  const groupEntries = new Map(
    groups.map((group) => [
      group.name,
      [
        ...group.checks.map((check) => ({ kind: group.kind, ...check })),
        ...catalogRoutedEntries(group),
      ],
    ]),
  )
  // A checked table's columns of a domain with CHECKs, in column order, each with its domain's
  // group. The server checks such a value against its domain as it reads or computes it, before
  // the row reaches the table's CHECKs. A domain without a group here gets one on a second pass.
  const columnDomains = new Map(
    groups.flatMap((group) => {
      if (group.kind !== 'table') return []
      const table = tables.find(
        (item) => item.schema === group.source.schema && item.name === group.source.name,
      )
      return [
        [
          group.name,
          (table?.columns ?? []).flatMap((column) => {
            const domain = domains.find((item) => item.oid === column.typeOid)
            const checked =
              domain &&
              groups.find(
                (item) =>
                  item.kind === 'domain' &&
                  item.source.schema === domain.schema &&
                  item.source.name === domain.name,
              )
            return checked ? [{ column: column.name, group: checked }] : []
          }),
        ] as const,
      ]
    }),
  )
  // Every column of a table, in column order, so reading faults on both checked and unread
  // columns stand in their exact column positions ahead of NOT NULLs and table CHECKs.
  const readColumnsOf = new Map(
    groups.flatMap((group) => {
      if (group.kind !== 'table') return []
      const table = tables.find(
        (item) => item.schema === group.source.schema && item.name === group.source.name,
      )
      return [[group.name, (table?.columns ?? []).map((column) => column.name)] as const]
    }),
  )
  const tableOf = (relation: { schema: string; name: string }): TableInfo | undefined =>
    catalog.tables.find((item) => item.schema === relation.schema && item.name === relation.name)
  // The NOT NULL constraints of a relation a row written to `written` is checked in.
  const notNullEntries = (relation: TableInfo, written: TableInfo): GoExpression[] =>
    notNullColumns(relation, catalog.domains, written).map((column) =>
      go.call(go.ident('checkNotNull'), [
        go.selector(row, 'nulls'),
        go.selector(row, 'filled'),
        go.string(`${relation.schema}.${relation.name}`),
        go.string(column.constraint),
        go.string(column.name),
        go.string(column.message),
      ]),
    )
  // A table's columns a NOT NULL constraint of a relation its row may be checked in holds, each
  // with whether the value a row leaves to the database there is always filled.
  const notNullOf = (written: TableInfo): Map<string, boolean> => {
    const columns = new Map<string, boolean>()
    for (const relation of checkedRelations(written, catalog.tables))
      for (const column of notNullColumns(relation, catalog.domains, written))
        columns.set(
          column.name,
          (columns.get(column.name) ?? true) && column.computed && column.kept,
        )
    for (const column of written.columns) {
      const info = notNullOnlyDomain(column, domains)
      if (!info) continue
      columns.set(column.name, (columns.get(column.name) ?? true) && info.filled)
    }
    return columns
  }
  // The domain a domain group checks, and whether a domain of its chain is NOT NULL.
  const domainNotNull = (group: { kind: string; source: { schema: string; name: string } }) => {
    const domain =
      group.kind === 'domain'
        ? domains.find(
            (item) => item.schema === group.source.schema && item.name === group.source.name,
          )
        : undefined
    const chain: DomainInfo[] = []
    for (
      let layer = domain;
      layer && !chain.includes(layer);
      layer = domains.find((item) => item.oid === layer!.baseTypeOid)
    )
      chain.push(layer)
    return domain && chain.some((layer) => layer.notNull) ? domain : undefined
  }
  // The values a group's NOT NULL constraints read, by column, each with whether the value a row
  // leaves to the database is always filled.
  const notNullInputs = (group: {
    kind: string
    source: { schema: string; name: string }
  }): Map<string, boolean> => {
    if (group.kind === 'domain')
      return new Map(domainNotNull(group) ? [['value', false] as const] : [])
    const written = tableOf(group.source)
    return written ? notNullOf(written) : new Map()
  }
  const reachedByColumns = new Set(
    tables.flatMap((table) =>
      groups.some(
        (group) =>
          group.kind === 'table' &&
          group.source.schema === table.schema &&
          group.source.name === table.name,
      )
        ? table.columns.flatMap((column) => {
            const domain = domains.find((item) => item.oid === column.typeOid)
            return domain && !selectedDomains.includes(domain) && domainChecked(domain, domains)
              ? [domain]
              : []
          })
        : [],
    ),
  )
  if (reachedByColumns.size)
    return renderGoSchemaCheckArtifacts(
      tables,
      packageName,
      domains,
      [...selectedDomains, ...reachedByColumns],
      catalog,
      config,
      context,
      rustImportPath,
      regex,
      callables,
      valueImportPath,
      parameterReads,
    )
  const { group: rustGroup, parts } = prepareCheckRustGroupParts(
    groups.flatMap((group) =>
      groupEntries.get(group.name)!.map(({ kind, plan, source }) => ({
        expression: portableCheckAtoms(
          hasRuntimePlanning(plan) ? (plan.verdictExpression ?? plan.expression) : plan.expression,
        ),
        ...(hasRuntimePlanning(plan)
          ? { planningExpression: portableCheckAtoms(plan.planningExpression!) }
          : {}),
        identity: {
          schema: group.source.schema,
          kind: kind === 'table' || kind === 'domain' ? group.kind : kind,
          owner: group.source.name,
          constraint: plan.name,
          declaredOn: { schema: source.schema, owner: source.name },
        },
      })),
    ),
    {},
    // A jsonpath input is read by jsonpath input, which the regular expression engine serves.
    regex ||
      tables.some((table) =>
        table.columns.some((column) =>
          catalogJsonpathType(column.typeName, column.typeOid, domains),
        ),
      ) ||
      selectedDomains.some((domain) =>
        catalogJsonpathType(domain.baseTypeName, domain.baseTypeOid, domains),
      ),
    callables,
  )
  if (rustGroup.source && !rustImportPath)
    throw new Error('Go Rust CHECK module requires an import path')
  // The settings each check is passed those it reads of as arguments.
  const settingReferences = (names: readonly SettingName[]): GoExpression[] =>
    names.map(goSettingArgument)
  const comparisonCode = (code: number): GoExpression =>
    code < firstSettingRangeComparison
      ? go.number(code)
      : go.call(go.selector(go.ident('checkruntime'), 'SettingRangeComparison'), [
          go.number(code),
          ...settingReferences(rangeComparisonSettings),
        ])
  const boundProfileNode = (
    node: NonNullable<ReturnType<typeof rangeBoundProfiles>>[number],
  ): GoExpression => {
    const rt = (name: string) => go.selector(go.ident('checkruntime'), name)
    const scalar = (value: string | number | boolean) =>
      typeof value === 'string'
        ? go.string(value)
        : typeof value === 'boolean'
          ? go.ident(String(value))
          : go.number(value)
    const { fields = [], ...values } = node
    return go.composite(rt('RangeBoundProfile'), [
      ...Object.entries(values).map(([key, value]) =>
        go.keyValue(
          key[0]!.toUpperCase() + key.slice(1),
          key === 'comparison' ? comparisonCode(node.comparison) : scalar(value),
        ),
      ),
      go.keyValue(
        'Fields',
        go.composite(
          go.slice(rt('RangeBoundField')),
          fields.map((field) =>
            go.composite(rt('RangeBoundField'), [
              go.keyValue('TypeName', go.string(field.typeName)),
              go.keyValue('Child', go.number(field.child)),
              go.keyValue('ComparisonAvailable', go.ident(String(field.comparisonAvailable))),
            ]),
          ),
        ),
      ),
    ])
  }

  const boundContext = (type: string): GoExpression => {
    const profile =
      rangeTypeProfile(type) ??
      multirangeTypeProfile(type) ??
      (type.startsWith('array:') ? (arrayRangeProfile(type) ?? arrayMultirangeProfile(type)) : null)
    const nodes = profile ? rangeBoundProfiles(profile) : []
    if (!nodes) throw new Error('Missing compiled array-bound range context')
    const runtime = (name: string) => go.selector(go.ident('checkruntime'), name)
    const records = nodes.map(boundProfileNode)
    return go.composite(runtime('RangeBoundContext'), [
      go.keyValue('Nodes', go.composite(go.slice(runtime('RangeBoundProfile')), records)),
    ])
  }
  const compositeContext = (type: string): GoExpression => {
    const nodes = compositeNodes(type)
    if (!nodes) throw new Error('Missing composite field context')
    const rt = (name: string) => go.selector(go.ident('checkruntime'), name)
    const bounds = (values: (typeof nodes)[number]['boundProfile']) =>
      go.composite(rt('RangeBoundContext'), [
        go.keyValue(
          'Nodes',
          go.composite(go.slice(rt('RangeBoundProfile')), values.map(boundProfileNode)),
        ),
      ])
    return go.composite(rt('CompositeTypePlan'), [
      go.keyValue('Kind', rt('CompositeTypePlanValue')),
      go.keyValue(
        'Value',
        go.composite(rt('CompositeTypeContext'), [
          go.keyValue(
            'Nodes',
            go.composite(
              go.slice(rt('CompositeTypeNode')),
              nodes.map((node) =>
                go.composite(rt('CompositeTypeNode'), [
                  go.keyValue('TypeName', go.string(node.typeName)),
                  go.keyValue('Kind', go.number(node.kind)),
                  go.keyValue('ElementType', go.string(node.elementType)),
                  go.keyValue('Child', go.number(node.child)),
                  go.keyValue(
                    'Fields',
                    go.composite(
                      go.slice(go.ident('int')),
                      node.fields.map((n) => go.number(n)),
                    ),
                  ),
                  go.keyValue('BoundProfile', bounds(node.boundProfile)),
                ]),
              ),
            ),
          ),
        ]),
      ),
    ])
  }
  let rustIndex = 0
  const row = go.ident('row')
  const inputHelpers = new Set<string>()
  const rustInputAdapters = new Set<string>()
  const imports: GoTypeImport[] = []
  const schemaTypes = goCheckSchemaTypes(config, context)
  // Public containers reach the evaluator through converters generated per type.
  const containers = rustGroup.source
    ? createGoCheckPublicContainers({
        comparisonCode,
        domains,
        enums: catalog.enums,
        regex: rustGroup.requiresRegex,
        boundContext,
        compositeContext,
        mapped: (type, valueType) => {
          let base: GoExpression
          try {
            base = resolveGoPgType(
              type,
              goWithoutDomainTypes(config),
              goCheckTypeCatalog(catalog, context),
              undefined,
              goCheckSchemaTypes(config, context) ? context : goCheckLocalContext(context),
            ).type
          } catch (error) {
            // Without the value package a value of its types is not named, so none is mapped.
            if (error instanceof GoValuePackageError) return false
            throw error
          }
          return goCheckMappedFamily(valueType, base)
        },
        domainGroup: (domain) => {
          const group = groups.find(
            (item) =>
              item.kind === 'domain' &&
              item.source.schema === domain.schema &&
              item.source.name === domain.name,
          )
          if (!group) return undefined
          const hasDynamic = group.checks.some((check) => hasRuntimePlanning(check.plan))
          const unplanned = group.checks.findIndex((check) => !plannedFirst(check.plan))
          return {
            name: group.name,
            owners: group.checks.map((check) => check.owner),
            planned: hasDynamic ? -1 : unplanned < 0 ? group.checks.length : unplanned,
          }
        },
      })
    : null
  const readTypes = new Set<string>()
  const readCallables = new Set<string>()
  const readPackages = new Set<'operations'>()
  // The type each group's checks read an input as.
  const inputTypes = new Map<(typeof groups)[number], Map<string, string>>()
  {
    let index = 0
    for (const group of groups) {
      const types = new Map<string, string>()
      for (let check = 0; check < groupEntries.get(group.name)!.length; check++) {
        const prepared = rustGroup.checks[index++]
        if (prepared?.kind === 'supported')
          for (const item of prepared.inputs)
            if (!types.has(item.name)) types.set(item.name, item.type)
      }
      inputTypes.set(group, types)
    }
  }
  // Scalar value types whose Go public representation (binary wire format) PG never refuses on
  // input when there is no length-checking type modifier.
  const goInfallibleUnread: ReadonlySet<string> = new Set([
    'Int2Value',
    'Int4Value',
    'Int8Value',
    'Float4Value',
    'Float8Value',
    'BoolValue',
    'ByteaValue',
    'PointValue',
    'LsegValue',
    'BoxValue',
  ])
  type GoUnreadReadSpec = {
    readonly name: string
    readonly type: string
    readonly rustType: string
    readonly enum?: {
      readonly schema: string
      readonly name: string
      readonly values: readonly string[]
    }
  }
  const unreadReadSpecs = new Map<string, Map<string, GoUnreadReadSpec>>()
  const unreadUnsupportedColumns = new Map<string, Set<string>>()
  // The dimension counts a group's array input has: a table column's declared ones, else one.
  const columnDimensions = (group: (typeof groups)[number], name: string): readonly number[] => {
    const mapping =
      group.kind === 'table'
        ? arrayDimensionsMapping(
            config.sql.codegen?.go?.mappings.column[
              `${group.source.schema}.${group.source.name}.${name}`
            ],
          )
        : null
    const dimensions = mapping?.dimensions ?? 1
    return [...new Set(typeof dimensions === 'number' ? [dimensions] : dimensions)].sort(
      (left, right) => left - right,
    )
  }
  // The type modifier the server applies as it reads a group's input: the column's own or the one
  // its domain chain declares for the base type.
  const inputTypeMod = (group: (typeof groups)[number], name: string): number => {
    const column =
      group.kind === 'table'
        ? tables
            .find(
              (table) => table.schema === group.source.schema && table.name === group.source.name,
            )
            ?.columns.find((item) => item.name === name)
        : undefined
    let typeMod = column?.typeMod ?? -1
    let domain =
      group.kind === 'table'
        ? domains.find((item) => item.oid === column?.typeOid)
        : domains.find(
            (item) => item.schema === group.source.schema && item.name === group.source.name,
          )
    const seen = new Set<number>()
    while (domain && !seen.has(domain.oid)) {
      seen.add(domain.oid)
      if ((domain.baseTypeMod ?? -1) >= 0) typeMod = domain.baseTypeMod!
      const base = domain.baseTypeOid
      domain = domains.find((item) => item.oid === base)
    }
    return typeMod
  }
  for (const group of groups) {
    if (group.kind !== 'table') continue
    const table = tables.find(
      (item) => item.schema === group.source.schema && item.name === group.source.name,
    )
    if (!table) continue
    const checked = inputTypes.get(group) ?? new Map<string, string>()
    const groupDomains = new Set((columnDomains.get(group.name) ?? []).map((item) => item.column))
    const specs = new Map<string, GoUnreadReadSpec>()
    const unsupported = new Set<string>()
    for (const column of table.columns) {
      if (checked.has(column.name) || groupDomains.has(column.name)) continue
      const resolved = resolveColumnCheckType(
        column,
        domains,
        catalog.enums,
        catalog.rangeTypes,
        catalog.compositeTypeGraph,
      )
      const typeMod = inputTypeMod(group, column.name)
      if (
        resolved &&
        goInfallibleUnread.has(resolved.rustType) &&
        (typeMod < 0 || checkTypeModifierCoercion(resolved.type).kind === 'relabel')
      )
        continue
      if (rustGroup.source && resolved && goCheckReadTypes.has(resolved.rustType)) {
        specs.set(column.name, {
          name: column.name,
          type: resolved.type,
          rustType: resolved.rustType,
          ...(resolved.enum ? { enum: resolved.enum } : {}),
        })
      } else {
        unsupported.add(column.name)
      }
    }
    unreadReadSpecs.set(group.name, specs)
    unreadUnsupportedColumns.set(group.name, unsupported)
  }
  const groupInputs = groups.map((group) => {
    const table =
      group.kind === 'table'
        ? tables.find(
            (item) => item.schema === group.source.schema && item.name === group.source.name,
          )
        : undefined
    const domain =
      group.kind === 'domain'
        ? selectedDomains.find(
            (item) => item.schema === group.source.schema && item.name === group.source.name,
          )
        : undefined
    const columns: readonly ColumnInfo[] = table?.columns ?? []
    // Each input as the evaluator reads it, and as callers supply it: the public value, converted.
    // A container no check reads is accepted as its public value and left unset; one a check reads
    // is converted through its type's converter.
    const containerConversion = (
      name: string,
      portable: string,
      goBase: GoExpression,
      publicBase: GoExpression,
    ): GoCheckPublicConversion | 'unread' | null => {
      // Without a type context a check file cannot name a record's type, or a range's.
      if (!context) return null
      const type =
        inputTypes.get(group)?.get(name) ?? unreadReadSpecs.get(group.name)?.get(name)?.type
      if (!type || !containers) return 'unread'
      if (isCatalogVectorType(type)) return goCheckCatalogVectorConversion(type, goBase, publicBase)
      const converter =
        portable === 'RangeValue'
          ? containers.rangeConverter(type)
          : portable === 'MultirangeValue'
            ? containers.multirangeConverter(type)
            : portable === 'CompositeValue'
              ? containers.compositeConverter(type)
              : containers.arrayConverter(
                  type,
                  columnDimensions(group, name),
                  inputTypeMod(group, name),
                )
      return {
        convert: {
          kind: 'function-literal',
          parameters: [{ names: ['value'], type: goBase }],
          results: [
            { type: go.selector(go.ident('checkruntime'), portable) },
            { type: go.ident('checkReadNote') },
            { type: go.ident('bool') },
          ],
          body: [go.return(go.call(go.ident(converter), [go.ident('value')]))],
        },
        malformable: true,
        converters: [],
        packages: [],
      }
    }
    const input = (
      name: string,
      portable: string | null,
      baseOid: number | undefined,
      notNull: boolean,
      resolve: () => ReturnType<typeof resolveGoPgType>,
      resolveBase: () => GoExpression,
    ): GoCheckInputField => {
      const names = [goName(name)]
      // A caller gives a column's value in its Go type, not the nullable one a row holds it in: a
      // CHECK input is left out, NULL or a value, each one way.
      const publicField = () => {
        const resolved = resolve()
        const type = resolved.type
        return {
          resolved,
          type,
          field: { names, type: goCheckValueType(type) },
          internalField: { names, type: go.index(go.ident('checkOptional'), type) },
        }
      }
      const use = (item: ReturnType<typeof publicField>) => {
        imports.push(...item.resolved.imports)
        addGoNullImport(imports, context, item.type)
      }
      if (rustGroup.source && portable) {
        const internal = {
          names,
          type: go.index(
            go.ident('checkOptional'),
            go.selector(go.ident('checkruntime'), portable),
          ),
        }
        // A check file without the value package's import path cannot name a value of it.
        let exposed: ReturnType<typeof publicField>
        try {
          exposed = publicField()
        } catch (error) {
          if (!(error instanceof GoValuePackageError)) throw error
          return { name, internal, exposed: goExposedField(internal), portable }
        }
        const isChecked = inputTypes.get(group)?.has(name) ?? false
        const isUnreadRead = !isChecked && (unreadReadSpecs.get(group.name)?.has(name) ?? false)
        const isUnreadUnsupported =
          !isChecked &&
          !isUnreadRead &&
          (unreadUnsupportedColumns.get(group.name)?.has(name) ?? false)
        const conversion =
          !isChecked && !isUnreadRead
            ? 'unread'
            : containerTypes.has(portable)
              ? containerConversion(name, portable, exposed.resolved.type, resolveBase())
              : goCheckPublicConversion(portable, baseOid, exposed.resolved.type, resolveBase())
        if (!conversion || (isUnreadRead && conversion === 'unread')) {
          if (isUnreadRead) {
            unreadReadSpecs.get(group.name)?.delete(name)
            unreadUnsupportedColumns.get(group.name)?.add(name)
            use(exposed)
            return {
              name,
              internal,
              exposed: exposed.field,
              portable,
              unread: true,
              unreadUnsupported: true,
              type: exposed.type,
              notNull,
            }
          }
          // A check file rendered without a type context cannot name the public types: its input
          // takes the evaluator's values, which only a project's own check files never do.
          if (!context) return { name, internal, exposed: goExposedField(internal), portable }
          // A value the evaluator has no conversion of is one it does not read.
          const unread = goCheckUnreadConversion(
            portable,
            exposed.resolved.type,
            containerTypes.has(portable),
          )
          use(exposed)
          return {
            name,
            internal,
            exposed: exposed.field,
            portable,
            conversion: { ...unread, malformable: containerTypes.has(portable) },
            type: exposed.type,
            notNull,
          }
        }
        use(exposed)
        return {
          name,
          internal,
          exposed: exposed.field,
          portable,
          ...(conversion === 'unread'
            ? { unread: true, ...(isUnreadUnsupported ? { unreadUnsupported: true } : {}) }
            : { conversion }),
          type: exposed.type,
          notNull,
        }
      }
      const exposed = publicField()
      use(exposed)
      const isUnreadUnsupported = unreadUnsupportedColumns.get(group.name)?.has(name) ?? false
      return {
        name,
        internal: exposed.internalField,
        exposed: exposed.field,
        ...(isUnreadUnsupported ? { unread: true, unreadUnsupported: true } : {}),
      }
    }
    const fields: GoCheckInputField[] = table
      ? columns.map((column) =>
          input(
            column.name,
            portableValueType(column.typeName, column.typeOid),
            goCheckBaseOid(column.typeOid, domains),
            storedGoColumnNotNull(column, catalog),
            () => goCheckColumnType(table, column, catalog, config, context),
            () => goCheckColumnBase(table, column, catalog, config, context),
          ),
        )
      : domain
        ? [
            input(
              'value',
              portableValueType(domain.baseTypeName, domain.baseTypeOid),
              goCheckBaseOid(domain.baseTypeOid, domains),
              storedGoDomainNotNull(domain, catalog),
              () => goCheckDomainType(domain, catalog, config, context),
              () => goCheckDomainBase(domain, catalog, config, context),
            ),
          ]
        : []
    return { ...group, fields, inputType: `${goName(group.name)}CheckInput` }
  })
  // The read types whose error comes with the server's message for it where the value's converter
  // or adapter gives one: containers, text, and the types whose public values are sent as text.
  const messagedReadTypes: ReadonlySet<string> = new Set([
    ...containerTypes,
    'TextValue',
    ...groupInputs.flatMap((group) =>
      group.fields.flatMap((field) => (field.conversion?.message ? [field.portable!] : [])),
    ),
  ])
  type GoReadItem = {
    readonly name: string
    readonly type: string
    readonly rustType: string
    readonly nullness?: boolean
    readonly enum?: {
      readonly schema: string
      readonly name: string
      readonly values: readonly string[]
    }
  }
  const emitted = groupInputs.map((group) => {
    // A container converted from its public value is the evaluator's value already; the
    // payload adapter only checks values in-package tests supply.
    const readPayload = (item: GoReadItem): GoExpression => {
      if (!goCheckReadTypes.has(item.rustType))
        throw new Error(`Unsupported Go Rust CHECK input: ${item.rustType}`)
      const compositeArray =
        isArrayLikeType(item.type) && compositeContainerProfile(arrayLikeElementType(item.type)!)
      const helper = compositeArray
        ? item.nullness
          ? 'checkRustCompositeArrayNullness'
          : 'checkRustCompositeArray'
        : item.rustType === 'CompositeValue'
          ? 'checkRustComposite'
          : isArrayLikeType(item.type)
            ? item.nullness
              ? 'checkRustArrayNullness'
              : 'checkRustArray'
            : item.rustType === 'MultirangeValue'
              ? 'checkRustMultirange'
              : item.rustType === 'RangeValue'
                ? 'checkRustRange'
                : item.rustType === 'XmlValue'
                  ? 'checkRustXml'
                  : item.rustType === 'JsonpathValue'
                    ? 'checkRustJsonpath'
                    : item.rustType === 'JsonbValue'
                      ? 'checkRustJsonb'
                      : item.rustType === 'JsonValue'
                        ? 'checkRustJson'
                        : item.rustType === 'SnapshotValue'
                          ? 'checkRustSnapshot'
                          : item.type === 'pg_catalog.refcursor' && item.rustType === 'TextValue'
                            ? 'checkRustRefcursor'
                            : item.type === 'pg_catalog.name' && item.rustType === 'TextValue'
                              ? 'checkRustName'
                              : item.rustType === 'InternalCharValue'
                                ? 'checkRustInternalChar'
                                : item.rustType === 'XidValue'
                                  ? 'checkRustXid'
                                  : item.rustType === 'CidValue'
                                    ? 'checkRustCid'
                                    : item.rustType === 'PgLsnValue'
                                      ? 'checkRustPgLsn'
                                      : item.rustType === 'TidValue'
                                        ? 'checkRustTid'
                                        : item.rustType === 'Xid8Value'
                                          ? 'checkRustXid8'
                                          : item.rustType === 'OidValue'
                                            ? 'checkRustOid'
                                            : item.rustType === 'TsqueryValue'
                                              ? 'checkRustTsquery'
                                              : item.rustType === 'TsvectorValue'
                                                ? 'checkRustTsvector'
                                                : item.rustType === 'AclitemValue'
                                                  ? 'checkRustAclitem'
                                                  : item.rustType === 'MoneyValue'
                                                    ? 'checkRustMoney'
                                                    : item.rustType === 'PolygonValue'
                                                      ? 'checkRustPolygon'
                                                      : item.rustType === 'PathValue'
                                                        ? 'checkRustPath'
                                                        : item.rustType === 'CircleValue'
                                                          ? 'checkRustCircle'
                                                          : item.rustType === 'BoxValue'
                                                            ? 'checkRustBox'
                                                            : item.rustType === 'LsegValue'
                                                              ? 'checkRustLseg'
                                                              : item.rustType === 'LineValue'
                                                                ? 'checkRustLine'
                                                                : item.rustType === 'PointValue'
                                                                  ? 'checkRustPoint'
                                                                  : item.rustType === 'TimeValue'
                                                                    ? 'checkRustTime'
                                                                    : item.rustType ===
                                                                        'TimetzValue'
                                                                      ? 'checkRustTimetz'
                                                                      : item.rustType ===
                                                                          'IntervalValue'
                                                                        ? 'checkRustInterval'
                                                                        : item.rustType ===
                                                                            'Float4Value'
                                                                          ? 'checkRustFloat4'
                                                                          : item.rustType ===
                                                                              'Float8Value'
                                                                            ? 'checkRustFloat8'
                                                                            : item.rustType ===
                                                                                'BitValue'
                                                                              ? 'checkRustBit'
                                                                              : item.rustType ===
                                                                                  'UuidValue'
                                                                                ? 'checkRustUuid'
                                                                                : item.rustType ===
                                                                                    'ByteaValue'
                                                                                  ? 'checkRustBytea'
                                                                                  : item.rustType ===
                                                                                      'MacaddrValue'
                                                                                    ? 'checkRustMacaddr'
                                                                                    : item.rustType ===
                                                                                        'Macaddr8Value'
                                                                                      ? 'checkRustMacaddr8'
                                                                                      : item.rustType ===
                                                                                          'NetworkValue'
                                                                                        ? 'checkRustNetwork'
                                                                                        : item.rustType ===
                                                                                            'NumericValue'
                                                                                          ? 'checkRustNumeric'
                                                                                          : item.rustType ===
                                                                                              'DateValue'
                                                                                            ? 'checkRustDate'
                                                                                            : item.rustType ===
                                                                                                'TimestampValue'
                                                                                              ? 'checkRustTimestamp'
                                                                                              : item.rustType ===
                                                                                                  'TimestamptzValue'
                                                                                                ? 'checkRustTimestamptz'
                                                                                                : item.nullness
                                                                                                  ? 'checkRustNullness'
                                                                                                  : item.enum
                                                                                                    ? 'checkRustEnum'
                                                                                                    : item.rustType ===
                                                                                                        'Int2Value'
                                                                                                      ? 'checkRustInt2'
                                                                                                      : item.rustType ===
                                                                                                          'Int4Value'
                                                                                                        ? 'checkRustInt4'
                                                                                                        : item.rustType ===
                                                                                                            'Int8Value'
                                                                                                          ? 'checkRustInt8'
                                                                                                          : item.rustType ===
                                                                                                                'TextValue' ||
                                                                                                              item.rustType ===
                                                                                                                'NetworkValue'
                                                                                                            ? 'checkRustText'
                                                                                                            : 'checkRustBool'
      rustInputAdapters.add(helper)
      if (item.rustType === 'CompositeValue' || compositeArray)
        rustInputAdapters.add('checkRustCompositeCell')
      if (compositeArray) rustInputAdapters.add('checkRustCompositeArray')
      if (item.rustType === 'ByteaValue') inputHelpers.add('checkPrimitive')
      if (item.rustType === 'Float4Value' || item.rustType === 'Float8Value')
        inputHelpers.add('checkInputFloat')
      if (
        isArrayLikeType(item.type) ||
        item.rustType === 'RangeValue' ||
        item.rustType === 'MultirangeValue' ||
        item.rustType === 'CompositeValue'
      ) {
        if (item.rustType === 'MultirangeValue') rustInputAdapters.add('checkRustRange')
        rustInputAdapters.add('checkRustArray')
        rustInputAdapters.add('checkRustArrayProfileWord')
        rustInputAdapters.add('checkRustArrayTree')
        rustInputAdapters.add('checkRustArrayTypedMetadata')
        rustInputAdapters.add('checkRustArrayElement')
        rustInputAdapters.add('checkRustProfiledBound')
        rustInputAdapters.add('checkRustRangeBoundMetadata')
      }
      if (
        item.rustType !== 'LineValue' &&
        item.rustType !== 'LsegValue' &&
        item.rustType !== 'MoneyValue' &&
        item.rustType !== 'TsvectorValue' &&
        item.rustType !== 'TsqueryValue' &&
        item.rustType !== 'AclitemValue' &&
        item.rustType !== 'XidValue' &&
        item.rustType !== 'CidValue' &&
        item.rustType !== 'PgLsnValue' &&
        item.rustType !== 'TidValue' &&
        item.rustType !== 'InternalCharValue' &&
        item.rustType !== 'Xid8Value' &&
        item.rustType !== 'UuidValue' &&
        item.rustType !== 'SnapshotValue' &&
        item.rustType !== 'RangeValue' &&
        item.rustType !== 'MultirangeValue' &&
        item.rustType !== 'CompositeValue' &&
        item.rustType !== 'JsonValue' &&
        item.rustType !== 'JsonbValue' &&
        item.rustType !== 'XmlValue' &&
        item.rustType !== 'JsonpathValue' &&
        item.rustType !== 'ArrayValue' &&
        item.rustType !== 'OidValue' &&
        item.rustType !== 'PolygonValue' &&
        item.rustType !== 'PathValue' &&
        item.rustType !== 'CircleValue' &&
        item.rustType !== 'BoxValue' &&
        item.rustType !== 'PointValue' &&
        item.rustType !== 'TimeValue' &&
        item.rustType !== 'TimetzValue' &&
        item.rustType !== 'IntervalValue' &&
        item.rustType !== 'Float4Value' &&
        item.rustType !== 'Float8Value' &&
        item.rustType !== 'ByteaValue' &&
        item.rustType !== 'NumericValue' &&
        item.rustType !== 'DateValue' &&
        item.rustType !== 'TimestampValue' &&
        item.rustType !== 'TimestamptzValue'
      )
        inputHelpers.add(
          item.nullness
            ? 'checkInputNullness'
            : item.rustType === 'Int2Value' ||
                item.rustType === 'Int4Value' ||
                item.rustType === 'Int8Value'
              ? 'checkInputInteger'
              : item.rustType === 'TextValue' ||
                  item.rustType === 'NetworkValue' ||
                  item.rustType === 'BitValue' ||
                  item.rustType === 'MacaddrValue' ||
                  item.rustType === 'Macaddr8Value'
                ? 'checkInputText'
                : item.enum
                  ? 'checkInputText'
                  : 'checkInputBoolean',
        )
      const multirange = multirangeTypeProfile(item.type)
      const range = rangeTypeProfile(item.type)
      const enumDefinition = (range ?? multirange)?.subtypeEnum
      return go.call(go.ident(helper), [
        go.selector(row, goName(item.name)),
        ...(['checkRustName', 'checkRustRefcursor', 'checkRustText'].includes(helper)
          ? [goSettings()]
          : []),
        ...(item.rustType === 'CompositeValue' || compositeArray
          ? [compositeContext(compositeArray ? arrayLikeElementType(item.type)! : item.type)]
          : []),
        ...(compositeArray
          ? [go.string(arrayElementIdentity(arrayLikeElementType(item.type)!))]
          : []),
        ...(multirange
          ? [
              go.string(multirange.multirange),
              go.string(multirange.identity),
              go.string(multirange.subtype),
              go.number(arrayElementFamily(multirange.elementType)!),
            ]
          : []),
        ...(range || multirange
          ? [
              go.string(enumDefinition?.values.join('\0') ?? ''),
              go.number(enumDefinition?.values.length ?? -1),
              ...(rangeBoundProfiles((range ?? multirange)!)?.length
                ? [boundContext(item.type)]
                : []),
            ]
          : []),
        ...(isArrayLikeType(item.type) && !compositeArray
          ? [
              go.string(arrayElementIdentity(arrayLikeElementType(item.type)!)),
              go.number(arrayElementFamily(arrayLikeElementType(item.type)!)!),
              boundContext(item.type),
              ...arrayInputPlan(item.type).map((value) => go.string(value)),
            ]
          : []),
        ...(item.enum && !item.nullness
          ? [
              goSettingArgument('client_utf8'),
              go.composite(
                go.slice(go.ident('string')),
                item.enum.values.map((label) => go.string(label)),
              ),
            ]
          : []),
      ])
    }
    const read = (item: GoReadItem): GoExpression => {
      const adapted = readPayload(item)
      const field = group.fields.find((candidate) => candidate.name === item.name)
      if (item.nullness || !field?.conversion || !containerTypes.has(field.portable!))
        return adapted
      rustInputAdapters.add('checkRustConverted')
      const prefix = field.portable!.slice(0, -'Value'.length)
      return go.call(go.ident('checkRustConverted'), [
        go.selector(row, 'eager'),
        go.selector(row, goName(item.name)),
        go.selector(go.ident('checkruntime'), `${prefix}Unknown`),
        go.selector(go.ident('checkruntime'), `${prefix}Null`),
        {
          kind: 'function-literal',
          parameters: [],
          results: [
            { type: go.selector(go.ident('checkruntime'), field.portable!) },
            { type: go.ident('bool') },
          ],
          body: [
            goMalformableAdapter(adapted)
              ? go.return(adapted)
              : go.return(adapted, go.ident('true')),
          ],
        },
      ])
    }
    // A value is read as the server reads the parameter, through the type modifier too, which a
    // type without a length coercion leaves as it is; a modifier the evaluator cannot apply
    // leaves a value it does not read.
    const typedRead = (item: GoReadItem, steps: GoReadSteps): GoExpression => {
      const read_ = read(item)
      const value = () => steps.checked(read_, item.name)
      const typeMod = item.nullness ? -1 : inputTypeMod(group, item.name)
      if (typeMod < 0) return value()
      readPackages.add('operations')
      // The evaluator's own values skip the public converter, which applies an array's
      // modifier to each element; on a converted value this cast changes nothing.
      if (isArrayLikeType(item.type) && !isCatalogVectorType(item.type))
        return go.call(go.selector(go.ident('pg_catalog'), 'ArrayWithTypmod'), [
          value(),
          go.number(typeMod),
        ])
      const coercion = checkTypeModifierCoercion(item.type)
      if (coercion.kind === 'relabel') return value()
      if (coercion.kind === 'unsupported')
        return go.call(
          go.selector(
            go.ident('checkruntime'),
            `${item.rustType.slice(0, -'Value'.length)}Unresolved`,
          ),
          [go.number(2)],
        )
      readCallables.add(coercion.callable)
      return go.call(go.selector(go.ident('pg_catalog'), goCallable(coercion.callable)), [
        value(),
        go.call(go.selector(go.ident('checkruntime'), 'MakeInt4Value'), [go.number(typeMod)]),
        ...(coercion.explicit
          ? [go.call(go.selector(go.ident('checkruntime'), 'MakeBoolValue'), [go.ident('false')])]
          : []),
      ])
    }
    // The server reads a supplied value before any check runs: a value its input rejects fails
    // every check that reads it, and one whose reading is undecided leaves each of them
    // undecided. An unset input stays undecided only where a check reaches it. Public values are
    // read so, a public field the evaluator reads as given too; the evaluator's own values,
    // which in-package tests supply, are read lazily.
    const checkedRead = (item: GoReadItem, steps: GoReadSteps): GoExpression => {
      readTypes.add(item.rustType)
      const field = group.fields.find((candidate) => candidate.name === item.name)
      const value = typedRead(item, steps)
      const set = go.selector(go.selector(row, goName(item.name)), 'set')
      return go.call(go.ident(`checkRustRead${item.rustType}`), [
        field && field.portable === undefined ? set : go.and(go.selector(row, 'eager'), set),
        go.string(item.name),
        ...(messagedReadTypes.has(item.rustType)
          ? [
              convertedWithMessage(field)
                ? go.index(go.selector(row, 'messages'), go.string(item.name))
                : steps.messages.has(item.name)
                  ? go.composite(go.ident('checkReadNote'), [
                      go.keyValue('message', steps.messages.get(item.name)!),
                    ])
                  : go.composite(go.ident('checkReadNote')),
            ]
          : []),
        value,
      ])
    }
    // Unread columns of a table group: each supplied unread value is read for input faults, and
    // each NOT NULL-only domain column checks NULL/omitted at its column position.
    const unreadChecks: GoStatement[] = []
    if (group.kind === 'table') {
      const table = tables.find(
        (item) => item.schema === group.source.schema && item.name === group.source.name,
      )
      const groupOwner = `${group.source.schema}.${group.source.name}`
      const specs = unreadReadSpecs.get(group.name)
      const unsupported = unreadUnsupportedColumns.get(group.name)
      for (const column of table?.columns ?? []) {
        const nnDomain = notNullOnlyDomain(column, domains)
        if (nnDomain) {
          const domainOwner = `${nnDomain.domain.schema}.${nnDomain.domain.name}`
          const message = goMessageName(
            `domain ${domainMessageName(nnDomain.domain)} does not allow null values`,
            `domain ${domainMessageName(nnDomain.domain, true)} does not allow null values`,
          )
          const nnIf: GoStatement = {
            kind: 'if',
            init: go.assign(
              [go.ident('nn'), go.ident('nnFail')],
              [
                go.call(go.ident('checkDomainNotNullOnly'), [
                  go.selector(row, 'nulls'),
                  go.selector(row, 'filled'),
                  go.string(domainOwner),
                  go.string(column.name),
                  message,
                ]),
              ],
            ),
            condition: go.ident('nnFail'),
            body: [
              go.assign(
                [go.ident('unreadChecks')],
                [go.call(go.ident('append'), [go.ident('unreadChecks'), go.ident('nn')])],
                '=',
              ),
            ],
          }
          unreadChecks.push(
            parameterReads
              ? go.if(
                  go.not(
                    go.call(go.ident('checkAllKept'), [
                      go.selector(row, 'kept'),
                      go.string(column.name),
                    ]),
                  ),
                  [nnIf],
                )
              : nnIf,
          )
        }
        const spec = specs?.get(column.name)
        if (spec) {
          const inner = goReadSteps([])
          const fault = checkedRead(spec, inner)
          unreadChecks.push(
            go.if(go.selector(go.selector(row, goName(column.name)), 'set'), [
              go.assign(
                [go.ident('fault')],
                [
                  go.call(
                    {
                      kind: 'function-literal',
                      parameters: [],
                      results: [{ type: go.pointer(go.ident('checkReadFault')) }],
                      body: [
                        ...inner.statements,
                        go.assign([go.ident('_'), go.ident('fault')], [fault]),
                        go.return(go.ident('fault')),
                      ],
                    },
                    [],
                  ),
                ],
              ),
              go.if(go.notEqual(go.ident('fault'), go.ident('nil')), [
                go.assign(
                  [go.ident('ev'), go.ident('err')],
                  [
                    go.call(go.ident('checkReadDecided'), [
                      go.string(groupOwner),
                      go.string(column.name),
                      go.ident('fault'),
                    ]),
                  ],
                ),
                go.if(go.notEqual(go.ident('err'), go.ident('nil')), [
                  go.return(go.ident('nil'), go.ident('err')),
                ]),
                go.assign(
                  [go.ident('unreadChecks')],
                  [go.call(go.ident('append'), [go.ident('unreadChecks'), go.ident('ev')])],
                  '=',
                ),
              ]),
            ]),
          )
        } else if (unsupported?.has(column.name)) {
          unreadChecks.push(
            go.if(go.index(go.selector(row, 'unsupported'), go.string(column.name)), [
              go.assign(
                [go.ident('unreadChecks')],
                [
                  go.call(go.ident('append'), [
                    go.ident('unreadChecks'),
                    go.composite(go.ident('checkEvaluation'), [
                      go.keyValue('owner', go.string(groupOwner)),
                      go.keyValue('constraint', go.string(column.name)),
                      go.keyValue('read', go.string(column.name)),
                      go.keyValue(
                        'failure',
                        go.call(go.selector(go.ident('pgsid'), 'NewUnsupported'), [
                          go.string(
                            `The evaluator does not read the value given for ${column.name}.`,
                          ),
                        ]),
                      ),
                    ]),
                  ]),
                ],
                '=',
              ),
            ]),
          )
        }
      }
    }
    return {
      ...group,
      entries: groupEntries.get(group.name)!,
      unreadChecks,
      results: groupEntries.get(group.name)!.map(({ plan }) => {
        const prepared = rustGroup.checks[rustIndex++]
        const unknownMessage = checkUnknownMessage(
          plan.expression,
          prepared?.kind === 'unsupported' ? prepared.reason : undefined,
          {},
        )
        if (prepared?.kind === 'supported') {
          // A NULL test reads the value too: a value the server's input rejects fails the check, as
          // for any other read of the column.
          const nullnessRead = (
            item: (typeof prepared.inputs)[number],
            steps: GoReadSteps,
          ): GoExpression | null => {
            const rustType = checkRustValueTypeOrNull(item.enum ? enumType(item.enum) : item.type)
            if (rustType === null || rustType === 'BoolValue' || !goCheckReadTypes.has(rustType))
              return null
            rustInputAdapters.add('checkRustNullnessRead')
            const nullness = steps.checked(read(item), item.name)
            const inner = goReadSteps([])
            const fault = checkedRead({ ...item, nullness: undefined, rustType }, inner)
            return go.call(go.ident('checkRustNullnessRead'), [
              nullness,
              {
                kind: 'function-literal',
                parameters: [],
                results: [{ type: go.pointer(go.ident('checkReadFault')) }],
                body: [
                  ...inner.statements,
                  go.assign([go.ident('_'), go.ident('fault')], [fault]),
                  go.return(go.ident('fault')),
                ],
              },
            ])
          }
          const outcomeType = go.selector(
            go.ident('checkruntime'),
            prepared.diagnosticEntryName ? 'CheckEvaluationResult' : 'CheckOutcome',
          )
          // Each input is read in order, and the first whose reading fails the check ends it before
          // the evaluation.
          const steps = goReadSteps([go.composite(outcomeType)])
          const arguments_ = prepared.inputs.map((item) => {
            if (!item.nullness) return steps.read(checkedRead(item, steps))
            const nullness = nullnessRead(item, steps)
            return nullness ? steps.read(nullness) : steps.checked(read(item), item.name)
          })
          const entry = (name: string): GoExpression =>
            go.call(
              go.selector(
                go.ident('evaluator'),
                name.replace(/(^|_)([a-z0-9])/gu, (_, _separator, part: string) =>
                  part.toUpperCase(),
                ),
              ),
              [...arguments_, ...settingReferences(prepared.settings)],
            )
          const adapter = prepared.diagnosticEntryName ? 'checkRustEvaluation' : 'checkRustEvaluate'
          rustInputAdapters.add(adapter)
          let planning:
            | {
                readonly kind: 'supported'
                readonly adapter: 'checkRustEvaluation' | 'checkRustEvaluate'
                readonly hint: GoExpression
                readonly evaluation: GoExpression
              }
            | { readonly kind: 'unsupported'; readonly reason: string }
            | undefined
          if (hasRuntimePlanning(plan) && prepared.planning) {
            if (prepared.planning.kind === 'supported') {
              const planOutcomeType = go.selector(
                go.ident('checkruntime'),
                prepared.planning.diagnosticEntryName ? 'CheckEvaluationResult' : 'CheckOutcome',
              )
              const planAdapter = prepared.planning.diagnosticEntryName
                ? 'checkRustEvaluation'
                : 'checkRustEvaluate'
              rustInputAdapters.add(planAdapter)
              const planCall = go.call(
                go.selector(
                  go.ident('evaluator'),
                  (prepared.planning.diagnosticEntryName ?? prepared.planning.entryName).replace(
                    /(^|_)([a-z0-9])/gu,
                    (_, _separator, part: string) => part.toUpperCase(),
                  ),
                ),
                settingReferences(prepared.planning.settings),
              )
              const planBody: GoStatement[] = []
              if (group.kind === 'table' && prepared.inputs.length > 0) {
                const planSteps = goReadSteps([go.composite(planOutcomeType)])
                const discarded = prepared.inputs.map((item) => {
                  if (!item.nullness) return planSteps.read(checkedRead(item, planSteps))
                  const nullness = nullnessRead(item, planSteps)
                  return nullness
                    ? planSteps.read(nullness)
                    : planSteps.checked(read(item), item.name)
                })
                planBody.push(
                  ...planSteps.statements,
                  ...discarded.map((arg) => go.assign([go.ident('_')], [arg], '=')),
                )
              }
              planBody.push(go.return(planCall, go.ident('nil')))
              planning = {
                kind: 'supported',
                adapter: planAdapter,
                hint: goHint(checkDatabaseHintParts(plan.planningExpression!)),
                evaluation: {
                  kind: 'function-literal',
                  parameters: [],
                  results: [
                    { type: planOutcomeType },
                    { type: go.pointer(go.ident('checkReadFault')) },
                  ],
                  body: planBody,
                } satisfies GoExpression,
              }
            } else {
              planning = { kind: 'unsupported', reason: prepared.planning.reason }
            }
          }
          return {
            kind: 'supported' as const,
            adapter,
            // What the expression reaches that the database may decide, which says why the check is
            // undecided where its evaluation does not.
            hint: goHint(checkDatabaseHintParts(plan.expression)),
            // The inputs the check reads, which name the omitted ones that leave it undecided.
            inputs: [...new Set(prepared.inputs.map((item) => item.name))],
            // Each check reads its inputs inside its own evaluation, so a read that fails one check
            // leaves the others to their own reads.
            evaluation: {
              kind: 'function-literal',
              parameters: [],
              results: [{ type: outcomeType }, { type: go.pointer(go.ident('checkReadFault')) }],
              body: [
                ...steps.statements,
                go.return(
                  entry(prepared.diagnosticEntryName ?? prepared.entryName),
                  go.ident('nil'),
                ),
              ],
            } satisfies GoExpression,
            ...(planning ? { planning } : {}),
          }
        }
        // A CHECK the evaluator declines is unsupported, saying why.
        return {
          kind: 'unsupported' as const,
          reason: prepared?.kind === 'unsupported' ? prepared.reason : unknownMessage,
        }
      }),
    }
  })
  const resultType = go.ident('checkEvaluation')
  // Callers' public values are converted to the values the evaluator reads, which the unexported
  // input and entry take.
  const internalName = (name: string) => name.charAt(0).toLowerCase() + name.slice(1)
  // A domain reached only inside a value gets its checks generated too, and a jsonpath part needs
  // the regular expression engine: both on a second pass.
  // A read may call the runtime where no check does, e.g. to apply a type modifier; the evaluator
  // source then carries that callable too.
  const available = rustGroup.source ? checkRustCallableNames(rustGroup.source) : null
  // Only built-in functions are selected by name; the runtime's own helpers are always present.
  const missing = [...readCallables, ...(containers?.callables ?? [])].filter(
    (name) =>
      name.startsWith('sql__') && available && !available.has(name) && !callables.includes(name),
  )
  // A statement's parameter whose part is a domain's value is read through the domain's checks, as
  // a container's converter reads one; the domain is named as its quoted name.
  const parameterDomainEntries = parameterReads
    ? groups.flatMap((group) => {
        const domain =
          group.kind === 'domain'
            ? domains.find(
                (item) => item.schema === group.source.schema && item.name === group.source.name,
              )
            : undefined
        const checks = domain && containers?.domainChecks(domain)
        return domain && checks?.evaluate
          ? [
              {
                kind: 'key-value' as const,
                left: go.string(domain.quotedName),
                right: go.composite(go.ident('parameterDomainCheck'), [
                  go.keyValue('evaluate', go.ident(checks.evaluate)),
                  go.keyValue('planned', go.number(checks.planned)),
                ]),
              },
            ]
          : []
      })
    : []
  if (containers) {
    const reached = [...containers.reachedDomains].filter(
      (domain) => !selectedDomains.includes(domain),
    )
    if (reached.length || (containers.jsonpathReached && !regex) || missing.length)
      return renderGoSchemaCheckArtifacts(
        tables,
        packageName,
        domains,
        [...selectedDomains, ...reached],
        catalog,
        config,
        context,
        rustImportPath,
        regex || containers.jsonpathReached,
        [...callables, ...new Set(missing)],
        valueImportPath,
        parameterReads,
      )
  }
  const containerDeclarations =
    containers?.declarations((domain) => {
      const field = groupInputs.find(
        (group) =>
          group.kind === 'domain' &&
          group.source.schema === domain.schema &&
          group.source.name === domain.name,
      )?.fields[0]
      // A domain whose input still takes the evaluator's value cannot be given a public one.
      if (!field || (field.portable && !field.conversion && !field.unread)) return null
      const type = field.exposed.type
      return type.kind === 'index' ? type.right : null
    }) ?? []
  const values =
    valueImportPath ??
    context?.nullsImportPath ??
    (rustImportPath ? `${rustImportPath}/pgsid` : undefined)
  if (!values) throw new Error('Go CHECK results require the pgsid value package import path')
  imports.push({ path: goRuntimeModule, as: 'pgsid' })
  for (const adapter of containers?.adapters ?? []) {
    rustInputAdapters.add(adapter)
    const helper = /^checkRustInt[248]$/u.test(adapter)
      ? 'checkInputInteger'
      : adapter === 'checkRustBool'
        ? 'checkInputBoolean'
        : /^checkRustFloat[48]$/u.test(adapter)
          ? 'checkInputFloat'
          : adapter === 'checkRustBytea'
            ? 'checkPrimitive'
            : 'checkInputText'
    inputHelpers.add(helper)
  }
  // Each read type fails its check when a supplied value's reading errs or is undecided.
  const readFunctions = [...readTypes].sort().map((rustType) => {
    const runtimeName = (name: string) => go.selector(go.ident('checkruntime'), name)
    const kind = go.selector(go.ident('value'), 'Kind')
    const fault = (...fields: GoExpression[]) =>
      go.return(
        go.ident('value'),
        go.address(
          go.composite(go.ident('checkReadFault'), [
            go.keyValue('input', go.ident('input')),
            ...fields,
          ]),
        ),
      )
    const when = (suffix: string, ...fields: GoExpression[]) =>
      go.if(go.and(go.ident('supplied'), go.equal(kind, runtimeName(`${rustType}${suffix}`))), [
        fault(...fields),
      ])
    // An error comes with the server's message for it, where its converter or adapter gave one.
    const messaged = messagedReadTypes.has(rustType)
    return go.function(
      `checkRustRead${rustType}`,
      [
        { names: ['supplied'], type: go.ident('bool') },
        { names: ['input'], type: go.ident('string') },
        ...(messaged ? [{ names: ['note'], type: go.ident('checkReadNote') }] : []),
        { names: ['value'], type: runtimeName(rustType) },
      ],
      [{ type: runtimeName(rustType) }, { type: go.pointer(go.ident('checkReadFault')) }],
      [
        when(
          'Error',
          go.keyValue('failure', go.selector(go.ident('value'), 'Error')),
          ...(messaged
            ? [
                go.keyValue('message', go.selector(go.ident('note'), 'message')),
                go.keyValue('owner', go.selector(go.ident('note'), 'owner')),
                go.keyValue('constraint', go.selector(go.ident('note'), 'constraint')),
              ]
            : []),
        ),
        // A text's reading the encodings decide names them.
        when(
          'Unknown',
          go.keyValue('database', go.ident('true')),
          ...(messaged ? [go.keyValue('message', go.selector(go.ident('note'), 'message'))] : []),
        ),
        when('Unimplemented', go.keyValue('unsupported', go.ident('true'))),
        go.return(go.ident('value'), go.ident('nil')),
      ],
    )
  })
  // Each group's validator: the first check that rejects the input, in the order the server checks
  // them; a table's after its domain columns', which the server checks first. A domain column is
  // given to its domain's checks in the domain's Go type: the column's own, or that made nullable
  // where only the column is NOT NULL; a column mapped to another type is not.
  const failureType = go.selector(go.ident('pgsid'), 'CheckValidationFailure')
  // One evaluation the validator walks, with what a violation names: the domain a value it checks
  // is read as, qualified, or the relation whose row it checks.
  const evaluation = (
    call: GoExpression,
    owner: { domain: { schema: string; name: string }; column?: string } | 'table',
  ): GoExpression => {
    const named: GoExpression[] = []
    if (owner !== 'table') {
      const { schema, name } = owner.domain
      const domain = domains.find((item) => item.schema === schema && item.name === name)
      if (!domain) throw new Error(`No domain ${schema}.${name}`)
      named.push(
        go.keyValue(
          'domain',
          goMessageName(domainMessageName(domain), domainMessageName(domain, true)),
        ),
      )
      if (owner.column !== undefined) named.push(go.keyValue('column', go.string(owner.column)))
    }
    return go.composite(go.ident('checkStage'), [
      ...named,
      go.keyValue('evaluate', {
        kind: 'function-literal',
        parameters: [],
        results: [{ type: go.slice(resultType) }, { type: go.ident('error') }],
        body: [go.return(call)],
      }),
    ])
  }
  const optionalType = (field: GoCheckInputField | undefined): GoExpression | undefined =>
    field?.exposed.type.kind === 'index' ? field.exposed.type.right : undefined
  const validatorDeclarations: GoDeclaration[] = groupInputs.flatMap((group) => {
    const suffix = group.kind === 'domain' ? 'DomainChecks' : 'Checks'
    const input = go.ident('input')
    const domainEvaluations = (columnDomains.get(group.name) ?? []).flatMap(
      ({ column, group: checked }) => {
        const domain = groupInputs.find((item) => item.name === checked.name)
        const from = optionalType(group.fields.find((field) => field.name === column))
        const to = optionalType(domain?.fields[0])
        if (!domain || !from || !to) return []
        // A column mapped to another type than its domain's is not given to the domain's checks.
        if (JSON.stringify(from) !== JSON.stringify(to)) return []
        const given = go.selector(input, goName(column))
        return [
          evaluation(
            go.call(go.ident(goCheckFrom(`Evaluate${goName(domain.name)}DomainConstraints`)), [
              go.composite(go.ident(domain.inputType), [
                go.keyValue(goName(domain.fields[0]!.name), given),
              ]),
            ]),
            { domain: checked.source, column },
          ),
        ]
      },
    )
    const validate = `Validate${goName(group.name)}${suffix}`
    const stages = [
      ...domainEvaluations,
      evaluation(
        go.call(
          go.ident(
            goCheckFrom(
              `Evaluate${goName(group.name)}${group.kind === 'domain' ? 'DomainConstraints' : 'Constraints'}`,
            ),
          ),
          [input],
        ),
        group.kind === 'domain' ? { domain: group.source } : 'table',
      ),
    ]
    // The columns whose values the row's results read, in column order.
    const readColumns = readColumnsOf.get(group.name) ?? []
    const columnList =
      group.kind === 'table'
        ? go.composite(
            go.slice(go.ident('string')),
            readColumns.map((name) => go.string(name)),
          )
        : go.ident('nil')
    const declarations: GoDeclaration[] = [
      go.function(
        validate,
        [{ names: ['input'], type: go.ident(group.inputType) }],
        [{ type: failureType }],
        [
          go.return(
            group.kind === 'table'
              ? go.call(go.ident('checkRowFailure'), [columnList, ...stages])
              : go.call(go.ident('checkFirstFailure'), stages),
          ),
        ],
      ),
      // A statement's row, as its queries check it before sending, the columns its NOT NULL
      // constraints find filled as the statement says, and the columns an UPDATE leaves unchanged.
      ...(parameterReads && group.kind === 'table'
        ? [
            go.function(
              `Read${goName(group.name)}Checks`,
              [
                { names: ['input'], type: go.ident(group.inputType) },
                { names: ['filled'], type: go.slice(go.ident('string')) },
                { names: ['kept'], type: go.ellipsis(go.ident('string')) },
              ],
              [{ type: go.ident('error') }],
              [
                ...(notNullInputs(group).size
                  ? [
                      go.assign(
                        [go.selector(input, 'filled')],
                        [go.call(go.ident('checkStated'), [go.ident('filled')])],
                        '=',
                      ),
                    ]
                  : []),
                go.assign([go.selector(input, 'kept')], [go.ident('kept')], '='),
                go.return(
                  go.call(go.ident('checkRowReading'), [columnList, go.ident('kept'), ...stages]),
                ),
              ],
            ),
          ]
        : []),
    ]
    // A complete row is the schema's struct of the table, each column given as its value or NULL.
    const table =
      group.kind === 'table'
        ? tables.find(
            (item) => item.schema === group.source.schema && item.name === group.source.name,
          )
        : undefined
    if (!table || !schemaTypes || !context) return declarations
    // Each column's type in the row, nullable where the row may hold NULL, of which the input
    // takes the value.
    const rowTypes = table.columns.map((column) => {
      const type = resolveGoColumnType(
        table.schema,
        table.name,
        column,
        catalog,
        config,
        context,
      ).type
      return { type, held: nullableGoType(type, storedGoColumnNotNull(column, catalog)) }
    })
    const complete = table.columns.every((column, index) => {
      const field = group.fields.find((item) => item.name === column.name)
      return JSON.stringify(optionalType(field)) === JSON.stringify(rowTypes[index]!.type)
    })
    if (!complete) return declarations
    const relation = resolveGoRelationType(table.schema, table.name, context)
    imports.push(...relation.imports)
    return [
      ...declarations,
      go.function(
        `Validate${goName(group.name)}Row`,
        [{ names: ['row'], type: relation.type }],
        [{ type: failureType }],
        [
          go.return(
            go.call(go.ident(validate), [
              go.composite(
                go.ident(group.inputType),
                table.columns.map((column, index) => {
                  const { type, held } = rowTypes[index]!
                  const constructor =
                    held.kind === 'pointer' && JSON.stringify(held.type) === JSON.stringify(type)
                      ? 'CheckValueOf'
                      : JSON.stringify(held) !== JSON.stringify(type)
                        ? 'CheckValueOfNull'
                        : 'KnownCheckValue'
                  return go.keyValue(
                    goName(column.name),
                    go.call(go.selector(go.ident('pgsid'), constructor), [
                      go.selector(row, goName(column.name)),
                    ]),
                  )
                }),
              ),
            ]),
          ),
        ],
      ),
    ]
  })
  const conversions = emitted.flatMap(({ fields }) =>
    fields.flatMap((field) => (field.conversion ? [field] : [])),
  )
  const publicConverters = new Set(conversions.flatMap((field) => field.conversion!.converters))
  if (conversions.some((field) => !field.conversion!.malformable && !convertedWithMessage(field)))
    publicConverters.add('checkPublic')
  if (conversions.some((field) => field.conversion!.malformable && !convertedWithMessage(field)))
    publicConverters.add('checkPublicChecked')
  if (conversions.some(convertedWithMessage)) publicConverters.add('checkPublicContainer')
  publicConverters.add('checkFrom')
  if (conversions.some((field) => containerTypes.has(field.portable!)))
    publicConverters.add('checkPublicNilable')
  for (const helper of containers?.helpers ?? []) publicConverters.add(helper)
  if (
    ['checkRustName', 'checkRustRefcursor', 'checkRustText'].some((adapter) =>
      rustInputAdapters.has(adapter),
    )
  )
    publicConverters.add('checkPublicTextValue')
  const publicSource = goCheckPublicSource(publicConverters)
  const publicPackages = new Set([
    ...conversions.flatMap((field) => field.conversion!.packages),
    ...publicSource.packages,
    ...readPackages,
    ...(containers?.packages ?? []),
  ])
  // A NOT NULL constraint or unread unsupported column reads whether a public value is NULL.
  const readsNulls =
    groupInputs.some((group) => notNullInputs(group).size > 0) ||
    groupInputs.some((group) => group.fields.some((field) => field.unreadUnsupported))
  if (readsNulls) inputHelpers.add('checkNullRaw')
  const inputSource = goCheckInputSource(inputHelpers)
  if (inputSource.reflect) imports.push({ path: 'reflect' })
  // The checks are translated on asking: a build translates each package's with the others'.
  let translated: { checks: string } | null | undefined
  const rustFiles = (): { checks: string } | null =>
    (translated ??= parts
      ? {
          checks: translateGoEvaluatorChecks(
            combineCheckRustParts([parts]),
            shippedGoEvaluator(),
            goRuntimeModule,
            'evaluator',
          ).checks,
        }
      : null)
  const evaluator = goRuntimeModule
  const checkDeclarations = withGoSettingsParameter(
    [
      ...containerDeclarations,
      ...(parameterReads
        ? [
            go.function(
              'parameterDomainChecks',
              [{ names: ['domain'], type: go.ident('string') }],
              [{ type: go.ident('parameterDomainCheck') }, { type: go.ident('bool') }],
              [
                go.assign(
                  [go.ident('checks'), go.ident('ok')],
                  [
                    go.index(
                      go.composite(
                        go.map(go.ident('string'), go.ident('parameterDomainCheck')),
                        parameterDomainEntries,
                      ),
                      go.ident('domain'),
                    ),
                  ],
                ),
                go.return(go.ident('checks'), go.ident('ok')),
              ],
            ),
          ]
        : []),
      ...readFunctions,
      ...emitted.flatMap((group) => {
        const { inputType, fields, kind } = group
        const nulls = notNullInputs(group).size > 0
        const hasUnsupported = fields.some((field) => field.unreadUnsupported)
        return [
          go.type(
            internalName(inputType),
            go.struct([
              ...fields.filter((field) => !field.unread).map((field) => field.internal),
              ...(rustGroup.source ? [{ names: ['eager'], type: go.ident('bool') }] : []),
              ...(fields.some(convertedWithMessage)
                ? [
                    {
                      names: ['messages'],
                      type: go.map(go.ident('string'), go.ident('checkReadNote')),
                    },
                  ]
                : []),
              // Whether each value a NOT NULL constraint reads is NULL, by column, where it is given,
              // and the columns whose value left to the database is not NULL.
              ...(nulls
                ? [
                    { names: ['nulls'], type: go.map(go.ident('string'), go.ident('bool')) },
                    { names: ['filled'], type: go.slice(go.ident('string')) },
                  ]
                : []),
              ...(hasUnsupported
                ? [{ names: ['unsupported'], type: go.map(go.ident('string'), go.ident('bool')) }]
                : []),
              // The non-generated columns an UPDATE leaves unchanged from the stored row.
              ...(parameterReads && kind === 'table'
                ? [{ names: ['kept'], type: go.slice(go.ident('string')) }]
                : []),
            ]),
          ),
          go.type(
            inputType,
            go.struct([
              ...fields.map((field) => field.exposed),
              // The columns a statement checking the row says are filled, where it says.
              ...(kind === 'table' && nulls
                ? [{ names: ['filled'], type: go.slice(go.ident('string')) }]
                : []),
              ...(parameterReads && kind === 'table'
                ? [{ names: ['kept'], type: go.slice(go.ident('string')) }]
                : []),
            ]),
          ),
        ]
      }),
      ...checkResultDeclarations(),
      ...emitted.flatMap((group) => {
        const { name, kind, fields, inputType } = group
        const entry = `Evaluate${goName(name)}${kind === 'domain' ? 'DomainChecks' : 'Checks'}`
        // Callers supply public values, each converted to the value the evaluator reads; a value no
        // server input reads ends the evaluation with the conversion error naming it. A container,
        // and a value sent as text, comes with the server's message for the error reading it raises,
        // by input.
        const statements: GoStatement[] = []
        const messages: GoExpression[] = []
        let convertedFields = 0
        const value = (field: GoCheckInputField): GoExpression => {
          const supplied = go.call(go.ident('checkFrom'), [
            go.selector(go.ident('input'), goName(field.name)),
          ])
          if (!field.conversion) return supplied
          const set = containerTypes.has(field.portable!)
            ? go.call(go.ident('checkPublicNilable'), [supplied])
            : supplied
          const withMessage = convertedWithMessage(field)
          const malformable = field.conversion.malformable
          if (!malformable && !withMessage)
            return go.call(go.ident('checkPublic'), [set, field.conversion.convert])
          const name = go.ident(`field${convertedFields}`)
          const message = go.ident(`message${convertedFields}`)
          convertedFields++
          if (withMessage)
            messages.push({ kind: 'key-value', left: go.string(field.name), right: message })
          const ok = go.ident(malformable ? 'ok' : '_')
          statements.push(
            go.assign(withMessage ? [name, message, ok] : [name, ok], [
              go.call(go.ident(withMessage ? 'checkPublicContainer' : 'checkPublicChecked'), [
                set,
                field.conversion.convert,
              ]),
            ]),
            ...(malformable
              ? [
                  go.if(go.not(go.ident('ok')), [
                    go.return(
                      go.ident('nil'),
                      go.call(go.ident('checkMalformed'), [go.string(field.name)]),
                    ),
                  ]),
                ]
              : []),
          )
          return name
        }
        // Whether each value a NOT NULL constraint reads is NULL, where it is given.
        const notNull = notNullInputs(group)
        if (notNull.size)
          statements.push(
            go.assign(
              [go.ident('nulls')],
              [go.composite(go.map(go.ident('string'), go.ident('bool')), [])],
            ),
            ...[...notNull.keys()].flatMap((column) => {
              const field = fields.find((item) => item.name === column)
              if (!field) return []
              return [
                go.expression(
                  go.call(go.ident('checkGiven'), [
                    go.ident('nulls'),
                    go.string(column),
                    go.call(go.ident('checkFrom'), [
                      go.selector(go.ident('input'), goName(field.name)),
                    ]),
                  ]),
                ),
              ]
            }),
          )
        const unsupportedFields = fields.filter((field) => field.unreadUnsupported)
        if (unsupportedFields.length)
          statements.push(
            go.assign(
              [go.ident('unsupported')],
              [go.composite(go.map(go.ident('string'), go.ident('bool')), [])],
            ),
            ...unsupportedFields.map((field) =>
              go.expression(
                go.call(go.ident('checkGivenNonNull'), [
                  go.ident('unsupported'),
                  go.string(field.name),
                  go.call(go.ident('checkFrom'), [
                    go.selector(go.ident('input'), goName(field.name)),
                  ]),
                ]),
              ),
            ),
          )
        const converted = go.composite(go.ident(internalName(inputType)), [
          ...fields.flatMap((field) =>
            field.unread ? [] : [go.keyValue(goName(field.name), value(field))],
          ),
          ...(rustGroup.source ? [go.keyValue('eager', go.ident('true'))] : []),
          ...(messages.length
            ? [
                go.keyValue(
                  'messages',
                  go.composite(go.map(go.ident('string'), go.ident('checkReadNote')), messages),
                ),
              ]
            : []),
          ...(notNull.size
            ? [
                go.keyValue('nulls', go.ident('nulls')),
                ...(kind === 'table'
                  ? [
                      go.keyValue(
                        'filled',
                        go.call(go.ident('checkFilled'), [
                          go.selector(go.ident('input'), 'filled'),
                          go.composite(
                            go.slice(go.ident('string')),
                            [...notNull].flatMap(([column, always]) =>
                              always ? [go.string(column)] : [],
                            ),
                          ),
                        ]),
                      ),
                    ]
                  : []),
              ]
            : []),
          ...(unsupportedFields.length
            ? [go.keyValue('unsupported', go.ident('unsupported'))]
            : []),
          ...(parameterReads && kind === 'table'
            ? [go.keyValue('kept', go.selector(go.ident('input'), 'kept'))]
            : []),
        ])
        // The constraints the input meets, NOT NULL ones among them, in the order the server meets
        // them; its checks alone are those results, NOT NULL ones aside.
        const constraints = `Evaluate${goName(name)}${kind === 'domain' ? 'DomainConstraints' : 'Constraints'}`
        const parameter = [{ names: ['input'], type: go.ident(inputType) }]
        const returned = [{ type: go.slice(resultType) }, { type: go.ident('error') }]
        // The exported evaluations give callers the public results; a query's reading takes the
        // evaluator's own, which say what each read.
        const exported = (from: string): GoStatement =>
          go.return(
            parameterReads
              ? go.call(go.ident(from), [go.ident('input')])
              : go.call(go.ident('checkPublicEvaluations'), [
                  go.call(go.ident(from), [go.ident('input')]),
                ]),
          )
        const exportedResults = parameterReads
          ? returned
          : [
              { type: go.slice(go.selector(go.ident('pgsid'), 'CheckEvaluation')) },
              { type: go.ident('error') },
            ]
        return [
          go.function(goCheckFrom(constraints), parameter, returned, [
            ...statements,
            go.return(go.call(go.ident(internalName(constraints)), [converted])),
          ]),
          go.function(goCheckFrom(entry), parameter, returned, [
            go.return(
              go.call(go.ident('checkChecksAlone'), [
                go.call(go.ident(goCheckFrom(constraints)), [go.ident('input')]),
              ]),
            ),
          ]),
          go.function(constraints, parameter, exportedResults, [
            exported(goCheckFrom(constraints)),
          ]),
          go.function(entry, parameter, exportedResults, [exported(goCheckFrom(entry))]),
        ]
      }),
      ...emitted.flatMap(
        ({ name, kind, source, routing, checks, entries, results, inputType, unreadChecks }) => {
          // One check's or partition test's evaluation, as its group compiled it, with the statements
          // computing it.
          const evaluated = (
            plan: object,
            statements: GoStatement[],
            // What the function computing it returns beside the error a malformed input ends it with.
            failed: GoExpression = go.ident('nil'),
          ): GoExpression => {
            const index = entries.findIndex((item) => item.plan === plan)
            const { owner, plan: check } = entries[index]!
            const result = results[index]!
            if (result.kind !== 'supported')
              return go.call(go.ident('checkUnsupported'), [
                go.string(owner),
                go.string(check.name),
                go.string(result.reason),
              ])
            const value = go.ident(
              `check${statements.length % 2 === 0 ? statements.length / 2 : `_${dynamicCounter++}`}`,
            )
            const adapterCall = go.call(go.ident(result.adapter), [
              go.string(owner),
              go.string(check.name),
              go.composite(
                go.slice(go.ident('checkInput')),
                result.inputs.map((name) =>
                  go.composite(go.ident('checkInput'), [
                    go.keyValue('name', go.string(name)),
                    go.keyValue('set', go.selector(go.selector(row, goName(name)), 'set')),
                  ]),
                ),
              ),
              result.hint,
              result.evaluation,
            ])
            if (parameterReads && kind === 'table' && check.keptPass) {
              statements.push(
                go.assign(
                  [value],
                  [go.call(go.ident('checkPassed'), [go.string(owner), go.string(check.name)])],
                ),
                go.if(
                  go.not(
                    go.call(go.ident('checkAllKept'), [
                      go.selector(row, 'kept'),
                      ...check.inputs.map((name) => go.string(name)),
                    ]),
                  ),
                  [
                    go.variable('err', go.ident('error')),
                    go.assign([value, go.ident('err')], [adapterCall], '='),
                    go.if(go.notEqual(go.ident('err'), go.ident('nil')), [
                      go.return(failed, go.ident('err')),
                    ]),
                  ],
                ),
              )
              return value
            }
            statements.push(
              go.assign([value, go.ident('err')], [adapterCall]),
              go.if(go.notEqual(go.ident('err'), go.ident('nil')), [
                go.return(failed, go.ident('err')),
              ]),
            )
            return value
          }
          // One check's runtime planning probe, where its planning-time constants are computed at run time.
          let dynamicCounter = 0
          const evaluatedPlanning = (
            plan: object,
            statements: GoStatement[],
            failed: GoExpression = go.ident('nil'),
          ): GoExpression | null => {
            const index = entries.findIndex((item) => item.plan === plan)
            const { owner, plan: check } = entries[index]!
            const result = results[index]!
            if (result.kind !== 'supported' || !result.planning) return null
            if (result.planning.kind !== 'supported')
              return go.call(go.ident('checkUnsupported'), [
                go.string(owner),
                go.string(check.name),
                go.string(result.planning.reason),
              ])
            const value = go.ident(`planCheck${dynamicCounter++}`)
            const adapterCall = go.call(go.ident(result.planning.adapter), [
              go.string(owner),
              go.string(check.name),
              go.ident('nil'),
              result.planning.hint,
              result.planning.evaluation,
            ])
            statements.push(
              go.assign([value, go.ident('err')], [adapterCall]),
              go.if(go.notEqual(go.ident('err'), go.ident('nil')), [
                go.return(failed, go.ident('err')),
              ]),
            )
            return value
          }
          // Each check in turn after the NOT NULL constraints given, naming the relation it is
          // checked in where it is a table's; a malformed input ends the evaluation with its
          // conversion error. A domain's value is read after the checks it plans first.
          const checked = (
            plans: readonly object[],
            relation: { name: string; named: boolean } | null,
            notNull: readonly GoExpression[] = [],
            planned = 0,
            // The row's columns, where its readings are to come first.
            columns: readonly string[] | null = null,
          ): GoStatement[] => {
            const planItems = plans.map((plan) => entries.find((item) => item.plan === plan)!)
            const hasDynamic = planItems.some((item) => hasRuntimePlanning(item.plan))
            if (!hasDynamic) {
              const statements: GoStatement[] = []
              const computed = plans.map((plan) => evaluated(plan, statements))
              const evaluations = go.composite(go.slice(resultType), [
                ...notNull,
                ...computed.slice(planned),
              ])
              const met = relation
                ? go.call(go.ident('checkRelation'), [
                    go.string(relation.name),
                    go.ident(relation.named ? 'true' : 'false'),
                    evaluations,
                  ])
                : go.call(go.ident('checkDomainOrder'), [
                    go.composite(go.slice(resultType), computed.slice(0, planned)),
                    evaluations,
                  ])
              return [
                ...statements,
                columns
                  ? go.return(readFirst(columns, met, go.ident('nil')))
                  : go.return(met, go.ident('nil')),
              ]
            }
            const byPlanName = (a: number, b: number) =>
              Buffer.compare(
                Buffer.from(planItems[a]!.plan.name),
                Buffer.from(planItems[b]!.plan.name),
              )
            const planCandidates = planItems.flatMap((item, idx) =>
              plannedFirst(item.plan) || hasRuntimePlanning(item.plan) ? [idx] : [],
            )
            let planOrder: number[]
            if (relation !== null) {
              planOrder = planCandidates.sort(byPlanName)
            } else {
              planOrder = []
              for (const owner of [...new Set(planItems.map((item) => item.owner))]) {
                const own = planCandidates
                  .filter((idx) => planItems[idx]!.owner === owner)
                  .sort(byPlanName)
                planOrder.push(
                  ...own.filter((idx) => planItems[idx]!.plan.planning !== 'fails'),
                  ...own.filter((idx) => planItems[idx]!.plan.planning === 'fails'),
                )
              }
            }
            const statements: GoStatement[] = [
              go.variable('planChecks', go.slice(resultType)),
              go.variable('verdictChecks', go.slice(resultType)),
              go.assign(
                [go.ident('stopped')],
                [go.composite(go.map(go.ident('int'), go.ident('bool')), [])],
              ),
            ]
            for (const idx of planOrder) {
              const item = planItems[idx]!
              if (hasRuntimePlanning(item.plan)) {
                const probe = evaluatedPlanning(item.plan, statements)
                if (probe) {
                  const pName = go.ident(`probe${dynamicCounter++}`)
                  statements.push(
                    go.assign([pName], [probe]),
                    go.if(go.not(go.call(go.ident('checkPlanPassed'), [pName])), [
                      go.assign([go.selector(pName, 'planned')], [go.ident('true')], '='),
                      go.assign(
                        [go.ident('planChecks')],
                        [go.call(go.ident('append'), [go.ident('planChecks'), pName])],
                        '=',
                      ),
                      go.assign(
                        [go.index(go.ident('stopped'), go.number(idx))],
                        [go.ident('true')],
                        '=',
                      ),
                    ]),
                  )
                  continue
                }
              }
              const cName = go.ident(`staticPlan${dynamicCounter++}`)
              const val = evaluated(item.plan, statements)
              statements.push(
                go.assign([cName], [val]),
                go.assign([go.selector(cName, 'planned')], [go.ident('true')], '='),
                go.assign(
                  [go.ident('planChecks')],
                  [go.call(go.ident('append'), [go.ident('planChecks'), cName])],
                  '=',
                ),
              )
            }
            for (let idx = 0; idx < planItems.length; idx++) {
              const item = planItems[idx]!
              if (plannedFirst(item.plan)) continue
              if (hasRuntimePlanning(item.plan)) {
                const body: GoStatement[] = []
                const val = evaluated(item.plan, body)
                body.push(
                  go.assign(
                    [go.ident('verdictChecks')],
                    [go.call(go.ident('append'), [go.ident('verdictChecks'), val])],
                    '=',
                  ),
                )
                statements.push(go.if(go.not(go.index(go.ident('stopped'), go.number(idx))), body))
              } else {
                const val = evaluated(item.plan, statements)
                statements.push(
                  go.assign(
                    [go.ident('verdictChecks')],
                    [go.call(go.ident('append'), [go.ident('verdictChecks'), val])],
                    '=',
                  ),
                )
              }
            }
            const notNullSlice = go.composite(go.slice(resultType), [...notNull])
            const met = relation
              ? go.call(go.ident('checkRelation'), [
                  go.string(relation.name),
                  go.ident(relation.named ? 'true' : 'false'),
                  go.call(go.ident('checkJoin'), [
                    notNullSlice,
                    go.ident('planChecks'),
                    go.ident('verdictChecks'),
                  ]),
                ])
              : go.call(go.ident('checkDomainOrder'), [
                  go.ident('planChecks'),
                  go.call(go.ident('checkJoin'), [notNullSlice, go.ident('verdictChecks')]),
                ])
            return [
              ...statements,
              columns
                ? go.return(readFirst(columns, met, go.ident('nil')))
                : go.return(met, go.ident('nil')),
            ]
          }
          // A row's results with the readings of its values first, in column order.
          const readFirst = (
            columns: readonly string[],
            ...results: GoExpression[]
          ): GoExpression =>
            go.call(
              go.selector(
                go.composite(
                  go.ident('checkColumns'),
                  columns.map((column) => go.string(column)),
                ),
                'readFirst',
              ),
              results,
            )
          const evaluationsType = [{ type: go.slice(resultType) }, { type: go.ident('error') }]
          const literal = (results: GoField[], body: GoStatement[]): GoExpression => ({
            kind: 'function-literal',
            parameters: [],
            results,
            body,
          })
          const routed = (route: CatalogRoute): GoExpression => {
            const node = (fields: GoExpression[]) =>
              go.address(go.composite(go.ident('checkRoute'), fields))
            if (route.kind === 'leaf') {
              const stored = tableOf(route.checks.relation)
              const written = tableOf(source)
              return node([
                go.keyValue(
                  'checks',
                  literal(
                    evaluationsType,
                    checked(
                      route.checks.checks.map((check) => check.plan),
                      { name: route.relation.name, named: true },
                      stored && written ? notNullEntries(stored, written) : [],
                    ),
                  ),
                ),
              ])
            }
            if (route.kind === 'rejected')
              return node([
                go.keyValue(
                  'rejected',
                  go.call(go.selector(go.ident('pgsid'), 'NewCheckPartitionFailure'), [
                    go.string(`${route.relation.schema}.${route.relation.name}`),
                    go.string(route.message),
                  ]),
                ),
              ])
            if (route.kind === 'unknown')
              return node([
                go.keyValue(
                  'unknown',
                  go.address(
                    go.composite(go.ident('checkEvaluation'), [
                      go.keyValue(
                        'owner',
                        go.string(`${route.relation.schema}.${route.relation.name}`),
                      ),
                      go.keyValue('constraint', go.string(route.relation.name)),
                      go.keyValue(
                        'failure',
                        go.call(go.selector(go.ident('pgsid'), 'NewUndecidedDatabase'), [
                          go.string(unknownRouteMessage(route)),
                          go.ident('nil'),
                        ]),
                      ),
                    ]),
                  ),
                ),
              ])
            const keys = (plan: object): GoExpression => {
              const statements: GoStatement[] = []
              const computed = evaluated(plan, statements, go.composite(resultType))
              return literal(
                [{ type: resultType }, { type: go.ident('error') }],
                [...statements, go.return(computed, go.ident('nil'))],
              )
            }
            return node([
              ...(route.keys?.plan ? [go.keyValue('keys', keys(route.keys.plan))] : []),
              go.keyValue(
                'partitions',
                go.composite(
                  go.slice(go.ident('checkPartition')),
                  route.partitions.map(({ accepts, route: next }) => {
                    const statements: GoStatement[] = []
                    const test = accepts.plan
                      ? evaluated(accepts.plan, statements, go.composite(resultType))
                      : go.call(go.ident('checkUnsupported'), [
                          go.string(`${accepts.partition.schema}.${accepts.partition.name}`),
                          go.string(accepts.partition.name),
                          go.string(
                            'The evaluator does not read the partition key of ' +
                              `${route.relation.schema}.${route.relation.name}.`,
                          ),
                        ])
                    return go.composite(go.ident('checkPartition'), [
                      go.keyValue(
                        'accepts',
                        literal(
                          [{ type: resultType }, { type: go.ident('error') }],
                          [...statements, go.return(test, go.ident('nil'))],
                        ),
                      ),
                      go.keyValue('route', routed(next)),
                    ])
                  }),
                ),
              ),
              go.keyValue('otherwise', routed(route.otherwise)),
              ...(route.undecided
                ? [
                    go.keyValue(
                      'undecided',
                      go.address(
                        go.composite(go.ident('checkShared'), [
                          go.keyValue(
                            'owner',
                            go.string(
                              `${route.undecided.relation.schema}.${route.undecided.relation.name}`,
                            ),
                          ),
                          go.keyValue(
                            'constraints',
                            go.composite(
                              go.slice(go.ident('string')),
                              route.undecided.checks.map((check) => go.string(check.plan.name)),
                            ),
                          ),
                        ]),
                      ),
                    ),
                  ]
                : []),
            ])
          }
          const returned = [{ type: go.slice(resultType) }, { type: go.ident('error') }]
          const rowParameter = [{ names: ['row'], type: go.ident(internalName(inputType)) }]
          const constraints = internalName(
            `Evaluate${goName(name)}${kind === 'domain' ? 'DomainConstraints' : 'Constraints'}`,
          )
          // The checks alone, the NOT NULL constraints' results aside.
          const alone = go.function(
            internalName(`Evaluate${goName(name)}${kind === 'domain' ? 'DomainChecks' : 'Checks'}`),
            rowParameter,
            returned,
            [
              go.return(
                go.call(go.ident('checkChecksAlone'), [
                  go.call(go.ident(constraints), [go.ident('row')]),
                ]),
              ),
            ],
          )
          const withUnread = (body: GoStatement[], columns: readonly string[]): GoStatement[] => {
            if (!unreadChecks.length) return body
            return [
              go.variable('unreadChecks', go.slice(resultType)),
              ...unreadChecks,
              go.assign(
                [go.ident('bodyRes'), go.ident('bodyErr')],
                [
                  go.call(
                    {
                      kind: 'function-literal',
                      parameters: [],
                      results: returned,
                      body,
                    },
                    [],
                  ),
                ],
              ),
              go.return(
                readFirst(
                  columns,
                  go.call(go.ident('checkUnreadMerge'), [
                    go.ident('unreadChecks'),
                    go.ident('bodyRes'),
                    go.ident('bodyErr'),
                  ]),
                ),
              ),
            ]
          }
          const full = go.function(
            constraints,
            rowParameter,
            returned,
            routing
              ? withUnread(
                  [
                    go.return(
                      readFirst(
                        readColumnsOf.get(name) ?? [],
                        go.call(go.ident('checkRoutedRead'), [routed(routing)]),
                      ),
                    ),
                  ],
                  readColumnsOf.get(name) ?? [],
                )
              : kind === 'table'
                ? withUnread(
                    checked(
                      checks.map((check) => check.plan),
                      { name: source.name, named: true },
                      ((written) => (written ? notNullEntries(written, written) : []))(
                        tableOf(source),
                      ),
                      0,
                      readColumnsOf.get(name) ?? [],
                    ),
                    readColumnsOf.get(name) ?? [],
                  )
                : ((domain) => {
                    const planned = checks.findIndex((check) => !plannedFirst(check.plan))
                    return checked(
                      checks.map((check) => check.plan),
                      null,
                      domain
                        ? [
                            go.call(go.ident('checkNotNull'), [
                              go.selector(row, 'nulls'),
                              go.ident('nil'),
                              go.string(`${domain.schema}.${domain.name}`),
                              go.string('NOT NULL'),
                              go.string('value'),
                              goMessageName(
                                `domain ${domainMessageName(domain)} does not allow null values`,
                                `domain ${domainMessageName(domain, true)} does not allow null values`,
                              ),
                            ]),
                          ]
                        : [],
                      planned < 0 ? checks.length : planned,
                    )
                  })(domainNotNull({ kind, source })),
          )
          return [full, alone]
        },
      ),
      ...validatorDeclarations,
    ],
    // Queries call these without knowing which read a setting.
    parameterReads ? (name) => /^(?:Evaluate|Read|parameterDomainChecks$)/u.test(name) : undefined,
  )
  const checks = printGoFile({
    package: packageName,
    imports: normalizeGoImports([
      ...imports,
      ...(parameterReads
        ? [
            { path: 'encoding/json' },
            { path: 'math' },
            { path: 'net' },
            { path: 'net/netip' },
            { path: 'reflect' },
            { path: 'strconv' },
            { path: 'strings' },
            { path: 'time' },
            { path: 'unicode/utf8' },
            { path: 'github.com/jackc/pgx/v5/pgtype' },
          ]
        : []),
      ...(rustGroup.source ? [{ path: 'strconv' }, { path: 'strings' }] : []),
      ...(rustInputAdapters.has('checkRustEvaluation') ? [{ path: 'unicode' }] : []),
      ...([
        'checkRustName',
        'checkRustRefcursor',
        'checkRustText',
        'checkRustJson',
        'checkRustJsonb',
        'checkRustTsvector',
        'checkRustTsquery',
        'checkRustJsonpath',
        'checkRustXml',
        'checkRustArrayElement',
      ].some((helper) => rustInputAdapters.has(helper))
        ? [{ path: 'unicode/utf8' }]
        : []),
      ...(rustInputAdapters.has('checkRustFloat4') ? [{ path: 'math' }, { path: 'reflect' }] : []),
      ...(publicPackages.has('math') ? [{ path: 'math' }] : []),
      ...(publicPackages.has('reflect') ? [{ path: 'reflect' }] : []),
      ...(publicPackages.has('strconv') ? [{ path: 'strconv' }] : []),
      ...(publicPackages.has('strings') ? [{ path: 'strings' }] : []),
      ...(publicPackages.has('pgtype') ? [{ path: 'github.com/jackc/pgx/v5/pgtype' }] : []),
      ...(publicPackages.has('time') ? [{ path: 'time' }] : []),
      ...(publicPackages.has('json') ? [{ path: 'encoding/json' }] : []),
      ...(publicPackages.has('operations')
        ? [{ path: `${evaluator}/pg_catalog`, as: 'pg_catalog' }]
        : []),
      ...(['checkPublicTextValue', 'checkPublicInternalChar'].some((name) =>
        publicConverters.has(name),
      )
        ? [{ path: 'unicode/utf8' }]
        : []),
      ...(rustGroup.source ? [{ path: `${rustImportPath}/evaluator`, as: 'evaluator' }] : []),
      ...(rustGroup.source ? [{ path: `${evaluator}/checkruntime`, as: 'checkruntime' }] : []),
    ]),
    source: `${goSqlRuntime(inputSource.runtime, packageName)}
${publicSource.source}

${inputSource.source}

${
  rustGroup.source
    ? goRustResultSource +
      goRustAdapterSource
        .split(/(?=^func )/mu)
        .filter((source) => {
          const name = /^func ([a-zA-Z0-9]+)/u.exec(source)?.[1]
          return name && (rustInputAdapters.has(name) || name === 'checkRustState')
        })
        .join('')
    : ''
}

${rustGroup.source ? goCheckInputErrorSource : ''}
${goCheckValidationSource}
${parameterReads ? goCheckReadingSource : goCheckPublicEvaluationsSource}
${readsNulls ? goCheckGivenSource : ''}
${parameterReads || publicConverters.has('checkPublicTextValue') ? goTextRefusalSource : ''}
${parameterReads || publicConverters.has('checkPublicTextValue') || rustGroup.source ? goTextEncodingSource : ''}
${parameterReads ? goParameterTextSource : ''}
${groups.some((group) => group.routing) ? goCheckRouteSource : ''}`,
    declarations: checkDeclarations,
  })
  return {
    checks,
    parts,
    get rust() {
      return rustFiles()?.checks ?? null
    },
    get rustFiles() {
      return rustFiles()
    },
    values: new Set([
      ...goValueNames(checkDeclarations),
      ...publicSource.values,
      ...goCheckValueTypes,
    ]),
    names: goCheckNames(
      groupInputs,
      goDeclaredNames([checks])
        .flat()
        .filter((name) => /^[A-Z]/u.test(name)),
    ),
  }
}

export interface GoCheckName {
  readonly source: string
  readonly generated: string
}

// The exported names a check file declares for its tables and domains, each with the one it is
// made from. Two groups making one name each have an entry.
const goCheckNames = (
  groups: readonly {
    name: string
    kind: 'table' | 'domain'
    source: { schema: string; name: string }
  }[],
  exported: readonly string[],
): GoCheckName[] => {
  const declared = new Set(exported)
  const names: GoCheckName[] = []
  for (const group of groups) {
    const name = goName(group.name)
    const domain = group.kind === 'domain' ? 'Domain' : ''
    for (const generated of [
      `${name}CheckInput`,
      `Validate${name}${domain}Checks`,
      `Validate${name}Row`,
      `Evaluate${name}${domain}Constraints`,
      `Evaluate${name}${domain}Checks`,
      `Read${name}Checks`,
    ])
      if (declared.has(generated))
        names.push({
          source: `${group.kind} ${group.source.schema}.${group.source.name}`,
          generated,
        })
  }
  return names
}

// An input as the evaluator reads it, which the zero value leaves omitted; and one check's result
// as the walk over a row's checks reads it, named by the table or domain that owns it, with what
// it read: callers are given pgsid's, made from these.
const checkResultDeclarations = (): GoDeclaration[] => {
  const type = go.ident('T')
  const typeParams = [{ names: ['T'], type: go.any() }]
  const optional = go.index(go.ident('checkOptional'), type)
  const evaluation = go.ident('e')
  const receiver = [{ names: ['e'], type: go.ident('checkEvaluation') }]
  const value = go.index(go.selector(go.ident('pgsid'), 'Null'), go.ident('bool'))
  const failure = go.selector(go.ident('pgsid'), 'CheckFailure')
  return [
    go.type(
      'checkOptional',
      go.struct([
        { names: ['value'], type },
        { names: ['set'], type: go.ident('bool') },
        { names: ['null'], type: go.ident('bool') },
      ]),
      typeParams,
    ),
    go.function(
      'checkKnownValue',
      [{ names: ['value'], type }],
      [{ type: optional }],
      [
        go.return(
          go.composite(optional, [
            go.keyValue('value', go.ident('value')),
            go.keyValue('set', go.ident('true')),
          ]),
        ),
      ],
      undefined,
      typeParams,
    ),
    go.function(
      'checkNullValue',
      [],
      [{ type: optional }],
      [
        go.return(
          go.composite(optional, [
            go.keyValue('set', go.ident('true')),
            go.keyValue('null', go.ident('true')),
          ]),
        ),
      ],
      undefined,
      typeParams,
    ),
    go.type(
      'checkEvaluation',
      go.struct([
        { names: ['owner', 'constraint'], type: go.ident('string') },
        { names: ['value'], type: value },
        { names: ['failure'], type: failure },
        { names: ['relation'], type: go.ident('string') },
        { names: ['named'], type: go.ident('bool') },
        // The input whose reading gave the result, before the check ran.
        { names: ['read'], type: go.ident('string') },
        // For a domain element's CHECK violation raised while reading a container input.
        { names: ['readOwner', 'readConstraint'], type: go.ident('string') },
        // The column a table's NOT NULL constraint holds, or a domain's value.
        { names: ['column'], type: go.ident('string') },
        // Whether this evaluation came from planning-time constants run ahead of verdicts.
        { names: ['planned'], type: go.ident('bool') },
      ]),
    ),
    go.function(
      'Owner',
      [],
      [{ type: go.ident('string') }],
      [go.return(go.selector(evaluation, 'owner'))],
      receiver,
    ),
    go.function(
      'Constraint',
      [],
      [{ type: go.ident('string') }],
      [go.return(go.selector(evaluation, 'constraint'))],
      receiver,
    ),
    go.function(
      'Result',
      [],
      [{ type: value }, { type: failure }],
      [go.return(go.selector(evaluation, 'value'), go.selector(evaluation, 'failure'))],
      receiver,
    ),
    // The relation a table's check is evaluated in, as the server's message names it, unqualified;
    // false for a domain's check, and where the relation is undecided, as for a row written
    // through a partitioned table whose key is not given.
    go.function(
      'Relation',
      [],
      [{ type: go.ident('string') }, { type: go.ident('bool') }],
      [go.return(go.selector(evaluation, 'relation'), go.selector(evaluation, 'named'))],
      receiver,
    ),
  ]
}

// A supplied input its Go type allows but the server cannot read fails the whole evaluation as a
// conversion error naming the input. An unset input is not an error: its checks stay undecided.
const goCheckInputErrorSource = `func checkMalformed(input string) error { return pgsid.NewConversionError(&pgsid.CheckInputError{Input: input}) }
`

// The server stops at the first check that rejects, in the order it checks them: one that is false,
// or one whose evaluation raises an error. A NULL check does not reject; an undecided one does not
// reject here, nor does any after it: the server decides it, and may fail there first. An
// evaluation refusing a supplied input no server input reads ends the validation with that
// conversion error, and a row no partition takes with that failure. A value read as a domain is
// reported naming that domain, however deep the domain declaring the check lies; a row's own
// checks naming the relation the row is checked in, as the server prints both, the relation
// unqualified, or naming none where that relation is undecided.
const goCheckValidationSource = `type checkStage struct {
  domain string
  // The column whose value a domain's checks read as it is read, among the row's values.
  column string
  evaluate func() ([]checkEvaluation, error)
}
// checkMet is a result as the walk meets it, with the domain its value is read as, if any.
type checkMet struct {
  checkEvaluation
  domain string
}
// checkOrder is the stages' results in the order the server meets them. It reads every value of a
// row before the row meets any of its relation's constraints, in the order of the columns given, a
// domain column's value checked against its domain as it is read; so a result that is the reading
// of a value stands in that value's place, the first of its readings undecided here where one is,
// as every check reads the same value, else the first that fails, and the check it stood for is
// not met. A value no server input reads ends the evaluation with its conversion error; a row no
// partition takes is rejected once its values are read.
func checkOrder(columns []string, stages []checkStage) ([]checkMet, error) {
  results := make([][]checkEvaluation, len(stages))
  var rejected error
  for index, stage := range stages {
    checks, err := stage.evaluate()
    if _, conversion := err.(*pgsid.ConversionError); conversion { return nil, err }
    if err != nil { rejected = err }
    results[index] = checks
  }
  // The value a result's reading reads: a domain stage's column, else the input it names.
  readOf := func(stage checkStage, check checkEvaluation) string {
    if check.read == "" || check.failure == nil { return "" }
    if stage.column != "" { return stage.column }
    return check.read
  }
  var met []checkMet
  listed := map[string]bool{}
  for _, column := range columns {
    listed[column] = true
    var reading *checkMet
    for index, stage := range stages {
      for _, check := range results[index] {
        if readOf(stage, check) != column || !checkReadingFirst(reading, check) { continue }
        reading = &checkMet{check, stage.domain}
      }
    }
    if reading != nil {
      met = append(met, *reading)
      continue
    }
    for index, stage := range stages {
      if stage.column != column { continue }
      for _, check := range results[index] { met = append(met, checkMet{check, stage.domain}) }
    }
  }
  if rejected != nil {
    for _, item := range met {
      if _, sql := item.failure.(*pgsid.SQLError); sql || item.value.Valid && !item.value.V { return met, nil }
    }
    return nil, rejected
  }
  for index, stage := range stages {
    if stage.column != "" && listed[stage.column] { continue }
    for _, check := range results[index] {
      if check.read != "" && check.failure != nil && listed[check.read] { continue }
      met = append(met, checkMet{check, stage.domain})
    }
  }
  return met, nil
}
// checkColumns is the columns whose values a row's results read, in column order.
type checkColumns []string
// readFirst is a row's own results in the order the server meets them: it reads every value before
// the row meets any constraint, so a result that is the reading of a value comes in that value's
// place, those undecided here first, as every check reads the same value, then the rest in order.
func (columns checkColumns) readFirst(checks []checkEvaluation, err error) ([]checkEvaluation, error) {
  if err != nil { return checks, err }
  listed := map[string]bool{}
  for _, column := range columns { listed[column] = true }
  reading := func(check checkEvaluation) bool { return check.read != "" && check.failure != nil && listed[check.read] }
  var met []checkEvaluation
  for _, column := range columns {
    for _, failed := range []bool{false, true} {
      for _, check := range checks {
        _, sql := check.failure.(*pgsid.SQLError)
        if reading(check) && check.read == column && sql == failed { met = append(met, check) }
      }
    }
  }
  for _, check := range checks {
    if !reading(check) { met = append(met, check) }
  }
  return met, nil
}
// checkWalk is the first result of the stages that rejects, in the order the server meets them;
// checks undecided here are skipped so any definite failure is still reported.
func checkWalk(columns []string, stages ...checkStage) (pgsid.CheckValidationFailure, bool) {
  met, err := checkOrder(columns, stages)
  if err != nil { return err.(pgsid.CheckValidationFailure), true }
  for _, check := range met {
    value, failure := check.Result()
    if sql, ok := failure.(*pgsid.SQLError); ok {
      if check.readConstraint != "" { return pgsid.NewCheckViolation(check.readOwner, check.readConstraint, sql.Message()), true }
      if check.column != "" { return pgsid.NewNotNullViolation(check.owner, check.column, sql.Message()), true }
      return pgsid.NewCheckEvaluationFailure(check.owner, check.constraint, sql), true
    }
    if failure != nil { continue }
    if !value.Valid || value.V { continue }
    if check.domain != "" {
      return pgsid.NewCheckViolation(check.owner, check.constraint, "value for domain " + check.domain + " violates check constraint \\"" + check.constraint + "\\""), true
    }
    if !check.named { return pgsid.NewUnnamedCheckViolation(check.owner, check.constraint), true }
    return pgsid.NewCheckViolation(check.owner, check.constraint, "new row for relation \\"" + check.relation + "\\" violates check constraint \\"" + check.constraint + "\\""), true
  }
  return nil, true
}
// checkDomainOrder is a domain's results in the order its input meets them: the checks whose
// planning may fail, which the server plans first, then the value's readings, those undecided here
// first, then the rest.
func checkPlanPassed(check checkEvaluation) bool {
  return check.failure == nil && (!check.value.Valid || check.value.V)
}
func checkJoin(parts ...[]checkEvaluation) []checkEvaluation {
  var out []checkEvaluation
  for _, part := range parts { out = append(out, part...) }
  return out
}
func checkDomainOrder(planning, rest []checkEvaluation) []checkEvaluation {
  var met, undecided, failed []checkEvaluation
  for _, check := range planning {
    if check.read == "" || check.failure == nil { met = append(met, check) }
  }
  for _, check := range append(append([]checkEvaluation{}, planning...), rest...) {
    if check.read == "" || check.failure == nil { continue }
    if _, sql := check.failure.(*pgsid.SQLError); sql {
      failed = append(failed, check)
    } else {
      undecided = append(undecided, check)
    }
  }
  met = append(append(met, undecided...), failed...)
  for _, check := range rest {
    if check.read == "" || check.failure == nil { met = append(met, check) }
  }
  return met
}
// checkReadingFirst is whether a value's reading stands for it rather than the one found so far:
// the first undecided here, else the first that fails.
func checkReadingFirst(found *checkMet, check checkEvaluation) bool {
  if found == nil { return true }
  _, foundSQL := found.failure.(*pgsid.SQLError)
  _, sql := check.failure.(*pgsid.SQLError)
  return foundSQL && !sql
}
// checkNotNull is a NOT NULL constraint's result for a column's value: NULL, which the server
// refuses with message, or not. A value the row leaves out is the database's, which filled says is
// never NULL; else whether it is NULL is undecided here.
func checkNotNull(nulls map[string]bool, filled []string, owner, constraint, column, message string) checkEvaluation {
  evaluation := checkEvaluation{owner: owner, constraint: constraint, column: column}
  null, given := nulls[column]
  if given && null {
    evaluation.failure = pgsid.NewSQLError("23502", message)
    return evaluation
  }
  for _, name := range filled { given = given || name == column }
  if !given {
    evaluation.failure = pgsid.NewUndecidedDatabase("The value of " + column + " is left to the database, which may hold NULL.", nil)
    return evaluation
  }
  evaluation.value = pgsid.Null[bool]{V: true, Valid: true}
  return evaluation
}
// checkDomainNotNullOnly checks a NOT NULL-only domain column (one with no CHECKs) at its column
// read position: rejects NULL with 23502, leaves omitted undecided unless filled, and emits
// nothing when non-null.
func checkDomainNotNullOnly(nulls map[string]bool, filled []string, owner, column, message string) (checkEvaluation, bool) {
  null, given := nulls[column]
  if given && null {
    return checkEvaluation{owner: owner, constraint: "NOT NULL", column: "value", read: column, failure: pgsid.NewSQLError("23502", message)}, true
  }
  for _, name := range filled { given = given || name == column }
  if !given {
    return checkEvaluation{owner: owner, constraint: "NOT NULL", column: "value", read: column, failure: pgsid.NewUndecidedDatabase("The value of " + column + " is left to the database, which may hold NULL.", nil)}, true
  }
  return checkEvaluation{}, false
}
// checkUnreadMerge prepends unread column read faults ahead of the row's own checks or partition
// rejection, preserving conversion errors first.
func checkUnreadMerge(unread []checkEvaluation, checks []checkEvaluation, err error) ([]checkEvaluation, error) {
  if _, conversion := err.(*pgsid.ConversionError); conversion { return nil, err }
  if err != nil {
    for _, item := range unread {
      if _, sql := item.failure.(*pgsid.SQLError); sql { return unread, nil }
    }
    return nil, err
  }
  if len(unread) == 0 { return checks, nil }
  return append(unread, checks...), nil
}
// checkChecksAlone is the results of the checks alone, NOT NULL constraints' aside.
func checkChecksAlone(checks []checkEvaluation, err error) ([]checkEvaluation, error) {
  var alone []checkEvaluation
  for _, check := range checks {
    if check.column == "" { alone = append(alone, check) }
  }
  return alone, err
}
// checkFilled is the columns a caller says are filled, or else those always filled.
func checkFilled(given, always []string) []string {
  if given != nil { return given }
  return always
}
// checkStated is the columns a statement says are filled, which may be none.
func checkStated(filled []string) []string { return append([]string{}, filled...) }
func checkFirstFailure(stages ...checkStage) pgsid.CheckValidationFailure {
  return checkRowFailure(nil, stages...)
}
// checkRowFailure is the first result of a row's stages that rejects it, its values read in the
// order of the columns given.
func checkRowFailure(columns []string, stages ...checkStage) pgsid.CheckValidationFailure {
  failure, _ := checkWalk(columns, stages...)
  return failure
}
// A table's checks, each naming the relation the row is checked in, or none.
func checkRelation(relation string, named bool, checks []checkEvaluation) []checkEvaluation {
  for index := range checks { checks[index].relation, checks[index].named = relation, named }
  return checks
}
// A check the evaluator does not support, saying why.
func checkUnsupported(owner, constraint, reason string) checkEvaluation {
  return checkEvaluation{owner: owner, constraint: constraint, failure: pgsid.NewUnsupported(reason)}
}
`

// The results callers are given: each check's value or why it has none, and the relation a
// table's check is evaluated in, where it is decided.
const goCheckPublicEvaluationsSource = `func checkPublicEvaluations(checks []checkEvaluation, err error) ([]pgsid.CheckEvaluation, error) {
  if checks == nil { return nil, err }
  public := make([]pgsid.CheckEvaluation, 0, len(checks))
  for _, check := range checks {
    evaluation := pgsid.NewCheckEvaluation(check.owner, check.constraint, check.value)
    if check.failure != nil { evaluation = pgsid.NewFailedCheckEvaluation(check.owner, check.constraint, check.failure) }
    if check.named { evaluation = evaluation.InRelation(check.relation) }
    public = append(public, evaluation)
  }
  return public, err
}
`

// What a statement's parameters read through checks fail with, which queries call: the query
// package of each output reads its parameters through these before sending a statement.
const goCheckReadingSource = `// parameterReadingFailure is the error the server raises reading the parameter, naming it, unless
// it is a constraint's, SQLSTATE class 23, such as the NOT NULL of a domain within the value.
func parameterReadingFailure(parameter string, err *pgsid.SQLError) error {
  if err.SQLState()[:2] == "23" { return err }
  return pgsid.NewParameterReadingError(parameter, err)
}
// CheckParameter is the error a statement fails with before it is sent where a domain's validation
// fails for its parameter. A domain's only input is its value, which the server reads as the base
// type before any of the domain's checks, so a value of the base type the server cannot read
// fails as the parameter.
func CheckParameter(parameter string, failure pgsid.CheckValidationFailure) error {
  if _, ok := failure.(*pgsid.ConversionError); ok { return pgsid.NewConversionError(&pgsid.ParameterError{Parameter: parameter}) }
  return failure
}
// CheckReading is a statement's parameter read through a table's or a domain's checks, as the
// server reads every parameter before the statement runs.
type CheckReading struct {
  parameter string
  checks []checkEvaluation
  err error
}
// ReadCheckParameter reads a parameter through the checks given it as their input.
func ReadCheckParameter[I any](settings pgsid.Settings, parameter string, evaluate func(pgsid.Settings, I) ([]checkEvaluation, error), input I) CheckReading {
  checks, err := evaluate(settings, input)
  return CheckReading{parameter: parameter, checks: checks, err: err}
}
// CheckUnsent is the error a statement fails with before anything is sent where a parameter holds
// a value of its Go type that the server cannot read, whichever parameter holds it.
func CheckUnsent(readings ...CheckReading) error {
  for _, reading := range readings {
    if _, ok := reading.err.(*pgsid.ConversionError); ok { return pgsid.NewConversionError(&pgsid.ParameterError{Parameter: reading.parameter}) }
  }
  return nil
}
// Failure is the error the server's input raises reading the parameter, before any check runs;
// undecided readings are skipped.
func (r CheckReading) Failure() error {
  if r.err != nil { return nil }
  for _, check := range r.checks {
    if check.read == "" || check.failure == nil { continue }
    sql, ok := check.failure.(*pgsid.SQLError)
    if !ok { continue }
    if check.readConstraint != "" {
      return pgsid.NewCheckViolation(check.readOwner, check.readConstraint, sql.Message())
    }
    return parameterReadingFailure(r.parameter, sql)
  }
  return nil
}
// DomainFailure is the first of the domain's checks that rejects the parameter read as that
// domain, named as its validation names it; undecided checks are skipped.
func (r CheckReading) DomainFailure(domain string) error {
  return CheckParameter(r.parameter, checkFirstFailure(checkStage{domain: domain, evaluate: func() ([]checkEvaluation, error) { return r.checks, r.err }}))
}
// errParameterUndecided is a parameter's reading the server may fail, which is not decided here.
var errParameterUndecided error = &parameterUndecided{}
type parameterUndecided struct{}
func (*parameterUndecided) Error() string { return "the server's reading of the parameter is undecided" }
`

// Where the server refuses a parameter's text as it converts it from the client's encoding.
const goTextRefusalSource = `// checkTextRefusal is where the server refuses text it converts from the client's encoding before
// any input function reads it: at a NUL byte or bytes that are no UTF-8 (22021), or under LATIN1
// at a character past U+00FF (22P05), with the server's message naming the refused byte sequence.
// Characters beyond ASCII ahead of a refused byte convert to the server encoding, which may refuse
// one it lacks unless it is known; under a client encoding not known to be UTF8 they are other
// characters, and a refused byte is named in another message. The session then decides the text,
// and the message names the encodings it depends on.
func checkTextRefusal(value string, settings pgsid.Settings) (code, message string, decided bool) {
  clientUtf8 := pgsid.CheckClientUTF8Argument(settings)
  serverEncoding := pgsid.CheckServerEncodingName(settings)
  refused := -1
  untranslatable := -1
  untranslatableWidth := 0
  beyond := false
  for index := 0; index < len(value); {
    character, width := utf8.DecodeRuneInString(value[index:])
    if character == 0 || character == utf8.RuneError && width == 1 { refused = index; break }
    if character >= utf8.RuneSelf {
      beyond = true
      if serverEncoding == "LATIN1" && character > 0xff {
        untranslatable = index
        untranslatableWidth = width
        break
      }
    }
    index += width
  }
  serverDeclared := serverEncoding != ""
  switch {
  case beyond && !clientUtf8 && !serverDeclared: return "", checkBothEncodings, false
  case beyond && !clientUtf8, refused >= 0 && !clientUtf8: return "", checkClientEncoding, false
  case beyond && !serverDeclared: return "", checkServerEncoding, false
  case untranslatable >= 0:
    message = "character with byte sequence"
    for _, part := range []byte(value[untranslatable : untranslatable+untranslatableWidth]) {
      message += " 0x" + string("0123456789abcdef"[part>>4]) + string("0123456789abcdef"[part&15])
    }
    return "22P05", message + " in encoding \\"UTF8\\" has no equivalent in encoding \\"LATIN1\\"", true
  case refused < 0: return "", "", true
  }
  lead, width := value[refused], 1
  switch {
  case lead&0xe0 == 0xc0: width = 2
  case lead&0xf0 == 0xe0: width = 3
  case lead&0xf8 == 0xf0: width = 4
  }
  message = "invalid byte sequence for encoding \\"UTF8\\":"
  for _, part := range []byte(value[refused:min(refused+width, len(value))]) {
    message += " 0x" + string("0123456789abcdef"[part>>4]) + string("0123456789abcdef"[part&15])
  }
  return "22021", message, true
}
`

// The encodings a reading of text depends on where they are not known to be UTF8, as an undecided
// reading names them, with the settings that would decide it.
const goTextEncodingSource = `const (
  checkClientEncoding = "the client encoding, which is not known to be UTF8"
  checkServerEncoding = "the server encoding, which is not known to be UTF8"
  checkBothEncodings = "the client and server encodings, which are not known to be UTF8"
)
func checkEncodingWaits(encodings string) []string {
  switch encodings {
  case checkClientEncoding: return []string{"clientEncoding"}
  case checkServerEncoding: return []string{"serverEncoding"}
  case checkBothEncodings: return []string{"clientEncoding", "serverEncoding"}
  }
  return nil
}
`

// A statement's parameter pgx sends as a string, read the way the server converts its text.
const goParameterTextSource = `// ParameterReading checks a statement's parameters and rows in order before the statement runs;
// undecided steps are skipped so any definite failure is still caught before sending.
type ParameterReading struct{}
// Check is the error reading the parameters raises at this point, ignoring undecided steps.
func (r *ParameterReading) Check(err error) error {
  if err == errParameterUndecided { return nil }
  return err
}
// checkRowReading is the error a statement fails with before it is sent where a row it writes fails
// its validation, or nil where the violation is in a relation tuple routing leaves undecided.
// Domain columns left unchanged by an UPDATE are never read through their domain, so their stages
// are skipped.
func checkRowReading(columns, kept []string, stages ...checkStage) error {
  if len(kept) > 0 {
    keptSet := map[string]bool{}
    for _, name := range kept { keptSet[name] = true }
    active := make([]checkStage, 0, len(stages))
    for _, stage := range stages {
      if stage.column != "" && keptSet[stage.column] { continue }
      active = append(active, stage)
    }
    stages = active
  }
  failure, _ := checkWalk(columns, stages...)
  if violation, ok := failure.(*pgsid.CheckViolation); ok && !violation.Named() { return nil }
  if failure == nil { return nil }
  return failure
}
// checkAllKept reports whether every column in inputs is kept unchanged by an UPDATE.
func checkAllKept(kept []string, inputs ...string) bool {
  if len(kept) == 0 || len(inputs) == 0 { return false }
  for _, name := range inputs {
    found := false
    for _, item := range kept { if item == name { found = true; break } }
    if !found { return false }
  }
  return true
}
// checkPassed is a validated, immutable table CHECK satisfied by unchanged stored columns.
func checkPassed(owner, constraint string) checkEvaluation {
  return checkEvaluation{owner: owner, constraint: constraint, value: pgsid.Null[bool]{V: true, Valid: true}}
}
// NullCheckValueOf is NULL as the input field given takes it, for a column a statement writes as
// NULL.
func NullCheckValueOf[T any](pgsid.CheckValue[T]) pgsid.CheckValue[T] { return pgsid.NullCheckValue[T]() }
// CheckInputOf is a parameter's value as the input field given takes it: its value, or NULL where
// pgx sends it as NULL, a nil pointer or a Null that is not valid among them.
func CheckInputOf[T any](value any, _ pgsid.CheckValue[T]) pgsid.CheckValue[T] {
  switch given := value.(type) {
  case *T: return pgsid.CheckValueOf(given)
  case pgsid.Null[T]: return pgsid.CheckValueOfNull(given)
  case T: return pgsid.KnownCheckValue(given)
  }
  panic("pgsid: a parameter of another type than its CHECK input's")
}
// NullCheckValueWhen is NULL as the input field given takes it where pgx sends value as NULL, and
// omitted where it sends a value, for a column whose NOT NULL constraint reads only that.
func NullCheckValueWhen[T any](value any, _ pgsid.CheckValue[T]) pgsid.CheckValue[T] {
  if _, set := parameterValue(value); set { return pgsid.CheckValue[T]{} }
  return pgsid.NullCheckValue[T]()
}
// CheckFilledWhen is the columns filled, with column too where pgx sends value, which is then not
// NULL.
func CheckFilledWhen(filled []string, column string, value any) []string {
  if _, set := parameterValue(value); set { return append(filled, column) }
  return filled
}
// CheckDomainNull is the error the server raises reading a parameter of a domain a NOT NULL
// constraint holds, where pgx sends it as NULL: the domain's, as printed and qualified.
func CheckDomainNull(value any, owner, printed string) error {
  if _, set := parameterValue(value); set { return nil }
  return pgsid.NewNotNullViolation(owner, "", "domain " + printed + " does not allow null values")
}
// Given records a parameter value whose type's input is not read here; undecided readings are
// skipped so later definite failures are still caught before sending.
func (r *ParameterReading) Given(any) {}
// CheckParameterText is the error the server raises converting a parameter pgx sends as a string
// from the client's encoding, before the parameter's input reads it.
func CheckParameterText(parameter string, value any, settings pgsid.Settings) error {
  if nullable, ok := value.(interface { SQLValid() bool; SQLValue() any }); ok {
    if !nullable.SQLValid() { return nil }
    value = nullable.SQLValue()
  }
  text := reflect.ValueOf(value)
  for text.Kind() == reflect.Pointer {
    if text.IsNil() { return nil }
    text = text.Elem()
  }
  if text.Kind() != reflect.String { return nil }
  code, message, decided := checkTextRefusal(text.String(), settings)
  if !decided { return errParameterUndecided }
  if message != "" { return parameterReadingFailure(parameter, pgsid.NewSQLError(code, message)) }
  return nil
}
// ParameterPart is how the server reads a parameter or a part of an array or composite one:
// through a receive function that converts the part's text from the client's encoding, one that
// reads it without refusing anything pgx sends, or one that may refuse it, a NULL aside; as an
// enum's label; as a domain's value; or as the parts of an array or a record, in the order the
// server reads them.
type ParameterPart struct {
  kind byte
  characters int
  parts []ParameterPart
  fields []string
  labels []string
  domain, printed, compare string
  notNull, checked, flag bool
}
// ParameterField is a field of a record part, as the Go struct pgx sends it from names it.
type ParameterField struct {
  name string
  part ParameterPart
}
// ParameterText is text the server converts, which its input then refuses only beyond the
// characters its type modifier allows, -1 for none.
func ParameterText(characters int) ParameterPart { return ParameterPart{kind: 't', characters: characters} }
// ParameterCharacters is character varying, or character where padded, under a type modifier
// allowing that many characters.
func ParameterCharacters(characters int, padded bool) ParameterPart {
  return ParameterPart{kind: 't', characters: characters, flag: padded}
}
// ParameterFixed is a part whose receive function refuses nothing pgx sends.
func ParameterFixed() ParameterPart { return ParameterPart{kind: 'f'} }
// ParameterOther is a part whose receive function may refuse what pgx sends, other than NULL.
func ParameterOther() ParameterPart { return ParameterPart{kind: 'o'} }
// ParameterUnread is a part whose reading may fail before its receive function reads it.
func ParameterUnread() ParameterPart { return ParameterPart{kind: 'u'} }
// ParameterLabel is an enum's label, whose text the server converts, then looks up among the
// labels: a captured one is found, and another may have been added since.
func ParameterLabel(labels ...string) ParameterPart { return ParameterPart{kind: 'e', labels: labels} }
// ParameterChecked is a part read as part is, whose value may be refused after that, NULL too.
func ParameterChecked(part ParameterPart) ParameterPart { return ParameterPart{kind: 'c', parts: []ParameterPart{part}} }
// ParameterDate, ParameterTimestamp, ParameterTime, ParameterTimetz, ParameterInterval,
// ParameterNumeric, ParameterLine, ParameterCircle, ParameterPath, ParameterPolygon, ParameterJson,
// ParameterUuid, ParameterNetwork, ParameterMacaddr, ParameterRange and ParameterMultirange model
// what pgx sends and what PostgreSQL's receive/input functions accept or refuse.
func ParameterDate() ParameterPart { return ParameterPart{kind: 'D'} }
func ParameterTimestamp(discardZone bool) ParameterPart { return ParameterPart{kind: 'T', flag: discardZone} }
func ParameterTime() ParameterPart { return ParameterPart{kind: 'M'} }
func ParameterTimetz() ParameterPart { return ParameterPart{kind: 'Z'} }
func ParameterInterval() ParameterPart { return ParameterPart{kind: 'I'} }
func ParameterNumeric() ParameterPart { return ParameterPart{kind: 'N'} }
func ParameterLine() ParameterPart { return ParameterPart{kind: 'L'} }
func ParameterCircle() ParameterPart { return ParameterPart{kind: 'C'} }
func ParameterPath() ParameterPart { return ParameterPart{kind: 'P'} }
func ParameterPolygon() ParameterPart { return ParameterPart{kind: 'G'} }
func ParameterJson(jsonb bool) ParameterPart { return ParameterPart{kind: 'J', flag: jsonb} }
func ParameterUuid() ParameterPart { return ParameterPart{kind: 'U'} }
func ParameterNetwork(cidr bool) ParameterPart { return ParameterPart{kind: 'W', flag: cidr} }
func ParameterMacaddr(eight bool) ParameterPart { return ParameterPart{kind: 'X', flag: eight} }
func ParameterRange(subtype ParameterPart, compare string) ParameterPart {
  return ParameterPart{kind: 'R', parts: []ParameterPart{subtype}, compare: compare}
}
func ParameterMultirange(item ParameterPart) ParameterPart {
  return ParameterPart{kind: 'm', parts: []ParameterPart{item}}
}
// ParameterDomain is a domain's value, by the domain's quoted name and as the server prints it: the
// server sets the domain's checks up, reads the value as part is, then refuses NULL where the
// domain or one beneath it is NOT NULL, then checks it against their CHECKs where they declare one.
// Setting the checks up fails only for a check whose planning fails, which leads their order with
// those whose planning is undecided here.
func ParameterDomain(domain, printed string, notNull, checked bool, part ParameterPart) ParameterPart {
  return ParameterPart{kind: 'd', parts: []ParameterPart{part}, domain: domain, printed: printed, notNull: notNull, checked: checked}
}
// ParameterArray is an array whose elements are read as element, first to last.
func ParameterArray(element ParameterPart) ParameterPart { return ParameterPart{kind: 'a', parts: []ParameterPart{element}} }
// ParameterRecordField is a record's field: its Go struct field's name and how it is read.
func ParameterRecordField(name string, part ParameterPart) ParameterField { return ParameterField{name: name, part: part} }
// ParameterRecord is a record whose fields are read in order.
func ParameterRecord(fields ...ParameterField) ParameterPart {
  record := ParameterPart{kind: 'r'}
  for _, field := range fields {
    record.fields = append(record.fields, field.name)
    record.parts = append(record.parts, field.part)
  }
  return record
}
// parameterDomainCheck is a domain's generated checks as a part of a parameter meets them, with
// how many lead their order as the server plans them, where it may fail.
type parameterDomainCheck struct {
  evaluate func(any) ([]checkEvaluation, bool, bool)
  planned int
}
// CheckParameterParts is the error the server raises reading an array or composite parameter part
// by part, in order, as its receive functions do: converting a text part from the client's
// encoding, or checking a domain's value; a part read earlier that may be refused leaves it
// undecided. In binary, as pgx sends a value whose parts all have a binary form, a conversion's
// message names the bytes of the part alone; otherwise the text form's bytes, the same where the
// bytes it names lie in the part and hold no quote or backslash, which the text form escapes.
func CheckParameterParts(parameter string, value any, part ParameterPart, binary bool, settings pgsid.Settings) error {
  failure, decided := part.read(value, binary, false, settings)
  if !decided { return errParameterUndecided }
  if sql, ok := failure.(*pgsid.SQLError); ok { return parameterReadingFailure(parameter, sql) }
  return failure
}
// parameterValue is the value pgx sends for a part, and false where it sends NULL.
func parameterValue(value any) (reflect.Value, bool) {
  for {
    if value == nil { return reflect.Value{}, false }
    if nullable, ok := value.(interface { SQLValid() bool; SQLValue() any }); ok {
      if !nullable.SQLValid() { return reflect.Value{}, false }
      value = nullable.SQLValue()
      continue
    }
    native := reflect.ValueOf(value)
    switch native.Kind() {
    case reflect.Pointer, reflect.Interface:
      if native.IsNil() { return reflect.Value{}, false }
      value = native.Elem().Interface()
      continue
    case reflect.Slice, reflect.Map:
      if nullable, ok := value.(interface{ IsNull() bool }); ok {
        if nullable.IsNull() { return reflect.Value{}, false }
        return native, true
      }
      if native.IsNil() { return reflect.Value{}, false }
    }
    return native, true
  }
}
// Whether pgx sends a value of the type as the kind it holds: a type with methods may send other
// bytes.
func parameterPlain(native reflect.Value) bool {
  return reflect.PointerTo(native.Type()).NumMethod() == 0
}
// Whether the part is read from a Go slice, so that an array's slice of slices holds its
// dimensions only above parts that are not.
func (p ParameterPart) slices() bool {
  switch p.kind {
  case 't', 'e', 'r', 'D', 'T', 'M', 'Z', 'I', 'N', 'L', 'C', 'P', 'G', 'U', 'W', 'X', 'R': return false
  case 'c', 'd': return p.parts[0].slices()
  }
  return true
}
// The first of a domain's checks that rejects its value, in order: one that is false, or one whose
// evaluation raises an error, which is the value's own where reading it raises; false where one is
// undecided before that.
func parameterDomainFailure(checks []checkEvaluation, printed string) (error, bool) {
  for _, check := range checks {
    value, failure := check.Result()
    if failure == nil {
      if value.Valid && !value.V { return pgsid.NewCheckViolation(check.owner, check.constraint, "value for domain " + printed + " violates check constraint \\"" + check.constraint + "\\""), true }
      continue
    }
    sql, ok := failure.(*pgsid.SQLError)
    if !ok { continue }
    if check.read != "" { return sql, true }
    if check.column != "" { return pgsid.NewNotNullViolation(check.owner, "", sql.Message()), true }
    return pgsid.NewCheckEvaluationFailure(check.owner, check.constraint, sql), true
  }
  return nil, true
}
func parameterDateDays(value any) (int32, bool, bool) {
  switch raw := value.(type) {
  case pgtype.DateValuer:
    d, err := raw.DateValue()
    if err != nil || !d.Valid { return 0, false, false }
    switch d.InfinityModifier {
    case pgtype.Infinity: return 2147483647, true, true
    case pgtype.NegativeInfinity: return -2147483648, true, true
    }
    tUnix := time.Date(d.Time.Year(), d.Time.Month(), d.Time.Day(), 0, 0, 0, 0, time.UTC).Unix()
    days := int32((tUnix - 946684800) / 86400)
    if days == 2147483647 || days == -2147483648 { return days, true, true }
    return days, days >= -2451545 && days <= 2145031948, true
  case time.Time:
    tUnix := time.Date(raw.Year(), raw.Month(), raw.Day(), 0, 0, 0, 0, time.UTC).Unix()
    days := int32((tUnix - 946684800) / 86400)
    if days == 2147483647 || days == -2147483648 { return days, true, true }
    return days, days >= -2451545 && days <= 2145031948, true
  }
  return 0, false, false
}
func parameterInstantMicros(instant time.Time, discardZone bool) (int64, bool) {
  if discardZone {
    instant = time.Date(instant.Year(), instant.Month(), instant.Day(), instant.Hour(), instant.Minute(), instant.Second(), instant.Nanosecond(), time.UTC)
  }
  micros := instant.Unix()*1000000 + int64(instant.Nanosecond())/1000 - 946684800000000
  if micros == 9223372036854775807 || micros == -9223372036854775808 { return micros, true }
  return micros, micros >= -211813488000000000 && micros < 9223371331200000000
}
func parameterTimestampMicros(value any, discardZone bool) (int64, bool, bool) {
  if discardZone {
    if valuer, ok := value.(pgtype.TimestampValuer); ok {
      v, err := valuer.TimestampValue()
      if err != nil || !v.Valid { return 0, false, false }
      switch v.InfinityModifier {
      case pgtype.Infinity: return 9223372036854775807, true, true
      case pgtype.NegativeInfinity: return -9223372036854775808, true, true
      }
      m, ok := parameterInstantMicros(v.Time, true)
      return m, ok, true
    }
  } else {
    if valuer, ok := value.(pgtype.TimestamptzValuer); ok {
      v, err := valuer.TimestamptzValue()
      if err != nil || !v.Valid { return 0, false, false }
      switch v.InfinityModifier {
      case pgtype.Infinity: return 9223372036854775807, true, true
      case pgtype.NegativeInfinity: return -9223372036854775808, true, true
      }
      m, ok := parameterInstantMicros(v.Time, false)
      return m, ok, true
    }
  }
  if instant, ok := value.(time.Time); ok {
    m, valid := parameterInstantMicros(instant, discardZone)
    return m, valid, true
  }
  return 0, false, false
}
func parameterNumericValid(text string) bool {
  if text == "NaN" || text == "Infinity" || text == "-Infinity" { return true }
  s := text
  if strings.HasPrefix(s, "-") { s = s[1:] }
  if s == "" { return false }
  whole, frac, _ := strings.Cut(s, ".")
  if whole == "" { return false }
  for i := 0; i < len(whole); i++ { if whole[i] < '0' || whole[i] > '9' { return false } }
  for i := 0; i < len(frac); i++ { if frac[i] < '0' || frac[i] > '9' { return false } }
  sig := strings.TrimLeft(whole, "0")
  return len(sig) <= 131072 && len(frac) <= 16383
}
func parameterNumericCmp(a, b string) (int, bool) {
  rank := func(s string) int {
    switch s {
    case "-Infinity": return -2
    case "Infinity": return 2
    case "NaN": return 3
    default: return 0
    }
  }
  ra, rb := rank(a), rank(b)
  if ra != 0 || rb != 0 {
    if ra < rb { return -1, true }
    if ra > rb { return 1, true }
    return 0, true
  }
  parse := func(s string) (bool, string, string, bool) {
    neg := strings.HasPrefix(s, "-")
    if neg { s = s[1:] }
    whole, frac, _ := strings.Cut(s, ".")
    whole = strings.TrimLeft(whole, "0")
    frac = strings.TrimRight(frac, "0")
    if whole == "" && frac == "" { return false, "", "", true }
    return neg, whole, frac, true
  }
  aneg, aw, af, aok := parse(a)
  bneg, bw, bf, bok := parse(b)
  if !aok || !bok { return 0, false }
  if aneg != bneg {
    if aneg { return -1, true }
    return 1, true
  }
  cmp := 0
  if len(aw) != len(bw) {
    if len(aw) < len(bw) { cmp = -1 } else { cmp = 1 }
  } else if aw != bw {
    if aw < bw { cmp = -1 } else { cmp = 1 }
  } else if af != bf {
    if af < bf { cmp = -1 } else { cmp = 1 }
  }
  if aneg { cmp = -cmp }
  return cmp, true
}
func parameterJsonRead(raw string, jsonb, serverUtf8 bool) (error, bool) {
  depth, maxDepth, inString := 0, 0, false
  for i := 0; i < len(raw); i++ {
    ch := raw[i]
    if inString {
      if ch == '\\\\' { i++ } else if ch == '"' { inString = false }
    } else if ch == '"' {
      inString = true
    } else if ch == '[' || ch == '{' {
      depth++
      if depth > maxDepth { maxDepth = depth }
    } else if ch == ']' || ch == '}' {
      depth--
    }
  }
  if maxDepth > 1000 { return nil, false }
  if !json.Valid([]byte(raw)) {
    if jsonb && strings.Contains(strings.ToLower(raw), "\\\\u0000") { return nil, false }
    return pgsid.NewSQLError("22P02", "invalid input syntax for type json"), true
  }
  if !jsonb { return nil, true }
  for i := 0; i < len(raw); i++ {
    if raw[i] == '"' {
      for i++; i < len(raw) && raw[i] != '"'; i++ {
        if raw[i] == '\\\\' {
          i++
          if i < len(raw) && raw[i] == 'u' && i+4 < len(raw) {
            code, err := strconv.ParseInt(raw[i+1:i+5], 16, 32)
            if err != nil { return nil, false }
            i += 4
            if code == 0 { return pgsid.NewSQLError("22P05", "unsupported Unicode escape sequence"), true }
            if code >= 0xd800 && code <= 0xdbff {
              if i+6 >= len(raw) || raw[i+1] != '\\\\' || raw[i+2] != 'u' {
                return pgsid.NewSQLError("22P02", "invalid input syntax for type json"), true
              }
              low, err := strconv.ParseInt(raw[i+3:i+7], 16, 32)
              if err != nil || low < 0xdc00 || low > 0xdfff {
                return pgsid.NewSQLError("22P02", "invalid input syntax for type json"), true
              }
              i += 6
              if !serverUtf8 { return nil, false }
            } else if code >= 0xdc00 && code <= 0xdfff {
              return pgsid.NewSQLError("22P02", "invalid input syntax for type json"), true
            } else if code >= 0x80 && !serverUtf8 {
              return nil, false
            }
          }
        }
      }
    } else if raw[i] == '-' || (raw[i] >= '0' && raw[i] <= '9') {
      start := i
      for i < len(raw) && (raw[i] >= '0' && raw[i] <= '9' || raw[i] == '.' || raw[i] == 'e' || raw[i] == 'E' || raw[i] == '+' || raw[i] == '-') { i++ }
      token := raw[start:i]
      i--
      body, expStr, hasExp := strings.Cut(strings.ToLower(token), "e")
      if strings.HasPrefix(body, "-") { body = body[1:] }
      whole, frac, _ := strings.Cut(body, ".")
      sig := strings.TrimLeft(whole, "0")
      exp := 0
      if hasExp {
        parsed, err := strconv.Atoi(expStr)
        if err != nil {
          if sig != "" || strings.TrimLeft(frac, "0") != "" {
            if !strings.HasPrefix(expStr, "-") {
              return pgsid.NewSQLError("22003", "value overflows numeric format"), true
            }
          }
          return nil, false
        }
        exp = parsed
      }
      if exp > 16000 || exp < -16000 || len(sig) > 131072 || len(frac) > 16383 {
        nonzero := sig != "" || strings.TrimLeft(frac, "0") != ""
        if !nonzero && exp >= -16383 && exp <= 16383 { continue }
        if nonzero {
          dweight := 0
          if sig != "" { dweight = len(sig) - 1 + exp } else { dweight = -(len(frac) - len(strings.TrimLeft(frac, "0")) + 1) + exp }
          if dweight >= 131072 { return pgsid.NewSQLError("22003", "value overflows numeric format"), true }
        }
        return nil, false
      }
    }
  }
  return nil, true
}
func parameterUuidRefusal(text string) string {
  hex := func(at int) bool {
    if at >= len(text) { return false }
    c := text[at]
    return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')
  }
  braces := strings.HasPrefix(text, "{")
  at := 0
  if braces { at = 1 }
  refused := false
  for i := 0; i < 16 && !refused; i++ {
    if !hex(at) || !hex(at+1) { refused = true }
    at += 2
    if at < len(text) && text[at] == '-' && i%2 == 1 && i < 15 { at++ }
  }
  if !refused && braces {
    if at >= len(text) || text[at] != '}' { refused = true } else { at++ }
  }
  if refused || at != len(text) { return "invalid input syntax for type uuid: \\"" + text + "\\"" }
  return ""
}
func parameterNetworkRefusal(text string, cidr bool) string {
  invalid := func() string {
    kind := "inet"
    if cidr { kind = "cidr" }
    return "invalid input syntax for type " + kind + ": \\"" + text + "\\""
  }
  if text == "" { return invalid() }
  slash := strings.IndexByte(text, '/')
  if slash >= 0 && strings.IndexByte(text[slash+1:], '/') >= 0 { return invalid() }
  addrPart := text
  if slash >= 0 { addrPart = text[:slash] }
  family := 4
  if strings.IndexByte(text, ':') >= 0 { family = 6 }
  prefix := 32
  if family == 6 { prefix = 128 }
  if slash >= 0 {
    mask := text[slash+1:]
    if mask == "" || (family == 6 && len(mask) > 1 && mask[0] == '0') { return invalid() }
    p := 0
    for i := 0; i < len(mask); i++ {
      if mask[i] < '0' || mask[i] > '9' { return invalid() }
      p = p*10 + int(mask[i]-'0')
      if p > 128 { return invalid() }
    }
    if (family == 4 && p > 32) || (family == 6 && p > 128) { return invalid() }
    prefix = p
  }
  var words []int
  if family == 4 {
    var octets []int
    if cidr && len(addrPart) > 2 && addrPart[0] == '0' && (addrPart[1] == 'x' || addrPart[1] == 'X') {
      hex := addrPart[2:]
      if len(hex) > 8 { return invalid() }
      for i := 0; i < len(hex); i += 2 {
        end := i + 2
        pad := ""
        if end > len(hex) { end = len(hex); pad = "0" }
        v, err := strconv.ParseInt(hex[i:end]+pad, 16, 32)
        if err != nil { return invalid() }
        octets = append(octets, int(v))
      }
    } else {
      parts := strings.Split(addrPart, ".")
      if len(parts) == 0 || len(parts) > 4 { return invalid() }
      for i, part := range parts {
        if part == "" {
          if !cidr && i == len(parts)-1 && len(parts) > 1 && slash >= 0 { break }
          return invalid()
        }
        n := 0
        for j := 0; j < len(part); j++ {
          if part[j] < '0' || part[j] > '9' { return invalid() }
          n = n*10 + int(part[j]-'0')
          if n > 255 { return invalid() }
        }
        octets = append(octets, n)
      }
    }
    if len(octets) == 0 { return invalid() }
    count := len(octets)
    if slash < 0 {
      if cidr {
        switch {
        case octets[0] >= 240: prefix = 32
        case octets[0] >= 224: prefix = 8
        case octets[0] >= 192: prefix = 24
        case octets[0] >= 128: prefix = 16
        default: prefix = 8
        }
        if prefix < count*8 { prefix = count * 8 }
        if prefix == 8 && octets[0] == 224 { prefix = 4 }
      } else if count != 4 { return invalid() }
    } else if !cidr && prefix/8 > count { return invalid() }
    for len(octets) < 4 { octets = append(octets, 0) }
    words = []int{octets[0]*256 + octets[1], octets[2]*256 + octets[3]}
  } else {
    compression, index := -1, 0
    if strings.HasPrefix(addrPart, ":") {
      if !strings.HasPrefix(addrPart, "::") { return invalid() }
      compression, index = 0, 2
    }
    for index < len(addrPart) {
      stop := strings.IndexByte(addrPart[index:], ':')
      if stop < 0 { stop = len(addrPart) } else { stop += index }
      seg := addrPart[index:stop]
      if strings.IndexByte(seg, '.') >= 0 {
        if stop != len(addrPart) || len(words) > 6 { return invalid() }
        parts := strings.Split(seg, ".")
        if len(parts) > 4 { return invalid() }
        var octets []int
        for i, p := range parts {
          if p == "" {
            if i == len(parts)-1 && slash >= 0 && len(octets) < 4 { octets = append(octets, 0); break }
            return invalid()
          }
          if len(p) > 1 && p[0] == '0' { return invalid() }
          n := 0
          for j := 0; j < len(p); j++ {
            if p[j] < '0' || p[j] > '9' { return invalid() }
            n = n*10 + int(p[j]-'0')
            if n > 255 { return invalid() }
          }
          octets = append(octets, n)
        }
        for len(octets) < 4 { octets = append(octets, 0) }
        words = append(words, octets[0]*256+octets[1], octets[2]*256+octets[3])
        break
      }
      if len(seg) == 0 || len(seg) > 4 || len(words) == 8 { return invalid() }
      v, err := strconv.ParseInt(seg, 16, 32)
      if err != nil { return invalid() }
      words = append(words, int(v))
      index = stop
      if index < len(addrPart) {
        index++
        if index == len(addrPart) { return invalid() }
        if addrPart[index] == ':' {
          if compression >= 0 { return invalid() }
          compression = len(words)
          index++
        }
      }
    }
    if compression >= 0 {
      if len(words) >= 8 { return invalid() }
      zeros := make([]int, 8-len(words))
      words = append(words[:compression], append(zeros, words[compression:]...)...)
    } else if len(words) != 8 { return invalid() }
  }
  if cidr {
    rem := prefix
    for _, w := range words {
      keep := rem
      if keep > 16 { keep = 16 }
      rem -= keep
      if keep < 16 && (w&((1<<(16-keep))-1)) != 0 { return "invalid cidr value: \\"" + text + "\\"" }
    }
  }
  return ""
}
// The error the server raises reading the part, true where that is decided.
func (p ParameterPart) read(value any, binary, inContainer bool, settings pgsid.Settings) (error, bool) {
  native, set := parameterValue(value)
  switch p.kind {
  case 'u': return nil, false
  case 'f': return nil, true
  case 'o': return nil, !set
  case 'c':
    if failure, decided := p.parts[0].read(value, binary, inContainer, settings); failure != nil || !decided { return failure, decided }
    return nil, false
  case 'd':
    // Checks not evaluated here leave the value undecided once it is read.
    var checks []checkEvaluation
    planned, known := 0, !p.checked
    if domain, ok := parameterDomainChecks(settings, p.domain); ok && p.checked {
      if evaluated, decided, ok := domain.evaluate(value); decided && ok && (domain.planned < 0 || len(evaluated) >= domain.planned) {
        planCount := domain.planned
        if planCount < 0 {
          planCount = 0
          for planCount < len(evaluated) && evaluated[planCount].planned { planCount++ }
        }
        checks, planned, known = evaluated, planCount, true
        if failure, _ := parameterDomainFailure(checks[:planned], p.printed); failure != nil { return failure, true }
      }
    }
    if failure, _ := p.parts[0].read(value, binary, inContainer, settings); failure != nil { return failure, true }
    if !set && p.notNull { return pgsid.NewSQLError("23502", "domain " + p.printed + " does not allow null values"), true }
    if !known { return nil, false }
    return parameterDomainFailure(checks[planned:], p.printed)
  }
  if !set { return nil, true }
  rawVal := native.Interface()
  switch p.kind {
  case 't':
    if native.Kind() != reflect.String || !parameterPlain(native) { return nil, false }
    text := native.String()
    code, message, decided := checkTextRefusal(text, settings)
    if !decided { return nil, false }
    if message != "" {
      if code == "22021" && !binary && !parameterTextWindow(text) { return nil, false }
      return pgsid.NewSQLError(code, message), true
    }
    if p.characters < 0 { return nil, true }
    // varchar_input and bpchar_input: past the characters the modifier allows, only spaces,
    // which they cut.
    characters := []rune(text)
    if pgsid.CheckServerEncodingName(settings) == "SQL_ASCII" {
      characters = make([]rune, 0, len(text))
      for _, b := range []byte(text) { characters = append(characters, rune(b)) }
    }
    if len(characters) <= p.characters { return nil, true }
    for _, character := range characters[p.characters:] {
      if character != ' ' {
        name := "character varying"
        if p.flag { name = "character" }
        return pgsid.NewSQLError("22001", "value too long for type "+name+"("+strconv.Itoa(p.characters)+")"), true
      }
    }
    return nil, true
  case 'e':
    if failure, decided := ParameterText(-1).read(value, binary, inContainer, settings); failure != nil || !decided { return failure, decided }
    for _, label := range p.labels {
      if native.String() == label { return nil, true }
    }
    return nil, false
  case 'D':
    _, valid, ok := parameterDateDays(rawVal)
    if !ok { return nil, false }
    if !valid { return pgsid.NewSQLError("22008", "date out of range"), true }
    return nil, true
  case 'T':
    _, valid, ok := parameterTimestampMicros(rawVal, p.flag)
    if !ok { return nil, false }
    if !valid { return pgsid.NewSQLError("22008", "timestamp out of range"), true }
    return nil, true
  case 'M':
    if valuer, ok := rawVal.(pgtype.TimeValuer); ok {
      v, err := valuer.TimeValue()
      if err == nil && v.Valid && v.Microseconds >= 0 && v.Microseconds <= 86400000000 { return nil, true }
    }
    return nil, false
  case 'Z':
    if tz, ok := rawVal.(interface{ Microseconds() int64; OffsetSeconds() int32; TextValue() (pgtype.Text, error) }); ok {
      m, o := tz.Microseconds(), tz.OffsetSeconds()
      if m >= 0 && m <= 86400000000 && o >= -57599 && o <= 57599 { return nil, true }
    }
    return nil, false
  case 'I':
    if valuer, ok := rawVal.(pgtype.IntervalValuer); ok {
      v, err := valuer.IntervalValue()
      if err == nil && v.Valid { return nil, true }
    }
    return nil, false
  case 'N':
    if num, ok := rawVal.(interface{ NumericValue() (pgtype.Numeric, error); String() string }); ok {
      if v, err := num.NumericValue(); err == nil && v.Valid && parameterNumericValid(num.String()) { return nil, true }
    }
    return nil, false
  case 'L':
    if valuer, ok := rawVal.(pgtype.LineValuer); ok {
      v, err := valuer.LineValue()
      if err != nil || !v.Valid { return nil, false }
      if math.Abs(v.A) <= 1e-6 && math.Abs(v.B) <= 1e-6 { return pgsid.NewSQLError("22P03", "invalid line specification: A and B cannot both be zero"), true }
      return nil, true
    }
    return nil, false
  case 'C':
    if valuer, ok := rawVal.(pgtype.CircleValuer); ok {
      v, err := valuer.CircleValue()
      if err != nil || !v.Valid { return nil, false }
      if v.R < 0 { return pgsid.NewSQLError("22P03", "invalid radius in external \\"circle\\" value"), true }
      return nil, true
    }
    return nil, false
  case 'P':
    if valuer, ok := rawVal.(pgtype.PathValuer); ok {
      v, err := valuer.PathValue()
      if err != nil || !v.Valid { return nil, false }
      if len(v.P) == 0 || len(v.P) >= 134217726 { return pgsid.NewSQLError("22P03", "invalid number of points in external \\"path\\" value"), true }
      return nil, true
    }
    return nil, false
  case 'G':
    if valuer, ok := rawVal.(pgtype.PolygonValuer); ok {
      v, err := valuer.PolygonValue()
      if err != nil || !v.Valid { return nil, false }
      if len(v.P) == 0 || len(v.P) >= 134217725 { return pgsid.NewSQLError("22P03", "invalid number of points in external \\"polygon\\" value"), true }
      return nil, true
    }
    return nil, false
  case 'J':
    var raw string
    got := false
    if !inContainer {
      if s, ok := rawVal.(string); ok { raw, got = s, true } else if tv, ok := rawVal.(pgtype.TextValuer); ok {
        t, err := tv.TextValue()
        if err != nil || !t.Valid { return nil, false }
        raw, got = t.String, true
      }
    } else if document, ok := rawVal.(interface{ Text() string }); ok {
      // In a container the value lies in a null wrapper, which sends a document's text as written.
      raw, got = document.Text(), true
    }
    if !got {
      switch v := rawVal.(type) {
      case string: raw, got = v, true
      case []byte: raw, got = string(v), true
      case json.RawMessage: raw, got = string(v), true
      default:
        encoded, err := json.Marshal(rawVal)
        if err != nil { return nil, false }
        raw, got = string(encoded), true
      }
    }
    code, message, decided := checkTextRefusal(raw, settings)
    if !decided { return nil, false }
    if message != "" {
      if code == "22021" && !binary && !parameterTextWindow(raw) { return nil, false }
      return pgsid.NewSQLError(code, message), true
    }
    return parameterJsonRead(raw, p.flag, pgsid.CheckServerUTF8Argument(settings))
  case 'U':
    if _, ok := rawVal.([16]byte); ok { return nil, true }
    if valuer, ok := rawVal.(pgtype.UUIDValuer); ok {
      v, err := valuer.UUIDValue()
      if err == nil && v.Valid { return nil, true }
      return nil, false
    }
    if native.Kind() != reflect.String || !parameterPlain(native) { return nil, false }
    text := native.String()
    code, message, decided := checkTextRefusal(text, settings)
    if !decided { return nil, false }
    if message != "" {
      if code == "22021" && inContainer && !parameterTextWindow(text) { return nil, false }
      return pgsid.NewSQLError(code, message), true
    }
    if refused := parameterUuidRefusal(text); refused != "" { return pgsid.NewSQLError("22P02", refused), true }
    return nil, true
  case 'W':
    if _, ok := rawVal.(netip.Prefix); ok { return nil, true }
    if _, ok := rawVal.(netip.Addr); ok { return nil, true }
    if valuer, ok := rawVal.(pgtype.NetipPrefixValuer); ok {
      _, err := valuer.NetipPrefixValue()
      if err == nil { return nil, true }
      return nil, false
    }
    if native.Kind() != reflect.String || !parameterPlain(native) { return nil, false }
    text := native.String()
    code, message, decided := checkTextRefusal(text, settings)
    if !decided { return nil, false }
    if message != "" {
      if code == "22021" && inContainer && !parameterTextWindow(text) { return nil, false }
      return pgsid.NewSQLError(code, message), true
    }
    if refused := parameterNetworkRefusal(text, p.flag); refused != "" { return pgsid.NewSQLError("22P02", refused), true }
    return nil, true
  case 'X':
    if addr, ok := rawVal.(net.HardwareAddr); ok {
      if len(addr) == 6 || (p.flag && len(addr) == 8) { return nil, true }
      return nil, false
    }
    if native.Kind() != reflect.String || !parameterPlain(native) { return nil, false }
    if addr, err := net.ParseMAC(native.String()); err == nil && (len(addr) == 6 || (p.flag && len(addr) == 8)) { return nil, true }
    return nil, false
  case 'R':
    valuer, ok := rawVal.(pgtype.RangeValuer)
    if !ok { return nil, false }
    if valuer.IsNull() { return nil, true }
    loType, hiType := valuer.BoundTypes()
    if loType == pgtype.Empty || hiType == pgtype.Empty {
      if loType != hiType { return nil, false }
      return nil, true
    }
    if (loType != pgtype.Unbounded && loType != pgtype.Inclusive && loType != pgtype.Exclusive) ||
      (hiType != pgtype.Unbounded && hiType != pgtype.Inclusive && hiType != pgtype.Exclusive) {
      return nil, false
    }
    loVal, hiVal := valuer.Bounds()
    if loType != pgtype.Unbounded {
      if _, set := parameterValue(loVal); !set { return nil, false }
      if failure, decided := p.parts[0].read(loVal, binary, true, settings); failure != nil || !decided { return failure, decided }
    }
    if hiType != pgtype.Unbounded {
      if _, set := parameterValue(hiVal); !set { return nil, false }
      if failure, decided := p.parts[0].read(hiVal, binary, true, settings); failure != nil || !decided { return failure, decided }
    }
    if p.compare == "" { return nil, false }
    switch p.compare {
    case "int4":
      var lo, hi int32
      if loType != pgtype.Unbounded {
        v, ok := parameterValue(loVal)
        if !ok || v.Kind() != reflect.Int32 { return nil, false }
        lo = int32(v.Int())
        if loType == pgtype.Exclusive && lo == 2147483647 { return nil, false }
      }
      if hiType != pgtype.Unbounded {
        v, ok := parameterValue(hiVal)
        if !ok || v.Kind() != reflect.Int32 { return nil, false }
        hi = int32(v.Int())
        if hiType == pgtype.Inclusive && hi == 2147483647 { return nil, false }
      }
      if loType != pgtype.Unbounded && hiType != pgtype.Unbounded && lo > hi {
        return pgsid.NewSQLError("22000", "range lower bound must be less than or equal to range upper bound"), true
      }
      return nil, true
    case "int8":
      var lo, hi int64
      if loType != pgtype.Unbounded {
        v, ok := parameterValue(loVal)
        if !ok || v.Kind() != reflect.Int64 { return nil, false }
        lo = v.Int()
        if loType == pgtype.Exclusive && lo == 9223372036854775807 { return nil, false }
      }
      if hiType != pgtype.Unbounded {
        v, ok := parameterValue(hiVal)
        if !ok || v.Kind() != reflect.Int64 { return nil, false }
        hi = v.Int()
        if hiType == pgtype.Inclusive && hi == 9223372036854775807 { return nil, false }
      }
      if loType != pgtype.Unbounded && hiType != pgtype.Unbounded && lo > hi {
        return pgsid.NewSQLError("22000", "range lower bound must be less than or equal to range upper bound"), true
      }
      return nil, true
    case "date":
      var lo, hi int32
      if loType != pgtype.Unbounded {
        v, ok := parameterValue(loVal)
        if !ok { return nil, false }
        d, _, dok := parameterDateDays(v.Interface())
        if !dok { return nil, false }
        lo = d
        if loType == pgtype.Exclusive && lo == 2145031948 { return nil, false }
      }
      if hiType != pgtype.Unbounded {
        v, ok := parameterValue(hiVal)
        if !ok { return nil, false }
        d, _, dok := parameterDateDays(v.Interface())
        if !dok { return nil, false }
        hi = d
        if hiType == pgtype.Inclusive && hi == 2145031948 { return nil, false }
      }
      if loType != pgtype.Unbounded && hiType != pgtype.Unbounded && lo > hi {
        return pgsid.NewSQLError("22000", "range lower bound must be less than or equal to range upper bound"), true
      }
      return nil, true
    case "timestamp", "timestamptz":
      if loType == pgtype.Unbounded || hiType == pgtype.Unbounded { return nil, true }
      lv, lok := parameterValue(loVal)
      hv, hok := parameterValue(hiVal)
      if !lok || !hok { return nil, false }
      lo, _, aok := parameterTimestampMicros(lv.Interface(), p.compare == "timestamp")
      hi, _, bok := parameterTimestampMicros(hv.Interface(), p.compare == "timestamp")
      if !aok || !bok { return nil, false }
      if lo > hi { return pgsid.NewSQLError("22000", "range lower bound must be less than or equal to range upper bound"), true }
      return nil, true
    case "numeric":
      if loType == pgtype.Unbounded || hiType == pgtype.Unbounded { return nil, true }
      lv, lok := parameterValue(loVal)
      hv, hok := parameterValue(hiVal)
      if !lok || !hok { return nil, false }
      la, aok := lv.Interface().(interface{ String() string })
      hb, bok := hv.Interface().(interface{ String() string })
      if !aok || !bok { return nil, false }
      cmp, ok := parameterNumericCmp(la.String(), hb.String())
      if !ok { return nil, false }
      if cmp > 0 { return pgsid.NewSQLError("22000", "range lower bound must be less than or equal to range upper bound"), true }
      return nil, true
    }
    return nil, false
  case 'm':
    valuer, ok := rawVal.(pgtype.MultirangeGetter)
    if !ok { return nil, false }
    if valuer.IsNull() { return nil, true }
    for i := 0; i < valuer.Len(); i++ {
      if failure, _ := p.parts[0].read(valuer.Index(i), binary, true, settings); failure != nil { return failure, true }
    }
    return nil, true
  case 'a':
    element := p.parts[0]
    lengths := []int{}
    var walk func(items reflect.Value, depth int) (error, bool)
    walk = func(items reflect.Value, depth int) (error, bool) {
      if items.Kind() != reflect.Slice && items.Kind() != reflect.Array || !parameterPlain(items) { return nil, false }
      if len(lengths) == depth { lengths = append(lengths, items.Len()) } else if lengths[depth] != items.Len() { return nil, false }
      inner := items.Type().Elem().Kind()
      for index := 0; index < items.Len(); index++ {
        item := items.Index(index)
        if !item.CanInterface() { return nil, false }
        if (inner == reflect.Slice || inner == reflect.Array) && !element.slices() {
          if failure, _ := walk(item, depth+1); failure != nil { return failure, true }
          continue
        }
        if failure, _ := element.read(item.Interface(), binary, true, settings); failure != nil { return failure, true }
      }
      return nil, true
    }
    return walk(native, 0)
  case 'r':
    if native.Kind() != reflect.Struct || !parameterPlain(native) || native.NumField() != len(p.fields) { return nil, false }
    for index, name := range p.fields {
      field := native.Field(index)
      if native.Type().Field(index).Name != name || !field.CanInterface() { return nil, false }
      if failure, _ := p.parts[index].read(field.Interface(), binary, true, settings); failure != nil { return failure, true }
    }
    return nil, true
  }
  return nil, false
}
// Whether the bytes the server's message names from the refused byte of text lie in it and hold no
// quote or backslash.
func parameterTextWindow(text string) bool {
  for index := 0; index < len(text); {
    character, width := utf8.DecodeRuneInString(text[index:])
    if character == 0 || character == utf8.RuneError && width == 1 {
      lead, size := text[index], 1
      switch {
      case lead&0xe0 == 0xc0: size = 2
      case lead&0xf0 == 0xe0: size = 3
      case lead&0xf8 == 0xf0: size = 4
      }
      return index+size <= len(text) && !strings.ContainsAny(text[index:index+size], "\\"\\\\")
    }
    index += width
  }
  return false
}
`

// Whether each value a NOT NULL constraint reads is given NULL.
const goCheckGivenSource = `// checkGiven records whether a value given is NULL, for the NOT NULL constraints reading it.
func checkGiven[T any](nulls map[string]bool, column string, field checkOptional[T]) {
  if field.set { nulls[column] = field.null || checkNullRaw(any(field.value)) }
}
// checkGivenNonNull records whether an unread unsupported column was given a non-null value.
func checkGivenNonNull[T any](present map[string]bool, column string, field checkOptional[T]) {
  if field.set && !field.null && !checkNullRaw(any(field.value)) { present[column] = true }
}
`

// Tuple routing through a partitioned table: at each level the first partition whose test of its
// bound is true takes the row, else the level's otherwise. A test only the database or nothing
// decides leaves the partition undecided: the row may land in any partition whose test is not
// false up to the first that is true, or the otherwise where none is, and its outcome is the one
// every such partition gives, a violation naming no relation, and the table where the check is
// one every partition shares. Where they differ, or where the level does not let them be compared,
// the row meets the undecided test, which leaves the rest undecided. The server reads every value
// before it routes the row, so a reading that fails or is undecided in any such partition decides
// the row, which meets those readings first. A level whose partitions are not all known leaves the
// row undecided, as its test. A level's expression keys are computed before any bound is compared,
// and an error that raises fails the row. Wherever the row lands, the server has read every value
// first: a value whose reading fails or is undecided in any check or test of the tree, where the
// row's own results do not read it so, is met with them, and a row no partition takes, or whose key
// fails to compute, meets those readings instead.
const goCheckRouteSource = `type checkRoute struct {
  keys func() (checkEvaluation, error)
  partitions []checkPartition
  otherwise *checkRoute
  undecided *checkShared
  checks func() ([]checkEvaluation, error)
  rejected *pgsid.CheckPartitionFailure
  unknown *checkEvaluation
}
type checkPartition struct {
  accepts func() (checkEvaluation, error)
  route *checkRoute
}
// The checks every partition below a level shares, by name, and the level's table, which owns them.
type checkShared struct {
  owner string
  constraints []string
}
func (s *checkShared) has(constraint string) bool {
  for _, name := range s.constraints {
    if name == constraint { return true }
  }
  return false
}
func checkRoutedRead(route *checkRoute) ([]checkEvaluation, error) {
  routed, rejected := checkRouted(route)
  if _, conversion := rejected.(*pgsid.ConversionError); conversion { return nil, rejected }
  var reads []checkEvaluation
  var visit func(node *checkRoute) error
  visit = func(node *checkRoute) error {
    if node.checks != nil {
      checks, err := node.checks()
      if err != nil { return err }
      for _, check := range checks {
        if check.read != "" && check.failure != nil { reads = append(reads, check) }
      }
      return nil
    }
    if node.otherwise == nil { return nil }
    var tests []func() (checkEvaluation, error)
    if node.keys != nil { tests = append(tests, node.keys) }
    for _, partition := range node.partitions { tests = append(tests, partition.accepts) }
    for _, test := range tests {
      check, err := test()
      if err != nil { return err }
      if check.read != "" && check.failure != nil { reads = append(reads, check) }
    }
    for _, partition := range node.partitions {
      if err := visit(partition.route); err != nil { return err }
    }
    return visit(node.otherwise)
  }
  if err := visit(route); err != nil { return nil, err }
  seen := map[string]bool{}
  for _, check := range routed {
    if check.read != "" && check.failure != nil { seen[check.read] = true }
  }
  var unread []checkEvaluation
  for _, check := range reads {
    if seen[check.read] { continue }
    check.relation, check.named = "", false
    unread = append(unread, check)
  }
  if rejected != nil {
    for _, check := range unread {
      if _, sql := check.failure.(*pgsid.SQLError); sql { return unread, nil }
    }
    return nil, rejected
  }
  return append(unread, routed...), nil
}
func checkRouted(route *checkRoute) ([]checkEvaluation, error) {
  if route.checks != nil { return route.checks() }
  if route.rejected != nil { return nil, route.rejected }
  if route.unknown != nil { return []checkEvaluation{*route.unknown}, nil }
  if route.keys != nil {
    keys, err := route.keys()
    if err != nil { return nil, err }
    if sql, ok := keys.failure.(*pgsid.SQLError); ok && keys.read == "" { return nil, pgsid.NewCheckPartitionKeyFailure(keys.owner, sql) }
  }
  var undecided *checkEvaluation
  failed, taken := false, false
  var candidates []*checkRoute
  for _, partition := range route.partitions {
    accepted, err := partition.accepts()
    if err != nil { return nil, err }
    value, failure := accepted.Result()
    if failure != nil {
      if undecided == nil { undecided = &accepted }
      if _, sql := failure.(*pgsid.SQLError); sql { failed = true }
      candidates = append(candidates, partition.route)
    } else if value.Valid && value.V {
      if undecided == nil { return checkRouted(partition.route) }
      candidates = append(candidates, partition.route)
      taken = true
      break
    }
  }
  if undecided == nil { return checkRouted(route.otherwise) }
  if !taken { candidates = append(candidates, route.otherwise) }
  test := *undecided
  if _, sql := test.failure.(*pgsid.SQLError); sql && test.read == "" {
    test.failure = pgsid.NewUndecidedDatabase("Which partition takes the row is undecided here.", nil)
  }
  test.relation, test.named = "", false
  outcomes := make([][]checkEvaluation, len(candidates))
  errs := make([]error, len(candidates))
  // The readings of the values come before the routing, so a reading that fails or is undecided in
  // any partition decides the row wherever it lands.
  var reads []checkEvaluation
  for index, candidate := range candidates {
    outcomes[index], errs[index] = checkRouted(candidate)
    if _, conversion := errs[index].(*pgsid.ConversionError); conversion { return nil, errs[index] }
    for _, check := range outcomes[index] {
      if check.read != "" && check.failure != nil {
        check.relation, check.named = "", false
        reads = append(reads, check)
      }
    }
  }
  if route.undecided == nil || failed || len(reads) > 0 { return append(reads, test), nil }
  var key string
  same := true
  for index := range candidates {
    outcome, decided := checkRouteOutcome(outcomes[index], errs[index], route.undecided)
    if index == 0 { key = outcome }
    if !decided || outcome != key { same = false }
  }
  if !same { return []checkEvaluation{test}, nil }
  if errs[0] != nil { return nil, errs[0] }
  first := outcomes[0]
  for index := range first {
    if route.undecided.has(first[index].constraint) { first[index].owner = route.undecided.owner }
    first[index].relation, first[index].named = "", false
  }
  return first, nil
}
// checkRouteOutcome is what a partition gives a row whose values all read, comparable with
// another's: the first constraint that rejects it, by what the server's message says, the owner
// aside for a check every partition shares; no partition taking it, or its key failing to
// compute; or none; false where a check undecided here comes first.
func checkRouteOutcome(checks []checkEvaluation, err error, shared *checkShared) (string, bool) {
  if failure, ok := err.(*pgsid.CheckPartitionFailure); ok { return "partition\\x00" + failure.Owner() + "\\x00" + failure.Error(), true }
  if failure, ok := err.(*pgsid.CheckPartitionKeyFailure); ok { return "key\\x00" + failure.Owner() + "\\x00" + failure.SQLState() + "\\x00" + failure.Error(), true }
  for _, check := range checks {
    value, failure := check.Result()
    if failure == nil && !(value.Valid && !value.V) { continue }
    if failure == nil {
      owner := check.owner
      if shared.has(check.constraint) { owner = "" }
      return "false\\x00" + owner + "\\x00" + check.constraint, true
    }
    sql, ok := failure.(*pgsid.SQLError)
    if !ok { return "", false }
    owner := check.owner
    if shared.has(check.constraint) { owner = "" }
    return "error\\x00" + owner + "\\x00" + check.constraint + "\\x00" + sql.SQLState() + "\\x00" + sql.Message(), true
  }
  return "pass", true
}
`

// How a supplied input's reading fails every check that reads it before any runs: with the error
// the server's input raises, undecided as only the database decides the reading, or with a value
// the evaluator does not read. A supplied input no server input reads is malformed: it ends the
// whole evaluation with a conversion error instead.
const goRustResultSource = `type checkReadNote struct {
  message, owner, constraint string
}
type checkReadFault struct {
  input string
  failure checkruntime.SqlError
  // The server's message for the failure, where it names more than the failure's SQLSTATE does,
  // and the domain owner and constraint where a domain element's CHECK failed while reading.
  message, owner, constraint string
  database, unsupported, malformed bool
}
// A check's result where reading its inputs failed it before it ran, or the conversion error a
// malformed input ends the evaluation with.
func checkReadDecided(owner, constraint string, fault *checkReadFault) (checkEvaluation, error) {
  if fault.malformed { return checkEvaluation{}, checkMalformed(fault.input) }
  return checkEvaluation{owner: owner, constraint: constraint, failure: checkReadFailure(*fault), read: fault.input, readOwner: fault.owner, readConstraint: fault.constraint}, nil
}
func checkReadFailure(read checkReadFault) pgsid.CheckFailure {
  if read.database && read.message != "" {
    return pgsid.NewUndecidedDatabase("How the server converts the text given for " + read.input + " depends on " + read.message + ".", checkEncodingWaits(read.message))
  }
  if read.database {
    return pgsid.NewUndecidedDatabase("How the server reads the value given for " + read.input + " depends on the database or the session.", nil)
  }
  if read.unsupported { return pgsid.NewUnsupported("The evaluator does not read the value given for " + read.input + ".") }
  if read.message != "" { return pgsid.NewSQLError(checkRustStateCode(read.failure), read.message) }
  return checkRustSQLError(read.failure)
}
func checkRustStateCode(failure checkruntime.SqlError) string {
  state := strings.ToUpper(strconv.FormatInt(int64(failure.State), 36))
  for len(state) < 5 { state = "0" + state }
  return state
}
func checkRustSQLError(failure checkruntime.SqlError) *pgsid.SQLError {
  return pgsid.NewSQLError(checkRustStateCode(failure), checkruntime.SqlErrorMessage(failure).Message)
}
// An input a check reads, and whether it was given.
type checkInput struct {
  name string
  set bool
}
const checkUnsupportedReason = "An evaluated expression is not supported by the evaluator."
const checkDatabaseReason = "The check depends on the database or the session."
// Why a check only the database decides is undecided, where its evaluation does not say: the
// inputs it reads that were omitted, if any, else what its expression reaches that the database
// may decide.
func checkDatabaseReasonFor(inputs []checkInput, hint string) string {
  var omitted []string
  for _, input := range inputs {
    if !input.set { omitted = append(omitted, input.name) }
  }
  switch len(omitted) {
  case 0:
    if hint == "" { return checkDatabaseReason }
    return hint
  case 1:
    return "The check reads the omitted input " + omitted[0] + "."
  }
  return "The check reads the omitted inputs " + strings.Join(omitted, ", ") + "."
}
// A check's result from its evaluation, where an undecided one says why: as the evaluation's
// diagnosis has it, else by the omitted inputs it reads.
func checkRustOutcome(value checkruntime.CheckOutcome, inputs []checkInput, hint, reason string, diagnosed bool, waits []string) (pgsid.Null[bool], pgsid.CheckFailure) {
  switch value.Kind {
  case checkruntime.CheckOutcomeTrue: return pgsid.Null[bool]{V: true, Valid: true}, nil
  case checkruntime.CheckOutcomeFalse: return pgsid.Null[bool]{Valid: true}, nil
  case checkruntime.CheckOutcomeNull: return pgsid.Null[bool]{}, nil
  case checkruntime.CheckOutcomeUnknown:
    if !diagnosed { reason = checkDatabaseReasonFor(inputs, hint) }
    return pgsid.Null[bool]{}, pgsid.NewUndecidedDatabase(reason, waits)
  case checkruntime.CheckOutcomeUnimplemented:
    if !diagnosed { reason = checkUnsupportedReason }
    return pgsid.Null[bool]{}, pgsid.NewUnsupported(reason)
  case checkruntime.CheckOutcomeError:
    return pgsid.Null[bool]{}, checkRustSQLError(value.Error)
  }
  panic("invalid Rust CHECK outcome")
}
`

const goRustAdapterSource = `func checkRustConverted[T any](eager bool, field checkOptional[T], unknown, null func() T, adapt func() (T, bool)) (T, bool) {
  if !eager { return adapt() }
  if !field.set { return unknown(), true }
  if field.null { return null(), true }
  return field.value, true
}
func checkRustArrayNullness[T any](field checkOptional[T],elementType string,elementKind int,boundProfile checkruntime.RangeBoundContext,tree ...string) (checkruntime.BoolValue, bool) {
  array, ok := checkRustArray(field,elementType,elementKind,boundProfile,tree...)
  return checkruntime.ArrayIsNull(array), ok
}
func checkRustArrayProfileWord(input string) int {
  word,width:=utf8.DecodeRuneInString(input)
  if width==0 || width!=len(input) || (word==utf8.RuneError && width==1) { return -1 }
  return int(word)
}
func checkRustArray[T any](field checkOptional[T], elementType string, elementKind int,boundProfile checkruntime.RangeBoundContext,tree ...string) (checkruntime.ArrayValue, bool) {
  if !field.set { return checkruntime.ArrayUnknown(), true }
  if field.null { return checkruntime.ArrayNull(), true }
  input,ok:=any(field.value).(checkruntime.ArrayValue)
  if !ok { return checkruntime.ArrayUnresolved(2), true }
  if input.Kind==checkruntime.ArrayValueUnknown || input.Kind==checkruntime.ArrayValueNull || input.Kind==checkruntime.ArrayValueError { return input, true }
  if input.Kind!=checkruntime.ArrayValueValue || input.Value.ElementType!=elementType || input.Value.ElementKind!=elementKind { return checkruntime.ArrayValue{}, false }
  depth:=0
  if len(tree)>=2 { depth=len(tree[1])-1 }
  if !checkRustArrayTree(input,depth,boundProfile,tree...) { return checkruntime.ArrayValue{}, false }
  input=checkRustArrayTypedMetadata(input,boundProfile,tree...)
  if len(boundProfile.Nodes)>0 {
    if len(tree)==7 { return checkruntime.ArrayFromCoercedRangeTypedProfileTree(input,tree[0],tree[1],tree[2],tree[3],checkRustArrayProfileWord(tree[4]),checkRustArrayProfileWord(tree[5]),checkRustArrayProfileWord(tree[6]),boundProfile), true }
    if len(tree)==8 { return checkruntime.ArrayFromCoercedMultirangeTypedProfileTree(input,tree[0],tree[1],tree[2],tree[3],tree[4],checkRustArrayProfileWord(tree[5]),checkRustArrayProfileWord(tree[6]),checkRustArrayProfileWord(tree[7]),boundProfile), true }
    return checkruntime.ArrayUnresolved(2), true
  }
  if len(tree)==9 { count,err:=strconv.Atoi(tree[8]);if err!=nil { return checkruntime.ArrayUnresolved(2), true };return checkruntime.ArrayFromCoercedRangeDefinedProfileTree(input,tree[0],tree[1],tree[2],tree[3],checkRustArrayProfileWord(tree[4]),checkRustArrayProfileWord(tree[5]),checkRustArrayProfileWord(tree[6]),tree[7],count), true }
  if len(tree)==10 { count,err:=strconv.Atoi(tree[9]);if err!=nil { return checkruntime.ArrayUnresolved(2), true };return checkruntime.ArrayFromCoercedMultirangeDefinedProfileTree(input,tree[0],tree[1],tree[2],tree[3],tree[4],checkRustArrayProfileWord(tree[5]),checkRustArrayProfileWord(tree[6]),checkRustArrayProfileWord(tree[7]),tree[8],count), true }
  if len(tree)==7 && checkRustArrayProfileWord(tree[4])>=0 && checkRustArrayProfileWord(tree[5])>=0 && checkRustArrayProfileWord(tree[6])>=0 { return checkruntime.ArrayFromCoercedRangeProfileTree(input,tree[0],tree[1],tree[2],tree[3],checkRustArrayProfileWord(tree[4]),checkRustArrayProfileWord(tree[5]),checkRustArrayProfileWord(tree[6])), true }
  if len(tree)==8 && checkRustArrayProfileWord(tree[5])>=0 && checkRustArrayProfileWord(tree[6])>=0 && checkRustArrayProfileWord(tree[7])>=0 { return checkruntime.ArrayFromCoercedMultirangeProfileTree(input,tree[0],tree[1],tree[2],tree[3],tree[4],checkRustArrayProfileWord(tree[5]),checkRustArrayProfileWord(tree[6]),checkRustArrayProfileWord(tree[7])), true }
  if len(tree)>=2 { return checkruntime.ArrayFromCoercedTree(input,tree[0],tree[1]), true }
  return checkruntime.ArrayFromCoercedValue(input,elementType,elementKind), true
}
func checkRustArrayTypedMetadata(input checkruntime.ArrayValue,boundProfile checkruntime.RangeBoundContext,tree ...string) checkruntime.ArrayValue {
  if input.Kind!=checkruntime.ArrayValueValue || len(tree)<5 { return input }
  payload:=input.Value
  elements:=make([]checkruntime.ArrayElement,len(payload.Elements));copy(elements,payload.Elements)
  labels:="";count:=-1
  if len(tree)==9 { labels=tree[7];count,_=strconv.Atoi(tree[8]) }
  if len(tree)==10 { labels=tree[8];count,_=strconv.Atoi(tree[9]) }
  for i,element:=range elements {
    if element.Kind==checkruntime.ArrayElementArray { nested:=checkRustArrayTypedMetadata(checkruntime.ArrayValue{Kind:checkruntime.ArrayValueValue,Value:element.Array},boundProfile,tree...);element.Array=nested.Value }
    if element.Kind==checkruntime.ArrayElementRange { span:=checkRustRangeBoundMetadata(element.Range,boundProfile);span.BoundProfile=boundProfile;span.Support=checkruntime.RangeBuiltinSupport(span.TypeName,span.ElementType,span.ElementKind);span.EnumLabels=labels;span.EnumCount=count;element.Range=span }
    if element.Kind==checkruntime.ArrayElementMultirange {
      multi:=element.Multirange;ranges:=make([]checkruntime.RangeValue,len(multi.Ranges));copy(ranges,multi.Ranges)
      for j,rangeValue:=range ranges { if rangeValue.Kind==checkruntime.RangeValueValue { span:=checkRustRangeBoundMetadata(rangeValue.Value,boundProfile);span.BoundProfile=boundProfile;span.Support=checkruntime.RangeBuiltinSupport(span.TypeName,span.ElementType,span.ElementKind);span.EnumLabels=labels;span.EnumCount=count;rangeValue.Value=span;ranges[j]=rangeValue } }
      multi.Ranges=ranges;multi.Support=checkruntime.RangeBuiltinSupport(multi.RangeType,multi.ElementType,multi.ElementKind);element.Multirange=multi
    }
    elements[i]=element
  }
  payload.Elements=elements
  return checkruntime.ArrayValue{Kind:checkruntime.ArrayValueValue,Value:payload}
}
func checkRustCompositeArrayNullness(input checkOptional[checkruntime.ArrayValue],plan checkruntime.CompositeTypePlan,elementType string) (checkruntime.BoolValue, bool) {
  array, ok := checkRustCompositeArray(input,plan,elementType)
  return checkruntime.ArrayIsNull(array), ok
}
func checkRustCompositeArray(input checkOptional[checkruntime.ArrayValue],plan checkruntime.CompositeTypePlan,elementType string) (checkruntime.ArrayValue, bool) {
  if !input.set{return checkruntime.ArrayUnknown(), true};if input.null{return checkruntime.ArrayNull(), true}
  value:=input.value;if value.Kind!=checkruntime.ArrayValueValue{return value, true}
  if plan.Kind!=checkruntime.CompositeTypePlanValue||len(plan.Value.Nodes)==0{return checkruntime.ArrayUnresolved(2), true}
  p:=value.Value
  if len(p.Dimensions)>6||len(p.Elements)>2147483647{return checkruntime.ArrayValue{}, false}
  for _,dimension:=range p.Dimensions{if dimension.Lower < -2147483648||dimension.Lower > 2147483647||dimension.Length < -2147483648||dimension.Length > 2147483647{return checkruntime.ArrayValue{}, false}}
  elements:=make([]checkruntime.ArrayElement,len(p.Elements))
  for i,cell:=range p.Elements{checked,ok:=checkRustCompositeCell(cell,plan,0);if !ok{return checkruntime.ArrayValue{}, false};elements[i]=checked}
  p.Elements=elements;value.Value=p
  if !checkruntime.ArrayDimensionsValid(p.Dimensions,len(p.Elements)){return checkruntime.ArrayValue{}, false}
  for _,cell:=range p.Elements{if cell.Kind==checkruntime.ArrayElementNull&&p.NullBitmap.Kind==checkruntime.BoolValueValue&&!p.NullBitmap.Value{return checkruntime.ArrayValue{}, false}}
  return checkruntime.ArrayFromCoercedCompositePlan(value,elementType,plan), true
}
func checkRustComposite(input checkOptional[checkruntime.CompositeValue],plan checkruntime.CompositeTypePlan) (checkruntime.CompositeValue, bool) {
  if !input.set{return checkruntime.CompositeUnknown(), true};if input.null{return checkruntime.CompositeNull(), true}
  value:=input.value;if value.Kind!=checkruntime.CompositeValueValue{return value, true}
  cell,ok:=checkRustCompositeCell(checkruntime.ArrayElement{Kind:checkruntime.ArrayElementComposite,Composite:value.Value},plan,0)
  if !ok{return checkruntime.CompositeValue{}, false}
  return checkruntime.CompositeFromCoercedPlan(checkruntime.ArrayElementToComposite(cell),plan), true
}
func checkRustCompositeCell(input checkruntime.ArrayElement,plan checkruntime.CompositeTypePlan,index int)(checkruntime.ArrayElement,bool){
  if input.Kind==checkruntime.ArrayElementUnknown||input.Kind==checkruntime.ArrayElementNull||input.Kind==checkruntime.ArrayElementError{return input,true}
  if plan.Kind!=checkruntime.CompositeTypePlanValue||index<0||index>=len(plan.Value.Nodes){return input,false}
  node:=plan.Value.Nodes[index]
  if node.Kind==42||node.Kind==43{return checkRustProfiledBound(input,node.BoundProfile,0)}
  if node.Kind!=41&&node.Kind!=44{return input,checkRustArrayElement(input,node.Kind,0,checkruntime.RangeBoundContext{})}
  if node.Kind==44{
    if input.Kind!=checkruntime.ArrayElementComposite{return input,false};p:=input.Composite
    if p.TypeName!=node.TypeName||len(p.Fields)!=len(node.Fields){return input,false}
    fields:=make([]checkruntime.ArrayElement,len(p.Fields));for i,field:=range p.Fields{value,ok:=checkRustCompositeCell(field,plan,node.Fields[i]);if !ok{return input,false};fields[i]=value};p.Fields=fields;input.Composite=p;return input,true
  }
  if input.Kind!=checkruntime.ArrayElementArray||node.Child<0||node.Child>=len(plan.Value.Nodes){return input,false}
  child:=plan.Value.Nodes[node.Child];p:=input.Array
  if p.ElementType!=node.ElementType||p.ElementKind!=child.Kind||len(p.Dimensions)>6||len(p.Elements)>2147483647{return input,false}
  for _,d:=range p.Dimensions{if d.Lower < -2147483648||d.Lower>2147483647||d.Length < -2147483648||d.Length>2147483647{return input,false}}
  if p.NullBitmap.Kind!=checkruntime.BoolValueUnknown&&p.NullBitmap.Kind!=checkruntime.BoolValueNull&&p.NullBitmap.Kind!=checkruntime.BoolValueError&&p.NullBitmap.Kind!=checkruntime.BoolValueValue{return input,false}
  elements:=make([]checkruntime.ArrayElement,len(p.Elements));for i,cell:=range p.Elements{value,ok:=checkRustCompositeCell(cell,plan,node.Child);if !ok{return input,false};elements[i]=value};p.Elements=elements
  if !checkruntime.ArrayDimensionsValid(p.Dimensions,len(p.Elements)){return input,false}
  for _,cell:=range p.Elements{if cell.Kind==checkruntime.ArrayElementNull&&p.NullBitmap.Kind==checkruntime.BoolValueValue&&!p.NullBitmap.Value{return input,false}}
  input.Array=p;return input,true
}

func checkRustProfiledBound(input checkruntime.ArrayElement,profile checkruntime.RangeBoundContext,index int)(checkruntime.ArrayElement,bool) {
  if input.Kind==checkruntime.ArrayElementUnknown || input.Kind==checkruntime.ArrayElementNull || input.Kind==checkruntime.ArrayElementError { return input,true }
  if index<0 || index>=len(profile.Nodes) {return input,false}
  node:=profile.Nodes[index]
  if node.Kind==6 && input.Kind==checkruntime.ArrayElementEnum {input.Enum.LabelOid=0}
  if node.Kind==44 {
    if input.Kind!=checkruntime.ArrayElementComposite || input.Composite.TypeName!=node.TypeName || len(input.Composite.Fields)!=len(node.Fields) {return input,false}
    p:=input.Composite;fields:=make([]checkruntime.ArrayElement,len(p.Fields))
    for i,cell:=range p.Fields {value,ok:=checkRustProfiledBound(cell,profile,node.Fields[i].Child);if !ok {return input,false};fields[i]=value}
    p.Fields=fields;input.Composite=p;return input,true
  }
  if node.Kind<41 || node.Kind>=45 {return input,checkRustArrayElement(input,node.Kind,0,checkruntime.RangeBoundContext{})}
  if node.Child<0 || node.Child>=len(profile.Nodes) {return input,false}
  child:=profile.Nodes[node.Child]
  if node.Kind==41 {
    if input.Kind!=checkruntime.ArrayElementArray {return input,false}
    p:=input.Array
    if p.ElementType!=node.ElementType || p.ElementKind!=child.Kind || len(p.Dimensions)>6 || len(p.Elements)>2147483647 {return input,false}
    for _,d:=range p.Dimensions {if d.Lower < -2147483648 || d.Lower>2147483647 || d.Length < -2147483648 || d.Length>2147483647 {return input,false}}
    elements:=make([]checkruntime.ArrayElement,len(p.Elements))
    for i,cell:=range p.Elements {value,ok:=checkRustProfiledBound(cell,profile,node.Child);if !ok {return input,false};elements[i]=value}
    p.Elements=elements
    if !checkruntime.ArrayDimensionsValid(p.Dimensions,len(p.Elements)) {return input,false}
    for _,cell:=range p.Elements{if cell.Kind==checkruntime.ArrayElementNull&&p.NullBitmap.Kind==checkruntime.BoolValueValue&&!p.NullBitmap.Value{return input,false}}
    input.Array=p;return input,true
  }
  if node.Kind==42 {
    if input.Kind!=checkruntime.ArrayElementRange {return input,false}
    p:=input.Range
    if p.TypeName!=node.TypeName || p.ElementType!=node.ElementType || p.ElementKind!=child.Kind || len(p.Bounds)>2 {return input,false}
    bounds:=make([]checkruntime.ArrayElement,len(p.Bounds))
    for i,bound:=range p.Bounds {value,ok:=checkRustProfiledBound(bound,profile,node.Child);if !ok {return input,false};bounds[i]=value}
    p.Bounds=bounds;p.Support=checkruntime.MakeRangeSupport(child.Comparison,node.Canonical);p.BoundProfile=checkruntime.RangeBoundContextBranch(&profile,node.Child);p.EnumLabels=child.EnumLabels;p.EnumCount=child.EnumCount
    input.Range=p;return input,true
  }
  if node.Kind==43 {
    if input.Kind!=checkruntime.ArrayElementMultirange || child.Kind!=42 || child.Child<0 || child.Child>=len(profile.Nodes) {return input,false}
    leaf:=profile.Nodes[child.Child];p:=input.Multirange
    if p.TypeName!=node.TypeName || p.RangeType!=node.ElementType || p.ElementType!=child.ElementType || p.ElementKind!=leaf.Kind || len(p.Ranges)>2147483647 {return input,false}
    ranges:=make([]checkruntime.RangeValue,len(p.Ranges))
    for i,span:=range p.Ranges {
      if span.Kind==checkruntime.RangeValueUnknown || span.Kind==checkruntime.RangeValueNull || span.Kind==checkruntime.RangeValueError {ranges[i]=span;continue}
      if span.Kind!=checkruntime.RangeValueValue {return input,false}
      value,ok:=checkRustProfiledBound(checkruntime.ArrayElement{Kind:checkruntime.ArrayElementRange,Range:span.Value},profile,node.Child);if !ok {return input,false}
      span.Value=value.Range;ranges[i]=span
    }
    p.Ranges=ranges;p.Support=checkruntime.MakeRangeSupport(leaf.Comparison,child.Canonical);input.Multirange=p;return input,true
  }
  return input,false
}
func checkRustRangeBoundMetadata(p checkruntime.RangePayload,profile checkruntime.RangeBoundContext) checkruntime.RangePayload {
  if len(profile.Nodes)==0 {return p}
  bounds:=make([]checkruntime.ArrayElement,len(p.Bounds))
  for i,bound:=range p.Bounds {value,_:=checkRustProfiledBound(bound,profile,0);bounds[i]=value}
  p.Bounds=bounds;return p
}
func checkRustArrayTree(input checkruntime.ArrayValue,depth int,boundProfile checkruntime.RangeBoundContext,tree ...string) bool {
  if input.Kind!=checkruntime.ArrayValueValue { return false }
  if len(input.Value.Dimensions)>6 || len(input.Value.Elements)>2147483647 { return false }
  for _,dimension:=range input.Value.Dimensions { if dimension.Lower < -2147483648 || dimension.Lower > 2147483647 || dimension.Length < -2147483648 || dimension.Length > 2147483647 { return false } }
  for _,cell:=range input.Value.Elements { if !checkRustArrayElement(cell,input.Value.ElementKind,depth,boundProfile,tree...) { return false } }
  for _,cell:=range input.Value.Elements{if cell.Kind==checkruntime.ArrayElementNull&&input.Value.NullBitmap.Kind==checkruntime.BoolValueValue&&!input.Value.NullBitmap.Value{return false}}
  return checkruntime.ArrayDimensionsValid(input.Value.Dimensions,len(input.Value.Elements))
}
func checkRustArrayElement(input checkruntime.ArrayElement,family int,depth int,boundProfile checkruntime.RangeBoundContext,tree ...string) bool {
  if input.Kind==checkruntime.ArrayElementAclitem {p:=input.Aclitem;if p.Grantee<0 || p.Grantee>4294967295 || p.Grantor<0 || p.Grantor>4294967295 || p.Privileges<0 || p.Privileges>4294967295 || p.GrantOptions<0 || p.GrantOptions>4294967295 {return false}}

  if input.Kind==checkruntime.ArrayElementTsquery {
    for _,node:=range input.Tsquery.Nodes {if !utf8.ValidString(node.Text) || strings.IndexByte(node.Text,0)>=0 {return false}}
  }
  if input.Kind==checkruntime.ArrayElementTsvector {
    if len(input.Tsvector.Lexemes)>2147483647 {return false}
    for _,lexeme:=range input.Tsvector.Lexemes {
      if !utf8.ValidString(lexeme.Text) || strings.IndexByte(lexeme.Text,0)>=0 || len(lexeme.Positions)>2147483647 {return false}
    }
  }
  if input.Kind < checkruntime.ArrayElementUnknown || input.Kind > checkruntime.ArrayElementTsquery { return false }
  if input.Kind==checkruntime.ArrayElementUnknown || input.Kind==checkruntime.ArrayElementNull || input.Kind==checkruntime.ArrayElementError { return true }
  if input.Kind==checkruntime.ArrayElementArray {
    if depth<1 || family!=41 { return false }
    return checkRustArrayTree(checkruntime.ArrayValue{Kind:checkruntime.ArrayValueValue,Value:input.Array},depth-1,boundProfile,tree...)
  }
  if input.Kind==checkruntime.ArrayElementMultirange {
    if family!=43 || (len(tree)!=6 && len(tree)!=8 && len(tree)!=10) || checkRustArrayProfileWord(tree[5])<0 { return false }
    p:=input.Multirange
    if p.TypeName!=tree[2] || p.RangeType!=tree[3] || p.ElementType!=tree[4] || p.ElementKind!=checkRustArrayProfileWord(tree[5]) || len(p.Ranges)>2147483647 { return false }
    for _,span:=range p.Ranges {
      if span.Kind==checkruntime.RangeValueUnknown || span.Kind==checkruntime.RangeValueNull || span.Kind==checkruntime.RangeValueError { continue }
      if span.Kind!=checkruntime.RangeValueValue || !checkRustArrayElement(checkruntime.ArrayElement{Kind:checkruntime.ArrayElementRange,Range:span.Value},42,0,boundProfile,tree[0],tree[1],tree[3],tree[4],tree[5]) { return false }
    }
    return true
  }
  if input.Kind==checkruntime.ArrayElementRange {
    if family!=42 || (len(tree)!=5 && len(tree)!=7 && len(tree)!=9) || checkRustArrayProfileWord(tree[4])<0 { return false }
    p:=input.Range
    if p.TypeName!=tree[2] || p.ElementType!=tree[3] || p.ElementKind!=checkRustArrayProfileWord(tree[4]) || len(p.Bounds)>2 { return false }
    boundDepth:=0;for _,node:=range boundProfile.Nodes {if node.Kind==41 {boundDepth++}}
    for _,bound:=range p.Bounds { if len(boundProfile.Nodes)>0 {if _,ok:=checkRustProfiledBound(bound,boundProfile,0);!ok {return false}} else if !checkRustArrayElement(bound,p.ElementKind,boundDepth,checkruntime.RangeBoundContext{}) {return false} }
    return true
  }
  if input.Kind==checkruntime.ArrayElementInt2 {
  if input.Int2 < -2147483648 || input.Int2 > 2147483647 { return false }
  }
  if input.Kind==checkruntime.ArrayElementInt4 {
  if input.Int4 < -2147483648 || input.Int4 > 2147483647 { return false }
  }
  if input.Kind==checkruntime.ArrayElementEnum {
  if input.Enum.Ordinal < -2147483648 || input.Enum.Ordinal > 2147483647 { return false }
  }
  if input.Kind==checkruntime.ArrayElementDate {
  if input.Date < -2147483648 || input.Date > 2147483647 { return false }
  }
  if input.Kind==checkruntime.ArrayElementText {
  if !utf8.ValidString(input.Text) || strings.IndexByte(input.Text,0)>=0 { return false }
  }
  if input.Kind==checkruntime.ArrayElementNumeric {
  if input.Numeric.Sign < -2147483648 || input.Numeric.Sign > 2147483647 { return false }
  if input.Numeric.Weight < -2147483648 || input.Numeric.Weight > 2147483647 { return false }
  if input.Numeric.Dscale < -2147483648 || input.Numeric.Dscale > 2147483647 { return false }
  if len(input.Numeric.Digits)>2147483647 { return false }
  for _,digit:=range input.Numeric.Digits {
    if digit < 0 || digit > 2147483647 { return false }
  }
  if !checkruntime.NumericVarValid(&input.Numeric) { return false }
  }
  if input.Kind==checkruntime.ArrayElementJson {
  if !utf8.ValidString(input.Json.Source) || strings.IndexByte(input.Json.Source,0)>=0 { return false }
  if input.Json.Kind < -2147483648 || input.Json.Kind > 2147483647 { return false }
  if input.Json.Depth < 0 || input.Json.Depth > 2147483647 { return false }
  }
  if input.Kind==checkruntime.ArrayElementJsonb {
  if len(input.Jsonb.Characters)>2147483647 { return false }
  for _,element1:=range input.Jsonb.Characters {
    if !utf8.ValidRune(element1) || element1==0 { return false }
  }
  if len(input.Jsonb.Nodes)>2147483647 { return false }
  for _,element2:=range input.Jsonb.Nodes {
    if element2.Kind < -2147483648 || element2.Kind > 2147483647 { return false }
    if element2.Child < 0 || element2.Child > 2147483647 { return false }
    if element2.Next < 0 || element2.Next > 2147483647 { return false }
    if element2.KeyStart < 0 || element2.KeyStart > 2147483647 { return false }
    if element2.KeyEnd < 0 || element2.KeyEnd > 2147483647 { return false }
    if element2.TextStart < 0 || element2.TextStart > 2147483647 { return false }
    if element2.TextEnd < 0 || element2.TextEnd > 2147483647 { return false }
  }
  if input.Jsonb.Root < 0 || input.Jsonb.Root > 2147483647 { return false }
  }
  if input.Kind==checkruntime.ArrayElementNetwork {
  if input.Network.Family < 0 || input.Network.Family > 2147483647 { return false }
  if input.Network.Prefix < -2147483648 || input.Network.Prefix > 2147483647 { return false }
  if input.Network.Word0 < -2147483648 || input.Network.Word0 > 2147483647 { return false }
  if input.Network.Word1 < -2147483648 || input.Network.Word1 > 2147483647 { return false }
  if input.Network.Word2 < -2147483648 || input.Network.Word2 > 2147483647 { return false }
  if input.Network.Word3 < -2147483648 || input.Network.Word3 > 2147483647 { return false }
  if input.Network.Word4 < -2147483648 || input.Network.Word4 > 2147483647 { return false }
  if input.Network.Word5 < -2147483648 || input.Network.Word5 > 2147483647 { return false }
  if input.Network.Word6 < -2147483648 || input.Network.Word6 > 2147483647 { return false }
  if input.Network.Word7 < -2147483648 || input.Network.Word7 > 2147483647 { return false }
  }
  if input.Kind==checkruntime.ArrayElementBit {
  if input.Bit.Length < -2147483648 || input.Bit.Length > 2147483647 { return false }
  if !checkruntime.BitPayloadValid(&input.Bit) { return false }
  }
  if input.Kind==checkruntime.ArrayElementMacaddr {
  if input.Macaddr.Word0 < -2147483648 || input.Macaddr.Word0 > 2147483647 { return false }
  if input.Macaddr.Word1 < -2147483648 || input.Macaddr.Word1 > 2147483647 { return false }
  if input.Macaddr.Word2 < -2147483648 || input.Macaddr.Word2 > 2147483647 { return false }
  if input.Macaddr.Word3 < -2147483648 || input.Macaddr.Word3 > 2147483647 { return false }
  }
  if input.Kind==checkruntime.ArrayElementMacaddr8 {
  if input.Macaddr8.Word0 < -2147483648 || input.Macaddr8.Word0 > 2147483647 { return false }
  if input.Macaddr8.Word1 < -2147483648 || input.Macaddr8.Word1 > 2147483647 { return false }
  if input.Macaddr8.Word2 < -2147483648 || input.Macaddr8.Word2 > 2147483647 { return false }
  if input.Macaddr8.Word3 < -2147483648 || input.Macaddr8.Word3 > 2147483647 { return false }
  }
  if input.Kind==checkruntime.ArrayElementUuid {
  if input.Uuid.Word0 < -2147483648 || input.Uuid.Word0 > 2147483647 { return false }
  if input.Uuid.Word1 < -2147483648 || input.Uuid.Word1 > 2147483647 { return false }
  if input.Uuid.Word2 < -2147483648 || input.Uuid.Word2 > 2147483647 { return false }
  if input.Uuid.Word3 < -2147483648 || input.Uuid.Word3 > 2147483647 { return false }
  if input.Uuid.Word4 < -2147483648 || input.Uuid.Word4 > 2147483647 { return false }
  if input.Uuid.Word5 < -2147483648 || input.Uuid.Word5 > 2147483647 { return false }
  if input.Uuid.Word6 < -2147483648 || input.Uuid.Word6 > 2147483647 { return false }
  if input.Uuid.Word7 < -2147483648 || input.Uuid.Word7 > 2147483647 { return false }
  }
  if input.Kind==checkruntime.ArrayElementFloat4 {
  if input.Float4 < -2147483648 || input.Float4 > 2147483647 { return false }
  }
  if input.Kind==checkruntime.ArrayElementTimetz {
  if input.Timetz.Zone < -2147483648 || input.Timetz.Zone > 2147483647 { return false }
  }
  if input.Kind==checkruntime.ArrayElementInterval {
  if input.Interval.Months < -2147483648 || input.Interval.Months > 2147483647 { return false }
  if input.Interval.Days < -2147483648 || input.Interval.Days > 2147483647 { return false }
  }
  if input.Kind==checkruntime.ArrayElementPath {
  if len(input.Path.Points)>2147483647 { return false }
  }
  if input.Kind==checkruntime.ArrayElementPolygon {
  if len(input.Polygon.Points)>2147483647 { return false }
  if input.Polygon.Bounds.Kind!=checkruntime.BoxValueUnknown && input.Polygon.Bounds.Kind!=checkruntime.BoxValueNonNull && input.Polygon.Bounds.Kind!=checkruntime.BoxValueValue { return false }
  }
  if input.Kind==checkruntime.ArrayElementInternalChar {
  if input.InternalChar < -2147483648 || input.InternalChar > 2147483647 { return false }
  }
  if input.Kind==checkruntime.ArrayElementSnapshot {
  if len(input.Snapshot.Xip)>2147483647 { return false }
  }
  if input.Kind==checkruntime.ArrayElementJsonpath {
  if len(input.Jsonpath.Characters)>2147483647 { return false }
  for _,element6:=range input.Jsonpath.Characters {
    if !utf8.ValidRune(element6) || element6==0 { return false }
  }
  if len(input.Jsonpath.Nodes)>2147483647 { return false }
  for _,element7:=range input.Jsonpath.Nodes {
    if element7.Kind < -2147483648 || element7.Kind > 2147483647 { return false }
    if element7.Next < 0 || element7.Next > 2147483647 { return false }
    if element7.Left < 0 || element7.Left > 2147483647 { return false }
    if element7.Right < 0 || element7.Right > 2147483647 { return false }
    if element7.TextStart < 0 || element7.TextStart > 2147483647 { return false }
    if element7.TextEnd < 0 || element7.TextEnd > 2147483647 { return false }
    if element7.First < -2147483648 || element7.First > 2147483647 { return false }
    if element7.Last < -2147483648 || element7.Last > 2147483647 { return false }
    if element7.Flags < -2147483648 || element7.Flags > 2147483647 { return false }
  }
  if input.Jsonpath.Root < 0 || input.Jsonpath.Root > 2147483647 { return false }
  }
  if input.Kind==checkruntime.ArrayElementJsonpathStoredText && (!utf8.ValidString(input.JsonpathStoredText) || strings.IndexByte(input.JsonpathStoredText,0)>=0 || len(input.JsonpathStoredText)==0) { return false }
  if input.Kind==checkruntime.ArrayElementByteaUnspecified && input.ByteaUnspecified<0 { return false }
  if input.Kind==checkruntime.ArrayElementXml && (!utf8.ValidString(input.Xml) || strings.IndexByte(input.Xml,0)>=0) { return false }
  if input.Kind==checkruntime.ArrayElementXmlRenderedText && (!utf8.ValidString(input.XmlRenderedText) || strings.IndexByte(input.XmlRenderedText,0)>=0) { return false }
  if input.Kind==checkruntime.ArrayElementXmlNonNull && checkruntime.MakeXmlKnowledge(input.XmlNonNull.Document,input.XmlNonNull.Content).Kind!=checkruntime.XmlValueNonNull { return false }
  actual:=checkruntime.ArrayElementFamily(input)
  return actual!=0 && actual==family
}
func checkRustXid[T any](field checkOptional[T]) checkruntime.XidValue {
  if !field.set { return checkruntime.XidUnknown() }
  if field.null { return checkruntime.XidNull() }
  if value, ok := any(field.value).(checkruntime.XidValue); ok {
    if value.Kind == checkruntime.XidValueValue { return checkruntime.MakeXidValue(value.Value) }
    if value.Kind == checkruntime.XidValueUnknown || value.Kind == checkruntime.XidValueNull || value.Kind == checkruntime.XidValueError { return value }
  }
  return checkruntime.XidUnresolved(2)
}
func checkRustCid[T any](field checkOptional[T]) checkruntime.CidValue {
  if !field.set { return checkruntime.CidUnknown() }
  if field.null { return checkruntime.CidNull() }
  if value, ok := any(field.value).(checkruntime.CidValue); ok {
    if value.Kind == checkruntime.CidValueValue { return checkruntime.MakeCidValue(value.Value) }
    if value.Kind == checkruntime.CidValueUnknown || value.Kind == checkruntime.CidValueNull || value.Kind == checkruntime.CidValueError { return value }
  }
  return checkruntime.CidUnresolved(2)
}
func checkRustPgLsn[T any](field checkOptional[T]) checkruntime.PgLsnValue {
  if !field.set { return checkruntime.PgLsnUnknown() }
  if field.null { return checkruntime.PgLsnNull() }
  if value, ok := any(field.value).(checkruntime.PgLsnValue); ok {
    if value.Kind == checkruntime.PgLsnValueValue { return checkruntime.MakePgLsnBits(value.Value) }
    if value.Kind == checkruntime.PgLsnValueUnknown || value.Kind == checkruntime.PgLsnValueNull || value.Kind == checkruntime.PgLsnValueError { return value }
  }
  return checkruntime.PgLsnUnresolved(2)
}
func checkRustInternalChar[T any](field checkOptional[T]) checkruntime.InternalCharValue {
  if !field.set { return checkruntime.InternalCharUnknown() }
  if field.null { return checkruntime.InternalCharNull() }
  if value, ok := any(field.value).(checkruntime.InternalCharValue); ok {
    if value.Kind == checkruntime.InternalCharValueValue { return checkruntime.MakeInternalCharValue(value.Value) }
    if value.Kind == checkruntime.InternalCharValueUnknown || value.Kind == checkruntime.InternalCharValueNull || value.Kind == checkruntime.InternalCharValueError { return value }
  }
  return checkruntime.InternalCharUnresolved(2)
}
func checkRustTid[T any](field checkOptional[T]) checkruntime.TidValue {
  if !field.set { return checkruntime.TidUnknown() }
  if field.null { return checkruntime.TidNull() }
  if value, ok := any(field.value).(checkruntime.TidValue); ok {
    if value.Kind == checkruntime.TidValueValue { return checkruntime.MakeTidValue(value.Value) }
    if value.Kind == checkruntime.TidValueUnknown || value.Kind == checkruntime.TidValueNull || value.Kind == checkruntime.TidValueError { return value }
  }
  return checkruntime.TidUnresolved(2)
}
func checkRustXml[T any](field checkOptional[T]) (checkruntime.XmlValue, bool) {
  if !field.set { return checkruntime.XmlUnknown(), true }
  if field.null { return checkruntime.XmlNull(), true }
  if value,ok:=any(field.value).(checkruntime.XmlValue);ok {
    if value.Kind==checkruntime.XmlValueValue {
      if !utf8.ValidString(value.Value) || strings.IndexByte(value.Value,0)>=0 { return checkruntime.XmlValue{}, false }
      return value, true
    }
    if value.Kind==checkruntime.XmlValueRenderedText {
      if !utf8.ValidString(value.RenderedText) || strings.IndexByte(value.RenderedText,0)>=0 { return checkruntime.XmlValue{}, false }
      return value, true
    }
    if value.Kind==checkruntime.XmlValueNonNull { return checkruntime.MakeXmlKnowledge(value.NonNull.Document,value.NonNull.Content), true }
    if value.Kind==checkruntime.XmlValueUnknown || value.Kind==checkruntime.XmlValueNull || value.Kind==checkruntime.XmlValueError {return value, true}
  }
  return checkruntime.XmlUnresolved(2), true
}
func checkRustJsonpath[T any](field checkOptional[T]) (checkruntime.JsonpathValue, bool) {
  if !field.set { return checkruntime.JsonpathUnknown(), true }
  if field.null { return checkruntime.JsonpathNull(), true }
  if value, ok := any(field.value).(checkruntime.JsonpathValue); ok {
    if value.Kind == checkruntime.JsonpathValueStoredText {
      if len(value.StoredText)==0 || !utf8.ValidString(value.StoredText) || strings.IndexByte(value.StoredText,0)>=0 { return checkruntime.JsonpathValue{}, false }
      return value, true
    }
    if value.Kind == checkruntime.JsonpathValueValue {
      payload := value.Value
      if payload.Root < 0 || payload.Root > 2147483647 || len(payload.Characters) > 2147483647 || len(payload.Nodes) > 2147483647 { return checkruntime.JsonpathValue{}, false }
      for _, character := range payload.Characters { if !utf8.ValidRune(character) { return checkruntime.JsonpathValue{}, false } }
      for _, node := range payload.Nodes {
        if node.Kind < -2147483648 || node.Kind > 2147483647 { return checkruntime.JsonpathValue{}, false }
        for _, index := range []int{node.Next,node.Left,node.Right,node.TextStart,node.TextEnd} {
          if index < 0 || index > 2147483647 { return checkruntime.JsonpathValue{}, false }
        }
      }
      return checkruntime.JsonpathFromCoercedValue(value), true
    }
    if value.Kind == checkruntime.JsonpathValueUnknown || value.Kind == checkruntime.JsonpathValueNull || value.Kind == checkruntime.JsonpathValueError { return value, true }
  }
  return checkruntime.JsonpathUnresolved(2), true
}
func checkRustJsonb[T any](field checkOptional[T]) (checkruntime.JsonbValue, bool) {
  if !field.set { return checkruntime.JsonbUnknown(), true }
  if field.null { return checkruntime.JsonbNull(), true }
  if value, ok := any(field.value).(checkruntime.JsonbValue); ok {
    if value.Kind == checkruntime.JsonbValueValue {
      payload := value.Value
      if payload.Root < 0 || payload.Root > 2147483647 || len(payload.Characters) > 2147483647 || len(payload.Nodes) > 2147483647 { return checkruntime.JsonbValue{}, false }
      for _, character := range payload.Characters { if !utf8.ValidRune(character) { return checkruntime.JsonbValue{}, false } }
      for _, node := range payload.Nodes {
        if node.Kind < -2147483648 || node.Kind > 2147483647 { return checkruntime.JsonbValue{}, false }
        for _, index := range []int{node.Child,node.Next,node.KeyStart,node.KeyEnd,node.TextStart,node.TextEnd} {
          if index < 0 || index > 2147483647 { return checkruntime.JsonbValue{}, false }
        }
      }
      return checkruntime.JsonbFromCoercedValue(value), true
    }
    if value.Kind == checkruntime.JsonbValueUnknown || value.Kind == checkruntime.JsonbValueNull || value.Kind == checkruntime.JsonbValueError { return value, true }
  }
  return checkruntime.JsonbUnresolved(2), true
}
func checkRustJson[T any](field checkOptional[T]) (checkruntime.JsonValue, bool) {
  if !field.set { return checkruntime.JsonUnknown(), true }
  if field.null { return checkruntime.JsonNull(), true }
  if value, ok := any(field.value).(checkruntime.JsonValue); ok {
    if value.Kind == checkruntime.JsonValueValue {
      if !utf8.ValidString(value.Value.Source) || strings.IndexByte(value.Value.Source,0) >= 0 { return checkruntime.JsonValue{}, false }
      return checkruntime.MakeJsonValue(value.Value.Source), true
    }
    if value.Kind == checkruntime.JsonValueUnknown || value.Kind == checkruntime.JsonValueNull || value.Kind == checkruntime.JsonValueError { return value, true }
  }
  return checkruntime.JsonUnresolved(2), true
}
func checkRustMultirange[T any](field checkOptional[T], typeName string, rangeType string, elementType string, elementKind int, enumLabels string, enumCount int, profiles ...checkruntime.RangeBoundContext) (checkruntime.MultirangeValue, bool) {
  boundProfile:=checkruntime.RangeBoundContext{};if len(profiles)>0 {boundProfile=profiles[0]}
  if !field.set { return checkruntime.MultirangeUnknown(), true }
  if field.null { return checkruntime.MultirangeNull(), true }
  value,ok:=any(field.value).(checkruntime.MultirangeValue)
  if !ok { return checkruntime.MultirangeUnresolved(2), true }
  if value.Kind==checkruntime.MultirangeValueUnknown || value.Kind==checkruntime.MultirangeValueNull || value.Kind==checkruntime.MultirangeValueError { return value, true }
  if value.Kind!=checkruntime.MultirangeValueValue { return checkruntime.MultirangeValue{}, false }
  p:=value.Value
  if p.TypeName!=typeName || p.RangeType!=rangeType || p.ElementType!=elementType || p.ElementKind!=elementKind { return checkruntime.MultirangeValue{}, false }
  ranges:=make([]checkruntime.RangeValue,len(p.Ranges))
  for i,span:=range p.Ranges {
    if span.Kind==checkruntime.RangeValueValue && (span.Value.TypeName!=rangeType || span.Value.ElementType!=elementType || span.Value.ElementKind!=elementKind) { return checkruntime.MultirangeValue{}, false }
    checked,valid:=checkRustRange(checkOptional[checkruntime.RangeValue]{set:true,value:span},enumLabels,enumCount,boundProfile)
    if !valid { return checkruntime.MultirangeValue{}, false }
    if checked.Kind==checkruntime.RangeValueUnknown { return checkruntime.MultirangeUnknown(), true }
    if checked.Kind==checkruntime.RangeValueError { return checkruntime.MultirangeValue{Kind:checkruntime.MultirangeValueError,Error:checked.Error}, true }
    if checked.Kind!=checkruntime.RangeValueValue || checked.Value.Empty { return checkruntime.MultirangeValue{}, false }
    ranges[i]=checked
  }
  p.Ranges=ranges
  p.Support=checkruntime.RangeBuiltinSupport(rangeType,elementType,elementKind)
  return checkruntime.MakeCoercedMultirangeValue(p), true
}
func checkRustRange[T any](field checkOptional[T], enumLabels string, enumCount int, profiles ...checkruntime.RangeBoundContext) (checkruntime.RangeValue, bool) {
  boundProfile:=checkruntime.RangeBoundContext{};if len(profiles)>0 {boundProfile=profiles[0]}
  if !field.set { return checkruntime.RangeUnknown(), true }
  if field.null { return checkruntime.RangeNull(), true }
  value,ok:=any(field.value).(checkruntime.RangeValue)
  if !ok { return checkruntime.RangeUnresolved(2), true }
  if value.Kind==checkruntime.RangeValueUnknown || value.Kind==checkruntime.RangeValueNull || value.Kind==checkruntime.RangeValueError { return value, true }
  if value.Kind!=checkruntime.RangeValueValue { return checkruntime.RangeValue{}, false }
  p:=value.Value
  if !utf8.ValidString(p.TypeName) || strings.IndexByte(p.TypeName,0)>=0 || !utf8.ValidString(p.ElementType) || strings.IndexByte(p.ElementType,0)>=0 || p.ElementKind < 1 || p.ElementKind > 2147483647 || len(p.Bounds)>2 { return checkruntime.RangeValue{}, false }
  boundDepth:=0;for _,node:=range boundProfile.Nodes {if node.Kind==41 {boundDepth++}}
    for _,bound:=range p.Bounds { if len(boundProfile.Nodes)>0 {if _,ok:=checkRustProfiledBound(bound,boundProfile,0);!ok {return checkruntime.RangeValue{}, false}} else if !checkRustArrayElement(bound,p.ElementKind,boundDepth,checkruntime.RangeBoundContext{}) {return checkruntime.RangeValue{}, false} };p=checkRustRangeBoundMetadata(p,boundProfile)
  p.Support=checkruntime.RangeBuiltinSupport(p.TypeName,p.ElementType,p.ElementKind)
  p.BoundProfile=boundProfile
  p.EnumLabels=enumLabels
  p.EnumCount=enumCount
  return checkruntime.MakeCoercedRangeValue(p), true
}
func checkRustSnapshot[T any](field checkOptional[T]) (checkruntime.SnapshotValue, bool) {
  if !field.set { return checkruntime.SnapshotUnknown(), true }
  if field.null { return checkruntime.SnapshotNull(), true }
  if value, ok := any(field.value).(checkruntime.SnapshotValue); ok {
    if value.Kind == checkruntime.SnapshotValueValue {
      if len(value.Value.Xip) > 134217724 { return checkruntime.SnapshotValue{}, false }
      return checkruntime.MakeSnapshotValue(value.Value), true
    }
    if value.Kind == checkruntime.SnapshotValueUnknown || value.Kind == checkruntime.SnapshotValueNull || value.Kind == checkruntime.SnapshotValueError { return value, true }
  }
  return checkruntime.SnapshotUnresolved(2), true
}
func checkRustXid8[T any](field checkOptional[T]) checkruntime.Xid8Value {
  if !field.set { return checkruntime.Xid8Unknown() }
  if field.null { return checkruntime.Xid8Null() }
  if value, ok := any(field.value).(checkruntime.Xid8Value); ok {
    if value.Kind == checkruntime.Xid8ValueValue { return checkruntime.MakeXid8Bits(value.Value) }
    if value.Kind == checkruntime.Xid8ValueUnknown || value.Kind == checkruntime.Xid8ValueNull || value.Kind == checkruntime.Xid8ValueError { return value }
  }
  return checkruntime.Xid8Unresolved(2)
}
func checkRustOid[T any](field checkOptional[T]) checkruntime.OidValue {
  if !field.set { return checkruntime.OidUnknown() }
  if field.null { return checkruntime.OidNull() }
  if value, ok := any(field.value).(checkruntime.OidValue); ok {
    if value.Kind == checkruntime.OidValueValue { return checkruntime.MakeOidValue(value.Value) }
    if value.Kind == checkruntime.OidValueUnknown || value.Kind == checkruntime.OidValueNull || value.Kind == checkruntime.OidValueError { return value }
  }
  return checkruntime.OidUnresolved(2)
}
func checkRustTsvector[T any](field checkOptional[T]) (checkruntime.TsvectorValue, bool) {
  if !field.set { return checkruntime.TsvectorUnknown(), true }
  if field.null { return checkruntime.TsvectorNull(), true }
  if value, ok := any(field.value).(checkruntime.TsvectorValue); ok {
    if value.Kind == checkruntime.TsvectorValueValue {
      for _, lexeme := range value.Value.Lexemes {if !utf8.ValidString(lexeme.Text) || strings.IndexByte(lexeme.Text,0)>=0 {return checkruntime.TsvectorValue{}, false}}
      return checkruntime.MakeTsvectorValue(value.Value), true
    }
    if value.Kind == checkruntime.TsvectorValueUnknown || value.Kind == checkruntime.TsvectorValueNull || value.Kind == checkruntime.TsvectorValueError { return value, true }
  }
  return checkruntime.TsvectorUnresolved(2), true
}
func checkRustTsquery[T any](field checkOptional[T]) (checkruntime.TsqueryValue, bool) {
  if !field.set { return checkruntime.TsqueryUnknown(), true }
  if field.null { return checkruntime.TsqueryNull(), true }
  if value, ok := any(field.value).(checkruntime.TsqueryValue); ok {
    if value.Kind == checkruntime.TsqueryValueValue {
      for _, node := range value.Value.Nodes {if !utf8.ValidString(node.Text) || strings.IndexByte(node.Text,0)>=0 {return checkruntime.TsqueryValue{}, false}}
      return checkruntime.MakeTsqueryValue(value.Value), true
    }
    if value.Kind == checkruntime.TsqueryValueUnknown || value.Kind == checkruntime.TsqueryValueNull || value.Kind == checkruntime.TsqueryValueError { return value, true }
  }
  return checkruntime.TsqueryUnresolved(2), true
}
func checkRustAclitem[T any](field checkOptional[T]) checkruntime.AclitemValue {
  if !field.set { return checkruntime.AclitemUnknown() }
  if field.null { return checkruntime.AclitemNull() }
  if value, ok := any(field.value).(checkruntime.AclitemValue); ok {
    if value.Kind == checkruntime.AclitemValueValue { return checkruntime.MakeAclitemValue(value.Value.Grantee,value.Value.Grantor,value.Value.Privileges,value.Value.GrantOptions) }
    if value.Kind == checkruntime.AclitemValueUnknown || value.Kind == checkruntime.AclitemValueNull || value.Kind == checkruntime.AclitemValueError { return value }
  }
  return checkruntime.AclitemUnresolved(2)
}
func checkRustMoney[T any](field checkOptional[T]) checkruntime.MoneyValue {
  if !field.set { return checkruntime.MoneyUnknown() }
  if field.null { return checkruntime.MoneyNull() }
  if value, ok := any(field.value).(checkruntime.MoneyValue); ok { return value }
  return checkruntime.MoneyUnresolved(2)
}
func checkRustPolygon[T any](field checkOptional[T]) checkruntime.PolygonValue {
  if !field.set { return checkruntime.PolygonUnknown() }
  if field.null { return checkruntime.PolygonNull() }
  if value, ok := any(field.value).(checkruntime.PolygonValue); ok {
    if value.Kind == checkruntime.PolygonValueValue { return checkruntime.MakePolygonValue(value.Value) }
    if value.Kind == checkruntime.PolygonValueUnknown || value.Kind == checkruntime.PolygonValueNull || value.Kind == checkruntime.PolygonValueError { return value }
  }
  return checkruntime.PolygonUnresolved(2)
}
func checkRustPath[T any](field checkOptional[T]) checkruntime.PathValue {
  if !field.set { return checkruntime.PathUnknown() }
  if field.null { return checkruntime.PathNull() }
  if value, ok := any(field.value).(checkruntime.PathValue); ok {
    if value.Kind == checkruntime.PathValueValue { return checkruntime.MakePathValue(value.Value) }
    if value.Kind == checkruntime.PathValueUnknown || value.Kind == checkruntime.PathValueNull || value.Kind == checkruntime.PathValueError { return value }
  }
  return checkruntime.PathUnresolved(2)
}
func checkRustCircle[T any](field checkOptional[T]) checkruntime.CircleValue {
  if !field.set { return checkruntime.CircleUnknown() }
  if field.null { return checkruntime.CircleNull() }
  if value, ok := any(field.value).(checkruntime.CircleValue); ok { return value }
  return checkruntime.CircleUnresolved(2)
}
func checkRustBox[T any](field checkOptional[T]) checkruntime.BoxValue {
  if !field.set { return checkruntime.BoxUnknown() }
  if field.null { return checkruntime.BoxNull() }
  if value, ok := any(field.value).(checkruntime.BoxValue); ok {
    return value
  }
  return checkruntime.BoxUnresolved(2)
}
func checkRustLseg[T any](field checkOptional[T]) checkruntime.LsegValue {
  if !field.set { return checkruntime.LsegUnknown() }
  if field.null { return checkruntime.LsegNull() }
  if value, ok := any(field.value).(checkruntime.LsegValue); ok { return value }
  return checkruntime.LsegUnresolved(2)
}
func checkRustLine[T any](field checkOptional[T]) checkruntime.LineValue {
  if !field.set { return checkruntime.LineUnknown() }
  if field.null { return checkruntime.LineNull() }
  if value, ok := any(field.value).(checkruntime.LineValue); ok {
    if value.Kind == checkruntime.LineValueValue {
      valid := checkruntime.MakeLineBits(value.Value.A, value.Value.B, value.Value.C)
      if valid.Kind != checkruntime.LineValueValue { return valid }
    }
    return value
  }
  return checkruntime.LineUnresolved(2)
}
func checkRustPoint[T any](field checkOptional[T]) checkruntime.PointValue {
  if !field.set { return checkruntime.PointUnknown() }
  if field.null { return checkruntime.PointNull() }
  if value, ok := any(field.value).(checkruntime.PointValue); ok {
    return value
  }
  return checkruntime.PointUnresolved(2)
}
func checkRustTime[T any](field checkOptional[T]) checkruntime.TimeValue {
  if !field.set { return checkruntime.TimeUnknown() }
  if field.null { return checkruntime.TimeNull() }
  if value, ok := any(field.value).(checkruntime.TimeValue); ok {
    if value.Kind == checkruntime.TimeValueValue { return checkruntime.MakeTimeValue(value.Value) }
    return value
  }
  return checkruntime.TimeUnresolved(2)
}
func checkRustTimetz[T any](field checkOptional[T]) checkruntime.TimetzValue {
  if !field.set { return checkruntime.TimetzUnknown() }
  if field.null { return checkruntime.TimetzNull() }
  if value, ok := any(field.value).(checkruntime.TimetzValue); ok {
    if value.Kind == checkruntime.TimetzValueValue { return checkruntime.MakeTimetzValue(value.Value.Time, value.Value.Zone) }
    return value
  }
  return checkruntime.TimetzUnresolved(2)
}
func checkRustInterval[T any](field checkOptional[T]) (checkruntime.IntervalValue, bool) {
  if !field.set { return checkruntime.IntervalUnknown(), true }
  if field.null { return checkruntime.IntervalNull(), true }
  if value, ok := any(field.value).(checkruntime.IntervalValue); ok {
    if value.Kind == checkruntime.IntervalValueValue && (value.Value.Months < -2147483648 || value.Value.Months > 2147483647 || value.Value.Days < -2147483648 || value.Value.Days > 2147483647) { return checkruntime.IntervalValue{}, false }
    return value, true
  }
  return checkruntime.IntervalUnresolved(2), true
}
func checkRustTimestamp[T any](field checkOptional[T]) checkruntime.TimestampValue {
  if !field.set { return checkruntime.TimestampUnknown() }
  if field.null { return checkruntime.TimestampNull() }
  if value, ok := any(field.value).(checkruntime.TimestampValue); ok {
    if value.Kind == checkruntime.TimestampValueValue { return checkruntime.MakeStoredTimestampValue(value.Value) }
    return value
  }
  return checkruntime.TimestampUnresolved(2)
}
func checkRustTimestamptz[T any](field checkOptional[T]) checkruntime.TimestamptzValue {
  if !field.set { return checkruntime.TimestamptzUnknown() }
  if field.null { return checkruntime.TimestamptzNull() }
  if value, ok := any(field.value).(checkruntime.TimestamptzValue); ok {
    if value.Kind == checkruntime.TimestamptzValueValue { return checkruntime.MakeStoredTimestamptzValue(value.Value) }
    return value
  }
  return checkruntime.TimestamptzUnresolved(2)
}
func checkRustBit[T any](field checkOptional[T]) (checkruntime.BitValue, bool) {
  if !field.set { return checkruntime.BitUnknown(), true }
  value := checkInputText(field)
  if !value.Certain { return checkruntime.BitUnresolved(2), true }
  if value.Value.Error != "" {
    if state, ok := checkRustState(value.Value.Error); ok {
      return checkruntime.BitValue{Kind: checkruntime.BitValueError, Error: state}, true
    }
    return checkruntime.BitValue{}, false
  }
  if !value.Value.Valid { return checkruntime.BitNull(), true }
  return checkruntime.MakeBitValue(value.Value.Value), true
}
func checkRustBytea[T any](field checkOptional[T]) checkruntime.ByteaValue {
  if !field.set { return checkruntime.ByteaUnknown() }
  if field.null { return checkruntime.ByteaNull() }
  if value, ok := any(field.value).(checkruntime.ByteaValue); ok { return value }
  raw := any(field.value)
  if primitive, ok := checkPrimitive(raw); ok { raw = primitive }
  if raw == nil { return checkruntime.ByteaNull() }
  if bytes, ok := raw.([]byte); ok { return pgsid.WrapBytea(bytes) }
  return checkruntime.ByteaUnresolved(2)
}
func checkRustNetwork[T any](field checkOptional[T]) (checkruntime.NetworkValue, bool) {
  if !field.set { return checkruntime.NetworkUnknown(), true }
  value := checkInputText(field)
  if !value.Certain { return checkruntime.NetworkUnresolved(2), true }
  if value.Value.Error != "" {
    if state, ok := checkRustState(value.Value.Error); ok {
      return checkruntime.NetworkValue{Kind: checkruntime.NetworkValueError, Error: state}, true
    }
    return checkruntime.NetworkValue{}, false
  }
  if !value.Value.Valid { return checkruntime.NetworkNull(), true }
  return checkruntime.MakeNetworkValue(value.Value.Value), true
}
func checkRustUuid[T any](field checkOptional[T]) checkruntime.UuidValue {
  if !field.set { return checkruntime.UuidUnknown() }
  if field.null { return checkruntime.UuidNull() }
  if value, ok := any(field.value).(checkruntime.UuidValue); ok {
    if value.Kind == checkruntime.UuidValueValue || value.Kind == checkruntime.UuidValueUnknown || value.Kind == checkruntime.UuidValueNull || value.Kind == checkruntime.UuidValueError { return value }
  }
  return checkruntime.UuidUnresolved(2)
}
func checkRustMacaddr[T any](field checkOptional[T]) (checkruntime.MacaddrValue, bool) {
  if !field.set { return checkruntime.MacaddrUnknown(), true }
  value := checkInputText(field)
  if !value.Certain { return checkruntime.MacaddrUnresolved(2), true }
  if value.Value.Error != "" {
    if state, ok := checkRustState(value.Value.Error); ok {
      return checkruntime.MacaddrValue{Kind: checkruntime.MacaddrValueError, Error: state}, true
    }
    return checkruntime.MacaddrValue{}, false
  }
  if !value.Value.Valid { return checkruntime.MacaddrNull(), true }
  return checkruntime.MakeMacaddrValue(value.Value.Value), true
}
func checkRustMacaddr8[T any](field checkOptional[T]) (checkruntime.Macaddr8Value, bool) {
  if !field.set { return checkruntime.Macaddr8Unknown(), true }
  value := checkInputText(field)
  if !value.Certain { return checkruntime.Macaddr8Unresolved(2), true }
  if value.Value.Error != "" {
    if state, ok := checkRustState(value.Value.Error); ok {
      return checkruntime.Macaddr8Value{Kind: checkruntime.Macaddr8ValueError, Error: state}, true
    }
    return checkruntime.Macaddr8Value{}, false
  }
  if !value.Value.Valid { return checkruntime.Macaddr8Null(), true }
  return checkruntime.MakeMacaddr8Value(value.Value.Value), true
}
func checkRustFloat4[T any](field checkOptional[T]) (checkruntime.Float4Value, bool) {
  if !field.set { return checkruntime.Float4Unknown(), true }
  if field.null { return checkruntime.Float4Null(), true }
  if value, ok := any(field.value).(checkruntime.Float4Value); ok { return value, true }
  raw := any(field.value)
  if value, ok := raw.(interface { SQLValid() bool; SQLValue() any }); ok {
    if !value.SQLValid() { return checkruntime.Float4Null(), true }
    raw = value.SQLValue()
  }
  native := reflect.ValueOf(raw)
  for native.IsValid() && native.Kind() == reflect.Pointer {
    if native.IsNil() { return checkruntime.Float4Null(), true }
    native = native.Elem()
  }
  if native.IsValid() && native.Kind() == reflect.Float32 {
    number := native.Convert(reflect.TypeOf(float32(0))).Interface().(float32)
    return checkruntime.MakeFloat4Bits(int(int32(math.Float32bits(number)))), true
  }
  input := checkInputFloat(field)
  if !input.Certain { return checkruntime.Float4Unresolved(2), true }
  if input.Value.Error != "" {
    if state, valid := checkRustState(input.Value.Error); valid {
      return checkruntime.Float4Value{Kind: checkruntime.Float4ValueError, Error: state}, true
    }
    return checkruntime.Float4Value{}, false
  }
  if !input.Value.Valid { return checkruntime.Float4Null(), true }
  // A wider number is not a float4 value; rounding it would decide a different input.
  if number := input.Value.Value; !math.IsNaN(number) && float64(float32(number)) != number { return checkruntime.Float4Value{}, false }
  return checkruntime.MakeFloat4Value(input.Value.Value), true
}
func checkRustFloat8[T any](field checkOptional[T]) (checkruntime.Float8Value, bool) {
  if !field.set { return checkruntime.Float8Unknown(), true }
  if field.null { return checkruntime.Float8Null(), true }
  if value, ok := any(field.value).(checkruntime.Float8Value); ok { return value, true }
  input := checkInputFloat(field)
  if !input.Certain { return checkruntime.Float8Unresolved(2), true }
  if input.Value.Error != "" {
    if state, valid := checkRustState(input.Value.Error); valid {
      return checkruntime.Float8Value{Kind: checkruntime.Float8ValueError, Error: state}, true
    }
    return checkruntime.Float8Value{}, false
  }
  if !input.Value.Valid { return checkruntime.Float8Null(), true }
  return checkruntime.MakeFloat8Value(input.Value.Value), true
}
func checkRustNumeric[T any](field checkOptional[T]) checkruntime.NumericValue {
  if !field.set { return checkruntime.NumericUnknown() }
  if field.null { return checkruntime.NumericNull() }
  if value, ok := any(field.value).(checkruntime.NumericValue); ok {
    if value.Kind == checkruntime.NumericValueValue { return checkruntime.MakeNumericValue(checkruntime.NumericText(&value.Value)) }
    return value
  }
  if value, ok := any(field.value).(string); ok { return checkruntime.MakeNumericValue(value) }
  return checkruntime.NumericUnresolved(2)
}
func checkRustDate[T any](field checkOptional[T]) checkruntime.DateValue {
  if !field.set { return checkruntime.DateUnknown() }
  if field.null { return checkruntime.DateNull() }
  if value, ok := any(field.value).(checkruntime.DateValue); ok {
    if value.Kind == checkruntime.DateValueValue { return checkruntime.MakeStoredDateValue(value.Value) }
    return value
  }
  return checkruntime.DateUnresolved(2)
}
func checkRustInt2[T any](field checkOptional[T]) (checkruntime.Int2Value, bool) {
  if !field.set { return checkruntime.Int2Unknown(), true }
  value := checkInputInteger(field)
  if !value.Certain { return checkruntime.Int2Unresolved(2), true }
  if value.Value.Error != "" {
    if state, ok := checkRustState(value.Value.Error); ok {
      return checkruntime.Int2Value{Kind: checkruntime.Int2ValueError, Error: state}, true
    }
    return checkruntime.Int2Value{}, false
  }
  if !value.Value.Valid { return checkruntime.Int2Null(), true }
  number := value.Value.Value
  if number < -32768 || number > 32767 { return checkruntime.Int2Value{}, false }
  return checkruntime.MakeInt2Value(int(number)), true
}
func checkRustInt4[T any](field checkOptional[T]) (checkruntime.Int4Value, bool) {
  if !field.set { return checkruntime.Int4Unknown(), true }
  value := checkInputInteger(field)
  if !value.Certain { return checkruntime.Int4Unresolved(2), true }
  if value.Value.Error != "" {
    if state, ok := checkRustState(value.Value.Error); ok {
      return checkruntime.Int4Value{Kind: checkruntime.Int4ValueError, Error: state}, true
    }
    return checkruntime.Int4Value{}, false
  }
  if !value.Value.Valid { return checkruntime.Int4Null(), true }
  number := value.Value.Value
  if number < -2147483648 || number > 2147483647 { return checkruntime.Int4Value{}, false }
  return checkruntime.MakeInt4Value(int(number)), true
}
func checkRustNullness[T any](field checkOptional[T]) checkruntime.BoolValue {
  if field.set && !field.null {
    if value, ok := any(field.value).(checkruntime.NumericValue); ok {
      if value.Kind == checkruntime.NumericValueValue { return checkruntime.NumericIsNull(checkruntime.MakeNumericValue(checkruntime.NumericText(&value.Value))) }
      return checkruntime.NumericIsNull(value)
    }
    if value, ok := any(field.value).(checkruntime.DateValue); ok { return checkruntime.DateIsNull(value) }
    if value, ok := any(field.value).(checkruntime.PointValue); ok { return checkruntime.PointIsNull(value) }
    if value, ok := any(field.value).(checkruntime.TimeValue); ok { return checkruntime.TimeIsNull(value) }
    if value, ok := any(field.value).(checkruntime.TimetzValue); ok { return checkruntime.TimetzIsNull(value) }
    if value, ok := any(field.value).(checkruntime.IntervalValue); ok { return checkruntime.IntervalIsNull(value) }
    if value, ok := any(field.value).(checkruntime.TimestampValue); ok { return checkruntime.TimestampIsNull(value) }
    if value, ok := any(field.value).(checkruntime.TimestamptzValue); ok { return checkruntime.TimestamptzIsNull(value) }
  }
  input := checkInputNullness(field)
  // Nullness is undecided only for an unset input; every supplied value is null or not.
  if !input.Certain { return checkruntime.BoolUnknown() }
  return checkruntime.MakeBoolValue(input.Value.Value)
}
// A captured label is one the server encoding holds, so it converts from a UTF8 client; under
// another client encoding its bytes beyond ASCII are other characters.
func checkRustEnum[T any](field checkOptional[T], clientUtf8 bool, labels []string) checkruntime.EnumValue {
  if !field.set { return checkruntime.EnumUnknown() }
  input := checkInputText(field)
  if !input.Certain { return checkruntime.EnumUnresolved(2) }
  if !input.Value.Valid { return checkruntime.EnumNull() }
  for order, label := range labels {
    if label == input.Value.Value {
      for index := 0; index < len(label) && !clientUtf8; index++ {
        if label[index] >= 0x80 { return checkruntime.EnumUnknown() }
      }
      return checkruntime.MakeEnumValue(order)
    }
  }
  // A label outside the captured ones may have been added to the type since the catalog was read.
  return checkruntime.EnumUnknown()
}
func checkRustInt8[T any](field checkOptional[T]) (checkruntime.Int8Value, bool) {
  if !field.set { return checkruntime.Int8Unknown(), true }
  value := checkInputInteger(field)
  if !value.Certain { return checkruntime.Int8Unresolved(2), true }
  if value.Value.Error != "" {
    if state, ok := checkRustState(value.Value.Error); ok {
      return checkruntime.Int8Value{Kind: checkruntime.Int8ValueError, Error: state}, true
    }
    return checkruntime.Int8Value{}, false
  }
  if !value.Value.Valid { return checkruntime.Int8Null(), true }
  return checkruntime.MakeInt8Value(value.Value.Value), true
}
func checkRustName[T any](field checkOptional[T], settings pgsid.Settings) (checkruntime.TextValue, string, bool) {
  if !field.set { return checkruntime.TextUnknown(), "", true }
  value := checkInputText(field)
  if !value.Certain { return checkruntime.TextUnresolved(2), "", true }
  if value.Value.Error != "" {
    if state, ok := checkRustState(value.Value.Error); ok { return checkruntime.TextValue{Kind:checkruntime.TextValueError, Error:state}, "", true }
    return checkruntime.TextValue{}, "", false
  }
  if !value.Value.Valid { return checkruntime.TextNull(), "", true }
  if text, message := checkPublicTextValue(value.Value.Value, settings); text.Kind != checkruntime.TextValueValue { return text, message, true }
  return pgsid.WrapName(value.Value.Value), "", true
}
func checkRustRefcursor[T any](field checkOptional[T], settings pgsid.Settings) (checkruntime.TextValue, string, bool) {
  if !field.set { return checkruntime.TextUnknown(), "", true }
  value := checkInputText(field)
  if !value.Certain { return checkruntime.TextUnresolved(2), "", true }
  if value.Value.Error != "" {
    if state, ok := checkRustState(value.Value.Error); ok { return checkruntime.TextValue{Kind:checkruntime.TextValueError, Error:state}, "", true }
    return checkruntime.TextValue{}, "", false
  }
  if !value.Value.Valid { return checkruntime.TextNull(), "", true }
  if text, message := checkPublicTextValue(value.Value.Value, settings); text.Kind != checkruntime.TextValueValue { return text, message, true }
  return checkruntime.MakeRefcursorTextValue(value.Value.Value), "", true
}
func checkRustText[T any](field checkOptional[T], settings pgsid.Settings) (checkruntime.TextValue, string, bool) {
  if !field.set { return checkruntime.TextUnknown(), "", true }
  value := checkInputText(field)
  if !value.Certain { return checkruntime.TextUnresolved(2), "", true }
  if value.Value.Error != "" {
    if state, ok := checkRustState(value.Value.Error); ok {
      return checkruntime.TextValue{Kind: checkruntime.TextValueError, Error: state}, "", true
    }
    return checkruntime.TextValue{}, "", false
  }
  if !value.Value.Valid { return checkruntime.TextNull(), "", true }
  text, message := checkPublicTextValue(value.Value.Value, settings)
  return text, message, true
}
func checkRustBool[T any](field checkOptional[T]) (checkruntime.BoolValue, bool) {
  if !field.set { return checkruntime.BoolUnknown(), true }
  value := checkInputBoolean(field)
  if !value.Certain { return checkruntime.BoolUnresolved(2), true }
  if value.Value.Error != "" {
    if state, ok := checkRustState(value.Value.Error); ok {
      return checkruntime.BoolValue{Kind: checkruntime.BoolValueError, Error: state}, true
    }
    return checkruntime.BoolValue{}, false
  }
  if !value.Value.Valid { return checkruntime.BoolNull(), true }
  return checkruntime.MakeBoolValue(value.Value.Value), true
}
func checkRustState(value string) (checkruntime.SqlError, bool) {
  if len(value) != 5 { return checkruntime.SqlError{}, false }
  state, error := strconv.ParseUint(value, 36, 32)
  if error != nil { return checkruntime.SqlError{}, false }
  return checkruntime.MakeSqlError(int(state)), true
}
func checkRustEvaluation(owner, constraint string, inputs []checkInput, hint string, evaluate func() (checkruntime.CheckEvaluationResult, *checkReadFault)) (checkEvaluation, error) {
  value, fault := evaluate()
  if fault != nil { return checkReadDecided(owner, constraint, fault) }
  // The evaluation diagnoses why the check is undecided and names the settings it waits on.
  description := checkruntime.CheckRequirementMessage(value.Reason)
  var waits []string
  for _, wait := range checkruntime.CheckRequirementWaits(value.Reason) {
    if wait.Kind == checkruntime.TextValueValue { waits = append(waits, wait.Value) }
  }
  result, failure := checkRustOutcome(value.Outcome, inputs, hint, strings.TrimRightFunc(description.Value, unicode.IsSpace), description.Kind == checkruntime.TextValueValue, waits)
  return checkEvaluation{owner: owner, constraint: constraint, value: result, failure: failure}, nil
}
// A check's result: how reading its inputs failed it, the reading stopping there, else its
// evaluation.
func checkRustEvaluate(owner, constraint string, inputs []checkInput, hint string, evaluate func() (checkruntime.CheckOutcome, *checkReadFault)) (checkEvaluation, error) {
  outcome, fault := evaluate()
  if fault != nil { return checkReadDecided(owner, constraint, fault) }
  value, failure := checkRustOutcome(outcome, inputs, hint, "", false, nil)
  return checkEvaluation{owner: owner, constraint: constraint, value: value, failure: failure}, nil
}
// A NULL test reads a value that is not NULL, which can fail the check as any read can.
func checkRustNullnessRead(nullness checkruntime.BoolValue, read func() *checkReadFault) (checkruntime.BoolValue, *checkReadFault) {
  if nullness.Kind == checkruntime.BoolValueValue && !nullness.Value { return nullness, read() }
  return nullness, nil
}
`
