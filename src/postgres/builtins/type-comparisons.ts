import type { PGlite } from '@electric-sql/pglite'
import { readDefaultComparisons, type ComparedType } from '../default-comparisons.js'

export interface BuiltinTypeComparison {
  identity: string
  collation: string | null
  btreeClass: string | null
  hashClass: string | null
  equality: string | null
  comparator: string | null
  hash: string | null
  hashExtended: string | null
}

export interface CapturedTypeComparison extends BuiltinTypeComparison {
  equalityImplementation: string | null
  equalityAvailable?: boolean
  comparisonAvailable?: boolean
  hashAvailable?: boolean
  hashExtendedAvailable?: boolean
}

export async function readBuiltinTypeComparisons(pg: PGlite): Promise<BuiltinTypeComparison[]> {
  const types = (
    await pg.query<{
      identity: string
      collation: string | null
    }>(`SELECT quote_ident(n.nspname)||'.'||quote_ident(t.typname) AS identity,
    (SELECT quote_ident(cn.nspname)||'.'||quote_ident(c.collname) FROM pg_collation c JOIN pg_namespace cn ON cn.oid=c.collnamespace WHERE c.oid=t.typcollation) AS collation
    FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
    WHERE n.nspname='pg_catalog' AND t.typtype<>'p'
      AND (t.typcategory<>'A' OR NOT EXISTS(SELECT 1 FROM pg_type e WHERE e.oid=t.typelem AND e.typarray=t.oid)) ORDER BY 1`)
  ).rows
  const comparisons = await readTypeComparisons(pg, [
    ...types,
    { identity: 'pg_catalog.anyenum', collation: null },
    { identity: 'pg_catalog.anyarray', collation: null },
  ])
  return comparisons.map(
    ({
      equalityImplementation: _implementation,
      equalityAvailable: _equality,
      comparisonAvailable: _comparison,
      hashAvailable: _hash,
      hashExtendedAvailable: _hashExtended,
      ...comparison
    }) => comparison,
  )
}

// The polymorphic types stand for what every enum, and every array, compares with.
const compared = (identity: string): ComparedType =>
  identity === 'pg_catalog.anyenum'
    ? { anyEnum: true }
    : identity === 'pg_catalog.anyarray'
      ? 'pg_catalog._int4'
      : identity

export async function readTypeComparisons(
  pg: Pick<PGlite, 'query'>,
  types: readonly { identity: string; collation: string | null }[],
  captureAvailability = false,
): Promise<CapturedTypeComparison[]> {
  const comparisons = await readDefaultComparisons(
    pg,
    types.map(({ identity }) => compared(identity)),
  )
  return types
    .map(({ identity, collation }, i) => {
      const { btree, hash, ...availability } = comparisons[i]!
      const equality = btree?.equality ? btree : hash
      return {
        identity,
        collation,
        btreeClass: btree?.opclass ?? null,
        hashClass: hash?.opclass ?? null,
        equality: equality?.equality ?? null,
        equalityImplementation: equality?.equalityImplementation ?? null,
        ...(captureAvailability ? availability : {}),
        comparator: btree?.procedure ?? null,
        hash: hash?.procedure ?? null,
        hashExtended: hash?.extended ?? null,
      }
    })
    .sort((a, b) => (a.identity < b.identity ? -1 : a.identity > b.identity ? 1 : 0))
}
