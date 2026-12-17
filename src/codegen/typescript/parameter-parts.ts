import ts from 'typescript'
import type { CatalogSnapshot, DomainInfo } from '../../catalog/types.js'
import type { Config } from '../../config/schema.js'
import type { DescribedType } from '../../contract-gate.js'
import { builtinCallable, builtinTypeIO } from '../../postgres/builtins/inventory.js'
import {
  domainMessageName,
  hasRuntimePlanning,
  plannedFirst,
  serverCheckGroups,
} from '../shared/check-inputs.js'
import { parameterInputReading, type TypescriptCodec } from './sql/codecs.js'
import { typeName } from './type-mapping.js'

const { factory } = ts

// The varlena header a character type's modifier counts beside its length (VARHDRSZ).
const varlenaHeader = 4

const property = (name: string, value: ts.Expression): ts.PropertyAssignment =>
  factory.createPropertyAssignment(name, value)

const object = (properties: readonly ts.PropertyAssignment[]): ts.ObjectLiteralExpression =>
  factory.createObjectLiteralExpression(properties)

const bigintLiteral = (value: bigint): ts.Expression =>
  value < 0n
    ? factory.createPrefixUnaryExpression(
        ts.SyntaxKind.MinusToken,
        factory.createBigIntLiteral(`${-value}n`),
      )
    : factory.createBigIntLiteral(`${value}n`)

const kindObject = (kind: string, extra: readonly ts.PropertyAssignment[] = []): ts.Expression =>
  object([property('kind', factory.createStringLiteral(kind)), ...extra])

const scalarCallback = (
  reader:
    | 'encodedIntegerRefusal'
    | 'encodedIdentifierRefusal'
    | 'encodedRealRefusal'
    | 'encodedUuidRefusal'
    | 'encodedNumericRefusal'
    | 'encodedDateRefusal'
    | 'encodedTimestampRefusal'
    | 'encodedTimeRefusal'
    | 'encodedTimetzRefusal'
    | 'encodedIntervalRefusal'
    | 'encodedLineRefusal'
    | 'encodedCircleRefusal'
    | 'encodedPathRefusal'
    | 'encodedPolygonRefusal'
    | 'encodedJsonRefusal'
    | 'encodedJsonbRefusal'
    | 'encodedNetworkRefusal'
    | 'encodedMacaddrRefusal',
  code: string | null,
  extraArgs: readonly ts.Expression[],
  encodeFn?: string,
): ts.Expression => {
  const value = factory.createIdentifier('value')
  const refused = factory.createIdentifier('refused')
  const nullValue = factory.createNull()
  const undefinedValue = factory.createIdentifier('undefined')
  const encoded = encodeFn
    ? factory.createAsExpression(
        factory.createCallExpression(factory.createIdentifier(encodeFn), undefined, [
          value,
          factory.createStringLiteral(''),
        ]),
        factory.createUnionTypeNode([
          factory.createKeywordTypeNode(ts.SyntaxKind.StringKeyword),
          factory.createLiteralTypeNode(factory.createNull()),
        ]),
      )
    : reader === 'encodedRealRefusal'
      ? factory.createConditionalExpression(
          factory.createCallExpression(
            factory.createPropertyAccessExpression(factory.createIdentifier('Object'), 'is'),
            undefined,
            [
              value,
              factory.createPrefixUnaryExpression(
                ts.SyntaxKind.MinusToken,
                factory.createNumericLiteral(0),
              ),
            ],
          ),
          factory.createToken(ts.SyntaxKind.QuestionToken),
          factory.createStringLiteral('-0'),
          factory.createToken(ts.SyntaxKind.ColonToken),
          factory.createCallExpression(factory.createIdentifier('String'), undefined, [value]),
        )
      : reader === 'encodedUuidRefusal' ||
          reader === 'encodedNetworkRefusal' ||
          reader === 'encodedMacaddrRefusal'
        ? factory.createAsExpression(
            value,
            factory.createKeywordTypeNode(ts.SyntaxKind.StringKeyword),
          )
        : factory.createCallExpression(factory.createIdentifier('String'), undefined, [value])
  const sqlResult =
    code === null
      ? object([
          property('kind', factory.createStringLiteral('sql')),
          property('code', factory.createPropertyAccessExpression(refused, 'code')),
          property('message', factory.createPropertyAccessExpression(refused, 'message')),
        ])
      : object([
          property('kind', factory.createStringLiteral('sql')),
          property('code', factory.createStringLiteral(code)),
          property('message', refused),
        ])
  const nullOrSql = factory.createConditionalExpression(
    factory.createStrictEquality(refused, nullValue),
    factory.createToken(ts.SyntaxKind.QuestionToken),
    undefinedValue,
    factory.createToken(ts.SyntaxKind.ColonToken),
    sqlResult,
  )
  const outcome =
    reader === 'encodedUuidRefusal'
      ? nullOrSql
      : factory.createConditionalExpression(
          factory.createStrictEquality(refused, undefinedValue),
          factory.createToken(ts.SyntaxKind.QuestionToken),
          factory.createStringLiteral('undecided'),
          factory.createToken(ts.SyntaxKind.ColonToken),
          nullOrSql,
        )
  return kindObject('scalar', [
    property(
      'read',
      factory.createArrowFunction(
        undefined,
        undefined,
        [
          factory.createParameterDeclaration(
            undefined,
            undefined,
            value,
            undefined,
            factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword),
          ),
        ],
        undefined,
        undefined,
        factory.createBlock(
          [
            factory.createVariableStatement(
              undefined,
              factory.createVariableDeclarationList(
                [
                  factory.createVariableDeclaration(
                    refused,
                    undefined,
                    undefined,
                    factory.createCallExpression(factory.createIdentifier(reader), undefined, [
                      encoded,
                      ...extraArgs,
                    ]),
                  ),
                ],
                ts.NodeFlags.Const,
              ),
            ),
            factory.createReturnStatement(outcome),
          ],
          true,
        ),
      ),
    ),
  ])
}

