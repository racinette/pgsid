import type { CompositeTypeDefinition, DomainInfo, EnumInfo } from '../../../catalog/types.js'
import {
  compositeFieldType,
  compositePhysicalType,
  compositeProfile,
} from '../../../sql-semantics/composite-profiles.js'
import {
  arrayLikeElementType,
  domainElementDefinition,
  isArrayLikeType,
  isCatalogVectorType,
} from '../../../sql-semantics/expressions.js'
import {
  multirangeTypeProfile,
  rangeContainerKind,
  rangeProfileSupport,
  type RangeComparison,
  rangeTypeProfile,
} from '../../../sql-semantics/range-profiles.js'
import {
  arrayElementFamily,
  arrayElementIdentity,
  rangeBoundProfiles,
} from '../../shared/check-array-types.js'
import { compositeNodes } from '../../shared/check-composite-types.js'
import {
  checkRustTextInput,
  checkRustValueTypeOrNull,
} from '../../shared/check-rust-value-types.js'
import { checkTypeModifierCoercion, domainChainTypeMod } from '../../shared/check-type-modifiers.js'
import { domainMessageName } from '../../shared/check-inputs.js'
import { goName } from '../names.js'
import { go, type GoDeclaration, type GoExpression, type GoStatement } from '../ast.js'
import { goMessageName, goSettingArgument, goSettings } from '../setting-parameter.js'
import { goCallable, goCheckFamily, goMalformableAdapter } from './check-public-inputs.js'

const runtime = (name: string) => go.selector(go.ident('checkruntime'), name)
const operations = (name: string) => go.selector(go.ident('pg_catalog'), name)
const literal = (value: boolean | number): GoExpression =>
  typeof value === 'boolean' ? go.ident(String(value)) : go.number(value)
const element = runtime('ArrayElement')
const cell = go.ident('cell')
const value = go.ident('value')
const anyParameter = [{ names: ['value'], type: go.any() }]
// A converter's results: the runtime value, the server's message and domain constraint for its
// error where that names more than the error does, and false where the public value is malformed.
const converterResults = (returnType: string) => [
  { type: runtime(returnType) },
  { type: go.ident('checkReadNote') },
  { type: go.ident('bool') },
]
const noMessage = go.composite(go.ident('checkReadNote'))
const noteOf = (message: GoExpression): GoExpression =>
  go.composite(go.ident('checkReadNote'), [go.keyValue('message', message)])

