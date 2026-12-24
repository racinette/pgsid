import { strictestDiagnostics } from '../support/strictest-typescript.js'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../support/declared-settings.js'
import {
  goSettings,
  rustSettings,
  typescriptSettings,
  type ServerSettings,
} from '../support/expression-settings.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { writeGoModule } from '../support/go-module.js'
import { writeRustCrate } from '../support/rust-crate.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'
import { listsOf } from '../support/typescript-arrays.js'

const run = promisify(execFile)

// The values an expression function returns hold NULL below the top level: an array element, a
// record's field, a record in an array and an enum label in an array inside a record. TypeScript's
// type of each such part admits NULL, as Rust's does and as Go's null wrapper does, so the value
// is read as the server answers it.
const schema = `CREATE TYPE mood AS ENUM ('calm', 'loud');
CREATE TYPE pair AS (left_side integer, right_side text);
CREATE TYPE holder AS (pairs pair[], moods mood[]);
CREATE TYPE floatrange AS RANGE (subtype = float8);
`
const expressions: Record<string, string> = {
  Listed: 'ARRAY[@a::integer, NULL::integer]',
  Paired: 'ARRAY[ROW(@n::integer, NULL::text)::pair]',
  Pairs: 'ARRAY[ROW(@n::integer, NULL::text)::pair, NULL::pair]',
  Held: "ROW(ARRAY[ROW(@n::integer, NULL::text)::pair, NULL::pair], ARRAY['calm'::mood, NULL::mood])::holder",
  Moods: "ARRAY['loud'::mood, NULL::mood, @mood::text::mood]",
}
// Each ELSE arm is a constant NULL the planner makes of a user-defined type: a strict call with a
// NULL argument, or a COALESCE of nothing but NULLs. Each is asked for a text it reads, then for
// that NULL.
const typedNulls: Record<string, { expression: string; text: string }> = {
  NullMood: {
    expression:
      'CASE WHEN @n::integer > 0 THEN @v::text::mood ELSE enum_larger(@v::text::mood, NULL) END',
    text: 'loud',
  },
  NullPair: {
    expression: 'CASE WHEN @n::integer > 0 THEN @v::text::pair ELSE coalesce(NULL::pair, NULL) END',
    text: '(1,x)',
  },
  NullRange: {
    expression:
      'CASE WHEN @n::integer > 0 THEN @v::text::floatrange ELSE @v::text::floatrange * NULL END',
    text: '[1,2)',
  },
  NullMoods: {
    expression:
      'CASE WHEN @n::integer > 0 THEN @v::text::mood[] ELSE trim_array(@v::text::mood[], NULL) END',
    text: '{calm,NULL}',
  },
  NullPairs: {
    expression:
      'CASE WHEN @n::integer > 0 THEN @v::text::pair[] ELSE trim_array(@v::text::pair[], NULL) END',
    text: '{"(1,x)",NULL}',
  },
  NullRanges: {
    expression:
      'CASE WHEN @n::integer > 0 THEN @v::text::floatrange[] ELSE trim_array(@v::text::floatrange[], NULL) END',
    text: '{"[1,2)",NULL}',
  },
}
const source = (command: string) =>
  [
    ...Object.entries(expressions),
    ...Object.entries(typedNulls).map(([name, { expression }]) => [name, expression]),
  ]
    .map(([name, expression]) => `-- name: ${name}${command}\nSELECT ${expression} AS value;`)
    .join('\n')
const params: Record<string, Record<string, unknown>> = {
  Listed: { a: 1 },
  Paired: { n: 1 },
  Pairs: { n: 1 },
  Held: { n: 1 },
  Moods: { mood: 'calm' },
}
// The settings the texts a value holds are read and written by.
const settings = {
  serverEncoding: 'UTF8',
  clientEncoding: 'UTF8',
  arrayNulls: true,
  maxIdentifierBytes: 63,
  extraFloatDigits: 1,
} satisfies Partial<ServerSettings>
const pair = { left_side: 1, right_side: null }
// What the server answers, as the TypeScript query reads it.
const answers: Record<string, unknown> = {
  Listed: [1, null],
  Paired: [pair],
  Pairs: [pair, null],
  Held: { pairs: [pair, null], moods: ['calm', null] },
  Moods: ['loud', null, 'calm'],
}

