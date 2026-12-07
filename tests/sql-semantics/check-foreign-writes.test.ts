import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { z } from 'zod/v4'
import { parseSql } from '../../src/ast.js'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import type { CatalogSnapshot } from '../../src/catalog/types.js'
import { buildProject } from '../../src/project-runtime.js'
import { buildNullabilityCatalog } from '../../src/query/catalog-adapter.js'
import { inferQueryContract } from '../../src/query/nullability-walk.js'
import { catalogCheckGroups, type CatalogRoute } from '../../src/sql-semantics/catalog-checks.js'

// The server hands a row it writes to a foreign table to the foreign-data wrapper and checks none
// of the table's constraints (ExecInsert and ExecUpdate run ExecConstraints only on rows they store
// themselves): not directly, not through a partitioned table routing the row to a foreign
// partition, not through an inheritance parent whose UPDATE reaches a foreign child. A wrapper
// without a handler refuses every such write when the statement is planned, which shows the write
// reaching the wrapper; what one with a handler does is the database's. So the generated code
// rejects no such row on a CHECK or a NOT NULL of the relation, and leaves it to the server; a
// domain's NOT NULL still binds, as the server applies it while it coerces the value. A row written
// to a foreign partition directly meets no partition bound, and one an UPDATE through the
// partitioned table changes where the foreign partition stores it is neither checked nor routed.
const schema = `CREATE FOREIGN DATA WRAPPER w;
CREATE SERVER s FOREIGN DATA WRAPPER w;
CREATE FOREIGN TABLE f (v integer CONSTRAINT f_positive CHECK (v > 0)) SERVER s;
CREATE TABLE fp (v integer CONSTRAINT fp_positive CHECK (v > 0));
CREATE FOREIGN TABLE ffc () INHERITS (fp) SERVER s;
CREATE TABLE pt (k integer, v integer CONSTRAINT pt_positive CHECK (v > 0)) PARTITION BY LIST (k);
CREATE TABLE pt1 PARTITION OF pt FOR VALUES IN (1);
CREATE FOREIGN TABLE pt2 PARTITION OF pt FOR VALUES IN (2) SERVER s;
CREATE TABLE q (v integer CONSTRAINT q_positive CHECK (v > 0));
CREATE DOMAIN required AS integer NOT NULL;
CREATE FOREIGN TABLE n (a integer NOT NULL, b required, c integer) SERVER s;
CREATE TABLE np (k integer NOT NULL, a integer NOT NULL) PARTITION BY LIST (k);
CREATE TABLE np1 PARTITION OF np FOR VALUES IN (1);
CREATE FOREIGN TABLE np2 PARTITION OF np FOR VALUES IN (2) SERVER s;
CREATE TABLE ni (a integer NOT NULL);
CREATE FOREIGN TABLE nic () INHERITS (ni) SERVER s;
`
const statements = {
  InsertF: 'INSERT INTO f (v) VALUES (@v)',
  SetF: 'UPDATE f SET v = @v',
  InsertPt: 'INSERT INTO pt (k, v) VALUES (@k, @v)',
  InsertFp: 'INSERT INTO fp (v) VALUES (@v)',
  SetFp: 'UPDATE fp SET v = @v',
  InsertQ: 'INSERT INTO q (v) VALUES (@v)',
  InsertPt2: 'INSERT INTO pt2 (k, v) VALUES (@k, @v)',
  MovePt: 'UPDATE pt SET k = @k, v = @v',
  InsertN: 'INSERT INTO n (a, b, c) VALUES (@a, @b, @c)',
  SetN: 'UPDATE n SET a = @a',
  InsertNp: 'INSERT INTO np (k, a) VALUES (@k, @a)',
  SetNp: 'UPDATE np SET a = @a',
  InsertNi: 'INSERT INTO ni (a) VALUES (@a)',
  SetNi: 'UPDATE ni SET a = @a',
} as const
type Statement = keyof typeof statements
const wrapper = 'foreign-data wrapper "w" has no handler'
// The statement, its parameters, the server's answer, and whether the generated query rejects the
// row before sending it.
const cases: [Statement, Record<string, number | null>, string, 'rejected'?][] = [
  ['InsertF', { v: 0 }, wrapper],
  ['SetF', { v: 0 }, wrapper],
  ['InsertPt', { k: 2, v: 0 }, wrapper],
  [
    'InsertPt',
    { k: 1, v: 0 },
    'new row for relation "pt1" violates check constraint "pt_positive"',
    'rejected',
  ],
  [
    'InsertFp',
    { v: 0 },
    'new row for relation "fp" violates check constraint "fp_positive"',
    'rejected',
  ],
  ['SetFp', { v: 0 }, wrapper],
  [
    'InsertQ',
    { v: 0 },
    'new row for relation "q" violates check constraint "q_positive"',
    'rejected',
  ],
  // Outside the foreign partition's bound, and failing the check it inherits.
  ['InsertPt2', { k: 1, v: 0 }, wrapper],
  // The partition the new key routes to checks the row, but one the foreign partition stores stays
  // there unchecked.
  ['MovePt', { k: 1, v: 0 }, wrapper],
  ['InsertN', { a: null, b: 1, c: null }, wrapper],
  ['InsertN', { a: 1, b: null, c: 1 }, 'domain required does not allow null values'],
  ['SetN', { a: null }, wrapper],
  ['InsertNp', { k: 2, a: null }, wrapper],
  [
    'InsertNp',
    { k: 1, a: null },
    'null value in column "a" of relation "np1" violates not-null constraint',
  ],
  ['SetNp', { a: null }, wrapper],
  [
    'InsertNi',
    { a: null },
    'null value in column "a" of relation "ni" violates not-null constraint',
  ],
  ['SetNi', { a: null }, wrapper],
]
const names = (statement: Statement) =>
  [...statements[statement].matchAll(/@([a-z]+)/gu)].map((match) => match[1]!)