export interface TypescriptParameterParts {
  readonly expression: ts.Expression
  readonly container: boolean
  readonly domains: readonly DomainInfo[]
  readonly readers: readonly string[]
}

/**
 * How the server reads a TypeScript container parameter in text format, part by part, once the
 * parameter text has converted from the client encoding: checking array shape, composite fields,
 * range bounds, scalar inputs and every constrained domain through its generated checks.
 */
export function typescriptParameterParts(
  oid: number | undefined,
  codec: TypescriptCodec | undefined,
  types: readonly DescribedType[],
  catalog: CatalogSnapshot,
  config: Config,
  // A function of the checks, as the module reaches it.
  checkFunction: (name: string) => ts.Expression = (name) => factory.createIdentifier(name),
): TypescriptParameterParts | null {
  const described = new Map(types.map((type) => [type.oid, type]))
  if (oid === undefined || !described.has(oid)) return null
  let container = false
  const domains = new Map<number, DomainInfo>()
  const readers = new Set<string>()
  const other = () => kindObject('other')

  // Whether the server may fail setting a domain's checks up, which it does before reading a
  // value of the domain: planning a check fails, or a check is not one the evaluator plans.
  const setupMayFail = (domain: DomainInfo, chain: readonly DomainInfo[]): boolean => {
    const declared = chain.reduce((count, layer) => count + layer.checks.length, 0)
    if (!declared) return false
    const groups = serverCheckGroups(
      [],
      catalog.domains,
      [domain],
      catalog.enums,
      catalog.rangeTypes,
      catalog.compositeTypeGraph,
      config.sql.codegen?.checks,
      catalog.functions,
      catalog.tables,
    )
    const checks = groups.flatMap((group) => group.checks)
    return (
      checks.length !== declared ||
      checks.some((check) => plannedFirst(check.plan) || hasRuntimePlanning(check.plan))
    )
  }

  const read = (
    typeOid: number,
    partCodec: TypescriptCodec | undefined,
    typeMod: number | null,
    seen: ReadonlySet<number>,
  ): ts.Expression => {
    const type = described.get(typeOid)
    if (!type || seen.has(typeOid)) return other()
    const inner = new Set([...seen, typeOid])
    switch (type.kind) {
      case 'array': {
        container = true
        if (partCodec?.kind !== 'array') return other()
        // array_in reads each element under the array's own type modifier.
        return kindObject('array', [
          property(
            'dimensions',
            factory.createArrayLiteralExpression(
              partCodec.dimensions.map((dimension) => factory.createNumericLiteral(dimension)),
            ),
          ),
          property('element', read(type.element, partCodec.element, typeMod, inner)),
        ])
      }
      case 'composite': {
        container = true
        if (partCodec?.kind !== 'composite') return other()
        const definition = catalog.compositeTypeGraph?.definitions.find(
          (item) => item.identity === type.name,
        )
        // record_in reads each field under its attribute's type modifier, in attribute order.
        return kindObject('record', [
          property(
            'fields',
            factory.createArrayLiteralExpression(
              type.fields.map((field) =>
                factory.createArrayLiteralExpression([
                  factory.createStringLiteral(field.name),
                  read(
                    field.type,
                    partCodec.fields.find((item) => item.name === field.name)?.codec,
                    definition?.fields.find((item) => item.name === field.name)?.typeMod ?? null,
                    inner,
                  ),
                ]),
              ),
            ),
          ),
        ])
      }
      case 'range': {
        container = true
        if (partCodec?.kind !== 'range') return other()
        const rangeCompare: Readonly<Record<string, string>> = {
          'pg_catalog.int4range': 'int4',
          'pg_catalog.int8range': 'int8',
          'pg_catalog.numrange': 'numeric',
          'pg_catalog.daterange': 'date',
          'pg_catalog.tsrange': 'timestamp',
          'pg_catalog.tstzrange': 'timestamptz',
        }
        const compare = rangeCompare[type.name]
        return kindObject('range', [
          property('subtype', read(type.subtype, partCodec.element, -1, inner)),
          ...(compare ? [property('compare', factory.createStringLiteral(compare))] : []),
        ])
      }
      case 'multirange': {
        container = true
        if (partCodec?.kind !== 'multirange') return other()
        return kindObject('multirange', [
          property(
            'range',
            read(type.range, { kind: 'range', element: partCodec.element }, -1, inner),
          ),
        ])
      }
      case 'domain': {
        // domain_in sets the domain's checks up, reads the bottom base type under the bottom
        // domain's type modifier, then checks NOT NULL and the CHECKs of every domain in the
        // chain, the bottom domain's first.
        const chain: DomainInfo[] = []
        let base: DescribedType | undefined = type
        while (base?.kind === 'domain') {
          const currentOid: number = base.oid
          const layer = catalog.domains.find((item) => item.oid === currentOid)
          if (!layer || chain.includes(layer)) return other()
          chain.push(layer)
          base = described.get(base.base)
        }
        if (!base) return other()
        const value = read(base.oid, partCodec, chain.at(-1)!.baseTypeMod ?? null, inner)
        const notNull = chain.some((layer) => layer.notNull)
        const checked = chain.some((layer) => layer.checks.length > 0)
        if (!notNull && !checked) return value
        const top = chain[0]!
        if (setupMayFail(top, chain)) return kindObject('unread')
        const extra: ts.PropertyAssignment[] = [
          property('owner', factory.createStringLiteral(`${top.schema}.${top.name}`)),
          property(
            'printed',
            factory.createStringLiteral(
              domainMessageName(top, config.sql.codegen?.checks?.quoteAllIdentifiers),
            ),
          ),
          property('notNull', notNull ? factory.createTrue() : factory.createFalse()),
          property('base', value),
        ]
        if (checked) {
          domains.set(top.oid, top)
          const item = factory.createIdentifier('value')
          extra.push(
            property(
              'check',
              factory.createArrowFunction(
                undefined,
                undefined,
                [
                  factory.createParameterDeclaration(
                    undefined,
                    undefined,
                    item,
                    undefined,
                    factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword),
                  ),
                ],
                undefined,
                undefined,
                factory.createCallExpression(checkFunction('checkParameterDomain'), undefined, [
                  checkFunction(
                    `evaluate${typeName(`${top.schema}_${top.name}`)}DomainConstraints`,
                  ),
                  item,
                ]),
              ),
            ),
          )
        }
        return kindObject('domain', extra)
      }
      case 'enum':
        return kindObject('label', [
          property(
            'labels',
            factory.createArrayLiteralExpression(
              type.labels.map((label) => factory.createStringLiteral(label)),
            ),
          ),
        ])
      case 'base': {
        const input = builtinTypeIO(type.name)?.input
        const callable = input ? builtinCallable(input) : null
        if (callable?.kind === 'function' && callable.schema === 'pg_catalog') {
          if (callable.name === 'varcharin' || callable.name === 'bpcharin') {
            if (typeMod === -1) return kindObject('accepts')
            if (typeMod !== null && typeMod >= varlenaHeader)
              return kindObject('limited', [
                property('max', factory.createNumericLiteral(typeMod - varlenaHeader)),
                ...(callable.name === 'bpcharin' ? [property('padded', factory.createTrue())] : []),
                ...(config.sql.codegen?.checks?.serverEncoding === 'SQL_ASCII'
                  ? [property('bytes', factory.createTrue())]
                  : []),
              ])
            return other()
          }
        }
        if (typeMod !== null && typeMod >= 0) return other()
        const reading = parameterInputReading(type.oid, types, catalog.domains)
        switch (reading.kind) {
          case 'accepts':
            return kindObject('accepts')
          case 'integer':
            readers.add('encodedIntegerRefusal')
            return scalarCallback('encodedIntegerRefusal', '22003', [
              bigintLiteral(reading.low),
              bigintLiteral(reading.high),
              factory.createStringLiteral(reading.type),
            ])
          case 'identifier':
            readers.add('encodedIdentifierRefusal')
            return scalarCallback('encodedIdentifierRefusal', '22003', [
              factory.createStringLiteral(reading.type),
            ])
          case 'real':
            readers.add('encodedRealRefusal')
            return scalarCallback('encodedRealRefusal', '22003', [])
          case 'uuid':
            readers.add('encodedUuidRefusal')
            return scalarCallback('encodedUuidRefusal', '22P02', [])
          case 'numeric':
            readers.add('encodedNumericRefusal')
            return scalarCallback('encodedNumericRefusal', '22003', [], 'encodeNumeric')
          case 'date':
            readers.add('encodedDateRefusal')
            return scalarCallback('encodedDateRefusal', '22008', [], 'encodeDate')
          case 'timestamp':
            readers.add('encodedTimestampRefusal')
            return scalarCallback(
              'encodedTimestampRefusal',
              '22008',
              [],
              type.name === 'pg_catalog.timestamptz' ? 'encodeTimestamptz' : 'encodeTimestamp',
            )
          case 'time':
            readers.add('encodedTimeRefusal')
            return scalarCallback('encodedTimeRefusal', '22008', [], 'encodeTime')
          case 'timetz':
            readers.add('encodedTimetzRefusal')
            return scalarCallback('encodedTimetzRefusal', null, [], 'encodeTimetz')
          case 'interval':
            readers.add('encodedIntervalRefusal')
            return scalarCallback('encodedIntervalRefusal', '22008', [], 'encodeInterval')
          case 'line':
            readers.add('encodedLineRefusal')
            return scalarCallback('encodedLineRefusal', '22P02', [], 'encodeLine')
          case 'circle':
            readers.add('encodedCircleRefusal')
            return scalarCallback('encodedCircleRefusal', '22P02', [], 'encodeCircle')
          case 'path':
            readers.add('encodedPathRefusal')
            return scalarCallback('encodedPathRefusal', '22P02', [], 'encodePath')
          case 'polygon':
            readers.add('encodedPolygonRefusal')
            return scalarCallback('encodedPolygonRefusal', '22P02', [], 'encodePolygon')
          case 'json':
            if (reading.binary) {
              readers.add('encodedJsonbRefusal')
              return scalarCallback(
                'encodedJsonbRefusal',
                null,
                [
                  config.sql.codegen?.checks?.serverEncoding === 'UTF8'
                    ? factory.createTrue()
                    : factory.createFalse(),
                ],
                'encodeJson',
              )
            }
            readers.add('encodedJsonRefusal')
            return scalarCallback('encodedJsonRefusal', '22P02', [], 'encodeJson')
          case 'network':
            readers.add('encodedNetworkRefusal')
            return scalarCallback('encodedNetworkRefusal', '22P02', [
              reading.cidr ? factory.createTrue() : factory.createFalse(),
            ])
          case 'macaddr':
            readers.add('encodedMacaddrRefusal')
            return scalarCallback('encodedMacaddrRefusal', '22P02', [
              reading.eight ? factory.createTrue() : factory.createFalse(),
            ])
          case 'label':
            return kindObject('label', [
              property(
                'labels',
                factory.createArrayLiteralExpression(
                  reading.labels.map((label) => factory.createStringLiteral(label)),
                ),
              ),
            ])
          case 'undecided':
            return other()
        }
      }
    }
    return other()
  }

  const expression = read(oid, codec, -1, new Set())
  return {
    expression,
    container,
    domains: [...domains.values()],
    readers: [...readers],
  }
}

