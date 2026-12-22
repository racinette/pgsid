import { readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join, sep } from 'node:path'
import ts from 'typescript'
import type { Settings } from '../../packages/runtime/src/settings.js'
import * as runtimeSettings from '../../packages/runtime/src/settings.js'
import { printRustItems } from '../../src/codegen/rust/ast.js'
import { rustSettingsItems } from '../../src/codegen/rust/settings.js'
import { renderGoSchemaCheckArtifacts as renderGo } from '../../src/codegen/go/sql/catalog-checks.js'
import { renderGoSchemaArtifacts as renderGoSchema } from '../../src/codegen/go/schema.js'
import { renderGoSettings } from '../../src/codegen/go/settings.js'
import type { CheckExecutionContext } from '../../src/codegen/shared/check-rust-evaluator.js'
import {
  declaredSettings,
  settingFields,
  type DeclaredSettings,
} from '../../src/codegen/shared/settings.js'
import { renderTypescriptSchemaCheckArtifacts as renderTypescript } from '../../src/codegen/typescript/sql/catalog-checks.js'
import { findConfigPath, loadConfig } from '../../src/config/loader.js'
import { buildProject as build } from '../../src/project-runtime.js'

// Suites that ask what a check decides under given settings call a project's validators with the
// row alone. These give the validators the settings a suite declares: each function a project
// calls that takes settings has them where the caller gives none. Its body, and every setting it
// passes on, stay as generated.

/** The runtime's settings of the values a project declares. */
export const settingsOf = (declared: CheckExecutionContext = {}): Settings =>
  Object.fromEntries(
    declaredSettings(plain(declared)).map(({ field, value }) => [
      field.name,
      (runtimeSettings as unknown as Record<string, { must: (value: unknown) => unknown }>)[
        field.name
      ]!.must(
        field.shape.kind === 'words'
          ? (value as readonly string[]).map((word) => BigInt(`0x${word}`))
          : value,
      ),
    ]),
  )

const plain = ({ rowOrder: _, ...settings }: CheckExecutionContext): DeclaredSettings =>
  settings as DeclaredSettings

const typescriptValue = (declared: CheckExecutionContext): string =>
  `{ ${declaredSettings(plain(declared))
    .map(
      ({ field, value }) =>
        `${field.name}: _declared.${field.name}.must(${
          field.shape.kind === 'words'
            ? `[${(value as readonly string[]).map((word) => `0x${word}n`).join(', ')}]`
            : JSON.stringify(value)
        })`,
    )
    .join(', ')} }`

const marker = '// The settings declared for these checks: '

/** The settings `declareTypescript` gave a checks module. */
export const declaredIn = (source: string): Settings => {
  const line = source.split('\n').find((item) => item.startsWith(marker))
  return line ? settingsOf(JSON.parse(line.slice(marker.length)) as CheckExecutionContext) : {}
}

const takesSettings = (statement: ts.Statement): statement is ts.FunctionDeclaration =>
  ts.isFunctionDeclaration(statement) &&
  /^(?:evaluate|validate|with)[A-Z]/u.test(statement.name?.text ?? '') &&
  statement.parameters[0]?.name.getText() === 'settings' &&
  statement.parameters[0].type?.getText() === '_CheckSettings'

/**
 * TypeScript modules whose validators take the settings last, and where none are given, as
 * declared; each call of one among the modules gives them so.
 */
