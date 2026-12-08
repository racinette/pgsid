import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { z } from 'zod/v4'
import { buildProject } from '../../src/project-runtime.js'

// zod shapes of a table with inheritance children, against the server. An INSERT, an UPDATE ONLY
// and a conflict's update store the row in the table itself, which meets every check of the table
// and names it. An UPDATE through the table may change a row a child stores, which meets only what
// every relation of the tree shares: neither a NO INHERIT check nor a NO INHERIT NOT NULL of the
// table binds it, and a violation is the child's, so the refinement names no relation.
const schema = `CREATE DOMAIN positive AS integer CONSTRAINT positive_value CHECK (VALUE > 0);
CREATE TABLE p (
  id integer PRIMARY KEY,
  k text,
  v integer,
  d positive,
  CONSTRAINT p_own CHECK (v > 10) NO INHERIT,
  CONSTRAINT p_all CHECK (v > 0),
  CONSTRAINT p_kind CHECK (k IN ('a', 'b')) NO INHERIT
);
ALTER TABLE p ADD CONSTRAINT p_k_set NOT NULL k NO INHERIT;
CREATE TABLE c (
  CONSTRAINT c_own CHECK (v < 100),
  CONSTRAINT c_mid CHECK (v <> 50) NO INHERIT
) INHERITS (p);
CREATE TABLE g () INHERITS (c);
CREATE TABLE plain (v integer CONSTRAINT plain_positive CHECK (v > 0));
`
// The rows an UPDATE may meet, one world each: stored in the parent, in a child, in a grandchild.
const stored = {
  p: "INSERT INTO p VALUES (1, 'a', 20, 1)",
  c: 'INSERT INTO c VALUES (1, NULL, 5, 1)',
  g: 'INSERT INTO g VALUES (1, NULL, 50, 1)',
} as const
type World = keyof typeof stored

type Value = string | number | null
type Assignment = Partial<Record<'k' | 'v' | 'd', Value>>
// Every combination of a column left alone and the values around each check's bounds.
const assignments: Assignment[] = [undefined, 'a', 'z', null].flatMap((k) =>
  [undefined, null, -1, 5, 20, 50, 200].flatMap((v) =>
    [undefined, 0, 1].map(
      (d): Assignment =>
        Object.fromEntries(
          Object.entries({ k, v, d }).filter(([, value]) => value !== undefined),
        ) as Assignment,
    ),
  ),
)
const caseName = (assignment: Assignment) => JSON.stringify(assignment)

