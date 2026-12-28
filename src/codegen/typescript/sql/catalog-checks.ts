import { createHash } from 'node:crypto'
import type { CompositeTypeGraph } from '../../../catalog/types.js'
import {
  compositeFieldType,
  compositePhysicalType,
  compositeProfile,
} from '../../../sql-semantics/composite-profiles.js'
import { compositeNodes } from '../../shared/check-composite-types.js'
import { columnDimensions, type ColumnFactsByKey } from '../../shared/column-facts.js'
import {
  multirangeTypeProfile,
  rangeContainerKind,
  firstSettingRangeComparison,
  type RangeComparison,
  rangeProfileSupport,
  rangeTypeProfile,
} from '../../../sql-semantics/range-profiles.js'
import {
  arrayElementFamily,
  rangeBoundProfiles,
  arrayElementIdentity,
} from '../../shared/check-array-types.js'
import {
  checkRustValueType,
  checkRustValueTypeOrNull,
} from '../../shared/check-rust-value-types.js'
import ts from 'typescript'
import type {
  ColumnInfo,
  DomainInfo,
  EnumInfo,
  FunctionInfo,
  TableInfo,
  RangeTypeInfo,
} from '../../../catalog/types.js'
import {
  domainElementDefinition,
  enumType,
  isCatalogVectorType,
  isArrayLikeType,
  isOidAliasType,
  arrayLikeElementType,
} from '../../../sql-semantics/expressions.js'
import {
  catalogRoutedEntries,
  type CatalogCheckGroup,
  type CatalogCheckPlan,
  type CatalogRoute,
  type CatalogRoutedChecks,
} from '../../../sql-semantics/catalog-checks.js'
import { unknownRouteMessage } from '../../../sql-semantics/partition-routing.js'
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
import {
  unlistedDomainChecks,
  untranslatedReason,
  type DomainNull,
  type UntranslatedDomainCheck,
} from '../../shared/domain-constructors.js'
import { portableCheckAtoms } from '../../shared/check-atom-support.js'
import {
  rangeComparisonSettings,
  type LoweringChoices,
  type SettingName,
} from '../../shared/check-settings.js'
import { checkDatabaseHintParts, checkUnknownMessage } from '../../shared/check-diagnostics.js'
import {
  checkRustCallableNames,
  prepareCheckRustGroupParts,
  type CheckRustParts,
} from '../../shared/check-rust-source.js'
import {
  checkTypeModifierCoercion,
  domainChainTypeMod,
  type CheckTypeModifierCoercion,
} from '../../shared/check-type-modifiers.js'
import { typescriptRuntimeName } from '../../shared/check-rust-transpile.js'
import {
  exportModifier,
  factory,
  globalType,
  identifier,
  printFile,
  printUsedFile,
  synthesizedStatements,
} from '../ast.js'
import { renderTypescriptEvaluations } from '../evaluator.js'
import { printedTypeName } from '../../shared/range-support.js'
import { checksSettingReaders, heldSettings, withSettingsParameter } from '../setting-parameter.js'
import { typescriptEvaluatorModule, typescriptRuntimeHelpersModule } from '../runtime-package.js'
import { typeName } from '../type-mapping.js'
import { typescriptSqlRuntime } from './runtime.js'

// How the server applies a type modifier when it reads a parameter of the type, with the
// runtime's name for a length coercion.
function typeModifierCoercion(type: string): CheckTypeModifierCoercion {
  const coercion = checkTypeModifierCoercion(type)
  return coercion.kind === 'function'
    ? { ...coercion, callable: typescriptRuntimeName(coercion.callable) }
    : coercion
}

