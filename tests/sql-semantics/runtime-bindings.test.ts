import { execFile, spawnSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import ts from 'typescript'
import { afterAll, beforeAll, expect, it } from 'vitest'
import {
  assembleBindingManifest,
  goSurface,
  rustSurface,
  typescriptSurface,
} from '../../scripts/build-binding-manifest.js'
import { staleRuntimePackages, writeRuntimePackages } from '../../scripts/build-runtime-packages.js'
import { renderGoBinding } from '../../src/codegen/go/binding.js'
import { printRustItems } from '../../src/codegen/rust/ast.js'
import { rustBindingItems } from '../../src/codegen/rust/binding.js'
import { runtimeDependency } from '../../src/codegen/runtime-version.js'
import {
  generatorVersion,
  type BindingManifest,
} from '../../src/codegen/shared/binding-manifest.js'
import type { BindingMemberDeclaration } from '../../src/codegen/shared/binding-members.js'
import type { DeclaredSettings } from '../../src/codegen/shared/settings.js'
import { renderTypescriptBinding } from '../../src/codegen/typescript/binding.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'

// A generated binding against each runtime package, in a program outside the repository. No
// member of the packages takes the settings yet, so each package is given one here: a copy of the
// package with a function reading a text search vector, which needs the server encoding, and a
// second form of it that is a method where the language has them. The copy is read as the
// manifest's build reads a package, the bindings are rendered from the manifest that gives, and
// the program calls the package and two bindings of different settings in one process, comparing
// each answer with PostgreSQL's.
const repository = fileURLToPath(new URL('../../', import.meta.url))
const run = promisify(execFile)
const version = generatorVersion()
const other = '9.9.9'

const declarations: BindingMemberDeclaration[] = [
  {
    name: 'parseTsvector',
    settings: ['serverEncoding'],
    decided: { serverEncoding: ['UTF8'] },
    typescript: { module: 'tsvector' },
    go: { runtime: 'ParseTsvector', bound: 'ParseTsvector', decidedFailure: '*pgsid.SQLError' },
    rust: {
      runtime: 'Tsvector::parse',
      bound: 'parse_tsvector',
      decided: { failure: 'pgsid::SqlError', variant: 'pgsid::ExpressionError::Sql' },
    },
  },
  {
    name: 'normalizeTsvector',
    settings: ['serverEncoding'],
    typescript: { module: 'tsvector' },
    go: { runtime: 'Tsvector.Normalize', bound: 'TsvectorNormalize' },
    rust: { runtime: 'Tsvector::normalize', bound: 'tsvector_normalize' },
  },
]
const projects: Record<'plain' | 'utf8', DeclaredSettings> = {
  plain: {},
  utf8: { serverEncoding: 'UTF8' },
}

const typescriptMember = `import * as operations from "./evaluator/pg_catalog/operations.js";
import * as runtime from "./evaluator/checkruntime/runtime.js";
import type { Settings } from "./pg.js";
import { SqlError, UndecidedDatabaseError, type Result } from "./queryable.js";

export function parseTsvector(settings: Settings, text: string): Result<string, SqlError | UndecidedDatabaseError> {
  if (settings.serverEncoding === undefined)
    return { ok: false, error: new UndecidedDatabaseError("the server encoding is not declared", ["serverEncoding"]) };
  const printed = operations.tsvectorToText(
    operations.tsvectorFromTextContext(runtime.makeTextValue(text), settings.serverEncoding === "UTF8"),
  );
  if (printed.kind === "Value") return { ok: true, value: printed.value };
  if (printed.kind === "Error")
    return {
      ok: false,
      error: new SqlError(
        printed.value.state.toString(36).toUpperCase().padStart(5, "0"),
        runtime.sqlErrorMessage(printed.value).message,
      ),
    };
  return { ok: false, error: new UndecidedDatabaseError("the text is not read under the declared server encoding") };
}
export function normalizeTsvector(settings: Settings, value: string): Result<string, SqlError | UndecidedDatabaseError> {
  return parseTsvector(settings, value);
}
export function tsvectorText(value: string): string {
  return value;
}
`

const typescriptProgram = `import { readFileSync } from "node:fs";
import type { pg } from "@pgsid/runtime";
import type { SqlError, UndecidedDatabaseError } from "@pgsid/runtime/internal/queryable";
import { parseTsvector } from "@pgsid/runtime/tsvector";
import * as plain from "./plain/tsvector.js";
import * as utf8 from "./utf8/tsvector.js";

type Answer = { ok: true; value: string } | { ok: false; error: SqlError | UndecidedDatabaseError };
const outcome = (answer: Answer) =>
  answer.ok ? { text: answer.value } : answer.error.kind === "sql" ? { code: answer.error.code } : { undecided: answer.error.waits };

// The binding of the project that declares the encoding has no answer waiting on the database.
const decided = utf8.parseTsvector("a");
if (!decided.ok) {
  const error: SqlError = decided.error;
  void error;
}
const waiting = plain.parseTsvector("a");
if (!waiting.ok) {
  // @ts-expect-error the binding of the project that declares nothing keeps that answer
  const error: SqlError = waiting.error;
  void error;
}
// A member bound without a narrower type keeps the package's.
const kept: ReturnType<typeof utf8.normalizeTsvector> = parseTsvector({}, "a");
void kept;
// What reads no setting is the package's own.
const same: string = utf8.tsvectorText(plain.tsvectorText("a"));
void same;

const none: pg.Settings = {};
const declared: pg.Settings = { serverEncoding: "UTF8" };
const inputs = JSON.parse(readFileSync(process.argv[2]!, "utf8")) as string[];
console.log(
  JSON.stringify(
    inputs.map((text) => ({
      packageNone: outcome(parseTsvector(none, text)),
      plain: outcome(plain.parseTsvector(text)),
      utf8: outcome(utf8.parseTsvector(text)),
      packageDeclared: outcome(parseTsvector(declared, text)),
      plainAgain: outcome(plain.normalizeTsvector(text)),
      utf8Again: outcome(utf8.normalizeTsvector(text)),
    })),
  ),
);
`

const goMember = `package pgsid

import (
	"strconv"
	"strings"

	"github.com/racinette/pgsid/go/checkruntime"
	"github.com/racinette/pgsid/go/pg_catalog"
)

func ParseTsvector(settings Settings, text string) (Tsvector, ExpressionFailure) {
	if !settings.ServerEncoding.Valid {
		return "", NewUndecidedDatabase("the server encoding is not declared", []string{"serverEncoding"})
	}
	printed := pg_catalog.TsvectorToText(pg_catalog.TsvectorFromTextContext(checkruntime.MakeTextValue(text), settings.ServerEncoding.V == "UTF8"))
	switch printed.Kind {
	case checkruntime.TextValueValue:
		return Tsvector(printed.Value), nil
	case checkruntime.TextValueError:
		code := strings.ToUpper(strconv.FormatInt(int64(printed.Error.State), 36))
		for len(code) < 5 {
			code = "0" + code
		}
		return "", NewSQLError(code, checkruntime.SqlErrorMessage(printed.Error).Message)
	}
	return "", NewUndecidedDatabase("the text is not read under the declared server encoding", nil)
}

func (v Tsvector) Normalize(settings Settings) (Tsvector, ExpressionFailure) {
	return ParseTsvector(settings, string(v))
}
`

const goProgram = `package main

import (
	"encoding/json"
	"fmt"
	"os"

	plain "example.com/pgsid-runtime-binding/plain"
	utf8 "example.com/pgsid-runtime-binding/utf8"
	pgsid "github.com/racinette/pgsid/go"
)

// The binding of the project that declares the encoding has no failure waiting on the database;
// the other keeps the package's, as does a member bound without a narrower type.
var _ func(string) (pgsid.Tsvector, *pgsid.SQLError) = utf8.ParseTsvector
var _ func(string) (pgsid.Tsvector, pgsid.ExpressionFailure) = plain.ParseTsvector
var _ func(pgsid.Tsvector) (pgsid.Tsvector, pgsid.ExpressionFailure) = utf8.TsvectorNormalize

type outcome struct {
	Text      *string   \`json:"text,omitempty"\`
	Code      *string   \`json:"code,omitempty"\`
	Undecided *[]string \`json:"undecided,omitempty"\`
}

func of(value pgsid.Tsvector, failure pgsid.ExpressionFailure) outcome {
	switch failure := failure.(type) {
	case nil:
		text := string(value)
		return outcome{Text: &text}
	case *pgsid.SQLError:
		return refused(failure)
	case *pgsid.UndecidedDatabase:
		waits := failure.Waits()
		if waits == nil {
			waits = []string{}
		}
		return outcome{Undecided: &waits}
	}
	panic(failure)
}

func refused(failure *pgsid.SQLError) outcome {
	code := failure.SQLState()
	return outcome{Code: &code}
}

func decided(value pgsid.Tsvector, failure *pgsid.SQLError) outcome {
	if failure != nil {
		return refused(failure)
	}
	return of(value, nil)
}

func main() {
	source, err := os.ReadFile(os.Args[1])
	if err != nil {
		panic(err)
	}
	var inputs []string
	if err := json.Unmarshal(source, &inputs); err != nil {
		panic(err)
	}
	none := pgsid.Settings{}
	declared := pgsid.Settings{ServerEncoding: pgsid.Null[string]{V: "UTF8", Valid: true}}
	outcomes := make([]map[string]outcome, 0, len(inputs))
	for _, text := range inputs {
		outcomes = append(outcomes, map[string]outcome{
			"packageNone":     of(pgsid.ParseTsvector(none, text)),
			"plain":           of(plain.ParseTsvector(text)),
			"utf8":            decided(utf8.ParseTsvector(text)),
			"packageDeclared": of(pgsid.ParseTsvector(declared, text)),
			"plainAgain":      of(plain.TsvectorNormalize(pgsid.Tsvector(text))),
			"utf8Again":       of(utf8.TsvectorNormalize(pgsid.Tsvector(text))),
		})
	}
	printed, err := json.Marshal(outcomes)
	if err != nil {
		panic(err)
	}
	fmt.Println(string(printed))
}
`

const rustMember = `use crate::evaluator::{checkruntime as runtime, pg_catalog as operations};
use crate::{ExpressionError, Settings, SqlError, Tsvector};

impl Tsvector {
    pub fn parse(settings: &Settings, text: &str) -> Result<Tsvector, ExpressionError> {
        let Some(encoding) = settings.server_encoding.as_deref() else {
            return Err(ExpressionError::Database {
                waits: vec!["serverEncoding".to_owned()],
                reason: "the server encoding is not declared".to_owned(),
            });
        };
        let parsed = operations::tsvector_from_text_context(runtime::TextValue::Value(text.to_owned()), encoding == "UTF8");
        match operations::tsvector_to_text(parsed) {
            runtime::TextValue::Value(text) => Ok(Tsvector(text)),
            runtime::TextValue::Error(error) => {
                let mut state = error.state;
                let mut code = String::new();
                for _ in 0..5 {
                    code.insert(0, std::char::from_digit(state % 36, 36).unwrap().to_ascii_uppercase());
                    state /= 36;
                }
                Err(ExpressionError::Sql(SqlError::new(code, runtime::sql_error_message(error).message)))
            }
            _ => Err(ExpressionError::Database {
                waits: Vec::new(),
                reason: "the text is not read under the declared server encoding".to_owned(),
            }),
        }
    }

    pub fn normalize(&self, settings: &Settings) -> Result<Tsvector, ExpressionError> {
        Self::parse(settings, &self.0)
    }
}
`

const rustProgram = (modules: string): string => `use serde_json::{json, Value};

${modules}

// The binding of the project that declares the encoding has no error waiting on the database; the
// other keeps the crate's, as does a member bound without a narrower type.
const _: fn(&str) -> Result<pgsid::Tsvector, pgsid::SqlError> = utf8::parse_tsvector;
const _: fn(&str) -> Result<pgsid::Tsvector, pgsid::ExpressionError> = plain::parse_tsvector;
const _: fn(&pgsid::Tsvector) -> Result<pgsid::Tsvector, pgsid::ExpressionError> = utf8::tsvector_normalize;

fn refused(error: &pgsid::SqlError) -> Value {
    json!({ "code": error.code() })
}
fn of(result: Result<pgsid::Tsvector, pgsid::ExpressionError>) -> Value {
    match result {
        Ok(value) => json!({ "text": value.to_string() }),
        Err(pgsid::ExpressionError::Sql(error)) => refused(&error),
        Err(pgsid::ExpressionError::Database { waits, .. }) => json!({ "undecided": waits }),
        Err(error) => panic!("{error}"),
    }
}

fn main() {
    let path = std::env::args().nth(1).unwrap();
    let inputs: Vec<String> = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let none = pgsid::Settings::new();
    let declared = pgsid::Settings {
        server_encoding: Some(std::borrow::Cow::Borrowed("UTF8")),
        ..pgsid::Settings::new()
    };
    let outcomes: Vec<Value> = inputs
        .iter()
        .map(|text| {
            json!({
                "packageNone": of(pgsid::Tsvector::parse(&none, text)),
                "plain": of(plain::parse_tsvector(text)),
                "utf8": match utf8::parse_tsvector(text) {
                    Ok(value) => json!({ "text": value.to_string() }),
                    Err(error) => refused(&error),
                },
                "packageDeclared": of(pgsid::Tsvector::parse(&declared, text)),
                "plainAgain": of(plain::tsvector_normalize(&pgsid::Tsvector(text.clone()))),
                "utf8Again": of(utf8::tsvector_normalize(&pgsid::Tsvector(text.clone()))),
            })
        })
        .collect();
    println!("{}", Value::Array(outcomes));
}
`

const inputs = ['a b', 'b:2 a:1', 'a:1A,2B fat:3', '\u00e9:1 z', "'unterminated", '', 'a:0']

type Outcome = { text: string } | { code: string } | { undecided: string[] }
type Answers = Record<
  'packageNone' | 'plain' | 'utf8' | 'packageDeclared' | 'plainAgain' | 'utf8Again',
  Outcome
>

const goBinary = process.env['PGSID_GO_BINARY'] ?? 'go'
const goAvailable = spawnSync(goBinary, ['version'], { encoding: 'utf8' }).status === 0
const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const cargoAvailable = spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status === 0
const tsc = join(repository, 'node_modules/typescript/bin/tsc')
const goEnvironment = {
  ...process.env,
  GOCACHE: join(sharedTempDirectory, 'pgsid-codegen-go-cache'),
  GOTOOLCHAIN: 'local',
  GOPROXY: 'off',
  GOFLAGS: '-mod=mod',
}
const cargoEnvironment = {
  ...process.env,
  CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target'),
}

let root: string
let inputsPath: string
let expected: Answers[]

// What a command wrote, or its failure with what it wrote.
const output = async (
  command: string,
  args: string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv },
): Promise<string> => {
  const { stdout } = await run(command, args, {
    ...options,
    maxBuffer: 64 * 2 ** 20,
    timeout: 900_000,
  }).catch((error: { stdout?: string; stderr?: string }) => {
    throw new Error(`${error.stdout ?? ''}${error.stderr ?? ''}`, { cause: error })
  })
  return stdout
}
const failure = async (
  command: string,
  args: string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv },
): Promise<string> =>
  run(command, args, { ...options, maxBuffer: 64 * 2 ** 20, timeout: 900_000 }).then(
    () => {
      throw new Error(`${command} ${args.join(' ')} passed`)
    },
    (error: { stdout?: string; stderr?: string }) => `${error.stdout ?? ''}${error.stderr ?? ''}`,
  )

