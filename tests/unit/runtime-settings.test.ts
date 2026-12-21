import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { afterEach, describe, expect, it } from 'vitest'
import { context } from '../../packages/runtime/src/context.js'
import { collation } from '../../packages/runtime/src/pg/collation.js'
import * as runtimeSettings from '../../packages/runtime/src/settings.js'
import { UnansweredError } from '../../packages/runtime/src/unanswered.js'
import {
  goVersionConstant,
  renderGoSettings,
  renderGoVersion,
} from '../../src/codegen/go/settings.js'
import { printRustItems } from '../../src/codegen/rust/ast.js'
import { rustSettingsItems, rustVersionAssertion } from '../../src/codegen/rust/settings.js'
import {
  assertRuntimeVersions,
  runtimeDependency,
  RuntimeVersionError,
} from '../../src/codegen/runtime-version.js'
import { generatorVersion } from '../../src/codegen/shared/generator-version.js'
import {
  settingFields,
  type DeclaredSettings,
  type SettingMembers,
} from '../../src/codegen/shared/settings.js'
import { renderTypescriptSettings } from '../../src/codegen/typescript/settings.js'
import { codegenSchema } from '../../src/config/schema.js'
import { buildProject } from '../../src/project-runtime.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'

const repository = fileURLToPath(new URL('../../', import.meta.url))
const read = (path: string): string => readFileSync(join(repository, path), 'utf8')
const version = (JSON.parse(read('package.json')) as { version: string }).version

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})
const temporary = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-runtime-settings-'))
  roots.push(root)
  return root
}
// A directory beside the run's own, which holds the TypeScript package for the projects suites
// generate: nothing above this one depends on a runtime package.
const bare = async (): Promise<string> => {
  const root = await mkdtemp(join(sharedTempDirectory, 'pgsid-runtime-bare-'))
  roots.push(root)
  return root
}

describe('the one version number', () => {
  it("is the same in every manifest and in each package's constant", () => {
    const cargoVersion = (path: string): string | undefined =>
      /^version = "([^"]+)"$/mu.exec(read(path))?.[1]
    expect({
      generator: generatorVersion(),
      typescriptPackage: (JSON.parse(read('packages/runtime/package.json')) as { version: string })
        .version,
      typescriptConstant: /'([^']+)' as const/u.exec(read('packages/runtime/src/version.ts'))?.[1],
      checkEvaluator: cargoVersion('crates/check-evaluator/Cargo.toml'),
      regexEngine: cargoVersion('crates/regex-engine/Cargo.toml'),
      rustCrate: cargoVersion('crates/pgsid/Cargo.toml'),
      rustConstant: /^pub const VERSION: &str = "([^"]+)";$/mu.exec(
        read('crates/pgsid/src/version.rs'),
      )?.[1],
      goConstant: /^const Version = "([^"]+)"$/mu.exec(read('go/version.go'))?.[1],
      goName: /^const (IsVersion\w+) = true$/mu.exec(read('go/version.go'))?.[1],
      fixtureProject: /^pgsid = "([^"]+)"$/mu.exec(
        read('tests/fixtures/codegen/project/Cargo.toml'),
      )?.[1],
      fixtureModule: /^\tgithub\.com\/racinette\/pgsid\/go v(\S+)$/mu.exec(
        read('tests/fixtures/codegen/project/go.mod'),
      )?.[1],
    }).toEqual({
      generator: version,
      fixtureProject: version,
      fixtureModule: version,
      typescriptPackage: version,
      typescriptConstant: version,
      checkEvaluator: version,
      regexEngine: version,
      rustCrate: version,
      rustConstant: version,
      goConstant: version,
      goName: goVersionConstant(version),
    })
  })

  it('names a Go constant by any version', () => {
    expect(goVersionConstant('0.4.0')).toBe('IsVersion0_4_0')
    expect(goVersionConstant('1.0.0-rc.1')).toBe('IsVersion1_0_0_rc_1')
  })
})

