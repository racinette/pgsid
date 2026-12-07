import { expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { citext } from '@electric-sql/pglite/contrib/citext'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import type { CatalogSnapshot } from '../../src/catalog/types.js'
import { lowerTableCheck, tableCheckPlanning } from '../../src/sql-semantics/catalog-checks.js'
import { prepareCheckRustGroup } from '../../src/codegen/shared/check-rust-source.js'
import { runCheckParity, type Outcome, type Row } from '../../tools/check-rust/parity.js'

// Roles and schemas the bodies run as and search: definer_role owns no schema of its own name,
// definer_named's schema of that name belongs to another role that grants it nothing, shared
// grants USAGE to PUBLIC, and tools grants nobody anything. A type named counted is in shared, in
// other as a bigint, and in tables as a table's row type.
const setup = `
  CREATE ROLE definer_role;
  CREATE ROLE definer_named;
  CREATE ROLE outsider;
  CREATE SCHEMA owned AUTHORIZATION definer_role;
  CREATE SCHEMA definer_named;
  CREATE SCHEMA shared;
  GRANT USAGE ON SCHEMA shared TO PUBLIC;
  CREATE SCHEMA tools;
  CREATE DOMAIN shared.counted AS int4;
  CREATE SCHEMA other;
  GRANT USAGE ON SCHEMA other TO PUBLIC;
  CREATE DOMAIN other.counted AS int8;
  CREATE SCHEMA tables;
  CREATE TABLE tables.counted (x int4);
  CREATE FUNCTION shared.add_two(x int4) RETURNS int4 LANGUAGE sql IMMUTABLE RETURN x + 2;
  CREATE FUNCTION tools.add_one(x int4) RETURNS int4 LANGUAGE sql IMMUTABLE RETURN x + 1;
  GRANT EXECUTE ON FUNCTION tools.add_one(int4) TO PUBLIC;
  SET check_function_bodies = false;
  CREATE FUNCTION strict_user(x int4) RETURNS int4 LANGUAGE sql IMMUTABLE STRICT
    RETURN x + length(current_user);
  CREATE FUNCTION definer_schema(x int4) RETURNS text LANGUAGE sql IMMUTABLE SECURITY DEFINER
    SET search_path = missing, owned, shared RETURN current_schema || x;
  CREATE FUNCTION definer_unusable(x int4) RETURNS text LANGUAGE sql IMMUTABLE SECURITY DEFINER
    SET search_path = tools, shared RETURN current_schema() || x;
  CREATE FUNCTION definer_none(x int4) RETURNS text LANGUAGE sql IMMUTABLE SECURITY DEFINER
    SET search_path = missing, tools RETURN coalesce(current_schema, 'none') || x;
  CREATE FUNCTION definer_user(x int4) RETURNS int4 LANGUAGE sql IMMUTABLE SECURITY DEFINER
    SET search_path = "$user", pg_catalog, shared AS 'SELECT add_two(x)';
  CREATE FUNCTION named_user(x int4) RETURNS text LANGUAGE sql IMMUTABLE SECURITY DEFINER
    SET search_path = "$user", shared RETURN current_schema || x;
  CREATE FUNCTION caller_shared(x int4) RETURNS int4 LANGUAGE sql IMMUTABLE
    SET search_path = shared AS 'SELECT add_two(x) + length(current_schema)';
  CREATE FUNCTION temp_last(x int4) RETURNS int8 LANGUAGE sql IMMUTABLE
    SET search_path = pg_catalog, pg_temp AS 'SELECT x::int8 * 3';
  CREATE FUNCTION literal_fails(x int4) RETURNS int4 LANGUAGE sql IMMUTABLE STRICT
    SET search_path = pg_catalog AS 'SELECT x + ''abc''::pg_catalog.int4';
  CREATE FUNCTION date_fails(x int4) RETURNS int4 LANGUAGE sql IMMUTABLE STRICT
    SET search_path = pg_catalog
    AS 'SELECT x + pg_catalog.date_part(''day'', ''2020-13-01''::pg_catalog.date)::pg_catalog.int4';
  CREATE FUNCTION array_fails(x int4) RETURNS int4 LANGUAGE sql IMMUTABLE STRICT
    SET search_path = pg_catalog AS 'SELECT x + (''{1,a}''::pg_catalog.int4[])[1]';
  CREATE FUNCTION counted_shared(x int4) RETURNS int8 LANGUAGE sql IMMUTABLE
    SET search_path = pg_catalog, shared, pg_temp AS 'SELECT x::counted * 1000000000';
  CREATE FUNCTION counted_other(x int4) RETURNS int8 LANGUAGE sql IMMUTABLE
    SET search_path = pg_catalog, other, shared, pg_temp AS 'SELECT x::counted * 1000000000';
  CREATE FUNCTION caller_tools(x int4) RETURNS int4 LANGUAGE sql IMMUTABLE
    SET search_path = tools AS 'SELECT add_one(x)';
  CREATE FUNCTION qualified_tools(x int4) RETURNS int4 LANGUAGE sql IMMUTABLE
    AS 'SELECT tools.add_one(x)';
  CREATE FUNCTION temp_first(x int4) RETURNS int8 LANGUAGE sql IMMUTABLE
    SET search_path = pg_catalog AS 'SELECT x::int8 * 3';
  CREATE FUNCTION counted_modifier(x int4) RETURNS int4 LANGUAGE sql IMMUTABLE
    SET search_path = pg_catalog, shared, pg_temp AS 'SELECT (x::counted(3))::pg_catalog.int4';
  RESET check_function_bodies;
  ALTER FUNCTION definer_schema(int4) OWNER TO definer_role;
  ALTER FUNCTION definer_unusable(int4) OWNER TO definer_role;
  ALTER FUNCTION definer_none(int4) OWNER TO definer_role;
  ALTER FUNCTION definer_user(int4) OWNER TO definer_role;
  ALTER FUNCTION named_user(int4) OWNER TO definer_named;`

// The SQLSTATE an INSERT fails with.
const outcome = async (pg: PGlite, insert: string, row: readonly (number | null)[]) =>
  pg.query(insert, [...row]).then(
    () => 'accepted',
    (error: { code: string }) => error.code,
  )

// The server's answer for a row: a passing CHECK true or NULL, told apart by the witness table.
async function answer(pg: PGlite, name: string, value: number | null): Promise<string> {
  const plain = await outcome(pg, `INSERT INTO ${name} VALUES($1)`, [value])
  if (plain !== 'accepted') return plain
  return (await outcome(pg, `INSERT INTO null_${name} VALUES($1)`, [value])) === 'accepted'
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
        : { kind: 'Error', value: { state: parseInt(answer, 36) } }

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
    {},
    catalog.functions,
  )!.expression
}

