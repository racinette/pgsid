import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { typescriptRuntimeName } from '../../../tools/check-transpiler/typescript/split.js'
import { arrayElementComparison } from './check-array-types.js'
import { checkRustAssetUrl } from './check-rust-assets.js'
import { checkRustRuntimeParameters } from './check-trigonometry-context.js'
import { isNullCountCallable } from '../../sql-semantics/null-count-callables.js'
import { caseBoundExpression } from './check-rust-constants.js'
import { isRecordComparison, recordComparisonLayouts } from './check-record-comparison.js'
import { rangeTypeProfile, multirangeTypeProfile } from '../../sql-semantics/range-profiles.js'
import {
  isTextOrderingCallable,
  isTextCasingCallable,
  supportsTextCallableCollation,
} from '../../sql-semantics/collation.js'
import {
  nativeHashContext,
  isArrayHash,
  isRangeHash,
  isMultirangeHash,
  rangeHashSupport,
} from './check-hash-context.js'
import { characterEncodingContext } from './check-character-context.js'
import { callableIdentity } from '../../postgres/builtins/catalog.js'
import {
  builtinBtreeComparisons,
  builtinCallable,
  builtinCallables,
  builtinCast,
  builtinCastLengthCoercion,
  builtinMetadata,
  builtinTypeComparison,
  builtinTypeResolution,
} from '../../postgres/builtins/inventory.js'
import {
  capturedEnumSupport,
  catalogScalarType,
  arrayElementBaseType,
  type SqlCallableExpression,
} from '../../sql-semantics/expressions.js'
import type { EvalExpression } from '../../sql-semantics/eval-expressions.js'

const scalarComparisons = new Set<string>()
const arrayComparisons = new Set<string>()
const scalarPairs = new Set<string>()
const arrayPairs = new Set<string>()
const operators = builtinCallables().filter((item) => item.kind === 'operator')
for (const item of operators) {
  const signature = callableIdentity(item)
  const support = builtinBtreeComparisons(signature)
  if (!support.length) continue
  const array = item.args.every((type) => type === 'pg_catalog.anyarray')
  if (
    !array &&
    !item.args.every(
      (type) =>
        type === 'pg_catalog.anyenum' ||
        (catalogScalarType(type) !== null && !catalogScalarType(type)!.startsWith('array:')),
    )
  )
    continue
  const target = array ? arrayComparisons : scalarComparisons
  for (const name of [signature, item.implementation, ...support.map((entry) => entry.comparator)])
    if (name) target.add(name)
  if (item.name === '=') (array ? arrayPairs : scalarPairs).add(item.args.join(','))
}
for (const item of operators) {
  if (!['<>', '!='].includes(item.name)) continue
  const key = item.args.join(',')
  const target = scalarPairs.has(key)
    ? scalarComparisons
    : arrayPairs.has(key)
      ? arrayComparisons
      : null
  if (target) {
    target.add(callableIdentity(item))
    target.add(item.implementation)
  }
}
const arrayMetadata = new Set<string>()
const arrayBuckets = new Set<string>()
const enumSupport = new Map<string, string>()
for (const item of builtinCallables()) {
  if (capturedEnumSupport(item)) enumSupport.set(callableIdentity(item), item.name)
  if (
    item.kind === 'function' &&
    item.schema === 'pg_catalog' &&
    item.name === 'width_bucket' &&
    item.strict &&
    item.volatility === 'i' &&
    !item.returnsSet &&
    item.args.length === 2 &&
    item.args[0] === 'pg_catalog.anycompatible' &&
    item.args[1] === 'pg_catalog.anycompatiblearray' &&
    item.result === 'pg_catalog.int4'
  )
    arrayBuckets.add(callableIdentity(item))
  if (
    item.kind !== 'function' ||
    item.schema !== 'pg_catalog' ||
    !item.strict ||
    item.volatility !== 'i' ||
    item.returnsSet ||
    item.args[0] !== 'pg_catalog.anyarray'
  )
    continue
  if (
    ['array_larger', 'array_smaller'].includes(item.name) &&
    item.args.length === 2 &&
    item.args[1] === 'pg_catalog.anyarray' &&
    item.result === 'pg_catalog.anyarray'
  )
    arrayComparisons.add(callableIdentity(item))
  if (
    (['array_dims', 'array_ndims', 'cardinality'].includes(item.name) && item.args.length === 1) ||
    (['array_length', 'array_lower', 'array_upper'].includes(item.name) &&
      item.args.length === 2 &&
      item.args[1] === 'pg_catalog.int4')
  )
    arrayMetadata.add(callableIdentity(item))
}
const widths: Readonly<Record<string, number>> = {
  'pg_catalog.int2': 16,
  'pg_catalog.int4': 32,
  'pg_catalog.int8': 64,
}
const typeOf = (node: EvalExpression): string =>
  node.kind === 'certain' ? node.expression.type : node.kind === 'call' ? node.call.type : node.type
