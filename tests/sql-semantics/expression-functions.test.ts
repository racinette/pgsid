import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../../src/project-runtime.js'

// Every expression is generated twice: as an expression function the generated code evaluates,
// and as a query PostgreSQL answers. Both return the same public value through the same codecs,
// so each case compares what the evaluator computes with what the server computes.
const schema = `CREATE TYPE mood AS ENUM ('calm', 'loud');
CREATE DOMAIN positive AS integer CHECK (VALUE > 0);
CREATE TYPE pair AS (left_side integer, right_side text);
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
  Louder: "@mood::mood > 'calm'",
  Checked: '@n::positive',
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
  Bytes: 'length(@data::bytea)',
  Coalesced: 'coalesce(@a::integer, @b::integer, 0)',
  Picked: "CASE WHEN @n::integer > 0 THEN 'positive' ELSE 'other' END",
  Built: 'ROW(@n::integer, @name::text)::pair',
  Positional: '$1::integer - $2::integer',
  Located: 'point(@x::double precision, @y::double precision)',
}
const source = (command: string) =>
  Object.entries(expressions)
    .map(([name, expression]) => `-- name: ${name}${command}\nSELECT ${expression} AS value;`)
    .join('\n')

let root: string
let db: PGlite
type Outcome = { ok: true; value: unknown } | { ok: false; error: { kind: string; code?: string } }
let expressionsModule: Record<string, (...args: unknown[]) => Outcome>
let queriesModule: Record<string, (...args: unknown[]) => Promise<Outcome>>
let numeric: (text: string) => unknown
let queryable: unknown
let described: Record<string, unknown>

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-expressions-'))
  await mkdir(join(root, 'expressions'), { recursive: true })
  await mkdir(join(root, 'queries'), { recursive: true })
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'expressions/values.sql'), source(''))
  await writeFile(join(root, 'queries/values.sql'), source(' :one'))
  await writeFile(
    join(root, 'pgsid.yaml'),
    `schema: schema.sql
sql:
  paths: [queries/**/*.sql]
  expressions: [expressions/**/*.sql]
  codegen:
    # The session settings the server runs with, which values rendered as text depend on.
    checks:
      extraFloatDigits: 1
      dateStyle: { format: ISO, order: MDY }
      intervalStyle: postgres
      timeZone: UTC
      byteaOutput: hex
    typescript:
      queries:
        out:
          queries: { types: generated/queries/types, runtime: generated/queries/runtime }
      expressions:
        out:
          expressions: { types: generated/expressions/types, runtime: generated/expressions/runtime }
`,
  )
  const built = await buildProject({ baseDirectory: root })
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
  expressionsModule = {}
  queriesModule = {}
  for (const name of Object.keys(expressions)) {
    Object.assign(
      expressionsModule,
      await import(join(root, `generated/expressions/runtime/values/${name}.ts`)),
    )
    Object.assign(
      queriesModule,
      await import(join(root, `generated/queries/runtime/values/${name}.ts`)),
    )
  }
  const generated = (await import(
    join(root, 'generated/expressions/runtime/values/pgsid/numeric.ts')
  )) as { numeric(text: string): { ok: true; value: unknown } | { ok: false; error: unknown } }
  numeric = (text) => {
    const parsed = generated.numeric(text)
    if (!parsed.ok) throw parsed.error
    return parsed.value
  }
  db = new PGlite()
  await db.exec(schema)
  const { fromPglite } = (await import(
    join(root, 'generated/queries/runtime/values/pgsid/queryable.ts')
  )) as { fromPglite(db: PGlite): unknown }
  queryable = fromPglite(db)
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
const actual = (name: string, args: unknown[]): string => {
  const result = expressionsModule[name[0]!.toLowerCase() + name.slice(1)]!(...args)
  if (!result.ok)
    return shown({ ok: false, error: { kind: result.error.kind, code: result.error.code } })
  return shown(result)
}

describe('expression functions in TypeScript', () => {
  const cases = (): [string, unknown[]][] => [
    ['Discounted', [{ price: numeric('100'), rate: numeric('0.15') }]],
    ['Discounted', [{ price: numeric('19.99'), rate: null }]],
    ['Rounded', [{ amount: numeric('2.675'), places: 2 }]],
    ['Rounded', [{ amount: numeric('NaN'), places: 0 }]],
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
    ['Label', [{ mood: 'quiet' }]],
    ['Louder', [{ mood: 'loud' }]],
    ['Checked', [{ n: 5 }]],
    ['Checked', [{ n: -5 }]],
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
          id: '6f1c2c3e-8c4b-4b55-9f37-3f1d2c3b4a59',
          other: '6F1C2C3E-8C4B-4B55-9F37-3F1D2C3B4A59',
        },
      ],
    ],
    ['Coalesced', [{ a: null, b: null }]],
    ['Coalesced', [{ a: null, b: 7 }]],
    ['Picked', [{ n: 1 }]],
    ['Picked', [{ n: null }]],
    ['Positional', [5, 7]],
    ['Later', [{ day: '2024-02-28', days: 2 }]],
    ['Stamp', [{ at: { localMicroseconds: 0n } }]],
    ['Doubled', [{ span: { months: 1, days: 2, microseconds: 3000000n } }]],
    ['Bytes', [{ data: new Uint8Array([1, 2, 3]) }]],
    ['Built', [{ n: 1, name: 'one' }]],
    ['Located', [{ x: 1.5, y: -2 }]],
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
    expect(outcomes).toEqual({ values: 38, errors: 9 })
  })
  it('types parameters and values with the public types queries use', async () => {
    await writeFile(
      join(root, 'usage.ts'),
      `import { discounted } from './generated/expressions/runtime/values/Discounted.js'