export const typescriptParameterPartsSource = `type ParameterPartFailure =
  | { readonly kind: 'sql'; readonly code: string; readonly message: string; readonly owner?: string; readonly constraint?: string }
  | { readonly kind: 'conversion'; readonly error: unknown }
type ParameterPartOutcome = ParameterPartFailure | 'undecided' | undefined
type ParameterPart =
  | { readonly kind: 'accepts' }
  | { readonly kind: 'other' }
  | { readonly kind: 'unread' }
  | { readonly kind: 'limited'; readonly max: number; readonly bytes?: boolean; readonly padded?: boolean }
  | { readonly kind: 'label'; readonly labels: readonly string[] }
  | { readonly kind: 'scalar'; readonly read: (value: unknown) => ParameterPartOutcome }
  | { readonly kind: 'domain'; readonly owner: string; readonly printed: string; readonly notNull: boolean; readonly base: ParameterPart; readonly check?: (value: unknown) => ParameterPartOutcome }
  | { readonly kind: 'array'; readonly dimensions: readonly number[]; readonly element: ParameterPart }
  | { readonly kind: 'record'; readonly fields: readonly (readonly [string, ParameterPart])[] }
  | { readonly kind: 'range'; readonly subtype: ParameterPart; readonly compare?: 'int4' | 'int8' | 'numeric' | 'date' | 'timestamp' | 'timestamptz' }
  | { readonly kind: 'multirange'; readonly range: ParameterPart }
// How the server's text input reads a container parameter part by part, in order, once its text
// has converted from the client's encoding: checking array shape (ArrayCount), composite fields,
// range bounds and each constrained domain through its generated checks.
function checkParameterParts(value: unknown, part: ParameterPart): ParameterPartOutcome {
  switch (part.kind) {
    case 'unread':
      return 'undecided'
    case 'accepts':
      return undefined
    case 'other':
      return value === null || value === undefined ? undefined : 'undecided'
    case 'limited': {
      if (value === null || value === undefined) return undefined
      if (typeof value !== 'string') return 'undecided'
      // varchar_input and bpchar_input: past the characters the modifier allows, only spaces,
      // which they cut. Under SQL_ASCII a character is a byte.
      const characters = part.bytes ? [...new TextEncoder().encode(value)].map((byte) => String.fromCharCode(byte)) : [...value]
      if (characters.slice(part.max).every((character) => character === ' ')) return undefined
      return { kind: 'sql', code: '22001', message: 'value too long for type ' + (part.padded ? 'character' : 'character varying') + '(' + part.max + ')' }
    }
    case 'label':
      if (value === null || value === undefined) return undefined
      return typeof value === 'string' && part.labels.includes(value) ? undefined : 'undecided'
    case 'scalar':
      if (value === null || value === undefined) return undefined
      return part.read(value)
    case 'domain': {
      const base = checkParameterParts(value, part.base)
      if (base !== undefined && base !== 'undecided') return base
      if (part.check !== undefined) return part.check(value)
      if ((value === null || value === undefined) && part.notNull)
        return { kind: 'sql', code: '23502', message: 'domain ' + part.printed + ' does not allow null values', owner: part.owner }
      return undefined
    }
    case 'array': {
      if (value === null || value === undefined) return undefined
      let depth = part.dimensions[0]!
      let items: unknown = value
      if (part.dimensions.length > 1) {
        if (!items || typeof items !== 'object' || !('dimensions' in items) || !('elements' in items) || typeof items.dimensions !== 'number') return 'undecided'
        depth = items.dimensions
        items = items.elements
      }
      if (!Array.isArray(items)) return 'undecided'
      if (items.length === 0) return undefined
      if (depth > 6) return 'undecided'
      const lengths: number[] = []
      const measure = (list: unknown, level: number): boolean => {
        if (!Array.isArray(list)) return false
        const at = depth - level
        if (lengths.length === at) lengths.push(list.length)
        else if (lengths[at] !== list.length) return false
        if (level === 1) return list.length > 0
        if (list.length === 0) return false
        for (const sub of list) if (!measure(sub, level - 1)) return false
        return true
      }
      if (!measure(items, depth)) return 'undecided'
      let total = 1
      for (const length of lengths) {
        total *= length
        if (total > 134217727) return 'undecided'
      }
      const walk = (list: readonly unknown[], level: number): ParameterPartOutcome => {
        for (const item of list) {
          const outcome = level > 1 ? walk(item as readonly unknown[], level - 1) : checkParameterParts(item, part.element)
          if (outcome !== undefined && outcome !== 'undecided') return outcome
        }
        return undefined
      }
      return walk(items, depth)
    }
    case 'record': {
      if (value === null || value === undefined) return undefined
      if (typeof value !== 'object' || Array.isArray(value)) return 'undecided'
      for (const [name, field] of part.fields) {
        const outcome = checkParameterParts((value as Record<string, unknown>)[name], field)
        if (outcome !== undefined && outcome !== 'undecided') return outcome
      }
      return undefined
    }
    case 'range': {
      if (value === null || value === undefined) return undefined
      if (typeof value !== 'object' || !('empty' in value) || typeof value.empty !== 'boolean') return 'undecided'
      if (value.empty) return undefined
      if (!('lower' in value) || !('upper' in value)) return 'undecided'
      if (value.lower !== null) {
        if (!value.lower || typeof value.lower !== 'object' || !('value' in value.lower) || !('inclusive' in value.lower)) return 'undecided'
        const outcome = checkParameterParts(value.lower.value, part.subtype)
        if (outcome !== undefined) return outcome
      }
      if (value.upper !== null) {
        if (!value.upper || typeof value.upper !== 'object' || !('value' in value.upper) || !('inclusive' in value.upper)) return 'undecided'
        const outcome = checkParameterParts(value.upper.value, part.subtype)
        if (outcome !== undefined) return outcome
      }
      if (part.compare === undefined) return 'undecided'
      const lo = value.lower as { readonly value: unknown; readonly inclusive: boolean } | null
      const hi = value.upper as { readonly value: unknown; readonly inclusive: boolean } | null
      // Discrete ranges canonicalize exclusive lower / inclusive upper by +1, which overflows at max.
      if (part.compare === 'int4' && ((lo && !lo.inclusive && lo.value === 2147483647) || (hi && hi.inclusive && hi.value === 2147483647))) return 'undecided'
      if (part.compare === 'int8' && ((lo && !lo.inclusive && lo.value === 9223372036854775807n) || (hi && hi.inclusive && hi.value === 9223372036854775807n))) return 'undecided'
      if (part.compare === 'date' && ((lo && !lo.inclusive && lo.value === '+5874897-12-31') || (hi && hi.inclusive && hi.value === '+5874897-12-31'))) return 'undecided'
      if (lo === null || hi === null) return undefined
      let gt = false
      switch (part.compare) {
        case 'int4':
          gt = (lo.value as number) > (hi.value as number)
          break
        case 'int8':
          gt = (lo.value as bigint) > (hi.value as bigint)
          break
        case 'numeric':
          gt = (lo.value as { compare(other: unknown): number }).compare(hi.value) > 0
          break
        case 'date': {
          const order = (d: string): number => {
            if (d === '-infinity') return -Infinity
            if (d === 'infinity') return Infinity
            const m = /^(?:([0-9]{4})|([+-][0-9]{6,}))-([0-9]{2})-([0-9]{2})$/u.exec(d)!
            const y = Number(m[1] ?? m[2]), mo = Number(m[3]), day = Number(m[4])
            const sh = mo <= 2 ? y - 1 : y, era = Math.floor(sh / 400), yoe = sh - era * 400
            const doy = Math.floor((153 * (mo + (mo > 2 ? -3 : 9)) + 2) / 5) + day - 1
            return era * 146097 + yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy
          }
          gt = order(lo.value as string) > order(hi.value as string)
          break
        }
        case 'timestamp':
        case 'timestamptz': {
          const field = part.compare === 'timestamp' ? 'localMicroseconds' : 'epochMicroseconds'
          const rank = (v: Record<string, unknown>): [number, bigint] =>
            'infinity' in v ? [v.infinity as number, 0n] : [0, v[field] as bigint]
          const a = rank(lo.value as Record<string, unknown>), b = rank(hi.value as Record<string, unknown>)
          gt = a[0] !== b[0] ? a[0] > b[0] : a[1] > b[1]
          break
        }
      }
      return gt ? { kind: 'sql', code: '22000', message: 'range lower bound must be less than or equal to range upper bound' } : undefined
    }
    case 'multirange': {
      if (value === null || value === undefined) return undefined
      if (!Array.isArray(value)) return 'undecided'
      for (const range of value) {
        const outcome = checkParameterParts(range, part.range)
        if (outcome !== undefined && outcome !== 'undecided') return outcome
      }
      return undefined
    }
  }
}`
