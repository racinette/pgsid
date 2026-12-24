import {
  type ElementType,
  orderedElementType,
  type OrderedElementType,
  valueElementType,
} from '../../element-type.js'
import {
  arrayElementFromArray,
  arrayElementFromInternalChar,
  arrayElementFromPgLsn,
  arrayElementFromTid,
} from '../../evaluator/checkruntime/values.js'
import { wrapChar } from '../../char-codec.js'
import { Char, parseChar } from '../../char.js'
import { PgLsn, pgLsn } from '../../pg-lsn.js'
import { wrapPgLsn, wrapTid } from '../../position-codec.js'
import { Refcursor, refcursor } from '../../refcursor.js'
import { pgSnapshot, txidSnapshot } from '../../snapshot-text.js'
import { PgSnapshot, TxidSnapshot } from '../../snapshots.js'
import { parseTid, Tid } from '../../tid.js'
import { wrapVector } from '../../vector-codec.js'
import { parseInt2vector, parseOidvector } from '../../vector-text.js'
import { Int2vector, Oidvector } from '../../vectors.js'

/** The element type of "char". */
export const charType: OrderedElementType<Char> = /* @__PURE__ */ orderedElementType<Char>({
  type: '"char"',
  identity: 'pg_catalog."char"',
  family: 32,
  is: (value) => value instanceof Char,
  parse: (text, settings) => parseChar(settings, text),
  wrap: (value) => arrayElementFromInternalChar(wrapChar(value)),
})

/** The element type of pg_lsn. */
export const pgLsnType: OrderedElementType<PgLsn> = /* @__PURE__ */ orderedElementType<PgLsn>({
  type: 'pg_lsn',
  identity: 'pg_catalog.pg_lsn',
  family: 38,
  is: (value) => value instanceof PgLsn,
  parse: (text) => pgLsn(text),
  wrap: (value) => arrayElementFromPgLsn(wrapPgLsn(value)),
})

/** The element type of tid. */
export const tidType: OrderedElementType<Tid> = /* @__PURE__ */ orderedElementType<Tid>({
  type: 'tid',
  identity: 'pg_catalog.tid',
  family: 39,
  is: (value) => value instanceof Tid,
  parse: (text, settings) => parseTid(settings, text),
  wrap: (value) => arrayElementFromTid(wrapTid(value)),
})

/** The element type of refcursor. */
export const refcursorType: ElementType<Refcursor> = /* @__PURE__ */ valueElementType<Refcursor>({
  type: 'refcursor',
  identity: 'pg_catalog.refcursor',
  family: 8,
  is: (value) => value instanceof Refcursor,
  parse: (text) => ({ ok: true, value: refcursor(text) }),
})

/** The element type of pg_snapshot. */
export const pgSnapshotType: ElementType<PgSnapshot> = /* @__PURE__ */ valueElementType<PgSnapshot>(
  {
    type: 'pg_snapshot',
    identity: 'pg_catalog.pg_snapshot',
    family: 36,
    is: (value) => value instanceof PgSnapshot,
    parse: (text) => pgSnapshot(text),
  },
)

/** The element type of txid_snapshot. */
export const txidSnapshotType: ElementType<TxidSnapshot> =
  /* @__PURE__ */ valueElementType<TxidSnapshot>({
    type: 'txid_snapshot',
    identity: 'pg_catalog.txid_snapshot',
    family: 36,
    is: (value) => value instanceof TxidSnapshot,
    parse: (text) => txidSnapshot(text),
  })

/** The element type of int2vector. */
export const int2vectorType: OrderedElementType<Int2vector> =
  /* @__PURE__ */ orderedElementType<Int2vector>({
    type: 'int2vector',
    identity: 'pg_catalog.int2vector',
    family: 41,
    is: (value) => value instanceof Int2vector,
    parse: (text) => parseInt2vector(text),
    wrap: (value) => arrayElementFromArray(wrapVector(value)),
  })

/** The element type of oidvector. */
export const oidvectorType: OrderedElementType<Oidvector> =
  /* @__PURE__ */ orderedElementType<Oidvector>({
    type: 'oidvector',
    identity: 'pg_catalog.oidvector',
    family: 41,
    is: (value) => value instanceof Oidvector,
    parse: (text, settings) => parseOidvector(settings, text),
    wrap: (value) => arrayElementFromArray(wrapVector(value)),
  })
