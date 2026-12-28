import type { PGlite } from '@electric-sql/pglite'
import type { Node } from 'libpg-query'
import { getStatements, parseSql } from '../ast.js'
import { DatabaseError, extractParseDiagnostic, type SqlDiagnostic } from '../errors.js'
import { tokenAtCharacter } from '../query-file.js'
import { extensionNameProblem } from './extension-name.js'

/** The file a project gives for an extension, as it was read. */
export interface ExtensionStubSource {
  readonly name: string
  readonly path: string
  readonly content: Buffer
}

interface ByteRange {
  readonly start: number
  readonly end: number
}

/** An extension made of a stub: its script, and what the file says of the extension itself. */
export interface ExtensionStub extends ExtensionStubSource {
  /** The file with what only describes the extension blanked, every other byte in its place. */
  readonly script: Buffer
  readonly version: string
  /** The schema the extension always has, or null where CREATE EXTENSION may choose one. */
  readonly schema: string | null
  readonly requires: readonly string[]
  /** The prefixes of the storage options the extension adds, such as `timescaledb`. */
  readonly optionPrefixes: readonly string[]
}

/** A stub that no extension can be made of, with the place in its file. */
export class ExtensionStubError extends Error {
  readonly diagnostics: readonly SqlDiagnostic[]
  constructor(
    readonly stub: ExtensionStubSource,
    diagnostic: SqlDiagnostic,
  ) {
    super(diagnostic.message)
    this.name = 'ExtensionStubError'
    this.diagnostics = [diagnostic]
  }
}

const unversioned = '1.0'

/**
 * Reads a stub. A stub is a script CREATE EXTENSION runs, with statements such a script may not hold
 * that tell of the extension itself: `CREATE EXTENSION` for each one it requires, and
 * `SET LOCAL pgsid.…` for the rest.
 */
export async function readExtensionStub(source: ExtensionStubSource): Promise<ExtensionStub> {
  const text = scriptText(source.content.toString('utf8'))
  let statements
  try {
    statements = getStatements(await parseSql(text), source.content)
  } catch (error) {
    throw new ExtensionStubError(source, await extractParseDiagnostic(error, 0, text))
  }
  const script = Buffer.from(source.content)
  let version = unversioned
  let schema: string | null = null
  const prefixes = new Set<string>()
  const requires = new Set<string>()
  for (const statement of statements) {
    const { stmt } = statement
    const range = { start: firstToken(source.content, statement.start), end: statement.end }
    const refuse = (message: string): never => {
      throw new ExtensionStubError(source, {
        message,
        code: undefined,
        severity: 'error',
        hint: undefined,
        detail: undefined,
        range,
        original: { source: 'internal', error: new Error(message) },
      })
    }
    if ('CreateExtensionStmt' in stmt) {
      const { extname = '' } = stmt.CreateExtensionStmt as { extname?: string }
      if (extname === source.name) refuse(`The stub of extension "${extname}" creates itself`)
      requires.add(extname)
    } else {
      const setting = pgsidSetting(stmt)
      if (setting === null) continue
      const { name } = setting
      const value = setting.value ?? refuse(`Setting pgsid.${name} of a stub takes one text`)
      if (name === 'option_prefixes')
        for (const prefix of value.split(',').map((item) => item.trim())) {
          if (prefix === 'toast')
            refuse(
              'Prefix "toast" of storage options is PostgreSQL\'s own, which no extension adds',
            )
          if (prefix) prefixes.add(prefix)
        }
      else if (name === 'extension_version') {
        if (extensionNameProblem(value) !== null)
          refuse(`${JSON.stringify(value)} is no version of an extension`)
        version = value
      } else if (name === 'extension_schema') schema = value
      else
        refuse(
          `A stub has no setting pgsid.${name}: it has pgsid.option_prefixes, pgsid.extension_schema and pgsid.extension_version`,
        )
    }
    blank(script, range.start, range.end)
  }
  return {
    ...source,
    script,
    version,
    schema,
    requires: [...requires],
    optionPrefixes: [...prefixes],
  }
}

/** Overwrites bytes with spaces, line breaks kept, so that every place after them stays its own. */
export const blank = (bytes: Buffer, start: number, end: number): void => {
  for (let at = start; at < end; at++)
    if (bytes[at] !== 0x0a && bytes[at] !== 0x0d) bytes[at] = 0x20
}

// The text as CREATE EXTENSION reads it, in as many bytes: psql's \echo lines are dropped, and the
// names of schemas put in for @extschema@ are names.
const scriptText = (text: string): string =>
  text
    .replace(/^\\echo.*$/gmu, (line) => ' '.repeat(Buffer.byteLength(line)))
    .replace(/@extschema(?::[^@\s]+)?@/gu, (name) => name.replaceAll(/[^A-Za-z0-9_]/gu, '_'))

// A statement begins where the one before it ended, with the space and comments between them.
const firstToken = (content: Buffer, start: number): number => {
  const text = content.subarray(start).toString('utf8')
  let at = 0
  for (;;) {
    const skipped = /^(?:\s+|--[^\n]*)/u.exec(text.slice(at))?.[0].length ?? blockComment(text, at)
    if (skipped === 0) return start + Buffer.byteLength(text.slice(0, at))
    at += skipped
  }
}