describe("the settings' types", () => {
  // The settings of the project's declaration, which each package has a type for.
  const shape = codegenSchema.shape.checks.unwrap().innerType().shape
  const declared = Object.keys(shape)
  // The values the configuration accepts for a setting that is one of a few.
  const accepted = (schema: unknown): string[] | undefined => {
    const inner = (schema as { unwrap(): { options?: string[]; value?: unknown } }).unwrap()
    if (inner.options) return inner.options
    return typeof inner.value === 'string' ? [inner.value] : undefined
  }
  const go = read('go/settings.go')
  const rust = read('crates/pgsid/src/settings.rs')
  const typescript = read('packages/runtime/src/settings.ts')

  it('are one for each setting a project declares, in each target', () => {
    expect(settingFields.map((field) => field.name)).toEqual(declared)
    const exported = /^pub use settings::\{([^}]+)\};$/mu.exec(
      read('crates/pgsid/src/values.rs'),
    )![1]!
    for (const field of settingFields) {
      expect(typescript, field.name).toMatch(
        new RegExp(`^export type ${field.type} = Setting<\\s*'${field.name}',`, 'mu'),
      )
      expect(typescript, field.name).toMatch(new RegExp(`^export const ${field.name} = `, 'mu'))
      expect(go, field.name).toMatch(new RegExp(`^type ${field.go} `, 'mu'))
      expect(rust, field.name).toMatch(
        new RegExp(`^(?:pub (?:struct|enum) ${field.type}\\b| {4}${field.type}(?:,|$))`, 'mu'),
      )
      expect(exported.split(', '), field.name).toContain(field.type)
    }
    expect(existsSync(join(repository, 'packages/runtime/src/pg.ts'))).toBe(false)
  })

  it('are what a context has, each once, and what an application may give', () => {
    const context = read('packages/runtime/src/context.ts')
    expect(
      [...context.matchAll(/^ {2}readonly (\w+): settings\.(\w+)$/gmu)]
        .map(([, name, type]) => `${name} ${type}`)
        .sort(),
    ).toEqual(settingFields.map((field) => `${field.name} ${field.type}`).sort())

    const goContext = read('go/context.go')
    const goNames = settingFields.map((field) => field.go).sort()
    const members = (type: string, member: RegExp) =>
      [
        ...new RegExp(`^type ${type} struct \\{\\n([^}]+)^\\}`, 'mu')
          .exec(goContext)![1]!
          .matchAll(member),
      ]
        .map((match) => match[1]!)
        .sort()
    expect(members('everySetting', /^\t(\w+)$/gmu)).toEqual(goNames)
    expect(members('Settings', /^\t(\w+) +Null\[\1\]$/gmu)).toEqual(goNames)
    for (const name of goNames) {
      expect(goContext).toContain(`type Has${name} interface{ ${name}Setting() ${name} }`)
      expect(goContext).toMatch(new RegExp(`\\) ${name}Setting\\(\\) ${name} +\\{`, 'u'))
      expect(
        goContext.match(new RegExp(`refused\\.take\\("${name}", settings\\.${name}\\.`, 'gu')),
      ).toHaveLength(1)
      expect(goContext).toMatch(new RegExp(`^\\t\\t${name}: +settings\\.${name}\\.V,$`, 'mu'))
    }

    const lines = [
      ...read('crates/pgsid/src/context.rs').matchAll(
        /^ {4}(\w+) Has(\w+) (\w+) "this context lacks the `(\w+)` setting";$/gmu,
      ),
    ]
    for (const [, key, trait, type, named] of lines) {
      expect([trait, named]).toEqual([type, key])
      expect(key!.replaceAll('_', '')).toBe(type!.toLowerCase())
    }
    expect(lines.map((match) => match[3]).sort()).toEqual(
      settingFields.map((field) => field.type).sort(),
    )
  })

  it('name every value the configuration accepts for an enumeration, and no other', () => {
    const enumerations: [string, string, string, SettingMembers, string[] | undefined][] = []
    for (const field of settingFields) {
      if (field.shape.kind === 'enum')
        enumerations.push([
          field.name,
          field.go,
          field.type,
          field.shape.members,
          accepted(shape[field.name]),
        ])
      else if (field.shape.kind === 'dateStyle') {
        const parts = (
          shape.dateStyle.unwrap() as unknown as { shape: Record<string, { options: string[] }> }
        ).shape
        enumerations.push(
          [
            'dateStyle.format',
            `${field.go}Format`,
            `${field.type}Format`,
            field.shape.format,
            parts['format']!.options,
          ],
          [
            'dateStyle.order',
            `${field.go}Order`,
            `${field.type}Order`,
            field.shape.order,
            parts['order']!.options,
          ],
        )
      } else expect(accepted(shape[field.name]), field.name).toBeUndefined()
    }
    expect(enumerations).toHaveLength(17)
    for (const [name, goType, rustType, members, values] of enumerations) {
      expect(Object.keys(members), name).toEqual(values)
      // Go: the constants of the type, in the values' order, and the texts they are written by.
      const constants = new RegExp(
        `^const \\(\\n((?:\\t${goType}\\w+(?: ${goType} = iota \\+ 1)?\\n)+)\\)`,
        'mu',
      ).exec(go)
      expect(
        [...constants![1]!.matchAll(/^\t(\w+)/gmu)].map((match) => match[1]),
        name,
      ).toEqual(Object.values(members).map((member) => `${goType}${member.go}`))
      expect(go.replace(/\s+/gu, ' '), name).toContain(
        `Texts() []string { return []string{${values!.map((value) => JSON.stringify(value)).join(', ')}} }`,
      )
      // Rust: the variants of the type, each with its text.
      const variants = new RegExp(`^ {4}${rustType}, "${rustType}", "[^"]+"; (.+)$`, 'mu').exec(
        rust,
      )
      expect(variants?.[1], name).toBe(
        Object.entries(members)
          .map(([value, member]) => `${member.rust} = ${JSON.stringify(value)}`)
          .join(', '),
      )
    }
    // TypeScript: each constructor accepts exactly the configuration's values.
    for (const field of settingFields) {
      if (field.shape.kind !== 'enum') continue
      const make = runtimeSettings[field.name] as runtimeSettings.SettingConstructor<
        string,
        string,
        string
      >
      for (const value of Object.keys(field.shape.members)) {
        const made = make(value)
        expect(made.ok && made.value.value, field.name).toBe(value)
        expect(made.ok && made.value.name, field.name).toBe(field.name)
      }
      const refused = make('none of them')
      expect(!refused.ok && refused.error.setting, field.name).toBe(field.name)
    }
  })

  it('are made by constructors that refuse what the configuration refuses', () => {
    const { settings: made } = { settings: runtimeSettings }
    expect(made.extraFloatDigits(3)).toMatchObject({ ok: true })
    expect(made.extraFloatDigits(4)).toMatchObject({ ok: false })
    expect(made.extraFloatDigits(0.5)).toMatchObject({ ok: false })
    expect(made.moneyFractionDigits(11)).toMatchObject({ ok: false })
    expect(made.xpathRecursionLimit(0)).toMatchObject({ ok: false })
    expect(made.maxIdentifierBytes(2147483648)).toMatchObject({ ok: false })
    expect(made.timeZone('')).toMatchObject({ ok: false })
    expect(made.timeZone('a\0')).toMatchObject({ ok: false })
    expect(made.timeZone('z'.repeat(256))).toMatchObject({ ok: false })
    expect(made.timeZone.must('Europe/Paris').value).toBe('Europe/Paris')
    expect(made.dateStyle({ format: 'ISO', order: 'XYZ' })).toMatchObject({ ok: false })
    expect(made.dateStyle.must({ format: 'German', order: 'DMY' }).value).toEqual({
      format: 'German',
      order: 'DMY',
    })
    const profile = { ranges: [0, 64, 0, 65, 0x10ffff, 1], cases: [65, 97, 65] }
    expect(made.regexCharacterProfile.must(profile).value).toEqual(profile)
    expect(made.regexCharacterProfile({ ranges: [0, 64, 0], cases: [] })).toMatchObject({
      ok: false,
    })
    expect(
      made.regexCharacterProfile({ ...profile, cases: [65, 97, 65, 65, 97, 65] }),
    ).toMatchObject({ ok: false })
    const words = Array.from({ length: 632 }, (_, index) => BigInt(index + 1))
    expect(made.xpathPowerOfTenBits.must(words).value).toEqual(words)
    expect(made.xpathPowerOfTenBits(words.slice(1))).toMatchObject({ ok: false })
    expect(made.xpathPowerOfTenBits([...words.slice(0, 631), 0x7ff0000000000000n])).toMatchObject({
      ok: false,
    })
    // The known-valid form throws the refusal, which names the setting and what it can hold.
    expect(() => made.serverEncoding.must('WIN1252')).toThrow(
      'pgsid: serverEncoding must be "UTF8", "SQL_ASCII" or "LATIN1"',
    )
    // A value is made by its constructor alone, and cannot be changed.
    expect(() => new made.Setting(Symbol('other') as never, 'arrayNulls', true)).toThrow(TypeError)
    const held = made.arrayNulls.must(true)
    expect(Object.isFrozen(held)).toBe(true)
    expect(Object.isFrozen(made.regexCharacterProfile.must(profile).value.ranges)).toBe(true)
  })

  it('writes each declared setting as a constant of its type, and nothing for one not declared', () => {
    const settings: DeclaredSettings = {
      regexCharacterProfile: { ranges: [0, 64, 0, 65, 0x10ffff, 1], cases: [65, 97, 65] },
      serverEncoding: 'SQL_ASCII',
      arrayNulls: false,
      timeZone: 'Europe/Paris',
      dateStyle: { format: 'ISO', order: 'DMY' },
      extraFloatDigits: -15,
    }
    expect(renderTypescriptSettings({ version: '0.4.0', settings, runtime: '@pgsid/runtime' }))
      .toBe(`// Code generated by pgsid. DO NOT EDIT.
import { settings as runtime, version } from "@pgsid/runtime";
const generatedFor: "0.4.0" = version;
if (generatedFor !== ("0.4.0" as string))
    throw new Error("pgsid: this code was generated by pgsid 0.4.0, and the runtime package beside it is " + String(version));
export const regexCharacterProfile: runtime.RegexCharacterProfile = runtime.regexCharacterProfile.must({
    ranges: [0, 64, 0, 65, 1114111, 1],
    cases: [65, 97, 65]
});
export const serverEncoding: runtime.ServerEncoding = runtime.serverEncoding.must("SQL_ASCII");
export const arrayNulls: runtime.ArrayNulls = runtime.arrayNulls.must(false);
export const timeZone: runtime.TimeZone = runtime.timeZone.must("Europe/Paris");
export const dateStyle: runtime.DateStyle = runtime.dateStyle.must({
    format: "ISO",
    order: "DMY"
});
export const extraFloatDigits: runtime.ExtraFloatDigits = runtime.extraFloatDigits.must(-15);
`)
    // A project that declares none names only the version.
    expect(renderTypescriptSettings({ version: '0.4.0', settings: {}, runtime: '@pgsid/runtime' }))
      .toBe(`// Code generated by pgsid. DO NOT EDIT.
import { version } from "@pgsid/runtime";
const generatedFor: "0.4.0" = version;
if (generatedFor !== ("0.4.0" as string))
    throw new Error("pgsid: this code was generated by pgsid 0.4.0, and the runtime package beside it is " + String(version));
`)
    const goSettings = renderGoSettings({ settings, runtime: 'github.com/racinette/pgsid/go' })
    expect(goSettings).toBe(`// Code generated by pgsid. DO NOT EDIT.

package settings

import pgsid "github.com/racinette/pgsid/go"

func RegexCharacterProfile() pgsid.RegexCharacterProfile {
	return pgsid.MustNewRegexCharacterProfile([]int32{0, 64, 0, 65, 1114111, 1}, []int32{65, 97, 65})
}

const ServerEncoding = pgsid.ServerEncodingSQLASCII
const ArrayNulls pgsid.ArrayNulls = false
const TimeZone pgsid.TimeZone = "Europe/Paris"

func DateStyle() pgsid.DateStyle {
	return pgsid.DateStyle{Format: pgsid.DateStyleFormatISO, Order: pgsid.DateStyleOrderDMY}
}

const ExtraFloatDigits pgsid.ExtraFloatDigits = -15
`)
    // The package holds no variable, so nothing can assign a project's setting.
    expect(goSettings).not.toMatch(/^var\b/mu)
    expect(renderGoSettings({ settings: {}, runtime: 'github.com/racinette/pgsid/go' })).toBe(
      '// Code generated by pgsid. DO NOT EDIT.\n\npackage settings\n',
    )
    expect(renderGoVersion('0.4.0', 'github.com/racinette/pgsid/go'))
      .toBe(`// Code generated by pgsid. DO NOT EDIT.

package db

import pgsid "github.com/racinette/pgsid/go"

const _ = pgsid.IsVersion0_4_0
`)
    expect(printRustItems(rustSettingsItems({ settings, runtime: ['', 'pgsid'] })))
      .toBe(`pub const REGEX_CHARACTER_PROFILE: ::pgsid::RegexCharacterProfile = ::pgsid::RegexCharacterProfile::declared(&[0, 64, 0, 65, 1114111, 1], &[65, 97, 65]);

pub const SERVER_ENCODING: ::pgsid::ServerEncoding = ::pgsid::ServerEncoding::SqlAscii;

pub const ARRAY_NULLS: ::pgsid::ArrayNulls = ::pgsid::ArrayNulls::new(false);

pub const TIME_ZONE: ::pgsid::TimeZone = ::pgsid::TimeZone::declared("Europe/Paris");

pub const DATE_STYLE: ::pgsid::DateStyle = ::pgsid::DateStyle::new(::pgsid::DateStyleFormat::Iso, ::pgsid::DateStyleOrder::Dmy);

pub const EXTRA_FLOAT_DIGITS: ::pgsid::ExtraFloatDigits = ::pgsid::ExtraFloatDigits::declared(-15);
`)
    expect(rustSettingsItems({ settings: {}, runtime: ['', 'pgsid'] })).toEqual([])
    expect(printRustItems([rustVersionAssertion('0.4.0', ['', 'pgsid'])])).toContain(
      'const _: () = assert!(::pgsid::version_is("0.4.0"), ',
    )
  })
})

