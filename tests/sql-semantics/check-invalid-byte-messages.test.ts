import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import pg from 'pg'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import type { CatalogSnapshot } from '../../src/catalog/types.js'
import { renderTypescriptSchemaCheckArtifacts } from '../support/declared-settings.js'
import { renderGoSchemaArtifactsUnder } from '../support/declared-settings.js'
import { checkTypescriptArtifacts } from '../../src/codegen/shared/check-rust-transpile.js'
import { parseConfigString } from '../../src/config/loader.js'
import { buildProject } from '../support/declared-settings.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { goCheckResultHelpers } from '../support/go-check-results.js'
import { servePglite } from '../support/pglite-server.js'
import { writeRustCrate } from '../support/rust-crate.js'
import { evaluating } from './check-evaluations.js'
import { writeGoModule } from '../support/go-module.js'
import { publicSystemConstructors } from './public-value-constructors.js'
import { arrayOf } from '../support/typescript-arrays.js'
import { goSettings } from '../support/expression-settings.js'
import { compositeOf } from '../support/typescript-composites.js'

// Each column reads text through textrecv, as a parameter sent in binary is read: on its own, as
// an array's element and as a record's field.
const schema = `CREATE TYPE pair AS (n int, t text);
CREATE TABLE refused(t text, n name, r refcursor, ts text[], p pair, j jsonb,
  CONSTRAINT t_check CHECK (length(t) > 0),
  CONSTRAINT n_check CHECK (length(n) > 0),
  CONSTRAINT r_check CHECK (length(r::text) > 0),
  CONSTRAINT ts_check CHECK (cardinality(ts) > 0),
  CONSTRAINT p_check CHECK ((p).n > 0),
  CONSTRAINT j_check CHECK (j <> '1'));
`
// Text a string of every target holds, and bytes only a Go string holds, which are no UTF-8.
const texts: Record<string, Buffer> = {
  nul: Buffer.from('a\u0000b'),
  'wide nul': Buffer.from('é\u0000'),
  plain: Buffer.from('é'),
}
const bytes: Record<string, Buffer> = {
  continuation: Buffer.from([0x61, 0xc3, 0x28]),
  truncated: Buffer.from([0x61, 0x62, 0xe2, 0x82]),
  lead: Buffer.from([0xff, 0x61]),
  surrogate: Buffer.from([0xed, 0xa0, 0x80, 0x61]),
  four: Buffer.from([0xf0, 0x9f, 0x98]),
}
const int32 = (value: number) => {
  const buffer = Buffer.alloc(4)
  buffer.writeInt32BE(value)
  return buffer
}
// Each column's binary parameter holding the text: an array of 'ok' and the text, a record of 1
// and the text, a JSON string of the text.
const columns: Record<string, (text: Buffer) => Buffer> = {
  t: (text) => text,
  n: (text) => text,
  r: (text) => text,
  ts: (text) =>
    Buffer.concat([...[1, 0, 25, 2, 1, 2].map(int32), Buffer.from('ok'), int32(text.length), text]),
  p: (text) => Buffer.concat([...[2, 23, 4, 1, 25].map(int32), int32(text.length), text]),
  j: (text) => Buffer.concat([Buffer.from([1]), Buffer.from('"'), text, Buffer.from('"')]),
}
// The bytes the server's message names for each text it refuses.
const refusals: Record<string, string> = {
  nul: '0x00',
  'wide nul': '0x00',
  continuation: '0xc3 0x28',
  truncated: '0xe2 0x82',
  lead: '0xff',
  surrogate: '0xed 0xa0 0x80',
  four: '0xf0 0x9f 0x98',
}
// In a JSON string the closing quote follows the text, and is named where the character the
// refused byte begins would take it.
const jsonRefusals: Record<string, string> = {
  ...refusals,
  truncated: '0xe2 0x82 0x22',
  four: '0xf0 0x9f 0x98 0x22',
}
// What the server does with each text in each column: refuses it with its message, or stores it.
const want = (values: Record<string, Buffer>, read: readonly string[]): Record<string, string> =>
  Object.fromEntries(
    Object.keys(values).flatMap((name) =>
      read.map((column) => {
        const refused = (column === 'j' ? jsonRefusals : refusals)[name]
        return [
          `${name} ${column}`,
          refused ? '22021 invalid byte sequence for encoding "UTF8": ' + refused : 'stored',
        ]
      }),
    ),
  )
