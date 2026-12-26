import { strictestDiagnostics } from '../support/strictest-typescript.js'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { z } from 'zod/v4'
import { buildProject } from '../support/declared-settings.js'
import { writeGoModule } from '../support/go-module.js'
import { writeRustCrate } from '../support/rust-crate.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { domainMade } from '../support/typescript-domains.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'

// The relation a table CHECK violation names, in every target, against the server's: a row written
// through a partitioned table is checked in the partition tuple routing sends it to, through
// sub-partitions and DEFAULT partitions, by list, range and hash; a row no partition takes fails
// before any check, as does one a partition written directly refuses; a row an UPDATE through an
// inheritance parent changes is checked in the child that stores it, which only the stored data
// decides, so the targets leave that violation to the server; an UPDATE of a partitioned table's
// ONLY changes no row, so it meets no table check, while a domain parameter is still checked as the
// server binds it. A key that is an expression routes by the expression's value over the row, which
// the server computes for every key before it compares any bound: one that raises an error fails the
// row before any check, with that error, which the targets give by its SQLSTATE: an error the
// evaluator raises computing a value carries its SQLSTATE's message, where the server's names the
// type.
const schema = `CREATE TABLE r (k int, v int, CONSTRAINT parent_ok CHECK (v > 0)) PARTITION BY RANGE (k);
CREATE TABLE r1 PARTITION OF r (CONSTRAINT a_leaf CHECK (v < 100)) FOR VALUES FROM (0) TO (10);
CREATE TABLE r2 PARTITION OF r FOR VALUES FROM (10) TO (20) PARTITION BY LIST (v);
CREATE TABLE r2a PARTITION OF r2 FOR VALUES IN (1, 2, -5);
CREATE TABLE r2d PARTITION OF r2 DEFAULT;
CREATE TABLE rd PARTITION OF r DEFAULT;
CREATE TABLE n (k int, v int, CONSTRAINT n_positive CHECK (v > 0)) PARTITION BY LIST (k);
CREATE TABLE n1 PARTITION OF n FOR VALUES IN (1);
CREATE TABLE n2 PARTITION OF n FOR VALUES IN (NULL, 3);
CREATE TABLE m (a int, b int, CONSTRAINT m_never CHECK (a < -100)) PARTITION BY RANGE (a, b);
CREATE TABLE m1 PARTITION OF m FOR VALUES FROM (MINVALUE, MINVALUE) TO (5, 10);
CREATE TABLE m2 PARTITION OF m FOR VALUES FROM (5, 10) TO (10, MINVALUE);
CREATE TABLE md PARTITION OF m DEFAULT;
CREATE TABLE t (s text COLLATE "C", CONSTRAINT t_never CHECK (s > 'zzzz')) PARTITION BY RANGE (s);
CREATE TABLE t1 PARTITION OF t FOR VALUES FROM (MINVALUE) TO ('m');
CREATE TABLE t2 PARTITION OF t FOR VALUES FROM ('m') TO (MAXVALUE);
CREATE TABLE h (a int, b text, CONSTRAINT h_never CHECK (a IS NOT NULL AND a < 0)) PARTITION BY HASH (a, b);
CREATE TABLE h0 PARTITION OF h FOR VALUES WITH (modulus 2, remainder 0);
CREATE TABLE h1 PARTITION OF h FOR VALUES WITH (modulus 4, remainder 1);
CREATE TABLE h3 PARTITION OF h FOR VALUES WITH (modulus 4, remainder 3);
CREATE TABLE g (x bigint, CONSTRAINT g_never CHECK (x < 0)) PARTITION BY HASH (x);
CREATE TABLE g0 PARTITION OF g FOR VALUES WITH (modulus 4, remainder 0);
CREATE TABLE g2 PARTITION OF g FOR VALUES WITH (modulus 4, remainder 2);
CREATE TABLE el (s text COLLATE "C", v int, CONSTRAINT el_positive CHECK (v > 0)) PARTITION BY LIST (lower(s));
CREATE TABLE el1 PARTITION OF el FOR VALUES IN ('a', 'b');
CREATE TABLE el2 PARTITION OF el FOR VALUES IN ('c', NULL);
CREATE TABLE er (a int, b int, CONSTRAINT er_never CHECK (coalesce(a, 0) < -100))
  PARTITION BY RANGE ((a + b), (b * 2));
CREATE TABLE er1 PARTITION OF er FOR VALUES FROM (MINVALUE, MINVALUE) TO (10, 0);
CREATE TABLE er2 PARTITION OF er FOR VALUES FROM (10, 0) TO (100, 0);
CREATE TABLE erd PARTITION OF er DEFAULT;
CREATE TABLE eh (a int, b text COLLATE "C", CONSTRAINT eh_never CHECK (a IS NULL OR a < -1000))
  PARTITION BY HASH ((a / 2), upper(b));
CREATE TABLE eh0 PARTITION OF eh FOR VALUES WITH (modulus 2, remainder 0);
CREATE TABLE eh1 PARTITION OF eh FOR VALUES WITH (modulus 2, remainder 1);
CREATE TABLE p (v int, CONSTRAINT pv CHECK (v > 0));
CREATE TABLE c (CONSTRAINT cv CHECK (v < 100)) INHERITS (p);
CREATE DOMAIN small AS int CONSTRAINT small_bound CHECK (VALUE < 1000);
CREATE TABLE d (x small, CONSTRAINT d_positive CHECK (x > 0));
CREATE SCHEMA other;
CREATE DOMAIN other.tiny AS int CONSTRAINT tiny_bound CHECK (VALUE < 1000);
CREATE TABLE dp (k int, x other.tiny, CONSTRAINT dp_positive CHECK (x > 0)) PARTITION BY LIST (k);
CREATE TABLE dp1 PARTITION OF dp FOR VALUES IN (1);
`
const statements = {
  InsertR: { sql: 'INSERT INTO r (k, v) VALUES (@k, @v)', table: 'r' },
  MoveR: { sql: 'UPDATE r SET k = @k, v = @v', table: 'r' },
  SetR: { sql: 'UPDATE r SET v = @v', table: null },
  SetOnlyR: { sql: 'UPDATE ONLY r SET k = @k, v = @v', table: null },
  MergeOnlyR: {
    sql: 'MERGE INTO ONLY r USING (VALUES (5)) s (k) ON r.k = s.k WHEN MATCHED THEN UPDATE SET k = @k, v = @v WHEN NOT MATCHED THEN INSERT VALUES (@k, @w)',
    table: null,
  },
  SetOnlyDp: { sql: 'UPDATE ONLY dp SET k = @k, x = @x', table: null },
  InsertR2: { sql: 'INSERT INTO r2 (k, v) VALUES (@k, @v)', table: 'r2' },
  InsertN: { sql: 'INSERT INTO n (k, v) VALUES (@k, @v)', table: 'n' },
  InsertM: { sql: 'INSERT INTO m (a, b) VALUES (@a, @b)', table: 'm' },
  InsertT: { sql: 'INSERT INTO t (s) VALUES (@s)', table: 't' },
  InsertH: { sql: 'INSERT INTO h (a, b) VALUES (@a, @b)', table: 'h' },
  InsertG: { sql: 'INSERT INTO g (x) VALUES (@x)', table: 'g' },
  InsertEl: { sql: 'INSERT INTO el (s, v) VALUES (@s, @v)', table: 'el' },
  InsertEr: { sql: 'INSERT INTO er (a, b) VALUES (@a, @b)', table: 'er' },
  InsertEh: { sql: 'INSERT INTO eh (a, b) VALUES (@a, @b)', table: 'eh' },
  InsertP: { sql: 'INSERT INTO p (v) VALUES (@v)', table: 'p' },
  SetP: { sql: 'UPDATE p SET v = @v', table: null },
  SetOnlyP: { sql: 'UPDATE ONLY p SET v = @v', table: 'p' },
  // A domain parameter's validation beside the table's, which only the type check below reads.
  InsertD: { sql: 'INSERT INTO d (x) VALUES (@x)', table: 'd' },
} as const
type Statement = keyof typeof statements
const queries = Object.entries(statements)
  .map(([name, { sql }]) => `-- name: ${name} :exec\n${sql};\n`)
  .join('\n')

