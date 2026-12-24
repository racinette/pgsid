import type { CatalogSnapshot, DomainInfo } from '../../catalog/types.js'
import {
  compositeFieldType,
  compositePhysicalType,
  compositeProfile,
} from '../../sql-semantics/composite-profiles.js'
import {
  arrayLikeElementType,
  domainElementDefinition,
  isArrayLikeType,
  isCatalogVectorType,
} from '../../sql-semantics/expressions.js'
import {
  multirangeTypeProfile,
  rangeContainerKind,
  firstSettingRangeComparison,
  rangeProfileSupport,
  rangeTypeProfile,
} from '../../sql-semantics/range-profiles.js'
import {
  arrayElementFamily,
  arrayElementIdentity,
  rangeBoundProfiles,
  type RangeBoundProfilePlan,
} from '../shared/check-array-types.js'
import { compositeNodes } from '../shared/check-composite-types.js'
import { domainMessageName } from '../shared/check-inputs.js'
import { rangeComparisonSettings } from '../shared/check-settings.js'
import { checkRustValueTypeOrNull } from '../shared/check-rust-value-types.js'
import { checkTypeModifierCoercion, domainChainTypeMod } from '../shared/check-type-modifiers.js'
import {
  rust,
  type RustExpression,
  type RustItem,
  type RustStatement,
  type RustType,
} from './ast.js'
import { documentTypes, latin1TextExpression } from './checks.js'
import { rustFieldName } from './names.js'
import {
  rustMessageName,
  rustSettingRead,
  rustSettings,
  rustSettingsParameter,
  type RustSettingReads,
} from './setting-parameter.js'
import {
  resolveRustType,
  rustCompositeType,
  UnsupportedRustTypeError,
  rustDeclaredType,
  rustRuntime,
  rustValues,
  type RustTypeContext,
} from './type-mapping.js'

// Converters from public Rust values to the evaluator's values for the types containers hold,
// generated once per type into the project's checks module: an element, field or bound through
// its family's conversion, an array, range, multirange or composite through the evaluator's own
// constructors, so PostgreSQL's input rules apply as they do to a parameter. A type the
// conversion cannot read has no converter, and a value holding one is not read.

export interface RustCheckContainerOptions {
  catalog: CatalogSnapshot
  // Which converters read a setting, recorded as each is generated.
  reads: RustSettingReads
  // A domain that is an enum of literals, which gives its value rather than holding it.
  literalDomain: (domain: DomainInfo) => boolean
  // A domain's generated checks in their group's order, each by the domain it is declared on and
  // whether the server may fail while it plans it, which those that may lead the order by.
  domainChecks: (
    domain: DomainInfo,
  ) => readonly { owner: string; plannedFirst: boolean; dynamicPlan?: boolean }[] | undefined
  /**
   * A scalar's evaluator value from the public value `base`, as the server reads it, or null
   * where the family is not read. `values` is the runtime crate's path.
   */
  scalar: (
    type: string,
    rustType: string,
    base: RustExpression,
    values: readonly string[],
  ) => RustExpression | null
}

// The checks module sits in the project's own module, beneath the generated root.
const context: RustTypeContext = { depth: 2 }
const values = rustRuntime
const call = (name: string, ...args: RustExpression[]) => rust.call(rust.ident(name), ...args)
const text = (value: string) => rust.method(rust.string(value), 'to_owned')
const prefix = (rustType: string) =>
  rustType
    .slice(0, -'Value'.length)
    .replace(/([a-z0-9])([A-Z])/gu, '$1_$2')
    .toLowerCase()