import { positional } from './generated/expressions/runtime/values/Positional.js'
import { label } from './generated/expressions/runtime/values/Label.js'
import { numeric, type PgsidNumeric } from './generated/expressions/runtime/values/pgsid/numeric.js'
import type { ExpressionError, Result } from './generated/expressions/runtime/values/pgsid/queryable.js'
declare function expectType<T>(value: T): void
declare const price: PgsidNumeric
const result = discounted({ price, rate: null })
expectType<Result<PgsidNumeric | null, ExpressionError>>(result)
if (!result.ok) expectType<'sql' | 'undecided'>(result.error.kind)
expectType<Result<number | null, ExpressionError>>(positional(5, 7))
expectType<Result<'calm' | 'loud' | null, ExpressionError>>(label({ mood: 'calm' }))
// @ts-expect-error a numeric is the numeric module's value, not its text
discounted({ price: '1', rate: null })
// @ts-expect-error an enum takes its labels only
label({ mood: 'quiet' })
void numeric
`,
    )
    await promisify(execFile)(
      process.execPath,
      [
        'node_modules/typescript/bin/tsc',
        '--strict',
        '--noEmit',
        '--skipLibCheck',
        '--target',
        'es2022',
        '--module',
        'nodenext',
        '--moduleResolution',
        'nodenext',
        join(root, 'usage.ts'),
      ],
      { cwd: process.cwd() },
    ).catch((error: { stdout: string; stderr: string }) => {
      throw new Error(error.stdout + error.stderr, { cause: error })
    })
  }, 120_000)

  it('describes every type an expression reaches by its catalog row', () => {
    const base = (oid: number, name: string) => ({ oid, name, kind: 'base' })
    expect(described['Built']).toEqual([
      base(23, 'pg_catalog.int4'),
      base(25, 'pg_catalog.text'),
      {
        oid: expect.any(Number),
        name: 'public.pair',
        kind: 'composite',
        fields: [
          { name: 'left_side', type: 23 },
          { name: 'right_side', type: 25 },
        ],
      },
    ])
    expect(described['Listed']).toEqual([
      base(23, 'pg_catalog.int4'),
      { oid: 1007, name: 'pg_catalog._int4', kind: 'array', element: 23 },
    ])
    // A point has an element type, its coordinates, yet is no array.
    expect(described['Located']).toEqual([
      base(600, 'pg_catalog.point'),
      base(701, 'pg_catalog.float8'),
    ])
    expect(described['Checked']).toEqual([
      base(23, 'pg_catalog.int4'),
      { oid: expect.any(Number), name: 'public.positive', kind: 'domain', base: 23 },
    ])
  })

  it('leaves a value that depends on the database undecided', () => {
    // The database's collation orders texts and its character type maps their case.
    for (const [name, args] of [
      ['Ordered', [{ a: 'a', b: 'b' }]],
      ['Upper', [{ name: 'straße' }]],
    ] as const)
      expect({ name, result: actual(name, [...args]) }).toEqual({
        name,
        result: shown({ ok: false, error: { kind: 'undecided' } }),
      })
  })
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
  await writeFile(
    join(directory, 'pgsid.yaml'),
    `schema: schema.sql
sql:
  paths: [queries/**/*.sql]
  expressions: [${expressionsGlob}]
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
-- name: Zoned
SELECT @at::timestamptz + interval '1 day';
-- name: Padded
SELECT @code::char(3);
-- name: Address
SELECT @address::inet;
-- name: Letter
SELECT @letter::"char";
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
          ['Address', "a pg_catalog.inet value's cast to text runs"],
          ['Clock', 'it calls a routine that is not immutable'],
          ['Letter', 'a pg_catalog."char" value\'s cast to text runs'],
          ['Named', "a pg_catalog.name value's cast to text runs"],
          ['Padded', "a pg_catalog.bpchar value's cast to text runs"],
          ['PaddedCode', "a pg_catalog.bpchar value's cast to text runs"],
          ['Twice', 'it calls a routine or operator the search path resolves outside pg_catalog'],
          ['Zoned', 'it calls a routine that is not immutable'],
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
