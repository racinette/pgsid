import type { CatalogSnapshot, DomainInfo, TableInfo } from '../../catalog/types.js'
import {
  catalogRoutedEntries,
  type CatalogCheckGroup,
  type CatalogRoute,
} from '../../sql-semantics/catalog-checks.js'
import { unknownRouteMessage } from '../../sql-semantics/partition-routing.js'
import { portableCheckAtoms } from '../shared/check-atom-support.js'
import {
  checkRustJsonpathTextInput,
  checkRustTextInput,
  checkRustValueType,
  type TextInput,
} from '../shared/check-rust-value-types.js'
import { prepareCheckRustGroupParts } from '../shared/check-rust-source.js'
import { checkTypeModifierCoercion } from '../shared/check-type-modifiers.js'
import { rustSettingArgument } from '../shared/check-settings.js'
import { checkDatabaseHintParts } from '../shared/check-diagnostics.js'
import {
  domainChecked,
  domainMessageName,
  hasRuntimePlanning,
  notNullColumns,
  notNullOnlyDomain,
  plannedFirst,
  resolveColumnCheckType,
  serverCheckGroups,
} from '../shared/check-inputs.js'
import {
  rust,
  type RustExpression,
  type RustItem,
  type RustPattern,
  type RustStatement,
  rustStdPath,
  type RustType,
} from './ast.js'
import { rustCheckInputItems, rustSourceItems, type RustSourceModule } from './evaluator.js'
import { createRustCheckContainers, type RustCheckContainers } from './check-containers.js'
import { arrayLikeElementType, isCatalogVectorType } from '../../sql-semantics/expressions.js'
import { rustDeclaredType, rustValueDerive, rustXmlReached } from './type-mapping.js'
import { rustEnumVariants } from './names.js'
import {
  rustAbsentSettings,
  rustHint,
  rustMessageName,
  rustSettingRead,
  rustSettings,
  RustSettingReads,
  rustSettingsParameter,
} from './setting-parameter.js'

// CHECK constraints evaluated through the runtime crate's evaluator: a table's checks
// read a struct of its columns' public values, a domain's checks its value, each converted to the
// evaluator's value of its type as the server reads a parameter.

type Prepared = ReturnType<typeof prepareCheckRustGroupParts>['group']
type PreparedCheck = Prepared['checks'][number]
export type Input = Extract<PreparedCheck, { kind: 'supported' }>['inputs'][number]

type RustPlannedCheck = {
  owner: string
  constraint: string
  prepared: PreparedCheck
  hint: RustExpression
  plannedFirst: boolean
  planFails: boolean
  hasDynamicPlan: boolean
  planningHint?: RustExpression
  // The columns a validated, immutable table check reads, which an UPDATE keeping all of them
  // leaves satisfied by the stored row.
  keptInputs?: readonly string[]
}

type RustParameter = { pattern: RustPattern; type: RustType }

export interface RustCheckPlan {
  groups: readonly {
    group: CatalogCheckGroup
    checks: readonly RustPlannedCheck[]
    // What the group's route runs beyond its own checks, by plan.
    routed: ReadonlyMap<object, RustPlannedCheck>
  }[]
  reads: RustSettingReads
  containers: RustCheckContainers
  /** The evaluator's checks module, once every generated check has named its converters. */
  module: () => RustSourceModule | null
}

