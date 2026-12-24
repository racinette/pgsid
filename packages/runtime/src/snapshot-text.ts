import type { SnapshotPayload } from './evaluator/checkruntime/values.js'
import { snapshotToText } from './evaluator/pg_catalog/snapshot_core.js'
import { snapshotFromText } from './evaluator/pg_catalog/snapshot_input.js'
import { result } from './pg/results.js'
import type { Result, SqlError } from './queryable.js'
import {
  pgSnapshotOfText,
  txidSnapshotOfText,
  type PgSnapshot,
  type TxidSnapshot,
} from './snapshots.js'
import { wrapText } from './wraps.js'

// What makes a snapshot of a text a program gives, or of the evaluator's payload, which holds the
// evaluator's reader of one.

export type PgSnapshotResult = Result<PgSnapshot, SqlError>
export type TxidSnapshotResult = Result<TxidSnapshot, SqlError>

const printed = (value: SnapshotPayload): string => {
  const text = snapshotToText({ kind: 'Value', value })
  if (text.kind !== 'Value') throw new Error('The evaluator wrote no text for a snapshot')
  return text.value
}
const read = <Value>(
  type: string,
  text: string,
  of: (payload: SnapshotPayload) => Value,
): Result<Value, SqlError> => {
  if (typeof text !== 'string') throw new TypeError('A ' + type + ' is made from a string')
  return result(snapshotFromText(wrapText(text)), of)
}

/**
 * Reads text as the server reads a pg_snapshot parameter: the oldest running transaction, the first not
 * assigned and the running ones between, as `10:20:10,14,15`. A transaction given twice is kept once.
 * What the server refuses is refused with its error.
 */
export const pgSnapshot = (text: string): PgSnapshotResult =>
  read('pg_snapshot', text, pgSnapshotOfPayload)

/** Reads text as the server reads a txid_snapshot parameter, which it does as a pg_snapshot. */
export const txidSnapshot = (text: string): TxidSnapshotResult =>
  read('txid_snapshot', text, txidSnapshotOfPayload)

export const pgSnapshotOfPayload = (payload: SnapshotPayload): PgSnapshot =>
  pgSnapshotOfText(printed(payload))
export const txidSnapshotOfPayload = (payload: SnapshotPayload): TxidSnapshot =>
  txidSnapshotOfText(printed(payload))
