import {
  snapshotNull,
  type SnapshotPayload,
  type SnapshotValue,
} from './evaluator/checkruntime/values.js'
import { encodeInvalid, plainValue } from './codecs.js'
import { pgSnapshotOfPayload, txidSnapshotOfPayload } from './snapshot-text.js'
import { PgSnapshot, pgSnapshotOfText, TxidSnapshot, txidSnapshotOfText } from './snapshots.js'

// A snapshot is read into a value that keeps the server's text, and is sent as it.

export function decodePgSnapshot(value: string | null): PgSnapshot | null {
  return value === null ? null : pgSnapshotOfText(value)
}
export function decodeTxidSnapshot(value: string | null): TxidSnapshot | null {
  return value === null ? null : txidSnapshotOfText(value)
}
export function encodePgSnapshot(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  return isPgSnapshot(value) ? value.toString() : encodeInvalid(name, 'pg_snapshot')
}
export function encodeTxidSnapshot(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  return isTxidSnapshot(value) ? value.toString() : encodeInvalid(name, 'txid_snapshot')
}
export const isPgSnapshot = (value: unknown): value is PgSnapshot => value instanceof PgSnapshot
export const isTxidSnapshot = (value: unknown): value is TxidSnapshot =>
  value instanceof TxidSnapshot
// The evaluator holds the 64 bits of each transaction as a signed integer.
export const wrapSnapshot = ({
  xmin,
  xmax,
  running,
}: PgSnapshot | TxidSnapshot): SnapshotValue => ({
  kind: 'Value',
  value: {
    xmin: BigInt.asIntN(64, xmin),
    xmax: BigInt.asIntN(64, xmax),
    xip: running.map((id) => ({ bits: BigInt.asIntN(64, id) })),
  },
})
export function unwrapPgSnapshot(payload: SnapshotPayload): PgSnapshot {
  return pgSnapshotOfPayload(payload)
}
export function unwrapTxidSnapshot(payload: SnapshotPayload): TxidSnapshot {
  return txidSnapshotOfPayload(payload)
}
// The evaluator's value of an expression's parameter.
export function receivedPgSnapshot(value: unknown, name: string): SnapshotValue {
  value = plainValue(value)
  if (value === null || value === undefined) return snapshotNull()
  return isPgSnapshot(value) ? wrapSnapshot(value) : encodeInvalid(name, 'pg_snapshot')
}
export function receivedTxidSnapshot(value: unknown, name: string): SnapshotValue {
  value = plainValue(value)
  if (value === null || value === undefined) return snapshotNull()
  return isTxidSnapshot(value) ? wrapSnapshot(value) : encodeInvalid(name, 'txid_snapshot')
}
