import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildProject } from '../../src/project-runtime.js'
import type { CheckExecutionContext } from '../../src/codegen/shared/check-rust-evaluator.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { settingsOf } from '../support/declared-settings.js'
import { writeGoModule } from '../support/go-module.js'
import { writeRustCrate } from '../support/rust-crate.js'
import { declaredSettings, goSettingValue, rustSettingValue } from '../support/setting-values.js'

// The constructors of domains whose checks read character classes and case mappings, on a server
// whose database has an ordinary locale.

const run = promisify(execFile)
const serverUrl = process.env['PGSID_TEST_SERVER_URL']
const database = `pgsid_enc_probe_locale_domains_${process.pid}`
const schema = `CREATE DOMAIN email AS text CHECK (VALUE ~* '^[a-z]+@');
CREATE DOMAIN shouted AS text CHECK (upper(VALUE) = VALUE);
CREATE DOMAIN named AS text COLLATE "en_US" CHECK (VALUE ~ '^[[:alpha:]]+$');
CREATE DOMAIN clause AS text CHECK (VALUE COLLATE "en_US" ILIKE 'é%');
CREATE DOMAIN sorted AS text CHECK (VALUE < 'b');
`
const domains = ['email', 'shouted', 'named', 'clause', 'sorted'] as const
const values = ['me@example.com', 'ME@x', 'mé@x', 'ME', 'ÉTÉ', 'été', 'a1', '\u212a@x', 'İ', '😀@']

const contexts = {
  versioned: {
    defaultCtype: 'en_US.UTF-8',
    regexCharacterProfile: 'glibc 2.41',
    clientEncoding: 'UTF8',
    serverEncoding: 'UTF8',
  },
  unversioned: {
    defaultCtype: 'en_US.UTF-8',
    regexCharacterProfile: 'glibc',
    clientEncoding: 'UTF8',
    serverEncoding: 'UTF8',
  },
  turkish: {
    defaultCtype: 'tr_TR.UTF-8',
    regexCharacterProfile: 'glibc 2.41',
    clientEncoding: 'UTF8',
    serverEncoding: 'UTF8',
  },
} as const satisfies Record<string, CheckExecutionContext>
type Said = 'accepted' | 'refused' | 'undecided'
type Report = Record<string, Record<string, Said[]>>

const decides = (context: string, domain: string, value: string): boolean => {
  // The order of the locale is told by no setting.
  if (domain === 'sorted') return false
  // An explicit collation needs the library alone, and its pattern here is beyond ASCII.
  if (domain === 'clause') return context !== 'unversioned'
  // The others read the database's character type, as a VALUE does under a domain's own collation too.
  if (context === 'turkish') return false
  return context === 'versioned' || /^[\x00-\x7f]*$/u.test(value)
}