const orderedElement = (type: string): boolean => {
  if (!type.startsWith('array:')) return false
  let element = arrayElementBaseType(type.slice(6))
  while (element.startsWith('array:')) element = arrayElementBaseType(element.slice(6))
  return (
    builtinTypeComparison(element.startsWith('enum:') ? 'pg_catalog.anyenum' : element)
      ?.btreeClass != null
  )
}
// The settings a value's possible failures turn on, one absent being not known.
export type ValidityContext = {
  serverEncoding?: 'UTF8' | 'SQL_ASCII' | 'LATIN1'
  defaultCollation?: 'C'
  maxIdentifierBytes?: number
}
export function rustCallCanFail(
  call: SqlCallableExpression,
  types: readonly string[],
  context: ValidityContext = {},
): boolean {
  if (call.kind === 'cast' && call.signature === null) return false
  if (!call.signature) return true
  if (nativeHashContext(builtinMetadata(call.signature))) return false
  // The enum hashes hash the label's OID, seeded or not, which no OID or seed makes fail.
  const enumHashes = builtinTypeComparison('pg_catalog.anyenum')
  if (call.signature === enumHashes?.hash || call.signature === enumHashes?.hashExtended)
    return false
  const hash = builtinMetadata(call.signature)
  const boundary = hash.kind === 'operator' ? builtinMetadata(hash.implementation) : hash
  if (isNullCountCallable(boundary)) return false
  if (
    boundary.kind === 'function' &&
    boundary.schema === 'pg_catalog' &&
    boundary.strict &&
    boundary.volatility === 'i' &&
    !boundary.returnsSet &&
    ((boundary.name === 'hash_aclitem' &&
      boundary.args.join(',') === 'pg_catalog.aclitem' &&
      boundary.result === 'pg_catalog.int4') ||
      (boundary.name === 'hash_aclitem_extended' &&
        boundary.args.join(',') === 'pg_catalog.aclitem,pg_catalog.int8' &&
        boundary.result === 'pg_catalog.int8'))
  )
    return false
  if (isRecordComparison(boundary)) {
    const left = recordComparisonLayouts(types[0] ?? ''),
      right = recordComparisonLayouts(types[1] ?? '')
    if (!left?.length || !right?.length) return true
    const equality = ['record_eq', 'record_ne'].includes(boundary.name)
    return left.some((a) =>
      right.some(
        (b) =>
          a.fields.length !== b.fields.length ||
          a.fields.some((field, index) => {
            const other = b.fields[index]!,
              first = field.support,
              second = other.support,
              selected = equality ? first?.equalityImplementation : first?.comparator,
              counterpart = equality ? second?.equalityImplementation : second?.comparator
            if (
              field.identity !== other.identity ||
              !selected ||
              selected !== counterpart ||
              !(equality
                ? first?.equalityAvailable && second?.equalityAvailable
                : first?.comparisonAvailable && second?.comparisonAvailable) ||
              !scalarComparisons.has(selected)
            )
              return true
            const scalar = builtinMetadata(selected),
              text = scalar.args.some((type) =>
                [
                  'pg_catalog.text',
                  'pg_catalog."varchar"',
                  'pg_catalog.bpchar',
                  'pg_catalog.name',
                ].includes(type),
              ),
              collation =
                field.collation === 'default'
                  ? (context.defaultCollation ?? 'deterministic')
                  : field.collation,
              otherCollation =
                other.collation === 'default'
                  ? (context.defaultCollation ?? 'deterministic')
                  : other.collation
            return (
              text &&
              (field.collationIdentity !== other.collationIdentity ||
                !supportsTextCallableCollation(selected, collation) ||
                !supportsTextCallableCollation(selected, otherCollation))
            )
          }),
      ),
    )
  }
  if (
    boundary.kind === 'function' &&
    boundary.schema === 'pg_catalog' &&
    boundary.strict &&
    boundary.volatility === 'i' &&
    !boundary.returnsSet &&
    types.length === boundary.args.length &&
    ((boundary.name === 'strip' &&
      boundary.args.join(',') === 'pg_catalog.tsvector' &&
      boundary.result === 'pg_catalog.tsvector') ||
      (boundary.result === 'pg_catalog.bool' &&
        ((boundary.name === 'ts_match_vq' &&
          boundary.args.join(',') === 'pg_catalog.tsvector,pg_catalog.tsquery') ||
          (boundary.name === 'ts_match_qv' &&
            boundary.args.join(',') === 'pg_catalog.tsquery,pg_catalog.tsvector'))))
  )
    return false
  if (
    boundary.kind === 'function' &&
    boundary.schema === 'pg_catalog' &&
    boundary.strict &&
    boundary.volatility === 'i' &&
    !boundary.returnsSet &&
    types.length === boundary.args.length &&
    ((boundary.result === 'pg_catalog.bool' &&
      boundary.args.join(',') === 'pg_catalog.polygon,pg_catalog.polygon' &&
      [
        'poly_left',
        'poly_overleft',
        'poly_right',
        'poly_overright',
        'poly_below',
        'poly_overbelow',
        'poly_above',
        'poly_overabove',
      ].includes(boundary.name)) ||
      (boundary.name === 'spg_poly_quad_compress' &&
        boundary.args.join(',') === 'pg_catalog.polygon' &&
        boundary.result === 'pg_catalog.box'))
  )
    return false
  if (isRangeHash(hash) || isMultirangeHash(hash)) {
    const range = isMultirangeHash(hash)
      ? multirangeTypeProfile(types[0] ?? '')
      : rangeTypeProfile(types[0] ?? '')
    if (range && rangeHashSupport(range, hash.args.length === 2).safe) return false
  }
  if (
    hash.kind === 'function' &&
    hash.schema === 'pg_catalog' &&
    hash.strict &&
    hash.volatility === 'i' &&
    !hash.returnsSet &&
    hash.args.length === 1 &&
    types.length === 1
  ) {
    const inputType = hash.args[0]
    const bitSend =
      hash.result === 'pg_catalog.bytea' &&
      ((hash.name === 'bit_send' && inputType === 'pg_catalog."bit"') ||
        (hash.name === 'varbit_send' && inputType === 'pg_catalog.varbit'))
    const networkSend =
      hash.result === 'pg_catalog.bytea' &&
      ((hash.name === 'inet_send' && inputType === 'pg_catalog.inet') ||
        (hash.name === 'cidr_send' && inputType === 'pg_catalog.cidr'))
    const bitCount =
      hash.name === 'bit_count' &&
      hash.result === 'pg_catalog.int8' &&
      ['pg_catalog."bit"', 'pg_catalog.bytea'].includes(inputType!)
    const numericSend =
      hash.name === 'numeric_send' &&
      inputType === 'pg_catalog."numeric"' &&
      hash.result === 'pg_catalog.bytea'
    const ascii = characterEncodingContext(hash) === 'ascii' && context.serverEncoding === 'UTF8'
    const uuidTimestamp =
      hash.name === 'uuid_extract_timestamp' &&
      inputType === 'pg_catalog.uuid' &&
      hash.result === 'pg_catalog.timestamptz'
    const md5 =
      hash.name === 'md5' &&
      hash.result === 'pg_catalog.text' &&
      (inputType === 'pg_catalog.bytea' || inputType === 'pg_catalog.text')
    const sha2 =
      ['sha224', 'sha256', 'sha384', 'sha512'].includes(hash.name) &&
      inputType === 'pg_catalog.bytea' &&
      hash.result === 'pg_catalog.bytea'
    if (bitSend || networkSend || bitCount || numericSend || ascii || uuidTimestamp || md5 || sha2)
      return false
  }
  if (isArrayHash(hash) && types[0]?.startsWith('array:')) {
    let current = types[0]
    let safe = true
    while (current.startsWith('array:')) {
      const element = current.slice(6),
        support = arrayElementComparison(element),
        signature = hash.args.length === 1 ? support?.hash : support?.hashExtended,
        metadata = signature ? builtinCallable(signature) : null
      if (
        !metadata ||
        !(isArrayHash(metadata) || isRangeHash(metadata) || isMultirangeHash(metadata))
      )
        safe = false
      current = arrayElementBaseType(element)
    }
    const range = rangeTypeProfile(current) ?? multirangeTypeProfile(current)
    if (range) {
      return !(safe && rangeHashSupport(range, hash.args.length === 2).safe)
    }
    let element = arrayElementBaseType(types[0].slice(6))
    while (element.startsWith('array:')) element = arrayElementBaseType(element.slice(6))
    const support = builtinTypeComparison(
      element.startsWith('enum:') ? 'pg_catalog.anyenum' : element,
    )
    const signature = hash.args.length === 1 ? support?.hash : support?.hashExtended
    if (signature) {
      const fn = builtinMetadata(signature)
      if (
        !['pg_catalog.text', 'pg_catalog.bpchar', 'pg_catalog.name'].includes(fn.args[0] ?? '') ||
        (call.kind !== 'cast' && call.collationDefault) ||
        supportsTextCallableCollation(signature, call.kind === 'cast' ? undefined : call.collation)
      )
        return false
    }
  }

  const enumFunction = enumSupport.get(call.signature)
  if (
    enumFunction &&
    (enumFunction === 'enum_range' ||
      (call.kind !== 'cast' && call.enum && call.enum.values.length > 0))
  )
    return false
  if (
    scalarComparisons.has(call.signature) ||
    isTextOrderingCallable(call.signature) ||
    isTextCasingCallable(call.signature) ||
    arrayMetadata.has(call.signature)
  )
    return false
  if (arrayComparisons.has(call.signature) && types.every(orderedElement)) return false
  if (types.length !== 1) return true
  const from = types[0]!,
    to = call.type,
    cast = builtinCast(from, to)
  if (cast?.implementation !== call.signature) return true
  if (builtinTypeResolution(to)?.category === 'S') return false
  if (widths[from] && widths[to] && widths[from]! <= widths[to]!) return false
  if (
    widths[from] &&
    ['pg_catalog."numeric"', 'pg_catalog.float4', 'pg_catalog.float8'].includes(to)
  )
    return false
  if (from === 'pg_catalog.float4' && to === 'pg_catalog.float8') return false
  if (
    (from === 'pg_catalog.bool' && to === 'pg_catalog.int4') ||
    (from === 'pg_catalog.int4' && to === 'pg_catalog.bool')
  )
    return false
  return true
}