let root: string
let db: PGlite

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-nested-values-'))
  await mkdir(join(root, 'queries'))
  await mkdir(join(root, 'expressions'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'expressions/values.sql'), source(''))
  await writeFile(join(root, 'queries/values.sql'), source(' :one'))
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  expressions: [expressions/*.sql]
  typecheck: { plpgsql: false }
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
    rust:
      schema: { outDir: src/db }
      expressions:
        out:
          expressions: src/expressions
`,
  )
  await writeGoModule(root, 'example.com/pgsid-nested-values')
  await writeRustCrate(root, 'pgsid-nested-values')
  const built = await buildProject({
    baseDirectory: root,
    settings: { serverEncoding: 'UTF8', arrayNulls: true, extraFloatDigits: 1 },
  })
  expect(
    built.state.diagnostics.filter(
      (item) => 'severity' in item.diagnostic && item.diagnostic.severity === 'error',
    ),
  ).toEqual([])
  db = new PGlite()
  await db.exec(schema)
}, 300_000)
afterAll(async () => {
  await db?.close()
  if (root) await rm(root, { recursive: true, force: true })
})

const snake = (name: string) => name.replace(/(?<=.)[A-Z]/gu, '_$&').toLowerCase()
const lower = (name: string) => name[0]!.toLowerCase() + name.slice(1)

it('reads the NULLs inside a returned value in TypeScript, as the server answers them', async () => {
  const { fromPglite } = (await import(typescriptRuntimeModule('queryable'))) as {
    fromPglite(db: PGlite): unknown
  }
  const queryable = fromPglite(db)
  const known = await typescriptSettings(settings)
  for (const name of Object.keys(expressions)) {
    const expression = (
      await import(join(root, `generated/expressions/runtime/values/${name}.ts`))
    )[lower(name)] as (...args: object[]) => { ok: boolean; value?: unknown }
    const query = (await import(join(root, `generated/queries/runtime/values/${name}.ts`)))[
      lower(name)
    ] as (db: unknown, params: object) => Promise<{ ok: boolean; value?: { value: unknown } }>
    const answer = await query(queryable, params[name]!)
    expect(listsOf(answer), name).toEqual({ ok: true, value: { value: answers[name] } })
    const given = name === 'Moods' ? [known, params[name]!] : [params[name]!]
    expect(listsOf(expression(...given)), name).toEqual({ ok: true, value: answers[name] })
  }
  for (const [name, { text }] of Object.entries(typedNulls)) {
    const expression = (
      await import(join(root, `generated/expressions/runtime/values/${name}.ts`))
    )[lower(name)] as (settings: object, params: object) => { ok: boolean; value?: unknown }
    const query = (await import(join(root, `generated/queries/runtime/values/${name}.ts`)))[
      lower(name)
    ] as (db: unknown, params: object) => Promise<{ ok: boolean; value?: { value: unknown } }>
    for (const n of [1, 0]) {
      const answer = await query(queryable, { n, v: text })
      expect(answer.ok, name).toBe(true)
      expect(answer.value!.value === null, name).toBe(n === 0)
      expect(listsOf(expression(known, { n, v: text })), name).toEqual({
        ok: true,
        value: listsOf(answer.value!.value),
      })
    }
  }
  await writeFile(
    join(root, 'usage.ts'),
    `import * as pg from '@pgsid/runtime/pg'
import type { HeldValue } from './generated/expressions/types/values/Held.js'
import type { ListedValue } from './generated/expressions/types/values/Listed.js'
import type { MoodsValue } from './generated/expressions/types/values/Moods.js'
import type { PairsValue } from './generated/expressions/types/values/Pairs.js'
type Pair = { left_side: pg.Int4 | null; right_side: string | null }
const pair = pg.compositeType<Pair>('pair', () => ({ left_side: pg.int4Type, right_side: pg.textType }))
const mood = pg.enumType('mood', ['calm', 'loud'])
const moods: MoodsValue = pg.must(pg.array(mood, [null]))
const pairs: PairsValue = pg.must(pg.array(pair, [{ left_side: null, right_side: null }, null]))
const held: HeldValue = { pairs, moods }
const listed: ListedValue = pg.must(pg.array(pg.int4Type, [null]))
void [held, listed, moods, pairs]
`,
  )
  await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
  expect(strictestDiagnostics([join(root, 'usage.ts')])).toEqual([])
}, 120_000)

it('reads them in Go and in Rust', async () => {
  await writeFile(
    join(root, 'generated/go/expressions/values/nested_test.go'),
    `package values

import (
	"fmt"
	"testing"

	pgsid "github.com/racinette/pgsid/go"
)

${goSettings('serverSettings', settings)}
func ptr[T any](value T) *T { return &value }

func TestNested(t *testing.T) {
	one := pgsid.NullFromPtr(ptr(int32(1)))
	listed, err := Listed(ListedParams{A: one})
	fmt.Printf("case Listed: %v %v\\n", listed, err)
	paired, pairedErr := Paired(PairedParams{N: one})
	fmt.Printf("case Paired: %v %v\\n", paired, pairedErr)
	pairs, pairsErr := Pairs(PairsParams{N: one})
	fmt.Printf("case Pairs: %v %v\\n", pairs, pairsErr)
	held, heldErr := Held(HeldParams{N: one})
	fmt.Printf("case Held: %v %v\\n", held, heldErr)
	moods, moodsErr := Moods(serverSettings(), MoodsParams{Mood: pgsid.NullFromPtr(ptr("calm"))})
	fmt.Printf("case Moods: %v %v\\n", moods, moodsErr)
	for _, n := range []int32{1, 0} {
${Object.entries(typedNulls)
  .map(
    ([name, { text }]) => `		{
			value, err := ${name}(serverSettings(), ${name}Params{N: pgsid.NullFromPtr(&n), V: pgsid.NullFromPtr(ptr(${JSON.stringify(text)}))})
			fmt.Printf("case ${name} %d: %v %v\\n", n, value, err)
		}`,
  )
  .join('\n')}
	}
}
`,
  )
  const go = await run(
    'go',
    [
      'test',
      '-p',
      '1',
      '-count=1',
      '-run',
      'TestNested',
      '-v',
      './generated/go/expressions/values/',
    ],
    {
      cwd: root,
    },
  ).catch((error: { stdout?: string; stderr?: string }) => {
    throw new Error(`${error.stdout}${error.stderr}`)
  })
  // A null wrapper prints as its value and whether it holds one.
  expect(go.stdout.split('\n').filter((line) => line.startsWith('case '))).toEqual([
    'case Listed: [{1 true} {0 false}] <nil>',
    'case Paired: [{{{1 true} { false}} true}] <nil>',
    'case Pairs: [{{{1 true} { false}} true} {{{0 false} { false}} false}] <nil>',
    'case Held: {{[{{{1 true} { false}} true} {{{0 false} { false}} false}] true} {[{calm true} { false}] true}} <nil>',
    'case Moods: [{loud true} { false} {calm true}] <nil>',
    'case NullMood 1: {loud true} <nil>',
    'case NullPair 1: {{{1 true} {x true}} true} <nil>',
    'case NullRange 1: {{{1 true true} {2 true false} false} true} <nil>',
    'case NullMoods 1: {[{calm true} { false}] true} <nil>',
    'case NullPairs 1: {[{{{1 true} {x true}} true} {{{0 false} { false}} false}] true} <nil>',
    'case NullRanges 1: {[{{{1 true true} {2 true false} false} true} {{{0 false false} {0 false false} false} false}] true} <nil>',
    'case NullMood 0: { false} <nil>',
    'case NullPair 0: {{{0 false} { false}} false} <nil>',
    'case NullRange 0: {{{0 false false} {0 false false} false} false} <nil>',
    'case NullMoods 0: {[] false} <nil>',
    'case NullPairs 0: {[] false} <nil>',
    'case NullRanges 0: {[] false} <nil>',
  ])
  const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
  if (spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status !== 0) return
  await writeFile(
    join(root, 'src/main.rs'),
    `mod db;
mod expressions {
    pub mod values;
}

use expressions::values::*;

fn main() {
    println!("{:?}", listed(&ListedParams { a: Some(1) }));
    println!("{:?}", paired(&PairedParams { n: Some(1) }));
    println!("{:?}", pairs(&PairsParams { n: Some(1) }));
    println!("{:?}", held(&HeldParams { n: Some(1) }));
    println!("{:?}", moods(&${rustSettings(settings)}, &MoodsParams { mood: Some("calm".to_owned()) }));
    for n in [1, 0] {
${Object.entries(typedNulls)
  .map(
    ([name, { text }]) =>
      `        println!("{:?}", ${snake(name)}(&${rustSettings(settings)}, &${name}Params { n: Some(n), v: Some(${JSON.stringify(text)}.to_owned()) }));`,
  )
  .join('\n')}
    }
}
`,
  )
  const rust = await run(cargo, ['run', '--offline', '--quiet'], {
    cwd: root,
    env: { ...process.env, CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target') },
    timeout: 900_000,
    maxBuffer: 64 * 1024 * 1024,
  }).catch((error: { stdout?: string; stderr?: string }) => {
    throw new Error(`Rust run failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
  })
  const rustPair = 'Pair { left_side: Some(1), right_side: None }'
  expect(rust.stdout.trim().split('\n')).toEqual([
    'Ok([Some(1), None])',
    `Ok([Some(${rustPair})])`,
    `Ok([Some(${rustPair}), None])`,
    `Ok(Holder { pairs: Some([Some(${rustPair}), None]), moods: Some([Some(Calm), None]) })`,
    'Ok([Some(Loud), None, Some(Calm)])',
    'Ok(Some(Loud))',
    'Ok(Some(Pair { left_side: Some(1), right_side: Some("x") }))',
    'Ok(Some(Bounds { lower: Included(1.0), upper: Excluded(2.0) }))',
    'Ok(Some([Some(Calm), None]))',
    'Ok(Some([Some(Pair { left_side: Some(1), right_side: Some("x") }), None]))',
    'Ok(Some([Some(Bounds { lower: Included(1.0), upper: Excluded(2.0) }), None]))',
    ...Object.keys(typedNulls).map(() => 'Ok(None)'),
  ])
}, 1_000_000)
