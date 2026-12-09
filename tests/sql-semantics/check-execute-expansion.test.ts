import { afterAll, beforeAll, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import type { CatalogSnapshot } from '../../src/catalog/types.js'
import { serverCheckGroups } from '../../src/codegen/shared/check-inputs.js'
import { renderTypescriptSchemaCheckArtifacts } from '../../src/codegen/typescript/sql/catalog-checks.js'
import { importTypescriptChecks } from './check-production.js'

// ExecInitAgg checks EXECUTE on an aggregate's support functions as the aggregate's owner, not
// the session's user. picky's transition function is revoked from PUBLIC once picky exists, so
// its owner, maker, may no longer execute it; summed calls picky in a body kept as text.
// inline_function expands a SQL function only where the session's user may execute it: writer
// may execute positive, which PUBLIC may not, and maker may not.
const schema = `CREATE ROLE maker;
CREATE ROLE writer;
GRANT CREATE ON SCHEMA public TO maker;
CREATE FUNCTION public.pick(integer, integer) RETURNS integer LANGUAGE sql IMMUTABLE
  AS 'SELECT coalesce($1, 0) + $2';
SET ROLE maker;
CREATE AGGREGATE public.picky(integer) (SFUNC = public.pick, STYPE = integer);
RESET ROLE;
REVOKE EXECUTE ON FUNCTION public.pick(integer, integer) FROM PUBLIC;
CREATE FUNCTION public.summed(integer) RETURNS integer LANGUAGE sql STABLE
  AS 'SELECT public.picky(x) FROM (VALUES ($1)) v(x)';
CREATE TABLE public.totals (n integer, CONSTRAINT summed_check CHECK (public.summed(n) > 0));
CREATE FUNCTION public.positive(integer) RETURNS boolean LANGUAGE sql IMMUTABLE
  RETURN $1 > 0;
REVOKE EXECUTE ON FUNCTION public.positive(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.positive(integer) TO writer;
CREATE TABLE public.signs (n integer, CONSTRAINT positive_check CHECK (public.positive(n)));
GRANT INSERT ON public.totals, public.signs TO writer, maker;
`

let pg: PGlite
let catalog: CatalogSnapshot

beforeAll(async () => {
  pg = await PGlite.create()
  await pg.exec(schema)
  catalog = await snapshotCatalog(pg)
}, 120_000)
afterAll(async () => pg?.close())

it("checks an aggregate's support functions as its owner", async () => {
  await pg.exec('BEGIN; SET LOCAL ROLE writer')
  const message = await pg.query('INSERT INTO public.totals VALUES (1)').then(
    () => 'accepted',
    (error: { code: string; message: string }) => `${error.code} ${error.message}`,
  )
  await pg.exec('ROLLBACK')
  expect(message).toBe('42501 permission denied for function pick')
  const check = catalog.tables
    .find((table) => table.name === 'totals')!
    .constraints.find((constraint) => constraint.name === 'summed_check')!
  expect(check.execution?.functions).toContainEqual(
    expect.objectContaining({ function: 'pick', runsAs: 'maker' }),
  )
  const requirement = check.execution!.functions.find((item) => item.runsAs === 'maker')!
  expect(requirement.refused).toContain('maker')
})

it('expands a SQL function the declared role may execute', async () => {
  const server = async (role: string) => {
    await pg.exec(`BEGIN; SET LOCAL ROLE ${role}`)
    try {
      return await pg.query('INSERT INTO public.signs VALUES (0)').then(
        () => 'accepted',
        (error: { code: string; message: string }) => `${error.code} ${error.message}`,
      )
    } finally {
      await pg.exec('ROLLBACK')
    }
  }
  expect(await server('writer')).toBe(
    '23514 new row for relation "signs" violates check constraint "positive_check"',
  )
  expect(await server('maker')).toBe('42501 permission denied for function positive')
  const plan = (role: string) =>
    serverCheckGroups(
      catalog.tables.filter((table) => table.name === 'signs'),
      catalog.domains,
      [],
      [],
      [],
      undefined,
      { role },
      catalog.functions,
    )[0]!.checks[0]!.plan
  expect(plan('writer').expression).toMatchObject({ kind: 'eval-scalar' })
  expect(plan('maker').expression).toEqual({
    kind: 'parse-error',
    state: '42501',
    message: 'permission denied for function positive',
  })
  expect(plan('maker').planning).toBe('fails')
})

it('decides EXECUTE on rewritten CHECKs and partition keys and bounds against the server', async () => {
  const own = await PGlite.create()
  const directory = await mkdtemp(join(tmpdir(), 'pgsid-check-execute-expansion-'))
  try {
    await own.exec(`
      CREATE ROLE writer;
      CREATE ROLE maker;
      CREATE FUNCTION public.positive(integer) RETURNS boolean LANGUAGE sql IMMUTABLE STRICT
        RETURN $1 > 0;
      CREATE FUNCTION public.inner_f(integer) RETURNS integer LANGUAGE plpgsql IMMUTABLE
        AS $$ BEGIN RETURN $1; END $$;
      CREATE FUNCTION public.wrap_strict(integer) RETURNS integer LANGUAGE sql STABLE STRICT
        AS $$ SELECT public.inner_f($1) $$;
      CREATE FUNCTION public.keyfn(integer) RETURNS integer LANGUAGE sql IMMUTABLE
        RETURN $1 + 1;
      CREATE FUNCTION public.keyfn_pl(integer) RETURNS integer LANGUAGE plpgsql IMMUTABLE
        AS $$ BEGIN RETURN $1 + 1; END $$;
      REVOKE EXECUTE ON FUNCTION public.positive(integer) FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION public.positive(integer) TO writer;
      REVOKE EXECUTE ON FUNCTION public.inner_f(integer) FROM PUBLIC;
      REVOKE EXECUTE ON FUNCTION public.keyfn(integer) FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION public.keyfn(integer) TO writer;
      REVOKE EXECUTE ON FUNCTION public.keyfn_pl(integer) FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION public.keyfn_pl(integer) TO writer;
      REVOKE EXECUTE ON FUNCTION pg_catalog.abs(bigint) FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION pg_catalog.abs(bigint) TO writer;
      REVOKE EXECUTE ON FUNCTION pg_catalog.int4ne(int4, int4) FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION pg_catalog.int4ne(int4, int4) TO writer;
      REVOKE EXECUTE ON FUNCTION pg_catalog.int4ge(int4, int4) FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION pg_catalog.int4ge(int4, int4) TO writer;
      REVOKE EXECUTE ON FUNCTION pg_catalog.satisfies_hash_partition(oid, int4, int4, variadic "any") FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION pg_catalog.satisfies_hash_partition(oid, int4, int4, variadic "any") TO writer;

      CREATE TABLE public.t_const (n integer, CONSTRAINT c CHECK (public.positive(1)));
      CREATE TABLE public.t_arg_fail (n integer, CONSTRAINT c CHECK (public.positive(1 / 0)));
      CREATE TABLE public.t_dropped (n integer, CONSTRAINT c CHECK (false AND public.positive(n)));
      CREATE TABLE public.t_negated (n integer, CONSTRAINT c CHECK (NOT (n = 0)));
      CREATE TABLE public.t_abs_first (n integer, CONSTRAINT c CHECK (abs(1::bigint) > 0 AND 1 / 0 > 0));
      CREATE TABLE public.t_div_first (n integer, CONSTRAINT c CHECK (1 / 0 > 0 AND abs(1::bigint) > 0));
      CREATE TABLE public.t_null_strict (n integer, CONSTRAINT c CHECK (abs(NULL::bigint) IS NULL));
      CREATE TABLE public.t_wrap (n integer, CONSTRAINT c CHECK (public.wrap_strict(n) > 0));

      CREATE TABLE public.p_key (x integer, CONSTRAINT c CHECK (x > 0)) PARTITION BY LIST (public.keyfn(x));
      CREATE TABLE public.p_key_1 PARTITION OF public.p_key FOR VALUES IN (2);
      CREATE TABLE public.p_key_pl (x integer, CONSTRAINT c CHECK (x > 0)) PARTITION BY LIST (public.keyfn_pl(x));
      CREATE TABLE public.p_key_pl_1 PARTITION OF public.p_key_pl FOR VALUES IN (2);
      CREATE TABLE public.p_abs (x integer, CONSTRAINT c CHECK (x > 0)) PARTITION BY LIST (abs(x::bigint));
      CREATE TABLE public.p_abs_1 PARTITION OF public.p_abs FOR VALUES IN (1);
      CREATE TABLE public.p_range (x integer, CONSTRAINT c CHECK (x > 0)) PARTITION BY RANGE (x);
      CREATE TABLE public.p_range_sub PARTITION OF public.p_range FOR VALUES FROM (0) TO (10) PARTITION BY LIST (x);
      CREATE TABLE public.p_range_sub_1 PARTITION OF public.p_range_sub FOR VALUES IN (1);
      CREATE TABLE public.p_hash (x integer, CONSTRAINT c CHECK (x > 0)) PARTITION BY HASH (x);
      CREATE TABLE public.p_hash_0 PARTITION OF public.p_hash FOR VALUES WITH (MODULUS 2, REMAINDER 0);
      CREATE TABLE public.p_hash_1 PARTITION OF public.p_hash FOR VALUES WITH (MODULUS 2, REMAINDER 1);

      GRANT INSERT ON public.t_const, public.t_arg_fail, public.t_dropped, public.t_negated,
        public.t_abs_first, public.t_div_first, public.t_null_strict, public.t_wrap,
        public.p_key, public.p_key_1, public.p_key_pl, public.p_key_pl_1, public.p_abs, public.p_abs_1,
        public.p_range, public.p_range_sub, public.p_range_sub_1, public.p_hash, public.p_hash_0, public.p_hash_1
        TO writer, maker;
    `)
    const snap = await snapshotCatalog(own)
    const server = async (role: string, sql: string): Promise<string> => {
      await own.exec(`BEGIN; SET LOCAL ROLE ${role}`)
      try {
        return await own.query(sql).then(
          () => 'accepted',
          (error: { code: string; message: string }) => `${error.code} ${error.message}`,
        )
      } finally {
        await own.exec('ROLLBACK')
      }
    }

    expect(await server('maker', 'INSERT INTO public.t_const VALUES (1)')).toBe(
      '42501 permission denied for function positive',
    )
    expect(await server('writer', 'INSERT INTO public.t_const VALUES (1)')).toBe('accepted')
    expect(await server('maker', 'INSERT INTO public.t_arg_fail VALUES (1)')).toBe(
      '22012 division by zero',
    )
    expect(await server('maker', 'INSERT INTO public.t_dropped VALUES (1)')).toBe(
      '23514 new row for relation "t_dropped" violates check constraint "c"',
    )
    expect(await server('maker', 'INSERT INTO public.t_negated VALUES (1)')).toBe(
      '42501 permission denied for function int4ne',
    )
    expect(await server('maker', 'INSERT INTO public.t_abs_first VALUES (1)')).toBe(
      '42501 permission denied for function abs',
    )
    expect(await server('maker', 'INSERT INTO public.t_div_first VALUES (1)')).toBe(
      '22012 division by zero',
    )
    expect(await server('maker', 'INSERT INTO public.t_null_strict VALUES (1)')).toBe('accepted')
    expect(await server('maker', 'INSERT INTO public.t_wrap VALUES (NULL)')).toBe('accepted')
    expect(await server('maker', 'INSERT INTO public.t_wrap VALUES (1)')).toBe(
      '42501 permission denied for function inner_f',
    )
    // Inlinable SQL function in partexprs can already be inlined in relcache by an earlier role;
    // non-inlinable PL/pgSQL and builtin functions always fail EXECUTE on FormPartitionKeyDatum.
    expect(await server('writer', 'INSERT INTO public.p_key VALUES (1)')).toBe('accepted')
    expect(await server('maker', 'INSERT INTO public.p_key_pl VALUES (1)')).toBe(
      '42501 permission denied for function keyfn_pl',
    )
    expect(await server('maker', 'INSERT INTO public.p_abs VALUES (-1)')).toBe(
      '42501 permission denied for function abs',
    )
    expect(await server('maker', 'INSERT INTO public.p_key_pl_1 VALUES (-1)')).toBe(
      '23514 new row for relation "p_key_pl_1" violates check constraint "c"',
    )
    expect(await server('maker', 'INSERT INTO public.p_range VALUES (-1)')).toBe(
      '23514 no partition of relation "p_range" found for row',
    )
    expect(await server('maker', 'INSERT INTO public.p_range_sub VALUES (100)')).toBe(
      '42501 permission denied for function int4ge',
    )
    expect(await server('writer', 'INSERT INTO public.p_range_sub VALUES (100)')).toBe(
      '23514 new row for relation "p_range_sub" violates partition constraint',
    )
    expect(await server('maker', 'INSERT INTO public.p_hash VALUES (-1)')).toMatch(
      /^23514 new row for relation "p_hash_[01]" violates check constraint "c"$/u,
    )
    expect(await server('maker', 'INSERT INTO public.p_hash_0 VALUES (1)')).toBe(
      '42501 permission denied for function satisfies_hash_partition',
    )

    const tables = snap.tables.filter((table) => table.schema === 'public')
    type Validation = {
      ok: boolean
      error?: {
        kind: string
        constraint?: string
        message?: string
        error?: { code?: string; message?: string }
      }
    }
    const loadRole = async (label: string, role?: string) =>
      (await importTypescriptChecks(
        join(directory, label),
        renderTypescriptSchemaCheckArtifacts(tables, snap.domains, [], {
          enums: snap.enums,
          rangeTypes: snap.rangeTypes,
          compositeTypeGraph: snap.compositeTypeGraph,
          functions: snap.functions,
          catalogTables: snap.tables,
          executionContext: role ? { role } : {},
        }),
      )) as Record<string, (row: object) => Validation>

    const makerChecks = await loadRole('maker', 'maker')
    const writerChecks = await loadRole('writer', 'writer')
    const undeclaredChecks = await loadRole('undeclared')

    expect(makerChecks['validatePublicTConstChecks']!({ n: 1 })).toMatchObject({
      ok: false,
      error: {
        kind: 'evaluation',
        error: { code: '42501', message: 'permission denied for function positive' },
      },
    })
    expect(writerChecks['validatePublicTConstChecks']!({ n: 1 })).toEqual({
      ok: true,
      value: undefined,
    })
    expect(makerChecks['validatePublicTArgFailChecks']!({ n: 1 })).toMatchObject({
      ok: false,
      error: { kind: 'evaluation', error: { code: '22012' } },
    })
    expect(makerChecks['validatePublicTDroppedChecks']!({ n: 1 })).toMatchObject({
      ok: false,
      error: { kind: 'violation', constraint: 'c' },
    })
    expect(makerChecks['validatePublicTNegatedChecks']!({ n: 1 })).toMatchObject({
      ok: false,
      error: {
        kind: 'evaluation',
        error: { code: '42501', message: 'permission denied for function int4ne' },
      },
    })
    expect(makerChecks['validatePublicTAbsFirstChecks']!({ n: 1 })).toMatchObject({
      ok: false,
      error: {
        kind: 'evaluation',
        error: { code: '42501', message: 'permission denied for function abs' },
      },
    })
    expect(makerChecks['validatePublicTDivFirstChecks']!({ n: 1 })).toMatchObject({
      ok: false,
      error: { kind: 'evaluation', error: { code: '22012' } },
    })
    expect(makerChecks['validatePublicTNullStrictChecks']!({ n: 1 })).toEqual({
      ok: true,
      value: undefined,
    })
    // Kept SQL function whose body calls a refused function stays undecided (NULL passes, 1 fails).
    expect(makerChecks['validatePublicTWrapChecks']!({ n: 1 })).toEqual({
      ok: true,
      value: undefined,
    })

    // Partition key expression EXECUTE checks: non-inlinable parent refuses immediately, inlinable
    // SQL (relcache-dependent across SET ROLE), leaf & undeclared send.
    expect(makerChecks['validatePublicPKeyChecks']!({ x: 1 })).toEqual({
      ok: true,
      value: undefined,
    })
    expect(writerChecks['validatePublicPKeyChecks']!({ x: -1 })).toMatchObject({
      ok: false,
      error: { kind: 'partition', message: 'no partition of relation "p_key" found for row' },
    })
    expect(undeclaredChecks['validatePublicPKeyChecks']!({ x: -1 })).toEqual({
      ok: true,
      value: undefined,
    })
    expect(makerChecks['validatePublicPKeyPlChecks']!({ x: 1 })).toMatchObject({
      ok: false,
      error: {
        kind: 'partition-key',
        error: { code: '42501', message: 'permission denied for function keyfn_pl' },
      },
    })
    expect(makerChecks['validatePublicPAbsChecks']!({ x: -1 })).toMatchObject({
      ok: false,
      error: {
        kind: 'partition-key',
        error: { code: '42501', message: 'permission denied for function abs' },
      },
    })
    expect(undeclaredChecks['validatePublicPAbsChecks']!({ x: -1 })).toEqual({
      ok: true,
      value: undefined,
    })
    // Direct write to a leaf partition checks its own CHECKs before ExecPartitionCheck.
    expect(makerChecks['validatePublicPKeyPl1Checks']!({ x: -1 })).toMatchObject({
      ok: false,
      error: { kind: 'violation', constraint: 'c' },
    })
    // Direct write to a sub-partitioned table runs ExecPartitionCheck first: undecided when an
    // ancestor's bound operator is refused, rejected when granted.
    expect(makerChecks['validatePublicPRangeSubChecks']!({ x: 100 })).toEqual({
      ok: true,
      value: undefined,
    })
    expect(writerChecks['validatePublicPRangeSubChecks']!({ x: 100 })).toMatchObject({
      ok: false,
      error: {
        kind: 'partition',
        message: 'new row for relation "p_range_sub" violates partition constraint',
      },
    })
    expect(makerChecks['validatePublicPHash0Checks']!({ x: 1 })).toEqual({
      ok: true,
      value: undefined,
    })
    // Routing through range/hash parent does NOT check EXECUTE on int4ge/satisfies_hash_partition.
    expect(makerChecks['validatePublicPRangeChecks']!({ x: -1 })).toMatchObject({
      ok: false,
      error: { kind: 'partition', message: 'no partition of relation "p_range" found for row' },
    })
    expect(makerChecks['validatePublicPHashChecks']!({ x: -1 })).toMatchObject({
      ok: false,
      error: { kind: 'violation', constraint: 'c' },
    })
  } finally {
    await own.close()
    await rm(directory, { recursive: true, force: true })
  }
}, 120_000)
