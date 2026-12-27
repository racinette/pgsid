import { execFile, spawnSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import ts from 'typescript'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { collationC } from '../../packages/runtime/src/pg/collation.js'
import { staleRuntimePackages, writeRuntimePackages } from '../../scripts/build-runtime-packages.js'
import { goVersionArtifact, renderGoVersion } from '../../src/codegen/go/version.js'
import { printRustItems } from '../../src/codegen/rust/ast.js'
import { rustVersionAssertion } from '../../src/codegen/rust/version.js'
import { runtimeDependency } from '../../src/codegen/runtime-version.js'
import { generatorVersion } from '../../src/codegen/shared/generator-version.js'
import { settingFields } from '../../src/codegen/shared/settings.js'
import { renderTypescriptVersion } from '../../src/codegen/typescript/version.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import {
  declaredSettings,
  goSettingValue,
  rustSettingValue,
  typescriptSettingValue,
  type DeclaredSettings,
} from '../support/setting-values.js'

// An application's settings, and the version generated code states, against each runtime package,
// in a program outside the repository. The program holds two sets of settings as constants of the
// package's types: one of every setting, and one of a few with other values. It reads each constant
// through its type, and what it prints is compared with what the sets hold. Programs that give one
// setting where a function takes another must not compile.
const repository = fileURLToPath(new URL('../../', import.meta.url))
const run = promisify(execFile)
const version = generatorVersion()
const other = '9.9.9'

// The binary64 word of each decimal power from the least positive to the greatest finite.
const powers = Array.from({ length: 632 }, (_, index) => {
  const word = new BigUint64Array(new Float64Array([Number(`1e${index - 323}`)]).buffer)[0]!
  return word.toString(16).padStart(16, '0')
})

const sets = {
  every: {
    defaultCollation: 'C',
    defaultCtype: 'C.UTF-8',
    serverVersion: 180006,
    regexCharacterProfile: { ranges: [0, 64, 0, 65, 90, 3, 91, 0x10ffff, 0], cases: [65, 97, 65] },
    serverEncoding: 'UTF8',
    nativeByteOrder: 'little',
    maxIdentifierBytes: 63,
    trigonometry: 'fdlibm',
    mathLibrary: 'musl',
    identifierInput: { binaryPrefix: true, bareHexPrefix: false, longBits: 64 },
    arrayNulls: true,
    quoteAllIdentifiers: false,
    byteaOutput: 'hex',
    timeZoneAbbreviations: 'Default',
    timeZone: 'Europe/Paris',
    intervalStyle: 'iso_8601',
    dateStyle: { format: 'ISO', order: 'MDY' },
    xmlOption: 'content',
    xmlBinary: 'base64',
    timeLocale: 'C',
    moneyLocale: 'C',
    numericLocale: 'C',
    moneyFractionDigits: 2,
    extraFloatDigits: -3,
    xpathRecursionLimit: 5000,
    xpathPowerOfTenBits: powers,
    clientEncoding: 'UTF8',
  },
  few: {
    serverEncoding: 'LATIN1',
    arrayNulls: false,
    timeZone: 'UTC',
    dateStyle: { format: 'German', order: 'DMY' },
    extraFloatDigits: 1,
  },
} satisfies Record<string, DeclaredSettings>

// What a program prints of a set: each setting it holds, by the setting's name. The parts
// of a date style and of an identifier's reading are joined, and a profile and the words are told by their lengths and ends.
type Printed = Record<string, string | number | boolean>
const printed = (settings: DeclaredSettings): Printed =>
  Object.fromEntries(
    Object.entries(settings).map(([name, value]): [string, string | number | boolean] => {
      if (name === 'dateStyle') {
        const parts = value as { format: string; order: string }
        return [name, `${parts.format} ${parts.order}`]
      }
      if (name === 'identifierInput') {
        const parts = value as NonNullable<DeclaredSettings['identifierInput']>
        return [name, `${parts.binaryPrefix} ${parts.bareHexPrefix} ${parts.longBits}`]
      }
      if (name === 'regexCharacterProfile') {
        const parts = value as { ranges: number[]; cases: number[] }
        return [name, `${parts.ranges.length} ${parts.cases.length} ${parts.ranges.at(-2)}`]
      }
      if (name === 'xpathPowerOfTenBits') {
        const words = value as string[]
        return [name, `${words.length} ${words[0]} ${words.at(-1)}`]
      }
      return [name, value as string | number | boolean]
    }),
  )
const wanted = { every: printed(sets.every), few: printed(sets.few) }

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

beforeAll(async () => {
  if (staleRuntimePackages().length) writeRuntimePackages()
  root = await mkdtemp(join(tmpdir(), 'pgsid-runtime-settings-'))
  // One set covers every setting, and the two differ in each they share.
  expect(Object.keys(sets.every)).toEqual(settingFields.map((field) => field.name))
  for (const name of Object.keys(wanted.few))
    expect(wanted.few[name]).not.toEqual(wanted.every[name])
}, 300_000)

afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

const typescriptProgram = `import { settings } from "@pgsid/runtime";
import * as every from "./every/settings.js";
import * as few from "./few/settings.js";
import "./generated/version.js";

// A function that depends on settings takes each as an argument of its own type.
function clock(zone: settings.TimeZone, style: settings.DateStyle): string {
  return zone.value + " " + style.value.format;
}
function shown(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString(16).padStart(16, "0");
  return value;
}
function print(set: Record<string, { readonly name: string; readonly value: unknown }>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(set).map(([name, setting]) => {
    if (setting.name !== name) throw new Error(name + " holds " + setting.name);
    const value = setting.value;
    if (name === "dateStyle") { const parts = value as settings.DateStyle["value"]; return [name, parts.format + " " + parts.order]; }
    if (name === "identifierInput") { const parts = value as settings.IdentifierInput["value"]; return [name, parts.binaryPrefix + " " + parts.bareHexPrefix + " " + parts.longBits]; }
    if (name === "regexCharacterProfile") { const parts = value as Exclude<settings.RegexCharacterProfile["value"], string>; return [name, parts.ranges.length + " " + parts.cases.length + " " + parts.ranges.at(-2)]; }
    if (name === "xpathPowerOfTenBits") { const words = value as readonly bigint[]; return [name, words.length + " " + shown(words[0]) + " " + shown(words.at(-1))]; }
    return [name, value];
  }));
}
if (clock(every.timeZone, every.dateStyle) !== "Europe/Paris ISO" || clock(few.timeZone, every.dateStyle) !== "UTC ISO")
  throw new Error("the sets' settings are not each set's own");
console.log(JSON.stringify({ every: print(every), few: print(few) }));
`
// Each line gives a setting, or another value, where another setting is taken; a line that
// compiled would leave its expectation unused, which is an error.
const typescriptRefused = `import { settings } from "@pgsid/runtime";
import * as every from "./every/settings.js";

declare function clock(zone: settings.TimeZone, nulls: settings.ArrayNulls): void;
clock(every.timeZone, every.arrayNulls);
// @ts-expect-error TS2345
clock(every.arrayNulls, every.arrayNulls);
// @ts-expect-error TS2345
clock(every.timeZone, every.quoteAllIdentifiers);
// @ts-expect-error TS2345
clock("Europe/Paris", every.arrayNulls);
// @ts-expect-error TS2345
clock(every.timeZone, { name: "arrayNulls", value: true, toString: () => "true" });
// @ts-expect-error TS2322
const encoding: settings.ClientEncoding = every.serverEncoding;
`

