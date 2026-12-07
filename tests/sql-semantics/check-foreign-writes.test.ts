import { afterAll, beforeAll, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { z } from 'zod/v4'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import type { CatalogSnapshot } from '../../src/catalog/types.js'
import { buildProject } from '../../src/project-runtime.js'
import { catalogCheckGroups, type CatalogRoute } from '../../src/sql-semantics/catalog-checks.js'

// The server hands a row it writes to a foreign table to the foreign-data wrapper and checks none
// of the table's constraints (ExecInsert and ExecUpdate run ExecConstraints only on rows they store
// themselves): not directly, not through a partitioned table routing the row to a foreign
// partition, not through an inheritance parent whose UPDATE reaches a foreign child. A wrapper
// without a handler refuses every such write when the statement is planned, which shows the write
// reaching the wrapper; what one with a handler does is the database's. So the generated code
// rejects no such row on a CHECK, and leaves it to the server.
const schema = `CREATE FOREIGN DATA WRAPPER w;
CREATE SERVER s FOREIGN DATA WRAPPER w;
CREATE FOREIGN TABLE f (v integer CONSTRAINT f_positive CHECK (v > 0)) SERVER s;
CREATE TABLE fp (v integer CONSTRAINT fp_positive CHECK (v > 0));
CREATE FOREIGN TABLE ffc () INHERITS (fp) SERVER s;
CREATE TABLE pt (k integer, v integer CONSTRAINT pt_positive CHECK (v > 0)) PARTITION BY LIST (k);
CREATE TABLE pt1 PARTITION OF pt FOR VALUES IN (1);
CREATE FOREIGN TABLE pt2 PARTITION OF pt FOR VALUES IN (2) SERVER s;
CREATE TABLE q (v integer CONSTRAINT q_positive CHECK (v > 0));
`
const statements = {
  InsertF: 'INSERT INTO f (v) VALUES (@v)',
  SetF: 'UPDATE f SET v = @v',
  InsertPt: 'INSERT INTO pt (k, v) VALUES (@k, @v)',
  InsertFp: 'INSERT INTO fp (v) VALUES (@v)',
  SetFp: 'UPDATE fp SET v = @v',
  InsertQ: 'INSERT INTO q (v) VALUES (@v)',
} as const
type Statement = keyof typeof statements
const cases: [Statement, Record<string, number>, string][] = [
  ['InsertF', { v: 0 }, 'foreign-data wrapper "w" has no handler'],
  ['SetF', { v: 0 }, 'foreign-data wrapper "w" has no handler'],
  ['InsertPt', { k: 2, v: 0 }, 'foreign-data wrapper "w" has no handler'],
  [
    'InsertPt',
    { k: 1, v: 0 },
    'new row for relation "pt1" violates check constraint "pt_positive"',
  ],
  ['InsertFp', { v: 0 }, 'new row for relation "fp" violates check constraint "fp_positive"'],
  ['SetFp', { v: 0 }, 'foreign-data wrapper "w" has no handler'],
  ['InsertQ', { v: 0 }, 'new row for relation "q" violates check constraint "q_positive"'],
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
  ).toEqual({ f: true, ffc: true, fp: true, pt: true, pt1: false, pt2: true, q: false })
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
  for (const [statement, params, expected] of cases) {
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
      expect(calls, name).toBe(expected.startsWith('foreign-data wrapper') ? 1 : 0)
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
})
