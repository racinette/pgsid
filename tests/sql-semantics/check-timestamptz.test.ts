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
import { renderGoSchemaArtifacts } from '../support/declared-settings.js'
import { renderTypescriptSchemaArtifacts } from '../../src/codegen/typescript/schema.js'
import { parseConfigString } from '../../src/config/loader.js'
import { renderGoCheckTests, type GoCheckCase } from './check-codegen.js'
import { internalCheckRows } from '../support/check-entries.js'
import { evaluating } from './check-evaluations.js'
import { publicValueConstructors } from './public-value-constructors.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'

const run = promisify(execFile)
const supported: Record<string, string> = {
  equal: 'a = b',
  unequal: 'a <> b',
  less: 'a < b',
  less_equal: 'a <= b',
  greater: 'a > b',
  greater_equal: 'a >= b',
  infinity: "a < 'infinity'::timestamptz",
  negative_infinity: "a > '-infinity'::timestamptz",
  membership: 'a IN (b, NULL)',
  between: 'a BETWEEN b AND b',
  simple_case: 'CASE a WHEN NULL THEN false WHEN b THEN flag ELSE NULL END',
  scalar_case: '(CASE WHEN flag THEN a ELSE b END) = b',
  null_test: 'a IS NULL',
  scalar_null: '(CASE WHEN flag THEN a END) IS NULL',
  nullable_case: '(CASE WHEN flag THEN a END) = b',
}
for (const fn of builtinCallables())
  if (
    fn.kind === 'function' &&
    fn.args.length === 2 &&
    fn.args.every((type) => type === 'pg_catalog.timestamptz') &&
    fn.result === 'pg_catalog.bool'
  )
    supported['direct_' + fn.name] = `pg_catalog.${fn.name}(a,b)`
const dates = [
  null,
  '-infinity',
  '4714-11-24 00:00:00+00 BC',
  '0044-03-15 12:00:00+00 BC',
  '1970-01-01 00:00:00+00',
  '1999-12-31 23:59:59.999999+00',
  '2000-01-01 00:00:00+00',
  '2000-01-01 00:00:00.000001+00',
  '2000-01-01 01:00:00+01',
  '1999-12-31 19:00:00-05',
  '2285-06-04 23:47:34.740992+00',
  '2285-06-04 23:47:34.740993+00',
  '294276-12-31 23:59:59.999999+00',
  'infinity',
]
const value = (value: bigint | boolean | null): Input =>
  value === null ? { kind: 'Null' } : { kind: 'Value', value }

