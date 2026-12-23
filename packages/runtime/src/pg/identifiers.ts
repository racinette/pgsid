import { oidFromIntegerText } from '../evaluator/pg_catalog/oid_input.js'
import {
  cidFromIntegerText,
  xidFromIntegerText,
} from '../evaluator/pg_catalog/system_identifiers.js'
import { xid8FromIntegerText } from '../evaluator/pg_catalog/xid8_input.js'
import { evaluated, expect, numberText } from './refusal.js'
import { Typed, typedResult, typedToken, type TypedResult } from './typed.js'
import type { Cid, Oid, Xid, Xid8 } from './typed.js'
export type { Cid, Oid, Xid, Xid8 } from './typed.js'

class OidValue<V extends Oid | null> extends Typed<'oid', V> {
  constructor(value: V) {
    super(typedToken(), 'oid', value)
  }
}
class XidValue<V extends Xid | null> extends Typed<'xid', V> {
  constructor(value: V) {
    super(typedToken(), 'xid', value)
  }
}
class CidValue<V extends Cid | null> extends Typed<'cid', V> {
  constructor(value: V) {
    super(typedToken(), 'cid', value)
  }
}
class Xid8Value<V extends Xid8 | null> extends Typed<'xid8', V> {
  constructor(value: V) {
    super(typedToken(), 'xid8', value)
  }
}

// An identifier from a number takes the type's range and refuses a negative number, which the
// server's text input would wrap into another identifier.
const identifier = <V>(
  value: number,
  read: (text: string) => { readonly kind: string },
  name: string,
) => {
  expect(value, 'number', name)
  return evaluated(read(numberText(value)), (units: bigint) => Number(units) as V)
}

/** oid: an integer in 0..4294967295. */
export const oid = (value: number): TypedResult<'oid', Oid> =>
  typedResult(identifier<Oid>(value, oidFromIntegerText, 'oid'), (held) => new OidValue(held))
/** The NULL of oid. */
export const nullOid: Typed<'oid', null> = /* @__PURE__ */ new OidValue(null)

/** xid: an integer in 0..4294967295. */
export const xid = (value: number): TypedResult<'xid', Xid> =>
  typedResult(identifier<Xid>(value, xidFromIntegerText, 'xid'), (held) => new XidValue(held))
/** The NULL of xid. */
export const nullXid: Typed<'xid', null> = /* @__PURE__ */ new XidValue(null)

/** cid: an integer in 0..4294967295. */
export const cid = (value: number): TypedResult<'cid', Cid> =>
  typedResult(identifier<Cid>(value, cidFromIntegerText, 'cid'), (held) => new CidValue(held))
/** The NULL of cid. */
export const nullCid: Typed<'cid', null> = /* @__PURE__ */ new CidValue(null)

/** xid8: a bigint in 0..2^64-1. */
export const xid8 = (value: bigint): TypedResult<'xid8', Xid8> => {
  expect(value, 'bigint', 'xid8')
  return typedResult(
    // The evaluator holds the identifier's 64 bits as a signed integer.
    evaluated(
      xid8FromIntegerText(value.toString()),
      (bits: bigint) => BigInt.asUintN(64, bits) as Xid8,
    ),
    (held) => new Xid8Value(held),
  )
}
/** The NULL of xid8. */
export const nullXid8: Typed<'xid8', null> = /* @__PURE__ */ new Xid8Value(null)