export function rustArrayCastAlwaysValid(
  node: Extract<EvalExpression, { kind: 'array-coerce' }>,
  context: ValidityContext = {},
): boolean {
  const length = builtinCastLengthCoercion(
    node.elementType,
    node.conversion.signature,
    node.modifier,
  )
  // A "char" holds any byte, which its conversion to a character type keeps unchecked; a length
  // coercion after it reads the byte as a character, and fails where it begins none.
  if (length !== null && node.sourceElementType === 'pg_catalog."char"') return false
  return (
    elementConversionAlwaysValid(node, context) &&
    (length === null ||
      elementConversionAlwaysValid(
        {
          ...node,
          sourceElementType: node.elementType,
          conversion: { kind: 'cast', signature: length, type: node.elementType },
        },
        context,
      ))
  )
}

function elementConversionAlwaysValid(
  node: Extract<EvalExpression, { kind: 'array-coerce' }>,
  context: ValidityContext,
): boolean {
  const from = node.sourceElementType,
    to = node.elementType
  // A character type's length coercion rejects a longer value unless the cast is explicit.
  if (
    from === to &&
    ['pg_catalog."varchar"', 'pg_catalog.bpchar'].includes(to) &&
    !node.explicit &&
    node.modifier >= 0
  )
    return false
  if (!rustCallCanFail(node.conversion, [from], context)) return true
  // Integer-to-bit casts size their result to any modifier, while the bit length coercions reject a
  // mismatched length unless the cast is explicit or the modifier sets no length.
  if (
    node.modifier >= -1 &&
    ['pg_catalog."bit"', 'pg_catalog.varbit'].includes(to) &&
    (['pg_catalog.int4', 'pg_catalog.int8'].includes(from) ||
      (['pg_catalog."bit"', 'pg_catalog.varbit'].includes(from) &&
        (node.explicit || node.modifier <= 0)))
  )
    return true
  // Rounding a time or a finite timestamp to a precision keeps it in range.
  if (
    from === to &&
    [
      'pg_catalog."time"',
      'pg_catalog.timetz',
      'pg_catalog."timestamp"',
      'pg_catalog.timestamptz',
    ].includes(to)
  )
    return true
  return (
    (from === 'pg_catalog.money' && to === 'pg_catalog."numeric"') ||
    (from === 'pg_catalog."time"' && to === 'pg_catalog.timetz') ||
    (from === 'pg_catalog.timestamptz' && ['pg_catalog."time"', 'pg_catalog.timetz'].includes(to))
  )
}

