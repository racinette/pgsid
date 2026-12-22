import {
  float4Number,
  float8Number,
  makeBoolValue,
  makeFloat4Value,
  makeFloat8Value,
  makeInt2Value,
  makeInt4Value,
  makeInt8Value,
  makeCidValue,
  makeNameTextValue,
  makeOidValue,
  makeTextValue,
  makeXid8Bits,
  makeXidValue,
  type BoolValue,
  type ByteaValue,
  type CidValue,
  type Float4Value,
  type Float8Value,
  type Int2Value,
  type Int4Value,
  type Int8Value,
  type OidValue,
  type TextValue,
  type Xid8Value,
  type XidValue,
} from './evaluator/checkruntime/values.js'
import { convertString } from './text-encoding.js'
import type { TextArgument } from './text-arguments.js'
import type { Cid, Float4, Int2, Int4, Int8, Oid, Xid, Xid8 } from './pg/typed.js'

// Each native type's value as the evaluator holds it, from the plain value, and back. A wrap
// converts a value its type already admits and parses nothing; the wraps of a string are the ones
// that refuse, since a string can hold what PostgreSQL text cannot. Generated code reads a typed
// value's own value before it wraps it.

export const wrapBool = (value: boolean): BoolValue => makeBoolValue(value)
export const wrapInt2 = (value: Int2): Int2Value => makeInt2Value(value)
export const wrapInt4 = (value: Int4): Int4Value => makeInt4Value(value)
export const wrapInt8 = (value: Int8): Int8Value => makeInt8Value(value)
// JavaScript keeps no NaN's bits, so a NaN is the evaluator's NaN of no particular bits.
export const wrapFloat4 = (value: Float4): Float4Value =>
  Number.isNaN(value) ? { kind: 'UnspecifiedNan' } : makeFloat4Value(value)
export const wrapFloat8 = (value: number): Float8Value =>
  Number.isNaN(value) ? { kind: 'UnspecifiedNan' } : makeFloat8Value(value)
export const wrapBytea = (value: Uint8Array): ByteaValue => ({ kind: 'Value', value })
export const wrapOid = (value: Oid): OidValue => makeOidValue(BigInt(value))
export const wrapXid = (value: Xid): XidValue => makeXidValue(BigInt(value))
export const wrapCid = (value: Cid): CidValue => makeCidValue(BigInt(value))
// The evaluator holds the identifier's 64 bits as a signed integer.
export const wrapXid8 = (value: Xid8): Xid8Value => makeXid8Bits(BigInt.asIntN(64, value))

// The server refuses a NUL, and the bytes of a lone surrogate, whatever its encoding, which UTF8
// stands for here: what else it refuses, the encoding decides.
const refused = (value: string): TextValue | undefined => {
  const converted = convertString(value, 'UTF8')
  return converted.kind === 'Refused' ? { kind: 'Error', value: converted.value } : undefined
}

// text, varchar and bpchar.
export const wrapText = (value: string): TextValue => refused(value) ?? makeTextValue(value)
export const wrapName = (value: string): TextValue => refused(value) ?? makeNameTextValue(value)
// A value of any of the four, which its constructor checked.
export const wrapTextValue = (value: TextArgument): TextValue => makeTextValue(value.value)

export const unwrapBool = (payload: boolean): boolean => payload
export const unwrapInt2 = (payload: number): Int2 => payload as Int2
export const unwrapInt4 = (payload: number): Int4 => payload as Int4
export const unwrapInt8 = (payload: bigint): Int8 => payload as Int8
export const unwrapFloat4 = (payload: number): Float4 => float4Number(payload) as Float4
export const unwrapFloat8 = (payload: bigint): number => float8Number(payload)
export const unwrapBytea = (payload: Uint8Array): Uint8Array => payload
export const unwrapText = (payload: string): string => payload
export const unwrapOid = (payload: bigint): Oid => Number(payload) as Oid
export const unwrapXid = (payload: bigint): Xid => Number(payload) as Xid
export const unwrapCid = (payload: bigint): Cid => Number(payload) as Cid
export const unwrapXid8 = (payload: bigint): Xid8 => BigInt.asUintN(64, payload) as Xid8
