import { tsqueryRustPayload, tsqueryGoPayload, type TsqueryInputPayload } from './tsquery-input.js'
import {
  tsvectorRustPayload,
  tsvectorGoPayload,
  type TsvectorInputPayload,
} from './tsvector-input.js'
import { go, type GoExpression } from '../../src/codegen/go/ast.js'
import { rustStringLiteral } from '../../src/codegen/shared/rust-literals.js'
import {
  compositeRustInput,
  compositeGoCell,
  compositeTypescriptInput,
  type CompositeInputPayload,
} from './composite-input.js'
import {
  arrayGoInput,
  arrayRustInput,
  arrayTypescriptInput,
  type OwnedArrayInputPayload,
} from './array-input.js'
import {
  multirangeRustInput,
  multirangeGoInput,
  multirangeTypescriptInput,
  type MultirangeInputPayload,
} from './multirange-input.js'

// The text of characters a translated runtime holds: an array of them, a view of a text (the text
// itself), or the code points pushed to a vector.
function charactersText(
  characters:
    | readonly string[]
    | { readonly text: string }
    | { readonly points: Uint16Array | Uint32Array; readonly length: number },
): string {
  if ('text' in characters) return characters.text
  if ('points' in characters) {
    let text = ''
    for (let index = 0; index < characters.length; index++)
      text += String.fromCodePoint(characters.points[index]!)
    return text
  }
  return characters.join('')
}

export type RangeJsonbPayload = {
  characters: string[]
  nodes: {
    kind: number
    child: number
    next: number
    keyStart: number
    keyEnd: number
    textStart: number
    textEnd: number
  }[]
  root: number
}

export type NumericInputVar = { sign: number; weight: number; dscale: number; digits: number[] }

// The NumericVar PostgreSQL stores for the text numeric output prints: four decimal digits to a
// base-10000 digit from the decimal point outwards, with no zero digit at either end.
export function numericInputVar(text: string): NumericInputVar {
  const special = text === 'NaN' ? 3 : text === 'Infinity' ? 2 : text === '-Infinity' ? 4 : 0
  if (special !== 0) return { sign: special, weight: 0, dscale: 0, digits: [] }
  const parts = /^(-?)(\d+)(?:\.(\d+))?$/u.exec(text)
  if (!parts) throw new Error('Not numeric output text: ' + text)
  const whole = parts[2]!.padStart(Math.ceil(parts[2]!.length / 4) * 4, '0')
  const fraction = parts[3] ?? ''
  const digits = (
    (whole + fraction.padEnd(Math.ceil(fraction.length / 4) * 4, '0')).match(/\d{4}/gu) ?? []
  ).map(Number)
  let weight = whole.length / 4 - 1
  while (digits.length > 0 && digits[0] === 0) {
    digits.shift()
    weight--
  }
  while (digits.length > 0 && digits[digits.length - 1] === 0) digits.pop()
  return digits.length === 0
    ? { sign: 1, weight: 0, dscale: fraction.length, digits }
    : { sign: parts[1] ? -1 : 1, weight, dscale: fraction.length, digits }
}

// The text numeric output prints for a stored NumericVar.
export function numericInputText(value: NumericInputVar): string {
  if (value.sign === 3) return 'NaN'
  if (value.sign === 2) return 'Infinity'
  if (value.sign === 4) return '-Infinity'
  const group = (index: number) => String(value.digits[index] ?? 0).padStart(4, '0')
  let whole = ''
  for (let index = 0; index <= value.weight; index++) whole += group(index)
  let fraction = ''
  for (let index = value.weight + 1; fraction.length < value.dscale; index++)
    fraction += index < 0 ? '0000' : group(index)
  return (
    (value.sign < 0 ? '-' : '') +
    (whole.replace(/^0+(?=\d)/u, '') || '0') +
    (value.dscale > 0 ? '.' + fraction.slice(0, value.dscale) : '')
  )
}

export type BitInputPayload = { bytes: Uint8Array; length: number }

// The payload PostgreSQL stores for the digits bit output prints: the bits packed from the high
// bit of the first byte, the last byte padded with zeros.
export function bitInputPayload(digits: string): BitInputPayload {
  if (!/^[01]*$/u.test(digits)) throw new Error('Not bit output text: ' + digits)
  const bytes = new Uint8Array(Math.ceil(digits.length / 8))
  for (let index = 0; index < digits.length; index++)
    if (digits[index] === '1') bytes[index >> 3]! |= 0x80 >> (index & 7)
  return { bytes, length: digits.length }
}