// The fixed converters each family's public value goes through, by its family.
const typedConverters: Readonly<Record<string, { name: string; type?: string; noted?: boolean }>> =
  {
    DateValue: { name: 'checkPublicDate', type: 'Date' },
    TimestampValue: { name: 'checkPublicTimestamp', type: 'Timestamp' },
    TimestamptzValue: { name: 'checkPublicTimestamptz', type: 'Timestamptz' },
    IntervalValue: { name: 'checkPublicInterval', type: 'Interval' },
    TimeValue: { name: 'checkPublicTime', type: 'Time' },
    TimetzValue: { name: 'checkPublicTimetz', type: 'Timetz' },
    PointValue: { name: 'checkPublicPoint', type: 'Point' },
    LineValue: { name: 'checkPublicLine', type: 'Line' },
    LsegValue: { name: 'checkPublicLseg', type: 'Lseg' },
    BoxValue: { name: 'checkPublicBox', type: 'Box' },
    PathValue: { name: 'checkPublicPath', type: 'Path' },
    PolygonValue: { name: 'checkPublicPolygon', type: 'Polygon' },
    CircleValue: { name: 'checkPublicCircle', type: 'Circle' },
    // Read as text the server converts, with its message for a refusal.
    TsvectorValue: { name: 'checkPublicTsvector', type: 'Tsvector', noted: true },
    TsqueryValue: { name: 'checkPublicTsquery', type: 'Tsquery', noted: true },
    JsonValue: { name: 'checkPublicJson', type: 'AnyJSON', noted: true },
    JsonbValue: { name: 'checkPublicJsonb', type: 'AnyJSONB', noted: true },
    XmlValue: { name: 'checkPublicXml', type: 'XML', noted: true },
    NumericValue: { name: 'checkPublicNumeric', type: 'Numeric' },
    UuidValue: { name: 'checkPublicUuid', type: 'UUID' },
    'pg_catalog.inet': { name: 'checkPublicInet', type: 'Inet' },
    'pg_catalog.cidr': { name: 'checkPublicCidr', type: 'Cidr' },
    MacaddrValue: { name: 'checkPublicMacaddr', type: 'Macaddr' },
    MoneyValue: { name: 'checkPublicMoney', type: 'Money' },
    Macaddr8Value: { name: 'checkPublicMacaddr8', type: 'Macaddr8' },
    'pg_catalog."bit"': { name: 'checkPublicBit', type: 'Bit' },
    'pg_catalog.varbit': { name: 'checkPublicVarbit', type: 'Varbit' },
    PgLsnValue: { name: 'checkPublicLSN', type: 'LSN' },
    TidValue: { name: 'checkPublicTID', type: 'TID' },
    InternalCharValue: { name: 'checkPublicChar', type: 'Char' },
    JsonpathValue: { name: 'checkPublicJSONPath', type: 'JSONPath', noted: true },
    AclitemValue: { name: 'checkPublicACLItem', type: 'ACLItem', noted: true },
    'pg_catalog.pg_snapshot': { name: 'checkPublicPgSnapshot', type: 'PgSnapshot' },
    'pg_catalog.txid_snapshot': { name: 'checkPublicTxidSnapshot', type: 'TxidSnapshot' },
    'pg_catalog.refcursor': { name: 'checkPublicRefcursor', type: 'Refcursor', noted: true },
    'pg_catalog.int2vector': { name: 'checkPublicInt2vector', type: 'Int2vector' },
    'pg_catalog.oidvector': { name: 'checkPublicOIDVector', type: 'OIDVector' },
    'pg_catalog.regproc': { name: 'checkPublicOIDAlias', type: 'Regproc', noted: true },
    'pg_catalog.regprocedure': { name: 'checkPublicOIDAlias', type: 'Regprocedure', noted: true },
    'pg_catalog.regoper': { name: 'checkPublicOIDAlias', type: 'Regoper', noted: true },
    'pg_catalog.regoperator': { name: 'checkPublicOIDAlias', type: 'Regoperator', noted: true },
    'pg_catalog.regclass': { name: 'checkPublicOIDAlias', type: 'Regclass', noted: true },
    'pg_catalog.regtype': { name: 'checkPublicOIDAlias', type: 'Regtype', noted: true },
    'pg_catalog.regconfig': { name: 'checkPublicOIDAlias', type: 'Regconfig', noted: true },
    'pg_catalog.regdictionary': { name: 'checkPublicOIDAlias', type: 'Regdictionary', noted: true },
    'pg_catalog.regnamespace': { name: 'checkPublicOIDAlias', type: 'Regnamespace', noted: true },
    'pg_catalog.regrole': { name: 'checkPublicOIDAlias', type: 'Regrole', noted: true },
    'pg_catalog.regcollation': { name: 'checkPublicOIDAlias', type: 'Regcollation', noted: true },
  }
// Families whose input adapter reads any public value of the family's Go types.
const adaptedFamilies: Readonly<Record<string, string>> = {
  Int2Value: 'checkRustInt2',
  Int4Value: 'checkRustInt4',
  Int8Value: 'checkRustInt8',
  BoolValue: 'checkRustBool',
  Float4Value: 'checkRustFloat4',
  Float8Value: 'checkRustFloat8',
  ByteaValue: 'checkRustBytea',
}

export interface GoCheckPublicContainerOptions {
  // A range's comparison, from the code the catalog gives it.
  comparisonCode: (comparison: RangeComparison) => GoExpression
  domains: readonly DomainInfo[]
  enums: readonly EnumInfo[]
  boundContext: (type: string) => GoExpression
  compositeContext: (type: string) => GoExpression
  // A domain's generated checks, in their group's order, with the domain each is declared on, and
  // how many lead the order by failing while the server plans them.
  domainGroup: (
    domain: DomainInfo,
  ) => { name: string; owners: readonly string[]; planned: number } | undefined
  // Whether a type's values come in a Go type a type mapping gives them, which its family's
  // converter is not written for.
  mapped: (type: string, valueType: string) => boolean
  // Whether a type mapping gives a type beneath the domain, whose range types are then over its base.
  mappedDomain: (domain: DomainInfo) => boolean
  // Whether a type mapping gives a composite type itself, whose values then tell no fields.
  mappedComposite: (type: { schema: string; name: string }) => boolean
  // Whether a value of a type is or holds one of a Go type a type mapping gives.
  holdsMapped: (type: { schema: string; name: string }) => boolean
}

