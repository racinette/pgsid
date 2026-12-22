import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import pg from 'pg'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { buildProject } from '../../src/project-runtime.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import {
  goSettings,
  rustSettings,
  typescriptSettings,
  type ServerSettings,
} from '../support/expression-settings.js'
import { writeGoModule } from '../support/go-module.js'
import { writeRustCrate } from '../support/rust-crate.js'

// An identifier's text as each C library reads it. A server has one library, so each text that turns
// on a part of the setting is compared, under every library with that part's value, with the server
// that has it. Without the setting such a text is unanswered, and any other is read as both servers
// read it.
type IdentifierInput = ServerSettings['identifierInput']
type Part = keyof IdentifierInput
const run = promisify(execFile)
const serverUrl = process.env['PGSID_TEST_SERVER_URL']
const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const cargoAvailable = spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status === 0

const onPglite: IdentifierInput = { binaryPrefix: false, bareHexPrefix: true, longBits: 32 }
const libraries = [true, false].flatMap((binaryPrefix) =>
  [true, false].flatMap((bareHexPrefix) =>
    ([64, 32] as const).map((longBits) => ({ binaryPrefix, bareHexPrefix, longBits })),
  ),
)

// The settings a text parameter is read by, which every call is given.
const encodings = { serverEncoding: 'UTF8', clientEncoding: 'UTF8' } as const
const given: Partial<ServerSettings>[] = [
  ...libraries.map((identifierInput) => ({ ...encodings, identifierInput })),
  encodings,
]

// The texts that turn on each part, and ones like them that turn on none.
const numbers: [Part | null, string[]][] = [
  ['binaryPrefix', ['0b1', '0B1', '-0b1', '+0B11', ' 0b1 ', `0b${'1'.repeat(32)}`]],
  ['bareHexPrefix', ['0x', '0X', '-0x', '0x ']],
  [null, ['1', '4294967295', '-1', '-2147483648', '0xff', '012', '0b', '0b2', '0b1x', '0xg']],
  [null, ['', '-', '18446744073709551616', '1x', '99999999999999999999x']],
]
const wide = [
  '-2147483649',
  '-0x80000001',
  '-4294967295',
  '18446744073709551615',
  '-18446744073709551615',
]
const narrow: [Part | null, string[]][] = [
  ...numbers,
  ['binaryPrefix', [`0b${'1'.repeat(33)}`]],
  ['longBits', [...wide, '4294967296x']],
  [null, ['4294967296', '-4294967296']],
]
const aliases: [Part | null, string[]][] = [
  ['longBits', ['18446744071562067968', '18446744073709551615']],
  [null, ['1', '4294967295', '4294967296', '18446744071562067967', '18446744073709551616']],
]
// Each expression, how it reads the text, and the texts it is given.
const reads: { name: string; sql: string; texts: [Part | null, string[]][] }[] = [
  { name: 'Oid', sql: '::oid', texts: narrow },
  { name: 'Xid', sql: '::xid', texts: narrow },
  { name: 'Cid', sql: '::cid', texts: narrow },
  // An xid8 is read by a function of its own width, whatever a long's.
  { name: 'Xid8', sql: '::xid8', texts: [...numbers, [null, [...wide, '4294967296x']]] },
  {
    name: 'Vector',
    sql: '::oidvector',
    texts: [
      ['binaryPrefix', ['1 0b1', '0b1-2', '2 0b11 3']],
      ['bareHexPrefix', ['0x-1 0X 0x', '1 0x', '0xg']],
      ['longBits', ['1 -2147483649', '-2147483649x 1', '18446744073709551615']],
      [null, ['', '1 2', '4294967295 -1 0xff', '1 x', '1-2', '4294967296 1']],
    ],
  },
  { name: 'Alias', sql: '::regproc::oid', texts: aliases },
]
const read = (name: string, written: string): string =>
  `(${written}::text${reads.find((item) => item.name === name)!.sql})::text`
