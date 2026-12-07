import { expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { lowerTableCheck } from '../../src/sql-semantics/catalog-checks.js'
import { checkDatabaseHints } from '../../src/codegen/shared/check-diagnostics.js'
import { prepareCheckRustGroup } from '../../src/codegen/shared/check-rust-source.js'
import { runCheckParity, type Outcome, type Row } from '../../tools/check-rust/parity.js'

// A CHECK over two integer columns that calls a SQL function of the deployment's the planner
// keeps as a call: STRICT with a body that is not strict in every node, or one inline_function
// never expands.
type Case = {
  readonly functions: string
  readonly check: string
  // Whether a custom plan of the function's query can compute a row otherwise than the generic
  // plan, so the call is the plan cache's choice.
  readonly diverges: boolean
}

// The SQLSTATE an INSERT fails with, a domain's check told apart from the table's.
const outcome = async (pg: PGlite, insert: string, row: readonly (number | null)[]) =>
  pg.query(insert, [...row]).then(
    () => 'accepted',
    (error: { code: string; message: string }) =>
      error.code === '23514' && error.message.includes('for domain') ? 'domain' : error.code,
  )

// The server's answer for each row under a custom plan and under the generic plan of every SQL
// function's query, which plan_cache_mode forces at each call.
async function observed(
  pg: PGlite,
  name: string,
  rows: readonly (readonly (number | null)[])[],
): Promise<{ custom: string[]; generic: string[] }> {
  const run = async (mode: string) => {
    await pg.exec(`SET plan_cache_mode = ${mode}`)
    const answers: string[] = []
    for (const row of rows) {
      const plain = await outcome(pg, `INSERT INTO ${name} VALUES($1,$2)`, row)
      // A CHECK that passes is true or NULL, which the witness table's CHECK tells apart.
      answers.push(
        plain !== 'accepted'
          ? plain
          : (await outcome(pg, `INSERT INTO null_${name} VALUES($1,$2)`, row)) === 'accepted'
            ? 'null'
            : 'true',
      )
    }
    await pg.exec('RESET plan_cache_mode')
    return answers
  }
  return { custom: await run('force_custom_plan'), generic: await run('force_generic_plan') }
}

const rows: readonly (readonly (number | null)[])[] = [
  [5, 0],
  [20, 0],
  [20, 4],
  [-1, 0],
  [-1, 4],
  [null, 4],
]

const cases: Readonly<Record<string, Case>> = {
  // The generic plan computes the domain check only where x > 0, and 100 / y only where it does
  // not; a custom plan folds the condition, so it never computes the branch the run skips.
  checked_branch: {
    functions: `CREATE FUNCTION checked_branch(x int4, y int4) RETURNS int4 LANGUAGE sql IMMUTABLE STRICT
        RETURN CASE WHEN x > 0 THEN (x::above_ten)::int4 ELSE 100 / y END;`,
    check: 'checked_branch(a, b) > 0',
    diverges: false,
  },
  // A part computed as the query runs that cannot fail, before a part a custom plan computes while
  // planning.
  unfailing_before: {
    functions: `CREATE FUNCTION unfailing_before(x int4, y int4) RETURNS int4 LANGUAGE sql IMMUTABLE STRICT
        RETURN CASE WHEN true THEN (x::above_ten)::int4 + (y = 0)::int4 END;`,
    check: 'unfailing_before(a, b) > 0',
    diverges: false,
  },
  // The domain check runs before 100 / y in the generic plan's run; a custom plan computes the
  // division while planning, before the check.
  checked_first: {
    functions: `CREATE FUNCTION checked_first(x int4, y int4) RETURNS int4 LANGUAGE sql IMMUTABLE STRICT
        RETURN CASE WHEN true THEN (x::above_ten)::int4 + 100 / y END;`,
    check: 'checked_first(a, b) > 0',
    diverges: true,
  },
  // A check that decides whether the generic plan's run reaches 100 / y, which a custom plan
  // computes while planning all the same.
  checked_guard: {
    functions: `CREATE FUNCTION checked_guard(x int4, y int4) RETURNS int4 LANGUAGE sql IMMUTABLE STRICT
        RETURN CASE WHEN (x::above_ten)::int4 > 15 THEN 0 ELSE 100 / y END;`,
    check: 'checked_guard(a, b) >= 0',
    diverges: true,
  },
  // The generic plan fails while it is planned, a custom plan only where x > 0 does not hold.
  generic_fails: {
    functions: `CREATE FUNCTION generic_fails(x int4, y int4) RETURNS int4 LANGUAGE sql
        IMMUTABLE STRICT RETURN CASE WHEN x > 0 THEN x ELSE 1 / 0 END;`,
    check: 'generic_fails(a, b) > 0',
    diverges: true,
  },
  // Both plans fail while they are planned, at the same division.
  both_fail: {
    functions: `CREATE FUNCTION both_fail(x int4, y int4) RETURNS int4 LANGUAGE sql
        IMMUTABLE STRICT RETURN CASE WHEN true THEN x + 1 / 0 END;`,
    check: 'both_fail(a, b) > 0',
    diverges: false,
  },
}

it('decides a kept SQL function call wherever its custom and generic plans compute alike', async () => {
  const pg = await PGlite.create(),
    root = await mkdtemp(join(tmpdir(), 'pgsid-sql-function-plans-'))
  try {
    const plans: Parameters<typeof prepareCheckRustGroup>[0][number][] = [],
      names: string[] = [],
      fixtures: { name: string; row: Row; expected: Outcome }[] = []
    await pg.exec('CREATE DOMAIN above_ten AS int4 CHECK (VALUE > 10)')
    for (const [name, item] of Object.entries(cases)) {
      await pg.exec(item.functions)
      await pg.exec(`CREATE TABLE ${name}(a int4, b int4, CHECK(${item.check}))`)
      await pg.exec(`CREATE TABLE null_${name}(a int4, b int4, CHECK((${item.check}) IS NULL))`)
      const server = await observed(pg, name, rows)
      // The server tells the plans apart on some row exactly where the call diverges.
      expect(
        server.custom.some((answer, at) => answer !== server.generic[at]),
        `${name}: ${JSON.stringify(server)}`,
      ).toBe(item.diverges)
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
          origin === 'source' ? `CHECK(${item.check})` : undefined,
          {},
          catalog.functions,
        )!
        const hints = checkDatabaseHints(lowered.expression)
        expect(hints.includes("session's plan cache"), `${name} ${origin}: ${hints}`).toBe(
          item.diverges,
        )
        if (item.diverges) continue
        names.push(`${name}_${origin}`)
        plans.push({
          identity: { schema: 'public', kind: 'table', owner: name, constraint: origin },
          expression: lowered.expression,
        })
        server.generic.forEach((answer, at) => {
          const [a, b] = rows[at]!
          const value = (item: number | null): Row[string] =>
            item === null ? { kind: 'Null' } : { kind: 'Value', value: item }
          fixtures.push({
            name: `${name}_${origin}`,
            row: { a: value(a!), b: value(b!) },
            expected:
              answer === 'true'
                ? { kind: 'True' }
                : answer === 'null'
                  ? { kind: 'Null' }
                  : answer === '23514'
                    ? { kind: 'False' }
                    : {
                        kind: 'Error',
                        value: { state: parseInt(answer === 'domain' ? '23514' : answer, 36) },
                      },
          })
        })
      }
    }
    const group = prepareCheckRustGroup(plans)
    for (const [index, check] of group.checks.entries())
      expect(check.kind, names[index]).toBe('supported')
    await runCheckParity(root, 'sql_function_plans', group, names, fixtures)
  } finally {
    await pg.close()
    await rm(root, { recursive: true, force: true })
  }
}, 480_000)