const serverSql = (statement: Statement) => {
  const order = names(statement)
  return statements[statement].replace(
    /@([a-z]+)/gu,
    (_, name: string) => `$${order.indexOf(name) + 1}`,
  )
}

let root: string
let db: PGlite
let catalog: CatalogSnapshot

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-check-foreign-writes-'))
  await mkdir(join(root, 'queries'))
  await symlink(join(process.cwd(), 'node_modules'), join(root, 'node_modules'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(
    join(root, 'queries/rows.sql'),
    Object.entries(statements)
      .map(([name, sql]) => `-- name: ${name} :exec\n${sql};\n`)
      .join('\n'),
  )
  await writeFile(
    join(root, 'pgsid.yaml'),
    `schema: schema.sql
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
`,
  )
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  db = new PGlite()
  await db.exec(schema)
  catalog = await snapshotCatalog(db)
}, 300_000)
afterAll(async () => {
  await db?.close()
  if (root) await rm(root, { recursive: true, force: true })
})

it('the server hands each write that may land in a foreign table to the wrapper', async () => {
  for (const [statement, params, expected] of cases)
    await expect(
      db
        .query(
          serverSql(statement),
          names(statement).map((name) => params[name]),
        )
        .then(
          () => 'accepted',
          (error: { message: string }) => error.message,
        ),
      `${statement} ${JSON.stringify(params)}`,
    ).resolves.toBe(expected)
})

it('captures which relations may store a row in a foreign table', () => {
  expect(
    Object.fromEntries(catalog.tables.map((table) => [table.name, table.foreignInTree])),
  ).toEqual({
    f: true,
    ffc: true,
    fp: true,
    pt: true,
    pt1: false,
    pt2: true,
    q: false,
    n: true,
    np: true,
    np1: false,
    np2: true,
    ni: true,
    nic: true,
  })
})

it('plans no check of a foreign table, and none a row routed to one meets', () => {
  const groups = catalogCheckGroups(
    catalog.tables,
    catalog.domains,
    [],
    catalog.enums,
    catalog.rangeTypes,
    catalog.compositeTypeGraph,
    {},
    catalog.functions,
    catalog.tables,
  )
  const checks = (name: string) =>
    groups.find((group) => group.source.name === name)?.checks.map((check) => check.plan.name)
  expect(checks('f')).toBeUndefined()
  expect(checks('ffc')).toBeUndefined()
  // An INSERT into the parent stores the row in the parent itself.
  expect(checks('fp')).toEqual(['fp_positive'])
  const route = groups.find((group) => group.source.name === 'pt')?.routing as
    Extract<CatalogRoute, { kind: 'level' }> | undefined
  expect(route?.kind).toBe('level')
  expect(
    route!.partitions.map(({ route: leaf }) =>
      leaf.kind === 'leaf'
        ? [leaf.relation.name, leaf.checks.checks.map((check) => check.plan.name)]
        : leaf.kind,
    ),
  ).toEqual([
    ['pt1', ['pt_positive']],
    ['pt2', []],
  ])
  // A row whose partition is undecided may land in the foreign one, which shares no check.
  expect(route!.undecided).toBeNull()
})

