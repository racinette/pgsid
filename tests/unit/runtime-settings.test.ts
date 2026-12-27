import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { afterEach, describe, expect, it } from 'vitest'
import { collation, collationC, collationPosix } from '../../packages/runtime/src/pg/collation.js'
import { must } from '../../packages/runtime/src/pg/must.js'
import * as runtimeSettings from '../../packages/runtime/src/settings.js'
import { UnansweredError } from '../../packages/runtime/src/unanswered.js'
import { goVersionConstant, renderGoVersion } from '../../src/codegen/go/version.js'
import { printRustItems } from '../../src/codegen/rust/ast.js'
import { rustVersionAssertion } from '../../src/codegen/rust/version.js'
import {
  assertRuntimeVersions,
  runtimeDependency,
  RuntimeVersionError,
} from '../../src/codegen/runtime-version.js'
import { generatorVersion } from '../../src/codegen/shared/generator-version.js'
import { settingFields } from '../../src/codegen/shared/settings.js'
import { renderTypescriptVersion } from '../../src/codegen/typescript/version.js'
import { buildProject } from '../../src/project-runtime.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { placeGoRuntimeIn } from '../support/go-module.js'
import {
  dateStyleMembers,
  goSettingValue,
  rustSettingValue,
  settingMembers,
  typescriptSettingValue,
  type DeclaredSettings,
  type SettingMembers,
} from '../support/setting-values.js'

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
  const go = read('go/settings.go')
  const rust = read('crates/pgsid/src/settings.rs')
  const typescript = read('packages/runtime/src/settings.ts')

  it('are one for each setting the evaluator reads, in each target', () => {
    expect(settingFields).toHaveLength(27)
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

  it('are what the settings object may hold, each once, beside whether a gap fails', () => {
    const members = (source: string, opening: RegExp, member: RegExp) =>
      [...new RegExp(`${opening.source}\\n([^}]+)^\\}`, 'mu').exec(source)![1]!.matchAll(member)]
        .map(([, name, type]) => `${name} ${type}`)
        .sort()
    expect(
      members(
        typescript,
        /^export interface Settings \{/u,
        /^ {2}readonly (\w+)\?: (\w+) \| undefined$/gmu,
      ),
    ).toEqual(
      [...settingFields.map((field) => `${field.name} ${field.type}`), 'strict boolean'].sort(),
    )
    expect(members(go, /^type Settings struct \{/u, /^\t(\w+) +(?:Null\[)?(\w+)\]?$/gmu)).toEqual(
      [...settingFields.map((field) => `${field.go} ${field.go}`), 'Strict bool'].sort(),
    )
    expect(
      members(rust, /^pub struct Settings \{/u, /^ {4}pub (\w+): (?:Option<)?(\w+)>?,$/gmu),
    ).toEqual(
      [...settingFields.map((field) => `${field.rust} ${field.type}`), 'strict bool'].sort(),
    )
  })

  it('name the same values of an enumeration, and no other', () => {
    const enumerations: [string, string, string, SettingMembers][] = []
    for (const field of settingFields) {
      const members = settingMembers[field.name]
      if (members) enumerations.push([field.name, field.go, field.type, members])
      if (field.name === 'dateStyle')
        for (const [part, name] of [
          ['format', 'Format'],
          ['order', 'Order'],
        ] as const)
          enumerations.push([
            `dateStyle.${part}`,
            `${field.go}${name}`,
            `${field.type}${name}`,
            dateStyleMembers[part],
          ])
    }
    expect(enumerations).toHaveLength(15)
    for (const [name, goType, rustType, members] of enumerations) {
      const values = Object.keys(members)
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
        `Texts() []string { return []string{${values.map((value) => JSON.stringify(value)).join(', ')}} }`,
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
    // TypeScript: each constructor accepts those values, and its refusal of another lists them.
    for (const field of settingFields) {
      const members = settingMembers[field.name]
      if (!members) continue
      const make = runtimeSettings[field.name] as runtimeSettings.SettingConstructor<
        string,
        string,
        string
      >
      for (const value of Object.keys(members)) {
        const made = make(value)
        expect(made.ok && made.value.value, field.name).toBe(value)
        expect(made.ok && made.value.name, field.name).toBe(field.name)
      }
      const refused = make('none of them')
      expect(!refused.ok && refused.error.setting, field.name).toBe(field.name)
      expect(
        !refused.ok && [...refused.error.message.matchAll(/"([^"]+)"/gu)].map((match) => match[1]),
        field.name,
      ).toEqual(Object.keys(members))
    }
    const { dateStyle } = runtimeSettings
    for (const format of Object.keys(dateStyleMembers.format))
      for (const order of Object.keys(dateStyleMembers.order))
        expect(must(dateStyle({ format, order })).value).toEqual({ format, order })
  })

  it('are made by constructors that refuse a value the setting cannot have', () => {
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
    expect(must(made.timeZone('Europe/Paris')).value).toBe('Europe/Paris')
    expect(made.dateStyle({ format: 'ISO', order: 'XYZ' })).toMatchObject({ ok: false })
    expect(must(made.dateStyle({ format: 'German', order: 'DMY' })).value).toEqual({
      format: 'German',
      order: 'DMY',
    })
    const library = { binaryPrefix: true, bareHexPrefix: false, longBits: 64 }
    expect(must(made.identifierInput(library)).value).toEqual(library)
    expect(Object.isFrozen(must(made.identifierInput(library)).value)).toBe(true)
    const profile = { ranges: [0, 64, 0, 65, 0x10ffff, 1], cases: [65, 97, 65] }
    expect(must(made.regexCharacterProfile(profile)).value).toEqual(profile)
    expect(made.regexCharacterProfile({ ranges: [0, 64, 0], cases: [] })).toMatchObject({
      ok: false,
    })
    expect(
      made.regexCharacterProfile({ ...profile, cases: [65, 97, 65, 65, 97, 65] }),
    ).toMatchObject({ ok: false })
    const words = Array.from({ length: 632 }, (_, index) => BigInt(index + 1))
    expect(must(made.xpathPowerOfTenBits(words)).value).toEqual(words)
    expect(made.xpathPowerOfTenBits(words.slice(1))).toMatchObject({ ok: false })
    expect(made.xpathPowerOfTenBits([...words.slice(0, 631), 0x7ff0000000000000n])).toMatchObject({
      ok: false,
    })
    // A value stated to be valid throws the refusal, which names the setting and what it can hold.
    expect(() => must(made.serverEncoding('WIN1252'))).toThrow(
      'pgsid: serverEncoding must be "UTF8", "SQL_ASCII" or "LATIN1"',
    )
    // A value is made by its constructor alone, and cannot be changed.
    expect(() => new made.Setting(Symbol('other') as never, 'arrayNulls', true)).toThrow(TypeError)
    const held = must(made.arrayNulls(true))
    expect(Object.isFrozen(held)).toBe(true)
    expect(must(made.regexCharacterProfile(profile)).value).toSatisfy(
      (held: typeof profile) => Object.isFrozen(held.ranges) && Object.isFrozen(held.cases),
    )
  })

  it.each([
    ['defaultCollation', '', 'en-US (icu)', 'C (builtin)', 1],
    ['serverVersion', -1, 1.5, '180006'],
    [
      'defaultCtype',
      '',
      'en_US.UTF-8 (icu)',
      'en_US.UTF-8 (builtin)',
      'a b',
      'é',
      'z'.repeat(256),
      1,
      null,
    ],
    ['serverEncoding', 'WIN1252'],
    ['nativeByteOrder', 'native', 'LE'],
    ['trigonometry', 'native', 'glibc'],
    ['timeLocale', 'en_US'],
    ['moneyLocale', 'en_US'],
    ['arrayNulls', 'on', 'unknown'],
    ['quoteAllIdentifiers', 0, 'false'],
    ['byteaOutput', 'base64', 'HEX', true],
    ['timeZone', 0, true],
    ['timeZoneAbbreviations', 'Australia', true],
    ['intervalStyle', 'default', 'POSTGRES', 0],
    ['dateStyle', 'ISO', { format: 'ISO' }, { format: 'iso', order: 'MDY' }],
    [
      'identifierInput',
      null,
      64,
      {},
      { binaryPrefix: true, bareHexPrefix: false },
      { binaryPrefix: true, longBits: 64 },
      { bareHexPrefix: false, longBits: 64 },
      { binaryPrefix: 'on', bareHexPrefix: false, longBits: 64 },
      { binaryPrefix: true, bareHexPrefix: false, longBits: 16 },
      { binaryPrefix: true, bareHexPrefix: false, longBits: '64' },
    ],
    ['maxIdentifierBytes', -1, 1.5, '63'],
    ['moneyFractionDigits', -1, 1.5, '2'],
    ['extraFloatDigits', -16, 1.5],
    ['xpathRecursionLimit', -1, 2147483648],
    [
      'regexCharacterProfile',
      null,
      'glibc 2.25',
      'musl 1.2.5',
      'postgresql 18.6',
      {},
      { ranges: [], cases: [] },
      { ranges: [0], cases: [] },
      { ranges: [1, 0x10ffff, 0], cases: [] },
      { ranges: [0, 100, 0, 100, 0x10ffff, 0], cases: [] },
      { ranges: [0, 0x10ffff, 16384], cases: [] },
      { ranges: [0, 0x10ffff, 0], cases: [97] },
      { ranges: [0, 0x10ffff, 0], cases: [97, 97, 65, 65, 97, 65] },
      { ranges: [0, 0x10ffff, 0], cases: [0x110000, 0, 0] },
      { ranges: [0, 0x10ffff, 0], cases: [-1, 0, 0] },
      { ranges: [0, 0x10ffff, 0], cases: [97, 0.5, 0] },
    ],
  ] as const)('refuse as %s each of what it cannot be', (name, ...values) => {
    const make = runtimeSettings[name] as (value: unknown) => { ok: boolean }
    for (const value of values) expect(make(value).ok, JSON.stringify(value)).toBe(false)
  })

  it.each([
    ['maxIdentifierBytes', 0, 1, 63, 2147483647],
    ['moneyFractionDigits', 0, 1, 2, 10],
    ['extraFloatDigits', -15, -1, 0, 1, 3],
    ['xpathRecursionLimit', 1, 5000, 2147483647],
    ['timeZone', 'UTC', 'America/New_York', '<+02>-02'],
    [
      'defaultCtype',
      'C',
      'C.UTF-8',
      'en_US.UTF-8',
      'de_DE.UTF-8@euro',
      'en_US.ISO-8859-1',
      'en_US',
      'C.UTF-8 (builtin)',
      'PG_UNICODE_FAST (builtin)',
    ],
    ['defaultCollation', 'C', 'en_US.UTF-8', 'PG_UNICODE_FAST (builtin)'],
    ['serverVersion', 0, 140025, 180006],
    ['regexCharacterProfile', 'glibc', 'glibc 2.28', 'glibc 2.41', 'musl', 'musl 1.2'],
    ['arrayNulls', true, false],
    ['quoteAllIdentifiers', true, false],
  ] as const)('accept as %s each value it can be', (name, ...values) => {
    const make = runtimeSettings[name] as (
      value: unknown,
    ) => runtimeSettings.SettingResult<{ value: unknown }>
    for (const value of values) expect(must(make(value)).value).toBe(value)
  })

  it.each([
    ['POSIX', 'C'],
    ['C.utf8', 'C.UTF-8'],
    ['en_US.utf8', 'en_US.UTF-8'],
    ['en_US.UTF8', 'en_US.UTF-8'],
    ['tt_RU.utf-8@iqtelif', 'tt_RU.UTF-8@iqtelif'],
    ['en_US.utf88', 'en_US.utf88'],
  ])('hold the locale %s as %s', (name, held) => {
    expect(must(runtimeSettings.defaultCtype(name)).value).toBe(held)
    expect(must(runtimeSettings.defaultCollation(name)).value).toBe(held)
  })
})

describe('the version generated code states', () => {
  it('is compared with the runtime package in each target', () => {
    expect(renderTypescriptVersion({ version: '0.4.0', runtime: '@pgsid/runtime' }))
      .toBe(`// Code generated by pgsid. DO NOT EDIT.
import { version } from "@pgsid/runtime";
const generatedFor: "0.4.0" = version;
if (generatedFor !== ("0.4.0" as string))
    throw new Error("pgsid: this code was generated by pgsid 0.4.0, and the runtime package beside it is " + String(version));
`)
    expect(renderGoVersion('0.4.0', 'github.com/racinette/pgsid/go'))
      .toBe(`// Code generated by pgsid. DO NOT EDIT.

package db

import pgsid "github.com/racinette/pgsid/go"

const _ = pgsid.IsVersion0_4_0
`)
    expect(printRustItems([rustVersionAssertion('0.4.0', ['', 'pgsid'])])).toContain(
      'const _: () = assert!(::pgsid::version_is("0.4.0"), ',
    )
  })
})

describe('generated code', () => {
  // How each target's code states a setting's value: by making a value of the setting's type, by a
  // member of a settings object written out, or by a constant of the type.
  const names = (of: (field: (typeof settingFields)[number]) => string): string =>
    settingFields.map(of).join('|')
  const typescriptNames = names((field) => field.name)
  const goTypes = names((field) => field.go)
  const rustTypes = names((field) => field.type)
  const states: Record<string, RegExp[]> = {
    ts: [
      new RegExp(`\\.(?:${typescriptNames})\\(`, 'u'),
      new RegExp(`\\b(?:${typescriptNames}): ?(?:["'\\d[{-]|true\\b|false\\b)`, 'u'),
    ],
    go: [
      new RegExp(`\\bpgsid\\.(?:MustNew|New)?(?:${goTypes})[({]`, 'u'),
      new RegExp(`\\b(?:const|var) \\w+ pgsid\\.(?:${goTypes})\\b`, 'u'),
      new RegExp(`\\b(?:const|var) \\w+ = pgsid\\.(?:${goTypes})\\w*`, 'u'),
      new RegExp(`\\bpgsid\\.Settings\\{[^}]`, 'u'),
    ],
    rs: [
      new RegExp(`\\bpgsid::(?:${rustTypes})::(?:new|declared|from_str)\\b`, 'u'),
      new RegExp(`\\b(?:const|static) \\w+: ::pgsid::(?:${rustTypes})\\b`, 'u'),
      new RegExp(`\\bpgsid::Settings \\{`, 'u'),
    ],
  }
  const stating = (kind: string, line: string): boolean =>
    (states[kind] ?? []).some((pattern) => pattern.test(line))

  it("states no setting's value in any target, and takes the settings it reads", async () => {
    // Each way a constant of a setting is written is seen.
    const example: Required<DeclaredSettings> = {
      ...(Object.fromEntries(
        Object.entries(settingMembers).map(([name, members]) => [name, Object.keys(members)[0]]),
      ) as DeclaredSettings),
      defaultCollation: 'C',
      defaultCtype: 'en_US.UTF-8',
      serverVersion: 180006,
      dateStyle: { format: 'ISO', order: 'MDY' },
      identifierInput: { binaryPrefix: true, bareHexPrefix: false, longBits: 64 },
      regexCharacterProfile: { ranges: [0, 0x10ffff, 0], cases: [] },
      maxIdentifierBytes: 63,
      arrayNulls: true,
      quoteAllIdentifiers: false,
      timeZone: 'UTC',
      moneyFractionDigits: 2,
      extraFloatDigits: 1,
      xpathRecursionLimit: 5000,
      xpathPowerOfTenBits: ['0000000000000002'],
    } as Required<DeclaredSettings>
    for (const field of settingFields) {
      const value = example[field.name]
      expect(value, field.name).toBeDefined()
      expect(
        {
          typescript: stating('ts', typescriptSettingValue(field, value, 'settings')),
          go: stating('go', `const Value pgsid.${field.go} = ${goSettingValue(field, value)}`),
          rust: stating(
            'rs',
            `pub const VALUE: ::pgsid::${field.type} = ${rustSettingValue(field, value)};`,
          ),
        },
        field.name,
      ).toEqual({ typescript: true, go: true, rust: true })
    }

    const root = await temporary()
    await cp(join(repository, 'tests/fixtures/codegen/project'), root, { recursive: true })
    await placeGoRuntimeIn(root)
    await writeFile(
      join(root, 'migrations/999_settings.sql'),
      `CREATE TABLE public.readings (
  taken timestamptz NOT NULL CHECK (extract(hour FROM taken) < 23),
  label text NOT NULL CHECK (label::timestamptz > taken),
  price money NOT NULL CHECK (price::numeric > 1 AND price::text <> ''),
  data bytea NOT NULL CHECK (data::text <> 'x'),
  span interval NOT NULL CHECK (span::text <> 'x'),
  wave float8 NOT NULL CHECK (sin(wave) < 0.9 AND wave::text <> 'x')
);
`,
    )
    const update = await buildProject({ baseDirectory: root })
    expect(update.state.diagnostics).toEqual([])
    const files = Object.entries(update.state.artifacts).map(([path, { content }]) => ({
      path: path.slice(root.length + 1),
      kind: path.slice(path.lastIndexOf('.') + 1),
      content,
    }))
    expect([...new Set(files.map((file) => file.kind))].sort()).toEqual(['go', 'rs', 'ts'])
    expect(files.filter(({ path }) => /(?:^|\/)settings(?:\/|\.)/u.test(path))).toEqual([])
    expect(
      files.flatMap(({ path, kind, content }) =>
        // The order of a named collation is the catalog's to state.
        content
          .replaceAll('DefaultCollation::declared', '')
          .split('\n')
          .flatMap((line) => (stating(kind, line) ? [`${path}: ${line}`] : [])),
      ),
    ).toEqual([])
    // The checks of the table read the time zone, in each target from the settings given.
    for (const [kind, reading] of [
      ['ts', /\bsettings\b/u],
      ['go', /settings pgsid\.Settings\b/u],
      ['rs', /settings: &::pgsid::Settings\b/u],
    ] as const)
      expect(
        files.some((file) => file.kind === kind && reading.test(file.content)),
        kind,
      ).toBe(true)
  }, 120_000)
})

describe('collations and unanswered calls in TypeScript', () => {
  it('has C and POSIX whole, and leaves a part not given absent', () => {
    for (const [made, name] of [
      [collationC, 'C'],
      [collationPosix, 'POSIX'],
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
    // The Go value code's: the infinite values of four types; the patterns of the server's text of
    // a timestamp and of an interval, which nothing changes; the error of an array whose NULL is not
    // sent as text, and the array and range types a type map is given codecs of; the pattern of a
    // name PostgreSQL prints without quotes; the pgx type maps that element
    // texts are written through, each by one goroutine at a time; the type a codec tells its targets by; what the evaluator
    // does for each text search type and for json and jsonb; the state of the zero xml value; and the
    // time of the last version 7 uuid, which the server keeps for a session too, so that each is
    // greater than the one before.
    expect(
      Object.fromEntries(
        goFiles('go').flatMap((path) => {
          const names = goVariables(read(path))
          return names.length ? [[path, names]] : []
        }),
      ),
    ).toEqual({
      'go/array_codec.go': ['ErrArrayNulls', 'arrayOIDs'],
      'go/array_element.go': ['textMaps'],
      'go/date.go': ['DateInfinity', 'DateNegInfinity'],
      'go/interval.go': ['postgresIntervalText', 'IntervalInfinity', 'IntervalNegInfinity'],
      'go/json.go': ['jsonOnlyType'],
      'go/jsonb.go': ['jsonbType'],
      'go/range_codec.go': ['plainName', 'rangeOIDs'],
      'go/server_encoding.go': ['encodedTargetType'],
      'go/text_search.go': ['tsvectorType', 'tsqueryType'],
      'go/timestamp.go': ['serverTimeText', 'TimestampInfinity', 'TimestampNegInfinity'],
      'go/timestamptz.go': ['TimestamptzInfinity', 'TimestamptzNegInfinity'],
      'go/uuid.go': ['uuidV7'],
      'go/xml.go': ['emptyXML'],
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
    // refused, the time of the last version 7 uuid, and the functions the classes of values with a
    // private payload give their modules once, as they are defined.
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
      'aclitem.ts': ['heldBy', 'made'],
      'array.ts': ['heldBy', 'made'],
      'bits.ts': ['bitPayloadOf', 'bitMade', 'varbitPayloadOf', 'varbitMade'],
      'box.ts': ['made'],
      'char.ts': ['made'],
      'cidr.ts': ['payloadOf', 'made'],
      'circle.ts': ['made'],
      'date.ts': ['payloadOf', 'made'],
      'evaluator/langruntime/runtime.ts': ['engineLengthRefusals'],
      'external.ts': ['made'],
      'inet.ts': ['payloadOf', 'made'],
      'interval.ts': ['payloadOf', 'made'],
      'json.ts': ['heldJson', 'heldJsonb', 'makeJson', 'makeJsonb'],
      'jsonpath.ts': ['heldBy', 'made'],
      'line.ts': ['made'],
      'lseg.ts': ['made'],
      'macaddr.ts': ['payloadOf', 'made'],
      'macaddr8.ts': ['payloadOf', 'made'],
      'money.ts': ['made'],
      'numeric.ts': ['payloadOf', 'received', 'made'],
      'oid-aliases.ts': [
        'typeOf',
        'madeRegclass',
        'madeRegcollation',
        'madeRegconfig',
        'madeRegdictionary',
        'madeRegnamespace',
        'madeRegoper',
        'madeRegoperator',
        'madeRegproc',
        'madeRegprocedure',
        'madeRegrole',
        'madeRegtype',
      ],
      'path.ts': ['made', 'payloadOf'],
      'pg-lsn.ts': ['positionOf', 'made'],
      'point.ts': ['made'],
      'polygon.ts': ['made', 'payloadOf'],
      'range.ts': [
        'heldByRange',
        'heldByMultirange',
        'madeRange',
        'madeMultirange',
        'madeUncheckedRange',
        'madeUncheckedMultirange',
      ],
      'refcursor.ts': ['made'],
      'snapshots.ts': ['madePg', 'madeTxid'],
      'tid.ts': ['made'],
      'time.ts': ['payloadOf', 'made'],
      'timestamp.ts': ['payloadOf', 'made'],
      'timestamptz.ts': ['payloadOf', 'made'],
      'timetz.ts': ['payloadOf', 'made'],
      'tsquery.ts': ['payloadOf', 'refusalOf', 'sentTextOf', 'encodingOf', 'received', 'made'],
      'tsvector.ts': ['payloadOf', 'refusalOf', 'encodingOf', 'received', 'made'],
      'uuid.ts': ['payloadOf', 'made', 'lastMilliseconds', 'lastFraction'],
      'vectors.ts': ['madeInt2', 'madeOid'],
      'xml.ts': ['storedText', 'encodingOf', 'documentOf', 'setDocument', 'made'],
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
    expect(existsSync(join(root, 'generated/typescript/types/schema/pgsid/version.ts'))).toBe(true)
    expect(readFileSync(join(root, 'generated/rust/schema/mod.rs'), 'utf8')).toContain(
      `assert!(::pgsid::version_is("${version}"), `,
    )
  }, 120_000)
})