const zeroOrNonfiniteFloat = (node: EvalExpression): boolean => {
  if (
    node.kind === 'certain' &&
    node.expression.kind === 'float' &&
    node.expression.type === 'pg_catalog.float8'
  ) {
    const bits = node.expression.bits
    if (bits === null) return false
    const magnitude = BigInt('0x' + bits) & 0x7fffffffffffffffn
    return magnitude === 0n || (magnitude & 0x7ff0000000000000n) === 0x7ff0000000000000n
  }
  return (
    node.kind === 'text-to-float' &&
    node.type === 'pg_catalog.float8' &&
    node.operand.kind === 'certain' &&
    node.operand.expression.kind === 'text' &&
    node.operand.expression.value !== null &&
    /^[\t\n\v\f\r ]*[+-]?(?:nan|inf(?:inity)?|(?:0+(?:\.0*)?|\.0+)(?:e[+-]?\d+)?)[\t\n\v\f\r ]*$/i.test(
      node.operand.expression.value,
    )
  )
}
const safePathTranslation = (node: Extract<EvalExpression, { kind: 'call' }>): boolean => {
  if (!node.call.signature || node.operands.length !== 2) return false
  const metadata = builtinMetadata(node.call.signature)
  const implementation =
    metadata.kind === 'operator' ? builtinMetadata(metadata.implementation) : metadata
  if (
    implementation.kind !== 'function' ||
    implementation.schema !== 'pg_catalog' ||
    !implementation.strict ||
    implementation.volatility !== 'i' ||
    implementation.returnsSet ||
    !['path_add_pt', 'path_sub_pt'].includes(implementation.name) ||
    implementation.result !== 'pg_catalog.path' ||
    implementation.args.join(',') !== 'pg_catalog.path,pg_catalog.point'
  )
    return false
  const vector = node.operands[1]!
  if (vector.kind !== 'call' || !vector.call.signature || vector.operands.length !== 2) return false
  const point = builtinMetadata(vector.call.signature)
  return (
    point.kind === 'function' &&
    point.schema === 'pg_catalog' &&
    point.name === 'point' &&
    point.strict &&
    point.volatility === 'i' &&
    !point.returnsSet &&
    point.result === 'pg_catalog.point' &&
    point.args.join(',') === 'pg_catalog.float8,pg_catalog.float8' &&
    vector.operands.every(zeroOrNonfiniteFloat)
  )
}

