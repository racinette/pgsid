import type { OrderedElementType } from '../../element-type.js'
import {
  arrayElementFromInt2,
  arrayElementFromInt4,
  arrayElementFromInt8,
  makeTextValue,
} from '../../evaluator/checkruntime/values.js'
import { scalarIntegerFromText } from '../../evaluator/pg_catalog/scalar_input.js'
import { wrapInt2, wrapInt4, wrapInt8 } from '../../wraps.js'
import { int2, int4, int8 } from '../integers.js'
import { plainResult, type Int2, type Int4, type Int8 } from '../typed.js'
import { readElement } from './reading.js'

const order = <T extends number | bigint>(left: T, right: T): number =>
  left < right ? -1 : left > right ? 1 : 0

/** The element type of int2. */
export const int2Type: OrderedElementType<Int2, number> = {
  type: 'int2',
  identity: 'pg_catalog.int2',
  family: 1,
  delimiter: ',',
  session: false,
  check: (value) => plainResult(int2(value)),
  parse: (text) =>
    readElement(
      'int2',
      scalarIntegerFromText(makeTextValue(text), 16),
      (read: bigint) => Number(read) as Int2,
    ),
  wrap: (value) => arrayElementFromInt2(wrapInt2(value)),
  equals: (left, right) => left === right,
  key: String,
  compare: order,
}

/** The element type of int4. */
export const int4Type: OrderedElementType<Int4, number> = {
  type: 'int4',
  identity: 'pg_catalog.int4',
  family: 2,
  delimiter: ',',
  session: false,
  check: (value) => plainResult(int4(value)),
  parse: (text) =>
    readElement(
      'int4',
      scalarIntegerFromText(makeTextValue(text), 32),
      (read: bigint) => Number(read) as Int4,
    ),
  wrap: (value) => arrayElementFromInt4(wrapInt4(value)),
  equals: (left, right) => left === right,
  key: String,
  compare: order,
}

/** The element type of int8. */
export const int8Type: OrderedElementType<Int8, bigint> = {
  type: 'int8',
  identity: 'pg_catalog.int8',
  family: 3,
  delimiter: ',',
  session: false,
  check: (value) => plainResult(int8(value)),
  parse: (text) =>
    readElement(
      'int8',
      scalarIntegerFromText(makeTextValue(text), 64),
      (read: bigint) => read as Int8,
    ),
  wrap: (value) => arrayElementFromInt8(wrapInt8(value)),
  equals: (left, right) => left === right,
  key: String,
  compare: order,
}
