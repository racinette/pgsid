import type { CompositeTypeGraph } from '../../../catalog/types.js'
import {
  catalogCompositeType,
  compositeContainerProfile,
  compositeFieldType,
  compositePhysicalType,
  compositeProfile,
} from '../../../sql-semantics/composite-profiles.js'
import { compositeNodes } from '../../shared/check-composite-types.js'
import { arrayDimensionsMapping } from '../../shared/array-dimensions.js'
import {
  multirangeTypeProfile,
  rangeContainerKind,
  rangeProfileSupport,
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
import type { CheckExecutionContext } from '../../shared/check-rust-evaluator.js'
import {
  checkRustTextInput,
  checkRustValueType,
  checkRustValueTypeOrNull,
} from '../../shared/check-rust-value-types.js'
import ts from 'typescript'
import type {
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
  arrayLikeElementType,
} from '../../../sql-semantics/expressions.js'
import {
  catalogCheckGroups,
  type CatalogCheckGroup,
} from '../../../sql-semantics/catalog-checks.js'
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
  catalogCidType,
  catalogPgLsnType,
  catalogTidType,
  catalogInternalCharType,
  catalogXid8Type,
  catalogOidType,
  catalogPolygonType,
  catalogPathType,
  catalogCircleType,
  catalogBoxType,
} from '../../../sql-semantics/catalog-types.js'
import type { EvalBoolExpression } from '../../../sql-semantics/check-expressions.js'
import type { EvalExpression } from '../../../sql-semantics/eval-expressions.js'
import { domainChecked } from '../../shared/check-inputs.js'
import { portableCheckAtoms } from '../../shared/check-atom-support.js'
import { checkDatabaseHints, checkUnknownMessage } from '../../shared/check-diagnostics.js'
import { prepareCheckRustGroupParts, type CheckRustParts } from '../../shared/check-rust-source.js'
import {
  checkTypeModifierCoercion,
  type CheckTypeModifierCoercion,
} from '../../shared/check-type-modifiers.js'
import {
  transpileCheckRustTypescriptFiles,
  typescriptRuntimeName,
} from '../../shared/check-rust-transpile.js'
import { exportModifier, factory, identifier, printFile } from '../ast.js'
import { typeName } from '../type-mapping.js'
import { typescriptSqlRuntime } from './runtime.js'
import { typescriptPublicCheckInput } from './codecs.js'

// A jsonpath parameter reaches the server through jsonpath's input, which needs the evaluator's
// regular expressions, so a CHECK reads such a column as text and parses it in the expression.
function publicTextInput(type: string, operand: EvalExpression): EvalExpression | null {
  return type === 'pg_catalog.jsonpath' ? { kind: 'text-to-json', type, operand } : null
}