const safeFloatEncoding = (node: Extract<EvalExpression, { kind: 'call' }>): boolean => {
  if (!node.call.signature || node.operands.length !== 2) return false
  const metadata = builtinMetadata(node.call.signature)
  const [input, format] = node.operands
  if (
    metadata.kind !== 'function' ||
    metadata.schema !== 'pg_catalog' ||
    metadata.name !== 'encode' ||
    !metadata.strict ||
    metadata.volatility !== 'i' ||
    metadata.returnsSet ||
    metadata.args.join(',') !== 'pg_catalog.bytea,pg_catalog.text' ||
    metadata.result !== 'pg_catalog.text' ||
    input?.kind !== 'call' ||
    !input.call.signature ||
    format?.kind !== 'certain' ||
    format.expression.kind !== 'text' ||
    format.expression.value === null ||
    !['hex', 'base64', 'escape'].includes(format.expression.value.toLowerCase())
  )
    return false
  const send = builtinMetadata(input.call.signature)
  return (
    send.kind === 'function' &&
    send.schema === 'pg_catalog' &&
    send.strict &&
    send.volatility === 'i' &&
    !send.returnsSet &&
    send.result === 'pg_catalog.bytea' &&
    send.args.length === 1 &&
    ((send.name === 'float4send' && send.args[0] === 'pg_catalog.float4') ||
      (send.name === 'float8send' && send.args[0] === 'pg_catalog.float8'))
  )
}

type Probe = { readonly kind: string }
const load = createRequire(import.meta.url)
const runtime = () =>
  load(fileURLToPath(checkRustAssetUrl('check-evaluation/checkruntime/runtime.js'))) as {
    makeTextValue: (text: string) => unknown
    makeDateValue: (value: number) => unknown
    makeStoredDateValue: (value: number) => unknown
  }
const operations = () =>
  load(fileURLToPath(checkRustAssetUrl('check-evaluation/pg_catalog/operations.js'))) as Record<
    string,
    (...values: unknown[]) => Probe
  >
// The packaged evaluator's function for a builtin with the runtime parameters the context
// supplies, or null where it needs one the context does not supply.
function packagedCallable(
  metadata: { readonly rustName: string; readonly args: readonly string[] },
  context: ValidityContext,
): { readonly call: (...values: unknown[]) => Probe; readonly key: string } | null {
  const parameters = checkRustRuntimeParameters(metadata.rustName)
    .slice(metadata.args.length)
    .map((parameter) =>
      parameter === 'identifier_limit'
        ? (context.maxIdentifierBytes ?? -1)
        : parameter === 'identifier_utf8'
          ? context.serverEncoding === 'UTF8'
          : undefined,
    )
  if (parameters.includes(undefined)) return null
  const run = operations()[typescriptRuntimeName(metadata.rustName)]
  if (typeof run !== 'function')
    throw new Error(`The evaluator has no function ${metadata.rustName}.`)
  return {
    call: (...values) => run(...values, ...parameters),
    key: JSON.stringify([metadata.rustName, parameters]),
  }
}
// The dates a value of type date holds, as the evaluator stores them: DATEVAL_NOBEGIN and
// DATEVAL_NOEND, the infinities, and the finite days from a week before the first IS_VALID_DATE
// takes, which covers the local day timestamptz_date gives for the least timestamp in any zone,
// to the day before DATE_END_JULIAN.
const dateInfinities = [-2147483648, 2147483647] as const
const finiteDateEnds = [-2451552, 2145031948] as const
const probes = new Map<string, Probe>()
// What the packaged evaluator computes for extract(text, date) with a constant unit over each of
// the given dates, or null where the node is not such a call or a runtime parameter is one this
// does not supply.
function dateFieldAt(
  node: EvalExpression,
  context: ValidityContext,
  dates: readonly number[],
): Probe[] | null {
  if (node.kind !== 'call' || node.call.signature === null || node.operands.length !== 2)
    return null
  const metadata = builtinCallable(node.call.signature),
    unit = node.operands[0]!
  if (
    metadata?.kind !== 'function' ||
    metadata.schema !== 'pg_catalog' ||
    metadata.name !== 'extract' ||
    !metadata.strict ||
    metadata.volatility !== 'i' ||
    metadata.returnsSet ||
    metadata.args.join(',') !== 'pg_catalog.text,pg_catalog.date' ||
    unit.kind !== 'certain' ||
    unit.expression.kind !== 'text' ||
    typeof unit.expression.value !== 'string'
  )
    return null
  const extract = packagedCallable(metadata, context)
  if (extract === null) return null
  const text = unit.expression.value
  return dates.map((date) => {
    const key = JSON.stringify([extract.key, text, date])
    let probe = probes.get(key)
    if (probe === undefined) {
      const values = runtime()
      probe = extract.call(values.makeTextValue(text), values.makeStoredDateValue(date))
      probes.set(key, probe)
    }
    return probe
  })
}
// What extract(text, date) gives an infinite date for a constant unit: the kind of its result.
// extract_date accepts or refuses a unit alike for every date, finite or not, so an infinite date
// tells whether the call can fail.
function dateFieldAtInfinity(node: EvalExpression, context: ValidityContext): string | null {
  return dateFieldAt(node, context, [dateInfinities[1]])?.[0]?.kind ?? null
}
// Whether a date is finite whatever the row and the session: CURRENT_DATE is the day
// GetSQLCurrentDate builds from the transaction's start, which is a finite timestamp.
const finiteDate = (node: EvalExpression): boolean =>
  node.kind === 'session-value' && node.operation === 'current_date'