// The digits bit output prints for a stored payload.
export function bitInputText(value: BitInputPayload): string {
  let digits = ''
  for (let index = 0; index < value.length; index++)
    digits += (value.bytes[index >> 3]! >> (7 - (index & 7))) & 1
  return digits
}

// Whether a payload is one PostgreSQL stores: the bytes its count fills, and zero past the count.
export function bitInputStored(value: BitInputPayload): boolean {
  if (!Number.isInteger(value.length) || value.length < 0 || value.length > 2147483640) return false
  const stored = bitInputPayload(bitInputText(value))
  return (
    stored.bytes.length === value.bytes.length &&
    stored.bytes.every((byte, index) => byte === value.bytes[index])
  )
}

export type RangeInputCell =
  | { kind: 'Tsquery'; value: TsqueryInputPayload }
  | { kind: 'Tsvector'; value: TsvectorInputPayload }
  | { kind: 'Composite'; value: CompositeInputPayload }
  | { kind: 'Range'; value: RangeInputPayload }
  | { kind: 'Multirange'; value: MultirangeInputPayload }
  | { kind: 'Array'; value: OwnedArrayInputPayload }
  | { kind: 'Jsonb'; value: RangeJsonbPayload }
  | { kind: 'Json'; value: { source: string; kind: number; depth: number } }
  | { kind: 'Enum'; value: { ordinal: number; labelOid: bigint } }
  | { kind: 'Null' | 'Unknown' | 'Float4UnspecifiedNan' | 'Float8UnspecifiedNan' }
  | { kind: 'Error'; value: { state: number } }
  | { kind: 'Int2' | 'Int4' | 'Date' | 'Float4' | 'InternalChar'; value: number }
  | {
      kind:
        | 'Int8'
        | 'Timestamp'
        | 'Timestamptz'
        | 'Float8'
        | 'Time'
        | 'Money'
        | 'Oid'
        | 'Xid8'
        | 'PgLsn'
        | 'Tid'
      value: bigint
    }
  | { kind: 'Numeric'; value: NumericInputVar }
  | { kind: 'Text' | 'Xml' | 'XmlRenderedText'; value: string }
  | { kind: 'Bit'; value: BitInputPayload }
  | { kind: 'Bytea'; value: Uint8Array }
  | { kind: 'Bool'; value: boolean }
  | {
      kind: 'Aclitem'
      value: { grantee: bigint; grantor: bigint; privileges: bigint; grantOptions: bigint }
    }
  | { kind: 'Timetz'; value: { time: bigint; zone: number } }
  | { kind: 'Interval'; value: { time: bigint; days: number; months: number } }
  | {
      kind: 'Network'
      value: {
        family: number
        prefix: number
        word0: number
        word1: number
        word2: number
        word3: number
        word4: number
        word5: number
        word6: number
        word7: number
      }
    }
  | {
      kind: 'Macaddr' | 'Macaddr8'
      value: { word0: number; word1: number; word2: number; word3: number }
    }
  | {
      kind: 'Uuid'
      value: {
        word0: number
        word1: number
        word2: number
        word3: number
        word4: number
        word5: number
        word6: number
        word7: number
      }
    }

const cellRecords = {
  Aclitem: 'AclitemPayload',
  Json: 'JsonPayload',
  Enum: 'EnumPayload',
  Timetz: 'TimetzPayload',
  Interval: 'IntervalPayload',
  Network: 'NetworkAddress',
  Macaddr: 'MacAddress',
  Macaddr8: 'MacAddress',
  Uuid: 'Uuid',
} as const

