import {
  makeTextValue,
  pgLsnNull,
  tidNull,
  type PgLsnValue,
  type TidValue,
} from './evaluator/checkruntime/values.js'
import { pgLsnFromText } from './evaluator/pg_catalog/pg_lsn_input.js'
import { tidFromText } from './evaluator/pg_catalog/tid_input.js'
import { encodeInvalid, plainValue } from './codecs.js'
import { PgLsn, pgLsnOfPayload, pgLsnPayload } from './pg-lsn.js'
import { Tid, tidOfPayload, tidPayload } from './tid.js'

// pg_lsn and tid are read into the values of their modules and sent as their text.

const decoded = (read: PgLsnValue | TidValue, type: string): bigint => {
  if (read.kind !== 'Value') throw new Error('The server sent text that is no ' + type)
  return read.value
}
export function decodePgLsn(value: string | null): PgLsn | null {
  return value === null
    ? null
    : pgLsnOfPayload(decoded(pgLsnFromText(makeTextValue(value)), 'pg_lsn'))
}
// The server prints a tid's numbers as every C library reads them.
export function decodeTid(value: string | null): Tid | null {
  return value === null ? null : tidOfPayload(decoded(tidFromText(makeTextValue(value), 0), 'tid'))
}
export function encodePgLsn(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  return isPgLsn(value) ? value.toString() : encodeInvalid(name, 'pg_lsn')
}
export function encodeTid(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  return isTid(value) ? value.toString() : encodeInvalid(name, 'tid')
}
export const isPgLsn = (value: unknown): value is PgLsn => value instanceof PgLsn
export const isTid = (value: unknown): value is Tid => value instanceof Tid
export const wrapPgLsn = (value: PgLsn): PgLsnValue => ({
  kind: 'Value',
  value: pgLsnPayload(value),
})
export const wrapTid = (value: Tid): TidValue => ({ kind: 'Value', value: tidPayload(value) })
export function unwrapPgLsn(payload: bigint): PgLsn {
  return pgLsnOfPayload(payload)
}
export function unwrapTid(payload: bigint): Tid {
  return tidOfPayload(payload)
}
// The evaluator's value of an expression's parameter.
export function receivedPgLsn(value: unknown, name: string): PgLsnValue {
  value = plainValue(value)
  if (value === null || value === undefined) return pgLsnNull()
  return isPgLsn(value) ? wrapPgLsn(value) : encodeInvalid(name, 'pg_lsn')
}
export function receivedTid(value: unknown, name: string): TidValue {
  value = plainValue(value)
  if (value === null || value === undefined) return tidNull()
  return isTid(value) ? wrapTid(value) : encodeInvalid(name, 'tid')
}
