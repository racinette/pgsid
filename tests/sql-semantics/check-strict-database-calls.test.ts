import { expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { lowerTableCheck } from '../../src/sql-semantics/catalog-checks.js'
import { prepareCheckRustGroup } from '../../src/codegen/shared/check-rust-source.js'
import { runCheckParity, type Outcome, type Row } from '../../tools/check-rust/parity.js'

// A strict function is never called for a NULL argument: the executor returns NULL first, and
// evaluate_function folds a NULL constant argument to NULL while planning, whatever the function
// reads of the database. So a call the database decides is NULL wherever an argument is NULL,
// and the database's only where none is. Each form is computed as planned and as bound.
it('decides a strict call the database computes where an argument is NULL', async () => {
  const pg = await PGlite.create(),
    directory = await mkdtemp(join(tmpdir(), 'pgsid-strict-database-calls-'))
  try {
    await pg.exec('CREATE TABLE strict_privilege(source text, width int4)')
    // Each form, and whether the database computes the call where the source is not NULL: the
    // call may then fail, as for a table that does not exist, before anything after it.
    const forms: readonly (readonly [string, boolean])[] = [
      ["has_table_privilege(source, 'select') IS NULL", true],
      ["has_table_privilege(NULL, 'select') IS NULL", false],
      ['has_table_privilege(source, NULL) IS NULL', false],
      ["has_table_privilege(NULL::text, source, 'select') IS NULL", false],
      ["coalesce(has_table_privilege(source, 'select'), true)", true],
      ["has_table_privilege(source, 'select') OR width > 0", true],
      ["has_table_privilege(source, 'select') AND width > 0", true],
    ]
    const rows: readonly (readonly [string | null, number | null])[] = [
      [null, 1],
      [null, -1],
      ['strict_privilege', 1],
      ['strict_privilege', -1],
    ]
    const catalog = await snapshotCatalog(pg)
    const table = catalog.tables.find((item) => item.name === 'strict_privilege')!
    const lower = (name: string, sql: string, planned: boolean) =>
      lowerTableCheck(
        table,
        {
          name,
          type: 'check',
          definition: `CHECK (${sql})`,
          ...(planned ? {} : { enforced: false }),
        },
        catalog.enums,
        catalog.domains,
        'source',
        catalog.rangeTypes,
        catalog.compositeTypeGraph,
      )!.expression
    const cases: { name: string; expression: ReturnType<typeof lower> }[] = []
    const fixtures: { name: string; row: Row; expected: Outcome }[] = []
    for (const [index, [sql, computed]] of forms.entries()) {
      const answers: Outcome[] = []
      for (const [source, width] of rows) {
        const { rows: found } = await pg.query<{ outcome: boolean | null }>(
          `SELECT (${sql}) AS outcome FROM (VALUES ($1::text, $2::int4)) AS strict_privilege(source, width)`,
          [source, width],
        )
        const outcome = found[0]!.outcome
        answers.push(
          source !== null && computed
            ? { kind: 'Unknown' }
            : { kind: outcome === null ? 'Null' : outcome ? 'True' : 'False' },
        )
      }
      for (const planned of [true, false]) {
        const name = `strict_${index}_${planned ? 'planned' : 'bound'}`
        const expression = lower(name, sql, planned)
        expect([sql, planned, expression.kind]).not.toEqual([sql, planned, 'uncertain'])
        cases.push({ name, expression })
        rows.forEach(([source, width], at) =>
          fixtures.push({
            name,
            row: {
              source: source === null ? { kind: 'Null' } : { kind: 'Value', value: source },
              width: width === null ? { kind: 'Null' } : { kind: 'Value', value: width },
            },
            expected: answers[at]!,
          }),
        )
      }
    }
    const group = prepareCheckRustGroup(
      cases.map(({ name, expression }) => ({
        expression,
        identity: { schema: 'public', kind: 'table' as const, owner: table.name, constraint: name },
      })),
    )
    for (const [index, check] of group.checks.entries())
      expect(
        check.kind,
        cases[index]!.name + (check.kind === 'unsupported' ? ': ' + check.reason : ''),
      ).toBe('supported')
    await runCheckParity(
      directory,
      'strictdatabasecalls',
      group,
      cases.map(({ name }) => name),
      fixtures,
    )
  } finally {
    await pg.close()
    await rm(directory, { recursive: true, force: true })
  }
}, 300_000)

it('leaves unresolvable, polymorphic-unknown, and parse-failing calls undecided instead of folding NULL', async () => {
  const pg = await PGlite.create()
  try {
    await pg.exec('CREATE TABLE strict_bad(d date)')
    const catalog = await snapshotCatalog(pg)
    const table = catalog.tables.find((item) => item.name === 'strict_bad')!
    const bad: readonly (readonly [string, string])[] = [
      ['to_jsonb(NULL) IS NULL', '42804'],
      ["to_jsonb('ambiguous') IS NULL", '42804'],
      ['has_table_privilege(d, NULL) IS NULL', '42883'],
      ["pg_advisory_lock('not_an_int', NULL) IS NULL", '22P02'],
    ]
    for (const [sql, code] of bad) {
      await expect(
        pg.query(`SELECT (${sql}) FROM (SELECT DATE '2020-01-01' AS d) strict_bad`),
        sql,
      ).rejects.toMatchObject({ code })
      const plan = lowerTableCheck(
        table,
        { name: 'bad', type: 'check', definition: `CHECK (${sql})` },
        catalog.enums,
        catalog.domains,
        'source',
      )!
      expect(plan.expression, sql).toMatchObject({ kind: 'uncertain' })
      expect('preparation' in plan.expression ? plan.expression.preparation : undefined, sql).toBe(
        undefined,
      )
    }
  } finally {
    await pg.close()
  }
}, 120_000)