// What each node the database decides in the expression waits on.
function waits(value: unknown): unknown[] {
  if (value === null || typeof value !== 'object') return []
  const node = value as { kind?: unknown; reason?: unknown; waits?: unknown }
  if (node.kind === 'uncertain') return [node.reason === 'context' ? (node.waits ?? []) : null]
  return Object.values(value).flatMap(waits)
}

const values = [5, -1, null]

// recomputeNamespacePath keeps of a function's search path only the schemas that exist and that
// the role it runs as may use, $user naming the schema called as that role; current_schema is the
// first it keeps. A strict call with a NULL argument is NULL whatever its body reads, and a kept
// call whose body fails while it is parsed fails only where it runs. A type name is the type of
// that name in the first schema the path keeps that holds one, whatever other schemas hold.
it('runs SQL function bodies under the schemas their search path keeps', async () => {
  const pg = await PGlite.create(),
    root = await mkdtemp(join(tmpdir(), 'pgsid-sql-function-session-'))
  try {
    await pg.exec(setup)
    // Each CHECK, and the rows the generated function leaves to the database, which the session
    // decides.
    const checks: Readonly<
      Record<string, { check: string; unknown?: (a: number | null) => boolean }>
    > = {
      strict_user: { check: 'strict_user(a) > 0', unknown: (a) => a !== null },
      definer_schema: { check: "definer_schema(a) = 'owned' || a" },
      definer_unusable: { check: "definer_unusable(a) = 'shared' || a" },
      definer_none: { check: "definer_none(a) = 'none' || a" },
      definer_user: { check: 'definer_user(a) > 0' },
      named_user: { check: "named_user(a) = 'shared' || a" },
      caller_shared: { check: 'caller_shared(a) > 0' },
      temp_last: { check: 'temp_last(a) > 0' },
      literal_fails: { check: 'literal_fails(a) > 0' },
      date_fails: { check: 'date_fails(a) > 0' },
      array_fails: { check: 'array_fails(a) > 0' },
      counted_shared: { check: 'counted_shared(a) > 0' },
      counted_other: { check: 'counted_other(a) > 0' },
    }
    for (const [name, { check }] of Object.entries(checks)) {
      await pg.exec(`CREATE TABLE ${name}(a int4, CHECK(${check}))`)
      await pg.exec(`CREATE TABLE null_${name}(a int4, CHECK((${check}) IS NULL))`)
    }
    const catalog = await snapshotCatalog(pg)
    const plans: Parameters<typeof prepareCheckRustGroup>[0][number][] = [],
      names: string[] = [],
      fixtures: { name: string; row: Row; expected: Outcome }[] = []
    for (const [name, { check, unknown }] of Object.entries(checks)) {
      const answers = await Promise.all(values.map((value) => answer(pg, name, value)))
      // The server tells each row; where it reads the session, that is not what decides it here.
      if (name === 'strict_user') expect(answers.at(-1)).toBe('null')
      if (['definer_schema', 'definer_unusable', 'definer_none', 'named_user'].includes(name))
        expect(answers.slice(0, -1), name).toEqual(['true', 'true'])
      // shared's counted overflows where other's does not.
      if (name === 'counted_shared') expect(answers).toEqual(['22003', '23514', 'null'])
      if (name === 'counted_other') expect(answers).toEqual(['true', '23514', 'null'])
      for (const origin of ['source', 'stored'] as const) {
        names.push(`${name}_${origin}`)
        plans.push({
          identity: { schema: 'public', kind: 'table', owner: name, constraint: origin },
          expression: lower(catalog, name, check, origin),
        })
        values.forEach((value, at) =>
          fixtures.push({
            name: `${name}_${origin}`,
            row: { a: value === null ? { kind: 'Null' } : { kind: 'Value', value } },
            expected: unknown?.(value) ? { kind: 'Unknown' } : expected(answers[at]!),
          }),
        )
      }
    }
    // A body that fails while it is parsed fails for a row the call runs on.
    expect(fixtures.filter((fixture) => fixture.expected.kind === 'Error').length).toBe(14)
    const group = prepareCheckRustGroup(plans)
    for (const [index, check] of group.checks.entries())
      expect(
        check.kind,
        names[index] + JSON.stringify(plans[index]!.expression).slice(0, 300),
      ).toBe('supported')
    await runCheckParity(root, 'sql_function_session', group, names, fixtures)
  } finally {
    await pg.close()
    await rm(root, { recursive: true, force: true })
  }
}, 480_000)

