import { strictestDiagnostics } from '../support/strictest-typescript.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { must } from '../../packages/runtime/src/pg/must.js'
import type { Result } from '../../packages/runtime/src/queryable.js'
import { buildProject } from '../support/declared-settings.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { writeGoModule } from '../support/go-module.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'
import { publicSystemConstructors, publicValueConstructors } from './public-value-constructors.js'
import {
  goSettings,
  pgliteSettings,
  typescriptSettings,
  type ServerSettings,
} from '../support/expression-settings.js'
import { arrayOf, arraysOf } from '../support/typescript-arrays.js'

// Every expression is generated twice: as an expression function the generated code evaluates,
// and as a query PostgreSQL answers. Both return the same public value through the same codecs,
// so each case compares what the evaluator computes with what the server computes.
const schema = `CREATE TYPE mood AS ENUM ('calm', 'loud');
CREATE DOMAIN positive AS integer CHECK (VALUE > 0);
CREATE TYPE pair AS (left_side integer, right_side text);
CREATE DOMAIN unplannable AS text CHECK (length(VALUE) > 1 / 0);
`
const expressions: Record<string, string> = {
  Discounted: '@price::numeric * (1 - @rate::numeric)',
  Rounded: 'round(@amount::numeric, @places::integer)',
  Sum: '@a::integer + @b::integer',
  Wide: '@a::bigint * @b::bigint',
  Quotient: '@a::integer / @b::integer',
  Ratio: '@a::double precision / @b::double precision',
  Inferred: '@a + 1',
  Positive: '@n::integer > 0',
  Both: '@a::boolean AND @b::boolean',
  Greeting: "'hello, ' || @name::text",
  Short: '@name::varchar(3)',
  Length: 'length(@name::text)',
  Upper: 'upper(@name::text)',
  Ordered: '@a::text < @b::text',
  Parsed: '@text::text::integer',
  Label: '@mood::mood',
  NextDay: "@at::timestamptz + interval '1 day'",
  Louder: "@mood::mood > 'calm'",
  Checked: '@n::positive',
  // An array of an enum or of a domain, which the evaluator reads from the parameter's text.
  Moods: '@moods::mood[]',
  Calmed: "'calm' = ANY (@moods::mood[])",
  Positives: '@items::positive[]',
  Listed: 'array[@a::integer, @b::integer]',
  Appended: '@items::integer[] || @item::integer',
  Counted: 'cardinality(@items::integer[])',
  Overlap: '@a::int4range && @b::int4range',
  Joined: '@a::int4range * @b::int4range',
  Later: '@day::date + @days::integer',
  Stamp: "@at::timestamp + interval '1 hour'",
  Doubled: '@span::interval * 2',
  Same: '@id::uuid = @other::uuid',
  Field: "@doc::jsonb -> 'a'",
  Merged: '@doc::jsonb || @more::jsonb',
  // Failures raised inside the jsonpath executor and inside the setter of a jsonb path.
  Queried: 'jsonb_path_query_first(@doc::jsonb, @path::jsonpath)',
  Replaced: "jsonb_set(@doc::jsonb, '{a,b}', @v::jsonb)",
  // Texts the server converts from the client's encoding before the type's input reads them.
  Path: '@path::jsonpath',
  Markup: '@doc::xml',
  Marked: '@doc::xml::text',
  Vector: '@v::tsvector',
  Searched: '@q::tsquery',
  Granted: '@a::aclitem = @a::aclitem',
  Bytes: 'length(@data::bytea)',
  Coalesced: 'coalesce(@a::integer, @b::integer, 0)',
  Picked: "CASE WHEN @n::integer > 0 THEN 'positive' ELSE 'other' END",
  Built: 'ROW(@n::integer, @name::text)::pair',
  Positional: '$1::integer - $2::integer',
  Located: 'point(@x::double precision, @y::double precision)',
  Priced: '@amount::money * 2',
  Prices: '@amounts::money[]',
  Zoned: "@at::timetz + interval '1 hour'",
  Logged: '@lsn::pg_lsn + 16',
  Byte: '@b::"char"',
  Tuple: '@t::tid',
  Snapped: '@s::pg_snapshot',
  Txids: '@s::txid_snapshot',
  Keys: '@v::int2vector',
  TypeIds: '@v::oidvector',
  Portal: '@c::refcursor',
  Member: '@n::integer IN (VALUES (1), (2), (@m::integer))',
  Existing: 'EXISTS (SELECT 1 WHERE @n::integer > 0)',
  Single: '(SELECT x * @n::integer FROM (VALUES (1), (2)) v(x) WHERE x > @m::integer)',
  Gathered: 'ARRAY(SELECT x FROM (VALUES (@a::integer), (@b::integer)) v(x) WHERE x IS NOT NULL)',
  Bounded: '@n::integer > ALL (VALUES (@a::integer), (@b::integer))',
  Grid: 'array[[@a::integer, 2], [3, 4]]',
  Extended: '@grid::integer[] || array[[5, 6]]',
  Either: '@items::integer[]',
  Ranged: '@n::integer IN (SELECT generate_series(1, @m::integer))',
  Doubles: 'ARRAY(SELECT x * 2 FROM unnest(@items::integer[]) x WHERE x IS NOT NULL)',
  Totaled: '(SELECT sum(x) FROM unnest(@items::integer[]) x)',
  // Rows that tie under ORDER BY yet differ take the evaluator's order, which keeps them as read.
  Sorted: 'ARRAY(SELECT x FROM unnest(@items::integer[]) x ORDER BY x % 2)',
  Distinct: 'ARRAY(SELECT DISTINCT x FROM unnest(@items::integer[]) x ORDER BY x DESC)',
  // A UNION leaves its rows' order to the plan, and an expression function takes the evaluator's.
  United: '@n::integer IN (SELECT x FROM unnest(@items::integer[]) x UNION SELECT 0)',
  // A set-returning output no sort key names is expanded only for the sorted rows reached.
  Expanded:
    '(SELECT generate_series(1, 10 / x) FROM unnest(@items::integer[]) x ORDER BY x DESC LIMIT 1)',
  // DISTINCT over a constant keeps the first row, by the plan that stops there.
  Once: 'ARRAY(SELECT DISTINCT 1 FROM unnest(@items::integer[]) x WHERE 10 / x > 0)',
  // A WHERE equality that may leave the sort without keys.
  Pinned:
    '(SELECT 10 / x FROM unnest(@items::integer[]) x WHERE 10 / x > 0 AND x = 1 ORDER BY x LIMIT 1)',
  // DISTINCT a WHERE equality may make one row: a LIMIT 1 or a hash of every row, as cost picks.
  Equated: 'ARRAY(SELECT DISTINCT x FROM unnest(@items::integer[]) x WHERE 10 / x > 0 AND x = 1)',
  // A membership test the server may hash reads every row, as the evaluator's choice does; ALL
  // stops at the first row that decides it.
  Hashed: '@n::integer = ANY (SELECT 10 / x FROM unnest(@items::integer[]) x)',
  Excluded: '@n::integer NOT IN (SELECT 10 / x FROM unnest(@items::integer[]) x)',
  Unequal: '@n::integer <> ALL (SELECT 10 / x FROM unnest(@items::integer[]) x)',
  // A parameter is no constant to the planner, so it computes the parts an argument would have
  // decided are never reached, and fails there whatever the arguments.
  Guarded: 'CASE WHEN @n::integer > 0 THEN 1 ELSE 1 / 0 END',
  Fallback: 'coalesce(@a::integer, 1 / 0)',
  // The server reads every parameter when it binds the statement, before it plans or runs it.
  Unread: 'CASE WHEN true THEN 1 ELSE @n::positive END',
  Unplanned: 'CASE WHEN @n::positive > 0 THEN 1 ELSE 1 / 0 END',
  // The planner computes a constant the database's collation decides, though a closed guard it
  // does not fold leaves the constant unread.
  Collated: "CASE WHEN ROW(1, 2) < ROW(1, 3) THEN @n::integer ELSE 1 / ('a' < 'B')::int END",
  // Boolean values the planner changes, rendered as text: over literals the parser computes, and a
  // searched CASE, which binds otherwise as an operand of the rendering than as a root.
  CalmAnd: "@mood::mood = 'calm' AND true",
  NotCalm: "NOT (@mood::mood = 'calm')",
  CalmOr: "@mood::mood = 'calm' OR false",
  CalmTested: "(@mood::mood = 'calm') IS NOT FALSE",
  Nested: "(@mood::mood = 'calm' OR @n::integer > 0) AND NOT (@mood::mood = 'loud')",
  CalmWhen: "CASE WHEN @n::integer > 0 THEN @mood::mood = 'calm' ELSE false END",
  FoldedWhen: 'CASE WHEN @n::integer > 0 THEN @m::integer = 1 + 1 END',
  LeapOr: "@day::date = '2024-02-29' OR false",
  PairAnd: "@items::integer[] = '{1,2}' AND true",
  AboveAnd: "@n::positive > '1' AND true",
  // A boolean the parser computes from a literal is a constant the planner reads.
  Truthy: "@a::boolean = 'true'",
  // The server converts each parameter's text in turn, then reads it with its type's input; a
  // domain's plans its checks first.
  Unplannable: '@t::unplannable',
  UnplannableSecond: '@a::text || @t::unplannable',
}
// The array dimensions an entry declares beside its name, for its parameters and its value.
const declarations: Record<string, readonly string[]> = {
  Grid: ['value 2'],
  Extended: ['@grid 2', 'value 2'],
  Either: ['@items [1, 2]', 'value [1, 2]'],
}
const source = (command: string) =>
  Object.entries(expressions)
    .map(
      ([name, expression]) =>
        `-- name: ${name}${command}\n${(declarations[name] ?? []).map((line) => `-- dimensions: ${line}\n`).join('')}SELECT ${expression} AS value;`,
    )
    .join('\n')