// A cast of numeric to an integer type over an extract of a date by a unit it accepts cannot fail
// where no date the operand may hold gives a value the cast refuses. extract_date gives NULL for
// an infinite date only for its oscillating units (day, month, quarter, week, dow, isodow, doy),
// each a position in the calendar no greater than 366 for a finite date. Its other units (year,
// decade, century, millennium, julian, isoyear, epoch) give an infinity of the date's sign, and
// for a finite date a value that never decreases as the date grows, so the values between those
// at the least and the greatest finite date are all there are; the cast refuses an infinity and
// every value outside its type's range, and takes every integer within it.
function dateFieldCast(
  node: Extract<EvalExpression, { kind: 'call' }>,
  context: ValidityContext,
): boolean {
  const to = node.call.type
  if (
    node.call.signature === null ||
    node.operands.length !== 1 ||
    widths[to] === undefined ||
    builtinCast('pg_catalog."numeric"', to)?.implementation !== node.call.signature
  )
    return false
  const extract = node.operands[0]!
  const atInfinity = dateFieldAtInfinity(extract, context)
  if (atInfinity === 'Null') return true
  if (atInfinity !== 'Value' || extract.kind !== 'call') return false
  const metadata = builtinCallable(node.call.signature)
  const cast = metadata?.kind === 'function' ? packagedCallable(metadata, context) : null
  const dates = finiteDate(extract.operands[1]!)
    ? finiteDateEnds
    : [...finiteDateEnds, ...dateInfinities]
  const fields = dateFieldAt(extract, context, dates)
  return (
    cast !== null &&
    fields !== null &&
    fields.every((field) => field.kind === 'Value' && cast.call(field).kind === 'Value')
  )
}

// Stored expressions spell constants as typed text, so an explicit-cast flag arrives either as a
// boolean or as text that boolin reads as true: surrounding ASCII whitespace, then any case of a
// prefix of true or yes, on, or 1.
const booleanTrueText = new Set(['t', 'tr', 'tru', 'true', 'y', 'ye', 'yes', 'on', '1'])
function literalTrue(node: EvalExpression | undefined): boolean {
  if (node?.kind === 'certain')
    return node.expression.kind === 'boolean' && node.expression.value === true
  if (
    node?.kind !== 'text-to-boolean' ||
    node.literal !== true ||
    node.operand.kind !== 'certain' ||
    node.operand.expression.kind !== 'text' ||
    typeof node.operand.expression.value !== 'string'
  )
    return false
  const text = node.operand.expression.value
    .replace(/^[ \t\n\v\f\r]+|[ \t\n\v\f\r]+$/gu, '')
    .replace(/[A-Z]/gu, (letter) => letter.toLowerCase())
  return booleanTrueText.has(text)
}