it("sends a TypeScript query's row a foreign table may store, and gives the server's answer", async () => {
  const { fromPglite } = (await import(
    join(root, 'generated/runtime/rows/pgsid/queryable.ts')
  )) as {
    fromPglite(db: PGlite): {
      queryText(sql: string, values: readonly (string | null)[]): Promise<unknown>
    }
  }
  const text = fromPglite(db)
  for (const [statement, params, expected, rejected] of cases) {
    const run = (
      (await import(join(root, `generated/runtime/rows/${statement}.ts`))) as Record<
        string,
        (db: unknown, params: object) => Promise<{ ok: boolean; error?: { message?: string } }>
      >
    )[statement[0]!.toLowerCase() + statement.slice(1)]!
    let calls = 0
    await db.exec('BEGIN')
    try {
      const result = await run(
        {
          queryText: (sql: string, values: readonly (string | null)[]) => {
            calls++
            return text.queryText(sql, values)
          },
        },
        params,
      )
      const name = `${statement} ${JSON.stringify(params)}`
      expect(result.ok ? 'accepted' : result.error!.message, name).toBe(expected)
      // Only a row the server checks itself is rejected before it is sent.
      expect(calls, name).toBe(rejected ? 0 : 1)
    } finally {
      await db.exec('ROLLBACK')
    }
  }
})

it('validates and refines no row by a CHECK a foreign table would store unchecked', async () => {
  type Result = {
    ok: boolean
    error?: { kind: string; relation?: string | null; constraint?: string }
  }
  const checks = (await import(join(root, 'generated/schema/public/checks.ts'))) as Record<
    string,
    (row: object) => Result
  >
  expect([checks['validatePublicFChecks'], checks['validatePublicFfcChecks']]).toEqual([
    undefined,
    undefined,
  ])
  expect(checks['validatePublicPtChecks']!({ k: 2, v: 0 }).ok).toBe(true)
  expect(checks['validatePublicPtChecks']!({ k: 1, v: 0 }).error).toMatchObject({
    kind: 'violation',
    relation: 'pt1',
    constraint: 'pt_positive',
  })
  // A row whose partition the validation cannot tell is not rejected.
  expect(checks['validatePublicPtChecks']!({ v: 0 }).error?.kind).not.toBe('violation')
  expect(checks['validatePublicFpChecks']!({ v: 0 }).error).toMatchObject({
    kind: 'violation',
    relation: 'fp',
  })
  const zod = (await import(join(root, 'generated/schema/public/zod.ts'))) as Record<
    string,
    (
      schema: unknown,
      write?: 'insert' | 'update',
    ) => { safeParse(value: unknown): { success: boolean } }
  >
  const shape = z.object({ v: z.number() })
  // An UPDATE through the parent may change a row its foreign child stores.
  expect(zod['withFpChecks']!(shape, 'update').safeParse({ v: 0 }).success).toBe(true)
  expect(zod['withFpChecks']!(shape, 'insert').safeParse({ v: 0 }).success).toBe(false)
  expect([zod['withFChecks'], zod['withFfcChecks']]).toEqual([undefined, undefined])
  // An UPDATE through the partitioned table may change a row its foreign partition stores, which
  // the server neither checks nor routes; an INSERT routes the row and checks it in the partition.
  const keyed = z.object({ k: z.number(), v: z.number() })
  expect(zod['withPtChecks']!(keyed, 'update').safeParse({ k: 1, v: 0 }).success).toBe(true)
  expect(zod['withPtChecks']!(keyed, 'update').safeParse({ k: 5, v: 1 }).success).toBe(true)
  expect(zod['withPtChecks']!(keyed, 'insert').safeParse({ k: 1, v: 0 }).success).toBe(false)
  expect(zod['withPtChecks']!(keyed, 'insert').safeParse({ k: 2, v: 0 }).success).toBe(true)
  // A foreign partition written directly meets neither its bound nor its checks.
  expect(checks['validatePublicPt2Checks']).toBeUndefined()
  expect(zod['withPt2Checks']).toBeUndefined()
})