// PostgreSQL's block comments nest.
const blockComment = (text: string, start: number): number => {
  if (!text.startsWith('/*', start)) return 0
  let depth = 0
  for (const match of text.slice(start).matchAll(/\/\*|\*\//gu)) {
    depth += match[0] === '/*' ? 1 : -1
    if (depth === 0) return match.index + 2
  }
  return 0
}

const pgsidSetting = (stmt: Node): { name: string; value: string | null } | null => {
  if (!('VariableSetStmt' in stmt)) return null
  const set = stmt.VariableSetStmt as { kind?: string; name?: string; args?: unknown[] }
  if (!set.name?.startsWith('pgsid.')) return null
  const args = (set.args ?? []) as { A_Const?: { sval?: { sval?: string } } }[]
  const text = args[0]?.A_Const?.sval
  return {
    name: set.name.slice('pgsid.'.length),
    value: set.kind === 'VAR_SET_VALUE' && args.length === 1 && text ? (text.sval ?? '') : null,
  }
}

export const quoteIdentifier = (name: string): string => `"${name.replaceAll('"', '""')}"`
export const quoteLiteral = (value: string): string => `'${value.replaceAll("'", "''")}'`

/**
 * Puts the stubs where a server keeps its extensions' files, so that everything PostgreSQL does with
 * an extension it does with them. An extension the server has files of already is replaced.
 *
 * A server has a script for each version of an extension, and a stub is one file, so it stands for
 * every version the migrations name, and an update between two of them changes the version alone.
 */
export async function installExtensionStubs(
  pg: PGlite,
  stubs: readonly ExtensionStub[],
  migrations: readonly Buffer[],
): Promise<void> {
  if (stubs.length === 0) return
  const { rows } = await pg.query<{ directory: string }>(
    `SELECT setting || '/extension' AS directory FROM pg_catalog.pg_config WHERE name = 'SHAREDIR'`,
  )
  const directory = rows[0]!.directory
  const files = pg.Module.FS
  const named = namedVersions(migrations)
  for (const stub of stubs) {
    const control = [
      `default_version = ${quoteLiteral(stub.version)}`,
      `relocatable = ${stub.schema === null && !stub.script.includes('@extschema')}`,
      ...(stub.schema === null ? [] : [`schema = ${quoteLiteral(stub.schema)}`]),
      ...(stub.requires.length === 0
        ? []
        : [`requires = ${quoteLiteral(stub.requires.map(quoteIdentifier).join(', '))}`]),
      // A migration may create it as a role that is no superuser, as a hosting service lets it.
      'trusted = true',
    ]
    files.writeFile(`${directory}/${stub.name}.control`, `${control.join('\n')}\n`)
    const versions = [...new Set([stub.version, ...named])]
    for (const version of versions) {
      files.writeFile(`${directory}/${stub.name}--${version}.sql`, stub.script)
      for (const target of versions)
        if (target !== version)
          files.writeFile(`${directory}/${stub.name}--${version}--${target}.sql`, '')
    }
  }
}

// The versions the migrations name after VERSION and UPDATE TO, wherever the words stand: a
// procedure may hold the statement.
const namedVersions = (migrations: readonly Buffer[]): readonly string[] => [
  ...new Set(
    migrations.flatMap((content) =>
      [
        ...content
          .toString('utf8')
          .matchAll(/\b(?:version|update\s+to)\s+(?:'+([^'\n]+)'|"([^"\n]+)"|([\w.]+))/giu),
      ]
        .map((match) => match[1] ?? match[2] ?? match[3]!)
        .filter((version) => extensionNameProblem(version) === null),
    ),
  ),
]

/**
 * Where in its file a stub is refused, for an error met while CREATE EXTENSION ran one's script, or
 * null for any other error.
 */
export async function stubFailure(
  error: unknown,
  stubs: readonly ExtensionStub[],
): Promise<{ stub: ExtensionStub; range: ByteRange } | null> {
  if (!(error instanceof DatabaseError)) return null
  const found = /^extension script file "(.+?)--[^"]*", near line (\d+)$/mu.exec(error.where ?? '')
  const stub = found && stubs.find((item) => item.name === found[1])
  if (!stub) return null
  const line = Number(found[2])
  const text = stub.script.toString('utf8')
  const lines = text.split('\n')
  const lineStart = lines.slice(0, line - 1).reduce((length, item) => length + item.length + 1, 0)
  const statement = error.internalQuery ?? ''
  const position = Number(error.internalPosition)
  if (statement && position > 0) {
    const ahead = text.indexOf(statement, lineStart)
    const at = ahead >= 0 ? ahead : text.lastIndexOf(statement, lineStart)
    if (at >= 0) {
      // The server subtracts the bytes before the statement from a place it counted in characters of the whole
      // script, so after a longer character the statement it names may be an earlier one.
      const character = position - 1 + Buffer.byteLength(text.slice(0, at))
      return { stub, range: await tokenAtCharacter(text, character) }
    }
  }
  const start = Buffer.byteLength(text.slice(0, lineStart))
  return { stub, range: { start, end: start + Buffer.byteLength(lines[line - 1] ?? '') } }
}