it("holds a TypeScript application's settings as constants of the package's types", async () => {
  const real = join(repository, 'packages/runtime')
  await output(process.execPath, [tsc, '-p', '.'], { cwd: real })
  const consumer = join(root, 'typescript')
  await mkdir(join(consumer, 'node_modules/@pgsid'), { recursive: true })
  await symlink(real, join(consumer, 'node_modules/@pgsid/runtime'))
  await writeFile(join(consumer, 'package.json'), '{ "type": "module" }\n')
  const write = async (directory: string, file: string, content: string) => {
    await mkdir(join(consumer, directory), { recursive: true })
    await writeFile(join(consumer, directory, file), content)
    return content
  }
  for (const [name, settings] of Object.entries(sets))
    await write(
      name,
      'settings.ts',
      `import { settings } from "@pgsid/runtime";\nimport { must } from "@pgsid/runtime/pg";\n${declaredSettings(
        settings,
      )
        .map(
          ({ field, value }) =>
            `export const ${field.name}: settings.${field.type} = ${typescriptSettingValue(field, value, 'settings')};\n`,
        )
        .join('')}`,
    )
  await write(
    'generated',
    'version.ts',
    renderTypescriptVersion({ version, runtime: '@pgsid/runtime' }),
  )
  await writeFile(join(consumer, 'main.ts'), typescriptProgram)
  await writeFile(join(consumer, 'refused.ts'), typescriptRefused)
  const options = {
    target: 'ES2022',
    module: 'NodeNext',
    moduleResolution: 'NodeNext',
    strict: true,
    skipLibCheck: true,
    types: [],
    noUnusedLocals: true,
    noUnusedParameters: true,
    exactOptionalPropertyTypes: true,
    noUncheckedIndexedAccess: true,
  }
  await writeFile(
    join(consumer, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: { ...options, outDir: 'out', rootDir: '.' },
      files: ['main.ts'],
    }),
  )
  await output(process.execPath, [tsc, '-p', '.'], { cwd: consumer })
  expect(JSON.parse(await output(process.execPath, ['out/main.js'], { cwd: consumer }))).toEqual(
    wanted,
  )
  expect(runtimeDependency('typescript', consumer)?.version).toBe(version)

  // The refusals: every expectation of an error is met, and with the expectations taken away
  // each line is reported.
  await writeFile(
    join(consumer, 'tsconfig.refused.json'),
    JSON.stringify({
      compilerOptions: { ...options, noUnusedLocals: false, noEmit: true },
      files: ['refused.ts'],
    }),
  )
  await output(process.execPath, [tsc, '-p', 'tsconfig.refused.json'], { cwd: consumer })
  await writeFile(
    join(consumer, 'refused.ts'),
    typescriptRefused.replaceAll(/^\/\/ @ts-expect-error.*\n/gmu, ''),
  )
  const refused = await failure(process.execPath, [tsc, '-p', 'tsconfig.refused.json'], {
    cwd: consumer,
  })
  expect(refused.match(/error TS\d+/gu)).toEqual([
    'error TS2345',
    'error TS2345',
    'error TS2345',
    'error TS2345',
    'error TS2322',
  ])

  // Settings objects of those settings, accepted and refused.
  await writeFile(join(consumer, 'objects.ts'), typescriptObjects)
  await writeFile(
    join(consumer, 'tsconfig.objects.json'),
    JSON.stringify({
      compilerOptions: { ...options, outDir: 'out', rootDir: '.' },
      files: ['objects.ts'],
    }),
  )
  await output(process.execPath, [tsc, '-p', 'tsconfig.objects.json'], { cwd: consumer })
  expect(JSON.parse(await output(process.execPath, ['out/objects.js'], { cwd: consumer }))).toEqual(
    ['Europe/Paris ISO', 'UTC ISO', 'Europe/Paris none', 'none none'],
  )
  await writeFile(join(consumer, 'refused.ts'), typescriptObjectsRefused)
  await output(process.execPath, [tsc, '-p', 'tsconfig.refused.json'], { cwd: consumer })
  await writeFile(
    join(consumer, 'refused.ts'),
    typescriptObjectsRefused.replaceAll(/^\/\/ @ts-expect-error.*\n/gmu, ''),
  )
  const mistaken = await failure(process.execPath, [tsc, '-p', 'tsconfig.refused.json'], {
    cwd: consumer,
  })
  expect(mistaken.match(/error TS\d+/gu)).toEqual(
    [...typescriptObjectsRefused.matchAll(/@ts-expect-error (TS\d+)/gu)].map(
      (match) => `error ${match[1]}`,
    ),
  )

  // A module generated by another version neither compiles nor, unchecked, loads.
  const stale = await write(
    'stale',
    'version.ts',
    renderTypescriptVersion({ version: other, runtime: '@pgsid/runtime' }),
  )
  await writeFile(join(consumer, 'stale.ts'), 'import "./stale/version.js";\n')
  await writeFile(
    join(consumer, 'tsconfig.stale.json'),
    JSON.stringify({ compilerOptions: { ...options, noEmit: true }, files: ['stale.ts'] }),
  )
  const unequal = await failure(process.execPath, [tsc, '-p', 'tsconfig.stale.json'], {
    cwd: consumer,
  })
  expect(unequal).toContain('stale/version.ts')
  expect(unequal).toContain(`Type '"${version}"' is not assignable to type '"${other}"'`)
  await writeFile(
    join(consumer, 'stale/version.js'),
    ts.transpileModule(stale, {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    }).outputText,
  )
  const thrown = await failure(
    process.execPath,
    ['--input-type=module', '-e', 'await import("./stale/version.js")'],
    { cwd: consumer },
  )
  expect(thrown).toContain(`generated by pgsid ${other}`)
  expect(thrown).toContain(`the runtime package beside it is ${version}`)
}, 900_000)