it('takes NULL where a foreign table would store it, except where a domain forbids it', async () => {
  const zod = (await import(join(root, 'generated/schema/public/zod.ts'))) as Record<
    string,
    { safeParse(value: unknown): { success: boolean } }
  >
  const parsed = (schema: string, row: object) => zod[schema]!.safeParse(row).success
  expect(parsed('nInsertSchema', { a: null, b: 1, c: null })).toBe(true)
  expect(parsed('nInsertSchema', { b: 1 })).toBe(true)
  expect(parsed('nInsertSchema', { a: 1, b: null })).toBe(false)
  expect(parsed('nInsertSchema', { a: 1 })).toBe(false)
  expect(parsed('nUpdateSchema', { a: null })).toBe(true)
  expect(parsed('nUpdateSchema', { b: null })).toBe(false)
  // A read keeps the NOT NULL the server's planner assumes of a foreign table's rows.
  expect(parsed('nSelectSchema', { a: null, b: 1, c: null })).toBe(false)
  // A partitioned table routes an INSERT's row to its foreign partition, and an UPDATE through it
  // may change a row the foreign partition stores.
  expect(parsed('npInsertSchema', { k: 2, a: null })).toBe(true)
  expect(parsed('npUpdateSchema', { a: null })).toBe(true)
  expect(parsed('npSelectSchema', { k: 2, a: null })).toBe(false)
  // The parent stores the row an INSERT writes, under its own NOT NULL; an UPDATE through it may
  // change a row its foreign child stores.
  expect(parsed('niInsertSchema', { a: null })).toBe(false)
  expect(parsed('niUpdateSchema', { a: null })).toBe(true)
  expect(parsed('np1InsertSchema', { k: 1, a: null })).toBe(false)
  expect(parsed('np1UpdateSchema', { a: null })).toBe(false)
})

it('types NULL into the write shapes and parameters a foreign table would store it in', async () => {
  // The parameters' nullability every target reads.
  const nullability = await buildNullabilityCatalog(catalog)
  const contracts = Object.fromEntries(
    await Promise.all(
      Object.keys(statements).map(async (statement) => {
        const stmt = (await parseSql(serverSql(statement as Statement))).stmts![0]!.stmt!
        const contract = await inferQueryContract(stmt, nullability)
        return [statement, contract.params.map((param) => param.notNull)] as const
      }),
    ),
  )
  expect({
    InsertN: contracts['InsertN'],
    SetN: contracts['SetN'],
    // The key's NULL routes nowhere, which the parameter's nullability does not read.
    InsertNp: contracts['InsertNp']!.slice(1),
    SetNp: contracts['SetNp'],
    InsertNi: contracts['InsertNi'],
    SetNi: contracts['SetNi'],
  }).toEqual({
    InsertN: [false, true, false],
    SetN: [false],
    InsertNp: [false],
    SetNp: [false],
    InsertNi: [true],
    SetNi: [false],
  })
  await writeFile(
    join(root, 'usage.ts'),
    `import type { N, Ni, Np, Pt2 } from './generated/schema/public/tables.js'
import type { Required } from './generated/schema/public/domains.js'
import { insertN } from './generated/runtime/rows/InsertN.js'
declare const one: Required
export const inserted: N['insert'] = { a: null, b: one }
export const updated: N['update'] = { a: null }
export const routed: Np['insert'] = { k: 2, a: null }
export const moved: Np['update'] = { a: null }
export const changed: Ni['update'] = { a: null }
export const read: N['select'] = { a: 1, b: one, c: null }
// A foreign partition written directly takes a row outside its bound.
export const outside: Pt2['insert'] = { k: 1, v: 0 }
export const sent = (db: Parameters<typeof insertN>[0]) => insertN(db, { a: null, b: one, c: null })
// @ts-expect-error The domain's NOT NULL binds the value before the wrapper.
export const domain: N['insert'] = { a: 1, b: null }
// @ts-expect-error The domain's NOT NULL binds the parameter.
export const unbound = (db: Parameters<typeof insertN>[0]) => insertN(db, { a: 1, b: null, c: 1 })
// @ts-expect-error The parent stores the row an INSERT writes, under its own NOT NULL.
export const stored: Ni['insert'] = { a: null }
// @ts-expect-error A read keeps the NOT NULL the server's planner assumes of a foreign table.
export const unread: N['select'] = { a: null, b: one, c: null }
`,
  )
  await promisify(execFile)(
    process.execPath,
    [
      'node_modules/typescript/bin/tsc',
      '--strict',
      '--noEmit',
      '--skipLibCheck',
      '--target',
      'es2022',
      '--module',
      'nodenext',
      '--moduleResolution',
      'nodenext',
      join(root, 'usage.ts'),
    ],
    { cwd: process.cwd() },
  ).catch((error: { stdout: string; stderr: string }) => {
    throw new Error(error.stdout + error.stderr, { cause: error })
  })
}, 120_000)