export function rustScalarOwnCanFail(node: EvalExpression, context: ValidityContext = {}): boolean {
  switch (node.kind) {
    case 'xml-constructor':
      return node.operation === 'pi' || node.operation === 'element' || node.operation === 'forest'
    case 'xml-operation':
      return (
        node.operation === 'parse' || node.operation === 'cast' || node.operation === 'serialize'
      )
    case 'captured-range-call':
      return true
    // Computed under other settings, the operand stands as one computation: none of its parts is
    // computed apart from it.
    case 'routine-settings':
    case 'caller-settings':
      return rustExpressionCanFail(node.operand, context)
    // An error the server raises while it parses, which only the whole value raises.
    case 'check':
      return node.expression.kind === 'parse-error'
    // Reading the transaction's date or time cannot fail, nor can a constant the server holds.
    case 'session-value':
      return false
    case 'uncertain':
      return node.literal !== true
    case 'array-domain-coerce':
      return true
    case 'domain-cast':
      return node.notNull || node.checks.length > 0
    case 'composite-coerce':
      return node.mapping === null
    case 'input':
    case 'range-constant':
    case 'multirange-constant':
    case 'composite-null':
    case 'composite-constructor':
    case 'composite-field':
    case 'input-null-test':
    case 'certain':
    case 'case':
    case 'coalesce':
    case 'boolean-logic':
    case 'array-to-text':
    case 'clock-to-text':
    case 'uuid-to-text':
    case 'mac-to-text':
    case 'bit-to-text':
    case 'refcursor-text-coercion':
    case 'array-subscript':
      return false
    case 'null-test': {
      const row = node.operand
      return (
        !node.datum &&
        row.kind === 'composite-constructor' &&
        (row.physical?.discarded.some((index) =>
          rustExpressionCanFail(row.physical!.operands[index], context),
        ) ??
          false)
      )
    }
    case 'io-to-text':
      return ['pg_catalog.int2vector', 'pg_catalog.oidvector', 'pg_catalog.bytea'].includes(
        typeOf(node.operand),
      )
    case 'call': {
      if (safePathTranslation(node) || safeFloatEncoding(node)) return false
      if (dateFieldCast(node, context)) return false
      // An extract of a date by a unit it accepts, which no date makes fail.
      const field = dateFieldAtInfinity(node, context)
      if (field === 'Null' || field === 'Value') return false
      if (node.call.signature !== null && node.operands.length === 2) {
        const callable = builtinMetadata(node.call.signature)
        const weight = node.operands[1]
        if (
          callable.kind === 'function' &&
          callable.schema === 'pg_catalog' &&
          callable.name === 'setweight' &&
          callable.strict &&
          callable.volatility === 'i' &&
          !callable.returnsSet &&
          callable.args.join(',') === 'pg_catalog.tsvector,pg_catalog."char"' &&
          callable.result === 'pg_catalog.tsvector' &&
          weight?.kind === 'certain' &&
          weight.expression.kind === 'internal-char' &&
          ['A', 'B', 'C', 'D', 'a', 'b', 'c', 'd'].includes(
            weight.expression.byte === undefined
              ? (weight.expression.value ?? '')
              : String.fromCharCode(weight.expression.byte),
          )
        )
          return false
      }
      if (node.call.signature !== null && node.operands.length === 3) {
        const callable = builtinMetadata(node.call.signature)
        const explicit = node.operands[2]
        if (
          callable.kind === 'function' &&
          callable.schema === 'pg_catalog' &&
          callable.name === 'varchar' &&
          callable.args.join(',') === 'pg_catalog."varchar",pg_catalog.int4,pg_catalog.bool' &&
          callable.result === 'pg_catalog."varchar"' &&
          literalTrue(explicit)
        )
          return false
      }
      const thresholds = node.operands[1]
      if (
        node.call.signature &&
        arrayBuckets.has(node.call.signature) &&
        thresholds?.kind === 'array-constructor' &&
        !thresholds.multidimensional &&
        (thresholds.dimensions?.length ?? 1) <= 1 &&
        orderedElement(thresholds.type) &&
        thresholds.operands.every(
          (element) =>
            element.kind === 'certain' &&
            (('value' in element.expression && element.expression.value !== null) ||
              ('bits' in element.expression && element.expression.bits !== null)),
        )
      )
        return false
      return rustCallCanFail(node.call, node.operands.map(typeOf), context)
    }
    case 'array-constructor':
      return node.multidimensional
    case 'array-io-coerce':
      return !(
        builtinTypeResolution(node.elementType)?.category === 'S' ||
        (node.sourceElementType === 'pg_catalog.jsonb' && node.elementType === 'pg_catalog."json"')
      )
    case 'array-coerce':
      return !rustArrayCastAlwaysValid(node, context)
    case 'distinct':
    case 'nullif':
      return rustCallCanFail(node.comparison, node.operands.map(typeOf), context)
    case 'minmax':
      return rustCallCanFail(node.comparison, [node.type, node.type], context)
    case 'membership':
      return rustCallCanFail(node.comparison, [typeOf(node.subject), typeOf(node.subject)], context)
    case 'array-quantifier':
      return rustCallCanFail(node.comparison, [typeOf(node.operands[0]), node.elementType], context)
    case 'row-compare':
      return node.pairs.some((pair) =>
        rustCallCanFail(pair.comparison, pair.operands.map(typeOf), context),
      )
    default:
      return true
  }
}
const children = [
  'operand',
  'operands',
  'expression',
  'scrutinee',
  'branches',
  'when',
  'then',
  'otherwise',
  'subject',
  'groups',
  'pairs',
  'upper',
  'lower',
]
const record = (node: unknown): Record<string, unknown> | null =>
  node !== null && typeof node === 'object' && !Array.isArray(node)
    ? (node as Record<string, unknown>)
    : null
