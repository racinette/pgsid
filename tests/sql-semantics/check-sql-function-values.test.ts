import { expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { lowerTableCheck } from '../../src/sql-semantics/catalog-checks.js'
import { prepareCheckRustGroup } from '../../src/codegen/shared/check-rust-source.js'
import { runCheckParity, type Outcome, type Row } from '../../tools/check-rust/parity.js'

// A call of a SQL function of the deployment's over constants, which the server's planner runs
// while it plans the CHECK, is computed through the function's body.
it('computes SQL function calls the planner runs and matches PostgreSQL row by row', async () => {
  const pg = await PGlite.create(),
    root = await mkdtemp(join(tmpdir(), 'pgsid-sql-function-values-'))
  try {
    await pg.exec(`
      CREATE FUNCTION add_tax(price int8) RETURNS int8 LANGUAGE sql IMMUTABLE STRICT
        RETURN price + price / 10;
      CREATE FUNCTION fail_on(x int4) RETURNS int4 LANGUAGE sql IMMUTABLE RETURN x / 0;
      CREATE FUNCTION doubled(x int4) RETURNS int4 LANGUAGE sql STABLE RETURN x * 2;
      CREATE FUNCTION plan_choice(x int4) RETURNS int4 LANGUAGE sql IMMUTABLE
        RETURN CASE WHEN x > 0 THEN 1 ELSE 1 / 0 END;`)
    const checks: Readonly<Record<string, string>> = {
      priced: 'price < add_tax(100::int8)',
      strict_null: 'price < add_tax(NULL)',
      failing: 'amount IS NULL OR amount < fail_on(1)',
      inlined: 'amount < doubled(50)',
      // The custom plan of the body computes 1, the generic plan fails while it is planned.
      plan_dependent: 'amount < plan_choice(5)',
    }
    const plans: Parameters<typeof prepareCheckRustGroup>[0][number][] = [],
      names: string[] = []
    for (const [name, sql] of Object.entries(checks)) {
      await pg.exec(`CREATE TABLE ${name}(price int8, amount int4, CONSTRAINT valid CHECK(${sql}))`)
      await pg.exec(`CREATE TABLE null_${name}(price int8, amount int4, CHECK((${sql}) IS NULL))`)
      const catalog = await snapshotCatalog(pg),
        table = catalog.tables.find((t) => t.name === name)!
      for (const origin of ['source', 'stored'] as const) {
        const lowered = lowerTableCheck(
          table,
          table.constraints[0]!,
          catalog.enums,
          catalog.domains,
          origin,
          catalog.rangeTypes,
          catalog.compositeTypeGraph,
          origin === 'source' ? `CHECK(${sql})` : undefined,
          {},
          catalog.functions,
        )!
        if (name !== 'plan_dependent')
          expect(lowered.expression.kind, `${name} ${origin}`).not.toBe('uncertain')
        names.push(`${name}_${origin}`)
        plans.push({
          identity: { schema: 'public', kind: 'table', owner: name, constraint: origin },
          expression: lowered.expression,
        })
      }
    }
    const group = prepareCheckRustGroup(plans)
    for (const [index, check] of group.checks.entries())
      expect(check.kind, names[index]).toBe('supported')
    const fixtures: { name: string; row: Row; expected: Outcome }[] = [],
      outcomes = new Set<string>()
    const value = (item: number | null): Row[string] =>
      item === null ? { kind: 'Null' } : { kind: 'Value', value: item }
    for (const name of Object.keys(checks))
      for (const [price, amount] of [
        [50, 50],
        [109, 99],
        [110, 100],
        [200, 101],
        [null, null],
      ] as const) {
        let expected: Outcome
        if (name === 'plan_dependent') {
          // The body's plan is the plan cache's choice: custom plans compute 1 for the first
          // runs, then the generic plan fails while it is planned.
          for (let run = 0; run < 8; run++)
            await pg.query(`INSERT INTO null_${name} VALUES($1,$2)`, [price, amount]).then(
              () => outcomes.add('null'),
              (error: { code: string }) => outcomes.add(error.code),
            )
          expected = { kind: 'Unknown' }
        } else
          try {
            await pg.query(`INSERT INTO ${name} VALUES($1,$2)`, [price, amount])
            // A CHECK that passes is true or NULL, which the witness table's CHECK tells apart.
            try {
              await pg.query(`INSERT INTO null_${name} VALUES($1,$2)`, [price, amount])
              expected = { kind: 'Null' }
            } catch (error) {
              expect((error as { code: string }).code).toBe('23514')
              expected = { kind: 'True' }
            }
          } catch (error) {
            const code = (error as { code: string }).code
            expected =
              code === '23514'
                ? { kind: 'False' }
                : { kind: 'Error', value: { state: parseInt(code, 36) } }
          }
        for (const origin of ['source', 'stored'])
          fixtures.push({
            name: `${name}_${origin}`,
            row: {
              price: price === null ? { kind: 'Null' } : { kind: 'Value', value: BigInt(price) },
              amount: value(amount),
            },
            expected,
          })
      }
    // The same row passes the planned CHECK under one plan and fails planning under the other.
    expect(outcomes.has('22012')).toBe(true)
    expect(outcomes.size).toBeGreaterThan(1)
    await runCheckParity(root, 'sql_function_values', group, names, fixtures)
  } finally {
    await pg.close()
    await rm(root, { recursive: true, force: true })
  }
}, 480_000)

// A body kept as text is parsed while the call is planned, and its literals are read then, for
// every row: a literal that fails fails each INSERT, and one DateStyle reads leaves each row
// untold while DateStyle is not declared. A constant built over such a literal is no witness that
// the literal was read.
it('reads the literals of a text body while the call is planned', async () => {
  const pg = await PGlite.create(),
    root = await mkdtemp(join(tmpdir(), 'pgsid-sql-function-text-literals-'))
  try {
    await pg.exec(`SET check_function_bodies=false;
      CREATE FUNCTION invalid_day() RETURNS pg_catalog.date LANGUAGE sql IMMUTABLE
        AS 'SELECT ''2000-13-01''::pg_catalog.date';
      CREATE FUNCTION invalid_days(extra pg_catalog.date[]) RETURNS pg_catalog.date[]
        LANGUAGE sql IMMUTABLE
        AS 'SELECT pg_catalog.array_cat(ARRAY[''2000-13-01''::pg_catalog.date], extra)';
      CREATE FUNCTION ordered_days(extra pg_catalog.date[]) RETURNS pg_catalog.date[]
        LANGUAGE sql IMMUTABLE
        AS 'SELECT pg_catalog.array_cat(ARRAY[''13/01/2000''::pg_catalog.date], extra)';`)
    const checks: Readonly<Record<string, string>> = {
      invalid_day: 'invalid_day() IS NOT NULL',
      invalid_days: 'invalid_days(days) IS NOT NULL',
      ordered_days: 'ordered_days(days) IS NOT NULL',
    }
    const plans: Parameters<typeof prepareCheckRustGroup>[0][number][] = [],
      names: string[] = []
    for (const [name, sql] of Object.entries(checks)) {
      const expression = `CASE WHEN bypass THEN true ELSE ${sql} END`
      await pg.exec(`CREATE TABLE ${name}(bypass bool, days date[], CHECK(${expression}))`)
      const catalog = await snapshotCatalog(pg),
        table = catalog.tables.find((t) => t.name === name)!
      for (const origin of ['source', 'stored'] as const) {
        names.push(`${name}_${origin}`)
        plans.push({
          identity: { schema: 'public', kind: 'table', owner: name, constraint: origin },
          expression: lowerTableCheck(
            table,
            table.constraints[0]!,
            catalog.enums,
            catalog.domains,
            origin,
            catalog.rangeTypes,
            catalog.compositeTypeGraph,
            origin === 'source' ? `CHECK(${expression})` : undefined,
            {},
            catalog.functions,
          )!.expression,
        })
      }
    }
    const group = prepareCheckRustGroup(plans)
    for (const [index, check] of group.checks.entries())
      expect(check.kind, names[index]).toBe('supported')
    const observed = async (name: string, bypass: boolean): Promise<string> =>
      pg.query(`INSERT INTO ${name} VALUES($1,NULL)`, [bypass]).then(
        () => 'accepted',
        (error: { code: string }) => error.code,
      )
    // DateStyle decides whether the literal is read: day first reads it, month first fails.
    await pg.exec("SET DateStyle='ISO, DMY'")
    expect([await observed('ordered_days', true), await observed('ordered_days', false)]).toEqual([
      'accepted',
      'accepted',
    ])
    await pg.exec("SET DateStyle='ISO, MDY'")
    const fixtures: { name: string; row: Row; expected: Outcome }[] = []
    for (const name of Object.keys(checks))
      for (const bypass of [true, false]) {
        const code = await observed(name, bypass)
        expect(code, `${name} ${bypass}`).toBe('22008')
        for (const origin of ['source', 'stored'])
          fixtures.push({
            name: `${name}_${origin}`,
            row: { bypass: { kind: 'Value', value: bypass }, days: { kind: 'Null' } },
            expected:
              name === 'ordered_days'
                ? { kind: 'Unknown' }
                : { kind: 'Error', value: { state: parseInt(code, 36) } },
          })
      }
    await runCheckParity(root, 'sql_function_text_literals', group, names, fixtures)
  } finally {
    await pg.close()
    await rm(root, { recursive: true, force: true })
  }
}, 480_000)