describe('contexts and collations in TypeScript', () => {
  it('hold what they are given, frozen, and refuse from unchecked code what is no setting', () => {
    const timeZone = runtimeSettings.timeZone.must('UTC')
    const arrayNulls = runtimeSettings.arrayNulls.must(true)
    const made = context({ timeZone, arrayNulls })
    expect(made).toEqual({ timeZone, arrayNulls })
    expect(Object.isFrozen(made)).toBe(true)
    for (const [given, name] of [
      [{ timeZone: undefined }, 'timeZone'],
      [{ timeZone: 'UTC' }, 'timeZone'],
      [{ timeZone: arrayNulls }, 'timeZone'],
      [{ timeZone, zone: 'UTC' }, 'zone'],
    ] as const)
      expect(() => context(given as never)).toThrow(
        new TypeError(`pgsid: a context's ${name} must be that setting's value`),
      )
  })

  it('has C and POSIX whole, and leaves a part not given absent', () => {
    for (const [made, name] of [
      [collation.c, 'C'],
      [collation.posix, 'POSIX'],
    ] as const) {
      expect(made).toMatchObject({
        name,
        isDefault: false,
        deterministic: true,
        order: { value: 'C' },
        characterType: { value: 'C' },
      })
      expect(Object.isFrozen(made)).toBe(true)
    }
    expect(collation({ name: 'fr_FR.utf8', isDefault: true, deterministic: true })).toEqual({
      name: 'fr_FR.utf8',
      isDefault: true,
      deterministic: true,
      order: null,
      characterType: null,
      regexCharacterProfile: null,
    })
  })

  it('names what an unanswered call waits on', () => {
    const alone = new UnansweredError('sin(double precision)', 'It is not implemented.')
    expect(alone.message).toBe('pgsid: sin(double precision) is unanswered: It is not implemented.')
    const waiting = new UnansweredError('lower(text)', 'It is not implemented.', {
      settings: ['serverEncoding'],
      collation: { name: 'en_US.utf8', part: 'character type' },
    })
    expect(waiting.message).toBe(
      'pgsid: lower(text) is unanswered: It is not implemented. (waits on serverEncoding, the character type of collation "en_US.utf8")',
    )
    expect(waiting).toBeInstanceOf(Error)
  })
})

