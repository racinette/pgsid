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
  | { readonly kind: 'record'; readonly fields: readonly (readonly [string, ParameterPart])[] }
  | {
      readonly kind: 'range'
      readonly subtype: ParameterPart
      readonly compare?: 'int4' | 'int8' | 'numeric' | 'date' | 'timestamp' | 'timestamptz'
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
      let depth = part.dimensions[0]!
      let items: unknown = value
      if (part.dimensions.length > 1) {
        if (
          !items ||
          typeof items !== 'object' ||
          !('dimensions' in items) ||
          !('elements' in items) ||
          typeof items.dimensions !== 'number'
        )
          return 'undecided'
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
          const outcome =
            level > 1
              ? walk(item as readonly unknown[], level - 1)
              : checkParameterParts(item, part.element)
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
      if (typeof value !== 'object' || !('empty' in value) || typeof value.empty !== 'boolean')
        return 'undecided'
      if (value.empty) return undefined
      if (!('lower' in value) || !('upper' in value)) return 'undecided'
      if (value.lower !== null) {
        if (
          !value.lower ||
          typeof value.lower !== 'object' ||
          !('value' in value.lower) ||
          !('inclusive' in value.lower)
        )
          return 'undecided'
        const outcome = checkParameterParts(value.lower.value, part.subtype)
        if (outcome !== undefined) return outcome
      }
      if (value.upper !== null) {
        if (
          !value.upper ||
          typeof value.upper !== 'object' ||
          !('value' in value.upper) ||
          !('inclusive' in value.upper)
        )
          return 'undecided'
        const outcome = checkParameterParts(value.upper.value, part.subtype)
        if (outcome !== undefined) return outcome
      }
      if (part.compare === undefined) return 'undecided'
      const lo = value.lower as { readonly value: unknown; readonly inclusive: boolean } | null
      const hi = value.upper as { readonly value: unknown; readonly inclusive: boolean } | null
      // Discrete ranges canonicalize exclusive lower / inclusive upper by +1, which overflows at max.
      if (
        part.compare === 'int4' &&
        ((lo && !lo.inclusive && lo.value === 2147483647) ||
          (hi && hi.inclusive && hi.value === 2147483647))
      )
        return 'undecided'
      if (
        part.compare === 'int8' &&
        ((lo && !lo.inclusive && lo.value === 9223372036854775807n) ||
          (hi && hi.inclusive && hi.value === 9223372036854775807n))
      )
        return 'undecided'
      if (
        part.compare === 'date' &&
        ((lo && !lo.inclusive && lo.value === '+5874897-12-31') ||
          (hi && hi.inclusive && hi.value === '+5874897-12-31'))
      )
        return 'undecided'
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
            const y = Number(m[1] ?? m[2]),
              mo = Number(m[3]),
              day = Number(m[4])
            const sh = mo <= 2 ? y - 1 : y,
              era = Math.floor(sh / 400),
              yoe = sh - era * 400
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
          const a = rank(lo.value as Record<string, unknown>),
            b = rank(hi.value as Record<string, unknown>)
          gt = a[0] !== b[0] ? a[0] > b[0] : a[1] > b[1]
          break
        }
      }
      return gt
        ? {
            kind: 'sql',
            code: '22000',
            message: 'range lower bound must be less than or equal to range upper bound',
          }
        : undefined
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
}