function readPublicText(
  expression: EvalBoolExpression,
  columns: ReadonlySet<string>,
  read: Map<string, 'text' | 'json'>,
): EvalBoolExpression {
  const visit = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(visit)
    if (!value || typeof value !== 'object') return value
    const node = value as Record<string, unknown>
    const name = node['name'],
      type = node['type']
    // Only the group's own columns: CASE operands and other lexical inputs keep their types.
    if (
      node['kind'] === 'input' &&
      typeof name === 'string' &&
      typeof type === 'string' &&
      columns.has(name)
    ) {
      const parsed = publicTextInput(type, { kind: 'input', type: 'pg_catalog.text', name })
      if (parsed) {
        read.set(name, 'text')
        return parsed
      }
    }
    return Object.fromEntries(Object.entries(node).map(([key, item]) => [key, visit(item)]))
  }
  return visit(expression) as EvalBoolExpression
}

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
    executionContext?: CheckExecutionContext
    rustModuleSpecifier?: string
    compositeTypeGraph?: CompositeTypeGraph
    rangeTypes?: readonly RangeTypeInfo[]
    enums?: readonly EnumInfo[]
    // The deployment's routines, which a CHECK calls and planning reads.
    functions?: readonly FunctionInfo[]
    // The project's column mappings, which declare array dimensions.
    columnMappings?: Readonly<Record<string, unknown>>
    // The evaluator's source is returned to be translated with others' rather than translated here.
    deferRust?: boolean
    // The schema whose types module sits beside typed inputs, and the module of each other
    // schema's domain types, by schema, which a domain reached from that schema reads its input as.
    moduleSchema?: string
    domainTypesModules?: ReadonlyMap<string, string>
  } = {},
  // Set on a second pass when a value holds jsonpath parts, whose input needs the regex engine.
  regexInputs = false,
): {
  checks: string
  rust: string | null
  // The tables and domains whose checks evaluate, as `evaluate<Schema_Name>Checks` and
  // `evaluate<Schema_Name>DomainChecks`.
  evaluated?: readonly { kind: 'table' | 'domain'; schema: string; name: string }[]
  rustFiles: {
    regex: string
    operations: string
    runtime: string
    language: string
    checks: string
  } | null
  // The evaluator's source, where its translation is deferred.
  rustParts?: CheckRustParts | null
} {
  const typedInputs = options.typedInputs ?? false
  // A domain chain takes the same public value as its base type.
  const publicColumn = (name: string, oid: number | undefined): boolean => {
    const seen = new Set<number>()
    let domain = domains.find((item) => item.oid === oid)
    while (domain && !seen.has(domain.oid)) {
      seen.add(domain.oid)
      name = domain.baseTypeName
      domain = domains.find((item) => item.oid === domain!.baseTypeOid)
    }
    return (
      typescriptPublicCheckInput(name) ||
      Boolean(catalogRangeType(name, oid, domains, options.rangeTypes)) ||
      Boolean(catalogMultirangeType(name, oid, domains, options.rangeTypes)) ||
      Boolean(
        catalogArrayType(
          name,
          oid,
          domains,
          options.enums,
          options.rangeTypes,
          undefined,
          options.compositeTypeGraph,
        ),
      ) ||
      Boolean(catalogCompositeType(name, options.compositeTypeGraph, options.rangeTypes))
    )
  }
  const portableValueType = (name: string, oid: number | undefined): string | null => {
    if (catalogCompositeType(name, options.compositeTypeGraph, options.rangeTypes))
      return 'CompositeValue'
    if (
      catalogArrayType(
        name,
        oid,
        domains,
        options.enums,
        options.rangeTypes,
        undefined,
        options.compositeTypeGraph,
      )
    )
      return 'ArrayValue'
    if (catalogRangeType(name, oid, domains, options.rangeTypes)) return 'RangeValue'
    if (catalogMultirangeType(name, oid, domains, options.rangeTypes)) return 'MultirangeValue'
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
    if (catalogCidType(name, oid, domains)) return 'CidValue'
    if (catalogPgLsnType(name, oid, domains)) return 'PgLsnValue'
    if (catalogInternalCharType(name, oid, domains)) return 'InternalCharValue'
    if (catalogVectorType(name, oid, domains)) return 'ArrayValue'
    if (catalogTidType(name, oid, domains)) return 'TidValue'
    if (catalogXid8Type(name, oid, domains)) return 'Xid8Value'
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
  const catalogGroups = catalogCheckGroups(
    tables,
    domains,
    selectedDomains,
    options.enums,
    options.rangeTypes,
    options.compositeTypeGraph,
    options.executionContext,
    options.functions ?? [],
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
  if (!groups.length) return { checks: '', rust: null, rustFiles: null }
  const publicText = new Map<(typeof groups)[number], Map<string, 'text' | 'json'>>()
  const groupColumns = (group: (typeof groups)[number]): ReadonlySet<string> =>
    new Set(
      group.kind === 'table'
        ? (tables
            .find(
              (table) => table.schema === group.source.schema && table.name === group.source.name,
            )
            ?.columns.map((column) => column.name) ?? [])
        : ['value'],
    )
  // The dimension counts a group's array input has: a table column's declared ones, else one.
  const columnDimensions = (group: (typeof groups)[number], name: string): readonly number[] => {
    const mapping =
      group.kind === 'table'
        ? arrayDimensionsMapping(
            options.columnMappings?.[`${group.source.schema}.${group.source.name}.${name}`],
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
  const { group: rustGroup, parts: rustGroupParts } = prepareCheckRustGroupParts(
    groups.flatMap((group) =>
      group.checks.map(({ plan, source }) => ({
        expression: portableCheckAtoms(
          readPublicText(
            plan.expression,
            groupColumns(group),
            publicText.get(group) ?? publicText.set(group, new Map()).get(group)!,
          ),
        ),
        identity: {
          schema: group.source.schema,
          kind: group.kind,
          owner: group.source.name,
          constraint: plan.name,
          declaredOn: { schema: source.schema, owner: source.name },
        },
      })),
    ),
    options.executionContext,
    regexInputs,
  )
  let jsonpathReached = false
  let rustIndex = 0
  const row = identifier('row')
  const inputHelpers = new Set<string>()
  const rustInputAdapters = new Set<string>()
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
    BitValue: 'checkRustBit',
    UuidValue: 'checkRustUuid',
    ByteaValue: 'checkRustBytea',
    MacaddrValue: 'checkRustMacaddr',
    Macaddr8Value: 'checkRustMacaddr8',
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
  // Text adapters read whether the session's client and server encodings are declared UTF8.
  const textEncoding = (): ts.Expression[] =>
    [options.executionContext?.clientEncoding, options.executionContext?.serverEncoding].map(
      (encoding) => (encoding === 'UTF8' ? factory.createTrue() : factory.createFalse()),
    )
  const textAdapters = new Set([
    'checkRustText',
    'checkRustName',
    'checkRustRefcursor',
    'checkRustTypeText',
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
    const support = rangeProfileSupport(profile, options.executionContext)
    return runtimeCall('makeRangeSupport', [
      numberLiteral(support.comparison),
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
    'checkRustLine',
    'checkRustCircle',
    'checkRustPath',
    'checkRustPolygon',
    'checkRustXid',
    'checkRustCid',
    'checkRustXid8',
    'checkRustOid',
    'checkRustInternalChar',
    'checkRustJsonText',
    'checkRustName',
    'checkRustRefcursor',
    'checkRustText',
    'checkRustTypeText',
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
  const defineConverter = (
    key: string,
    prefix: string,
    returnType: string,
    build: () => ts.ConciseBody | string,
  ): string => {
    const existing = converters.get(key)
    if (existing) return existing.name
    const name = `${prefix}${converters.size}`
    converters.set(key, { name })
    generatedConverters.add(name)
    const body = build()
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
  // A column, element or field of a type sent as text is read through that type's input
  // function, with the server settings the project declares.
  const textConverter = (type: string): string | null => {
    const text = checkRustTextInput(type, options.executionContext)
    if (!text) return null
    inputHelpers.add('checkInputText')
    return defineConverter(`text\0${type}`, 'checkRustTextInput', checkRustValueType(type), () => {
      const steps = readSteps()
      return steps.body(
        runtimeCall(
          typescriptRuntimeName(text.callable),
          [
            steps.value(
              type === 'pg_catalog."json"' || type === 'pg_catalog.jsonb'
                ? helperCall('checkRustJsonText', [oneFieldRow(), identifier('name')])
                : helperCall('checkRustTypeText', [
                    oneFieldRow(),
                    identifier('name'),
                    ...textEncoding(),
                  ]),
            ),
            ...text.args.map((arg) =>
              typeof arg === 'boolean'
                ? arg
                  ? factory.createTrue()
                  : factory.createFalse()
                : numberLiteral(arg),
            ),
          ],
          text.module === 'runtime' ? '_checkRustRuntime' : '_checkRustOperations',
        ),
      )
    })
  }
  const jsonpathConverter = (): string => {
    inputHelpers.add('checkInputText')
    return defineConverter('jsonpath', 'checkRustTextInput', 'JsonpathValue', () => {
      const steps = readSteps()
      return steps.body(
        runtimeCall(
          typescriptRuntimeName('jsonpath_from_text'),
          [
            steps.value(
              helperCall('checkRustTypeText', [
                oneFieldRow(),
                identifier('name'),
                ...textEncoding(),
              ]),
            ),
            options.executionContext?.defaultCollation === 'C'
              ? factory.createTrue()
              : factory.createFalse(),
            options.executionContext?.serverEncoding === 'UTF8'
              ? factory.createTrue()
              : factory.createFalse(),
          ],
          '_checkRustOperations',
        ),
      )
    })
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
    const coercion = typeModifierCoercion(type)
    if (coercion.kind === 'relabel') return value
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
    // jsonpath's input compiles like_regex patterns, so it needs the regex engine in the evaluator.
    if (type === 'pg_catalog.jsonpath') {
      if (!rustGroup.requiresRegex) {
        jsonpathReached = true
        return null
      }
      return wrap(
        'Jsonpath',
        helperCall(jsonpathConverter(), [identifier('value'), identifier('name')]),
      )
    }
    // A value sent as text goes through its type's input, as array input reads each element.
    const text = textConverter(type)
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
    if (scalarAdapters[valueType])
      return element(valueType.slice(0, -'Value'.length), scalarAdapters[valueType]!)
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
    if (valueType === 'InternalCharValue')
      return element('InternalChar', 'checkRustInternalChar', [
        options.executionContext?.serverEncoding === 'UTF8'
          ? factory.createTrue()
          : factory.createFalse(),
      ])
    if (valueType === 'EnumValue') {
      const [schema, enumName] = JSON.parse(type.slice('enum:'.length)) as [string, string]
      const labels = options.enums?.find(
        (item) => item.schema === schema && item.name === enumName,
      )?.values
      return labels
        ? element('Enum', 'checkRustEnum', [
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
  const domainConverter = (domain: DomainInfo, base: string): string =>
    defineConverter(`domain\0${domain.oid}\0${base}`, 'checkRustDomain', 'ArrayElement', () => {
      const chain: DomainInfo[] = []
      for (
        let layer: DomainInfo | undefined = domain;
        layer && !chain.includes(layer);
        layer = domains.find((item) => item.oid === layer!.baseTypeOid)
      )
        chain.push(layer)
      const group = groups.find(
        (item) =>
          item.kind === 'domain' &&
          item.source.schema === domain.schema &&
          item.source.name === domain.name,
      )
      // A domain reached only inside a value gets its checks generated too, on a second pass.
      if (!group && chain.some((layer) => layer.checks.length) && !selectedDomains.includes(domain))
        reachedDomains.add(domain)
      const layers = (group?.checks ?? []).map((check) =>
        chain.findIndex((layer) => `${layer.schema}.${layer.name}` === check.owner),
      )
      // A modifier the chain applies, or a constraint without a generated check, is not decided here.
      if (
        undecided(base) ||
        chain.some((layer) => (layer.baseTypeMod ?? -1) >= 0) ||
        layers.includes(-1) ||
        layers.length !== chain.reduce((count, layer) => count + layer.checks.length, 0)
      )
        return 'checkRustUnsupportedElement'
      // The group lists its checks in the order the server meets them, those whose planning
      // fails first.
      const planned = (group?.checks ?? []).findIndex((check) => !check.plan.failsPlanning)
      return helperCall('checkRustDomainCell', [
        identifier('value'),
        identifier('name'),
        // The name the server's message prints, qualified, since the name it prints unqualified
        // depends on the session's search_path.
        factory.createStringLiteral(domain.quotedName),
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
      ])
    })
  const elementConverter = (type: string, typeMod = -1): string => {
    const definition = domainElementDefinition(type)
    if (!definition) return plainElementConverter(type, typeMod)
    if (typeMod >= 0) return 'checkRustUnsupportedElement'
    const domain = domainNamed(type)
    return domain
      ? domainConverter(domain, elementConverter(definition.base))
      : 'checkRustUnsupportedElement'
  }
  // Containers hand every cell to its converter, NULL included, as array and record input do.
  const plainElementConverter = (type: string, typeMod: number): string =>
    defineConverter(`element\0${typeMod}\0${type}`, 'checkRustElement', 'ArrayElement', () => {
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
      if (compositeProfile(type)) return call('arrayElementFromComposite', compositeConverter(type))
      if (multirangeTypeProfile(type) && !isArrayLikeType(type))
        return call('arrayElementFromMultirange', multirangeConverter(type))
      if (rangeTypeProfile(type) && !isArrayLikeType(type))
        return call('arrayElementFromRange', rangeConverter(type))
      if (arrayLikeElementType(type) && !isCatalogVectorType(type))
        return call('arrayElementFromArray', arrayConverter(type, [1], typeMod))
      return cell(scalarElement(type, typeMod, steps) ?? 'checkRustUnsupportedElement')
    })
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
        if (undecided(elementConverter(element, typeMod))) return 'checkRustUnsupportedArray'
        const steps = readSteps()
        const array = helperCall('checkRustPublicArray', [
          identifier('value'),
          identifier('name'),
          factory.createStringLiteral(arrayElementIdentity(element)),
          numberLiteral(arrayElementFamily(element)!),
          identifier(elementConverter(element, typeMod)),
          factory.createArrayLiteralExpression(dimensions.map(numberLiteral)),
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
      const root = compositeNodes(type, options.executionContext)?.[0]
      if (!profile || !definition || !root) return 'checkRustUnsupportedComposite'
      const fields = [...definition.fields].sort((left, right) => left.position - right.position)
      const converters = fields.map((field) => {
        const fieldType = compositeFieldType(profile, field.type, true)
        return fieldType
          ? elementConverter(fieldType, field.typeMod)
          : 'checkRustUnsupportedElement'
      })
      if (converters.some(undecided)) return 'checkRustUnsupportedComposite'
      const steps = readSteps()
      return steps.body(
        runtimeCall('compositeFromCoercedPlan', [
          steps.value(
            helperCall('checkRustPublicComposite', [
              identifier('value'),
              identifier('name'),
              factory.createStringLiteral(root.typeName),
              factory.createArrayLiteralExpression(
                fields.map((field) => factory.createStringLiteral(field.name)),
              ),
              factory.createArrayLiteralExpression(converters.map((name) => identifier(name))),
            ]),
          ),
          compositeContext(type),
        ]),
      )
    })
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
      ])
    })
  const rangeConverter = (type: string): string =>
    defineConverter(`range\0${type}`, 'checkRustRange', 'RangeValue', () => {
      const profile = rangeTypeProfile(type)!
      // Bounds that are records, arrays or ranges are compared through the subtype's profile.
      const nodes =
        rangeContainerKind(profile.elementType) === null
          ? []
          : rangeBoundProfiles(profile, options.executionContext)
      if (!nodes || undecided(elementConverter(profile.elementType)))
        return 'checkRustUnsupportedRange'
      const labels = profile.subtypeEnum?.values
      const subtypeDomain = domainNamed(profile.subtype)
      const bound = subtypeDomain
        ? domainConverter(subtypeDomain, elementConverter(profile.elementType))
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
          : []),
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
          factory.createPropertyAssignment(key, literal(item)),
        ),
      )
    throw new Error('Invalid compiled composite context')
  }
  const compositeContext = (type: string): ts.Expression => {
    const nodes = compositeNodes(type, options.executionContext)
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
    results: group.checks.map(({ plan }) => {
      const prepared = rustGroup.checks[rustIndex++]
      const unknownMessage = checkUnknownMessage(
        plan.expression,
        prepared?.kind === 'unsupported' ? prepared.reason : undefined,
        options.executionContext,
      )
      if (prepared?.kind === 'supported') {
        const read = (item: (typeof prepared.inputs)[number]): ts.Expression => {
          if (!checkRustReadTypes.has(item.rustType))
            throw new Error(`Unsupported TypeScript Rust CHECK input: ${item.rustType}`)
          const compositeArray =
            isArrayLikeType(item.type) &&
            compositeContainerProfile(arrayLikeElementType(item.type)!)
          const textRead = item.nullness ? undefined : publicText.get(group)?.get(item.name)
          const textInput =
            item.nullness ||
            textRead ||
            (isArrayLikeType(item.type) && !isCatalogVectorType(item.type))
              ? null
              : textConverter(item.type)
          if (textInput) {
            rustInputAdapters.add(textInput)
            return helperCall(textInput, [
              runtimeCall('get', [row, factory.createStringLiteral(item.name)], 'Reflect'),
              factory.createStringLiteral(item.name),
            ])
          }
          if (
            !textRead &&
            [
              'XmlValue',
              'JsonpathValue',
              'JsonbValue',
              'JsonValue',
              'SnapshotValue',
              'PgLsnValue',
              'TidValue',
              'TsqueryValue',
              'TsvectorValue',
              'AclitemValue',
              'MoneyValue',
            ].includes(item.rustType)
          )
            throw new Error(`CHECK input ${item.name} of ${item.type} must read its public text`)
          const helper = textRead
            ? textRead === 'json'
              ? 'checkRustJsonText'
              : 'checkRustTypeText'
            : compositeArray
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
                                                                                              'TextValue'
                                                                                            ? 'checkRustText'
                                                                                            : 'checkRustBool'
          rustInputAdapters.add(helper)
          if (item.rustType === 'CompositeValue' || compositeArray)
            rustInputAdapters.add('checkRustCompositeCell')
          if (compositeArray) rustInputAdapters.add('checkRustCompositeArray')
          if (helper === 'checkRustPolygon') {
            rustInputAdapters.add('checkRustPath')
            rustInputAdapters.add('checkRustBox')
          }
          if (
            isArrayLikeType(item.type) ||
            item.rustType === 'RangeValue' ||
            item.rustType === 'MultirangeValue' ||
            item.rustType === 'CompositeValue'
          ) {
            if (item.rustType === 'MultirangeValue') rustInputAdapters.add('checkRustRange')
            rustInputAdapters.add('checkRustArray')
            rustInputAdapters.add('checkRustArrayValue')
            rustInputAdapters.add('checkRustCompositeCell')
            rustInputAdapters.add('checkRustArrayElement')
            rustInputAdapters.add('checkRustProfiledBound')
            rustInputAdapters.add('checkRustArrayField')
            rustInputAdapters.add('checkRustArrayProfiles')
            rustInputAdapters.add('checkRustArrayRecords')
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
          const multirange = multirangeTypeProfile(item.type)
          const range = rangeTypeProfile(item.type)
          const compiledProfile =
            range ??
            multirange ??
            (isArrayLikeType(item.type)
              ? (arrayRangeProfile(item.type) ?? arrayMultirangeProfile(item.type))
              : null)
          const nodes = compiledProfile
            ? rangeBoundProfiles(compiledProfile, options.executionContext)
            : []
          if (!nodes) throw new Error('Missing compiled array-bound range context')
          const boundContext = literal({
            nodes: nodes.map((node) => ({ ...node, fields: node.fields ?? [] })),
          })
          const enumDefinition = (range ?? multirange)?.subtypeEnum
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
                  columnDimensions(group, item.name),
                  inputTypeMod(group, item.name),
                )
            const column = composite ? 'checkRustCompositeColumn' : 'checkRustArrayColumn'
            rustInputAdapters.add(column)
            rustInputAdapters.add(convert)
            return factory.createCallExpression(identifier(column), undefined, [
              row,
              factory.createStringLiteral(item.name),
              identifier(convert),
            ])
          }
          if (helper === 'checkRustRangeColumn' || helper === 'checkRustMultirangeColumn') {
            const convert =
              helper === 'checkRustRangeColumn'
                ? rangeConverter(item.type)
                : multirangeConverter(item.type)
            rustInputAdapters.add(convert)
            return factory.createCallExpression(identifier(helper), undefined, [
              row,
              factory.createStringLiteral(item.name),
              identifier(convert),
            ])
          }
          return factory.createCallExpression(identifier(helper), undefined, [
            row,
            factory.createStringLiteral(item.name),
            ...(helper === 'checkRustInternalChar'
              ? [
                  options.executionContext?.serverEncoding === 'UTF8'
                    ? factory.createTrue()
                    : factory.createFalse(),
                ]
              : []),
            ...(textAdapters.has(helper) ? textEncoding() : []),
            ...(item.rustType === 'CompositeValue' || compositeArray
              ? [compositeContext(compositeArray ? arrayLikeElementType(item.type)! : item.type)]
              : []),
            ...(compositeArray
              ? [
                  factory.createStringLiteral(
                    arrayElementIdentity(arrayLikeElementType(item.type)!),
                  ),
                ]
              : []),
            ...(multirange
              ? [
                  factory.createStringLiteral(multirange.multirange),
                  factory.createStringLiteral(multirange.identity),
                  factory.createStringLiteral(multirange.subtype),
                  factory.createNumericLiteral(arrayElementFamily(multirange.elementType)!),
                ]
              : []),
            ...(range || multirange
              ? [
                  factory.createStringLiteral(enumDefinition?.values.join('\0') ?? ''),
                  enumDefinition
                    ? factory.createNumericLiteral(enumDefinition.values.length)
                    : factory.createPrefixUnaryExpression(
                        ts.SyntaxKind.MinusToken,
                        factory.createNumericLiteral(1),
                      ),
                ]
              : []),
            ...(range || multirange ? (nodes.length ? [boundContext] : []) : []),
            ...(isArrayLikeType(item.type) && !compositeArray
              ? [
                  factory.createStringLiteral(
                    arrayElementIdentity(arrayLikeElementType(item.type)!),
                  ),
                  factory.createNumericLiteral(
                    arrayElementFamily(arrayLikeElementType(item.type)!)!,
                  ),
                  boundContext,
                  ...arrayInputPlan(item.type).map((value) => factory.createStringLiteral(value)),
                ]
              : []),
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
        return {
          kind: 'supported' as const,
          adapter,
          hint: checkDatabaseHints(plan.expression, options.executionContext),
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
  const domainTypeName = (group: (typeof groups)[number]): string =>
    typeName(foreignDomain(group.source.schema) ? group.name : group.source.name)
  // A group's validators: the first check that rejects the input, in the order the server checks
  // them, and for a table the same over a complete row.
  const validators = (name: string, kind: 'table' | 'domain'): ts.Statement[] => {
    const suffix = kind === 'domain' ? 'DomainChecks' : 'Checks'
    const evaluations = factory.createCallExpression(
      identifier(`evaluate${typeName(name)}${suffix}`),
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
          factory.createTypeReferenceNode('Exclude', [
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
  const portableInputType = (type: string): ts.TypeNode =>
    type === 'NumericValue'
      ? factory.createUnionTypeNode([
          factory.createTypeReferenceNode('_checkRust.NumericValue'),
          factory.createKeywordTypeNode(ts.SyntaxKind.StringKeyword),
        ])
      : type === 'ArrayValue'
        ? factory.createUnionTypeNode([
            factory.createTypeReferenceNode('Exclude', [
              factory.createTypeReferenceNode('_checkRust.ArrayValue'),
              factory.createTypeLiteralNode([
                factory.createPropertySignature(
                  undefined,
                  'kind',
                  undefined,
                  factory.createLiteralTypeNode(factory.createStringLiteral('Value')),
                ),
              ]),
            ]),
            factory.createTypeLiteralNode([
              factory.createPropertySignature(
                undefined,
                'kind',
                undefined,
                factory.createLiteralTypeNode(factory.createStringLiteral('Value')),
              ),
              factory.createPropertySignature(
                undefined,
                'value',
                undefined,
                factory.createIntersectionTypeNode([
                  factory.createTypeReferenceNode('Omit', [
                    factory.createTypeReferenceNode('_checkRust.ArrayPayload'),
                    factory.createLiteralTypeNode(factory.createStringLiteral('nullBitmap')),
                  ]),
                  factory.createTypeReferenceNode('Partial', [
                    factory.createTypeReferenceNode('Pick', [
                      factory.createTypeReferenceNode('_checkRust.ArrayPayload'),
                      factory.createLiteralTypeNode(factory.createStringLiteral('nullBitmap')),
                    ]),
                  ]),
                ]),
              ),
            ]),
          ])
        : factory.createTypeReferenceNode(`_checkRust.${type}`)
  const inputType = (group: (typeof groups)[number]): ts.TypeNode => {
    const table =
      group.kind === 'table'
        ? tables.find(
            (table) => table.schema === group.source.schema && table.name === group.source.name,
          )
        : undefined
    const domain =
      group.kind === 'domain'
        ? domains.find(
            (domain) => domain.schema === group.source.schema && domain.name === group.source.name,
          )
        : undefined
    const portableInputs = new Map<string, string>(
      rustGroup.source
        ? table
          ? table.columns.flatMap((column) => {
              const type = portableValueType(column.typeName, column.typeOid)
              return type && !publicColumn(column.typeName, column.typeOid)
                ? [[column.name, type] as const]
                : []
            })
          : domain &&
              portableValueType(domain.baseTypeName, domain.baseTypeOid) &&
              !publicColumn(domain.baseTypeName, domain.baseTypeOid)
            ? [['value', portableValueType(domain.baseTypeName, domain.baseTypeOid)!]]
            : []
        : [],
    )
    if (group.kind === 'domain')
      return factory.createTypeLiteralNode([
        factory.createPropertySignature(
          undefined,
          'value',
          factory.createToken(ts.SyntaxKind.QuestionToken),
          factory.createUnionTypeNode([
            portableInputs.has('value')
              ? portableInputType(portableInputs.get('value')!)
              : factory.createTypeReferenceNode(domainTypeName(group)),
            factory.createLiteralTypeNode(factory.createNull()),
          ]),
        ),
      ])
    const selected = factory.createTypeReferenceNode('InferSelect', [
      factory.createTypeReferenceNode(typeName(group.source.name)),
    ])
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
        [...new Set(portableInputs.values())].reduceRight(
          (otherwise, type) =>
            factory.createConditionalTypeNode(
              factory.createTypeReferenceNode('K'),
              factory.createUnionTypeNode(
                [...portableInputs]
                  .filter(([, value]) => value === type)
                  .map(([name]) =>
                    factory.createLiteralTypeNode(factory.createStringLiteral(name)),
                  ),
              ),
              portableInputType(type),
              otherwise,
            ),
          factory.createIndexedAccessTypeNode(
            selected,
            factory.createTypeReferenceNode('K'),
          ) as ts.TypeNode,
        ),
        factory.createLiteralTypeNode(factory.createNull()),
      ]),
      undefined,
    )
  }
  const rustStatements = rustGroup.source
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
  // The runtime modules beyond the evaluator's public values that the kept adapters call.
  const runtimeModules = new Set<string>()
  const collectModules = (node: ts.Node): void => {
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      ['_checkRustOperations', '_checkRustRuntime'].includes(node.expression.text)
    )
      runtimeModules.add(node.expression.text)
    ts.forEachChild(node, collectModules)
  }
  rustStatements.forEach(collectModules)
  // A check's own reads call the runtime too, e.g. to apply a column's type modifier.
  for (const group of emitted)
    for (const result of group.results)
      if (result.kind === 'supported') collectModules(result.evaluation)
  if (reachedDomains.size || (jsonpathReached && !regexInputs))
    return renderTypescriptSchemaCheckArtifacts(
      tables,
      domains,
      [...selectedDomains, ...reachedDomains],
      options,
      regexInputs || jsonpathReached,
    )
  const rustFiles =
    rustGroup.source && !options.deferRust
      ? transpileCheckRustTypescriptFiles(rustGroup.source)
      : null
  const rustParts: CheckRustParts | null = rustGroupParts
  return {
    checks: printFile([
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
            // PostgreSQL's input does.
            ...(
              [
                ['_checkRustOperations', 'pg_catalog/operations.js'],
                ['_checkRustRuntime', 'checkruntime/runtime.js'],
              ] as const
            )
              .filter(([module]) => runtimeModules.has(module))
              .map(([module, path]) =>
                factory.createImportDeclaration(
                  undefined,
                  factory.createImportClause(
                    false,
                    undefined,
                    factory.createNamespaceImport(identifier(module)),
                  ),
                  factory.createStringLiteral(
                    (options.rustModuleSpecifier ?? './checks-rust/checks.js').replace(
                      /checks\.js$/u,
                      path,
                    ),
                  ),
                ),
              ),
          ]
        : []),
      ...(typedInputs && groups.some((group) => group.kind === 'table')
        ? [
            namedImport(['InferSelect'], '../helpers.js'),
            namedImport(
              groups
                .filter((group) => group.kind === 'table')
                .map((group) => typeName(group.source.name)),
              './tables.js',
            ),
          ]
        : []),
      ...(typedInputs
        ? [
            ...new Set(
              groups.filter((group) => group.kind === 'domain').map((group) => group.source.schema),
            ),
          ].map((schema) =>
            foreignDomain(schema)
              ? factory.createImportDeclaration(
                  undefined,
                  factory.createImportClause(
                    true,
                    undefined,
                    factory.createNamedImports(
                      groups
                        .filter(
                          (group) => group.kind === 'domain' && group.source.schema === schema,
                        )
                        .map((group) =>
                          factory.createImportSpecifier(
                            false,
                            identifier(typeName(group.source.name)),
                            identifier(domainTypeName(group)),
                          ),
                        ),
                    ),
                  ),
                  factory.createStringLiteral(domainTypesModule(schema)),
                  undefined,
                )
              : namedImport(
                  groups
                    .filter((group) => group.kind === 'domain' && group.source.schema === schema)
                    .map((group) => typeName(group.source.name)),
                  './domains.js',
                ),
          )
        : []),
      ...typescriptSqlRuntime(['EvalValue']),
      ...checkInputStatements(inputHelpers),
      ...synthesizedStatements(typescriptCheckEvaluationSource),
      ...([...domainColumns.values()].some((columns) => columns.length)
        ? synthesizedStatements(typescriptCheckColumnValueSource)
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
      ...emitted.flatMap(({ name, kind, checks, results }) => [
        factory.createFunctionDeclaration(
          [exportModifier],
          undefined,
          `evaluate${typeName(name)}${kind === 'domain' ? 'DomainChecks' : 'Checks'}`,
          undefined,
          [
            factory.createParameterDeclaration(
              undefined,
              undefined,
              row,
              undefined,
              typedInputs
                ? factory.createTypeReferenceNode(`${typeName(name)}CheckInput`)
                : factory.createKeywordTypeNode(ts.SyntaxKind.ObjectKeyword),
            ),
          ],
          factory.createTypeReferenceNode('CheckEvaluations'),
          factory.createBlock(
            [
              factory.createReturnStatement(
                factory.createCallExpression(identifier('checkEvaluations'), undefined, [
                  factory.createArrayLiteralExpression(
                    [
                      // A table's domain columns first, in column order, as the server checks
                      // a value against its domain as it reads it, before the row reaches the
                      // table's checks.
                      ...(kind === 'table' ? (domainColumns.get(name) ?? []) : []).map(
                        ({ column, group }) =>
                          factory.createCallExpression(identifier('checkColumnDomain'), undefined, [
                            row,
                            factory.createStringLiteral(column),
                            identifier(`evaluate${typeName(group.name)}DomainChecks`),
                          ]),
                      ),
                      ...results.map((result, index) =>
                        result.kind === 'supported'
                          ? factory.createCallExpression(identifier(result.adapter), undefined, [
                              factory.createStringLiteral(checks[index]!.owner),
                              factory.createStringLiteral(checks[index]!.plan.name),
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
                              ...(result.hint ? [factory.createStringLiteral(result.hint)] : []),
                            ])
                          : factory.createCallExpression(
                              identifier('checkUnsupported'),
                              undefined,
                              [
                                factory.createStringLiteral(checks[index]!.owner),
                                factory.createStringLiteral(checks[index]!.plan.name),
                                factory.createStringLiteral(result.reason),
                              ],
                            ),
                      ),
                    ],
                    true,
                  ),
                ]),
              ),
            ],
            true,
          ),
        ),
        ...validators(name, kind),
      ]),
    ]),
    rust: rustFiles?.checks ?? null,
    evaluated: emitted.map((group) => ({
      kind: group.kind === 'domain' ? ('domain' as const) : ('table' as const),
      schema: group.source.schema,
      name: group.source.name,
    })),
    rustFiles,
    ...(options.deferRust ? { rustParts } : {}),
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

const typescriptRustAdapterSource = `const checkRustArrayRecords: Readonly<Record<string,Readonly<Record<string,string>>>> = {"TsqueryPayload":{"nodes":"Vec<TsqueryNode>","root":"usize","nativeBytes":"i32"},"TsqueryNode":{"kind":"i32","text":"String","weight":"i32","prefix":"bool","distance":"i32","left":"usize","right":"usize"},"TsvectorPayload":{"lexemes":"Vec<TsvectorLexeme>","nativeBytes":"i32"},"TsvectorLexeme":{"text":"String","positions":"Vec<TsvectorPosition>"},"TsvectorPosition":{"position":"i32","weight":"i32"},"AclitemPayload":{"grantee":"i64","grantor":"i64","privileges":"i64","grantOptions":"i64"},"SqlError":{"state":"u32"},"ArrayDimension":{"lower":"i32","length":"i32"},"BoxPayload":{"highX":"i64","highY":"i64","lowX":"i64","lowY":"i64","wireKnown":"bool"},"CirclePayload":{"x":"i64","y":"i64","radius":"i64","wireKnown":"bool"},"EnumPayload":{"ordinal":"i32","labelOid":"i64"},"IntervalPayload":{"months":"i32","days":"i32","time":"i64"},"JsonPayload":{"source":"String","kind":"i32","depth":"usize"},"JsonbNode":{"kind":"i32","child":"usize","next":"usize","keyStart":"usize","keyEnd":"usize","textStart":"usize","textEnd":"usize"},"JsonbPayload":{"characters":"Vec<char>","nodes":"Vec<JsonbNode>","root":"usize"},"JsonpathNode":{"kind":"i32","next":"usize","left":"usize","right":"usize","textStart":"usize","textEnd":"usize","first":"i32","last":"i32","flags":"i32"},"JsonpathPayload":{"characters":"Vec<char>","nodes":"Vec<JsonpathNode>","root":"usize","lax":"bool"},"LinePayload":{"a":"i64","b":"i64","c":"i64","wireKnown":"bool"},"LsegPayload":{"x1":"i64","y1":"i64","x2":"i64","y2":"i64","wireKnown":"bool"},"MacAddress":{"word0":"i32","word1":"i32","word2":"i32","word3":"i32"},"NetworkAddress":{"family":"usize","prefix":"i32","word0":"i32","word1":"i32","word2":"i32","word3":"i32","word4":"i32","word5":"i32","word6":"i32","word7":"i32"},"PathPayload":{"closed":"bool","points":"Vec<PointPayload>"},"PointPayload":{"x":"i64","y":"i64","wireKnown":"bool"},"PolygonPayload":{"points":"Vec<PointPayload>","bounds":"BoxValue"},"SnapshotPayload":{"xmin":"i64","xmax":"i64","xip":"Vec<SnapshotXid>"},"SnapshotXid":{"bits":"i64"},"TimetzPayload":{"time":"i64","zone":"i32"},"Uuid":{"word0":"i32","word1":"i32","word2":"i32","word3":"i32","word4":"i32","word5":"i32","word6":"i32","word7":"i32"}}
const checkRustArrayProfiles: Readonly<Record<string,readonly [number,string]>> = {"Int2":[1,"i16"],"Int4":[2,"i32"],"Int8":[3,"i64"],"Timestamp":[4,"i64"],"Timestamptz":[5,"i64"],"Enum":[6,"EnumPayload"],"Date":[7,"i32"],"Text":[8,"String"],"Bool":[9,"bool"],"Numeric":[10,"String"],"Json":[11,"JsonPayload"],"Jsonb":[12,"JsonbPayload"],"Network":[13,"NetworkAddress"],"Bit":[14,"String"],"Bytea":[15,"String"],"Macaddr":[16,"MacAddress"],"Macaddr8":[17,"MacAddress"],"Uuid":[18,"Uuid"],"Float4":[19,"i32"],"Float8":[20,"i64"],"Time":[21,"i64"],"Timetz":[22,"TimetzPayload"],"Interval":[23,"IntervalPayload"],"Point":[24,"PointPayload"],"Line":[25,"LinePayload"],"Lseg":[26,"LsegPayload"],"Box":[27,"BoxPayload"],"Path":[28,"PathPayload"],"Polygon":[29,"PolygonPayload"],"Circle":[30,"CirclePayload"],"Money":[31,"i64"],"InternalChar":[32,"i32"],"Oid":[33,"i64"],"Xid":[34,"i64"],"Cid":[35,"i64"],"Snapshot":[36,"SnapshotPayload"],"Xid8":[37,"i64"],"PgLsn":[38,"i64"],"Tid":[39,"i64"],"Jsonpath":[40,"JsonpathPayload"],"JsonpathStoredText":[40,"String"],"Xml":[45,"String"],"XmlRenderedText":[45,"String"],"Aclitem":[46,"AclitemPayload"],"Tsvector":[47,"TsvectorPayload"],"Tsquery":[48,"TsqueryPayload"]}
// A value the caller supplied that its declared type rules out is a caller error, not an unknown
// CHECK input, so it rejects instead of evaluating.
function checkRustInvalid(name?: string): never { throw new TypeError(name === undefined ? 'CHECK input holds a malformed value' : 'CHECK input ' + name + ' holds a malformed value') }
// How reading a supplied value fails every check that reads it, before any check runs: with the
// error the server's input raises, or undecided because only the database decides the reading or
// the evaluator does not read the value. Converters return it in place of the value. A value its
// type allows but no driver sends, such as a fractional integer or a lone surrogate in text, fails
// the whole evaluation instead, naming the input.
class CheckReadFault {
  constructor(readonly failure: CheckFailure | CheckInputError) {}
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
function checkRustErrorFault(error: _checkRust.SqlError): CheckReadFault {
  return checkRustSqlFault(error.state.toString(36).toUpperCase().padStart(5, '0'), _checkRust.sqlErrorMessage(error).message)
}
function checkRustUndecidedFault(name: string, kind: 'database' | 'unsupported'): CheckReadFault {
  return new CheckReadFault(kind === 'database'
    ? { kind: 'database', waits: [], message: 'How the server reads the value given for ' + name + ' depends on the database or the session.' }
    : { kind: 'unsupported', message: 'The evaluator does not read the value given for ' + name + '.' })
}
function checkRustArrayNullness(row: object,name: string,elementType: string,elementKind: number,boundProfile: _checkRust.RangeBoundContext,...tree: string[]): _checkRust.BoolValue { return _checkRust.arrayIsNull(checkRustArray(row,name,elementType,elementKind,boundProfile,...tree)) }
function checkRustArray(row: object, name: string, elementType: string, elementKind: number,boundProfile: _checkRust.RangeBoundContext,...tree: string[]): _checkRust.ArrayValue {
  const input = Reflect.get(row,name)
  if (!Object.hasOwn(row,name) || input === undefined) return _checkRust.arrayUnknown()
  return checkRustArrayValue(input,elementType,elementKind,tree.length>=2 ? tree[1]!.length-1 : 0,tree,false,boundProfile)
}
function checkRustCompositeArrayNullness(row: object,name: string,plan: _checkRust.CompositeTypePlan,elementType:string): _checkRust.BoolValue {return _checkRust.arrayIsNull(checkRustCompositeArray(row,name,plan,elementType))}
function checkRustCompositeArray(row: object,name: string,plan: _checkRust.CompositeTypePlan,elementType:string): _checkRust.ArrayValue {
  if(!Object.hasOwn(row,name)||Reflect.get(row,name)===undefined)return _checkRust.arrayUnknown()
  return checkRustArrayValue(Reflect.get(row,name),elementType,plan.value.nodes[0]?.kind ?? 0,0,[],false,{nodes:[]},plan)
}
function checkRustArrayValue(input: unknown, elementType: string, elementKind: number, depth: number, tree: string[]=[], nested=false,boundProfile: _checkRust.RangeBoundContext={nodes:[]},compositePlan?: _checkRust.CompositeTypePlan): _checkRust.ArrayValue {
  if (input === null) return _checkRust.arrayNull()
  if (!input || typeof input !== 'object' || !('kind' in input)) return checkRustInvalid()
  if (input.kind === 'Unknown' || input.kind === 'Null') return {kind:input.kind}
  if (input.kind === 'Error') {
    if (!('value' in input) || !checkRustArrayField(input.value,'SqlError')) return checkRustInvalid()
    return {kind:'Error',value:input.value as _checkRust.SqlError}
  }
  if (input.kind !== 'Value' || !('value' in input) || !input.value || typeof input.value !== 'object') return checkRustInvalid()
  const value=input.value
  if (!('elementType' in value) || value.elementType !== elementType || !('elementKind' in value) || value.elementKind !== elementKind || !('dimensions' in value) || !Array.isArray(value.dimensions) || value.dimensions.length>6 || !('elements' in value) || !Array.isArray(value.elements) || value.elements.length>2147483647) return checkRustInvalid()
  const dimensions: _checkRust.ArrayDimension[]=[]
  for(const dimension of value.dimensions) {
    if (!checkRustArrayField(dimension,'ArrayDimension')) return checkRustInvalid()
    dimensions.push(dimension as _checkRust.ArrayDimension)
  }
  const elements: _checkRust.ArrayElement[]=[]
  for(const cell of value.elements) {
    const element=compositePlan ? checkRustCompositeCell(cell,compositePlan,0) : checkRustArrayElement(cell,elementKind,depth,tree,boundProfile)
    if (element===null) return checkRustInvalid()
    elements.push(element)
  }
  let nullBitmap: _checkRust.BoolValue={kind:'Unknown'}
  if ('nullBitmap' in value && value.nullBitmap !== undefined) {
    const flag=value.nullBitmap
    if (!flag || typeof flag !== 'object' || !('kind' in flag)) return checkRustInvalid()
    if (flag.kind==='Value' && 'value' in flag && typeof flag.value==='boolean') nullBitmap={kind:'Value',value:flag.value}
    else if (flag.kind==='Null' || flag.kind==='Error') nullBitmap={kind:'Null'}
    else if (flag.kind!=='Unknown') return checkRustInvalid()
  }
  const payload: _checkRust.ArrayPayload={elementType,elementKind,dimensions,elements,nullBitmap}
  if (!_checkRust.arrayDimensionsValid(dimensions,elements.length) || (nullBitmap.kind==='Value'&&!nullBitmap.value&&elements.some((cell)=>cell.kind==='Null'))) return checkRustInvalid()
  const result: _checkRust.ArrayValue={kind:'Value',value:payload}
  if(compositePlan)return _checkRust.arrayFromCoercedCompositePlan(result,elementType,compositePlan)
  if(nested) return result
  if(boundProfile.nodes.length) {
    if(tree.length===7) return _checkRust.arrayFromCoercedRangeTypedProfileTree(result,tree[0]!,tree[1]!,tree[2]!,tree[3]!,tree[4]!.codePointAt(0)!,tree[5]!.codePointAt(0)!,tree[6]!.codePointAt(0)!,boundProfile)
    if(tree.length===8) return _checkRust.arrayFromCoercedMultirangeTypedProfileTree(result,tree[0]!,tree[1]!,tree[2]!,tree[3]!,tree[4]!,tree[5]!.codePointAt(0)!,tree[6]!.codePointAt(0)!,tree[7]!.codePointAt(0)!,boundProfile)
    return _checkRust.arrayUnresolved(2)
  }
  if(tree.length===9) return _checkRust.arrayFromCoercedRangeDefinedProfileTree(result,tree[0]!,tree[1]!,tree[2]!,tree[3]!,tree[4]!.codePointAt(0)!,tree[5]!.codePointAt(0)!,tree[6]!.codePointAt(0)!,tree[7]!,Number(tree[8]))
  if(tree.length===10) return _checkRust.arrayFromCoercedMultirangeDefinedProfileTree(result,tree[0]!,tree[1]!,tree[2]!,tree[3]!,tree[4]!,tree[5]!.codePointAt(0)!,tree[6]!.codePointAt(0)!,tree[7]!.codePointAt(0)!,tree[8]!,Number(tree[9]))
  if(tree.length===7 && tree[4]!.length===1 && tree[5]!.length===1 && tree[6]!.length===1) return _checkRust.arrayFromCoercedRangeProfileTree(result,tree[0]!,tree[1]!,tree[2]!,tree[3]!,tree[4]!.codePointAt(0)!,tree[5]!.codePointAt(0)!,tree[6]!.codePointAt(0)!)
  if(tree.length===8 && tree[5]!.length===1 && tree[6]!.length===1 && tree[7]!.length===1) return _checkRust.arrayFromCoercedMultirangeProfileTree(result,tree[0]!,tree[1]!,tree[2]!,tree[3]!,tree[4]!,tree[5]!.codePointAt(0)!,tree[6]!.codePointAt(0)!,tree[7]!.codePointAt(0)!)
  return tree.length>=2 ? _checkRust.arrayFromCoercedTree(result,tree[0]!,tree[1]!) : _checkRust.arrayFromCoercedValue(result,elementType,elementKind)
}
function checkRustComposite(row:object,name:string,plan:_checkRust.CompositeTypePlan):_checkRust.CompositeValue {
  if(!Object.hasOwn(row,name)||Reflect.get(row,name)===undefined)return _checkRust.compositeUnknown()
  const input=Reflect.get(row,name)
  if(input===null)return _checkRust.compositeNull()
  if(!input||typeof input!=='object'||!('kind' in input))return checkRustInvalid(name)
  if(input.kind==='Null')return _checkRust.compositeNull()
  if(input.kind==='Unknown')return _checkRust.compositeUnknown()
  if(input.kind==='Error')return 'value' in input&&checkRustArrayField(input.value,'SqlError')?{kind:'Error',value:input.value as _checkRust.SqlError}:checkRustInvalid(name)
  if(input.kind!=='Value'||!('value' in input))return checkRustInvalid(name)
  const value=checkRustCompositeCell({kind:'Composite',value:input.value},plan,0)
  return value?.kind==='Composite'?_checkRust.compositeFromCoercedPlan({kind:'Value',value:value.value},plan):checkRustInvalid(name)
}
function checkRustCompositeCell(input:unknown,plan:_checkRust.CompositeTypePlan,index:number):_checkRust.ArrayElement|null {
  if(!input||typeof input!=='object'||!('kind' in input))return null
  if(input.kind==='Unknown'||input.kind==='Null'||input.kind==='Error')return checkRustArrayElement(input,0,0)
  const node=plan.value.nodes[index]
  if(!node)return null
  if(node.kind===42||node.kind===43)return checkRustProfiledBound(input,node.boundProfile,0)
  if(node.kind!==41&&node.kind!==44)return checkRustArrayElement(input,node.kind,0)
  if(!('value' in input)||!input.value||typeof input.value!=='object')return null
  const p=input.value
  if(node.kind===44){
    if(input.kind!=='Composite'||!('typeName' in p)||p.typeName!==node.typeName||!('fields' in p)||!Array.isArray(p.fields)||p.fields.length!==node.fields.length)return null
    const fields:_checkRust.ArrayElement[]=[]
    for(let i=0;i<p.fields.length;i++){const child=checkRustCompositeCell(p.fields[i],plan,node.fields[i]!);if(child===null)return null;fields.push(child)}
    return {kind:'Composite',value:{typeName:node.typeName,fields}}
  }
  const child=plan.value.nodes[node.child]
  if(!child||input.kind!=='Array'||!('elementType' in p)||p.elementType!==node.elementType||!('elementKind' in p)||p.elementKind!==child.kind||!('dimensions' in p)||!Array.isArray(p.dimensions)||p.dimensions.length>6||!('elements' in p)||!Array.isArray(p.elements)||p.elements.length>2147483647)return null
  const dimensions:_checkRust.ArrayDimension[]=[],elements:_checkRust.ArrayElement[]=[]
  for(const dimension of p.dimensions){if(!checkRustArrayField(dimension,'ArrayDimension'))return null;dimensions.push(dimension as _checkRust.ArrayDimension)}
  for(const element of p.elements){const value=checkRustCompositeCell(element,plan,node.child);if(value===null)return null;elements.push(value)}
  let nullBitmap:_checkRust.BoolValue={kind:'Unknown'}
  if('nullBitmap' in p&&p.nullBitmap!==undefined){
    const flag=p.nullBitmap
    if(!flag||typeof flag!=='object'||!('kind' in flag))return null
    if(flag.kind==='Value'&&'value' in flag&&typeof flag.value==='boolean')nullBitmap={kind:'Value',value:flag.value}
    else if(flag.kind==='Null'||flag.kind==='Error')nullBitmap={kind:'Null'}
    else if(flag.kind!=='Unknown')return null
  }
  const array:_checkRust.ArrayPayload={elementType:node.elementType,elementKind:child.kind,dimensions,elements,nullBitmap}
  return _checkRust.arrayDimensionsValid(dimensions,elements.length)&&!(nullBitmap.kind==='Value'&&!nullBitmap.value&&elements.some((cell)=>cell.kind==='Null'))?{kind:'Array',value:array}:null
}

function checkRustProfiledBound(input:unknown,profile:_checkRust.RangeBoundContext,index:number):_checkRust.ArrayElement|null {
  if(!input || typeof input!=='object' || !('kind' in input))return null
  if(input.kind==='Unknown' || input.kind==='Null' || input.kind==='Error')return checkRustArrayElement(input,0,0)
  const node=profile.nodes[index]
  if(!node)return null
  if(node.kind===6 && input.kind==='Enum' && 'value' in input && input.value && typeof input.value==='object' && 'ordinal' in input.value)return checkRustArrayElement({kind:'Enum',value:{ordinal:input.value.ordinal,labelOid:0n}},6,0)
  if(node.kind===44){
    if(input.kind!=='Composite' || !('value' in input) || !input.value || typeof input.value!=='object')return null
    const p=input.value
    if(!('typeName' in p) || p.typeName!==node.typeName || !('fields' in p) || !Array.isArray(p.fields) || p.fields.length!==node.fields.length)return null
    const fields:_checkRust.ArrayElement[]=[]
    for(let i=0;i<p.fields.length;i++){const cell=checkRustProfiledBound(p.fields[i],profile,node.fields[i]!.child);if(cell===null)return null;fields.push(cell)}
    return{kind:'Composite',value:{typeName:node.typeName,fields}}
  }
  if(node.kind<41 || node.kind>=45)return checkRustArrayElement(input,node.kind,0)
  const child=profile.nodes[node.child]
  if(!child || !('value' in input) || !input.value || typeof input.value!=='object')return null
  const p=input.value
  if(node.kind===41) {
    if(input.kind!=='Array' || !('elementType' in p) || p.elementType!==node.elementType || !('elementKind' in p) || p.elementKind!==child.kind || !('dimensions' in p) || !Array.isArray(p.dimensions) || p.dimensions.length>6 || !('elements' in p) || !Array.isArray(p.elements) || p.elements.length>2147483647)return null
    const dimensions:_checkRust.ArrayDimension[]=[],elements:_checkRust.ArrayElement[]=[]
    for(const d of p.dimensions){if(!checkRustArrayField(d,'ArrayDimension'))return null;dimensions.push(d as _checkRust.ArrayDimension)}
    for(const cell of p.elements){const value=checkRustProfiledBound(cell,profile,node.child);if(value===null)return null;elements.push(value)}
    let nullBitmap:_checkRust.BoolValue={kind:'Unknown'}
    if('nullBitmap' in p && p.nullBitmap!==undefined){
      const flag=p.nullBitmap
      if(!flag || typeof flag!=='object' || !('kind' in flag))return null
      if(flag.kind==='Value' && 'value' in flag && typeof flag.value==='boolean')nullBitmap={kind:'Value',value:flag.value}
      else if(flag.kind==='Null' || flag.kind==='Error')nullBitmap={kind:'Null'}
      else if(flag.kind!=='Unknown')return null
    }
    const array:_checkRust.ArrayPayload={elementType:node.elementType,elementKind:child.kind,dimensions,elements,nullBitmap}
    return _checkRust.arrayDimensionsValid(dimensions,elements.length)&&!(nullBitmap.kind==='Value'&&!nullBitmap.value&&elements.some((cell)=>cell.kind==='Null'))?{kind:'Array',value:array}:null
  }
  if(node.kind===42) {
    if(input.kind!=='Range' || !('typeName' in p) || p.typeName!==node.typeName || !('elementType' in p) || p.elementType!==node.elementType || !('elementKind' in p) || p.elementKind!==child.kind || !('empty' in p) || typeof p.empty!=='boolean' || !('lowerInclusive' in p) || typeof p.lowerInclusive!=='boolean' || !('upperInclusive' in p) || typeof p.upperInclusive!=='boolean' || !('bounds' in p) || !Array.isArray(p.bounds) || p.bounds.length>2)return null
    const bounds:_checkRust.ArrayElement[]=[]
    for(const bound of p.bounds){const value=checkRustProfiledBound(bound,profile,node.child);if(value===null)return null;bounds.push(value)}
    return{kind:'Range',value:{typeName:node.typeName,elementType:node.elementType,elementKind:child.kind,empty:p.empty,lowerInclusive:p.lowerInclusive,upperInclusive:p.upperInclusive,bounds,support:_checkRust.makeRangeSupport(child.comparison,node.canonical),boundProfile:_checkRust.rangeBoundContextBranch(profile,node.child),enumLabels:child.enumLabels,enumCount:child.enumCount}}
  }
  if(node.kind===43) {
    const leaf=profile.nodes[child.child]
    if(input.kind!=='Multirange' || child.kind!==42 || !leaf || !('typeName' in p) || p.typeName!==node.typeName || !('rangeType' in p) || p.rangeType!==node.elementType || !('elementType' in p) || p.elementType!==child.elementType || !('elementKind' in p) || p.elementKind!==leaf.kind || !('ranges' in p) || !Array.isArray(p.ranges) || p.ranges.length>2147483647)return null
    const ranges:_checkRust.RangeValue[]=[]
    for(const span of p.ranges){
      if(!span || typeof span!=='object' || !('kind' in span))return null
      if(span.kind==='Unknown' || span.kind==='Null'){ranges.push({kind:span.kind});continue}
      if(span.kind==='Error'){if(!('value' in span) || !checkRustArrayField(span.value,'SqlError'))return null;ranges.push({kind:'Error',value:span.value as _checkRust.SqlError});continue}
      if(span.kind!=='Value' || !('value' in span))return null
      const value=checkRustProfiledBound({kind:'Range',value:span.value},profile,node.child)
      if(value===null || value.kind!=='Range')return null
      ranges.push({kind:'Value',value:value.value})
    }
    return{kind:'Multirange',value:{typeName:node.typeName,rangeType:node.elementType,elementType:child.elementType,elementKind:leaf.kind,support:_checkRust.makeRangeSupport(leaf.comparison,child.canonical),ranges}}
  }
  return null
}
function checkRustArrayElement(input: unknown, family: number, depth: number, tree: string[]=[],boundProfile: _checkRust.RangeBoundContext={nodes:[]}): _checkRust.ArrayElement | null {
  if (!input || typeof input !== 'object' || !('kind' in input)) return null
  if (input.kind==='Unknown' || input.kind==='Null') return {kind:input.kind}
  if (input.kind==='Error') return 'value' in input && checkRustArrayField(input.value,'SqlError') ? {kind:'Error',value:input.value as _checkRust.SqlError} : null
  if(input.kind==='Array' && family===41) {
    if(depth<1 || !('value' in input) || !input.value || typeof input.value!=='object') return null
    const value=input.value
    if(!('elementType' in value) || typeof value.elementType!=='string' || !('elementKind' in value) || !checkRustArrayField(value.elementKind,'i32')) return null
    const result=checkRustArrayValue({kind:'Value',value},value.elementType,value.elementKind as number,depth-1,tree,true,boundProfile)
    return result.kind==='Value' ? {kind:'Array',value:result.value} : null
  }
  if(input.kind==='Multirange') {
    if(family!==43 || (tree.length!==6 && tree.length!==8 && tree.length!==10) || tree[5]!.length!==1 || !('value' in input) || !input.value || typeof input.value!=='object') return null
    const p=input.value,kind=tree[5]!.codePointAt(0)!
    if(!('typeName' in p) || p.typeName!==tree[2] || !('rangeType' in p) || p.rangeType!==tree[3] || !('elementType' in p) || p.elementType!==tree[4] || !('elementKind' in p) || p.elementKind!==kind || !('ranges' in p) || !Array.isArray(p.ranges) || p.ranges.length>2147483647) return null
    const ranges:_checkRust.RangeValue[]=[]
    for(const span of p.ranges) {
      if(!span || typeof span!=='object' || !('kind' in span)) return null
      if(span.kind==='Unknown' || span.kind==='Null') {ranges.push({kind:span.kind});continue}
      if(span.kind==='Error') {
        if(!('value' in span) || !checkRustArrayField(span.value,'SqlError')) return null
        ranges.push({kind:'Error',value:span.value as _checkRust.SqlError});continue
      }
      if(span.kind!=='Value' || !('value' in span)) return null
      const value=checkRustArrayElement({kind:'Range',value:span.value},42,0,[tree[0]!,tree[1]!,tree[3]!,tree[4]!,tree[5]!,...(tree.length===10 ? [tree[6]!,tree[7]!,tree[8]!,tree[9]!] : [])],boundProfile)
      if(value===null || value.kind!=='Range') return null
      ranges.push({kind:'Value',value:value.value})
    }
    return {kind:'Multirange',value:{typeName:tree[2]!,rangeType:tree[3]!,elementType:tree[4]!,elementKind:kind,support:_checkRust.rangeBuiltinSupport(tree[3]!,tree[4]!,kind),ranges}}
  }
  if(input.kind==='Range') {
    if(family!==42 || (tree.length!==5 && tree.length!==7 && tree.length!==9) || tree[4]!.length!==1 || !('value' in input) || !input.value || typeof input.value!=='object') return null
    const p=input.value
    const kind=tree[4]!.codePointAt(0)!
    if(!('typeName' in p) || p.typeName!==tree[2] || !('elementType' in p) || p.elementType!==tree[3] || !('elementKind' in p) || p.elementKind!==kind || !('empty' in p) || typeof p.empty!=='boolean' || !('lowerInclusive' in p) || typeof p.lowerInclusive!=='boolean' || !('upperInclusive' in p) || typeof p.upperInclusive!=='boolean' || !('bounds' in p) || !Array.isArray(p.bounds) || p.bounds.length>2) return null
    const bounds:_checkRust.ArrayElement[]=[]
    for(const bound of p.bounds) {
      const cell=boundProfile.nodes.length?checkRustProfiledBound(bound,boundProfile,0):checkRustArrayElement(bound,kind,0)
      if(cell===null) return null
      bounds.push(cell)
    }
    return {kind:'Range',value:{typeName:tree[2]!,elementType:tree[3]!,elementKind:kind,enumLabels:tree.length===9 ? tree[7]! : '',enumCount:tree.length===9 ? Number(tree[8]) : -1,boundProfile,support:_checkRust.rangeBuiltinSupport(tree[2]!,tree[3]!,kind),empty:p.empty,lowerInclusive:p.lowerInclusive,upperInclusive:p.upperInclusive,bounds}}
  }
  if (input.kind==='Float4UnspecifiedNan' && family===19) return {kind:'Float4UnspecifiedNan'}
  if (input.kind==='Float8UnspecifiedNan' && family===20) return {kind:'Float8UnspecifiedNan'}
  if (input.kind==='TextNonNull' && family===8) return {kind:'TextNonNull'}
  if (input.kind==='BoxNonNull' && family===27) return {kind:'BoxNonNull'}
  if(input.kind==='XmlNonNull' && family===45) {
    if(!('value' in input)||!input.value||typeof input.value!=='object'||!('document' in input.value))return null
    const document=input.value.document,content='content' in input.value?input.value.content:{kind:'Unknown'}
    const valid=(flag:unknown):flag is _checkRust.BoolValue=>!!flag&&typeof flag==='object'&&'kind' in flag&&(flag.kind==='Unknown'||flag.kind==='Value'&&'value' in flag&&typeof flag.value==='boolean')
    if(!valid(document)||!valid(content))return null
    const checked=_checkRust.makeXmlKnowledge(document,content)
    return checked.kind==='NonNull'?{kind:'XmlNonNull',value:checked.value}:null
  }
  if (input.kind==='ByteaUnspecified' && family===15 && 'value' in input && checkRustArrayField(input.value,'i32') && (input.value as number)>=0) return {kind:'ByteaUnspecified',value:input.value as number}
  if(input.kind==='JsonpathStoredText' && 'value' in input && input.value==='') return null
  const variants = checkRustArrayProfiles
  const variant=typeof input.kind==='string' ? variants[input.kind] : undefined
  if (!variant || variant[0]!==family || !('value' in input) || !checkRustArrayField(input.value,variant[1])) return null
  return input as _checkRust.ArrayElement
}
function checkRustArrayField(value: unknown, shape: string): boolean {
  if (shape==='AclitemPayload') return !!value && typeof value==='object' && ['grantee','grantor','privileges','grantOptions'].every(field=>{const word=Reflect.get(value,field);return typeof word==='bigint' && word>=0n && word<=4294967295n})

  if (shape==='i16') return typeof value==='number' && Number.isInteger(value) && value>=-32768 && value<=32767
  if (shape==='i32') return typeof value==='number' && Number.isInteger(value) && value>=-2147483648 && value<=2147483647
  if (shape==='u32') return typeof value==='number' && Number.isInteger(value) && value>=0 && value<=4294967295
  if (shape==='usize') return typeof value==='number' && Number.isInteger(value) && value>=0 && value<=2147483647
  if (shape==='i64') return typeof value==='bigint' && value>=-9223372036854775808n && value<=9223372036854775807n
  if (shape==='bool') return typeof value==='boolean'
  if (shape==='String') return typeof value==='string' && !value.includes(String.fromCharCode(0)) && Array.from(value).every(character=>{const code=character.codePointAt(0)!;return code<55296 || code>57343})
  if (shape==='char') return typeof value==='string' && Array.from(value).length===1 && checkRustArrayField(value,'String')
  if (shape.startsWith('Vec<')) return Array.isArray(value) && value.length<=2147483647 && Array.from(value).every(element=>checkRustArrayField(element,shape.slice(4,-1)))
  if (!value || typeof value!=='object') return false
  if (shape==='BoxValue') {
    if (!('kind' in value)) return false
    if (value.kind==='Unknown' || value.kind==='NonNull') return true
    return value.kind==='Value' && 'value' in value && checkRustArrayField(value.value,'BoxPayload')
  }
  const records = checkRustArrayRecords
  const fields=records[shape]
  return fields!==undefined && Object.entries(fields).every(([name,type])=>Object.hasOwn(value,name) && checkRustArrayField(Reflect.get(value,name),type))
}
// The driver sends an identifier as its decimal text, which the type's input reads as
// uint32in_subr does: a negative number down to -2^31 wraps around, and one past 2^32 - 1 or
// below -(2^32 - 1) is out of range. Between those, strtoul wraps a negative number around where
// it is 32 bits wide and the server refuses it where it is 64, so the platform decides. A number
// that is no safe integer is none a driver sends as one.
function checkRustUnsigned32(value: unknown, name: string, type: string): bigint | CheckReadFault {
  if (typeof value !== 'number') return checkRustInvalid(name)
  if (!Number.isSafeInteger(value)) return checkRustMalformed(name)
  if (value < -4294967295 || value > 4294967295) return checkRustOutOfRange(BigInt(value), type)
  if (value < -2147483648) return checkRustUndecidedFault(name, 'database')
  return BigInt(value < 0 ? value + 4294967296 : value)
}
function checkRustXid(row: object, name: string): _checkRust.XidValue | CheckReadFault {
  const value = Reflect.get(row, name)
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.xidUnknown()
  if (value === null) return _checkRust.xidNull()
  const read = checkRustUnsigned32(value, name, 'xid')
  return read instanceof CheckReadFault ? read : _checkRust.makeXidValue(read)
}
function checkRustCid(row: object, name: string): _checkRust.CidValue | CheckReadFault {
  const value = Reflect.get(row, name)
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.cidUnknown()
  if (value === null) return _checkRust.cidNull()
  const read = checkRustUnsigned32(value, name, 'cid')
  return read instanceof CheckReadFault ? read : _checkRust.makeCidValue(read)
}
function checkRustInternalChar(row: object, name: string, utf8: boolean): _checkRust.InternalCharValue | CheckReadFault {
  const value = Reflect.get(row, name)
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.internalCharUnknown()
  if (value === null) return _checkRust.internalCharNull()
  if (typeof value !== 'string') return checkRustInvalid(name)
  if (value.includes(String.fromCharCode(0)) || checkRustLoneSurrogate(value)) return checkRustMalformed(name)
  const bytes = new TextEncoder().encode(value)
  // Another server encoding stores a non-ASCII character's first byte differently.
  if (!utf8 && bytes.some((byte) => byte > 127)) return _checkRust.internalCharUnknown()
  // charin: a four-byte \\ooo escape names one byte; otherwise the first byte, or 0 when empty.
  const octal = (byte: number) => byte >= 48 && byte <= 55
  if (bytes.length === 4 && bytes[0] === 92 && octal(bytes[1]!) && octal(bytes[2]!) && octal(bytes[3]!))
    return _checkRust.makeInternalCharValue((((bytes[1]! - 48) << 6) + ((bytes[2]! - 48) << 3) + (bytes[3]! - 48)) & 255)
  return _checkRust.makeInternalCharValue(bytes[0] ?? 0)
}
function checkRustMultirange(row: object, name: string, typeName: string, rangeType: string, elementType: string, elementKind: number, enumLabels: string, enumCount: number,boundProfile: _checkRust.RangeBoundContext={nodes:[]}): _checkRust.MultirangeValue {
  const input=Reflect.get(row,name)
  if (!Object.hasOwn(row,name) || input===undefined) return _checkRust.multirangeUnknown()
  if (input===null) return _checkRust.multirangeNull()
  if (!input || typeof input!=='object' || !('kind' in input)) return checkRustInvalid(name)
  if (input.kind==='Unknown' || input.kind==='Null') return {kind:input.kind}
  if (input.kind==='Error') return 'value' in input && checkRustArrayField(input.value,'SqlError') ? {kind:'Error',value:input.value as _checkRust.SqlError} : checkRustInvalid(name)
  if (input.kind!=='Value' || !('value' in input) || !input.value || typeof input.value!=='object') return checkRustInvalid(name)
  const p=input.value
  if (!('typeName' in p) || p.typeName!==typeName || !('rangeType' in p) || p.rangeType!==rangeType || !('elementType' in p) || p.elementType!==elementType || !('elementKind' in p) || p.elementKind!==elementKind || !('ranges' in p) || !Array.isArray(p.ranges)) return checkRustInvalid(name)
  const ranges: _checkRust.RangeValue[]=[]
  for (const span of p.ranges) {
    if (span && typeof span==='object' && 'kind' in span && span.kind==='Value') {
      if (!('value' in span) || !span.value || typeof span.value!=='object' || !('typeName' in span.value) || span.value.typeName!==rangeType || !('elementType' in span.value) || span.value.elementType!==elementType || !('elementKind' in span.value) || span.value.elementKind!==elementKind) return checkRustInvalid(name)
    }
    const value=checkRustRange({span},'span',enumLabels,enumCount,boundProfile)
    ranges.push(value)
    if(value.kind==='Unknown' || value.kind==='Error') break
  }
  return _checkRust.makeCoercedMultirangeValue({typeName,rangeType,elementType,elementKind,support:_checkRust.rangeBuiltinSupport(rangeType,elementType,elementKind),ranges})
}
function checkRustRange(row: object, name: string, enumLabels: string, enumCount: number,boundProfile: _checkRust.RangeBoundContext={nodes:[]}): _checkRust.RangeValue {
  const input=Reflect.get(row,name)
  if (!Object.hasOwn(row,name) || input===undefined) return _checkRust.rangeUnknown()
  if (input===null) return _checkRust.rangeNull()
  if (!input || typeof input!=='object' || !('kind' in input)) return checkRustInvalid(name)
  if (input.kind==='Unknown' || input.kind==='Null') return {kind:input.kind}
  if (input.kind==='Error') return 'value' in input && checkRustArrayField(input.value,'SqlError') ? {kind:'Error',value:input.value as _checkRust.SqlError} : checkRustInvalid(name)
  if (input.kind!=='Value' || !('value' in input) || !input.value || typeof input.value!=='object') return checkRustInvalid(name)
  const p=input.value
  if (!('typeName' in p) || !checkRustArrayField(p.typeName,'String') || !('elementType' in p) || !checkRustArrayField(p.elementType,'String') || !('elementKind' in p) || !checkRustArrayField(p.elementKind,'i32') || !('empty' in p) || typeof p.empty!=='boolean' || !('lowerInclusive' in p) || typeof p.lowerInclusive!=='boolean' || !('upperInclusive' in p) || typeof p.upperInclusive!=='boolean' || !('bounds' in p) || !Array.isArray(p.bounds) || p.bounds.length>2) return checkRustInvalid(name)
  const bounds: _checkRust.ArrayElement[]=[]
  for (const bound of p.bounds) {
    const cell=boundProfile.nodes.length?checkRustProfiledBound(bound,boundProfile,0):checkRustArrayElement(bound,p.elementKind as number,0)
    if (cell===null) return checkRustInvalid(name)
    bounds.push(cell)
  }
  return _checkRust.makeCoercedRangeValue({typeName:p.typeName as string,elementType:p.elementType as string,elementKind:p.elementKind as number,enumLabels,enumCount,boundProfile,support:_checkRust.rangeBuiltinSupport(p.typeName as string,p.elementType as string,p.elementKind as number),empty:p.empty,lowerInclusive:p.lowerInclusive,upperInclusive:p.upperInclusive,bounds})
}
function checkRustRangeColumn(row: object, name: string, convert: (value: unknown, name: string) => _checkRust.RangeValue | CheckReadFault): _checkRust.RangeValue | CheckReadFault {
  const value = Reflect.get(row, name)
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.rangeUnknown()
  if (value === null) return _checkRust.rangeNull()
  return convert(value, name)
}
// The evaluator's range constructor orders and canonicalizes the bounds as range_in does.
function checkRustPublicRange(value: unknown, name: string, typeName: string, elementType: string, kind: number, support: _checkRust.RangeSupport, labels: string, count: number, bound: (value: unknown, name: string) => _checkRust.ArrayElement | CheckReadFault, profile?: _checkRust.RangeBoundContext): _checkRust.RangeValue | CheckReadFault {
  if (!value || typeof value !== 'object' || !('empty' in value) || typeof value.empty !== 'boolean') return checkRustInvalid(name)
  if (value.empty) {
    const none: _checkRust.ArrayElement = { kind: 'Null' }
    if (profile) return _checkRust.rangeFromTypedBounds(typeName, elementType, kind, true, false, false, none, none, support, '', -1, profile)
    return labels ? _checkRust.rangeFromDefinedBounds(typeName, elementType, kind, true, false, false, none, none, support, labels, count) : _checkRust.rangeFromProfiledBounds(typeName, elementType, kind, true, false, false, none, none, support)
  }
  if (!('lower' in value) || !('upper' in value)) return checkRustInvalid(name)
  // A bound is null when unbounded, else its value and whether it is inclusive.
  const side = (item: unknown): { value: unknown; inclusive: boolean } | null => {
    if (item === null) return null
    if (!item || typeof item !== 'object' || !('value' in item) || !('inclusive' in item) || typeof item.inclusive !== 'boolean' || item.value === null || item.value === undefined) return checkRustInvalid(name)
    return { value: item.value, inclusive: item.inclusive }
  }
  const lowerSide = side(value.lower)
  const upperSide = side(value.upper)
  const parts = checkRustParts(name)
  const cell = (item: { value: unknown } | null): _checkRust.ArrayElement => (item === null ? { kind: 'Null' } : parts.read(bound(item.value, name)))
  const lower = cell(lowerSide)
  const upper = cell(upperSide)
  const failure = parts.done()
  if (failure) return failure
  const flags = _checkRust.makeTextValue((lowerSide?.inclusive ? '[' : '(') + (upperSide?.inclusive ? ']' : ')'))
  if (profile) return _checkRustOperations.rangeConstructTyped(typeName, elementType, kind, lower, upper, flags, support, '', -1, profile)
  return labels ? _checkRustOperations.rangeConstructDefined(typeName, elementType, kind, lower, upper, flags, support, labels, count) : _checkRustOperations.rangeConstructWithSupport(typeName, elementType, kind, lower, upper, flags, support)
}
function checkRustMultirangeColumn(row: object, name: string, convert: (value: unknown, name: string) => _checkRust.MultirangeValue | CheckReadFault): _checkRust.MultirangeValue | CheckReadFault {
  const value = Reflect.get(row, name)
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.multirangeUnknown()
  if (value === null) return _checkRust.multirangeNull()
  return convert(value, name)
}
// The evaluator's multirange constructor sorts, drops empty ranges and merges as multirange_in does.
function checkRustPublicMultirange(value: unknown, name: string, typeName: string, rangeType: string, elementType: string, kind: number, support: _checkRust.RangeSupport, range: (value: unknown, name: string) => _checkRust.RangeValue | CheckReadFault): _checkRust.MultirangeValue | CheckReadFault {
  if (!Array.isArray(value)) return checkRustInvalid(name)
  let members = _checkRust.makeArrayArguments(rangeType, 42)
  const parts = checkRustParts(name)
  for (const item of value) {
    if (item === null || item === undefined) return checkRustInvalid(name)
    const span = range(item, name)
    members = _checkRust.appendArrayArgument(members, parts.read(span instanceof CheckReadFault ? span : _checkRust.arrayElementFromRange(span)))
  }
  const failure = parts.done()
  if (failure) return failure
  return _checkRustOperations.multirangeConstructArrayWithSupport(_checkRust.finishArrayConstructor(members), typeName, rangeType, elementType, kind, support)
}
// The server reads a supplied value before any check runs: a value its input rejects fails every
// check that reads it, and one whose reading is undecided leaves each of them undecided.
function checkRustRead<T extends { kind: string }>(row: object, name: string, value: T | CheckReadFault): T | CheckReadFault {
  if (value instanceof CheckReadFault) return value
  if (value.kind === 'Error') return checkRustErrorFault((value as unknown as { value: _checkRust.SqlError }).value)
  if ((value.kind === 'Unknown' || value.kind === 'Unimplemented') && Object.hasOwn(row, name) && Reflect.get(row, name) !== undefined) return checkRustUndecidedFault(name, value.kind === 'Unknown' ? 'database' : 'unsupported')
  return value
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
// The domain's checks come in the order the server meets them. The leading planned ones fail while
// the server plans them, which it does on its first read of a value of the domain, before the base
// type's input and the NOT NULL constraint; the rest decide the value after those.
function checkRustDomainCell(value: unknown, name: string, domain: string, notNull: boolean, base: (value: unknown, name: string) => _checkRust.ArrayElement | CheckReadFault, evaluate: (() => CheckEvaluations) | null, planned: number): _checkRust.ArrayElement | CheckReadFault {
  const element = base(value, name)
  if (element instanceof CheckReadFault && element.failure.kind === 'conversion') return element
  let results: readonly CheckEvaluation[] | undefined
  const first = (from: number, to: number): CheckReadFault | undefined => {
    if (results === undefined) {
      const evaluated = evaluate?.() ?? { ok: true, value: [] }
      if (!evaluated.ok) return checkRustMalformed(name)
      results = evaluated.value
    }
    for (const { constraint, result } of results.slice(from, to)) {
      if (!result.ok) return result.error.kind === 'sql' ? new CheckReadFault(result.error) : checkRustUndecidedFault(name, result.error.kind)
      if (result.value === false) return checkRustSqlFault('23514', 'value for domain ' + domain + ' violates check constraint "' + constraint + '"')
    }
    return undefined
  }
  const failedPlanning = planned > 0 ? first(0, planned) : undefined
  if (failedPlanning) return failedPlanning
  if (element instanceof CheckReadFault) return element
  if (value === null && notNull) return checkRustSqlFault('23502', 'domain ' + domain + ' does not allow null values')
  return first(planned, Infinity) ?? element
}
// Values of types whose conversion is not built: a well-formed value is one the evaluator does not
// read.
function checkRustUnsupportedElement(): _checkRust.ArrayElement {
  return { kind: 'Unimplemented' }
}
function checkRustUnsupportedArray(value: unknown, name: string): _checkRust.ArrayValue {
  return Array.isArray(value) ? { kind: 'Unimplemented' } : checkRustInvalid(name)
}
function checkRustUnsupportedRange(value: unknown, name: string): _checkRust.RangeValue {
  return value !== null && typeof value === 'object' ? { kind: 'Unimplemented' } : checkRustInvalid(name)
}
function checkRustUnsupportedMultirange(value: unknown, name: string): _checkRust.MultirangeValue {
  return Array.isArray(value) ? { kind: 'Unimplemented' } : checkRustInvalid(name)
}
function checkRustUnsupportedComposite(value: unknown, name: string): _checkRust.CompositeValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? { kind: 'Unimplemented' } : checkRustInvalid(name)
}
function checkRustCompositeColumn(row: object, name: string, convert: (value: unknown, name: string) => _checkRust.CompositeValue | CheckReadFault): _checkRust.CompositeValue | CheckReadFault {
  const value = Reflect.get(row, name)
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.compositeUnknown()
  if (value === null) return _checkRust.compositeNull()
  return convert(value, name)
}
// A composite is an object of its fields in attribute order; queries send a missing field as NULL.
function checkRustPublicComposite(value: unknown, name: string, typeName: string, fields: readonly string[], convert: readonly ((value: unknown, name: string) => _checkRust.ArrayElement | CheckReadFault)[]): _checkRust.CompositeValue | CheckReadFault {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return checkRustInvalid(name)
  let composite = _checkRust.makeCompositeFields(typeName)
  const parts = checkRustParts(name)
  fields.forEach((field, index) => {
    const item = Reflect.get(value, field)
    composite = _checkRust.appendCompositeField(composite, parts.read(convert[index]!(item === undefined ? null : item, name)))
  })
  return parts.done() ?? composite
}
function checkRustArrayColumn(row: object, name: string, convert: (value: unknown, name: string) => _checkRust.ArrayValue | CheckReadFault): _checkRust.ArrayValue | CheckReadFault {
  const value = Reflect.get(row, name)
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.arrayUnknown()
  if (value === null) return _checkRust.arrayNull()
  return convert(value, name)
}
// An array has the dimension counts its column declares, each level a list, and array_in's rules
// apply: sub-arrays must match and an array without elements has no dimensions. Below the declared
// levels a list is one element, as when the element type is itself a list.
function checkRustPublicArray(value: unknown, name: string, elementType: string, kind: number, element: (value: unknown, name: string) => _checkRust.ArrayElement | CheckReadFault, dimensions: readonly number[]): _checkRust.ArrayValue | CheckReadFault {
  let depth = dimensions[0]!
  if (dimensions.length > 1) {
    if (!value || typeof value !== 'object' || !('dimensions' in value) || !('elements' in value) || typeof value.dimensions !== 'number' || !dimensions.includes(value.dimensions)) return checkRustInvalid(name)
    depth = value.dimensions
    value = value.elements
  }
  const lengths: number[] = []
  const cells: unknown[] = []
  const parts = checkRustParts(name)
  const walk = (items: unknown, level: number): void => {
    if (!Array.isArray(items)) return checkRustInvalid(name)
    if (lengths.length === level) lengths.push(items.length)
    else if (lengths[level] !== items.length) parts.fail(checkRustSqlFault('22P02', 'malformed array literal'))
    for (const item of items) {
      if (level + 1 < depth) walk(item, level + 1)
      else cells.push(item)
    }
  }
  walk(value, 0)
  let args = _checkRust.makeArrayArguments(elementType, kind)
  if (cells.length) for (const length of lengths) args = _checkRust.appendArrayDimension(args, 1, length)
  for (const cell of cells) {
    if (cell === undefined) return checkRustInvalid(name)
    args = _checkRust.appendArrayArgument(args, parts.read(element(cell, name)))
  }
  return parts.done() ?? _checkRust.finishArrayArguments(args)
}
// Public temporal values count from the Unix epoch; the server counts from 2000-01-01 and keeps
// infinities at the integer extremes.
function checkRustCivilDays(year: number, month: number, day: number): number {
  const shifted = month <= 2 ? year - 1 : year
  const era = Math.floor(shifted / 400)
  const yearOfEra = shifted - era * 400
  const dayOfYear = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1
  return era * 146097 + yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear - 719468
}
function checkRustPublicDate(value: string, name: string): _checkRust.DateValue | CheckReadFault {
  if (value === 'infinity') return _checkRust.makeStoredDateValue(2147483647)
  if (value === '-infinity') return _checkRust.makeStoredDateValue(-2147483648)
  const match = /^(?:([0-9]{4})|([+-][0-9]{6,}))-([0-9]{2})-([0-9]{2})$/u.exec(value)
  if (!match || match[2] === '-000000') return checkRustMalformed(name)
  const year = Number(match[1] ?? match[2]), month = Number(match[3]), day = Number(match[4])
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  if (month < 1 || month > 12 || day < 1 || day > [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]!)
    return checkRustSqlFault('22008', 'date/time field value out of range: "' + value + '"')
  const days = checkRustCivilDays(year, month, day) - 10957
  if (days < -2451545 || days > 2145031948) return checkRustSqlFault('22008', 'date out of range: "' + value + '"')
  return _checkRust.makeStoredDateValue(days)
}
function checkRustPublicInstant(value: object, field: string, name: string): bigint | CheckReadFault {
  if ('infinity' in value && (value.infinity === 1 || value.infinity === -1)) return value.infinity === 1 ? 9223372036854775807n : -9223372036854775808n
  const micros = (value as Record<string, unknown>)[field]
  if (typeof micros !== 'bigint') return checkRustInvalid(name)
  const shifted = micros - 946684800000000n
  // Input accepts 4714-11-24 00:00 BC up to, not including, 294277-01-01 (IS_VALID_TIMESTAMP),
  // although stored values can project below that range or round up to its end.
  if (shifted < -211813488000000000n || shifted >= 9223371331200000000n) return checkRustSqlFault('22008', 'timestamp out of range')
  return shifted
}
function checkRustPublicInterval(value: object, name: string): _checkRust.IntervalValue | CheckReadFault {
  if ('infinity' in value && (value.infinity === 1 || value.infinity === -1))
    return value.infinity === 1 ? _checkRust.makeIntervalValue(2147483647, 2147483647, 9223372036854775807n) : _checkRust.makeIntervalValue(-2147483648, -2147483648, -9223372036854775808n)
  const months = (value as Record<string, unknown>)['months'], days = (value as Record<string, unknown>)['days'], micros = (value as Record<string, unknown>)['microseconds']
  if (typeof months !== 'number' || typeof days !== 'number' || typeof micros !== 'bigint') return checkRustInvalid(name)
  const int32 = (part: number) => Number.isInteger(part) && part >= -2147483648 && part <= 2147483647
  if (!int32(months) || !int32(days) || micros < -9223372036854775808n || micros > 9223372036854775807n) return checkRustMalformed(name)
  // The server keeps an infinite interval as every field at its extreme, so a finite one of that
  // encoding is refused before it is sent.
  if ((months === 2147483647 && days === 2147483647 && micros === 9223372036854775807n) || (months === -2147483648 && days === -2147483648 && micros === -9223372036854775808n)) return checkRustMalformed(name)
  return _checkRust.makeIntervalValue(months, days, micros)
}
// Public coordinates are numbers; the server's geometric payloads keep each float's exact bits.
function checkRustFloatBits(value: unknown, name: string): bigint {
  if (typeof value !== 'number') return checkRustInvalid(name)
  const view = new DataView(new ArrayBuffer(8))
  view.setFloat64(0, value)
  return view.getBigInt64(0)
}
function checkRustPointBits(value: unknown, name: string): [bigint, bigint] {
  if (!value || typeof value !== 'object' || !('x' in value) || !('y' in value)) return checkRustInvalid(name)
  return [checkRustFloatBits(value.x, name), checkRustFloatBits(value.y, name)]
}
function checkRustPublicPoint(value: object, name: string): _checkRust.PointValue {
  return _checkRust.makePointBits(...checkRustPointBits(value, name))
}
function checkRustPublicLine(value: object, name: string): _checkRust.LineValue | CheckReadFault {
  if (!('a' in value) || !('b' in value) || !('c' in value)) return checkRustInvalid(name)
  const a = checkRustFloatBits(value.a, name), b = checkRustFloatBits(value.b, name), c = checkRustFloatBits(value.c, name)
  // line_in rejects coefficients that FPzero (within 1e-6 of zero) both.
  if (Math.abs(value.a as number) <= 1e-6 && Math.abs(value.b as number) <= 1e-6) return checkRustSqlFault('22P02', 'invalid line specification: A and B cannot both be zero')
  return _checkRust.makeLineBits(a, b, c)
}
function checkRustPublicLseg(value: object, name: string): _checkRust.LsegValue {
  if (!('start' in value) || !('end' in value)) return checkRustInvalid(name)
  return _checkRust.makeLsegBits(...checkRustPointBits(value.start, name), ...checkRustPointBits(value.end, name))
}
function checkRustPublicBox(value: object, name: string): _checkRust.BoxValue {
  if (!('high' in value) || !('low' in value) || !value.high || !value.low || typeof value.high !== 'object' || typeof value.low !== 'object' || !('x' in value.high) || !('y' in value.high) || !('x' in value.low) || !('y' in value.low)) return checkRustInvalid(name)
  const { high, low } = value as { high: { x: unknown; y: unknown }; low: { x: unknown; y: unknown } }
  if (typeof high.x !== 'number' || typeof high.y !== 'number' || typeof low.x !== 'number' || typeof low.y !== 'number') return checkRustInvalid(name)
  // box_in orders the corners with float8_lt, which sorts NaN above every number, so either corner
  // order describes the same box.
  const swapX = checkRustFloat8Lt(high.x, low.x), swapY = checkRustFloat8Lt(high.y, low.y)
  const highX = swapX ? low.x : high.x, lowX = swapX ? high.x : low.x
  const highY = swapY ? low.y : high.y, lowY = swapY ? high.y : low.y
  return _checkRust.makeBoxBits(checkRustFloatBits(highX, name), checkRustFloatBits(highY, name), checkRustFloatBits(lowX, name), checkRustFloatBits(lowY, name))
}
function checkRustPublicCircle(value: object, name: string): _checkRust.CircleValue | CheckReadFault {
  if (!('center' in value) || !('radius' in value) || typeof value.radius !== 'number') return checkRustInvalid(name)
  if (value.radius < 0) return checkRustSqlFault('22P02', 'invalid input syntax for type circle')
  return _checkRust.makeCircleBits(...checkRustPointBits(value.center, name), checkRustFloatBits(value.radius, name))
}
function checkRustPublicPoints(value: unknown, name: string): { x: bigint; y: bigint }[] {
  if (!Array.isArray(value)) return checkRustInvalid(name)
  return value.map((point) => {
    const [x, y] = checkRustPointBits(point, name)
    return { x, y }
  })
}
// A path or polygon without points is one no input reads.
function checkRustPublicPath(value: object, name: string): _checkRust.PathValue | CheckReadFault {
  if (!('closed' in value) || typeof value.closed !== 'boolean' || !('points' in value)) return checkRustInvalid(name)
  const points = checkRustPublicPoints(value.points, name)
  if (points.length === 0) return checkRustMalformed(name)
  return _checkRust.makePathValue({ closed: value.closed, points: points.map(({ x, y }) => ({ x, y, wireKnown: true })) })
}
function checkRustPublicPolygon(value: object, name: string): _checkRust.PolygonValue | CheckReadFault {
  if (!('points' in value)) return checkRustInvalid(name)
  const points = checkRustPublicPoints(value.points, name)
  if (points.length === 0) return checkRustMalformed(name)
  // poly_in caches the bounding box make_bound_box computes from the points in order.
  const coordinates = (value.points as { x: number; y: number }[])
  let lowX = coordinates[0]!.x, highX = lowX, lowY = coordinates[0]!.y, highY = lowY
  for (const point of coordinates.slice(1)) {
    if (checkRustFloat8Lt(point.x, lowX)) lowX = point.x
    if (checkRustFloat8Lt(highX, point.x)) highX = point.x
    if (checkRustFloat8Lt(point.y, lowY)) lowY = point.y
    if (checkRustFloat8Lt(highY, point.y)) highY = point.y
  }
  const bounds = _checkRust.makeBoxBits(checkRustFloatBits(highX, name), checkRustFloatBits(highY, name), checkRustFloatBits(lowX, name), checkRustFloatBits(lowY, name))
  return _checkRust.makePolygonValue({ points: points.map(({ x, y }) => ({ x, y, wireKnown: true })), bounds })
}
// float8_lt: NaN sorts above every number and equals itself.
function checkRustFloat8Lt(left: number, right: number): boolean {
  return !Number.isNaN(left) && (Number.isNaN(right) || left < right)
}
function checkRustXid8(row: object, name: string): _checkRust.Xid8Value | CheckReadFault {
  const value = Reflect.get(row, name)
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
  const value = Reflect.get(row, name)
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.oidUnknown()
  if (value === null) return _checkRust.oidNull()
  const read = checkRustUnsigned32(value, name, 'oid')
  return read instanceof CheckReadFault ? read : _checkRust.makeOidValue(read)
}
function checkRustPolygon(row: object, name: string): _checkRust.PolygonValue | CheckReadFault {
  const value = Reflect.get(row, name)
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.polygonUnknown()
  if (value === null) return _checkRust.polygonNull()
  if (value && typeof value === 'object') return checkRustPublicPolygon(value, name)
  return checkRustInvalid(name)
}
function checkRustPath(row: object, name: string): _checkRust.PathValue | CheckReadFault {
  const value = Reflect.get(row, name)
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.pathUnknown()
  if (value === null) return _checkRust.pathNull()
  if (value && typeof value === 'object') return checkRustPublicPath(value, name)
  return checkRustInvalid(name)
}
function checkRustCircle(row: object, name: string): _checkRust.CircleValue | CheckReadFault {
  const value = Reflect.get(row, name)
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.circleUnknown()
  if (value === null) return _checkRust.circleNull()
  if (value && typeof value === 'object') return checkRustPublicCircle(value, name)
  return checkRustInvalid(name)
}
function checkRustBox(row: object, name: string): _checkRust.BoxValue {
  const value = Reflect.get(row, name)
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.boxUnknown()
  if (value === null) return _checkRust.boxNull()
  if (value && typeof value === 'object') return checkRustPublicBox(value, name)
  return checkRustInvalid(name)
}
function checkRustLseg(row: object, name: string): _checkRust.LsegValue {
  const value = Reflect.get(row, name)
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.lsegUnknown()
  if (value === null) return _checkRust.lsegNull()
  if (value && typeof value === 'object') return checkRustPublicLseg(value, name)
  return checkRustInvalid(name)
}
function checkRustLine(row: object, name: string): _checkRust.LineValue | CheckReadFault {
  const value = Reflect.get(row, name)
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.lineUnknown()
  if (value === null) return _checkRust.lineNull()
  if (value && typeof value === 'object') return checkRustPublicLine(value, name)
  return checkRustInvalid(name)
}
function checkRustPoint(row: object, name: string): _checkRust.PointValue {
  const value = Reflect.get(row, name)
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.pointUnknown()
  if (value === null) return _checkRust.pointNull()
  if (value && typeof value === 'object') return checkRustPublicPoint(value, name)
  return checkRustInvalid(name)
}
function checkRustTime(row: object, name: string): _checkRust.TimeValue | CheckReadFault {
  const value = Reflect.get(row, name)
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.timeUnknown()
  if (value === null) return _checkRust.timeNull()
  if (!value || typeof value !== 'object' || !('microseconds' in value) || typeof value.microseconds !== 'number') return checkRustInvalid(name)
  // A clock is sent as its fields, which a fraction or a negative count does not have.
  if (!Number.isSafeInteger(value.microseconds) || value.microseconds < 0) return checkRustMalformed(name)
  // A clock past 24:00:00 is sent as is, and time input rejects it with 22008.
  if (value.microseconds > 86400000000) return { kind: 'Error', value: _checkRust.makeSqlError(3452552) }
  return _checkRust.makeTimeValue(BigInt(value.microseconds))
}
function checkRustTimetz(row: object, name: string): _checkRust.TimetzValue | CheckReadFault {
  const value = Reflect.get(row, name)
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.timetzUnknown()
  if (value === null) return _checkRust.timetzNull()
  if (!value || typeof value !== 'object' || !('microseconds' in value) || !('offsetSeconds' in value) || typeof value.microseconds !== 'number' || typeof value.offsetSeconds !== 'number') return checkRustInvalid(name)
  if (!Number.isSafeInteger(value.microseconds) || value.microseconds < 0 || !Number.isSafeInteger(value.offsetSeconds)) return checkRustMalformed(name)
  // Both are sent as is: timetz input rejects a zone beyond 15:59:59 with 22009, then a clock past
  // 24:00:00 with 22008. The server keeps a time zone as seconds west of UTC, the negated offset.
  if (Math.abs(value.offsetSeconds) > 57599) return { kind: 'Error', value: _checkRust.makeSqlError(3452553) }
  if (value.microseconds > 86400000000) return { kind: 'Error', value: _checkRust.makeSqlError(3452552) }
  return _checkRust.makeTimetzValue(BigInt(value.microseconds), -value.offsetSeconds)
}
function checkRustInterval(row: object, name: string): _checkRust.IntervalValue | CheckReadFault {
  const value = Reflect.get(row, name)
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.intervalUnknown()
  if (value === null) return _checkRust.intervalNull()
  if (value && typeof value === 'object') return checkRustPublicInterval(value, name)
  return checkRustInvalid(name)
}
function checkRustTimestamp(row: object, name: string): _checkRust.TimestampValue | CheckReadFault {
  const value = Reflect.get(row, name)
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.timestampUnknown()
  if (value === null) return _checkRust.timestampNull()
  if (value && typeof value === 'object') {
    const micros = checkRustPublicInstant(value, 'localMicroseconds', name)
    return micros instanceof CheckReadFault ? micros : _checkRust.makeStoredTimestampValue(micros)
  }
  return checkRustInvalid(name)
}
function checkRustTimestamptz(row: object, name: string): _checkRust.TimestamptzValue | CheckReadFault {
  const value = Reflect.get(row, name)
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.timestamptzUnknown()
  if (value === null) return _checkRust.timestamptzNull()
  if (value && typeof value === 'object') {
    const micros = checkRustPublicInstant(value, 'epochMicroseconds', name)
    return micros instanceof CheckReadFault ? micros : _checkRust.makeStoredTimestamptzValue(micros)
  }
  return checkRustInvalid(name)
}
function checkRustFloat4(row: object, name: string): _checkRust.Float4Value {
  const value = Reflect.get(row, name)
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.float4Unknown()
  if (value === null) return _checkRust.float4Null()
  if (typeof value !== 'number') return checkRustInvalid(name)
  if (Number.isNaN(value)) return { kind: 'UnspecifiedNan' }
  // Any other number is sent as its shortest text, which the server rounds to a real.
  return Math.fround(value) === value ? _checkRust.makeFloat4Value(value) : _checkRustOperations.float4FromText(_checkRust.makeTextValue(String(value)))
}
function checkRustFloat8(row: object, name: string): _checkRust.Float8Value {
  const value = Reflect.get(row, name)
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.float8Unknown()
  if (value === null) return _checkRust.float8Null()
  if (typeof value === 'number') return Number.isNaN(value) ? { kind: 'UnspecifiedNan' } : _checkRust.makeFloat8Value(value)
  return checkRustInvalid(name)
}
function checkRustBit(row: object, name: string): _checkRust.BitValue {
  const value = Reflect.get(row, name)
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.bitUnknown()
  if (value === null) return _checkRust.bitNull()
  if (typeof value === 'string') return _checkRust.makeBitValue(value)
  return checkRustInvalid(name)
}
// Bytes as the evaluator holds them, two hex digits each. The digits are joined a block at a time,
// as a string grown a digit at a time holds far more than its length; bytes whose digits are longer
// than the longest string the engine holds are the server's alone to check.
function checkRustBytea(row: object, name: string): _checkRust.ByteaValue | CheckReadFault {
  const value = Reflect.get(row, name)
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.byteaUnknown()
  if (value === null) return _checkRust.byteaNull()
  if (!(value instanceof Uint8Array)) return checkRustInvalid(name)
  const blocks: string[] = []
  for (let start = 0; start < value.length; start += 65536) {
    let block = ''
    for (const byte of value.subarray(start, start + 65536)) block += byte.toString(16).padStart(2, '0')
    blocks.push(block)
  }
  let hex: string
  try {
    hex = blocks.join('')
  } catch (error) {
    if (!(error instanceof RangeError)) throw error
    return new CheckReadFault({ kind: 'database', waits: [], message: 'The bytes given for ' + name + ' are longer as hex digits than the longest string the JavaScript engine holds; the server checks them.' })
  }
  return _checkRust.makeByteaValue(hex)
}
function checkRustNetwork(row: object, name: string): _checkRust.NetworkValue {
  const value = Reflect.get(row, name)
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.networkUnknown()
  if (value === null) return _checkRust.networkNull()
  if (typeof value === 'string') return _checkRust.makeNetworkValue(value)
  return checkRustInvalid(name)
}
function checkRustUuid(row: object, name: string): _checkRust.UuidValue {
  const value = Reflect.get(row, name)
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.uuidUnknown()
  if (value === null) return _checkRust.uuidNull()
  if (typeof value === 'string') return _checkRust.makeUuidValue(value)
  return checkRustInvalid(name)
}
function checkRustMacaddr(row: object, name: string): _checkRust.MacaddrValue {
  const value = Reflect.get(row, name)
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.macaddrUnknown()
  if (value === null) return _checkRust.macaddrNull()
  if (typeof value === 'string') return _checkRust.makeMacaddrValue(value)
  return checkRustInvalid(name)
}
function checkRustMacaddr8(row: object, name: string): _checkRust.Macaddr8Value {
  const value = Reflect.get(row, name)
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.macaddr8Unknown()
  if (value === null) return _checkRust.macaddr8Null()
  if (typeof value === 'string') return _checkRust.makeMacaddr8Value(value)
  return checkRustInvalid(name)
}
function checkRustNumeric(row: object, name: string): _checkRust.NumericValue {
  const value = Reflect.get(row, name)
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.numericUnknown()
  if (value === null) return _checkRust.numericNull()
  // A value of any copy of the numeric module, read by its exact text.
  if (typeof value === 'object' && (value as Record<symbol, unknown>)[Symbol.for('pgsid.numeric')] === true) {
    const numeric = _checkRust.makeNumericValue(String(value))
    if (numeric.kind === 'Value') return numeric
  }
  return checkRustInvalid(name)
}
function checkRustDate(row: object, name: string): _checkRust.DateValue | CheckReadFault {
  const value = Reflect.get(row, name)
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.dateUnknown()
  if (value === null) return _checkRust.dateNull()
  if (typeof value === 'string') return checkRustPublicDate(value, name)
  return checkRustInvalid(name)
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
// The server validates text in the session's client encoding before any input function reads it,
// and refuses a NUL byte there. Under a UTF8 client, characters beyond ASCII ahead of the NUL
// convert to the server encoding first, which may refuse one of them instead unless it is UTF8 too.
function checkRustNulRefusal(value: string, clientUtf8: boolean, serverUtf8: boolean): CheckReadFault | boolean {
  const nul = value.indexOf(String.fromCharCode(0))
  if (nul < 0) return false
  if (clientUtf8 && (serverUtf8 || !/[^\u0000-\u007f]/u.test(value.slice(0, nul)))) return checkRustSqlFault('22021', 'invalid byte sequence for encoding "UTF8": 0x00')
  return true
}
function checkRustName(row: object, name: string, clientUtf8: boolean, serverUtf8: boolean): _checkRust.TextValue | CheckReadFault {
  if (!Object.hasOwn(row, name) || Reflect.get(row, name) === undefined) return _checkRust.textUnknown()
  const raw = Reflect.get(row, name)
  if (raw === null) return _checkRust.textNull()
  if (typeof raw !== 'string') return checkRustInvalid(name)
  if (checkRustLoneSurrogate(raw)) return checkRustMalformed(name)
  const refusal = checkRustNulRefusal(raw, clientUtf8, serverUtf8)
  if (refusal instanceof CheckReadFault) return refusal
  if (refusal) return _checkRust.textUnknown()
  return _checkRust.makeNameTextValue(raw)
}
function checkRustRefcursor(row: object, name: string, clientUtf8: boolean, serverUtf8: boolean): _checkRust.TextValue | CheckReadFault {
  if (!Object.hasOwn(row, name) || Reflect.get(row, name) === undefined) return _checkRust.textUnknown()
  const raw = Reflect.get(row, name)
  if (raw === null) return _checkRust.textNull()
  if (typeof raw !== 'string') return checkRustInvalid(name)
  if (checkRustLoneSurrogate(raw)) return checkRustMalformed(name)
  const refusal = checkRustNulRefusal(raw, clientUtf8, serverUtf8)
  if (refusal instanceof CheckReadFault) return refusal
  if (refusal) return _checkRust.textUnknown()
  return _checkRust.makeRefcursorTextValue(raw)
}
function checkRustText(row: object, name: string, clientUtf8: boolean, serverUtf8: boolean): _checkRust.TextValue | CheckReadFault {
  const input = checkInputText(row, name)
  if (!input.certain) return Object.hasOwn(row, name) && Reflect.get(row, name) !== undefined ? checkRustInvalid(name) : _checkRust.textUnknown()
  if (input.value === null) return _checkRust.textNull()
  if (checkRustLoneSurrogate(input.value)) return checkRustMalformed(name)
  const refusal = checkRustNulRefusal(input.value, clientUtf8, serverUtf8)
  if (refusal instanceof CheckReadFault) return refusal
  if (refusal) return _checkRust.textUnknown()
  return _checkRust.makeTextValue(input.value)
}
// Text another type's input reads, which holds no lone surrogate, refused as any text sent is.
function checkRustTypeText(row: object, name: string, clientUtf8: boolean, serverUtf8: boolean): _checkRust.TextValue | CheckReadFault {
  const input = checkInputText(row, name)
  if (!input.certain) return Object.hasOwn(row, name) && Reflect.get(row, name) !== undefined ? checkRustInvalid(name) : _checkRust.textUnknown()
  if (input.value === null) return _checkRust.textNull()
  if (checkRustLoneSurrogate(input.value)) return checkRustMalformed(name)
  const refusal = checkRustNulRefusal(input.value, clientUtf8, serverUtf8)
  if (refusal instanceof CheckReadFault) return refusal
  if (refusal) return _checkRust.textUnknown()
  return _checkRust.makeTextValue(input.value)
}
// A JSON value reaches the server as its container's text, exactly, and null as SQL NULL.
function checkRustJsonText(row: object, name: string): _checkRust.TextValue | CheckReadFault {
  const value = Reflect.get(row, name)
  if (!Object.hasOwn(row, name) || value === undefined) return _checkRust.textUnknown()
  if (value === null) return _checkRust.textNull()
  const text = typeof value === 'object' && (value as Record<symbol, unknown>)[Symbol.for('pgsid.json')] === true ? (value as { text?: unknown }).text : undefined
  if (typeof text !== 'string') return checkRustInvalid(name)
  if (text.includes(String.fromCharCode(0)) || checkRustLoneSurrogate(text)) return checkRustMalformed(name)
  return _checkRust.makeTextValue(text)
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
function checkRustEnum(row: object, name: string, labels: readonly string[]): _checkRust.EnumValue {
  const input = checkInputText(row, name)
  if (!input.certain) return Object.hasOwn(row, name) && Reflect.get(row, name) !== undefined ? checkRustInvalid(name) : _checkRust.enumUnknown()
  if (input.value === null) return _checkRust.enumNull()
  const order = labels.indexOf(input.value)
  // A label outside the captured ones may have been added to the type since.
  if (order < 0) return _checkRust.enumUnknown()
  return _checkRust.makeEnumValue(order)
}
const checkUnsupportedReason = 'An evaluated expression is not supported by the evaluator.'
const checkDatabaseReason = 'The check depends on the database or the session.'
// Why a check only the database decides is undecided, where its evaluation does not say: the
// inputs it reads that were omitted, if any, else what its expression reaches that the database
// may decide.
function checkDatabaseReasonFor(row: object, inputs: readonly string[], hint: string): string {
  const omitted = [...new Set(inputs)].filter((name) => !Object.hasOwn(row, name) || Reflect.get(row, name) === undefined)
  if (omitted.length === 0) return hint || checkDatabaseReason
  return 'The check reads the omitted ' + (omitted.length === 1 ? 'input ' : 'inputs ') + omitted.join(', ') + '.'
}
// A check's result from its evaluation, where an undecided one says why: as the evaluation's
// diagnosis has it, else by the omitted inputs it reads.
function checkRustOutcome(value: _checkRust.CheckOutcome, row: object, inputs: readonly string[], hint: string, reason?: string, waits: readonly string[] = []): CheckResult {
  switch (value.kind) {
    case 'True': return { ok: true, value: true }
    case 'False': return { ok: true, value: false }
    case 'Null': return { ok: true, value: null }
    case 'Unknown': return { ok: false, error: { kind: 'database', waits, message: reason ?? checkDatabaseReasonFor(row, inputs, hint) } }
    case 'Unimplemented': return { ok: false, error: { kind: 'unsupported', message: reason ?? checkUnsupportedReason } }
    case 'Error': return {
      ok: false,
      error: { kind: 'sql', code: value.value.state.toString(36).toUpperCase().padStart(5, '0'), message: _checkRust.sqlErrorMessage(value.value).message },
    }
  }
  throw new Error('invalid Rust CHECK outcome')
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
function checkRustEvaluate(owner: string, constraint: string, row: object, inputs: readonly string[], evaluate: () => _checkRust.CheckOutcome | CheckReadFault, hint = ''): CheckEvaluation | CheckInputError {
  const refused = _checkRust.engineLengthRefused()
  const value = evaluate()
  if (value instanceof CheckReadFault) return value.failure.kind === 'conversion' ? value.failure : { owner, constraint, result: { ok: false, error: value.failure } }
  return { owner, constraint, result: checkRustOutcome(value, row, inputs, hint, checkRustLengthReason(value, refused)) }
}
// A check whose evaluation diagnoses why it is undecided and names the settings it waits on.
function checkRustEvaluation(owner: string, constraint: string, row: object, inputs: readonly string[], evaluate: () => _checkRust.CheckEvaluationResult | CheckReadFault, hint = ''): CheckEvaluation | CheckInputError {
  const refused = _checkRust.engineLengthRefused()
  const value = evaluate()
  if (value instanceof CheckReadFault) return value.failure.kind === 'conversion' ? value.failure : { owner, constraint, result: { ok: false, error: value.failure } }
  const description = _checkRust.checkRequirementMessage(value.reason)
  const waits = _checkRust.checkRequirementWaits(value.reason).flatMap((wait) => (wait.kind === 'Value' ? [wait.value] : []))
  return { owner, constraint, result: checkRustOutcome(value.outcome, row, inputs, hint, checkRustLengthReason(value.outcome, refused) ?? (description.kind === 'Value' ? description.value.trimEnd() : undefined), waits) }
}`

const typescriptCheckEvaluationSource = `// Why a check has no value here: the error the server raises evaluating it; undecided because only
// the database decides it, saying why and naming the declarable settings it waits on; or undecided
// because the evaluator does not support what the check reaches, saying what.
export type CheckFailure =
  | { readonly kind: 'sql'; readonly code: string; readonly message: string }
  | { readonly kind: 'database'; readonly waits: readonly string[]; readonly message: string }
  | { readonly kind: 'unsupported'; readonly message: string }
type CheckResult = { readonly ok: true; readonly value: boolean | null } | { readonly ok: false; readonly error: CheckFailure }
// One CHECK constraint's result, named by the table or domain that owns it: true, false or NULL as
// the server evaluates it, or why it has no value here.
export type CheckEvaluation = {
  readonly owner: string
  readonly constraint: string
  readonly result: CheckResult
}
// A check the evaluator does not support, saying why.
function checkUnsupported(owner: string, constraint: string, reason: string): CheckEvaluation {
  return { owner, constraint, result: { ok: false, error: { kind: 'unsupported', message: reason } } }
}
// A supplied input its type allows but no driver sends, such as a fractional integer or a lone
// surrogate in text, named: there is no statement for the server to check.
export type CheckInputError = { readonly kind: 'conversion'; readonly input: string; readonly message: string }
// Every check's result, in the order the server checks them, or the input that leaves nothing to
// check.
export type CheckEvaluations = { readonly ok: true; readonly value: readonly CheckEvaluation[] } | { readonly ok: false; readonly error: CheckInputError }
// The results of checks and of groups of them in order, ending at the first input no driver sends.
function checkEvaluations(items: readonly (CheckEvaluation | CheckInputError | CheckEvaluations)[]): CheckEvaluations {
  const evaluations: CheckEvaluation[] = []
  for (const item of items) {
    if ('ok' in item) {
      if (!item.ok) return item
      evaluations.push(...item.value)
    } else if ('kind' in item) return { ok: false, error: item }
    else evaluations.push(item)
  }
  return { ok: true, value: evaluations }
}
// Why the server rejects a row: a check that is false, or one whose evaluation raises an error;
// or why nothing reaches the server.
export type CheckValidationFailure =
  | { readonly kind: 'violation'; readonly owner: string; readonly constraint: string }
  | { readonly kind: 'evaluation'; readonly owner: string; readonly constraint: string; readonly error: Extract<CheckFailure, { readonly kind: 'sql' }> }
  | CheckInputError
export type CheckValidationResult = { readonly ok: true; readonly value: void } | { readonly ok: false; readonly error: CheckValidationFailure }
// The first check that rejects, in the order the server checks them, as the server stops there. A
// check undecided here passes: the server decides it.
function checkFirstFailure(evaluated: CheckEvaluations): CheckValidationResult {
  if (!evaluated.ok) return evaluated
  for (const { owner, constraint, result } of evaluated.value) {
    if (result.ok) {
      if (result.value === false) return { ok: false, error: { kind: 'violation', owner, constraint } }
    } else if (result.error.kind === 'sql') return { ok: false, error: { kind: 'evaluation', owner, constraint, error: result.error } }
  }
  return { ok: true, value: undefined }
}`

// A table's domain column as its domain's checks read it: omitted where the row omits it, and
// named as the column where no driver sends its value.
const typescriptCheckColumnValueSource = `function checkColumnDomain(row: object, name: string, evaluate: (value: never) => CheckEvaluations): CheckEvaluations {
  const evaluated = evaluate((Object.hasOwn(row, name) ? { value: Reflect.get(row, name) } : {}) as never)
  return evaluated.ok ? evaluated : { ok: false, error: { kind: 'conversion', input: name, message: 'CHECK input ' + name + ' holds a malformed value' } }
}`

const synthesizedStatements = (source: string): ts.Statement[] => {
  const parsed = ts.createSourceFile('check-rust-adapter.ts', source, ts.ScriptTarget.ES2022, true)
  const synthesize = (node: ts.Node): void => {
    ts.forEachChild(node, synthesize)
    ts.setTextRange(node, { pos: -1, end: -1 })
  }
  for (const statement of parsed.statements) synthesize(statement)
  return [...parsed.statements]
}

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
  return Object.hasOwn(row, name) ? Reflect.get(row, name) : undefined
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