// What the session decides of a body it parses: a type name is looked up in its temporary schema
// before pg_catalog where the path does not place pg_temp later, a schema is searched only where
// its current user may use it, and current_schemas reads its search path.
it('names the session state a body parsed from text reads', async () => {
  const pg = await PGlite.create()
  try {
    await pg.exec(setup)
    const undecided: Readonly<Record<string, [string, unknown]>> = {
      caller_tools: ['caller_tools(a) > 0', { kind: 'session-state', state: 'schema-privilege' }],
      qualified_tools: [
        'qualified_tools(a) > 0',
        { kind: 'session-state', state: 'schema-privilege' },
      ],
      temp_first: ['temp_first(a) > 0', { kind: 'session-state', state: 'temporary-schema' }],
      schemas: [
        'cardinality(current_schemas(true)) > a',
        { kind: 'session-read', operation: 'current_schemas' },
      ],
    }
    for (const [name, [check]] of Object.entries(undecided))
      await pg.exec(`CREATE TABLE ${name}(a int4, CHECK(${check}))`)
    const catalog = await snapshotCatalog(pg)
    for (const [name, [check, wait]] of Object.entries(undecided))
      for (const origin of ['source', 'stored'] as const)
        expect([name, origin, waits(lower(catalog, name, check, origin))]).toEqual([
          name,
          origin,
          [[wait]],
        ])
    // The server answers otherwise as the session differs: a temporary table's row type named
    // int8 shadows pg_catalog's, and a role without USAGE on tools finds no add_one.
    expect(await outcome(pg, 'INSERT INTO temp_first VALUES($1)', [5])).toBe('accepted')
    await pg.exec('CREATE TEMP TABLE int8(x int4)')
    expect(await outcome(pg, 'INSERT INTO temp_first VALUES($1)', [5])).toBe('42846')
    await pg.exec('DROP TABLE pg_temp.int8')
    // A type of the deployment's the path finds takes no modifier, which the parser refuses while
    // the planner runs the call over its constant argument: every row fails.
    await pg.exec('CREATE TABLE modifier_check(a int4, CHECK(a > counted_modifier(1)))')
    expect(await outcome(pg, 'INSERT INTO modifier_check VALUES($1)', [5])).toBe('42601')
    const counted = await snapshotCatalog(pg),
      table = counted.tables.find((t) => t.name === 'modifier_check')!
    for (const origin of ['source', 'stored'] as const)
      expect(
        tableCheckPlanning(
          table,
          table.constraints[0]!,
          counted.enums,
          counted.domains,
          origin,
          counted.rangeTypes,
          counted.compositeTypeGraph,
          origin === 'source' ? 'CHECK(a > counted_modifier(1))' : undefined,
          {},
          counted.functions,
        )!.planned,
      ).toMatchObject({
        kind: 'raises',
        error: { code: '42601', message: 'type modifier is not allowed for type "counted"' },
      })
    for (const name of ['caller_tools', 'qualified_tools']) {
      expect(await outcome(pg, `INSERT INTO ${name} VALUES($1)`, [5])).toBe('accepted')
      await pg.exec(`GRANT INSERT ON ${name} TO outsider; GRANT USAGE ON SCHEMA public TO outsider`)
      await pg.exec('SET ROLE outsider')
      expect(await outcome(pg, `INSERT INTO ${name} VALUES($1)`, [5]), name).not.toBe('accepted')
      await pg.exec('RESET ROLE')
    }
  } finally {
    await pg.close()
  }
}, 240_000)