// A row constructor's NULL test the generic plan expands into tests of the fields, where a
// custom plan builds the constant row and keeps the test for the run: the test decides whether
// the generic plan's run reaches 100 / y, which a custom plan computes while planning.
it('leaves to the plan cache a call whose custom plan keeps a row test the generic plan expands', async () => {
  const pg = await PGlite.create()
  try {
    await pg.exec(`
      CREATE FUNCTION row_guard(x int4, y int4) RETURNS int4 LANGUAGE sql IMMUTABLE STRICT
        RETURN CASE WHEN ROW(NULLIF(x, 0), NULLIF(x, 0)) IS NULL THEN 0 ELSE 100 / y END;
      CREATE TABLE row_guard(a int4, b int4, CHECK(row_guard(a, b) >= 0));
      CREATE TABLE null_row_guard(a int4, b int4, CHECK(row_guard(a, b) IS NULL));`)
    const server = await observed(pg, 'row_guard', [
      [0, 0],
      [1, 4],
    ])
    expect(server).toEqual({ custom: ['22012', 'true'], generic: ['true', 'true'] })
    const catalog = await snapshotCatalog(pg),
      table = catalog.tables.find((t) => t.name === 'row_guard')!
    const lowered = lowerTableCheck(
      table,
      table.constraints[0]!,
      catalog.enums,
      catalog.domains,
      'stored',
      catalog.rangeTypes,
      catalog.compositeTypeGraph,
      undefined,
      {},
      catalog.functions,
    )!
    expect(checkDatabaseHints(lowered.expression)).toContain("session's plan cache")
  } finally {
    await pg.close()
  }
}, 120_000)

