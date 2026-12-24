import type { TextElementType } from '../../element-type.js'
import {
  arrayElementFromText,
  makeNameTextValue,
  makeTextValue,
  type Int4Value,
  type TextValue,
} from '../../evaluator/checkruntime/values.js'
import { bpchareqNpys } from '../../evaluator/pg_catalog/character.js'
import { textVc4r } from '../../evaluator/pg_catalog/character_text.js'
import { bpcharcmpB8vl, bttextcmpPuxw } from '../../evaluator/pg_catalog/text_order.js'
import type { Result, SqlError } from '../../queryable.js'
import type { Settings } from '../../settings.js'
import { collationPart } from '../../text-arguments.js'
import { collationC, collationDefault, type Collation } from '../collation.js'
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