let root: string
let db: PGlite
type Outcome = { ok: true; value: unknown } | { ok: false; error: { kind: string; code?: string } }
let expressionsModule: Record<string, (...args: unknown[]) => unknown>
let infallibleExpressions: Set<string>
// The expressions whose functions take settings, and those a client of the database has.
let reading: Set<string>
let settings: ServerSettings
let known: Record<string, unknown>
let queriesModule: Record<string, (...args: unknown[]) => Promise<Outcome>>
let numeric: (text: string) => unknown
let uuid: (text: string) => unknown
let date: (text: string) => unknown
let timestamp: Awaited<ReturnType<typeof publicValueConstructors>>['timestamp']
let timestamptz: typeof timestamp
let interval: Awaited<ReturnType<typeof publicValueConstructors>>['interval']
let money: Awaited<ReturnType<typeof publicValueConstructors>>['money']
let tsvector: Awaited<ReturnType<typeof publicValueConstructors>>['tsvector']
let tsquery: Awaited<ReturnType<typeof publicValueConstructors>>['tsquery']
let xml: Awaited<ReturnType<typeof publicValueConstructors>>['xml']
let json: (text: string) => unknown
let system: Awaited<ReturnType<typeof publicSystemConstructors>>
let queryable: unknown
let UnansweredError: new (...args: never[]) => Error
let described: Record<string, unknown>
let oids: Record<string, { parameters: readonly number[]; value: number }>

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-expressions-'))
  await mkdir(join(root, 'expressions'), { recursive: true })
  await mkdir(join(root, 'queries'), { recursive: true })
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'expressions/values.sql'), source(''))
  await writeFile(join(root, 'queries/values.sql'), source(' :one'))
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/**/*.sql]
  expressions: [expressions/**/*.sql]
  codegen:
    typescript:
      queries:
        out:
          queries: { types: generated/queries/types, runtime: generated/queries/runtime }
      expressions:
        out:
          expressions: { types: generated/expressions/types, runtime: generated/expressions/runtime }
    go:
      schema: { outDir: generated/go/schema }
      expressions:
        out:
          expressions: generated/go/expressions