// fmgr_security_definer runs a function with SET clauses under their settings and a SECURITY
// DEFINER one as its owner: a body kept as text is parsed under the search path its SET clause
// gives, and the owner differs only for what reads the current user.
it('runs a SQL function under its search path and as its owner', async () => {
  const pg = await PGlite.create(),
    root = await mkdtemp(join(tmpdir(), 'pgsid-sql-function-settings-'))
  try {
    await pg.exec(`
      CREATE SCHEMA tools;
      GRANT USAGE ON SCHEMA tools TO PUBLIC;
      CREATE FUNCTION tools.add_one(x int4) RETURNS int4 LANGUAGE sql IMMUTABLE RETURN x + 1;
      CREATE FUNCTION path_set(x int4) RETURNS int4 LANGUAGE sql IMMUTABLE
        SET search_path = tools AS 'SELECT add_one(x) * 2';
      CREATE FUNCTION path_empty(x int4) RETURNS int4 LANGUAGE sql IMMUTABLE STRICT
        SET search_path = '' AS 'SELECT CASE WHEN x > 0 THEN 100 / x ELSE 0 END';
      CREATE FUNCTION definer(x int4) RETURNS int4 LANGUAGE sql IMMUTABLE SECURITY DEFINER
        RETURN 100 / x;
      SET check_function_bodies = false;
      CREATE FUNCTION path_unset(x int4) RETURNS int4 LANGUAGE sql IMMUTABLE
        AS 'SELECT add_one(x)';
      RESET check_function_bodies;
      CREATE FUNCTION path_later(x int4) RETURNS int4 LANGUAGE sql IMMUTABLE
        SET search_path = tools, pg_catalog AS 'SELECT add_one(x)';
      CREATE FUNCTION memory_set(x int4) RETURNS int4 LANGUAGE sql IMMUTABLE
        SET work_mem = '64MB' RETURN x + 1;`)
    const checks: Readonly<Record<string, string>> = {
      path_set: 'path_set(a) > 0',
      path_empty: 'path_empty(a) > 0',
      definer: 'definer(a) > 0',
      path_unset: 'path_unset(a) > 0',
      path_later: 'path_later(a) > 0',
      memory_set: 'memory_set(a) > 0',
    }
    const values = [5, -1, 0, 2147483647, null]
    const plans: Parameters<typeof prepareCheckRustGroup>[0][number][] = [],
      names: string[] = [],
      fixtures: { name: string; row: Row; expected: Outcome }[] = []
    for (const [name, check] of Object.entries(checks)) {
      await pg.exec(`CREATE TABLE ${name}(a int4, CHECK(${check}))`)
      await pg.exec(`CREATE TABLE null_${name}(a int4, CHECK((${check}) IS NULL))`)
      const catalog = await snapshotCatalog(pg),
        table = catalog.tables.find((t) => t.name === name)!
      for (const origin of ['source', 'stored'] as const) {
        const expression = lowerTableCheck(
          table,
          table.constraints[0]!,
          catalog.enums,
          catalog.domains,
          origin,
          catalog.rangeTypes,
          catalog.compositeTypeGraph,
          origin === 'source' ? `CHECK(${check})` : undefined,
          {},
          catalog.functions,
        )!.expression
        // Parsed under the session's search path, which does not reach the function's schema.
        if (name === 'path_unset') {
          expect(checkDatabaseHints(expression)).toContain("session's search path")
          continue
        }
        // A search path that puts a schema before pg_catalog, and a setting other than the search
        // path, are refused.
        if (name === 'path_later' || name === 'memory_set') {
          expect(expression, `${name} ${origin}`).toEqual({ kind: 'uncertain' })
          continue
        }
        names.push(`${name}_${origin}`)
        plans.push({
          identity: { schema: 'public', kind: 'table', owner: name, constraint: origin },
          expression,
        })
        for (const value of values) {
          const plain = await outcome(pg, `INSERT INTO ${name} VALUES($1)`, [value])
          const answer =
            plain !== 'accepted'
              ? plain
              : (await outcome(pg, `INSERT INTO null_${name} VALUES($1)`, [value])) === 'accepted'
                ? 'null'
                : 'true'
          fixtures.push({
            name: `${name}_${origin}`,
            row: { a: value === null ? { kind: 'Null' } : { kind: 'Value', value } },
            expected:
              answer === 'true'
                ? { kind: 'True' }
                : answer === 'null'
                  ? { kind: 'Null' }
                  : answer === '23514'
                    ? { kind: 'False' }
                    : { kind: 'Error', value: { state: parseInt(answer, 36) } },
          })
        }
      }
    }
    const group = prepareCheckRustGroup(plans)
    for (const [index, check] of group.checks.entries())
      expect(check.kind, names[index]).toBe('supported')
    await runCheckParity(root, 'sql_function_settings', group, names, fixtures)
  } finally {
    await pg.close()
    await rm(root, { recursive: true, force: true })
  }
}, 480_000)
