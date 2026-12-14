import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { PGlite } from '@electric-sql/pglite'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readSnapshotBuiltinCatalog, snapshotCatalog } from '../../../src/catalog/snapshot.js'
import {
  prebuiltBuiltinCatalogName,
  type PrebuiltBuiltinCatalog,
} from '../../../src/postgres/builtins/prebuilt-catalog.js'
import {
  createFreshDatabase,
  freshDatabaseAssetUrl,
  freshDatabaseKinds,
  freshDatabaseOptions,
  prepareFreshDatabase,
} from '../../../src/postgres/fresh-database.js'

const prebuilt = vi.hoisted(() => ({ disabled: false, used: 0 }))
vi.mock('../../../src/postgres/builtins/prebuilt-catalog.js', async (original) => {
  const actual =
    await original<typeof import('../../../src/postgres/builtins/prebuilt-catalog.js')>()
  return {
    ...actual,
    readPrebuiltBuiltinCatalog: async (pg: PGlite) => {
      if (prebuilt.disabled) return undefined
      const catalog = await actual.readPrebuiltBuiltinCatalog(pg)
      if (catalog) prebuilt.used++
      return catalog
    },
  }
})

beforeEach(() => {
  prebuilt.disabled = false
  prebuilt.used = 0
})

const shipped = (fingerprint: string): PrebuiltBuiltinCatalog => {
  const url = freshDatabaseAssetUrl(prebuiltBuiltinCatalogName(fingerprint))
  expect(url, 'no prebuilt built-in catalog was built for this database').toBeDefined()
  return JSON.parse(gunzipSync(readFileSync(url!)).toString('utf8')) as PrebuiltBuiltinCatalog
}

// Every object or array reached twice, which a copy parsed from JSON would hold twice instead.
const sharedObjects = (root: unknown): unknown[] => {
  const seen = new Set<object>(),
    shared: unknown[] = []
  const visit = (value: unknown): void => {
    if (typeof value !== 'object' || value === null) return
    if (seen.has(value)) {
      shared.push(value)
      return
    }
    seen.add(value)
    for (const child of Object.values(value)) visit(child)
  }
  visit(root)
  return shared
}

// The snapshot with the built-in catalog taken from the prebuilt read where it applies, and the
// snapshot read wholly live, with how many prebuilt reads the first used.
async function bothSnapshots(pg: PGlite) {
  const withPrebuilt = await snapshotCatalog(pg)
  const used = prebuilt.used
  prebuilt.disabled = true
  const live = await snapshotCatalog(pg)
  return { withPrebuilt, live, used }
}

describe.each(freshDatabaseKinds)('the prebuilt built-in catalog of a %s database', (kind) => {
  it('is what a live read of a database made by initdb returns', async () => {
    const pg = await PGlite.create(freshDatabaseOptions(kind))
    try {
      await prepareFreshDatabase(pg, kind)
      const live = await readSnapshotBuiltinCatalog(pg)
      expect(live.catalog.functions.length).toBeGreaterThan(3000)
      expect(sharedObjects(live.catalog)).toEqual([])
      const file = shipped(live.fingerprint)
      expect(file.postgres).toBe(live.postgres)
      expect(file.catalog).toStrictEqual(live.catalog)
      const { withPrebuilt, live: snapshot, used } = await bothSnapshots(pg)
      expect(used).toBe(1)
      expect(withPrebuilt).toStrictEqual(snapshot)
    } finally {
      await pg.close()
    }
  }, 120_000)
})

