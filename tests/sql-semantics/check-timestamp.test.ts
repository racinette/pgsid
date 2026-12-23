import { strictestDiagnostics } from '../support/strictest-typescript.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { writeGoModule } from '../support/go-module.js'
import { PGlite } from '@electric-sql/pglite'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import type { CatalogSnapshot, TableInfo } from '../../src/catalog/types.js'
import { lowerTableCheck, lowerDomainCheck } from '../../src/sql-semantics/catalog-checks.js'
import { prepareCheckRustGroup } from '../../src/codegen/shared/check-rust-source.js'
import { builtinCallables } from '../../src/postgres/builtins/inventory.js'
import {
  runCheckParity,
  type Row,
  type Input,
  type Outcome,
} from '../../tools/check-rust/parity.js'
import { renderTypescriptSchemaCheckArtifacts } from '../support/declared-settings.js'
import { checkTypescriptArtifacts } from '../../src/codegen/shared/check-rust-transpile.js'
import { renderGoSchemaArtifactsUnder } from '../support/declared-settings.js'
import { renderTypescriptSchemaArtifacts } from '../../src/codegen/typescript/schema.js'
import { parseConfigString } from '../../src/config/loader.js'
import { renderGoCheckTests, type GoCheckCase } from './check-codegen.js'
import { zoneFilesDecide } from './check-declared-temporal-input.js'
import { evaluating } from './check-evaluations.js'
import { publicValueConstructors } from './public-value-constructors.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'

const run = promisify(execFile)
const lookupContext = {
  timeZone: 'UTC',
  timeZoneAbbreviations: 'Default' as const,
  maxIdentifierBytes: 63,
  serverEncoding: 'UTF8' as const,
}
const supported: Record<string, string> = {
  equal: 'a = b',
  unequal: 'a <> b',
  less: 'a < b',
  less_equal: 'a <= b',
  greater: 'a > b',
  greater_equal: 'a >= b',
  baseline_literal: "a >= TIMESTAMP '2000-01-01'",
  ignored_offset_literal: "a = TIMESTAMP '2000-01-01 00:00:00+01'",
  infinity: "a < 'infinity'::timestamp",
  negative_infinity: "a > '-infinity'::timestamp",
  membership: 'a IN (b, NULL)',
  between: 'a BETWEEN b AND b',
  simple_case: 'CASE a WHEN NULL THEN false WHEN b THEN flag ELSE NULL END',
  scalar_case: '(CASE WHEN flag THEN a ELSE b END) = b',
  scalar_null: '(CASE WHEN flag THEN a END) IS NULL',
  null_test: 'a IS NULL',
  to_utc: "(a AT TIME ZONE 'UTC') = instant",
  from_utc: "(instant AT TIME ZONE 'UTC') = a",
  timestamp_roundtrip: "timezone('uTc', timezone('utc', a)) = a",
  instant_roundtrip: "timezone('UTC', timezone('UTC', instant)) = instant",
  zone_to_utc: 'timezone(zone, a) = instant',
  zone_from_utc: 'timezone(zone, instant) = a',
  utc_case: "(CASE WHEN flag THEN timezone('UTC', instant) ELSE b END) = b",
  utc_null: "timezone('UTC', a) IS NULL",
}
for (const fn of builtinCallables())
  if (
    fn.kind === 'function' &&
    fn.args.length === 2 &&
    fn.args.every((type) => type === 'pg_catalog."timestamp"') &&
    fn.result === 'pg_catalog.bool'
  )
    supported['direct_' + fn.name] = `pg_catalog.${fn.name}(a,b)`
const dates = [
  null,
  '-infinity',
  '4714-11-24 00:00:00 BC',
  '0044-03-15 12:00:00 BC',
  '1970-01-01 00:00:00',
  '1999-12-31 23:59:59.999999',
  '2000-01-01 00:00:00',
  '2000-01-01 00:00:00.000001',
  '2285-06-04 23:47:34.740992',
  '2285-06-04 23:47:34.740993',
  '294276-12-31 23:59:59.999999',
  'infinity',
]
const value = (value: bigint | boolean | string | null): Input =>
  value === null ? { kind: 'Null' } : { kind: 'Value', value }