export function declareTypescript(
  sources: ReadonlyMap<string, string>,
  declared: CheckExecutionContext,
): Map<string, string> {
  const files = [...sources].map(
    ([path, text]) =>
      [path, ts.createSourceFile(path, text, ts.ScriptTarget.ES2022, true)] as const,
  )
  const declaredBy = new Map(
    files.map(([path, file]) => [
      path,
      // The queries' own module is given them by each query.
      new Set(
        path.endsWith(join('pgsid', 'checks.ts'))
          ? []
          : file.statements.flatMap((item) => (takesSettings(item) ? [item.name!.text] : [])),
      ),
    ]),
  )
  return new Map(
    files.map(([path, file]) => {
      const edits: { start: number; end: number; text: string }[] = []
      const last = (nodes: ts.NodeArray<ts.Node>, given: string) => {
        const next = nodes[1]
        edits.push({
          start: nodes[0]!.getStart(),
          end: next ? next.getStart() : nodes.end,
          text: '',
        })
        edits.push({ start: nodes.end, end: nodes.end, text: `${next ? ', ' : ''}${given}` })
      }
      let declares = false
      const own = declaredBy.get(path)!
      const imported = new Map<string, ReadonlySet<string>>()
      for (const item of file.statements) {
        if (!ts.isImportDeclaration(item) || !ts.isStringLiteral(item.moduleSpecifier)) continue
        const module = declaredBy.get(
          join(dirname(path), item.moduleSpecifier.text.replace(/\.js$/u, '.ts')),
        )
        const bindings = item.importClause?.namedBindings
        if (!module || !bindings) continue
        if (ts.isNamespaceImport(bindings)) imported.set(bindings.name.text, module)
        else
          for (const { name, propertyName } of bindings.elements)
            if (module.has((propertyName ?? name).text)) imported.set(name.text, module)
      }
      const called = (callee: ts.Expression): boolean =>
        ts.isPropertyAccessExpression(callee)
          ? imported.get(callee.expression.getText())?.has(callee.name.text) === true
          : own.has(callee.getText()) || imported.has(callee.getText())
      const visit = (node: ts.Node): void => {
        if (ts.isStatement(node) && takesSettings(node) && own.has(node.name!.text)) {
          declares = true
          last(node.parameters, `${node.parameters[0]!.getText()} = _declaredSettings`)
        }
        if (ts.isCallExpression(node) && called(node.expression))
          last(node.arguments, node.arguments[0]!.getText())
        ts.forEachChild(node, visit)
      }
      visit(file)
      let text = file.text
      for (const edit of edits.sort(
        (left, right) => right.start - left.start || right.end - left.end,
      ))
        text = text.slice(0, edit.start) + edit.text + text.slice(edit.end)
      return [
        path,
        declares
          ? `${text}
import * as _declared from '@pgsid/runtime/settings'
import type { Settings as _DeclaredSettings } from '@pgsid/runtime/settings'
${marker}${JSON.stringify(plain(declared))}
const _declaredSettings: _DeclaredSettings = ${typescriptValue(declared)}
`
          : text,
      ]
    }),
  )
}

/** The settings as a Go expression, and the declarations it names. */
export const goDeclared = (
  declared: CheckExecutionContext,
): { value: string; functions: string } => {
  const settings = plain(declared)
  const source = renderGoSettings({ settings, runtime: 'pgsid' })
  const functions = source
    .slice(source.search(/^(?:const|func) /mu))
    .replace(/^(const|func) (\w+)/gmu, '$1 declared$2')
  const fields = declaredSettings(settings).map(({ field }) => {
    const made = new RegExp(`^func ${field.go}\\(`, 'mu').test(source)
    return `${field.go}: pgsid.Null[pgsid.${field.go}]{V: declared${field.go}${made ? '()' : ''}, Valid: true}`
  })
  return {
    value: `pgsid.Settings{${fields.join(', ')}}`,
    functions: fields.length ? functions : '',
  }
}