// TypenameGetTypidExtended searches pg_type in each schema of the path in order, so a type an
// extension installs shadows a same-named domain of the deployment's in a later schema. The
// binder takes no base type of an extension's, so a body that finds one is refused; one that
// finds the domain first binds it.
it('finds an extension type before a same-named domain in a later schema', async () => {
  const pg = await PGlite.create({ extensions: { citext } }),
    root = await mkdtemp(join(tmpdir(), 'pgsid-sql-function-extension-types-'))
  try {
    await pg.exec(`
      CREATE SCHEMA ext;
      GRANT USAGE ON SCHEMA ext TO PUBLIC;
      CREATE EXTENSION citext SCHEMA ext;
      CREATE SCHEMA shadowed;
      GRANT USAGE ON SCHEMA shadowed TO PUBLIC;
      CREATE DOMAIN shadowed.citext AS int4 CHECK (VALUE > 0);
      CREATE FUNCTION extension_first(x int4) RETURNS bool LANGUAGE sql IMMUTABLE
        SET search_path = pg_catalog, ext, shadowed, pg_temp AS 'SELECT x::citext IS NOT NULL';
      CREATE FUNCTION domain_first(x int4) RETURNS bool LANGUAGE sql IMMUTABLE
        SET search_path = pg_catalog, shadowed, ext, pg_temp AS 'SELECT x::citext IS NOT NULL';
      CREATE TABLE extension_first(a int4, CHECK(extension_first(a)));
      CREATE TABLE domain_first(a int4, CHECK(domain_first(a)));`)
    // The SQLSTATE an INSERT fails with, the domain's check told apart from the table's.
    const told = (name: string, value: number | null) =>
      pg.query(`INSERT INTO ${name} VALUES($1)`, [value]).then(
        () => 'accepted',
        (error: { code: string; message: string }) =>
          error.code === '23514' && error.message.includes('for domain') ? 'domain' : error.code,
      )
    // The extension's citext takes -1, which the domain refuses.
    expect(await Promise.all(values.map((value) => told('extension_first', value)))).toEqual([
      'accepted',
      'accepted',
      '23514',
    ])
    const answers = await Promise.all(values.map((value) => told('domain_first', value)))
    expect(answers).toEqual(['accepted', 'domain', '23514'])
    const catalog = await snapshotCatalog(pg)
    const plans: Parameters<typeof prepareCheckRustGroup>[0][number][] = [],
      names: string[] = [],
      fixtures: { name: string; row: Row; expected: Outcome }[] = []
    for (const origin of ['source', 'stored'] as const) {
      expect(lower(catalog, 'extension_first', 'extension_first(a)', origin), origin).toEqual({
        kind: 'uncertain',
      })
      names.push(`domain_first_${origin}`)
      plans.push({
        identity: { schema: 'public', kind: 'table', owner: 'domain_first', constraint: origin },
        expression: lower(catalog, 'domain_first', 'domain_first(a)', origin),
      })
      values.forEach((value, at) =>
        fixtures.push({
          name: `domain_first_${origin}`,
          row: { a: value === null ? { kind: 'Null' } : { kind: 'Value', value } },
          expected:
            answers[at] === 'domain'
              ? { kind: 'Error', value: { state: parseInt('23514', 36) } }
              : expected(answers[at] === 'accepted' ? 'true' : answers[at]!),
        }),
      )
    }
    const group = prepareCheckRustGroup(plans)
    for (const [index, check] of group.checks.entries())
      expect(check.kind, names[index]).toBe('supported')
    await runCheckParity(root, 'sql_function_extension_types', group, names, fixtures)
  } finally {
    await pg.close()
    await rm(root, { recursive: true, force: true })
  }
}, 480_000)
