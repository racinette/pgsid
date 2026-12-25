import type { Modifier, TextElementType } from '../../element-type.js'
import {
  arrayElementFromText,
  makeBoolValue,
  makeInt4Value,
  makeNameTextValue,
  makeTextValue,
  type Int4Value,
  type TextValue,
} from '../../evaluator/checkruntime/values.js'
import { bpchareqNpys } from '../../evaluator/pg_catalog/character.js'
import { textVc4r } from '../../evaluator/pg_catalog/character_text.js'
import { bpcharcmpB8vl, bttextcmpPuxw } from '../../evaluator/pg_catalog/text_order.js'
import { bpchar2uas, varchar2rhn } from '../../evaluator/pg_catalog/text_width.js'
import type { Result, SqlError } from '../../queryable.js'
import type { ServerEncoding, Settings } from '../../settings.js'
import { collationPart } from '../../text-arguments.js'
import { undecidedEncoding } from '../../server-encoding.js'
import { collationC, collationDefault, type Collation } from '../collation.js'
import { result } from '../results.js'
import { bpchar, name, text, varchar } from '../text.js'
import { plainResult, type TypedResult } from '../typed.js'

const compared = (
  compare: (left: TextValue, right: TextValue, musl: boolean, signOnly: boolean) => Int4Value,
  call: string,
) => {
  return (left: string, right: string, collation: Collation | undefined): number => {
    // The order there is, which is C's, compares characters by their code points.
    collationPart(call, collation!, 'order')
    const order = compare(makeTextValue(left), makeTextValue(right), false, true)
    if (order.kind !== 'Value') throw new Error('The evaluator left a text comparison undecided')
    return order.value
  }
}

const textElementType = <T extends string>(
  type: 'text' | 'varchar' | 'bpchar' | 'name',
  identity: string,
  make: (settings: Settings, value: string) => TypedResult<T, string>,
  collation: Collation,
  wrap: (value: string) => TextValue,
): TextElementType => {
  const read = (value: string, settings: Settings): Result<string, SqlError> =>
    plainResult(make(settings, value))
  return {
    type,
    identity,
    family: 8,
    delimiter: ',',
    session: false,
    collated: true,
    collation,
    check: read,
    parse: read,
    wrap: (value) => arrayElementFromText(wrap(value)),
    equals: (left, right) => left === right,
    key: (value) => value,
    compare: compared(bttextcmpPuxw, 'bttextcmp'),
  }
}

/** The element type of text. */
export const textType: TextElementType = /* @__PURE__ */ textElementType(
  'text',
  'pg_catalog.text',
  text,
  collationDefault,
  makeTextValue,
)
/** The element type of varchar. */
export const varcharType: TextElementType = /* @__PURE__ */ textElementType(
  'varchar',
  'pg_catalog."varchar"',
  varchar,
  collationDefault,
  makeTextValue,
)
/** The element type of name, whose elements the server cuts to its limit on an identifier's bytes. */
export const nameType: TextElementType = /* @__PURE__ */ textElementType(
  'name',
  'pg_catalog.name',
  name,
  collationC,
  makeNameTextValue,
)

const unpadded = (value: string): string => {
  const read = textVc4r(makeTextValue(value))
  if (read.kind !== 'Value') throw new Error('The evaluator wrote no text for a bpchar')
  return read.value
}
const samePadded = (left: string, right: string): boolean => {
  const equal = bpchareqNpys(makeTextValue(left), makeTextValue(right))
  if (equal.kind !== 'Value') throw new Error('The evaluator left a text comparison undecided')
  return equal.value
}
/** The element type of bpchar, whose equality and order ignore the spaces that end a value. */
export const bpcharType: TextElementType = /* @__PURE__ */ (() => ({
  ...textElementType('bpchar', 'pg_catalog.bpchar', bpchar, collationDefault, makeTextValue),
  equals: samePadded,
  key: unpadded,
  compare: compared(bpcharcmpB8vl, 'bpcharcmp'),
}))()

// The server counts characters of its encoding, which under SQL_ASCII are bytes. Those a modifier cuts are
// spaces, so what is left of the bytes is the text of them.
const widthModifier =
  (type: string, coerce: typeof varchar2rhn): Modifier<string> =>
  (value, typeMod, settings) => {
    const width = (given: string): Result<string, SqlError> =>
      result(
        coerce(makeTextValue(given), makeInt4Value(typeMod), makeBoolValue(false)),
        (read: string) => read,
      )
    // eslint-disable-next-line no-control-regex
    if (/^[\0-\x7f]*$/u.test(value)) return width(value)
    const encoding = settings.serverEncoding
    if (encoding === undefined) throw undecidedEncoding(type, encoding)
    if (encoding.value !== 'SQL_ASCII') return width(value)
    const read = width(
      Array.from(new TextEncoder().encode(value), (byte) => String.fromCharCode(byte)).join(''),
    )
    return read.ok
      ? {
          ok: true,
          value: new TextDecoder('utf-8', { ignoreBOM: true }).decode(
            Uint8Array.from(read.value, (character) => character.charCodeAt(0)),
          ),
        }
      : read
  }

/** What a type modifier makes of a varchar, as the server reads a parameter of a type that has one. */
export const varcharModifier: Modifier<string> = /* @__PURE__ */ widthModifier(
  'varchar',
  varchar2rhn,
)
/** The same of a bpchar, which it pads with spaces. */
export const bpcharModifier: Modifier<string> = /* @__PURE__ */ widthModifier('bpchar', bpchar2uas)

/**
 * What the server makes of a value read as a name: it cuts one longer than its limit on an identifier's bytes. Every
 * server encoding holds ASCII alike, so a value of it is read without one.
 */
export const nameModifier: Modifier<string> = (value, _typeMod, settings) =>
  plainResult(
    name(
      // eslint-disable-next-line no-control-regex
      settings.serverEncoding === undefined && /^[\0-\x7f]*$/u.test(value)
        ? { ...settings, serverEncoding: { value: 'UTF8' } as ServerEncoding }
        : settings,
      value,
    ),
  )