const sources = async (directory: string, extension: string): Promise<Record<string, string>> =>
  Object.fromEntries(
    await Promise.all(
      (await readdir(directory))
        .filter((name) => name.endsWith(extension))
        .sort()
        .map(async (name) => [name, await readFile(join(directory, name), 'utf8')] as const),
    ),
  )

const manifestOf = (surfaces: Partial<Parameters<typeof assembleBindingManifest>[2]>) => {
  // A target read alone is given the members declared in place of the other two's.
  const typescript = declarations.map((item) => ({
    module: item.typescript.module,
    name: item.name,
  }))
  const go = declarations.map((item) => ({
    runtime: item.go.runtime,
    typeParameters: [],
    parameters: [],
    results: [],
  }))
  const rust = declarations.map((item) => ({
    path: item.rust.runtime.split('::'),
    parameters: [],
  }))
  return assembleBindingManifest(version, declarations, { typescript, go, rust, ...surfaces })
}

beforeAll(async () => {
  if (staleRuntimePackages().length) writeRuntimePackages()
  root = await mkdtemp(join(tmpdir(), 'pgsid-runtime-bindings-'))
  inputsPath = join(root, 'inputs.json')
  await writeFile(inputsPath, JSON.stringify(inputs))
  const db = new PGlite()
  try {
    expect(
      (await db.query<{ v: string }>("SELECT current_setting('server_encoding') AS v")).rows[0]!.v,
    ).toBe('UTF8')
    const waiting: Outcome = { undecided: ['serverEncoding'] }
    expected = []
    for (const text of inputs) {
      let server: Outcome
      try {
        const result = await db.query<{ v: string }>('SELECT $1::tsvector::text AS v', [text])
        server = { text: result.rows[0]!.v }
      } catch (error) {
        server = { code: (error as { code: string }).code }
      }
      expected.push({
        packageNone: waiting,
        plain: waiting,
        utf8: server,
        packageDeclared: server,
        plainAgain: waiting,
        utf8Again: server,
      })
    }
    // The cases hold a value, a value outside ASCII and a refusal.
    expect(expected.some(({ utf8 }) => 'code' in utf8)).toBe(true)
    expect(expected.filter(({ utf8 }) => 'text' in utf8).length).toBeGreaterThan(3)
  } finally {
    await db.close()
  }
}, 300_000)

afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

const answers = (printed: string) =>
  (JSON.parse(printed) as Answers[]).map((item, index) => [inputs[index], item])
const wanted = () => expected.map((item, index) => [inputs[index], item])

it("binds a TypeScript member to each project's settings, with the narrower type where they decide", async () => {
  const real = join(repository, 'packages/runtime')
  await output(process.execPath, [tsc, '-p', '.'], { cwd: real })
  // The package with the member: the built package's files, and the member's module among them.
  const consumer = join(root, 'typescript')
  const packageDirectory = join(consumer, 'node_modules/@pgsid/runtime')
  await mkdir(join(packageDirectory, 'dist'), { recursive: true })
  for (const name of await readdir(join(real, 'dist')))
    await symlink(join(real, 'dist', name), join(packageDirectory, 'dist', name))
  await symlink(join(real, 'node_modules'), join(packageDirectory, 'node_modules'))
  const manifest = JSON.parse(await readFile(join(real, 'package.json'), 'utf8')) as {
    exports: Record<string, unknown>
  }
  await writeFile(
    join(packageDirectory, 'package.json'),
    JSON.stringify({
      ...manifest,
      exports: {
        ...manifest.exports,
        './tsvector': { types: './dist/tsvector.d.ts', default: './dist/tsvector.js' },
      },
    }),
  )
  await writeFile(join(packageDirectory, 'dist/tsvector.ts'), typescriptMember)
  const options = {
    target: 'ES2022',
    module: 'NodeNext',
    moduleResolution: 'NodeNext',
    strict: true,
    skipLibCheck: true,
    typeRoots: [join(repository, 'node_modules/@types')],
    types: ['node'],
  }
  await writeFile(
    join(packageDirectory, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: { ...options, declaration: true },
      files: ['dist/tsvector.ts'],
    }),
  )
  await output(process.execPath, [tsc, '-p', '.'], { cwd: packageDirectory })

  const bindingManifest = manifestOf({
    typescript: typescriptSurface({
      ...(await sources(join(real, 'src'), '.ts')),
      'tsvector.ts': typescriptMember,
    }),
  })
  expect(bindingManifest.members.map((member) => member.name)).toEqual([
    'normalizeTsvector',
    'parseTsvector',
  ])
  await writeFile(join(consumer, 'package.json'), '{ "type": "module" }\n')
  const bind = async (directory: string, generated: string, settings: DeclaredSettings) => {
    await mkdir(join(consumer, directory), { recursive: true })
    const files = renderTypescriptBinding({
      version: generated,
      settings,
      runtime: { kind: 'package', name: '@pgsid/runtime' },
      members: bindingManifest.members,
    })
    for (const [path, content] of Object.entries(files))
      await writeFile(join(consumer, directory, path), content)
    return files
  }
  for (const [name, settings] of Object.entries(projects)) await bind(name, version, settings)
  await writeFile(join(consumer, 'main.ts'), typescriptProgram)
  await writeFile(
    join(consumer, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        ...options,
        noUnusedLocals: true,
        noUnusedParameters: true,
        exactOptionalPropertyTypes: true,
        noUncheckedIndexedAccess: true,
        outDir: 'out',
        rootDir: '.',
      },
      files: ['main.ts'],
    }),
  )
  await output(process.execPath, [tsc, '-p', '.'], { cwd: consumer })
  expect(
    answers(await output(process.execPath, ['out/main.js', inputsPath], { cwd: consumer })),
  ).toEqual(wanted())
  expect(runtimeDependency('typescript', consumer)?.version).toBe(version)

  // A binding generated by another version neither compiles nor, unchecked, loads.
  const stale = await bind('stale', other, {})
  await writeFile(join(consumer, 'stale.ts'), 'import "./stale/settings.js";\n')
  await writeFile(
    join(consumer, 'tsconfig.stale.json'),
    JSON.stringify({ compilerOptions: { ...options, noEmit: true }, files: ['stale.ts'] }),
  )
  const refused = await failure(process.execPath, [tsc, '-p', 'tsconfig.stale.json'], {
    cwd: consumer,
  })
  expect(refused).toContain('stale/settings.ts')
  expect(refused).toContain(`Type '"${version}"' is not assignable to type '"${other}"'`)
  await writeFile(
    join(consumer, 'stale/settings.js'),
    ts.transpileModule(stale['settings.ts']!, {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    }).outputText,
  )
  const thrown = await failure(
    process.execPath,
    ['--input-type=module', '-e', 'await import("./stale/settings.js")'],
    { cwd: consumer },
  )
  expect(thrown).toContain(`generated by pgsid ${other}`)
  expect(thrown).toContain(`the runtime package beside it is ${version}`)
}, 900_000)

