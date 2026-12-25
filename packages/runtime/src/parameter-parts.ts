import { arrayParts, PgArray } from './array.js'
import { compositeHeld } from './composite.js'
import { isMultirange, isRange, rangeParts, type RangeParts } from './range.js'

export type ParameterPartFailure =
  | {
      readonly kind: 'sql'
      readonly code: string
      readonly message: string
      readonly owner?: string
      readonly constraint?: string
    }
  | { readonly kind: 'conversion'; readonly error: unknown }
export type ParameterPartOutcome = ParameterPartFailure | 'undecided' | undefined
export type ParameterPart =
  | { readonly kind: 'accepts' }
  | { readonly kind: 'other' }
  | { readonly kind: 'unread' }
  | {
      readonly kind: 'limited'
      readonly max: number
      readonly bytes?: boolean
      readonly padded?: boolean
    }
  | { readonly kind: 'label'; readonly labels: readonly string[] }
  | { readonly kind: 'scalar'; readonly read: (value: unknown) => ParameterPartOutcome }
  | {
      readonly kind: 'domain'
      readonly owner: string
      readonly printed: string
      readonly notNull: boolean
      readonly base: ParameterPart
      readonly check?: (value: unknown) => ParameterPartOutcome
    }
  | {
      readonly kind: 'array'
      readonly dimensions: readonly number[]
      readonly element: ParameterPart
    }
  // The fields are in the type's order.
  | { readonly kind: 'record'; readonly fields: readonly ParameterPart[] }
  | {
      readonly kind: 'range'
      readonly subtype: ParameterPart
      // Whether the server alone orders the bounds.
      readonly unchecked: boolean
    }
  | { readonly kind: 'multirange'; readonly range: ParameterPart }
// How the server's text input reads a container parameter part by part, in order, once its text
// has converted from the client's encoding: checking array shape (ArrayCount), composite fields,
// range bounds and each constrained domain through its generated checks.
export function checkParameterParts(value: unknown, part: ParameterPart): ParameterPartOutcome {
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
      const characters = part.bytes
        ? [...new TextEncoder().encode(value)].map((byte) => String.fromCharCode(byte))
        : [...value]
      if (characters.slice(part.max).every((character) => character === ' ')) return undefined
      return {
        kind: 'sql',
        code: '22001',
        message:
          'value too long for type ' +
          (part.padded ? 'character' : 'character varying') +
          '(' +
          part.max +
          ')',
      }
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
        return {
          kind: 'sql',
          code: '23502',
          message: 'domain ' + part.printed + ' does not allow null values',
          owner: part.owner,
        }
      return undefined
    }
    case 'array': {
      if (value === null || value === undefined) return undefined
      if (!(value instanceof PgArray)) return 'undecided'
      for (const item of arrayParts(value).elements) {
        const outcome = checkParameterParts(item, part.element)
        if (outcome !== undefined && outcome !== 'undecided') return outcome
      }
      return undefined
    }
    case 'record': {
      if (value === null || value === undefined) return undefined
      const held = compositeHeld(value)
      if (held?.values.length !== part.fields.length) return 'undecided'
      for (const [index, field] of part.fields.entries()) {
        const outcome = checkParameterParts(held.values[index], field)
        if (outcome !== undefined && outcome !== 'undecided') return outcome
      }
      return undefined
    }
    case 'range': {
      if (value === null || value === undefined) return undefined
      if (!isRange(value)) return 'undecided'
      return checkRangeParts(rangeParts(value), part)
    }
    case 'multirange': {
      if (value === null || value === undefined) return undefined
      if (!isMultirange(value)) return 'undecided'
      for (const range of value.ranges) {
        const outcome = checkParameterParts(range, part.range)
        if (outcome !== undefined && outcome !== 'undecided') return outcome
      }
      return undefined
    }
  }
}
// The constructors gave a range the server's order and canonical form already.
const checkRangeParts = (
  range: RangeParts,
  part: Extract<ParameterPart, { kind: 'range' }>,
): ParameterPartOutcome => {
  if (range.empty) return undefined
  for (const bound of [range.lower, range.upper]) {
    if (bound === null) continue
    const outcome = checkParameterParts(bound, part.subtype)
    if (outcome !== undefined) return outcome
  }
  return part.unchecked ? 'undecided' : undefined
}
