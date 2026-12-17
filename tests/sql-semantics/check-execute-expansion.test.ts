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

// pgsid assumes the role writing a row may execute every function the row's CHECKs, partition
// keys and partition bounds call, PUBLIC may or not. Planning then rewrites the CHECKs as the
// server does for such a role: inline_function expands a SQL function revoked from PUBLIC,
// evaluate_function computes one over constants, NOT turns an operator into its negator, and a
// partition key's or bound's functions route the row. writer holds EXECUTE on every function
// revoked here, and the server answers each write as writer.
const schema = `CREATE ROLE writer;
CREATE FUNCTION public.positive(integer) RETURNS boolean LANGUAGE sql IMMUTABLE STRICT
  RETURN $1 > 0;
CREATE FUNCTION public.keyfn(integer) RETURNS integer LANGUAGE sql IMMUTABLE
  RETURN $1 + 1;
REVOKE EXECUTE ON FUNCTION public.positive(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.positive(integer) TO writer;
REVOKE EXECUTE ON FUNCTION public.keyfn(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.keyfn(integer) TO writer;
REVOKE EXECUTE ON FUNCTION pg_catalog.abs(bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pg_catalog.abs(bigint) TO writer;
REVOKE EXECUTE ON FUNCTION pg_catalog.int4ne(int4, int4) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pg_catalog.int4ne(int4, int4) TO writer;
REVOKE EXECUTE ON FUNCTION pg_catalog.int4ge(int4, int4) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pg_catalog.int4ge(int4, int4) TO writer;

CREATE TABLE public.t_call (n integer, CONSTRAINT c CHECK (public.positive(n)));
CREATE TABLE public.t_const (n integer, CONSTRAINT c CHECK (public.positive(1)));
CREATE TABLE public.t_arg_fail (n integer, CONSTRAINT c CHECK (public.positive(1 / 0)));
CREATE TABLE public.t_dropped (n integer, CONSTRAINT c CHECK (false AND public.positive(n)));
CREATE TABLE public.t_negated (n integer, CONSTRAINT c CHECK (NOT (n = 0)));
CREATE TABLE public.t_abs_first (n integer, CONSTRAINT c CHECK (abs(1::bigint) > 0 AND 1 / 0 > 0));
CREATE TABLE public.t_null_strict (n integer, CONSTRAINT c CHECK (abs(NULL::bigint) IS NULL));

CREATE TABLE public.p_key (x integer, CONSTRAINT c CHECK (x > 0)) PARTITION BY LIST (public.keyfn(x));
CREATE TABLE public.p_key_1 PARTITION OF public.p_key FOR VALUES IN (2);
CREATE TABLE public.p_abs (x integer, CONSTRAINT c CHECK (x > 0)) PARTITION BY LIST (abs(x::bigint));
CREATE TABLE public.p_abs_1 PARTITION OF public.p_abs FOR VALUES IN (1);
CREATE TABLE public.p_range (x integer, CONSTRAINT c CHECK (x > 0)) PARTITION BY RANGE (x);
CREATE TABLE public.p_range_sub PARTITION OF public.p_range FOR VALUES FROM (0) TO (10) PARTITION BY LIST (x);
CREATE TABLE public.p_range_sub_1 PARTITION OF public.p_range_sub FOR VALUES IN (1);
CREATE TABLE public.p_hash (x integer, CONSTRAINT c CHECK (x > 0)) PARTITION BY HASH (x);
CREATE TABLE public.p_hash_0 PARTITION OF public.p_hash FOR VALUES WITH (MODULUS 2, REMAINDER 0);
CREATE TABLE public.p_hash_1 PARTITION OF public.p_hash FOR VALUES WITH (MODULUS 2, REMAINDER 1);

GRANT INSERT ON public.t_call, public.t_const, public.t_arg_fail, public.t_dropped,
  public.t_negated, public.t_abs_first, public.t_null_strict,
  public.p_key, public.p_key_1, public.p_abs, public.p_abs_1, public.p_range, public.p_range_sub,
  public.p_range_sub_1, public.p_hash, public.p_hash_0, public.p_hash_1
  TO writer;
`

let pg: PGlite
let catalog: CatalogSnapshot
let directory: string

beforeAll(async () => {
  pg = await PGlite.create()
  await pg.exec(schema)
  catalog = await snapshotCatalog(pg)
  directory = await mkdtemp(join(tmpdir(), 'pgsid-check-execute-expansion-'))
}, 120_000)
afterAll(async () => {
  await pg?.close()
  if (directory) await rm(directory, { recursive: true, force: true })
})

