import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { afterEach, describe, expect, it } from 'vitest'
import {
  assembleBindingManifest,
  builtBindingManifest,
  goSurface,
  rustSurface,
  typescriptSurface,
} from '../../scripts/build-binding-manifest.js'
import { goVersionConstant, renderGoBinding } from '../../src/codegen/go/binding.js'
import { printRustItems } from '../../src/codegen/rust/ast.js'
import { rustBindingItems } from '../../src/codegen/rust/binding.js'
import {
  assertRuntimeVersions,
  runtimeDependency,
  RuntimeVersionError,
} from '../../src/codegen/runtime-version.js'
import {
  bindingManifest,
  bindingManifestAsset,
  generatorVersion,
  memberDecides,
} from '../../src/codegen/shared/binding-manifest.js'
import {
  bindingMemberDeclarations,
  type BindingMemberDeclaration,
} from '../../src/codegen/shared/binding-members.js'
import { settingFields, type DeclaredSettings } from '../../src/codegen/shared/settings.js'
import { renderTypescriptBinding } from '../../src/codegen/typescript/binding.js'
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
  const root = await mkdtemp(join(tmpdir(), 'pgsid-runtime-binding-'))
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
      manifest: bindingManifest().version,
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
      manifest: version,
    })
  })

  it('names a Go constant by any version', () => {
    expect(goVersionConstant('0.4.0')).toBe('IsVersion0_4_0')
    expect(goVersionConstant('1.0.0-rc.1')).toBe('IsVersion1_0_0_rc_1')
  })
})