describe('a project database', () => {
  it("reads the project's own objects live and merges them as before", async () => {
    const pg = await createFreshDatabase('plain')
    try {
      await pg.exec(`
        CREATE SCHEMA app;
        CREATE DOMAIN app.positive AS int4 CHECK (VALUE > 0);
        CREATE DOMAIN app.window AS int4range CHECK (NOT isempty(VALUE));
        CREATE DOMAIN app.label AS text COLLATE "C" CHECK (VALUE <> '');
        CREATE TYPE app.mood AS ENUM ('ok', 'bad');
        CREATE TYPE app.pair AS (a text, b int4);
        CREATE TYPE app.floatrange AS RANGE (subtype = float8);
        CREATE FUNCTION app.pair_text(app.pair) RETURNS text LANGUAGE sql IMMUTABLE
          AS $$ SELECT ($1).a $$;
        CREATE CAST (app.pair AS text) WITH FUNCTION app.pair_text(app.pair) AS IMPLICIT;
        CREATE FUNCTION app.mood_int(app.mood) RETURNS int4 LANGUAGE sql IMMUTABLE
          AS $$ SELECT CASE $1 WHEN 'ok' THEN 1 ELSE 0 END $$;
        CREATE CAST (app.mood AS int4) WITH FUNCTION app.mood_int(app.mood) AS ASSIGNMENT;
        CREATE FUNCTION app.close_to(int4, int4) RETURNS bool LANGUAGE sql IMMUTABLE
          AS $$ SELECT abs($1 - $2) < 2 $$;
        CREATE OPERATOR app.~~~ (LEFTARG = int4, RIGHTARG = int4, FUNCTION = app.close_to);
        CREATE FUNCTION app.touch() RETURNS trigger LANGUAGE plpgsql
          AS $$ BEGIN RETURN NEW; END $$;
        SET plpgsql.extra_warnings = 'all';
        CREATE TABLE app.t (
          id app.positive PRIMARY KEY,
          span app.window,
          name app.label,
          m app.mood,
          p app.pair,
          f app.floatrange,
          CHECK (id OPERATOR(app.~~~) 3 OR m::int4 = 1)
        );
      `)
      const { withPrebuilt, live, used } = await bothSnapshots(pg)
      expect(used).toBe(1)
      expect(
        (await pg.query("SELECT 1 FROM pg_settings WHERE name = 'plpgsql.extra_warnings'")).rows,
      ).toHaveLength(1)
      expect(withPrebuilt.userTypeResolution?.length).toBeGreaterThan(5)
      expect(withPrebuilt).toStrictEqual(live)
    } finally {
      await pg.close()
    }
  }, 120_000)

  it.each([
    [
      'adds a cast between two built-in types',
      `CREATE FUNCTION public.text_point(text) RETURNS point LANGUAGE sql IMMUTABLE
         AS $$ SELECT point(0, 0) $$;
       CREATE CAST (text AS point) WITH FUNCTION public.text_point(text)`,
    ],
    ['changes a built-in function', 'ALTER FUNCTION pg_catalog.lower(text) COST 7'],
    ['changes a setting', "SET bytea_output = 'escape'"],
    ['hides a built-in type behind a temporary one', 'CREATE TEMP TABLE money (x int4)'],
  ])(
    'reads live where a migration %s',
    async (_, sql) => {
      const pg = await createFreshDatabase('plain')
      try {
        await pg.exec(sql)
        const { withPrebuilt, live, used } = await bothSnapshots(pg)
        expect(used).toBe(0)
        expect(withPrebuilt).toStrictEqual(live)
      } finally {
        await pg.close()
      }
    },
    120_000,
  )

  it('reads a built-in catalog a migration changed', async () => {
    const pg = await createFreshDatabase('plain')
    try {
      const fresh = await readSnapshotBuiltinCatalog(pg)
      await pg.exec(`
        CREATE FUNCTION public.text_point(text) RETURNS point LANGUAGE sql IMMUTABLE
          AS $$ SELECT point(0, 0) $$;
        CREATE CAST (text AS point) WITH FUNCTION public.text_point(text);
        CREATE TEMP TABLE money (x int4);
      `)
      const changed = await readSnapshotBuiltinCatalog(pg)
      expect(changed.fingerprint).not.toBe(fresh.fingerprint)
      expect(changed.catalog.casts).toContainEqual(
        expect.objectContaining({ source: 'pg_catalog.text', target: 'pg_catalog.point' }),
      )
      expect(
        changed.catalog.functions.find(({ signature }) => signature.name === 'cash_mi')?.signature
          .returns,
      ).toBe('pg_catalog.money')
    } finally {
      await pg.close()
    }
  }, 120_000)
})
