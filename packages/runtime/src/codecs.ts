import type { PgContext } from './context.js'
import { ConversionError, type PgsidJson, type Result } from './queryable.js'
import type { Cid, Float4, Int2, Int4, Int8, Oid, Xid, Xid8 } from './pg/typed.js'

// Values sent are chosen so the server reads them the same way under every session setting: hex
// bytea, shortest exact floats, quoted array elements.
export function encodeInvalid(name: string, type: string): never {
  throw new TypeError('Parameter ' + name + ' holds a malformed ' + type + ' value')
}
// A value its type allows that no driver sends, such as a fractional integer or a lone surrogate
// in text: nothing is sent, and the caller gets the reason.
export function encodeRefused(name: string, type: string): { readonly refused: string } {
  return { refused: 'Parameter ' + name + ' holds a malformed ' + type + ' value' }
}
// The server converts a parameter's text from the client's encoding before its type's input reads
// it, and refuses a NUL byte or untranslatable character there: under a UTF8 client, the UTF-8 a
// driver makes of the string, with PostgreSQL's message; null where nothing is refused. Characters
// beyond ASCII ahead of any NUL convert to the server encoding: SQL_ASCII accepts valid UTF-8,
// LATIN1 accepts U+0001..U+00FF and refuses U+0100+ with 22P05, and a server encoding not known
// leaves it undecided (undefined).
export function encodedBytesRefusal(
  text: string | null,
  clientUtf8: boolean,
  serverEncoding: boolean | 'SQL_ASCII' | 'LATIN1',
): { readonly code: string; readonly message: string } | null | undefined {
  if (text === null) return null
  const nulByte = { code: '22021', message: 'invalid byte sequence for encoding "UTF8": 0x00' }
  if (serverEncoding === 'SQL_ASCII' || serverEncoding === 'LATIN1') {
    const nul = text.indexOf(String.fromCharCode(0))
    if (!clientUtf8) return nul >= 0 || /[^\u0000-\u007f]/u.test(text) ? undefined : null
    if (serverEncoding === 'SQL_ASCII') return nul < 0 ? null : nulByte
    for (let i = 0; i < text.length; i++) {
      const cp = text.codePointAt(i)!
      if (cp === 0) return nulByte
      if (cp > 0xff) {
        const bytes =
          cp <= 0x7ff
            ? [0xc0 | (cp >> 6), 0x80 | (cp & 0x3f)]
            : cp <= 0xffff
              ? [0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f)]
              : [
                  0xf0 | (cp >> 18),
                  0x80 | ((cp >> 12) & 0x3f),
                  0x80 | ((cp >> 6) & 0x3f),
                  0x80 | (cp & 0x3f),
                ]
        return {
          code: '22P05',
          message:
            'character with byte sequence ' +
            bytes.map((b) => '0x' + b.toString(16).padStart(2, '0')).join(' ') +
            ' in encoding "UTF8" has no equivalent in encoding "LATIN1"',
        }
      }
      if (cp > 0xffff) i++
    }
    return null
  }
  const nul = text.indexOf(String.fromCharCode(0))
  if (
    !(clientUtf8 && serverEncoding) &&
    /[^\u0000-\u007f]/u.test(nul < 0 ? text : text.slice(0, nul))
  )
    return undefined
  if (nul < 0) return null
  return clientUtf8 ? nulByte : undefined
}
// numeric input accepts NaN, Infinity, -Infinity, and finite decimals within PG's weight and dscale limits.
export function encodedNumericRefusal(text: string | null): string | null | undefined {
  if (text === null || text === 'NaN' || text === 'Infinity' || text === '-Infinity') return null
  const match = /^-?([0-9]+)(?:\.([0-9]+))?$/u.exec(text)
  if (!match) return undefined
  const intDigits = match[1]!.replace(/^0+/u, '').length
  const fracDigits = (match[2] ?? '').length
  return intDigits > 131072 || fracDigits > 16383 ? 'value overflows numeric format' : null
}
// date input reads ISO YYYY-MM-DD[ BC] identically under every DateStyle.
export function encodedDateRefusal(text: string | null): string | null | undefined {
  if (text === null || text === 'infinity' || text === '-infinity') return null
  const match = /^([0-9]{4,})-([0-9]{2})-([0-9]{2})( BC)?$/u.exec(text)
  if (!match) return undefined
  const rawYear = Number(match[1]),
    month = Number(match[2]),
    day = Number(match[3])
  if (!Number.isSafeInteger(rawYear) || rawYear > 2147483647)
    return 'date/time field value out of range: "' + text + '"'
  const year = match[4] ? 1 - rawYear : rawYear
  if (month < 1 || month > 12) return 'date/time field value out of range: "' + text + '"'
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const dim =
    month === 2 ? (leap ? 29 : 28) : [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month]!
  if (day < 1 || day > dim) return 'date/time field value out of range: "' + text + '"'
  const days = civilDays(year, month, day) - 10957
  return days < -2451545 || days > 2145031948 ? 'date out of range: "' + text + '"' : null
}
// timestamp and timestamptz inputs check [MIN_TIMESTAMP, END_TIMESTAMP); encodeTimestamptz always sends +00.
export function encodedTimestampRefusal(text: string | null): string | null | undefined {
  if (text === null || text === 'infinity' || text === '-infinity') return null
  const match =
    /^([0-9]{4,})-([0-9]{2})-([0-9]{2}) ([0-9]{2}):([0-9]{2}):([0-9]{2})\.([0-9]{6})(?:\+00)?( BC)?$/u.exec(
      text,
    )
  if (!match) return undefined
  const rawYear = Number(match[1]),
    month = Number(match[2]),
    day = Number(match[3])
  if (!Number.isSafeInteger(rawYear) || rawYear > 2147483647)
    return 'date/time field value out of range: "' + text + '"'
  const year = match[8] ? 1 - rawYear : rawYear
  const micros =
    BigInt(civilDays(year, month, day) - 10957) * 86400000000n +
    BigInt(Number(match[4]) * 3600 + Number(match[5]) * 60 + Number(match[6])) * 1000000n +
    BigInt(match[7]!)
  return micros < -211813488000000000n || micros >= 9223371331200000000n
    ? 'timestamp out of range: "' + text + '"'
    : null
}
export function encodedTimeRefusal(text: string | null): string | null | undefined {
  if (text === null) return null
  const match = /^([0-9]{2,}):([0-9]{2}):([0-9]{2})\.([0-9]{6})$/u.exec(text)
  if (!match) return undefined
  const h = Number(match[1]),
    mn = Number(match[2]),
    s = Number(match[3]),
    f = Number(match[4])
  return h < 24 || (h === 24 && mn === 0 && s === 0 && f === 0)
    ? null
    : 'date/time field value out of range: "' + text + '"'
}
export function encodedTimetzRefusal(
  text: string | null,
): { readonly code: string; readonly message: string } | null | undefined {
  if (text === null) return null
  const match =
    /^([0-9]{2,}):([0-9]{2}):([0-9]{2})\.([0-9]{6})([+-])([0-9]{2,}):([0-9]{2}):([0-9]{2})$/u.exec(
      text,
    )
  if (!match) return undefined
  const h = Number(match[1]),
    mn = Number(match[2]),
    s = Number(match[3]),
    f = Number(match[4])
  const badClock = !(h < 24 || (h === 24 && mn === 0 && s === 0 && f === 0))
  const th = Number(match[6]),
    tm = Number(match[7]),
    ts = Number(match[8])
  const badTz = th > 15 || tm > 59 || ts > 59
  if (badClock && badTz) return undefined
  if (badClock)
    return { code: '22008', message: 'date/time field value out of range: "' + text + '"' }
  if (badTz)
    return { code: '22009', message: 'time zone displacement out of range: "' + text + '"' }
  return null
}
export function encodedIntervalRefusal(text: string | null): string | null | undefined {
  if (text === null || text === 'infinity' || text === '-infinity') return null
  const match = /^([+-]?[0-9]+) mons ([+-]?[0-9]+) days ([+-]?[0-9]+) microseconds$/u.exec(text)
  if (!match) return undefined
  const mons = BigInt(match[1]!),
    days = BigInt(match[2]!),
    micros = BigInt(match[3]!)
  if (
    mons > -2147483648n &&
    mons < 2147483647n &&
    days > -2147483648n &&
    days < 2147483647n &&
    micros > -9223372036854775808n &&
    micros < 9223372036854775807n
  )
    return null
  return undefined
}
export function encodedLineRefusal(text: string | null): string | null | undefined {
  if (text === null) return null
  const match = /^\{([^,]+),([^,]+),([^}]+)\}$/u.exec(text)
  if (!match) return undefined
  const a = Number(match[1]),
    b = Number(match[2])
  return Math.abs(a) <= 1e-6 && Math.abs(b) <= 1e-6
    ? 'invalid line specification: A and B cannot both be zero'
    : null
}
export function encodedCircleRefusal(text: string | null): string | null | undefined {
  if (text === null) return null
  const match = /^<\([^,]+,[^)]+\),([^>]+)>$/u.exec(text)
  if (!match) return undefined
  return Number(match[1]) < 0 ? 'invalid input syntax for type circle: "' + text + '"' : null
}
export function encodedPathRefusal(text: string | null): string | null | undefined {
  if (text === null) return null
  return text === '()' || text === '[]'
    ? 'invalid input syntax for type path: "' + text + '"'
    : null
}
export function encodedPolygonRefusal(text: string | null): string | null | undefined {
  if (text === null) return null
  return text === '()' ? 'invalid input syntax for type polygon: "' + text + '"' : null
}
export function jsonNestingDepth(text: string): number {
  let depth = 0,
    max = 0,
    inString = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (inString) {
      if (ch === '\\') i++
      else if (ch === '"') inString = false
    } else if (ch === '"') inString = true
    else if (ch === '[' || ch === '{') {
      if (++depth > max) max = depth
    } else if (ch === ']' || ch === '}') depth--
  }
  return max
}
export function encodedJsonRefusal(text: string | null): string | null | undefined {
  if (text === null) return null
  if (jsonNestingDepth(text) > 1000) return undefined
  try {
    JSON.parse(text)
    return null
  } catch {
    return 'invalid input syntax for type json'
  }
}
export function encodedJsonbRefusal(
  text: string | null,
  serverUtf8: boolean,
): { readonly code: string; readonly message: string } | null | undefined {
  if (text === null) return null
  if (jsonNestingDepth(text) > 1000) return undefined
  try {
    JSON.parse(text)
  } catch {
    return /\\u0000/iu.test(text)
      ? undefined
      : { code: '22P02', message: 'invalid input syntax for type json' }
  }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (ch === '"') {
      for (i++; i < text.length && text[i] !== '"'; i++) {
        if (text[i] === '\\') {
          i++
          if (text[i] === 'u') {
            const code = parseInt(text.slice(i + 1, i + 5), 16)
            i += 4
            if (code === 0) return { code: '22P05', message: 'unsupported Unicode escape sequence' }
            if (code >= 0xd800 && code <= 0xdbff) {
              if (text[i + 1] !== '\\' || text[i + 2] !== 'u')
                return { code: '22P02', message: 'invalid input syntax for type json' }
              const low = parseInt(text.slice(i + 3, i + 7), 16)
              if (low < 0xdc00 || low > 0xdfff)
                return { code: '22P02', message: 'invalid input syntax for type json' }
              i += 6
              if (!serverUtf8) return undefined
            } else if (code >= 0xdc00 && code <= 0xdfff) {
              return { code: '22P02', message: 'invalid input syntax for type json' }
            } else if (code >= 0x80 && !serverUtf8) {
              return undefined
            }
          }
        }
      }
    } else if (ch === '-' || (ch >= '0' && ch <= '9')) {
      const start = i
      while (i < text.length && /[0-9eE.+-]/u.test(text[i]!)) i++
      const token = text.slice(start, i)
      i--
      const parts = /^-?([0-9]+)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/u.exec(token)
      if (!parts) return undefined
      const intPart = parts[1]!.replace(/^0+/u, ''),
        fracPart = parts[2] ?? ''
      const exp = parts[3] ? Number(parts[3]) : 0
      if (
        !Number.isSafeInteger(exp) ||
        Math.abs(exp) > 16000 ||
        intPart.length > 131072 ||
        fracPart.length > 16383
      ) {
        const nonzero = intPart.length > 0 || /[1-9]/u.test(fracPart)
        if (!nonzero && Math.abs(exp) <= 16383) continue
        if (
          nonzero &&
          (intPart.length > 0
            ? intPart.length - 1 + exp
            : -(fracPart.search(/[1-9]/u) + 1) + exp) >= 131072
        )
          return { code: '22003', message: 'value overflows numeric format' }
        return undefined
      }
    }
  }
  return null
}
export function encodedNetworkRefusal(
  text: string | null,
  cidr: boolean,
): string | null | undefined {
  if (text === null) return null
  const invalid = () =>
    'invalid input syntax for type ' + (cidr ? 'cidr' : 'inet') + ': "' + text + '"'
  if (text.length === 0) return invalid()
  const slash = text.indexOf('/')
  if (slash >= 0 && text.indexOf('/', slash + 1) >= 0) return invalid()
  const addrPart = slash >= 0 ? text.slice(0, slash) : text
  const family = text.includes(':') ? 6 : 4
  let prefix = family === 6 ? 128 : 32
  if (slash >= 0) {
    const mask = text.slice(slash + 1)
    if (!/^[0-9]+$/u.test(mask) || (family === 6 && mask.length > 1 && mask[0] === '0'))
      return invalid()
    prefix = Number(mask)
    if (prefix < 0 || prefix > (family === 6 ? 128 : 32)) return invalid()
  }
  const words: number[] = []
  if (family === 4) {
    const octets: number[] = []
    if (cidr && /^0[xX][0-9A-Fa-f]+$/u.test(addrPart)) {
      const hex = addrPart.slice(2)
      if (hex.length > 8) return invalid()
      for (let i = 0; i < hex.length; i += 2)
        octets.push(parseInt(hex.slice(i, i + 2).padEnd(2, '0'), 16))
    } else {
      const parts = addrPart.split('.')
      if (parts.length > 4 || parts.length === 0) return invalid()
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i]!
        if (part === '') {
          if (!cidr && i === parts.length - 1 && parts.length > 1 && slash >= 0) break
          return invalid()
        }
        if (!/^[0-9]+$/u.test(part)) return invalid()
        const n = Number(part)
        if (n > 255) return invalid()
        octets.push(n)
      }
    }
    if (octets.length === 0) return invalid()
    const count = octets.length
    if (slash < 0) {
      if (cidr) {
        prefix =
          octets[0]! >= 240
            ? 32
            : octets[0]! >= 224
              ? 8
              : octets[0]! >= 192
                ? 24
                : octets[0]! >= 128
                  ? 16
                  : 8
        if (prefix < count * 8) prefix = count * 8
        if (prefix === 8 && octets[0] === 224) prefix = 4
      } else if (count !== 4) return invalid()
    } else if (!cidr && Math.floor(prefix / 8) > count) return invalid()
    while (octets.length < 4) octets.push(0)
    words.push(octets[0]! * 256 + octets[1]!, octets[2]! * 256 + octets[3]!)
  } else {
    let compression = -1,
      index = 0
    if (addrPart.startsWith(':')) {
      if (!addrPart.startsWith('::')) return invalid()
      compression = 0
      index = 2
    }
    while (index < addrPart.length) {
      let stop = addrPart.indexOf(':', index)
      if (stop < 0) stop = addrPart.length
      const seg = addrPart.slice(index, stop)
      if (seg.includes('.')) {
        if (stop !== addrPart.length || words.length > 6) return invalid()
        const parts = seg.split('.')
        if (parts.length > 4) return invalid()
        const octets: number[] = []
        for (let i = 0; i < parts.length; i++) {
          const p = parts[i]!
          if (p === '') {
            if (i === parts.length - 1 && slash >= 0 && octets.length < 4) {
              octets.push(0)
              break
            }
            return invalid()
          }
          if (!/^[0-9]+$/u.test(p) || (p.length > 1 && p[0] === '0')) return invalid()
          const n = Number(p)
          if (n > 255) return invalid()
          octets.push(n)
        }
        while (octets.length < 4) octets.push(0)
        words.push(octets[0]! * 256 + octets[1]!, octets[2]! * 256 + octets[3]!)
        index = stop
        break
      }
      if (seg.length === 0 || seg.length > 4 || words.length === 8 || !/^[0-9A-Fa-f]+$/u.test(seg))
        return invalid()
      words.push(parseInt(seg, 16))
      index = stop
      if (index < addrPart.length) {
        index++
        if (index === addrPart.length) return invalid()
        if (addrPart[index] === ':') {
          if (compression >= 0) return invalid()
          compression = words.length
          index++
        }
      }
    }
    if (compression >= 0) {
      if (words.length >= 8) return invalid()
      words.splice(compression, 0, ...new Array<number>(8 - words.length).fill(0))
    } else if (words.length !== 8) return invalid()
  }
  if (cidr) {
    let rem = prefix
    for (const w of words) {
      const keep = Math.min(16, rem)
      rem -= keep
      if (keep < 16 && (w & ((1 << (16 - keep)) - 1)) !== 0)
        return 'invalid cidr value: "' + text + '"'
    }
  }
  return null
}
export function encodedMacaddrRefusal(
  text: string | null,
  eight: boolean,
): string | null | undefined {
  if (text === null) return null
  const invalid = () =>
    'invalid input syntax for type ' + (eight ? 'macaddr8' : 'macaddr') + ': "' + text + '"'
  const trimmed = text.replace(/^[ \t\n\r\v\f]+|[ \t\n\r\v\f]+$/gu, '')
  if (eight) {
    let count = 0,
      spacer = '',
      i = 0
    while (i + 1 < trimmed.length) {
      if (!/[0-9A-Fa-f]{2}/u.test(trimmed.slice(i, i + 2))) return invalid()
      count++
      i += 2
      if (i < trimmed.length && (trimmed[i] === ':' || trimmed[i] === '-' || trimmed[i] === '.')) {
        if (spacer === '') spacer = trimmed[i]!
        else if (spacer !== trimmed[i]) return invalid()
        i++
      }
    }
    return i === trimmed.length && (count === 6 || count === 8) ? null : invalid()
  }
  if (/[+]|0[xX]|(?:^|[:.-])-/.test(trimmed)) return undefined
  const h = '[0-9A-Fa-f]'
  const ok =
    new RegExp('^' + h + '{1,2}(?::' + h + '{1,2}){5}$', 'u').test(trimmed) ||
    new RegExp('^' + h + '{1,2}(?:-' + h + '{1,2}){5}$', 'u').test(trimmed) ||
    new RegExp('^' + h + '{6}[:\-]' + h + '{6}$', 'u').test(trimmed) ||
    new RegExp('^' + h + '{4}(?:\.' + h + '{4}){2}$', 'u').test(trimmed) ||
    new RegExp('^' + h + '{4}(?:-' + h + '{4}){2}$', 'u').test(trimmed) ||
    new RegExp('^' + h + '{12}$', 'u').test(trimmed)
  return ok ? null : invalid()
}
// A typed value, made by the type object of any copy of the runtime package, is sent as the value
// it holds, and its NULL as NULL. The encoder does not ask its type again: the parameter's type
// admits the typed value of its own type alone.
export function plainValue(value: unknown): unknown {
  return typeof value === 'object' &&
    value !== null &&
    (value as Record<symbol, unknown>)[Symbol.for('pgsid.typed')] === true
    ? (value as { readonly value: unknown }).value
    : value
}
export function decodeBool(value: string | null): boolean | null {
  return value === null ? null : value === 't'
}
export function encodeBool(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  if (typeof value !== 'boolean') return encodeInvalid(name, 'boolean')
  return value ? 't' : 'f'
}
// A value the server sent is of its type: each decoder gives it that type's brand, which is the
// number or bigint itself at run time.
export function decodeInt2(value: string | null): Int2 | null {
  return value === null ? null : (Number(value) as Int2)
}
export function decodeInt4(value: string | null): Int4 | null {
  return value === null ? null : (Number(value) as Int4)
}
export function decodeOid(value: string | null): Oid | null {
  return value === null ? null : (Number(value) as Oid)
}
export function decodeXid(value: string | null): Xid | null {
  return value === null ? null : (Number(value) as Xid)
}
export function decodeCid(value: string | null): Cid | null {
  return value === null ? null : (Number(value) as Cid)
}
export function decodeInt8(value: string | null): Int8 | null {
  return value === null ? null : (BigInt(value) as Int8)
}
export function decodeXid8(value: string | null): Xid8 | null {
  return value === null ? null : (BigInt(value) as Xid8)
}
// A number is sent as its decimal text. Its type's constructor has checked its range; a number no
// driver sends as an integer is refused.
function encodeNumber(value: unknown, name: string): string | null | { readonly refused: string } {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  if (typeof value !== 'number') return encodeInvalid(name, 'integer')
  if (!Number.isSafeInteger(value)) return encodeRefused(name, 'integer')
  return String(value)
}
export function encodeInt2(
  value: unknown,
  name: string,
): string | null | { readonly refused: string } {
  return encodeNumber(value, name)
}
export function encodeInt4(
  value: unknown,
  name: string,
): string | null | { readonly refused: string } {
  return encodeNumber(value, name)
}
export function encodeOid(
  value: unknown,
  name: string,
): string | null | { readonly refused: string } {
  return encodeNumber(value, name)
}
export function encodeXid(
  value: unknown,
  name: string,
): string | null | { readonly refused: string } {
  return encodeNumber(value, name)
}
export function encodeCid(
  value: unknown,
  name: string,
): string | null | { readonly refused: string } {
  return encodeNumber(value, name)
}
function encodeBigintText(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  if (typeof value !== 'bigint') return encodeInvalid(name, 'bigint')
  return String(value)
}
export function encodeInt8(value: unknown, name: string): string | null {
  return encodeBigintText(value, name)
}
export function encodeXid8(value: unknown, name: string): string | null {
  return encodeBigintText(value, name)
}
export function decodeFloat(value: string | null): number | null {
  return value === null ? null : Number(value)
}
export function encodeFloat(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  if (typeof value !== 'number') return encodeInvalid(name, 'floating-point')
  return Object.is(value, -0) ? '-0' : String(value)
}
export function decodeFloat4(value: string | null): Float4 | null {
  // The shortest real text names one float4; rounding it through a double cannot change it.
  return value === null ? null : (Math.fround(Number(value)) as Float4)
}
export function encodeFloat4(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  if (typeof value !== 'number') return encodeInvalid(name, 'floating-point')
  return Object.is(value, -0) ? '-0' : String(value)
}
// Any copy of the numeric module makes a value this recognises; it is sent as its exact text.
export function encodeNumeric(value: unknown, name: string): string | null {
  if (value === null || value === undefined) return null
  if (
    typeof value !== 'object' ||
    (value as Record<symbol, unknown>)[Symbol.for('pgsid.numeric')] !== true
  )
    return encodeInvalid(name, 'numeric')
  return String(value)
}
export function decodeText(value: string | null): string | null {
  return value
}
// UTF-8, which drivers send text in, has no lone surrogate.
export function encodeText(
  value: unknown,
  name: string,
): string | null | { readonly refused: string } {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  if (typeof value !== 'string') return encodeInvalid(name, 'text')
  if (/[\uD800-\uDFFF]/u.test(value)) return encodeRefused(name, 'text')
  return value
}
export function decodeBytea(value: string | null): Uint8Array | null {
  if (value === null) return null
  if (value.startsWith('\\x')) {
    const bytes = new Uint8Array((value.length - 2) / 2)
    for (let index = 0; index < bytes.length; index++)
      bytes[index] = parseInt(value.slice(2 + index * 2, 4 + index * 2), 16)
    return bytes
  }
  const bytes: number[] = []
  for (let index = 0; index < value.length;) {
    if (value[index] !== '\\') bytes.push(value.charCodeAt(index++))
    else if (value[index + 1] === '\\') {
      bytes.push(92)
      index += 2
    } else {
      bytes.push(parseInt(value.slice(index + 1, index + 4), 8))
      index += 4
    }
  }
  return Uint8Array.from(bytes)
}
export function encodeBytea(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  if (!(value instanceof Uint8Array)) return encodeInvalid(name, 'bytea')
  let text = '\\x'
  for (const byte of value) text += byte.toString(16).padStart(2, '0')
  return text
}
export function jsonContainer(
  text: string,
  validate?: (value: unknown) => Error | null,
): PgsidJson<unknown> {
  let read: { value: unknown } | { error: Error } | undefined
  const parsed = () => {
    if (!read)
      try {
        const value: unknown = JSON.parse(text)
        const error = validate?.(value) ?? null
        read = error ? { error } : { value }
      } catch (error) {
        read = { error: error instanceof Error ? error : new Error(String(error)) }
      }
    return read
  }
  return Object.assign(Object.create(null), {
    [Symbol.for('pgsid.json')]: true,
    text,
    value() {
      const result = parsed()
      return 'error' in result
        ? { ok: false, error: result.error }
        : { ok: true, value: result.value }
    },
  }) as PgsidJson<unknown>
}
export function isJson(value: unknown): value is PgsidJson<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Record<symbol, unknown>)[Symbol.for('pgsid.json')] === true &&
    typeof (value as { text?: unknown }).text === 'string'
  )
}
export function decodeJson(value: string | null): unknown {
  return value === null ? null : jsonContainer(value)
}
// A JSON value is sent as its container's text; a plain null is SQL NULL.
export function encodeJson(
  value: unknown,
  name: string,
): string | null | { readonly refused: string } {
  if (value === null || value === undefined) return null
  if (!isJson(value)) return encodeInvalid(name, 'JSON')
  if (/[\uD800-\uDFFF]/u.test(value.text)) return encodeRefused(name, 'JSON')
  return value.text
}
// A column's JSON Schema checks its value when it is read, not when the row is.
export function checkedJson(value: unknown, validate: (value: unknown) => Error | null): unknown {
  return isJson(value) ? jsonContainer(value.text, validate) : value
}

