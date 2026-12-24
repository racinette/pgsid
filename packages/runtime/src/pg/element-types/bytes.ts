import type { OrderedElementType } from '../../element-type.js'
import { arrayElementFromBytea, makeTextValue } from '../../evaluator/checkruntime/values.js'
import { byteacmp2x4q } from '../../evaluator/pg_catalog/bytea_core.js'
import { byteaFromText } from '../../evaluator/pg_catalog/bytea_input.js'
import { elementText } from '../../array.js'
import { wrapBytea } from '../../wraps.js'
import { readElement } from './reading.js'

const compare = (left: Uint8Array, right: Uint8Array): number => {
  const order = byteacmp2x4q(wrapBytea(left), wrapBytea(right), false, true)
  if (order.kind !== 'Value') throw new Error('The evaluator left a bytea comparison undecided')
  return order.value
}

/** The element type of bytea. */
export const byteaType: OrderedElementType<Uint8Array> = {
  type: 'bytea',
  identity: 'pg_catalog.bytea',
  family: 15,
  delimiter: ',',
  session: false,
  check: (value) => {
    if (!(value instanceof Uint8Array)) throw new TypeError('A bytea is a Uint8Array')
    // The container holds bytes of its own, which its maker cannot change after a check has read them.
    return { ok: true, value: new Uint8Array(value) }
  },
  parse: (text) =>
    readElement('bytea', byteaFromText(makeTextValue(text)), (bytes: Uint8Array) => bytes),
  wrap: (value) => arrayElementFromBytea(wrapBytea(value)),
  equals: (left, right) => compare(left, right) === 0,
  key: (value) => elementText(byteaType as never, value),
  compare,
}
