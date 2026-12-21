import { execFile, spawnSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import ts from 'typescript'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { collation } from '../../packages/runtime/src/pg/collation.js'
import { staleRuntimePackages, writeRuntimePackages } from '../../scripts/build-runtime-packages.js'
import { goSettingsArtifacts, renderGoVersion } from '../../src/codegen/go/settings.js'
import { printRustItems } from '../../src/codegen/rust/ast.js'
import { rustSettingsItems, rustVersionAssertion } from '../../src/codegen/rust/settings.js'
import { runtimeDependency } from '../../src/codegen/runtime-version.js'
import { generatorVersion } from '../../src/codegen/shared/generator-version.js'
import { settingFields, type DeclaredSettings } from '../../src/codegen/shared/settings.js'
import { renderTypescriptSettings } from '../../src/codegen/typescript/settings.js'
import { codegenSchema } from '../../src/config/schema.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'

// A project's generated settings against each runtime package, in a program outside the
// repository. Three projects are generated into one program: one that declares every setting, one
// that declares a few with other values, and one that declares none. The program reads each
// project's constants through the package's types, and what it prints is compared with what the
// projects declare. Programs that name a setting a project does not declare, or give one setting
// where a function takes another, must not compile.
const repository = fileURLToPath(new URL('../../', import.meta.url))
const run = promisify(execFile)
const version = generatorVersion()
const other = '9.9.9'

// The binary64 word of each decimal power from the least positive to the greatest finite.
const powers = Array.from({ length: 632 }, (_, index) => {
  const word = new BigUint64Array(new Float64Array([Number(`1e${index - 323}`)]).buffer)[0]!
  return word.toString(16).padStart(16, '0').toUpperCase()
})

const declare = (checks: unknown): DeclaredSettings => codegenSchema.parse({ checks }).checks ?? {}
const projects = {
  every: declare({
    defaultCollation: 'C',
    defaultCtype: 'C.UTF-8',
    regexCharacterProfile: { ranges: [0, 64, 0, 65, 90, 3, 91, 0x10ffff, 0], cases: [65, 97, 65] },
    serverEncoding: 'UTF8',
    nativeByteOrder: 'little',
    maxIdentifierBytes: 63,
    trigonometry: 'fdlibm',
    mathLibrary: 'musl',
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
  }),
  few: declare({
    serverEncoding: 'LATIN1',
    arrayNulls: false,
    timeZone: 'UTC',
    dateStyle: { format: 'German', order: 'DMY' },
    extraFloatDigits: 1,
  }),
  none: declare({}),
} satisfies Record<string, DeclaredSettings>

// What a program prints of a project: each setting it declares, by the setting's name. The parts
// of a date style are joined, and a profile and the words are told by their lengths and ends.
type Printed = Record<string, string | number | boolean>
const printed = (settings: DeclaredSettings): Printed =>
  Object.fromEntries(
    Object.entries(settings).map(([name, value]): [string, string | number | boolean] => {
      if (name === 'dateStyle') {
        const parts = value as { format: string; order: string }
        return [name, `${parts.format} ${parts.order}`]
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
const wanted = { every: printed(projects.every), few: printed(projects.few) }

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
  // The projects cover every setting, and the two that declare any differ in each they share.
  expect(Object.keys(projects.every)).toEqual(settingFields.map((field) => field.name))
  for (const name of Object.keys(wanted.few))
    expect(wanted.few[name]).not.toEqual(wanted.every[name])
}, 300_000)

afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

const typescriptProgram = `import { settings } from "@pgsid/runtime";
import * as every from "./every/settings.js";
import * as few from "./few/settings.js";
import * as none from "./none/settings.js";

// A function that depends on settings takes each as an argument of its own type.
function clock(zone: settings.TimeZone, style: settings.DateStyle): string {
  return zone.value + " " + style.value.format;
}
function shown(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString(16).padStart(16, "0");
  return value;
}
function print(project: Record<string, { readonly name: string; readonly value: unknown }>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(project).map(([name, setting]) => {
    if (setting.name !== name) throw new Error(name + " holds " + setting.name);
    const value = setting.value;
    if (name === "dateStyle") { const parts = value as settings.DateStyle["value"]; return [name, parts.format + " " + parts.order]; }
    if (name === "regexCharacterProfile") { const parts = value as settings.RegexCharacterProfile["value"]; return [name, parts.ranges.length + " " + parts.cases.length + " " + parts.ranges.at(-2)]; }
    if (name === "xpathPowerOfTenBits") { const words = value as readonly bigint[]; return [name, words.length + " " + shown(words[0]) + " " + shown(words.at(-1))]; }
    return [name, value];
  }));
}
if (clock(every.timeZone, every.dateStyle) !== "Europe/Paris ISO" || clock(few.timeZone, every.dateStyle) !== "UTC ISO")
  throw new Error("the projects' settings are not each project's own");
console.log(JSON.stringify({ every: print(every), few: print(few), none: Object.keys(none) }));
`
// Each line names a setting its project does not declare, or gives a setting where another is
// taken; a line that compiled would leave its expectation unused, which is an error.
const typescriptRefused = `import { settings } from "@pgsid/runtime";
import * as every from "./every/settings.js";
import * as few from "./few/settings.js";
import * as none from "./none/settings.js";

declare function clock(zone: settings.TimeZone, nulls: settings.ArrayNulls): void;
clock(every.timeZone, every.arrayNulls);
// @ts-expect-error TS2339
none.timeZone;
// @ts-expect-error TS2339
few.intervalStyle;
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

it("holds each TypeScript project's declared settings as constants of the package's types", async () => {
  const real = join(repository, 'packages/runtime')
  await output(process.execPath, [tsc, '-p', '.'], { cwd: real })
  const consumer = join(root, 'typescript')
  await mkdir(join(consumer, 'node_modules/@pgsid'), { recursive: true })
  await symlink(real, join(consumer, 'node_modules/@pgsid/runtime'))
  await writeFile(join(consumer, 'package.json'), '{ "type": "module" }\n')
  const generate = async (directory: string, generated: string, settings: DeclaredSettings) => {
    const content = renderTypescriptSettings({
      version: generated,
      settings,
      runtime: '@pgsid/runtime',
    })
    await mkdir(join(consumer, directory), { recursive: true })
    await writeFile(join(consumer, directory, 'settings.ts'), content)
    return content
  }
  for (const [name, settings] of Object.entries(projects)) await generate(name, version, settings)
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
  expect(JSON.parse(await output(process.execPath, ['out/main.js'], { cwd: consumer }))).toEqual({
    every: { ...wanted.every, xpathPowerOfTenBits: wanted.every['xpathPowerOfTenBits'] },
    few: wanted.few,
    none: [],
  })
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
    'error TS2339',
    'error TS2339',
    'error TS2345',
    'error TS2345',
    'error TS2345',
    'error TS2345',
    'error TS2322',
  ])
  expect(refused).toContain("Property 'timeZone' does not exist on type")
  expect(refused).toContain("Property 'intervalStyle' does not exist on type")

  // Contexts of those settings, accepted and refused.
  await writeFile(join(consumer, 'contexts.ts'), typescriptContexts)
  await writeFile(
    join(consumer, 'tsconfig.contexts.json'),
    JSON.stringify({
      compilerOptions: { ...options, outDir: 'out', rootDir: '.' },
      files: ['contexts.ts'],
    }),
  )
  await output(process.execPath, [tsc, '-p', 'tsconfig.contexts.json'], { cwd: consumer })
  expect(
    JSON.parse(await output(process.execPath, ['out/contexts.js'], { cwd: consumer })),
  ).toEqual(['Europe/Paris ISO', 'UTC ISO', 'Europe/Paris ISO', 'Europe/Paris', 'Europe/Paris', 0])
  await writeFile(join(consumer, 'refused.ts'), typescriptContextsRefused)
  await output(process.execPath, [tsc, '-p', 'tsconfig.refused.json'], { cwd: consumer })
  await writeFile(
    join(consumer, 'refused.ts'),
    typescriptContextsRefused.replaceAll(/^\/\/ @ts-expect-error.*\n/gmu, ''),
  )
  const lacking = await failure(process.execPath, [tsc, '-p', 'tsconfig.refused.json'], {
    cwd: consumer,
  })
  expect(lacking.match(/error TS\d+/gu)).toEqual(
    [...typescriptContextsRefused.matchAll(/@ts-expect-error (TS\d+)/gu)].map(
      (match) => `error ${match[1]}`,
    ),
  )
  expect(lacking).toContain("Property 'timeZone' is missing in type")

  // A module generated by another version neither compiles nor, unchecked, loads.
  const stale = await generate('stale', other, {})
  await writeFile(join(consumer, 'stale.ts'), 'import "./stale/settings.js";\n')
  await writeFile(
    join(consumer, 'tsconfig.stale.json'),
    JSON.stringify({ compilerOptions: { ...options, noEmit: true }, files: ['stale.ts'] }),
  )
  const unequal = await failure(process.execPath, [tsc, '-p', 'tsconfig.stale.json'], {
    cwd: consumer,
  })
  expect(unequal).toContain('stale/settings.ts')
  expect(unequal).toContain(`Type '"${version}"' is not assignable to type '"${other}"'`)
  await writeFile(
    join(consumer, 'stale/settings.js'),
    ts.transpileModule(stale, {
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

const goModule = 'example.com/pgsid-runtime-settings'
const goProgram = `package main

import (
	"encoding/json"
	"fmt"
	"os"

	pgsid "github.com/racinette/pgsid/go"
	every "${goModule}/every/settings"
	few "${goModule}/few/settings"
	_ "${goModule}/none/settings"
)

// A function that depends on settings takes each as an argument of its own type.
func clock(zone pgsid.TimeZone, style pgsid.DateStyle) string {
	return string(zone) + " " + style.Format.String()
}

func main() {
	if clock(every.TimeZone, every.DateStyle()) != "Europe/Paris ISO" || clock(few.TimeZone, every.DateStyle()) != "UTC ISO" {
		panic("the projects' settings are not each project's own")
	}
	profile, words := every.RegexCharacterProfile(), every.XPathPowerOfTenBits().Words()
	ranges := profile.Ranges()
	valid := every.DefaultCollation.Valid() && every.ServerEncoding.Valid() && every.TimeZone.Valid() && every.ExtraFloatDigits.Valid() && every.DateStyle().Valid() && profile.Valid() && every.XPathPowerOfTenBits().Valid()
	if !valid {
		panic("a declared setting is not a value of its type")
	}
	// A copy is given out, so the profile a project holds cannot be changed through it.
	ranges[0] = 7
	if every.RegexCharacterProfile().Ranges()[0] != 0 {
		panic("a project's setting changed")
	}
	printed := map[string]any{
		"every": map[string]any{
			"defaultCollation":      every.DefaultCollation.String(),
			"defaultCtype":          every.DefaultCtype.String(),
			"regexCharacterProfile": fmt.Sprintf("%d %d %d", len(ranges), len(profile.Cases()), ranges[len(ranges)-2]),
			"serverEncoding":        every.ServerEncoding.String(),
			"nativeByteOrder":       every.NativeByteOrder.String(),
			"maxIdentifierBytes":    int32(every.MaxIdentifierBytes),
			"trigonometry":          every.Trigonometry.String(),
			"mathLibrary":           every.MathLibrary.String(),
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
// Each statement is its own package, since the compiler stops at a package's undefined names.
const goRefusals: [string, string][] = [
  ['var _ = none.TimeZone', 'undefined: none.TimeZone'],
  ['var _ = few.IntervalStyle', 'undefined: few.IntervalStyle'],
  ['var _ pgsid.QuoteAllIdentifiers = every.ArrayNulls', 'cannot use every.ArrayNulls'],
  ['var _ pgsid.ClientEncoding = every.ServerEncoding', 'cannot use every.ServerEncoding'],
  ['var _ pgsid.TimeZone = every.TimeZoneAbbreviations', 'cannot use every.TimeZoneAbbreviations'],
  ['func init() { every.TimeZone = "UTC" }', 'cannot assign to every.TimeZone'],
  ['func init() { every.ArrayNulls = false }', 'cannot assign to every.ArrayNulls'],
]

it.skipIf(!goAvailable)(
  "holds each Go project's declared settings as constants of the module's types",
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
    for (const [name, settings] of Object.entries(projects))
      await write(goSettingsArtifacts(join(consumer, name), settings))
    expect((await readdir(join(consumer, 'none/settings'))).sort()).toEqual(['settings.go'])
    await writeFile(join(consumer, 'main.go'), goProgram)
    await output(goBinary, ['vet', './...'], { cwd: consumer, env: goEnvironment })
    const answers = JSON.parse(
      await output(goBinary, ['run', '.'], { cwd: consumer, env: goEnvironment }),
    ) as typeof wanted
    expect(answers).toEqual({
      ...wanted,
      every: {
        ...wanted.every,
        xpathPowerOfTenBits: String(wanted.every['xpathPowerOfTenBits']).toLowerCase(),
      },
    })
    expect(runtimeDependency('go', consumer)?.version).toBe(version)

    await mkdir(join(consumer, 'contexts'))
    await writeFile(join(consumer, 'contexts/main.go'), goContexts)
    await output(goBinary, ['vet', './contexts'], { cwd: consumer, env: goEnvironment })
    const names = settingFields.map((field) => field.go)
    const [clocks, lacking] = (
      await output(goBinary, ['run', './contexts'], { cwd: consumer, env: goEnvironment })
    ).split('\n')
    expect(clocks).toBe('Europe/Paris ISO|UTC ISO|UTC ISO|Europe/Paris')
    expect(lacking!.replace('pgsid: the context lacks ', '').split(', ').sort()).toEqual(
      names.filter((name) => name !== 'TimeZone').sort(),
    )

    const refusals = [...goRefusals, ...goContextRefusals]
    for (const [index, [statement]] of refusals.entries()) {
      const directory = join(consumer, `refused${index}`)
      await mkdir(directory)
      await writeFile(
        join(directory, 'refused.go'),
        `package refused

import (
	pgsid "github.com/racinette/pgsid/go"
	every "${goModule}/every/settings"
	few "${goModule}/few/settings"
	none "${goModule}/none/settings"
)

var _ pgsid.TimeZone = every.TimeZone
var _ = few.TimeZone
var _ none.Unused

${statement}
`,
      )
    }
    const refused = await failure(goBinary, ['build', './...'], {
      cwd: consumer,
      env: goEnvironment,
    })
    for (const [, message] of refusals) expect(refused).toContain(message)
    // Every package of refusals fails for its statement and for the one name that keeps the
    // project without settings imported.
    expect(refused.match(/undefined: none\.Unused/gu)).toHaveLength(refusals.length)

    // Code generated by another version does not compile against the module as it is.
    const stale = join(root, 'go-stale')
    await mkdir(stale)
    await writeFile(join(stale, 'go.mod'), moduleFile)
    await cp(join(module, 'go.sum'), join(stale, 'go.sum'))
    await write(goSettingsArtifacts(join(stale, 'equal'), {}))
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

// What each target's program does with contexts: a function that reads two settings takes the
// full context, one with those two, one with others beside them and, where it reads one setting,
// that setting alone. A context that lacks a setting read must not compile.
const typescriptContexts = `import { context, settings, type PgContext, type Settings } from "@pgsid/runtime";
import * as every from "./every/settings.js";

function clock(given: Pick<PgContext, "timeZone" | "dateStyle">): string {
  return given.timeZone.value + " " + given.dateStyle.value.format;
}
function zone(given: Pick<PgContext, "timeZone">): string {
  return given.timeZone.value;
}
const { timeZone, dateStyle, arrayNulls } = every;
const full: PgContext = context({ ...every });
const utc = context({ dateStyle, timeZone: settings.timeZone.must("UTC") });
const assumed: Settings = { timeZone, strict: true };
const none: Settings = {};
console.log(JSON.stringify([
  clock(full),
  clock(utc),
  clock(context({ arrayNulls, dateStyle, timeZone })),
  zone(context({ timeZone })),
  assumed.timeZone?.value,
  Object.keys(none).length,
]));
`
const typescriptContextsRefused = `import { context, settings, type PgContext, type Settings } from "@pgsid/runtime";
import * as every from "./every/settings.js";

declare function clock(given: Pick<PgContext, "timeZone" | "dateStyle">): void;
declare const assumed: Settings;
const { timeZone, dateStyle, arrayNulls } = every;
// @ts-expect-error TS2345
clock(context({ dateStyle }));
// @ts-expect-error TS2345
clock(context({ dateStyle, arrayNulls }));
// @ts-expect-error TS2345
clock(assumed);
// @ts-expect-error TS2740
const full: PgContext = context({ timeZone, dateStyle });
// @ts-expect-error TS2322
context({ timeZone: undefined });
// @ts-expect-error TS2322
context({ timeZone: assumed.timeZone });
// @ts-expect-error TS2322
context({ timeZone: "UTC" });
// @ts-expect-error TS2322
context({ zone: timeZone });
`
const goContexts = `package main

import (
	"fmt"

	pgsid "github.com/racinette/pgsid/go"
	every "${goModule}/every/settings"
)

func clock(context interface {
	pgsid.HasTimeZone
	pgsid.HasDateStyle
}) string {
	return string(context.TimeZoneSetting()) + " " + context.DateStyleSetting().Format.String()
}

func zone(context pgsid.HasTimeZone) string { return string(context.TimeZoneSetting()) }

func given[T any](value T) pgsid.Null[T] { return pgsid.Null[T]{V: value, Valid: true} }

type partial struct {
	pgsid.DateStyle
	pgsid.TimeZone
}

type wider struct {
	partial
	pgsid.ArrayNulls
}

func main() {
	full, err := pgsid.NewPgContext(pgsid.Settings{
${settingFields
  .map(
    (field) =>
      `\t\t${field.go}: given[pgsid.${field.go}](every.${field.go}${['dateStyle', 'regexCharacterProfile', 'xpathPowerOfTenBits'].includes(field.name) ? '()' : ''}),`,
  )
  .join('\n')}
	})
	if err != nil {
		panic(err)
	}
	two := partial{every.DateStyle(), "UTC"}
	fmt.Printf("%s|%s|%s|%s\\n", clock(full), clock(two), clock(wider{two, true}), zone(every.TimeZone))
	_, err = pgsid.NewPgContext(pgsid.Settings{TimeZone: given[pgsid.TimeZone]("UTC")})
	fmt.Println(err)
}
`
const goContextRefusals: [string, string][] = [
  ['var _ pgsid.HasTimeZone = every.DateStyle()', 'missing method TimeZoneSetting'],
  [
    'var _ pgsid.HasTimeZone = struct{ pgsid.DateStyle; pgsid.ArrayNulls }{}',
    'missing method TimeZoneSetting',
  ],
  ['var _ pgsid.HasTimeZone = pgsid.Settings{}', 'missing method TimeZoneSetting'],
  ['var _ = pgsid.PgContext{TimeZone: "UTC"}', 'in struct literal of type pgsid.PgContext'],
]
// Outside the crate, with the macro named by its path and imported.
const rustContexts = `use pgsid::context;

fn clock(context: &(impl pgsid::HasTimeZone + pgsid::HasDateStyle)) -> String {
    format!("{} {}", context.time_zone(), context.date_style().format)
}

fn zone(context: impl pgsid::HasTimeZone) -> String {
    context.time_zone().to_string()
}

fn main() {
    use every::settings as e;
    let full = pgsid::PgContext {
${settingFields
  .map((field) => {
    const key = field.name.replace(/[A-Z]/gu, (letter) => `_${letter.toLowerCase()}`)
    return `        ${key}: e::${key.toUpperCase()},`
  })
  .join('\n')}
    };
    let utc = pgsid::TimeZone::new("UTC").unwrap();
    let two = context! { date_style: e::DATE_STYLE, time_zone: utc };
    let wider = pgsid::context! { array_nulls: e::ARRAY_NULLS, time_zone: e::TIME_ZONE, date_style: e::DATE_STYLE };
    let every_key = context! {
${settingFields
  .map((field) => {
    const key = field.name.replace(/[A-Z]/gu, (letter) => `_${letter.toLowerCase()}`)
    return `        ${key}: full.${key}.clone(),`
  })
  .reverse()
  .join('\n')}
    };
    println!("{}|{}|{}|{}|{}", clock(&full), clock(&two), clock(&wider), clock(&every_key), zone(e::TIME_ZONE));
}
`
const rustContextRefusals: [string, string][] = [
  [
    'fn main() { zone(pgsid::context! { date_style: every::settings::DATE_STYLE }); }',
    'this context lacks the `time_zone` setting',
  ],
  [
    'fn main() { zone(every::settings::DATE_STYLE); }',
    'this context lacks the `time_zone` setting',
  ],
  ['fn main() { zone(pgsid::Settings::default()); }', 'this context lacks the `time_zone` setting'],
  [
    'fn main() { let _ = pgsid::PgContext { time_zone: every::settings::TIME_ZONE }; }',
    'missing fields `array_nulls`, `bytea_output`, `client_encoding` and 21 other fields',
  ],
  [
    'fn main() { let _ = pgsid::context! { time_zone: every::settings::DATE_STYLE }; }',
    'expected `TimeZone`, found `DateStyle`',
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
            "regexCharacterProfile": format!("{} {} {}", ranges.len(), e::REGEX_CHARACTER_PROFILE.cases().len(), ranges[ranges.len() - 2]),
            "serverEncoding": e::SERVER_ENCODING.as_str(),
            "nativeByteOrder": e::NATIVE_BYTE_ORDER.as_str(),
            "maxIdentifierBytes": e::MAX_IDENTIFIER_BYTES.get(),
            "trigonometry": e::TRIGONOMETRY.as_str(),
            "mathLibrary": e::MATH_LIBRARY.as_str(),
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
// Each is a program of its own: the compiler reports an unknown name before it checks a type,
// and a type before it evaluates a constant.
const rustRefusals: [string, string][] = [
  [
    'const _: pgsid::TimeZone = none::settings::TIME_ZONE;',
    'cannot find value `TIME_ZONE` in module `none::settings`',
  ],
  [
    'const _: pgsid::IntervalStyle = few::settings::INTERVAL_STYLE;',
    'cannot find value `INTERVAL_STYLE` in module `few::settings`',
  ],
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
  "holds each Rust project's declared settings as constants of the crate's types",
  async () => {
    const real = join(repository, 'crates/pgsid')
    // A project's modules as its schema module holds them: the version asserted, and the settings
    // in a module of the project's own.
    const module = (name: string, generated: string, settings: DeclaredSettings) =>
      `#[allow(dead_code)]\nmod ${name} {\n${printRustItems([
        rustVersionAssertion(generated, ['', 'pgsid']),
      ])}\npub mod settings {\n${printRustItems(
        rustSettingsItems({ settings, runtime: ['', 'pgsid'] }),
      )}}\n}`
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
    const modules = Object.entries(projects)
      .map(([name, settings]) => module(name, version, settings))
      .join('\n\n')
    const consumer = await project('rust', rustProgram(modules))
    const answers = JSON.parse(
      await output(cargo, ['run', '--offline', '--quiet'], {
        cwd: consumer,
        env: cargoEnvironment,
      }),
    ) as typeof wanted
    expect(answers).toEqual({
      ...wanted,
      every: {
        ...wanted.every,
        xpathPowerOfTenBits: String(wanted.every['xpathPowerOfTenBits']).toLowerCase(),
      },
    })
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

    const contexts = await project('rust-contexts', `${modules}\n\n${rustContexts}`)
    expect(
      await output(cargo, ['run', '--offline', '--quiet'], {
        cwd: contexts,
        env: cargoEnvironment,
      }),
    ).toBe('Europe/Paris ISO|UTC ISO|Europe/Paris ISO|Europe/Paris ISO|Europe/Paris\n')
    for (const [program, message] of rustContextRefusals) {
      await writeFile(
        join(refusing, 'src/main.rs'),
        `${modules}\n\n#[allow(dead_code)]\nfn zone(_: impl pgsid::HasTimeZone) {}\n\n${program}\n`,
      )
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

// A program that makes a context takes neither the evaluator nor the value types into its bundle,
// from the package's root or the contexts' own module, and loads neither unbundled from the latter.
it('makes a context without the evaluator or the value types', async () => {
  const real = join(repository, 'packages/runtime')
  await output(process.execPath, [tsc, '-p', '.'], { cwd: real })
  const consumer = join(root, 'bundled')
  await mkdir(join(consumer, 'node_modules/@pgsid'), { recursive: true })
  await symlink(real, join(consumer, 'node_modules/@pgsid/runtime'))
  await writeFile(join(consumer, 'package.json'), '{ "type": "module" }\n')
  for (const [name, imports] of [
    ['root', 'import { context, settings } from "@pgsid/runtime"'],
    [
      'own',
      'import { context } from "@pgsid/runtime/context"; import * as settings from "@pgsid/runtime/settings"',
    ],
  ] as const) {
    const entry = join(consumer, `${name}.js`)
    await writeFile(
      entry,
      `${imports}\nconsole.log(context({ timeZone: settings.timeZone.must("UTC") }).timeZone.value)\n`,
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
await import('@pgsid/runtime/context')
await import('@pgsid/runtime/settings')
for (let message; (message = receiveMessageOnPort(port1)); ) console.log(message.message.replace(/^.*\\/dist\\//, ''))
process.exit()`,
    ],
    { cwd: consumer },
  )
  expect(loaded.trim().split('\n')).toEqual(['context.js', 'settings.js'])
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
    const { ranges, cases } = collation.c.regexCharacterProfile!.value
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