// The columns every target reads text into. A Go JSON value is refused as it is made.
const textColumns = ['t', 'n', 'r', 'ts', 'p']

let db: PGlite
let server: Awaited<ReturnType<typeof servePglite>>
let catalog: CatalogSnapshot
let root: string
const observed: Record<string, string> = {}

beforeAll(async () => {
  db = await PGlite.create()
  await db.exec(schema)
  catalog = await snapshotCatalog(db)
  server = await servePglite(db)
  root = await mkdtemp(join(tmpdir(), 'pgsid-invalid-byte-messages-'))
  const client = new pg.Client({
    host: '127.0.0.1',
    port: server.port,
    user: 'postgres',
    database: 'postgres',
  })
  await client.connect()
  try {
    for (const [name, text] of Object.entries({ ...texts, ...bytes }))
      for (const [column, sent] of Object.entries(columns))
        observed[`${name} ${column}`] = await client
          .query(`INSERT INTO refused(${column}) VALUES ($1)`, [sent(text)])
          .then(
            () => 'stored',
            (error: { code: string; message: string }) => error.code + ' ' + error.message,
          )
  } finally {
    await client.end()
  }
}, 120_000)

afterAll(async () => {
  await server?.close()
  await db?.close()
  if (root) await rm(root, { recursive: true, force: true })
})

it('refuses text sent in binary with a message naming the bytes the server refuses', () => {
  expect(observed).toEqual(want({ ...texts, ...bytes }, Object.keys(columns)))
})

it('gives the server message for a refused text in TypeScript', async () => {
  const tables = catalog.tables.filter((table) => table.name === 'refused')
  const ts = renderTypescriptSchemaCheckArtifacts(tables, [], [], {
    executionContext: { defaultCollation: 'C', clientEncoding: 'UTF8', serverEncoding: 'UTF8' },
    compositeTypeGraph: catalog.compositeTypeGraph,
  })
  const directory = join(root, 'ts')
  await mkdir(directory, { recursive: true })
  await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
  await symlink(resolve('node_modules'), join(root, 'node_modules'), 'dir')
  await writeFile(join(directory, 'checks.ts'), ts.checks)
  for (const artifact of checkTypescriptArtifacts(ts.rustFiles!)) {
    const path = join(directory, 'checks-rust', artifact.path)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, artifact.content)
  }
  await promisify(execFile)('node_modules/.bin/tsc', [
    '--strict',
    '--skipLibCheck',
    '--target',
    'es2022',
    '--module',
    'nodenext',
    '--moduleResolution',
    'nodenext',
    '--rootDir',
    directory,
    '--outDir',
    join(root, 'js'),
    join(directory, 'checks.ts'),
  ]).catch((error: { stdout: string; stderr: string }) => {
    throw Error(error.stdout + error.stderr)
  })
  const generated = evaluating(await import(pathToFileURL(join(root, 'js', 'checks.js')).href))
  const results: Record<string, string> = {}
  const { refcursor } = await publicSystemConstructors()
  for (const [name, buffer] of Object.entries(texts)) {
    const text = buffer.toString('utf8')
    const evaluations = generated.evaluatePublicRefusedChecks({
      t: text,
      n: text,
      r: refcursor(text),
      ts: arrayOf(['ok', text]),
      p: compositeOf('public.pair', ['n', 't'], { n: 1, t: text }),
      j: null,
    }) as {
      constraint: string
      result:
        | { ok: true; value: boolean | null }
        | { ok: false; error: { kind: string; code?: string; message: string } }
    }[]
    for (const { constraint, result } of evaluations) {
      const column = constraint.slice(0, -'_check'.length)
      if (!textColumns.includes(column)) continue
      results[`${name} ${column}`] = result.ok
        ? result.value
          ? 'stored'
          : JSON.stringify(result)
        : `${result.error.code ?? result.error.kind} ${result.error.message}`
    }
  }
  expect(results).toEqual(want(texts, textColumns))
}, 600_000)

