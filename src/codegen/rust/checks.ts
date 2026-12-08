import { existsSync, readFileSync } from 'node:fs'
import type { CatalogSnapshot, DomainInfo, TableInfo } from '../../catalog/types.js'
import type { Config } from '../../config/schema.js'
import {
  catalogCheckGroups,
  catalogRoutedEntries,
  type CatalogCheckGroup,
  type CatalogRoute,
} from '../../sql-semantics/catalog-checks.js'
import { unknownRouteMessage } from '../../sql-semantics/partition-routing.js'
import { portableCheckAtoms } from '../shared/check-atom-support.js'
import type { CheckExecutionContext } from '../shared/check-rust-evaluator.js'
import {
  checkRustJsonpathTextInput,
  checkRustTextInput,
  checkRustValueType,
} from '../shared/check-rust-value-types.js'
import { prepareCheckRustGroup } from '../shared/check-rust-source.js'
import { checkTypeModifierCoercion } from '../shared/check-type-modifiers.js'
import { checkDatabaseHints } from '../shared/check-diagnostics.js'
import { domainMessageName } from '../shared/check-inputs.js'
import {
  printItem,
  rust,
  type RustExpression,
  type RustItem,
  type RustPattern,
  type RustStatement,
  type RustType,
} from './ast.js'
import { splitRustItems, type RustSourceModule } from './evaluator.js'
import { createRustCheckContainers, type RustCheckContainers } from './check-containers.js'
import { isCatalogVectorType } from '../../sql-semantics/expressions.js'
import { rustDeclaredType } from './type-mapping.js'
import { rustEnumVariants } from './names.js'

// CHECK constraints evaluated through the evaluator the values module carries: a table's checks
// read a struct of its columns' public values, a domain's checks its value, each converted to the
// evaluator's value of its type as the server reads a parameter.

type Prepared = ReturnType<typeof prepareCheckRustGroup>
type PreparedCheck = Prepared['checks'][number]
type Input = Extract<PreparedCheck, { kind: 'supported' }>['inputs'][number]

type RustPlannedCheck = { owner: string; constraint: string; prepared: PreparedCheck; hint: string }

export interface RustCheckPlan {
  groups: readonly {
    group: CatalogCheckGroup
    checks: readonly RustPlannedCheck[]
    // What the group's route runs beyond its own checks, by plan.
    routed: ReadonlyMap<object, RustPlannedCheck>
  }[]
  context: CheckExecutionContext
  containers: RustCheckContainers
  /** The evaluator's checks module, once every generated check has named its converters. */
  module: () => RustSourceModule | null
}

const asset = (name: string): string => {
  const source = new URL(`./assets/${name}`, import.meta.url)
  return readFileSync(existsSync(source) ? source : new URL(`./${name}`, import.meta.url), 'utf8')
}

/** Every CHECK of the catalog's tables and domains, prepared for the evaluator at once. */
export function planRustChecks(
  catalog: CatalogSnapshot,
  config: Config | undefined,
  literalDomain: (domain: DomainInfo) => boolean,
): RustCheckPlan {
  const context = config?.sql.codegen?.checks ?? {}
  let groups_: RustCheckPlan['groups'] = []
  const containers = createRustCheckContainers({
    catalog,
    context,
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
          failsPlanning: plan.failsPlanning === true,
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
          catalog,
          enumType: (schema, name) => rustDeclaredType(schema, name, { depth: 3 }),
        },
        context,
        0,
      )
    },
  })
  const groups = catalogCheckGroups(
    catalog.tables,
    catalog.domains,
    catalog.domains,
    catalog.enums,
    catalog.rangeTypes,
    catalog.compositeTypeGraph,
    context,
    catalog.functions,
  )
  if (!groups.length) return { groups: [], context, containers, module: () => null }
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
      expression: portableCheckAtoms(plan.expression),
      identity: {
        schema: group.source.schema,
        kind: kind === 'partition' ? kind : group.kind,
        owner: group.source.name,
        constraint: plan.name,
        declaredOn: { schema: source.schema, owner: source.name },
      },
    })),
  )
  const prepared = prepareCheckRustGroup(flat, context)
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
        hint: checkDatabaseHints(plan.expression, context),
      },
    }))
    return {
      group,
      checks: planned.slice(0, group.checks.length).map(({ check }) => check),
      routed: new Map(planned.map(({ plan, check }) => [plan, check] as const)),
    }
  })
  return {
    context,
    groups: groups_,
    containers,
    module: () =>
      prepared.evaluatorSource
        ? {
            name: 'checks',
            dependencies: ['checkruntime', 'pg_catalog'],
            items: splitRustItems(
              [
                prepared.evaluatorSource,
                ...(prepared.sharedDeclarations ?? []).flatMap((declaration) =>
                  declaration.items.map((item) => printItem(item)),
                ),
                asset('check-inputs.rs'),
                ...containers.items.map((item) => printItem(item)),
              ].join('\n'),
            ),
          }
        : null,
  }
}

