import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ProjectBuildUpdate } from '../../src/project-build.js'
import { buildProject } from '../support/declared-settings.js'
import { strictestDiagnostics } from '../support/strictest-typescript.js'

// The unions CHECKs over many nullable columns give a row and its writes: every combination the
// server holds and no other, in few members, narrowed by a test of a column for NULL.

const columns = Array.from({ length: 10 }, (_, index) => `p${index + 1}`)
const many = Array.from({ length: 14 }, (_, index) => `m${index + 1}`)
const table = (name: string, names: readonly string[], check: (list: string) => string) =>
  `CREATE TABLE ${name} (${names.map((column) => `${column} text`).join(', ')}, CHECK (${check(names.join(', '))}));`
const schema = [
  table('wholes', columns, (list) => `num_nulls(${list}) IN (0, 10)`),
  table('single', columns, (list) => `num_nulls(${list}) = 1`),
  table('parts', columns, (list) => `num_nulls(${list}) < 10`),
  table('middle', columns, (list) => `num_nulls(${list}) BETWEEN 2 AND 5`),
  table('free', columns, (list) => `num_nulls(${list}) >= 0`),
  table(
    'pairs',
    columns.slice(0, 4),
    () => 'num_nulls(p1, p2) IN (0, 2) AND num_nulls(p3, p4) IN (0, 2)',
  ),
  // More combinations than are read, and more than TypeScript takes of two unions.
  table('beyond', many, (list) => `num_nulls(${list}) < 14`),
  table(
    'product',
    [...columns, ...many.slice(0, 10)],
    () => `num_nulls(${columns.join(', ')}) = 5 AND num_nulls(${many.slice(0, 10).join(', ')}) = 5`,
  ),
].join('\n')
const names = ['wholes', 'single', 'parts', 'middle', 'free', 'pairs', 'beyond', 'product'] as const
const title = (name: string) => name[0]!.toUpperCase() + name.slice(1)
const queries = [
  ...names.map((name) => `-- name: Read${title(name)} :many\nSELECT * FROM ${name};`),
  `-- name: AddPart :exec\nINSERT INTO parts VALUES (${columns.map((column) => `@${column}`).join(', ')});`,
].join('\n')

const consumer = `
import type { ReadWholesRow } from './queries/tied/ReadWholes.js'
import type { ReadPartsRow } from './queries/tied/ReadParts.js'
import type { ReadMiddleRow } from './queries/tied/ReadMiddle.js'
import type { ReadPairsRow } from './queries/tied/ReadPairs.js'
import type { AddPartParams } from './queries/tied/AddPart.js'
import type { Parts } from './schema/public/tables.js'

export function whole(row: ReadWholesRow): string | null {
  if (row.p3 === null) return row.p10 satisfies null
  return row.p10 satisfies string
}
export function part(row: ReadPartsRow): string {
  if (row.p1 !== null) return row.p1
  if (row.p2 !== null || row.p3 !== null || row.p4 !== null || row.p5 !== null) return 'early'
  if (row.p6 !== null || row.p7 !== null || row.p8 !== null || row.p9 !== null) return 'late'
  return row.p10
}
export function middle(row: ReadMiddleRow): string | null {
  if (row.p1 === null && row.p2 === null && row.p3 === null && row.p4 === null && row.p5 === null)
    return row.p10 satisfies string
  return row.p10
}
export function pairs(row: ReadPairsRow): string | null {
  if (row.p1 === null) return row.p2 satisfies null
  // @ts-expect-error the other pair is tied to nothing tested
  return row.p4 satisfies string
}
declare const open: string | null
const rest = { p4: open, p5: open, p6: open, p7: open, p8: open, p9: open, p10: open }
// One column that is set is enough: the others may be of a value that may be NULL.
export const params: AddPartParams = { p1: open, p2: open, p3: 'x', ...rest }
export const inserted: Parts['insert'] = { p3: 'x', p5: open }
// @ts-expect-error the server refuses a row with none
export const refused: AddPartParams = { p1: null, p2: null, p3: null, p4: null, p5: null, p6: null, p7: null, p8: null, p9: null, p10: null }
// @ts-expect-error and one that may have none
export const uncertain: AddPartParams = { p1: open, p2: open, p3: open, ...rest }
`

let root: string
let update: ProjectBuildUpdate

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-tied-columns-'))
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'package.json'), '{"type":"module"}')
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/tied.sql'), queries)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
      schema: { outDir: generated/schema }
      queries: { out: { queries: generated/queries } }
`,
  )
  update = await buildProject({ baseDirectory: root })
}, 120_000)

afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('unions over many columns', () => {
  it('say what the CHECKs hold in few members', async () => {
    const members: Record<string, number> = {}
    for (const name of names) {
      const text = await readFile(
        join(root, `generated/queries/tied/Read${title(name)}.ts`),
        'utf8',
      )
      // Each member, and the flat row, has the first column once.
      members[name] = text.split('\n').filter((line) => /^\s*"?[pm]1"?: /u.test(line)).length - 1
    }
    expect(members).toMatchObject({ wholes: 2, single: 10, parts: 10, free: 0, pairs: 2 })
    // The combinations are 627.
    expect(members['middle']).toBeLessThan(300)
  })

  it('are left out by name where there are too many', async () => {
    const messages = update.state.diagnostics.map(({ diagnostic }) => diagnostic.message)
    expect(
      messages.some((message) => message.includes('The CHECKs of public.beyond over m1, m10')),
    ).toBe(true)
    expect(
      messages.some((message) => message.includes('ReadProductRow have more combinations')),
    ).toBe(true)
  })

  it('narrow as a row is read and take what a write may give', async () => {
    const path = join(root, 'generated/consumer.ts')
    await writeFile(path, consumer)
    expect(strictestDiagnostics([path])).toEqual([])
  }, 60_000)
})
