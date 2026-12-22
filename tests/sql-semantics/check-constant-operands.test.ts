import { afterAll, beforeAll, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { prepareCheckRustGroup } from '../../src/codegen/shared/check-rust-source.js'
import { lowerTableCheck } from '../../src/sql-semantics/catalog-checks.js'
import { runCheckParity, type Outcome, type Row } from '../../tools/check-rust/parity.js'

// The server folds the constant operands of a conjunction or disjunction in order while it plans,
// and stops at the first that decides it, so an operand after that one never fails. The constants
// here turn on the math library, which generation does not know.
const holds = "sinh('1'::float8) > '1'::float8"
const fails = "sinh('1'::float8) < '1'::float8"
const none = 'sinh(NULL::float8) > sinh(1::float8)'
const raises = "acosh(sinh('0'::float8)) > '1'::float8"
const checks: Record<string, string> = {
  and_stops: `${holds} AND ${fails} AND ${raises}`,
  and_raises: `${holds} AND ${none} AND ${raises} AND ${fails}`,
  and_null: `${holds} AND ${none} AND ${holds}`,
  and_false: `${none} AND ${holds} AND ${fails} AND ${raises}`,
  or_stops: `${fails} OR ${holds} OR ${raises}`,
  or_raises: `${fails} OR ${none} OR ${raises} OR ${holds}`,
  or_null: `${fails} OR ${none} OR ${fails}`,
  many: Array.from({ length: 12 }, () => holds).join(' AND '),
  literal_first: `${fails} AND 'x'::date = '2020-01-01'::date`,
}
// Operands that read the row run after planning, in order, and only where no constant decided the
// whole; a constant NULL is read after them.
const mixed: Record<string, string> = {
  and_decided: `1 / a = 1 AND ${fails}`,
  and_planned_failure: `a = 1 AND ${raises}`,
  and_runs_in_order: `a <> 0 AND ${holds} AND 1 / a = 1`,
  and_null_last: `${holds} AND ${none} AND a = 1`,
  and_nested: `(a <> 0 AND ${holds}) AND (1 / a = 1 AND (${holds} AND a = 1))`,
  or_decided: `1 / a = 1 OR ${holds}`,
  or_runs_in_order: `a = 0 OR ${fails} OR 1 / a = 1`,
  or_null_last: `${fails} OR ${none} OR a = 1`,
  many_run: Array.from({ length: 12 }, (_, at) => `a <> ${at + 2} AND ${holds}`).join(' AND '),
}
let pg: PGlite
let root: string

beforeAll(async () => {
  pg = await PGlite.create()
  root = await mkdtemp(join(tmpdir(), 'pgsid-constant-operands-'))
})
afterAll(async () => {
  await pg?.close()
  if (root) await rm(root, { recursive: true, force: true })
})

it('stops at the constant operand that decides the check, as planning does', async () => {
  await pg.exec('CREATE TABLE constants(a int4)')
  const all = { ...checks, ...mixed }
  const catalog = await snapshotCatalog(pg)
  const table = catalog.tables.find((item) => item.name === 'constants')!
  const context = { mathLibrary: 'musl', dateStyle: { format: 'ISO', order: 'MDY' } } as const
  const names = Object.keys(all)
  const group = prepareCheckRustGroup(
    names.map((name) => {
      const lowered = lowerTableCheck(
        table,
        { name, type: 'check', definition: `CHECK(${all[name]})` },
        catalog.enums,
        catalog.domains,
        'source',
      )!
      return {
        expression: lowered.expression,
        identity: { schema: 'public', kind: 'table' as const, owner: table.name, constraint: name },
      }
    }),
    context,
  )
  const fixtures: { name: string; row: Row; expected: Outcome }[] = []
  const unknown: typeof fixtures = []
  for (const name of names)
    for (const a of name in mixed ? [0, 1, 2, null] : [null]) {
      await pg.exec(`TRUNCATE constants; INSERT INTO constants VALUES (${a})`)
      const row: Row = { a: a === null ? { kind: 'Null' } : { kind: 'Value', value: a } }
      let expected: Outcome
      try {
        const { value } = (
          await pg.query<{ value: boolean | null }>(`SELECT ${all[name]} value FROM constants`)
        ).rows[0]!
        expected = { kind: value === null ? 'Null' : value ? 'True' : 'False' }
      } catch (error) {
        expected = {
          kind: 'Error',
          value: { state: parseInt((error as { code: string }).code, 36) },
        }
      }
      fixtures.push({ name, row, expected })
      unknown.push({
        name: name + '_unknown',
        row,
        expected: name === 'literal_first' ? expected : { kind: 'Unknown' },
      })
    }
  const kinds = (expected: Record<string, string>): string[] =>
    fixtures.filter(({ name }) => name in expected).map((fixture) => fixture.expected.kind)
  expect(kinds(checks)).toEqual([
    'False',
    'Error',
    'Null',
    'False',
    'True',
    'Error',
    'Null',
    'True',
    'Error',
  ])
  expect(new Set(kinds(mixed))).toEqual(new Set(['True', 'False', 'Null', 'Error']))
  await runCheckParity(
    root,
    'constant-operands',
    {
      ...group,
      checks: [
        ...group.checks,
        ...group.checks.map((check) =>
          check.kind === 'supported' ? { ...check, declared: {} } : check,
        ),
      ],
    },
    [...names, ...names.map((name) => name + '_unknown')],
    [...fixtures, ...unknown],
  )
}, 600_000)