export function rangeRustCell(cell: RangeInputCell): string {
  if (cell.kind === 'Tsquery') return `ArrayElement::Tsquery(${tsqueryRustPayload(cell.value)})`
  if (cell.kind === 'Tsvector') return `ArrayElement::Tsvector(${tsvectorRustPayload(cell.value)})`
  if (cell.kind === 'Composite')
    return `array_element_from_composite(${compositeRustInput(cell.value)})`
  if (cell.kind === 'Range') return `array_element_from_range(${rangeRustInput(cell.value)})`
  if (cell.kind === 'Multirange')
    return `array_element_from_multirange(${multirangeRustInput(cell.value)})`
  if (cell.kind === 'Array') return `array_element_from_array(${arrayRustInput(cell.value)})`
  if (!('value' in cell)) return `ArrayElement::${cell.kind}`
  if (cell.kind === 'Error') return `ArrayElement::Error(make_sql_error(${cell.value.state}))`
  if (cell.kind === 'Bytea')
    return `array_element_from_bytea(make_bytea_value(${rustStringLiteral(Buffer.from(cell.value).toString('hex'))}))`
  // Translated probes take this text, and a struct literal there cannot hold a vector.
  if (cell.kind === 'Numeric')
    return `array_element_from_numeric(make_numeric_value(${rustStringLiteral(numericInputText(cell.value))}))`
  // A payload PostgreSQL never stores has no text, so it is written out.
  if (cell.kind === 'Bit')
    return bitInputStored(cell.value)
      ? `array_element_from_bit(bit_from_literal(${rustStringLiteral(bitInputText(cell.value))}))`
      : `ArrayElement::Bit(BitPayload {bytes:vec![${cell.value.bytes.join(',')}],length:${cell.value.length}})`
  if (cell.kind === 'Jsonb') {
    const nodes = cell.value.nodes.map(
      (node) =>
        `JsonbNode {${Object.entries(node)
          .map(
            ([key, value]) =>
              `${key.replace(/[A-Z]/g, (letter) => '_' + letter.toLowerCase())}:${value}`,
          )
          .join(',')}}`,
    )
    return `ArrayElement::Jsonb(JsonbPayload {characters:${rustStringLiteral(charactersText(cell.value.characters))}.chars().collect(),nodes:vec![${nodes.join(',')}],root:${cell.value.root}})`
  }
  const scalar = (value: string | number | bigint | boolean) =>
    typeof value === 'string'
      ? `${rustStringLiteral(value)}.to_owned()`
      : String(value) + (typeof value === 'bigint' ? 'i64' : '')
  const value =
    typeof cell.value === 'object'
      ? `${cellRecords[cell.kind as keyof typeof cellRecords]} {${Object.entries(cell.value)
          .map(
            ([name, value]) =>
              `${name.replace(/[A-Z]/g, (letter) => '_' + letter.toLowerCase())}:${scalar(value)}`,
          )
          .join(',')}}`
      : scalar(cell.value)
  return `ArrayElement::${cell.kind}(${value})`
}

export function rangeGoCell(cell: RangeInputCell): GoExpression {
  if (cell.kind === 'Tsquery')
    return go.composite(go.selector(go.ident('checkruntime'), 'ArrayElement'), [
      go.keyValue('Kind', go.selector(go.ident('checkruntime'), 'ArrayElementTsquery')),
      go.keyValue('Tsquery', tsqueryGoPayload(cell.value)),
    ])
  if (cell.kind === 'Tsvector')
    return go.composite(go.selector(go.ident('checkruntime'), 'ArrayElement'), [
      go.keyValue('Kind', go.selector(go.ident('checkruntime'), 'ArrayElementTsvector')),
      go.keyValue('Tsvector', tsvectorGoPayload(cell.value)),
    ])
  if (cell.kind === 'Composite') return compositeGoCell(cell)
  const runtime = (name: string) => go.selector(go.ident('checkruntime'), name)
  if (cell.kind === 'Range')
    return go.call(runtime('ArrayElementFromRange'), [rangeGoInput(cell.value)])
  if (cell.kind === 'Multirange')
    return go.call(runtime('ArrayElementFromMultirange'), [multirangeGoInput(cell.value)])
  if (cell.kind === 'Array')
    return go.call(runtime('ArrayElementFromArray'), [arrayGoInput(cell.value)])
  if (cell.kind === 'Jsonb')
    return go.composite(runtime('ArrayElement'), [
      go.keyValue('Kind', runtime('ArrayElementJsonb')),
      go.keyValue(
        'Jsonb',
        go.composite(runtime('JsonbPayload'), [
          go.keyValue(
            'Characters',
            go.call(go.slice(go.ident('rune')), [go.string(charactersText(cell.value.characters))]),
          ),
          go.keyValue(
            'Nodes',
            go.composite(
              go.slice(runtime('JsonbNode')),
              cell.value.nodes.map((node) =>
                go.composite(
                  runtime('JsonbNode'),
                  Object.entries(node).map(([key, value]) =>
                    go.keyValue(key[0]!.toUpperCase() + key.slice(1), go.number(value)),
                  ),
                ),
              ),
            ),
          ),
          go.keyValue('Root', go.number(cell.value.root)),
        ]),
      ),
    ])
  if (cell.kind === 'Bytea')
    return go.call(runtime('ArrayElementFromBytea'), [
      go.call(runtime('MakeByteaValue'), [go.string(Buffer.from(cell.value).toString('hex'))]),
    ])
  if (cell.kind === 'Numeric')
    return go.composite(runtime('ArrayElement'), [
      go.keyValue('Kind', runtime('ArrayElementNumeric')),
      go.keyValue(
        'Numeric',
        go.composite(runtime('NumericVar'), [
          go.keyValue('Sign', go.number(cell.value.sign)),
          go.keyValue('Weight', go.number(cell.value.weight)),
          go.keyValue('Dscale', go.number(cell.value.dscale)),
          go.keyValue(
            'Digits',
            go.composite(
              go.slice(go.ident('int')),
              cell.value.digits.map((digit) => go.number(digit)),
            ),
          ),
        ]),
      ),
    ])
  if (cell.kind === 'Bit')
    return go.composite(runtime('ArrayElement'), [
      go.keyValue('Kind', runtime('ArrayElementBit')),
      go.keyValue(
        'Bit',
        go.composite(runtime('BitPayload'), [
          go.keyValue(
            'Bytes',
            go.composite(
              go.slice(go.ident('byte')),
              [...cell.value.bytes].map((byte) => go.number(byte)),
            ),
          ),
          go.keyValue('Length', go.number(cell.value.length)),
        ]),
      ),
    ])
  const scalar = (value: string | number | bigint | boolean): GoExpression =>
    typeof value === 'string'
      ? go.string(value)
      : typeof value === 'boolean'
        ? go.ident(String(value))
        : go.number(value)
  return go.composite(runtime('ArrayElement'), [
    go.keyValue('Kind', runtime('ArrayElement' + cell.kind)),
    ...('value' in cell
      ? [
          go.keyValue(
            cell.kind,
            cell.kind === 'Error'
              ? go.composite(runtime('SqlError'), [
                  go.keyValue('State', go.number(cell.value.state)),
                ])
              : typeof cell.value === 'object'
                ? go.composite(
                    runtime(cellRecords[cell.kind as keyof typeof cellRecords]),
                    Object.entries(cell.value).map(([name, value]) =>
                      go.keyValue(name[0]!.toUpperCase() + name.slice(1), scalar(value)),
                    ),
                  )
                : scalar(cell.value),
          ),
        ]
      : []),
  ])
}

