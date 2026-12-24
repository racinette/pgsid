import type { EqualElementType, OrderedElementType } from '../../element-type.js'
import {
  arrayElementFromCid,
  arrayElementFromOid,
  arrayElementFromXid,
  arrayElementFromXid8,
  makeTextValue,
} from '../../evaluator/checkruntime/values.js'
import { oidFromText } from '../../evaluator/pg_catalog/oid_input.js'
import { cidFromText, xidFromText } from '../../evaluator/pg_catalog/system_identifiers.js'
import { xid8FromText } from '../../evaluator/pg_catalog/xid8_input.js'
import { identifierInputArgument } from '../../setting-arguments.js'
import {
  unwrapCid,
  unwrapOid,
  unwrapXid,
  unwrapXid8,
  wrapCid,
  wrapOid,
  wrapXid,
  wrapXid8,
} from '../../wraps.js'
import { cid, oid, xid, xid8 } from '../identifiers.js'
import { plainResult, type Cid, type Oid, type Xid, type Xid8 } from '../typed.js'
import { readElement } from './reading.js'

/** The element type of oid. */
export const oidType: OrderedElementType<Oid, number> = {
  type: 'oid',
  identity: 'pg_catalog.oid',
  family: 33,
  delimiter: ',',
  session: false,
  check: (value) => plainResult(oid(value)),
  parse: (text, settings) =>
    readElement(
      'oid',
      oidFromText(makeTextValue(text), identifierInputArgument(settings)),
      unwrapOid,
      settings,
      ['identifierInput'],
    ),
  wrap: (value) => arrayElementFromOid(wrapOid(value)),
  equals: (left, right) => left === right,
  key: String,
  compare: (left, right) => (left < right ? -1 : left > right ? 1 : 0),
}

/** The element type of xid, which the server does not order. */
export const xidType: EqualElementType<Xid, number> = {
  type: 'xid',
  identity: 'pg_catalog.xid',
  family: 34,
  delimiter: ',',
  session: false,
  check: (value) => plainResult(xid(value)),
  parse: (text, settings) =>
    readElement(
      'xid',
      xidFromText(makeTextValue(text), identifierInputArgument(settings)),
      unwrapXid,
      settings,
      ['identifierInput'],
    ),
  wrap: (value) => arrayElementFromXid(wrapXid(value)),
  equals: (left, right) => left === right,
  key: String,
}

/** The element type of cid, which the server does not order. */
export const cidType: EqualElementType<Cid, number> = {
  type: 'cid',
  identity: 'pg_catalog.cid',
  family: 35,
  delimiter: ',',
  session: false,
  check: (value) => plainResult(cid(value)),
  parse: (text, settings) =>
    readElement(
      'cid',
      cidFromText(makeTextValue(text), identifierInputArgument(settings)),
      unwrapCid,
      settings,
      ['identifierInput'],
    ),
  wrap: (value) => arrayElementFromCid(wrapCid(value)),
  equals: (left, right) => left === right,
  key: String,
}

/** The element type of xid8. */
export const xid8Type: OrderedElementType<Xid8, bigint> = {
  type: 'xid8',
  identity: 'pg_catalog.xid8',
  family: 37,
  delimiter: ',',
  session: false,
  check: (value) => plainResult(xid8(value)),
  parse: (text, settings) =>
    readElement(
      'xid8',
      xid8FromText(makeTextValue(text), identifierInputArgument(settings)),
      unwrapXid8,
      settings,
      ['identifierInput'],
    ),
  wrap: (value) => arrayElementFromXid8(wrapXid8(value)),
  equals: (left, right) => left === right,
  key: String,
  compare: (left, right) => (left < right ? -1 : left > right ? 1 : 0),
}
