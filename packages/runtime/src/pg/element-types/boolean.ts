import type { OrderedElementType } from '../../element-type.js'
import { arrayElementFromBool, makeTextValue } from '../../evaluator/checkruntime/values.js'
import { scalarBooleanFromText } from '../../evaluator/pg_catalog/scalar_input.js'
import { wrapBool } from '../../wraps.js'
import { readElement } from './reading.js'

/** The element type of bool. */
export const boolType: OrderedElementType<boolean> = {
  type: 'bool',
  identity: 'pg_catalog.bool',
  family: 9,
  delimiter: ',',
  session: false,
  check: (value) => {
    if (typeof value !== 'boolean') throw new TypeError('A bool is a boolean')
    return { ok: true, value }
  },
  parse: (text) =>
    readElement('bool', scalarBooleanFromText(makeTextValue(text)), (read: boolean) => read),
  wrap: (value) => arrayElementFromBool(wrapBool(value)),
  equals: (left, right) => left === right,
  key: (value) => (value ? 't' : 'f'),
  compare: (left, right) => Number(left) - Number(right),
}