it('gives the server message for refused bytes in Go', async () => {
  const tables = catalog.tables.filter((table) => table.name === 'refused')
  const directory = join(root, 'go')
  const go = renderGoSchemaArtifactsUnder({ clientEncoding: 'UTF8', serverEncoding: 'UTF8' })(
    { ...catalog, tables },
    parseConfigString(
      'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    go:\n      schema: { outDir: refused }\n',
    ),
    {},
    join(directory, 'refused'),
    'invalidbytes/refused',
  )
  expect(go.diagnostics).toEqual([])
  for (const artifact of go.artifacts) {
    await mkdir(dirname(artifact.path), { recursive: true })
    await writeFile(artifact.path, artifact.content)
  }
  await writeGoModule(directory, 'invalidbytes')
  const goBytes = (buffer: Buffer) => `string([]byte{${[...buffer].join(', ')}})`
  const cases = (values: Record<string, Buffer>) =>
    Object.entries(values)
      .map(([name, buffer]) => `{${JSON.stringify(name)}, ${goBytes(buffer)}}`)
      .join(', ')
  const out = join(root, 'go-results.json')
  const package_ = join(directory, 'refused', 'public')
  await writeFile(join(package_, 'check_results_test.go'), goCheckResultHelpers('public'))
  await writeFile(
    join(package_, 'messages_test.go'),
    `package public
import ("encoding/json";"errors";"os";"strings";"testing";pgsid "github.com/racinette/pgsid/go")

${goSettings('elementSettings', { serverEncoding: 'UTF8' })}func TestMessages(t *testing.T) {
  results := map[string]string{}
  for _, item := range []struct{ name, text string }{${cases({ ...texts, ...bytes })}} {
    text, one := item.text, int32(1)
    input := PublicRefusedCheckInput{T: pgsid.KnownCheckValue(text), N: pgsid.KnownCheckValue(text), R: pgsid.KnownCheckValue(pgsid.NewRefcursor(text))}
    // An array holds no text the server refuses, whose message its constructor gives.
    list, err := pgsid.NewArray1WithSettings(elementSettings(), []pgsid.Null[string]{{V: "ok", Valid: true}, {V: text, Valid: true}})
    if refused := (*pgsid.SQLError)(nil); errors.As(err, &refused) {
      results[item.name+" ts"] = refused.SQLState() + " " + refused.Message()
    } else if err != nil { t.Fatal(item.name, err) } else { input.Ts = pgsid.KnownCheckValue(list) }
    // Nor does a composite.
    pair, err := NewPair(elementSettings(), PairFields{N: pgsid.NullFromPtr(&one), T: pgsid.NullFromPtr(&text)})
    if refused := (*pgsid.SQLError)(nil); errors.As(err, &refused) {
      results[item.name+" p"] = refused.SQLState() + " " + refused.Message()
    } else if err != nil { t.Fatal(item.name, err) } else { input.P = pgsid.KnownCheckValue(pair) }
    // A JSON string holds no NUL byte.
    if !strings.Contains(text, "\\x00") {
      document, err := pgsid.ParseJSONB[any](pgsid.Settings{ServerEncoding: pgsid.Null[pgsid.ServerEncoding]{V: pgsid.ServerEncodingUTF8, Valid: true}}, "\\"" + text + "\\"")
      var refused *pgsid.SQLError
      if errors.As(err, &refused) {
        results[item.name+" j"] = refused.SQLState() + " " + refused.Message()
      } else if err != nil { t.Fatal(item.name, err) } else { input.J = pgsid.KnownCheckValue(document) }
    }
    checks, err := EvaluatePublicRefusedChecks(input)
    if err != nil { t.Fatal(item.name, err) }
    for _, check := range checks {
      if _, known := results[item.name+" "+strings.TrimSuffix(check.Constraint(), "_check")]; known { continue }
      result := resultKind(check) + " " + resultReason(check)
      if resultKind(check) == "sql" { result = resultCode(check) + " " + resultReason(check) }
      if resultTrue(check) { result = "stored" }
      results[item.name+" "+strings.TrimSuffix(check.Constraint(), "_check")] = result
    }
  }
  encoded, _ := json.Marshal(results)
  if err := os.WriteFile(os.Getenv("MESSAGES_OUT"), encoded, 0o644); err != nil { t.Fatal(err) }
}
`,
  )
  await promisify(execFile)('go', ['test', '-count=1', '-p', '1', '-mod=readonly', './...'], {
    cwd: directory,
    env: { ...process.env, GOTOOLCHAIN: 'local', MESSAGES_OUT: out },
  }).catch((error: { stdout: string; stderr: string }) => {
    throw Error(error.stdout + error.stderr)
  })
  const results = JSON.parse(await readFile(out, 'utf8')) as Record<string, string>
  // A JSON value holding a NUL byte is not given.
  expect(results['nul j']).toBe('database The check reads the omitted input j.')
  expect(results['wide nul j']).toBe(results['nul j'])
  delete results['nul j']
  delete results['wide nul j']
  expect(results).toEqual({
    ...want({ ...texts, ...bytes }, textColumns),
    ...want({ plain: texts['plain']!, ...bytes }, ['j']),
  })
}, 600_000)

