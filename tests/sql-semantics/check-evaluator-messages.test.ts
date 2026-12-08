import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { mkdtemp, rm } from 'node:fs/promises'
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
})
