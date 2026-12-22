import { afterAll, beforeAll, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { prepareCheckRustGroup } from '../../src/codegen/shared/check-rust-source.js'
import type { CheckExecutionContext } from '../../src/codegen/shared/check-rust-evaluator.js'
import { lowerTableCheck } from '../../src/sql-semantics/catalog-checks.js'
import { runCheckParity, type Outcome, type Row } from '../../tools/check-rust/parity.js'

// One evaluator entry serves every session: each call gives it the time zone, so a process asks it
// as two servers answer, and a call that does not know the zone leaves the row to the server.
const zones = ['UTC', 'Asia/Tokyo']
const instants = ['2024-03-10 20:30:00+00', '2024-03-10 09:30:00+00']
let pg: PGlite
let root: string

beforeAll(async () => {
  pg = await PGlite.create()
  root = await mkdtemp(join(tmpdir(), 'pgsid-two-timezones-'))
})
afterAll(async () => {
  await pg?.close()
  if (root) await rm(root, { recursive: true, force: true })
})

it('answers by the time zone each call gives and leaves the row to the server without one', async () => {
  await pg.exec(`CREATE TABLE openings (
    at timestamptz,
    CONSTRAINT early CHECK (extract(hour FROM at) < 12)
  )`)
  const catalog = await snapshotCatalog(pg)
  const table = catalog.tables.find((item) => item.name === 'openings')!
  const constraint = table.constraints.find((item) => item.name === 'early')!
  const lowered = lowerTableCheck(
    table,
    constraint,
    catalog.enums,
    catalog.domains,
    'stored',
    catalog.rangeTypes,
    catalog.compositeTypeGraph,
  )!
  const context: CheckExecutionContext = { serverEncoding: 'UTF8', maxIdentifierBytes: 63 }
  const group = prepareCheckRustGroup(
    [
      {
        expression: lowered.expression,
        ...(lowered.planningExpression ? { planningExpression: lowered.planningExpression } : {}),
        identity: { schema: 'public', kind: 'table', owner: table.name, constraint: 'early' },
      },
    ],
    context,
  )
  const [check] = group.checks
  if (check?.kind !== 'supported') throw new Error('the check is not translated')
  expect(check.settings).toContain('time_zone')
  for (const zone of zones) expect(group.evaluatorSource).not.toContain(zone)

  const calls = [...zones, undefined].map((timeZone, index) => ({
    name: `zone_${index}`,
    timeZone,
    check: { ...check, declared: { ...context, ...(timeZone ? { timeZone } : {}) } },
  }))
  const fixtures: { name: string; row: Row; expected: Outcome }[] = []
  for (const { name, timeZone } of calls) {
    if (timeZone !== undefined)
      await pg.query("SELECT set_config('TimeZone', $1, false)", [timeZone])
    for (const instant of instants) {
      const answer = (
        await pg.query<{ wire: string; holds: boolean }>(
          `SELECT encode(timestamptz_send(at), 'hex') AS wire, extract(hour FROM at) < 12 AS holds
           FROM (SELECT '${instant}'::timestamptz AS at) given`,
        )
      ).rows[0]!
      fixtures.push({
        name,
        row: {
          at: { kind: 'Value', value: Buffer.from(answer.wire, 'hex').readBigInt64BE() },
        },
        expected: { kind: timeZone === undefined ? 'Unknown' : answer.holds ? 'True' : 'False' },
      })
    }
  }
  // Each instant is before noon in one of the two zones alone.
  expect(fixtures.map(({ expected }) => expected.kind)).toEqual([
    'False',
    'True',
    'True',
    'False',
    'Unknown',
    'Unknown',
  ])
  await runCheckParity(
    root,
    'two-timezones',
    { ...group, checks: calls.map((call) => call.check) },
    calls.map(({ name }) => name),
    fixtures,
  )
}, 600_000)