`,
  )
  await writeGoModule(root, 'example.com/expressions')
  // The session settings the server runs with, which the queries' values are read under.
  const built = await buildProject({
    baseDirectory: root,
    settings: {
      extraFloatDigits: 1,
      dateStyle: { format: 'ISO', order: 'MDY' },
      intervalStyle: 'postgres',
      timeZone: 'UTC',
      byteaOutput: 'hex',
      moneyLocale: 'C',
      moneyFractionDigits: 2,
      arrayNulls: true,
      clientEncoding: 'UTF8',
      serverEncoding: 'UTF8',
    },
  })
  expect(
    built.state.diagnostics.filter(
      (item) => 'severity' in item.diagnostic && item.diagnostic.severity === 'error',
    ),
  ).toEqual([])
  described = Object.fromEntries(
    Object.values(built.state.queryAnalysis.analyses)
      .filter((analysis) => analysis.query.path.startsWith('expressions/'))
      .map((analysis) => [analysis.query.name, analysis.description?.types]),
  )
  oids = Object.fromEntries(
    Object.values(built.state.queryAnalysis.analyses)
      .filter((analysis) => analysis.query.path.startsWith('expressions/'))
      .map((analysis) => [
        analysis.query.name,
        {
          parameters: analysis.description?.parameterTypeOids ?? [],
          value: analysis.description?.columnTypeOids?.[0] ?? 0,
        },
      ]),
  )
  expressionsModule = {}
  infallibleExpressions = new Set()
  reading = new Set()
  queriesModule = {}
  for (const name of Object.keys(expressions)) {
    const dts = await readFile(join(root, `generated/expressions/types/values/${name}.ts`), 'utf8')
    if (!dts.includes(`export type ${name}Error`)) infallibleExpressions.add(name)
    const runtime = join(root, `generated/expressions/runtime/values/${name}.ts`)
    if ((await readFile(runtime, 'utf8')).includes('(settings: pgsidSettings.Settings'))
      reading.add(name)
    Object.assign(expressionsModule, await import(runtime))
    Object.assign(
      queriesModule,
      await import(join(root, `generated/queries/runtime/values/${name}.ts`)),
    )
  }
  const generated = (await import(typescriptRuntimeModule('pg/numeric'))) as {
    numeric(text: string): Result<unknown, unknown>
  }
  numeric = (text) => must(generated.numeric(text))
  const uuids = (await import(typescriptRuntimeModule('pg/uuid'))) as {
    uuid(text: string): Result<unknown, unknown>
  }
  uuid = (text) => must(uuids.uuid(text))
  ;({ date, timestamp, timestamptz, interval, money, tsvector, tsquery, xml } =
    await publicValueConstructors())
  json = (await publicValueConstructors()).jsonbText
  system = await publicSystemConstructors()
  db = new PGlite()
  await db.exec(schema)
  settings = await pgliteSettings(db)
  known = await typescriptSettings(settings)
  // A generated function holds for every argument, so it takes the plan made without the
  // arguments' values: the server's generic plan, where a parameter is never a constant.
  await db.exec('SET plan_cache_mode = force_generic_plan')
  const { fromPglite } = (await import(typescriptRuntimeModule('queryable'))) as {
    fromPglite(db: PGlite): unknown
  }
  queryable = fromPglite(db)
  const { UnansweredError: thrown } = (await import(typescriptRuntimeModule('index'))) as {
    UnansweredError: typeof UnansweredError
  }
  UnansweredError = thrown
}, 300_000)
afterAll(async () => {
  await db?.close()
  if (root) await rm(root, { recursive: true, force: true })
})

const shown = (value: unknown): string =>
  JSON.stringify(value, (_, item: unknown) =>
    typeof item === 'bigint'
      ? `${item}n`
      : item instanceof Uint8Array
        ? `bytes:${Buffer.from(item).toString('hex')}`
        : item,
  )

// The query's answer, as the expression function reports it.
const expected = async (name: string, args: unknown[]): Promise<string> => {
  const query = queriesModule[name[0]!.toLowerCase() + name.slice(1)]!
  const result = await query(queryable, ...args)
  if (!result.ok) return shown({ ok: false, error: { kind: 'sql', code: result.error.code } })
  return shown({ ok: true, value: (result.value as { value: unknown }).value })
}
const given = (name: string, args: readonly unknown[]): unknown[] =>
  reading.has(name) ? [known, ...args] : [...args]
const actual = (name: string, args: unknown[]): string => {
  const raw = expressionsModule[name[0]!.toLowerCase() + name.slice(1)]!(...given(name, args))
  if (infallibleExpressions.has(name)) return shown({ ok: true, value: raw })
  const result = raw as Outcome
  if (!result.ok)
    return shown({ ok: false, error: { kind: result.error.kind, code: result.error.code } })
  return shown(result)
}

describe('expression functions in TypeScript', () => {
  // An argument's lists are the arrays it is given.
  const cases = (): [string, unknown[]][] =>
    listed().map(([name, args]) => [
      name,
      args.map((arg) =>
        arg !== null && typeof arg === 'object' ? arraysOf(arg, { grid: 2 }) : arg,
      ),
    ])
  const listed = (): [string, unknown[]][] => [
    ['Discounted', [{ price: numeric('100'), rate: numeric('0.15') }]],
    ['Discounted', [{ price: numeric('19.99'), rate: null }]],
    ['Rounded', [{ amount: numeric('2.675'), places: 2 }]],
    ['Rounded', [{ amount: numeric('NaN'), places: 0 }]],
    ['Priced', [{ amount: money(125n) }]],
    ['Priced', [{ amount: money(9223372036854775807n) }]],
    ['Prices', [{ amounts: [money(125n), null, money(-100000n)] }]],
    ['Sum', [{ a: 2, b: 40 }]],
    ['Sum', [{ a: 2147483647, b: 1 }]],
    ['Wide', [{ a: 3037000500n, b: 3037000500n }]],
    ['Quotient', [{ a: 7, b: 2 }]],
    ['Quotient', [{ a: 7, b: 0 }]],
    ['Quotient', [{ a: -2147483648, b: -1 }]],
    ['Ratio', [{ a: 1, b: 3 }]],
    ['Ratio', [{ a: 1, b: 0 }]],
    ['Inferred', [{ a: 41 }]],
    ['Positive', [{ n: 3 }]],
    ['Positive', [{ n: -3 }]],
    ['Positive', [{ n: null }]],
    ['Both', [{ a: true, b: null }]],
    ['Both', [{ a: false, b: null }]],
    ['Greeting', [{ name: 'world' }]],
    ['Short', [{ name: 'abcdef' }]],
    ['Length', [{ name: 'héllo' }]],
    ['Parsed', [{ text: ' 42 ' }]],
    ['Parsed', [{ text: 'forty-two' }]],
    ['Parsed', [{ text: '99999999999' }]],
    ['Label', [{ mood: 'loud' }]],
    ['Louder', [{ mood: 'loud' }]],
    ['Checked', [{ n: 5 }]],
    ['Checked', [{ n: -5 }]],
    ['Moods', [{ moods: ['loud', null, 'calm'] }]],
    ['Moods', [{ moods: [] }]],
    ['Moods', [{ moods: null }]],
    ['Calmed', [{ moods: ['loud', 'calm'] }]],
    ['Calmed', [{ moods: ['loud', null] }]],
    ['Positives', [{ items: [1, 2] }]],
    ['Positives', [{ items: [1, -2] }]],
    ['Positives', [{ items: [null] }]],
    ['Listed', [{ a: 1, b: null }]],
    ['Appended', [{ items: [1, 2], item: 3 }]],
    ['Appended', [{ items: [], item: 3 }]],
    ['Counted', [{ items: [] }]],
    [
      'Overlap',
      [
        {
          a: {
            empty: false,
            lower: { value: 1, inclusive: true },
            upper: { value: 5, inclusive: false },
          },
          b: { empty: false, lower: { value: 4, inclusive: true }, upper: null },
        },
      ],
    ],
    [
      'Joined',
      [
        {
          a: {
            empty: false,
            lower: { value: 1, inclusive: true },
            upper: { value: 5, inclusive: false },
          },
          b: { empty: false, lower: { value: 5, inclusive: true }, upper: null },
        },
      ],
    ],
    [
      'Same',
      [
        {
          id: uuid('6f1c2c3e-8c4b-4b55-9f37-3f1d2c3b4a59'),
          other: uuid('6F1C2C3E-8C4B-4B55-9F37-3F1D2C3B4A59'),
        },
      ],
    ],
    ['Coalesced', [{ a: null, b: null }]],
    ['Coalesced', [{ a: null, b: 7 }]],
    ['Picked', [{ n: 1 }]],
    ['Picked', [{ n: null }]],
    ['Positional', [5, 7]],
    ['Later', [{ day: date('2024-02-28'), days: 2 }]],
    ['Stamp', [{ at: timestamp(0n) }]],
    ['Doubled', [{ span: interval(1, 2, 3000000n) }]],
    ['Bytes', [{ data: new Uint8Array([1, 2, 3]) }]],
    ['Queried', [{ doc: json('{"a": 1}'), path: system.jsonpath('$.a') }]],
    ['Queried', [{ doc: json('{"a": 1}'), path: system.jsonpath('$.a / 0') }]],
    ['Queried', [{ doc: json('{"a": "x"}'), path: system.jsonpath('$.a.datetime()') }]],
    ['Queried', [{ doc: json('[1, 2]'), path: system.jsonpath('strict $[5]') }]],
    ['Queried', [{ doc: json('{"a": 1}'), path: system.jsonpath('$.a + "x"') }]],
    ['Replaced', [{ doc: json('{"a": {"b": 1}}'), v: json('2') }]],
    ['Replaced', [{ doc: json('1'), v: json('2') }]],
    ['Built', [{ n: 1, name: 'one' }]],
    // A NUL in any parameter's text is refused before the type's input reads it.
    ['Greeting', [{ name: 'a\u0000b' }]],
    ['Length', [{ name: 'h\u00e9\u0000' }]],
    ['Parsed', [{ text: '4\u00002' }]],
    ['Path', [{ path: system.jsonpath('$.a[*] ? (@ > 1)') }]],
    ['Markup', [{ doc: xml('<?xml version="1.0"?><a>h\u00e9llo</a>') }]],
    ['Marked', [{ doc: xml('<?xml version="1.0"?><a/>') }]],
    ['Vector', [{ v: tsvector('h\u00e9llo:2 a:1A') }]],
    ['Searched', [{ q: tsquery('a & h\u00e9llo:*') }]],
    ['Granted', [{ a: system.aclitem('=r/\u0000postgres') }]],
    ['Unplannable', [{ t: 'abc' }]],
    ['Unplannable', [{ t: 'a\u0000' }]],
    ['Unplannable', [{ t: null }]],
    ['UnplannableSecond', [{ a: 'a\u0000', t: 'ok' }]],
    ['UnplannableSecond', [{ a: 'a', t: 'ok' }]],
    ['Located', [{ x: 1.5, y: -2 }]],
    ['Logged', [{ lsn: system.pg_lsn('16/B374D848') }]],
    ['Byte', [{ b: system['"char"']('\\303') }]],
    ['Byte', [{ b: system['"char"']('') }]],
    ['Tuple', [{ t: system.tid('(1,7)') }]],
    ['Snapped', [{ s: system.pg_snapshot('10:20:12,15') }]],
    ['Txids', [{ s: system.txid_snapshot('10:20:12,15') }]],
    ['Keys', [{ v: system.int2vector('1 -2') }]],
    ['Keys', [{ v: system.int2vector('') }]],
    ['TypeIds', [{ v: system.oidvector('23 4294967295') }]],
    ['Portal', [{ c: system.refcursor('portal one') }]],
    ['Portal', [{ c: system.refcursor('a\u0000') }]],
    ['Member', [{ n: 2, m: 5 }]],
    ['Member', [{ n: 5, m: null }]],
    ['Member', [{ n: 3, m: 3 }]],
    ['Existing', [{ n: 1 }]],
    ['Existing', [{ n: -1 }]],
    ['Existing', [{ n: null }]],
    ['Single', [{ n: 3, m: 1 }]],
    ['Single', [{ n: 3, m: 0 }]],
    ['Single', [{ n: 3, m: 5 }]],
    ['Single', [{ n: 2147483647, m: 1 }]],
    ['Gathered', [{ a: 1, b: null }]],
    ['Gathered', [{ a: null, b: null }]],
    ['Bounded', [{ n: 3, a: 1, b: 2 }]],
    ['Bounded', [{ n: 2, a: 1, b: null }]],
    ['Bounded', [{ n: 1, a: 1, b: null }]],
    ['Grid', [{ a: 1 }]],
    [
      'Extended',
      [
        {
          grid: [
            [1, 2],
            [3, 4],
          ],
        },
      ],
    ],
    ['Extended', [{ grid: [[1, 2, 3]] }]],
    ['Either', [{ items: arrayOf([1, 2]) }]],
    ['Either', [{ items: arrayOf([[1], [2]], 2) }]],
    ['Ranged', [{ n: 3, m: 5 }]],
    ['Ranged', [{ n: 7, m: 5 }]],
    ['Ranged', [{ n: 3, m: null }]],
    ['Doubles', [{ items: [1, null, 3] }]],
    ['Doubles', [{ items: [] }]],
    ['Totaled', [{ items: [1, null, 3] }]],
    ['Totaled', [{ items: [] }]],
    ['Sorted', [{ items: [3, 1, 2, 4] }]],
    ['Distinct', [{ items: [2, null, 1, 2, null] }]],
    ['United', [{ n: 2, items: [3, 2, 2] }]],
    ['United', [{ n: 5, items: [1, null] }]],
    ['Expanded', [{ items: [1, 0] }]],
    ['Once', [{ items: [1, 0] }]],
    ['Pinned', [{ items: [3, 1] }]],
    ['Hashed', [{ n: 5, items: [2, 1] }]],
    ['Hashed', [{ n: 5, items: [2, 0] }]],
    ['Hashed', [{ n: 10, items: [2, 1] }]],
    ['Hashed', [{ n: 3, items: [2, 0] }]],
    ['Hashed', [{ n: 3, items: [2, null] }]],
    ['Excluded', [{ n: 5, items: [2, 0] }]],
    ['Excluded', [{ n: 3, items: [2, null] }]],
    ['Unequal', [{ n: 5, items: [2, 0] }]],
    ['Guarded', [{ n: 1 }]],
    ['Fallback', [{ a: 5 }]],
    ['Unread', [{ n: 5 }]],
    ['Unread', [{ n: -5 }]],
    ['Unplanned', [{ n: 5 }]],
    ['Unplanned', [{ n: -5 }]],
    ['CalmAnd', [{ mood: 'calm' }]],
    ['CalmAnd', [{ mood: 'loud' }]],
    ['CalmAnd', [{ mood: null }]],
    ['NotCalm', [{ mood: 'calm' }]],
    ['NotCalm', [{ mood: null }]],
    ['CalmOr', [{ mood: 'loud' }]],
    ['CalmTested', [{ mood: 'loud' }]],
    ['CalmTested', [{ mood: null }]],
    ['Nested', [{ mood: 'loud', n: 1 }]],
    ['Nested', [{ mood: null, n: 1 }]],
    ['Nested', [{ mood: 'calm', n: null }]],
    ['CalmWhen', [{ n: 1, mood: 'calm' }]],
    ['CalmWhen', [{ n: 0, mood: 'calm' }]],
    ['CalmWhen', [{ n: 1, mood: null }]],
    ['FoldedWhen', [{ n: 1, m: 2 }]],
    ['FoldedWhen', [{ n: 1, m: 3 }]],
    ['FoldedWhen', [{ n: -1, m: 2 }]],
    ['LeapOr', [{ day: date('2024-02-29') }]],
    ['LeapOr', [{ day: date('2024-03-01') }]],
    ['PairAnd', [{ items: [1, 2] }]],
    ['PairAnd', [{ items: [1, null] }]],
    ['AboveAnd', [{ n: 2 }]],
    ['AboveAnd', [{ n: -1 }]],
    ['Truthy', [{ a: true }]],
    ['Truthy', [{ a: false }]],
    ['Truthy', [{ a: null }]],
    ['NextDay', [{ at: timestamptz(1710102600000000n) }]],
  ]
  it('computes what PostgreSQL computes, or the error it raises', async () => {
    const outcomes = { values: 0, errors: 0 }
    for (const [name, args] of cases()) {
      const answer = await expected(name, args)
      outcomes[answer.startsWith('{"ok":true') ? 'values' : 'errors']++
      expect({ name, args: shown(args), result: actual(name, args) }).toEqual({
        name,
        args: shown(args),
        result: answer,
      })
    }
    // The sweep covers both values and the errors PostgreSQL raises, by SQLSTATE.
    expect(outcomes).toEqual({ values: 127, errors: 37 })
  })
  it('take a label alone, which its reader refuses any other text for as PostgreSQL does', async () => {
    const { enumParser, enumType } = (await import(typescriptRuntimeModule('pg/enum'))) as {
      enumParser(type: unknown): (text: string) => { ok: boolean; error: { code: string } }
      enumType(name: string, labels: readonly string[]): unknown
    }
    const parse = enumParser(enumType('public.mood', ['calm', 'loud']))
    for (const text of ['quiet', 'calm\u0000']) {
      const refused = await db.query('SELECT $1::mood', [text]).then(
        () => 'taken',
        ({ code }: { code: string }) => code,
      )
      expect([text, parse(text)]).toMatchObject([text, { ok: false, error: { code: refused } }])
      for (const [name, args] of [
        ['Label', { mood: text }],
        ['Moods', arraysOf({ moods: [text] })],
      ] as const) {
        const message = `Parameter ${name === 'Label' ? 'mood' : 'moods'} holds a malformed public.mood value`
        expect(() => actual(name, [args])).toThrow(new TypeError(message))
        await expect(expected(name, [args])).rejects.toThrow(new TypeError(message))
      }
    }
  })
  it('types parameters, narrowed outcomes, and per-code SQL errors in TypeScript', async () => {
    await writeFile(
      join(root, 'usage.ts'),
      `import { both } from './generated/expressions/runtime/values/Both.js'