const cases = reads.flatMap(({ name, texts }) =>
  texts.flatMap(([part, each]) => each.map((text) => ({ name, text, part }))),
)
const refused = (code: string, message: string): string => `${message} (SQLSTATE ${code})`
const answersOf = async (
  query: (sql: string, values: string[]) => Promise<{ rows: { value: string | null }[] }>,
): Promise<string[]> => {
  const answers: string[] = []
  for (const { name, text } of cases)
    answers.push(
      await query(`SELECT ${read(name, '$1')} AS value`, [text]).then(
        ({ rows }) => rows[0]!.value ?? 'NULL',
        ({ code, message }: Error & { code: string }) => refused(code, message),
      ),
    )
  return answers
}

// A check that a text reads as one, for each column of a table of texts: a text that holds, one that
// does not, and one a library reads as another number or refuses.
const columns = { number: 'oid', word: 'xid', command: 'cid', wide: 'xid8', numbers: 'oidvector' }
const written = [
  ...Object.keys(columns).flatMap((column) =>
    ['1', '2', '0b11', '-2147483649'].map((text) => ({ column, text })),
  ),
  ...['1', '18446744073709551615'].map((text) => ({ column: 'lookup', text })),
]
const schema = `CREATE TABLE written (
${Object.entries(columns)
  .map(
    ([column, type]) =>
      `  ${column} text CONSTRAINT ${column}_one CHECK (${column}::${type} = '1'::${type}),`,
  )
  .join('\n')}
  lookup text CONSTRAINT lookup_one CHECK (to_regproc(lookup)::oid = 1::oid)
);
`
const inputs = [...Object.keys(columns), 'lookup']
// What an undecided check says of the setting it needs.
const undecided =
  'Object and transaction identifier text input can require an explicit identifierInput setting.'

let root: string
let pglite: string[]
let server: string[] | undefined
type Said = { answers: string[][]; checks: string[][] }

