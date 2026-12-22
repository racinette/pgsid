import { expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import type { CatalogSnapshot } from '../../src/catalog/types.js'
import { lowerTableCheck } from '../../src/sql-semantics/catalog-checks.js'
import { checkDatabaseHints } from '../../src/codegen/shared/check-diagnostics.js'
import type { CheckExecutionContext } from '../../src/codegen/shared/check-rust-evaluator.js'
import { prepareCheckRustGroup } from '../../src/codegen/shared/check-rust-source.js'
import { runCheckParity, type Outcome, type Row } from '../../tools/check-rust/parity.js'

// The settings the server's sessions start under, which the evaluator is declared to run under.
const context: CheckExecutionContext = {
  dateStyle: { format: 'ISO', order: 'MDY' },
  intervalStyle: 'postgres',
  timeZone: 'UTC',
  extraFloatDigits: 1,
  byteaOutput: 'hex',
  quoteAllIdentifiers: false,
  serverEncoding: 'UTF8',
}

// The SQLSTATE an INSERT fails with, a domain's check told apart from the table's.
const outcome = async (pg: PGlite, insert: string, row: readonly unknown[]) =>
  pg.query(insert, [...row]).then(
    () => 'accepted',
    (error: { code: string; message: string }) =>
      error.code === '23514' && error.message.includes('for domain') ? 'domain' : error.code,
  )

// The server's answer for a row: a passing CHECK true or NULL, told apart by the witness table.
async function answer(pg: PGlite, name: string, row: readonly unknown[]): Promise<string> {
  const values = row.map((_, at) => `$${at + 1}`).join(',')
  const plain = await outcome(pg, `INSERT INTO ${name} VALUES(${values})`, row)
  if (plain !== 'accepted') return plain
  return (await outcome(pg, `INSERT INTO null_${name} VALUES(${values})`, row)) === 'accepted'
    ? 'null'
    : 'true'
}

const expected = (answer: string): Outcome =>
  answer === 'true'
    ? { kind: 'True' }
    : answer === 'null'
      ? { kind: 'Null' }
      : answer === '23514'
        ? { kind: 'False' }
        : { kind: 'Error', value: { state: parseInt(answer === 'domain' ? '23514' : answer, 36) } }

const lower = (
  catalog: CatalogSnapshot,
  name: string,
  check: string,
  origin: 'source' | 'stored',
) => {
  const table = catalog.tables.find((t) => t.name === name)!
  return lowerTableCheck(
    table,
    table.constraints[0]!,
    catalog.enums,
    catalog.domains,
    origin,
    catalog.rangeTypes,
    catalog.compositeTypeGraph,
    origin === 'source' ? `CHECK(${check})` : undefined,
    context,
    catalog.functions,
  )!.expression
}

// A CHECK over a text column t, which it casts under the declared settings.
type Case = {
  readonly check: string
  readonly rows: readonly (string | null)[]
  // The server's answers, where the session's own settings would answer otherwise.
  readonly answers?: readonly string[]
}

// Functions whose SET clauses change what their bodies compute. A body kept as text is parsed
// under the function's settings, so its literals are read under them too; an argument is computed
// under the caller's settings, and a SET clause that names only the date style keeps the order
// in force.
const functions = `
  CREATE FUNCTION dmy_input(t text) RETURNS date LANGUAGE sql STABLE
    SET DateStyle = 'ISO, DMY' RETURN t::date;
  CREATE FUNCTION short_fixed(f float8) RETURNS text LANGUAGE sql IMMUTABLE
    SET extra_float_digits = 0 RETURN f::text;
  CREATE FUNCTION escaped_fixed(b bytea) RETURNS text LANGUAGE sql IMMUTABLE
    SET bytea_output = escape RETURN b::text;
  CREATE FUNCTION dmy_literal(d date) RETURNS bool LANGUAGE sql STABLE
    SET datestyle = 'dmy' SET search_path = pg_catalog
    AS 'SELECT d = ''01/02/2020''::pg_catalog.date';
  CREATE FUNCTION german_text(d date) RETURNS text LANGUAGE sql STABLE
    SET DateStyle = German RETURN d::text;
  CREATE FUNCTION sql_style(d date) RETURNS text LANGUAGE sql STABLE
    SET DateStyle = SQL RETURN d::text;
  CREATE FUNCTION standard_interval(i interval) RETURNS text LANGUAGE sql STABLE
    SET IntervalStyle = sql_standard RETURN i::text;
  CREATE FUNCTION tokyo_hour(t timestamptz) RETURNS numeric LANGUAGE sql STABLE
    SET TimeZone = 'Asia/Tokyo' RETURN extract(hour from t);
  CREATE FUNCTION short_float(f float8) RETURNS text LANGUAGE sql STABLE
    SET extra_float_digits = 0 RETURN f::text;
  CREATE FUNCTION escaped(b bytea) RETURNS text LANGUAGE sql STABLE
    SET bytea_output = 'escape' RETURN b::text;
  CREATE FUNCTION quoted(t text) RETURNS text LANGUAGE sql STABLE
    SET quote_all_identifiers = on RETURN quote_ident(t);
  CREATE FUNCTION echo_german(t text) RETURNS text LANGUAGE sql STABLE
    SET DateStyle = German RETURN t;
  CREATE FUNCTION echo_standard(t text) RETURNS text LANGUAGE sql STABLE
    SET IntervalStyle = sql_standard RETURN t;
  CREATE FUNCTION german_inner(d date) RETURNS text LANGUAGE sql STABLE
    SET DateStyle = German RETURN echo_standard(d::text);
  CREATE FUNCTION float_digits(f float8) RETURNS text LANGUAGE sql STABLE
    SET extra_float_digits = '0.4' RETURN f::text;
  CREATE FUNCTION hex_digits(f float8) RETURNS text LANGUAGE sql STABLE
    SET extra_float_digits = ' -0x0.8 ' RETURN f::text;
  CREATE FUNCTION rounded_digits(f float8) RETURNS text LANGUAGE sql STABLE
    SET extra_float_digits = '-0.5e1' RETURN f::text;
  CREATE FUNCTION unicode_send(t text) RETURNS bytea LANGUAGE sql STABLE
    SET client_encoding = 'Unicode' RETURN textsend(t);`

const cases: Readonly<Record<string, Case>> = {
  dmy_input: {
    check: "dmy_input(t) = '2020-02-01'",
    rows: ['01/02/2020', '02/01/2020', '12/31/2020', null],
    answers: ['true', '23514', '22008', 'null'],
  },
  // Planning runs an immutable function over constant arguments, under its settings.
  short_fixed: {
    check: 't = short_fixed(0.3333333333333333::float8)',
    rows: ['0.333333333333333', '0.3333333333333333', null],
    answers: ['true', '23514', 'null'],
  },
  escaped_fixed: {
    check: "t = escaped_fixed('\\x41'::bytea)",
    rows: ['A', '\\x41', null],
    answers: ['true', '23514', 'null'],
  },
  dmy_literal: {
    check: 'dmy_literal(t::date)',
    rows: ['2020-02-01', '2020-01-02', null],
    answers: ['true', '23514', 'null'],
  },
  german_text: {
    check: "german_text(t::date) = '01.02.2020'",
    rows: ['2020-02-01', '2020-01-02', null],
  },
  sql_style: {
    check: "sql_style(t::date) = '02/01/2020'",
    rows: ['2020-02-01', '2020-01-02', null],
  },
  standard_interval: {
    check: "standard_interval(t::interval) = '1 2:00:00'",
    rows: ['1 day 2 hours', '-1 day', null],
  },
  tokyo_hour: {
    check: 'tokyo_hour(t::timestamptz) = 21',
    rows: ['2020-06-01 12:00:00+00', '2020-06-01 21:00:00+00', null],
    answers: ['true', '23514', 'null'],
  },
  short_float: {
    check: "short_float(t::float8) = '0.333333333333333'",
    rows: ['0.3333333333333333', '0.1', null],
    answers: ['true', '23514', 'null'],
  },
  escaped: {
    check: "escaped(t::bytea) = 'A'",
    rows: ['\\x41', '\\x42', null],
  },
  quoted: {
    check: `quoted(t) = '"abc"'`,
    rows: ['abc', 'Abc', null],
  },
  echo_german: {
    check: "echo_german(t::date::text) = '2020-02-01'",
    rows: ['2020-02-01', '2020-01-02', null],
  },
  german_inner: {
    check: "german_inner(t::date) = '01.02.2020'",
    rows: ['2020-02-01', '2020-01-02', null],
  },
  // parse_int reads a value strtol stops at a point or an exponent in with strtod, rounding it
  // half to even: 0.4 is 0, -0x0.8 is -0.5 and so 0, -0.5e1 is -5.
  float_digits: {
    check: "float_digits(t::float8) = '0.333333333333333'",
    rows: ['0.3333333333333333', '0.1', null],
    answers: ['true', '23514', 'null'],
  },
  hex_digits: {
    check: "hex_digits(t::float8) = '0.333333333333333'",
    rows: ['0.3333333333333333', '0.1', null],
    answers: ['true', '23514', 'null'],
  },
  rounded_digits: {
    check: "rounded_digits(t::float8) = '0.3333333333'",
    rows: ['0.3333333333333333', '0.1', null],
    answers: ['true', '23514', 'null'],
  },
  // A client encoding pg_char_to_encoding reads as UTF8, the server's.
  unicode_send: {
    check: "unicode_send(t) = '\\x41'::bytea",
    rows: ['A', 'B', null],
  },
}

// fmgr_security_definer applies a function's SET clause entries around each call, parsing each
// value as SET does over the setting in force, and restores the caller's settings after it.
it('computes a SQL function body under the settings its SET clauses give', async () => {
  const pg = await PGlite.create(),
    root = await mkdtemp(join(tmpdir(), 'pgsid-sql-function-set-settings-'))
  try {
    const session = await pg.query<Record<string, string>>(
      "SELECT current_setting('DateStyle') AS date_style, current_setting('IntervalStyle') AS interval_style, current_setting('TimeZone') AS zone, current_setting('extra_float_digits') AS digits, current_setting('bytea_output') AS bytea",
    )
    expect(session.rows[0]).toEqual({
      date_style: 'ISO, MDY',
      interval_style: 'postgres',
      zone: 'UTC',
      digits: '1',
      bytea: 'hex',
    })
    await pg.exec(functions)
    for (const [name, item] of Object.entries(cases)) {
      await pg.exec(`CREATE TABLE ${name}(t text, CHECK(${item.check}))`)
      await pg.exec(`CREATE TABLE null_${name}(t text, CHECK((${item.check}) IS NULL))`)
    }
    const catalog = await snapshotCatalog(pg)
    const plans: Parameters<typeof prepareCheckRustGroup>[0][number][] = [],
      names: string[] = [],
      fixtures: { name: string; row: Row; expected: Outcome }[] = []
    for (const [name, item] of Object.entries(cases)) {
      const answers = await Promise.all(item.rows.map((value) => answer(pg, name, [value])))
      if (item.answers) expect(answers, name).toEqual(item.answers)
      // Each case passes for its first row and fails for its second.
      expect(answers.slice(0, 2), name).toEqual(['true', '23514'])
      for (const origin of ['source', 'stored'] as const) {
        const expression = lower(catalog, name, item.check, origin)
        names.push(`${name}_${origin}`)
        plans.push({
          identity: { schema: 'public', kind: 'table', owner: name, constraint: origin },
          expression,
        })
        item.rows.forEach((value, at) =>
          fixtures.push({
            name: `${name}_${origin}`,
            row: { t: value === null ? { kind: 'Null' } : { kind: 'Value', value } },
            expected: expected(answers[at]!),
          }),
        )
      }
    }
    const group = prepareCheckRustGroup(plans, context)
    for (const [index, check] of group.checks.entries())
      expect(check.kind, names[index]).toBe('supported')
    await runCheckParity(root, 'sql_function_set_settings', group, names, fixtures)
  } finally {
    await pg.close()
    await rm(root, { recursive: true, force: true })
  }
}, 480_000)

// Where the session's DateStyle is not declared, a SET clause naming only the style leaves the
// order to the session, and one naming both decides it; a setting the evaluator does not model is
// refused, and a client encoding whose conversion turns on the server's encoding leaves to the
// session the texts the encodings write apart.
it('leaves to the session what a SET clause takes from the settings in force', async () => {
  const pg = await PGlite.create(),
    root = await mkdtemp(join(tmpdir(), 'pgsid-sql-function-set-session-'))
  try {
    await pg.exec(`
      CREATE FUNCTION sql_style(d date) RETURNS text LANGUAGE sql STABLE
        SET DateStyle = SQL RETURN d::text;
      CREATE FUNCTION sql_dmy(d date) RETURNS text LANGUAGE sql STABLE
        SET DateStyle = 'SQL, DMY' RETURN d::text;
      CREATE FUNCTION no_seqscan(d date) RETURNS text LANGUAGE sql STABLE
        SET enable_seqscan = off RETURN d::text;
      CREATE TABLE sql_style(t text, CHECK(sql_style(t::date) = '02/01/2020'));
      CREATE TABLE null_sql_style(t text, CHECK(sql_style(t::date) IS NULL));
      CREATE TABLE sql_dmy(t text, CHECK(sql_dmy(t::date) = '01/02/2020'));
      CREATE TABLE null_sql_dmy(t text, CHECK(sql_dmy(t::date) IS NULL));
      CREATE TABLE no_seqscan(t text, CHECK(no_seqscan(t::date) <> ''));
      CREATE FUNCTION australian(t timestamptz) RETURNS text LANGUAGE sql STABLE
        SET timezone_abbreviations = 'Australia' RETURN t::text;
      CREATE TABLE australian(t text, CHECK(australian(t::timestamptz) <> ''));
      CREATE FUNCTION latin_send(t text) RETURNS bytea LANGUAGE sql STABLE
        SET client_encoding = 'LATIN1' RETURN textsend(t);
      CREATE TABLE latin_send(t text, CHECK(latin_send(t) <> ''));
      CREATE FUNCTION unicode_send(t text) RETURNS bytea LANGUAGE sql STABLE
        SET client_encoding = 'UTF8' RETURN textsend(t);
      CREATE TABLE unicode_send(t text, CHECK(unicode_send(t) <> ''));`)
    const catalog = await snapshotCatalog(pg)
    const undeclared = (name: string) => {
      const table = catalog.tables.find((t) => t.name === name)!
      return lowerTableCheck(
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
      )!.expression
    }
    expect(undeclared('no_seqscan')).toEqual({ kind: 'uncertain' })
    // An abbreviation file the evaluator does not hold, and a client encoding other than UTF8.
    expect(undeclared('australian')).toEqual({ kind: 'uncertain' })
    expect(undeclared('latin_send')).toEqual({ kind: 'uncertain' })
    // In ISO form, which every date order reads alike.
    const rows = ['2020-02-01', '2020-01-02', null]
    const names = ['sql_style', 'sql_dmy', 'unicode_send'],
      fixtures: { name: string; row: Row; expected: Outcome }[] = [
        // UTF8 as the client encoding needs no conversion only where the server's is UTF8 too,
        // which is not declared here; an ASCII text is the same bytes in both.
        {
          name: 'unicode_send',
          row: { t: { kind: 'Value', value: 'a' } },
          expected: { kind: 'True' },
        },
        {
          name: 'unicode_send',
          row: { t: { kind: 'Value', value: '\u00e9' } },
          expected: { kind: 'Unknown' },
        },
        { name: 'unicode_send', row: { t: { kind: 'Null' } }, expected: { kind: 'Null' } },
      ]
    for (const name of ['sql_style', 'sql_dmy']) {
      const answers = await Promise.all(rows.map((value) => answer(pg, name, [value])))
      expect(answers, name).toEqual(['true', '23514', 'null'])
      rows.forEach((value, at) =>
        fixtures.push({
          name,
          row: { t: value === null ? { kind: 'Null' } : { kind: 'Value', value } },
          // The order sql_style's dates are written in is the session's.
          expected:
            name === 'sql_style' && value !== null ? { kind: 'Unknown' } : expected(answers[at]!),
        }),
      )
    }
    const group = prepareCheckRustGroup(
      names.map((name) => ({
        identity: { schema: 'public', kind: 'table', owner: name, constraint: name },
        expression: undeclared(name),
      })),
    )
    for (const [index, check] of group.checks.entries())
      expect(check.kind, names[index]).toBe('supported')
    await runCheckParity(root, 'sql_function_set_session', group, names, fixtures)
  } finally {
    await pg.close()
    await rm(root, { recursive: true, force: true })
  }
}, 480_000)

// plan_cache_mode, set by the function, chooses the plan of each call whatever the session's: the
// generic plan computes the domain check before 100 / y, a custom plan the division while it
// plans.
it('takes the plan a SQL function forces with SET plan_cache_mode', async () => {
  const pg = await PGlite.create(),
    root = await mkdtemp(join(tmpdir(), 'pgsid-sql-function-plan-mode-'))
  try {
    await pg.exec(`
      CREATE DOMAIN above_ten AS int4 CHECK (VALUE > 10);
      CREATE FUNCTION generic_first(x int4, y int4) RETURNS int4 LANGUAGE sql IMMUTABLE STRICT
        SET plan_cache_mode = force_generic_plan
        RETURN CASE WHEN true THEN (x::above_ten)::int4 + 100 / y END;
      CREATE FUNCTION custom_first(x int4, y int4) RETURNS int4 LANGUAGE sql IMMUTABLE STRICT
        SET plan_cache_mode = force_custom_plan
        RETURN CASE WHEN true THEN (x::above_ten)::int4 + 100 / y END;
      CREATE TABLE generic_first(a int4, b int4, CHECK(generic_first(a, b) > 0));
      CREATE TABLE null_generic_first(a int4, b int4, CHECK(generic_first(a, b) IS NULL));
      CREATE TABLE custom_first(a int4, b int4, CHECK(custom_first(a, b) > 0));
      CREATE TABLE null_custom_first(a int4, b int4, CHECK(custom_first(a, b) IS NULL));`)
    const rows: readonly (readonly (number | null)[])[] = [
      [5, 0],
      [20, 0],
      [20, 4],
      [null, 4],
    ]
    // The session's own plan cache mode does not change the answer.
    const runs: string[][] = []
    for (const mode of ['force_custom_plan', 'force_generic_plan']) {
      await pg.exec(`SET plan_cache_mode = ${mode}`)
      runs.push(await Promise.all(rows.map((row) => answer(pg, 'generic_first', row))))
      await pg.exec('RESET plan_cache_mode')
    }
    expect(runs).toEqual([
      ['domain', '22012', 'true', 'null'],
      ['domain', '22012', 'true', 'null'],
    ])
    const custom = await Promise.all(rows.map((row) => answer(pg, 'custom_first', row)))
    expect(custom).toEqual(['22012', '22012', 'true', 'null'])
    const catalog = await snapshotCatalog(pg)
    const plans: Parameters<typeof prepareCheckRustGroup>[0][number][] = [],
      names: string[] = [],
      fixtures: { name: string; row: Row; expected: Outcome }[] = []
    for (const origin of ['source', 'stored'] as const) {
      const expression = lower(catalog, 'generic_first', 'generic_first(a, b) > 0', origin)
      expect(checkDatabaseHints(expression, context)).not.toContain("session's plan cache")
      names.push(`generic_first_${origin}`)
      plans.push({
        identity: { schema: 'public', kind: 'table', owner: 'generic_first', constraint: origin },
        expression,
      })
      rows.forEach(([a, b], at) => {
        const value = (item: number | null): Row[string] =>
          item === null ? { kind: 'Null' } : { kind: 'Value', value: item }
        fixtures.push({
          name: `generic_first_${origin}`,
          row: { a: value(a!), b: value(b!) },
          expected: expected(runs[0]![at]!),
        })
      })
      // Each call's custom plan computes 100 / y while it is planned, before the run checks the
      // domain.
      names.push(`custom_first_${origin}`)
      plans.push({
        identity: { schema: 'public', kind: 'table', owner: 'custom_first', constraint: origin },
        expression: lower(catalog, 'custom_first', 'custom_first(a, b) > 0', origin),
      })
      rows.forEach(([a, b], at) => {
        const value = (item: number | null): Row[string] =>
          item === null ? { kind: 'Null' } : { kind: 'Value', value: item }
        fixtures.push({
          name: `custom_first_${origin}`,
          row: { a: value(a!), b: value(b!) },
          expected: expected(custom[at]!),
        })
      })
    }
    const group = prepareCheckRustGroup(plans, context)
    for (const [index, check] of group.checks.entries())
      expect(check.kind, names[index]).toBe('supported')
    await runCheckParity(root, 'sql_function_plan_mode', group, names, fixtures)
  } finally {
    await pg.close()
    await rm(root, { recursive: true, force: true })
  }
}, 480_000)

// Forced to custom plans, each call folds the body over its arguments while it is planned, then
// runs what is left: a WHEN whose test folds false drops its result unfolded, COALESCE folds an
// argument after one the run computes, and a strict call folds a constant argument before the run
// checks the domain of another. AND or OR folding a deciding argument after one the run computes
// drops that one with the node; a strict call over a NULL the plan folds is NULL without the
// arguments the run computes, a call it is an argument of too; a WHEN of a simple CASE whose test
// value the run computes is dropped without its result where it compares with a NULL. A simple
// CASE whose test value the plan folds while a result is the run's folds each WHEN comparing it
// with a constant, going on to that WHEN's result where it holds, and drops a WHEN the run
// compares where the test value is NULL.
it('computes what each forced custom plan folds before its run', async () => {
  const pg = await PGlite.create(),
    root = await mkdtemp(join(tmpdir(), 'pgsid-sql-function-custom-plans-'))
  try {
    const bodies: Readonly<Record<string, string>> = {
      custom_case: 'CASE WHEN x > 100 THEN 1 ELSE (x::above_ten)::int4 + 100 / y END',
      custom_coalesce: 'coalesce((x::above_ten)::int4, 100 / y)',
      custom_nested:
        'CASE WHEN y = 0 THEN 7 ELSE coalesce((x::above_ten)::int4 - 100, 100 / y) END',
      custom_late: '((x::above_ten)::int4 > 0 AND 100 / y > 0)::int4 + 1',
      custom_late_or: '((x::above_ten)::int4 > 0 OR 100 / y > 0)::int4 + 1',
      custom_strict_null: 'int4pl((x::above_ten)::int4, y)',
      custom_strict_nested: 'int4pl((x::above_ten)::int4, int4mi((x::above_ten)::int4, y))',
      custom_simple_case: 'CASE (x::above_ten)::int4 WHEN y THEN 100 / coalesce(y, 0) ELSE 7 END',
      custom_searched_null:
        'CASE WHEN (x::above_ten)::int4 = y THEN 100 / coalesce(y, 0) ELSE 7 END',
      custom_plan_case:
        'CASE x + 0 WHEN 5 THEN (x::above_ten)::int4 + 100 / y WHEN 20 THEN 100 / y ELSE (y::above_ten)::int4 END',
      custom_plan_case_kept:
        'CASE x + 0 WHEN (y::above_ten)::int4 THEN 1 WHEN 20 THEN 100 / y ELSE 7 END',
    }
    // A function that is not strict runs its body for a NULL argument.
    const nullable = new Set([
      'custom_strict_null',
      'custom_strict_nested',
      'custom_simple_case',
      'custom_searched_null',
      'custom_plan_case',
      'custom_plan_case_kept',
    ])
    await pg.exec('CREATE DOMAIN above_ten AS int4 CHECK (VALUE > 10)')
    for (const [name, body] of Object.entries(bodies))
      await pg.exec(`
        CREATE FUNCTION ${name}(x int4, y int4) RETURNS int4 LANGUAGE sql IMMUTABLE
          ${nullable.has(name) ? '' : 'STRICT'}
          SET plan_cache_mode = force_custom_plan RETURN ${body};
        CREATE TABLE ${name}(a int4, b int4, CHECK(${name}(a, b) > 0));
        CREATE TABLE null_${name}(a int4, b int4, CHECK(${name}(a, b) IS NULL));`)
    const rows: readonly (readonly (number | null)[])[] = [
      [5, 0],
      [20, 0],
      [20, 4],
      [200, 0],
      [5, 4],
      [null, 4],
      [5, -4],
      [5, null],
      [20, null],
      [20, 20],
    ]
    const known: Readonly<Record<string, readonly string[]>> = {
      custom_case: [
        '22012',
        '22012',
        'true',
        'true',
        'domain',
        'null',
        'domain',
        'null',
        'null',
        'true',
      ],
      custom_coalesce: [
        '22012',
        '22012',
        'true',
        '22012',
        'domain',
        'null',
        'domain',
        'null',
        'null',
        'true',
      ],
      custom_nested: [
        'true',
        'true',
        '23514',
        'true',
        'domain',
        'null',
        'domain',
        'null',
        'null',
        '23514',
      ],
      custom_late: [
        '22012',
        '22012',
        'true',
        '22012',
        'domain',
        'null',
        'true',
        'null',
        'null',
        'true',
      ],
      custom_late_or: [
        '22012',
        '22012',
        'true',
        '22012',
        'true',
        'null',
        'domain',
        'null',
        'null',
        'true',
      ],
      custom_strict_null: [
        'domain',
        'true',
        'true',
        'true',
        'domain',
        'null',
        'domain',
        'null',
        'null',
        'true',
      ],
      custom_strict_nested: [
        'domain',
        'true',
        'true',
        'true',
        'domain',
        'null',
        'domain',
        'null',
        'null',
        'true',
      ],
      custom_searched_null: [
        '22012',
        '22012',
        'true',
        '22012',
        'domain',
        'true',
        'domain',
        'true',
        'true',
        'true',
      ],
      custom_simple_case: [
        '22012',
        '22012',
        'true',
        '22012',
        'domain',
        'true',
        'domain',
        'true',
        'true',
        'true',
      ],
      custom_plan_case: [
        '22012',
        '22012',
        'true',
        'domain',
        'domain',
        'domain',
        'domain',
        'null',
        'null',
        'true',
      ],
      custom_plan_case_kept: [
        'domain',
        '22012',
        'domain',
        'domain',
        'domain',
        'true',
        'domain',
        'true',
        'null',
        'true',
      ],
    }
    const catalog = await snapshotCatalog(pg)
    const plans: Parameters<typeof prepareCheckRustGroup>[0][number][] = [],
      names: string[] = [],
      fixtures: { name: string; row: Row; expected: Outcome }[] = []
    for (const [name, answers] of Object.entries(known)) {
      expect(await Promise.all(rows.map((row) => answer(pg, name, row))), name).toEqual(answers)
      for (const origin of ['source', 'stored'] as const) {
        names.push(`${name}_${origin}`)
        plans.push({
          identity: { schema: 'public', kind: 'table', owner: name, constraint: origin },
          expression: lower(catalog, name, `${name}(a, b) > 0`, origin),
        })
        rows.forEach(([a, b], at) => {
          const value = (item: number | null): Row[string] =>
            item === null ? { kind: 'Null' } : { kind: 'Value', value: item }
          fixtures.push({
            name: `${name}_${origin}`,
            row: { a: value(a!), b: value(b!) },
            expected: expected(answers[at]!),
          })
        })
      }
    }
    const group = prepareCheckRustGroup(plans, context)
    for (const [index, check] of group.checks.entries())
      expect(check.kind, names[index] + ('reason' in check ? ': ' + check.reason : '')).toBe(
        'supported',
      )
    await runCheckParity(root, 'sql_function_custom_plans', group, names, fixtures)
  } finally {
    await pg.close()
    await rm(root, { recursive: true, force: true })
  }
}, 480_000)

// A body kept as text that the parser refuses, a type modifier on a type that takes none, fails
// where the call runs: not for a NULL argument of a STRICT function, nor in a branch not taken.
// Planning a call over a constant argument runs it, so every row fails there. A literal the
// parser reads before the failing cast fails first where it fails.
it('raises where a kept call runs the error parsing its body raises', async () => {
  const pg = await PGlite.create(),
    root = await mkdtemp(join(tmpdir(), 'pgsid-sql-function-parse-errors-'))
  try {
    await pg.exec(`
      CREATE DOMAIN counted AS int4;
      SET check_function_bodies = false;
      CREATE FUNCTION modifier_fails(x int4) RETURNS int4 LANGUAGE sql IMMUTABLE
        SET search_path = pg_catalog, public, pg_temp AS 'SELECT (x::counted(3))::pg_catalog.int4';
      CREATE FUNCTION modifier_strict(x int4) RETURNS int4 LANGUAGE sql IMMUTABLE STRICT
        SET search_path = pg_catalog, public, pg_temp AS 'SELECT (x::counted(3))::pg_catalog.int4';
      CREATE FUNCTION literal_first(x int4) RETURNS int4 LANGUAGE sql IMMUTABLE
        SET search_path = pg_catalog, public, pg_temp
        AS 'SELECT ''1x''::pg_catalog.int4 + (x::counted(3))::pg_catalog.int4';
      CREATE FUNCTION modifier_first(x int4) RETURNS int4 LANGUAGE sql IMMUTABLE
        SET search_path = pg_catalog, public, pg_temp
        AS 'SELECT (x::counted(3))::pg_catalog.int4 + ''1x''::pg_catalog.int4';
      CREATE FUNCTION date_first(x int4) RETURNS int4 LANGUAGE sql IMMUTABLE
        SET search_path = pg_catalog, public, pg_temp
        AS 'SELECT x + (CURRENT_DATE = ''13/01/2020'')::pg_catalog.int4
          + (x::counted(3))::pg_catalog.int4';
      RESET check_function_bodies;`)
    const checks: Readonly<Record<string, string>> = {
      kept: 'modifier_fails(a) > 0',
      kept_strict: 'modifier_strict(a) > 0',
      kept_branch: 'CASE WHEN a > 0 THEN modifier_fails(a) ELSE 1 END > 0',
      planned: 'a > modifier_fails(1)',
      // The parser reads a literal standing before the failing cast first, under the declared
      // date style.
      literal_first: 'literal_first(a) > 0',
      modifier_first: 'modifier_first(a) > 0',
      date_first: 'date_first(a) > 0',
    }
    const values = [5, -1, null]
    const known: Readonly<Record<string, readonly string[]>> = {
      kept: ['42601', '42601', '42601'],
      kept_strict: ['42601', '42601', 'null'],
      kept_branch: ['42601', 'true', 'true'],
      planned: ['42601', '42601', '42601'],
      literal_first: ['22P02', '22P02', '22P02'],
      modifier_first: ['42601', '42601', '42601'],
      date_first: ['22008', '22008', '22008'],
    }
    for (const [name, check] of Object.entries(checks)) {
      await pg.exec(`CREATE TABLE ${name}(a int4, CHECK(${check}))`)
      await pg.exec(`CREATE TABLE null_${name}(a int4, CHECK((${check}) IS NULL))`)
    }
    const catalog = await snapshotCatalog(pg)
    // The body's parse error fails with the server's message; a literal's failure carries its
    // SQLSTATE's.
    const parsed = 'type modifier is not allowed for type "counted"'
    expect(
      await pg.query('INSERT INTO kept VALUES (5)').then(
        () => null,
        (error: { message: string }) => error.message,
      ),
    ).toBe(parsed)
    const plans: Parameters<typeof prepareCheckRustGroup>[0][number][] = [],
      names: string[] = [],
      fixtures: { name: string; row: Row; expected: Outcome }[] = []
    for (const [name, check] of Object.entries(checks)) {
      const answers = await Promise.all(values.map((value) => answer(pg, name, [value])))
      expect(answers, name).toEqual(known[name])
      for (const origin of ['source', 'stored'] as const) {
        const expression = lower(catalog, name, check, origin)
        if (name === 'planned')
          expect(expression).toEqual({
            kind: 'parse-error',
            state: '42601',
            message: 'type modifier is not allowed for type "counted"',
          })
        names.push(`${name}_${origin}`)
        plans.push({
          identity: { schema: 'public', kind: 'table', owner: name, constraint: origin },
          expression,
        })
        values.forEach((value, at) =>
          fixtures.push({
            name: `${name}_${origin}`,
            row: { a: value === null ? { kind: 'Null' } : { kind: 'Value', value } },
            expected:
              answers[at] === '42601'
                ? { kind: 'Error', value: { state: parseInt('42601', 36), message: parsed } }
                : expected(answers[at]!),
          }),
        )
      }
    }
    const group = prepareCheckRustGroup(plans, context)
    for (const [index, check] of group.checks.entries())
      expect(check.kind, names[index] + ('reason' in check ? ': ' + check.reason : '')).toBe(
        'supported',
      )
    await runCheckParity(root, 'sql_function_parse_errors', group, names, fixtures)
    // Without a declared date style, whether the literal the parser reads first fails is the
    // session's.
    const table = catalog.tables.find((t) => t.name === 'date_first')!
    const undeclared = lowerTableCheck(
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
    )!.expression
    const session = prepareCheckRustGroup([
      {
        identity: { schema: 'public', kind: 'table', owner: 'date_first', constraint: 'session' },
        expression: undeclared,
      },
    ])
    expect(session.checks[0]!.kind).toBe('supported')
    const sessionRoot = join(root, 'session')
    await mkdir(sessionRoot)
    await runCheckParity(
      sessionRoot,
      'sql_function_parse_session',
      session,
      ['date_first_session'],
      values.map((value) => ({
        name: 'date_first_session',
        row: { a: value === null ? { kind: 'Null' } : { kind: 'Value', value } },
        expected: { kind: 'Unknown' },
      })),
    )
  } finally {
    await pg.close()
    await rm(root, { recursive: true, force: true })
  }
}, 480_000)