export type RangeInputBoundProfile = {
  typeName: string
  kind: number
  comparison: number
  canonical?: number
  missingComparison: boolean
  elementType: string
  child: number
  enumLabels: string
  enumCount: number
  fields?: { typeName: string; child: number; comparisonAvailable: boolean }[]
}

export type RangeInputPayload = {
  typeName: string
  elementType: string
  elementKind: number
  enumLabels?: string
  enumCount?: number
  boundProfile?: { nodes: RangeInputBoundProfile[] }
  support?: { comparison: number; canonical: number }
  empty: boolean
  lowerInclusive: boolean
  upperInclusive: boolean
  bounds: RangeInputCell[]
}

export function rangeRustInput(payload: RangeInputPayload): string {
  const cells = payload.bounds.map(rangeRustCell)
  const profile = (payload.boundProfile?.nodes ?? [])
    .map(
      (node) =>
        `RangeBoundProfile {type_name:${rustStringLiteral(node.typeName)}.to_owned(),kind:${node.kind},comparison:${node.comparison},canonical:${node.canonical ?? 1},missing_comparison:${node.missingComparison},element_type:${rustStringLiteral(node.elementType)}.to_owned(),child:${node.child},enum_labels:${rustStringLiteral(node.enumLabels)}.to_owned(),enum_count:${node.enumCount},fields:vec![${(node.fields ?? []).map((field) => `RangeBoundField {type_name:${rustStringLiteral(field.typeName)}.to_owned(),child:${field.child},comparison_available:${field.comparisonAvailable}}`).join(',')}]}`,
    )
    .join(',')
  return `make_coerced_range_value(RangePayload {bound_profile:RangeBoundContext {nodes:vec![${profile}]},enum_labels:${rustStringLiteral(payload.enumLabels ?? '')}.to_owned(),enum_count:${payload.enumCount ?? -1},type_name:${rustStringLiteral(payload.typeName)}.to_owned(),element_type:${rustStringLiteral(payload.elementType)}.to_owned(),element_kind:${payload.elementKind},support:${payload.support ? `RangeSupport {comparison:${payload.support.comparison},canonical:${payload.support.canonical}}` : `range_builtin_support(${rustStringLiteral(payload.typeName)},${rustStringLiteral(payload.elementType)},${payload.elementKind})`},empty:${payload.empty},lower_inclusive:${payload.lowerInclusive},upper_inclusive:${payload.upperInclusive},bounds:vec![${cells.join(',')}]})`
}