it.skipIf(!goAvailable)(
  "binds a Go member to each project's settings, with the narrower type where they decide",
  async () => {
    // The module with the member: a copy of the module, and the member's file in its package.
    const module = join(root, 'go-module')
    await cp(join(repository, 'go'), module, { recursive: true })
    await writeFile(join(module, 'tsvector_member.go'), goMember)
    const bindingManifest = manifestOf({ go: goSurface(module) })
    const consumer = join(root, 'go')
    const moduleFile = (directory: string) => `module example.com/pgsid-runtime-binding

go 1.25.0

require github.com/racinette/pgsid/go v${version}

replace github.com/racinette/pgsid/go => ${directory}
`
    const bind = async (
      project: string,
      directory: string,
      generated: string,
      settings: DeclaredSettings,
      members: BindingManifest['members'],
    ) => {
      await mkdir(join(project, directory), { recursive: true })
      const files = renderGoBinding({
        version: generated,
        settings,
        runtime: 'github.com/racinette/pgsid/go',
        members,
      })
      for (const [path, content] of Object.entries(files))
        await writeFile(join(project, directory, path), content)
    }
    await mkdir(consumer)
    await writeFile(join(consumer, 'go.mod'), moduleFile(module))
    await cp(join(module, 'go.sum'), join(consumer, 'go.sum'))
    for (const [name, settings] of Object.entries(projects))
      await bind(consumer, name, version, settings, bindingManifest.members)
    await writeFile(join(consumer, 'main.go'), goProgram)
    await output(goBinary, ['vet', './...'], { cwd: consumer, env: goEnvironment })
    expect(
      answers(
        await output(goBinary, ['run', '.', inputsPath], { cwd: consumer, env: goEnvironment }),
      ),
    ).toEqual(wanted())
    expect(runtimeDependency('go', consumer)?.version).toBe(version)

    // A binding generated by another version does not compile against the module as it is.
    const stale = join(root, 'go-stale')
    await mkdir(stale)
    await writeFile(join(stale, 'go.mod'), moduleFile(join(repository, 'go')))
    await cp(join(module, 'go.sum'), join(stale, 'go.sum'))
    await bind(stale, 'equal', version, {}, [])
    await output(goBinary, ['build', './...'], { cwd: stale, env: goEnvironment })
    await bind(stale, 'stale', other, {}, [])
    expect(
      await failure(goBinary, ['build', './...'], { cwd: stale, env: goEnvironment }),
    ).toContain('undefined: pgsid.IsVersion9_9_9')
  },
  900_000,
)

