import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import ts from 'typescript'
import { expect, it } from 'vitest'
import * as readers from '../../packages/runtime/src/setting-arguments.js'
import { go, printGoFile } from '../../src/codegen/go/ast.js'
import { goSettingArgument } from '../../src/codegen/go/setting-parameter.js'
import { printRustItems, rust } from '../../src/codegen/rust/ast.js'
import { rustSettingRead } from '../../src/codegen/rust/setting-parameter.js'
import type { CheckExecutionContext } from '../../src/codegen/shared/check-rust-evaluator.js'
import {
  settingArguments,
  settingNames,
  settingsWaitedOn,
} from '../../src/codegen/shared/check-settings.js'
import { settingFields } from '../../src/codegen/shared/settings.js'
import { checksSettingReaders } from '../../src/codegen/typescript/setting-parameter.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { goDeclared, rustDeclaration, settingsOf } from '../support/declared-settings.js'
import { writeGoModule } from '../support/go-module.js'
import { writeRustCrate } from '../support/rust-crate.js'

const run = promisify(execFile)

const contexts: CheckExecutionContext[] = [
  {},
  {
    serverEncoding: 'UTF8',
    clientEncoding: 'UTF8',
    defaultCollation: 'C',
    defaultCtype: 'C.UTF-8',
    serverVersion: 180006,
    regexCharacterProfile: { ranges: [0, 64, 0, 65, 0x10ffff, 1], cases: [65, 97, 65] },
    nativeByteOrder: 'little',
    maxIdentifierBytes: 63,
    trigonometry: 'fdlibm',
    mathLibrary: 'musl',
    identifierInput: { binaryPrefix: false, bareHexPrefix: true, longBits: 32 },
    arrayNulls: true,
    quoteAllIdentifiers: false,
    byteaOutput: 'hex',
    timeZoneAbbreviations: 'Default',
    timeZone: 'Asia/Tokyo',
    intervalStyle: 'postgres',
    dateStyle: { format: 'ISO', order: 'MDY' },
    xmlOption: 'content',
    xmlBinary: 'base64',
    timeLocale: 'C',
    moneyLocale: 'C',
    numericLocale: 'C',
    moneyFractionDigits: 2,
    extraFloatDigits: 1,
    xpathRecursionLimit: 5000,
    xpathPowerOfTenBits: Array.from({ length: 632 }, (_, index) =>
      (index + 1).toString(16).padStart(16, '0'),
    ),
  },
  {
    serverEncoding: 'LATIN1',
    defaultCtype: 'C',
    nativeByteOrder: 'big',
    mathLibrary: 'musl',
    identifierInput: { binaryPrefix: true, bareHexPrefix: false, longBits: 64 },
    arrayNulls: false,
    quoteAllIdentifiers: true,
    byteaOutput: 'escape',
    intervalStyle: 'iso_8601',
    dateStyle: { format: 'SQL', order: 'DMY' },
    xmlOption: 'document',
    xmlBinary: 'hex',
    moneyLocale: 'C',
    moneyFractionDigits: 0,
    extraFloatDigits: -3,
  },
  {
    serverEncoding: 'SQL_ASCII',
    defaultCollation: 'en_US.UTF-8',
    regexCharacterProfile: 'musl 1.2',
    trigonometry: 'fdlibm',
    identifierInput: { binaryPrefix: true, bareHexPrefix: true, longBits: 32 },
    intervalStyle: 'sql_standard',
    dateStyle: { format: 'German', order: 'YMD' },
    moneyLocale: 'C',
  },
  {
    identifierInput: { binaryPrefix: false, bareHexPrefix: false, longBits: 64 },
    intervalStyle: 'postgres_verbose',
    dateStyle: { format: 'Postgres', order: 'YMD' },
    moneyFractionDigits: 3,
    extraFloatDigits: 0,
  },
]
const expected = contexts.map((context) => settingArguments(settingNames, context))