type Value = number | string | null
type Case = {
  statement: Statement
  params: Record<string, Value>
  // Rows stored before the statement runs.
  setup?: string
  // Whether the targets leave the statement's checks to the server, which names the relation or
  // raises an error: a table's validation then decides nothing.
  sent?: true
}
const grid = <T, U>(left: readonly T[], right: readonly U[]): [T, U][] =>
  left.flatMap((a) => right.map((b) => [a, b] as [T, U]))
const cases: Case[] = [
  // The leaf a row routes to: the parent's check, and one only the leaf declares, which comes
  // first by name; through a sub-partition, a DEFAULT sub-partition and a DEFAULT partition, which
  // also takes a NULL key.
  ...(
    [
      [5, 0],
      [5, 200],
      [15, -5],
      [15, -6],
      [50, 0],
      [null, 0],
      [5, 1],
    ] as const
  ).map(([k, v]): Case => ({ statement: 'InsertR', params: { k, v } })),
  // No partition takes the row, a NULL key included; a partition that takes NULL.
  ...(
    [
      [2, 1],
      [1, 0],
      [null, 0],
      [3, 0],
    ] as const
  ).map(([k, v]): Case => ({ statement: 'InsertN', params: { k, v } })),
  // A partition written directly that is partitioned itself: its own bound first.
  ...(
    [
      [5, 1],
      [15, 0],
      [15, 2],
    ] as const
  ).map(([k, v]): Case => ({ statement: 'InsertR2', params: { k, v } })),
  // An UPDATE moving a row to another partition, and one keeping it in its own.
  ...(
    [
      [50, 0],
      [15, -7],
      [5, 0],
    ] as const
  ).map(([k, v]): Case => ({
    statement: 'MoveR',
    params: { k, v },
    setup: 'INSERT INTO r VALUES (5, 1)',
  })),
  // An UPDATE leaving the key as stored: the partition is the stored row's.
  { statement: 'SetR', params: { v: -6 }, setup: 'INSERT INTO r VALUES (15, 1)', sent: true },
  // ONLY scans none of the partitions: no row is changed, whatever the stored rows, and a MERGE
  // inserts each source row through the routing.
  { statement: 'SetOnlyR', params: { k: 5, v: 0 }, setup: 'INSERT INTO r VALUES (5, 1)' },
  { statement: 'SetOnlyR', params: { k: 50, v: -6 } },
  { statement: 'MergeOnlyR', params: { k: 5, v: 0, w: 3 }, setup: 'INSERT INTO r VALUES (5, 1)' },
  { statement: 'MergeOnlyR', params: { k: 5, v: 0, w: 0 }, setup: 'INSERT INTO r VALUES (5, 1)' },
  { statement: 'SetOnlyDp', params: { k: 1, x: 0 }, setup: 'INSERT INTO dp VALUES (1, 5)' },
  { statement: 'SetOnlyDp', params: { k: 1, x: 2000 }, setup: 'INSERT INTO dp VALUES (1, 5)' },
  // Two key columns and MINVALUE bounds.
  ...grid([4, 5, 6, 9, 10, 11, null], [9, 10, 11, null]).map(([a, b]): Case => ({
    statement: 'InsertM',
    params: { a, b },
  })),
  // A text key under the C collation.
  ...['', 'a', 'l', 'lz', 'm', 'ma', 'z', 'M', null].map((s): Case => ({
    statement: 'InsertT',
    params: { s },
  })),
  // Hash routing over two key columns, NULLs skipped.
  ...grid([0, 1, 2, 3, 7, 1000, -5, null], ['', 'a', 'b', 'hello', null]).map(([a, b]): Case => ({
    statement: 'InsertH',
    params: { a, b },
  })),
  // One bigint key over partitions leaving remainders without one.
  ...[0, 1, 2, 3, 4, 5, 6, 7, 100, 12345].map((x): Case => ({
    statement: 'InsertG',
    params: { x },
  })),
  // An expression key by list and by hash, NULLs skipped, its text under the C collation.
  ...grid(['A', 'b', 'C', 'd', null], [0, 1]).map(([s, v]): Case => ({
    statement: 'InsertEl',
    params: { s, v },
  })),
  ...grid([0, 1, 2, 3, 7, 1000, -5, null], ['', 'a', 'B', 'hello', null]).map(([a, b]): Case => ({
    statement: 'InsertEh',
    params: { a, b },
  })),
  // Two expression keys by range, the second overflowing even where the first is NULL.
  ...grid([0, 5, 50, 200, null], [-1, 0, 5, 1073741824, null]).map(([a, b]): Case => ({
    statement: 'InsertEr',
    params: { a, b },
  })),
  { statement: 'InsertEr', params: { a: 2147483647, b: 1 } },
  // An inheritance parent: an INSERT stores the row in the parent, an UPDATE checks a child's row
  // in the child, and ONLY keeps to the parent's rows.
  { statement: 'InsertP', params: { v: 0 } },
  { statement: 'SetP', params: { v: 0 }, setup: 'INSERT INTO c VALUES (5)', sent: true },
  { statement: 'SetP', params: { v: 200 }, setup: 'INSERT INTO c VALUES (5)', sent: true },
  { statement: 'SetOnlyP', params: { v: 0 }, setup: 'INSERT INTO p VALUES (5)' },
]
const caseName = (item: Case): string => `${item.statement} ${JSON.stringify(item.params)}`
// The parameters in the order the server numbers them.
const parameterNames = (statement: Statement): string[] => [
  ...new Set([...statements[statement].sql.matchAll(/@([a-z]+)/gu)].map((match) => match[1]!)),
]
const serverSql = (statement: Statement): string => {
  const names = parameterNames(statement)
  return statements[statement].sql.replace(
    /@([a-z]+)/gu,
    (_, name: string) => `$${names.indexOf(name) + 1}`,
  )
}