it.skipIf(!cargoAvailable)(
  "binds a Rust member to each project's settings, with the narrower type where they decide",
  async () => {
    // The crate with the member: a copy of the crate, and the member's module in it.
    const real = join(repository, 'crates/pgsid')
    const crate = join(root, 'rust-crate')
    await mkdir(crate)
    await cp(join(real, 'src'), join(crate, 'src'), { recursive: true })
    await cp(join(real, 'Cargo.lock'), join(crate, 'Cargo.lock'))
    await writeFile(
      join(crate, 'Cargo.toml'),
      (await readFile(join(real, 'Cargo.toml'), 'utf8')).replaceAll(
        'path = "../',
        `path = "${join(repository, 'crates')}/`,
      ),
    )
    await writeFile(join(crate, 'src/tsvector_member.rs'), rustMember)
    await writeFile(
      join(crate, 'src/lib.rs'),
      `${await readFile(join(real, 'src/lib.rs'), 'utf8')}\nmod tsvector_member;\n`,
    )
    const bindingManifest = manifestOf({
      rust: rustSurface(Object.values(await sources(join(crate, 'src'), '.rs')), 'pgsid'),
    })
    const module = (
      name: string,
      generated: string,
      settings: DeclaredSettings,
      members: BindingManifest['members'],
    ) =>
      `mod ${name} {\n${printRustItems(
        rustBindingItems({ version: generated, settings, runtime: ['', 'pgsid'], members }),
      )}\n}`
    const project = async (name: string, dependency: string, program: string) => {
      const directory = join(root, name)
      await mkdir(join(directory, 'src'), { recursive: true })
      await writeFile(
        join(directory, 'Cargo.toml'),
        `[package]
name = "pgsid-runtime-binding"
version = "0.0.0"
edition = "2021"

[dependencies]
pgsid = { path = ${JSON.stringify(dependency)} }
serde_json = "1"
`,
      )
      // The crate's lockfile names every dependency, so the build stays offline.
      await cp(join(real, 'Cargo.lock'), join(directory, 'Cargo.lock'))
      await writeFile(join(directory, 'src/main.rs'), program)
      return directory
    }
    const consumer = await project(
      'rust',
      crate,
      rustProgram(
        Object.entries(projects)
          .map(([name, settings]) => module(name, version, settings, bindingManifest.members))
          .join('\n\n'),
      ),
    )
    expect(
      answers(
        await output(cargo, ['run', '--offline', '--quiet', '--', inputsPath], {
          cwd: consumer,
          env: cargoEnvironment,
        }),
      ),
    ).toEqual(wanted())
    expect(runtimeDependency('rust', consumer)?.version).toBe(version)

    // A binding generated by another version does not compile against the crate as it is.
    const program = (generated: string) =>
      `#[allow(dead_code)]\n${module('bound', generated, {}, [])}\n\nfn main() {}\n`
    const stale = await project('rust-stale', real, program(version))
    await output(cargo, ['check', '--offline', '--quiet'], { cwd: stale, env: cargoEnvironment })
    await writeFile(join(stale, 'src/main.rs'), program(other))
    const refused = await failure(cargo, ['check', '--offline', '--quiet'], {
      cwd: stale,
      env: cargoEnvironment,
    })
    expect(refused).toContain(`this code was generated by pgsid ${other}`)
  },
  900_000,
)