import { discounted } from './generated/expressions/runtime/values/Discounted.js'
import { ordered } from './generated/expressions/runtime/values/Ordered.js'
import { positional } from './generated/expressions/runtime/values/Positional.js'
import { quotient } from './generated/expressions/runtime/values/Quotient.js'
import { sum } from './generated/expressions/runtime/values/Sum.js'
import { label, type LabelParams } from './generated/expressions/runtime/values/Label.js'
import { picked } from './generated/expressions/runtime/values/Picked.js'
import type { QueriedError } from './generated/expressions/runtime/values/Queried.js'
import type { ReplacedError } from './generated/expressions/runtime/values/Replaced.js'
import { numeric, type Numeric } from '@pgsid/runtime/pg/numeric'
import * as pg from '@pgsid/runtime/pg'
import type { ConversionError, ExpressionError, Result, SqlError } from '@pgsid/runtime/queryable'
import type { Settings } from '@pgsid/runtime'
declare const settings: Settings
declare function expectType<T>(value: T): void
// An integer parameter takes its type's value, which its constructor makes.
const int4 = (value: number) => pg.must(pg.int4(value)).value
declare const price: Numeric
const result = discounted({ price, rate: null })
expectType<Result<Numeric | null, ExpressionError>>(result)
if (!result.ok) expectType<'sql' | 'conversion'>(result.error.kind)
const ord = ordered(settings, { a: 'a', b: 'b' })
// @ts-expect-error a value left to the database is thrown, not returned
if (!ord.ok && ord.error.kind === 'database') void ord
// @ts-expect-error a value the evaluator does not compute is thrown, not returned
if (!ord.ok && ord.error.kind === 'unsupported') void ord
// Infallible boolean expression returns its value directly with no Result wrapper.
expectType<boolean | null>(both({ a: true, b: false }))
// Narrowed integer expressions carry only their reachable arms and literal SQLSTATE codes.
const q = quotient({ a: int4(7), b: int4(2) })
expectType<Result<pg.Int4 | null, SqlError<'22003' | '22012'> | ConversionError>>(q)
if (!q.ok) {
  // @ts-expect-error Quotient's error has no arm for an unanswered value
  if (q.error.kind === 'unanswered') void q.error
  if (q.error.kind === 'sql') {
    expectType<'22003' | '22012'>(q.error.code)
    // @ts-expect-error Quotient cannot raise 23514
    if (q.error.code === '23514') void q.error
  }
}
const s = sum({ a: int4(1), b: int4(2) })
if (!s.ok && s.error.kind === 'sql') {
  expectType<'22003'>(s.error.code)
  // @ts-expect-error Sum cannot raise 22012
  if (s.error.code === '22012') void s.error
}
expectType<Result<string, ExpressionError>>(picked({ n: int4(1) }))
// The SQLSTATEs the server raises inside the jsonpath executor and jsonb_set are declared ones.
type QueriedCode = Extract<QueriedError, { kind: 'sql' }>['code']
expectType<QueriedCode>('22012')
expectType<QueriedCode>('22031')
expectType<QueriedCode>('22033')
expectType<QueriedCode>('22038')
expectType<Extract<ReplacedError, { kind: 'sql' }>['code']>('22023')
expectType<Result<pg.Int4 | null, ExpressionError>>(positional(int4(5), int4(7)))
type Mood = NonNullable<LabelParams['mood']>
const mood = pg.enumLabels<Mood>(['calm', 'loud'])
expectType<Result<Mood | null, ExpressionError>>(label(settings, { mood: mood.calm }))
// @ts-expect-error a label's text is not a value of the enum
label(settings, { mood: 'calm' })
// @ts-expect-error a numeric is the numeric module's value, not its text
discounted({ price: '1', rate: null })
// @ts-expect-error an enum takes its labels only
label(settings, { mood: 'quiet' })
// @ts-expect-error an integer parameter takes its type's value, not a bare number
sum({ a: 1, b: int4(2) })
void numeric
`,
    )
    await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
    expect(strictestDiagnostics([join(root, 'usage.ts')])).toEqual([])
  }, 120_000)

  it('describes every type an expression reaches by its catalog row', () => {
    // A type's binary input and output functions, as the catalog names them: a composite's are
    // the record's, an array's the generic array's, and a domain reads through its own and
    // writes through its base type's.
    const io = (receive: string, receiveArgs: string, send: string, sendArg: string) => ({
      receive: `function:["pg_catalog","${receive}"](${receiveArgs})`,
      send: `function:["pg_catalog","${send}"](${sendArg})`,
    })
    const scalar = (name: string, type: string) =>
      io(`${name}recv`, 'pg_catalog.internal', `${name}send`, type)
    const base = (oid: number, name: string, functions: object) => ({
      oid,
      name,
      kind: 'base',
      ...functions,
    })
    const typed = 'pg_catalog.internal,pg_catalog.oid,pg_catalog.int4'
    expect(described['Built']).toEqual([
      base(23, 'pg_catalog.int4', scalar('int4', 'pg_catalog.int4')),
      base(25, 'pg_catalog.text', scalar('text', 'pg_catalog.text')),
      {
        oid: expect.any(Number),
        name: 'public.pair',
        kind: 'composite',
        fields: [
          { name: 'left_side', type: 23 },
          { name: 'right_side', type: 25 },
        ],
        ...io('record_recv', typed, 'record_send', 'pg_catalog.record'),
      },
    ])
    expect(described['Listed']).toEqual([
      base(23, 'pg_catalog.int4', scalar('int4', 'pg_catalog.int4')),
      {
        oid: 1007,
        name: 'pg_catalog._int4',
        kind: 'array',
        element: 23,
        ...io('array_recv', typed, 'array_send', 'pg_catalog.anyarray'),
      },
    ])
    // A point has an element type, its coordinates, yet is no array.
    expect(described['Located']).toEqual([
      base(
        600,
        'pg_catalog.point',
        io('point_recv', 'pg_catalog.internal', 'point_send', 'pg_catalog.point'),
      ),
      base(701, 'pg_catalog.float8', scalar('float8', 'pg_catalog.float8')),
    ])
    expect(described['Checked']).toEqual([
      base(23, 'pg_catalog.int4', scalar('int4', 'pg_catalog.int4')),
      {
        oid: expect.any(Number),
        name: 'public.positive',
        kind: 'domain',
        base: 23,
        ...io('domain_recv', typed, 'int4send', 'pg_catalog.int4'),
      },
    ])
    expect(described['Label']).toEqual([
      {
        oid: expect.any(Number),
        name: 'public.mood',
        kind: 'enum',
        labels: ['calm', 'loud'],
        ...io('enum_recv', 'pg_catalog.internal,pg_catalog.oid', 'enum_send', 'pg_catalog.anyenum'),
      },
    ])
  })

  it('answers by the settings it is given what the database decides', async () => {
    // The collation orders the texts, and the character type maps their case.
    for (const [name, args] of [
      ['Ordered', [{ a: 'a', b: 'b' }]],
      ['Ordered', [{ a: 'B', b: 'a' }]],
      ['Upper', [{ name: 'h\u00e9llo' }]],
      ['Upper', [{ name: 'straße' }]],
      ['Collated', [{ n: 1 }]],
    ] as const)
      expect(actual(name, [...args]), name).toEqual(await expected(name, [...args]))
  })

  it('throws for a value that depends on the database', async () => {
    // The database's roles are none of its settings.
    let thrown: unknown
    try {
      actual('Granted', [{ a: system.aclitem('=r/postgres') }])
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(UnansweredError)
    expect(thrown).toMatchObject({
      message: 'pgsid: Granted is unanswered: The value depends on the database or the session.',
      function: 'Granted',
      reason: 'The value depends on the database or the session.',
      settings: [],
      collation: undefined,
    })
  })
  it('drops sort keys pinned by a WHERE equality as PostgreSQL does', async () => {
    // With x = 1 in WHERE, PostgreSQL marks ORDER BY x redundant and stops at the first row.
    expect(actual('Pinned', [{ items: arrayOf([1, 0]) }])).toEqual(
      await expected('Pinned', [{ items: arrayOf([1, 0]) }]),
    )
  })
  it('throws for a value the evaluator does not compute, saying so', async () => {
    const picked = (await fed('Picked', "{ kind: 'Unimplemented' }"))['picked']!
    expect(() => picked(...given('Picked', [{ n: 1 }]))).toThrow(
      'pgsid: Picked is unanswered: The evaluator does not implement the behaviour the value needs.',
    )
  })
  // The evaluator's text handed over in place of what it computes, as one that computed it would.
  const fed = async (name: string, text: string) => {
    const generated = await readFile(
      join(root, `generated/expressions/runtime/values/${name}.ts`),
      'utf8',
    )
    const replaced = generated.replace(
      /const text = _pgsidExpression\.expressionText\("\w+", _checkRust\.\w+\(.*\)\);/u,
      `const text = _pgsidExpression.expressionText("${name}", ${text});`,
    )
    expect(replaced).not.toBe(generated)
    const path = join(root, `generated/expressions/runtime/values/${name}Fed${fedCount++}.ts`)
    await writeFile(path, replaced)
    return (await import(path)) as Record<string, (...args: unknown[]) => Outcome>
  }
  let fedCount = 0
  it('fails as reading into the value type fails, for a NULL its type cannot hold', async () => {
    // The value is text that is never NULL, so a NULL is no value of its type.
    const picked = (await fed('Picked', "{ kind: 'Null' }"))['picked']!(
      ...given('Picked', [{ n: 1 }]),
    ) as {
      ok: boolean
      error?: { kind: string; message: string }
    }
    expect({ ok: picked.ok, kind: picked.error?.kind, message: picked.error?.message }).toEqual({
      ok: false,
      kind: 'conversion',
      message: 'The value is NULL, which its type cannot hold',
    })
  })
  it('fails as reading into the value type fails, for a text its codec cannot read', async () => {
    const listed = (await fed('Listed', "{ kind: 'Value', value: 'not an array' }"))['listed']!(
      ...given('Listed', [{ a: 1, b: 2 }]),
    ) as {
      ok: boolean
      error?: { kind: string; message: string; cause?: unknown }
    }
    expect({ ok: listed.ok, kind: listed.error?.kind }).toEqual({ ok: false, kind: 'conversion' })
    // The codec's own error is kept as the cause, its message as the failure's.
    expect(listed.error?.cause).toBeInstanceOf(Error)
    expect(listed.error?.message).toBe((listed.error?.cause as Error).message)
  })
  it('keeps the first row when a WHERE equality makes DISTINCT constant', async () => {
    // With x = 1 in WHERE, PostgreSQL's planner proves DISTINCT x constant and stops at the first row.
    expect(actual('Equated', [{ items: arrayOf([1, 0]) }])).toEqual(
      await expected('Equated', [{ items: arrayOf([1, 0]) }]),
    )
  })
})

// The same expressions in Go. A case gives each parameter as the text a client sends; the Go test
// reads those texts into the generated parameters through the package's own type map, and reads
// the server's answer into the value's type, so the two are compared as Go values.
const goCases: [string, (string | null)[]][] = [
  ['Discounted', ['100', '0.15']],
  ['Discounted', ['19.99', null]],
  ['Rounded', ['2.675', '2']],
  ['Rounded', ['NaN', '0']],
  ['Sum', ['2', '40']],
  ['Sum', ['2147483647', '1']],
  ['Wide', ['3037000500', '3037000500']],
  ['Quotient', ['7', '2']],
  ['Quotient', ['7', '0']],
  ['Quotient', ['-2147483648', '-1']],
  ['Ratio', ['1', '3']],
  ['Ratio', ['1', '0']],
  ['Inferred', ['41']],
  ['Positive', ['3']],
  ['Positive', [null]],
  ['Both', ['t', null]],
  ['Both', ['f', null]],
  ['Greeting', ['world']],
  ['Short', ['abcdef']],
  ['Length', ['héllo']],
  ['Parsed', [' 42 ']],
  ['Parsed', ['forty-two']],
  ['Parsed', ['99999999999']],
  ['Label', ['loud']],
  ['Louder', ['loud']],
  ['Checked', ['5']],
  ['Checked', ['-5']],
  ['Moods', ['{loud,calm}']],
  ['Moods', ['{}']],
  ['Calmed', ['{loud,calm}']],
  ['Calmed', ['{loud}']],
  ['Positives', ['{1,2}']],
  ['Positives', ['{1,-2}']],
  ['Listed', ['1', '2']],
  // A NULL element is read into the element's null wrapper.
  ['Listed', ['1', null]],
  ['Appended', ['{1,2}', '3']],
  ['Appended', ['{}', '3']],
  ['Counted', ['{}']],
  ['Overlap', ['[1,5)', '[4,)']],
  ['Joined', ['[1,5)', '[5,)']],
  ['Later', ['2024-02-28', '2']],
  ['Stamp', ['2000-01-01 00:00:00']],
  ['Doubled', ['1 mon 2 days 00:00:03']],
  ['Same', ['6f1c2c3e-8c4b-4b55-9f37-3f1d2c3b4a59', '6F1C2C3E-8C4B-4B55-9F37-3F1D2C3B4A59']],
  ['Field', ['{"a": [1, 2]}']],
  ['Merged', ['{"a": 1}', '{"b": 2}']],
  ['Queried', ['{"a": 1}', '$.a']],
  ['Queried', ['{"a": 1}', '$.a / 0']],
  ['Queried', ['{"a": "x"}', '$.a.datetime()']],
  ['Queried', ['[1, 2]', 'strict $[5]']],
  ['Queried', ['{"a": 1}', '$.a + "x"']],
  ['Replaced', ['{"a": {"b": 1}}', '2']],
  ['Replaced', ['1', '2']],
  ['Bytes', ['\\x010203']],
  ['Coalesced', [null, null]],
  ['Coalesced', [null, '7']],
  ['Picked', ['1']],
  ['Picked', [null]],
  ['Built', ['1', 'one']],
  // A NUL in any parameter's text is refused before the type's input reads it.
  ['Greeting', ['a\u0000b']],
  ['Unplannable', ['abc']],
  ['Unplannable', ['a\u0000']],
  ['Unplannable', [null]],
  ['UnplannableSecond', ['a\u0000', 'ok']],
  ['UnplannableSecond', ['a', 'ok']],
  ['Length', ['h\u00e9\u0000']],
  ['Parsed', ['4\u00002']],
  ['Built', ['1', 'o\u0000ne']],
  ['Path', ['$.a[*] ? (@ > 1)']],
  ['Markup', ['<a>h\u00e9llo</a>']],
  ['Markup', ['<?xml version="1.0"?><a>h\u00e9llo</a>']],
  ['Marked', ['<?xml version="1.0"?><a/>']],
  ['Vector', ['h\u00e9llo:2 a:1A']],
  ['Searched', ['a & h\u00e9llo:*']],
  ['Granted', ['=r/\u0000postgres']],
  ['Located', ['1.5', '-2']],
  ['Positional', ['5', '7']],
  ['Priced', ['$1.25']],
  ['Priced', ['$92,233,720,368,547,758.07']],
  ['Prices', ['{$1.25,NULL,"-$1,000.00"}']],
  // Types pgx registers no codec for, which pass through the Go types' text reading and writing.
  ['Zoned', ['10:00:00+02']],
  ['Logged', ['16/B374D848']],
  ['Byte', ['\\303']],
  ['Byte', ['']],
  ['Tuple', ['(1,7)']],
  ['Snapped', ['10:20:12,15']],
  ['Txids', ['10:20:12,15']],
  ['Keys', ['1 -2']],
  ['Keys', ['']],
  ['TypeIds', ['23 4294967295']],
  ['Portal', ['portal one']],
  ['Portal', ['a\u0000']],
  ['Member', ['2', '5']],
  ['Member', ['5', null]],
  ['Existing', ['1']],
  ['Existing', [null]],
  ['Single', ['3', '1']],
  ['Single', ['3', '0']],
  ['Single', ['3', '5']],
  ['Single', ['2147483647', '1']],
  ['Gathered', ['1', null]],
  ['Gathered', [null, null]],
  ['Bounded', ['3', '1', '2']],
  ['Bounded', ['2', '1', null]],
  ['Grid', ['1']],
  ['Extended', ['{{1,2},{3,4}}']],
  ['Either', ['{1,2}']],
  ['Either', ['{{1},{2}}']],
  ['Ranged', ['3', '5']],
  ['Ranged', ['7', '5']],
  // A slice of values holds no NULL element; the other targets read one.
  ['Doubles', ['{1,2,3}']],
  ['Totaled', ['{1,2,3}']],
  ['Totaled', ['{}']],
  ['Sorted', ['{3,1,2,4}']],
  ['Distinct', ['{3,1,3,2}']],
  ['United', ['2', '{3,2,2}']],
  ['United', ['5', '{1,1}']],
  ['Expanded', ['{1,0}']],
  ['Once', ['{1,0}']],
  ['Pinned', ['{3,1}']],
  ['Pinned', ['{1,0}']],
  ['Equated', ['{1,0}']],
  ['Hashed', ['5', '{2,1}']],
  ['Hashed', ['5', '{2,0}']],
  ['Hashed', ['10', '{2,1}']],
  ['Excluded', ['5', '{2,0}']],
  ['Unequal', ['5', '{2,0}']],
  ['Guarded', ['1']],
  ['Fallback', ['5']],
  ['Unread', ['5']],
  ['Unread', ['-5']],
  ['Unplanned', ['5']],
  ['Unplanned', ['-5']],
  ['CalmAnd', ['calm']],
  ['CalmAnd', ['loud']],
  ['CalmAnd', [null]],
  ['NotCalm', ['calm']],
  ['NotCalm', [null]],
  ['CalmOr', ['loud']],
  ['CalmTested', ['loud']],
  ['CalmTested', [null]],
  ['Nested', ['loud', '1']],
  ['Nested', [null, '1']],
  ['Nested', ['calm', null]],
  ['CalmWhen', ['1', 'calm']],
  ['CalmWhen', ['0', 'calm']],
  ['CalmWhen', ['1', null]],
  ['FoldedWhen', ['1', '2']],
  ['FoldedWhen', ['1', '3']],
  ['FoldedWhen', ['-1', '2']],
  ['LeapOr', ['2024-02-29']],
  ['LeapOr', ['2024-03-01']],
  ['PairAnd', ['{1,2}']],
  ['PairAnd', ['{2,1}']],
  ['AboveAnd', ['2']],
  ['AboveAnd', ['-1']],
  ['Truthy', ['t']],
  ['Truthy', ['f']],
  ['Truthy', [null]],
  ['NextDay', ['2024-03-10 20:30:00+00']],
  // The database's settings order the texts and map their case.
  ['Ordered', ['a', 'b']],
  ['Ordered', ['B', 'a']],
  ['Upper', ['h\u00e9llo']],
  ['Upper', ['straße']],
  ['Collated', ['1']],
]
const goUndecided: [string, (string | null)[]][] = [['Granted', ['=r/postgres']]]
// Texts that are no label of an enum, of which no parameter is read.
const goUnread: [string, (string | null)[]][] = [
  ['Label', ['quiet']],
  ['Moods', ['{quiet}']],
]
const goChosen: [string, (string | null)[], string][] = []

describe('expression functions in Go', () => {
  it('computes what PostgreSQL computes, or the error it raises', async () => {
    const text: Record<number, (value: string) => string> = {}
    for (let oid = 1; oid < 65536; oid++) text[oid] = (value) => value
    const cases = []
    const outcomes = { values: 0, errors: 0 }
    for (const [name, params] of goCases) {
      const sql = queriesModule[`${name[0]!.toLowerCase()}${name.slice(1)}Sql`] as unknown as string
      let expected: { text: string | null } | { code: string }
      try {
        const result = await db.query<unknown[]>(sql, params, {
          rowMode: 'array',
          parsers: text,
          serializers: text as Record<number, (value: unknown) => string>,
        })
        expected = { text: (result.rows[0]![0] as string | null) ?? null }
        outcomes.values++
      } catch (error) {
        expected = { code: (error as { code: string }).code }
        outcomes.errors++
      }
      cases.push({
        name,
        params,
        parameterOids: oids[name]!.parameters,
        valueOid: oids[name]!.value,
        ...expected,
      })
    }
    for (const [name, params] of goUndecided)
      cases.push({
        name,
        params,
        parameterOids: oids[name]!.parameters,
        valueOid: oids[name]!.value,
        undecided: true,
      })
    for (const [name, params] of goUnread)
      cases.push({
        name,
        params,
        parameterOids: oids[name]!.parameters,
        valueOid: oids[name]!.value,
        unread: true,
      })
    expect(outcomes).toEqual({ values: 128, errors: 37 })
    for (const [name, params, code] of goChosen)
      cases.push({
        name,
        params,
        parameterOids: oids[name]!.parameters,
        valueOid: oids[name]!.value,
        code,
      })
    const directory = join(root, 'generated/go/expressions/values')
    await writeFile(join(directory, 'cases.json'), JSON.stringify(cases))
    const names = [...new Set([...goCases, ...goUndecided, ...goChosen].map(([name]) => name))]
    await writeFile(
      join(directory, 'expressions_test.go'),
      `package values

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"reflect"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	pgsid "github.com/racinette/pgsid/go"
	pgsiddb "example.com/expressions/generated/go/schema/pgsid/db"
)