export function createRustCheckContainers(options: RustCheckContainerOptions) {
  const { catalog } = options
  const items: RustItem[] = []
  const names = new Map<string, string | null>()
  const typeContext: RustTypeContext = context
  // A converter generated once per key; null where the type is not read.
  const define = (key: string, build: (name: string) => RustItem | null): string | null => {
    if (names.has(key)) return names.get(key)!
    const name = `part_${names.size}`
    names.set(key, name)
    const item = build(name)
    if (!item) {
      names.set(key, null)
      return null
    }
    if (item.kind === 'fn') {
      options.reads.record(name, item.body)
      item.parameters = [rustSettingsParameter(item.body), ...item.parameters]
    }
    items.push(item)
    return name
  }
  const domainOf = (definition: { schema: string; name: string }) =>
    catalog.domains.find(
      (item) => item.schema === definition.schema && item.name === definition.name,
    )
  const qualified = (identity: string): [string, string] => {
    const parts = identity
      .match(/(?:"(?:[^"]|"")*"|[^."])+/gu)!
      .map((part) => (part.startsWith('"') ? part.slice(1, -1).replaceAll('""', '"') : part))
    return [parts[0]!, parts.slice(1).join('.')]
  }
  /** The public Rust type a value of the spelled type has, set. */
  const publicType = (type: string): RustType | null => {
    if (type.startsWith('array:')) {
      const element = publicType(arrayLikeElementType(type)!)
      return element && rust.vec(rust.option(element))
    }
    const domain = domainElementDefinition(type)
    if (domain) return rustDeclaredType(domain.schema, domain.name, typeContext)
    if (type.startsWith('enum:')) {
      const [schema, name] = JSON.parse(type.slice('enum:'.length)) as [string, string]
      return rustDeclaredType(schema, name, typeContext)
    }
    const composite = compositeProfile(type)
    if (composite) return rustCompositeType(...qualified(composite.identity), catalog, typeContext)
    // A range or multirange a schema declares is spelled by its definition; its type is named.
    const range = isArrayLikeType(type) ? null : rangeTypeProfile(type)
    const multirange = isArrayLikeType(type) ? null : multirangeTypeProfile(type)
    const named = range?.captured
      ? range.identity
      : multirange?.captured
        ? multirange.multirange
        : type
    try {
      return resolveRustType(named, catalog, typeContext)
    } catch (error) {
      if (error instanceof UnsupportedRustTypeError) return null
      throw error
    }
  }
  // The domain a range's subtype is, as the range's definition names it.
  const subtypeDomain = (profile: NonNullable<ReturnType<typeof rangeTypeProfile>>) => {
    const domain = catalog.domains.find((item) =>
      [item.quotedName, `${item.schema}.${item.name}`].includes(profile.subtype),
    )
    return domain
      ? `domain:${JSON.stringify([domain.schema, domain.name, profile.elementType])}`
      : null
  }
  // An array's public type for its declared dimension counts.
  const arrayType = (type: string, counts: readonly number[]): RustType | null => {
    const elementType = publicType(arrayLikeElementType(type)!)
    if (!elementType) return null
    const option = rust.option(elementType)
    const sorted = [...new Set(counts)].sort((left, right) => left - right)
    return sorted.length > 1
      ? rustValues(context, `Array${sorted.join('Or')}`, option)
      : sorted[0] === 1
        ? rust.vec(option)
        : rustValues(context, `D${sorted[0]}`, option)
  }
  const typeModified = (
    type: string,
    typeMod: number,
    value: RustExpression,
  ): RustExpression | null => {
    if (typeMod < 0) return value
    const coercion = checkTypeModifierCoercion(type)
    if (coercion.kind === 'relabel') return value
    return coercion.kind === 'function'
      ? call(
          coercion.callable,
          value,
          call('make_int4_value', rust.number(typeMod)),
          ...(coercion.explicit ? [call('make_bool_value', rust.bool(false))] : []),
        )
      : null
  }
  /**
   * The evaluator's value of a set value of the spelled type, which `base` refers to, or null
   * where it is not read. A container goes through its converter, which gives the value or how a
   * part failed it.
   */
  const value = (
    type: string,
    typeMod: number,
    base: RustExpression,
    counts: readonly number[] = [1],
  ): RustExpression | null => {
    const reference = rust.ref_(base)
    const container = (name: string | null) => (name ? call(name, rustSettings(), reference) : null)
    if (compositeProfile(type)) return typeMod >= 0 ? null : container(composite(type))
    if (multirangeTypeProfile(type) && !isArrayLikeType(type))
      return typeMod >= 0 ? null : container(multirange(type))
    if (rangeTypeProfile(type) && !isArrayLikeType(type))
      return typeMod >= 0 ? null : container(range(type))
    // The server reads an array parameter of a modified type as an assignment, each element through
    // the modifier's implicit coercion, which refuses what an explicit cast would cut.
    if (arrayLikeElementType(type) && !isCatalogVectorType(type))
      return container(array(type, counts, typeMod))
    const rustType = checkRustValueTypeOrNull(type)
    if (rustType === null) return null
    const scalar = options.scalar(type, rustType, base, values)
    return scalar && typeModified(type, typeMod, scalar)
  }
  /** The family of the evaluator's value a spelled type has, as an element names it. */
  const family = (type: string): string | null => {
    if (compositeProfile(type)) return 'composite'
    if (multirangeTypeProfile(type) && !isArrayLikeType(type)) return 'multirange'
    if (rangeTypeProfile(type) && !isArrayLikeType(type)) return 'range'
    if (arrayLikeElementType(type) && !isCatalogVectorType(type)) return 'array'
    const valueType = checkRustValueTypeOrNull(type)
    return valueType && prefix(valueType)
  }
  // A converter given to what calls it with the part alone.
  const converter = (name: string): RustExpression => ({
    kind: 'closure',
    parameters: [{ pattern: rust.binding('value') }],
    body: call(name, rustSettings(), rust.ident('value')),
  })
  // A converter's result: the value, or how reading it failed.
  const result = (type: RustType): RustType => rust.result(type, rust.path('Fault'))
  // A part from its family's value; a container's converter gives how its own parts failed it.
  const partOf = (
    valueFamily: string,
    converted: RustExpression,
    type: string,
    base: RustExpression,
  ): RustExpression => {
    // A catalog vector is an array to the evaluator, and is read whole.
    const container =
      ['composite', 'multirange', 'range', 'array'].includes(valueFamily) &&
      !isCatalogVectorType(type)
    const wrapped = container
      ? rust.method(converted, 'map', rust.ident(`array_element_from_${valueFamily}`))
      : rust.call(rust.stdValue('Ok'), call(`array_element_from_${valueFamily}`, converted))
    const rustType = checkRustValueTypeOrNull(type)
    const documented =
      rustType && documentTypes.has(rustType)
        ? call('document_part', rustSettings(), wrapped, rust.borrow(base))
        : wrapped
    const text = rustType && latin1TextExpression(type, rustType, base)
    if (text)
      return call('latin1_part', rustSettings(), documented, {
        kind: 'closure',
        parameters: [],
        body: call('latin1_fault', text),
      })
    return wrapped
  }
  /**
   * A converter of a part that may be NULL: `fn(Option<&T>) -> Result<ArrayElement, Fault>`. A
   * part of a domain type is read through the domain's input: the base type's, then the domain's
   * NOT NULL and CHECK constraints, base domains first.
   */
  const element = (type: string, typeMod = -1): string | null =>
    define(`element\0${typeMod}\0${type}`, (name) => {
      const parameter = publicType(type)
      if (!parameter) return null
      const definition = domainElementDefinition(type)
      let body: RustExpression
      if (definition) {
        const domain = domainOf(definition)
        if (!domain || typeMod >= 0) return null
        const chain: DomainInfo[] = []
        for (
          let layer: DomainInfo | undefined = domain;
          layer && !chain.includes(layer);
          layer = catalog.domains.find((item) => item.oid === layer!.baseTypeOid)
        )
          chain.push(layer)
        // The base type's input reads the value under the modifier the chain applies.
        const baseTypeMod = domainChainTypeMod(chain)
        if (baseTypeMod === null) return null
        const checks = options.domainChecks(domain) ?? []
        const layers = checks.map(({ owner }) =>
          chain.findIndex((layer) => `${layer.schema}.${layer.name}` === owner),
        )
        if (
          layers.includes(-1) ||
          layers.length !== chain.reduce((count, layer) => count + layer.checks.length, 0)
        )
          return null
        const hasDynamicPlan = checks.some((check) => check.dynamicPlan)
        const unplanned = checks.findIndex((check) => !check.plannedFirst)
        const planned = hasDynamicPlan ? null : unplanned < 0 ? checks.length : unplanned
        // The domain's own value reaches its base type through each domain's newtype, down to
        // the base type or to a domain that is the literal it gives.
        let inner: RustExpression = rust.ident('value')
        for (const layer of chain) {
          if (options.literalDomain(layer)) {
            inner = rust.method(inner, 'value')
            break
          }
          inner = rust.field(inner, '0')
        }
        const baseType = definition.base
        const baseFamily = family(baseType)
        const converted = baseFamily && value(baseType, baseTypeMod, inner)
        if (!converted) return null
        const base = call('cell', rust.ident('value'), {
          kind: 'closure',
          parameters: [{ pattern: rust.binding('value') }],
          body: partOf(baseFamily, converted, baseType, inner),
        })
        body = call(
          'domain_cell',
          base,
          rustMessageName(domainMessageName(domain), domainMessageName(domain, true)),
          rust.string(`${domain.schema}.${domain.name}`),
          rust.method(rust.ident('value'), 'is_none'),
          rust.bool(chain.some((layer) => layer.notNull)),
          checks.length
            ? rust.call(
                rust.expressionPath(...(parameter as { path: string[] }).path, 'decide_checks'),
                rustSettings(),
                rust.call(
                  rust.expressionPath(...values, 'CheckValue', 'from'),
                  rust.ident('value'),
                ),
              )
            : rust.call(rust.stdValue('Vec', 'new')),
          planned === null ? rust.expressionPath('usize', 'MAX') : rust.number(planned),
        )
      } else {
        const valueFamily = family(type)
        const converted = valueFamily && value(type, typeMod, rust.ident('value'))
        if (!converted) return null
        body = call('cell', rust.ident('value'), {
          kind: 'closure',
          parameters: [{ pattern: rust.binding('value') }],
          body: partOf(valueFamily, converted, type, rust.ident('value')),
        })
      }
      return {
        kind: 'fn',
        name,
        parameters: [{ pattern: rust.binding('value'), type: rust.option(rust.ref(parameter)) }],
        result: result(rust.path('ArrayElement')),
        body: [rust.return(body)],
      }
    })
  /**
   * A converter of an array with the dimension counts its column declares: nested vectors of one
   * count, or the enum of several.
   */
  // An array's value from nested vectors `nested` refers to, its elements read through `convert`.
  const arrayRead = (item: string, convert: string, nested: RustExpression): RustExpression => {
    const array = call(
      'array',
      nested,
      rust.string(arrayElementIdentity(item)),
      rust.number(arrayElementFamily(item)!),
      converter(convert),
    )
    if (!compositeProfile(item)) return array
    const plan = compositePlan(item)
    return plan
      ? rust.method(array, 'map', {
          kind: 'closure',
          parameters: [{ pattern: rust.binding('array') }],
          body: call(
            'array_from_coerced_composite_plan',
            rust.ident('array'),
            rust.string(arrayElementIdentity(item)),
            plan,
          ),
        })
      : array
  }
  const array = (type: string, counts: readonly number[], typeMod = -1): string | null =>
    define(`array\0${typeMod}\0${counts.join(',')}\0${type}`, (name) => {
      const item = arrayLikeElementType(type)!
      const elementType = publicType(item)
      const convert = element(item, typeMod)
      if (!elementType || !convert) return null
      const read = (nested: RustExpression): RustExpression => arrayRead(item, convert, nested)
      if (compositeProfile(item) && !compositePlan(item)) return null
      const sorted = [...counts].sort((left, right) => left - right)
      const parameter = arrayType(type, counts)!
      const body: RustExpression =
        sorted.length > 1
          ? {
              kind: 'match',
              value: rust.ident('value'),
              arms: sorted.map((count) => ({
                pattern: {
                  kind: 'tuple-struct',
                  path: [
                    ...(rustValues(context, `Array${sorted.join('Or')}`) as { path: string[] })
                      .path,
                    `D${count}`,
                  ],
                  items: [rust.binding('value')],
                },
                body: read(rust.ident('value')),
              })),
            }
          : read(
              sorted[0] === 1
                ? rust.ident('value')
                : rust.ref_(rust.field(rust.ident('value'), '0')),
            )
      return {
        kind: 'fn',
        name,
        parameters: [{ pattern: rust.binding('value'), type: rust.ref(parameter) }],
        result: result(rust.path('ArrayValue')),
        body: [rust.return(body)],
      }
    })
  const evaluator = (name: string): RustExpression => rust.ident(name)
  const struct = (name: string): string[] => [name]
  const comparison = (code: number) =>
    rangeComparisonCode(
      code,
      evaluator,
      rangeComparisonSettings.map((name) => rustSettingRead(name)),
    )
  const compositePlan = (type: string): RustExpression | null => {
    const nodes = compositeNodes(type)
    if (!nodes) return null
    return rust.call(rust.expressionPath('CompositeTypePlan', 'Value'), {
      kind: 'struct',
      path: ['CompositeTypeContext'],
      fields: [
        {
          name: 'nodes',
          value: rust.macro(
            'vec',
            ...nodes.map((node): RustExpression => ({
              kind: 'struct',
              path: ['CompositeTypeNode'],
              fields: [
                { name: 'type_name', value: text(node.typeName) },
                { name: 'kind', value: rust.number(node.kind) },
                { name: 'element_type', value: text(node.elementType) },
                { name: 'child', value: rust.number(node.child) },
                {
                  name: 'fields',
                  value: rust.macro('vec', ...node.fields.map((field) => rust.number(field))),
                },
                {
                  name: 'bound_profile',
                  value: rangeBoundContext(node.boundProfile, comparison, struct),
                },
              ],
            })),
          ),
        },
      ],
    })
  }
  const range = (type: string): string | null =>
    define(`range\0${type}`, (name) => {
      const profile = rangeTypeProfile(type)!
      const domain = subtypeDomain(profile)
      const bound = element(domain ?? profile.elementType)
      const subtype = publicType(domain ?? profile.elementType)
      const calls = rangeConstruction(profile, comparison, evaluator, struct)
      if (!bound || !subtype || !calls) return null
      const empty = calls.empty
      const construct = calls.construct(
        rust.ident('lower'),
        rust.ident('upper'),
        rust.ident('flags'),
      )
      return {
        kind: 'fn',
        name,
        parameters: [
          { pattern: rust.binding('value'), type: rust.ref(rustValues(context, 'Range', subtype)) },
        ],
        result: result(rust.path('RangeValue')),
        body: [
          rust.return(
            call(
              'range',
              rust.ident('value'),
              converter(bound),
              { kind: 'closure', parameters: [], body: empty },
              {
                kind: 'closure',
                parameters: [
                  { pattern: rust.binding('lower') },
                  { pattern: rust.binding('upper') },
                  { pattern: rust.binding('flags') },
                ],
                body: construct,
              },
            ),
          ),
        ],
      }
    })
  const multirange = (type: string): string | null =>
    define(`multirange\0${type}`, (name) => {
      const profile = multirangeTypeProfile(type)!
      const span = range(profile.rangeType)
      const rangeProfile = rangeTypeProfile(profile.rangeType)
      const subtype =
        rangeProfile && publicType(subtypeDomain(rangeProfile) ?? rangeProfile.elementType)
      if (!span || !subtype) return null
      return {
        kind: 'fn',
        name,
        parameters: [
          {
            pattern: rust.binding('value'),
            type: rust.ref(rustValues(context, 'Multirange', subtype)),
          },
        ],
        result: result(rust.path('MultirangeValue')),
        body: [
          rust.return(
            call(
              'multirange',
              rust.ident('value'),
              rust.string(profile.identity),
              converter(span),
              {
                kind: 'closure',
                parameters: [{ pattern: rust.binding('members') }],
                body: call(
                  'multirange_construct_array_with_support',
                  rust.ident('members'),
                  rust.string(profile.multirange),
                  rust.string(profile.identity),
                  rust.string(profile.subtype),
                  rust.number(arrayElementFamily(profile.elementType)!),
                  rangeSupport(profile, comparison, evaluator),
                ),
              },
            ),
          ),
        ],
      }
    })
  const composite = (type: string): string | null =>
    define(`composite\0${type}`, (name) => {
      const profile = compositeProfile(type)
      const definition = profile && compositePhysicalType(profile, profile.identity)
      const root = compositeNodes(type)?.[0]
      const plan = compositePlan(type)
      const parameter = publicType(type)
      if (!profile || !definition || !root || !plan || !parameter) return null
      const fields = [...definition.fields].sort((left, right) => left.position - right.position)
      const converters = fields.map((field) => {
        const fieldType = compositeFieldType(profile, field.type, true)
        return fieldType ? element(fieldType, field.typeMod) : null
      })
      if (converters.some((item) => !item)) return null
      const statements: RustStatement[] = [
        rust.let('parts', call('parts'), undefined, true),
        rust.let(
          'composite',
          call('make_composite_fields', rust.string(root.typeName)),
          undefined,
          true,
        ),
        ...fields.map((field, index): RustStatement =>
          rust.expression({
            kind: 'binary',
            operator: '=',
            left: rust.ident('composite'),
            right: call(
              'append_composite_field',
              rust.ident('composite'),
              call(
                'part',
                { kind: 'unary', operator: '&mut ', operand: rust.ident('parts') },
                call(
                  converters[index]!,
                  rustSettings(),
                  rust.method(rust.field(rust.ident('value'), rustFieldName(field.name)), 'as_ref'),
                ),
              ),
            ),
          }),
        ),
        rust.return(
          call('parts_read', rust.ref_(rust.ident('parts')), {
            kind: 'closure',
            parameters: [],
            body: call('composite_from_coerced_plan', rust.ident('composite'), plan),
          }),
        ),
      ]
      return {
        kind: 'fn',
        name,
        parameters: [{ pattern: rust.binding('value'), type: rust.ref(parameter) }],
        result: result(rust.path('CompositeValue')),
        body: statements,
      }
    })
  /**
   * A converter of a set input of the spelled type, a container, through the input's type
   * modifier: `fn(&T) -> Result<V, Fault>`. `parameter` is the input's public type.
   */
  const input = (
    type: string,
    typeMod: number,
    counts: readonly number[],
    rustType: string,
  ): string | null =>
    define(`input\0${typeMod}\0${counts.join(',')}\0${type}`, (name) => {
      const converted = value(type, typeMod, rust.ident('value'), counts)
      const parameter = arrayLikeElementType(type) ? arrayType(type, counts) : publicType(type)
      return converted && parameter
        ? {
            kind: 'fn',
            name,
            visibility: 'pub',
            parameters: [{ pattern: rust.binding('value'), type: rust.ref(parameter) }],
            result: result(rust.path(rustType)),
            body: [rust.return(converted)],
          }
        : null
    })
  /**
   * A converter of an array of the spelled type, with no type modifier, from nested vectors of
   * any depth: `fn<N: Nested<Option<T>>>(&N) -> Result<ArrayValue, Fault>`.
   */
  const nested = (type: string): string | null =>
    define(`nested\0${type}`, (name) => {
      const item = arrayLikeElementType(type)
      const elementType = item && publicType(item)
      const convert = item && element(item)
      if (!item || !elementType || !convert) return null
      if (compositeProfile(item) && !compositePlan(item)) return null
      return {
        kind: 'fn',
        name,
        visibility: 'pub',
        generics: [
          {
            name: 'N',
            bounds: [rust.generic([...values, 'dims', 'Nested'], rust.option(elementType))],
          },
        ],
        parameters: [{ pattern: rust.binding('value'), type: rust.ref(rust.path('N')) }],
        result: result(rust.path('ArrayValue')),
        body: [rust.return(arrayRead(item, convert, rust.ident('value')))],
      }
    })
  return { input, nested, items }
}