/**
 * How the code reaches a column's or domain's base value from its public value: a domain newtype
 * holds its base, and an enum of a CHECK literal set gives its value.
 */
export type RustBaseAccess = (value: RustExpression) => RustExpression

export interface RustCheckSubject {
  /** Where the values module and the evaluator are, from the generated code. */
  values: readonly string[]
  /** The public type of an input, set, and the access to its base value. */
  input: (name: string) => {
    type: RustType
    access: RustBaseAccess
    typeMod: number
    baseOid: number
    counts?: readonly number[]
  } | null
  /** A PostgreSQL enum's Rust type. */
  enumType: (schema: string, name: string) => RustType
  catalog: CatalogSnapshot
  containers: RustCheckContainers
}

const path = (...segments: string[]): RustExpression => ({ kind: 'path', path: segments })

/**
 * The evaluator's value of an input, from the public value `value` refers to, or null where its
 * type is one the Rust inputs do not read.
 */
export function payload(
  input: Pick<Input, 'type' | 'enum'> & { name: string; rustName: string; rustType: string },
  rustType: string,
  base: RustExpression,
  subject: Pick<RustCheckSubject, 'values' | 'catalog' | 'enumType'>,
  context: CheckExecutionContext,
  baseOid: number,
): RustExpression | null {
  const evaluator = (module: string, name: string) =>
    path(...subject.values, 'evaluator', module, name)
  const checks = (name: string, ...args: RustExpression[]) =>
    rust.call(evaluator('checks', name), ...args)
  const reference = rust.ref_(base)
  const serverUtf8 = rust.bool(context.serverEncoding === 'UTF8')
  const text = (value: RustExpression) => checks('text', rust.ref_(value), serverUtf8)
  const shown = rust.method(base, 'to_string')
  const textInput = (
    call: { module: 'operations' | 'runtime'; callable: string; args: (boolean | number)[] } | null,
    value: RustExpression,
  ) =>
    call
      ? rust.call(
          evaluator(call.module === 'runtime' ? 'checkruntime' : 'pg_catalog', call.callable),
          text(value),
          ...call.args.map((arg) => (typeof arg === 'boolean' ? rust.bool(arg) : rust.number(arg))),
        )
      : null
  switch (rustType) {
    case 'BoolValue':
      return checks('boolean', reference)
    case 'Int2Value':
      return checks('int2', reference)
    case 'Int4Value':
      return checks('int4', reference)
    case 'Int8Value':
      return checks('int8', reference)
    case 'Float4Value':
      return checks('float4', reference)
    case 'Float8Value':
      return checks('float8', reference)
    case 'TextValue':
      if (input.type === 'pg_catalog.name') return checks('name_text', reference, serverUtf8)
      if (input.type === 'pg_catalog.refcursor')
        return checks('refcursor_text', rust.ref_(rust.field(base, '0')), serverUtf8)
      return checks('text_value', reference, serverUtf8)
    case 'NumericValue':
      return checks('numeric', reference)
    case 'DateValue':
      return checks('date', reference)
    case 'TimestampValue':
      return checks('timestamp', reference)
    case 'TimestamptzValue':
      return checks('timestamptz', reference)
    case 'IntervalValue':
      return checks('interval', reference)
    case 'TimeValue':
      return checks('time', reference)
    case 'TimetzValue':
      return checks('timetz', reference)
    case 'UuidValue':
      return checks('uuid', reference)
    case 'ByteaValue':
      return checks('bytea', reference)
    case 'PointValue':
      return checks('point', reference)
    case 'LineValue':
      return checks('line', reference)
    case 'LsegValue':
      return checks('lseg', reference)
    case 'BoxValue':
      return checks('pg_box', reference)
    case 'PathValue':
      return checks('path', reference)
    case 'PolygonValue':
      return checks('polygon', reference)
    case 'CircleValue':
      return checks('circle', reference)
    case 'XidValue':
      return checks('xid', reference)
    case 'CidValue':
      return checks('cid', reference)
    case 'Xid8Value':
      return checks('xid8', reference)
    case 'PgLsnValue':
      return checks('pg_lsn', reference)
    case 'TidValue':
      return checks('tid', reference)
    case 'MoneyValue':
      return checks('money', reference)
    case 'InternalCharValue':
      return checks('internal_char', reference)
    case 'OidValue':
      return checks(baseOid === 26 ? 'oid' : 'oid_alias', reference)
    case 'NetworkValue':
      return rust.call(
        evaluator(
          'checkruntime',
          input.type === 'pg_catalog.cidr' ? 'cidr_from_text' : 'network_from_text',
        ),
        text(shown),
      )
    case 'MacaddrValue':
      return rust.call(evaluator('checkruntime', 'macaddr_from_text'), text(shown))
    case 'Macaddr8Value':
      return rust.call(evaluator('checkruntime', 'macaddr8_from_text'), text(shown))
    case 'BitValue':
      return rust.call(evaluator('checkruntime', 'bit_from_text'), text(shown))
    case 'JsonValue':
    case 'JsonbValue':
      return textInput(
        checkRustTextInput(
          rustType === 'JsonValue' ? 'pg_catalog."json"' : 'pg_catalog.jsonb',
          context,
        ),
        rust.method(base, 'text'),
      )
    case 'JsonpathValue':
      return textInput(checkRustJsonpathTextInput(context), shown)
    case 'XmlValue':
      return textInput(checkRustTextInput('pg_catalog.xml', context), shown)
    case 'TsvectorValue':
      return textInput(checkRustTextInput('pg_catalog.tsvector', context), shown)
    case 'TsqueryValue':
      return textInput(checkRustTextInput('pg_catalog.tsquery', context), shown)
    case 'AclitemValue':
      return textInput(checkRustTextInput('pg_catalog.aclitem', context), shown)
    case 'SnapshotValue':
      return textInput(checkRustTextInput('pg_catalog.pg_snapshot', context), shown)
    case 'ArrayValue':
      // int2vector and oidvector are read from their text, the elements separated by spaces.
      if (isCatalogVectorType(input.type))
        return textInput(
          checkRustTextInput(input.type, context),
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
 * The items evaluating one group's checks: for a table, a struct of the columns they read with
 * methods evaluating and validating them and a conversion from the table's row; for a domain,
 * methods on the domain's type.
 */
export function rustCheckItems(
  plan: RustCheckPlan['groups'][number] | undefined,
  subject: RustCheckSubject,
  context: CheckExecutionContext,
  owner:
    | {
        kind: 'table'
        table: TableInfo
        row: string
        fields: ReadonlyMap<string, { field: string; nullable: boolean }>
        // Columns of a domain with CHECKs, which the server checks as it reads them, each with the
        // domain's name as the server's message prints it.
        domains: readonly { column: string; type: RustType; domain: string }[]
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
  // A container goes through its converter, which applies the type modifier itself and gives the
  // value or how a part failed it.
  const container = (input: Input, rustType: string): boolean =>
    ['ArrayValue', 'RangeValue', 'MultirangeValue', 'CompositeValue'].includes(rustType) &&
    !isCatalogVectorType(input.type)
  const read = (input: Input, rustType: string): RustExpression | null => {
    const found = subject.input(input.name)
    if (!found) return null
    const base = found.access(rust.ident('value'))
    let converted: RustExpression | null
    if (container(input, rustType)) {
      const convert = subject.containers.input(
        input.type,
        found.typeMod,
        found.counts ?? [1],
        rustType,
      )
      converted = convert
        ? rust.call(path(...subject.values, 'evaluator', 'checks', convert), rust.ref_(base))
        : null
    } else converted = payload(input, rustType, base, subject, context, found.baseOid)
    if (!converted) return null
    const given = (value: RustExpression) =>
      container(input, rustType) ? rust.call(rust.ident('Ok'), value) : value
    let value: RustExpression = rust.call(
      valueExpression('evaluator', 'checks', 'read'),
      field(input.name),
      given(path(...runtime(rustType), 'Unknown')),
      given(path(...runtime(rustType), 'Null')),
      { kind: 'closure', parameters: [{ pattern: rust.binding('value') }], body: converted },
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
            rust.ident('Some'),
            rust.call(valueExpression('evaluator', 'checks', 'Fault', 'Error'), {
              kind: 'unary',
              operator: '*',
              operand: rust.ident('error'),
            }),
          ),
        },
        {
          pattern: { kind: 'path', path: [...runtime(rustType), 'Unknown'] },
          body: rust.call(
            rust.ident('Some'),
            valueExpression('evaluator', 'checks', 'Fault', 'Database'),
          ),
        },
        {
          pattern: { kind: 'path', path: [...runtime(rustType), 'Unimplemented'] },
          body: rust.call(
            rust.ident('Some'),
            valueExpression('evaluator', 'checks', 'Fault', 'Unsupported'),
          ),
        },
        { pattern: { kind: 'wild' }, body: rust.ident('None') },
      ],
    })
    if (container(input, rustType))
      return rust.call(
        valueExpression('evaluator', 'checks', 'container_fault'),
        rust.ref_(value),
        {
          kind: 'closure',
          parameters: [{ pattern: rust.binding('value') }],
          body: valueFault(rust.ident('value')),
        },
      )
    // A given text is undecided only where the server encoding decides its conversion.
    return rustType === 'TextValue'
      ? rust.call(valueExpression('evaluator', 'checks', 'text_fault'), rust.ref_(value))
      : valueFault(rust.ref_(value))
  }
  const evaluation = (check: (typeof checks)[number]): RustExpression => {
    const undecided = (reason: string): RustExpression =>
      rust.call(
        valueExpression('evaluator', 'checks', 'Decision', 'Unsupported'),
        rust.method(rust.string(reason), 'to_owned'),
      )
    const evaluated = (result: RustExpression) =>
      rust.call(
        valueExpression('evaluator', 'checks', 'evaluation'),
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
            ? rust.call(valueExpression('evaluator', 'checks', 'nullness'), field(input.name))
            : value,
        ),
      )
      reads.push(
        rust.call(
          valueExpression('evaluator', 'checks', 'supplied'),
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
          valueExpression(
            'evaluator',
            'checks',
            check.prepared.diagnosticEntryName ? 'decide_diagnosed' : 'decide',
          ),
          rust.ref_(rust.ident('reads')),
          rust.string(check.hint),
          {
            kind: 'closure',
            move: true,
            parameters: [],
            // A container's fault fails the check before its evaluation, which reads only values.
            body: rust.call(
              valueExpression('evaluator', 'checks', entry),
              ...check.prepared.inputs.map((input) =>
                !input.nullness && container(input, input.rustType)
                  ? rust.method(
                      rust.ident(input.rustName),
                      'unwrap_or',
                      path(...runtime(input.rustType), 'Unknown'),
                    )
                  : rust.ident(input.rustName),
              ),
            ),
          },
        ),
      ),
    )
    return evaluated({ kind: 'block', statements })
  }
  const evaluationType = values('CheckEvaluation')
  const evaluate = {
    kind: 'fn' as const,
    visibility: 'pub' as const,
    receiver: '&self' as const,
    parameters: [],
    result: rust.vec(evaluationType),
  }
  const validate = (name: string, doc: string, body: RustStatement[]) => ({
    kind: 'fn' as const,
    name,
    visibility: 'pub' as const,
    doc,
    receiver: '&self' as const,
    parameters: [],
    result: rust.generic('Result', { kind: 'tuple', items: [] }, values('CheckError')),
    body,
  })
  const decisions = rust.macro('vec', ...checks.map(evaluation))
  const reported = (decided: RustExpression) =>
    rust.call(valueExpression('evaluator', 'checks', 'reported'), decided)
  const evaluations = reported(decisions)
  if (owner.kind === 'domain') {
    const valueParameter = {
      pattern: rust.binding('value'),
      type: rust.generic([...subject.values, 'CheckValue'], rust.ref(rust.path('Self'))),
    }
    return [
      {
        kind: 'impl',
        type: rust.path(owner.type),
        items: [
          {
            kind: 'fn',
            name: 'decide_checks',
            visibility: 'pub(crate)',
            parameters: [valueParameter],
            result: rust.vec(values('evaluator', 'checks', 'Decided')),
            body: [rust.return(decisions)],
          },
          {
            kind: 'fn',
            name: 'check_value',
            visibility: 'pub',
            doc: `Evaluates the CHECKs of ${owner.domain.schema}.${owner.domain.name} on a value, which may be NULL or omitted.`,
            parameters: [valueParameter],
            result: rust.vec(evaluationType),
            body: [
              rust.return(reported(rust.call(path('Self', 'decide_checks'), rust.ident('value')))),
            ],
          },
          {
            ...evaluate,
            name: 'evaluate_checks',
            doc: `Evaluates the CHECKs of ${owner.domain.schema}.${owner.domain.name} on the value.`,
            body: [
              rust.return(
                rust.call(
                  path('Self', 'check_value'),
                  rust.call(valueExpression('CheckValue', 'Value'), rust.ident('self')),
                ),
              ),
            ],
          },
          validate(
            'validate_checks',
            'The first CHECK of the domain the value fails, as the server would report it.',
            [
              rust.return(
                rust.call(
                  valueExpression('validate_domain_checks'),
                  rust.string(domainMessageName(owner.domain)),
                  rust.method(rust.ident('self'), 'evaluate_checks'),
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
  const checksModule = (...segments: string[]) =>
    valueExpression('evaluator', 'checks', ...segments)
  const routedChecks = (plans: readonly object[], relation: string): RustExpression =>
    rust.call(
      checksModule('Routed', 'Checks'),
      rust.call(rust.ident('Some'), rust.string(relation)),
      reported(rust.macro('vec', ...plans.map((item) => evaluation(plan!.routed.get(item)!)))),
    )
  const routedType = rust.path(...subject.values, 'evaluator', 'checks', 'Routed')
  const routeMethods: {
    kind: 'fn'
    name: string
    receiver: '&self'
    parameters: []
    result: typeof routedType
    body: RustStatement[]
  }[] = []
  const routeMethod = (node: CatalogRoute): RustExpression => {
    const method = {
      kind: 'fn' as const,
      name: `route_${routeMethods.length + 1}`,
      receiver: '&self' as const,
      parameters: [] as [],
      result: routedType,
      body: [] as RustStatement[],
    }
    routeMethods.push(method)
    method.body = [rust.return(route(node))]
    return rust.method(rust.ident('self'), method.name)
  }
  const route = (node: CatalogRoute): RustExpression => {
    if (node.kind === 'leaf')
      return routedChecks(
        node.checks.checks.map((check) => check.plan),
        node.relation.name,
      )
    if (node.kind === 'rejected')
      return {
        kind: 'struct',
        path: [...subject.values, 'evaluator', 'checks', 'Routed', 'Rejected'],
        fields: [
          { name: 'owner', value: rust.string(`${node.relation.schema}.${node.relation.name}`) },
          { name: 'message', value: rust.string(node.message) },
        ],
      }
    if (node.kind === 'unknown')
      return rust.call(
        checksModule('Routed', 'Checks'),
        rust.ident('None'),
        reported(
          rust.macro(
            'vec',
            rust.call(
              checksModule('evaluation'),
              rust.string(`${node.relation.schema}.${node.relation.name}`),
              rust.string(node.relation.name),
              {
                kind: 'struct',
                path: [...subject.values, 'evaluator', 'checks', 'Decision', 'Database'],
                fields: [
                  { name: 'waits', value: rust.call(path('Vec', 'new')) },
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
      path: ['Ok'],
      items: [{ kind: 'tuple-struct', path: ['Some'], items: [index] }],
    })
    // Each route below the level is a method of its own, which every arm reaching it calls.
    const below = node.partitions.map(({ route: next }) => routeMethod(next))
    const otherwise = routeMethod(node.otherwise)
    return {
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
          pattern: { kind: 'tuple-struct', path: ['Ok'], items: [{ kind: 'wild' }] } as RustPattern,
          body: otherwise,
        },
        {
          pattern: {
            kind: 'tuple-struct',
            path: ['Err'],
            items: [rust.binding('level')],
          } as RustPattern,
          body: rust.call(
            checksModule('routed_undecided'),
            rust.ident('level'),
            rust.string(`${node.relation.schema}.${node.relation.name}`),
            node.undecided
              ? rust.call(
                  rust.ident('Some'),
                  rust.macro(
                    'vec',
                    ...node.undecided.checks.map((check) => rust.string(check.plan.name)),
                  ),
                )
              : rust.ident('None'),
            rust.macro('vec', ...below, otherwise),
          ),
        },
      ],
    }
  }
  const routedEvaluations = routing
    ? rust.call(checksModule('routed_evaluations'), rust.method(rust.ident('self'), 'route'))
    : evaluations
  const name = `${owner.row}CheckInput`
  const names = [
    ...new Set([...owner.domains.map((item) => item.column), ...inputs.map((input) => input.name)]),
  ]
  const columns = table.columns
    .filter((column) => names.includes(column.name))
    .map((column) => ({
      field: owner.fields.get(column.name)!,
      type: subject.input(column.name)?.type,
    }))
  // A domain column's own CHECKs come first, as the server checks a value as it reads it, and a
  // violation of one names the column's domain.
  const domainEvaluation = (item: (typeof owner.domains)[number]): RustExpression =>
    rust.call(
      path(...(item.type as { path: string[] }).path, 'check_value'),
      rust.method(rust.field(rust.ident('self'), owner.fields.get(item.column)!.field), 'as_ref'),
    )
  // The table's own checks, apart from its domain columns' where it has both.
  const rowChecks = checks.length > 0 || routing !== undefined
  const apart = owner.domains.length > 0 && rowChecks
  const rowEvaluations = apart ? rust.method(rust.ident('self'), 'evaluate_row') : routedEvaluations
  return [
    {
      kind: 'struct',
      name,
      visibility: 'pub',
      attributes: [rust.derive('Debug', 'Clone', 'PartialEq', 'Default')],
      doc: `The columns of ${table.schema}.${table.name} its CHECKs read, each omitted until given.`,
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
        {
          ...evaluate,
          name: 'evaluate',
          doc: `Evaluates the CHECKs of ${table.schema}.${table.name}, and those of its columns' domains, on the columns given.`,
          body: [
            rust.return(
              owner.domains.length
                ? rust.method(
                    rust.method(
                      rust.method(
                        rust.macro(
                          'vec',
                          ...owner.domains.map(domainEvaluation),
                          ...(rowChecks ? [rowEvaluations] : []),
                        ),
                        'into_iter',
                      ),
                      'flatten',
                    ),
                    'collect',
                  )
                : routedEvaluations,
            ),
          ],
        },
        ...(apart
          ? [
              {
                kind: 'fn' as const,
                name: 'evaluate_row',
                receiver: '&self' as const,
                parameters: [],
                result: rust.vec(evaluationType),
                body: [rust.return(routedEvaluations)],
              },
            ]
          : []),
        ...(routing
          ? [
              {
                kind: 'fn' as const,
                name: 'route',
                receiver: '&self' as const,
                parameters: [],
                result: routedType,
                body: [rust.return(route(routing))],
              },
              ...routeMethods,
            ]
          : []),
        validate(
          'validate',
          'The first CHECK of the table the columns fail, as the server would report it.',
          [
            // A column's domain checks come first, as the server reads the column's value; one
            // undecided here leaves every later check to the server, which may fail there first.
            ...owner.domains.map((item) =>
              rust.if(
                {
                  kind: 'unary',
                  operator: '!',
                  operand: rust.try(
                    rust.call(
                      valueExpression('domain_checks_decided'),
                      rust.string(item.domain),
                      domainEvaluation(item),
                    ),
                  ),
                },
                [
                  rust.expression({
                    kind: 'return',
                    value: rust.call(rust.ident('Ok'), { kind: 'tuple', items: [] }),
                  }),
                ],
              ),
            ),
            rust.return(
              routing
                ? rust.call(
                    checksModule('validate_routed'),
                    rust.method(rust.ident('self'), 'route'),
                  )
                : !checks.length
                  ? rust.call(rust.ident('Ok'), { kind: 'tuple', items: [] })
                  : rust.call(
                      valueExpression('validate_checks'),
                      rust.string(table.name),
                      apart ? rowEvaluations : rust.method(rust.ident('self'), 'evaluate'),
                    ),
            ),
          ],
        ),
      ],
    },
    {
      kind: 'impl',
      trait: rust.generic('From', rust.ref(rust.path(owner.row))),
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
                const value = rust.method(
                  rust.field(rust.ident('row'), column.field.field),
                  'clone',
                )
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