describe.skipIf(serverUrl === undefined)("domains under a server's locale", () => {
  let root: string
  let expected: Report
  const url = (name: string): string => {
    const parsed = new URL(serverUrl!)
    parsed.pathname = `/${name}`
    return parsed.href
  }
  const over = async <Value>(address: string, use: (client: pg.Client) => Promise<Value>) => {
    const client = new pg.Client({ connectionString: address })
    await client.connect()
    try {
      return await use(client)
    } finally {
      await client.end()
    }
  }

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'pgsid-locale-domains-'))
    await writeGoModule(root, 'example.com/locales')
    await writeRustCrate(root, 'pgsid-locale-domains')
    await mkdir(join(root, 'queries'))
    await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
    await writeFile(join(root, 'schema.sql'), schema)
    await writeFile(join(root, 'queries/one.sql'), '-- name: One :one\nSELECT 1 AS one;\n')
    await writeFile(
      join(root, 'pgsid.yaml'),
      `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
      schema: { outDir: generated/schema }
    go:
      schema: { outDir: generated/go/schema }
    rust:
      schema: { outDir: src/db }
`,
    )
    expect((await buildProject({ baseDirectory: root })).state.diagnostics).toEqual([])
    await over(serverUrl!, (client) =>
      client.query(
        `CREATE DATABASE ${database} ENCODING 'UTF8' LOCALE 'en_US.utf8' TEMPLATE template0`,
      ),
    )
    expected = await over(url(database), async (client) => {
      await client.query(schema)
      const answers = new Map<string, Said>()
      for (const domain of domains)
        for (const value of values)
          answers.set(
            `${domain} ${value}`,
            await client.query(`SELECT $1::${domain}`, [value]).then(
              () => 'accepted' as const,
              (cause: { code?: string }) => {
                if (cause.code !== '23514') throw cause
                return 'refused' as const
              },
            ),
          )
      return Object.fromEntries(
        Object.keys(contexts).map((context) => [
          context,
          Object.fromEntries(
            domains.map((domain) => [
              domain,
              values.map((value) =>
                decides(context, domain, value) ? answers.get(`${domain} ${value}`)! : 'undecided',
              ),
            ]),
          ),
        ]),
      )
    })
    // Each outcome is seen, so that the server's own locale decides what the tables must.
    expect(new Set(Object.values(expected['versioned']!).flat())).toEqual(
      new Set(['accepted', 'refused', 'undecided']),
    )
  }, 300_000)
  afterAll(async () => {
    await over(serverUrl!, (client) =>
      client.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`),
    )
    if (root) await rm(root, { recursive: true, force: true })
  })

  it('are made in TypeScript', async () => {
    await writeFile(
      join(root, 'usage.ts'),
      `import type { Settings } from '@pgsid/runtime/settings'
import * as made from './generated/schema/public/index.js'
const says = (make: () => { readonly ok: boolean }): string => {
  try {
    return make().ok ? 'accepted' : 'refused'
  } catch (error) {
    if ((error as Error).name === 'UnansweredError') return 'undecided'
    throw error
  }
}
export const report = (settings: Settings, values: readonly string[]) => ({
${domains.map((name) => `  ${name}: values.map((value) => says(() => made.${name}(settings, value))),`).join('\n')}
})
`,
    )
    const { report } = (await import(join(root, 'usage.ts'))) as {
      report: (settings: object, values: readonly string[]) => Record<string, Said[]>
    }
    expect(
      Object.fromEntries(
        Object.entries(contexts).map(([name, item]) => [name, report(settingsOf(item), values)]),
      ),
    ).toEqual(expected)
  }, 120_000)

  const pascal = (name: string) => name[0]!.toUpperCase() + name.slice(1)

  it('are made in Go', async () => {
    const settings = (item: CheckExecutionContext) =>
      `pgsid.Settings{${declaredSettings(item)
        .map(
          ({ field, value }) =>
            `${field.go}: pgsid.Null[pgsid.${field.go}]{V: ${goSettingValue(field, value)}, Valid: true}`,
        )
        .join(', ')}}`
    await writeFile(
      join(root, 'main.go'),
      `package main

import (
	"encoding/json"
	"errors"
	"os"

	db "example.com/locales/generated/go/schema/public"
	pgsid "github.com/racinette/pgsid/go"
)

func says(make func() error) (said string) {
	defer func() {
		if raised := recover(); raised != nil {
			var unanswered pgsid.UnansweredError
			if err, ok := raised.(error); !ok || !errors.As(err, &unanswered) {
				panic(raised)
			}
			said = "undecided"
		}
	}()
	if make() != nil {
		return "refused"
	}
	return "accepted"
}

func main() {
	report := map[string]map[string][]string{}
	for name, settings := range map[string]pgsid.Settings{
${Object.entries(contexts)
  .map(([name, item]) => `		"${name}": ${settings(item)},`)
  .join('\n')}
	} {
		report[name] = map[string][]string{}
		for _, value := range []string{${values.map((value) => JSON.stringify(value)).join(', ')}} {
${domains
  .map(
    (name) =>
      `			report[name]["${name}"] = append(report[name]["${name}"], says(func() error { _, err := db.New${pascal(name)}(settings, value); return err }))`,
  )
  .join('\n')}
		}
	}
	json.NewEncoder(os.Stdout).Encode(report)
}
`,
    )
    const { stdout } = await run(process.env['PGSID_GO_BINARY'] ?? 'go', ['run', '.'], {
      cwd: root,
    })
    expect(JSON.parse(stdout)).toEqual(expected)
  }, 300_000)

  it('are made in Rust', async () => {
    const settings = (item: CheckExecutionContext) =>
      `Settings { ${declaredSettings(item)
        .map(({ field, value }) => `${field.rust}: Some(${rustSettingValue(field, value)})`)
        .join(', ')}, ..Settings::default() }`
    await writeFile(
      join(root, 'src/main.rs'),
      `mod db;
use std::panic::{catch_unwind, AssertUnwindSafe};

use pgsid::Settings;

fn says<T, E>(make: impl FnOnce() -> Result<T, E>) -> &'static str {
    match catch_unwind(AssertUnwindSafe(make)) {
        Ok(Ok(_)) => "accepted",
        Ok(Err(_)) => "refused",
        Err(raised) => {
            let message = raised.downcast_ref::<String>().expect("a panic says why");
            assert!(message.contains("is unanswered"), "{message}");
            "undecided"
        }
    }
}

fn main() {
    std::panic::set_hook(Box::new(|_| {}));
    let mut report = serde_json::Map::new();
    let values = [${values.map((value) => `"${value}"`).join(', ')}];
    for (name, settings) in [
${Object.entries(contexts)
  .map(([name, item]) => `        ("${name}", ${settings(item)}),`)
  .join('\n')}
    ] {
        report.insert(name.to_owned(), serde_json::json!({
${domains
  .map(
    (name) =>
      `            "${name}": values.map(|value| says(|| db::public::${pascal(name)}::new(&settings, value.to_owned()))),`,
  )
  .join('\n')}
        }));
    }
    println!("{}", serde_json::Value::Object(report));
}
`,
    )
    const { stdout } = await run(
      process.env['PGSID_CARGO_BINARY'] ?? 'cargo',
      ['run', '--offline', '--quiet'],
      {
        cwd: root,
        env: { ...process.env, CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target') },
        maxBuffer: 1 << 24,
      },
    )
    expect(JSON.parse(stdout)).toEqual(expected)
  }, 600_000)
})