describe('portable Rust CHECK timestamptz', () => {
  let pg: PGlite
  let directory: string
  let catalog: CatalogSnapshot
  let table: TableInfo
  const microseconds = new Map<string | null, bigint | null>()
  beforeAll(async () => {
    pg = await PGlite.create()
    directory = await mkdtemp(join(tmpdir(), 'pgsid-check-timestamptz-'))
    // Its TypeScript files are ES modules under nodenext.
    await writeFile(join(directory, 'package.json'), '{"type":"module"}\n')
    await pg.exec(
      `CREATE DOMAIN valid_instant AS timestamptz CHECK (VALUE > '-infinity'::timestamptz); CREATE DOMAIN instant AS timestamptz; CREATE DOMAIN nested_instant AS instant; CREATE TABLE timestamptz_checks (a timestamptz, b nested_instant, flag bool, ${Object.entries(
        supported,
      )
        .map(([name, sql]) => `CONSTRAINT "${name}" CHECK (${sql})`)
        .join(',')});`,
    )
    await pg.exec(`CREATE TABLE chronology_checks (
      started_at timestamptz, finished_at timestamptz, label text,
      CONSTRAINT chronology CHECK (finished_at IS NULL OR started_at IS NULL OR finished_at >= started_at)
    )`)
    await pg.exec(`CREATE TABLE typed_temporal_inputs (
      event_day date CHECK (event_day IS NOT NULL),
      occurred_at nested_instant CHECK (occurred_at > '-infinity'::timestamptz)
    )`)
    catalog = await snapshotCatalog(pg)
    table = catalog.tables.find((table) => table.name === 'timestamptz_checks')!
    for (const date of dates) {
      const hex = (
        await pg.query<{ binary: string | null }>(
          "SELECT encode(timestamptz_send($1::timestamptz), 'hex') AS binary",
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
  it('defers session-dependent timestamp, date and interval conversions', async () => {
    const sqls = ["a > '2000-01-01'::timestamp", 'a::date = b::date', "a + INTERVAL '1 day' > b"]
    const names = sqls.map((_, index) => `session_${index}`)
    const group = prepareCheckRustGroup(
      sqls.map((sql, index) => ({
        expression: bind(sql),
        identity: { schema: 'public', kind: 'table', owner: table.name, constraint: names[index]! },
      })),
    )
    for (const [index, check] of group.checks.entries())
      expect(check.kind, sqls[index]).toBe('supported')
    await mkdir(join(directory, 'session-deferral'))
    await runCheckParity(
      join(directory, 'session-deferral'),
      'timestamptzsessiondeferral',
      group,
      names,
      names.flatMap((name) =>
        [
          [0n, 3600000000n],
          [86400000000n, 0n],
        ].map(([a, b]) => ({
          name,
          row: { a: { kind: 'Value', value: a! }, b: { kind: 'Value', value: b! } },
          expected: { kind: 'Unknown' },
        })),
      ),
    )
  }, 120_000)
  it('preserves the PostgreSQL epoch, microseconds, boundaries, and infinities', () => {
    expect(microseconds.get('2000-01-01 00:00:00+00')).toBe(0n)
    expect(microseconds.get('1999-12-31 23:59:59.999999+00')).toBe(-1n)
    expect(microseconds.get('2000-01-01 00:00:00.000001+00')).toBe(1n)
    expect(microseconds.get('2000-01-01 01:00:00+01')).toBe(0n)
    expect(microseconds.get('1999-12-31 19:00:00-05')).toBe(0n)
    expect(microseconds.get('4714-11-24 00:00:00+00 BC')).toBe(-211813488000000000n)
    expect(microseconds.get('294276-12-31 23:59:59.999999+00')).toBe(9223371331199999999n)
    expect(microseconds.get('-infinity')).toBe(-9223372036854775808n)
    expect(microseconds.get('infinity')).toBe(9223372036854775807n)
  })
  it('matches PGlite through bound CHECKs, native Rust, Go, and TypeScript', async () => {
    const names = Object.keys(supported)
    const domain = catalog.domains.find((domain) => domain.name === 'valid_instant')!
    const group = prepareCheckRustGroup([
      ...names.map((name) => ({
        expression: lowerTableCheck(
          table,
          table.constraints.find((constraint) => constraint.name === name)!,
          [],
          catalog.domains,
        )!.expression,
        identity: { schema: 'public', kind: 'table' as const, owner: table.name, constraint: name },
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
    ])
    for (const [index, item] of group.checks.entries())
      expect(item.kind, names[index]).toBe('supported')
    const fixtures: { name: string; row: Row; expected: Outcome }[] = []
    for (const date of dates) {
      const result = (
        await pg.query<{ value: boolean | null }>(
          "SELECT $1::timestamptz > '-infinity'::timestamptz AS value",
          [date],
        )
      ).rows[0]!.value
      fixtures.push({
        name: 'domain',
        row: { value: value(microseconds.get(date)!) },
        expected: { kind: result === null ? 'Null' : result ? 'True' : 'False' },
      })
    }
    for (const a of dates)
      for (const b of dates) {
        const input = [a, b, a !== null]
        const row: Row = {
          a: value(microseconds.get(a)!),
          b: value(microseconds.get(b)!),
          flag: value(a !== null),
        }
        const result = (
          await pg.query<Record<string, boolean | null>>(
            `SELECT ${names.map((name) => `(${supported[name]}) AS "${name}"`).join(',')} FROM (SELECT $1::timestamptz a, $2::timestamptz b, $3::bool flag) candidate`,
            input,
          )
        ).rows[0]!
        for (const name of names)
          fixtures.push({
            name,
            row,
            expected: { kind: result[name] === null ? 'Null' : result[name] ? 'True' : 'False' },
          })
      }
    const unknown: Row = Object.fromEntries(
      table.columns.map((column) => [column.name, { kind: 'Unknown' }]),
    )
    const error: Input = { kind: 'Error', value: { state: Number.parseInt('22008', 36) } }
    for (const [payload, text] of [
      [-211813488000000001n, '4714-11-23 23:59:59.999999+00 BC'],
      [9223371331200000000n, '294277-01-01 00:00:00.000000+00'],
    ] as const) {
      await expect(pg.query('SELECT $1::timestamptz', [text])).rejects.toMatchObject({
        code: '22008',
      })
      // Text cannot admit the upper boundary, but precision rounding can store it.
      fixtures.push({
        name: 'equal',
        row: { a: value(payload), b: value(0n), flag: value(true) },
        expected: payload > 0n ? { kind: 'False' } : error,
      })
    }
    for (const name of ['equal', 'unequal', 'less', 'less_equal', 'greater', 'greater_equal']) {
      fixtures.push({ name, row: unknown, expected: { kind: 'Unknown' } })
      fixtures.push({
        name,
        row: { ...unknown, a: { kind: 'Null' }, b: { kind: 'Unknown' } },
        expected: { kind: 'Null' },
      })
      fixtures.push({ name, row: { ...unknown, a: { kind: 'Null' }, b: error }, expected: error })
      fixtures.push({
        name,
        row: { ...unknown, a: error, b: { kind: 'Unknown' } },
        expected: error,
      })
    }
    fixtures.push({
      name: 'scalar_case',
      row: { ...unknown, flag: value(false), b: value(0n) },
      expected: { kind: 'True' },
    })
    fixtures.push({
      name: 'scalar_case',
      row: { ...unknown, flag: value(false), a: error, b: value(0n) },
      expected: { kind: 'True' },
    })
    fixtures.push({
      name: 'scalar_null',
      row: { ...unknown, flag: value(false), a: error },
      expected: { kind: 'True' },
    })
    const literals = prepareCheckRustGroup(
      [
        ['named_zone_literal', "a > '2000-01-01 00:00:00 America/New_York'::timestamptz"],
        ['attached_zone_literal', "a > '2000-01-01+00'::timestamptz"],
      ].map(([constraint, sql]) => ({
        expression: bind(sql!),
        identity: { schema: 'public', kind: 'table', owner: table.name, constraint: constraint! },
      })),
    )
    const attached = (
      await pg.query<{ value: boolean }>(
        "SELECT '2000-01-01 00:00:00+00'::timestamptz > '2000-01-01+00'::timestamptz AS value",
      )
    ).rows[0]!.value
    // A literal is a constant the catalog holds, read once with the zone it names, which the
    // bundled data have.
    const named = (
      await pg.query<{ value: boolean }>(
        "SELECT '2000-01-01 00:00:00+00'::timestamptz > '2000-01-01 00:00:00 America/New_York'::timestamptz AS value",
      )
    ).rows[0]!.value
    const literalDirectory = join(directory, 'literal')
    await mkdir(literalDirectory)
    await runCheckParity(
      literalDirectory,
      'timestamptzliteral',
      literals,
      ['named_zone_literal', 'attached_zone_literal'],
      [
        {
          name: 'named_zone_literal',
          row: { a: value(0n) },
          expected: { kind: named ? 'True' : 'False' },
        },
        {
          name: 'attached_zone_literal',
          row: { a: value(0n) },
          expected: { kind: attached ? 'True' : 'False' },
        },
      ],
    )
    await runCheckParity(directory, 'timestamptzchecks', group, [...names, 'domain'], fixtures)
  }, 120_000)

  it('exposes portable wrappers through both public row APIs', async () => {
    const chronology = catalog.tables.find((table) => table.name === 'chronology_checks')!
    const ts = renderTypescriptSchemaCheckArtifacts([table, chronology], catalog.domains)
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
      evaluatePublicTimestamptzChecksChecks: evaluate,
      evaluatePublicValidInstantDomainChecks: evaluateDomain,
      evaluatePublicChronologyChecksChecks: evaluateChronology,
    } = evaluating(await import(pathToFileURL(join(directory, 'js/checks.js')).href))
    const runtimeEntries = await import(
      pathToFileURL(join(directory, 'js/checks-rust/checks.js')).href
    )
    const internal = internalCheckRows(ts.checks, runtimeEntries)
    const { date: calendarDay, timestamp, timestamptz } = await publicValueConstructors()
    // Public instants as PostgreSQL stores them: microseconds from the Unix epoch, read from the
    // binary send form (extract(epoch) rounds near the end of the range), or an infinity.
    const publicInstant = async (text: string | null): Promise<unknown> => {
      const { wire, sign } = (
        await pg.query<{ wire: string | null; sign: number | null }>(
          `SELECT CASE WHEN isfinite(v) THEN encode(timestamptz_send(v),'hex') END AS wire,
             CASE WHEN v = 'infinity' THEN 1 WHEN v = '-infinity' THEN -1 END AS sign
           FROM (SELECT $1::timestamptz AS v) value`,
          [text],
        )
      ).rows[0]!
      return sign !== null
        ? timestamptz(sign > 0 ? 'infinity' : '-infinity')
        : wire === null
          ? null
          : timestamptz(Buffer.from(wire, 'hex').readBigInt64BE() + 946684800000000n)
    }
    const epoch2000 = await publicInstant('2000-01-01 00:00:00+00')
    const cases: GoCheckCase[] = []
    for (const date of dates) {
      const row = { a: microseconds.get(date), b: 0n, flag: true }
      const wrapped = {
        ...row,
        a: await publicInstant(date),
        b: epoch2000,
      }
      const results = evaluate(wrapped).map(
        ({ constraint, result }: GoCheckCase['results'][number]) => ({ constraint, result }),
      )
      cases.push({ name: date ?? 'NULL', table, row, timestamptzColumns: ['a', 'b'], results })
      const oracle = (
        await pg.query<{ value: boolean | null }>(
          "SELECT $1::timestamptz > '-infinity'::timestamptz AS value",
          [date],
        )
      ).rows[0]!.value
      expect(evaluateDomain({ value: wrapped.a })[0].result).toEqual({ ok: true, value: oracle })
    }
    cases.push({
      name: 'missing',
      table,
      row: {},
      results: evaluate({}).map(({ constraint, result }: GoCheckCase['results'][number]) => ({
        constraint,
        result,
      })),
    })
    expect(() => evaluate({ a: new Date('2000-01-01'), b: epoch2000 })).toThrow(TypeError)
    for (const payload of [-211813488000000001n, 9223371331200000000n])
      expect(runtime.makeTimestamptzValue(payload)).toEqual({
        kind: 'Error',
        value: { state: Number.parseInt('22008', 36), message: 'timestamp out of range' },
      })
    for (const [start, finish, accepted] of [
      ['2000-01-01 00:00:00+00', '2000-01-01 00:00:00.000001+00', true],
      ['2000-01-01 00:00:00.000001+00', '2000-01-01 00:00:00+00', false],
      ['2000-01-01 01:00:00+01', '1999-12-31 19:00:00-05', true],
      ['2285-06-04 23:47:34.740993+00', '2285-06-04 23:47:34.740992+00', false],
      ['2000-01-01 00:00:00+00', null, true],
      [null, '2000-01-01 00:00:00+00', true],
      ['infinity', '2000-01-01 00:00:00+00', false],
    ] as const) {
      await pg.exec('BEGIN')
      let rejected = false
      try {
        await pg.query("INSERT INTO chronology_checks VALUES ($1,$2,'parity')", [start, finish])
      } catch (error) {
        expect((error as { code: string }).code).toBe('23514')
        rejected = true
      } finally {
        await pg.exec('ROLLBACK')
      }
      expect(!rejected).toBe(accepted)
      const results = evaluateChronology({
        started_at: await publicInstant(start),
        finished_at: await publicInstant(finish),
        label: 'parity',
      })
      expect(results[0].result).toEqual({ ok: true, value: accepted })
      cases.push({
        name: `chronology ${start} -> ${finish}`,
        table: chronology,
        row: {
          started_at: microseconds.get(start),
          finished_at: microseconds.get(finish),
          label: 'parity',
        },
        timestamptzColumns: ['started_at', 'finished_at'],
        results,
      })
    }
    for (const invalid of [
      0n,
      '2000-01-01',
      { kind: 'Value', value: 0 },
      { kind: 'Value', value: 9223372036854775808n },
      // Well-formed internal payloads are no longer public values either.
      { kind: 'Value', value: 0n },
      { kind: 'Null' },
      { kind: 'Unknown' },
      runtime.makeTimestamptzValue(0n),
      new Date(0),
      timestamp(0n),
      calendarDay('2000-01-01'),
    ])
      expect(() => evaluate({ a: invalid, b: epoch2000 })).toThrow(TypeError)
    // The server holds the first instant past the range its input reads, and refuses it as an
    // input: a check reading it fails with the server's error for its text.
    const pastRange = timestamptz(9223371331200000000n + 946684800000000n)
    const refused = await pg
      .query('SELECT $1::text::timestamptz', ['294277-01-01 00:00:00.000000+00'])
      .then(
        () => undefined,
        ({ code, message }: { code: string; message: string }) => ({ kind: 'sql', code, message }),
      )
    expect(refused).toMatchObject({ code: '22008' })
    expect(evaluate({ a: pastRange, b: epoch2000 })).toContainEqual(
      expect.objectContaining({ result: { ok: false, error: refused } }),
    )
    // An operand that failed range validation is no public value; it fails the checks that read it.
    const [first] = evaluate({})
    expect(
      internal('public.timestamptz_checks', {
        a: runtime.makeTimestamptzValue(9223371331200000000n),
        b: runtime.makeTimestamptzValue(0n),
        flag: runtime.makeBoolValue(true),
      })[first.constraint],
    ).toEqual({
      kind: 'Error',
      value: { state: Number.parseInt('22008', 36), message: 'timestamp out of range' },
    })
    expect(evaluateChronology({ started_at: epoch2000, finished_at: null })[0].result).toEqual({
      ok: true,
      value: true,
    })
    expect(() =>
      evaluateChronology({ started_at: epoch2000, finished_at: { kind: 'Null' } }),
    ).toThrow(TypeError)
    for (const nulls of ['structs']) {
      const root = join(directory, nulls)
      await mkdir(root)
      const config = parseConfigString(
        `migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    go:\n      schema: { outDir: schema }\n`,
      )
      const generated = renderGoSchemaArtifacts(
        catalog,
        config,
        {},
        join(root, 'schema'),
        'timestamptzchecks/schema',
      )
      expect(generated.diagnostics).toEqual([])
      for (const artifact of generated.artifacts) {
        await mkdir(dirname(artifact.path), { recursive: true })
        await writeFile(artifact.path, artifact.content)
      }
      await writeGoModule(root, 'timestamptzchecks')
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
  }, 120_000)

  it('types date and timestamptz wrappers separately in generated schema APIs', async () => {
    const root = join(directory, 'typed')
    const config = parseConfigString(
      'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    typescript:\n      schema: { outDir: schema }\n',
    )
    const generated = renderTypescriptSchemaArtifacts(catalog, config, {}, join(root, 'schema'))
    expect(generated.diagnostics).toEqual([])
    for (const artifact of generated.artifacts) {
      await mkdir(dirname(artifact.path), { recursive: true })
      await writeFile(artifact.path, artifact.content)
    }
    await writeFile(
      join(root, 'consumer.ts'),
      `import { evaluatePublicTypedTemporalInputsChecks, evaluatePublicValidInstantDomainChecks } from './schema/public/checks.js'
import type { NestedInstant, ValidInstant } from './schema/public/domains.js'
import * as pg from '@pgsid/runtime/pg'
const instant = pg.must(pg.timestamptzFromEpochMicroseconds(0n))
evaluatePublicTypedTemporalInputsChecks({ event_day: pg.must(pg.date(2000, 1, 1)), occurred_at: instant as NestedInstant })
evaluatePublicTypedTemporalInputsChecks({ event_day: null, occurred_at: null })
evaluatePublicValidInstantDomainChecks({}, { value: instant as ValidInstant })
// @ts-expect-error native date objects need caller conversion
evaluatePublicTypedTemporalInputsChecks({ occurred_at: new Date() })
// @ts-expect-error a date's text needs caller conversion
evaluatePublicTypedTemporalInputsChecks({ event_day: '2000-01-01' })
// @ts-expect-error a date is no instant, nor a timestamp
evaluatePublicTypedTemporalInputsChecks({ occurred_at: pg.must(pg.timestamp(2000, 1, 1)) })
// @ts-expect-error dates and instants have different types
evaluatePublicTypedTemporalInputsChecks({ event_day: instant })
// @ts-expect-error temporal domains take an instant
evaluatePublicValidInstantDomainChecks({}, { value: '2000-01-01' })
`,
    )
    expect(strictestDiagnostics([join(root, 'consumer.ts')])).toEqual([])
  }, 120_000)
})