const booleanConstant = (node: unknown): boolean | null | undefined => {
  const value = record(node)
  if (value?.kind === 'eval-scalar' || value?.kind === 'check')
    return booleanConstant(value.expression)
  const expression = value?.kind === 'certain' ? record(value.expression) : null
  return expression?.kind === 'boolean' ? (expression.value as boolean | null) : undefined
}
const reachableChildren = (value: Record<string, unknown>): unknown[] => {
  if (value.kind === 'case' && record(value.scrutinee)?.binding) {
    const expression = value as Extract<EvalExpression, { kind: 'case' }>
    return [
      expression.scrutinee!.expression,
      ...expression.branches.flatMap((branch) => [
        caseBoundExpression(expression, branch.when),
        caseBoundExpression(expression, branch.then),
      ]),
      caseBoundExpression(expression, expression.otherwise),
    ]
  }
  if (
    (value.kind === 'case' || value.kind === 'eval-case') &&
    !value.scrutinee &&
    Array.isArray(value.branches)
  ) {
    const result: unknown[] = []
    for (const node of value.branches) {
      const branch = record(node)
      if (!branch) continue
      result.push(branch.when)
      const condition = booleanConstant(branch.when)
      if (condition !== false && condition !== null) result.push(branch.then)
      if (condition === true) return result
    }
    return [...result, value.otherwise]
  }
  if (
    (value.kind === 'boolean-logic' || value.kind === 'eval-boolean-logic') &&
    Array.isArray(value.operands)
  ) {
    const condition = booleanConstant(value.operands[0])
    if (
      (value.operation === 'and' && condition === false) ||
      (value.operation === 'or' && condition === true)
    )
      return [value.operands[0]]
  }
  if (value.kind === 'coalesce' && Array.isArray(value.operands)) {
    const result: unknown[] = []
    for (const node of value.operands) {
      result.push(node)
      const operand = record(node),
        expression = operand?.kind === 'certain' ? record(operand.expression) : null
      if (expression && Object.hasOwn(expression, 'value') && expression.value !== null) break
    }
    return result
  }
  return children.map((key) => value[key])
}
export function rustExpressionCanFail(
  node: unknown,
  context: ValidityContext = {},
  // Whether a part that could fail is known to be computed without failing.
  settled?: (node: EvalExpression) => boolean,
): boolean {
  if (!node || typeof node !== 'object') return false
  if (Array.isArray(node)) return node.some((node) => rustExpressionCanFail(node, context, settled))
  const value = node as Record<string, unknown>
  if (value.kind === 'certain') return false
  const scalar = typeof value.kind === 'string' && !value.kind.startsWith('eval-')
  const canFail =
    (scalar && rustScalarOwnCanFail(value as EvalExpression, context)) ||
    reachableChildren(value).some((node) => rustExpressionCanFail(node, context, settled))
  return canFail && !(scalar && settled?.(value as EvalExpression))
}
export function rustExpressionValidityProbes(
  nodes: readonly unknown[],
  context: ValidityContext = {},
): EvalExpression[] {
  const inputs = new Map<string, EvalExpression>()
  const computations = new Set<EvalExpression>()
  collectValidityProbes(nodes, context, inputs, computations)
  return [...computations, ...inputs.values()]
}
// The probes of each part alone, as the probes of the parts together list them: computations in
// the order they are reached, and each input once, by name.
export function rustPartValidityProbes(
  parts: readonly unknown[],
  context: ValidityContext = {},
): { computations: EvalExpression[]; inputs: Map<string, EvalExpression> }[] {
  return parts.map((part) => {
    const inputs = new Map<string, EvalExpression>()
    const computations = new Set<EvalExpression>()
    collectValidityProbes([part], context, inputs, computations)
    return { computations: [...computations], inputs }
  })
}
function collectValidityProbes(
  nodes: readonly unknown[],
  context: ValidityContext,
  inputs: Map<string, EvalExpression>,
  computations: Set<EvalExpression>,
): void {
  const visit = (node: unknown): void => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      node.forEach(visit)
      return
    }
    const value = node as Record<string, unknown>
    if (value.kind === 'input' || value.kind === 'input-null-test') {
      const input = value as Extract<EvalExpression, { kind: 'input' | 'input-null-test' }>
      inputs.set(input.name, input)
      return
    }
    if (value.kind === 'certain') return
    if (
      typeof value.kind === 'string' &&
      !value.kind.startsWith('eval-') &&
      rustScalarOwnCanFail(value as EvalExpression, context)
    ) {
      computations.add(value as EvalExpression)
      return
    }
    reachableChildren(value).forEach(visit)
  }
  nodes.forEach(visit)
}