export type RustCheckContainers = ReturnType<typeof createRustCheckContainers>

type RangeProfile = NonNullable<ReturnType<typeof rangeTypeProfile>>

/** The evaluator's profile of a range's bounds, from the profile's nodes. */
function rangeBoundContext(
  nodes: readonly RangeBoundProfilePlan[],
  comparison: (code: number) => RustExpression,
  struct: (name: string) => string[],
): RustExpression {
  const text = (value: string) => rust.method(rust.string(value), 'to_owned')
  const boundProfile = (node: RangeBoundProfilePlan): RustExpression => ({
    kind: 'struct',
    path: struct('RangeBoundProfile'),
    fields: [
      { name: 'type_name', value: text(node.typeName) },
      { name: 'kind', value: rust.number(node.kind) },
      { name: 'comparison', value: comparison(node.comparison) },
      { name: 'canonical', value: rust.number(node.canonical) },
      { name: 'missing_comparison', value: rust.bool(node.missingComparison) },
      { name: 'element_type', value: text(node.elementType) },
      { name: 'child', value: rust.number(node.child) },
      { name: 'enum_labels', value: text(node.enumLabels) },
      { name: 'enum_count', value: rust.number(node.enumCount) },
      {
        name: 'fields',
        value: rust.macro(
          'vec',
          ...(node.fields ?? []).map((field): RustExpression => ({
            kind: 'struct',
            path: struct('RangeBoundField'),
            fields: [
              { name: 'type_name', value: text(field.typeName) },
              { name: 'child', value: rust.number(field.child) },
              { name: 'comparison_available', value: rust.bool(field.comparisonAvailable) },
            ],
          })),
        ),
      },
    ],
  })
  return {
    kind: 'struct',
    path: struct('RangeBoundContext'),
    fields: [{ name: 'nodes', value: rust.macro('vec', ...nodes.map(boundProfile)) }],
  }
}

