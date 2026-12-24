// The small types of the server's own: log positions, row places, bytes, snapshots, cursors' names and
// the catalogs' vectors. Their NULLs are declared here, so that a bundle of the classes alone leaves them
// out.
import { Typed, typedToken } from './typed.js'

export { Char, char, parseChar } from '../char.js'
export type { CharResult } from '../char.js'
export { PgLsn, pgLsn, pgLsnFromBigInt } from '../pg-lsn.js'
export type { PgLsnResult } from '../pg-lsn.js'
export { Refcursor, refcursor } from '../refcursor.js'
export { PgSnapshot, TxidSnapshot } from '../snapshots.js'
export { pgSnapshot, txidSnapshot } from '../snapshot-text.js'
export type { PgSnapshotResult, TxidSnapshotResult } from '../snapshot-text.js'
export { parseTid, Tid, tid } from '../tid.js'
export type { TidResult } from '../tid.js'
export { Int2vector, Oidvector } from '../vectors.js'
export { int2vector, oidvector, parseInt2vector, parseOidvector } from '../vector-text.js'
export type { Int2vectorResult, OidvectorResult } from '../vector-text.js'

class SystemNull<Name extends string> extends Typed<Name, null> {
  constructor(name: Name) {
    super(typedToken(), name, null)
  }
}

/** The NULL of "char". */
export const nullChar: Typed<'"char"', null> = /* @__PURE__ */ new SystemNull('"char"')
/** The NULL of pg_lsn. */
export const nullPgLsn: Typed<'pg_lsn', null> = /* @__PURE__ */ new SystemNull('pg_lsn')
/** The NULL of refcursor. */
export const nullRefcursor: Typed<'refcursor', null> = /* @__PURE__ */ new SystemNull('refcursor')
/** The NULL of pg_snapshot. */
export const nullPgSnapshot: Typed<'pg_snapshot', null> = /* @__PURE__ */ new SystemNull(
  'pg_snapshot',
)
/** The NULL of txid_snapshot. */
export const nullTxidSnapshot: Typed<'txid_snapshot', null> = /* @__PURE__ */ new SystemNull(
  'txid_snapshot',
)
/** The NULL of tid. */
export const nullTid: Typed<'tid', null> = /* @__PURE__ */ new SystemNull('tid')
/** The NULL of int2vector. */
export const nullInt2vector: Typed<'int2vector', null> = /* @__PURE__ */ new SystemNull(
  'int2vector',
)
/** The NULL of oidvector. */
export const nullOidvector: Typed<'oidvector', null> = /* @__PURE__ */ new SystemNull('oidvector')
