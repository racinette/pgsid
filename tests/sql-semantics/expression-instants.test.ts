import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../../src/project-runtime.js'
import { must } from '../../packages/runtime/src/pg/must.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { writeGoModule } from '../support/go-module.js'
import { rustDecoded, writeRustCrate } from '../support/rust-crate.js'
import { timestamptzModule } from '../support/timestamptz-module.js'
import { buildTypescriptRuntime, typescriptRuntimeModule } from '../support/typescript-runtime.js'
import {
  goSettings,
  rustSettings,
  typescriptSettings,
  type ServerSettings,
} from '../support/expression-settings.js'
import { arrayOf, listsOf } from '../support/typescript-arrays.js'
import { multirangeOf } from '../support/typescript-ranges.js'

// An expression function's dates, timestamps, instants and intervals are handed across as the values they are:
// each target answers what the server computes with no setting given, where none decides the
// answer, and with a session's whose style no codec reads, alone and inside an array, a range, a
// multirange, a record and a domain. What a setting does decide still takes it.
const schema = `CREATE DOMAIN moment AS timestamptz CONSTRAINT moment_near CHECK (VALUE < '3000-01-01 00:00:00+00'::timestamptz);
CREATE TYPE visit AS (day date, local timestamp, at timestamptz, note text);
CREATE DOMAIN brief AS interval CONSTRAINT brief_month CHECK (VALUE <= interval '1 month');
CREATE TYPE stay AS (span interval, note text);
`
const expressions = {
  Same: 'SELECT @at::timestamptz AS value',
  Tomorrow: 'SELECT @day::date + 1 AS value',
  Later: "SELECT @local::timestamp + interval '1 hour' AS value",
  Due: "SELECT @at::timestamptz + interval '90 minutes' AS value",
  Bounded: 'SELECT @at::moment AS value',
  Several: 'SELECT ARRAY[@a::timestamptz, @b::timestamptz] AS value',
  Days: 'SELECT @days::date[] AS value',
  Period: 'SELECT tstzrange(@a::timestamptz, @b::timestamptz) AS value',
  Periods: 'SELECT @spans::tstzmultirange AS value',
  Visited:
    'SELECT ROW(@day::date, @local::timestamp, @at::timestamptz, @note::text)::visit AS value',
  Lasting: 'SELECT @span::interval AS value',
  Longer: "SELECT @span::interval + interval '1 day' AS value",
  Brief: 'SELECT @span::brief AS value',
  Lengths: 'SELECT @spans::interval[] AS value',
  Stayed: 'SELECT ROW(@span::interval, @note::text)::stay AS value',
  Reread: "SELECT ('{' || @text::text || '}')::interval[] AS value",
  // These read the session's settings: a text is in its style, and a day begins in its zone.
  Written: 'SELECT @at::timestamptz::text AS value',
  WrittenAll: 'SELECT ARRAY[@at::timestamptz]::text AS value',
  WrittenSpan: 'SELECT @span::interval::text AS value',
  WrittenSpans: 'SELECT ARRAY[@span::interval]::text AS value',
  Started: "SELECT date_trunc('day', @at::timestamptz) AS value",
}

const at = '2026-03-08T04:30:00.500000Z'
const far = '+012026-12-20T10:11:12.000000Z'
const ancient = '-000043-03-15T00:00:00.000000Z'
const day = '2026-12-20'
const local = '2026-12-20T10:11:12.500000'
const span = 'P-1Y-2M40DT-25H-30M-6.5S'
const beyond = '3000-01-01T00:00:00.000000Z'