const goValidators = (source: string): string[] =>
  [...source.matchAll(/^func ((?:validate|evaluate)\w+)\(settings pgsid\.Settings/gimu)].map(
    (match) => match[1]!,
  )

// The queries hand the embedded validators over as functions of the settings.
const goHandedOver = (source: string): string =>
  [...source.matchAll(/^func ((?:Validate|Evaluate)\w+)\(settings pgsid\.Settings, (.*)\{$/gmu)]
    .map(
      ([, name, rest]) =>
        `\nfunc ${name}Given(_ pgsid.Settings, ${rest}{\n\treturn ${name}(${rest!.split(' ')[0]})\n}\n`,
    )
    .join('')

/** A Go check file whose validators use the declared settings in place of a parameter. */
export function declareGo(
  source: string,
  declared: CheckExecutionContext,
  names: readonly string[] = goValidators(source),
): string {
  if (!names.length) return source
  const named = `\\b(${names.join('|')})\\(`
  const { value, functions } = goDeclared(declared)
  const given = source
    .replace(
      new RegExp(`^(func ${named}settings pgsid\\.Settings.*\\{)$`, 'gmu'),
      '$1\n\tsettings := declaredSettings()\n\t_ = settings',
    )
    .replace(new RegExp(`${named}(?:q\\.)?settings(?: pgsid\\.Settings)?(?:, )?`, 'gu'), '$1(')
  return given.includes('declaredSettings()')
    ? `${given}
func declaredSettings() pgsid.Settings { return ${value} }

${functions}`
    : given
}

// Query functions over what a suite sends queries through, with the settings declared.
const declareTypescriptQueries = (source: string, declared: CheckExecutionContext): string =>
  `${source
    .replace(/\bdb: pgsid\.Connection\b/gu, 'db: pgsid.Queryable')
    .replace(/\bdb\.settings\b/gu, '_declaredSettings')}
import * as _declared from '@pgsid/runtime/settings'
import type { Settings as _DeclaredSettings } from '@pgsid/runtime/settings'
export const _declaredSettings: _DeclaredSettings = ${typescriptValue(declared)}
`

// The query package's constructor, over what a suite sends queries through, with the settings
// declared.
const declareGoQueries = (source: string, declared: CheckExecutionContext): string => {
  const { value, functions } = goDeclared(declared)
  return `${source
    .replace('import (', 'import (\n\t"example.com/pgsidtest"')
    .replace(
      /^func New\(conn \*pgsid\.Connection\) \*Queries \{$/mu,
      `func New(db pgsid.DBTX) *Queries {\n\tconn := pgsidtest.Connection(db, ${value})`,
    )}
${functions}`
}

/** A Rust schema module whose public functions use the declared settings in place of a parameter. */
const declareRust = (source: string, module: string): string =>
  source
    .replace(
      /^( *)(pub fn \w+\()((?:&self, )?)settings: &::pgsid::Settings(?:, )?(.*\{)$/gmu,
      (_, indent: string, name: string, self: string, rest: string) =>
        `${indent}${name}${rest.startsWith(')') ? self.replace(', ', '') : self}${rest}\n${indent}    let settings = ${module}::declared_settings();\n${indent}    let _ = settings;`,
    )
    .replace(/Self::check_value\(settings, /gu, 'Self::check_value(')
    .replace(/self\.evaluate_checks\(settings\)/gu, 'self.evaluate_checks()')

/** The Rust function that gives the settings. */
export const rustDeclaration = (declared: CheckExecutionContext): string => {
  const items = rustSettingsItems({ settings: plain(declared), runtime: ['', 'pgsid'] })
  const fields = declaredSettings(plain(declared)).map(
    ({ field }) => `${field.rust.toLowerCase()}: Some(${field.rust})`,
  )
  return `
pub fn declared_settings() -> &'static ::pgsid::Settings {
    static DECLARED: ::std::sync::OnceLock<::pgsid::Settings> = ::std::sync::OnceLock::new();
    DECLARED.get_or_init(|| {
        ${printRustItems(items)}
        ::pgsid::Settings { ${fields.join(', ')}${fields.length === settingFields.length ? ', strict: false' : `${fields.length ? ', ' : ''}..::core::default::Default::default()`} }
    })
}
`
}

type TypescriptArguments = Parameters<typeof renderTypescript>

/** The TypeScript checks of a schema, whose validators have the settings declared. */
export function renderTypescriptSchemaCheckArtifacts(
  tables: TypescriptArguments[0],
  domains?: TypescriptArguments[1],
  selectedDomains?: TypescriptArguments[2],
  options: Omit<NonNullable<TypescriptArguments[3]>, 'executionContext'> & {
    readonly executionContext?: CheckExecutionContext | undefined
  } = {},
): ReturnType<typeof renderTypescript> {
  const { executionContext = {}, ...rest } = options
  const { rowOrder } = executionContext
  const artifacts = renderTypescript(tables, domains, selectedDomains, {
    ...rest,
    ...(rowOrder === undefined ? {} : { executionContext: { rowOrder } }),
  })
  const checks = declareTypescript(
    new Map([['checks.ts', artifacts.checks]]),
    executionContext,
  ).get('checks.ts')!
  // The other artifacts are made as they are read.
  return Object.create(artifacts, {
    checks: { value: checks, enumerable: true },
  }) as typeof artifacts
}

/** The Go checks of a schema, whose validators have the settings the configuration declares. */
export function renderGoSchemaCheckArtifacts(
  ...args: Parameters<typeof renderGo>
): ReturnType<typeof renderGo> {
  const artifacts = renderGo(...args)
  return Object.create(artifacts, {
    checks: {
      value: declareGo(artifacts.checks, args[5].sql.codegen?.checks ?? {}),
      enumerable: true,
    },
  }) as typeof artifacts
}

/** The Go schema packages, whose validators have the settings the configuration declares. */
export function renderGoSchemaArtifacts(
  ...args: Parameters<typeof renderGoSchema>
): ReturnType<typeof renderGoSchema> {
  const { artifacts, ...rest } = renderGoSchema(...args)
  const validators = artifacts.flatMap(({ content }) => goValidators(content))
  return {
    ...rest,
    artifacts: artifacts.map((artifact) => ({
      ...artifact,
      content: declareGo(artifact.content, args[1].sql.codegen?.checks ?? {}, validators),
    })),
  }
}

/**
 * Builds a project and gives its validators, and the Go constructor of its queries, the settings
 * its configuration declares.
 */
export async function buildProject(
  ...args: Parameters<typeof build>
): Promise<Awaited<ReturnType<typeof build>>> {
  const update = await build(...args)
  const root = args[0]?.baseDirectory ?? dirname(args[0]!.configPath!)
  const config = loadConfig({ configPath: args[0]?.configPath ?? findConfigPath(root) })
  await declareGenerated(root, config.sql.codegen?.checks ?? {})
  return update
}

export async function declareGenerated(
  root: string,
  declared: CheckExecutionContext,
): Promise<void> {
  const paths = (await readdir(root, { recursive: true, withFileTypes: true }))
    .filter((item) => item.isFile() && !item.parentPath.split(sep).includes('node_modules'))
    .map((item) => join(item.parentPath, item.name))
  const typescript = new Map<string, string>()
  const validators = (
    await Promise.all(
      paths.filter((path) => path.endsWith('.go')).map((path) => readFile(path, 'utf8')),
    )
  ).flatMap(goValidators)
  for (const path of paths) {
    if (!/\.(?:ts|go|rs)$/u.test(path)) continue
    const source = await readFile(path, 'utf8')
    if (!source.includes('generated by pgsid')) continue
    let given = source
    if (path.endsWith('.ts')) {
      if (source.includes('db: pgsid.Connection')) {
        typescript.set(path, declareTypescriptQueries(source, declared))
        continue
      }
      if (source.includes('_CheckSettings') || /\bevaluate[A-Z]\w*\(/u.test(source))
        typescript.set(path, source)
      continue
    }
    if (path.endsWith('.go'))
      given = declareGo(
        source.includes('func New(conn *pgsid.Connection) *Queries')
          ? declareGoQueries(source, declared)
          : source,
        declared,
        validators,
      )
        .replace(/\bpgsidcheck\.((?:Validate|Evaluate)\w+)\b(?!\()/gu, (handed, name: string) =>
          validators.includes(name) ? `${handed}Given` : handed,
        )
        .concat(source.includes('func ReadCheckParameter[') ? goHandedOver(source) : '')
    else if (path.endsWith(`${sep}pgsid${sep}checks.rs`)) given = source + rustDeclaration(declared)
    // An expression's function says which settings it reads, and is given them.
    else if (!path.includes(`${sep}pgsid${sep}`) && !source.includes('/// Reads the settings '))
      given = declareRust(source, 'super::pgsid::checks')
    if (given !== source) await writeFile(path, given)
  }
  for (const [path, source] of declareTypescript(typescript, declared))
    await writeFile(path, source)
}
