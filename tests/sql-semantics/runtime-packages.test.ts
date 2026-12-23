import { execFile, spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { staleRuntimePackages, writeRuntimePackages } from '../../scripts/build-runtime-packages.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'

// Each runtime package against PostgreSQL itself, used as a program outside the repository uses
// it: by its package name, with nothing of the generator beside it. The program reads numeric
// input and computes over a fixed sweep of values through the package's numeric value, which calls
// the package's evaluator, and every outcome is compared with the server's by exact text or
// SQLSTATE.
const repository = fileURLToPath(new URL('../../', import.meta.url))
const run = promisify(execFile)

const values = [
  '0',
  '1',
  '-1',
  '3',
  '7',
  '1.50',
  '-2.5',
  '0.1',
  '2.675',
  '0.000001',
  '-0.00500',
  '99999999999999999999.999',
  '123456789012345678901234567890.123456789',
  '1e20',
  '-1e-5',
  'NaN',
  'Infinity',
  '-Infinity',
]
const inputs = [
  ...values,
  ' 12 ',
  '+.5',
  '-0',
  '-0.000',
  '1_000',
  '0x1F',
  '1E+3',
  '1e',
  'abc',
  '',
  '1.2.3',
  'nan',
  '-inf',
  '1e100000',
]
const operators = { add: '+', sub: '-', mul: '*', div: '/', mod: '%' } as const

type Case =
  | { kind: 'input'; text: string }
  | { kind: keyof typeof operators | 'compare'; left: string; right: string }
type Outcome = { text: string } | { code: string }

const cases: Case[] = [
  ...inputs.map((text): Case => ({ kind: 'input', text })),
  ...values.flatMap((left) =>
    values.flatMap((right) =>
      ([...Object.keys(operators), 'compare'] as Exclude<Case['kind'], 'input'>[]).map(
        (kind): Case => ({ kind, left, right }),
      ),
    ),
  ),
]

const typescriptProgram = `import { readFileSync } from 'node:fs'
import { numeric } from '@pgsid/runtime/pg/numeric'

const outcome = (result) => (result.ok ? { text: result.value.toString() } : { code: result.error.code })
const value = (text) => {
  const result = numeric(text)
  if (!result.ok) throw new Error(text)
  return result.value
}
console.log(
  JSON.stringify(
    JSON.parse(readFileSync(process.argv[2], 'utf8')).map((item) => {
      if (item.kind === 'input') return outcome(numeric(item.text))
      const left = value(item.left)
      const right = value(item.right)
      return item.kind === 'compare' ? { text: String(left.compare(right)) } : outcome(left[item.kind](right))
    }),
  ),
)
`

const goProgram = `package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strconv"

	pgsid "github.com/racinette/pgsid/go"
)

type item struct{ Kind, Text, Left, Right string }
type outcome struct {
	Text *string \`json:"text,omitempty"\`
	Code *string \`json:"code,omitempty"\`
}

func of(value pgsid.Numeric, err error) outcome {
	if err != nil {
		var refused *pgsid.SQLError
		if !errors.As(err, &refused) {
			panic(err)
		}
		code := refused.SQLState()
		return outcome{Code: &code}
	}
	text := value.String()
	return outcome{Text: &text}
}

func value(text string) pgsid.Numeric {
	value, err := pgsid.ParseNumeric(text)
	if err != nil {
		panic(err)
	}
	return value
}

func main() {
	source, err := os.ReadFile(os.Args[1])
	if err != nil {
		panic(err)
	}
	var items []item
	if err := json.Unmarshal(source, &items); err != nil {
		panic(err)
	}
	outcomes := make([]outcome, 0, len(items))
	for _, item := range items {
		if item.Kind == "input" {
			outcomes = append(outcomes, of(pgsid.ParseNumeric(item.Text)))
			continue
		}
		left, right := value(item.Left), value(item.Right)
		switch item.Kind {
		case "add":
			outcomes = append(outcomes, of(left.Add(right)))
		case "sub":
			outcomes = append(outcomes, of(left.Sub(right)))
		case "mul":
			outcomes = append(outcomes, of(left.Mul(right)))
		case "div":
			outcomes = append(outcomes, of(left.Div(right)))
		case "mod":
			outcomes = append(outcomes, of(left.Mod(right)))
		default:
			text := strconv.Itoa(left.Compare(right))
			outcomes = append(outcomes, outcome{Text: &text})
		}
	}
	printed, err := json.Marshal(outcomes)
	if err != nil {
		panic(err)
	}
	fmt.Println(string(printed))
}
`

const rustProgram = `use pgsid::{Numeric, SqlError};
use serde_json::{json, Value};

fn of(result: Result<Numeric, SqlError>) -> Value {
    match result {
        Ok(value) => json!({ "text": value.to_string() }),
        Err(error) => json!({ "code": error.code() }),
    }
}

fn main() {
    let path = std::env::args().nth(1).unwrap();
    let items: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let text = |item: &Value, key: &str| item[key].as_str().unwrap().to_owned();
    let outcomes: Vec<Value> = items
        .iter()
        .map(|item| {
            let kind = text(item, "kind");
            if kind == "input" {
                return of(Numeric::parse(&text(item, "text")));
            }
            let left = Numeric::parse(&text(item, "left")).unwrap();
            let right = Numeric::parse(&text(item, "right")).unwrap();
            match kind.as_str() {
                "add" => of(left.add(&right)),
                "sub" => of(left.sub(&right)),
                "mul" => of(left.mul(&right)),
                "div" => of(left.div(&right)),
                "mod" => of(left.rem(&right)),
                _ => json!({ "text": (left.partial_cmp(&right).unwrap() as i32).to_string() }),
            }
        })
        .collect();
    println!("{}", Value::Array(outcomes));
}
`

const goBinary = process.env['PGSID_GO_BINARY'] ?? 'go'
const goAvailable = spawnSync(goBinary, ['version'], { encoding: 'utf8' }).status === 0
const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const cargoAvailable = spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status === 0

let root: string
let casesPath: string
let expected: Outcome[]

const outcomes = async (
  command: string,
  args: string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv },
): Promise<Outcome[]> => {
  const { stdout } = await run(command, args, {
    ...options,
    maxBuffer: 64 * 2 ** 20,
    timeout: 900_000,
  }).catch((error: { stdout?: string; stderr?: string }) => {
    throw new Error(`${error.stdout ?? ''}${error.stderr ?? ''}`, { cause: error })
  })
  return JSON.parse(stdout) as Outcome[]
}