describe('the settings type', () => {
  // The fields of the project's declaration, which each package's type has one of each for.
  const declared = Object.keys(codegenSchema.shape.checks.unwrap().innerType().shape)

  it('has a field for each setting a project declares, in each target', () => {
    expect(settingFields.map((field) => field.name)).toEqual(declared)
    const file = ts.createSourceFile(
      'pg.ts',
      read('packages/runtime/src/pg.ts'),
      ts.ScriptTarget.Latest,
    )
    const settings = file.statements.find(ts.isInterfaceDeclaration)!
    expect(
      settings.members.map((member) => {
        const modifiers = ts.canHaveModifiers(member) ? (ts.getModifiers(member) ?? []) : []
        // Each is optional and cannot be assigned.
        expect(member.questionToken).toBeDefined()
        expect(modifiers.map((modifier) => modifier.kind)).toEqual([ts.SyntaxKind.ReadonlyKeyword])
        return (member.name as ts.Identifier).text
      }),
    ).toEqual(declared)
    const go = /^type Settings struct \{\n([\s\S]*?)^\}/mu.exec(read('go/settings.go'))![1]!
    expect([...go.matchAll(/^\t(\w+)\s+Null\[/gmu)].map((match) => match[1])).toEqual(
      settingFields.map((field) => field.go),
    )
    expect(go.split('\n').filter((line) => /^\t\w/u.test(line))).toHaveLength(declared.length)
    const rust = /^pub struct Settings \{\n([\s\S]*?)^\}/mu.exec(
      read('crates/pgsid/src/settings.rs'),
    )![1]!
    expect([...rust.matchAll(/^ {4}pub (\w+): Option</gmu)].map((match) => match[1])).toEqual(
      settingFields.map((field) => field.rust),
    )
  })

  it("writes every declared value into each target's constant", () => {
    const settings: DeclaredSettings = {
      regexCharacterProfile: { ranges: [65, 90, 97], cases: [65, 97] },
      serverEncoding: 'UTF8',
      arrayNulls: false,
      dateStyle: { format: 'ISO', order: 'DMY' },
      extraFloatDigits: -15,
      xpathPowerOfTenBits: ['3ff0000000000000'],
    }
    const input = { version: '0.4.0', settings, members: [] }
    expect(renderTypescriptBinding({ ...input, runtime: '@pgsid/runtime' })).toEqual({
      'settings.ts': `// Code generated by pgsid. DO NOT EDIT.
import { type pg, version } from "@pgsid/runtime";
const generatedFor: "0.4.0" = version;
if (generatedFor !== ("0.4.0" as string))
    throw new Error("pgsid: this code was generated by pgsid 0.4.0, and the runtime package beside it is " + String(version));
export const settings = {
    regexCharacterProfile: {
        ranges: [65, 90, 97],
        cases: [65, 97]
    },
    serverEncoding: "UTF8",
    arrayNulls: false,
    dateStyle: {
        format: "ISO",
        order: "DMY"
    },
    extraFloatDigits: -15,
    xpathPowerOfTenBits: ["3ff0000000000000"]
} as const satisfies pg.Settings;
`,
    })
    expect(renderGoBinding({ ...input, runtime: 'github.com/racinette/pgsid/go' })).toEqual({
      'settings.go': `// Code generated by pgsid. DO NOT EDIT.

package db

import pgsid "github.com/racinette/pgsid/go"

var Settings = declared()

const _ = pgsid.IsVersion0_4_0

func declared() pgsid.Settings {
	return pgsid.Settings{RegexCharacterProfile: pgsid.Null[pgsid.RegexCharacterProfile]{V: pgsid.RegexCharacterProfile{Ranges: []int32{65, 90, 97}, Cases: []int32{65, 97}}, Valid: true}, ServerEncoding: pgsid.Null[string]{V: "UTF8", Valid: true}, ArrayNulls: pgsid.Null[bool]{V: false, Valid: true}, DateStyle: pgsid.Null[pgsid.DateStyle]{V: pgsid.DateStyle{Format: "ISO", Order: "DMY"}, Valid: true}, ExtraFloatDigits: pgsid.Null[int32]{V: -15, Valid: true}, XPathPowerOfTenBits: pgsid.Null[[]string]{V: []string{"3ff0000000000000"}, Valid: true}}
}
`,
    })
    const rust = printRustItems(rustBindingItems({ ...input, runtime: ['', 'pgsid'] }))
    expect(rust).toContain('pub const SETTINGS: ::pgsid::Settings = ::pgsid::Settings {')
    expect(rust).toContain(
      'server_encoding: ::core::option::Option::Some(::std::borrow::Cow::Borrowed("UTF8")),',
    )
    expect(rust).toContain('array_nulls: ::core::option::Option::Some(false),')
    expect(rust).toContain('extra_float_digits: ::core::option::Option::Some(-15),')
    expect(rust).toContain('ranges: ::std::borrow::Cow::Borrowed(&[65, 90, 97]),')
    expect(rust).toContain('time_zone: ::core::option::Option::None,')
    expect(rust).toContain('const _: () = assert!(::pgsid::version_is("0.4.0"), ')
    // Every field is written, declared or not: the constant names no default.
    expect(rust.match(/^ {4}\w+: ::core::option::Option::/gmu)).toHaveLength(settingFields.length)
  })
})

const typescriptFixture = {
  'xml.ts': `import type { Settings } from "./pg.js";
import type * as pg from "./pg.js";
export function parseXml(settings: Settings, text: string): string { return text }
export const xmlIsDocument = (settings: pg.Settings, value: string): boolean => value.length > 0;
export function xmlText(value: string): string { return value }
export function settingsLast(value: string, settings: Settings): string { return value }
function hidden(settings: Settings): void {}
export class Xml { isDocument(settings: Settings): boolean { return true } private kept(settings: Settings): void {} text(): string { return "" } }
`,
}
const goFixture = `package pgsid

type Settings struct{}
type XML struct{ text string }
type hidden struct{}
type Null[T any] struct{ V T }

func ParseXML(settings Settings, text string) (XML, error) { return XML{text}, nil }
func (value XML) IsDocument(settings Settings) (bool, error) { return true, nil }
func (value *XML) Each(settings Settings, items []XML, by map[string]*Null[XML]) {}
func ParseEach[T any](settings Settings, items []T) Null[T] { return Null[T]{} }
func (value XML) String() string { return value.text }
func XMLText(value XML) string { return value.text }
func parseHidden(settings Settings) {}
func (value hidden) Read(settings Settings) {}
func SettingsLast(text string, settings Settings) {}
`
const rustFixture = `pub struct Xml(String);
impl Xml {
    pub fn document(settings: &Settings, text: &str) -> Result<Xml, SqlError> { todo!() }
    pub fn is_document(&self, settings: &Settings) -> Result<bool, ExpressionError> { todo!() }
    pub fn text(&self) -> &str { &self.0 }
    fn hidden(settings: &Settings) {}
}
pub fn settings_last(text: &str, settings: &Settings) {}
`
const fixtureDeclarations: BindingMemberDeclaration[] = [
  {
    name: 'parseXml',
    settings: ['xmlOption', 'serverEncoding'],
    decided: { serverEncoding: ['UTF8'], xmlOption: 'declared' },
    typescript: { module: 'xml' },
    go: { runtime: 'ParseXML', bound: 'ParseXML' },
    rust: { runtime: 'Xml::document', bound: 'xml_document' },
  },
  {
    name: 'xmlIsDocument',
    settings: ['serverEncoding'],
    typescript: { module: 'xml' },
    go: { runtime: 'XML.IsDocument', bound: 'XMLIsDocument' },
    rust: { runtime: 'Xml::is_document', bound: 'xml_is_document' },
  },
]

describe('the binding manifest', () => {
  it('is the one built from the packages as they are', () => {
    expect(read(`src/codegen/go/assets/${bindingManifestAsset}`)).toBe(builtBindingManifest())
  }, 120_000)

  it('lists no member the declarations lack, and no declaration a package lacks', () => {
    // The packages hold what the declarations name, and the declarations name nothing else.
    expect(bindingManifest().members.map((member) => member.name)).toEqual(
      [...bindingMemberDeclarations].map((item) => item.name).sort(),
    )
  })

  it('reads the functions and methods whose first parameter is the settings type', async () => {
    const typescript = typescriptSurface(typescriptFixture)
    expect(typescript).toEqual([
      { module: 'xml', name: 'Xml.isDocument' },
      { module: 'xml', name: 'parseXml' },
      { module: 'xml', name: 'xmlIsDocument' },
    ])
    const directory = await temporary()
    await writeFile(join(directory, 'xml.go'), goFixture)
    const go = goSurface(directory)
    expect(go).toEqual([
      {
        runtime: 'ParseEach',
        typeParameters: [{ name: 'T', type: 'any' }],
        parameters: [{ name: 'items', type: '[]T' }],
        results: ['pgsid.Null[T]'],
      },
      {
        runtime: 'ParseXML',
        typeParameters: [],
        parameters: [{ name: 'text', type: 'string' }],
        results: ['pgsid.XML', 'error'],
      },
      {
        runtime: 'XML.Each',
        typeParameters: [],
        receiver: { name: 'value', type: '*pgsid.XML' },
        parameters: [
          { name: 'items', type: '[]pgsid.XML' },
          { name: 'by', type: 'map[string]*pgsid.Null[pgsid.XML]' },
        ],
        results: [],
      },
      {
        runtime: 'XML.IsDocument',
        typeParameters: [],
        receiver: { name: 'value', type: 'pgsid.XML' },
        parameters: [],
        results: ['bool', 'error'],
      },
    ])
    const rust = rustSurface([rustFixture], 'pgsid')
    expect(rust.map((member) => member.path.join('::'))).toEqual([
      'Xml::document',
      'Xml::is_document',
    ])

    // The three targets hold the same members, each under the declared spelling.
    const members = (name: string) => (found: { name?: string; runtime?: string }) =>
      (found.name ?? found.runtime) !== name
    const surfaces = {
      typescript: typescript.filter(members('Xml.isDocument')),
      go: go.filter((found) => ['ParseXML', 'XML.IsDocument'].includes(found.runtime)),
      rust,
    }
    const manifest = assembleBindingManifest('0.4.0', fixtureDeclarations, surfaces)
    expect(manifest.members.map((member) => [member.name, member.settings])).toEqual([
      ['parseXml', ['serverEncoding', 'xmlOption']],
      ['xmlIsDocument', ['serverEncoding']],
    ])
    expect(manifest.members[1]!.go).toEqual({
      runtime: 'XML.IsDocument',
      bound: 'XMLIsDocument',
      typeParameters: [],
      receiver: { name: 'value', type: 'pgsid.XML' },
      parameters: [],
      results: ['bool', 'error'],
    })
    expect(manifest.members[1]!.rust).toEqual({
      runtime: ['Xml', 'is_document'],
      bound: 'xml_is_document',
      receiver: { kind: 'reference', type: { kind: 'path', path: ['pgsid', 'Xml'] } },
      parameters: [],
      result: {
        kind: 'path',
        path: ['Result'],
        generics: [
          { kind: 'path', path: ['bool'] },
          { kind: 'path', path: ['pgsid', 'ExpressionError'] },
        ],
      },
    })

    // A member one target has and another lacks, or one nothing declares, fails the build.
    expect(() =>
      assembleBindingManifest('0.4.0', fixtureDeclarations, { ...surfaces, go }),
    ).toThrow(
      /Go: ParseEach takes the settings and is not declared\n {2}Go: XML\.Each takes the settings and is not declared/u,
    )
    expect(() =>
      assembleBindingManifest('0.4.0', fixtureDeclarations, {
        ...surfaces,
        rust: rust.slice(0, 1),
      }),
    ).toThrow('Rust: Xml::is_document is declared and takes no settings in the package')
    expect(() => assembleBindingManifest('0.4.0', [], surfaces)).toThrow(
      'TypeScript: xml:parseXml takes the settings and is not declared',
    )

    // Every member of the manifest has a bound member in each target's binding.
    const input = { version: '0.4.0', settings: {}, members: manifest.members }
    const typescriptBinding = renderTypescriptBinding({
      ...input,
      runtime: '@pgsid/runtime',
    })
    const goBinding = renderGoBinding({ ...input, runtime: 'github.com/racinette/pgsid/go' })
    const rustBinding = printRustItems(rustBindingItems({ ...input, runtime: ['', 'pgsid'] }))
    for (const member of manifest.members) {
      expect(typescriptBinding['xml.ts']).toContain(`export function ${member.name}(`)
      expect(goBinding['bound.go']).toContain(`func ${member.go.bound}(`)
      expect(rustBinding).toContain(`pub fn ${member.rust.bound}(`)
    }
    expect(goBinding['bound.go']).toContain(`func XMLIsDocument(value pgsid.XML) (bool, error) {
	return value.IsDocument(Settings)
}`)
    expect(rustBinding).toContain(
      `pub fn xml_is_document(value: &::pgsid::Xml) -> Result<bool, ::pgsid::ExpressionError> {
    value.is_document(&SETTINGS)
}`,
    )
    expect(typescriptBinding['xml.ts']).toContain('export * from "@pgsid/runtime/xml";')
  }, 120_000)

  it('narrows a member only under the settings it is declared to decide by', () => {
    const [member] = assembleBindingManifest('0.4.0', fixtureDeclarations.slice(0, 1), {
      typescript: [{ module: 'xml', name: 'parseXml' }],
      go: [{ runtime: 'ParseXML', typeParameters: [], parameters: [], results: [] }],
      rust: [{ path: ['Xml', 'document'], parameters: [] }],
    }).members
    expect(memberDecides(member!, {})).toBe(false)
    expect(memberDecides(member!, { serverEncoding: 'UTF8' })).toBe(false)
    expect(memberDecides(member!, { serverEncoding: 'LATIN1', xmlOption: 'content' })).toBe(false)
    expect(memberDecides(member!, { serverEncoding: 'UTF8', xmlOption: 'content' })).toBe(true)
    expect(
      memberDecides({ ...member!, decided: undefined } as never, { serverEncoding: 'UTF8' }),
    ).toBe(false)
  })
})

describe("the packages' state", () => {
  const goFiles = (directory: string): string[] =>
    readdirSync(join(repository, directory))
      .filter((name) => name.endsWith('.go'))
      .map((name) => `${directory}/${name}`)
  // A package-level variable's names, from a `var name` line or a `var (` block.
  const goVariables = (source: string): string[] => [
    ...[...source.matchAll(/^var (\w+)/gmu)].map((match) => match[1]!),
    ...[...source.matchAll(/^var \(\n([\s\S]*?)^\)/gmu)].flatMap((block) =>
      [...block[1]!.matchAll(/^\t(\w+)/gmu)].map((match) => match[1]!),
    ),
  ]

  it('holds no settings and no registry of them in any target', () => {
    const settingsHeld = [
      ...['go', 'go/null']
        .flatMap(goFiles)
        .flatMap((path) =>
          /^var[^\n]*\bSettings\b|^\t\w+\s+(?:=\s*)?\*?Settings\b/mu.test(read(path)) ? [path] : [],
        ),
      ...readdirSync(join(repository, 'crates/pgsid/src')).flatMap((name) =>
        /^\s*(?:pub(?:\([a-z]+\))? )?static\b|thread_local!/mu.test(
          read(`crates/pgsid/src/${name}`),
        )
          ? [name]
          : [],
      ),
      ...['index.ts', 'pg.ts', 'version.ts'].flatMap((path) =>
        /^(?:export )?(?:let|var) /mu.test(read(`packages/runtime/src/${path}`)) ? [path] : [],
      ),
    ]
    expect(settingsHeld).toEqual([])
  })

  it('has the package-level variables it had, and no other', () => {
    // The Go value code's: the infinite values of four types, and the pgx type map that element
    // texts are written through, made on first use.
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
    // The Rust crates have no static item, so nothing in them outlives the value that holds it.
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
        expect(
          /^\s*(?:pub(?:\([a-z]+\))? )?static\b|thread_local!/mu.test(source),
          `${directory}/${entry.name}`,
        ).toBe(false)
      }
    // The TypeScript package's: a count the language runtime keeps of the lengths the engine
    // refused, and no other binding that is assigned again.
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
    expect(typescript).toEqual({ 'evaluator/langruntime/runtime.ts': ['engineLengthRefusals'] })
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
    expect(existsSync(join(root, 'generated/go/schema/pgsid/db/settings.go'))).toBe(true)
    expect(existsSync(join(root, 'generated/typescript/types/schema/pgsid/settings.ts'))).toBe(true)
    expect(readFileSync(join(root, 'generated/rust/schema/mod.rs'), 'utf8')).toContain(
      `assert!(::pgsid::version_is("${version}"), `,
    )
  }, 120_000)
})