const goModule = 'example.com/pgsid-runtime-settings'
const goFunctions = ['dateStyle', 'identifierInput', 'regexCharacterProfile', 'xpathPowerOfTenBits']
const goProgram = `package main

import (
	"encoding/json"
	"fmt"
	"os"

	pgsid "github.com/racinette/pgsid/go"
	every "${goModule}/every/settings"
	few "${goModule}/few/settings"
	_ "${goModule}/generated/db"
)

// A function that depends on settings takes each as an argument of its own type.
func clock(zone pgsid.TimeZone, style pgsid.DateStyle) string {
	return string(zone) + " " + style.Format.String()
}

func main() {
	if clock(every.TimeZone, every.DateStyle()) != "Europe/Paris ISO" || clock(few.TimeZone, every.DateStyle()) != "UTC ISO" {
		panic("the sets' settings are not each set's own")
	}
	profile, words := every.RegexCharacterProfile(), every.XPathPowerOfTenBits().Words()
	ranges := profile.Ranges()
	valid := every.DefaultCollation.Valid() && every.ServerEncoding.Valid() && every.TimeZone.Valid() && every.ExtraFloatDigits.Valid() && every.DateStyle().Valid() && profile.Valid() && every.XPathPowerOfTenBits().Valid()
	if !valid {
		panic("a setting is not a value of its type")
	}
	// A copy is given out, so the profile a set holds cannot be changed through it.
	ranges[0] = 7
	if every.RegexCharacterProfile().Ranges()[0] != 0 {
		panic("a set's setting changed")
	}
	printed := map[string]any{
		"every": map[string]any{
			"defaultCollation":      every.DefaultCollation.String(),
			"defaultCtype":          every.DefaultCtype.String(),
			"serverVersion":         int32(every.ServerVersion),
			"regexCharacterProfile": fmt.Sprintf("%d %d %d", len(ranges), len(profile.Cases()), ranges[len(ranges)-2]),
			"serverEncoding":        every.ServerEncoding.String(),
			"nativeByteOrder":       every.NativeByteOrder.String(),
			"maxIdentifierBytes":    int32(every.MaxIdentifierBytes),
			"trigonometry":          every.Trigonometry.String(),
			"mathLibrary":           every.MathLibrary.String(),
			"identifierInput":       fmt.Sprint(every.IdentifierInput().BinaryPrefix, every.IdentifierInput().BareHexPrefix, every.IdentifierInput().LongBits),
			"arrayNulls":            bool(every.ArrayNulls),
			"quoteAllIdentifiers":   bool(every.QuoteAllIdentifiers),
			"byteaOutput":           every.ByteaOutput.String(),
			"timeZoneAbbreviations": every.TimeZoneAbbreviations.String(),
			"timeZone":              string(every.TimeZone),
			"intervalStyle":         every.IntervalStyle.String(),
			"dateStyle":             every.DateStyle().Format.String() + " " + every.DateStyle().Order.String(),
			"xmlOption":             every.XMLOption.String(),
			"xmlBinary":             every.XMLBinary.String(),
			"timeLocale":            every.TimeLocale.String(),
			"moneyLocale":           every.MoneyLocale.String(),
			"numericLocale":         every.NumericLocale.String(),
			"moneyFractionDigits":   int32(every.MoneyFractionDigits),
			"extraFloatDigits":      int32(every.ExtraFloatDigits),
			"xpathRecursionLimit":   int32(every.XPathRecursionLimit),
			"xpathPowerOfTenBits":   fmt.Sprintf("%d %016x %016x", len(words), words[0], words[len(words)-1]),
			"clientEncoding":        every.ClientEncoding.String(),
		},
		"few": map[string]any{
			"serverEncoding":   few.ServerEncoding.String(),
			"arrayNulls":       bool(few.ArrayNulls),
			"timeZone":         string(few.TimeZone),
			"dateStyle":        few.DateStyle().Format.String() + " " + few.DateStyle().Order.String(),
			"extraFloatDigits": int32(few.ExtraFloatDigits),
		},
	}
	if err := json.NewEncoder(os.Stdout).Encode(printed); err != nil {
		panic(err)
	}
}
`
// Each statement is its own package, so that each is refused for itself.
const goRefusals: [string, string][] = [
  ['var _ pgsid.QuoteAllIdentifiers = every.ArrayNulls', 'cannot use every.ArrayNulls'],
  ['var _ pgsid.ClientEncoding = every.ServerEncoding', 'cannot use every.ServerEncoding'],
  ['var _ pgsid.TimeZone = every.TimeZoneAbbreviations', 'cannot use every.TimeZoneAbbreviations'],
  ['func init() { every.TimeZone = "UTC" }', 'cannot assign to every.TimeZone'],
  ['func init() { every.ArrayNulls = false }', 'cannot assign to every.ArrayNulls'],
]

