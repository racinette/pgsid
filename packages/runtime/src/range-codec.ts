import { textCarried, type ArrayCollation } from './array.js'
import { encodeInvalid, plainValue } from './codecs.js'
import {
  emptyRangeParts,
  isMultirange,
  isRange,
  multirangeHeld,
  multirangeOfRanges,
  rangeForm,
  rangeHeld,
  rangeOfParts,
  rangeText,
  type AnyMultirange,
  type AnyRange,
  type RangeCodec,
  type RangeText,
} from './range.js'
import type { Settings } from './settings.js'

// A range is read when it arrives, and is sent as the text it was read from where any session reads that
// alike.

type Decoder = (item: string | null) => unknown
type Encoder = (item: unknown, name: string) => string | null | { readonly refused: string }

/** How a range type's bounds are read, where it is not as those of a type no setting changes. */
export interface RangeReading {
  /** Whether the evaluator lacks the type's order or its canonical function. */
  readonly unchecked?: boolean
  /** Whether a setting of the session changes how the server writes or reads the text of a bound. */
  readonly session?: boolean
  readonly print?: (value: unknown) => string
  /** The collation of the type, where its subtype has one, and what the bounds carry beside it. */
  readonly collation?: ArrayCollation
  readonly settings?: Settings | undefined
}

interface Reader {
  readonly codec: RangeCodec
  readonly text: RangeText | undefined
  readonly unchecked: boolean
}

const readerOf = (
  type: string,
  { unchecked = false, session = false, print, collation, settings }: RangeReading,
): Reader => ({
  codec: { type, bound: { type, session, print } },
  text: collation && textCarried(settings, collation),
  unchecked,
})

const malformed = (type: string): never => {
  throw new TypeError('The server sent a malformed ' + type)
}

// The range whose text starts at an index, and the index after it.
function readRange(
  value: string,
  start: number,
  { codec, text, unchecked }: Reader,
  element: Decoder,
): [AnyRange, number] {
  if (value.startsWith('empty', start))
    return [
      rangeOfParts(codec, emptyRangeParts, { unchecked, text, sent: 'empty' }),
      start + 'empty'.length,
    ]
  let index = start + 1
  const bound = (): unknown => {
    if (/[,\])]/u.test(value[index] ?? '')) return null
    let item = ''
    let quoted = false
    for (; index < value.length; index++) {
      const character = value[index]!
      if (character === '"') {
        if (quoted && value[index + 1] === '"') item += value[++index]
        else quoted = !quoted
      } else if (character === '\\') item += value[++index]
      else if (!quoted && /[,\])]/u.test(character)) break
      else item += character
    }
    return element(item)
  }
  const lower = bound()
  if ((value[start] !== '[' && value[start] !== '(') || value[index++] !== ',')
    malformed(codec.type)
  const upper = bound()
  const closing = value[index++]
  if (closing !== ']' && closing !== ')') malformed(codec.type)
  return [
    rangeOfParts(
      codec,
      {
        empty: false,
        lower,
        upper,
        lowerInclusive: value[start] === '[',
        upperInclusive: closing === ']',
      },
      { unchecked, text, sent: value.slice(start, index) },
    ),
    index,
  ]
}

export function decodeRange(
  value: string | null,
  type: string,
  element: Decoder,
  reading: RangeReading = {},
): AnyRange | null {
  if (value === null) return null
  const [range, end] = readRange(value, 0, readerOf(type, reading), element)
  return end === value.length ? range : malformed(type)
}

/** A multirange, whose ranges are of the type named beside its own. */
export function decodeMultirange(
  value: string | null,
  type: string,
  rangeType: string,
  element: Decoder,
  reading: RangeReading = {},
): AnyMultirange | null {
  if (value === null) return null
  const reader = readerOf(rangeType, reading)
  const ranges: AnyRange[] = []
  let index = 1
  if (value[index] !== '}')
    for (;;) {
      const [range, next] = readRange(value, index, reader, element)
      ranges.push(range)
      index = next
      if (value[index] !== ',') break
      index++
    }
  if (value[0] !== '{' || value[index] !== '}' || index + 1 !== value.length) malformed(type)
  return multirangeOfRanges({ ...reader.codec, type }, ranges, {
    unchecked: reader.unchecked,
    text: reader.text,
    sent: value,
  })
}

const writeRange = (
  value: AnyRange,
  element: Encoder,
  name: string,
): string | { readonly refused: string } => {
  const { codec, parts, sent } = rangeHeld(value)
  if (sent !== undefined && !codec.bound.session) return sent
  let refusal: { readonly refused: string } | undefined
  const text = rangeText(parts, (bound) => {
    const written = element(bound, name)
    if (typeof written === 'string') return '"' + written.replace(/["\\]/gu, '\\$&') + '"'
    refusal ??= written ?? encodeInvalid(name, 'range')
    return ''
  })
  return refusal ?? text
}

export function encodeRange(
  value: unknown,
  element: Encoder,
  name: string,
): string | null | { readonly refused: string } {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  return isRange(value) ? writeRange(value, element, name) : encodeInvalid(name, 'range')
}

export function encodeMultirange(
  value: unknown,
  element: Encoder,
  name: string,
): string | null | { readonly refused: string } {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  if (!isMultirange(value)) return encodeInvalid(name, 'multirange')
  const { codec, parts, sent } = multirangeHeld(value)
  if (sent !== undefined && !codec.bound.session) return sent
  const ranges: string[] = []
  for (const range of parts) {
    const text = writeRange(range, element, name)
    if (typeof text !== 'string') return text
    ranges.push(text)
  }
  return '{' + ranges.join(',') + '}'
}

// What a check reads of a range: its parts, and the evaluator's form made of them once.
export { isMultirange, isRange, multirangeHeld, rangeForm, rangeHeld }
export { rangeParts } from './range.js'