/**
 * A range comparison from the code the catalog gives it, resolved by the settings it turns on:
 * the operands of rangeComparisonSettings, in that order.
 */
export const rangeComparisonCode = (
  code: number,
  evaluator: (name: string) => RustExpression,
  settings: readonly RustExpression[],
): RustExpression =>
  code < firstSettingRangeComparison
    ? rust.number(code)
    : rust.call(evaluator('setting_range_comparison'), rust.number(code), ...settings)

/** The evaluator's support value for a range's comparison and canonical functions. */
export function rangeSupport(
  profile: RangeProfile,
  comparison: (code: number) => RustExpression,
  evaluator: (name: string) => RustExpression,
): RustExpression {
  const values_ = rangeProfileSupport(profile)
  return rust.call(
    evaluator('make_range_support'),
    comparison(values_.comparison),
    rust.number(values_.canonical),
  )
}

/**
 * The evaluator's calls making a range of the profile's type: the empty range, and the range of
 * two bounds and the constructor's flags text, as make_range makes it. `evaluator` names an
 * evaluator function and `struct` an evaluator type's path; null where the bounds' profile is not
 * known.
 */
export function rangeConstruction(
  profile: RangeProfile,
  comparison: (code: number) => RustExpression,
  evaluator: (name: string) => RustExpression,
  struct: (name: string) => string[],
): {
  empty: RustExpression
  construct: (lower: RustExpression, upper: RustExpression, flags: RustExpression) => RustExpression
} | null {
  // Bounds that are records, arrays or ranges are compared through the subtype's profile.
  const nodes = rangeContainerKind(profile.elementType) === null ? [] : rangeBoundProfiles(profile)
  if (!nodes) return null
  const boundContext = rangeBoundContext(nodes, comparison, struct)
  const call = (name: string, ...args: RustExpression[]) => rust.call(evaluator(name), ...args)
  const support = rangeSupport(profile, comparison, evaluator)
  const labels = profile.subtypeEnum?.values
  const identity = [
    rust.string(profile.identity),
    rust.string(profile.subtype),
    rust.number(arrayElementFamily(profile.elementType)!),
  ]
  const labelArguments = [rust.string(labels?.join('\0') ?? ''), rust.number(labels?.length ?? -1)]
  const none = rust.expressionPath(...struct('ArrayElement'), 'Null')
  const emptyArguments = [
    ...identity,
    rust.bool(true),
    rust.bool(false),
    rust.bool(false),
    none,
    none,
    support,
  ]
  const empty = nodes.length
    ? call(
        'range_from_typed_bounds',
        ...emptyArguments,
        rust.string(''),
        rust.number(-1),
        boundContext,
      )
    : labels
      ? call('range_from_defined_bounds', ...emptyArguments, ...labelArguments)
      : call('range_from_profiled_bounds', ...emptyArguments)
  return {
    empty,
    construct: (lower, upper, flags) => {
      const bounds = [lower, upper, flags, support]
      return nodes.length
        ? call(
            'range_construct_typed',
            ...identity,
            ...bounds,
            rust.string(''),
            rust.number(-1),
            boundContext,
          )
        : labels
          ? call('range_construct_defined', ...identity, ...bounds, ...labelArguments)
          : call('range_construct_with_support', ...identity, ...bounds)
    },
  }
}