beforeAll(async () => {
  if (staleRuntimePackages().length) writeRuntimePackages()
  root = await mkdtemp(join(tmpdir(), 'pgsid-runtime-packages-'))
  casesPath = join(root, 'cases.json')
  await writeFile(casesPath, JSON.stringify(cases))
  const db = new PGlite()
  try {
    const server = async (sql: string, params: string[]): Promise<Outcome> => {
      try {
        const result = await db.query<{ v: string | number }>(`SELECT (${sql}) AS v`, params)
        return { text: String(result.rows[0]!.v) }
      } catch (error) {
        return { code: (error as { code: string }).code }
      }
    }
    expected = []
    for (const item of cases)
      expected.push(
        item.kind === 'input'
          ? await server('$1::numeric::text', [item.text])
          : item.kind === 'compare'
            ? await server('numeric_cmp($1::numeric, $2::numeric)', [item.left, item.right])
            : await server(`($1::numeric ${operators[item.kind]} $2::numeric)::text`, [
                item.left,
                item.right,
              ]),
      )
  } finally {
    await db.close()
  }
}, 300_000)

afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

const labelled = (found: readonly Outcome[]) => cases.map((item, index) => [item, found[index]])

it('builds the generated sources of the packages from the evaluator assets', () => {
  expect(staleRuntimePackages()).toEqual([])
})

it('computes numerics as PostgreSQL does through the TypeScript package', async () => {
  const directory = join(repository, 'packages/runtime')
  // The package compiles alone, by its own configuration.
  await run(process.execPath, [join(repository, 'node_modules/typescript/bin/tsc'), '-p', '.'], {
    cwd: directory,
  }).catch((error: { stdout?: string; stderr?: string }) => {
    throw new Error(`${error.stdout ?? ''}${error.stderr ?? ''}`, { cause: error })
  })
  const consumer = join(root, 'typescript')
  await mkdir(join(consumer, 'node_modules/@pgsid'), { recursive: true })
  await symlink(directory, join(consumer, 'node_modules/@pgsid/runtime'))
  await writeFile(join(consumer, 'package.json'), '{ "type": "module" }\n')
  await writeFile(join(consumer, 'main.js'), typescriptProgram)
  expect(
    labelled(await outcomes(process.execPath, ['main.js', casesPath], { cwd: consumer })),
  ).toEqual(labelled(expected))
}, 600_000)

it.skipIf(!goAvailable)(
  'computes numerics as PostgreSQL does through the Go module',
  async () => {
    const consumer = join(root, 'go')
    await mkdir(consumer)
    const module = join(repository, 'go')
    const version = (
      JSON.parse(await readFile(join(repository, 'package.json'), 'utf8')) as { version: string }
    ).version
    await writeFile(
      join(consumer, 'go.mod'),
      `module example.com/pgsid-runtime-package

go 1.25.0

require github.com/racinette/pgsid/go v${version}

replace github.com/racinette/pgsid/go => ${module}
`,
    )
    await copyFile(join(module, 'go.sum'), join(consumer, 'go.sum'))
    await writeFile(join(consumer, 'main.go'), goProgram)
    expect(
      labelled(
        await outcomes(goBinary, ['run', '-mod=mod', '.', casesPath], {
          cwd: consumer,
          env: {
            ...process.env,
            GOCACHE: join(sharedTempDirectory, 'pgsid-codegen-go-cache'),
            GOTOOLCHAIN: 'local',
            GOPROXY: 'off',
          },
        }),
      ),
    ).toEqual(labelled(expected))
  },
  900_000,
)

it.skipIf(!cargoAvailable)(
  'computes numerics as PostgreSQL does through the Rust crate',
  async () => {
    const consumer = join(root, 'rust')
    const crate = join(repository, 'crates/pgsid')
    await mkdir(join(consumer, 'src'), { recursive: true })
    await writeFile(
      join(consumer, 'Cargo.toml'),
      `[package]
name = "pgsid-runtime-package"
version = "0.0.0"
edition = "2021"

[dependencies]
pgsid = { path = ${JSON.stringify(crate)} }
serde_json = "1"
`,
    )
    // The crate's lockfile names every dependency, so the build stays offline.
    await copyFile(join(crate, 'Cargo.lock'), join(consumer, 'Cargo.lock'))
    await writeFile(join(consumer, 'src/main.rs'), rustProgram)
    expect(
      labelled(
        await outcomes(cargo, ['run', '--offline', '--quiet', '--', casesPath], {
          cwd: consumer,
          env: {
            ...process.env,
            CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target'),
          },
        }),
      ),
    ).toEqual(labelled(expected))
  },
  900_000,
)
