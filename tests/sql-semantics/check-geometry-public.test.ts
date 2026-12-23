import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../support/declared-settings.js'
import { evaluating } from './check-evaluations.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'
import { publicValueConstructors } from './public-value-constructors.js'

// A point's subscript is one the evaluator does not support, so what the server makes of its check
// while it plans it is not told here, and the server plans every check before any verdict: the
// check leaves every other check of its table to the server, so it has a table of its own.
const schema = `CREATE TABLE spots (
  id integer PRIMARY KEY,
  spot point CONSTRAINT z_right_half CHECK (spot[0] >= 0)
);
CREATE TABLE windows (
  id integer PRIMARY KEY,
  edge line CONSTRAINT sloped CHECK (NOT ?| edge),
  piece lseg CONSTRAINT short_piece CHECK (length(piece) < 10),
  frame box CONSTRAINT small_frame CHECK (area(frame) < 100),
  route path CONSTRAINT few_stops CHECK (npoints(route) < 4),
  shape polygon CONSTRAINT polygonal CHECK (npoints(shape) >= 3),
  ring circle CONSTRAINT small_ring CHECK (radius(ring) <= 10)
);
`
const queries = `-- name: InsertWindow :exec
INSERT INTO windows (id, edge, piece, frame, route, shape, ring) VALUES (@id, @edge, @piece, @frame, @route, @shape, @ring);

-- name: InsertSpot :exec
INSERT INTO spots (id, spot) VALUES (@id, @spot);
`
const empty = {
  edge: null,
  piece: null,
  frame: null,
  route: null,
  shape: null,
  ring: null,
}
// Each case sets one column; the others stay NULL, so only that column's CHECK can decide. The last
// circle is one only the server makes, which its input refuses.
const cases = (
  pg: Awaited<ReturnType<typeof publicValueConstructors>>,
): Record<string, unknown>[] => [
  { spot: pg.point('(0,5)') },
  { spot: pg.point('(-0.5,5)') },
  { spot: pg.point('(NaN,0)') },
  { edge: pg.line('{1,-1,0}') },
  { edge: pg.line('{1,0,-3}') },
  { piece: pg.lseg('[(0,0),(3,4)]') },
  { piece: pg.lseg('[(0,0),(6,8)]') },
  { frame: pg.box('(9,9),(0,0)') },
  { frame: pg.box('(0,0),(11,10)') },
  { route: pg.path('[(0,0),(1,1),(2,2)]') },
  { route: pg.path('((0,0),(1,1),(2,2),(3,3))') },
  { shape: pg.polygon('((0,0),(0,1),(1,0))') },
  { shape: pg.polygon('((0,0),(0,1))') },
  { ring: pg.circle('<(1,1),10>') },
  { ring: pg.circle('<(1,1),10.5>') },
  { ring: pg.circle('<(1,1),-1>') },
]

let root: string
let db: PGlite
let insertWindow: (db: unknown, params: unknown) => Promise<unknown>
let insertSpot: (db: unknown, params: unknown) => Promise<unknown>
let fromPglite: (db: PGlite) => {
  queryText(sql: string, values: readonly (string | null)[]): Promise<unknown>
}
let checks: { evaluatePublicWindowsChecks(row: object): { constraint: string; result: unknown }[] }

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-geometry-checks-'))
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/windows.sql'), queries)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
      schema: { outDir: generated/schema }
      queries:
        out:
          queries:
            types: generated/types
            runtime: generated/runtime
`,
  )
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  ;({ insertWindow } = (await import(join(root, 'generated/runtime/windows/InsertWindow.ts'))) as {
    insertWindow: typeof insertWindow
  })
  ;({ insertSpot } = (await import(join(root, 'generated/runtime/windows/InsertSpot.ts'))) as {
    insertSpot: typeof insertSpot
  })
  ;({ fromPglite } = (await import(typescriptRuntimeModule('queryable'))) as {
    fromPglite: typeof fromPglite
  })
  checks = evaluating(
    await import(join(root, 'generated/schema/public/checks.ts')),
  ) as typeof checks
  db = new PGlite()
  await db.exec(schema)
}, 300_000)
afterAll(async () => {
  await db?.close()
  await rm(root, { recursive: true, force: true })
})

const described = (error: { code?: string; constraint?: string }) =>
  error.code === '23514' ? `23514 ${error.constraint}` : String(error.code)
// PGlite throws a server error, while a generated query returns it as a failed result.
const outcome = (work: () => Promise<unknown>): Promise<string> =>
  work().then((result) => {
    const failed = result as { ok?: boolean; error?: { code?: string; constraint?: string } }
    return failed.ok === false ? described(failed.error!) : 'accepted'
  }, described)

describe('geometric CHECKs on public TypeScript values', () => {
  it('decides geometric CHECKs locally exactly as PostgreSQL does', async () => {
    const text = fromPglite(db)
    let decided = 0
    for (const [index, change] of cases(await publicValueConstructors()).entries()) {
      const spot = 'spot' in change
      const params = spot ? { id: index + 1, ...change } : { id: index + 1, ...empty, ...change }
      const insert = spot ? insertSpot : insertWindow
      let calls = 0
      const counted = {
        queryText: (sql: string, values: readonly (string | null)[]) => {
          calls++
          return text.queryText(sql, values)
        },
      }
      await db.exec('BEGIN')
      const local = await outcome(() => insert(counted, params))
      await db.exec('ROLLBACK')
      await db.exec('BEGIN')
      const server = await outcome(() => insert(text, params))
      await db.exec('ROLLBACK')
      expect({ change, local }).toEqual({ change, local: server })
      if (calls === 0) decided++
      else expect({ change, calls }).toEqual({ change, calls: 1 })
    }
    // Every rejection above is decided before the server; the accepted rows reach it.
    expect(decided).toBeGreaterThanOrEqual(5)
  })

  it('evaluates the schema-level CHECK API on public geometric values', async () => {
    const pg = await publicValueConstructors()
    const results = (row: object) =>
      Object.fromEntries(
        checks
          .evaluatePublicWindowsChecks(row)
          .map(({ constraint, result }) => [constraint, result]),
      )
    expect(results({ frame: pg.box('(11,10),(0,0)') })['small_frame']).toEqual({
      ok: true,
      value: false,
    })
    expect(results({ frame: pg.box('(0,0),(5,5)') })['small_frame']).toEqual({
      ok: true,
      value: true,
    })
    expect(results({})['small_frame']).toMatchObject({
      ok: false,
      error: expect.objectContaining({ kind: 'database' }),
    })
    expect(() => results({ frame: '(1,2),(0,0)' })).toThrow(TypeError)
    expect(() => results({ ring: { center: pg.point('(0,0)'), radius: 1 } })).toThrow(TypeError)
  })
})
