import { describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { lowerDomainCheck, lowerTableCheck } from '../../src/sql-semantics/catalog-checks.js'
import { prepareCheckRustGroup } from '../../src/codegen/shared/check-rust-source.js'
import { runCheckParity, type Outcome, type Row } from '../../tools/check-rust/parity.js'

// CHECKs whose answer turns on what the server's planner makes of them before it reads a row:
// it computes their constant parts and drops what those decide when it first checks a row, so a
// failure there fails every row, and a failure in a part it drops never happens.
const constraints: Record<string, string> = {
  forced_or: '(a / 0 = 1) OR true',
  forced_and: '(a / 0 = 1) AND false',
  later_true: 'a / 0 = 1 OR a > 0 OR true',
  constant_else: 'CASE WHEN a > 0 THEN true ELSE 1 / 0 = 1 END',
  constant_operand: 'a > 1 / 0',
  constant_or: 'a > 0 OR 1 / 0 = 1',
  constant_coalesce: 'coalesce(a, 1 / 0) > 0',
  pruned_arm: 'CASE WHEN 1 > 2 THEN 1 / 0 = 1 ELSE a > 0 END',
  pruned_simple: 'CASE 1 WHEN 2 THEN 1 / 0 = 1 ELSE a > 0 END',
  strict_null: 'abs(a / 0) + NULL::int IS NULL',
  not_folded_guard: 'CASE WHEN ROW(1, 2) < ROW(1, 3) THEN a > 0 ELSE 1 / 0 = 1 END',
  database_arm: "CASE WHEN 'a' < 'B' THEN a > 0 ELSE 1 / 0 = 1 END",
  inlined: "lpad(t, 3) = '  x' AND t || a = 'x5'",
  support_range: 'a <@ int4range(1, 10)',
  support_length: "(t::varchar(10))::varchar(20) = 'x'",
  domain_column: '(p / 0 = 1) OR true',
  domain_constant: 'p > 0 OR 1 / 0 = 1',
}
// Which branch the planner keeps turns on the database's collation, and with it whether planning
// fails; the server here plans the failing one.
const databaseDependent = ['database_arm']

const samples: { sql: string; row: Row }[] = [
  {
    sql: "5, 'x', 5",
    row: {
      a: { kind: 'Value', value: 5 },
      t: { kind: 'Value', value: 'x' },
      p: { kind: 'Value', value: 5 },
    },
  },
  {
    sql: "-5, 'y', 7",
    row: {
      a: { kind: 'Value', value: -5 },
      t: { kind: 'Value', value: 'y' },
      p: { kind: 'Value', value: 7 },
    },
  },
  {
    sql: 'NULL, NULL, NULL',
    row: { a: { kind: 'Null' }, t: { kind: 'Null' }, p: { kind: 'Null' } },
  },
]

const errorOutcome = (code: string): Outcome => ({
  kind: 'Error',
  value: { state: parseInt(code, 36) },
})

// PostgreSQL's verdict on inserting the row into a table carrying the one CHECK: the CHECK's
// value where the row is accepted, false where the CHECK rejects it, the error otherwise.
async function serverOutcome(pg: PGlite, table: string, sql: string, row: string) {
  try {
    await pg.exec(`INSERT INTO ${table} VALUES (${row})`)
  } catch (error) {
    const code = (error as { code?: string }).code
    if (!code) throw error
    return code === '23514' ? ({ kind: 'False' } as const) : errorOutcome(code)
  }
  const { rows } = await pg.query<{ value: boolean | null }>(
    `SELECT (${sql}) AS value FROM ${table}`,
  )
  await pg.exec(`DELETE FROM ${table}`)
  return { kind: rows[0]!.value === null ? 'Null' : 'True' } as const
}

describe('CHECK constraints as the server plans them', () => {
  it('fail every row where planning fails and skip what planning drops, in every target', async () => {
    const pg = await PGlite.create()
    const directory = await mkdtemp(join(tmpdir(), 'pgsid-check-planning-'))
    try {
      await pg.exec('CREATE DOMAIN positive AS integer CHECK (VALUE > 0)')
      for (const [name, sql] of Object.entries(constraints))
        await pg.exec(
          `CREATE TABLE planned_${name} (a integer, t text COLLATE "C", p positive, CONSTRAINT ${name} CHECK (${sql}))`,
        )
      const catalog = await snapshotCatalog(pg)
      const checks: Parameters<typeof prepareCheckRustGroup>[0][number][] = []
      const fixtures: { name: string; row: Row; expected: Outcome }[] = []
      const verdicts: Record<string, Outcome[]> = {}
      for (const [name, sql] of Object.entries(constraints)) {
        const table = catalog.tables.find((item) => item.name === `planned_${name}`)!
        const stored = table.constraints.find((constraint) => constraint.name === name)!
        verdicts[name] = []
        for (const sample of samples)
          verdicts[name].push(await serverOutcome(pg, table.name, sql, sample.sql))
        for (const form of ['raw', 'stored'] as const) {
          const plan = lowerTableCheck(
            table,
            form === 'raw' ? { name, type: 'check', definition: `CHECK (${sql})` } : stored,
            [],
            catalog.domains,
          )!
          const constraint = `${name}_${form}`
          checks.push({
            expression: plan.expression,
            identity: { schema: 'public', kind: 'table', owner: 'planned', constraint },
          })
          samples.forEach((sample, index) =>
            fixtures.push({
              name: constraint,
              row: sample.row,
              expected: databaseDependent.includes(name)
                ? { kind: 'Unknown' }
                : verdicts[name]![index]!,
            }),
          )
        }
      }
      // What the server did, as the expectations above read it.
      expect(verdicts['forced_or']).toEqual([{ kind: 'True' }, { kind: 'True' }, { kind: 'True' }])
      expect(verdicts['constant_else']).toEqual(Array(3).fill(errorOutcome('22012')))
      expect(verdicts['database_arm']).toEqual(Array(3).fill(errorOutcome('22012')))
      const group = prepareCheckRustGroup(checks)
      for (const [index, check] of group.checks.entries())
        expect(check.kind, checks[index]!.identity.constraint).toBe('supported')
      await runCheckParity(
        directory,
        'pgsid_check_planning',
        group,
        checks.map((check) => check.identity.constraint),
        fixtures,
      )
    } finally {
      await pg.close()
      await rm(directory, { recursive: true, force: true })
    }
  }, 600_000)

  it('fail every value of a domain, NULL included, where planning its CHECK fails', async () => {
    const pg = await PGlite.create()
    const directory = await mkdtemp(join(tmpdir(), 'pgsid-check-planning-domain-'))
    try {
      const domains: Record<string, string> = {
        raising: 'CASE WHEN VALUE > 0 THEN true ELSE 1 / 0 = 1 END',
        forced: '(VALUE / 0 = 1) OR true',
      }
      for (const [name, sql] of Object.entries(domains))
        await pg.exec(`CREATE DOMAIN planned_${name} AS integer CONSTRAINT ${name} CHECK (${sql})`)
      const catalog = await snapshotCatalog(pg)
      const checks: Parameters<typeof prepareCheckRustGroup>[0][number][] = []
      const fixtures: { name: string; row: Row; expected: Outcome }[] = []
      for (const name of Object.keys(domains)) {
        const domain = catalog.domains.find((item) => item.name === `planned_${name}`)!
        const plan = lowerDomainCheck(domain, domain.checks[0]!, [], catalog.domains)!
        checks.push({
          expression: plan.expression,
          identity: { schema: 'public', kind: 'domain', owner: domain.name, constraint: name },
        })
        for (const value of [5, -5, null]) {
          let expected: Outcome
          const literal = value === null ? 'NULL' : `(${value})`
          try {
            await pg.query(`SELECT ${literal}::planned_${name}`)
            // An accepted value's CHECK is true or NULL, computed over a value no plan reads.
            const { rows } = await pg.query<{ result: boolean | null }>(
              `WITH v AS MATERIALIZED (SELECT ${literal}::integer AS v) SELECT (${domains[name]!.replaceAll('VALUE', 'v')}) AS result FROM v`,
            )
            expected = { kind: rows[0]!.result === null ? 'Null' : 'True' }
          } catch (error) {
            const code = (error as { code: string }).code
            expected = code === '23514' ? { kind: 'False' } : errorOutcome(code)
          }
          fixtures.push({
            name,
            row: { value: value === null ? { kind: 'Null' } : { kind: 'Value', value } },
            expected,
          })
        }
      }
      expect(
        fixtures.filter((fixture) => fixture.name === 'raising').map((f) => f.expected),
      ).toEqual(Array(3).fill(errorOutcome('22012')))
      const group = prepareCheckRustGroup(checks)
      for (const [index, check] of group.checks.entries())
        expect(check.kind, checks[index]!.identity.constraint).toBe('supported')
      await runCheckParity(
        directory,
        'pgsid_check_planning_domain',
        group,
        checks.map((check) => check.identity.constraint),
        fixtures,
      )
    } finally {
      await pg.close()
      await rm(directory, { recursive: true, force: true })
    }
  }, 600_000)
})