type expressionCase struct {
	Name          string
	Params        []*string
	ParameterOids []uint32
	ValueOid      uint32
	Text          *string
	Code          string
	Undecided     bool
	Unread        bool
}

var functions = map[string]any{
${names.map((name) => `\t${JSON.stringify(name)}: ${name},`).join('\n')}
}

// A dimension union is read as queries read it, through the declared dimensions' check.
func unionTarget(name string, target any) any {
	switch name {
	case "Either":
		return pgsid.ArrayChoiceTarget[pgsid.Array1Or2[int32]](target, pgsid.ArrayColumn{Query: name}, pgsid.Array1[int32]{}, pgsid.Array2[int32]{})
	}
	return target
}

var unionParameters = map[string]int{"Either": 0}

// The one kind a failure is, or every kind it passes for when it is not exactly one.
func kind(err error) string {
	var kinds []string
	var sqlError *pgsid.SQLError
	var unanswered pgsid.UnansweredError
	var conversion *pgsid.ConversionError
	if errors.As(err, &sqlError) {
		kinds = append(kinds, "sql")
	}
	if errors.As(err, &unanswered) {
		kinds = append(kinds, "unanswered")
	}
	if errors.As(err, &conversion) {
		kinds = append(kinds, "conversion")
	}
	return strings.Join(kinds, " and ")
}