// What the server answers a write made as writer: 'accepted', or its error's code and message.
const server = async (sql: string): Promise<string> => {
  await pg.exec('BEGIN; SET LOCAL ROLE writer')
  try {
    return await pg.query(sql).then(
      () => 'accepted',
      (error: { code: string; message: string }) => `${error.code} ${error.message}`,
    )
  } finally {
    await pg.exec('ROLLBACK')
  }
}

type Validation = {
  ok: boolean
  error?: {
    kind: string
    constraint?: string
    message?: string
    error?: { code?: string; message?: string }
  }
}

// The generated validator's answer in the server's terms: 'accepted', the SQLSTATE and message of
// an error it computes, or the constraint or partition message it refuses the row with.
const answer = (result: Validation): string => {
  if (result.ok) return 'accepted'
  const error = result.error!
  if (error.kind === 'violation') return `23514 check constraint "${error.constraint}"`
  if (error.kind === 'partition') return `23514 ${error.message}`
  return `${error.error?.code} ${error.error?.message}`
}
const serverAnswer = (message: string): string =>
  message.replace(/^23514 new row for relation "[^"]+" violates (check constraint)/u, '23514 $1')

it('decides each write as the server does for a role that may execute every function', async () => {
  const tables = catalog.tables.filter((table) => table.schema === 'public')
  const checks = (await importTypescriptChecks(
    directory,
    renderTypescriptSchemaCheckArtifacts(tables, catalog.domains, [], {
      enums: catalog.enums,
      rangeTypes: catalog.rangeTypes,
      compositeTypeGraph: catalog.compositeTypeGraph,
      functions: catalog.functions,
      catalogTables: catalog.tables,
    }),
  )) as Record<string, (row: object) => Validation>
  const writes: readonly [table: string, column: 'n' | 'x', value: number, expected: string][] = [
    ['t_call', 'n', 1, 'accepted'],
    ['t_call', 'n', 0, '23514 new row for relation "t_call" violates check constraint "c"'],
    ['t_const', 'n', 1, 'accepted'],
    ['t_arg_fail', 'n', 1, '22012 division by zero'],
    ['t_dropped', 'n', 1, '23514 new row for relation "t_dropped" violates check constraint "c"'],
    ['t_negated', 'n', 1, 'accepted'],
    ['t_negated', 'n', 0, '23514 new row for relation "t_negated" violates check constraint "c"'],
    ['t_abs_first', 'n', 1, '22012 division by zero'],
    ['t_null_strict', 'n', 1, 'accepted'],
    // Routed by a SQL function and a builtin revoked from PUBLIC.
    ['p_key', 'x', 1, 'accepted'],
    ['p_key', 'x', -1, '23514 no partition of relation "p_key" found for row'],
    ['p_abs', 'x', -1, '23514 new row for relation "p_abs_1" violates check constraint "c"'],
    ['p_abs', 'x', 5, '23514 no partition of relation "p_abs" found for row'],
    // Routing through a range parent, and a direct write to a sub-partitioned table, whose bound
    // compares with int4ge.
    ['p_range', 'x', -1, '23514 no partition of relation "p_range" found for row'],
    [
      'p_range_sub',
      'x',
      100,
      '23514 new row for relation "p_range_sub" violates partition constraint',
    ],
    ['p_range_sub', 'x', 1, 'accepted'],
  ]
  for (const [table, column, value, expected] of writes) {
    const message = await server(`INSERT INTO public.${table} VALUES (${value})`)
    expect(message, `${table} ${value}`).toBe(expected)
    const title = table
      .split('_')
      .map((part) => part[0]!.toUpperCase() + part.slice(1))
      .join('')
    expect(answer(checks[`validatePublic${title}Checks`]!({ [column]: value })), table).toBe(
      serverAnswer(message),
    )
  }
  // Routing through a hash parent, which computes the partition with the key's hash function.
  for (const value of [-1, -2, 1]) {
    const message = await server(`INSERT INTO public.p_hash VALUES (${value})`)
    expect(message, `p_hash ${value}`).toMatch(
      value > 0
        ? /^accepted$/u
        : /^23514 new row for relation "p_hash_[01]" violates check constraint "c"$/u,
    )
    expect(answer(checks['validatePublicPHashChecks']!({ x: value })), `p_hash ${value}`).toBe(
      serverAnswer(message),
    )
  }
}, 300_000)

it('leaves no check, key or bound to the privileges of the writing role', () => {
  const groups = serverCheckGroups(
    catalog.tables.filter((table) => table.schema === 'public'),
    catalog.domains,
    [],
    catalog.enums,
    catalog.rangeTypes,
    catalog.compositeTypeGraph,
    {},
    catalog.functions,
    catalog.tables,
  )
  for (const group of groups)
    expect(JSON.stringify(group), group.source.name).not.toContain('"uncertain"')
})