/**
 * Converters from public Go values to the evaluator's values for the types containers hold,
 * generated once per type: a scalar through its family's converter, a range through the
 * evaluator's range constructor, so PostgreSQL's input rules apply as they do to a parameter. A
 * type the conversion does not build gets a converter that leaves a value the evaluator does not
 * read.
 */
export function createGoCheckPublicContainers(options: GoCheckPublicContainerOptions) {
  const declarations: GoDeclaration[] = []
  const names = new Map<string, string>()
  const helpers = new Set<string>()
  const adapters = new Set<string>()
  const packages = new Set<'operations'>()
  // The runtime callables the converters call.
  const callables = new Set<string>()
  const reachedDomains = new Set<DomainInfo>()
  // Domain checks are called with a domain's public input, whose field type is known only once
  // every group's inputs are; their callers are generated last.
  const domainCalls: { name: string; domain: DomainInfo; entry: string; input: string }[] = []
  // Whether a converter names a type of the value package.
  let values = false
  const undecided = (name: string): boolean => name.startsWith('checkPublicUnsupported')
  const undecidedFor = (returnType: string): string => {
    const name = `checkPublicUnsupported${returnType}`
    if (!names.has(name)) {
      names.set(name, name)
      declarations.push(
        go.function(name, anyParameter, converterResults(returnType), [
          go.return(
            go.composite(runtime(returnType), [
              go.keyValue('Kind', runtime(`${returnType}Unimplemented`)),
            ]),
            noMessage,
            go.ident('true'),
          ),
        ]),
      )
    }
    return name
  }
  // Statements that bind each part a converter reads which may be malformed, returning as soon as
  // one is: a value no server input reads makes the whole value malformed. A converter's part comes
  // with its message, as does the text a scalar is read from, which is the scalar's message.
  const partSteps = (returnType: string) => {
    const statements: GoStatement[] = []
    const malformed = go.if(go.not(go.ident('ok')), [
      go.return(go.composite(runtime(returnType)), noMessage, go.ident('false')),
    ])
    let count = 0
    const steps = {
      statements,
      message: undefined as GoExpression | undefined,
      checked(expression: GoExpression): GoExpression {
        const name = go.ident(`part${count++}`)
        statements.push(go.assign([name, go.ident('ok')], [expression]), malformed)
        return name
      },
      converted(expression: GoExpression): { value: GoExpression; message: GoExpression } {
        const value = go.ident(`part${count}`)
        const message = go.ident(`message${count++}`)
        statements.push(go.assign([value, message, go.ident('ok')], [expression]), malformed)
        return { value, message }
      },
      // Text the server validates, with its message for a refusal.
      text(expression: GoExpression): GoExpression {
        const value = go.ident(`part${count}`)
        const raw = go.ident(`message${count++}`)
        steps.message = noteOf(raw)
        statements.push(go.assign([value, raw], [expression]))
        return value
      },
    }
    return steps
  }
  // Each converter takes a public value as `any`, for the type its container declares, and
  // returns the runtime value, or false where the value is malformed.
  const define = (
    key: string,
    prefix: string,
    returnType: string,
    build: () => GoStatement[] | string,
  ): string => {
    const existing = names.get(key)
    if (existing) return existing
    const name = `${prefix}${names.size}`
    names.set(key, name)
    const body = build()
    if (typeof body === 'string') {
      names.set(key, body)
      return body
    }
    declarations.push(go.function(name, anyParameter, converterResults(returnType), body))
    return name
  }
  const support = (profile: NonNullable<ReturnType<typeof rangeTypeProfile>>) => {
    const values = rangeProfileSupport(profile)
    return go.call(runtime('MakeRangeSupport'), [
      options.comparisonCode(values.comparison),
      go.number(values.canonical),
    ])
  }
  // A field's type modifier applies as the server applies it reading the field: through the
  // type's length coercion.
  const typeModified = (type: string, typeMod: number, read: GoExpression): GoExpression | null => {
    if (typeMod < 0) return read
    const coercion = checkTypeModifierCoercion(type)
    if (coercion.kind === 'relabel') return read
    if (coercion.kind === 'unsupported') return null
    callables.add(coercion.callable)
    packages.add('operations')
    return go.call(operations(goCallable(coercion.callable)), [
      read,
      go.call(runtime('MakeInt4Value'), [go.number(typeMod)]),
      ...(coercion.explicit ? [go.call(runtime('MakeBoolValue'), [go.ident('false')])] : []),
    ])
  }
  const textInput = (
    type: string,
    text: () => GoExpression,
    steps: ReturnType<typeof partSteps>,
  ): GoExpression | null => {
    const input = checkRustTextInput(type)
    if (!input) return null
    callables.add(input.callable)
    helpers.add('checkPublicTextValue')
    if (input.module === 'operations') packages.add('operations')
    return go.call(
      input.module === 'runtime'
        ? runtime(goCallable(input.callable))
        : operations(goCallable(input.callable)),
      [
        steps.text(go.call(go.ident('checkPublicTextValue'), [text(), goSettings()])),
        ...input.args.map((argument) =>
          typeof argument === 'object' ? goSettingArgument(argument.setting) : literal(argument),
        ),
      ],
    )
  }
  // A non-NULL scalar part, read as the server reads that value sent on its own.
  const scalar = (
    type: string,
    typeMod: number,
    steps: ReturnType<typeof partSteps>,
  ): GoExpression | null => {
    const valueType = checkRustValueTypeOrNull(type)
    if (valueType === null) return null
    const wrap = (read: GoExpression | null) => {
      const modified = read && typeModified(type, typeMod, read)
      return (
        modified &&
        go.call(runtime(`ArrayElementFrom${valueType.slice(0, -'Value'.length)}`), [modified])
      )
    }
    const text = () => {
      helpers.add('checkPublicCell')
      return steps.checked(go.call(go.ident('checkPublicString'), [cell]))
    }
    // An identifier of pgsid's type for it; any other value is malformed.
    const identifier = (converter: string, name: string) => {
      if (options.mapped(type, valueType)) return null
      helpers.add('checkPublicCell')
      helpers.add(converter)
      values = true
      return go.call(go.ident(converter), [
        steps.checked(
          go.call(go.index(go.ident('checkPublicAs'), go.selector(go.ident('pgsid'), name)), [
            cell,
          ]),
        ),
      ])
    }
    const typed = typedConverters[goCheckFamily(valueType, type)]
    // How pgx sends a value of a mapped type inside a container depends on the codecs the
    // application registers.
    if (typed && options.mapped(type, valueType)) return null
    if (typed) {
      values = true
      helpers.add(typed.name)
      helpers.add('checkPublicCell')
      const held = steps.checked(
        go.call(go.index(go.ident('checkPublicAs'), go.selector(go.ident('pgsid'), typed.type!)), [
          cell,
        ]),
      )
      if (typed.noted) {
        helpers.add('checkPublicTextValue')
        const read = steps.converted(go.call(go.ident(typed.name), [held, goSettings()]))
        steps.message = read.message
        return wrap(read.value)
      }
      return wrap(go.call(go.ident(typed.name), [held]))
    }
    // A value sent as text goes through its type's input, as array input reads each element.
    const input = textInput(type, text, steps)
    if (input) return wrap(input)
    const known = go.call(go.index(go.ident('checkKnownValue'), go.any()), [cell])
    const adapter = adaptedFamilies[valueType]
    if (adapter) {
      adapters.add(adapter)
      const read = go.call(go.ident(adapter), [known])
      return wrap(goMalformableAdapter(read) ? steps.checked(read) : read)
    }
    switch (valueType) {
      case 'XidValue':
        return wrap(identifier('checkPublicXid', 'XID'))
      case 'CidValue':
        return wrap(identifier('checkPublicCid', 'CID'))
      case 'Xid8Value':
        return wrap(identifier('checkPublicXid8', 'XID8'))
      case 'OidValue':
        return wrap(identifier('checkPublicOid', 'OID'))
      case 'TextValue': {
        const textAdapter = type === 'pg_catalog.name' ? 'checkRustName' : 'checkRustText'
        adapters.add(textAdapter)
        const read = steps.converted(go.call(go.ident(textAdapter), [known, goSettings()]))
        steps.message = noteOf(read.message)
        return wrap(read.value)
      }
      case 'EnumValue': {
        const [schema, enumName] = JSON.parse(type.slice('enum:'.length)) as [string, string]
        const labels = options.enums.find(
          (item) => item.schema === schema && item.name === enumName,
        )?.values
        if (!labels) return null
        adapters.add('checkRustEnum')
        return wrap(
          go.call(go.ident('checkRustEnum'), [
            known,
            goSettingArgument('client_utf8'),
            go.composite(
              go.slice(go.ident('string')),
              labels.map((label) => go.string(label)),
            ),
          ]),
        )
      }
    }
    return null
  }
  const quoteIdent = (name: string): string =>
    /^[a-z_][a-z0-9_$]*$/u.test(name) ? name : `"${name.replaceAll('"', '""')}"`
  const domainNamed = (type: string): DomainInfo | undefined => {
    const definition = domainElementDefinition(type)
    return definition
      ? options.domains.find(
          (item) => item.schema === definition.schema && item.name === definition.name,
        )
      : options.domains.find((item) =>
          [
            `${item.schema}.${item.name}`,
            `${quoteIdent(item.schema)}.${quoteIdent(item.name)}`,
          ].includes(type),
        )
  }
  // A domain's chain, from it down, with its group of generated checks and how many it declares.
  const reachDomain = (domain: DomainInfo) => {
    const chain: DomainInfo[] = []
    for (
      let layer: DomainInfo | undefined = domain;
      layer && !chain.includes(layer);
      layer = options.domains.find((item) => item.oid === layer!.baseTypeOid)
    )
      chain.push(layer)
    const group = options.domainGroup(domain)
    const declared = chain.reduce((count, layer) => count + layer.checks.length, 0)
    // A domain reached only inside a value gets its checks generated too, on a second pass.
    if (!group && declared) reachedDomains.add(domain)
    return { chain, group, declared }
  }
  // A domain's checks as a value of it meets them: the caller of its generated checks, which take
  // its public value, with how many lead their order by failing while the server plans them; none
  // where it declares no CHECK; null where they are not decided here, as where a constraint has no
  // generated check.
  const domainChecks = (
    domain: DomainInfo,
  ): { evaluate: string | null; planned: number; notNull: boolean } | null => {
    const { chain, group, declared } = reachDomain(domain)
    const layers = (group?.owners ?? []).map((owner) =>
      chain.findIndex((layer) => `${layer.schema}.${layer.name}` === owner),
    )
    if (layers.includes(-1) || layers.length !== declared) return null
    const notNull = chain.some((layer) => layer.notNull)
    if (!group || !declared) return { evaluate: null, planned: 0, notNull }
    const name = `checkPublicDomainChecks${domainCalls.length}`
    domainCalls.push({
      name,
      domain,
      entry: `evaluate${goName(group.name)}DomainChecksFrom`,
      input: `${goName(group.name)}CheckInput`,
    })
    // The group lists its checks in the order the server meets them, those whose planning fails
    // first.
    return { evaluate: name, planned: group.planned, notNull }
  }
  // The server reads an element, field or bound of a domain type through the domain's input: it
  // plans the domain's CHECKs, then reads the base type's input, then applies the domain's NOT NULL
  // and CHECK constraints, base domains first.
  const domainConverter = (domain: DomainInfo, base: string): string =>
    define(`domain\0${domain.oid}\0${base}`, 'checkPublicDomain', 'ArrayElement', () => {
      if (undecided(base)) {
        reachDomain(domain)
        return undecidedFor('ArrayElement')
      }
      const checks = domainChecks(domain)
      if (!checks) return undecidedFor('ArrayElement')
      const { planned, notNull } = checks
      helpers.add('checkPublicDomainCell')
      const evaluate: GoExpression = go.ident(checks.evaluate ?? 'nil')
      return [
        go.return(
          go.call(go.ident('checkPublicDomainCell'), [
            value,
            goMessageName(domainMessageName(domain), domainMessageName(domain, true)),
            literal(notNull),
            go.ident(base),
            evaluate,
            go.number(planned),
          ]),
        ),
      ]
    })
  // The base type's input reads the value under the modifier the chain applies.
  const domainElement = (domain: DomainInfo, baseType: string): string => {
    const typeMod = domainChainTypeMod(reachDomain(domain).chain)
    return domainConverter(
      domain,
      typeMod === null ? undecidedFor('ArrayElement') : elementConverter(baseType, typeMod),
    )
  }
  const elementConverter = (type: string, typeMod = -1): string => {
    const definition = domainElementDefinition(type)
    if (!definition) return plainElementConverter(type, typeMod)
    if (typeMod >= 0) return undecidedFor('ArrayElement')
    const domain = domainNamed(type)
    return domain ? domainElement(domain, definition.base) : undecidedFor('ArrayElement')
  }
  // Containers hand every cell to its converter, NULL included, as array and record input do.
  const plainElementConverter = (type: string, typeMod: number): string =>
    define(`element\0${typeMod}\0${type}`, 'checkPublicElement', 'ArrayElement', () => {
      const steps = partSteps('ArrayElement')
      const cellBody = (
        read: GoExpression | null,
        message: GoExpression = noMessage,
      ): GoStatement[] | string => {
        if (!read) return undecidedFor('ArrayElement')
        helpers.add('checkPublicCell')
        return [
          go.assign([cell, go.ident('null')], [go.call(go.ident('checkPublicCell'), [value])]),
          go.if(go.ident('null'), [
            go.return(go.call(go.ident('checkPublicNullElement')), noMessage, go.ident('true')),
          ]),
          ...steps.statements,
          go.return(read, message, go.ident('true')),
        ]
      }
      // A part the conversion cannot decide may be one the server rejects, so the whole value is
      // undecided rather than read around it.
      const container = (member: string, convert: string): GoStatement[] | string => {
        if (undecided(convert) || (typeMod >= 0 && member !== 'ArrayElementFromArray'))
          return undecidedFor('ArrayElement')
        const converted = steps.converted(go.call(go.ident(convert), [cell]))
        return cellBody(go.call(runtime(member), [converted.value]), converted.message)
      }
      if (compositeProfile(type))
        return container('ArrayElementFromComposite', compositeConverter(type))
      if (multirangeTypeProfile(type) && !isArrayLikeType(type))
        return container('ArrayElementFromMultirange', multirangeConverter(type))
      if (rangeTypeProfile(type) && !isArrayLikeType(type))
        return container('ArrayElementFromRange', rangeConverter(type))
      if (arrayLikeElementType(type) && !isCatalogVectorType(type))
        return container('ArrayElementFromArray', arrayConverter(type, [1], typeMod))
      const read = scalar(type, typeMod, steps)
      return cellBody(read, steps.message)
    })
  // Whether a value alone decides how it reads under given settings: a domain's checks may read more, so
  // an array or a range of values that hold a domain's keeps nothing it was read as.
  const readAlike = (type: string): boolean => {
    if (type.startsWith('domain:')) return false
    const fields = compositeFields(type)
    if (fields) return fields.every((field) => field.type !== null && readAlike(field.type))
    const item = isCatalogVectorType(type) ? null : arrayLikeElementType(type)
    if (item) return readAlike(item)
    const profile = rangeTypeProfile(type) ?? multirangeTypeProfile(type)
    return !profile || (!domainNamed(profile.subtype) && readAlike(profile.elementType))
  }
  // A composite type's fields in its order, each with its type, null where that is not read here.
  const compositeFields = (type: string) => {
    const profile = compositeProfile(type)
    const definition = profile && compositePhysicalType(profile, profile.identity)
    if (!definition) return null
    const named = (identity: string): CompositeTypeDefinition | undefined => {
      const found = profile.graph.definitions.find((item) => item.identity === identity)
      return found?.element ? named(found.element) : found
    }
    return [...definition.fields]
      .sort((left, right) => left.position - right.position)
      .map((field) => {
        const holder = named(field.type)
        return {
          type: compositeFieldType(profile, field.type, true),
          // A composite was made of its fields as they are under their modifiers, where their Go types
          // are this package's.
          typeMod: holder && options.holdsMapped(holder) ? field.typeMod : -1,
        }
      })
  }
  // The labels the enums a type reaches are read among, which tell apart the enums of one name.
  const enumLabels = (type: string): string => {
    const item = isCatalogVectorType(type) ? null : arrayLikeElementType(type)
    if (item) return enumLabels(item)
    const fields = compositeFields(type)
    if (fields) return fields.map((field) => enumLabels(field.type ?? '')).join('')
    const profile = rangeTypeProfile(type) ?? multirangeTypeProfile(type)
    if (profile) return enumLabels(profile.elementType)
    if (!type.startsWith('enum:')) return ''
    const [schema, name] = JSON.parse(type.slice('enum:'.length)) as [string, string]
    const labels = options.enums.find((item) => item.schema === schema && item.name === name)
    return JSON.stringify(labels?.values ?? [])
  }
  // The name a value's form is kept under, empty where none is kept.
  const keptName = (type: string, typeMod = -1): string =>
    readAlike(type)
      ? `${typeMod}:${compositeProfile(type)?.identity ?? type}${enumLabels(type)}`
      : ''
  // An array's type modifier is its elements': array input reads each element through the
  // coercion an assignment uses, which refuses a value too long where an explicit cast cuts it.
  const arrayConverter = (type: string, counts: readonly number[] = [1], typeMod = -1): string =>
    define(
      `array\0${counts.join(',')}\0${typeMod}\0${type}`,
      'checkPublicArray',
      'ArrayValue',
      () => {
        const item = arrayLikeElementType(type)!
        const convert = elementConverter(item, typeMod)
        if (undecided(convert)) return undecidedFor('ArrayValue')
        helpers.add('checkPublicArray')
        const array = go.call(go.ident('checkPublicArray'), [
          value,
          go.composite(
            go.slice(go.ident('int')),
            counts.map((count) => go.number(count)),
          ),
          go.string(arrayElementIdentity(item)),
          go.number(arrayElementFamily(item)!),
          go.ident(convert),
          go.string(keptName(item, typeMod)),
          goSettings(),
        ])
        // Composite elements are checked against their type plan, as stored composites are.
        if (!compositeProfile(item)) return [go.return(array)]
        const steps = partSteps('ArrayValue')
        const checked = steps.converted(array)
        return [
          ...steps.statements,
          go.return(
            go.call(runtime('ArrayFromCoercedCompositePlan'), [
              checked.value,
              go.string(arrayElementIdentity(item)),
              options.compositeContext(item),
            ]),
            checked.message,
            go.ident('true'),
          ),
        ]
      },
    )
  const compositeConverter = (type: string): string =>
    define(`composite\0${type}`, 'checkPublicComposite', 'CompositeValue', () => {
      const fields = compositeFields(type)
      const root = compositeNodes(type)?.[0]
      const profile = compositeProfile(type)
      const definition = profile?.graph.definitions.find(
        (item) => item.identity === profile.identity,
      )
      if (!fields || !root || !definition || options.mappedComposite(definition))
        return undecidedFor('CompositeValue')
      const converters = fields.map((field) =>
        field.type ? elementConverter(field.type, field.typeMod) : undecidedFor('ArrayElement'),
      )
      if (converters.some(undecided)) return undecidedFor('CompositeValue')
      helpers.add('checkPublicComposite')
      const steps = partSteps('CompositeValue')
      const composite = steps.converted(
        go.call(go.ident('checkPublicComposite'), [
          value,
          go.string(root.typeName),
          go.composite(
            go.slice(go.functionType(anyParameter, converterResults('ArrayElement'))),
            converters.map((name) => go.ident(name)),
          ),
          go.string(keptName(type)),
          goSettings(),
        ]),
      )
      return [
        ...steps.statements,
        go.return(
          go.call(runtime('CompositeFromCoercedPlan'), [
            composite.value,
            options.compositeContext(type),
          ]),
          composite.message,
          go.ident('true'),
        ),
      ]
    })
  const multirangeConverter = (type: string): string =>
    define(`multirange\0${type}`, 'checkPublicMultirange', 'MultirangeValue', () => {
      const profile = multirangeTypeProfile(type)!
      const span = rangeConverter(profile.rangeType)
      if (undecided(span)) return undecidedFor('MultirangeValue')
      helpers.add('checkPublicMultirange')
      packages.add('operations')
      return [
        go.return(
          go.call(go.ident('checkPublicMultirange'), [
            value,
            go.string(profile.identity),
            go.ident(span),
            {
              kind: 'function-literal',
              parameters: [{ names: ['members'], type: runtime('ArrayValue') }],
              results: [{ type: runtime('MultirangeValue') }],
              body: [
                go.return(
                  go.call(operations('MultirangeConstructArrayWithSupport'), [
                    go.ident('members'),
                    go.string(profile.multirange),
                    go.string(profile.identity),
                    go.string(profile.subtype),
                    go.number(arrayElementFamily(profile.elementType)!),
                    support(profile),
                  ]),
                ),
              ],
            },
            go.string(keptName(type)),
            goSettings(),
          ]),
        ),
      ]
    })
  const rangeConverter = (type: string): string =>
    define(`range\0${type}`, 'checkPublicRange', 'RangeValue', () => {
      const profile = rangeTypeProfile(type)!
      // Bounds that are records, arrays or ranges are compared through the subtype's profile.
      const nodes =
        rangeContainerKind(profile.elementType) === null ? [] : rangeBoundProfiles(profile)
      if (!nodes || undecided(elementConverter(profile.elementType)))
        return undecidedFor('RangeValue')
      const labels = profile.subtypeEnum?.values
      const subtypeDomain = domainNamed(profile.subtype)
      if (subtypeDomain && options.mappedDomain(subtypeDomain)) return undecidedFor('RangeValue')
      const bound = subtypeDomain
        ? domainElement(subtypeDomain, profile.elementType)
        : elementConverter(profile.elementType)
      if (undecided(bound)) return undecidedFor('RangeValue')
      helpers.add('checkPublicRange')
      packages.add('operations')
      const identity = [
        go.string(profile.identity),
        go.string(profile.subtype),
        go.number(arrayElementFamily(profile.elementType)!),
      ]
      const labelArguments = [go.string(labels?.join('\0') ?? ''), go.number(labels?.length ?? -1)]
      const none = go.composite(element, [go.keyValue('Kind', runtime('ArrayElementNull'))])
      const empty = nodes.length
        ? go.call(runtime('RangeFromTypedBounds'), [
            ...identity,
            go.ident('true'),
            go.ident('false'),
            go.ident('false'),
            none,
            none,
            support(profile),
            go.string(''),
            go.number(-1),
            options.boundContext(type),
          ])
        : labels
          ? go.call(runtime('RangeFromDefinedBounds'), [
              ...identity,
              go.ident('true'),
              go.ident('false'),
              go.ident('false'),
              none,
              none,
              support(profile),
              ...labelArguments,
            ])
          : go.call(runtime('RangeFromProfiledBounds'), [
              ...identity,
              go.ident('true'),
              go.ident('false'),
              go.ident('false'),
              none,
              none,
              support(profile),
            ])
      const bounds = [go.ident('lower'), go.ident('upper'), go.ident('flags'), support(profile)]
      const construct = nodes.length
        ? go.call(operations('RangeConstructTyped'), [
            ...identity,
            ...bounds,
            go.string(''),
            go.number(-1),
            options.boundContext(type),
          ])
        : labels
          ? go.call(operations('RangeConstructDefined'), [
              ...identity,
              ...bounds,
              ...labelArguments,
            ])
          : go.call(operations('RangeConstructWithSupport'), [...identity, ...bounds])
      return [
        go.return(
          go.call(go.ident('checkPublicRange'), [
            value,
            go.ident(bound),
            {
              kind: 'function-literal',
              parameters: [],
              results: [{ type: runtime('RangeValue') }],
              body: [go.return(empty)],
            },
            {
              kind: 'function-literal',
              parameters: [
                { names: ['lower', 'upper'], type: element },
                { names: ['flags'], type: runtime('TextValue') },
              ],
              results: [{ type: runtime('RangeValue') }],
              body: [go.return(construct)],
            },
            go.string(keptName(type)),
            goSettings(),
          ]),
        ),
      ]
    })
  return {
    elementConverter,
    rangeConverter,
    multirangeConverter,
    arrayConverter,
    compositeConverter,
    domainChecks,
    undecided,
    helpers,
    adapters,
    packages,
    callables,
    reachedDomains,
    get values() {
      return values
    },
    /**
     * The generated converters, with the callers of domain checks, given each domain group's
     * public input field type, or null where the group takes no public value.
     */
    declarations(domainField: (domain: DomainInfo) => GoExpression | null): GoDeclaration[] {
      const calls = domainCalls.map(({ name, domain, entry, input }) => {
        const field = domainField(domain)
        // The domain's checks, whether they take a public value, and false where the value is
        // malformed.
        const results = [
          { type: go.slice(go.ident('checkEvaluation')) },
          { type: go.ident('bool') },
          { type: go.ident('bool') },
        ]
        if (!field)
          return go.function(name, anyParameter, results, [
            go.return(go.ident('nil'), go.ident('false'), go.ident('true')),
          ])
        helpers.add('checkPublicOptional')
        helpers.add('checkPublicCell')
        return go.function(name, anyParameter, results, [
          go.assign([cell, go.ident('null')], [go.call(go.ident('checkPublicCell'), [value])]),
          go.assign(
            [go.ident('given'), go.ident('ok')],
            [go.call(go.index(go.ident('checkPublicOptional'), field), [cell, go.ident('null')])],
          ),
          go.if(go.not(go.ident('ok')), [
            go.return(go.ident('nil'), go.ident('false'), go.ident('false')),
          ]),
          go.assign(
            [go.ident('results'), go.ident('err')],
            [
              go.call(go.ident(entry), [
                go.composite(go.ident(input), [go.keyValue('Value', go.ident('given'))]),
              ]),
            ],
          ),
          go.if(go.notEqual(go.ident('err'), go.ident('nil')), [
            go.return(go.ident('nil'), go.ident('false'), go.ident('false')),
          ]),
          go.return(go.ident('results'), go.ident('true'), go.ident('true')),
        ])
      })
      return [...declarations, ...calls]
    },
  }
}

export type GoCheckPublicContainers = ReturnType<typeof createGoCheckPublicContainers>