func texts(values []*string) []any {
	shown := make([]any, len(values))
	for i, value := range values {
		if value == nil {
			shown[i] = nil
		} else {
			shown[i] = *value
		}
	}
	return shown
}

// What a function returns, or what it panics with for a value it does not answer; any other panic
// goes on.
func called(function reflect.Value, params reflect.Value) (results []reflect.Value, unanswered *pgsid.UnansweredError) {
	defer func() {
		if recovered := recover(); recovered != nil {
			answer, ok := recovered.(pgsid.UnansweredError)
			if !ok {
				panic(recovered)
			}
			unanswered = &answer
		}
	}()
	arguments := []reflect.Value{params}
	if function.Type().NumIn() == 2 {
		arguments = []reflect.Value{reflect.ValueOf(serverSettings()), params}
	}
	return function.Call(arguments), nil
}

${goSettings('serverSettings', settings)}

// Whether two values are the same: a text search, xml, array or composite value keeps what it was made from
// beside its parts, so it is compared by its text.
func same(a, b any) bool {
	switch a := a.(type) {
	case pgsid.Null[pgsid.JSONPath]:
		b := b.(pgsid.Null[pgsid.JSONPath])
		return a.Valid == b.Valid && a.V.String() == b.V.String()
	case pgsid.Null[pgsid.XML]:
		b := b.(pgsid.Null[pgsid.XML])
		return a.Valid == b.Valid && a.V.String() == b.V.String()
	case pgsid.Null[pgsid.Tsvector]:
		b := b.(pgsid.Null[pgsid.Tsvector])
		return a.Valid == b.Valid && a.V.String() == b.V.String()
	case pgsid.Null[pgsid.Tsquery]:
		b := b.(pgsid.Null[pgsid.Tsquery])
		return a.Valid == b.Valid && a.V.String() == b.V.String()
	}
	if left, ok := container(a); ok {
		right, _ := container(b)
		return left == right
	}
	return reflect.DeepEqual(a, b)
}

// The text of an array or a composite, or of a wrapper of one, and "" for a NULL.
func container(value any) (string, bool) {
	held, valid := reflect.ValueOf(value), true
	if held.Kind() == reflect.Struct && held.NumField() == 2 && held.Type().Field(0).Name == "V" {
		held, valid = held.Field(0), held.Field(1).Bool()
	}
	if !held.Type().Implements(reflect.TypeFor[interface{ DimensionCount() int }]()) &&
		!held.Type().Implements(reflect.TypeFor[interface{ Composite_type() pgsid.CompositeType }]()) {
		return "", false
	}
	if !valid {
		return "", true
	}
	return held.Interface().(fmt.Stringer).String(), true
}