export function readRange(
  value: string,
  start: number,
  element: (item: string | null) => unknown,
): [unknown, number] {
  if (value.startsWith('empty', start)) return [{ empty: true }, start + 5]
  const lowerInclusive = value[start] === '['
  let index = start + 1
  const bound = (): unknown | undefined => {
    if (value[index] === ',' || value[index] === ']' || value[index] === ')') return undefined
    let text = ''
    let quoted = false
    while (index < value.length) {
      const character = value[index]!
      if (character === '"') {
        if (quoted && value[index + 1] === '"') {
          text += '"'
          index += 2
        } else {
          quoted = !quoted
          index++
        }
      } else if (character === '\\') {
        text += value[index + 1]
        index += 2
      } else if (!quoted && (character === ',' || character === ']' || character === ')')) break
      else {
        text += character
        index++
      }
    }
    return element(text)
  }
  const lower = bound()
  index++
  const upper = bound()
  const upperInclusive = value[index] === ']'
  return [
    {
      empty: false,
      lower: lower === undefined ? null : { value: lower, inclusive: lowerInclusive },
      upper: upper === undefined ? null : { value: upper, inclusive: upperInclusive },
    },
    index + 1,
  ]
}
export function decodeRange(
  value: string | null,
  element: (item: string | null) => unknown,
): unknown {
  return value === null ? null : readRange(value, 0, element)[0]
}
export function writeRange(
  value: unknown,
  element: (item: unknown, name: string) => string | null | { readonly refused: string },
  name: string,
): string | { readonly refused: string } {
  if (
    !value ||
    typeof value !== 'object' ||
    !('empty' in value) ||
    typeof value.empty !== 'boolean'
  )
    return encodeInvalid(name, 'range')
  if (value.empty) return 'empty'
  if (!('lower' in value) || !('upper' in value)) return encodeInvalid(name, 'range')
  // An unbounded side is open and empty; a bound is quoted after or before its bracket.
  const bound = (
    item: unknown,
    open: string,
    closed: string,
  ): [string, string] | { readonly refused: string } => {
    if (item === null) return [open, '']
    if (
      !item ||
      typeof item !== 'object' ||
      !('value' in item) ||
      !('inclusive' in item) ||
      typeof item.inclusive !== 'boolean' ||
      item.value === null ||
      item.value === undefined
    )
      return encodeInvalid(name, 'range')
    const text = element(item.value, name)
    if (text === null) return encodeInvalid(name, 'range')
    if (typeof text !== 'string') return text
    return [item.inclusive ? closed : open, '"' + text.replace(/["\\]/gu, '\\$&') + '"']
  }
  const lower = bound(value.lower, '(', '[')
  if (!Array.isArray(lower)) return lower
  const upper = bound(value.upper, ')', ']')
  if (!Array.isArray(upper)) return upper
  return lower[0] + lower[1] + ',' + upper[1] + upper[0]
}
export function encodeRange(
  value: unknown,
  element: (item: unknown, name: string) => string | null | { readonly refused: string },
  name: string,
): string | null | { readonly refused: string } {
  return value === null || value === undefined ? null : writeRange(value, element, name)
}
export function decodeComposite(
  value: string | null,
  fields: readonly (readonly [string, (item: string | null) => unknown])[],
): unknown {
  if (value === null) return null
  const row: Record<string, unknown> = {}
  let index = 1
  for (const [name, element] of fields) {
    if (value[index] === ',' || value[index] === ')') row[name] = element(null)
    else {
      let text = ''
      let quoted = false
      while (index < value.length) {
        const character = value[index]!
        if (character === '"') {
          if (quoted && value[index + 1] === '"') {
            text += '"'
            index += 2
          } else {
            quoted = !quoted
            index++
          }
        } else if (character === '\\') {
          text += value[index + 1]
          index += 2
        } else if (!quoted && (character === ',' || character === ')')) break
        else {
          text += character
          index++
        }
      }
      row[name] = element(text)
    }
    index++
  }
  return row
}
export function encodeComposite(
  value: unknown,
  fields: readonly (readonly [
    string,
    (item: unknown, name: string) => string | null | { readonly refused: string },
  ])[],
  name: string,
): string | null | { readonly refused: string } {
  if (value === null || value === undefined) return null
  if (typeof value !== 'object' || Array.isArray(value)) return encodeInvalid(name, 'composite')
  const parts: string[] = []
  for (const [field, element] of fields) {
    const text = element((value as Record<string, unknown>)[field], name)
    if (text !== null && typeof text !== 'string') return text
    parts.push(text === null ? '' : '"' + text.replace(/["\\]/gu, '\\$&') + '"')
  }
  return '(' + parts.join(',') + ')'
}
export function decodeMultirange(
  value: string | null,
  element: (item: string | null) => unknown,
): unknown {
  if (value === null) return null
  const ranges: unknown[] = []
  for (let index = 1; value[index] !== '}';) {
    const [range, next] = readRange(value, index, element)
    ranges.push(range)
    index = value[next] === ',' ? next + 1 : next
  }
  return ranges
}
export function encodeMultirange(
  value: unknown,
  element: (item: unknown, name: string) => string | null | { readonly refused: string },
  name: string,
): string | null | { readonly refused: string } {
  if (value === null || value === undefined) return null
  if (!Array.isArray(value)) return encodeInvalid(name, 'multirange')
  const ranges: string[] = []
  for (const range of value) {
    const text = writeRange(range, element, name)
    if (typeof text !== 'string') return text
    ranges.push(text)
  }
  return '{' + ranges.join(',') + '}'
}
// Calendar arithmetic is proleptic Gregorian with astronomical years, as the server's is; output is
// read in the ISO date style that client libraries already assume.
export function temporalOutput(type: string, value: string): never {
  throw new TypeError(
    'Unexpected ' +
      type +
      ' output ' +
      JSON.stringify(value) +
      '; generated code reads the ISO DateStyle and the postgres or iso_8601 IntervalStyle',
  )
}
export function civilDays(year: number, month: number, day: number): number {
  const shifted = month <= 2 ? year - 1 : year
  const era = Math.floor(shifted / 400)
  const yearOfEra = shifted - era * 400
  const dayOfYear = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1
  return (
    era * 146097 +
    yearOfEra * 365 +
    Math.floor(yearOfEra / 4) -
    Math.floor(yearOfEra / 100) +
    dayOfYear -
    719468
  )
}
export function civilDate(days: number): [number, number, number] {
  const shifted = days + 719468
  const era = Math.floor(shifted / 146097)
  const dayOfEra = shifted - era * 146097
  const yearOfEra = Math.floor(
    (dayOfEra -
      Math.floor(dayOfEra / 1460) +
      Math.floor(dayOfEra / 36524) -
      Math.floor(dayOfEra / 146096)) /
      365,
  )
  const dayOfYear =
    dayOfEra - (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100))
  const shiftedMonth = Math.floor((5 * dayOfYear + 2) / 153)
  const month = shiftedMonth + (shiftedMonth < 10 ? 3 : -9)
  return [
    yearOfEra + era * 400 + (month <= 2 ? 1 : 0),
    month,
    dayOfYear - Math.floor((153 * shiftedMonth + 2) / 5) + 1,
  ]
}
export function serverDate(year: number, month: number, day: number): string {
  const pad = (part: number) => String(part).padStart(2, '0')
  return String(year <= 0 ? 1 - year : year).padStart(4, '0') + '-' + pad(month) + '-' + pad(day)
}
export function serverClock(microseconds: bigint): string {
  const pad = (part: bigint) => String(part).padStart(2, '0')
  return (
    pad(microseconds / 3600000000n) +
    ':' +
    pad((microseconds / 60000000n) % 60n) +
    ':' +
    pad((microseconds / 1000000n) % 60n) +
    '.' +
    String(microseconds % 1000000n).padStart(6, '0')
  )
}
export function serverTimestamp(
  value: unknown,
  field: string,
  name: string,
  type: string,
  zone: string,
): string | null {
  if (value === null || value === undefined) return null
  if (
    value &&
    typeof value === 'object' &&
    'infinity' in value &&
    (value.infinity === 1 || value.infinity === -1)
  )
    return value.infinity === 1 ? 'infinity' : '-infinity'
  if (
    !value ||
    typeof value !== 'object' ||
    !(field in value) ||
    typeof (value as Record<string, unknown>)[field] !== 'bigint'
  )
    return encodeInvalid(name, type)
  const microseconds = (value as Record<string, bigint>)[field]!
  let days = microseconds / 86400000000n
  if (days * 86400000000n > microseconds) days -= 1n
  const [year, month, day] = civilDate(Number(days))
  return (
    serverDate(year, month, day) +
    ' ' +
    serverClock(microseconds - days * 86400000000n) +
    zone +
    (year <= 0 ? ' BC' : '')
  )
}
export function readTimestamp(
  value: string,
  type: string,
  zoned: boolean,
): bigint | { infinity: 1 | -1 } {
  if (value === 'infinity') return { infinity: 1 }
  if (value === '-infinity') return { infinity: -1 }
  const match =
    /^([0-9]{4,})-([0-9]{2})-([0-9]{2}) ([0-9]{2}):([0-9]{2}):([0-9]{2})(?:\.([0-9]{1,6}))?(?:([+-])([0-9]{2})(?::([0-9]{2}))?(?::([0-9]{2}))?)?( BC)?$/u.exec(
      value,
    )
  if (!match || Boolean(match[8]) !== zoned) return temporalOutput(type, value)
  const year = match[12] ? 1 - Number(match[1]) : Number(match[1])
  const seconds = Number(match[4]) * 3600 + Number(match[5]) * 60 + Number(match[6])
  const offset = match[8]
    ? (match[8] === '-' ? -1 : 1) *
      (Number(match[9]) * 3600 + Number(match[10] ?? 0) * 60 + Number(match[11] ?? 0))
    : 0
  return (
    BigInt(civilDays(year, Number(match[2]), Number(match[3]))) * 86400000000n +
    BigInt(seconds - offset) * 1000000n +
    BigInt((match[7] ?? '').padEnd(6, '0'))
  )
}
// A date, timestamp or interval the server wrote under the session's style, given back where that is
// one read here; a style that is not, or is not known, is a conversion error naming its setting.
const styleRefusal = (setting: string, style: string | undefined): never => {
  throw new ConversionError(
    style === undefined
      ? 'A value cannot be read: its text depends on the setting ' +
          setting +
          ', which is not known'
      : 'A value cannot be read: the setting ' +
          setting +
          ' is "' +
          style +
          '", which is not read here',
  )
}
export function dateStyleText(
  settings: { readonly dateStyle?: PgContext['dateStyle'] | undefined },
  value: string | null,
): string | null {
  const style = settings.dateStyle?.value
  return value === null || style?.format === 'ISO'
    ? value
    : styleRefusal('dateStyle', style && style.format + ', ' + style.order)
}
export function intervalStyleText(
  settings: { readonly intervalStyle?: PgContext['intervalStyle'] | undefined },
  value: string | null,
): string | null {
  const style = settings.intervalStyle?.value
  return value === null || style === 'postgres' || style === 'iso_8601'
    ? value
    : styleRefusal('intervalStyle', style)
}
// A row as its decoders read it, or the conversion error one of them met.
export function decodedRow<Row>(read: () => Row): Result<Row, ConversionError> {
  try {
    return { ok: true, value: read() }
  } catch (error) {
    if (error instanceof ConversionError) return { ok: false, error }
    throw error
  }
}
export function decodeDate(value: string | null): string | null {
  if (value === null || value === 'infinity' || value === '-infinity') return value
  const match = /^([0-9]{4,})-([0-9]{2})-([0-9]{2})( BC)?$/u.exec(value)
  if (!match) return temporalOutput('date', value)
  const year = match[4] ? 1 - Number(match[1]) : Number(match[1])
  const text =
    year >= 0 && year <= 9999
      ? String(year).padStart(4, '0')
      : (year < 0 ? '-' : '+') + String(Math.abs(year)).padStart(6, '0')
  return text + '-' + match[2] + '-' + match[3]
}
export function encodeDate(
  value: unknown,
  name: string,
): string | null | { readonly refused: string } {
  if (value === null || value === undefined) return null
  if (typeof value !== 'string') return encodeInvalid(name, 'date')
  if (value === 'infinity' || value === '-infinity') return value
  const match = /^(?:([0-9]{4})|([+-][0-9]{6,}))-([0-9]{2})-([0-9]{2})$/u.exec(value)
  if (!match || match[2] === '-000000') return encodeRefused(name, 'date')
  const year = Number(match[1] ?? match[2])
  return serverDate(year, Number(match[3]), Number(match[4])) + (year <= 0 ? ' BC' : '')
}
export function decodeTimestamp(value: string | null): unknown {
  if (value === null) return null
  const read = readTimestamp(value, 'timestamp', false)
  return typeof read === 'bigint' ? { localMicroseconds: read } : read
}
export function encodeTimestamp(value: unknown, name: string): string | null {
  return serverTimestamp(value, 'localMicroseconds', name, 'timestamp', '')
}
export function decodeTimestamptz(value: string | null): unknown {
  if (value === null) return null
  const read = readTimestamp(value, 'timestamptz', true)
  return typeof read === 'bigint' ? { epochMicroseconds: read } : read
}
export function encodeTimestamptz(value: unknown, name: string): string | null {
  return serverTimestamp(value, 'epochMicroseconds', name, 'timestamptz', '+00')
}
export function readClock(value: string, type: string): [number, number] {
  const match =
    /^([0-9]{2}):([0-9]{2}):([0-9]{2})(?:\.([0-9]{1,6}))?(?:([+-])([0-9]{2})(?::([0-9]{2}))?(?::([0-9]{2}))?)?$/u.exec(
      value,
    )
  if (!match || Boolean(match[5]) !== (type === 'timetz')) return temporalOutput(type, value)
  const microseconds =
    (Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])) * 1000000 +
    Number((match[4] ?? '').padEnd(6, '0'))
  return [
    microseconds,
    match[5]
      ? (match[5] === '-' ? -1 : 1) *
        (Number(match[6]) * 3600 + Number(match[7] ?? 0) * 60 + Number(match[8] ?? 0))
      : 0,
  ]
}
export function decodeTime(value: string | null): unknown {
  return value === null ? null : { microseconds: readClock(value, 'time')[0] }
}
export function encodeTime(
  value: unknown,
  name: string,
): string | null | { readonly refused: string } {
  if (value === null || value === undefined) return null
  if (
    !value ||
    typeof value !== 'object' ||
    !('microseconds' in value) ||
    typeof value.microseconds !== 'number'
  )
    return encodeInvalid(name, 'time')
  if (!Number.isSafeInteger(value.microseconds) || value.microseconds < 0)
    return encodeRefused(name, 'time')
  return serverClock(BigInt(value.microseconds))
}
export function decodeTimetz(value: string | null): unknown {
  if (value === null) return null
  const [microseconds, offsetSeconds] = readClock(value, 'timetz')
  return { microseconds, offsetSeconds }
}
export function encodeTimetz(
  value: unknown,
  name: string,
): string | null | { readonly refused: string } {
  if (value === null || value === undefined) return null
  if (
    !value ||
    typeof value !== 'object' ||
    !('microseconds' in value) ||
    !('offsetSeconds' in value) ||
    typeof value.microseconds !== 'number' ||
    typeof value.offsetSeconds !== 'number'
  )
    return encodeInvalid(name, 'timetz')
  if (
    !Number.isSafeInteger(value.microseconds) ||
    value.microseconds < 0 ||
    !Number.isSafeInteger(value.offsetSeconds)
  )
    return encodeRefused(name, 'timetz')
  const offset = Math.abs(value.offsetSeconds)
  const pad = (part: number) => String(part).padStart(2, '0')
  return (
    serverClock(BigInt(value.microseconds)) +
    (value.offsetSeconds < 0 ? '-' : '+') +
    pad(Math.floor(offset / 3600)) +
    ':' +
    pad(Math.floor(offset / 60) % 60) +
    ':' +
    pad(offset % 60)
  )
}
export function decodeInterval(value: string | null): unknown {
  if (value === null) return null
  if (value === 'infinity') return { infinity: 1 }
  if (value === '-infinity') return { infinity: -1 }
  const fraction = (
    sign: string | undefined,
    whole: string | undefined,
    part: string | undefined,
  ) =>
    (sign === '-' ? -1n : 1n) *
    (BigInt(whole ?? 0) * 1000000n + BigInt((part ?? '').padEnd(6, '0')))
  const postgres =
    /^(?:([+-]?[0-9]+) years? ?)?(?:([+-]?[0-9]+) mons? ?)?(?:([+-]?[0-9]+) days? ?)?(?:([+-])?([0-9]+):([0-9]{2}):([0-9]{2})(?:\.([0-9]{1,6}))?)?$/u.exec(
      value,
    )
  if (postgres && value !== '')
    return {
      months: Number(postgres[1] ?? 0) * 12 + Number(postgres[2] ?? 0),
      days: Number(postgres[3] ?? 0),
      microseconds:
        (postgres[4] === '-' ? -1n : 1n) *
          ((BigInt(postgres[5] ?? 0) * 3600n + BigInt(postgres[6] ?? 0) * 60n) * 1000000n) +
        fraction(postgres[4], postgres[7], postgres[8]),
    }
  const iso =
    /^P(?:(-?[0-9]+)Y)?(?:(-?[0-9]+)M)?(?:(-?[0-9]+)D)?(?:T(?:(-?[0-9]+)H)?(?:(-?[0-9]+)M)?(?:(-?)([0-9]+)(?:\.([0-9]{1,6}))?S)?)?$/u.exec(
      value,
    )
  if (!iso) return temporalOutput('interval', value)
  return {
    months: Number(iso[1] ?? 0) * 12 + Number(iso[2] ?? 0),
    days: Number(iso[3] ?? 0),
    microseconds:
      (BigInt(iso[4] ?? 0) * 3600n + BigInt(iso[5] ?? 0) * 60n) * 1000000n +
      fraction(iso[6], iso[7], iso[8]),
  }
}
export function encodeInterval(
  value: unknown,
  name: string,
): string | null | { readonly refused: string } {
  if (value === null || value === undefined) return null
  if (
    value &&
    typeof value === 'object' &&
    'infinity' in value &&
    (value.infinity === 1 || value.infinity === -1)
  )
    return value.infinity === 1 ? 'infinity' : '-infinity'
  if (
    !value ||
    typeof value !== 'object' ||
    !('months' in value) ||
    !('days' in value) ||
    !('microseconds' in value) ||
    typeof value.months !== 'number' ||
    typeof value.days !== 'number' ||
    typeof value.microseconds !== 'bigint'
  )
    return encodeInvalid(name, 'interval')
  if (!Number.isSafeInteger(value.months) || !Number.isSafeInteger(value.days))
    return encodeRefused(name, 'interval')
  // Under the SQL-standard style a leading minus also negates later unsigned fields.
  const signed = (part: number | bigint) => (part < 0 ? '' : '+') + part
  return (
    signed(value.months) +
    ' mons ' +
    signed(value.days) +
    ' days ' +
    signed(value.microseconds) +
    ' microseconds'
  )
}
// Geometric output prints each float the way float8 output does, so every coordinate reads back
// exactly; input is written in the same notation.
export function geometryOutput(type: string, value: string): never {
  throw new TypeError('Unexpected ' + type + ' output ' + JSON.stringify(value))
}
export function geometryPoints(value: string): { x: number; y: number }[] {
  return [...value.matchAll(/\(([^,()]+),([^,()]+)\)/gu)].map((match) => ({
    x: Number(match[1]),
    y: Number(match[2]),
  }))
}
export function geometryNumber(value: unknown): value is number {
  return typeof value === 'number'
}
export function geometryText(value: number): string {
  return Object.is(value, -0) ? '-0' : String(value)
}
export function geometryPoint(value: unknown, name: string, type: string): string {
  if (
    !value ||
    typeof value !== 'object' ||
    !('x' in value) ||
    !('y' in value) ||
    !geometryNumber(value.x) ||
    !geometryNumber(value.y)
  )
    return encodeInvalid(name, type)
  return '(' + geometryText(value.x) + ',' + geometryText(value.y) + ')'
}
export function geometryPointList(value: unknown, name: string, type: string): string {
  if (!Array.isArray(value)) return encodeInvalid(name, type)
  return value.map((point) => geometryPoint(point, name, type)).join(',')
}
export function decodePoint(value: string | null): unknown {
  if (value === null) return null
  const points = geometryPoints(value)
  return points.length === 1 ? points[0] : geometryOutput('point', value)
}
export function encodePoint(value: unknown, name: string): string | null {
  return value === null || value === undefined ? null : geometryPoint(value, name, 'point')
}
export function decodeLine(value: string | null): unknown {
  if (value === null) return null
  const match = /^\{([^,]+),([^,]+),([^}]+)\}$/u.exec(value)
  return match
    ? { a: Number(match[1]), b: Number(match[2]), c: Number(match[3]) }
    : geometryOutput('line', value)
}
export function encodeLine(value: unknown, name: string): string | null {
  if (value === null || value === undefined) return null
  if (
    !value ||
    typeof value !== 'object' ||
    !('a' in value) ||
    !('b' in value) ||
    !('c' in value) ||
    !geometryNumber(value.a) ||
    !geometryNumber(value.b) ||
    !geometryNumber(value.c)
  )
    return encodeInvalid(name, 'line')
  return (
    '{' + geometryText(value.a) + ',' + geometryText(value.b) + ',' + geometryText(value.c) + '}'
  )
}
export function decodeLseg(value: string | null): unknown {
  if (value === null) return null
  const points = geometryPoints(value)
  return points.length === 2 ? { start: points[0], end: points[1] } : geometryOutput('lseg', value)
}
export function encodeLseg(value: unknown, name: string): string | null {
  if (value === null || value === undefined) return null
  if (!value || typeof value !== 'object' || !('start' in value) || !('end' in value))
    return encodeInvalid(name, 'lseg')
  return (
    '[' +
    geometryPoint(value.start, name, 'lseg') +
    ',' +
    geometryPoint(value.end, name, 'lseg') +
    ']'
  )
}
export function decodeBox(value: string | null): unknown {
  if (value === null) return null
  const points = geometryPoints(value)
  return points.length === 2 ? { high: points[0], low: points[1] } : geometryOutput('box', value)
}
export function encodeBox(value: unknown, name: string): string | null {
  if (value === null || value === undefined) return null
  if (!value || typeof value !== 'object' || !('high' in value) || !('low' in value))
    return encodeInvalid(name, 'box')
  return geometryPoint(value.high, name, 'box') + ',' + geometryPoint(value.low, name, 'box')
}
export function decodePath(value: string | null): unknown {
  if (value === null) return null
  if (value[0] !== '[' && value[0] !== '(') return geometryOutput('path', value)
  return { closed: value[0] === '(', points: geometryPoints(value) }
}
export function encodePath(value: unknown, name: string): string | null {
  if (value === null || value === undefined) return null
  if (
    !value ||
    typeof value !== 'object' ||
    !('closed' in value) ||
    !('points' in value) ||
    typeof value.closed !== 'boolean'
  )
    return encodeInvalid(name, 'path')
  const points = geometryPointList(value.points, name, 'path')
  return value.closed ? '(' + points + ')' : '[' + points + ']'
}
export function decodePolygon(value: string | null): unknown {
  return value === null ? null : { points: geometryPoints(value) }
}
export function encodePolygon(value: unknown, name: string): string | null {
  if (value === null || value === undefined) return null
  if (!value || typeof value !== 'object' || !('points' in value))
    return encodeInvalid(name, 'polygon')
  return '(' + geometryPointList(value.points, name, 'polygon') + ')'
}
export function decodeCircle(value: string | null): unknown {
  if (value === null) return null
  const match = /^<\(([^,]+),([^)]+)\),([^>]+)>$/u.exec(value)
  return match
    ? { center: { x: Number(match[1]), y: Number(match[2]) }, radius: Number(match[3]) }
    : geometryOutput('circle', value)
}
export function encodeCircle(value: unknown, name: string): string | null {
  if (value === null || value === undefined) return null
  if (
    !value ||
    typeof value !== 'object' ||
    !('center' in value) ||
    !('radius' in value) ||
    !geometryNumber(value.radius)
  )
    return encodeInvalid(name, 'circle')
  return '<' + geometryPoint(value.center, name, 'circle') + ',' + geometryText(value.radius) + '>'
}
// An array has the dimension counts its type declares, never ones inferred from nesting: each
// declared level is a list, and an element that is itself a list stays one element.
export function arrayDimensionError(
  depth: number,
  dimensions: readonly number[],
  setting: string,
): never {
  throw new Error(
    'The server returned an array of ' +
      depth +
      ' dimensions where ' +
      setting +
      ' allows ' +
      dimensions.join(' or '),
  )
}
export function decodeArray(
  value: string | null,
  element: (item: string | null) => unknown,
  delimiter: string,
  dimensions: readonly number[],
  setting: string,
): unknown {
  if (value === null) return null
  // The server's array output; anything else means the codec does not fit the column.
  const malformed = (): never => {
    throw new TypeError('Malformed array text: ' + JSON.stringify(value))
  }
  let index = value.startsWith('[') ? value.indexOf('=') + 1 : 0
  if (value[index] !== '{') malformed()
  let depth = 0
  while (value[index + depth] === '{') depth++
  if (value[index + depth] === '}' && depth === 1) depth = 0
  if (depth && !dimensions.includes(depth)) arrayDimensionError(depth, dimensions, setting)
  const list = (): unknown[] => {
    index++
    const items: unknown[] = []
    if (value[index] === '}') {
      index++
      return items
    }
    for (;;) {
      if (value[index] === '{') items.push(list())
      else if (value[index] === '"') {
        let text = ''
        for (index++; value[index] !== '"'; index++) {
          if (index >= value.length) malformed()
          text += value[index] === '\\' ? value[++index] : value[index]
        }
        index++
        items.push(element(text))
      } else {
        const start = index
        while (value[index] !== delimiter && value[index] !== '}')
          if (++index > value.length) malformed()
        const text = value.slice(start, index)
        items.push(element(text === 'NULL' ? null : text))
      }
      if (value[index] !== delimiter && value[index] !== '}') malformed()
      if (value[index++] === '}') return items
    }
  }
  const elements = list()
  return dimensions.length === 1 ? elements : { dimensions: depth || dimensions[0], elements }
}
export function encodeArray(
  value: unknown,
  element: (item: unknown, name: string) => string | null | { readonly refused: string },
  delimiter: string,
  dimensions: readonly number[],
  name: string,
): string | null | { readonly refused: string } {
  if (value === null || value === undefined) return null
  let depth = dimensions[0]!
  if (dimensions.length > 1) {
    if (
      !value ||
      typeof value !== 'object' ||
      !('dimensions' in value) ||
      !('elements' in value) ||
      typeof value.dimensions !== 'number' ||
      !dimensions.includes(value.dimensions)
    )
      return encodeInvalid(name, 'array')
    depth = value.dimensions
    value = value.elements
  }
  const list = (items: unknown, level: number): string | { readonly refused: string } => {
    if (!Array.isArray(items)) return encodeInvalid(name, 'array')
    const parts: string[] = []
    for (const item of items) {
      const text = level > 1 ? list(item, level - 1) : item === null ? null : element(item, name)
      if (text !== null && typeof text !== 'string') return text
      parts.push(
        level > 1 ? text! : text === null ? 'NULL' : '"' + text.replace(/[\\"]/gu, '\\$&') + '"',
      )
    }
    return '{' + parts.join(delimiter) + '}'
  }
  return list(value, depth)
}