export function rangeGoInput(payload: RangeInputPayload): GoExpression {
  const runtime = (name: string) => go.selector(go.ident('checkruntime'), name)
  return go.call(runtime('MakeCoercedRangeValue'), [
    go.composite(runtime('RangePayload'), [
      go.keyValue('TypeName', go.string(payload.typeName)),
      go.keyValue('ElementType', go.string(payload.elementType)),
      go.keyValue('ElementKind', go.number(payload.elementKind)),
      go.keyValue('EnumLabels', go.string(payload.enumLabels ?? '')),
      go.keyValue('EnumCount', go.number(payload.enumCount ?? -1)),
      go.keyValue(
        'BoundProfile',
        go.composite(runtime('RangeBoundContext'), [
          go.keyValue(
            'Nodes',
            go.composite(
              go.slice(runtime('RangeBoundProfile')),
              (payload.boundProfile?.nodes ?? []).map((node) =>
                go.composite(runtime('RangeBoundProfile'), [
                  go.keyValue('TypeName', go.string(node.typeName)),
                  go.keyValue('Kind', go.number(node.kind)),
                  go.keyValue('Comparison', go.number(node.comparison)),
                  go.keyValue('Canonical', go.number(node.canonical ?? 1)),
                  go.keyValue('MissingComparison', go.ident(String(node.missingComparison))),
                  go.keyValue('ElementType', go.string(node.elementType)),
                  go.keyValue('Child', go.number(node.child)),
                  go.keyValue('EnumLabels', go.string(node.enumLabels)),
                  go.keyValue('EnumCount', go.number(node.enumCount)),
                  go.keyValue(
                    'Fields',
                    go.composite(
                      go.slice(runtime('RangeBoundField')),
                      (node.fields ?? []).map((field) =>
                        go.composite(runtime('RangeBoundField'), [
                          go.keyValue('TypeName', go.string(field.typeName)),
                          go.keyValue('Child', go.number(field.child)),
                          go.keyValue(
                            'ComparisonAvailable',
                            go.ident(String(field.comparisonAvailable)),
                          ),
                        ]),
                      ),
                    ),
                  ),
                ]),
              ),
            ),
          ),
        ]),
      ),
      go.keyValue(
        'Support',
        payload.support
          ? go.composite(runtime('RangeSupport'), [
              go.keyValue('Comparison', go.number(payload.support.comparison)),
              go.keyValue('Canonical', go.number(payload.support.canonical)),
            ])
          : go.call(runtime('RangeBuiltinSupport'), [
              go.string(payload.typeName),
              go.string(payload.elementType),
              go.number(payload.elementKind),
            ]),
      ),
      go.keyValue('Empty', go.ident(String(payload.empty))),
      go.keyValue('LowerInclusive', go.ident(String(payload.lowerInclusive))),
      go.keyValue('UpperInclusive', go.ident(String(payload.upperInclusive))),
      go.keyValue(
        'Bounds',
        go.composite(go.slice(runtime('ArrayElement')), payload.bounds.map(rangeGoCell)),
      ),
    ]),
  ])
}

export type RangeSupportFactory = {
  rangeBuiltinSupport(
    typeName: string,
    elementType: string,
    kind: number,
  ): { comparison: number; canonical: number }
}

export function rangeTypescriptInput(payload: RangeInputPayload, runtime: RangeSupportFactory) {
  return {
    ...payload,
    bounds: payload.bounds.map((cell): RangeInputCell =>
      cell.kind === 'Composite'
        ? { kind: 'Composite', value: compositeTypescriptInput(cell.value, runtime) }
        : cell.kind === 'Range'
          ? { kind: 'Range', value: rangeTypescriptInput(cell.value, runtime) }
          : cell.kind === 'Multirange'
            ? { kind: 'Multirange', value: multirangeTypescriptInput(cell.value, runtime) }
            : cell.kind === 'Array'
              ? { kind: 'Array', value: arrayTypescriptInput(cell.value, runtime) }
              : cell,
    ),
    enumLabels: payload.enumLabels ?? '',
    enumCount: payload.enumCount ?? -1,
    boundProfile: {
      nodes: (payload.boundProfile?.nodes ?? []).map((node) => ({
        ...node,
        canonical: node.canonical ?? 1,
        fields: (node.fields ?? []).map((field) => ({ ...field })),
      })),
    },
    support:
      payload.support ??
      runtime.rangeBuiltinSupport(payload.typeName, payload.elementType, payload.elementKind),
  }
}
