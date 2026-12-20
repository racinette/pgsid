import { afterAll, beforeAll, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readTypeComparisons } from '../../../src/postgres/builtins/type-comparisons.js'
import { probeTypeComparisons } from '../../support/postgres/type-comparison-probe.js'

let pg: PGlite
beforeAll(async () => {
  pg = await PGlite.create()
  await pg.exec(`
    CREATE TYPE mood AS ENUM ('sad','happy');
    CREATE DOMAIN positive AS int4 CHECK (VALUE > 0);
    CREATE DOMAIN deeper AS positive;
    CREATE DOMAIN short_text AS varchar(8);
    CREATE TYPE plain AS (n int4, label text COLLATE "C");
    CREATE TYPE document AS (n int4, body json);
    CREATE TYPE located AS (n int4, at point);
    CREATE TYPE wrapped AS (inner_value plain, moods mood[]);
    CREATE DOMAIN plain_domain AS plain;
    CREATE TYPE holder AS (value plain_domain, deep deeper);
    CREATE DOMAIN positives AS int4[];
    CREATE TYPE bitrange AS RANGE (subtype = bit);
    CREATE DOMAIN bitrange_domain AS bitrange;
    CREATE DOMAIN int4range_domain AS int4range;
    CREATE TYPE ranged AS (span int4range, bits bitrange, spans int4multirange);
    CREATE TYPE privileges AS (item aclitem, xact xid, at pg_lsn, words tsvector);
    CREATE TYPE catalog_row AS (am pg_am);
    CREATE TABLE shrinking (keep int4, gone json, also text);
    ALTER TABLE shrinking DROP COLUMN gone;
    CREATE TABLE typed OF plain;
    CREATE FUNCTION bits_equal(bit, bit) RETURNS bool LANGUAGE sql IMMUTABLE
      AS 'SELECT $1::text = $2::text';
    CREATE OPERATOR === (LEFTARG = bit, RIGHTARG = bit, FUNCTION = bits_equal);
    CREATE FUNCTION bits_hash(bit) RETURNS int4 LANGUAGE sql IMMUTABLE AS 'SELECT hashtext($1::text)';
    CREATE OPERATOR CLASS bit_text_hash DEFAULT FOR TYPE bit USING hash AS
      OPERATOR 1 ===, FUNCTION 1 bits_hash(bit);
    CREATE TYPE bits AS (value bit);
  `)
})
afterAll(async () => {
  await pg.close()
})

it('chooses every built-in type comparison PostgreSQL chooses', async () => {
  const types = (
    await pg.query<{ identity: string; collation: string | null }>(
      `SELECT quote_ident(n.nspname)||'.'||quote_ident(t.typname) AS identity, NULL AS collation
       FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
       WHERE n.nspname='pg_catalog' AND t.typtype<>'p'
         AND (t.typcategory<>'A' OR NOT EXISTS(SELECT 1 FROM pg_type e WHERE e.oid=t.typelem AND e.typarray=t.oid))
       ORDER BY 1`,
    )
  ).rows
  const all = [
    ...types,
    { identity: 'pg_catalog.anyenum', collation: null },
    { identity: 'pg_catalog.anyarray', collation: null },
  ]
  expect(await readTypeComparisons(pg, all, true)).toEqual(
    await probeTypeComparisons(pg, all, true),
  )
})

it('chooses the comparison PostgreSQL chooses for domains, enums, composites, arrays and ranges', async () => {
  const types = (
    await pg.query<{ identity: string; collation: string | null }>(
      `SELECT quote_ident(n.nspname)||'.'||quote_ident(t.typname) AS identity, NULL AS collation
       FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
       WHERE n.nspname='public' ORDER BY 1`,
    )
  ).rows
  const ported = await readTypeComparisons(pg, types, true)
  expect(ported).toEqual(await probeTypeComparisons(pg, types, true))
  const byIdentity = new Map(ported.map((entry) => [entry.identity, entry]))
  expect(byIdentity.get('public.bitrange')).toMatchObject({
    hashClass: 'pg_catalog.range_ops',
    hashAvailable: false,
  })
  expect(byIdentity.get('public.int4range_domain')).toMatchObject({
    hashClass: 'pg_catalog.range_ops',
    hashAvailable: false,
  })
  expect(byIdentity.get('public.bits')).toMatchObject({
    equalityAvailable: true,
    hashAvailable: false,
  })
  expect(byIdentity.get('public.document')).toMatchObject({
    equalityAvailable: false,
    comparisonAvailable: false,
  })
})