// The server's text of a value in the canonical form, whatever the session's style.
const canonical = `
CREATE FUNCTION shown(value timestamp) RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN value IS NULL THEN 'null' WHEN NOT isfinite(value) THEN trim(value::text)
    ELSE (SELECT CASE WHEN y BETWEEN 0 AND 9999 THEN lpad(y::text, 4, '0')
      ELSE CASE WHEN y < 0 THEN '-' ELSE '+' END || lpad(abs(y)::text, 6, '0') END
      FROM (SELECT extract(year FROM value)::int + (extract(year FROM value) < 0)::int AS y) AS years)
      || to_char(value, '-MM-DD"T"HH24:MI:SS.US') END $$;
CREATE FUNCTION shown(value timestamptz) RETURNS text LANGUAGE sql AS $$
  SELECT shown(value AT TIME ZONE 'UTC') || CASE WHEN isfinite(value) THEN 'Z' ELSE '' END $$;
CREATE FUNCTION shown(value date) RETURNS text LANGUAGE sql AS $$
  SELECT split_part(shown(value::timestamp), 'T', 1) $$;
CREATE FUNCTION shown(value interval) RETURNS text LANGUAGE sql SET IntervalStyle = 'iso_8601' AS $$
  SELECT coalesce(value::text, 'null') $$;
`
const instants = {
  at: "timestamptz '2026-03-08 04:30:00.5+00'",
  far: "timestamptz '12026-12-20 10:11:12+00'",
  ancient: "timestamptz '0044-03-15 00:00:00+00 BC'",
}
const held = `interval '${span}'`
// What each call answers, computed by the server.
const answered = [
  `shown(${instants.at})`,
  "shown(timestamptz 'infinity')",
  "shown(date '2026-12-20' + 1)",
  "shown(timestamp '2026-12-20 10:11:12.5' + interval '1 hour')",
  `shown(${instants.at} + interval '90 minutes')`,
  `shown(${instants.at}::moment)`,
  `(SELECT string_agg(shown(value), ' ') FROM unnest(ARRAY[${instants.far}, ${instants.ancient}]) AS value)`,
  "(SELECT string_agg(shown(value), ' ') FROM unnest(ARRAY[date '2026-12-20', NULL, 'infinity']) AS value)",
  `(SELECT shown(lower(value)) || ' ' || shown(upper(value)) FROM (SELECT tstzrange(${instants.at}, ${instants.far}) AS value) AS period)`,
  `(SELECT string_agg(shown(lower(value)) || ' ' || shown(upper(value)), ' ') FROM unnest(tstzmultirange(tstzrange(${instants.ancient}, ${instants.at}))) AS value)`,
  `(SELECT concat_ws(' ', shown((value).day), shown((value).local), shown((value).at), (value).note)
    FROM (SELECT ROW(date '2026-12-20', timestamp '2026-12-20 10:11:12.5', ${instants.at}, 'noted')::visit AS value) AS visited)`,
  `shown(${held})`,
  "shown(interval 'infinity')",
  `shown(${held} + interval '1 day')`,
  `shown(${held}::brief)`,
  `(SELECT string_agg(shown(value), ' ') FROM unnest(ARRAY[${held}, NULL, '-infinity']) AS value)`,
  `shown(${held}) || ' noted'`,
  `(SELECT string_agg(shown(value), ' ') FROM unnest(ARRAY[${held}, 'P1M']) AS value)`,
]

const styled = {
  serverEncoding: 'UTF8',
  clientEncoding: 'UTF8',
  timeZone: 'America/New_York',
  timeZoneAbbreviations: 'Default',
  dateStyle: { format: 'SQL', order: 'DMY' },
  intervalStyle: 'sql_standard',
} as unknown as Partial<ServerSettings>
// A record's text field alone is converted between the encodings, in Rust from the server's.
const encodings = { serverEncoding: 'UTF8', clientEncoding: 'UTF8' } as const

const run = promisify(execFile)
const goBinary = process.env['PGSID_GO_BINARY'] ?? 'go'
const goAvailable = spawnSync(goBinary, ['version'], { encoding: 'utf8' }).status === 0
const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const cargoAvailable = spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status === 0

let root: string
let answers: string[]
let written: string
let writtenAll: string
let started: string
let writtenSpan: string
let writtenSpans: string

