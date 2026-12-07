import { expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { lowerTableCheck } from '../../src/sql-semantics/catalog-checks.js'
import { prepareCheckRustGroup } from '../../src/codegen/shared/check-rust-source.js'
import { runCheckParity, type Outcome, type Row } from '../../tools/check-rust/parity.js'

const functions = `
  CREATE ROLE definer_owner;
  CREATE SCHEMA definer_owner AUTHORIZATION definer_owner;
  CREATE FUNCTION definer_owner.tripled(x int4) RETURNS int4 LANGUAGE sql IMMUTABLE RETURN x * 3;
  CREATE FUNCTION name_of_user() RETURNS text LANGUAGE sql STABLE RETURN current_user;
  CREATE FUNCTION plus_user(x int4) RETURNS int4 LANGUAGE sql IMMUTABLE
    RETURN x + length(current_user);
  CREATE FUNCTION plus_session(x int4) RETURNS int4 LANGUAGE sql IMMUTABLE SECURITY DEFINER
    RETURN x + length(session_user);
  CREATE FUNCTION plus_owner(x int4) RETURNS int4 LANGUAGE sql IMMUTABLE SECURITY DEFINER
    RETURN x + length(current_user);
  CREATE FUNCTION owner_names(x int4) RETURNS text LANGUAGE sql IMMUTABLE SECURITY DEFINER
    RETURN current_role || '/' || "current_user"() || '/' || user || '/' || x;
  CREATE FUNCTION nested_owner(x int4) RETURNS int4 LANGUAGE sql IMMUTABLE SECURITY DEFINER
    RETURN plus_user(x);
  SET check_function_bodies = false;
  CREATE FUNCTION owner_path(x int4) RETURNS int4 LANGUAGE sql IMMUTABLE SECURITY DEFINER
    SET search_path = "$user" AS 'SELECT tripled(x)';
  CREATE FUNCTION caller_path(x int4) RETURNS int4 LANGUAGE sql IMMUTABLE
    SET search_path = "$user" AS 'SELECT tripled(x)';
  RESET check_function_bodies;
  ALTER FUNCTION plus_session(int4) OWNER TO definer_owner;
  ALTER FUNCTION plus_owner(int4) OWNER TO definer_owner;
  ALTER FUNCTION owner_names(int4) OWNER TO definer_owner;
  ALTER FUNCTION nested_owner(int4) OWNER TO definer_owner;
  ALTER FUNCTION owner_path(int4) OWNER TO definer_owner;`

// What each node the database decides in the expression waits on: the whole expression, or a
// call kept to run where its value is the database's.
function unknowns(value: unknown): unknown[] {
  if (value === null || typeof value !== 'object') return []
  const node = value as { kind?: unknown; reason?: unknown; waits?: unknown }
  if (node.kind === 'uncertain') return [node.reason === 'context' ? (node.waits ?? []) : null]
  return Object.values(value).flatMap(unknowns)
}

// The SQLSTATE an INSERT fails with.
const outcome = async (pg: PGlite, insert: string, row: readonly (number | null)[]) =>
  pg.query(insert, [...row]).then(
    () => 'accepted',
    (error: { code: string }) => error.code,
  )

// A name of the session read anywhere in a CHECK leaves it to the database, naming the read; a
// SECURITY DEFINER function runs as its owner, so its current user, and the schema $user names in
// its search path, are the owner's.
it('names the session names a CHECK reads and runs a SECURITY DEFINER body as its owner', async () => {
  const pg = await PGlite.create(),
    root = await mkdtemp(join(tmpdir(), 'pgsid-session-names-'))
  try {
    await pg.exec(functions)
    // Each read of the session, wherever it stands, and the read it names.
    const undecided: Readonly<Record<string, [string, string]>> = {
      in_and: ["a > 0 AND current_user <> 'x'", 'current_user'],
      in_or: ["a > 0 OR session_user = 'x'", 'session_user'],
      in_case: ["CASE WHEN a > 0 THEN current_role = 'x' ELSE true END", 'current_role'],
      in_call: ['length(current_catalog) > a', 'current_catalog'],
      schema_call: ["current_schema() = 'public'", 'current_schema'],
      user_call: ['pg_catalog."current_user"() IS NOT NULL', 'current_user'],
      session_call: ["pg_catalog.session_user() <> 'x'", 'session_user'],
      database_call: ["current_database() <> 'x'", 'current_catalog'],
      system_name: ['system_user IS NULL', 'system_user'],
      expanded_body: ["name_of_user() <> 'x'", 'current_user'],
      run_body: ['plus_user(a) > 0', 'current_user'],
      session_in_definer: ['plus_session(a) > 0', 'session_user'],
    }
    // A SECURITY DEFINER body's current user is its owner, definer_owner.
    const decided: Readonly<Record<string, string>> = {
      owner_user: 'plus_owner(a) > 15',
      owner_names: "owner_names(a) = 'definer_owner/definer_owner/definer_owner/' || a",
      nested_owner: 'nested_owner(a) > 15',
      owner_path: 'owner_path(a) > 6',
    }
    const checks = {
      ...Object.fromEntries(Object.entries(undecided).map(([n, [c]]) => [n, c])),
      ...decided,
    }
    for (const [name, check] of Object.entries(checks)) {
      await pg.exec(`CREATE TABLE ${name}(a int4, CHECK(${check}))`)
      await pg.exec(`CREATE TABLE null_${name}(a int4, CHECK((${check}) IS NULL))`)
    }
    await pg.exec(`CREATE TABLE caller_path(a int4, CHECK(caller_path(a) > 6))`)
    const catalog = await snapshotCatalog(pg)
    const lower = (name: string, check: string, origin: 'source' | 'stored') => {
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
    for (const [name, [check, operation]] of Object.entries(undecided))
      for (const origin of ['source', 'stored'] as const)
        expect([name, origin, unknowns(lower(name, check, origin))]).toEqual([
          name,
          origin,
          [[{ kind: 'session-read', operation }]],
        ])
    // The caller's $user is the session's.
    for (const origin of ['source', 'stored'] as const)
      expect(lower('caller_path', 'caller_path(a) > 6', origin)).toMatchObject({
        kind: 'uncertain',
        reason: 'context',
        waits: [{ kind: 'session-state', state: 'search-path' }],
      })
    const values = [5, -1, 0, 100, null]
    const plans: Parameters<typeof prepareCheckRustGroup>[0][number][] = [],
      names: string[] = [],
      fixtures: { name: string; row: Row; expected: Outcome }[] = []
    for (const [name, check] of Object.entries(decided))
      for (const origin of ['source', 'stored'] as const) {
        names.push(`${name}_${origin}`)
        plans.push({
          identity: { schema: 'public', kind: 'table', owner: name, constraint: origin },
          expression: lower(name, check, origin),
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
    // The owner's name differs from the session's, so a body run as the caller would differ.
    expect(fixtures.filter((fixture) => fixture.expected.kind === 'True').length).toBeGreaterThan(0)
    const group = prepareCheckRustGroup(plans)
    for (const [index, check] of group.checks.entries())
      expect(
        check.kind,
        names[index] + JSON.stringify(plans[index]!.expression).slice(0, 300),
      ).toBe('supported')
    await runCheckParity(root, 'session_names', group, names, fixtures)
  } finally {
    await pg.close()
    await rm(root, { recursive: true, force: true })
  }
}, 480_000)