let root: string
let db: PGlite
// The server's message for each case, or 'accepted'.
const server = new Map<Case, string>()
const rolledBack = async <T>(work: () => Promise<T>): Promise<T> => {
  await db.exec('BEGIN')
  try {
    return await work()
  } finally {
    await db.exec('ROLLBACK')
  }
}
// A violation's message, or another error's SQLSTATE and message.
const message = (error: unknown): string => {
  const failed = error as { code?: string; message?: string }
  expect(failed.code).toBeDefined()
  return failed.code === '23514' ? failed.message! : `${failed.code} ${failed.message}`
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-check-partition-relations-'))
  await mkdir(join(root, 'queries'))
  await symlink(join(process.cwd(), 'node_modules'), join(root, 'node_modules'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/rows.sql'), queries)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
      schema: { outDir: generated/schema, zod: true }
      queries:
        out:
          queries:
            types: generated/types
            runtime: generated/runtime
    go:
      schema: { outDir: generated/go/schema }
      queries:
        out:
          queries: generated/go/queries
    rust:
      schema: { outDir: rust/src/db }
`,
  )
  await writeGoModule(root, 'example.com/pgsid-check-partition-relations')
  await writeRustCrate(join(root, 'rust'), 'pgsid-check-partition-relations')
  // A text's hash reads its bytes in the platform's order, which PGlite's is.
  const built = await buildProject({ baseDirectory: root, settings: { nativeByteOrder: 'little' } })
  expect(built.state.diagnostics).toEqual([])
  db = new PGlite()
  await db.exec(schema)
  for (const item of cases)
    server.set(
      item,
      await rolledBack(async () => {
        if (item.setup) await db.exec(item.setup)
        return db
          .query(
            serverSql(item.statement),
            parameterNames(item.statement).map((name) => item.params[name]),
          )
          .then(() => 'accepted', message)
      }),
    )
}, 600_000)
afterAll(async () => {
  await db?.close()
  await rm(root, { recursive: true, force: true })
})

it('the server names the partition a row lands in, the child an UPDATE changes, or no partition', () => {
  const named = (statement: Statement, params: Record<string, Value>) =>
    server.get(
      cases.find(
        (item) =>
          item.statement === statement && JSON.stringify(item.params) === JSON.stringify(params),
      )!,
    )
  expect(named('InsertR', { k: 5, v: 0 })).toBe(
    'new row for relation "r1" violates check constraint "parent_ok"',
  )
  expect(named('InsertR', { k: 5, v: 200 })).toBe(
    'new row for relation "r1" violates check constraint "a_leaf"',
  )
  expect(named('InsertR', { k: 15, v: -6 })).toBe(
    'new row for relation "r2d" violates check constraint "parent_ok"',
  )
  expect(named('InsertR', { k: null, v: 0 })).toBe(
    'new row for relation "rd" violates check constraint "parent_ok"',
  )
  expect(named('InsertN', { k: 2, v: 1 })).toBe('no partition of relation "n" found for row')
  expect(named('InsertN', { k: null, v: 0 })).toBe(
    'new row for relation "n2" violates check constraint "n_positive"',
  )
  expect(named('InsertR2', { k: 5, v: 1 })).toBe(
    'new row for relation "r2" violates partition constraint',
  )
  expect(named('MoveR', { k: 50, v: 0 })).toBe(
    'new row for relation "rd" violates check constraint "parent_ok"',
  )
  expect(named('SetP', { v: 0 })).toBe('new row for relation "c" violates check constraint "pv"')
  expect(named('SetP', { v: 200 })).toBe('new row for relation "c" violates check constraint "cv"')
  expect(named('SetOnlyP', { v: 0 })).toBe(
    'new row for relation "p" violates check constraint "pv"',
  )
  expect(named('SetOnlyR', { k: 5, v: 0 })).toBe('accepted')
  expect(named('MergeOnlyR', { k: 5, v: 0, w: 3 })).toBe('accepted')
  expect(named('MergeOnlyR', { k: 5, v: 0, w: 0 })).toBe(
    'new row for relation "r1" violates check constraint "parent_ok"',
  )
  expect(named('SetOnlyDp', { k: 1, x: 0 })).toBe('accepted')
  expect(named('SetOnlyDp', { k: 1, x: 2000 })).toBe(
    'value for domain other.tiny violates check constraint "tiny_bound"',
  )
  expect(named('InsertEl', { s: 'C', v: 0 })).toBe(
    'new row for relation "el2" violates check constraint "el_positive"',
  )
  expect(named('InsertEl', { s: 'd', v: 1 })).toBe('no partition of relation "el" found for row')
  expect(named('InsertEr', { a: 5, b: 5 })).toBe(
    'new row for relation "er2" violates check constraint "er_never"',
  )
  expect(named('InsertEr', { a: null, b: 1073741824 })).toBe('22003 integer out of range')
  expect(named('InsertEr', { a: 2147483647, b: 1 })).toBe('22003 integer out of range')
  // Every hash partition, and every expression-keyed partition the cases aim at, is met.
  for (const leaf of ['h0', 'h1', 'h3', 'g0', 'g2', 'eh0', 'eh1', 'er1', 'erd'])
    expect(
      [...server.values()].some((text) => text.includes(`"${leaf}"`)),
      leaf,
    ).toBe(true)
  expect([...server.values()]).toContain('no partition of relation "g" found for row')
})

// The generated TypeScript type-checks as callers compile it: the schema's validators and zod
// shapes, and each query's prevalidation of a domain parameter and of a table's row, which narrows
// a validation's failure before it reads it.
it('type-checks the generated TypeScript', async () => {
  await writeFile(join(root, 'package.json'), '{"type":"module"}')
  expect(
    strictestDiagnostics([
      join(root, 'generated/schema/public/checks.ts'),
      join(root, 'generated/schema/public/zod.ts'),
      ...Object.keys(statements).map((name) => join(root, `generated/runtime/rows/${name}.ts`)),
    ]),
  ).toEqual([])
}, 600_000)

// A case's parameters as TypeScript values: a bigint column's as bigints.
const typescriptParams = (item: Case): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(item.params).map(([name, value]) => [
      name,
      item.statement === 'InsertG' && typeof value === 'number' ? BigInt(value) : value,
    ]),
  )

// A validation's failure as the server's message, an error other than a violation with its
// SQLSTATE first, or 'accepted'.
type Failure =
  | { kind: 'violation'; constraint: string; relation?: string | null; domain?: string }
  | { kind: 'partition'; message: string }
  | { kind: 'partition-key'; error: { code: string; message: string } }
  | { kind: 'evaluation'; error: { message: string } }
const reported = (result: { ok: boolean; error?: Failure }): string => {
  if (result.ok) return 'accepted'
  const failure = result.error!
  if (failure.kind === 'partition') return failure.message
  if (failure.kind === 'partition-key') return `${failure.error.code} ${failure.error.message}`
  if (failure.kind === 'evaluation') return failure.error.message
  expect(failure.relation).not.toBeNull()
  return `new row for relation "${failure.relation}" violates check constraint "${failure.constraint}"`
}
// The cases whose row a table's validation checks as written through that table.
const validated = cases.filter((item) => statements[item.statement].table !== null)
// What a table's validation of a case reports: the server's message, or nothing where it decides
// nothing.
const validation = (item: Case): string | undefined => (item.sent ? 'accepted' : server.get(item))
// A result as it is compared: an error other than a violation by its SQLSTATE.
const compared = (text: string | undefined): string | undefined =>
  text !== undefined && /^[0-9A-Z]{5} /u.test(text) ? text.slice(0, 5) : text
const pascal = (name: string): string => name[0]!.toUpperCase() + name.slice(1)

it("validates a TypeScript row and refines a zod shape with the server's relation", async () => {
  const checks = (await import(join(root, 'generated/schema/public/checks.ts'))) as Record<
    string,
    (row: object) => { ok: boolean; error?: Failure }
  >
  const zod = (await import(join(root, 'generated/schema/public/zod.ts'))) as Record<
    string,
    (
      schema: unknown,
      write?: 'insert' | 'update',
    ) => {
      safeParse(value: unknown): {
        success: boolean
        error?: { issues: { message: string; params?: { code?: string } }[] }
      }
    }
  >
  for (const item of validated) {
    const table = pascal(statements[item.statement].table!)
    expect(
      compared(reported(checks[`validatePublic${table}Checks`]!(typescriptParams(item)))),
      caseName(item),
    ).toBe(compared(validation(item)))
    const shape = z.object(
      Object.fromEntries(Object.keys(item.params).map((name) => [name, z.unknown()])),
    )
    // Each validated row is stored in the table written, as an INSERT's is.
    // A refinement that is the same for every write takes the schema alone.
    const refined = zod[`with${table}Checks`]!
    const parsed = (refined.length > 1 ? refined(shape, 'insert') : refined(shape)).safeParse(
      typescriptParams(item),
    )
    const issue = parsed.error?.issues[0]
    expect(
      parsed.success
        ? 'accepted'
        : compared(
            issue!.params?.code === undefined || issue!.params.code === '23514'
              ? issue!.message
              : `${issue!.params.code} ${issue!.message}`,
          ),
      `zod ${caseName(item)}`,
    ).toBe(compared(validation(item)))
  }
  // A key left out leaves the partition undecided: a check every partition shares is still
  // violated, naming no relation, and a level that may also reject the row decides nothing.
  expect(checks['validatePublicRChecks']!({ v: 0 })).toEqual({
    ok: false,
    error: { kind: 'violation', owner: 'public.r', constraint: 'parent_ok', relation: null },
  })
  const unnamed = zod['withRChecks']!(z.object({ v: z.number() })).safeParse({ v: 0 })
  expect(unnamed.error!.issues).toMatchObject([
    { message: 'new row violates check constraint "parent_ok"', params: { relation: null } },
  ])
  expect(checks['validatePublicNChecks']!({ v: 0 })).toEqual({ ok: true, value: undefined })
  // An UPDATE through the inheritance parent meets the checks every child shares, naming none.
  const inherited = zod['withPChecks']!(z.object({ v: z.number() }), 'update')
  expect(inherited.safeParse({ v: 0 }).error!.issues).toMatchObject([
    { message: 'new row violates check constraint "pv"', params: { relation: null } },
  ])
  expect(inherited.safeParse({ v: 200 }).success).toBe(true)
  // A row no partition takes names the partitioned table.
  expect(checks['validatePublicNChecks']!({ k: 2, v: 1 })).toEqual({
    ok: false,
    error: {
      kind: 'partition',
      owner: 'public.n',
      message: 'no partition of relation "n" found for row',
    },
  })
})

it("rejects a TypeScript query's row with the server's relation, or sends it", async () => {
  const { fromPglite } = (await import(typescriptRuntimeModule('queryable'))) as {
    fromPglite(db: PGlite): {
      queryText(sql: string, values: readonly (string | null)[]): Promise<unknown>
    }
  }
  const text = fromPglite(db)
  const tinyTypes = (await import(join(root, 'generated/schema/other/types.ts'))) as object
  for (const item of cases) {
    const run = (
      (await import(join(root, `generated/runtime/rows/${item.statement}.ts`))) as Record<
        string,
        (
          db: unknown,
          params: object,
        ) => Promise<{ ok: boolean; error?: { code?: string; message?: string } }>
      >
    )[item.statement[0]!.toLowerCase() + item.statement.slice(1)]!
    let calls = 0
    const result = await rolledBack(async () => {
      if (item.setup) await db.exec(item.setup)
      return run(
        {
          queryText: (sql: string, values: readonly (string | null)[]) => {
            calls++
            return text.queryText(sql, values)
          },
        },
        typescriptParams(item),
      )
    })
    expect(compared(result.ok ? 'accepted' : message(result.error)), caseName(item)).toBe(
      compared(server.get(item)),
    )
    // The domain's constructor refuses a value of its own, and one forced past it is the server's to refuse.
    const refusedValue = server.get(item)!.startsWith('value for domain other.tiny')
    if (refusedValue)
      expect(
        message((domainMade(tinyTypes, 'tiny', item.params['x'], {}) as { error?: object }).error),
      ).toBe(server.get(item))
    // A row the validation rejects never reaches the server.
    expect(calls, caseName(item)).toBe(
      server.get(item) === 'accepted' || item.sent || refusedValue ? 1 : 0,
    )
  }
})

// Each key's Go and Rust type: a bigint column's, a text column's, else an integer's.
const keyType = (name: string, statement: Statement): { go: string; rust: string } =>
  statement === 'InsertG'
    ? { go: 'int64', rust: 'i64' }
    : name === 's' || (name === 'b' && (statement === 'InsertH' || statement === 'InsertEh'))
      ? { go: 'string', rust: 'String' }
      : { go: 'int32', rust: 'i32' }

// The Go validators' and queries' results, by case: a query's parameters are set by name, and one
// whose Go type has no NULL a case gives NULL is left out.
const goHarness = (): string => {
  const validators = validated.map((item) => {
    const table = pascal(statements[item.statement].table!)
    const fields = Object.entries(item.params).map(([name, value]) => {
      const type = keyType(name, item.statement).go
      const given =
        value === null
          ? `pgsid.NullCheckValue[${type}]()`
          : `pgsid.KnownCheckValue(${type}(${JSON.stringify(value)}))`
      return `${pascal(name)}: ${given}`
    })
    return `\t\tresults[${JSON.stringify(String(cases.indexOf(item)))}] = message(ValidatePublic${table}Checks(Public${table}CheckInput{${fields.join(', ')}}))`
  })
  return `package public

import (
	"encoding/json"
	"os"
	"testing"

	pgsid "github.com/racinette/pgsid/go"
)

func message(failure error) string {
	if failure == nil {
		return "accepted"
	}
	if keyed, ok := failure.(*pgsid.CheckPartitionKeyFailure); ok {
		return keyed.SQLState() + " " + keyed.Error()
	}
	return failure.Error()
}

func TestValidators(t *testing.T) {
	// A key left out leaves the partition undecided, and a violation names no relation.
	unnamed, ok := ValidatePublicRChecks(PublicRCheckInput{V: pgsid.KnownCheckValue(int32(0))}).(*pgsid.CheckViolation)
	if !ok || unnamed.Named() || unnamed.Constraint() != "parent_ok" {
		t.Fatalf("an undecided partition's violation: %v", unnamed)
	}
	if _, ok := ValidatePublicNChecks(PublicNCheckInput{K: pgsid.KnownCheckValue(int32(2)), V: pgsid.KnownCheckValue(int32(1))}).(*pgsid.CheckPartitionFailure); !ok {
		t.Fatal("a row no partition takes")
	}
	results := map[string]string{}
${validators.join('\n')}
	document, err := json.Marshal(results)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(os.Getenv("PGSID_VALIDATORS"), document, 0o600); err != nil {
		t.Fatal(err)
	}
}
`
}

const goQueries = `package rows

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"reflect"
	"strings"
	"testing"

	pgsidpgx "example.com/pgsid-check-partition-relations/generated/go/queries/pgsid/pgx"
	other "example.com/pgsid-check-partition-relations/generated/go/schema/other"
	"example.com/pgsidtest"
	"github.com/jackc/pgx/v5/pgconn"
)

type recordingDB struct {
	pgsidpgx.DBTX
	calls int
}

func (db *recordingDB) Exec(context.Context, string, ...any) (pgconn.CommandTag, error) {
	db.calls++
	return pgconn.NewCommandTag("INSERT 0 1"), nil
}

type queryCase struct {
	Statement string
	Params    map[string]any
}

// A parameter set from a case's value: NULL only where its type has one, the null wrapper.
func set(field reflect.Value, value any) bool {
	nullable := field.Kind() == reflect.Struct
	if value == nil {
		return nullable
	}
	target := field
	if nullable {
		field.FieldByName("Valid").SetBool(true)
		target = field.FieldByName("V")
	}
	switch given := value.(type) {
	case string:
		target.SetString(given)
	case float64:
		if target.Kind() == reflect.Struct {
			// A value of the domain, past its constructor.
			target.Set(reflect.ValueOf(pgsidtest.SentInteger[other.Tiny](int64(given))))
			return true
		}
		target.SetInt(int64(given))
	}
	return true
}

func TestQueries(t *testing.T) {
	var cases []queryCase
	document, err := os.ReadFile(os.Getenv("PGSID_CASES"))
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(document, &cases); err != nil {
		t.Fatal(err)
	}
	results := map[string]string{}
	for index, item := range cases {
		if x, ok := item.Params["x"].(float64); ok && strings.Contains(item.Statement, "Dp") {
			if _, err := other.NewTiny(int32(x)); err != nil {
				results[fmt.Sprint(index)+" made"] = err.(interface{ Message() string }).Message()
			}
		}
		db := &recordingDB{}
		method := reflect.ValueOf(New(db)).MethodByName(item.Statement)
		params := reflect.New(method.Type().In(1)).Elem()
		given := true
		for name, value := range item.Params {
			given = given && set(params.FieldByName(strings.ToUpper(name[:1])+name[1:]), value)
		}
		if !given {
			continue
		}
		failure := method.Call([]reflect.Value{reflect.ValueOf(context.Background()), params})[0]
		result := "sent"
		if !failure.IsNil() {
			result = failure.Interface().(error).Error()
			if coded, ok := failure.Interface().(interface{ SQLState() string }); ok && coded.SQLState() != "23514" {
				result = coded.SQLState() + " " + result
			}
			if db.calls != 0 {
				t.Fatalf("case %d: a rejected write was sent", index)
			}
		} else if db.calls != 1 {
			t.Fatalf("case %d: an accepted write was not sent", index)
		}
		results[fmt.Sprint(index)] = result
	}
	document, err = json.Marshal(results)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(os.Getenv("PGSID_QUERIES"), document, 0o600); err != nil {
		t.Fatal(err)
	}
}
`

it("validates a Go row and rejects a Go query's with the server's relation, or sends it", async () => {
  await writeFile(join(root, 'generated/go/schema/public/partitions_test.go'), goHarness())
  await writeFile(join(root, 'generated/go/queries/rows/partitions_test.go'), goQueries)
  const env = {
    ...process.env,
    PGSID_CASES: join(root, 'cases.json'),
    PGSID_VALIDATORS: join(root, 'validators.json'),
    PGSID_QUERIES: join(root, 'queries.json'),
  }
  await writeFile(
    env.PGSID_CASES,
    JSON.stringify(
      cases.map(({ statement, params }) => ({ Statement: statement, Params: params })),
    ),
  )
  await promisify(execFile)(
    process.env.PGSID_GO_BINARY ?? 'go',
    ['test', '-count=1', './generated/go/schema/public/', './generated/go/queries/rows/'],
    { cwd: root, env },
  ).catch((error: { stdout: string; stderr: string }) => {
    throw new Error(error.stdout + error.stderr, { cause: error })
  })
  const validations = JSON.parse(await readFile(env.PGSID_VALIDATORS, 'utf8')) as Record<
    string,
    string
  >
  for (const item of validated)
    expect(compared(validations[String(cases.indexOf(item))]), caseName(item)).toBe(
      compared(validation(item)),
    )
  const queried = JSON.parse(await readFile(env.PGSID_QUERIES, 'utf8')) as Record<string, string>
  let run = 0
  for (const [index, item] of cases.entries()) {
    const result = queried[String(index)]
    if (result === undefined) continue
    run++
    // The domain's constructor refuses a value of its own, and one forced past it is the server's to refuse.
    const refusedValue = server.get(item)!.startsWith('value for domain other.tiny')
    expect(queried[`${index} made`], caseName(item)).toBe(
      refusedValue ? server.get(item) : undefined,
    )
    expect(compared(result), caseName(item)).toBe(
      compared(
        server.get(item) === 'accepted' || item.sent || refusedValue ? 'sent' : server.get(item),
      ),
    )
  }
  // Only a NULL for a parameter whose Go type has none leaves a case out.
  expect(run).toBeGreaterThan(cases.length / 2)
}, 600_000)

const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
it.skipIf(spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status !== 0)(
  "validates a Rust row with the server's relation",
  async () => {
    const lines = validated.map((item) => {
      const fields = Object.entries(item.params).map(([name, value]) => {
        const type = keyType(name, item.statement).rust
        const given =
          value === null
            ? 'CheckValue::Null'
            : type === 'String'
              ? `CheckValue::Value(${JSON.stringify(value)}.to_owned())`
              : `CheckValue::Value(${String(value)}${type})`
        return `${name}: ${given}`
      })
      return `    show(${cases.indexOf(item)}, ${pascal(statements[item.statement].table!)}CheckInput { ${fields.join(', ')} }.validate());`
    })
    await writeFile(
      join(root, 'rust/src/main.rs'),
      `mod db;

use db::pgsid::*;
use db::public::*;

fn show(index: usize, result: Result<(), CheckError>) {
    match result {
        Ok(()) => println!("{index}\\taccepted"),
        Err(CheckError::PartitionKey { error, .. }) => println!("{index}\\t{} {}", error.code(), error.message()),
        Err(error) => println!("{index}\\t{error}"),
    }
}

fn main() {
    // A key left out leaves the partition undecided, and a violation names no relation.
    let unnamed = RCheckInput { v: CheckValue::Value(0), ..Default::default() }.validate();
    assert!(matches!(unnamed, Err(CheckError::Violation { relation: None, constraint: "parent_ok", .. })), "{unnamed:?}");
    let rejected = NCheckInput { k: CheckValue::Value(2), v: CheckValue::Value(1) }.validate();
    assert!(matches!(rejected, Err(CheckError::Partition { owner: "public.n", .. })), "{rejected:?}");
${lines.join('\n')}
}
`,
    )
    const result = await promisify(execFile)(cargo, ['run', '--offline', '--quiet'], {
      cwd: join(root, 'rust'),
      env: { ...process.env, CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target') },
      timeout: 900_000,
      maxBuffer: 64 * 1024 * 1024,
    }).catch((error: { stdout?: string; stderr?: string }) => {
      throw new Error(`Rust run failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
    })
    const printed = new Map(
      result.stdout
        .trim()
        .split('\n')
        .map((line) => line.split('\t') as [string, string]),
    )
    for (const item of validated)
      expect(compared(printed.get(String(cases.indexOf(item)))), caseName(item)).toBe(
        compared(validation(item)),
      )
  },
  1_000_000,
)