beforeAll(async () => {
  buildTypescriptRuntime()
  const db = await PGlite.create()
  try {
    await db.exec(schema + canonical)
    const inSession = async (sql: string) =>
      (await db.query<{ value: string }>(`SELECT (${sql})::text AS value`)).rows[0]!.value
    await db.exec("SET TimeZone = 'UTC'")
    answers = []
    for (const sql of answered) answers.push(await inSession(sql))
    await db.exec(
      "SET TimeZone = 'America/New_York'; SET DateStyle = 'SQL, DMY'; SET IntervalStyle = 'sql_standard'",
    )
    for (const [index, sql] of answered.entries())
      expect(await inSession(sql), sql).toBe(answers[index])
    written = await inSession(instants.at)
    writtenAll = await inSession(`ARRAY[${instants.at}]`)
    writtenSpan = await inSession(held)
    writtenSpans = await inSession(`ARRAY[${held}]`)
    started = await inSession(`shown(date_trunc('day', ${instants.at}))`)
  } finally {
    await db.close()
  }
  expect([written, started]).toEqual(['07/03/2026 23:30:00.5 EST', '2026-03-07T05:00:00.000000Z'])
  expect(writtenSpan).toBe('-1-2 +40 -25:30:06.5')
  root = await mkdtemp(join(tmpdir(), 'pgsid-expression-instants-'))
  await mkdir(join(root, 'expressions'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(
    join(root, 'expressions/spans.sql'),
    Object.entries(expressions)
      .map(([name, sql]) => `-- name: ${name}\n${sql};\n`)
      .join('\n'),
  )
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  expressions: [expressions/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
      schema: { outDir: generated/schema }
      expressions:
        out:
          expressions: { types: generated/expressions/types, runtime: generated/expressions/runtime }
    go:
      schema: { outDir: generated/go/schema }
      expressions:
        out:
          expressions: generated/go/expressions
    rust:
      schema: { outDir: src/db }
      expressions:
        out:
          expressions: src/expressions
`,
  )
  await writeGoModule(root, 'example.com/expression-instants')
  await writeRustCrate(root, 'pgsid-expression-instants')
  await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
}, 300_000)

afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true })
})

type Answer =
  { ok: true; value: unknown } | { ok: false; error: { code?: string; message: string } }
type Call = (...args: object[]) => Answer

const shown = (value: unknown): string => {
  if (value === null) return 'null'
  if (Array.isArray(value)) return value.map(shown).join(' ')
  if (typeof value !== 'object' || (value as object).constructor !== Object) return String(value)
  const range = value as { lower?: { value: unknown }; upper?: { value: unknown } }
  return range.lower && range.upper
    ? `${shown(range.lower.value)} ${shown(range.upper.value)}`
    : Object.values(value).map(shown).join(' ')
}

const loaded = async () => {
  const calls: Record<string, Call> = {}
  const sources: Record<string, string> = {}
  for (const name of Object.keys(expressions)) {
    const path = join(root, `generated/expressions/runtime/spans/${name}.ts`)
    const source = await readFile(path, 'utf8')
    sources[name] = source
    const module = (await import(path)) as Record<string, Call>
    const call = module[name[0]!.toLowerCase() + name.slice(1)]!
    // A call that reads no setting takes none.
    calls[name] = (settings, params) =>
      source.includes('settings: pgsidSettings.Settings') ? call(settings, params) : call(params)
  }
  const pg = {
    must,
    ...((await import(
      typescriptRuntimeModule('pg/date')
    )) as typeof import('../../packages/runtime/src/pg/date.js')),
    ...((await import(
      typescriptRuntimeModule('pg/timestamp')
    )) as typeof import('../../packages/runtime/src/pg/timestamp.js')),
    ...(await timestamptzModule()),
    ...((await import(
      typescriptRuntimeModule('pg/interval')
    )) as typeof import('../../packages/runtime/src/pg/interval.js')),
  }
  return { calls, sources, pg }
}

it('answers in TypeScript with the values as they are', async () => {
  const { calls, sources, pg } = await loaded()
  const instant = (text: string) => pg.must(pg.parseTimestamptz(text))
  const [near, later, earlier] = [instant(at), instant(far), instant(ancient)]
  const date = pg.must(pg.parseDate(day))
  const reading = pg.must(pg.parseTimestamp(local))
  const lasting = pg.must(pg.parseInterval(span))
  const bounds = (lower: unknown, upper: unknown) => ({
    empty: false,
    lower: { value: lower, inclusive: true },
    upper: { value: upper, inclusive: false },
  })
  for (const settings of [await typescriptSettings(encodings), await typescriptSettings(styled)]) {
    const results = [
      calls['Same']!(settings, { at: near }),
      calls['Same']!(settings, { at: pg.timestamptzInfinity }),
      calls['Tomorrow']!(settings, { day: date }),
      calls['Later']!(settings, { local: reading }),
      calls['Due']!(settings, { at: near }),
      calls['Bounded']!(settings, { at: near }),
      calls['Several']!(settings, { a: later, b: earlier }),
      calls['Days']!(settings, { days: arrayOf([date, null, pg.dateInfinity]) }),
      calls['Period']!(settings, { a: near, b: later }),
      calls['Periods']!(settings, { spans: multirangeOf([bounds(earlier, near)]) }),
      calls['Visited']!(settings, { day: date, local: reading, at: near, note: 'noted' }),
      // Nothing here can fail, and the value is answered as it is.
      { ok: true, value: calls['Lasting']!(settings, { span: lasting }) } as const,
      { ok: true, value: calls['Lasting']!(settings, { span: pg.intervalInfinity }) } as const,
      calls['Longer']!(settings, { span: lasting }),
      calls['Brief']!(settings, { span: lasting }),
      calls['Lengths']!(settings, { spans: arrayOf([lasting, null, pg.intervalNegInfinity]) }),
      calls['Stayed']!(settings, { span: lasting, note: 'noted' }),
      calls['Reread']!(settings, { text: `${span},P1M` }),
    ]
    expect(
      results.map((result) => (result.ok ? shown(listsOf(result.value)) : result.error)),
    ).toEqual(answers)
    expect(calls['Same']!(settings, { at: null })).toEqual({ ok: true, value: null })
    expect(calls['Bounded']!(settings, { at: instant(beyond) })).toMatchObject({
      ok: false,
      error: { code: '23514' },
    })
    expect(
      calls['Brief']!(settings, { span: pg.must(pg.interval({ months: 1, microseconds: 1n })) }),
    ).toMatchObject({ ok: false, error: { code: '23514' } })
    // The server holds the first moment after the range its input reads, and refuses it.
    const { unwrapTimestamptz } = (await import(
      typescriptRuntimeModule('timestamptz-codec')
    )) as typeof import('../../packages/runtime/src/timestamptz-codec.js')
    expect(calls['Same']!(settings, { at: unwrapTimestamptz(9223371331200000000n) })).toMatchObject(
      {
        ok: false,
        error: {
          code: '22008',
          message: expect.stringMatching(/^timestamp out of range: "294277-01-01/u) as string,
        },
      },
    )
  }
  const session = await typescriptSettings(styled)
  expect(calls['Written']!(session, { at: near })).toEqual({ ok: true, value: written })
  expect(calls['WrittenAll']!(session, { at: near })).toEqual({ ok: true, value: writtenAll })
  expect(shown((calls['Started']!(session, { at: near }) as { value: unknown }).value)).toBe(
    started,
  )
  expect(calls['WrittenSpan']!(session, { span: lasting })).toBe(writtenSpan)
  expect(calls['WrittenSpans']!(session, { span: lasting })).toBe(writtenSpans)
  expect(() =>
    calls['WrittenSpan']!({ ...session, intervalStyle: undefined }, { span: lasting }),
  ).toThrow(expect.objectContaining({ settings: ['intervalStyle'] }))
  for (const [name, waits] of [
    ['Written', ['timeZone', 'dateStyle']],
    ['Started', ['timeZone']],
  ] as const)
    expect(() => calls[name]!({ ...session, timeZone: undefined }, { at: near })).toThrow(
      expect.objectContaining({ settings: expect.arrayContaining([waits[0]]) }),
    )
  for (const name of [
    'Same',
    'Tomorrow',
    'Later',
    'Several',
    'Days',
    'Period',
    'Periods',
    'Lasting',
    'Longer',
    'Lengths',
  ])
    expect(sources[name], name).not.toMatch(/settings/iu)
  for (const name of ['Brief', 'Stayed']) expect(sources[name], name).not.toMatch(/intervalStyle/u)
  expect(sources['Visited']).toContain('Reads the settings serverEncoding, clientEncoding. ')

  // Every text a parameter is sent as is encoded, and every text an instant is written as or read
  // from passes through these; a value handed over passes through none.
  const counted = <T extends object>(owner: T, name: keyof T & string) => {
    const method = owner[name] as unknown as (...args: unknown[]) => unknown
    const calls = { count: 0 }
    owner[name] = function (this: unknown, ...args: unknown[]) {
      calls.count++
      return method.apply(this, args)
    } as unknown as T[keyof T & string]
    return { calls, restore: () => (owner[name] = method as unknown as T[keyof T & string]) }
  }
  const texts = [
    counted(TextEncoder.prototype, 'encode'),
    counted(String.prototype, 'padStart'),
    counted(RegExp.prototype, 'exec'),
  ]
  const passed = (name: string, params: object): number[] => {
    for (const { calls } of texts) calls.count = 0
    calls[name]!({}, params)
    return texts.map(({ calls }) => calls.count)
  }
  try {
    for (const [name, params] of [
      ['Same', { at: near }],
      ['Tomorrow', { day: date }],
      ['Later', { local: reading }],
      ['Due', { at: near }],
      ['Bounded', { at: near }],
      ['Lasting', { span: lasting }],
      ['Longer', { span: lasting }],
    ] as const)
      expect(passed(name, params), name).toEqual([0, 0, 0])
    const [encoded, padded, read] = passed('Days', { days: arrayOf([date]) })
    expect(encoded).toBeGreaterThan(0)
    expect(padded).toBeGreaterThan(0)
    expect(read).toBeGreaterThan(0)
  } finally {
    for (const { restore } of texts) restore()
  }
}, 120_000)

it.skipIf(!goAvailable)(
  'answers in Go with the values as they are',
  async () => {
    await writeFile(
      join(root, 'generated/go/expressions/spans/spans_test.go'),
      `package spans

import (
	"strings"
	"testing"

	public "example.com/expression-instants/generated/go/schema/public"
	"example.com/pgsidtest"
	"github.com/jackc/pgx/v5/pgtype"
	pgsid "github.com/racinette/pgsid/go"
)

${goSettings('encodings', encodings)}
${goSettings('styled', styled)}
func some[T any](value T) pgsid.Null[T] { return pgsid.Null[T]{V: value, Valid: true} }

func shown[T interface{ String() string }](value pgsid.Null[T]) string {
	if !value.Valid {
		return "null"
	}
	return value.V.String()
}

func period(value pgsid.TstzRange) string {
	lower, _ := value.Lower().Value()
	upper, _ := value.Upper().Value()
	return lower.String() + " " + upper.String()
}

func answer[T any](t *testing.T) func(value T, err pgsid.ExpressionFailure) T {
	return func(value T, err pgsid.ExpressionFailure) T {
		if err != nil {
			t.Error(err)
		}
		return value
	}
}

func TestInstants(t *testing.T) {
	at, far, ancient := pgsid.MustParseTimestamptz("${at}"), pgsid.MustParseTimestamptz("${far}"), pgsid.MustParseTimestamptz("${ancient}")
	day, local := pgsid.MustParseDate("${day}"), pgsid.MustParseTimestamp("${local}")
	lasting := pgsid.MustParseInterval("${span}")
	for name, settings := range map[string]pgsid.Settings{"unset": encodings(), "styled": styled()} {
		var got []string
		add := func(text string, err error) {
			if err != nil {
				text = err.Error()
			}
			got = append(got, text)
		}
		{
			value, err := Same(SameParams{At: some(at)})
			add(shown(value), err)
		}
		{
			value, err := Same(SameParams{At: some(pgsid.TimestamptzInfinity)})
			add(shown(value), err)
		}
		{
			value, err := Tomorrow(TomorrowParams{Day: some(day)})
			add(shown(value), err)
		}
		{
			value, err := Later(LaterParams{Local: some(local)})
			add(shown(value), err)
		}
		{
			value, err := Due(settings, DueParams{At: some(at)})
			add(shown(value), err)
		}
		{
			value, err := Bounded(settings, BoundedParams{At: some(public.MustNewMoment(at))})
			add(shown(value), err)
		}
		{
			value, err := Several(SeveralParams{A: some(far), B: some(ancient)})
			var texts []string
			for _, item := range value.List() {
				texts = append(texts, shown(item))
			}
			add(strings.Join(texts, " "), err)
		}
		{
			value, err := Days(DaysParams{Days: some(pgsid.MustNewArray1([]pgsid.Null[pgsid.Date]{some(day), {}, some(pgsid.DateInfinity)}))})
			var texts []string
			for _, item := range value.V.List() {
				texts = append(texts, shown(item))
			}
			add(strings.Join(texts, " "), err)
		}
		{
			value, err := Period(PeriodParams{A: some(at), B: some(far)})
			add(period(value.V), err)
		}
		{
			value, err := Periods(PeriodsParams{Spans: some(pgsid.NewTstzMultirange([]pgsid.TstzRange{pgsid.MustNewTstzRange(pgsid.Inclusive(ancient), pgsid.Exclusive(at))}))})
			if err != nil || len(value.V.Ranges()) != 1 {
				t.Fatal(value, err)
			}
			add(period(value.V.Ranges()[0]), nil)
		}
		{
			value, err := Visited(settings, VisitedParams{Day: some(day), Local: some(local), At: some(at), Note: some("noted")})
			add(shown(value.Day())+" "+shown(value.Local())+" "+shown(value.At())+" "+value.Note().V, err)
		}
		for _, span := range []pgsid.Interval{lasting, pgsid.IntervalInfinity} {
			add(shown(Lasting(LastingParams{Span: some(span)})), nil)
		}
		{
			value, err := Longer(LongerParams{Span: some(lasting)})
			add(shown(value), err)
		}
		{
			value, err := Brief(settings, BriefParams{Span: some(public.MustNewBrief(lasting))})
			add(shown(value), err)
		}
		{
			value, err := Lengths(LengthsParams{Spans: some(pgsid.MustNewArray1([]pgsid.Null[pgsid.Interval]{some(lasting), {}, some(pgsid.IntervalNegInfinity)}))})
			var texts []string
			for _, item := range value.V.List() {
				texts = append(texts, shown(item))
			}
			add(strings.Join(texts, " "), err)
		}
		{
			value, err := Stayed(settings, StayedParams{Span: some(lasting), Note: some("noted")})
			add(shown(value.Span())+" "+value.Note().V, err)
		}
		{
			value, err := Reread(settings, RereadParams{Text: some("${span},P1M")})
			var texts []string
			for _, item := range value.V.List() {
				texts = append(texts, shown(item))
			}
			add(strings.Join(texts, " "), err)
		}
		if got, want := strings.Join(got, "\\n"), ${JSON.stringify(answers.join('\n'))}; got != want {
			t.Errorf("%s answers\\n%s\\nand the server\\n%s", name, got, want)
		}
		if value, err := Same(SameParams{}); err != nil || value.Valid {
			t.Errorf("NULL answered as %v, %v", value, err)
		}
		if _, err := public.NewMoment(pgsid.MustParseTimestamptz("${beyond}")); err == nil || !strings.Contains(err.Error(), "moment_near") {
			t.Errorf("a moment is made as %v", err)
		}
		if _, err := public.NewBrief(pgsid.IntervalOf(1, 0, 1)); err == nil || !strings.Contains(err.Error(), "brief_month") {
			t.Errorf("a span is made as %v", err)
		}
		if _, err := Bounded(settings, BoundedParams{At: some(pgsidtest.Sent[public.Moment](pgtype.TimestamptzOID, "3000-01-01 00:00:00+00"))}); err == nil || !strings.Contains(err.Error(), "moment_near") {
			t.Errorf("a moment refused as %v", err)
		}
		if _, err := Brief(settings, BriefParams{Span: some(pgsidtest.Sent[public.Brief](pgtype.IntervalOID, "1 mon 00:00:00.000001"))}); err == nil || !strings.Contains(err.Error(), "brief_month") {
			t.Errorf("a span refused as %v", err)
		}
		// The server holds the first moment after the range its input reads, and refuses it.
		if _, err := Same(SameParams{At: some(pgsid.UnwrapTimestamptz(9223371331200000000))}); err == nil || err.Error() != "timestamp out of range (SQLSTATE 22008)" {
			t.Errorf("a held instant refused as %v", err)
		}
	}
	if value, err := Written(styled(), WrittenParams{At: some(at)}); err != nil || value.V != ${JSON.stringify(written)} {
		t.Errorf("written as %v, %v", value, err)
	}
	if value, err := WrittenAll(styled(), WrittenAllParams{At: some(at)}); err != nil || value != ${JSON.stringify(writtenAll)} {
		t.Errorf("written as %v, %v", value, err)
	}
	if value := WrittenSpan(styled(), WrittenSpanParams{Span: some(lasting)}); value.V != ${JSON.stringify(writtenSpan)} {
		t.Errorf("written as %v", value)
	}
	if value := WrittenSpans(styled(), WrittenSpansParams{Span: some(lasting)}); value != ${JSON.stringify(writtenSpans)} {
		t.Errorf("written as %v", value)
	}
	if value, err := Started(styled(), StartedParams{At: some(at)}); err != nil || shown(value) != ${JSON.stringify(started)} {
		t.Errorf("started at %v, %v", value, err)
	}
	func() {
		defer func() {
			if unanswered, ok := recover().(pgsid.UnansweredError); !ok || !strings.Contains(unanswered.Error(), "timeZone") {
				t.Error("a text answered with no time zone")
			}
		}()
		_, _ = Written(encodings(), WrittenParams{At: some(at)})
	}()
}

// What is allocated is what tells a parameter's reading and the value from NULL: a text on the way
// would be another.
func TestValuesHaveNoTextBetween(t *testing.T) {
	at, day := some(pgsid.MustParseTimestamptz("${at}")), some(pgsid.MustParseDate("${day}"))
	lasting := some(pgsid.MustParseInterval("${span}"))
	for name, call := range map[string]func(){
		"Same":     func() { _, _ = Same(SameParams{At: at}) },
		"Tomorrow": func() { _, _ = Tomorrow(TomorrowParams{Day: day}) },
		"Lasting":  func() { _ = Lasting(LastingParams{Span: lasting}) },
	} {
		if allocated := testing.AllocsPerRun(100, call); allocated > 2 {
			t.Errorf("%s allocates %v times", name, allocated)
		}
	}
}
`,
    )
    const result = await run(
      goBinary,
      ['test', '-count=1', '-mod=readonly', './generated/go/expressions/spans/'],
      {
        cwd: root,
        env: {
          ...process.env,
          GOCACHE: join(sharedTempDirectory, 'pgsid-codegen-go-cache'),
          GOTOOLCHAIN: 'local',
        },
        timeout: 240_000,
      },
    ).catch((error: { stdout?: string; stderr?: string }) => {
      throw new Error(`Go tests failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
    })
    expect(result.stdout).toContain('ok')
  },
  300_000,
)

it.skipIf(!cargoAvailable)(
  'answers in Rust with the values as they are',
  async () => {
    await writeFile(
      join(root, 'src/main.rs'),
      `mod db;
mod expressions {
    pub mod spans;
}

use db::public::{Brief, Moment};
use expressions::spans::*;
use pgsid::{Bound, Date, Interval, Settings, Timestamp, Timestamptz, TstzMultirange, TstzRange};

${rustDecoded}
fn shown<T: std::fmt::Display>(value: Option<T>) -> String {
    value.map_or("null".to_owned(), |value| value.to_string())
}

fn period(value: &TstzRange) -> String {
    match (value.lower(), value.upper()) {
        (Bound::Included(lower), Bound::Excluded(upper)) => format!("{lower} {upper}"),
        _ => format!("{value:?}"),
    }
}

fn main() {
    let instant = |text: &str| Timestamptz::parse(text).unwrap();
    let (at, far, ancient) = (instant("${at}"), instant("${far}"), instant("${ancient}"));
    let day = Date::parse("${day}").unwrap();
    let local = Timestamp::parse("${local}").unwrap();
    let lasting = Interval::parse("${span}").unwrap();
    let styled: Settings = ${rustSettings(styled)};
    for settings in [${rustSettings(encodings)}, styled.clone()] {
        println!("{}", shown(same(&SameParams { at: Some(at) }).unwrap()));
        println!("{}", shown(same(&SameParams { at: Some(Timestamptz::INFINITY) }).unwrap()));
        println!("{}", shown(tomorrow(&TomorrowParams { day: Some(day) }).unwrap()));
        println!("{}", shown(later(&LaterParams { local: Some(local) }).unwrap()));
        println!("{}", shown(due(&settings, &DueParams { at: Some(at) }).unwrap()));
        println!("{}", shown(bounded(&settings, &BoundedParams { at: Some(Moment::new(at).unwrap()) }).unwrap()));
        println!("{}", several(&SeveralParams { a: Some(far), b: Some(ancient) }).unwrap().to_list().into_iter().map(shown).collect::<Vec<_>>().join(" "));
        println!("{}", days(&DaysParams { days: Some(::pgsid::PgArray::new(vec![Some(day), None, Some(Date::INFINITY)]).unwrap()) }).unwrap().unwrap().to_list().into_iter().map(shown).collect::<Vec<_>>().join(" "));
        println!("{}", period(&self::period_of(at, far)));
        let spans = TstzMultirange::new(vec![TstzRange::new(Bound::Included(ancient), Bound::Excluded(at)).unwrap()]);
        println!("{}", periods(&PeriodsParams { spans: Some(spans) }).unwrap().unwrap().ranges().iter().map(period).collect::<Vec<_>>().join(" "));
        let visit = visited(&settings, &VisitedParams { day: Some(day), local: Some(local), at: Some(at), note: Some("noted".to_owned()) }).unwrap();
        println!("{} {} {} {}", shown(visit.day().copied()), shown(visit.local().copied()), shown(visit.at().copied()), shown(visit.note().cloned()));
        println!("{}", shown(self::lasting(&LastingParams { span: Some(lasting) }).unwrap()));
        println!("{}", shown(self::lasting(&LastingParams { span: Some(Interval::INFINITY) }).unwrap()));
        println!("{}", shown(longer(&LongerParams { span: Some(lasting) }).unwrap()));
        println!("{}", shown(brief(&settings, &BriefParams { span: Some(Brief::new(lasting).unwrap()) }).unwrap()));
        println!("{}", lengths(&LengthsParams { spans: Some(::pgsid::PgArray::new(vec![Some(lasting), None, Some(Interval::NEG_INFINITY)]).unwrap()) }).unwrap().unwrap().to_list().into_iter().map(shown).collect::<Vec<_>>().join(" "));
        let stay = stayed(&settings, &StayedParams { span: Some(lasting), note: Some("noted".to_owned()) }).unwrap();
        println!("{} {}", shown(stay.span().copied()), shown(stay.note().cloned()));
        println!("{}", reread(&settings, &RereadParams { text: Some("${span},P1M".to_owned()) }).unwrap().unwrap().to_list().into_iter().map(shown).collect::<Vec<_>>().join(" "));
        assert!(brief(&settings, &BriefParams { span: Some(unchecked(postgres_types::Type::INTERVAL, Interval::of(1, 0, 1))) }).is_err());
        assert_eq!(same(&SameParams { at: None }).unwrap(), None);
        assert!(bounded(&settings, &BoundedParams { at: Some(unchecked(postgres_types::Type::TIMESTAMPTZ, instant("${beyond}"))) }).is_err());
        assert!(same(&SameParams { at: Some(pgsid::unwrap::timestamptz(9223371331200000000)) }).is_err());
    }
    assert_eq!(written(&styled, &WrittenParams { at: Some(at) }).unwrap().as_deref(), Some(${JSON.stringify(written)}));
    assert_eq!(written_all(&styled, &WrittenAllParams { at: Some(at) }).unwrap(), ${JSON.stringify(writtenAll)});
    assert_eq!(written_span(&styled, &WrittenSpanParams { span: Some(lasting) }).unwrap().as_deref(), Some(${JSON.stringify(writtenSpan)}));
    assert_eq!(written_spans(&styled, &WrittenSpansParams { span: Some(lasting) }).unwrap(), ${JSON.stringify(writtenSpans)});
    assert_eq!(shown(started(&styled, &StartedParams { at: Some(at) }).unwrap()), ${JSON.stringify(started)});
}

fn period_of(a: Timestamptz, b: Timestamptz) -> TstzRange {
    expressions::spans::period(&PeriodParams { a: Some(a), b: Some(b) }).unwrap().unwrap()
}
`,
    )
    const { stdout } = await run(cargo, ['run', '--offline', '--quiet'], {
      cwd: root,
      env: { ...process.env, CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target') },
      timeout: 900_000,
      maxBuffer: 64 * 1024 * 1024,
    }).catch((error: { stdout?: string; stderr?: string }) => {
      throw new Error(`Rust run failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
    })
    expect(stdout.trim().split('\n')).toEqual([...answers, ...answers])
  },
  1_000_000,
)