const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const cargoAvailable = spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status === 0

it.skipIf(!cargoAvailable)(
  'gives the server message for a refused text in Rust',
  async () => {
    const crate = join(root, 'rust')
    await mkdir(crate, { recursive: true })
    await writeRustCrate(crate, 'pgsid-invalid-byte-messages')
    await writeFile(join(crate, 'schema.sql'), schema)
    await writeFile(
      join(crate, 'pgsid.yaml'),
      'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    rust:\n      schema: { outDir: src/db }\n',
    )
    const built = await buildProject({ baseDirectory: crate, settings: { serverEncoding: 'UTF8' } })
    expect(built.state.diagnostics).toEqual([])
    const rustBytes = (buffer: Buffer) =>
      `String::from_utf8(vec![${[...buffer].join(', ')}]).unwrap()`
    await writeFile(
      join(crate, 'src', 'main.rs'),
      `mod db;

use db::pgsid::*;
use db::public::*;

fn main() {
    let settings = Settings { server_encoding: Some(ServerEncoding::Utf8), ..Default::default() };
    for (name, text) in [${Object.entries(texts)
      .map(([name, buffer]) => `(${JSON.stringify(name)}, ${rustBytes(buffer)})`)
      .join(', ')}] {
        // An array holds no text the server refuses, whose message its constructor gives.
        let list = PgArray::text(&settings, vec![Some("ok".to_owned()), Some(text.clone())]);
        if let Err(error) = &list {
            println!("{name}\\tts\\t{} {}", error.code(), error.message());
        }
        // Nor does a composite.
        let pair = Pair::new(&settings, PairFields { n: Some(1), t: Some(text.clone()) });
        if let Err(error) = &pair {
            println!("{name}\\tp\\t{} {}", error.code(), error.message());
        }
        let refused = [(list.is_err(), "ts_check"), (pair.is_err(), "p_check")];
        let row = Refused {
            t: Some(text.clone()),
            n: Some(text.clone()),
            r: Some(Refcursor::new(text.clone())),
            ts: list.ok(),
            p: pair.ok(),
            j: None,
        };
        for evaluation in RefusedCheckInput::from(&row).evaluate() {
            if refused.contains(&(true, evaluation.constraint)) {
                continue;
            }
            let result = match &evaluation.result {
                Ok(Some(true)) => "stored".to_owned(),
                Err(CheckFailure::Sql(error)) => format!("{} {}", error.code(), error.message()),
                other => format!("{other:?}"),
            };
            println!("{name}\\t{}\\t{result}", evaluation.constraint.trim_end_matches("_check"));
        }
    }
}
`,
    )
    const result = await promisify(execFile)(cargo, ['run', '--offline', '--quiet'], {
      cwd: crate,
      env: { ...process.env, CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target') },
      timeout: 900_000,
      maxBuffer: 64 * 1024 * 1024,
    }).catch((error: { stdout?: string; stderr?: string }) => {
      throw new Error(`Rust run failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
    })
    const results = Object.fromEntries(
      result.stdout
        .trim()
        .split('\n')
        .map((line) => line.split('\t'))
        .filter(([, column]) => textColumns.includes(column!))
        .map(([name, column, value]) => [`${name} ${column}`, value]),
    )
    expect(results).toEqual(want(texts, textColumns))
  },
  1_000_000,
)
