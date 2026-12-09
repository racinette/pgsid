import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { lowerTableCheck } from '../../src/sql-semantics/catalog-checks.js'
import { prepareCheckRustGroup } from '../../src/codegen/shared/check-rust-source.js'
import { runCheckParity, type Row, type Outcome } from '../../tools/check-rust/parity.js'

// An error the evaluator raises while it computes a value carries the message the server's report
// gives at that point, not the general one of its SQLSTATE, in Rust and both targets.
const checks: Record<string, string> = {
  int4_sum: 'n + 2147483647 > 0',
  int2_sum: 'n::int2 + 32767::int2 > 0',
  int8_sum: 'n::int8 + 9223372036854775807 > 0',
  float_to_int4: 't::float8::int4 > 0',
  float_overflow: 't::float8 * 10 > 0',
  float_underflow: 't::float8 * 1e-300 <> 0',
  division: '10 / n > 0',
  logarithm: 'ln(t::float8) > 0',
  power: 'power(t::float8, -1) > 0',
  json_syntax: 't::jsonb IS NOT NULL',
  array_length: 'jsonb_array_length(t::jsonb) > 0',
  field_position: "split_part(t, ',', n) IS NOT NULL",
  substring_length: 'substr(t, 1, n - 1) IS NOT NULL',
  timestamp_sum: "t::timestamp + interval '1 day' > t::timestamp",
  repeat_length: 'repeat(t, n) IS NOT NULL',
  bit_sizes: "(t::varbit & B'1010') IS NOT NULL",
  date_bin_months:
    "date_bin(t::interval, timestamp '2001-01-02', timestamp '2001-01-01') IS NOT NULL",
}
// Rows each check fails on, with the server's error for each.
const rows: Record<string, { t?: string; n?: number }[]> = {
  int4_sum: [{ n: 1 }],
  int2_sum: [{ n: 1 }],
  int8_sum: [{ n: 1 }],
  float_to_int4: [{ t: '1e10' }],
  float_overflow: [{ t: '1e308' }],
  float_underflow: [{ t: '1e-308' }],
  division: [{ n: 0 }],
  logarithm: [{ t: '0' }, { t: '-1' }],
  power: [{ t: '0' }],
  json_syntax: [{ t: '{"a":}' }],
  array_length: [{ t: '{}' }, { t: '1' }],
  field_position: [{ t: 'a,b', n: 0 }],
  substring_length: [{ t: 'abc', n: 0 }],
  timestamp_sum: [{ t: '294276-12-31 00:00:00' }],
  repeat_length: [{ t: 'ab', n: 1073741824 }],
  bit_sizes: [{ t: '101' }],
  date_bin_months: [{ t: '1 month' }],
}