let root: string
let db: PGlite
type Parsed = {
  success: boolean
  error?: { issues: { message: string; params?: { constraint?: string; relation?: unknown } }[] }
}
type Shape = { safeParse(value: unknown): Parsed }
let zod: Record<string, Shape> & {
  withPChecks(schema: Shape, write: 'insert' | 'update'): Shape
  withCChecks(schema: Shape, write: 'insert' | 'update'): Shape
  withPlainChecks(schema: Shape): Shape
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-zod-inheritance-'))
  await mkdir(join(root, 'queries'))
  await symlink(join(process.cwd(), 'node_modules'), join(root, 'node_modules'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/q.sql'), '-- name: One :one\nSELECT 1 AS one;\n')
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
  zod = (await import(join(root, 'generated/schema/public/zod.ts'))) as typeof zod
  db = new PGlite()
  await db.exec(schema)
}, 300_000)
afterAll(async () => {
  await db?.close()
  await rm(root, { recursive: true, force: true })
})

// The server's message for a statement run on one world, or 'accepted'.
const server = async (setup: string, sql: string, params: Value[]): Promise<string> => {
  await db.exec('BEGIN')
  try {
    await db.exec(setup)
    return await db.query(sql, params).then(
      () => 'accepted',
      (error: { message: string }) => error.message,
    )
  } finally {
    await db.exec('ROLLBACK')
  }
}
const update = (table: string, assignment: Assignment) => {
  const columns = Object.keys(assignment)
  return {
    sql: `UPDATE ${table} SET ${columns.map((name, index) => `${name} = $${index + 1}`).join(', ')} WHERE id = 1`,
    params: Object.values(assignment) as Value[],
  }
}
const reported = (parsed: Parsed) =>
  parsed.success ? 'accepted' : parsed.error!.issues.map((issue) => issue.message)

describe('zod shapes of a table with inheritance children', () => {
  it('rejects an UPDATE through the table only where the server rejects it in every relation', async () => {
    for (const [table, worlds] of [
      ['p', ['p', 'c', 'g']],
      ['c', ['c', 'g']],
    ] as const) {
      const checked = zod[`with${table.toUpperCase()}Checks` as 'withPChecks'](
        zod[`${table}UpdateSchema`]!,
        'update',
      )
      for (const assignment of assignments.filter((item) => Object.keys(item).length)) {
        const { sql, params } = update(table, assignment)
        const outcomes: [World, string][] = []
        for (const world of worlds as readonly World[])
          outcomes.push([world, await server(stored[world], sql, params)])
        const parsed = checked.safeParse(assignment)
        if (parsed.success) continue
        const name = `${table} ${caseName(assignment)} ${JSON.stringify(reported(parsed))}`
        for (const [world, outcome] of outcomes)
          expect(outcome, `${name} in ${world}`).not.toBe('accepted')
        for (const issue of parsed.error!.issues) {
          expect(issue.message, name).not.toMatch(/relation/u)
          if (issue.params?.constraint && 'relation' in issue.params)
            expect(issue.params.relation, name).toBeNull()
        }
      }
    }
  }, 300_000)

  it("takes what an UPDATE through the table stores in a child, and the child's NULL", async () => {
    const checked = zod.withPChecks(zod['pUpdateSchema']!, 'update')
    for (const [world, assignment] of [
      ['c', { v: 5 }],
      ['c', { k: 'z' }],
      ['c', { k: null }],
      ['g', { v: 50 }],
      ['p', { v: 200 }],
    ] as const) {
      const { sql, params } = update('p', assignment)
      expect(await server(stored[world], sql, params), caseName(assignment)).toBe('accepted')
      expect(checked.safeParse(assignment).success, caseName(assignment)).toBe(true)
    }
    // A check every relation shares rejects, as the child storing the row does, once the domain
    // column the server checks first is given.
    const shared = update('p', { v: 0, d: 1 })
    expect(await server(stored.c, shared.sql, shared.params)).toBe(
      'new row for relation "c" violates check constraint "p_all"',
    )
    expect(checked.safeParse({ v: 0 }).success).toBe(true)
    expect(checked.safeParse({ v: 0, d: 1 }).error!.issues).toMatchObject([
      {
        message: 'new row violates check constraint "p_all"',
        params: { code: '23514', constraint: 'p_all', relation: null },
      },
    ])
    // A domain's check is the domain's in every relation.
    expect(
      zod.withPChecks(z.object({ d: z.unknown() }), 'update').safeParse({ d: 0 }).error!.issues,
    ).toMatchObject([
      { message: 'value for domain positive violates check constraint "positive_value"' },
    ])
    // A caller that does not say which write the row is gets the update's checks.
    expect(
      reported(
        (zod.withPChecks as (schema: Shape) => Shape)(zod['pUpdateSchema']!).safeParse({ v: 5 }),
      ),
    ).toBe('accepted')
  })

  it('checks a row stored in the table itself as the server does, naming the table', async () => {
    const insert = zod.withPChecks(zod['pInsertSchema']!, 'insert')
    const only = zod.withPChecks(zod['pUpdateSchema']!, 'insert')
    for (const assignment of assignments) {
      const row = { id: 2, ...assignment }
      const columns = Object.keys(row)
      const inserted = await server(
        'SELECT',
        `INSERT INTO p (${columns.join(', ')}) VALUES (${columns.map((_, index) => `$${index + 1}`).join(', ')})`,
        Object.values(row) as Value[],
      )
      // A column the INSERT leaves out is NULL.
      const parsedInsert = insert.safeParse({ k: null, v: null, d: null, ...row })
      expect(reported(parsedInsert) === 'accepted', `INSERT ${caseName(row)}`).toBe(
        inserted === 'accepted',
      )
      if (!parsedInsert.success && parsedInsert.error!.issues[0]!.params?.constraint)
        expect(parsedInsert.error!.issues[0]!.message, `INSERT ${caseName(row)}`).toBe(inserted)
      if (!Object.keys(assignment).length) continue
      const { sql, params } = update('ONLY p', assignment)
      const updated = await server(stored.p, sql, params)
      const parsedOnly = only.safeParse(assignment)
      if (parsedOnly.success) continue
      expect(updated, `UPDATE ONLY ${caseName(assignment)}`).not.toBe('accepted')
      // The update's shape leaves a NULL to the server's NOT NULL, which comes before the checks.
      if (parsedOnly.error!.issues[0]!.params?.constraint && !updated.startsWith('null value'))
        expect(parsedOnly.error!.issues[0]!.message, `UPDATE ONLY ${caseName(assignment)}`).toBe(
          updated,
        )
    }
    // A NO INHERIT check binds the table's own rows. A column left out leaves the checks reading
    // it to the server, and every check after them: a domain column's first, as an INSERT reads it
    // through the domain from a default the refinement does not know, and a NOT NULL column's, as
    // an INSERT leaves the primary key, which has no default, NULL.
    expect(reported(only.safeParse({ v: 5 }))).toBe('accepted')
    expect(reported(only.safeParse({ v: 5, d: 1 }))).toBe('accepted')
    const own = update('ONLY p', { k: 'a', v: 5, d: 1 })
    expect(await server(stored.p, own.sql, own.params)).toBe(
      'new row for relation "p" violates check constraint "p_own"',
    )
    expect(reported(only.safeParse({ id: 1, k: 'a', v: 5, d: 1 }))).toEqual([
      'new row for relation "p" violates check constraint "p_own"',
    ])
  }, 300_000)

  it("reads a child's NULL and value through the table's select shape", async () => {
    // A child stores the NULL and the value the table's own NO INHERIT constraints rule out, and a
    // read of the table reads every row of its tree.
    await db.exec('BEGIN')
    try {
      await db.exec(`${stored.c}; INSERT INTO g VALUES (2, 'z', 50, 1)`)
      const read = await db.query<Record<string, unknown>>('SELECT * FROM p ORDER BY id')
      expect(read.rows).toEqual([
        { id: 1, k: null, v: 5, d: 1 },
        { id: 2, k: 'z', v: 50, d: 1 },
      ])
      for (const row of read.rows)
        expect(reported(zod['pSelectSchema']!.safeParse(row)), JSON.stringify(row)).toBe('accepted')
    } finally {
      await db.exec('ROLLBACK')
    }
    // The table's own rows still hold its NOT NULL where an INSERT stores them.
    expect(zod['pInsertSchema']!.safeParse({ id: 1, k: null }).success).toBe(false)
  })

  it('keeps one refinement for a table without inheritance children', () => {
    const checked = zod.withPlainChecks(zod['plainInsertSchema']!)
    expect(reported(checked.safeParse({ v: 0 }))).toEqual([
      'new row for relation "plain" violates check constraint "plain_positive"',
    ])
  })

  it('makes the caller say which write a row of a table with children is, and types its rows', async () => {
    await writeFile(
      join(root, 'usage.ts'),
      `import { pInsertSchema, pUpdateSchema, plainUpdateSchema, withPChecks, withPlainChecks } from './generated/schema/public/zod.js'
withPChecks(pInsertSchema, 'insert')
withPChecks(pUpdateSchema.partial(), 'update')
withPlainChecks(plainUpdateSchema)
// @ts-expect-error An UPDATE may change a child's row, which an INSERT never stores.
withPChecks(pUpdateSchema)
`,
    )
    // The table types read and update a child's NULL and value; an INSERT stores the row in the
    // table itself, which its own NOT NULL and NO INHERIT check bind.
    await writeFile(
      join(root, 'tables-usage.ts'),
      `import type { P } from './generated/schema/public/tables.js'
export const read: P['select'] = { id: 1, k: null, v: 5, d: null }
export const kept: P['select'] = { id: 2, k: 'z', v: 50, d: null }
export const cleared: P['update'] = { k: null }
export const changed: P['update'] = { k: 'z' }
// @ts-expect-error The table's own NOT NULL binds the row an INSERT stores.
export const unset: P['insert'] = { id: 1, k: null }
// @ts-expect-error The table's own NO INHERIT check binds the row an INSERT stores.
export const outside: P['insert'] = { id: 1, k: 'z' }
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
        join(root, 'tables-usage.ts'),
      ],
      { cwd: process.cwd() },
    ).catch((error: { stdout: string; stderr: string }) => {
      throw new Error(error.stdout + error.stderr, { cause: error })
    })
  }, 120_000)
})
