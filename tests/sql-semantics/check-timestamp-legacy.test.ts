import { describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { builtinCallables } from '../../src/postgres/builtins/inventory.js'
import { lowerTableCheck } from '../../src/sql-semantics/catalog-checks.js'
import { prepareCheckRustGroup } from '../../src/codegen/shared/check-rust-source.js'
import {
  runCheckParity,
  type Row,
  type Input,
  type Outcome,
} from '../../tools/check-rust/parity.js'

const operationSource = readFileSync(
  'crates/check-evaluator/src/operations/pg_catalog/temporal_timestamp_legacy.rs',
  'utf8',
)
const names = [...operationSource.matchAll(/pub fn (sql__[a-z0-9_]+)\(/gu)].map(
  (match) => match[1]!,
)
const fn = builtinCallables().find((fn) => fn.kind === 'function' && names.includes(fn.rustName))!
const expressions = {
  same: 'pg_catalog.date_part(unit_name, local_time) = recorded',
  exact_bits: 'pg_catalog.float8send(pg_catalog.date_part(unit_name, local_time)) = recorded_bytes',
  skipped:
    'CASE WHEN skip THEN true ELSE pg_catalog.date_part(unit_name, local_time) = recorded END',
}
const value = (value: string | bigint | boolean | null): Input =>
  value === null ? { kind: 'Null' } : { kind: 'Value', value }
const wire = (hex: string | null): bigint | null =>
  hex === null ? null : BigInt.asIntN(64, BigInt('0x' + hex))
const error = (state: string): Input & Outcome => ({
  kind: 'Error',
  value: { state: parseInt(state, 36) },
})
const defaults = (): Row => ({
  unit_name: value('year'),
  local_time: value(0n),
  recorded: value(0n),
  recorded_bytes: value(''),
  skip: value(false),
})
const timestamps = [
  '-infinity',
  'infinity',
  '4714-11-24 00:00:00 BC',
  '4001-03-01 12:34:56.789012 BC',
  '0101-03-01 12:34:56.789012 BC',
  '0010-03-01 12:34:56.789012 BC',
  '0001-03-01 12:34:56.789012 BC',
  '0001-03-01 12:34:56.789012',
  '1900-03-01 12:34:56.789012',
  '1969-12-31 23:59:59.999999',
  '1970-01-01 00:00:00',
  '1970-01-01 00:00:00.000001',
  '1999-12-31 23:59:59.999999',
  '2000-01-01 00:00:00',
  '2000-01-01 00:00:00.000001',
  '2000-01-01 00:00:00.000864',
  '2000-01-01 00:00:00.000865',
  '2000-01-01 00:00:00.009999',
  '2000-01-01 00:00:00.010000',
  '2000-01-01 00:00:08.649999',
  '2000-01-01 00:00:08.650000',
  '2000-01-01 00:01:39.999999',
  '2000-01-01 00:01:40',
  '2000-01-01 12:00:00',
  '2000-02-29 12:34:56.789012',
  '2019-12-30 12:34:56.789012',
  '2021-01-01 12:34:56.789012',
  '2024-02-29 23:59:59.999999',
  '294276-12-31 23:59:59.123449',
  '294276-12-31 23:59:59.123450',
  '294276-12-31 23:59:59.123451',
  '294276-12-31 23:59:59.999949',
  '294276-12-31 23:59:59.999950',
  '294276-12-31 23:59:59.999951',
  '294276-12-31 23:59:59.999999',
  null,
]

describe('legacy timestamp field extraction CHECKs', () => {
  it('matches exact PostgreSQL float bits for field aliases, BC calendars, ISO years, fractional days, epoch overflow, infinities and lazy branches', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'pgsid-timestamp-legacy-'))
    let pg = await PGlite.create()
    try {
      expect(names).toHaveLength(1)
      expect(fn).toMatchObject({
        name: 'date_part',
        args: ['pg_catalog.text', 'pg_catalog."timestamp"'],
        result: 'pg_catalog.float8',
        strict: true,
        volatility: 'i',
      })
      await pg.exec(`CREATE TABLE timestamp_field_checks(unit_name text, local_time timestamp, recorded float8, recorded_bytes bytea,skip bool,
        ${Object.entries(expressions)
          .map(([name, sql]) => `CONSTRAINT ${name} CHECK (${sql})`)
          .join(',')})`)
      const catalog = await snapshotCatalog(pg)
      const table = catalog.tables.find((table) => table.name === 'timestamp_field_checks')!
      // The server clips each unit to its identifier byte limit, which PGlite's build leaves at 63;
      // planning computes constants under the settings the group runs under.
      const unitContext = { maxIdentifierBytes: 63 } as const
      const prepared = Object.entries(expressions).flatMap(([name, sql]) =>
        ['raw', 'stored'].map((form) => {
          const constraint =
            form === 'raw'
              ? { name, type: 'check' as const, definition: `CHECK (${sql})` }
              : table.constraints.find((item) => item.name === name)!
          const plan = lowerTableCheck(
            table,
            constraint,
            [],
            catalog.domains,
            'stored',
            [],
            undefined,
            undefined,
            unitContext,
          )!
          expect(plan.expression.kind, name + '_' + form).not.toBe('uncertain')
          return {
            expression: plan.expression,
            identity: {
              schema: 'public',
              kind: 'table' as const,
              owner: table.name,
              constraint: name + '_' + form,
            },
          }
        }),
      )
      const group = prepareCheckRustGroup(prepared, unitContext)
      expect(group.checks.every((check) => check.kind === 'supported')).toBe(true)
      const fixtures: { name: string; row: Row; expected: Outcome }[] = []
      const record = (
        row: Row,
        expected: Outcome,
        checks: readonly string[] = Object.keys(expressions),
      ) => {
        for (const name of checks)
          for (const form of ['raw', 'stored'])
            fixtures.push({ name: name + '_' + form, row: { ...row }, expected })
      }
      for (const microseconds of [9222425352054775806n, 9222425352054775807n, 9222425352054775808n])
        timestamps.push(
          (
            await pg.query<{ value: string }>(
              "SELECT (timestamp '2000-01-01' + ($1 || ' microseconds')::interval)::text value",
              [String(microseconds)],
            )
          ).rows[0]!.value,
        )
      const fractionalSamples = new Set<string>()
      let seed = 0x5e21a3f7
      for (let index = 0; index < 256; index++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
        const timestamp = `2000-01-01 12:34:${(seed % 60).toString().padStart(2, '0')}.${(seed % 1000000).toString().padStart(6, '0')}`
        fractionalSamples.add(timestamp)
        timestamps.push(timestamp)
      }
      const encoded = new Map<string | null, bigint | null>()
      for (const timestamp of timestamps)
        encoded.set(
          timestamp,
          wire(
            (
              await pg.query<{ value: string | null }>(
                "SELECT encode(timestamp_send($1::timestamp),'hex') value",
                [timestamp],
              )
            ).rows[0]!.value,
          ),
        )
      const sources = ['temporal_fields', 'temporal_extract'].map((name) =>
        readFileSync(`crates/check-evaluator/src/operations/pg_catalog/${name}.rs`, 'utf8'),
      )
      const keys = sources.flatMap((source) =>
        [
          .../const TEMPORAL_(?:UNIT|EXTRACT)_KEYS[^=]*= &\[([\s\S]*?)\];/u
            .exec(source)![1]!
            .matchAll(/"([^"]*)"/gu),
        ].map((match) => match[1]!),
      )
      expect(keys).toHaveLength(78)
      const units = [
        ...keys,
        ...keys.map((key) => key.toUpperCase()),
        'microsecondsextra',
        'millisecondsextra',
        'timezone_hour',
        'timezone_minute',
        'bogus',
        ' year',
        'year ',
        null,
      ]
      let count = 0
      for (const unit of units)
        for (const timestamp of timestamps) {
          if (
            timestamp !== null &&
            fractionalSamples.has(timestamp) &&
            !['milliseconds', 'second', 'julian', 'epoch'].includes(unit ?? '')
          )
            continue
          if (count > 0 && count % 500 === 0) {
            await pg.close()
            pg = await PGlite.create()
          }
          count++
          const row = defaults()
          row.unit_name = value(unit)
          row.local_time = value(encoded.get(timestamp)!)
          let result: { value: string | null; bytes: string | null }
          try {
            result = (
              await pg.query<{ value: string | null; bytes: string | null }>(
                "SELECT encode(float8send(value),'hex') value, encode(float8send(value),'hex') bytes FROM (SELECT pg_catalog.date_part($1::text,$2::timestamp) value) result",
                [unit, timestamp],
              )
            ).rows[0]!
          } catch (failure) {
            const state = (failure as { code: string }).code
            expect(['22023', '0A000'], `${unit}/${timestamp}`).toContain(state)
            record(row, error(state))
            continue
          }
          row.recorded = value(wire(result.value))
          row.recorded_bytes = value(result.bytes)
          record(row, { kind: result.value === null ? 'Null' : 'True' })
          if (result.value !== null) {
            row.recorded = value(
              result.value === '0000000000000000' || result.value === '8000000000000000'
                ? 4607182418800017408n
                : 0n,
            )
            row.recorded_bytes = value(result.bytes === '00' ? '01' : '00')
            record(row, { kind: 'False' })
          }
        }
      for (const name of ['unit_name', 'local_time']) {
        for (const state of [{ kind: 'Null' }, { kind: 'Unknown' }, error('22003')] as Input[])
          record({ ...defaults(), [name]: state }, state as Outcome)
        record(
          { ...defaults(), [name]: error('22003'), recorded: error('22012'), skip: value(true) },
          { kind: 'True' },
          ['skipped'],
        )
      }
      record(
        { ...defaults(), unit_name: { kind: 'Unknown' }, local_time: error('22012') },
        error('22012'),
      )
      record(
        { ...defaults(), unit_name: error('22003'), local_time: error('22012') },
        error('22003'),
      )
      await runCheckParity(
        directory,
        'pgsid-timestamp-field-legacy',
        group,
        prepared.map((item) => item.identity.constraint),
        fixtures,
      )
    } finally {
      await pg.close()
      await rm(directory, { recursive: true, force: true })
    }
  }, 600_000)
})