describe("the server's message for errors the evaluator raises", () => {
  let pg: PGlite
  let directory: string
  beforeAll(async () => {
    pg = await PGlite.create()
    directory = await mkdtemp(join(tmpdir(), 'pgsid-check-evaluator-messages-'))
    await pg.exec(`CREATE TABLE raising (t text, n integer)`)
  })
  afterAll(async () => {
    if (pg && !pg.closed) await pg.close()
    if (directory) await rm(directory, { recursive: true, force: true })
  })
  it('gives each error with the message the server gives', async () => {
    const catalog = await snapshotCatalog(pg)
    const table = catalog.tables.find((item) => item.name === 'raising')!
    const names = Object.keys(checks)
    const group = prepareCheckRustGroup(
      names.map((name) => ({
        expression: lowerTableCheck(
          table,
          { name, type: 'check', definition: `CHECK (${checks[name]})` },
          [],
          catalog.domains,
        )!.expression,
        identity: { schema: 'public', kind: 'table' as const, owner: table.name, constraint: name },
      })),
    )
    for (const [index, check] of group.checks.entries())
      expect(
        check.kind,
        names[index]! + (check.kind === 'unsupported' ? ': ' + check.reason : ''),
      ).toBe('supported')
    const fixtures: { name: string; row: Row; expected: Outcome }[] = []
    const seen: string[] = []
    for (const name of names)
      for (const { t = null, n = null } of rows[name]!) {
        const error = await pg
          .query(`SELECT (${checks[name]}) FROM (SELECT $1::text t, $2::integer n) candidate`, [
            t,
            n,
          ])
          .then(
            () => null,
            (failure: { code: string; message: string }) => failure,
          )
        expect(error, `${name} ${t} ${n}`).not.toBeNull()
        seen.push(`${error!.code} ${error!.message}`)
        fixtures.push({
          name,
          row: {
            t: t === null ? { kind: 'Null' } : { kind: 'Value', value: t },
            n: n === null ? { kind: 'Null' } : { kind: 'Value', value: n },
          },
          expected: {
            kind: 'Error',
            value: { state: parseInt(error!.code, 36), message: error!.message },
          },
        })
      }
    // What the server reports, which differs from each SQLSTATE's general message.
    expect(seen).toEqual([
      '22003 integer out of range',
      '22003 smallint out of range',
      '22003 bigint out of range',
      '22003 integer out of range',
      '22003 value out of range: overflow',
      '22003 value out of range: underflow',
      '22012 division by zero',
      '2201E cannot take logarithm of zero',
      '2201E cannot take logarithm of a negative number',
      '2201F zero raised to a negative power is undefined',
      '22P02 invalid input syntax for type json',
      '22023 cannot get array length of a non-array',
      '22023 cannot get array length of a scalar',
      '22023 field position must not be zero',
      '22011 negative substring length not allowed',
      '22008 timestamp out of range',
      '54000 requested length too large',
      '22026 cannot AND bit strings of different sizes',
      '0A000 timestamps cannot be binned into intervals containing months or years',
    ])
    await runCheckParity(directory, 'messagechecks', group, names, fixtures)
  }, 300_000)

  it('formats runtime-dependent error messages identically to PostgreSQL', async () => {
    await pg.exec(`
      CREATE TYPE mood AS ENUM ('happy', 'sad');
      CREATE DOMAIN pos_int AS integer NOT NULL CHECK (VALUE > 0);
      CREATE TABLE formatted_raising (t text, n integer, a text COLLATE "C", b text COLLATE "POSIX");
    `)
    const catalog = await snapshotCatalog(pg)
    const domainNames = await pg.query<{ oid: number; printed: string }>(
      `SELECT oid, format_type(oid, NULL) AS printed FROM pg_type WHERE typtype = 'd'`,
    )
    for (const domain of catalog.domains) {
      const printed = domainNames.rows.find((row) => row.oid === domain.oid)?.printed
      if (printed !== undefined) domain.printedName = printed
    }
    const table = catalog.tables.find((item) => item.name === 'formatted_raising')!
    const formattedChecks: Record<string, string> = {
      int4_input: 't::int4 > 0',
      float8_input: 't::float8 > 0',
      uuid_input: 't::uuid IS NOT NULL',
      macaddr_input: 't::macaddr IS NOT NULL',
      inet_input: 't::inet IS NOT NULL',
      cidr_input: 't::cidr IS NOT NULL',
      point_input: 't::point IS NOT NULL',
      date_input: 't::date IS NOT NULL',
      interval_input: 't::interval IS NOT NULL',
      varchar_length: 'pg_catalog."varchar"(t, 6, false) IS NOT NULL',
      bit_length: 'pg_catalog."bit"(t::varbit, 4, false) IS NOT NULL',
      bit_index: "get_bit(B'101', n) >= 0",
      byte_index: "get_byte('\\x0102'::bytea, n) >= 0",
      chr_code: 'chr(n) IS NOT NULL',
      extract_date: "extract(t from date '2024-01-01') >= 0",
      date_trunc_ts: "date_trunc(t, timestamp '2024-01-01 00:00:00') IS NOT NULL",
      at_time_zone: "timestamp '2024-01-01 00:00:00' AT TIME ZONE t IS NOT NULL",
      make_date_range: 'make_date(2024, 2, n) IS NOT NULL',
      make_time_range: 'make_time(n, 0, 0) IS NOT NULL',
      regex_flag: "regexp_like('abc', 'a', t)",
      tsvector_weight: 'setweight(\'a\'::tsvector, t::"char") IS NOT NULL',
      tsquery_syntax: 't::tsquery IS NOT NULL',
      jsonpath_var: "jsonb_path_exists('{\"a\":1}'::jsonb, '$.a == $v', '{}'::jsonb, false)",
      jsonb_set_path: "jsonb_set('[1]'::jsonb, ARRAY[t], '2'::jsonb) IS NOT NULL",
      array_literal: 't::int4[] IS NOT NULL',
      range_literal: 't::int4range IS NOT NULL',
      multirange_literal: 't::int4multirange IS NOT NULL',
      parse_ident_err: 'parse_ident(t) IS NOT NULL',
      collation_for_int: 'pg_collation_for(n) IS NOT NULL',
      enum_input: 't::mood IS NOT NULL',
      domain_cast: 'n::pos_int > 0',
      collation_conflict: 'a = b',
    }
    const formattedRows: Record<
      string,
      { t?: string | null; n?: number | null; a?: string | null; b?: string | null }[]
    > = {
      int4_input: [{ t: 'abc' }, { t: '99999999999' }],
      float8_input: [{ t: 'nope' }],
      uuid_input: [{ t: 'not-a-uuid' }],
      macaddr_input: [{ t: 'zz' }],
      inet_input: [{ t: '999.0.0.1' }],
      cidr_input: [{ t: '1.2.3.4/8' }],
      point_input: [{ t: 'bad' }],
      date_input: [{ t: 'not-a-date' }, { t: '2024-02-30' }],
      interval_input: [{ t: 'not-an-interval' }],
      varchar_length: [{ t: 'abcd' }],
      bit_length: [{ t: '101' }],
      bit_index: [{ n: 5 }],
      byte_index: [{ n: 5 }],
      chr_code: [{ n: 0 }, { n: -1 }],
      extract_date: [{ t: 'bogus' }, { t: 'hour' }],
      date_trunc_ts: [{ t: 'bogus' }],
      at_time_zone: [{ t: '' }, { t: '../bad' }],
      make_date_range: [{ n: 30 }],
      make_time_range: [{ n: 25 }],
      regex_flag: [{ t: 'z' }],
      tsvector_weight: [{ t: 'Z' }],
      tsquery_syntax: [{ t: 'a & &' }],
      jsonpath_var: [{ t: 'x' }],
      jsonb_set_path: [{ t: null }, { t: 'bad' }],
      array_literal: [{ t: '{1,2' }],
      range_literal: [{ t: '[1,2' }],
      multirange_literal: [{ t: '{[1,2)' }],
      parse_ident_err: [{ t: '' }],
      collation_for_int: [{ n: 1 }],
      enum_input: [{ t: 'bogus' }],
      domain_cast: [{ n: null }, { n: -1 }],
      collation_conflict: [{ a: 'x', b: 'y' }],
    }
    const names = Object.keys(formattedChecks)
    const group = prepareCheckRustGroup(
      names.map((name) => ({
        expression: lowerTableCheck(
          table,
          { name, type: 'check', definition: `CHECK (${formattedChecks[name]})` },
          catalog.enums,
          catalog.domains,
        )!.expression,
        identity: { schema: 'public', kind: 'table' as const, owner: table.name, constraint: name },
      })),
      {
        serverEncoding: 'UTF8',
        defaultCollation: 'C',
        defaultCtype: 'C',
        maxIdentifierBytes: 63,
        timeZone: 'UTC',
        timeZoneAbbreviations: 'Default',
      },
    )
    for (const [index, check] of group.checks.entries())
      expect(
        check.kind,
        names[index]! + (check.kind === 'unsupported' ? ': ' + check.reason : ''),
      ).toBe('supported')
    const fixtures: { name: string; row: Row; expected: Outcome }[] = []
    for (const name of names)
      for (const { t = null, n = null, a = null, b = null } of formattedRows[name]!) {
        const error = await pg
          .query(
            `SELECT (${formattedChecks[name]}) FROM (SELECT $1::text t, $2::integer n, $3::text COLLATE "C" a, $4::text COLLATE "POSIX" b) candidate`,
            [t, n, a, b],
          )
          .then(
            () => null,
            (failure: { code: string; message: string }) => failure,
          )
        expect(error, `${name} ${t} ${n}`).not.toBeNull()
        fixtures.push({
          name,
          row: {
            t: t === null ? { kind: 'Null' } : { kind: 'Value', value: t },
            n: n === null ? { kind: 'Null' } : { kind: 'Value', value: n },
            a: a === null ? { kind: 'Null' } : { kind: 'Value', value: a },
            b: b === null ? { kind: 'Null' } : { kind: 'Value', value: b },
          },
          expected: {
            kind: 'Error',
            value: { state: parseInt(error!.code, 36), message: error!.message },
          },
        })
      }
    const formattedDir = join(directory, 'formatted')
    await mkdir(formattedDir, { recursive: true })
    await runCheckParity(formattedDir, 'formattedmessagechecks', group, names, fixtures)
  }, 300_000)
})