it('gives the evaluator each setting as the generator does, in TypeScript', () => {
  const helper = (name: (typeof settingNames)[number]): string => {
    const call = checksSettingReaders.argument(name) as ts.CallExpression
    return (call.expression as ts.PropertyAccessExpression).name.text
  }
  expect(
    contexts.map((context) =>
      settingNames.map((name) =>
        (readers as unknown as Record<string, (settings: object) => unknown>)[helper(name)]!(
          settingsOf(context),
        ),
      ),
    ),
  ).toEqual(expected)
})

it('gives the evaluator each setting as the generator does, in Go', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-setting-arguments-go-'))
  try {
    await writeGoModule(root, 'example.com/arguments')
    const runtime = 'github.com/racinette/pgsid/go'
    for (const [index, context] of contexts.entries()) {
      await mkdir(join(root, `s${index}`))
      await writeFile(
        join(root, `s${index}/settings.go`),
        `package s${index}\n\nimport pgsid "${runtime}"\n\nfunc Settings() pgsid.Settings { return ${goDeclared(context)} }\n`,
      )
    }
    await writeFile(
      join(root, 'arguments.go'),
      printGoFile({
        package: 'main',
        imports: [{ alias: 'pgsid', path: runtime }],
        declarations: [
          go.function(
            'arguments',
            [{ names: ['settings'], type: go.selector(go.ident('pgsid'), 'Settings') }],
            [{ type: go.slice(go.ident('any')) }],
            [
              go.return(
                go.composite(go.slice(go.ident('any')), settingNames.map(goSettingArgument)),
              ),
            ],
          ),
        ],
      }),
    )
    await writeFile(
      join(root, 'main.go'),
      `package main

import (
	"encoding/json"
	"os"
${contexts.map((_, index) => `	"example.com/arguments/s${index}"`).join('\n')}
)

func main() {
	if err := json.NewEncoder(os.Stdout).Encode([]any{${contexts.map((_, index) => `arguments(s${index}.Settings())`).join(', ')}}); err != nil {
		panic(err)
	}
}
`,
    )
    const { stdout } = await run(process.env['PGSID_GO_BINARY'] ?? 'go', ['run', '.'], {
      cwd: root,
      maxBuffer: 1 << 24,
    })
    expect(JSON.parse(stdout)).toEqual(expected)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 300_000)

it('gives the evaluator each setting as the generator does, in Rust', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-setting-arguments-rust-'))
  try {
    await writeRustCrate(root, 'pgsid-setting-arguments')
    const values = settingNames.map(
      (name) =>
        printRustItems([
          {
            kind: 'const',
            name: 'X',
            type: rust.path('X'),
            value: rustSettingRead(name),
          },
        ]).match(/= ([^;]*);/u)![1]!,
    )
    await writeFile(
      join(root, 'src/main.rs'),
      `${contexts.map((context, index) => `mod s${index} {${rustDeclaration(context)}}`).join('\n')}

fn arguments(settings: &pgsid::Settings) -> serde_json::Value {
    serde_json::Value::Array(vec![${values.map((value) => `serde_json::json!(${value})`).join(', ')}])
}

fn main() {
    println!("{}", serde_json::Value::Array(vec![${contexts.map((_, index) => `arguments(s${index}::declared_settings())`).join(', ')}]));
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
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 600_000)

it('names the settings asked that are absent, in TypeScript', () => {
  const names = settingsWaitedOn(settingNames)
  expect([...names].sort()).toEqual(settingFields.map((field) => field.name).sort())
  // The version tells the character type of the builtin provider alone.
  const told = names.filter((name) => name !== 'serverVersion')
  expect(readers.absentSettings({}, names)).toEqual(told)
  const builtin = settingsOf({ defaultCtype: 'C.UTF-8 (builtin)' })
  expect(readers.absentSettings(builtin, ['serverVersion'])).toEqual(['serverVersion'])
  const every = settingsOf(contexts[1])
  expect(readers.absentSettings(every, names)).toEqual([])
  for (const name of told)
    expect(readers.absentSettings({ ...every, [name]: undefined }, names), name).toEqual(
      // The library says what the trigonometry is, and the locale how many digits money has.
      name === 'trigonometry' || name === 'moneyFractionDigits' ? [] : [name],
    )
})
