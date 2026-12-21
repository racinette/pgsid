import { oidFromIntegerText } from '../evaluator/pg_catalog/oid_input.js'
import {
  cidFromIntegerText,
  xidFromIntegerText,
} from '../evaluator/pg_catalog/system_identifiers.js'
import { xid8FromIntegerText } from '../evaluator/pg_catalog/xid8_input.js'
import { evaluated, expect, numberText } from './refusal.js'
import { Typed, checkedType, typedToken, type CheckedType } from './typed.js'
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
const identifier =
  <V>(read: (text: string) => { readonly kind: string }, name: string) =>
  (value: number) => {
    expect(value, 'number', name)
    return evaluated(read(numberText(value)), (units: bigint) => Number(units) as V)
  }

/** oid: an integer in 0..4294967295. */
export const oid: CheckedType<'oid', Oid, number> = checkedType(
  (value: Oid | null) => new OidValue(value),
  identifier<Oid>(oidFromIntegerText, 'oid'),
)
/** xid: an integer in 0..4294967295. */
export const xid: CheckedType<'xid', Xid, number> = checkedType(
  (value: Xid | null) => new XidValue(value),
  identifier<Xid>(xidFromIntegerText, 'xid'),
)
/** cid: an integer in 0..4294967295. */
export const cid: CheckedType<'cid', Cid, number> = checkedType(
  (value: Cid | null) => new CidValue(value),
  identifier<Cid>(cidFromIntegerText, 'cid'),
)
/** xid8: a bigint in 0..2^64-1. */
export const xid8: CheckedType<'xid8', Xid8, bigint> = checkedType(
  (value: Xid8 | null) => new Xid8Value(value),
  (value: bigint) => {
    expect(value, 'bigint', 'xid8')
    // The evaluator holds the identifier's 64 bits as a signed integer.
    return evaluated(
      xid8FromIntegerText(value.toString()),
      (bits: bigint) => BigInt.asUintN(64, bits) as Xid8,
    )
  },
)