/** Every CHECK of the catalog's tables and domains, prepared for the evaluator at once. */
export function planRustChecks(
  catalog: CatalogSnapshot,
  literalDomain: (domain: DomainInfo) => boolean,
): RustCheckPlan {
  let groups_: RustCheckPlan['groups'] = []
  const reads = new RustSettingReads()
  const containers = createRustCheckContainers({
    catalog,
    reads,
    literalDomain,
    domainChecks: (domain) =>
      groups_
        .find(
          ({ group }) =>
            group.kind === 'domain' &&
            group.source.schema === domain.schema &&
            group.source.name === domain.name,
        )
        ?.group.checks.map(({ owner, plan }) => ({
          owner,
          plannedFirst: plannedFirst(plan),
          dynamicPlan: hasRuntimePlanning(plan),
        })),
    scalar: (type, rustType, base, values) => {
      const definition = type.startsWith('enum:')
        ? (JSON.parse(type.slice('enum:'.length)) as [string, string])
        : null
      const enumeration =
        definition &&
        catalog.enums.find((item) => item.schema === definition[0] && item.name === definition[1])
      return payload(
        { name: '', type, rustName: '', rustType, ...(enumeration ? { enum: enumeration } : {}) },
        rustType,
        base,
        {
          values,
          // The converters are items of the checks module themselves.
          checks: ['self'],
          catalog,
          enumType: (schema, name) => rustDeclaredType(schema, name, { depth: 2 }),
        },
        0,
      )
    },
  })
  const groups = serverCheckGroups(
    catalog.tables,
    catalog.domains,
    catalog.domains,
    catalog.enums,
    catalog.rangeTypes,
    catalog.compositeTypeGraph,
    {},
    catalog.functions,
  )
  if (!groups.length) return { groups: [], reads, containers, module: () => null }
  // A group's checks, then what its route runs beyond them.
  const entries = new Map(
    groups.map((group) => [
      group,
      [
        ...group.checks.map((check) => ({ kind: group.kind, ...check })),
        ...catalogRoutedEntries(group),
      ],
    ]),
  )
  const flat = groups.flatMap((group) =>
    entries.get(group)!.map(({ kind, plan, source }) => ({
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
  )
  const { group: prepared, parts } = prepareCheckRustGroupParts(flat, {})
  let index = 0
  groups_ = groups.map((group) => {
    const planned = entries.get(group)!.map(({ owner, plan }) => ({
      plan,
      check: {
        owner,
        constraint: plan.name,
        prepared: prepared.checks[index++]!,
        // What the expression reaches that the database may decide, which says why it is
        // undecided where the evaluation does not.
        hint: rustHint(checkDatabaseHintParts(plan.expression)),
        plannedFirst: plannedFirst(plan),
        planFails: plan.planning === 'fails',
        hasDynamicPlan: hasRuntimePlanning(plan),
        ...(hasRuntimePlanning(plan)
          ? { planningHint: rustHint(checkDatabaseHintParts(plan.planningExpression!)) }
          : {}),
        ...(plan.keptPass ? { keptInputs: plan.inputs } : {}),
      },
    }))
    return {
      group,
      checks: planned.slice(0, group.checks.length).map(({ check }) => check),
      routed: new Map(planned.map(({ plan, check }) => [plan, check] as const)),
    }
  })
  return {
    reads,
    groups: groups_,
    containers,
    // The code reporting the checks' evaluations calls the module's helpers even where the
    // evaluator supports none of the checks.
    module: () => ({
      name: 'checks',
      dependencies: ['checkruntime', 'pg_catalog'],
      items: [
        ...rustSourceItems(parts?.evaluatorItems ?? []),
        ...rustSourceItems(
          (prepared.sharedDeclarations ?? []).flatMap((declaration) => declaration.items),
        ),
        ...rustCheckInputItems(),
        ...rustSourceItems(containers.items),
      ],
    }),
  }
}

/**
 * How the code reaches a column's or domain's base value from its public value: a domain newtype
 * holds its base, and an enum of a CHECK literal set gives its value.
 */
export type RustBaseAccess = (value: RustExpression) => RustExpression

export interface RustCheckSubject {
  /** Where the runtime crate's values and evaluator are, from the generated code. */
  values: readonly string[]
  /** Where the project's checks module is, from the generated code. */
  checks: readonly string[]
  /** The public type of an input, set, and the access to its base value. */
  input: (name: string) => {
    type: RustType
    access: RustBaseAccess
    typeMod: number
    baseOid: number
    counts?: readonly number[]
    // An array read as nested vectors of whichever depth the value has.
    nested?: boolean
  } | null
  /** A PostgreSQL enum's Rust type. */
  enumType: (schema: string, name: string) => RustType
  catalog: CatalogSnapshot
  containers: RustCheckContainers
}

const path = (...segments: string[]): RustExpression => ({ kind: 'path', path: segments })

// The evaluator's value types whose reading of any value the Rust inputs hold succeeds, as the
// server's input reads what tokio-postgres sends of it.
export const rustInfallibleReadings: ReadonlySet<string> = new Set([
  'BoolValue',
  'Int2Value',
  'Int4Value',
  'Int8Value',
  'Float4Value',
  'Float8Value',
  'ByteaValue',
  'UuidValue',
  'TimeValue',
  'TimetzValue',
  'IntervalValue',
  'NetworkValue',
  'MacaddrValue',
  'Macaddr8Value',
  'BitValue',
  'PointValue',
  'LineValue',
  'LsegValue',
  'BoxValue',
  'PathValue',
  'PolygonValue',
  'XidValue',
  'CidValue',
  'Xid8Value',
  'PgLsnValue',
  'TidValue',
  'OidValue',
  'MoneyValue',
  'InternalCharValue',
  'EnumValue',
  'NumericValue',
])

/** The settings under which no xml is refused for the session's `xmloption`. */
export const rustXmlUnrefused = (settings: RustExpression): RustExpression =>
  rust.ref_(rust.method(settings, 'with_xml_content'))

/**
 * How the server's reading of a parameter of a type is decided before a statement is sent: through
 * the type's domain's checks where it is a domain with CHECKs; by no step where no value the Rust
 * type holds is refused; by the reader the schema generates for the type, `nested` for an array it
 * takes at any depth; or by none where the evaluator does not read the type.
 */
export function rustParameterReading(
  type: { typeName: string; typeOid: number },
  catalog: CatalogSnapshot,
):
  | { kind: 'domain' | 'infallible' | 'unread' }
  | {
      kind: 'reader'
      nested: boolean
      resolved: NonNullable<ReturnType<typeof resolveColumnCheckType>>
    } {
  const domain = catalog.domains.find((item) => item.oid === type.typeOid)
  if (domain && domainChecked(domain, catalog.domains)) return { kind: 'domain' }
  const resolved = resolveColumnCheckType(
    type,
    catalog.domains,
    catalog.enums,
    catalog.rangeTypes,
    catalog.compositeTypeGraph,
  )
  if (!resolved) return { kind: 'unread' }
  // A domain's value is read under the innermost type modifier its chain declares.
  let typeMod = -1
  const seen = new Set<number>()
  for (
    let layer = domain;
    layer && !seen.has(layer.oid);
    layer = catalog.domains.find((item) => item.oid === layer!.baseTypeOid)
  ) {
    seen.add(layer.oid)
    if ((layer.baseTypeMod ?? -1) >= 0) typeMod = layer.baseTypeMod!
  }
  if (
    rustInfallibleReadings.has(resolved.rustType) &&
    (typeMod < 0 || checkTypeModifierCoercion(resolved.type).kind === 'relabel')
  )
    return { kind: 'infallible' }
  return {
    kind: 'reader',
    nested: !domain && !isCatalogVectorType(resolved.type) && !!arrayLikeElementType(resolved.type),
    resolved,
  }
}

/** The evaluator's values that hold a JSON document. */
export const documentTypes: ReadonlySet<string> = new Set(['JsonValue', 'JsonbValue'])

/**
 * The text representation of a Rust input value whose text conversion under LATIN1 can fail with
 * 22P05, or null for types whose wire form is always ASCII or binary.
 */
export function latin1TextExpression(
  type: string,
  rustType: string,
  base: RustExpression,
): RustExpression | null {
  switch (rustType) {
    case 'TextValue':
      return type === 'pg_catalog.refcursor' ? rust.ref_(rust.field(base, '0')) : rust.borrow(base)
    case 'JsonValue':
    case 'JsonbValue':
    case 'JsonpathValue':
    case 'XmlValue':
    case 'TsvectorValue':
    case 'TsqueryValue':
    case 'AclitemValue':
    case 'SnapshotValue':
      return rust.ref_(rust.method(base, 'to_string'))
    default:
      return null
  }
}

/**
 * The evaluator's value of an input, from the public value `value` refers to, or null where its
 * type is one the Rust inputs do not read.
 */
export function payload(
  input: Pick<Input, 'type' | 'enum'> & { name: string; rustName: string; rustType: string },
  rustType: string,
  base: RustExpression,
  subject: Pick<RustCheckSubject, 'values' | 'checks' | 'catalog' | 'enumType'>,
  baseOid: number,
): RustExpression | null {
  const evaluator = (module: string, name: string) =>
    path(...subject.values, 'evaluator', module, name)
  const checks = (name: string, ...args: RustExpression[]) =>
    rust.call(path(...subject.checks, name), ...args)
  const wrap = (name: string, ...args: RustExpression[]) =>
    rust.call(path(...subject.values, 'wrap', name), ...args)
  const reference = rust.borrow(base)
  const text = (value: RustExpression) => checks('text', rustSettings(), rust.borrow(value))
  const shown = rust.method(base, 'to_string')
  const textInput = (call: TextInput | null, value: RustExpression) =>
    call
      ? rust.call(
          evaluator(call.module === 'runtime' ? 'checkruntime' : 'pg_catalog', call.callable),
          text(value),
          ...call.args.map((argument) =>
            typeof argument === 'object'
              ? rustSettingRead(argument.setting)
              : rustSettingArgument(argument),
          ),
        )
      : null
  switch (rustType) {
    case 'BoolValue':
      return wrap('boolean', reference)
    case 'Int2Value':
      return wrap('int2', reference)
    case 'Int4Value':
      return wrap('int4', reference)
    case 'Int8Value':
      return wrap('int8', reference)
    case 'Float4Value':
      return wrap('float4', reference)
    case 'Float8Value':
      return wrap('float8', reference)
    case 'TextValue':
      if (input.type === 'pg_catalog.name') return checks('name_text', rustSettings(), reference)
      if (input.type === 'pg_catalog.refcursor')
        return checks('refcursor_text', rustSettings(), rust.ref_(rust.field(base, '0')))
      return checks('text_value', rustSettings(), reference)
    case 'NumericValue':
      return wrap('numeric', reference)
    case 'DateValue':
      return checks('date', reference)
    case 'TimestampValue':
      return checks('timestamp', reference)
    case 'TimestamptzValue':
      return checks('timestamptz', reference)
    case 'IntervalValue':
      return wrap('interval', reference)
    case 'TimeValue':
      return wrap('time', reference)
    case 'TimetzValue':
      return wrap('timetz', reference)
    case 'UuidValue':
      return wrap('uuid', reference)
    case 'ByteaValue':
      return wrap('bytea', reference)
    case 'PointValue':
      return wrap('point', reference)
    case 'LineValue':
      return wrap('line', reference)
    case 'LsegValue':
      return wrap('lseg', reference)
    case 'BoxValue':
      return wrap('pg_box', reference)
    case 'PathValue':
      return wrap('path', reference)
    case 'PolygonValue':
      return wrap('polygon', reference)
    case 'CircleValue':
      return checks('circle', reference)
    case 'XidValue':
      return wrap('xid', reference)
    case 'CidValue':
      return wrap('cid', reference)
    case 'Xid8Value':
      return wrap('xid8', reference)
    case 'PgLsnValue':
      return checks('pg_lsn', reference)
    case 'TidValue':
      return checks('tid', reference)
    case 'MoneyValue':
      return wrap('money', reference)
    case 'InternalCharValue':
      return checks('internal_char', reference)
    case 'OidValue':
      // An oid, standalone or as a container's element, is the runtime's own type; an alias's
      // value carries its alias.
      return baseOid === 26 || input.type === 'pg_catalog.oid'
        ? wrap('oid', reference)
        : checks('oid_alias', reference)
    case 'NetworkValue':
      return wrap(input.type === 'pg_catalog.cidr' ? 'cidr' : 'inet', reference)
    case 'MacaddrValue':
      return wrap('macaddr', reference)
    case 'Macaddr8Value':
      return wrap('macaddr8', reference)
    case 'BitValue':
      return wrap(input.type === 'pg_catalog.varbit' ? 'varbit' : 'bit', reference)
    case 'JsonValue':
      return checks('json', rustSettings(), reference)
    case 'JsonbValue':
      return checks('jsonb', rustSettings(), reference)
    case 'JsonpathValue':
      return textInput(checkRustJsonpathTextInput(), shown)
    case 'XmlValue':
      return wrap('sent_xml', rustSettings(), reference)
    case 'TsvectorValue':
      return wrap('sent_tsvector', rustSettings(), reference)
    case 'TsqueryValue':
      return wrap('sent_tsquery', rustSettings(), reference)
    case 'AclitemValue':
      return textInput(checkRustTextInput('pg_catalog.aclitem'), shown)
    case 'SnapshotValue':
      return textInput(checkRustTextInput('pg_catalog.pg_snapshot'), shown)
    case 'ArrayValue':
      // int2vector and oidvector are read from their text, the elements separated by spaces.
      if (isCatalogVectorType(input.type))
        return textInput(
          checkRustTextInput(input.type),
          rust.method(
            {
              kind: 'method',
              receiver: rust.method(rust.method(base, 'iter'), 'map', {
                kind: 'closure',
                parameters: [{ pattern: rust.binding('item') }],
                body: rust.method(rust.ident('item'), 'to_string'),
              }),
              name: 'collect',
              generics: [rust.vec({ kind: 'infer' })],
              arguments: [],
            },
            'join',
            rust.string(' '),
          ),
        )
      return null
    case 'EnumValue': {
      const definition = input.enum
      const enumeration =
        definition &&
        subject.catalog.enums.find(
          (item) => item.schema === definition.schema && item.name === definition.name,
        )
      if (!definition || !enumeration) return null
      const variants = rustEnumVariants(enumeration.values)
      const enumPath = (
        subject.enumType(enumeration.schema, enumeration.name) as { path: string[] }
      ).path
      return checks('enumeration', {
        kind: 'match',
        value: base,
        arms: enumeration.values.map((label, index) => ({
          pattern: { kind: 'path', path: [...enumPath, variants[index]!] } as RustPattern,
          body: rust.number(definition.values.indexOf(label)),
        })),
      })
    }
  }
  return null
}

/**
 * How generated code reads an input's public value as the evaluator's value of its type, as the
 * server reads a parameter: `read` gives the value, through the type modifier, and `fault` how
 * reading it fails what reads it. `field` refers to the input's value as given, and `referenced`
 * says that value holds a reference to the input's public value rather than the value itself.
 */
export function rustInputReadings(
  subject: RustCheckSubject,
  field: (name: string) => RustExpression,
  referenced: boolean,
) {
  const runtime = (name: string) => [...subject.values, 'evaluator', 'checkruntime', name]
  // A container goes through its converter, which applies the type modifier itself and gives the
  // value or how a part failed it.
  const container = (input: Input, rustType: string): boolean =>
    ['ArrayValue', 'RangeValue', 'MultirangeValue', 'CompositeValue'].includes(rustType) &&
    !isCatalogVectorType(input.type)
  const read = (input: Input, rustType: string): RustExpression | null => {
    const found = subject.input(input.name)
    if (!found) return null
    // The closure `read` calls binds `value` to a reference to the input's value.
    const binding = rust.reference(rust.ident('value'))
    const base = found.access(binding)
    let converted: RustExpression | null
    if (container(input, rustType)) {
      const convert = found.nested
        ? subject.containers.nested(input.type)
        : subject.containers.input(input.type, found.typeMod, found.counts ?? [1], rustType)
      converted = convert
        ? rust.call(path(...subject.checks, convert), rustSettings(), rust.borrow(base))
        : null
    } else converted = payload(input, rustType, base, subject, found.baseOid)
    if (!converted) return null
    const given = (value: RustExpression) =>
      container(input, rustType) ? rust.call(rust.stdValue('Ok'), value) : value
    // A reading that only passes the reference on to one function is that function, where the
    // reference is the one it takes: one to the public value, not to a reference to it, nor bytes
    // the call coerces to the slice bytea's reader takes.
    const reader: RustExpression =
      !referenced &&
      rustType !== 'ByteaValue' &&
      converted.kind === 'call' &&
      converted.arguments.length === 1 &&
      converted.arguments[0] === binding
        ? converted.callee
        : { kind: 'closure', parameters: [{ pattern: rust.binding('value') }], body: converted }
    let value: RustExpression = rust.call(
      path(...subject.checks, 'read'),
      field(input.name),
      given(path(...runtime(rustType), 'Unknown')),
      given(path(...runtime(rustType), 'Null')),
      reader,
    )
    // A value is read through the type modifier too, which a type without a length coercion leaves
    // as it is; one the evaluator cannot apply leaves a value it does not read.
    if (found.typeMod >= 0 && !container(input, rustType)) {
      const coercion = checkTypeModifierCoercion(input.type)
      if (coercion.kind === 'function')
        value = rust.call(
          path(...subject.values, 'evaluator', 'pg_catalog', coercion.callable),
          value,
          rust.call(path(...runtime('make_int4_value')), rust.number(found.typeMod)),
          ...(coercion.explicit
            ? [rust.call(path(...runtime('make_bool_value')), rust.bool(false))]
            : []),
        )
      else if (coercion.kind === 'unsupported') value = path(...runtime(rustType), 'Unimplemented')
    }
    return value
  }
  const fault = (input: Input, rustType: string, value: RustExpression): RustExpression => {
    const valueFault = (read: RustExpression): RustExpression => ({
      kind: 'match',
      value: read,
      arms: [
        {
          pattern: {
            kind: 'tuple-struct',
            path: [...runtime(rustType), 'Error'],
            items: [rust.binding('error')],
          },
          body: rust.call(
            rust.stdValue('Some'),
            rust.call(
              path(...subject.checks, 'Fault', 'Error'),
              rust.method(rust.ident('error'), 'clone'),
            ),
          ),
        },
        {
          pattern: { kind: 'path', path: [...runtime(rustType), 'Unknown'] },
          // A text search or xml value is undecided where the server's encoding decides its text, and
          // a json or jsonb value there or where the server's stack decides whether it reads it.
          body: rust.call(
            rust.stdValue('Some'),
            documentTypes.has(rustType)
              ? rust.call(
                  path(...subject.checks, 'undecided_document'),
                  rustSettings(),
                  field(input.name),
                  {
                    kind: 'closure',
                    parameters: [{ pattern: rust.binding('value') }],
                    body: rust.borrow(
                      subject.input(input.name)!.access(rust.reference(rust.ident('value'))),
                    ),
                  },
                )
              : path(
                  ...subject.checks,
                  'Fault',
                  ['TsvectorValue', 'TsqueryValue', 'XmlValue'].includes(rustType)
                    ? 'Encoding'
                    : 'Database',
                ),
          ),
        },
        {
          pattern: { kind: 'path', path: [...runtime(rustType), 'Unimplemented'] },
          body: rust.call(rust.stdValue('Some'), path(...subject.checks, 'Fault', 'Unsupported')),
        },
        // An xml value known only not to be NULL is one the session's XML option, or the server's XML
        // library, may refuse.
        ...(rustType === 'XmlValue'
          ? [
              {
                pattern: {
                  kind: 'tuple-struct' as const,
                  path: [...runtime(rustType), 'NonNull'],
                  items: [rust.binding('known')],
                },
                body: rust.call(
                  rust.stdValue('Some'),
                  rust.call(path(...subject.checks, 'xml_fault'), rust.ident('known')),
                ),
              },
            ]
          : []),
        { pattern: { kind: 'wild' }, body: rust.stdValue('None') },
      ],
    })
    if (container(input, rustType))
      return rust.call(path(...subject.checks, 'container_fault'), rust.ref_(value), {
        kind: 'closure',
        parameters: [{ pattern: rust.binding('value') }],
        body: valueFault(rust.ident('value')),
      })
    // A given text is undecided only where the server encoding decides its conversion.
    const baseFault =
      rustType === 'TextValue'
        ? rust.call(path(...subject.checks, 'text_fault'), rust.ref_(value))
        : valueFault(rust.ref_(value))
    const found = subject.input(input.name)
    const extracted =
      found &&
      latin1TextExpression(input.type, rustType, found.access(rust.reference(rust.ident('value'))))
    if (extracted)
      return rust.call(
        path(...subject.checks, 'latin1_text_fault'),
        rustSettings(),
        field(input.name),
        {
          kind: 'closure',
          parameters: [{ pattern: rust.binding('value') }],
          body: rust.call(path(...subject.checks, 'latin1_fault'), extracted),
        },
        baseFault,
      )
    return baseFault
  }
  return { container, read, fault }
}

/**
 * The items evaluating one group's checks: for a table, a struct of the columns they read with
 * methods evaluating and validating them and a conversion from the table's row; for a domain,
 * methods on the domain's type.
 */
export function rustCheckItems(
  plan: RustCheckPlan['groups'][number] | undefined,
  subject: RustCheckSubject,
  reads: RustSettingReads,
  owner:
    | {
        kind: 'table'
        table: TableInfo
        row: string
        // Each column's field, whether it may be NULL, and whether its type is `Copy`.
        fields: ReadonlyMap<string, { field: string; nullable: boolean; copy: boolean }>
        // Columns of a domain with CHECKs, which the server checks as it reads them.
        domains: readonly { column: string; type: RustType; domain: DomainInfo }[]
      }
    | { kind: 'domain'; domain: DomainInfo; type: string },
): RustItem[] {
  const checks = plan?.checks ?? []
  const routing = plan?.group.routing
  const values = (...segments: string[]): RustType => rust.path(...subject.values, ...segments)
  const valueExpression = (...segments: string[]) => path(...subject.values, ...segments)
  const runtime = (name: string) => [...subject.values, 'evaluator', 'checkruntime', name]
  const inputs = [
    ...new Map(
      [...(plan?.routed.values() ?? [])]
        .flatMap((check) => (check.prepared.kind === 'supported' ? check.prepared.inputs : []))
        .map((input) => [input.name, input]),
    ).values(),
  ]
  // A table's input is its struct's field; a domain's is its value.
  const field = (name: string): RustExpression =>
    owner.kind === 'table'
      ? rust.ref_(rust.field(rust.ident('self'), owner.fields.get(name)!.field))
      : rust.ref_(rust.ident('value'))
  const { container, read, fault } = rustInputReadings(subject, field, owner.kind === 'domain')
  const evaluation = (check: (typeof checks)[number]): RustExpression => {
    const undecided = (reason: string): RustExpression =>
      rust.call(
        path(...subject.checks, 'Decision', 'Unsupported'),
        rust.method(rust.string(reason), 'to_owned'),
      )
    const evaluated = (result: RustExpression) =>
      rust.call(
        path(...subject.checks, 'evaluation'),
        rust.string(check.owner),
        rust.string(check.constraint),
        result,
      )
    if (check.prepared.kind === 'unsupported') return evaluated(undecided(check.prepared.reason))
    const statements: RustStatement[] = []
    const reads: RustExpression[] = []
    for (const input of check.prepared.inputs) {
      const valueType = input.nullness
        ? checkRustValueType(
            input.enum
              ? `enum:${JSON.stringify([input.enum.schema, input.enum.name])}`
              : input.type,
          )
        : input.rustType
      const value = read(input, valueType)
      if (!value)
        return evaluated(
          undecided(`Rust CHECK evaluation does not read values of type ${input.type}.`),
        )
      // A NULL test reads the value too: a value the server's input refuses fails the check.
      statements.push(
        rust.let(
          input.rustName,
          input.nullness
            ? rust.call(path(...subject.checks, 'nullness'), field(input.name))
            : value,
        ),
      )
      reads.push(
        rust.call(
          path(...subject.checks, 'supplied'),
          field(input.name),
          rust.string(input.name),
          fault(input, valueType, input.nullness ? value : rust.ident(input.rustName)),
        ),
      )
    }
    const entry = check.prepared.diagnosticEntryName ?? check.prepared.entryName
    statements.push(
      rust.let('reads', { kind: 'array', items: reads }),
      rust.return(
        rust.call(
          path(
            ...subject.checks,
            check.prepared.diagnosticEntryName ? 'decide_diagnosed' : 'decide',
          ),
          rust.ref_(rust.ident('reads')),
          check.hint,
          rustAbsentSettings(check.prepared.settings),
          // An entry with no argument is passed as itself.
          check.prepared.inputs.length + check.prepared.settings.length === 0
            ? path(...subject.checks, entry)
            : {
                kind: 'closure',
                move: true,
                parameters: [],
                // A container's fault fails the check before its evaluation, which reads only
                // values.
                body: rust.call(
                  path(...subject.checks, entry),
                  ...check.prepared.inputs.map((input) =>
                    !input.nullness && container(input, input.rustType)
                      ? rust.method(
                          rust.ident(input.rustName),
                          'unwrap_or',
                          path(...runtime(input.rustType), 'Unknown'),
                        )
                      : rust.ident(input.rustName),
                  ),
                  ...check.prepared.settings.map((name) => rustSettingRead(name)),
                ),
              },
        ),
      ),
    )
    return evaluated({ kind: 'block', statements })
  }
  const planningEvaluation = (check: (typeof checks)[number]): RustExpression => {
    const undecided = (reason: string): RustExpression =>
      rust.call(
        path(...subject.checks, 'Decision', 'Unsupported'),
        rust.method(rust.string(reason), 'to_owned'),
      )
    const evaluated = (result: RustExpression) =>
      rust.call(
        path(...subject.checks, 'planned_evaluation'),
        rust.string(check.owner),
        rust.string(check.constraint),
        result,
      )
    if (check.prepared.kind === 'unsupported' || !check.prepared.planning)
      return evaluated(
        undecided(
          check.prepared.kind === 'unsupported' ? check.prepared.reason : 'Missing planning probe.',
        ),
      )
    if (check.prepared.planning.kind === 'unsupported')
      return evaluated(undecided(check.prepared.planning.reason))
    const statements: RustStatement[] = []
    const reads: RustExpression[] = []
    if (owner.kind === 'table') {
      for (const input of check.prepared.inputs) {
        const valueType = input.nullness
          ? checkRustValueType(
              input.enum
                ? `enum:${JSON.stringify([input.enum.schema, input.enum.name])}`
                : input.type,
            )
          : input.rustType
        const value = read(input, valueType)
        if (!value)
          return evaluated(
            undecided(`Rust CHECK evaluation does not read values of type ${input.type}.`),
          )
        const binding = `plan_read_${input.rustName}`
        statements.push(rust.let(binding, value))
        reads.push(
          rust.call(
            path(...subject.checks, 'supplied'),
            field(input.name),
            rust.string(input.name),
            fault(input, valueType, rust.ident(binding)),
          ),
        )
      }
    }
    const entry = check.prepared.planning.diagnosticEntryName ?? check.prepared.planning.entryName
    statements.push(
      rust.let('reads', { kind: 'array', items: reads }),
      rust.return(
        rust.call(
          path(
            ...subject.checks,
            check.prepared.planning.diagnosticEntryName ? 'decide_plan_diagnosed' : 'decide_plan',
          ),
          rust.ref_(rust.ident('reads')),
          check.planningHint ?? rust.string(''),
          rustAbsentSettings(check.prepared.planning.settings),
          check.prepared.planning.settings.length === 0
            ? path(...subject.checks, entry)
            : {
                kind: 'closure',
                parameters: [],
                body: rust.call(
                  path(...subject.checks, entry),
                  ...check.prepared.planning.settings.map((name) => rustSettingRead(name)),
                ),
              },
        ),
      ),
    )
    return evaluated({ kind: 'block', statements })
  }
  const stagedDecisions = (
    kind: 'table' | 'domain',
    list: readonly (typeof checks)[number][],
    notNullList: readonly RustExpression[],
  ): RustExpression => {
    const byPlanName = (a: number, b: number) =>
      Buffer.compare(Buffer.from(list[a]!.constraint), Buffer.from(list[b]!.constraint))
    const planCandidates = list.flatMap((item, idx) =>
      item.plannedFirst || item.hasDynamicPlan ? [idx] : [],
    )
    let planOrder: number[]
    if (kind === 'table') {
      planOrder = planCandidates.sort(byPlanName)
    } else {
      planOrder = []
      for (const ownerName of [...new Set(list.map((item) => item.owner))]) {
        const own = planCandidates.filter((idx) => list[idx]!.owner === ownerName).sort(byPlanName)
        planOrder.push(
          ...own.filter((idx) => !list[idx]!.planFails),
          ...own.filter((idx) => list[idx]!.planFails),
        )
      }
    }
    const statements: RustStatement[] = [
      {
        kind: 'let',
        pattern: { kind: 'ident', name: 'plan_checks', mutable: true },
        type: rust.vec(rust.path(...subject.checks, 'Decided')),
        value: rust.call(rust.stdValue('Vec', 'new')),
      },
      {
        kind: 'let',
        pattern: { kind: 'ident', name: 'stopped', mutable: true },
        value: rust.macro('vec', ...list.map(() => rust.bool(false))),
      },
    ]
    for (const idx of planOrder) {
      const item = list[idx]!
      if (item.hasDynamicPlan) {
        const probeVar = `probe_${idx}`
        statements.push(rust.let(probeVar, planningEvaluation(item)), {
          kind: 'expression',
          semicolon: false,
          value: {
            kind: 'if',
            condition: {
              kind: 'unary',
              operator: '!',
              operand: rust.call(
                path(...subject.checks, 'decided_passed'),
                rust.ref_(rust.ident(probeVar)),
              ),
            },
            then: [
              {
                kind: 'expression',
                semicolon: true,
                value: rust.method(rust.ident('plan_checks'), 'push', rust.ident(probeVar)),
              },
              {
                kind: 'expression',
                semicolon: true,
                value: {
                  kind: 'binary',
                  operator: '=',
                  left: {
                    kind: 'index',
                    receiver: rust.ident('stopped'),
                    index: rust.number(idx),
                  },
                  right: rust.bool(true),
                },
              },
            ],
          },
        })
      } else {
        statements.push({
          kind: 'expression',
          semicolon: true,
          value: rust.method(
            rust.ident('plan_checks'),
            'push',
            rust.call(path(...subject.checks, 'mark_planned'), evaluation(item)),
          ),
        })
      }
    }
    if (kind === 'table') {
      statements.push(
        {
          kind: 'let',
          pattern: { kind: 'ident', name: 'all', mutable: true },
          value: rust.macro('vec', ...notNullList),
        },
        {
          kind: 'expression',
          semicolon: true,
          value: rust.method(rust.ident('all'), 'extend', rust.ident('plan_checks')),
        },
      )
    } else {
      statements.push({
        kind: 'let',
        pattern: { kind: 'ident', name: 'all', mutable: true },
        value: rust.ident('plan_checks'),
      })
      for (const nn of notNullList) {
        statements.push({
          kind: 'expression',
          semicolon: true,
          value: rust.method(rust.ident('all'), 'push', nn),
        })
      }
    }
    for (let idx = 0; idx < list.length; idx++) {
      const item = list[idx]!
      if (item.plannedFirst) continue
      const pushStmt: RustStatement = {
        kind: 'expression',
        semicolon: true,
        value: rust.method(
          rust.ident('all'),
          'push',
          kind === 'table' ? tableEvaluation(item) : evaluation(item),
        ),
      }
      if (item.hasDynamicPlan) {
        statements.push({
          kind: 'expression',
          semicolon: false,
          value: {
            kind: 'if',
            condition: {
              kind: 'unary',
              operator: '!',
              operand: { kind: 'index', receiver: rust.ident('stopped'), index: rust.number(idx) },
            },
            then: [pushStmt],
          },
        })
      } else {
        statements.push(pushStmt)
      }
    }
    statements.push(
      rust.return(
        kind === 'domain'
          ? rust.call(
              path(...subject.checks, 'domain_order'),
              path('usize', 'MAX'),
              rust.ident('all'),
            )
          : rust.ident('all'),
      ),
    )
    return { kind: 'block', statements }
  }
  const evaluationType = values('CheckEvaluation')
  // What the group's functions are recorded by.
  const ownerName = owner.kind === 'domain' ? owner.type : `${owner.row}CheckInput`
  const evaluate = {
    kind: 'fn' as const,
    visibility: 'pub' as const,
    receiver: '&self' as const,
    parameters: [],
    result: rust.vec(evaluationType),
  }
  const validate = (name: string, doc: string, body: RustStatement[]) => ({
    ...reads.public(ownerName, {
      kind: 'fn' as const,
      name,
      visibility: 'pub' as const,
      doc,
      receiver: '&self' as const,
      parameters: [],
      result: rust.result({ kind: 'tuple', items: [] }, values('CheckError')),
      body,
    }),
  })
  const domainRefusesNull = (domain: DomainInfo): RustExpression =>
    rustMessageName(
      `domain ${domainMessageName(domain)} does not allow null values`,
      `domain ${domainMessageName(domain, true)} does not allow null values`,
    )
  const reported = (decided: RustExpression) =>
    rust.call(path(...subject.checks, 'reported'), decided)
  // A NOT NULL constraint's result for a value, filled where the value omitted is never NULL.
  const notNull = (
    relation: string,
    column: { constraint: string; name: string; message: RustExpression },
    value: RustExpression,
    filled: RustExpression,
  ): RustExpression =>
    rust.call(
      path(...subject.checks, 'not_null'),
      rust.string(relation),
      rust.string(column.constraint),
      rust.string(column.name),
      column.message,
      value,
      filled,
    )
  // Whether a value a row leaves to the database is filled: where the statement writing the row
  // says, else where the database always fills it.
  const stated = (column: string, always: boolean): RustExpression =>
    rust.call(
      path(...subject.checks, 'filled'),
      rust.ident('filled'),
      rust.string(column),
      rust.bool(always),
    )
  // A table check's result, which an UPDATE keeping every column it reads leaves passed where the
  // check is validated and immutable.
  const tableEvaluation = (check: (typeof checks)[number]): RustExpression =>
    check.keptInputs
      ? rust.call(
          path(...subject.checks, 'kept_evaluation'),
          rust.ident('kept'),
          rust.ref_({ kind: 'array', items: check.keptInputs.map((input) => rust.string(input)) }),
          rust.string(check.owner),
          rust.string(check.constraint),
          { kind: 'closure', parameters: [], body: evaluation(check) },
        )
      : evaluation(check)
  if (owner.kind === 'domain') {
    // The checks the server plans first, where it may fail, then the value's reading, the
    // domain's NOT NULL constraint, whichever domain of its chain declares it, and the rest.
    const planned = (plan?.group.checks ?? []).findIndex((check) => !plannedFirst(check.plan))
    const leading = planned < 0 ? checks.length : planned
    const chain: DomainInfo[] = []
    for (
      let layer: DomainInfo | undefined = owner.domain;
      layer && !chain.includes(layer);
      layer = subject.catalog.domains.find((item) => item.oid === layer!.baseTypeOid)
    )
      chain.push(layer)
    const domainNotNull = chain.some((layer) => layer.notNull)
      ? [
          notNull(
            `${owner.domain.schema}.${owner.domain.name}`,
            {
              constraint: 'NOT NULL',
              name: 'value',
              message: domainRefusesNull(owner.domain),
            },
            rust.ref_(rust.ident('value')),
            rust.bool(false),
          ),
        ]
      : []
    const decisions = checks.some((check) => check.hasDynamicPlan)
      ? stagedDecisions('domain', checks, domainNotNull)
      : rust.call(
          path(...subject.checks, 'domain_order'),
          rust.number(leading),
          rust.macro(
            'vec',
            ...checks.slice(0, leading).map(evaluation),
            ...domainNotNull,
            ...checks.slice(leading).map(evaluation),
          ),
        )
    const valueParameter = {
      pattern: rust.binding('value'),
      type: rust.generic([...subject.values, 'CheckValue'], rust.ref(rust.path('Self'))),
    }
    const decideParameter = {
      pattern: rust.binding(referencesIdentifier(decisions, 'value') ? 'value' : '_value'),
      type: valueParameter.type,
    }
    reads.record(ownerName, decisions)
    return [
      {
        kind: 'impl',
        type: rust.path(owner.type),
        items: [
          {
            kind: 'fn',
            name: 'decide_checks',
            visibility: 'pub(crate)',
            parameters: [rustSettingsParameter(decisions), decideParameter],
            result: rust.vec(rust.path(...subject.checks, 'Decided')),
            body: [rust.return(decisions)],
          },
          {
            kind: 'fn',
            name: 'check_constraints',
            visibility: 'pub(crate)',
            parameters: [rustSettingsParameter(rustSettings()), valueParameter],
            result: rust.vec(evaluationType),
            body: [
              rust.return(
                reported(
                  rust.call(path('Self', 'decide_checks'), rustSettings(), rust.ident('value')),
                ),
              ),
            ],
          },
          reads.public(owner.type, {
            kind: 'fn' as const,
            name: 'check_value',
            visibility: 'pub' as const,
            doc: `Evaluates the CHECKs of ${owner.domain.schema}.${owner.domain.name} on a value, which may be NULL or omitted.`,
            parameters: [valueParameter],
            result: rust.vec(evaluationType),
            body: [
              rust.return(
                rust.call(
                  path(...subject.checks, 'checks_alone'),
                  rust.call(path('Self', 'check_constraints'), rustSettings(), rust.ident('value')),
                ),
              ),
            ],
          }),
          reads.public(owner.type, {
            ...evaluate,
            name: 'evaluate_checks',
            doc: `Evaluates the CHECKs of ${owner.domain.schema}.${owner.domain.name} on the value.`,
            body: [
              rust.return(
                rust.call(
                  path('Self', 'check_value'),
                  rustSettings(),
                  rust.call(valueExpression('CheckValue', 'Value'), rust.ident('self')),
                ),
              ),
            ],
          }),
          validate(
            'validate_checks',
            'The first CHECK of the domain the value fails, as the server would report it.',
            [
              rust.return(
                rust.call(
                  valueExpression('validate_domain_checks'),
                  rustMessageName(
                    domainMessageName(owner.domain),
                    domainMessageName(owner.domain, true),
                  ),
                  rust.method(rust.ident('self'), 'evaluate_checks', rustSettings()),
                ),
              ),
            ],
          ),
        ],
      },
    ]
  }
  const { table } = owner
  if (!checks.length && !routing && !owner.domains.length) return []
  // A row written through a partitioned table: where tuple routing sends it, and the checks it
  // meets there.
  const checksModule = (...segments: string[]) => path(...subject.checks, ...segments)
  // A relation's NOT NULL constraints on the row, each filled where the value omitted is never NULL
  // whether an INSERT computes it or an UPDATE keeps it.
  const notNullChecks = (relation: { schema: string; name: string }): RustExpression[] => {
    const stored = subject.catalog.tables.find(
      (item) => item.schema === relation.schema && item.name === relation.name,
    )
    return (stored ? notNullColumns(stored, subject.catalog.domains, table) : []).map((column) =>
      notNull(
        `${relation.schema}.${relation.name}`,
        { ...column, message: rust.string(column.message) },
        field(column.name),
        stated(column.name, column.computed && column.kept),
      ),
    )
  }
  const routedChecks = (
    plans: readonly object[],
    relation: { schema: string; name: string },
  ): RustExpression => {
    const items = plans.map((item) => plan!.routed.get(item)!)
    const nns = notNullChecks(relation)
    return rust.call(
      checksModule('Routed', 'Checks'),
      rust.call(rust.stdValue('Some'), rust.string(relation.name)),
      reported(
        items.some((item) => item.hasDynamicPlan)
          ? stagedDecisions('table', items, nns)
          : rust.macro('vec', ...nns, ...items.map(tableEvaluation)),
      ),
    )
  }
  const routedType = rust.path(...subject.checks, 'Routed')
  // What a statement writing the row says of it: the columns it leaves to the database that are
  // never NULL, none where nothing says, and the columns an UPDATE keeps; bound unused where `body`
  // reads neither.
  const columnNames = rust.ref({ kind: 'slice', type: rust.ref(rust.path('str')) })
  const written = (body: unknown) => [
    {
      pattern: rust.binding(referencesIdentifier(body, 'filled') ? 'filled' : '_filled'),
      type: rust.option(columnNames),
    },
    {
      pattern: rust.binding(referencesIdentifier(body, 'kept') ? 'kept' : '_kept'),
      type: columnNames,
    },
  ]
  const writtenArguments = [rust.ident('filled'), rust.ident('kept')]
  const routeMethods: {
    kind: 'fn'
    name: string
    receiver: '&self'
    parameters: RustParameter[]
    result: typeof routedType
    body: RustStatement[]
  }[] = []
  const routeMethod = (node: CatalogRoute): RustExpression => {
    const method = {
      kind: 'fn' as const,
      name: `route_${routeMethods.length + 1}`,
      receiver: '&self' as const,
      parameters: [] as RustParameter[],
      result: routedType,
      body: [] as RustStatement[],
    }
    routeMethods.push(method)
    method.body = [rust.return(route(node))]
    method.parameters = [rustSettingsParameter(method.body), ...written(method.body)]
    return rust.method(rust.ident('self'), method.name, rustSettings(), ...writtenArguments)
  }
  const route = (node: CatalogRoute): RustExpression => {
    if (node.kind === 'leaf')
      return routedChecks(
        node.checks.checks.map((check) => check.plan),
        node.checks.relation,
      )
    if (node.kind === 'rejected')
      return {
        kind: 'struct',
        path: [...subject.checks, 'Routed', 'Rejected'],
        fields: [
          { name: 'owner', value: rust.string(`${node.relation.schema}.${node.relation.name}`) },
          { name: 'message', value: rust.string(node.message) },
        ],
      }
    if (node.kind === 'unknown')
      return rust.call(
        checksModule('Routed', 'Checks'),
        rust.stdValue('None'),
        reported(
          rust.macro(
            'vec',
            rust.call(
              checksModule('evaluation'),
              rust.string(`${node.relation.schema}.${node.relation.name}`),
              rust.string(node.relation.name),
              {
                kind: 'struct',
                path: [...subject.checks, 'Decision', 'Database'],
                fields: [
                  { name: 'waits', value: rust.call(rust.stdValue('Vec', 'new')) },
                  {
                    name: 'reason',
                    value: rust.method(rust.string(unknownRouteMessage(node)), 'to_owned'),
                  },
                ],
              },
            ),
          ),
        ),
      )
    const chosen = (index: RustPattern): RustPattern => ({
      kind: 'tuple-struct',
      path: rustStdPath('Ok'),
      items: [{ kind: 'tuple-struct', path: rustStdPath('Some'), items: [index] }],
    })
    // Each route below the level is a method of its own, which every arm reaching it calls.
    const below = node.partitions.map(({ route: next }) => routeMethod(next))
    const otherwise = routeMethod(node.otherwise)
    const level: RustExpression = {
      kind: 'match',
      value: rust.call(
        checksModule('route_level'),
        reported(
          rust.macro(
            'vec',
            ...node.partitions.map(({ accepts }) =>
              accepts.plan
                ? evaluation(plan!.routed.get(accepts.plan)!)
                : rust.call(
                    checksModule('evaluation'),
                    rust.string(`${accepts.partition.schema}.${accepts.partition.name}`),
                    rust.string(accepts.partition.name),
                    rust.call(
                      checksModule('Decision', 'Unsupported'),
                      rust.method(
                        rust.string(
                          'The evaluator does not read the partition key of ' +
                            `${node.relation.schema}.${node.relation.name}.`,
                        ),
                        'to_owned',
                      ),
                    ),
                  ),
            ),
          ),
        ),
      ),
      arms: [
        ...below.map((body, index) => ({
          pattern: chosen({ kind: 'literal', value: rust.number(index) }),
          body,
        })),
        {
          pattern: {
            kind: 'tuple-struct',
            path: rustStdPath('Ok'),
            items: [{ kind: 'wild' }],
          } as RustPattern,
          body: otherwise,
        },
        {
          pattern: {
            kind: 'tuple-struct',
            path: rustStdPath('Err'),
            items: [rust.binding('level')],
          } as RustPattern,
          body: rust.call(
            checksModule('routed_undecided'),
            rust.ident('level'),
            rust.string(`${node.relation.schema}.${node.relation.name}`),
            node.undecided
              ? rust.call(
                  rust.stdValue('Some'),
                  rust.macro(
                    'vec',
                    ...node.undecided.checks.map((check) => rust.string(check.plan.name)),
                  ),
                )
              : rust.stdValue('None'),
            rust.macro('vec', ...below, otherwise),
          ),
        },
      ],
    }
    if (!node.keys?.plan) return level
    // The keys are computed before any bound is compared; an error they raise fails the row.
    return {
      kind: 'match',
      value: rust.call(checksModule('key_failure'), evaluation(plan!.routed.get(node.keys.plan)!)),
      arms: [
        {
          pattern: {
            kind: 'tuple-struct',
            path: rustStdPath('Some'),
            items: [rust.binding('failed')],
          },
          body: rust.ident('failed'),
        },
        { pattern: { kind: 'wild' }, body: level },
      ],
    }
  }
  // Every check and test of the tree, whose readings of the values the server meets before it
  // routes the row.
  const treeReads = (node: CatalogRoute): RustExpression[] => {
    if (node.kind === 'leaf')
      return node.checks.checks.map((check) => evaluation(plan!.routed.get(check.plan)!))
    if (node.kind !== 'level') return []
    return [
      ...(node.keys?.plan ? [evaluation(plan!.routed.get(node.keys.plan)!)] : []),
      ...node.partitions.flatMap(({ accepts }) =>
        accepts.plan ? [evaluation(plan!.routed.get(accepts.plan)!)] : [],
      ),
      ...node.partitions.flatMap(({ route: next }) => treeReads(next)),
      ...treeReads(node.otherwise),
    ]
  }
  // All columns of the table, in column order, so callers can supply any column and reading
  // faults on unread columns stand in their exact column position ahead of NOT NULLs and CHECKs.
  const checkedNames = new Set(inputs.map((input) => input.name))
  const checkedDomainNames = new Set(owner.domains.map((item) => item.column))
  const tableOwner = `${table.schema}.${table.name}`
  const unreadReadExprs: RustExpression[] = []
  for (const column of table.columns) {
    if (checkedNames.has(column.name) || checkedDomainNames.has(column.name)) continue
    const found = subject.input(column.name)
    const resolved = resolveColumnCheckType(
      column,
      subject.catalog.domains,
      subject.catalog.enums,
      subject.catalog.rangeTypes,
      subject.catalog.compositeTypeGraph,
    )
    const typeMod = found?.typeMod ?? -1
    if (
      resolved &&
      rustInfallibleReadings.has(resolved.rustType) &&
      (typeMod < 0 || checkTypeModifierCoercion(resolved.type).kind === 'relabel')
    )
      continue
    const fakeInput: Input | null = resolved
      ? {
          name: column.name,
          rustName: `unread_${column.name}`,
          type: resolved.type,
          rustType: resolved.rustType,
          ...(resolved.enum ? { enum: resolved.enum } : {}),
        }
      : null
    // Xml no check reads is refused by the server alone, where the session's `xmloption` refuses it.
    if (fakeInput?.rustType === 'XmlValue') continue
    const holdsXml = rustXmlReached(column.typeName, subject.catalog, column.typeOid)
    const readExpr = fakeInput ? read(fakeInput, fakeInput.rustType) : null
    const faultBody: RustExpression =
      fakeInput && readExpr
        ? {
            kind: 'block',
            statements: [
              ...(holdsXml ? [rust.let('settings', rustXmlUnrefused(rustSettings()))] : []),
              rust.let('value', readExpr),
              rust.return(fault(fakeInput, fakeInput.rustType, rust.ident('value'))),
            ],
          }
        : rust.call(rust.stdValue('Some'), path(...subject.checks, 'Fault', 'Unsupported'))
    unreadReadExprs.push(
      rust.call(
        checksModule('unread_read'),
        field(column.name),
        rust.string(tableOwner),
        rust.string(column.name),
        { kind: 'closure', parameters: [], body: faultBody },
      ),
    )
  }
  const notNullOnlyDomains = table.columns.flatMap((column) => {
    if (checkedDomainNames.has(column.name)) return []
    const info = notNullOnlyDomain(column, subject.catalog.domains)
    return info ? [{ column: column.name, ...info }] : []
  })
  const name = `${owner.row}CheckInput`
  const columns = table.columns.map((column) => ({
    field: owner.fields.get(column.name)!,
    type: subject.input(column.name)?.type,
  }))
  const readOrder = rust.ref_({
    kind: 'array',
    items: table.columns.map((column) => rust.string(column.name)),
  })
  // Each domain column's checks, which the server meets as it reads the column's value, a
  // violation of one naming the column's domain; and the row's own, as a statement writing it says
  // where it says nothing.
  const none = rust.stdValue('None')
  const nothingKept = rust.ref_({ kind: 'array', items: [] })
  const domainChecks = rust.method(rust.ident('self'), 'domain_checks', rustSettings(), none)
  const row = rust.method(rust.ident('self'), 'row', rustSettings(), none, nothingKept)
  const domainValues = rust.vec({
    kind: 'tuple',
    items: [
      rust.ref(rust.path('str'), 'static'),
      rust.ref(rust.path('str'), 'static'),
      rust.vec(evaluationType),
    ],
  })
  const baseRow: RustExpression = routing
    ? rust.call(
        checksModule('routed_read'),
        route(routing),
        reported(rust.macro('vec', ...treeReads(routing))),
      )
    : rust.call(
        checksModule('Routed', 'Checks'),
        rust.call(rust.stdValue('Some'), rust.string(table.name)),
        reported(
          checks.some((item) => item.hasDynamicPlan)
            ? stagedDecisions('table', checks, notNullChecks(table))
            : rust.macro('vec', ...notNullChecks(table), ...checks.map(tableEvaluation)),
        ),
      )
  const domainChecksBody: RustExpression = rust.macro(
    'vec',
    ...owner.domains.map((item) => ({
      kind: 'tuple' as const,
      items: [
        rust.string(item.column),
        rustMessageName(domainMessageName(item.domain), domainMessageName(item.domain, true)),
        rust.call(
          path(...(item.type as { path: string[] }).path, 'check_constraints'),
          rustSettings(),
          rust.method(
            rust.field(rust.ident('self'), owner.fields.get(item.column)!.field),
            'as_ref',
          ),
        ),
      ],
    })),
    ...notNullOnlyDomains.map((item) => {
      return {
        kind: 'tuple' as const,
        items: [
          rust.string(item.column),
          rustMessageName(domainMessageName(item.domain), domainMessageName(item.domain, true)),
          reported(
            rust.macro(
              'vec',
              notNull(
                `${item.domain.schema}.${item.domain.name}`,
                {
                  constraint: 'NOT NULL',
                  name: 'value',
                  message: domainRefusesNull(item.domain),
                },
                field(item.column),
                stated(item.column, item.filled),
              ),
            ),
          ),
        ],
      }
    }),
  )
  const rowExpr: RustExpression = unreadReadExprs.length
    ? rust.call(
        checksModule('unread_merge'),
        rust.method(
          rust.method(rust.method(rust.macro('vec', ...unreadReadExprs), 'into_iter'), 'flatten'),
          'collect',
        ),
        baseRow,
      )
    : baseRow
  reads.record(ownerName, [rowExpr, domainChecksBody, ...routeMethods.map(({ body }) => body)])
  return [
    {
      kind: 'struct',
      name,
      visibility: 'pub',
      attributes: [
        rustValueDerive(
          columns.flatMap(({ type }) => type ?? []),
          'Debug',
          'Clone',
          'PartialEq',
          'Default',
        ),
      ],
      doc: `The columns of ${table.schema}.${table.name}, each omitted until given.`,
      fields: {
        kind: 'struct',
        items: columns.map((column) => ({
          name: column.field.field,
          visibility: 'pub',
          type: rust.generic([...subject.values, 'CheckValue'], column.type ?? rust.path('()')),
        })),
      },
    },
    {
      kind: 'impl',
      type: rust.path(name),
      items: [
        reads.public(ownerName, {
          ...evaluate,
          name: 'evaluate',
          doc: `Evaluates the CHECKs of ${table.schema}.${table.name}, and those of its columns' domains, on the columns given, in the order the server meets them.`,
          body: [
            rust.return(
              rust.call(
                checksModule('checks_alone'),
                rust.call(checksModule('row_evaluations'), readOrder, domainChecks, row),
              ),
            ),
          ],
        }),
        {
          kind: 'fn' as const,
          name: 'domain_checks',
          receiver: '&self' as const,
          parameters: [
            rustSettingsParameter(domainChecksBody),
            ...written(domainChecksBody).slice(0, 1),
          ],
          result: domainValues,
          body: [rust.return(domainChecksBody)],
        },
        {
          kind: 'fn' as const,
          name: 'row',
          receiver: '&self' as const,
          parameters: [rustSettingsParameter(rowExpr), ...written(rowExpr)],
          result: routedType,
          body: [rust.return(rowExpr)],
        },
        ...routeMethods,
        validate(
          'validate',
          'The first constraint of the table the columns fail, as the server would report it.',
          [rust.return(rust.call(checksModule('validate_row'), readOrder, domainChecks, row))],
        ),
        {
          kind: 'fn' as const,
          name: 'validate_written',
          visibility: 'pub(crate)' as const,
          // Only a generated query that checks the rows it writes calls it.
          attributes: [{ path: 'allow', arguments: ['dead_code'] }],
          doc: 'As `validate`, for a row a statement writes, which leaves `filled` to the database that never fills them with NULL and keeps `kept` unchanged, and whether the row is decided.',
          receiver: '&self' as const,
          parameters: [
            rustSettingsParameter(rustSettings()),
            { pattern: rust.binding('filled'), type: columnNames },
            { pattern: rust.binding('kept'), type: columnNames },
          ],
          result: rust.result(rust.path('bool'), values('CheckError')),
          body: [
            rust.return(
              rust.call(
                checksModule('validate_written'),
                readOrder,
                rust.method(
                  rust.ident('self'),
                  'domain_checks',
                  rustSettings(),
                  rust.call(rust.stdValue('Some'), rust.ident('filled')),
                ),
                rust.ident('kept'),
                rust.method(
                  rust.ident('self'),
                  'row',
                  rustSettings(),
                  rust.call(rust.stdValue('Some'), rust.ident('filled')),
                  rust.ident('kept'),
                ),
              ),
            ),
          ],
        },
      ],
    },
    {
      kind: 'impl',
      trait: rust.std('From', rust.ref(rust.path(owner.row))),
      type: rust.path(name),
      items: [
        {
          kind: 'fn',
          name: 'from',
          parameters: [{ pattern: rust.binding('row'), type: rust.ref(rust.path(owner.row)) }],
          result: rust.path('Self'),
          body: [
            rust.return({
              kind: 'struct',
              path: ['Self'],
              fields: columns.map((column) => {
                const read = rust.field(rust.ident('row'), column.field.field)
                const value = column.field.copy ? read : rust.method(read, 'clone')
                return {
                  name: column.field.field,
                  value: column.field.nullable
                    ? rust.call(path(...subject.values, 'CheckValue', 'from'), value)
                    : rust.call(path(...subject.values, 'CheckValue', 'Value'), value),
                }
              }),
            }),
          ],
        },
      ],
    },
  ]
}

function referencesIdentifier(node: unknown, name: string): boolean {
  if (node === null || typeof node !== 'object') return false
  if (Array.isArray(node)) return node.some((item) => referencesIdentifier(item, name))
  const record = node as Record<string, unknown>
  if (
    record['kind'] === 'path' &&
    Array.isArray(record['path']) &&
    record['path'].length === 1 &&
    record['path'][0] === name
  ) {
    return true
  }
  return Object.values(record).some((value) => referencesIdentifier(value, name))
}