const outcome = (value: boolean | null): Outcome => ({
  kind: value === null ? 'Null' : value ? 'True' : 'False',
})

describe('portable Rust CHECK timestamp and timezone offsets', () => {
  let pg: PGlite
  let directory: string
  let catalog: CatalogSnapshot
  let table: TableInfo
  const microseconds = new Map<string | null, bigint | null>()
  beforeAll(async () => {
    pg = await PGlite.create()
    directory = await mkdtemp(join(tmpdir(), 'pgsid-check-timestamp-'))
    // Its TypeScript files are ES modules under nodenext.
    await writeFile(join(directory, 'package.json'), '{"type":"module"}\n')
    await pg.exec(`CREATE DOMAIN local_time AS timestamp;
      CREATE DOMAIN nested_local_time AS local_time;
      CREATE DOMAIN valid_local_time AS timestamp CHECK (timezone('UTC', VALUE) >= TIMESTAMPTZ '2000-01-01 00:00:00Z');
      CREATE TABLE timestamp_checks (a timestamp, b nested_local_time, instant timestamptz, zone text, flag bool,
        ${Object.entries(supported)
          .map(([name, sql]) => `CONSTRAINT "${name}" CHECK (${sql})`)
          .join(',')});
      CREATE TABLE utc_agreement (local_at nested_local_time, instant_at timestamptz,
        CONSTRAINT agreement CHECK (timezone('UTC',local_at) = instant_at));
      CREATE TABLE fixed_agreement (local_at timestamp, instant_at timestamptz, zone text, active bool,
        CONSTRAINT agreement CHECK (CASE WHEN active THEN timezone(zone,local_at) = instant_at ELSE true END));`)
    catalog = await snapshotCatalog(pg)
    table = catalog.tables.find((table) => table.name === 'timestamp_checks')!
    for (const date of dates) {
      const hex = (
        await pg.query<{ binary: string | null }>(
          "SELECT encode(timestamp_send($1::timestamp), 'hex') AS binary",
          [date],
        )
      ).rows[0]!.binary
      microseconds.set(date, hex === null ? null : Buffer.from(hex, 'hex').readBigInt64BE())
    }
  })
  afterAll(async () => {
    if (pg && !pg.closed) await pg.close()
    if (directory) await rm(directory, { recursive: true, force: true })
  })
  const bind = (sql: string) =>
    lowerTableCheck(
      table,
      { name: 'probe', type: 'check', definition: `CHECK (${sql})` },
      [],
      catalog.domains,
    )!.expression

  it('matches PGlite in Rust, Go, and TypeScript with declared timezone lookup facts', async () => {
    const names = Object.keys(supported)
    const domain = catalog.domains.find((domain) => domain.name === 'valid_local_time')!
    const group = prepareCheckRustGroup(
      [
        ...names.map((name) => ({
          expression: lowerTableCheck(
            table,
            table.constraints.find((constraint) => constraint.name === name)!,
            [],
            catalog.domains,
          )!.expression,
          identity: {
            schema: 'public',
            kind: 'table' as const,
            owner: table.name,
            constraint: name,
          },
        })),
        {
          expression: lowerDomainCheck(domain, domain.checks[0]!)!.expression,
          identity: {
            schema: 'public',
            kind: 'domain',
            owner: domain.name,
            constraint: domain.checks[0]!.name,
          },
        },
        {
          expression: bind("timezone(INTERVAL '1 hour',a) = instant"),
          identity: {
            schema: 'public',
            kind: 'table' as const,
            owner: table.name,
            constraint: 'fixed_interval_zone',
          },
        },
        ...[
          "a > 'now'::timestamp",
          'a::timestamptz = instant',
          'instant::timestamp = a',
          "a = '2000-01-01 00:00:00'::timestamp(3)",
        ].map((sql, index) => ({
          expression: bind(sql),
          identity: {
            schema: 'public',
            kind: 'table' as const,
            owner: table.name,
            constraint: 'unsupported_' + index,
          },
        })),
      ],
      lookupContext,
    )
    for (const [index, item] of group.checks.slice(0, names.length + 2).entries())
      expect(item.kind, names[index] ?? 'domain').toBe('supported')
    const fixtures: { name: string; row: Row; expected: Outcome }[] = []
    for (const session of ['UTC', 'America/New_York', 'Asia/Tokyo']) {
      await pg.exec(`SET timezone = '${session}'`)
      for (const a of dates)
        for (const b of dates) {
          const row: Row = {
            a: value(microseconds.get(a)!),
            b: value(microseconds.get(b)!),
            instant: value(microseconds.get(a)!),
            zone: value('UTC'),
            flag: value(a !== null),
          }
          const result = (
            await pg.query<Record<string, boolean | null>>(
              `SELECT ${names.map((name) => `(${supported[name]}) AS "${name}"`).join(',')}
          FROM (SELECT $1::timestamp a, $2::timestamp b, timezone('UTC', $1::timestamp) instant,
          'UTC'::text zone, $3::bool flag) candidate`,
              [a, b, a !== null],
            )
          ).rows[0]!
          for (const name of names) fixtures.push({ name, row, expected: outcome(result[name]!) })
        }
      for (const date of dates) {
        let expected: Outcome
        try {
          expected = outcome(
            (
              await pg.query<{ value: boolean | null }>(
                "SELECT timezone(INTERVAL '1 hour',$1::timestamp) = timezone('UTC',$1::timestamp) AS value",
                [date],
              )
            ).rows[0]!.value,
          )
        } catch (error) {
          expect((error as { code: string }).code).toBe('22008')
          expected = { kind: 'Error', value: { state: parseInt('22008', 36) } }
        }
        fixtures.push({
          name: 'fixed_interval_zone',
          row: { a: value(microseconds.get(date)!), instant: value(microseconds.get(date)!) },
          expected,
        })
      }
    }
    for (const date of dates) {
      const result = (
        await pg.query<{ value: boolean | null }>(
          "SELECT timezone('UTC',$1::timestamp) >= TIMESTAMPTZ '2000-01-01 00:00:00Z' AS value",
          [date],
        )
      ).rows[0]!.value
      fixtures.push({
        name: 'domain',
        row: { value: value(microseconds.get(date)!) },
        expected: outcome(result),
      })
    }
    for (const zone of ['UTC', 'utc', 'uTc', 'Europe/Paris', 'not-a-zone', ' UTC ', null])
      for (const date of [null, '-infinity', '2000-01-01 00:00:00.000001', 'infinity']) {
        const micros = microseconds.get(date)!
        const row: Row = { a: value(micros), instant: value(micros), zone: value(zone) }
        const definite =
          zone === null ||
          date === null ||
          date === '-infinity' ||
          date === 'infinity' ||
          zone === 'Europe/Paris' ||
          zone.toLowerCase() === 'utc'
        let expected: Outcome = { kind: 'Unknown' }
        if (definite)
          try {
            expected = outcome(
              (
                await pg.query<{ value: boolean | null }>(
                  "SELECT timezone($1,$2::timestamp) = timezone('UTC',$2::timestamp) AS value",
                  [zone, date],
                )
              ).rows[0]!.value,
            )
          } catch (exception) {
            expected = {
              kind: 'Error',
              value: { state: Number.parseInt((exception as { code: string }).code, 36) },
            }
          }
        for (const name of ['zone_to_utc', 'zone_from_utc']) fixtures.push({ name, row, expected })
      }
    const fixedZones = [
      'UTC',
      'GMT',
      'uTc+2',
      'gmt-02:30',
      'UTC0',
      'GMT-0',
      '0',
      '+0',
      '-0',
      '2',
      '+02',
      '-02',
      '+02:30',
      '-02:30:45',
      'UTC+002:003:004',
      'GMT24',
      '+167:59:60',
      '-167:59:60',
      'UTC1:59:60',
      '',
      '+',
      '-',
      'UTC+',
      '+168',
      'UTC0230',
      'GMT1:60',
      'UTC1:59:61',
      'UTC1:',
      'UTC1::',
      'UTC1:2:',
      'UTC--2',
    ]
    const filesDecide = await zoneFilesDecide(pg, true)
    for (const session of ['UTC', 'America/New_York', 'Asia/Tokyo']) {
      await pg.exec(`SET timezone = '${session}'`)
      for (const zone of fixedZones)
        for (const date of dates)
          for (const name of ['zone_to_utc', 'zone_from_utc']) {
            const toInstant = name === 'zone_to_utc'
            let converted: bigint | null = null
            let expected: Outcome = { kind: 'True' }
            try {
              const binary = (
                await pg.query<{ binary: string | null }>(
                  toInstant
                    ? "SELECT encode(timestamptz_send(timezone($1,$2::timestamp)), 'hex') AS binary"
                    : "SELECT encode(timestamp_send(timezone($1,timezone('UTC',$2::timestamp))), 'hex') AS binary",
                  [zone, date],
                )
              ).rows[0]!.binary
              converted = binary === null ? null : Buffer.from(binary, 'hex').readBigInt64BE()
              if (converted === null) expected = { kind: 'Null' }
            } catch (error) {
              const state = (error as { code: string }).code
              expect(['22008', '22023']).toContain(state)
              expected = { kind: 'Error', value: { state: Number.parseInt(state, 36) } }
            }
            const row: Row = {
              a: value(toInstant ? microseconds.get(date)! : converted),
              instant: value(toInstant ? converted : microseconds.get(date)!),
              zone: value(zone),
            }
            // An infinite timestamp is returned before the zone is looked up.
            const decides =
              filesDecide(zone) && date !== null && date !== 'infinity' && date !== '-infinity'
            fixtures.push({ name, row, expected: decides ? { kind: 'Unknown' } : expected })
            if (
              !decides &&
              expected.kind === 'True' &&
              converted !== null &&
              converted !== -9223372036854775808n &&
              converted !== 9223372036854775807n
            ) {
              fixtures.push({
                name,
                row: {
                  ...row,
                  [toInstant ? 'instant' : 'a']: value(
                    converted === 9223371331199999999n ? converted - 1n : converted + 1n,
                  ),
                },
                expected: { kind: 'False' },
              })
            }
          }
    }
    for (const zone of [
      'EST',
      'UTC2DST',
      'UTC2FOO',
      'UTC:2',
      ' UTC+2',
      'UTC+2 ',
      '+1:02:03:04',
      '<+02>-2',
      'Z',
      'UTC' + '0'.repeat(129),
    ]) {
      for (const name of ['zone_to_utc', 'zone_from_utc']) {
        const unresolved = filesDecide(zone)
        const expected: Outcome = unresolved
          ? { kind: 'Unknown' }
          : outcome(
              (
                await pg.query<{ value: boolean }>(
                  name === 'zone_to_utc'
                    ? "SELECT timezone($1,timestamp '2000-01-01')=timestamptz '2000-01-01 00:00+00' value"
                    : "SELECT timezone($1,timestamptz '2000-01-01 00:00+00')=timestamp '2000-01-01' value",
                  [zone],
                )
              ).rows[0]!.value,
            )
        fixtures.push({
          name,
          row: { a: value(0n), instant: value(0n), zone: value(zone) },
          expected,
        })
      }
    }
    const unknown: Row = Object.fromEntries(
      table.columns.map((column) => [column.name, { kind: 'Unknown' }]),
    )
    const error: Input = { kind: 'Error', value: { state: Number.parseInt('22008', 36) } }
    const zoneError: Input = { kind: 'Error', value: { state: Number.parseInt('22009', 36) } }
    for (const name of ['equal', 'less', 'zone_to_utc', 'zone_from_utc']) {
      fixtures.push({ name, row: unknown, expected: { kind: 'Unknown' } })
      fixtures.push({ name, row: { ...unknown, a: error, instant: error }, expected: error })
    }
    for (const name of ['zone_to_utc', 'zone_from_utc']) {
      fixtures.push({
        name,
        row: { ...unknown, a: error, instant: error, zone: zoneError },
        expected: zoneError,
      })
      fixtures.push({
        name,
        row: { ...unknown, a: value(9223372036854775807n), instant: value(9223372036854775807n) },
        expected: { kind: 'Unknown' },
      })
      fixtures.push({
        name,
        row: { ...unknown, a: { kind: 'Null' }, instant: { kind: 'Null' }, zone: value('UTC') },
        expected: { kind: 'Null' },
      })
    }
    for (const name of ['scalar_case', 'utc_case'])
      fixtures.push({
        name,
        row: { ...unknown, a: error, instant: error, b: value(0n), flag: value(false) },
        expected: { kind: 'True' },
      })
    for (const [payload, text] of [
      [-211813574400000000n, '4714-11-23 00:00:00 BC'],
      [9223371331200000000n, '294277-01-01 00:00:00.000000'],
    ] as const) {
      await expect(pg.query('SELECT $1::timestamp', [text])).rejects.toMatchObject({
        code: '22008',
      })
      await pg.exec("SET TimeZone='Etc/GMT+12'")
      const storedSql =
          payload < 0n
            ? "(('4714-11-24 00:00:00+00 BC'::timestamptz)::date)::timestamp"
            : "('294276-12-31 23:59:59.999999'::timestamp)::timestamp(0)",
        stored = (
          await pg.query<{ wire: string; equal: boolean }>(
            `SELECT encode(timestamp_send(${storedSql}),'hex') wire,(${storedSql})=timestamp '2000-01-01' equal`,
          )
        ).rows[0]!
      expect(Buffer.from(stored.wire, 'hex').readBigInt64BE()).toBe(payload)
      fixtures.push({
        name: 'equal',
        row: { a: value(payload), b: value(0n) },
        expected: outcome(stored.equal),
      })
    }
    const unsupported = group.checks.slice(names.length + 2)
    for (const [index, check] of unsupported.entries())
      if (check.kind === 'supported')
        fixtures.push({
          name: 'unsupported_' + index,
          row: { a: value(0n), instant: value(0n) },
          expected:
            index === 1 || index === 2 || index === 3 ? { kind: 'True' } : { kind: 'Unknown' },
        })
    await runCheckParity(
      directory,
      'timestampchecks',
      { ...group, checks: group.checks.filter((check) => check.kind === 'supported') },
      [
        ...names,
        'domain',
        'fixed_interval_zone',
        ...unsupported.flatMap((check, index) =>
          check.kind === 'supported' ? ['unsupported_' + index] : [],
        ),
      ],
      fixtures,
    )
  }, 300_000)

  it('exposes portable timestamp inputs and fixed offsets through both public APIs', async () => {
    const agreement = catalog.tables.find((table) => table.name === 'utc_agreement')!
    const fixedAgreement = catalog.tables.find((table) => table.name === 'fixed_agreement')!
    const ts = renderTypescriptSchemaCheckArtifacts(
      [agreement, fixedAgreement],
      catalog.domains,
      catalog.domains,
      { executionContext: lookupContext },
    )
    await writeFile(join(directory, 'checks.ts'), ts.checks)
    for (const artifact of checkTypescriptArtifacts(ts.rustFiles!)) {
      const path = join(directory, 'checks-rust', artifact.path)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, artifact.content)
    }
    await run('node_modules/.bin/tsc', [
      '--strict',
      '--skipLibCheck',
      '--target',
      'es2022',
      '--module',
      'nodenext',
      '--moduleResolution',
      'nodenext',
      '--outDir',
      join(directory, 'js'),
      join(directory, 'checks.ts'),
    ])
    const runtime = await import(typescriptRuntimeModule('evaluator/checkruntime/runtime'))
    const {
      evaluatePublicUtcAgreementChecks: evaluate,
      evaluatePublicValidLocalTimeDomainChecks: evaluateDomain,
      evaluatePublicFixedAgreementChecks: evaluateFixed,
    } = evaluating(await import(pathToFileURL(join(directory, 'js/checks.js')).href))
    // Public timestamps as PostgreSQL stores them: microseconds from the Unix epoch, a wall-clock
    // reading for timestamp and an instant for timestamptz, read from the binary send form
    // (extract(epoch) rounds near the end of the range), or an infinity.
    const constructors = await publicValueConstructors()
    const publicStamp = async (
      sql: string,
      parameters: unknown[],
      type: 'timestamp' | 'timestamptz',
    ): Promise<unknown> => {
      const { wire, sign } = (
        await pg.query<{ wire: string | null; sign: number | null }>(
          `SELECT CASE WHEN isfinite(v) THEN encode(${type}_send(v),'hex') END AS wire,
             CASE WHEN v = 'infinity' THEN 1 WHEN v = '-infinity' THEN -1 END AS sign
           FROM (SELECT ${sql} AS v) value`,
          parameters,
        )
      ).rows[0]!
      return sign !== null
        ? constructors[type](sign > 0 ? 'infinity' : '-infinity')
        : wire === null
          ? null
          : constructors[type](Buffer.from(wire, 'hex').readBigInt64BE() + 946684800000000n)
    }
    const cases: GoCheckCase[] = []
    for (const [local, instant] of [
      [null, null],
      ['2000-01-01 00:00:00', '2000-01-01 00:00:00'],
      ['1999-12-31 23:59:59.999999', '2000-01-01 00:00:00'],
      ['2285-06-04 23:47:34.740992', '2285-06-04 23:47:34.740993'],
      ['infinity', 'infinity'],
      ['-infinity', 'infinity'],
    ] as const) {
      await pg.exec('BEGIN')
      let accepted = true
      try {
        await pg.query("INSERT INTO utc_agreement VALUES ($1,timezone('UTC',$2::timestamp))", [
          local,
          instant,
        ])
      } catch (error) {
        expect((error as { code: string }).code).toBe('23514')
        accepted = false
      } finally {
        await pg.exec('ROLLBACK')
      }
      const row = { local_at: microseconds.get(local), instant_at: microseconds.get(instant) }
      const results = evaluate({
        local_at: await publicStamp('$1::timestamp', [local], 'timestamp'),
        instant_at: await publicStamp("timezone('UTC',$1::timestamp)", [instant], 'timestamptz'),
      })
      expect(results[0].result).toEqual({
        ok: true,
        value: local === null || instant === null ? null : accepted,
      })
      cases.push({
        name: `${local} / ${instant}`,
        table: agreement,
        row,
        timestampColumns: ['local_at'],
        timestamptzColumns: ['instant_at'],
        results,
      })
    }
    const filesDecide = await zoneFilesDecide(pg, true)
    for (const [zone, local, instant, active] of [
      ['UTC+2', 0n, 7200000000n, true],
      ['-02:30:45', 1n, -9044999999n, true],
      ['GMT24', 0n, 86400000001n, true],
      ['+168', 0n, 0n, true],
      ['UTC1:60', 0n, 0n, true],
      ['-1', -211813488000000000n, 0n, true],
      ['+1', 9223371331199999999n, 0n, true],
      ['UTC2DST', 0n, 0n, true],
      ['UTC+', 9223372036854775807n, 9223372036854775807n, true],
      ['UTC+', -9223372036854775808n, -9223372036854775808n, true],
      ['UTC+', null, 0n, true],
      [null, 0n, 0n, true],
      ['+168', 0n, 0n, false],
    ] as const) {
      const row = { zone, local_at: local, instant_at: instant, active }
      const inputSql = (kind: 'timestamp' | 'timestamptz', micros: bigint | null): string =>
        micros === null
          ? `NULL::${kind}`
          : micros === 9223372036854775807n
            ? `'infinity'::${kind}`
            : micros === -9223372036854775808n
              ? `'-infinity'::${kind}`
              : `${kind} '2000-01-01 00:00:00${kind === 'timestamptz' ? 'Z' : ''}' + INTERVAL '${micros} microseconds'`
      const wrapped = {
        ...row,
        local_at: await publicStamp(inputSql('timestamp', local), [], 'timestamp'),
        instant_at: await publicStamp(inputSql('timestamptz', instant), [], 'timestamptz'),
      }
      await pg.exec('BEGIN')
      let sqlstate: string | undefined
      try {
        await pg.query(
          `INSERT INTO fixed_agreement VALUES (${inputSql('timestamp', local)},
          ${inputSql('timestamptz', instant)},$1,$2)`,
          [zone, active],
        )
      } catch (error) {
        sqlstate = (error as { code: string }).code
      } finally {
        await pg.exec('ROLLBACK')
      }
      // The deployment's zone files decide a name the bundled data lack; an infinite or NULL time
      // is returned before the name is looked up.
      const decides =
        active &&
        zone !== null &&
        local !== null &&
        local !== 9223372036854775807n &&
        local !== -9223372036854775808n &&
        filesDecide(zone)
      const result: GoCheckCase['results'][number]['result'] = decides
        ? { ok: false, error: expect.objectContaining({ kind: 'database' }) }
        : sqlstate && sqlstate !== '23514'
          ? { ok: false, error: expect.objectContaining({ kind: 'sql', code: sqlstate }) }
          : {
              ok: true,
              value: active && (zone === null || local === null) ? null : sqlstate !== '23514',
            }
      expect(evaluateFixed(wrapped)[0].result).toEqual(result)
      cases.push({
        name: `${zone} / ${local} / ${instant} / ${active}`,
        table: fixedAgreement,
        row,
        timestampColumns: ['local_at'],
        timestamptzColumns: ['instant_at'],
        results: [{ constraint: 'agreement', result }],
      })
    }
    expect(evaluate({})[0].result).toEqual({
      ok: false,
      error: expect.objectContaining({ kind: 'database' }),
    })
    const epoch2000 = await publicStamp("TIMESTAMPTZ '2000-01-01 00:00:00Z'", [], 'timestamptz')
    for (const invalid of [
      new Date(),
      0n,
      '2000-01-01',
      { kind: 'Value', value: 0 },
      { kind: 'Value', value: 9223372036854775808n },
      // Well-formed internal payloads are no longer public values either.
      { kind: 'Value', value: 0n },
      { kind: 'Null' },
      { kind: 'Unknown' },
      runtime.makeTimestampValue(0n),
      constructors.date('2000-01-01'),
      constructors.timestamptz(0n),
    ])
      expect(() => evaluate({ local_at: invalid, instant_at: epoch2000 })).toThrow(TypeError)
    // The server holds the first reading past the range its input reads and a few days before it,
    // and refuses each as an input: a check reading it fails with the server's error for its text.
    for (const [count, text] of [
      [9223371331200000000n, '294277-01-01 00:00:00.000000'],
      [-211813488000000001n, '4714-11-23 23:59:59.999999 BC'],
    ] as const) {
      const refused = await pg.query('SELECT $1::text::timestamp', [text]).then(
        () => undefined,
        ({ code, message }: { code: string; message: string }) => ({ kind: 'sql', code, message }),
      )
      expect(refused).toMatchObject({ code: '22008' })
      expect(
        evaluate({
          local_at: constructors.timestamp(count + 946684800000000n),
          instant_at: epoch2000,
        }).map(({ result }: { result: unknown }) => result),
      ).toEqual([{ ok: false, error: refused }])
    }
    expect(
      evaluateDomain({
        value: await publicStamp(
          "TIMESTAMP '2000-01-01 00:00:00' - INTERVAL '1 microsecond'",
          [],
          'timestamp',
        ),
      })[0].result,
    ).toEqual({ ok: true, value: false })
    for (const nulls of ['structs']) {
      const root = join(directory, nulls)
      await mkdir(root)
      const config = parseConfigString(
        `migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    go:\n      schema: { outDir: schema }\n`,
      )
      const generated = renderGoSchemaArtifactsUnder({
        timeZone: 'UTC',
        timeZoneAbbreviations: 'Default',
        maxIdentifierBytes: 63,
        serverEncoding: 'UTF8',
      })(catalog, config, {}, join(root, 'schema'), 'timestampchecks/schema')
      expect(generated.diagnostics).toEqual([])
      for (const artifact of generated.artifacts) {
        await mkdir(dirname(artifact.path), { recursive: true })
        await writeFile(artifact.path, artifact.content)
      }
      await writeGoModule(root, 'timestampchecks')
      await writeFile(
        join(root, 'go.sum'),
        await readFile('tests/fixtures/codegen/project/go.sum', 'utf8'),
      )
      await writeFile(
        join(root, 'schema/public/checks_test.go'),
        renderGoCheckTests('public', cases, {
          values: 'github.com/racinette/pgsid/go',
          dateRuntime: 'github.com/racinette/pgsid/go/checkruntime',
        }),
      )
      await run('go', ['test', '-mod=mod', './...'], {
        cwd: root,
        env: process.env,
      }).catch((error: { stdout: string; stderr: string }) => {
        throw new Error(error.stdout + error.stderr, { cause: error })
      })
    }
    const root = join(directory, 'typed')
    const generated = renderTypescriptSchemaArtifacts(
      catalog,
      parseConfigString(
        'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    typescript:\n      schema: { outDir: schema }\n',
      ),
      {},
      join(root, 'schema'),
    )
    expect(generated.diagnostics).toEqual([])
    for (const artifact of generated.artifacts) {
      await mkdir(dirname(artifact.path), { recursive: true })
      await writeFile(artifact.path, artifact.content)
    }
    await writeFile(
      join(root, 'consumer.ts'),
      `import { evaluatePublicUtcAgreementChecks, evaluatePublicValidLocalTimeDomainChecks } from './schema/public/checks.js'
import type { NestedLocalTime, ValidLocalTime } from './schema/public/domains.js'
import * as pg from '@pgsid/runtime/pg'
const reading = pg.must(pg.timestamp(1970, 1, 1))
const instant = pg.must(pg.timestamptzFromEpochMicroseconds(0n))
evaluatePublicUtcAgreementChecks({}, { local_at: reading as NestedLocalTime, instant_at: instant })
evaluatePublicUtcAgreementChecks({}, { local_at: null, instant_at: pg.timestamptzInfinity })
evaluatePublicValidLocalTimeDomainChecks({}, { value: reading as ValidLocalTime })
// @ts-expect-error native date objects require caller conversion
evaluatePublicUtcAgreementChecks({}, { local_at: new Date() })
// @ts-expect-error an instant is not a wall-clock timestamp
evaluatePublicUtcAgreementChecks({}, { instant_at: reading })
// @ts-expect-error a wall-clock timestamp is not an instant
evaluatePublicUtcAgreementChecks({}, { local_at: instant })
`,
    )
    expect(strictestDiagnostics([join(root, 'consumer.ts')])).toEqual([])
  }, 300_000)
})