func TestExpressions(t *testing.T) {
	types := expressionTypeMap()
	pgsid.RegisterCarriedSettings(types, serverSettings())
	data, err := os.ReadFile("cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []expressionCase
	if err := json.Unmarshal(data, &cases); err != nil {
		t.Fatal(err)
	}
	for _, c := range cases {
		function := reflect.ValueOf(functions[c.Name])
		params := reflect.New(function.Type().In(function.Type().NumIn() - 1)).Elem()
		for i := 0; i < params.NumField(); i++ {
			if c.Params[i] == nil {
				continue
			}
			target := params.Field(i).Addr().Interface()
			if index, ok := unionParameters[c.Name]; ok && index == i {
				target = unionTarget(c.Name, target)
			}
			err := types.Scan(c.ParameterOids[i], pgtype.TextFormatCode, []byte(*c.Params[i]), target)
			if c.Unread {
				if err == nil || !strings.Contains(err.Error(), \`"quiet" is not among the labels public.mood had when this code was generated\`) {
					t.Errorf("%s: parameter %d: %v", c.Name, i+1, err)
				}
				continue
			}
			if err != nil {
				t.Fatalf("%s: parameter %d: %v", c.Name, i+1, err)
			}
		}
		if c.Unread {
			continue
		}
		results, unanswered := called(function, params)
		if c.Undecided {
			want := pgsid.UnansweredError{Function: c.Name, Reason: "The value depends on the database or the session."}
			if unanswered == nil || !reflect.DeepEqual(*unanswered, want) || unanswered.Error() != "pgsid: "+c.Name+" is unanswered: "+want.Reason {
				t.Errorf("%s %v: got %v, %v; want a panic with %v", c.Name, texts(c.Params), results, unanswered, want)
			}
			continue
		}
		if unanswered != nil {
			t.Errorf("%s %v: %v", c.Name, texts(c.Params), unanswered)
			continue
		}
		value := results[0].Interface()
		var err error
		if len(results) > 1 {
			err, _ = results[1].Interface().(error)
		}
		switch {
		case c.Code != "":
			var sqlError *pgsid.SQLError
			if kind(err) != "sql" || !errors.As(err, &sqlError) || sqlError.SQLState() != c.Code || err.Error() != sqlError.Message()+" (SQLSTATE "+c.Code+")" {
				t.Errorf("%s %v: got %v, %v; want SQLSTATE %s", c.Name, texts(c.Params), value, err, c.Code)
			}
		default:
			if err != nil {
				t.Errorf("%s %v: %v", c.Name, texts(c.Params), err)
				continue
			}
			expected := reflect.New(results[0].Type())
			if c.Text != nil {
				if err := types.Scan(c.ValueOid, pgtype.TextFormatCode, []byte(*c.Text), unionTarget(c.Name, expected.Interface())); err != nil {
					t.Fatalf("%s: server value %q: %v", c.Name, *c.Text, err)
				}
			}
			if !same(value, expected.Elem().Interface()) {
				t.Errorf("%s %v: got %#v; the server gave %v", c.Name, texts(c.Params), value, texts([]*string{c.Text}))
			}
		}
	}
}

// A success's failure is an untyped nil, so it compares equal to nil as any error does.
func TestSuccessIsNil(t *testing.T) {
	one := int32(1)
	two := int32(2)
	zero := int32(0)
	// Infallible expressions return their value directly without an error.
	if pos := Positive(PositiveParams{N: pgsid.NullFromPtr(&one)}); !pos.Valid || !pos.V {
		t.Errorf("Positive(1) = %v", pos)
	}
	// Fallible expressions return an untyped nil interface on success.
	value, err := Sum(SumParams{A: pgsid.NullFromPtr(&one), B: pgsid.NullFromPtr(&two)})
	if err != nil || !value.Valid || value.V != 3 {
		t.Errorf("Sum(1, 2) = %v, %v", value, err)
	}
	var asError error = err
	if asError != nil {
		t.Errorf("Sum(1, 2) fails with %#v", asError)
	}
	// A SQL error of one code is its own type of the project's package, and errors.As finds the
	// runtime package's SQL error in it.
	_, qErr := Quotient(QuotientParams{A: pgsid.NullFromPtr(&one), B: pgsid.NullFromPtr(&zero)})
	switch typed := qErr.(type) {
	case *pgsiddb.SQLError22012:
		if typed.SQLState() != "22012" {
			t.Errorf("Quotient(1, 0) SQLState = %q", typed.SQLState())
		}
	default:
		t.Errorf("Quotient(1, 0) = %T, want *pgsiddb.SQLError22012", qErr)
	}
	var sqlErr *pgsid.SQLError
	if !errors.As(qErr, &sqlErr) || sqlErr.SQLState() != "22012" {
		t.Errorf("errors.As(*pgsid.SQLError) failed for %v", qErr)
	}
	if value, err := readPositive(nil); err != nil || value.Valid {
		t.Errorf("a NULL where the value may be NULL: %v, %v", value, err)
	}
}

// The server's text read into the value's type fails as reading it into that type would.
func TestConversion(t *testing.T) {
	var conversion *pgsid.ConversionError
	// The value is text that is never NULL, so a NULL is no value of its type.
	if _, err := readPicked(nil); kind(err) != "conversion" || err.Error() != "pgsid: The value is NULL, which its type cannot hold" {
		t.Errorf("a NULL where the value cannot be NULL: %v", err)
	}
	unreadable := "not an array"
	_, err := readListed(&unreadable)
	if kind(err) != "conversion" || !errors.As(err, &conversion) || conversion.Unwrap() == nil || err.Error() != conversion.Unwrap().Error() {
		t.Errorf("an unreadable array: %v", err)
	}
	// The value declares two dimensions, so an array of one fails as a query's column does.
	flat := "{1,2}"
	var dimensions *pgsid.ArrayDimensionError
	if _, err := readGrid(&flat); kind(err) != "conversion" || !errors.As(err, &dimensions) || dimensions.Actual != 1 {
		t.Errorf("an array of one dimension where two are declared: %v", err)
	}
	// The zero value of an enum is no label, and is not computed with as one.
	label := LabelParams{}
	label.Mood.Valid = true
	if _, err := Label(serverSettings(), label); kind(err) != "conversion" || !strings.Contains(err.Error(), "the zero value of public.mood is none of its labels") {
		t.Errorf("a value that is no label: %v", err)
	}
	// A parameter that gives no array of those its declaration allows is never sent.
	if _, err := Either(serverSettings(), EitherParams{Items: pgsid.Null[pgsid.Array1Or2[int32]]{Valid: true}}); kind(err) != "conversion" || !strings.Contains(err.Error(), "is given none") {
		t.Errorf("a choice of no array: %v", err)
	}
	// The evaluator reads the text of a parameter, whose NULL is an element only where arrayNulls is on;
	// a query would send it in binary.
	holding := AppendedParams{Items: pgsid.Null[pgsid.Array1[int32]]{V: pgsid.MustNewArray1([]pgsid.Null[int32]{{}}), Valid: true}}
	settings := serverSettings()
	for _, nulls := range []pgsid.Null[pgsid.ArrayNulls]{{}, {V: false, Valid: true}} {
		settings.ArrayNulls = nulls
		_, unanswered := called(reflect.ValueOf(func(params AppendedParams) pgsid.Null[pgsid.Array1[int32]] {
			value, _ := Appended(settings, params)
			return value
		}), reflect.ValueOf(holding))
		if unanswered == nil || !reflect.DeepEqual(unanswered.Settings, []string{"arrayNulls"}) {
			t.Errorf("an array holding NULL under arrayNulls %v: %v", nulls, unanswered)
		}
	}
	if value, err := Appended(serverSettings(), holding); err != nil || value.V.String() != "{NULL,NULL}" {
		t.Errorf("an array holding NULL: %v, %v", value, err)
	}
}

func panics(run func()) (panicked bool) {
	defer func() { panicked = recover() != nil }()
	run()
	return false
}

func TestFailureValues(t *testing.T) {
	waits := []string{"extraFloatDigits"}
	database := pgsid.NewUndecidedDatabase("The value depends on a setting.", waits)
	waits[0] = "changed"
	database.Waits()[0] = "changed"
	if got := database.Waits(); len(got) != 1 || got[0] != "extraFloatDigits" {
		t.Errorf("waits: %v", got)
	}
	if database.Error() != "pgsid: The value depends on a setting. (waits on extraFloatDigits)" {
		t.Errorf("database: %q", database.Error())
	}
	sqlError := pgsid.NewSQLError("22012", "division by zero")
	if sqlError.Error() != "division by zero (SQLSTATE 22012)" || sqlError.SQLState() != "22012" || sqlError.Message() != "division by zero" {
		t.Errorf("sql: %q", sqlError.Error())
	}
	for name, run := range map[string]func(){
		"a code of four characters":  func() { pgsid.NewSQLError("2201", "division by zero") },
		"a lower-case code":          func() { pgsid.NewSQLError("2201a", "division by zero") },
		"a database without reason":  func() { pgsid.NewUndecidedDatabase("", nil) },
		"an unsupported without one": func() { pgsid.NewUnsupported("") },
		"a conversion without cause": func() { pgsid.NewConversionError(nil) },
	} {
		if !panics(run) {
			t.Errorf("%s did not panic", name)
		}
	}
	var check pgsid.CheckFailure = sqlError
	if _, ok := check.(pgsid.ExpressionFailure); !ok {
		t.Error("a SQL error is no expression failure")
	}
	// Only a CHECK reports a value left to the database; an expression function panics for one.
	for _, check := range []pgsid.CheckFailure{database, pgsid.NewUnsupported("not computed")} {
		if _, ok := check.(pgsid.ExpressionFailure); ok {
			t.Errorf("%T passes for an expression's failure", check)
		}
	}
}
`,
    )
    await promisify(execFile)(process.env.PGSID_GO_BINARY ?? 'go', ['test', './generated/go/...'], {
      cwd: root,
      env: { ...process.env, GOCACHE: join(sharedTempDirectory, 'pgsid-sql-semantics-go-cache') },
    }).catch((error: { stdout: string; stderr: string }) => {
      throw new Error(error.stdout + error.stderr, { cause: error })
    })

    // Handling an unreachable SQLSTATE or failure arm in Go fails to compile.
    const badSnippets: [string, string, string][] = [
      [
        'unreachable SQLSTATE on Quotient',
        `package values
import pgsiddb "example.com/expressions/generated/go/schema/pgsid/db"
func badCode(err QuotientFailure) {
	switch err.(type) {
	case *pgsiddb.SQLError23514:
	}
}
`,
        'err (variable of interface type QuotientFailure) cannot have dynamic type *db.SQLError23514 ',
      ],
      [
        'an arm for a value left to the database on Ordered',
        `package values
import pgsid "github.com/racinette/pgsid/go"
func badArm(err OrderedFailure) {
	switch err.(type) {
	case *pgsid.UndecidedDatabase:
	}
}
`,
        'err (variable of interface type OrderedFailure) cannot have dynamic type *pgsid.UndecidedDatabase ',
      ],
      [
        'unreachable SQLSTATE 22012 on Sum',
        `package values
import pgsiddb "example.com/expressions/generated/go/schema/pgsid/db"
func badSumCode(err SumFailure) {
	switch err.(type) {
	case *pgsiddb.SQLError22012:
	}
}
`,
        'err (variable of interface type SumFailure) cannot have dynamic type *db.SQLError22012 ',
      ],
    ]
    for (const [label, snippet, message] of badSnippets) {
      const badFile = join(root, 'generated/go/expressions/values/bad_compile_test.go')
      await writeFile(badFile, snippet)
      try {
        const failed = await promisify(execFile)(
          process.env.PGSID_GO_BINARY ?? 'go',
          ['test', '-c', '-o', '/dev/null', './generated/go/expressions/values'],
          {
            cwd: root,
            env: {
              ...process.env,
              GOCACHE: join(sharedTempDirectory, 'pgsid-sql-semantics-go-cache'),
            },
          },
        ).then(
          () => 'compiled',
          (error: { stdout: string; stderr: string }) => error.stdout + error.stderr,
        )
        expect(failed, `expected Go compile error for: ${label}`).toContain(message)
      } finally {
        await rm(badFile, { force: true })
      }
    }
  }, 300_000)
})

describe('expression functions in Go with null wrappers', () => {
  it.each([
    ['with a schema output', '      schema: { outDir: generated/schema }\n'],
    ['without a schema output', ''],
  ])(
    'reads and writes NULL through the wrappers %s',
    async (_, schemaOutput) => {
      const directory = await mkdtemp(join(tmpdir(), 'pgsid-expression-nulls-'))
      try {
        await mkdir(join(directory, 'expressions'), { recursive: true })
        await writeFile(join(directory, 'schema.sql'), schema)
        await writeFile(
          join(directory, 'expressions/nulls.sql'),
          '-- name: Doubled\nSELECT @n::integer * 2;\n-- name: Present\nSELECT coalesce(@n::integer, 0);\n',
        )
        await writeFile(
          join(directory, 'pgsid.yaml'),
          `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  expressions: [expressions/**/*.sql]
  codegen:
    go:
${schemaOutput}      expressions:
        out:
          expressions: generated/expressions
`,
        )
        await writeGoModule(directory, 'example.com/nulls')
        const built = await buildProject({ baseDirectory: directory })
        expect(
          built.state.diagnostics.filter(
            (item) => 'severity' in item.diagnostic && item.diagnostic.severity === 'error',
          ),
        ).toEqual([])
        await writeFile(
          join(directory, 'generated/expressions/nulls/nulls_test.go'),
          `package nulls

import (
	"testing"

	pgsid "github.com/racinette/pgsid/go"
)

func TestNulls(t *testing.T) {
	if value, err := Doubled(DoubledParams{N: pgsid.Null[int32]{V: 21, Valid: true}}); err != nil || value != (pgsid.Null[int32]{V: 42, Valid: true}) {
		t.Errorf("Doubled(21) = %v, %v", value, err)
	}
	if value, err := Doubled(DoubledParams{}); err != nil || value.Valid {
		t.Errorf("Doubled(NULL) = %v, %v", value, err)
	}
	// The analysis proves coalesce present, so its value is no wrapper.
	if value, err := Present(PresentParams{}); err != nil || value != 0 {
		t.Errorf("Present(NULL) = %v, %v", value, err)
	}
}
`,
        )
        await promisify(execFile)(
          process.env.PGSID_GO_BINARY ?? 'go',
          ['test', './generated/...'],
          {
            cwd: directory,
            env: {
              ...process.env,
              GOCACHE: join(sharedTempDirectory, 'pgsid-sql-semantics-go-cache'),
            },
          },
        ).catch((error: { stdout: string; stderr: string }) => {
          throw new Error(error.stdout + error.stderr, { cause: error })
        })
      } finally {
        await rm(directory, { recursive: true, force: true })
      }
    },
    300_000,
  )
})

const project = async (
  files: Record<string, string>,
  expressionsGlob = 'expressions/**/*.sql',
): Promise<{ root: string; build: () => ReturnType<typeof buildProject> }> => {
  const directory = await mkdtemp(join(tmpdir(), 'pgsid-expression-refusals-'))
  for (const [path, content] of Object.entries({ 'schema.sql': schema, ...files })) {
    await mkdir(join(directory, path, '..'), { recursive: true })
    await writeFile(join(directory, path), content)
  }
  // A query glob only where the project has query files, since a glob matching nothing is refused.
  const queries = Object.keys(files).some((path) => path.startsWith('queries/'))
  await writeFile(
    join(directory, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
${queries ? '  paths: [queries/**/*.sql]\n' : ''}  expressions: [${expressionsGlob}]
  codegen:
    typescript:
      expressions:
        out:
          expressions: { types: generated/types, runtime: generated/runtime }
`,
  )
  return { root: directory, build: () => buildProject({ baseDirectory: directory }) }
}
const reported = (update: Awaited<ReturnType<typeof buildProject>>) =>
  update.state.diagnostics.flatMap((item) =>
    'code' in item.diagnostic && 'message' in item.diagnostic
      ? [{ code: item.diagnostic.code, message: item.diagnostic.message }]
      : [],
  )

describe('expression files', () => {
  it('refuses at generation what the generated code could never decide', async () => {
    const { root: directory, build } = await project({
      'schema.sql': `${schema}CREATE FUNCTION twice(integer) RETURNS integer IMMUTABLE LANGUAGE sql AS 'SELECT $1 * 2';
CREATE DOMAIN padded_code AS char(3);`,
      'expressions/refused.sql': `-- name: Clock
SELECT now();
-- name: Regclass
SELECT to_regclass(@name::text)::oid;
-- name: Padded
SELECT @code::char(3);
-- name: Named
SELECT @name::name;
-- name: PaddedCode
SELECT @code::padded_code;
-- name: Twice
SELECT twice(@n::integer);
`,
    })
    try {
      const update = await build()
      expect(reported(update).filter((item) => item.code === 'expression-unsupported')).toEqual(
        // The types whose casts to text run functions of their own, as the cast catalog lists
        // them, a domain over one included; a boolean is the one rendered as its output writes it.
        [
          ['Clock', 'it calls a routine that is not immutable'],
          ['Named', "a pg_catalog.name value's cast to text runs"],
          ['Padded', "a pg_catalog.bpchar value's cast to text runs"],
          ['PaddedCode', "a pg_catalog.bpchar value's cast to text runs"],
          ['Regclass', 'it calls a routine that is not immutable'],
          ['Twice', 'it calls a routine or operator the search path resolves outside pg_catalog'],
        ].map(([name, reason]) => ({
          code: 'expression-unsupported',
          message: expect.stringContaining(
            `Expression "${name}" cannot be evaluated outside the database: ${reason}`,
          ),
        })),
      )
      expect(Object.keys(update.state.artifacts)).toEqual([])
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }, 120_000)

  it('takes a single SELECT of one expression and no command', async () => {
    const { root: directory, build } = await project({
      'expressions/command.sql': '-- name: Tagged :one\nSELECT 1;\n',
      'expressions/rows.sql': '-- name: Rows\nSELECT 1 FROM pg_class;\n',
      'expressions/columns.sql': '-- name: Columns\nSELECT 1, 2;\n',
      'expressions/statement.sql': "-- name: Statement\nUPDATE pg_class SET relname = 'x';\n",
    })
    try {
      expect(reported(await build())).toEqual([
        {
          code: 'expression-shape',
          message: 'Expression "Columns" must select exactly one expression',
        },
        {
          code: 'expression-command',
          message:
            'Expression "Tagged" takes no command: an expression file holds values, not statements',
        },
        { code: 'expression-shape', message: 'Expression "Rows" cannot have a FROM clause' },
        {
          code: 'expression-shape',
          message: 'Expression "Statement" must be a SELECT of one expression',
        },
      ])
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }, 120_000)

  it('refuses a file that is both a query file and an expression file', async () => {
    const { root: directory, build } = await project(
      { 'queries/both.sql': '-- name: Both\nSELECT 1;\n' },
      'queries/**/*.sql',
    )
    try {
      await expect(build()).rejects.toThrow(
        '"queries/both.sql" matches both sql.paths and sql.expressions',
      )
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }, 120_000)
})