describe("the packages' state", () => {
  const goFiles = (directory: string): string[] =>
    readdirSync(join(repository, directory))
      .filter((name) => name.endsWith('.go') && !name.endsWith('_test.go'))
      .map((name) => `${directory}/${name}`)
  // A package-level variable's names, from a `var name` line or a `var (` block.
  const goVariables = (source: string): string[] => [
    ...[...source.matchAll(/^var (\w+)/gmu)].map((match) => match[1]!),
    ...[...source.matchAll(/^var \(\n([\s\S]*?)^\)/gmu)].flatMap((block) =>
      [...block[1]!.matchAll(/^\t(\w+)/gmu)].map((match) => match[1]!),
    ),
  ]

  it('has the package-level variables it had, and no other', () => {
    // The Go value code's: the infinite values of four types, and the pgx type map that element
    // texts are written through, made on first use; and the time of the last version 7 uuid, which
    // the server keeps for a session too, so that each is greater than the one before.
    expect(
      Object.fromEntries(
        goFiles('go').flatMap((path) => {
          const names = goVariables(read(path))
          return names.length ? [[path, names]] : []
        }),
      ),
    ).toEqual({
      'go/range.go': ['textMapOnce', 'textMap'],
      'go/temporal.go': [
        'TimestamptzInfinity',
        'TimestamptzNegInfinity',
        'TimestampInfinity',
        'TimestampNegInfinity',
        'DateInfinity',
        'DateNegInfinity',
        'IntervalInfinity',
        'IntervalNegInfinity',
      ],
      'go/uuid.go': ['uuidV7'],
    })
    expect(goFiles('go/null').flatMap((path) => goVariables(read(path)))).toEqual([])
    // The translated Go evaluator's are its tables, and no statement assigns one or an element
    // of one.
    for (const directory of [
      'go/checkruntime',
      'go/pg_catalog',
      'go/regexengine',
      'go/langruntime',
    ])
      for (const path of goFiles(directory)) {
        const source = read(path)
        for (const name of goVariables(source))
          expect(
            new RegExp(`^\\s+${name}(?:\\[[^\\n=]*\\])?\\s*(?:[-+*/%&|^]|<<|>>)?=[^=]`, 'mu').test(
              source,
            ),
            `${path}: ${name}`,
          ).toBe(false)
      }
    // The Rust crates have one static item, the time of the last version 7 uuid. Nothing else in
    // them outlives the value that holds it.
    const statics: Record<string, string[]> = {}
    for (const directory of [
      'crates/pgsid/src',
      'crates/check-evaluator/src',
      'crates/regex-engine/src',
    ])
      for (const entry of readdirSync(join(repository, directory), {
        withFileTypes: true,
        recursive: true,
      })) {
        if (!entry.isFile() || !entry.name.endsWith('.rs')) continue
        const source = readFileSync(join(entry.parentPath, entry.name), 'utf8')
        const path = join(entry.parentPath, entry.name).slice(repository.length)
        expect(source.includes('thread_local!'), path).toBe(false)
        const names = [
          ...source.matchAll(/^\s*(?:pub(?:\([a-z]+\))? )?static\s+(?:mut\s+)?(\w+)/gmu),
        ].map((match) => match[1]!)
        if (names.length) statics[path] = names
      }
    expect(statics).toEqual({ 'crates/pgsid/src/uuid.rs': ['LAST_V7'] })
    // The TypeScript package's: a count the language runtime keeps of the lengths the engine
    // refused, the time of the last version 7 uuid, and the two functions the uuid class gives its
    // module once, as it is defined.
    const typescript: Record<string, string[]> = {}
    const sources = join(repository, 'packages/runtime/src')
    for (const entry of readdirSync(sources, { withFileTypes: true, recursive: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.ts')) continue
      const path = join(entry.parentPath, entry.name)
      const file = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest)
      const names = file.statements.flatMap((statement) =>
        ts.isVariableStatement(statement) && !(statement.declarationList.flags & ts.NodeFlags.Const)
          ? statement.declarationList.declarations.map((declaration) =>
              declaration.name.getText(file),
            )
          : [],
      )
      if (names.length) typescript[path.slice(sources.length + 1)] = names
    }
    expect(typescript).toEqual({
      'evaluator/langruntime/runtime.ts': ['engineLengthRefusals'],
      'uuid.ts': ['payloadOf', 'made', 'lastMilliseconds', 'lastFraction'],
    })
  })
})

describe('the runtime package a project depends on', () => {
  const goModule = (line: string): string => `module example.com/project\n\ngo 1.25.0\n\n${line}\n`

  it("is read from the manifest each target's tools resolve the dependency by", async () => {
    const root = await bare()
    const output = join(root, 'generated/deep')
    await mkdir(output, { recursive: true })
    for (const target of ['typescript', 'go', 'rust'] as const)
      expect(runtimeDependency(target, output)).toBeUndefined()

    await mkdir(join(root, 'node_modules/@pgsid/runtime'), { recursive: true })
    await writeFile(
      join(root, 'node_modules/@pgsid/runtime/package.json'),
      JSON.stringify({
        name: '@pgsid/runtime',
        version: '0.3.1',
        exports: { './package.json': './package.json' },
      }),
    )
    expect(runtimeDependency('typescript', output)).toEqual({
      manifest: join(root, 'node_modules/@pgsid/runtime/package.json'),
      version: '0.3.1',
    })

    const required = 'github.com/racinette/pgsid/go'
    for (const [text, found] of [
      [goModule(`require ${required} v0.3.1`), '0.3.1'],
      [
        goModule(
          `require (\n\tgithub.com/jackc/pgx/v5 v5.10.0\n\t${required} v0.3.2 // indirect\n)`,
        ),
        '0.3.2',
      ],
      [
        goModule(`require ${required} v0.3.1\n\nreplace ${required} => example.com/fork v0.3.3`),
        '0.3.3',
      ],
      [goModule(`require ${required} v0.3.1\n\nreplace ${required} => ./vendored`), '0.3.4'],
      [goModule(`require ${required}/other v0.3.1`), undefined],
      [goModule('require github.com/jackc/pgx/v5 v5.10.0'), undefined],
    ] as const) {
      await writeFile(join(root, 'go.mod'), text)
      await mkdir(join(root, 'vendored'), { recursive: true })
      await writeFile(
        join(root, 'vendored/version.go'),
        'package pgsid\n\nconst Version = "0.3.4"\n',
      )
      expect(runtimeDependency('go', output)?.version, text).toBe(found)
    }

    const lock = (entry: string): string =>
      `version = 4\n\n[[package]]\nname = "bytes"\nversion = "1.0.0"\n\n${entry}`
    await writeFile(
      join(root, 'Cargo.toml'),
      '[package]\nname = "project"\n\n[dependencies]\npgsid = "0.3.5"\n',
    )
    expect(runtimeDependency('rust', output)?.version).toBe('0.3.5')
    await writeFile(
      join(root, 'Cargo.toml'),
      '[package]\nname = "project"\n\n[dependencies]\npgsid = { version = "=0.3.6", features = [] }\n',
    )
    expect(runtimeDependency('rust', output)?.version).toBe('0.3.6')
    await mkdir(join(root, 'crate'), { recursive: true })
    await writeFile(
      join(root, 'crate/Cargo.toml'),
      '[package]\nname = "pgsid"\nversion = "0.3.7"\n',
    )
    await writeFile(
      join(root, 'Cargo.toml'),
      '[package]\nname = "project"\n\n[dependencies]\npgsid = { path = "crate" }\n',
    )
    expect(runtimeDependency('rust', output)?.version).toBe('0.3.7')
    // The lock file decides where there is one, whatever the manifest requires.
    await writeFile(
      join(root, 'Cargo.lock'),
      lock('[[package]]\nname = "pgsid"\nversion = "0.3.8"\ndependencies = [\n "bytes",\n]\n'),
    )
    expect(runtimeDependency('rust', output)).toEqual({
      manifest: join(root, 'Cargo.lock'),
      version: '0.3.8',
    })
    await writeFile(
      join(root, 'Cargo.lock'),
      lock('[[package]]\nname = "pgsid-other"\nversion = "0.3.9"\n'),
    )
    // A lock file written before the dependency was added leaves it to the manifest.
    expect(runtimeDependency('rust', output)?.version).toBe('0.3.7')
    await writeFile(join(root, 'Cargo.toml'), '[package]\nname = "project"\n')
    expect(runtimeDependency('rust', output)).toBeUndefined()
  })

  it('must be there for a target whose generated code imports it', async () => {
    const root = await temporary()
    const targets = [{ id: 'rust', outputRoots: [join(root, 'src/db')] }]
    const refusal = (): string => {
      try {
        assertRuntimeVersions(targets, '0.4.0')
      } catch (error) {
        expect(error).toBeInstanceOf(RuntimeVersionError)
        return (error as Error).message
      }
      return ''
    }
    const missing = `${join(root, 'src/db')} is in no project that depends on pgsid, and this is pgsid 0.4.0: generated code imports the runtime package of the generator's version; install it with \`cargo add pgsid@=0.4.0\``
    expect(refusal()).toBe(missing)
    await writeFile(join(root, 'Cargo.toml'), '[package]\nname = "project"\n')
    expect(refusal()).toBe(missing)
    await writeFile(
      join(root, 'Cargo.toml'),
      '[package]\nname = "project"\n\n[dependencies]\npgsid = "=0.4.0"\n',
    )
    expect(refusal()).toBe('')
  })

  it('must be there for generated TypeScript, in a node_modules at or above the output', async () => {
    const root = await bare()
    const targets = [{ id: 'typescript', outputRoots: [join(root, 'src/db')] }]
    const refusal = (): string => {
      try {
        assertRuntimeVersions(targets, '0.4.0')
      } catch (error) {
        expect(error).toBeInstanceOf(RuntimeVersionError)
        return (error as Error).message
      }
      return ''
    }
    expect(refusal()).toBe(
      `${join(root, 'src/db')} is in no project that depends on @pgsid/runtime, and this is pgsid 0.4.0: generated code imports the runtime package of the generator's version; install it with \`npm install @pgsid/runtime@0.4.0\``,
    )
    const manifest = join(root, 'node_modules/@pgsid/runtime/package.json')
    await mkdir(dirname(manifest), { recursive: true })
    await writeFile(manifest, '{"name":"@pgsid/runtime","version":"0.3.9"}\n')
    expect(refusal()).toBe(
      `${manifest} has @pgsid/runtime 0.3.9, and this is pgsid 0.4.0: generated code runs on the runtime package of the generator's version; install it with \`npm install @pgsid/runtime@0.4.0\`, or run pgsid 0.3.9`,
    )
    await writeFile(manifest, '{"name":"@pgsid/runtime","version":"0.4.0"}\n')
    expect(refusal()).toBe('')
  })

  it('must be there for generated Go, in the go.mod that encloses the output', async () => {
    const root = await temporary()
    const targets = [{ id: 'go', outputRoots: [join(root, 'internal/db')] }]
    const refusal = (): string => {
      try {
        assertRuntimeVersions(targets, '0.4.0')
      } catch (error) {
        expect(error).toBeInstanceOf(RuntimeVersionError)
        return (error as Error).message
      }
      return ''
    }
    const missing = `${join(root, 'internal/db')} is in no project that depends on github.com/racinette/pgsid/go, and this is pgsid 0.4.0: generated code imports the runtime package of the generator's version; install it with \`go get github.com/racinette/pgsid/go@v0.4.0\``
    // An output no go.mod encloses has no manifest to name the module in.
    expect(refusal()).toBe('')
    await writeFile(join(root, 'go.mod'), goModule('require github.com/jackc/pgx/v5 v5.10.0'))
    expect(refusal()).toBe(missing)
    await writeFile(join(root, 'go.mod'), goModule('require github.com/racinette/pgsid/go v0.4.0'))
    expect(refusal()).toBe('')
  })

  it("must be of the generator's version", async () => {
    const root = await temporary()
    const targets = [{ id: 'go', outputRoots: [join(root, 'a'), join(root, 'b')] }]
    expect(assertRuntimeVersions(targets, '0.4.0')).toContain(join(root, 'go.mod'))
    await writeFile(join(root, 'go.mod'), goModule('require github.com/racinette/pgsid/go v0.4.0'))
    expect(() => assertRuntimeVersions(targets, '0.4.0')).not.toThrow()
    let thrown: unknown
    try {
      assertRuntimeVersions(targets, '0.4.1')
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(RuntimeVersionError)
    expect((thrown as Error).message).toBe(
      `${join(root, 'go.mod')} has github.com/racinette/pgsid/go 0.4.0, and this is pgsid 0.4.1: generated code runs on the runtime package of the generator's version; install it with \`go get github.com/racinette/pgsid/go@v0.4.1\`, or run pgsid 0.4.0`,
    )
  })

  it('stops generation before any file is written where it is another version', async () => {
    const root = await temporary()
    await cp(join(repository, 'tests/fixtures/codegen/project'), root, { recursive: true })
    const packageDirectory = join(root, 'node_modules/@pgsid/runtime')
    await mkdir(packageDirectory, { recursive: true })
    const depend = async (found: string): Promise<void> => {
      await writeFile(
        join(packageDirectory, 'package.json'),
        JSON.stringify({
          name: '@pgsid/runtime',
          version: found,
          exports: { './package.json': './package.json' },
        }),
      )
      // The fixture's module with the version required in place of this checkout's.
      await writeFile(
        join(root, 'go.mod'),
        readFileSync(join(repository, 'tests/fixtures/codegen/project/go.mod'), 'utf8')
          .replace(/^replace .*\n/mu, '')
          .replace(/(github\.com\/racinette\/pgsid\/go) v\S+/u, `$1 v${found}`),
      )
      await writeFile(join(root, 'Cargo.toml'), '[package]\nname = "project"\nversion = "0.0.0"\n')
      await writeFile(
        join(root, 'Cargo.lock'),
        `version = 4\n\n[[package]]\nname = "pgsid"\nversion = "${found}"\n`,
      )
    }
    await depend('9.9.9')
    const refused = await buildProject({ baseDirectory: root }).then(
      () => undefined,
      (error: unknown) => error,
    )
    expect(refused).toBeInstanceOf(RuntimeVersionError)
    const message = (refused as Error).message
    for (const name of ['@pgsid/runtime', 'github.com/racinette/pgsid/go', 'pgsid'])
      expect(message).toContain(` has ${name} 9.9.9, and this is pgsid ${version}`)
    for (const command of [
      `npm install @pgsid/runtime@${version}`,
      `go get github.com/racinette/pgsid/go@v${version}`,
      `cargo add pgsid@=${version}`,
    ])
      expect(message).toContain(command)
    expect(existsSync(join(root, 'generated'))).toBe(false)

    // The generator's own version passes, and the output is written.
    await depend(version)
    const update = await buildProject({ baseDirectory: root })
    expect(update.state.diagnostics).toEqual([])
    expect(existsSync(join(root, 'generated/go/schema/pgsid/db/version.go'))).toBe(true)
    expect(existsSync(join(root, 'generated/go/schema/pgsid/settings/settings.go'))).toBe(true)
    expect(existsSync(join(root, 'generated/rust/schema/pgsid/settings.rs'))).toBe(true)
    expect(existsSync(join(root, 'generated/typescript/types/schema/pgsid/settings.ts'))).toBe(true)
    expect(readFileSync(join(root, 'generated/rust/schema/mod.rs'), 'utf8')).toContain(
      `assert!(::pgsid::version_is("${version}"), `,
    )
  }, 120_000)
})