// The runtime value types a CHECK input can be read as.
const checkRustReadTypes: ReadonlySet<string> = new Set([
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

export function renderTypescriptSchemaCheckArtifacts(
  tables: readonly TableInfo[],
  domains: readonly DomainInfo[] = [],
  selectedDomains: readonly DomainInfo[] = domains,
  options: {
    typedInputs?: boolean
    executionContext?: LoweringChoices
    rustModuleSpecifier?: string
    compositeTypeGraph?: CompositeTypeGraph
    rangeTypes?: readonly RangeTypeInfo[]
    enums?: readonly EnumInfo[]
    // The deployment's routines, which a CHECK calls and planning reads.
    functions?: readonly FunctionInfo[]
    // What is said of the columns, among it the dimensions of arrays.
    columns?: ColumnFactsByKey
    // The evaluator's source is returned to be translated with others' rather than translated here.
    deferRust?: boolean
    // The schema whose types module sits beside typed inputs, and the module of each other
    // schema's domain types, by schema, which a domain reached from that schema reads its input as.
    moduleSchema?: string
    domainTypesModules?: ReadonlyMap<string, string>
    // Every table of the catalog, where a partitioned table's partitions are found.
    catalogTables?: readonly TableInfo[]
    // Whether statements read their parameters through the checks before running them.
    parameterReads?: boolean
    // Whether statements walk container parameters holding constrained domains.
    parameterDomainReads?: boolean
    // Whether the checks are part of a query's module, which keeps only what it uses of them.
    embedded?: boolean
    // Of an embedded module: what each domain answers for a NULL, where a value of a domain is one its
    // constructor made or the server sent, which the checks read as one of its base type.
    domainNull?: (domain: DomainInfo) => DomainNull
    // The module declaring the CHECK result types once for every module, which this one imports
    // and re-exports them from instead of declaring them.
    resultTypesModuleSpecifier?: string
  } = {},
  // Extra runtime callables requested by input readers on a second pass.
  callables: readonly string[] = [],
): {
  checks: string
  rust: string | null
  // The tables and domains whose checks evaluate, as `evaluate<Schema_Name>Checks` and
  // `evaluate<Schema_Name>DomainChecks`.
  // `settings` names the settings its evaluations read, which they then take first.
  evaluated?: readonly {
    kind: 'table' | 'domain'
    schema: string
    name: string
    settings: readonly string[]
    // Of a domain, how many of its checks and of those of the domains it is over are evaluated, and
    // the others.
    translated: number
    untranslated: readonly UntranslatedDomainCheck[]
  }[]
  // The names the checks may declare for each table or domain, with it.
  generated?: readonly { source: string; generated: string }[]
  // The evaluations translated against the runtime package's evaluator, for a caller that writes
  // their module on its own.
  rustFiles: { checks: string } | null
  // The evaluator's source, where its translation is deferred.
  rustParts?: CheckRustParts | null
  // The columns, by the owner of the checks that read them, whose public value the converter
  // reads as undecided unless it is NULL.
  undecidedColumns: readonly { owner: string; column: string }[]
} {
  const typedInputs = options.typedInputs ?? false
  const catalogGroups = serverCheckGroups(
    tables,
    domains,
    selectedDomains,
    options.enums,
    options.rangeTypes,
    options.compositeTypeGraph,
    options.executionContext,
    options.functions ?? [],
    options.catalogTables ?? tables,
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
  if (!groups.length) return { checks: '', rust: null, rustFiles: null, undecidedColumns: [] }
  // The dimension counts a group's array input has: those said of the domain or the column, else one.
  const inputDimensions = (group: (typeof groups)[number], name: string): readonly number[] => {
    const named = ({ schema, name }: { schema: string; name: string }) =>
      schema === group.source.schema && name === group.source.name
    if (group.kind === 'domain') return domains.find(named)?.arrayDimensions ?? [1]
    const column = tables.find(named)?.columns.find((item) => item.name === name)
    return column ? columnDimensions(options.columns ?? {}, group.source, column) : [1]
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
  // A group's checks, then what its route runs beyond them.
  const groupEntries = new Map(
    groups.map((group) => [
      group,
      [
        ...group.checks.map((check) => ({ kind: group.kind, ...check })),
        ...catalogRoutedEntries(group),
      ],
    ]),
  )
  const { group: rustGroup, parts: rustGroupParts } = prepareCheckRustGroupParts(
    groups.flatMap((group) =>
      groupEntries.get(group)!.map(({ kind, plan, source }) => ({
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
    options.executionContext,
    false,
    callables,
  )
  const readCallables = new Set<string>()
  let rustIndex = 0
  // The settings a check reads, which it is passed as arguments.
  const settingReferences = (names: readonly SettingName[]): ts.Expression[] =>
    names.map(checksSettingReaders.argument)
  // A domain's name as the server's messages write it.
  const printedName = (domain: DomainInfo): ts.Expression =>
    checksSettingReaders.messageName(domainMessageName(domain), domainMessageName(domain, true))
  const domainRefusesNull = (domain: DomainInfo): ts.Expression => {
    const message = (name: string) => `domain ${name} does not allow null values`
    return checksSettingReaders.messageName(
      message(domainMessageName(domain)),
      message(domainMessageName(domain, true)),
    )
  }
  const comparisonCode = (comparison: RangeComparison): ts.Expression => {
    const named = typeof comparison !== 'number'
    const code = named ? comparison.code : comparison
    if (code < firstSettingRangeComparison) return numberLiteral(code)
    const [order, encoding] = settingReferences(rangeComparisonSettings)
    return runtimeCall('settingRangeComparison', [
      numberLiteral(code),
      named ? checksSettingReaders.ordered(comparison.order) : order!,
      encoding!,
    ])
  }
  const row = identifier('row')
  const inputHelpers = new Set<string>()
  const rustInputAdapters = new Set<string>()
  const undecidedColumns = new Map<string, { owner: string; column: string }>()
  // Public values reach the evaluator through generated converters, one per type: a scalar through
  // its adapter, a range through the evaluator's range constructor, so PostgreSQL's rules
  // (canonical bounds, empty and reversed ranges) apply as they do on input.
  const converters = new Map<string, { name: string; statement?: ts.FunctionDeclaration }>()
  const reachedDomains = new Set<DomainInfo>()
  // A table's columns of a domain with CHECKs, in column order, each with the domain's evaluated
  // group; a domain without a group here gets one on a second pass. The server checks such a value
  // against its domain as it reads or computes it, before the row reaches the table's CHECKs.
  const domainColumns = new Map(
    groups.flatMap((group) => {
      if (group.kind !== 'table') return []
      const table = tables.find(
        (item) => item.schema === group.source.schema && item.name === group.source.name,
      )
      const columns = (table?.columns ?? []).flatMap((column) => {
        const domain = domains.find((item) => item.oid === column.typeOid)
        if (!domain) return []
        const checked = groups.find(
          (item) =>
            item.kind === 'domain' &&
            item.source.schema === domain.schema &&
            item.source.name === domain.name,
        )
        if (checked) return [{ column: column.name, group: checked }]
        if (domainChecked(domain, domains) && !selectedDomains.includes(domain))
          reachedDomains.add(domain)
        return []
      })
      return [[group.name, columns] as const]
    }),
  )
  const scalarAdapters: Readonly<Record<string, string>> = {
    Int2Value: 'checkRustInt2',
    Int4Value: 'checkRustInt4',
    Int8Value: 'checkRustInt8',
    BoolValue: 'checkRustBool',
    NumericValue: 'checkRustNumeric',
    Float4Value: 'checkRustFloat4',
    Float8Value: 'checkRustFloat8',
    DateValue: 'checkRustDate',
    TimestampValue: 'checkRustTimestamp',
    TimestamptzValue: 'checkRustTimestamptz',
    TimeValue: 'checkRustTime',
    TimetzValue: 'checkRustTimetz',
    IntervalValue: 'checkRustInterval',
    PointValue: 'checkRustPoint',
    LineValue: 'checkRustLine',
    LsegValue: 'checkRustLseg',
    BoxValue: 'checkRustBox',
    PathValue: 'checkRustPath',
    PolygonValue: 'checkRustPolygon',
    CircleValue: 'checkRustCircle',
    TsvectorValue: 'checkRustTsvector',
    TsqueryValue: 'checkRustTsquery',
    JsonValue: 'checkRustJson',
    JsonbValue: 'checkRustJsonb',
    BitValue: 'checkRustBit',
    UuidValue: 'checkRustUuid',
    ByteaValue: 'checkRustBytea',
    MacaddrValue: 'checkRustMacaddr',
    Macaddr8Value: 'checkRustMacaddr8',
    MoneyValue: 'checkRustMoney',
    NetworkValue: 'checkRustNetwork',
    XidValue: 'checkRustXid',
    CidValue: 'checkRustCid',
    Xid8Value: 'checkRustXid8',
  }
  const runtimeCall = (member: string, args: ts.Expression[], module = '_checkRust') =>
    factory.createCallExpression(
      factory.createPropertyAccessExpression(identifier(module), member),
      undefined,
      args,
    )
  const helperCall = (helper: string, args: ts.Expression[]) =>
    factory.createCallExpression(identifier(helper), undefined, args)
  const numberLiteral = (value: number): ts.Expression =>
    value < 0
      ? factory.createPrefixUnaryExpression(
          ts.SyntaxKind.MinusToken,
          factory.createNumericLiteral(-value),
        )
      : factory.createNumericLiteral(value)
  // Adapters reading text a driver sends read it by the client's and server's encodings.
  const textEncoding = checksSettingReaders.encodings
  const textAdapters = new Set([
    'checkRustText',
    'checkRustName',
    'checkRustRefcursor',
    'checkRustJson',
    'checkRustJsonb',
    'checkRustEnum',
    'checkRustTsvector',
    'checkRustTsquery',
  ])
  // A scalar adapter reads a row; a converter hands it a one-field row named after the value.
  const oneFieldRow = () =>
    factory.createObjectLiteralExpression([
      factory.createPropertyAssignment(
        factory.createComputedPropertyName(identifier('name')),
        identifier('value'),
      ),
    ])
  const rangeSupport = (profile: NonNullable<ReturnType<typeof rangeTypeProfile>>) => {
    const support = rangeProfileSupport(profile)
    return runtimeCall('makeRangeSupport', [
      comparisonCode(support.comparison),
      numberLiteral(support.canonical),
    ])
  }
  // The runtime adapters whose result may be a read fault in place of the value: the error the
  // server's input raises reading it, a reading only the database decides or the evaluator does
  // not make, or a value its type allows that no driver sends. Every generated converter's result
  // may be one too.
  const faultingAdapters = new Set([
    'checkRustRead',
    'checkRustNullnessOf',
    'checkRustInt2',
    'checkRustInt4',
    'checkRustInt8',
    'checkRustDate',
    'checkRustTimestamp',
    'checkRustTimestamptz',
    'checkRustTime',
    'checkRustTimetz',
    'checkRustInterval',
    'checkRustPoint',
    'checkRustLine',
    'checkRustLseg',
    'checkRustBox',
    'checkRustCircle',
    'checkRustTsvector',
    'checkRustTsquery',
    'checkRustXml',
    'checkRustJsonpath',
    'checkRustAclitem',
    'checkRustPgLsn',
    'checkRustTid',
    'checkRustPgSnapshot',
    'checkRustTxidSnapshot',
    'checkRustInt2vector',
    'checkRustOidvector',
    'checkRustOidAlias',
    'checkRustPath',
    'checkRustPolygon',
    'checkRustXid',
    'checkRustCid',
    'checkRustXid8',
    'checkRustOid',
    'checkRustInternalChar',
    'checkRustJson',
    'checkRustJsonb',
    'checkRustEnum',
    'checkRustBit',
    'checkRustUuid',
    'checkRustMacaddr',
    'checkRustMacaddr8',
    'checkRustMoney',
    'checkRustNetwork',
    'checkRustName',
    'checkRustRefcursor',
    'checkRustText',
    'checkRustBytea',
    'checkRustArrayColumn',
    'checkRustCompositeColumn',
    'checkRustRangeColumn',
    'checkRustMultirangeColumn',
    'checkRustPublicArray',
    'checkRustPublicComposite',
    'checkRustPublicRange',
    'checkRustPublicMultirange',
    'checkRustDomainCell',
  ])
  const generatedConverters = new Set<string>()
  const faulting = (value: ts.Expression): boolean =>
    ts.isCallExpression(value) &&
    ts.isIdentifier(value.expression) &&
    (faultingAdapters.has(value.expression.text) || generatedConverters.has(value.expression.text))
  // Statements that bind each value that may be a read fault and return the fault as soon as one
  // is, so nothing reads past it; a body without such a value stays an expression.
  const readSteps = () => {
    const statements: ts.Statement[] = []
    return {
      statements,
      value(expression: ts.Expression): ts.Expression {
        if (!faulting(expression)) return expression
        const name = identifier(`read${statements.length / 2}`)
        statements.push(
          factory.createVariableStatement(
            undefined,
            factory.createVariableDeclarationList(
              [factory.createVariableDeclaration(name, undefined, undefined, expression)],
              ts.NodeFlags.Const,
            ),
          ),
          factory.createIfStatement(
            factory.createBinaryExpression(
              name,
              ts.SyntaxKind.InstanceOfKeyword,
              identifier('CheckReadFault'),
            ),
            factory.createReturnStatement(name),
          ),
        )
        return name
      },
      body(result: ts.Expression): ts.ConciseBody {
        return statements.length
          ? factory.createBlock([...statements, factory.createReturnStatement(result)], true)
          : result
      },
    }
  }
  // Each converter takes a public value, never undefined, and its name for errors, and returns the
  // value or a read fault. Converters are generated once per type and recurse through containers
  // to their scalar elements.
  // The converters whose value holds one of a domain, or may, while a type that holds itself is read:
  // its checks may answer otherwise the next time.
  const domainReaders = new Set<string>()
  const building: string[] = []
  const readsDomain = (): void => {
    const name = building.at(-1)
    if (name !== undefined) domainReaders.add(name)
  }
  const defineConverter = (
    key: string,
    prefix: string,
    returnType: string,
    build: () => ts.ConciseBody | string,
  ): string => {
    const existing = converters.get(key)
    if (existing) {
      if (!existing.statement || domainReaders.has(existing.name)) readsDomain()
      return existing.name
    }
    // Named by what it reads, so every module reading that type names its reader alike, and
    // modules may share one; within a module two readers never take one name.
    const taken = new Set([...converters.values()].map((converter) => converter.name))
    let name = converterName(prefix, key)
    for (let attempt = 1; taken.has(name); attempt++) name = converterName(prefix, key, attempt)
    converters.set(key, { name })
    generatedConverters.add(name)
    building.push(name)
    const body = build()
    building.pop()
    if (domainReaders.has(name)) readsDomain()
    // A shared helper stands in for a type the conversion cannot decide yet.
    if (typeof body === 'string') {
      generatedConverters.delete(name)
      converters.set(key, { name: body })
      return body
    }
    converters.set(key, {
      name,
      statement: factory.createFunctionDeclaration(
        undefined,
        undefined,
        name,
        undefined,
        [
          factory.createParameterDeclaration(
            undefined,
            undefined,
            'value',
            undefined,
            factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword),
          ),
          factory.createParameterDeclaration(
            undefined,
            undefined,
            'name',
            undefined,
            factory.createKeywordTypeNode(ts.SyntaxKind.StringKeyword),
          ),
        ],
        factory.createUnionTypeNode([
          factory.createTypeReferenceNode(
            factory.createQualifiedName(identifier('_checkRust'), returnType),
          ),
          factory.createTypeReferenceNode('CheckReadFault'),
        ]),
        ts.isBlock(body) ? body : factory.createBlock([factory.createReturnStatement(body)], true),
      ),
    })
    return name
  }
  // The types whose adapter answers other than the value read alone: with the encodings its text is
  // converted by, or with settings its input reads.
  const typeAdapters: Readonly<
    Record<string, { adapter: string; encodings?: true; settings?: readonly SettingName[] }>
  > = {
    'pg_catalog.xml': { adapter: 'Xml', encodings: true, settings: ['xml_option'] },
    'pg_catalog.jsonpath': { adapter: 'Jsonpath', encodings: true },
    'pg_catalog.aclitem': { adapter: 'Aclitem', encodings: true, settings: ['identifier_limit'] },
    'pg_catalog.pg_lsn': { adapter: 'PgLsn' },
    'pg_catalog.tid': { adapter: 'Tid' },
    'pg_catalog.pg_snapshot': { adapter: 'PgSnapshot' },
    'pg_catalog.txid_snapshot': { adapter: 'TxidSnapshot' },
    'pg_catalog.int2vector': { adapter: 'Int2vector' },
    'pg_catalog.oidvector': { adapter: 'Oidvector' },
  }
  // A column, element or field of such a type, or of an object's alias, is read by its value.
  const valueConverter = (type: string): string | null => {
    const alias = isOidAliasType(type)
    const reader = alias
      ? { adapter: 'OidAlias', encodings: true, settings: ['identifier_input'] as const }
      : typeAdapters[type]
    if (!reader) return null
    return defineConverter(
      `value\0${type}`,
      `checkRust${reader.adapter}Input`,
      checkRustValueType(type),
      () =>
        helperCall(`checkRust${reader.adapter}`, [
          oneFieldRow(),
          identifier('name'),
          ...(alias ? [factory.createStringLiteral(type.slice('pg_catalog.'.length))] : []),
          ...(reader.encodings ? textEncoding() : []),
          ...settingReferences(reader.settings ?? []),
        ]),
    )
  }
  const undecided = (name: string): boolean => name.startsWith('checkRustUnsupported')
  // A field's type modifier applies as the server applies it reading the field: through the type's
  // length coercion.
  const typeModified = (
    type: string,
    typeMod: number,
    value: ts.Expression,
  ): ts.Expression | null => {
    if (typeMod < 0) return value
    const rawCoercion = checkTypeModifierCoercion(type)
    const coercion = typeModifierCoercion(type)
    if (coercion.kind === 'relabel') return value
    if (rawCoercion.kind === 'function') readCallables.add(rawCoercion.callable)
    return coercion.kind === 'function'
      ? runtimeCall(
          coercion.callable,
          [
            value,
            runtimeCall('makeInt4Value', [numberLiteral(typeMod)]),
            ...(coercion.explicit ? [runtimeCall('makeBoolValue', [factory.createFalse()])] : []),
          ],
          '_checkRustOperations',
        )
      : null
  }
  const scalarElement = (
    type: string,
    typeMod: number,
    steps: ReturnType<typeof readSteps>,
  ): ts.Expression | null => {
    const valueType = checkRustValueTypeOrNull(type)
    if (valueType === null) return null
    const wrap = (prefix: string, value: ts.Expression) => {
      const modified = typeModified(type, typeMod, steps.value(value))
      return modified && runtimeCall(`arrayElementFrom${prefix}`, [modified])
    }
    const element = (prefix: string, adapter: string, extra: ts.Expression[] = []) =>
      wrap(prefix, helperCall(adapter, [oneFieldRow(), identifier('name'), ...extra]))
    const text = valueConverter(type)
    if (text)
      return wrap(
        valueType.slice(0, -'Value'.length),
        helperCall(text, [identifier('value'), identifier('name')]),
      )
    const input = {
      Int2Value: 'checkInputInteger',
      Int4Value: 'checkInputInteger',
      Int8Value: 'checkInputInt8',
      BoolValue: 'checkInputBoolean',
      TextValue: 'checkInputText',
      EnumValue: 'checkInputText',
    }[valueType]
    if (input) inputHelpers.add(input)
    const adapter = scalarAdapters[valueType]
    if (adapter)
      return element(
        valueType.slice(0, -'Value'.length),
        adapter,
        textAdapters.has(adapter) ? textEncoding() : [],
      )
    if (valueType === 'TextValue')
      return element(
        'Text',
        type === 'pg_catalog.name'
          ? 'checkRustName'
          : type === 'pg_catalog.refcursor'
            ? 'checkRustRefcursor'
            : 'checkRustText',
        textEncoding(),
      )
    if (valueType === 'OidValue' && type === 'pg_catalog.oid') return element('Oid', 'checkRustOid')
    if (valueType === 'InternalCharValue') return element('InternalChar', 'checkRustInternalChar')
    if (valueType === 'EnumValue') {
      const [schema, enumName] = JSON.parse(type.slice('enum:'.length)) as [string, string]
      const labels = options.enums?.find(
        (item) => item.schema === schema && item.name === enumName,
      )?.values
      return labels
        ? element('Enum', 'checkRustEnum', [
            ...textEncoding(),
            factory.createArrayLiteralExpression(
              labels.map((label) => factory.createStringLiteral(label)),
            ),
          ])
        : null
    }
    return null
  }
  // The server reads an element, field or bound of a domain type through the domain's input: it
  // plans the domain's CHECKs, then reads the base type's input, then applies the domain's NOT NULL
  // and CHECK constraints, base domains first.
  const quoteIdent = (name: string): string =>
    /^[a-z_][a-z0-9_$]*$/u.test(name) ? name : `"${name.replaceAll('"', '""')}"`
  const domainNamed = (type: string): DomainInfo | undefined => {
    const definition = domainElementDefinition(type)
    return definition
      ? domains.find((item) => item.schema === definition.schema && item.name === definition.name)
      : domains.find((item) =>
          [
            `${item.schema}.${item.name}`,
            `${quoteIdent(item.schema)}.${quoteIdent(item.name)}`,
          ].includes(type),
        )
  }
  const domainChain = (domain: DomainInfo): DomainInfo[] => {
    const chain: DomainInfo[] = []
    for (
      let layer: DomainInfo | undefined = domain;
      layer && !chain.includes(layer);
      layer = domains.find((item) => item.oid === layer!.baseTypeOid)
    )
      chain.push(layer)
    return chain
  }
  // The base type's input reads the value under the modifier the chain applies.
  const domainElement = (domain: DomainInfo, baseType: string): string => {
    const typeMod = domainChainTypeMod(domainChain(domain))
    return domainConverter(
      domain,
      typeMod === null
        ? 'checkRustUnsupportedElement'
        : elementConverter(baseType, typeMod, domain.arrayDimensions),
    )
  }
  const domainConverter = (domain: DomainInfo, base: string): string => {
    if (options.domainNull) return base
    return defineConverter(
      `domain\0${domain.schema}\0${domain.name}\0${base}`,
      'checkRustDomain',
      'ArrayElement',
      () => {
        readsDomain()
        const chain = domainChain(domain)
        const group = groups.find(
          (item) =>
            item.kind === 'domain' &&
            item.source.schema === domain.schema &&
            item.source.name === domain.name,
        )
        // A domain reached only inside a value gets its checks generated too, on a second pass.
        if (
          !group &&
          chain.some((layer) => layer.checks.length) &&
          !selectedDomains.includes(domain)
        )
          reachedDomains.add(domain)
        const layers = (group?.checks ?? []).map((check) =>
          chain.findIndex((layer) => `${layer.schema}.${layer.name}` === check.owner),
        )
        // A constraint without a generated check is not decided here.
        if (
          undecided(base) ||
          layers.includes(-1) ||
          layers.length !== chain.reduce((count, layer) => count + layer.checks.length, 0)
        )
          return 'checkRustUnsupportedElement'
        // The group lists its checks in the order the server meets them, those it plans first
        // leading.
        const hasDynamicPlan = (group?.checks ?? []).some((check) => hasRuntimePlanning(check.plan))
        const planned = (group?.checks ?? []).findIndex((check) => !plannedFirst(check.plan))
        return helperCall('checkRustDomainCell', [
          identifier('value'),
          identifier('name'),
          printedName(domain),
          chain.some((layer) => layer.notNull) ? factory.createTrue() : factory.createFalse(),
          identifier(base),
          group
            ? factory.createArrowFunction(
                undefined,
                undefined,
                [],
                undefined,
                undefined,
                helperCall(`evaluate${typeName(group.name)}DomainChecks`, [
                  factory.createAsExpression(
                    factory.createObjectLiteralExpression([
                      factory.createShorthandPropertyAssignment('value'),
                    ]),
                    factory.createKeywordTypeNode(ts.SyntaxKind.NeverKeyword),
                  ),
                ]),
              )
            : factory.createNull(),
          numberLiteral(planned < 0 ? (group?.checks.length ?? 0) : planned),
          ...(group && hasDynamicPlan
            ? [
                factory.createArrowFunction(
                  undefined,
                  undefined,
                  [],
                  undefined,
                  undefined,
                  helperCall(`evaluate${typeName(group.name)}DomainPlan`, []),
                ),
              ]
            : []),
        ])
      },
    )
  }
  const elementConverter = (
    type: string,
    typeMod = -1,
    dimensions: readonly number[] = [1],
  ): string => {
    const definition = domainElementDefinition(type)
    if (!definition) return plainElementConverter(type, typeMod, dimensions)
    if (typeMod >= 0) return 'checkRustUnsupportedElement'
    const domain = domainNamed(type)
    return domain ? domainElement(domain, definition.base) : 'checkRustUnsupportedElement'
  }
  // Containers hand every cell to its converter, NULL included, as array and record input do.
  const plainElementConverter = (
    type: string,
    typeMod: number,
    dimensions: readonly number[],
  ): string =>
    defineConverter(
      `element\0${dimensions.join(',')}\0${typeMod}\0${type}`,
      'checkRustElement',
      'ArrayElement',
      () => {
        const steps = readSteps()
        const isNull = factory.createStrictEquality(identifier('value'), factory.createNull())
        const nullCell = factory.createObjectLiteralExpression([
          factory.createPropertyAssignment('kind', factory.createStringLiteral('Null')),
        ])
        const cell = (body: ts.Expression | string): ts.ConciseBody | string =>
          typeof body === 'string'
            ? body
            : steps.statements.length
              ? factory.createBlock(
                  [
                    factory.createIfStatement(isNull, factory.createReturnStatement(nullCell)),
                    ...steps.statements,
                    factory.createReturnStatement(body),
                  ],
                  true,
                )
              : factory.createConditionalExpression(isNull, undefined, nullCell, undefined, body)
        // A part the conversion cannot decide may be one the server rejects, so the whole value is
        // undecided rather than read around it.
        const call = (member: string, convert: string) =>
          undecided(convert) || (typeMod >= 0 && member !== 'arrayElementFromArray')
            ? 'checkRustUnsupportedElement'
            : cell(
                runtimeCall(member, [
                  steps.value(helperCall(convert, [identifier('value'), identifier('name')])),
                ]),
              )
        if (compositeProfile(type))
          return call('arrayElementFromComposite', compositeConverter(type))
        if (multirangeTypeProfile(type) && !isArrayLikeType(type))
          return call('arrayElementFromMultirange', multirangeConverter(type))
        if (rangeTypeProfile(type) && !isArrayLikeType(type))
          return call('arrayElementFromRange', rangeConverter(type))
        if (arrayLikeElementType(type) && !isCatalogVectorType(type))
          return call('arrayElementFromArray', arrayConverter(type, dimensions, typeMod))
        return cell(scalarElement(type, typeMod, steps) ?? 'checkRustUnsupportedElement')
      },
    )
  // An array's type modifier is its elements': array input reads each element through the
  // coercion an assignment uses, which refuses a value too long where an explicit cast cuts it.
  const arrayConverter = (
    type: string,
    dimensions: readonly number[] = [1],
    typeMod = -1,
  ): string =>
    defineConverter(
      `array\0${dimensions.join(',')}\0${typeMod}\0${type}`,
      'checkRustArray',
      'ArrayValue',
      () => {
        const element = arrayLikeElementType(type)!
        const reader = elementConverter(element, typeMod)
        if (undecided(reader)) return 'checkRustUnsupportedArray'
        const steps = readSteps()
        const array = helperCall('checkRustPublicArray', [
          identifier('value'),
          identifier('name'),
          factory.createStringLiteral(arrayElementIdentity(element)),
          numberLiteral(arrayElementFamily(element)!),
          identifier(reader),
          factory.createArrayLiteralExpression(dimensions.map(numberLiteral)),
          ...heldForm(reader),
        ])
        // Composite elements are checked against their type plan, as stored composites are.
        return compositeProfile(element)
          ? steps.body(
              runtimeCall('arrayFromCoercedCompositePlan', [
                steps.value(array),
                factory.createStringLiteral(arrayElementIdentity(element)),
                compositeContext(element),
              ]),
            )
          : array
      },
    )
  const compositeConverter = (type: string): string =>
    defineConverter(`composite\0${type}`, 'checkRustComposite', 'CompositeValue', () => {
      const profile = compositeProfile(type)
      const definition = profile && compositePhysicalType(profile, profile.identity)
      const root = compositeNodes(type)?.[0]
      if (!profile || !definition || !root) return 'checkRustUnsupportedComposite'
      const fields = [...definition.fields].sort((left, right) => left.position - right.position)
      // A composite holds what its fields' type modifiers made of the values given for them.
      const converters = fields.map((field) => {
        const fieldType = compositeFieldType(profile, field.type, true)
        return fieldType ? elementConverter(fieldType) : 'checkRustUnsupportedElement'
      })
      if (converters.some(undecided)) return 'checkRustUnsupportedComposite'
      return helperCall('checkRustPublicComposite', [
        identifier('value'),
        identifier('name'),
        factory.createStringLiteral(printedTypeName(definition)),
        factory.createStringLiteral(root.typeName),
        factory.createArrayLiteralExpression(converters.map((name) => identifier(name))),
        factory.createArrowFunction(
          undefined,
          undefined,
          [],
          undefined,
          undefined,
          factory.createParenthesizedExpression(compositeContext(type)),
        ),
        // The converters read each field alike wherever they are named alike.
        ...(converters.some((name) => domainReaders.has(name))
          ? []
          : [factory.createStringLiteral(converters.join(' ')), identifier(heldSettings)]),
      ])
    })
  // What a container's form is kept by: the reader of its parts, unless a domain's check may answer
  // otherwise the next time.
  const heldForm = (reader: string): ts.Expression[] =>
    domainReaders.has(reader) ? [] : [factory.createStringLiteral(reader), identifier(heldSettings)]
  const multirangeConverter = (type: string): string =>
    defineConverter(`multirange\0${type}`, 'checkRustMultirange', 'MultirangeValue', () => {
      const profile = multirangeTypeProfile(type)!
      if (undecided(rangeConverter(profile.rangeType))) return 'checkRustUnsupportedMultirange'
      return helperCall('checkRustPublicMultirange', [
        identifier('value'),
        identifier('name'),
        factory.createStringLiteral(profile.multirange),
        factory.createStringLiteral(profile.identity),
        factory.createStringLiteral(profile.subtype),
        numberLiteral(arrayElementFamily(profile.elementType)!),
        rangeSupport(profile),
        identifier(rangeConverter(profile.rangeType)),
        ...heldForm(rangeConverter(profile.rangeType)),
      ])
    })
  const rangeConverter = (type: string): string =>
    defineConverter(`range\0${type}`, 'checkRustRange', 'RangeValue', () => {
      const profile = rangeTypeProfile(type)!
      // Bounds that are records, arrays or ranges are compared through the subtype's profile.
      const nodes =
        rangeContainerKind(profile.elementType) === null ? [] : rangeBoundProfiles(profile)
      if (!nodes || undecided(elementConverter(profile.elementType)))
        return 'checkRustUnsupportedRange'
      const labels = profile.subtypeEnum?.values
      const subtypeDomain = domainNamed(profile.subtype)
      const bound = subtypeDomain
        ? domainElement(subtypeDomain, profile.elementType)
        : elementConverter(profile.elementType)
      if (undecided(bound)) return 'checkRustUnsupportedRange'
      return helperCall('checkRustPublicRange', [
        identifier('value'),
        identifier('name'),
        factory.createStringLiteral(profile.identity),
        factory.createStringLiteral(profile.subtype),
        numberLiteral(arrayElementFamily(profile.elementType)!),
        rangeSupport(profile),
        factory.createStringLiteral(labels?.join('\0') ?? ''),
        numberLiteral(labels?.length ?? -1),
        identifier(bound),
        ...(nodes.length
          ? [literal({ nodes: nodes.map((node) => ({ ...node, fields: node.fields ?? [] })) })]
          : [factory.createNull()]),
        ...heldForm(bound),
      ])
    })
  const literal = (value: unknown): ts.Expression => {
    if (typeof value === 'string') return factory.createStringLiteral(value)
    if (typeof value === 'boolean') return value ? factory.createTrue() : factory.createFalse()
    if (typeof value === 'number')
      return value < 0
        ? factory.createPrefixUnaryExpression(
            ts.SyntaxKind.MinusToken,
            factory.createNumericLiteral(-value),
          )
        : factory.createNumericLiteral(value)
    if (Array.isArray(value)) return factory.createArrayLiteralExpression(value.map(literal))
    if (value && typeof value === 'object')
      return factory.createObjectLiteralExpression(
        Object.entries(value).map(([key, item]) =>
          factory.createPropertyAssignment(
            key,
            key === 'comparison' ? comparisonCode(item as RangeComparison) : literal(item),
          ),
        ),
      )
    throw new Error('Invalid compiled composite context')
  }
  const compositeContext = (type: string): ts.Expression => {
    const nodes = compositeNodes(type)
    if (!nodes) throw new Error('Missing composite field context')
    return literal({
      kind: 'Value',
      value: {
        nodes: nodes.map((node) => ({
          ...node,
          boundProfile: {
            nodes: node.boundProfile.map((bound) => ({ ...bound, fields: bound.fields ?? [] })),
          },
        })),
      },
    })
  }
  const emitted = groups.map((group) => ({
    ...group,
    entries: groupEntries.get(group)!,
    results: groupEntries.get(group)!.map(({ owner, plan }) => {
      const prepared = rustGroup.checks[rustIndex++]
      const unknownMessage = checkUnknownMessage(
        plan.expression,
        prepared?.kind === 'unsupported' ? prepared.reason : undefined,
      )
      if (prepared?.kind === 'supported') {
        const columnConverter = (item: (typeof prepared.inputs)[number], convert: string) => {
          if (undecided(convert))
            undecidedColumns.set(JSON.stringify([owner, item.name]), { owner, column: item.name })
          rustInputAdapters.add(convert)
          return convert
        }
        const read = (item: (typeof prepared.inputs)[number]): ts.Expression => {
          if (!checkRustReadTypes.has(item.rustType))
            throw new Error(`Unsupported TypeScript Rust CHECK input: ${item.rustType}`)
          const textInput =
            item.nullness || (isArrayLikeType(item.type) && !isCatalogVectorType(item.type))
              ? null
              : valueConverter(item.type)
          if (textInput) {
            rustInputAdapters.add(textInput)
            return helperCall(textInput, [
              runtimeCall('get', [row, factory.createStringLiteral(item.name)], 'Reflect'),
              factory.createStringLiteral(item.name),
            ])
          }
          if (
            [
              'XmlValue',
              'JsonpathValue',
              'SnapshotValue',
              'PgLsnValue',
              'TidValue',
              'AclitemValue',
            ].includes(item.rustType)
          )
            throw new Error(`CHECK input ${item.name} of ${item.type} has no adapter of its own`)
          if (
            (isArrayLikeType(item.type) && !isCatalogVectorType(item.type)) ||
            item.rustType === 'CompositeValue'
          ) {
            if (item.nullness) {
              inputHelpers.add('checkInputNullness')
              rustInputAdapters.add('checkRustNullness')
              return factory.createCallExpression(identifier('checkRustNullness'), undefined, [
                row,
                factory.createStringLiteral(item.name),
              ])
            }
            const composite = !isArrayLikeType(item.type)
            const convert = composite
              ? compositeConverter(item.type)
              : arrayConverter(
                  item.type,
                  inputDimensions(group, item.name),
                  inputTypeMod(group, item.name),
                )
            const column = composite ? 'checkRustCompositeColumn' : 'checkRustArrayColumn'
            rustInputAdapters.add(column)
            return factory.createCallExpression(identifier(column), undefined, [
              row,
              factory.createStringLiteral(item.name),
              identifier(columnConverter(item, convert)),
            ])
          }
          const helper =
            item.rustType === 'MultirangeValue'
              ? 'checkRustMultirangeColumn'
              : item.rustType === 'RangeValue'
                ? 'checkRustRangeColumn'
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
                          : item.rustType === 'Xid8Value'
                            ? 'checkRustXid8'
                            : item.rustType === 'OidValue'
                              ? 'checkRustOid'
                              : item.rustType === 'PolygonValue'
                                ? 'checkRustPolygon'
                                : item.rustType === 'PathValue'
                                  ? 'checkRustPath'
                                  : item.rustType === 'CircleValue' ||
                                      item.rustType === 'TsvectorValue' ||
                                      item.rustType === 'TsqueryValue' ||
                                      item.rustType === 'JsonValue' ||
                                      item.rustType === 'JsonbValue'
                                    ? scalarAdapters[item.rustType]!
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
                                              : item.rustType === 'TimetzValue'
                                                ? 'checkRustTimetz'
                                                : item.rustType === 'IntervalValue'
                                                  ? 'checkRustInterval'
                                                  : item.rustType === 'Float4Value'
                                                    ? 'checkRustFloat4'
                                                    : item.rustType === 'Float8Value'
                                                      ? 'checkRustFloat8'
                                                      : item.rustType === 'BitValue'
                                                        ? 'checkRustBit'
                                                        : item.rustType === 'UuidValue'
                                                          ? 'checkRustUuid'
                                                          : item.rustType === 'ByteaValue'
                                                            ? 'checkRustBytea'
                                                            : item.rustType === 'MacaddrValue'
                                                              ? 'checkRustMacaddr'
                                                              : item.rustType === 'Macaddr8Value'
                                                                ? 'checkRustMacaddr8'
                                                                : item.rustType === 'MoneyValue'
                                                                  ? 'checkRustMoney'
                                                                  : item.rustType === 'NetworkValue'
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
                                                                                          'TextValue'
                                                                                        ? 'checkRustText'
                                                                                        : 'checkRustBool'
          rustInputAdapters.add(helper)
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
            item.rustType !== 'NetworkValue' &&
            item.rustType !== 'UuidValue' &&
            item.rustType !== 'MacaddrValue' &&
            item.rustType !== 'Macaddr8Value' &&
            item.rustType !== 'ByteaValue' &&
            item.rustType !== 'BitValue' &&
            item.rustType !== 'NumericValue' &&
            item.rustType !== 'DateValue' &&
            item.rustType !== 'TimestampValue' &&
            item.rustType !== 'TimestamptzValue'
          )
            inputHelpers.add(
              item.nullness
                ? 'checkInputNullness'
                : item.rustType === 'Int8Value'
                  ? 'checkInputInt8'
                  : item.rustType === 'Int2Value' || item.rustType === 'Int4Value'
                    ? 'checkInputInteger'
                    : item.rustType === 'TextValue'
                      ? 'checkInputText'
                      : item.enum
                        ? 'checkInputText'
                        : 'checkInputBoolean',
            )
          if (helper === 'checkRustRangeColumn' || helper === 'checkRustMultirangeColumn') {
            const convert =
              helper === 'checkRustRangeColumn'
                ? rangeConverter(item.type)
                : multirangeConverter(item.type)
            return factory.createCallExpression(identifier(helper), undefined, [
              row,
              factory.createStringLiteral(item.name),
              identifier(columnConverter(item, convert)),
            ])
          }
          return factory.createCallExpression(identifier(helper), undefined, [
            row,
            factory.createStringLiteral(item.name),
            ...(textAdapters.has(helper) ? textEncoding() : []),
            ...(item.enum
              ? [
                  factory.createArrayLiteralExpression(
                    item.enum.values.map((label) => factory.createStringLiteral(label)),
                  ),
                ]
              : []),
          ])
        }
        // A value is read as the server reads the parameter, through the type modifier too, which a
        // type without a length coercion leaves as it is; a modifier the evaluator cannot apply
        // leaves a value it does not read.
        const typedRead = (
          item: (typeof prepared.inputs)[number],
          steps: ReturnType<typeof readSteps>,
        ): ts.Expression => {
          const value = read(item)
          const typeMod = item.nullness ? -1 : inputTypeMod(group, item.name)
          // An array's converter has read each element through the modifier already.
          if (typeMod < 0 || (isArrayLikeType(item.type) && !isCatalogVectorType(item.type)))
            return value
          const coercion = typeModifierCoercion(item.type)
          if (coercion.kind === 'relabel') return value
          if (coercion.kind === 'unsupported')
            return runtimeCall(
              `${item.rustType[0]!.toLowerCase()}${item.rustType.slice(1, -'Value'.length)}Unresolved`,
              [numberLiteral(2)],
            )
          return runtimeCall(
            coercion.callable,
            [
              steps.value(value),
              runtimeCall('makeInt4Value', [numberLiteral(typeMod)]),
              ...(coercion.explicit ? [runtimeCall('makeBoolValue', [factory.createFalse()])] : []),
            ],
            '_checkRustOperations',
          )
        }
        // A NULL test reads the value too: a value of the wrong shape is a type error and one the
        // server's input rejects fails the check, as for any other read of the column.
        const nullnessRead = (item: (typeof prepared.inputs)[number]): ts.Expression | null => {
          const type = item.enum ? enumType(item.enum) : item.type
          const rustType = checkRustValueTypeOrNull(type)
          if (rustType === null || rustType === 'BoolValue' || !checkRustReadTypes.has(rustType))
            return null
          rustInputAdapters.add('checkRustNullnessOf')
          inputHelpers.add('checkInputNullness')
          const steps = readSteps()
          const value = typedRead({ ...item, type, nullness: undefined, rustType }, steps)
          return helperCall('checkRustNullnessOf', [
            row,
            factory.createStringLiteral(item.name),
            factory.createArrowFunction(
              undefined,
              undefined,
              [],
              undefined,
              factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
              steps.body(value),
            ),
          ])
        }
        rustInputAdapters.add('checkRustRead')
        // Each input is read in order, and the first whose reading fails the check ends it before
        // the evaluation.
        const steps = readSteps()
        const args = prepared.inputs.map((item) =>
          steps.value(
            item.nullness
              ? (nullnessRead(item) ?? typedRead(item, steps))
              : helperCall('checkRustRead', [
                  row,
                  factory.createStringLiteral(item.name),
                  typedRead(item, steps),
                ]),
          ),
        )
        args.push(...settingReferences(prepared.settings))
        const diagnosticEvaluation = prepared.diagnosticEntryName
          ? factory.createCallExpression(
              factory.createPropertyAccessExpression(
                identifier('_checkRust'),
                prepared.diagnosticEntryName.replace(/_([a-z0-9])/gu, (_, part: string) =>
                  part.toUpperCase(),
                ),
              ),
              undefined,
              args,
            )
          : undefined
        const adapter = diagnosticEvaluation ? 'checkRustEvaluation' : 'checkRustEvaluate'
        rustInputAdapters.add(adapter)
        let planning:
          | {
              readonly kind: 'supported'
              readonly adapter: 'checkRustEvaluation' | 'checkRustEvaluate'
              readonly hint: readonly ts.Expression[]
              readonly absent: readonly ts.Expression[]
              readonly evaluation: ts.ConciseBody
            }
          | { readonly kind: 'unsupported'; readonly reason: string }
          | undefined
        if (hasRuntimePlanning(plan) && prepared.planning) {
          if (prepared.planning.kind === 'supported') {
            const planCall = factory.createCallExpression(
              factory.createPropertyAccessExpression(
                identifier('_checkRust'),
                (prepared.planning.diagnosticEntryName ?? prepared.planning.entryName).replace(
                  /_([a-z0-9])/gu,
                  (_, part: string) => part.toUpperCase(),
                ),
              ),
              undefined,
              settingReferences(prepared.planning.settings),
            )
            const planAdapter = prepared.planning.diagnosticEntryName
              ? 'checkRustEvaluation'
              : 'checkRustEvaluate'
            rustInputAdapters.add(planAdapter)
            // Table checks still check input read faults ahead of planning; domain checks plan
            // before reading VALUE.
            const planEvaluation =
              group.kind === 'table' && prepared.inputs.length > 0
                ? (() => {
                    const planSteps = readSteps()
                    for (const item of prepared.inputs) {
                      planSteps.value(
                        item.nullness
                          ? (nullnessRead(item) ?? typedRead(item, planSteps))
                          : helperCall('checkRustRead', [
                              row,
                              factory.createStringLiteral(item.name),
                              typedRead(item, planSteps),
                            ]),
                      )
                    }
                    return planSteps.body(planCall)
                  })()
                : planCall
            planning = {
              kind: 'supported',
              adapter: planAdapter,
              hint: checksSettingReaders.hint(checkDatabaseHintParts(plan.planningExpression!)),
              absent: checksSettingReaders.absent(prepared.planning.settings),
              evaluation: planEvaluation,
            }
          } else {
            planning = { kind: 'unsupported', reason: prepared.planning.reason }
          }
        }
        return {
          kind: 'supported' as const,
          adapter,
          hint: checksSettingReaders.hint(checkDatabaseHintParts(plan.expression)),
          absent: checksSettingReaders.absent(prepared.settings),
          // The inputs the check reads, which name the omitted ones that leave it undecided.
          inputs: prepared.inputs.map((item) => item.name),
          evaluation: steps.body(
            diagnosticEvaluation ??
              factory.createCallExpression(
                factory.createPropertyAccessExpression(
                  identifier('_checkRust'),
                  prepared.entryName.replace(/_([a-z0-9])/gu, (_, part: string) =>
                    part.toUpperCase(),
                  ),
                ),
                undefined,
                args,
              ),
          ),
          ...(planning ? { planning } : {}),
        }
      }
      // A CHECK the evaluator declines is unsupported, saying why.
      return {
        kind: 'unsupported' as const,
        reason: prepared?.kind === 'unsupported' ? prepared.reason : unknownMessage,
      }
    }),
  }))
  // A domain of another schema than the typed inputs' own, whose type that schema's module holds.
  const foreignDomain = (schema: string): boolean =>
    options.moduleSchema !== undefined &&
    options.domainTypesModules !== undefined &&
    schema !== options.moduleSchema
  const domainTypesModule = (schema: string): string => {
    const module = options.domainTypesModules?.get(schema)
    if (module === undefined) throw new Error(`No domain types module for schema ${schema}`)
    return module
  }
  // The modules holding the inputs' types, each imported whole under a name no generated type
  // takes, so that a table or domain may take any name: the schema's tables and domains, and each
  // other schema's domains in turn.
  const foreignSchemas = [
    ...new Set(
      groups
        .filter((group) => group.kind === 'domain' && foreignDomain(group.source.schema))
        .map((group) => group.source.schema),
    ),
  ].sort()
  const domainsNamespace = (schema: string): string =>
    foreignDomain(schema) ? `domains${foreignSchemas.indexOf(schema) + 1}` : 'domains'
  const inputTypeReference = (group: (typeof groups)[number]): ts.TypeNode =>
    factory.createTypeReferenceNode(
      factory.createQualifiedName(
        identifier(group.kind === 'domain' ? domainsNamespace(group.source.schema) : 'tables'),
        typeName(group.source.name),
      ),
    )
  // A group's validators: the first check that rejects the input, in the order the server checks
  // them, and for a table the same over a complete row.
  const validators = (name: string, kind: 'table' | 'domain'): ts.Statement[] => {
    const suffix = kind === 'domain' ? 'DomainChecks' : 'Checks'
    const evaluations = factory.createCallExpression(
      identifier(
        `evaluate${typeName(name)}${kind === 'domain' ? 'DomainConstraints' : 'Constraints'}`,
      ),
      undefined,
      [row],
    )
    const input = factory.createTypeReferenceNode(`${typeName(name)}CheckInput`)
    const parameter = (type: ts.TypeNode) =>
      factory.createParameterDeclaration(
        undefined,
        undefined,
        row,
        undefined,
        typedInputs ? type : factory.createKeywordTypeNode(ts.SyntaxKind.ObjectKeyword),
      )
    const result = factory.createTypeReferenceNode('CheckValidationResult')
    const returning = (expression: ts.Expression) =>
      factory.createBlock([factory.createReturnStatement(expression)], true)
    const validate = `validate${typeName(name)}${suffix}`
    const statements: ts.Statement[] = [
      factory.createFunctionDeclaration(
        [exportModifier],
        undefined,
        validate,
        undefined,
        [parameter(input)],
        result,
        returning(
          factory.createCallExpression(identifier('checkFirstFailure'), undefined, [evaluations]),
        ),
      ),
    ]
    if (kind !== 'table' || !typedInputs) return statements
    // Every column given, each a value or NULL.
    const complete = `${typeName(name)}CheckRow`
    const key = factory.createTypeReferenceNode('K')
    return [
      ...statements,
      factory.createTypeAliasDeclaration(
        [exportModifier],
        complete,
        undefined,
        factory.createMappedTypeNode(
          undefined,
          factory.createTypeParameterDeclaration(
            undefined,
            'K',
            factory.createTypeOperatorNode(ts.SyntaxKind.KeyOfKeyword, input),
          ),
          undefined,
          factory.createToken(ts.SyntaxKind.MinusToken),
          globalType('Exclude', [
            factory.createIndexedAccessTypeNode(input, key),
            factory.createKeywordTypeNode(ts.SyntaxKind.UndefinedKeyword),
          ]),
          undefined,
        ),
      ),
      factory.createFunctionDeclaration(
        [exportModifier],
        undefined,
        `validate${typeName(name)}Row`,
        undefined,
        [parameter(factory.createTypeReferenceNode(complete))],
        result,
        returning(factory.createCallExpression(identifier(validate), undefined, [row])),
      ),
    ]
  }
  const namedImport = (names: readonly string[], module: string): ts.ImportDeclaration =>
    factory.createImportDeclaration(
      undefined,
      factory.createImportClause(
        true,
        undefined,
        factory.createNamedImports(
          [...new Set(names)]
            .sort()
            .map((name) =>
              factory.createImportSpecifier(false, undefined, factory.createIdentifier(name)),
            ),
        ),
      ),
      factory.createStringLiteral(module),
      undefined,
    )
  const namespaceImport = (name: string, module: string): ts.ImportDeclaration =>
    factory.createImportDeclaration(
      undefined,
      factory.createImportClause(true, undefined, factory.createNamespaceImport(identifier(name))),
      factory.createStringLiteral(module),
      undefined,
    )
  const inputType = (group: (typeof groups)[number]): ts.TypeNode => {
    if (group.kind === 'domain')
      return factory.createTypeLiteralNode([
        factory.createPropertySignature(
          undefined,
          'value',
          factory.createToken(ts.SyntaxKind.QuestionToken),
          factory.createUnionTypeNode([
            inputTypeReference(group),
            factory.createLiteralTypeNode(factory.createNull()),
          ]),
        ),
      ])
    const selected = factory.createTypeReferenceNode('InferSelect', [inputTypeReference(group)])
    return factory.createMappedTypeNode(
      undefined,
      factory.createTypeParameterDeclaration(
        undefined,
        'K',
        factory.createTypeOperatorNode(ts.SyntaxKind.KeyOfKeyword, selected),
        undefined,
      ),
      undefined,
      factory.createToken(ts.SyntaxKind.QuestionToken),
      factory.createUnionTypeNode([
        factory.createIndexedAccessTypeNode(selected, factory.createTypeReferenceNode('K')),
        factory.createLiteralTypeNode(factory.createNull()),
      ]),
      undefined,
    )
  }
  type Emitted = (typeof emitted)[number]
  // What says why an undecided evaluation is so, and which settings it waits on.
  const undecidedBy = ({
    hint,
    absent,
  }: {
    hint: readonly ts.Expression[]
    absent: readonly ts.Expression[]
  }): ts.Expression[] => [
    ...(absent.length > 0 && hint.length === 0 ? [factory.createStringLiteral('')] : hint),
    ...absent,
  ]
  // One check's or partition test's evaluation, as its group compiled it.
  const evaluation = (
    entry: Emitted['entries'][number] | { plan: object },
    entries: Emitted['entries'],
    results: Emitted['results'],
  ): ts.Expression => {
    const index = entries.findIndex((item) => item === entry || item.plan === entry.plan)
    const { owner, plan } = entries[index]!
    const result = results[index]!
    return result.kind === 'supported'
      ? factory.createCallExpression(identifier(result.adapter), undefined, [
          factory.createStringLiteral(owner),
          factory.createStringLiteral(plan.name),
          row,
          factory.createArrayLiteralExpression(
            result.inputs.map((name) => factory.createStringLiteral(name)),
          ),
          factory.createArrowFunction(
            undefined,
            undefined,
            [],
            undefined,
            factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
            result.evaluation,
          ),
          ...undecidedBy(result),
        ])
      : factory.createCallExpression(identifier('checkUnsupported'), undefined, [
          factory.createStringLiteral(owner),
          factory.createStringLiteral(plan.name),
          factory.createStringLiteral(result.reason),
        ])
  }
  const evaluationsCall = (
    items: readonly ts.Expression[],
    label: { domain: ts.Expression } | { relation: string | null },
  ): ts.Expression =>
    factory.createCallExpression(identifier('checkEvaluations'), undefined, [
      factory.createArrayLiteralExpression(items, true),
      factory.createObjectLiteralExpression([
        'domain' in label
          ? factory.createPropertyAssignment('domain', label.domain)
          : factory.createPropertyAssignment(
              'relation',
              label.relation === null
                ? factory.createNull()
                : factory.createStringLiteral(label.relation),
            ),
      ]),
    ])
  const thunk = (body: ts.Expression): ts.Expression =>
    factory.createArrowFunction(
      undefined,
      undefined,
      [],
      undefined,
      factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
      body,
    )
  const catalogTables = options.catalogTables ?? tables
  const tableOf = (relation: { schema: string; name: string }): TableInfo | undefined =>
    catalogTables.find((item) => item.schema === relation.schema && item.name === relation.name)
  // The NOT NULL constraints of a relation a row written to `written` is checked in, each refusing
  // NULL, and passing a value the row leaves to the database where the caller fills it.
  const filled = identifier('filled')
  const kept = identifier('kept')
  const notNullEntries = (relation: TableInfo, written: TableInfo): ts.Expression[] =>
    notNullColumns(relation, domains, written).map((column) =>
      factory.createCallExpression(identifier('checkNotNull'), undefined, [
        row,
        factory.createStringLiteral(`${relation.schema}.${relation.name}`),
        factory.createStringLiteral(column.constraint),
        factory.createStringLiteral(column.name),
        factory.createStringLiteral(column.message),
        factory.createCallExpression(
          factory.createPropertyAccessExpression(filled, 'includes'),
          undefined,
          [factory.createStringLiteral(column.name)],
        ),
      ]),
    )
  // The columns whose value a row written to a table leaves to the database is never NULL in any
  // relation it may be checked in, whether an INSERT computes it or an UPDATE keeps it.
  const alwaysFilled = (written: TableInfo): string[] => {
    const columns = new Map<string, boolean>()
    for (const relation of checkedRelations(written, catalogTables))
      for (const column of notNullColumns(relation, domains, written))
        columns.set(
          column.name,
          (columns.get(column.name) ?? true) && column.computed && column.kept,
        )
    for (const column of written.columns) {
      const info = notNullOnlyDomain(column, domains)
      if (!info) continue
      columns.set(column.name, (columns.get(column.name) ?? true) && info.filled)
    }
    return [...columns].flatMap(([name, always]) => (always ? [name] : []))
  }
  // The checks of a relation a routed row may meet, after its NOT NULL constraints, named by the
  // relation.
  const tableEvaluation = (
    entry: { readonly plan: CatalogCheckPlan },
    entries: Emitted['entries'],
    results: Emitted['results'],
  ): ts.Expression => {
    const rendered = evaluation(entry, entries, results)
    if (!options.parameterReads || !entry.plan.keptPass) return rendered
    const item = entries.find((candidate) => candidate.plan === entry.plan)!
    const allKept = entry.plan.inputs
      .map((name): ts.Expression =>
        factory.createCallExpression(
          factory.createPropertyAccessExpression(kept, 'includes'),
          undefined,
          [factory.createStringLiteral(name)],
        ),
      )
      .reduce((left, right) => factory.createLogicalAnd(left, right))
    const passed = factory.createObjectLiteralExpression([
      factory.createPropertyAssignment('owner', factory.createStringLiteral(item.owner)),
      factory.createPropertyAssignment('constraint', factory.createStringLiteral(entry.plan.name)),
      factory.createPropertyAssignment(
        'result',
        factory.createObjectLiteralExpression([
          factory.createPropertyAssignment('ok', factory.createTrue()),
          factory.createPropertyAssignment('value', factory.createTrue()),
        ]),
      ),
    ])
    return factory.createConditionalExpression(
      allKept,
      factory.createToken(ts.SyntaxKind.QuestionToken),
      passed,
      factory.createToken(ts.SyntaxKind.ColonToken),
      rendered,
    )
  }
  // One check's runtime planning probe, where the check has planning-time constants computed at run time.
  const planningProbe = (
    entry: Emitted['entries'][number] | { plan: object },
    entries: Emitted['entries'],
    results: Emitted['results'],
  ): ts.Expression | null => {
    const index = entries.findIndex((item) => item === entry || item.plan === entry.plan)
    const { owner, plan } = entries[index]!
    const result = results[index]!
    if (result.kind !== 'supported' || !result.planning) return null
    return result.planning.kind === 'supported'
      ? factory.createCallExpression(identifier(result.planning.adapter), undefined, [
          factory.createStringLiteral(owner),
          factory.createStringLiteral(plan.name),
          row,
          factory.createArrayLiteralExpression([]),
          factory.createArrowFunction(
            undefined,
            undefined,
            [],
            undefined,
            factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
            result.planning.evaluation,
          ),
          ...undecidedBy(result.planning),
        ])
      : factory.createCallExpression(identifier('checkUnsupported'), undefined, [
          factory.createStringLiteral(owner),
          factory.createStringLiteral(plan.name),
          factory.createStringLiteral(result.planning.reason),
        ])
  }
  // Order of indices into `list` for planning-stage evaluation: for a table, CHECK name order;
  // for a domain, level order (own domain first, then base domains; dynamic/undecided before
  // static failing within each level).
  const runtimePlanOrder = (
    kind: 'table' | 'domain',
    list: readonly { readonly owner: string; readonly plan: CatalogCheckPlan }[],
  ): number[] => {
    const byPlanName = (a: number, b: number) =>
      Buffer.compare(Buffer.from(list[a]!.plan.name), Buffer.from(list[b]!.plan.name))
    const indices = list.flatMap((item, idx) =>
      plannedFirst(item.plan) || hasRuntimePlanning(item.plan) ? [idx] : [],
    )
    if (kind === 'table') return indices.sort(byPlanName)
    const owners = [...new Set(list.map((item) => item.owner))]
    const ordered: number[] = []
    for (const owner of owners) {
      const own = indices.filter((idx) => list[idx]!.owner === owner).sort(byPlanName)
      ordered.push(
        ...own.filter((idx) => list[idx]!.plan.planning !== 'fails'),
        ...own.filter((idx) => list[idx]!.plan.planning === 'fails'),
      )
    }
    return ordered
  }
  const plannedStageCall = (
    kind: 'table' | 'domain',
    list: readonly { readonly owner: string; readonly plan: CatalogCheckPlan }[],
    entries: Emitted['entries'],
    results: Emitted['results'],
    renderVerdict: (entry: {
      readonly owner: string
      readonly plan: CatalogCheckPlan
    }) => ts.Expression,
    planOnly = false,
  ): ts.Expression => {
    const items = list.map((item) => {
      const probe = hasRuntimePlanning(item.plan) ? planningProbe(item, entries, results) : null
      if (probe) {
        return factory.createObjectLiteralExpression([
          factory.createPropertyAssignment('kind', factory.createStringLiteral('dynamic')),
          factory.createPropertyAssignment('plan', thunk(probe)),
          factory.createPropertyAssignment('run', thunk(renderVerdict(item))),
        ])
      }
      return factory.createObjectLiteralExpression([
        factory.createPropertyAssignment('kind', factory.createStringLiteral('static')),
        factory.createPropertyAssignment(
          'planned',
          plannedFirst(item.plan) ? factory.createTrue() : factory.createFalse(),
        ),
        factory.createPropertyAssignment('run', thunk(renderVerdict(item))),
      ])
    })
    return factory.createCallExpression(identifier('checkPlannedStage'), undefined, [
      factory.createArrayLiteralExpression(items, true),
      factory.createArrayLiteralExpression(
        runtimePlanOrder(kind, list).map((idx) => numberLiteral(idx)),
      ),
      ...(planOnly ? [factory.createTrue()] : []),
    ])
  }
  const routedChecks = (
    routed: CatalogRoutedChecks,
    relation: string,
    written: TableInfo | undefined,
    entries: Emitted['entries'],
    results: Emitted['results'],
  ): ts.Expression => {
    const stored = tableOf(routed.relation)
    const notNulls = stored && written ? notNullEntries(stored, written) : []
    if (routed.checks.some((check) => hasRuntimePlanning(check.plan))) {
      const staged = identifier('staged')
      return factory.createArrowFunction(
        undefined,
        undefined,
        [],
        undefined,
        factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
        factory.createBlock(
          [
            factory.createVariableStatement(
              undefined,
              factory.createVariableDeclarationList(
                [
                  factory.createVariableDeclaration(
                    staged,
                    undefined,
                    undefined,
                    plannedStageCall('table', routed.checks, entries, results, (check) =>
                      tableEvaluation(check, entries, results),
                    ),
                  ),
                ],
                ts.NodeFlags.Const,
              ),
            ),
            factory.createReturnStatement(
              evaluationsCall(
                [
                  ...notNulls,
                  factory.createSpreadElement(
                    factory.createPropertyAccessExpression(staged, 'planning'),
                  ),
                  factory.createSpreadElement(
                    factory.createPropertyAccessExpression(staged, 'verdicts'),
                  ),
                ],
                { relation },
              ),
            ),
          ],
          true,
        ),
      )
    }
    return thunk(
      evaluationsCall(
        [...notNulls, ...routed.checks.map((check) => tableEvaluation(check, entries, results))],
        { relation },
      ),
    )
  }
  const routeLiteral = (
    route: CatalogRoute,
    written: TableInfo | undefined,
    entries: Emitted['entries'],
    results: Emitted['results'],
  ): ts.Expression => {
    const literal = (properties: [string, ts.Expression][]) =>
      factory.createObjectLiteralExpression(
        properties.map(([key, value]) => factory.createPropertyAssignment(key, value)),
        true,
      )
    const node = (route: CatalogRoute): ts.Expression => {
      if (route.kind === 'leaf')
        return literal([
          ['checks', routedChecks(route.checks, route.relation.name, written, entries, results)],
        ])
      if (route.kind === 'rejected')
        return literal([
          [
            'rejected',
            literal([
              ['kind', factory.createStringLiteral('partition')],
              [
                'owner',
                factory.createStringLiteral(`${route.relation.schema}.${route.relation.name}`),
              ],
              ['message', factory.createStringLiteral(route.message)],
            ]),
          ],
        ])
      if (route.kind === 'unknown')
        return literal([
          [
            'unknown',
            thunk(
              literal([
                [
                  'owner',
                  factory.createStringLiteral(`${route.relation.schema}.${route.relation.name}`),
                ],
                ['constraint', factory.createStringLiteral(route.relation.name)],
                [
                  'result',
                  literal([
                    ['ok', factory.createFalse()],
                    [
                      'error',
                      literal([
                        ['kind', factory.createStringLiteral('database')],
                        ['waits', factory.createArrayLiteralExpression([])],
                        ['message', factory.createStringLiteral(unknownRouteMessage(route))],
                      ]),
                    ],
                  ]),
                ],
              ]),
            ),
          ],
        ])
      return literal([
        [
          'keys',
          route.keys?.plan
            ? thunk(evaluation({ plan: route.keys.plan }, entries, results))
            : factory.createNull(),
        ],
        [
          'partitions',
          factory.createArrayLiteralExpression(
            route.partitions.map(({ accepts, route: next }) =>
              factory.createArrayLiteralExpression([
                thunk(
                  accepts.plan
                    ? evaluation({ plan: accepts.plan }, entries, results)
                    : factory.createCallExpression(identifier('checkUnsupported'), undefined, [
                        factory.createStringLiteral(
                          `${accepts.partition.schema}.${accepts.partition.name}`,
                        ),
                        factory.createStringLiteral(accepts.partition.name),
                        factory.createStringLiteral(
                          'The evaluator does not read the partition key of ' +
                            `${route.relation.schema}.${route.relation.name}.`,
                        ),
                      ]),
                ),
                node(next),
              ]),
            ),
            true,
          ),
        ],
        ['otherwise', node(route.otherwise)],
        [
          'undecided',
          route.undecided
            ? literal([
                [
                  'owner',
                  factory.createStringLiteral(
                    `${route.undecided.relation.schema}.${route.undecided.relation.name}`,
                  ),
                ],
                [
                  'constraints',
                  factory.createArrayLiteralExpression(
                    route.undecided.checks.map((check) =>
                      factory.createStringLiteral(check.plan.name),
                    ),
                  ),
                ],
              ])
            : factory.createNull(),
        ],
      ])
    }
    return factory.createCallExpression(identifier('checkRouted'), undefined, [node(route)])
  }
  // Unread columns and NOT NULL-only domain columns of each table group: the server reads every
  // supplied column in column order before any NOT NULL constraint or table CHECK runs.
  let hasColumnUnsupported = false
  let hasDomainNotNullOnly = domains.some(
    (domain) =>
      tables.some((table) => table.columns.some((column) => column.typeOid === domain.oid)) &&
      options.domainNull?.(domain) === 'refuses',
  )
  const unreadStages = new Map<Emitted, Map<string, ts.Expression>>()
  const readUnreadColumn = (
    group: Emitted,
    column: TableInfo['columns'][number],
    ownerName: string,
    relationExpr: ts.Expression,
  ): ts.Expression => {
    const unsupported = () => {
      hasColumnUnsupported = true
      return factory.createCallExpression(identifier('checkColumnUnsupported'), undefined, [
        row,
        factory.createStringLiteral(ownerName),
        relationExpr,
        factory.createStringLiteral(column.name),
        factory.createStringLiteral(column.typeName),
      ])
    }
    if (!rustGroup.source) return unsupported()
    const resolved = resolveColumnCheckType(
      column,
      domains,
      options.enums ?? [],
      options.rangeTypes ?? [],
      options.compositeTypeGraph,
    )
    if (!resolved || !checkRustReadTypes.has(resolved.rustType)) return unsupported()
    const { type, rustType } = resolved
    const typeMod = inputTypeMod(group, column.name)
    const steps = readSteps()
    let rawExpr: ts.Expression | null = null
    if (isArrayLikeType(type) && !isCatalogVectorType(type)) {
      const convert = arrayConverter(type, inputDimensions(group, column.name), typeMod)
      rustInputAdapters.add('checkRustArrayColumn')
      rustInputAdapters.add(convert)
      rawExpr = factory.createCallExpression(identifier('checkRustArrayColumn'), undefined, [
        row,
        factory.createStringLiteral(column.name),
        identifier(convert),
      ])
    } else if (rustType === 'CompositeValue') {
      const convert = compositeConverter(type)
      rustInputAdapters.add('checkRustCompositeColumn')
      rustInputAdapters.add(convert)
      rawExpr = factory.createCallExpression(identifier('checkRustCompositeColumn'), undefined, [
        row,
        factory.createStringLiteral(column.name),
        identifier(convert),
      ])
    } else if (rustType === 'RangeValue' || rustType === 'MultirangeValue') {
      const helper =
        rustType === 'RangeValue' ? 'checkRustRangeColumn' : 'checkRustMultirangeColumn'
      const convert = rustType === 'RangeValue' ? rangeConverter(type) : multirangeConverter(type)
      rustInputAdapters.add(helper)
      rustInputAdapters.add(convert)
      rawExpr = factory.createCallExpression(identifier(helper), undefined, [
        row,
        factory.createStringLiteral(column.name),
        identifier(convert),
      ])
    } else {
      const valueConv = valueConverter(type)
      if (valueConv) {
        rustInputAdapters.add(valueConv)
        rawExpr = helperCall(valueConv, [
          runtimeCall('get', [row, factory.createStringLiteral(column.name)], 'Reflect'),
          factory.createStringLiteral(column.name),
        ])
      } else {
        const helper =
          type === 'pg_catalog.refcursor' && rustType === 'TextValue'
            ? 'checkRustRefcursor'
            : type === 'pg_catalog.name' && rustType === 'TextValue'
              ? 'checkRustName'
              : rustType === 'InternalCharValue'
                ? 'checkRustInternalChar'
                : rustType === 'XidValue'
                  ? 'checkRustXid'
                  : rustType === 'CidValue'
                    ? 'checkRustCid'
                    : rustType === 'Xid8Value'
                      ? 'checkRustXid8'
                      : rustType === 'OidValue'
                        ? 'checkRustOid'
                        : rustType === 'EnumValue'
                          ? 'checkRustEnum'
                          : rustType === 'TextValue'
                            ? 'checkRustText'
                            : scalarAdapters[rustType]
        if (!helper) return unsupported()
        rustInputAdapters.add(helper)
        const inputHelper = {
          Int2Value: 'checkInputInteger',
          Int4Value: 'checkInputInteger',
          Int8Value: 'checkInputInt8',
          BoolValue: 'checkInputBoolean',
          TextValue: 'checkInputText',
          EnumValue: 'checkInputText',
        }[rustType]
        if (inputHelper) inputHelpers.add(inputHelper)
        rawExpr = factory.createCallExpression(identifier(helper), undefined, [
          row,
          factory.createStringLiteral(column.name),
          ...(textAdapters.has(helper) ? textEncoding() : []),
          ...(resolved.enum
            ? [
                factory.createArrayLiteralExpression(
                  resolved.enum.values.map((label) => factory.createStringLiteral(label)),
                ),
              ]
            : []),
        ])
      }
    }
    const modified =
      typeMod >= 0 && !(isArrayLikeType(type) && !isCatalogVectorType(type))
        ? typeModified(type, typeMod, steps.value(rawExpr))
        : rawExpr
    if (modified === null) return unsupported()
    rustInputAdapters.add('checkRustUnreadRead')
    return factory.createCallExpression(identifier('checkRustUnreadRead'), undefined, [
      row,
      factory.createStringLiteral(ownerName),
      relationExpr,
      factory.createStringLiteral(column.name),
      factory.createArrowFunction(
        undefined,
        undefined,
        [],
        undefined,
        factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
        steps.body(modified),
      ),
    ])
  }
  // What a row's column of a domain with CHECKs meets before the row's own: every constraint of the
  // domain, or where a value of the domain is given, those a NULL meets alone.
  const domainStage = (column: ColumnInfo, group: { readonly name: string }): ts.Expression => {
    const evaluated = factory.createCallExpression(identifier('checkColumnDomain'), undefined, [
      row,
      factory.createStringLiteral(column.name),
      identifier(`evaluate${typeName(group.name)}DomainConstraints`),
    ])
    if (!options.parameterReads) return evaluated
    const domain = domains.find((item) => item.oid === column.typeOid)!
    const answer = options.domainNull?.(domain)
    if (answer === 'accepts') return factory.createNull()
    return factory.createConditionalExpression(
      factory.createCallExpression(
        factory.createPropertyAccessExpression(kept, 'includes'),
        undefined,
        [factory.createStringLiteral(column.name)],
      ),
      factory.createToken(ts.SyntaxKind.QuestionToken),
      factory.createNull(),
      factory.createToken(ts.SyntaxKind.ColonToken),
      answer === undefined
        ? evaluated
        : answer === 'refuses'
          ? notNullOnlyStage(column, domain, factory.createNull())
          : factory.createConditionalExpression(
              factory.createStrictEquality(
                factory.createCallExpression(
                  factory.createPropertyAccessExpression(identifier('Reflect'), 'get'),
                  undefined,
                  [row, factory.createStringLiteral(column.name)],
                ),
                factory.createNull(),
              ),
              factory.createToken(ts.SyntaxKind.QuestionToken),
              evaluated,
              factory.createToken(ts.SyntaxKind.ColonToken),
              factory.createNull(),
            ),
    )
  }
  const notNullOnlyStage = (
    column: ColumnInfo,
    domain: DomainInfo,
    read: ts.Expression,
  ): ts.Expression =>
    factory.createCallExpression(identifier('checkDomainNotNullOnly'), undefined, [
      row,
      factory.createStringLiteral(`${domain.schema}.${domain.name}`),
      printedName(domain),
      factory.createStringLiteral(column.name),
      factory.createCallExpression(
        factory.createPropertyAccessExpression(filled, 'includes'),
        undefined,
        [factory.createStringLiteral(column.name)],
      ),
      read,
    ])
  for (const group of emitted) {
    if (group.kind !== 'table') continue
    const written = tableOf(group.source)
    if (!written) continue
    const stages = new Map<string, ts.Expression>()
    const supportedRead = new Set(
      group.results.flatMap((result) => (result.kind === 'supported' ? result.inputs : [])),
    )
    const groupDomains = domainColumns.get(group.name) ?? []
    const ownerName = `${group.source.schema}.${group.source.name}`
    const relationExpr = group.routing
      ? factory.createNull()
      : factory.createStringLiteral(group.source.name)
    for (const column of written.columns) {
      if (groupDomains.some((item) => item.column === column.name)) continue
      const nnDomain = notNullOnlyDomain(column, domains)
      const valueRead =
        supportedRead.has(column.name) || options.parameterReads
          ? null
          : readUnreadColumn(group, column, ownerName, relationExpr)
      if (nnDomain) {
        hasDomainNotNullOnly = true
        const call = notNullOnlyStage(
          column,
          nnDomain.domain,
          valueRead ? thunk(valueRead) : factory.createNull(),
        )
        stages.set(
          column.name,
          options.parameterReads
            ? factory.createConditionalExpression(
                factory.createCallExpression(
                  factory.createPropertyAccessExpression(kept, 'includes'),
                  undefined,
                  [factory.createStringLiteral(column.name)],
                ),
                factory.createToken(ts.SyntaxKind.QuestionToken),
                factory.createNull(),
                factory.createToken(ts.SyntaxKind.ColonToken),
                call,
              )
            : call,
        )
      } else if (valueRead) {
        stages.set(column.name, valueRead)
      }
    }
    unreadStages.set(group, stages)
  }
  const adapterStatements = rustGroup.source
    ? keepWithDependencies(
        [
          ...synthesizedStatements(typescriptRustAdapterSource),
          ...[...converters.values()].flatMap(({ statement }) => (statement ? [statement] : [])),
        ],
        (statement) =>
          (ts.isVariableStatement(statement) &&
            statement.declarationList.declarations.every(
              (declaration) =>
                ts.isIdentifier(declaration.name) && rustInputAdapters.has(declaration.name.text),
            )) ||
          (ts.isFunctionDeclaration(statement) &&
            statement.name &&
            (statement.name.text === 'checkRustOutcome' ||
              statement.name.text === 'checkRustInvalid' ||
              rustInputAdapters.has(statement.name.text) ||
              (['checkRustDate', 'checkRustTimestamptz', 'checkRustNumeric'].includes(
                statement.name.text,
              ) &&
                rustInputAdapters.has('checkRustNullness')))),
      )
    : []
  const rustStatements = adapterStatements
  // The runtime modules beyond the evaluator's public values that the kept adapters call.
  const runtimeModules = new Set<string>()
  const collectModules = (node: ts.Node): void => {
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      [
        '_checkRustOperations',
        '_checkRustRuntime',
        '_checkRustText',
        '_checkRustNumeric',
        '_checkRustUuid',
        '_checkRustDate',
        '_checkRustTime',
        '_checkRustTimetz',
        '_checkRustTimestamp',
        '_checkRustTimestamptz',
        '_checkRustInterval',
        '_checkRustNetwork',
        '_checkRustMacaddr',
        '_checkRustMoney',
        '_checkRustBits',
        '_checkRustGeometry',
        '_checkRustTextSearch',
        '_checkRustXmlCodec',
        '_checkRustJsonCodec',
        '_checkRustJsonpathCodec',
        '_checkRustAclitemCodec',
        '_checkRustPositions',
        '_checkRustChar',
        '_checkRustSnapshots',
        '_checkRustRefcursorCodec',
        '_checkRustVectors',
        '_checkRustArrays',
        '_checkRustRanges',
        '_checkRustComposites',
        '_checkRustOidAliases',
      ].includes(node.expression.text)
    )
      runtimeModules.add(node.expression.text)
    ts.forEachChild(node, collectModules)
  }
  rustStatements.forEach(collectModules)
  // A check's own reads and unread column readers call the runtime too, e.g. for type modifiers.
  for (const group of emitted)
    for (const result of group.results)
      if (result.kind === 'supported') {
        collectModules(result.evaluation)
        if (result.planning?.kind === 'supported') collectModules(result.planning.evaluation)
      }
  for (const stages of unreadStages.values())
    for (const expr of stages.values()) collectModules(expr)
  const available = rustGroup.source ? checkRustCallableNames(rustGroup.source) : null
  const missingCallables = [...readCallables].filter(
    (name) =>
      name.startsWith('sql__') && available && !available.has(name) && !callables.includes(name),
  )
  if (reachedDomains.size || missingCallables.length)
    return renderTypescriptSchemaCheckArtifacts(
      tables,
      domains,
      [...selectedDomains, ...reachedDomains],
      options,
      [...callables, ...new Set(missingCallables)],
    )
  const rustParts: CheckRustParts | null = rustGroupParts
  const rustFiles =
    rustParts && !options.deferRust ? { checks: renderTypescriptEvaluations([rustParts]) } : null
  // A function of an embedded module takes the settings by its name, whatever it reads, since the
  // statements that call it are generated apart from it.
  const declarations = withSettingsParameter(
    [
      ...typescriptSqlRuntime(['EvalValue']),
      ...checkInputStatements(inputHelpers),
      ...(options.resultTypesModuleSpecifier
        ? synthesizedStatements(typescriptCheckEvaluationSource).filter(
            (statement) =>
              !(
                ts.isTypeAliasDeclaration(statement) &&
                typescriptCheckResultTypeNames.includes(statement.name.text)
              ),
          )
        : synthesizedStatements(typescriptCheckEvaluationSource)),
      ...synthesizedStatements(typescriptCheckRowSource),
      ...([...domainColumns.values()].some((columns) => columns.length)
        ? synthesizedStatements(typescriptCheckColumnValueSource)
        : []),
      ...(hasColumnUnsupported
        ? synthesizedStatements(typescriptCheckColumnUnsupportedSource)
        : []),
      ...(hasDomainNotNullOnly
        ? synthesizedStatements(typescriptCheckDomainNotNullOnlySource)
        : []),
      ...(options.parameterReads ? synthesizedStatements(typescriptCheckReadingSource) : []),
      ...(options.parameterDomainReads
        ? synthesizedStatements(typescriptParameterDomainSource)
        : []),
      ...rustStatements,
      ...(typedInputs
        ? groups.map((group) =>
            factory.createTypeAliasDeclaration(
              [exportModifier],
              `${typeName(group.name)}CheckInput`,
              undefined,
              inputType(group),
            ),
          )
        : []),
      ...(emitted.some((group) => group.entries.some((entry) => hasRuntimePlanning(entry.plan)))
        ? synthesizedStatements(typescriptCheckPlannedStageSource)
        : []),
      ...(emitted.some((group) => group.routing)
        ? synthesizedStatements(typescriptCheckRouteSource)
        : []),
      ...emitted.flatMap((group) => {
        const { name, kind, source, routing, checks, entries, results } = group
        const written = kind === 'table' ? tableOf(source) : undefined
        const domain =
          kind === 'domain'
            ? domains.find((item) => item.schema === source.schema && item.name === source.name)!
            : undefined
        // A domain's checks read a value as the domain, which the server names in a violation; a
        // table's are checked in the table, which routing replaces.
        const label =
          domain !== undefined
            ? { domain: printedName(domain) }
            : { relation: routing ? null : source.name }
        const own = entries.slice(0, checks.length)
        const hasDynamicPlan = !routing && own.some((entry) => hasRuntimePlanning(entry.plan))
        const planned = own.findIndex((entry) => !plannedFirst(entry.plan))
        const planning =
          domain !== undefined ? own.slice(0, planned < 0 ? own.length : planned) : []
        // A domain's NOT NULL constraint, whichever domain of its chain declares it, which the
        // server's error names the domain read for.
        const chain: DomainInfo[] = []
        for (
          let layer = domain;
          layer && !chain.includes(layer);
          layer = domains.find((item) => item.oid === layer!.baseTypeOid)
        )
          chain.push(layer)
        const notNullLayer = chain.find((layer) => layer.notNull)
        // The columns whose values the row's results read, in column order, a domain column's with
        // its domain's checks.
        const columnDomains = kind === 'table' ? (domainColumns.get(name) ?? []) : []
        const groupUnread = unreadStages.get(group)
        const columns =
          domain !== undefined
            ? [
                factory.createArrayLiteralExpression([
                  factory.createStringLiteral('value'),
                  factory.createNull(),
                ]),
              ]
            : (written?.columns ?? []).map((column) => {
                const stage = columnDomains.find((item) => item.column === column.name)
                const unreadStage = groupUnread?.get(column.name)
                return factory.createArrayLiteralExpression([
                  factory.createStringLiteral(column.name),
                  stage ? domainStage(column, stage.group) : (unreadStage ?? factory.createNull()),
                ])
              })
        const after = [
          ...(notNullLayer && domain
            ? [
                factory.createCallExpression(identifier('checkNotNull'), undefined, [
                  row,
                  factory.createStringLiteral(`${domain.schema}.${domain.name}`),
                  factory.createStringLiteral('NOT NULL'),
                  factory.createStringLiteral('value'),
                  domainRefusesNull(domain),
                  factory.createFalse(),
                ]),
              ]
            : []),
          ...(routing
            ? [routeLiteral(routing, written, entries, results)]
            : [
                ...(written ? notNullEntries(written, written) : []),
                ...own
                  .slice(planning.length)
                  .map((entry) =>
                    written
                      ? tableEvaluation(entry, entries, results)
                      : evaluation(entry, entries, results),
                  ),
              ]),
        ]
        const entry = `evaluate${typeName(name)}${kind === 'domain' ? 'DomainChecks' : 'Checks'}`
        const inputParameter = factory.createParameterDeclaration(
          undefined,
          undefined,
          row,
          undefined,
          typedInputs
            ? factory.createTypeReferenceNode(`${typeName(name)}CheckInput`)
            : factory.createKeywordTypeNode(ts.SyntaxKind.ObjectKeyword),
        )
        const staged = identifier('staged')
        const ordered = hasDynamicPlan
          ? factory.createBlock(
              [
                factory.createVariableStatement(
                  undefined,
                  factory.createVariableDeclarationList(
                    [
                      factory.createVariableDeclaration(
                        staged,
                        undefined,
                        undefined,
                        plannedStageCall(kind, own, entries, results, (entry) =>
                          written
                            ? tableEvaluation(entry, entries, results)
                            : evaluation(entry, entries, results),
                        ),
                      ),
                    ],
                    ts.NodeFlags.Const,
                  ),
                ),
                factory.createReturnStatement(
                  factory.createCallExpression(identifier('checkReadFirst'), undefined, [
                    evaluationsCall(
                      domain !== undefined
                        ? [
                            factory.createSpreadElement(
                              factory.createPropertyAccessExpression(staged, 'planning'),
                            ),
                          ]
                        : [],
                      label,
                    ),
                    factory.createArrayLiteralExpression(columns, columns.length > 1),
                    evaluationsCall(
                      [
                        ...(notNullLayer && domain
                          ? [
                              factory.createCallExpression(identifier('checkNotNull'), undefined, [
                                row,
                                factory.createStringLiteral(`${domain.schema}.${domain.name}`),
                                factory.createStringLiteral('NOT NULL'),
                                factory.createStringLiteral('value'),
                                domainRefusesNull(domain),
                                factory.createFalse(),
                              ]),
                            ]
                          : []),
                        ...(written ? notNullEntries(written, written) : []),
                        ...(domain === undefined
                          ? [
                              factory.createSpreadElement(
                                factory.createPropertyAccessExpression(staged, 'planning'),
                              ),
                            ]
                          : []),
                        factory.createSpreadElement(
                          factory.createPropertyAccessExpression(staged, 'verdicts'),
                        ),
                      ],
                      label,
                    ),
                  ]),
                ),
              ],
              true,
            )
          : factory.createBlock(
              [
                factory.createReturnStatement(
                  factory.createCallExpression(identifier('checkReadFirst'), undefined, [
                    evaluationsCall(
                      planning.map((entry) => evaluation(entry, entries, results)),
                      label,
                    ),
                    factory.createArrayLiteralExpression(columns, columns.length > 1),
                    evaluationsCall(after, label),
                  ]),
                ),
              ],
              true,
            )
        const constraints = `evaluate${typeName(name)}${kind === 'domain' ? 'DomainConstraints' : 'Constraints'}`
        const returning = (expression: ts.Expression) =>
          factory.createBlock([factory.createReturnStatement(expression)], true)
        const declared = (
          exported: boolean,
          named: string,
          parameters: ts.ParameterDeclaration[],
          body: ts.Block,
        ) =>
          factory.createFunctionDeclaration(
            exported ? [exportModifier] : undefined,
            undefined,
            named,
            undefined,
            parameters,
            factory.createTypeReferenceNode('CheckEvaluations'),
            body,
          )
        const domainPlanHelper =
          domain !== undefined && hasDynamicPlan
            ? [
                declared(
                  false,
                  `evaluate${typeName(name)}DomainPlan`,
                  [],
                  factory.createBlock(
                    [
                      factory.createVariableStatement(
                        undefined,
                        factory.createVariableDeclarationList(
                          [
                            factory.createVariableDeclaration(
                              row,
                              undefined,
                              undefined,
                              factory.createObjectLiteralExpression([]),
                            ),
                          ],
                          ts.NodeFlags.Const,
                        ),
                      ),
                      factory.createReturnStatement(
                        evaluationsCall(
                          [
                            factory.createSpreadElement(
                              factory.createPropertyAccessExpression(
                                plannedStageCall(
                                  'domain',
                                  own,
                                  entries,
                                  results,
                                  (entry) => evaluation(entry, entries, results),
                                  true,
                                ),
                                'planning',
                              ),
                            ),
                          ],
                          label,
                        ),
                      ),
                    ],
                    true,
                  ),
                ),
              ]
            : []
        // The constraints a value or a row meets, in the order the server meets them, NOT NULL
        // ones among them; a table's with the columns its NOT NULL constraints find filled where
        // the row leaves them to the database, as a statement writing the row says, and on its
        // own those whose every value the database gives is not NULL. Its checks alone are those
        // results, NOT NULL ones aside.
        return [
          ...domainPlanHelper,
          ...(written
            ? [
                declared(
                  false,
                  `${entry}Filled`,
                  [
                    inputParameter,
                    factory.createParameterDeclaration(
                      undefined,
                      undefined,
                      // A relation with no NOT NULL column the row may leave out reads none.
                      referencesIdentifier(ordered, filled.text)
                        ? filled
                        : identifier(`_${filled.text}`),
                      undefined,
                      factory.createTypeOperatorNode(
                        ts.SyntaxKind.ReadonlyKeyword,
                        factory.createArrayTypeNode(
                          factory.createKeywordTypeNode(ts.SyntaxKind.StringKeyword),
                        ),
                      ),
                    ),
                    ...(options.parameterReads
                      ? [
                          factory.createParameterDeclaration(
                            undefined,
                            undefined,
                            // One whose checks an UPDATE cannot pass by keeping reads none.
                            referencesIdentifier(ordered, kept.text)
                              ? kept
                              : identifier(`_${kept.text}`),
                            undefined,
                            factory.createTypeOperatorNode(
                              ts.SyntaxKind.ReadonlyKeyword,
                              factory.createArrayTypeNode(
                                factory.createKeywordTypeNode(ts.SyntaxKind.StringKeyword),
                              ),
                            ),
                            factory.createArrayLiteralExpression([]),
                          ),
                        ]
                      : []),
                  ],
                  ordered,
                ),
                declared(
                  true,
                  constraints,
                  [inputParameter],
                  returning(
                    factory.createCallExpression(identifier(`${entry}Filled`), undefined, [
                      row,
                      factory.createArrayLiteralExpression(
                        alwaysFilled(written).map((column) => factory.createStringLiteral(column)),
                      ),
                    ]),
                  ),
                ),
              ]
            : [declared(true, constraints, [inputParameter], ordered)]),
          declared(
            true,
            entry,
            [inputParameter],
            returning(
              factory.createCallExpression(identifier('checkChecksAlone'), undefined, [
                factory.createCallExpression(identifier(constraints), undefined, [row]),
              ]),
            ),
          ),
          ...validators(name, kind),
        ]
      }),
    ],
    options.embedded ? (name) => /^evaluate[A-Z]/u.test(name) : undefined,
  )
  // Which checks of a domain are evaluated. One no part of which is bound is never decided.
  const translations = ({ kind, source, checks, results }: (typeof emitted)[number]) => {
    const domain =
      kind === 'domain'
        ? domains.find((item) => item.schema === source.schema && item.name === source.name)
        : undefined
    const untranslated = checks.flatMap(({ plan }, index): UntranslatedDomainCheck[] => {
      const result = results[index]!
      return result.kind === 'unsupported' || plan.expression.kind === 'uncertain'
        ? [
            {
              constraint: plan.name,
              reason: untranslatedReason(
                plan.expression,
                result.kind === 'unsupported' ? result.reason : undefined,
              ),
            },
          ]
        : []
    })
    const listed = new Set(checks.map(({ owner, plan }) => JSON.stringify([owner, plan.name])))
    return {
      translated: checks.length - untranslated.length,
      untranslated: [
        ...untranslated,
        ...(domain ? unlistedDomainChecks(domainChain(domain), listed) : []),
      ],
    }
  }
  const imports: ts.Statement[] = [
    ...(rustGroup.source
      ? [
          factory.createImportDeclaration(
            undefined,
            factory.createImportClause(
              false,
              undefined,
              factory.createNamespaceImport(identifier('_checkRust')),
            ),
            factory.createStringLiteral(options.rustModuleSpecifier ?? './checks-rust/checks.js'),
          ),
          // The evaluator's constructors and input functions, which converters call as
          // PostgreSQL's input does, the runtime's conversion of text to the server's encoding,
          // and its opaque types, whose payloads their adapters read.
          ...(
            [
              ['_checkRustOperations', typescriptEvaluatorModule('pg_catalog/operations.ts')],
              ['_checkRustRuntime', typescriptEvaluatorModule('checkruntime/runtime.ts')],
              ['_checkRustText', typescriptRuntimeHelpersModule('text-encoding')],
              ['_checkRustNumeric', typescriptRuntimeHelpersModule('numeric-codec')],
              ['_checkRustUuid', typescriptRuntimeHelpersModule('uuid-codec')],
              ['_checkRustDate', typescriptRuntimeHelpersModule('date-codec')],
              ['_checkRustTime', typescriptRuntimeHelpersModule('time-codec')],
              ['_checkRustTimetz', typescriptRuntimeHelpersModule('timetz-codec')],
              ['_checkRustTimestamp', typescriptRuntimeHelpersModule('timestamp-codec')],
              ['_checkRustTimestamptz', typescriptRuntimeHelpersModule('timestamptz-codec')],
              ['_checkRustInterval', typescriptRuntimeHelpersModule('interval-codec')],
              ['_checkRustNetwork', typescriptRuntimeHelpersModule('network-codec')],
              ['_checkRustMacaddr', typescriptRuntimeHelpersModule('macaddr-codec')],
              ['_checkRustMoney', typescriptRuntimeHelpersModule('money-codec')],
              ['_checkRustBits', typescriptRuntimeHelpersModule('bits-codec')],
              ['_checkRustGeometry', typescriptRuntimeHelpersModule('geometry-codec')],
              ['_checkRustTextSearch', typescriptRuntimeHelpersModule('text-search-codec')],
              ['_checkRustXmlCodec', typescriptRuntimeHelpersModule('xml-codec')],
              ['_checkRustJsonCodec', typescriptRuntimeHelpersModule('json-codec')],
              ['_checkRustJsonpathCodec', typescriptRuntimeHelpersModule('jsonpath-codec')],
              ['_checkRustAclitemCodec', typescriptRuntimeHelpersModule('aclitem-codec')],
              ['_checkRustPositions', typescriptRuntimeHelpersModule('position-codec')],
              ['_checkRustChar', typescriptRuntimeHelpersModule('char-codec')],
              ['_checkRustSnapshots', typescriptRuntimeHelpersModule('snapshot-codec')],
              ['_checkRustRefcursorCodec', typescriptRuntimeHelpersModule('refcursor-codec')],
              ['_checkRustArrays', typescriptRuntimeHelpersModule('array-codec')],
              ['_checkRustRanges', typescriptRuntimeHelpersModule('range-codec')],
              ['_checkRustComposites', typescriptRuntimeHelpersModule('composite-codec')],
              ['_checkRustVectors', typescriptRuntimeHelpersModule('vector-codec')],
              ['_checkRustOidAliases', typescriptRuntimeHelpersModule('oid-alias-codec')],
            ] as const
          )
            .filter(([module]) => runtimeModules.has(module))
            .map(([module, specifier]) =>
              factory.createImportDeclaration(
                undefined,
                factory.createImportClause(
                  false,
                  undefined,
                  factory.createNamespaceImport(identifier(module)),
                ),
                factory.createStringLiteral(specifier),
              ),
            ),
        ]
      : []),
    ...(typedInputs && groups.some((group) => group.kind === 'table')
      ? [namedImport(['InferSelect'], '../helpers.js'), namespaceImport('tables', './tables.js')]
      : []),
    ...(typedInputs
      ? [
          ...new Set(
            groups.filter((group) => group.kind === 'domain').map((group) => group.source.schema),
          ),
        ].map((schema) =>
          namespaceImport(
            domainsNamespace(schema),
            foreignDomain(schema) ? domainTypesModule(schema) : './domains.js',
          ),
        )
      : []),
    // The result types every schema's checks share.
    ...(options.resultTypesModuleSpecifier
      ? [
          factory.createImportDeclaration(
            undefined,
            factory.createImportClause(
              true,
              undefined,
              factory.createNamedImports(
                typescriptCheckResultTypeNames.map((name) =>
                  factory.createImportSpecifier(false, undefined, identifier(name)),
                ),
              ),
            ),
            factory.createStringLiteral(options.resultTypesModuleSpecifier),
          ),
          factory.createExportDeclaration(
            undefined,
            true,
            factory.createNamedExports(
              typescriptPublicCheckResultTypeNames.map((name) =>
                factory.createExportSpecifier(false, undefined, name),
              ),
            ),
            factory.createStringLiteral(options.resultTypesModuleSpecifier),
          ),
        ]
      : []),
  ]
  return {
    checks: (options.embedded ? printFile : printUsedFile)([
      ...imports,
      ...declarations.imports,
      ...declarations.statements,
    ]),
    rust: rustFiles?.checks ?? null,
    generated: emitted.flatMap((group) => {
      const name = typeName(group.name)
      const domain = group.kind === 'domain' ? 'Domain' : ''
      const source = `${group.kind === 'domain' ? 'domain' : 'table'} ${group.source.schema}.${group.source.name}`
      return [
        `${name}CheckInput`,
        `${name}CheckRow`,
        `evaluate${name}${domain}Constraints`,
        `evaluate${name}${domain}Checks`,
        `validate${name}${domain}Checks`,
        `validate${name}Row`,
      ].map((generated) => ({ source, generated }))
    }),
    evaluated: emitted.map((group) => ({
      ...translations(group),
      kind: group.kind === 'domain' ? ('domain' as const) : ('table' as const),
      schema: group.source.schema,
      name: group.source.name,
      settings:
        declarations.settings.get(
          `evaluate${typeName(group.name)}${group.kind === 'domain' ? 'Domain' : ''}Constraints`,
        ) ?? [],
    })),
    rustFiles,
    ...(options.deferRust ? { rustParts } : {}),
    undecidedColumns: [...undecidedColumns.values()],
  }
}

// An adapter can call shared helpers, so every function a kept adapter names is kept with it.
const keepWithDependencies = (
  statements: ts.Statement[],
  keep: (statement: ts.Statement) => boolean | undefined,
): ts.Statement[] => {
  const functions = new Map(
    statements.flatMap((statement): (readonly [string, ts.Statement])[] =>
      (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name
        ? [[statement.name.text, statement] as const]
        : ts.isVariableStatement(statement)
          ? statement.declarationList.declarations.flatMap((declaration) =>
              ts.isIdentifier(declaration.name)
                ? [[declaration.name.text, statement] as const]
                : [],
            )
          : [],
    ),
  )
  const kept = new Set(statements.filter(keep))
  const pending = [...kept]
  while (pending.length) {
    const visit = (node: ts.Node): void => {
      const dependency = ts.isIdentifier(node) ? functions.get(node.text) : undefined
      if (dependency && !kept.has(dependency)) {
        kept.add(dependency)
        pending.push(dependency)
      }
      ts.forEachChild(node, visit)
    }
    visit(pending.pop()!)
  }
  return statements.filter((statement) => kept.has(statement))
}

const typescriptRustAdapterSource = `// A value the caller supplied that its declared type rules out is a caller error, not an unknown
// CHECK input, so it rejects instead of evaluating.
function checkRustInvalid(name?: string): never { throw new TypeError(name === undefined ? 'CHECK input holds a malformed value' : 'CHECK input ' + name + ' holds a malformed value') }
// How reading a supplied value fails every check that reads it, before any check runs: with the
// error the server's input raises, or undecided because only the database decides the reading or
// the evaluator does not read the value. Converters return it in place of the value. A value its
// type allows but no driver sends, such as a fractional integer or a lone surrogate in text, fails
// the whole evaluation instead, naming the input. The input whose reading it is, where known, and
// the check of a domain within the value that is false, where that refuses it, with the domain as
// the server's message prints it.
class CheckReadFault {
  readonly failure: CheckFailure | CheckInputError
  readonly input: string | undefined
  readonly check: { readonly owner: string; readonly constraint: string; readonly domain: string } | undefined
  constructor(failure: CheckFailure | CheckInputError, input?: string, check?: { readonly owner: string; readonly constraint: string; readonly domain: string }) {
    this.failure = failure
    this.input = input
    this.check = check
  }
}
function checkRustMalformed(name: string): CheckReadFault {
  return new CheckReadFault({ kind: 'conversion', input: name, message: 'CHECK input ' + name + ' holds a malformed value' })
}
// Text a driver can send holds no lone surrogate, which UTF-8 cannot encode.
function checkRustLoneSurrogate(value: string): boolean {
  return /[\\uD800-\\uDFFF]/u.test(value)
}
function checkRustSqlFault(code: string, message: string): CheckReadFault {
  return new CheckReadFault({ kind: 'sql', code, message })
}
// A domain's check that is false for a part of a value, refusing the value as the server reads it.
function checkRustDomainViolation(domain: string, owner: string, constraint: string): CheckReadFault {
  return new CheckReadFault({ kind: 'sql', code: '23514', message: 'value for domain ' + domain + ' violates check constraint "' + constraint + '"' }, undefined, { owner, constraint, domain })
}
function checkRustErrorFault(error: _checkRust.SqlError): CheckReadFault {
  return checkRustSqlFault(error.state.toString(36).toUpperCase().padStart(5, '0'), _checkRust.sqlErrorMessage(error).message)
}
function checkRustUndecidedFault(name: string, kind: 'database' | 'unsupported'): CheckReadFault {
  return new CheckReadFault(kind === 'database'
    ? { kind: 'database', waits: [], message: 'How the server reads the value given for ' + name + ' depends on the database or the session.' }
    : { kind: 'unsupported', message: 'The evaluator does not read the value given for ' + name + '.' })
}
// A typed value, made by any copy of the runtime package, is read as the value it holds.
function checkRustPlain(value: unknown): unknown {
  return typeof value === 'object' && value !== null && (value as Record<symbol, unknown>)[Symbol.for('pgsid.typed')] === true ? (value as { readonly value: unknown }).value : value
}
// The driver sends an identifier as its decimal text, which the type's input reads as
// uint32in_subr does with a 64-bit strtoul: a negative number down to -2^31 wraps around, and one
// past 2^32 - 1 or below -2^31 is out of range. A value of the identifier's own type is in range;
// a number that is no safe integer is none a driver sends as one.
function checkRustUnsigned32(value: unknown, name: string, type: string): bigint | CheckReadFault {
  if (typeof value !== 'number') return checkRustInvalid(name)
  if (!Number.isSafeInteger(value)) return checkRustMalformed(name)
  if (value < -2147483648 || value > 4294967295) return checkRustOutOfRange(BigInt(value), type)
  return BigInt(value < 0 ? value + 4294967296 : value)
}
function checkRustXid(row: object, name: string): _checkRust.XidValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.xidUnknown()
  if (value === null) return _checkRust.xidNull()
  const read = checkRustUnsigned32(value, name, 'xid')
  return read instanceof CheckReadFault ? read : _checkRust.makeXidValue(read)
}
function checkRustCid(row: object, name: string): _checkRust.CidValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.cidUnknown()
  if (value === null) return _checkRust.cidNull()
  const read = checkRustUnsigned32(value, name, 'cid')
  return read instanceof CheckReadFault ? read : _checkRust.makeCidValue(read)
}
// A byte, a log position, a row's place, a snapshot and a vector are read as a uuid is, by their payloads.
function checkRustInternalChar(row: object, name: string): _checkRust.InternalCharValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.internalCharUnknown()
  if (value === null) return _checkRust.internalCharNull()
  if (_checkRustChar.isChar(value)) return _checkRustChar.wrapChar(value)
  return checkRustInvalid(name)
}
function checkRustPgLsn(row: object, name: string): _checkRust.PgLsnValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.pgLsnUnknown()
  if (value === null) return _checkRust.pgLsnNull()
  if (_checkRustPositions.isPgLsn(value)) return _checkRustPositions.wrapPgLsn(value)
  return checkRustInvalid(name)
}
function checkRustTid(row: object, name: string): _checkRust.TidValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.tidUnknown()
  if (value === null) return _checkRust.tidNull()
  if (_checkRustPositions.isTid(value)) return _checkRustPositions.wrapTid(value)
  return checkRustInvalid(name)
}
function checkRustPgSnapshot(row: object, name: string): _checkRust.SnapshotValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.snapshotUnknown()
  if (value === null) return _checkRust.snapshotNull()
  if (_checkRustSnapshots.isPgSnapshot(value)) return _checkRustSnapshots.wrapSnapshot(value)
  return checkRustInvalid(name)
}
function checkRustTxidSnapshot(row: object, name: string): _checkRust.SnapshotValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.snapshotUnknown()
  if (value === null) return _checkRust.snapshotNull()
  if (_checkRustSnapshots.isTxidSnapshot(value)) return _checkRustSnapshots.wrapSnapshot(value)
  return checkRustInvalid(name)
}
function checkRustInt2vector(row: object, name: string): _checkRust.ArrayValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.arrayUnknown()
  if (value === null) return _checkRust.arrayNull()
  if (_checkRustVectors.isInt2vector(value)) return _checkRustVectors.wrapVector(value)
  return checkRustInvalid(name)
}
function checkRustOidvector(row: object, name: string): _checkRust.ArrayValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.arrayUnknown()
  if (value === null) return _checkRust.arrayNull()
  if (_checkRustVectors.isOidvector(value)) return _checkRustVectors.wrapVector(value)
  return checkRustInvalid(name)
}
// An alias that holds an OID is read as it. One that holds a name is refused where no object can have it,
// and is left to the server otherwise.
function checkRustOidAlias(row: object, name: string, type: string, clientUtf8: boolean, serverEncoding: boolean | 'SQL_ASCII' | 'LATIN1', identifierInput: number): _checkRust.OidValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.oidUnknown()
  if (value === null) return _checkRust.oidNull()
  if (!_checkRustOidAliases.isOidAliasOf(value, type)) return checkRustInvalid(name)
  if (checkRustLoneSurrogate(value.toString())) return checkRustMalformed(name)
  const refused = checkRustTextRefusal(value.toString(), name, clientUtf8, serverEncoding)
  if (refused) return refused
  const read = _checkRustOidAliases.wrapOidAlias(value, identifierInput)
  if (read.kind !== 'Unknown') return read
  return new CheckReadFault({ kind: 'database', waits: [], message: "Which object the value given for " + name + " names is known to the server alone, by its catalog and the session's search_path." }, name)
}
// A jsonpath is sent as its text and read by its payload, and beyond ASCII by the encoding as a document
// is.
function checkRustJsonpath(row: object, name: string, clientUtf8: boolean, serverEncoding: boolean | 'SQL_ASCII' | 'LATIN1'): _checkRust.JsonpathValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.jsonpathUnknown()
  if (value === null) return _checkRust.jsonpathNull()
  if (!_checkRustJsonpathCodec.isJsonpath(value)) return checkRustInvalid(name)
  return checkRustTextRefusal(value.toString(), name, clientUtf8, checkRustCarriedEncoding(serverEncoding, _checkRustJsonpathCodec.jsonpathEncoding(value))) ?? _checkRustJsonpathCodec.wrapJsonpath(value)
}
// An aclitem is sent as its text, which the server's input reads, under the settings of the check and,
// where they have no encoding, the one the value carries.
function checkRustAclitem(row: object, name: string, clientUtf8: boolean, serverEncoding: boolean | 'SQL_ASCII' | 'LATIN1', identifierLimit: number): _checkRust.AclitemValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.aclitemUnknown()
  if (value === null) return _checkRust.aclitemNull()
  if (!_checkRustAclitemCodec.isAclitem(value)) return checkRustInvalid(name)
  if (checkRustLoneSurrogate(value.toString())) return checkRustMalformed(name)
  const encoding = checkRustCarriedEncoding(serverEncoding, _checkRustAclitemCodec.aclitemEncoding(value))
  return checkRustTextRefusal(value.toString(), name, clientUtf8, encoding) ?? _checkRustAclitemCodec.wrapAclitemUnder(value, identifierLimit, encoding)
}
function checkRustRangeColumn(row: object, name: string, convert: (value: unknown, name: string) => _checkRust.RangeValue | CheckReadFault): _checkRust.RangeValue | CheckReadFault {
  const value = Reflect.get(row, name)
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.rangeUnknown()
  if (value === null) return _checkRust.rangeNull()
  return convert(value, name)
}
// The evaluator's form of a range is made by its constructor, which orders and canonicalizes the bounds of
// one not checked before as range_in does. It is made once for each reader of the bounds, under the settings
// they were read under.
function checkRustPublicRange(value: unknown, name: string, typeName: string, elementType: string, kind: number, support: _checkRust.RangeSupport, labels: string, count: number, bound: (value: unknown, name: string) => _checkRust.ArrayElement | CheckReadFault, profile: _checkRust.RangeBoundContext | null, held?: string, settings?: unknown): _checkRust.RangeValue | CheckReadFault {
  if (!_checkRustRanges.isRange(value)) return checkRustInvalid(name)
  const make = (): { form: _checkRust.RangeValue | CheckReadFault; kept: boolean } => {
    const range = _checkRustRanges.rangeParts(value)
    const none: _checkRust.ArrayElement = { kind: 'Null' }
    if (range.empty) {
      const form = profile ? _checkRust.rangeFromTypedBounds(typeName, elementType, kind, true, false, false, none, none, support, '', -1, profile)
        : labels ? _checkRust.rangeFromDefinedBounds(typeName, elementType, kind, true, false, false, none, none, support, labels, count) : _checkRust.rangeFromProfiledBounds(typeName, elementType, kind, true, false, false, none, none, support)
      return { form, kept: true }
    }
    const parts = checkRustParts(name)
    const cell = (item: unknown): _checkRust.ArrayElement => (item === null ? none : parts.read(bound(item, name)))
    const lower = cell(range.lower)
    const upper = cell(range.upper)
    const failure = parts.done()
    if (failure) return { form: failure, kept: false }
    const flags = _checkRust.makeTextValue((range.lowerInclusive ? '[' : '(') + (range.upperInclusive ? ']' : ')'))
    const form = profile ? _checkRustOperations.rangeConstructTyped(typeName, elementType, kind, lower, upper, flags, support, '', -1, profile)
      : labels ? _checkRustOperations.rangeConstructDefined(typeName, elementType, kind, lower, upper, flags, support, labels, count) : _checkRustOperations.rangeConstructWithSupport(typeName, elementType, kind, lower, upper, flags, support)
    return { form, kept: true }
  }
  return held === undefined ? make().form : _checkRustRanges.rangeForm(value, held, settings, make)
}
function checkRustMultirangeColumn(row: object, name: string, convert: (value: unknown, name: string) => _checkRust.MultirangeValue | CheckReadFault): _checkRust.MultirangeValue | CheckReadFault {
  const value = Reflect.get(row, name)
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.multirangeUnknown()
  if (value === null) return _checkRust.multirangeNull()
  return convert(value, name)
}
// The evaluator's multirange constructor sorts, drops empty ranges and merges as multirange_in does.
function checkRustPublicMultirange(value: unknown, name: string, typeName: string, rangeType: string, elementType: string, kind: number, support: _checkRust.RangeSupport, range: (value: unknown, name: string) => _checkRust.RangeValue | CheckReadFault, held?: string, settings?: unknown): _checkRust.MultirangeValue | CheckReadFault {
  if (!_checkRustRanges.isMultirange(value)) return checkRustInvalid(name)
  const make = (): { form: _checkRust.MultirangeValue | CheckReadFault; kept: boolean } => {
    let members = _checkRust.makeArrayArguments(rangeType, 42)
    const parts = checkRustParts(name)
    for (const item of value.ranges) {
      const span = range(item, name)
      members = _checkRust.appendArrayArgument(members, parts.read(span instanceof CheckReadFault ? span : _checkRust.arrayElementFromRange(span)))
    }
    const failure = parts.done()
    if (failure) return { form: failure, kept: false }
    return { form: _checkRustOperations.multirangeConstructArrayWithSupport(_checkRust.finishArrayConstructor(members), typeName, rangeType, elementType, kind, support), kept: true }
  }
  return held === undefined ? make().form : _checkRustRanges.rangeForm(value, held, settings, make)
}
// The server reads a supplied value before any check runs: a value its input rejects fails every
// check that reads it, and one whose reading is undecided leaves each of them undecided.
function checkRustRead<T extends { kind: string }>(row: object, name: string, value: T | CheckReadFault): T | CheckReadFault {
  if (value instanceof CheckReadFault) return value.input === undefined ? new CheckReadFault(value.failure, name, value.check) : value
  if (value.kind === 'Error') return new CheckReadFault(checkRustErrorFault((value as unknown as { value: _checkRust.SqlError }).value).failure, name)
  if ((value.kind === 'Unknown' || value.kind === 'Unimplemented') && Object.hasOwn(row, name) && Reflect.get(row, name) !== undefined) return new CheckReadFault(checkRustUndecidedFault(name, value.kind === 'Unknown' ? 'database' : 'unsupported').failure, name)
  return value
}
// Reads an unread column's supplied non-null value: reports any conversion, SQL, or undecided
// reading fault at the column's position, and emits nothing when the value reads cleanly.
function checkRustUnreadRead(row: object, owner: string, relation: string | null, name: string, read: () => { readonly kind: string } | CheckReadFault): CheckEvaluations {
  if (!Object.hasOwn(row, name)) return { ok: true, value: [] }
  const raw = Reflect.get(row, name)
  if (raw === undefined || raw === null) return { ok: true, value: [] }
  const checked = checkRustRead(row, name, read())
  if (!(checked instanceof CheckReadFault)) return { ok: true, value: [] }
  if (checked.failure.kind === 'conversion') return { ok: false, error: checked.failure }
  return { ok: true, value: [{ owner, constraint: '', result: { ok: false, error: checked.failure }, read: name, relation }] }
}
// A part of the wrong shape is a type error before anything is sent, so every part is converted
// and its shape checked. The server then reads the parts in order: the first part its input
// rejects fails the whole value, and an undecided part leaves it undecided, since that part may be
// the one rejected; it names the input the value is read for.
function checkRustParts(name: string) {
  let failure: CheckReadFault | undefined
  // A part no driver sends leaves nothing to send, ahead of any part the server would read.
  const fail = (fault: CheckReadFault) => {
    if (failure === undefined || (fault.failure.kind === 'conversion' && failure.failure.kind !== 'conversion')) failure = fault
  }
  return {
    fail,
    read(part: _checkRust.ArrayElement | CheckReadFault): _checkRust.ArrayElement {
      if (part instanceof CheckReadFault) {
        fail(part)
        return { kind: 'Unknown' }
      }
      if (part.kind === 'Error') fail(checkRustErrorFault(part.value))
      else if (part.kind === 'Unknown') fail(checkRustUndecidedFault(name, 'database'))
      else if (part.kind === 'Unimplemented') fail(checkRustUndecidedFault(name, 'unsupported'))
      return part
    },
    done(): CheckReadFault | undefined {
      return failure
    },
  }
}
// The domain's checks come in the order the server meets them. The leading planned ones may fail
// while the server plans them, which it does on its first read of a value of the domain, before the
// base type's input and the NOT NULL constraint; the rest decide the value after those.
function checkRustDomainCell(value: unknown, name: string, domain: string, notNull: boolean, base: (value: unknown, name: string) => _checkRust.ArrayElement | CheckReadFault, evaluate: (() => CheckEvaluations) | null, planned: number, plan?: () => CheckEvaluations): _checkRust.ArrayElement | CheckReadFault {
  const element = base(value, name)
  if (element instanceof CheckReadFault && element.failure.kind === 'conversion') return element
  if (plan !== undefined) {
    const plannedEval = plan()
    if (!plannedEval.ok) return checkRustMalformed(name)
    for (const { owner, constraint, result } of plannedEval.value) {
      if (!result.ok) return result.error.kind === 'sql' ? new CheckReadFault(result.error) : checkRustUndecidedFault(name, result.error.kind)
      if (result.value === false) return checkRustDomainViolation(domain, owner, constraint)
    }
  }
  let results: readonly CheckEvaluation[] | undefined
  const first = (from: number, to: number): CheckReadFault | undefined => {
    if (results === undefined) {
      const evaluated = evaluate?.() ?? { ok: true, value: [] }
      if (!evaluated.ok) return checkRustMalformed(name)
      results = evaluated.value
    }
    for (const { owner, constraint, result } of results.slice(from, to)) {
      if (!result.ok) return result.error.kind === 'sql' ? new CheckReadFault(result.error) : checkRustUndecidedFault(name, result.error.kind)
      if (result.value === false) return checkRustDomainViolation(domain, owner, constraint)
    }
    return undefined
  }
  const failedPlanning = plan === undefined && planned > 0 ? first(0, planned) : undefined
  if (failedPlanning) return failedPlanning
  if (element instanceof CheckReadFault) return element
  if (value === null && notNull) return checkRustSqlFault('23502', 'domain ' + domain + ' does not allow null values')
  return first(plan === undefined ? planned : 0, Infinity) ?? element
}
// Values of types whose conversion is not built: a well-formed value is one the evaluator does not
// read.
function checkRustUnsupportedElement(): _checkRust.ArrayElement {
  return { kind: 'Unimplemented' }
}
function checkRustUnsupportedArray(value: unknown, name: string): _checkRust.ArrayValue {
  return _checkRustArrays.isArray(value) ? { kind: 'Unimplemented' } : checkRustInvalid(name)
}
function checkRustUnsupportedRange(value: unknown, name: string): _checkRust.RangeValue {
  return _checkRustRanges.isRange(value) ? { kind: 'Unimplemented' } : checkRustInvalid(name)
}
function checkRustUnsupportedMultirange(value: unknown, name: string): _checkRust.MultirangeValue {
  return _checkRustRanges.isMultirange(value) ? { kind: 'Unimplemented' } : checkRustInvalid(name)
}
function checkRustUnsupportedComposite(value: unknown, name: string): _checkRust.CompositeValue {
  return _checkRustComposites.compositeOfAny(value) ? { kind: 'Unimplemented' } : checkRustInvalid(name)
}
function checkRustCompositeColumn(row: object, name: string, convert: (value: unknown, name: string) => _checkRust.CompositeValue | CheckReadFault): _checkRust.CompositeValue | CheckReadFault {
  const value = Reflect.get(row, name)
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.compositeUnknown()
  if (value === null) return _checkRust.compositeNull()
  return convert(value, name)
}
// A composite is made by its type's constructor, or by a query that read it, under the type's modifiers. The
// evaluator's form of it is made once for each reader of its fields, under the settings they were read under.
function checkRustPublicComposite(value: unknown, name: string, type: string, typeName: string, convert: readonly ((value: unknown, name: string) => _checkRust.ArrayElement | CheckReadFault)[], plan: () => _checkRust.CompositeTypePlan, held?: string, settings?: unknown): _checkRust.CompositeValue | CheckReadFault {
  if (!_checkRustComposites.isComposite(value, type)) return checkRustInvalid(name)
  const make = (): { form: _checkRust.CompositeValue | CheckReadFault; kept: boolean } => {
    let composite = _checkRust.makeCompositeFields(typeName)
    const parts = checkRustParts(name)
    for (const [index, item] of _checkRustComposites.compositeValues(value).entries())
      composite = _checkRust.appendCompositeField(composite, parts.read(convert[index]!(item, name)))
    const failure = parts.done()
    return failure ? { form: failure, kept: false } : { form: _checkRust.compositeFromCoercedPlan(composite, plan()), kept: true }
  }
  return held === undefined ? make().form : _checkRustComposites.compositeForm(value, held, settings, make)
}
function checkRustArrayColumn(row: object, name: string, convert: (value: unknown, name: string) => _checkRust.ArrayValue | CheckReadFault): _checkRust.ArrayValue | CheckReadFault {
  const value = Reflect.get(row, name)
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.arrayUnknown()
  if (value === null) return _checkRust.arrayNull()
  return convert(value, name)
}
// An array has one of the dimension counts its column declares, or none. The evaluator's form of it
// is made once for each reader of its elements, under the settings they were read under.
function checkRustPublicArray(value: unknown, name: string, elementType: string, kind: number, element: (value: unknown, name: string) => _checkRust.ArrayElement | CheckReadFault, dimensions: readonly number[], held?: string, settings?: unknown): _checkRust.ArrayValue | CheckReadFault {
  if (!_checkRustArrays.isArray(value) || (value.dimensionCount !== 0 && !dimensions.includes(value.dimensionCount))) return checkRustInvalid(name)
  const make = (): { form: _checkRust.ArrayValue | CheckReadFault; kept: boolean } => {
    const array = _checkRustArrays.arrayPartsOf(value)
    const parts = checkRustParts(name)
    let args = _checkRust.makeArrayArguments(elementType, kind)
    for (const { lower, length } of array.dimensions) args = _checkRust.appendArrayDimension(args, lower, length)
    for (const cell of array.elements) args = _checkRust.appendArrayArgument(args, parts.read(element(cell, name)))
    const fault = parts.done()
    return fault ? { form: fault, kept: false } : { form: _checkRust.finishArrayArguments(args), kept: true }
  }
  return held === undefined ? make().form : _checkRustArrays.arrayForm(value, held, settings, make)
}
function checkRustXid8(row: object, name: string): _checkRust.Xid8Value | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.xid8Unknown()
  if (value === null) return _checkRust.xid8Null()
  if (typeof value !== 'bigint') return checkRustInvalid(name)
  // The driver sends the decimal text, which xid8 input reads as strtou64 does: a negative number
  // as its unsigned negation, and one whose magnitude passes 2^64 - 1 as out of range. The runtime
  // keeps the identifier's 64 bits as a signed integer.
  if (value < -18446744073709551615n || value > 18446744073709551615n) return checkRustOutOfRange(value, 'xid8')
  return _checkRust.makeXid8Bits(BigInt.asIntN(64, value))
}
function checkRustOid(row: object, name: string): _checkRust.OidValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.oidUnknown()
  if (value === null) return _checkRust.oidNull()
  const read = checkRustUnsigned32(value, name, 'oid')
  return read instanceof CheckReadFault ? read : _checkRust.makeOidValue(read)
}
// Geometric values are read as a uuid is, by their payloads.
function checkRustPoint(row: object, name: string): _checkRust.PointValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.pointUnknown()
  if (value === null) return _checkRust.pointNull()
  if (_checkRustGeometry.isPoint(value)) return _checkRustGeometry.wrapPoint(value)
  return checkRustInvalid(name)
}
function checkRustLine(row: object, name: string): _checkRust.LineValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.lineUnknown()
  if (value === null) return _checkRust.lineNull()
  if (_checkRustGeometry.isLine(value)) return _checkRustGeometry.wrapLine(value)
  return checkRustInvalid(name)
}
function checkRustLseg(row: object, name: string): _checkRust.LsegValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.lsegUnknown()
  if (value === null) return _checkRust.lsegNull()
  if (_checkRustGeometry.isLseg(value)) return _checkRustGeometry.wrapLseg(value)
  return checkRustInvalid(name)
}
function checkRustBox(row: object, name: string): _checkRust.BoxValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.boxUnknown()
  if (value === null) return _checkRust.boxNull()
  if (_checkRustGeometry.isBox(value)) return _checkRustGeometry.wrapBox(value)
  return checkRustInvalid(name)
}
function checkRustPath(row: object, name: string): _checkRust.PathValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.pathUnknown()
  if (value === null) return _checkRust.pathNull()
  if (_checkRustGeometry.isPath(value)) return _checkRustGeometry.wrapPath(value)
  return checkRustInvalid(name)
}
function checkRustPolygon(row: object, name: string): _checkRust.PolygonValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.polygonUnknown()
  if (value === null) return _checkRust.polygonNull()
  if (_checkRustGeometry.isPolygon(value)) return _checkRustGeometry.wrapPolygon(value)
  return checkRustInvalid(name)
}
// A circle is read by its payload too, but for one the server holds and its input refuses.
function checkRustCircle(row: object, name: string): _checkRust.CircleValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.circleUnknown()
  if (value === null) return _checkRust.circleNull()
  if (!_checkRustGeometry.isCircle(value)) return checkRustInvalid(name)
  const refused = _checkRustGeometry.circleRefusal(value)
  return refused === null ? _checkRustGeometry.wrapCircle(value) : checkRustSqlFault('22P02', refused)
}
// Times are read as a uuid is, by their payloads.
function checkRustTime(row: object, name: string): _checkRust.TimeValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.timeUnknown()
  if (value === null) return _checkRust.timeNull()
  if (_checkRustTime.isTime(value)) return _checkRustTime.wrapTime(value)
  return checkRustInvalid(name)
}
function checkRustTimetz(row: object, name: string): _checkRust.TimetzValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.timetzUnknown()
  if (value === null) return _checkRust.timetzNull()
  if (_checkRustTimetz.isTimetz(value)) return _checkRustTimetz.wrapTimetz(value)
  return checkRustInvalid(name)
}
function checkRustInterval(row: object, name: string): _checkRust.IntervalValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.intervalUnknown()
  if (value === null) return _checkRust.intervalNull()
  if (_checkRustInterval.isInterval(value)) return _checkRustInterval.wrapInterval(value)
  return checkRustInvalid(name)
}
function checkRustFloat4(row: object, name: string): _checkRust.Float4Value {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.float4Unknown()
  if (value === null) return _checkRust.float4Null()
  if (typeof value !== 'number') return checkRustInvalid(name)
  if (Number.isNaN(value)) return { kind: 'UnspecifiedNan' }
  // Any other number is sent as its shortest text, which the server rounds to a real.
  return Math.fround(value) === value ? _checkRust.makeFloat4Value(value) : _checkRustOperations.float4FromText(_checkRust.makeTextValue(String(value)))
}
function checkRustFloat8(row: object, name: string): _checkRust.Float8Value {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.float8Unknown()
  if (value === null) return _checkRust.float8Null()
  if (typeof value === 'number') return Number.isNaN(value) ? { kind: 'UnspecifiedNan' } : _checkRust.makeFloat8Value(value)
  return checkRustInvalid(name)
}
// A bit and a varbit are read as a uuid is, by their payloads.
function checkRustBit(row: object, name: string): _checkRust.BitValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.bitUnknown()
  if (value === null) return _checkRust.bitNull()
  if (_checkRustBits.isBit(value)) return _checkRustBits.wrapBit(value)
  if (_checkRustBits.isVarbit(value)) return _checkRustBits.wrapVarbit(value)
  return checkRustInvalid(name)
}
function checkRustBytea(row: object, name: string): _checkRust.ByteaValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.byteaUnknown()
  if (value === null) return _checkRust.byteaNull()
  if (!(value instanceof Uint8Array)) return checkRustInvalid(name)
  return { kind: 'Value', value }
}
// An inet and a cidr are read as a uuid is, by their payloads.
function checkRustNetwork(row: object, name: string): _checkRust.NetworkValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.networkUnknown()
  if (value === null) return _checkRust.networkNull()
  if (_checkRustNetwork.isInet(value)) return _checkRustNetwork.wrapInet(value)
  if (_checkRustNetwork.isCidr(value)) return _checkRustNetwork.wrapCidr(value)
  return checkRustInvalid(name)
}
// A uuid holds the evaluator's payload, which the check reads as it is. A uuid made by another copy
// of the runtime package is not one this copy reads.
function checkRustUuid(row: object, name: string): _checkRust.UuidValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.uuidUnknown()
  if (value === null) return _checkRust.uuidNull()
  if (_checkRustUuid.isUuid(value)) return _checkRustUuid.wrapUuid(value)
  return checkRustInvalid(name)
}
function checkRustMacaddr(row: object, name: string): _checkRust.MacaddrValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.macaddrUnknown()
  if (value === null) return _checkRust.macaddrNull()
  if (_checkRustMacaddr.isMacaddr(value)) return _checkRustMacaddr.wrapMacaddr(value)
  return checkRustInvalid(name)
}
function checkRustMacaddr8(row: object, name: string): _checkRust.Macaddr8Value | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.macaddr8Unknown()
  if (value === null) return _checkRust.macaddr8Null()
  if (_checkRustMacaddr.isMacaddr8(value)) return _checkRustMacaddr.wrapMacaddr8(value)
  return checkRustInvalid(name)
}
function checkRustMoney(row: object, name: string): _checkRust.MoneyValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.moneyUnknown()
  if (value === null) return _checkRust.moneyNull()
  if (_checkRustMoney.isMoney(value)) return _checkRustMoney.wrapMoney(value)
  return checkRustInvalid(name)
}
// A numeric is read as a uuid is, by its payload.
function checkRustNumeric(row: object, name: string): _checkRust.NumericValue {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.numericUnknown()
  if (value === null) return _checkRust.numericNull()
  if (_checkRustNumeric.isNumeric(value)) return _checkRustNumeric.wrapNumeric(value)
  return checkRustInvalid(name)
}
// A date is read by its payload too, but for one the server holds and its input refuses.
function checkRustDate(row: object, name: string): _checkRust.DateValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.dateUnknown()
  if (value === null) return _checkRust.dateNull()
  if (!_checkRustDate.isDate(value)) return checkRustInvalid(name)
  const refused = _checkRustDate.dateRefusal(value)
  return refused === null ? _checkRustDate.wrapDate(value) : checkRustSqlFault('22008', refused)
}
// A timestamp and a timestamptz are read as a date is.
function checkRustTimestamp(row: object, name: string): _checkRust.TimestampValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.timestampUnknown()
  if (value === null) return _checkRust.timestampNull()
  if (!_checkRustTimestamp.isTimestamp(value)) return checkRustInvalid(name)
  const refused = _checkRustTimestamp.timestampRefusal(value)
  return refused === null ? _checkRustTimestamp.wrapTimestamp(value) : checkRustSqlFault('22008', refused)
}
function checkRustTimestamptz(row: object, name: string): _checkRust.TimestamptzValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.timestamptzUnknown()
  if (value === null) return _checkRust.timestamptzNull()
  if (!_checkRustTimestamptz.isTimestamptz(value)) return checkRustInvalid(name)
  const refused = _checkRustTimestamptz.timestamptzRefusal(value)
  return refused === null ? _checkRustTimestamptz.wrapTimestamptz(value) : checkRustSqlFault('22008', refused)
}
// A number that is no safe integer is none a driver sends as an integer; another value is a type
// error.
function checkRustInteger(value: unknown, name: string): CheckReadFault {
  return typeof value === 'number' ? checkRustMalformed(name) : checkRustInvalid(name)
}
// The driver sends an integer as its decimal text, which the type's input rejects outside its range.
function checkRustOutOfRange(value: bigint, type: string): CheckReadFault {
  return checkRustSqlFault('22003', 'value "' + value + '" is out of range for type ' + type)
}
function checkRustInt2(row: object, name: string): _checkRust.Int2Value | CheckReadFault {
  const input = checkInputInteger(row, name)
  if (!input.certain) return Object.hasOwn(row, name) && Reflect.get(row, name) !== undefined ? checkRustInteger(Reflect.get(row, name), name) : _checkRust.int2Unknown()
  if (input.value === null) return _checkRust.int2Null()
  if (input.value < -32768n || input.value > 32767n) return checkRustOutOfRange(input.value, 'smallint')
  return _checkRust.makeInt2Value(Number(input.value))
}
function checkRustInt4(row: object, name: string): _checkRust.Int4Value | CheckReadFault {
  const input = checkInputInteger(row, name)
  if (!input.certain) return Object.hasOwn(row, name) && Reflect.get(row, name) !== undefined ? checkRustInteger(Reflect.get(row, name), name) : _checkRust.int4Unknown()
  if (input.value === null) return _checkRust.int4Null()
  if (input.value < -2147483648n || input.value > 2147483647n) return checkRustOutOfRange(input.value, 'integer')
  return _checkRust.makeInt4Value(Number(input.value))
}
function checkRustInt8(row: object, name: string): _checkRust.Int8Value | CheckReadFault {
  const input = checkInputInt8(row, name)
  if (!input.certain) return Object.hasOwn(row, name) && Reflect.get(row, name) !== undefined ? checkRustInvalid(name) : _checkRust.int8Unknown()
  if (input.value === null) return _checkRust.int8Null()
  if (input.value < -9223372036854775808n || input.value > 9223372036854775807n) return checkRustOutOfRange(input.value, 'bigint')
  return _checkRust.makeInt8Value(input.value)
}
// The server converts the text a driver sends from the client's encoding before any input function
// reads it, and refuses some there. Where the encodings decide the text, its reading is undecided,
// naming the settings that would decide it.
function checkRustTextRefusal(value: string, name: string, clientUtf8: boolean, serverEncoding: boolean | 'SQL_ASCII' | 'LATIN1'): CheckReadFault | undefined {
  const refused = _checkRustText.encodedBytesRefusal(value, clientUtf8, serverEncoding)
  if (refused) return checkRustSqlFault(refused.code, refused.message)
  const nul = value.indexOf(String.fromCharCode(0))
  const beyond = /[^\\u0000-\\u007f]/u.test(nul < 0 ? value : value.slice(0, nul))
  if (refused === undefined) return checkRustEncodingFault(name, clientUtf8, serverEncoding !== false || !beyond)
  if (!beyond || typeof serverEncoding === 'boolean') return undefined
  return new CheckReadFault({ kind: 'unsupported', message: 'The evaluator does not evaluate non-ASCII text under server encoding ' + serverEncoding + '.' }, name)
}
// A reading the client and server encodings decide, waiting on the ones not known to be UTF8 that
// would decide it.
function checkRustEncodingFault(name: string, clientUtf8: boolean, serverUtf8: boolean): CheckReadFault {
  const waits = [...(clientUtf8 ? [] : ['clientEncoding']), ...(serverUtf8 ? [] : ['serverEncoding'])]
  return new CheckReadFault({ kind: 'database', waits, message: 'How the server converts the text given for ' + name + ' depends on the ' + (clientUtf8 ? 'server encoding' : serverUtf8 ? 'client encoding' : 'client and server encodings') + ', which ' + (clientUtf8 || serverUtf8 ? 'is' : 'are') + ' not known to be UTF8.' }, name)
}
function checkRustName(row: object, name: string, clientUtf8: boolean, serverUtf8: boolean | 'SQL_ASCII' | 'LATIN1'): _checkRust.TextValue | CheckReadFault {
  if (!Object.hasOwn(row, name) || Reflect.get(row, name) === undefined) return _checkRust.textUnknown()
  const raw = Reflect.get(row, name)
  if (raw === null) return _checkRust.textNull()
  if (typeof raw !== 'string') return checkRustInvalid(name)
  if (checkRustLoneSurrogate(raw)) return checkRustMalformed(name)
  return checkRustTextRefusal(raw, name, clientUtf8, serverUtf8) ?? _checkRust.makeNameTextValue(raw)
}
function checkRustRefcursor(row: object, name: string, clientUtf8: boolean, serverUtf8: boolean | 'SQL_ASCII' | 'LATIN1'): _checkRust.TextValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.textUnknown()
  if (value === null) return _checkRust.textNull()
  if (!_checkRustRefcursorCodec.isRefcursor(value)) return checkRustInvalid(name)
  if (checkRustLoneSurrogate(value.name)) return checkRustMalformed(name)
  return checkRustTextRefusal(value.name, name, clientUtf8, serverUtf8) ?? _checkRust.makeRefcursorTextValue(value.name)
}
function checkRustText(row: object, name: string, clientUtf8: boolean, serverUtf8: boolean | 'SQL_ASCII' | 'LATIN1'): _checkRust.TextValue | CheckReadFault {
  const input = checkInputText(row, name)
  if (!input.certain) return Object.hasOwn(row, name) && Reflect.get(row, name) !== undefined ? checkRustInvalid(name) : _checkRust.textUnknown()
  if (input.value === null) return _checkRust.textNull()
  if (checkRustLoneSurrogate(input.value)) return checkRustMalformed(name)
  return checkRustTextRefusal(input.value, name, clientUtf8, serverUtf8) ?? _checkRust.makeTextValue(input.value)
}
// A text search value is sent as its text and read by its payload. The server's encoding decides both
// beyond ASCII: the settings', or where they have none, the one the value carries. Where the two
// differ, the value is not read here.
function checkRustTsvector(row: object, name: string, clientUtf8: boolean, serverEncoding: boolean | 'SQL_ASCII' | 'LATIN1'): _checkRust.TsvectorValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.tsvectorUnknown()
  if (value === null) return _checkRust.tsvectorNull()
  if (!_checkRustTextSearch.isTsvector(value)) return checkRustInvalid(name)
  const refused = checkRustTextRefusal(value.toString(), name, clientUtf8, checkRustCarriedEncoding(serverEncoding, _checkRustTextSearch.tsvectorEncoding(value)))
  if (refused) return refused
  const sent = _checkRustTextSearch.sentTsvector(value)
  return sent.kind === 'Error' ? checkRustErrorFault(sent.value) : sent.kind === 'Unknown' ? checkRustEncodingFault(name, clientUtf8, false) : sent
}
function checkRustTsquery(row: object, name: string, clientUtf8: boolean, serverEncoding: boolean | 'SQL_ASCII' | 'LATIN1'): _checkRust.TsqueryValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.tsqueryUnknown()
  if (value === null) return _checkRust.tsqueryNull()
  if (!_checkRustTextSearch.isTsquery(value)) return checkRustInvalid(name)
  const refused = checkRustTextRefusal(value.toString(), name, clientUtf8, checkRustCarriedEncoding(serverEncoding, _checkRustTextSearch.tsqueryEncoding(value)))
  if (refused) return refused
  const sent = _checkRustTextSearch.sentTsquery(value)
  return sent.kind === 'Error' ? checkRustErrorFault(sent.value) : sent.kind === 'Unknown' ? checkRustEncodingFault(name, clientUtf8, false) : sent
}
// An xml value is sent as the text it holds. Where it is no document, a session whose XML option is 1,
// documents, refuses it, and one whose option is 0, not known, may.
function checkRustXml(row: object, name: string, clientUtf8: boolean, serverEncoding: boolean | 'SQL_ASCII' | 'LATIN1', xmlOption: number): _checkRust.XmlValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.xmlUnknown()
  if (value === null) return _checkRust.xmlNull()
  if (!_checkRustXmlCodec.isXml(value)) return checkRustInvalid(name)
  const refused = checkRustTextRefusal(_checkRustXmlCodec.xmlText(value), name, clientUtf8, checkRustCarriedEncoding(serverEncoding, _checkRustXmlCodec.xmlEncoding(value)))
  if (refused) return refused
  const sent = _checkRustXmlCodec.sentXml(value, xmlOption === 1 ? 'document' : xmlOption === 2 ? 'content' : undefined)
  if (sent === 'library') return new CheckReadFault({ kind: 'database', waits: [], message: 'Whether the server takes the value given for ' + name + ' as an xml document depends on the XML library of the server, which may refuse the encoding the declaration names, or a byte order mark.' }, name)
  if (sent === 'option') return new CheckReadFault({ kind: 'database', waits: ['xmlOption'], message: 'Whether the server takes the value given for ' + name + ', which is no xml document, depends on the xmloption of the session, which is not known.' }, name)
  return sent.kind === 'Error' ? checkRustErrorFault(sent.value) : sent
}
function checkRustCarriedEncoding(serverEncoding: boolean | 'SQL_ASCII' | 'LATIN1', carried: { readonly value: 'UTF8' | 'SQL_ASCII' | 'LATIN1' } | undefined): boolean | 'SQL_ASCII' | 'LATIN1' {
  return serverEncoding !== false || carried === undefined ? serverEncoding : carried.value === 'UTF8' ? true : carried.value
}
// A json or jsonb value is sent as its text and read by the document it holds, which is read of a text
// the server sent once. A document may be nested deeper than the server's stack lets it read.
function checkRustJson(row: object, name: string, clientUtf8: boolean, serverEncoding: boolean | 'SQL_ASCII' | 'LATIN1'): _checkRust.JsonValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.jsonUnknown()
  if (value === null) return _checkRust.jsonNull()
  if (!_checkRustJsonCodec.isJson(value)) return checkRustInvalid(name)
  const refused = checkRustTextRefusal(value.toString(), name, clientUtf8, checkRustCarriedEncoding(serverEncoding, _checkRustJsonCodec.jsonEncoding(value)))
  if (refused) return refused
  const sent = _checkRustJsonCodec.sentJson(value)
  return sent.kind === 'Unknown' ? checkRustDepthFault(name) : sent
}
function checkRustJsonb(row: object, name: string, clientUtf8: boolean, serverEncoding: boolean | 'SQL_ASCII' | 'LATIN1'): _checkRust.JsonbValue | CheckReadFault {
  const value = checkRustPlain(Reflect.get(row, name))
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.jsonbUnknown()
  if (value === null) return _checkRust.jsonbNull()
  if (!_checkRustJsonCodec.isJsonb(value)) return checkRustInvalid(name)
  const refused = checkRustTextRefusal(value.toString(), name, clientUtf8, checkRustCarriedEncoding(serverEncoding, _checkRustJsonCodec.jsonbEncoding(value)))
  if (refused) return refused
  const sent = _checkRustJsonCodec.sentJsonb(value)
  return sent.kind === 'Unknown' ? checkRustDepthFault(name) : sent
}
function checkRustDepthFault(name: string): CheckReadFault {
  return new CheckReadFault({ kind: 'database', waits: [], message: 'Whether the server reads the document given for ' + name + ', which is nested deeper than 500 levels, depends on the stack of the server.' }, name)
}
function checkRustBool(row: object, name: string): _checkRust.BoolValue {
  const input = checkInputBoolean(row, name)
  if (!input.certain) return Object.hasOwn(row, name) && Reflect.get(row, name) !== undefined ? checkRustInvalid(name) : _checkRust.boolUnknown()
  if (input.value === null) return _checkRust.boolNull()
  return _checkRust.makeBoolValue(input.value)
}
function checkRustNullness(row: object, name: string): _checkRust.BoolValue {
  const input = checkInputNullness(row, name)
  return input.certain ? _checkRust.makeBoolValue(input.value!) : _checkRust.boolUnknown()
}
function checkRustNullnessOf(row: object, name: string, read: () => { kind: string } | CheckReadFault): _checkRust.BoolValue | CheckReadFault {
  const input = checkInputNullness(row, name)
  if (!input.certain) return _checkRust.boolUnknown()
  if (input.value) return _checkRust.makeBoolValue(true)
  const value = checkRustRead(row, name, read())
  return value instanceof CheckReadFault ? value : _checkRust.makeBoolValue(false)
}
// A captured label is one the server encoding holds, so it converts from a UTF8 client.
function checkRustEnum(row: object, name: string, clientUtf8: boolean, _serverUtf8: boolean | 'SQL_ASCII' | 'LATIN1', labels: readonly string[]): _checkRust.EnumValue | CheckReadFault {
  const input = checkInputText(row, name)
  if (!input.certain) return Object.hasOwn(row, name) && Reflect.get(row, name) !== undefined ? checkRustInvalid(name) : _checkRust.enumUnknown()
  if (input.value === null) return _checkRust.enumNull()
  const order = labels.indexOf(input.value)
  if (order < 0) return checkRustInvalid(name)
  return checkRustTextRefusal(input.value, name, clientUtf8, true) ?? _checkRust.makeEnumValue(order)
}
const checkUnsupportedReason = 'An evaluated expression is not supported by the evaluator.'
const checkDatabaseReason = 'The check depends on the database or the session.'
const checkOmitted = (row: object, inputs: readonly string[]): readonly string[] =>
  [...new Set(inputs)].filter((name) => !Object.hasOwn(row, name) || Reflect.get(row, name) === undefined)
// Why a check only the database decides is undecided, where its evaluation does not say: the
// inputs it reads that were omitted, if any, else what its expression reaches that the database
// may decide.
function checkDatabaseReasonFor(row: object, inputs: readonly string[], hint: string): string {
  const omitted = checkOmitted(row, inputs)
  if (omitted.length === 0) return hint || checkDatabaseReason
  return 'The check reads the omitted ' + (omitted.length === 1 ? 'input ' : 'inputs ') + omitted.join(', ') + '.'
}
// A check's result from its evaluation, where an undecided one says why and what it waits on: as
// the evaluation's diagnosis has it, else by the omitted inputs it reads, else by the absent
// settings it reads.
function checkRustOutcome(value: _checkRust.CheckOutcome, row: object, inputs: readonly string[], hint: string, absent: () => readonly string[], reason?: string, waits: readonly string[] = []): CheckResult {
  switch (value.kind) {
    case 'True': return { ok: true, value: true }
    case 'False': return { ok: true, value: false }
    case 'Null': return { ok: true, value: null }
    case 'Unknown': return { ok: false, error: { kind: 'database', waits: reason === undefined && checkOmitted(row, inputs).length === 0 ? absent() : waits, message: reason ?? checkDatabaseReasonFor(row, inputs, hint) } }
    case 'Unimplemented': return { ok: false, error: { kind: 'unsupported', message: reason ?? checkUnsupportedReason } }
    case 'Error': return {
      ok: false,
      error: { kind: 'sql', code: value.value.state.toString(36).toUpperCase().padStart(5, '0'), message: _checkRust.sqlErrorMessage(value.value).message },
    }
  }
}
// Why an undecided check is so where its evaluation met a text longer than the JavaScript engine
// holds, which the runtime counts as it answers unknown for one: that, and not what the
// expression reaches.
function checkRustLengthReason(outcome: _checkRust.CheckOutcome, refused: number): string | undefined {
  if (outcome.kind !== 'Unknown' || _checkRust.engineLengthRefused() === refused) return undefined
  const description = _checkRust.checkRequirementMessage(_checkRust.checkEngineLengthRequirement())
  return description.kind === 'Value' ? description.value.trimEnd() : undefined
}
// A check's result: how reading its inputs failed it, the reading stopping there, else its
// evaluation.
function checkRustEvaluate(owner: string, constraint: string, row: object, inputs: readonly string[], evaluate: () => _checkRust.CheckOutcome | CheckReadFault, hint = '', absent: () => readonly string[] = () => []): CheckEvaluated | CheckInputError {
  const refused = _checkRust.engineLengthRefused()
  const value = evaluate()
  if (value instanceof CheckReadFault) return value.failure.kind === 'conversion' ? value.failure : { owner, constraint, result: { ok: false, error: value.failure }, ...(value.input === undefined ? {} : { read: value.input }), ...(value.check === undefined ? {} : { readCheck: value.check }) }
  return { owner, constraint, result: checkRustOutcome(value, row, inputs, hint, absent, checkRustLengthReason(value, refused)) }
}
// A check whose evaluation diagnoses why it is undecided and names the settings it waits on.
function checkRustEvaluation(owner: string, constraint: string, row: object, inputs: readonly string[], evaluate: () => _checkRust.CheckEvaluationResult | CheckReadFault, hint = '', absent: () => readonly string[] = () => []): CheckEvaluated | CheckInputError {
  const refused = _checkRust.engineLengthRefused()
  const value = evaluate()
  if (value instanceof CheckReadFault) return value.failure.kind === 'conversion' ? value.failure : { owner, constraint, result: { ok: false, error: value.failure }, ...(value.input === undefined ? {} : { read: value.input }), ...(value.check === undefined ? {} : { readCheck: value.check }) }
  const description = _checkRust.checkRequirementMessage(value.reason)
  const waits = _checkRust.checkRequirementWaits(value.reason).flatMap((wait) => (wait.kind === 'Value' ? [wait.value] : []))
  return { owner, constraint, result: checkRustOutcome(value.outcome, row, inputs, hint, absent, checkRustLengthReason(value.outcome, refused) ?? (description.kind === 'Value' ? description.value.trimEnd() : undefined), waits) }
}`

// A reader's name, from what it reads: a digest of its key, or of the key and the attempt where an
// earlier name is another reader's.
const converterName = (prefix: string, key: string, attempt = 0): string => {
  const digest = createHash('sha256')
    .update(JSON.stringify(attempt ? [key, attempt] : [key]), 'utf8')
    .digest('hex')
  return `${prefix}H${(BigInt(`0x${digest}`) % 36n ** 6n).toString(36).padStart(6, '0')}`
}

// The CHECK result types, which every module of an output may share; those a checks module
// exports, which its importers name.
const typescriptCheckResultTypeNames = [
  'CheckFailure',
  'CheckResult',
  'CheckEvaluated',
  'CheckEvaluation',
  'CheckInputError',
  'CheckPartitionFailure',
  'CheckPartitionKeyFailure',
  'CheckEvaluations',
  'CheckValidationFailure',
  'CheckValidationResult',
]
const typescriptPublicCheckResultTypeNames = [
  'CheckFailure',
  'CheckEvaluation',
  'CheckInputError',
  'CheckPartitionFailure',
  'CheckPartitionKeyFailure',
  'CheckEvaluations',
  'CheckValidationFailure',
  'CheckValidationResult',
]

// The CHECK result types as a module declaring them once declares them, each exported.
export const typescriptCheckResultTypeStatements = (): ts.Statement[] =>
  synthesizedStatements(typescriptCheckEvaluationSource).flatMap((statement) =>
    ts.isTypeAliasDeclaration(statement) &&
    typescriptCheckResultTypeNames.includes(statement.name.text)
      ? [
          factory.updateTypeAliasDeclaration(
            statement,
            [exportModifier],
            statement.name,
            statement.typeParameters,
            statement.type,
          ),
        ]
      : [],
  )

const typescriptCheckEvaluationSource = `// Why a check has no value here: the error the server raises evaluating it; undecided because only
// the database decides it, saying why and naming the settings it waits on, if any; or undecided
// because the evaluator does not support what the check reaches, saying what.
export type CheckFailure =
  | { readonly kind: 'sql'; readonly code: string; readonly message: string }
  | { readonly kind: 'database'; readonly waits: readonly string[]; readonly message: string }
  | { readonly kind: 'unsupported'; readonly message: string }
type CheckResult = { readonly ok: true; readonly value: boolean | null } | { readonly ok: false; readonly error: CheckFailure }
// One CHECK constraint's result, named by the table or domain that owns it: true, false or NULL as
// the server evaluates it, or why it has no value here. \`read\` names the input whose reading
// gave the result instead: the server reads every value before any check runs, and reading this
// one fails, or is undecided here; \`readCheck\` names the check of a domain within the value that
// is false, where that refuses it, and the domain as the server's message prints it. \`column\` names the column a table's NOT NULL constraint holds,
// whose result is true where the value is not NULL and the server's refusal where it is; a
// domain's NOT NULL constraint holds its value.
type CheckEvaluated = { readonly owner: string; readonly constraint: string; readonly result: CheckResult; readonly read?: string; readonly readCheck?: { readonly owner: string; readonly constraint: string; readonly domain: string }; readonly column?: string }
// A check's result with what its violation names: for a domain's check, the domain the value is
// read as; for a table's, the relation the row is checked in, unqualified, or null where that is
// not decided here, as a row written through a partitioned table lands in the partition its key
// picks.
export type CheckEvaluation = CheckEvaluated & ({ readonly domain: string } | { readonly relation: string | null })
// A check the evaluator does not support, saying why.
function checkUnsupported(owner: string, constraint: string, reason: string): CheckEvaluated {
  return { owner, constraint, result: { ok: false, error: { kind: 'unsupported', message: reason } } }
}
// A supplied input its type allows but no driver sends, such as a fractional integer or a lone
// surrogate in text, named: there is no statement for the server to check.
export type CheckInputError = { readonly kind: 'conversion'; readonly input: string; readonly message: string }
// A row written through a partitioned table that no partition takes, or that the bound of the
// partition written to refuses: the server rejects it with this message before any check. The
// owner is the table the message names, qualified.
export type CheckPartitionFailure = { readonly kind: 'partition'; readonly owner: string; readonly message: string }
// A row written through a partitioned table whose expression key raises an error as tuple routing
// computes it, which fails the row before any check. The owner is the table whose key it is,
// qualified.
export type CheckPartitionKeyFailure = { readonly kind: 'partition-key'; readonly owner: string; readonly error: Extract<CheckFailure, { readonly kind: 'sql' }> }
// Every check's result, in the order the server checks them, or what leaves nothing to check.
export type CheckEvaluations = { readonly ok: true; readonly value: readonly CheckEvaluation[] } | { readonly ok: false; readonly error: CheckInputError | CheckPartitionFailure | CheckPartitionKeyFailure }
// The results of checks and of groups of them in order, ending at the first input no driver sends;
// a check of the group's own names the domain or the relation the label gives.
function checkEvaluations(items: readonly (CheckEvaluated | CheckInputError | CheckEvaluations)[], label: { readonly domain: string } | { readonly relation: string | null }): CheckEvaluations {
  const evaluations: CheckEvaluation[] = []
  for (const item of items) {
    if ('ok' in item) {
      if (!item.ok) return item
      evaluations.push(...item.value)
    } else if ('kind' in item) return { ok: false, error: item }
    else evaluations.push({ ...item, ...label })
  }
  return { ok: true, value: evaluations }
}
// Why the server rejects a row: a check that is false, a domain's within a value read too, or one
// whose evaluation raises an error,
// naming the input where reading it raised the error, or the column where a NOT NULL constraint
// refused its NULL; a row no partition takes, or whose partition key fails to compute; or why
// nothing reaches the server.
export type CheckValidationFailure =
  | { readonly kind: 'violation'; readonly owner: string; readonly constraint: string; readonly domain: string }
  | { readonly kind: 'violation'; readonly owner: string; readonly constraint: string; readonly relation: string | null }
  | { readonly kind: 'evaluation'; readonly owner: string; readonly constraint: string; readonly error: Extract<CheckFailure, { readonly kind: 'sql' }>; readonly read?: string; readonly column?: string }
  | CheckPartitionFailure
  | CheckPartitionKeyFailure
  | CheckInputError
export type CheckValidationResult = { readonly ok: true; readonly value: void } | { readonly ok: false; readonly error: CheckValidationFailure }
// The first check that rejects, in the order the server checks them; checks undecided here are
// skipped so any definite failure is still reported.
function checkFirstFailure(evaluated: CheckEvaluations): CheckValidationResult {
  if (!evaluated.ok) return evaluated
  for (const evaluation of evaluated.value) {
    const { owner, constraint, result, read, readCheck, column } = evaluation
    if (result.ok) {
      if (result.value === false) return { ok: false, error: 'domain' in evaluation ? { kind: 'violation', owner, constraint, domain: evaluation.domain } : { kind: 'violation', owner, constraint, relation: evaluation.relation } }
    } else if (result.error.kind === 'sql' && readCheck !== undefined)
      // A domain's check that is false for a part of a value read is that check's violation.
      return { ok: false, error: { kind: 'violation', owner: readCheck.owner, constraint: readCheck.constraint, domain: readCheck.domain } }
    else if (result.error.kind === 'sql') return { ok: false, error: { kind: 'evaluation', owner, constraint, error: result.error, ...(read === undefined ? {} : { read }), ...(column === undefined ? {} : { column }) } }
  }
  return { ok: true, value: undefined }
}`

// The server reads every value of a row before the row meets any of its relation's constraints,
// and a domain's value as it reads it: a domain's input plans the domain's checks, reads the value
// as its base type, then refuses NULL where the domain is NOT NULL, then checks the value. A row's
// relation then refuses NULL in each column a NOT NULL constraint holds, in column order, then plans
// its checks and checks the row.
const typescriptCheckRowSource = `// Results in the order the server meets them: \`before\`, then each value read in the order given,
// a domain column's checked against its domain as it is read, then \`after\`. A result that is
// the reading of a value stands in that value's place, those undecided here first, as every check
// reads the same value. A value no driver sends leaves nothing to check; a row no partition takes,
// or whose partition key fails to compute, is rejected once its values are read.
function checkReadFirst(before: CheckEvaluations, columns: readonly (readonly [string, CheckEvaluations | null])[], after: CheckEvaluations): CheckEvaluations {
  const stages = columns.flatMap(([, stage]) => (stage === null ? [] : [stage]))
  for (const evaluated of [before, ...stages, after]) if (!evaluated.ok && evaluated.error.kind === 'conversion') return evaluated
  const results = [before, ...stages, after].flatMap((evaluated) => (evaluated.ok ? evaluated.value : []))
  const names = new Set(columns.map(([name]) => name))
  const reading = ({ read, result }: CheckEvaluation, name?: string) => read !== undefined && !result.ok && (name === undefined ? names.has(read) : read === name)
  const unread = (evaluated: CheckEvaluations) => (evaluated.ok ? evaluated.value.filter((evaluation) => !reading(evaluation)) : [])
  const ordered = unread(before)
  for (const [name, stage] of columns) {
    const failed = results.filter((evaluation) => reading(evaluation, name))
    ordered.push(...failed.filter(({ result }) => !result.ok && result.error.kind !== 'sql'), ...failed.filter(({ result }) => !result.ok && result.error.kind === 'sql'))
    if (stage !== null) ordered.push(...unread(stage))
  }
  if (!after.ok) return ordered.some(({ result }) => (result.ok ? result.value === false : result.error.kind === 'sql')) ? { ok: true, value: ordered } : after
  return { ok: true, value: [...ordered, ...unread(after)] }
}
// The results of the checks alone, NOT NULL constraints' aside.
function checkChecksAlone(evaluated: CheckEvaluations): CheckEvaluations {
  return evaluated.ok ? { ok: true, value: evaluated.value.filter(({ column }) => column === undefined) } : evaluated
}
// A NOT NULL constraint's result for a value: NULL, which the server refuses with \`message\`, or
// not. A value the row leaves out is the database's, which \`filled\` says is never NULL; else
// whether it is NULL is undecided here.
function checkNotNull(row: object, owner: string, constraint: string, name: string, message: string, filled: boolean): CheckEvaluated {
  const value = Object.hasOwn(row, name) ? Reflect.get(row, name) : undefined
  const result: CheckResult =
    value === null
      ? { ok: false, error: { kind: 'sql', code: '23502', message } }
      : value !== undefined || filled
        ? { ok: true, value: true }
        : { ok: false, error: { kind: 'database', waits: [], message: 'The value of ' + name + ' is left to the database, which may hold NULL.' } }
  return { owner, constraint, result, column: name }
}`

// Tuple routing through a partitioned table: at each level the first partition whose test of its
// bound is true takes the row, else the level's otherwise. A test only the database or nothing
// decides leaves the partition undecided: the row may land in any partition whose test is not
// false up to the first that is true, or the otherwise where none is, and its outcome is the one
// every such partition gives, a violation naming no relation, and the table where the check is
// one every partition shares. The server reads every value before it routes the row, so a reading
// that fails or is undecided in any such partition decides the row, which meets those readings
// then the undecided test; so does a row whose partitions differ, or whose level does not let them
// be compared, which the undecided test leaves undecided. A level whose partitions are not all
// known leaves the row undecided, as its test. A level's expression keys are computed before any
// bound is compared, and an error that raises fails the row. Wherever the row lands, the server
// has read every value first: a value whose reading fails or is undecided in any check or test of
// the tree, where the row's own results do not read it so, is met with them, and a row no partition
// takes, or whose key fails to compute, meets those readings instead.
const typescriptCheckPlannedStageSource = `type CheckPlannedItem =
  | { readonly kind: 'static'; readonly planned: boolean; readonly run: () => CheckEvaluated | CheckInputError }
  | { readonly kind: 'dynamic'; readonly plan: () => CheckEvaluated | CheckInputError; readonly run: () => CheckEvaluated | CheckInputError }
function checkPlannedStage(
  items: readonly CheckPlannedItem[],
  planOrder: readonly number[],
  planOnly = false,
): { readonly planning: readonly (CheckEvaluated | CheckInputError)[]; readonly verdicts: readonly (CheckEvaluated | CheckInputError)[] } {
  const planning: (CheckEvaluated | CheckInputError)[] = []
  const stopped = new Set<number>()
  for (const index of planOrder) {
    const item = items[index]!
    if (item.kind === 'static') {
      planning.push(item.run())
      continue
    }
    const probe = item.plan()
    if ('kind' in probe || !probe.result.ok || probe.result.value === false) {
      planning.push(probe)
      stopped.add(index)
    }
  }
  if (planOnly) return { planning, verdicts: [] }
  const verdicts: (CheckEvaluated | CheckInputError)[] = []
  for (let index = 0; index < items.length; index++) {
    const item = items[index]!
    if (item.kind === 'static' && item.planned) continue
    if (stopped.has(index)) continue
    verdicts.push(item.run())
  }
  return { planning, verdicts }
}`

const typescriptCheckRouteSource = `type CheckRoute =
  | { readonly keys: (() => CheckEvaluated | CheckInputError) | null; readonly partitions: readonly (readonly [() => CheckEvaluated | CheckInputError, CheckRoute])[]; readonly otherwise: CheckRoute; readonly undecided: { readonly owner: string; readonly constraints: readonly string[] } | null }
  | { readonly checks: () => CheckEvaluations }
  | { readonly rejected: CheckPartitionFailure }
  | { readonly unknown: () => CheckEvaluated }
function checkRouted(route: CheckRoute): CheckEvaluations {
  const routed = checkRoute(route)
  if (!routed.ok && routed.error.kind === 'conversion') return routed
  const reads: CheckEvaluation[] = []
  const visit = (node: CheckRoute): CheckInputError | undefined => {
    if ('checks' in node) {
      const evaluated = node.checks()
      if (!evaluated.ok) return evaluated.error.kind === 'conversion' ? evaluated.error : undefined
      reads.push(...evaluated.value.filter(({ read, result }) => read !== undefined && !result.ok))
      return undefined
    }
    if (!('partitions' in node)) return undefined
    for (const test of [...(node.keys === null ? [] : [node.keys]), ...node.partitions.map(([accepts]) => accepts)]) {
      const evaluated = test()
      if ('kind' in evaluated) return evaluated
      if (evaluated.read !== undefined && !evaluated.result.ok) reads.push({ ...evaluated, relation: null })
    }
    for (const next of [...node.partitions.map(([, next]) => next), node.otherwise]) {
      const failed = visit(next)
      if (failed !== undefined) return failed
    }
    return undefined
  }
  const failed = visit(route)
  if (failed !== undefined) return { ok: false, error: failed }
  const seen = new Set(routed.ok ? routed.value.flatMap(({ read, result }) => (read !== undefined && !result.ok ? [read] : [])) : [])
  const unread = reads.filter(({ read }) => !seen.has(read!)).map((evaluation) => ('domain' in evaluation ? evaluation : { ...evaluation, relation: null }))
  if (!routed.ok) return unread.some(({ result }) => !result.ok && result.error.kind === 'sql') ? { ok: true, value: unread } : routed
  return { ok: true, value: [...unread, ...routed.value] }
}
function checkRoute(route: CheckRoute): CheckEvaluations {
  if ('checks' in route) return route.checks()
  if ('rejected' in route) return { ok: false, error: route.rejected }
  if ('unknown' in route) return { ok: true, value: [{ ...route.unknown(), relation: null }] }
  const computed = route.keys?.()
  if (computed !== undefined && 'kind' in computed) return { ok: false, error: computed }
  if (computed !== undefined && !computed.result.ok && computed.result.error.kind === 'sql' && computed.read === undefined) return { ok: false, error: { kind: 'partition-key', owner: computed.owner, error: computed.result.error } }
  let undecided: CheckEvaluated | undefined
  let failed = false
  let taken = false
  const candidates: CheckRoute[] = []
  for (const [accepts, next] of route.partitions) {
    const accepted = accepts()
    if ('kind' in accepted) return { ok: false, error: accepted }
    if (!accepted.result.ok) {
      undecided ??= accepted
      failed ||= accepted.result.error.kind === 'sql'
      candidates.push(next)
    } else if (accepted.result.value === true) {
      if (undecided === undefined) return checkRoute(next)
      candidates.push(next)
      taken = true
      break
    }
  }
  if (undecided === undefined) return checkRoute(route.otherwise)
  if (!taken) candidates.push(route.otherwise)
  const { owner, constraint, result, read } = undecided
  const test: CheckEvaluation = { owner, constraint, result: result.ok || result.error.kind !== 'sql' || read !== undefined ? result : { ok: false, error: { kind: 'database', waits: [], message: 'Which partition takes the row is undecided here.' } }, ...(read === undefined ? {} : { read }), relation: null }
  const outcomes = candidates.map(checkRoute)
  for (const outcome of outcomes) if (!outcome.ok && outcome.error.kind === 'conversion') return outcome
  // The readings of the values come before the routing, so a reading that fails or is undecided in
  // any partition decides the row wherever it lands.
  const reads = outcomes.flatMap((outcome) => (outcome.ok ? outcome.value.filter((evaluation) => evaluation.read !== undefined && !evaluation.result.ok) : []))
  if (route.undecided === null || failed || reads.length > 0) return { ok: true, value: [...reads.map((evaluation) => ('domain' in evaluation ? evaluation : { ...evaluation, relation: null })), test] }
  const shared = route.undecided
  const keys = outcomes.map((outcome) => checkRouteOutcome(outcome, shared.constraints))
  const decided = outcomes[0]!
  if (keys.every((key) => key !== undefined && key === keys[0]))
    return decided.ok ? { ok: true, value: decided.value.map((evaluation) => ('domain' in evaluation ? evaluation : { ...evaluation, owner: shared.constraints.includes(evaluation.constraint) ? shared.owner : evaluation.owner, relation: null })) } : decided
  return { ok: true, value: [test] }
}
// What a partition gives a row whose values all read, comparable with another's: the first
// constraint that rejects it, by what the server's message says, the owner aside for a check every
// partition shares; no partition taking it, or its key failing to compute; or none; undefined
// where a check undecided here comes first.
function checkRouteOutcome(evaluated: CheckEvaluations, shared: readonly string[]): string | undefined {
  if (!evaluated.ok) return JSON.stringify(['partition', evaluated.error])
  for (const evaluation of evaluated.value) {
    const { owner, constraint, result } = evaluation
    if (result.ok && result.value !== false) continue
    if (!result.ok && result.error.kind !== 'sql') return undefined
    return JSON.stringify(['check', shared.includes(constraint) && !('domain' in evaluation) ? null : owner, constraint, 'domain' in evaluation ? evaluation.domain : null, result])
  }
  return JSON.stringify(['pass'])
}`

// A table's domain column as its domain's checks read it: omitted where the row omits it, and
// named as the column where no driver sends its value or reading it gives a result.
const typescriptCheckColumnValueSource = `function checkColumnDomain(row: object, name: string, evaluate: (value: never) => CheckEvaluations): CheckEvaluations {
  const evaluated = evaluate((Object.hasOwn(row, name) ? { value: Reflect.get(row, name) } : {}) as never)
  if (!evaluated.ok) return { ok: false, error: { kind: 'conversion', input: name, message: 'CHECK input ' + name + ' holds a malformed value' } }
  return { ok: true, value: evaluated.value.map((evaluation) => (evaluation.read === undefined ? evaluation : { ...evaluation, read: name })) }
}`
const typescriptCheckColumnUnsupportedSource = `function checkColumnUnsupported(row: object, owner: string, relation: string | null, name: string, typeName: string): CheckEvaluations {
  if (!Object.hasOwn(row, name)) return { ok: true, value: [] }
  const raw = Reflect.get(row, name)
  if (raw === undefined || raw === null) return { ok: true, value: [] }
  return { ok: true, value: [{ owner, constraint: '', result: { ok: false, error: { kind: 'unsupported', message: 'The evaluator does not read values of type ' + typeName + ' for ' + name + '.' } }, read: name, relation }] }
}`
const typescriptCheckDomainNotNullOnlySource = `function checkDomainNotNullOnly(row: object, owner: string, domain: string, name: string, filled: boolean, read: (() => CheckEvaluations) | null): CheckEvaluations {
  if (!Object.hasOwn(row, name) || Reflect.get(row, name) === undefined) {
    if (filled) return { ok: true, value: [] }
    return { ok: true, value: [{ owner, constraint: 'NOT NULL', result: { ok: false, error: { kind: 'database', waits: [], message: 'The value of ' + name + ' is left to the database, which may hold NULL.' } }, column: 'value', domain }] }
  }
  if (Reflect.get(row, name) === null)
    return { ok: true, value: [{ owner, constraint: 'NOT NULL', result: { ok: false, error: { kind: 'sql', code: '23502', message: 'domain ' + domain + ' does not allow null values' } }, column: 'value', domain }] }
  return read === null ? { ok: true, value: [] } : read()
}`

// What reading the supplied values meets before any check runs: a value no driver sends, which
// leaves nothing sent; or how the server's input reads a value: the error it raises, or why that
// is undecided here, which any reading undecided makes it, as every check reads the same value. A
// check's own result is not read, unless one is undecided before any rejects: the server's
// reading of a value its checks constrain, as a domain's are, is then undecided too.
const typescriptCheckReadingSource = `function checkUnsent(evaluated: CheckEvaluations): CheckInputError | undefined {
  return !evaluated.ok && evaluated.error.kind === 'conversion' ? evaluated.error : undefined
}
// The error the server raises reading a value, with the check of a domain within it that refuses
// it, where one does; undecided readings are skipped.
type CheckReadFailure = Extract<CheckFailure, { readonly kind: 'sql' }> & { readonly owner?: string; readonly constraint?: string }
function checkReading(evaluated: CheckEvaluations): CheckReadFailure | undefined {
  if (evaluated.ok)
    for (const { result, read, readCheck } of evaluated.value)
      if (read !== undefined && !result.ok && result.error.kind === 'sql')
        return readCheck === undefined ? result.error : { ...result.error, owner: readCheck.owner, constraint: readCheck.constraint }
  return undefined
}`

const typescriptParameterDomainSource = `function checkParameterDomain(
  evaluate: (row: object) => CheckEvaluations,
  value: unknown,
):
  | { readonly kind: 'sql'; readonly code: string; readonly message: string; readonly owner?: string; readonly constraint?: string }
  | { readonly kind: 'conversion'; readonly error: CheckInputError }
  | 'undecided'
  | undefined {
  const evaluated = evaluate({ value: value === undefined ? null : value })
  const unsent = checkUnsent(evaluated)
  if (unsent !== undefined) return { kind: 'conversion', error: unsent }
  const failed = checkReading(evaluated)
  if (failed !== undefined)
    return { kind: 'sql', code: failed.code, message: failed.message, ...(failed.owner === undefined ? {} : { owner: failed.owner, constraint: failed.constraint }) }
  const first = checkFirstFailure(evaluated)
  if (!first.ok) {
    const error = first.error
    if (error.kind === 'conversion') return { kind: 'conversion', error }
    if (error.kind === 'evaluation')
      return error.read !== undefined
        ? { kind: 'sql', code: error.error.code, message: error.error.message }
        : error.column !== undefined
          ? { kind: 'sql', code: error.error.code, message: error.error.message, owner: error.owner }
          : { kind: 'sql', code: error.error.code, message: error.error.message, owner: error.owner, constraint: error.constraint }
    if (error.kind === 'violation' && 'domain' in error)
      return {
        kind: 'sql',
        code: '23514',
        message: 'value for domain ' + error.domain + ' violates check constraint "' + error.constraint + '"',
        owner: error.owner,
        constraint: error.constraint,
      }
    return 'undecided'
  }
  return undefined
}`

const checkInputHelpers: Record<string, { dependencies: readonly string[]; source: string }> = {
  checkInputNullness: {
    dependencies: ['checkRawInput'],
    source: `function checkInputNullness(row: object, name: string): EvalValue<boolean> {
  const value = checkRawInput(row, name)
  return value === undefined ? { certain: false } : { certain: true, value: value === null }
}`,
  },
  checkRawInput: {
    dependencies: [],
    source: `function checkRawInput(row: object, name: string): unknown {
  const value = Object.hasOwn(row, name) ? Reflect.get(row, name) : undefined
  // A typed value, made by any copy of the runtime package, is read as the value it holds.
  return typeof value === 'object' && value !== null && (value as Record<symbol, unknown>)[Symbol.for('pgsid.typed')] === true ? (value as { readonly value: unknown }).value : value
}`,
  },
  checkTextKnown: {
    dependencies: ['checkRawInput'],
    source: `function checkTextKnown(row: object, name: string): boolean {
  const value = checkRawInput(row, name)
  return value === null || typeof value === 'string'
}`,
  },
  checkTextValue: {
    dependencies: ['checkRawInput'],
    source: `function checkTextValue(row: object, name: string): string | null {
  const value = checkRawInput(row, name)
  return typeof value === 'string' ? value : null
}`,
  },
  checkInputText: {
    dependencies: ['checkTextKnown', 'checkTextValue'],
    source: `function checkInputText(row: object, name: string): EvalValue<string> {
  return checkTextKnown(row, name) ? { certain: true, value: checkTextValue(row, name) } : { certain: false }
}`,
  },
  checkInputBoolean: {
    dependencies: ['checkRawInput'],
    source: `function checkInputBoolean(row: object, name: string): EvalValue<boolean> {
  const value = checkRawInput(row, name)
  return value === null || typeof value === 'boolean' ? { certain: true, value } : { certain: false }
}`,
  },
  checkInputInteger: {
    dependencies: ['checkRawInput'],
    source: `function checkInputInteger(row: object, name: string): EvalValue<bigint> {
  const value = checkRawInput(row, name)
  if (value === null) return { certain: true, value: null }
  // int2 and int4 values are numbers, as queries send them.
  if (typeof value === 'number' && Number.isSafeInteger(value)) return { certain: true, value: BigInt(value) }
  return { certain: false }
}`,
  },
  checkInputInt8: {
    dependencies: ['checkRawInput'],
    source: `function checkInputInt8(row: object, name: string): EvalValue<bigint> {
  const value = checkRawInput(row, name)
  if (value === null) return { certain: true, value: null }
  // int8 values are bigints, as queries send them.
  return typeof value === 'bigint' ? { certain: true, value } : { certain: false }
}`,
  },
}

// The functions a checks module may declare to read a public input.
export const typescriptCheckInputHelperNames: readonly string[] = Object.keys(checkInputHelpers)

function checkInputStatements(required: ReadonlySet<string>): ts.Statement[] {
  const included = new Set<string>()
  const statements: ts.Statement[] = []
  const synthesize = (node: ts.Node): void => {
    ts.forEachChild(node, synthesize)
    ts.setTextRange(node, { pos: -1, end: -1 })
  }
  const include = (name: string): void => {
    if (included.has(name)) return
    const helper = checkInputHelpers[name]
    if (!helper) throw new Error(`Missing TypeScript CHECK input helper: ${name}`)
    included.add(name)
    for (const dependency of helper.dependencies) include(dependency)
    const parsed = ts.createSourceFile(
      'check-inputs.ts',
      helper.source,
      ts.ScriptTarget.ES2022,
      true,
    )
    for (const statement of parsed.statements) {
      synthesize(statement)
      statements.push(statement)
    }
  }
  for (const name of required) include(name)
  return statements
}

// Whether a tree names an identifier.
const referencesIdentifier = (node: ts.Node, name: string): boolean =>
  (ts.isIdentifier(node) && node.text === name) ||
  (ts.forEachChild(node, (child) => referencesIdentifier(child, name) || undefined) ?? false)