beforeAll(async () => {
  const db = await PGlite.create()
  try {
    pglite = await answersOf((sql, values) => db.query(sql, values))
  } finally {
    await db.close()
  }
  if (serverUrl) {
    const client = new pg.Client({ connectionString: serverUrl })
    await client.connect()
    try {
      server = await answersOf((sql, values) => client.query(sql, values))
    } finally {
      await client.end()
    }
  }
  root = await mkdtemp(join(tmpdir(), 'pgsid-identifier-input-'))
  await symlink(join(process.cwd(), 'node_modules'), join(root, 'node_modules'))
  for (const directory of ['expressions', 'queries']) await mkdir(join(root, directory))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(
    join(root, 'expressions/reads.sql'),
    reads
      .map(({ name }) => `-- name: ${name}\nSELECT ${read(name, '@written')} AS value;\n`)
      .join('\n'),
  )
  await writeFile(join(root, 'queries/one.sql'), '-- name: One :one\nSELECT 1 AS one;\n')
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  expressions: [expressions/*.sql]
  paths: [queries/*.sql]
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
  await writeGoModule(root, 'example.com/identifier-input')
  await writeRustCrate(root, 'pgsid-identifier-input')
  await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
  const built = await buildProject({ baseDirectory: root })
  expect(
    built.state.diagnostics.filter(
      (item) => 'severity' in item.diagnostic && item.diagnostic.severity === 'error',
    ),
  ).toEqual([])
}, 300_000)
afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true })
})

it.skipIf(!serverUrl)(
  'gives servers of two libraries different answers where a part is said',
  () => {
    expect(cases.filter((_, index) => pglite[index] !== server![index])).toEqual(
      cases.filter(({ part }) => part !== null),
    )
  },
)

// What a target says of every case under each library and then under none, and of every write.
const compare = ({ answers, checks }: Said): void => {
  for (const [index, library] of [...libraries, undefined].entries()) {
    const wanted = cases.map(({ name, text, part }, position) => {
      let answer: string | undefined
      if (part === null) answer = pglite[position]
      else if (!library)
        answer = `pgsid: ${name} is unanswered: The value depends on the database or the session. (waits on identifierInput)`
      else answer = library[part] === onPglite[part] ? pglite[position] : server?.[position]
      return { name, text, answer }
    })
    expect(
      cases.map(({ name, text }, position) => ({
        name,
        text,
        // The server that has the part so is not there to be asked.
        answer: wanted[position]!.answer === undefined ? undefined : answers[index]![position],
      })),
      JSON.stringify(library ?? 'no setting'),
    ).toEqual(wanted)
  }
  const checked = (library: IdentifierInput | undefined): string[] =>
    written.map(({ column, text }) => {
      const type = columns[column as keyof typeof columns]
      if (text === '1') return 'true'
      if (text === '2' || (type === 'xid8' && text !== '0b11')) return 'false'
      if (!library) return undecided
      // The lookup catches the error of a text out of range.
      if (column === 'lookup') return library.longBits === 32 ? 'null' : 'false'
      if (text === '0b11')
        return library.binaryPrefix
          ? 'false'
          : refused(
              '22P02',
              `invalid input syntax for type ${type === 'oidvector' ? 'oid' : type}: "${type === 'oidvector' ? 'b11' : text}"`,
            )
      return library.longBits === 32
        ? 'false'
        : refused(
            '22003',
            `value "${text}" is out of range for type ${type === 'oidvector' ? 'oid' : type}`,
          )
    })
  expect(checks.slice(0, -1)).toEqual(libraries.map(checked))
  for (const [position, verdict] of checked(undefined).entries())
    expect(checks.at(-1)![position], JSON.stringify(written[position])).toContain(verdict)
}

it('reads a text by the library given, and by none leaves it unanswered, in TypeScript', async () => {
  type Refusal = { message: string; code?: string }
  type Result = { ok: true; value: unknown } | { ok: false; error: Refusal }
  const calls = await Promise.all(
    cases.map(async ({ name }) => {
      const path = join(root, `generated/expressions/runtime/reads/${name}.ts`)
      const loaded = (await import(path)) as Record<string, (...given: object[]) => Result>
      return loaded[name.toLowerCase()]!
    }),
  )
  const checks = (await import(join(root, 'generated/schema/public/checks.ts'))) as {
    evaluatePublicWrittenChecks(
      settings: object,
      row: object,
    ): { ok: true; value: { constraint: string; result: Result }[] }
  }
  const said: Said = { answers: [], checks: [] }
  for (const settings of await Promise.all(given.map(typescriptSettings))) {
    said.answers.push(
      cases.map(({ text }, index) => {
        try {
          const result = calls[index]!(settings, { written: text })
          if (!result.ok) return refused(result.error.code!, result.error.message)
          return result.value === null ? 'NULL' : (result.value as string)
        } catch (error) {
          return (error as Error).message
        }
      }),
    )
    said.checks.push(
      written.map(({ column, text }) => {
        const none = Object.fromEntries(inputs.map((name) => [name, null]))
        const { result } = checks
          .evaluatePublicWrittenChecks(settings, { ...none, [column]: text })
          .value.find((item) => item.constraint === `${column}_one`)!
        if (result.ok) return String(result.value)
        const { code, message } = result.error
        return code ? refused(code, message) : message
      }),
    )
  }
  compare(said)
}, 120_000)

const upper = (name: string): string => name[0]!.toUpperCase() + name.slice(1)

it('reads a text by the library given, and by none leaves it unanswered, in Go', async () => {
  await writeFile(
    join(root, 'main.go'),
    `package main

import (
	"encoding/json"
	"fmt"
	"os"

	reads "example.com/identifier-input/generated/go/expressions/reads"
	db "example.com/identifier-input/generated/go/schema/public"
	pgsid "github.com/racinette/pgsid/go"
)

func answer[T any](call func() (pgsid.Null[string], T)) (said string) {
	defer func() {
		if recovered := recover(); recovered != nil {
			said = recovered.(pgsid.UnansweredError).Error()
		}
	}()
	value, failure := call()
	if any(failure) != nil {
		return any(failure).(error).Error()
	}
	if !value.Valid {
		return "NULL"
	}
	return value.V
}

func check(settings pgsid.Settings, constraint string, row db.PublicWrittenCheckInput) string {
	evaluations, err := db.EvaluatePublicWrittenChecks(settings, row)
	if err != nil {
		panic(err)
	}
	for _, evaluation := range evaluations {
		if evaluation.Constraint() == constraint {
			value, failure := evaluation.Result()
			if failure != nil {
				return failure.Error()
			}
			if !value.Valid {
				return "null"
			}
			return fmt.Sprint(value.V)
		}
	}
	panic(constraint)
}

func text(value string) pgsid.Null[string] { return pgsid.Null[string]{V: value, Valid: true} }

${given.map((settings, index) => goSettings(`settings${index}`, settings)).join('\n')}
func main() {
	answers, checks := [][]string{}, [][]string{}
	for _, settings := range []pgsid.Settings{${given.map((_, index) => `settings${index}()`).join(', ')}} {
		answers = append(answers, []string{
${cases
  .map(
    ({ name, text }) =>
      `			answer(func() (pgsid.Null[string], pgsid.ExpressionFailure) { return reads.${name}(settings, reads.${name}Params{Written: text(${JSON.stringify(text)})}) }),`,
  )
  .join('\n')}
		})
		checks = append(checks, []string{
${written
  .map(
    ({ column, text }) =>
      `			check(settings, "${column}_one", db.PublicWrittenCheckInput{${inputs
        .map(
          (name) =>
            `${upper(name)}: ${name === column ? `pgsid.KnownCheckValue(${JSON.stringify(text)})` : 'pgsid.NullCheckValue[string]()'}`,
        )
        .join(', ')}}),`,
  )
  .join('\n')}
		})
	}
	json.NewEncoder(os.Stdout).Encode(map[string]any{"answers": answers, "checks": checks})
}
`,
  )
  const { stdout } = await run(process.env['PGSID_GO_BINARY'] ?? 'go', ['run', '.'], {
    cwd: root,
    maxBuffer: 1 << 24,
  })
  compare(JSON.parse(stdout) as Said)
}, 300_000)

it.skipIf(!cargoAvailable)(
  'reads a text by the library given, and by none leaves it unanswered, in Rust',
  async () => {
    await writeFile(
      join(root, 'src/main.rs'),
      `mod db;
mod expressions {
    pub mod reads;
}
use db::public::WrittenCheckInput;
use expressions::reads::*;
use pgsid::{CheckValue::{Null, Value}, Settings};

fn answer<E: std::fmt::Display>(call: impl FnOnce() -> Result<Option<String>, E>) -> String {
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(call)) {
        Ok(Ok(value)) => value.unwrap_or_else(|| "NULL".to_owned()),
        Ok(Err(error)) => error.to_string(),
        Err(panic) => *panic.downcast::<String>().unwrap(),
    }
}

fn check(settings: &Settings, constraint: &str, row: WrittenCheckInput) -> String {
    let evaluations = row.evaluate(settings);
    match &evaluations.iter().find(|item| item.constraint == constraint).unwrap().result {
        Ok(value) => value.map_or_else(|| "null".to_owned(), |held| held.to_string()),
        Err(failure) => failure.to_string(),
    }
}

fn main() {
    std::panic::set_hook(Box::new(|_| ()));
    let (mut answers, mut checks) = (Vec::new(), Vec::new());
    for settings in [
${given.map((settings) => `        ${rustSettings(settings)},`).join('\n')}
    ] {
        answers.push(vec![
${cases
  .map(
    ({ name, text }) =>
      `            answer(|| ${name.toLowerCase()}(&settings, &${name}Params { written: Some(${JSON.stringify(text)}.to_owned()) })),`,
  )
  .join('\n')}
        ]);
        checks.push(vec![
${written
  .map(
    ({ column, text }) =>
      `            check(&settings, "${column}_one", WrittenCheckInput { ${inputs
        .map(
          (name) =>
            `${name}: ${name === column ? `Value(${JSON.stringify(text)}.to_owned())` : 'Null'}`,
        )
        .join(', ')} }),`,
  )
  .join('\n')}
        ]);
    }
    println!("{}", serde_json::json!({ "answers": answers, "checks": checks }));
}
`,
    )
    const { stdout } = await run(cargo, ['run', '--offline', '--quiet'], {
      cwd: root,
      env: { ...process.env, CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target') },
      maxBuffer: 1 << 24,
      timeout: 900_000,
    })
    compare(JSON.parse(stdout) as Said)
  },
  1_000_000,
)