it.skipIf(!goAvailable)(
  "holds a Go application's settings as constants of the module's types",
  async () => {
    const module = join(repository, 'go')
    const moduleFile = `module ${goModule}

go 1.25.0

require github.com/racinette/pgsid/go v${version}

replace github.com/racinette/pgsid/go => ${module}
`
    const consumer = join(root, 'go')
    const write = async (files: readonly { path: string; content: string }[]) => {
      for (const file of files) {
        await mkdir(dirname(file.path), { recursive: true })
        await writeFile(file.path, file.content)
      }
    }
    await mkdir(consumer)
    await writeFile(join(consumer, 'go.mod'), moduleFile)
    await cp(join(module, 'go.sum'), join(consumer, 'go.sum'))
    // A setting Go has no constant for is a function that gives its value.
    for (const [name, settings] of Object.entries(sets))
      await write([
        {
          path: join(consumer, name, 'settings/settings.go'),
          content: `package settings\n\nimport pgsid "github.com/racinette/pgsid/go"\n\n${declaredSettings(
            settings,
          )
            .map(({ field, value }) =>
              goFunctions.includes(field.name)
                ? `func ${field.go}() pgsid.${field.go} { return ${goSettingValue(field, value)} }\n`
                : `const ${field.go} pgsid.${field.go} = ${goSettingValue(field, value)}\n`,
            )
            .join('')}`,
        },
      ])
    await write([goVersionArtifact(join(consumer, 'generated'))])
    await writeFile(join(consumer, 'main.go'), goProgram)
    await output(goBinary, ['vet', './...'], { cwd: consumer, env: goEnvironment })
    const answers = JSON.parse(
      await output(goBinary, ['run', '.'], { cwd: consumer, env: goEnvironment }),
    ) as typeof wanted
    expect(answers).toEqual(wanted)
    expect(runtimeDependency('go', consumer)?.version).toBe(version)

    await mkdir(join(consumer, 'objects'))
    await writeFile(join(consumer, 'objects/main.go'), goObjects)
    await output(goBinary, ['vet', './objects'], { cwd: consumer, env: goEnvironment })
    expect(
      await output(goBinary, ['run', './objects'], { cwd: consumer, env: goEnvironment }),
    ).toBe('Europe/Paris ISO|UTC ISO|Europe/Paris none|none none\n')

    const refusals = [...goRefusals, ...goObjectRefusals]
    for (const [index, [statement]] of refusals.entries()) {
      const directory = join(consumer, `refused${index}`)
      await mkdir(directory)
      await writeFile(
        join(directory, 'refused.go'),
        `package refused

import (
	pgsid "github.com/racinette/pgsid/go"
	every "${goModule}/every/settings"
)

var _ pgsid.TimeZone = every.TimeZone

${statement}
`,
      )
    }
    const refused = await failure(goBinary, ['build', './...'], {
      cwd: consumer,
      env: goEnvironment,
    })
    for (const [, message] of refusals) expect(refused).toContain(message)
    expect(refused.match(/^# example/gmu)).toHaveLength(refusals.length)

    // Code generated by another version does not compile against the module as it is.
    const stale = join(root, 'go-stale')
    await mkdir(stale)
    await writeFile(join(stale, 'go.mod'), moduleFile)
    await cp(join(module, 'go.sum'), join(stale, 'go.sum'))
    await write([goVersionArtifact(join(stale, 'equal'))])
    await output(goBinary, ['build', './...'], { cwd: stale, env: goEnvironment })
    await write([
      {
        path: join(stale, 'stale/db/version.go'),
        content: renderGoVersion(other, 'github.com/racinette/pgsid/go'),
      },
    ])
    expect(
      await failure(goBinary, ['build', './...'], { cwd: stale, env: goEnvironment }),
    ).toContain('undefined: pgsid.IsVersion9_9_9')
  },
  900_000,
)

// What each target's program does with a settings object: any of the settings may be absent, a copy
// with one changed leaves the first as it was, and a setting given in another's place, or under no
// setting's name, must not compile.
const typescriptObjects = `import { settings, type Settings } from "@pgsid/runtime";
import { must } from "@pgsid/runtime/pg";
import * as every from "./every/settings.js";

function clock(given: Settings): string {
  return (given.timeZone?.value ?? "none") + " " + (given.dateStyle?.value.format ?? "none");
}
const full: Settings = { ...every };
console.log(JSON.stringify([
  clock(full),
  clock({ ...full, timeZone: must(settings.timeZone("UTC")) }),
  clock({ timeZone: every.timeZone, dateStyle: undefined, strict: true }),
  clock({}),
]));
`
const typescriptObjectsRefused = `import type { Settings } from "@pgsid/runtime";
import * as every from "./every/settings.js";

declare function clock(given: Settings): void;
const { timeZone, dateStyle } = every;
// @ts-expect-error TS2322
clock({ timeZone: dateStyle });
// @ts-expect-error TS2322
clock({ timeZone: "UTC" });
// @ts-expect-error TS2353
clock({ zone: timeZone });
// @ts-expect-error TS2559
clock(timeZone);
`
const goObjects = `package main

import (
	"fmt"

	pgsid "github.com/racinette/pgsid/go"
	every "${goModule}/every/settings"
)

func clock(settings pgsid.Settings) string {
	zone, format := "none", "none"
	if settings.TimeZone.Valid {
		zone = string(settings.TimeZone.V)
	}
	if settings.DateStyle.Valid {
		format = settings.DateStyle.V.Format.String()
	}
	return zone + " " + format
}

func given[T any](value T) pgsid.Null[T] { return pgsid.Null[T]{V: value, Valid: true} }

func main() {
	full := pgsid.Settings{
${settingFields
  .map(
    (field) =>
      `\t\t${field.go}: given[pgsid.${field.go}](every.${field.go}${goFunctions.includes(field.name) ? '()' : ''}),`,
  )
  .join('\n')}
	}
	utc := full
	utc.TimeZone = given[pgsid.TimeZone]("UTC")
	zone := pgsid.Settings{TimeZone: full.TimeZone, Strict: true}
	fmt.Printf("%s|%s|%s|%s\\n", clock(full), clock(utc), clock(zone), clock(pgsid.Settings{}))
}
`
const goObjectRefusals: [string, string][] = [
  [
    'var _ = pgsid.Settings{TimeZone: pgsid.Null[pgsid.DateStyle]{V: every.DateStyle(), Valid: true}}',
    'as pgsid.Null[pgsid.TimeZone] value in struct literal',
  ],
  ['var _ = pgsid.Settings{Zone: every.TimeZone}', 'unknown field Zone in struct literal'],
  ['var _ pgsid.Settings = every.DateStyle()', 'as pgsid.Settings value in variable declaration'],
]
const snake = (name: string): string =>
  name.replace(/[A-Z]/gu, (letter) => `_${letter.toLowerCase()}`)
const rustObjects = `fn clock(settings: &pgsid::Settings) -> String {
    format!(
        "{} {}",
        settings.time_zone.as_ref().map_or("none".to_owned(), |zone| zone.to_string()),
        settings.date_style.as_ref().map_or("none".to_owned(), |style| style.format.to_string()),
    )
}

fn main() {
    use every::settings as e;
    let full = pgsid::Settings {
${settingFields.map(({ name }) => `        ${snake(name)}: Some(e::${snake(name).toUpperCase()}),`).join('\n')}
        strict: false,
    };
    let utc = pgsid::Settings { time_zone: Some(pgsid::TimeZone::new("UTC").unwrap()), ..full.clone() };
    let zone = pgsid::Settings { time_zone: Some(e::TIME_ZONE), ..Default::default() };
    println!("{}|{}|{}|{}", clock(&full), clock(&utc), clock(&zone), clock(&pgsid::Settings::default()));
}
`
const rustObjectRefusals: [string, string][] = [
  [
    'fn main() { let _ = pgsid::Settings { time_zone: Some(every::settings::DATE_STYLE), ..Default::default() }; }',
    'expected `TimeZone`, found `DateStyle`',
  ],
  [
    'fn main() { let _ = pgsid::Settings { zone: Some(every::settings::TIME_ZONE), ..Default::default() }; }',
    'struct `pgsid::Settings` has no field named `zone`',
  ],
]

const rustProgram = (modules: string): string => `${modules}

// A function that depends on settings takes each as an argument of its own type.
fn clock(zone: &pgsid::TimeZone, style: pgsid::DateStyle) -> String {
    format!("{} {}", zone, style.format)
}

fn main() {
    use every::settings as e;
    use few::settings as f;
    assert_eq!(clock(&e::TIME_ZONE, e::DATE_STYLE), "Europe/Paris ISO");
    assert_eq!(clock(&f::TIME_ZONE, e::DATE_STYLE), "UTC ISO");
    let (ranges, words) = (e::REGEX_CHARACTER_PROFILE.ranges().to_vec(), e::XPATH_POWER_OF_TEN_BITS.words().to_vec());
    let printed = serde_json::json!({
        "every": {
            "defaultCollation": e::DEFAULT_COLLATION.as_str(),
            "defaultCtype": e::DEFAULT_CTYPE.as_str(),
            "serverVersion": e::SERVER_VERSION.get(),
            "regexCharacterProfile": format!("{} {} {}", ranges.len(), e::REGEX_CHARACTER_PROFILE.cases().len(), ranges[ranges.len() - 2]),
            "serverEncoding": e::SERVER_ENCODING.as_str(),
            "nativeByteOrder": e::NATIVE_BYTE_ORDER.as_str(),
            "maxIdentifierBytes": e::MAX_IDENTIFIER_BYTES.get(),
            "trigonometry": e::TRIGONOMETRY.as_str(),
            "mathLibrary": e::MATH_LIBRARY.as_str(),
            "identifierInput": format!("{} {} {}", e::IDENTIFIER_INPUT.binary_prefix, e::IDENTIFIER_INPUT.bare_hex_prefix, e::IDENTIFIER_INPUT.long_bits.get()),
            "arrayNulls": e::ARRAY_NULLS.get(),
            "quoteAllIdentifiers": e::QUOTE_ALL_IDENTIFIERS.get(),
            "byteaOutput": e::BYTEA_OUTPUT.as_str(),
            "timeZoneAbbreviations": e::TIME_ZONE_ABBREVIATIONS.as_str(),
            "timeZone": e::TIME_ZONE.as_str(),
            "intervalStyle": e::INTERVAL_STYLE.as_str(),
            "dateStyle": format!("{} {}", e::DATE_STYLE.format, e::DATE_STYLE.order),
            "xmlOption": e::XML_OPTION.as_str(),
            "xmlBinary": e::XML_BINARY.as_str(),
            "timeLocale": e::TIME_LOCALE.as_str(),
            "moneyLocale": e::MONEY_LOCALE.as_str(),
            "numericLocale": e::NUMERIC_LOCALE.as_str(),
            "moneyFractionDigits": e::MONEY_FRACTION_DIGITS.get(),
            "extraFloatDigits": e::EXTRA_FLOAT_DIGITS.get(),
            "xpathRecursionLimit": e::XPATH_RECURSION_LIMIT.get(),
            "xpathPowerOfTenBits": format!("{} {:016x} {:016x}", words.len(), words[0], words[words.len() - 1]),
            "clientEncoding": e::CLIENT_ENCODING.as_str(),
        },
        "few": {
            "serverEncoding": f::SERVER_ENCODING.as_str(),
            "arrayNulls": f::ARRAY_NULLS.get(),
            "timeZone": f::TIME_ZONE.as_str(),
            "dateStyle": format!("{} {}", f::DATE_STYLE.format, f::DATE_STYLE.order),
            "extraFloatDigits": f::EXTRA_FLOAT_DIGITS.get(),
        },
    });
    println!("{printed}");
}
`
// Each is a program of its own: the compiler checks a type before it evaluates a constant.
const rustRefusals: [string, string][] = [
  [
    'const _: pgsid::QuoteAllIdentifiers = every::settings::ARRAY_NULLS;',
    'expected `QuoteAllIdentifiers`, found `ArrayNulls`',
  ],
  [
    'const _: pgsid::ClientEncoding = every::settings::SERVER_ENCODING;',
    'expected `ClientEncoding`, found `ServerEncoding`',
  ],
  [
    'const _: pgsid::ExtraFloatDigits = pgsid::ExtraFloatDigits::declared(4);',
    'pgsid: ExtraFloatDigits must be an integer from -15 to 3',
  ],
  [
    'const _: pgsid::TimeZone = pgsid::TimeZone::declared("");',
    'pgsid: TimeZone must be a name of 1 to 255 UTF-16 code units without a NUL',
  ],
]

it.skipIf(!cargoAvailable)(
  "holds a Rust application's settings as constants of the crate's types",
  async () => {
    const real = join(repository, 'crates/pgsid')
    // The version asserted as a generated schema module asserts it, and settings beside it.
    const module = (name: string, generated: string, settings: DeclaredSettings) =>
      `#[allow(dead_code)]\nmod ${name} {\n${printRustItems([
        rustVersionAssertion(generated, ['', 'pgsid']),
      ])}\npub mod settings {\n${declaredSettings(settings)
        .map(
          ({ field, value }) =>
            `pub const ${field.rust.toUpperCase()}: ::pgsid::${field.type} = ${rustSettingValue(field, value)};\n`,
        )
        .join('')}}\n}`
    const project = async (name: string, program: string) => {
      const directory = join(root, name)
      await mkdir(join(directory, 'src'), { recursive: true })
      await writeFile(
        join(directory, 'Cargo.toml'),
        `[package]
name = "pgsid-runtime-settings"
version = "0.0.0"
edition = "2021"

[dependencies]
pgsid = { path = ${JSON.stringify(real)} }
serde_json = "1"
`,
      )
      // The crate's lockfile names every dependency, so the build stays offline.
      await cp(join(real, 'Cargo.lock'), join(directory, 'Cargo.lock'))
      await writeFile(join(directory, 'src/main.rs'), program)
      return directory
    }
    const modules = Object.entries(sets)
      .map(([name, settings]) => module(name, version, settings))
      .join('\n\n')
    const consumer = await project('rust', rustProgram(modules))
    const answers = JSON.parse(
      await output(cargo, ['run', '--offline', '--quiet'], {
        cwd: consumer,
        env: cargoEnvironment,
      }),
    ) as typeof wanted
    expect(answers).toEqual(wanted)
    expect(runtimeDependency('rust', consumer)?.version).toBe(version)

    const refusing = await project('rust-refused', `${modules}\n\nfn main() {}\n`)
    await output(cargo, ['check', '--offline', '--quiet'], { cwd: refusing, env: cargoEnvironment })
    for (const [statement, message] of rustRefusals) {
      await writeFile(join(refusing, 'src/main.rs'), `${modules}\n\n${statement}\n\nfn main() {}\n`)
      expect(
        await failure(cargo, ['check', '--offline', '--quiet'], {
          cwd: refusing,
          env: cargoEnvironment,
        }),
        statement,
      ).toContain(message)
    }

    const objects = await project('rust-objects', `${modules}\n\n${rustObjects}`)
    expect(
      await output(cargo, ['run', '--offline', '--quiet'], { cwd: objects, env: cargoEnvironment }),
    ).toBe('Europe/Paris ISO|UTC ISO|Europe/Paris none|none none\n')
    for (const [program, message] of rustObjectRefusals) {
      await writeFile(join(refusing, 'src/main.rs'), `${modules}\n\n${program}\n`)
      expect(
        await failure(cargo, ['check', '--offline', '--quiet'], {
          cwd: refusing,
          env: cargoEnvironment,
        }),
        program,
      ).toContain(message)
    }

    // Code generated by another version does not compile against the crate as it is.
    const program = (generated: string) => `${module('generated', generated, {})}\n\nfn main() {}\n`
    const stale = await project('rust-stale', program(version))
    await output(cargo, ['check', '--offline', '--quiet'], { cwd: stale, env: cargoEnvironment })
    await writeFile(join(stale, 'src/main.rs'), program(other))
    const unequal = await failure(cargo, ['check', '--offline', '--quiet'], {
      cwd: stale,
      env: cargoEnvironment,
    })
    expect(unequal).toContain(`this code was generated by pgsid ${other}`)
  },
  900_000,
)

// A program that makes settings takes neither the evaluator nor the value types into its bundle,
// from the package's root or the settings' own module, and loads neither unbundled from the latter.
it('makes settings without the evaluator or the value types', async () => {
  const real = join(repository, 'packages/runtime')
  await output(process.execPath, [tsc, '-p', '.'], { cwd: real })
  const consumer = join(root, 'bundled')
  await mkdir(join(consumer, 'node_modules/@pgsid'), { recursive: true })
  await symlink(real, join(consumer, 'node_modules/@pgsid/runtime'))
  await writeFile(join(consumer, 'package.json'), '{ "type": "module" }\n')
  for (const [name, imports] of [
    ['root', 'import { settings } from "@pgsid/runtime"'],
    ['own', 'import * as settings from "@pgsid/runtime/settings"'],
  ] as const) {
    const entry = join(consumer, `${name}.js`)
    await writeFile(
      entry,
      `${imports}\nimport { must } from "@pgsid/runtime/pg"\nconsole.log(must(settings.timeZone("UTC")).value)\n`,
    )
    // In a process of its own: the bundler's messages are not read right in a test's.
    await output(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { build } from ${JSON.stringify(pathToFileURL(join(repository, 'node_modules/tsup/dist/index.js')).href)}
await build({ entry: { ${name}: ${JSON.stringify(entry)} }, outDir: 'out', format: ['esm'], target: 'es2022', bundle: true, noExternal: [/^@pgsid/], minify: true, treeshake: true, config: false, silent: true })`,
      ],
      { cwd: consumer },
    )
    const bundle = await readFile(join(consumer, 'out', `${name}.js`), 'utf8')
    expect(await output(process.execPath, [`out/${name}.js`], { cwd: consumer })).toBe('UTC\n')
    // The evaluator alone is megabytes, and one value type's module is more than this.
    expect(bundle.length, name).toBeLessThan(16_384)
    expect(bundle, name).not.toMatch(/invalid input syntax/u)
  }
  const loaded = await output(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { register } from 'node:module'
import { MessageChannel, receiveMessageOnPort } from 'node:worker_threads'
const { port1, port2 } = new MessageChannel()
register('data:text/javascript,' + encodeURIComponent('let port; export function initialize(data) { port = data.port }; export async function load(url, context, next) { port.postMessage(url); return next(url, context) }'), { data: { port: port2 }, transferList: [port2] })
await import('@pgsid/runtime/settings')
for (let message; (message = receiveMessageOnPort(port1)); ) console.log(message.message.replace(/^.*\\/dist\\//, ''))
process.exit()`,
    ],
    { cwd: consumer },
  )
  expect(loaded.trim().split('\n')).toEqual(['settings.js', 'character-libraries.js'])
}, 300_000)

// The characters of each class under C, as PostgreSQL's regular expressions tell them, and their
// cases. Every character from U+0080 on is told alike, so a part of them is asked.
it("gives C the character profile PostgreSQL's regular expressions read", async () => {
  const classes =
    'digit alpha upper space alnum ascii blank cntrl graph lower print punct xdigit word'.split(' ')
  const tests = classes.map(
    (name, bit) =>
      `CASE WHEN chr(n) COLLATE "C" ~ '${name === 'word' ? '\\w' : `[[:${name}:]]`}' THEN ${1 << bit} ELSE 0 END`,
  )
  const pg = new PGlite()
  try {
    const { rows } = await pg.query<{ n: number; mask: number; lower: number; upper: number }>(
      `SELECT n, ${tests.join(' + ')} AS mask,
              ascii(lower(chr(n) COLLATE "C")) AS lower, ascii(upper(chr(n) COLLATE "C")) AS upper
         FROM (SELECT generate_series(1, 12287) UNION ALL SELECT generate_series(65536, 1114111, 997)) AS asked (n)`,
    )
    expect(rows.length).toBeGreaterThan(13_000)
    const { ranges, cases } = collationC.regexCharacterProfile!.value as {
      ranges: readonly number[]
      cases: readonly number[]
    }
    const mask = (point: number): number => {
      let index = 0
      while (ranges[index + 1]! < point) index += 3
      return ranges[index + 2]!
    }
    expect(rows.filter((row) => row.mask !== mask(row.n))).toEqual([])
    const changed = rows.filter((row) => row.lower !== row.n || row.upper !== row.n)
    expect(cases).toEqual(changed.flatMap((row) => [row.n, row.lower, row.upper]))
  } finally {
    await pg.close()
  }
}, 120_000)
