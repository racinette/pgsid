import fg from 'fast-glob'
import { readdir } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { Config, MigrationSource } from './config/schema.js'

export type MigrationTool = MigrationSource['tool']

export interface DiscoveredMigrationFile {
  path: string
  absolutePath: string
  index: number
  tool: MigrationTool
}

export interface DiscoverMigrationFilesOptions {
  baseDirectory?: string
}

export class MigrationDiscoveryError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MigrationDiscoveryError'
  }
}

export async function discoverMigrationFiles(
  config: Pick<Config, 'migrations'>,
  options: DiscoverMigrationFilesOptions = {},
): Promise<readonly DiscoveredMigrationFile[]> {
  const baseDirectory = resolve(options.baseDirectory ?? process.cwd())
  const discovered: DiscoveredMigrationFile[] = []
  const owners = new Map<string, string>()
  for (const source of config.migrations) {
    const label = sourceLabel(source)
    for (const absolutePath of await sourceFiles(source, baseDirectory)) {
      const path = displayPath(baseDirectory, absolutePath)
      const owner = owners.get(absolutePath)
      if (owner) {
        throw new MigrationDiscoveryError(
          `Migration sources ${owner} and ${label} both include ${JSON.stringify(path)}`,
        )
      }
      owners.set(absolutePath, label)
      discovered.push({ path, absolutePath, index: discovered.length, tool: source.tool })
    }
  }
  return discovered
}

// The directories a source's files are read from, each only its own entries deep; a `sql` source
// is read by its globs instead.
export const migrationDirectories = (source: MigrationSource, baseDirectory: string): string[] =>
  source.tool === 'sql'
    ? []
    : (Array.isArray(source.dir) ? source.dir : [source.dir]).map((dir) =>
        resolve(baseDirectory, dir),
      )

const sourceLabel = (source: MigrationSource): string =>
  source.tool === 'sql'
    ? `sql ${JSON.stringify(source.paths)}`
    : `${source.tool} ${JSON.stringify(source.dir)}`

const sourceFiles = async (
  source: MigrationSource,
  baseDirectory: string,
): Promise<readonly string[]> => {
  if (source.tool === 'sql') return globFiles(source.paths, baseDirectory)
  const directories = migrationDirectories(source, baseDirectory)
  const listed = await Promise.all(
    directories.map(async (directory) => ({ directory, names: await fileNames(directory) })),
  )
  const files = toolFiles(source.tool, listed)
  if (!files.length) {
    throw new MigrationDiscoveryError(
      `Migration directory ${sourceLabel(source)} holds no ${source.tool} migrations`,
    )
  }
  return files
}

/** The files that declare what a database has beside what the migrations make, in order. */
export const discoverSchemaStubs = async (
  config: Config,
  baseDirectory: string,
): Promise<readonly { readonly path: string; readonly absolutePath: string }[]> =>
  config.stubs.schema.length === 0
    ? []
    : (await globFiles(config.stubs.schema, baseDirectory, 'stubs.schema entry')).map(
        (absolutePath) => ({ absolutePath, path: displayPath(baseDirectory, absolutePath) }),
      )

const globFiles = async (
  paths: readonly string[],
  baseDirectory: string,
  of = 'Migration source',
): Promise<readonly string[]> => {
  const exclusions = paths.filter((entry) => entry.startsWith('!'))
  const entries = paths.filter((entry) => !entry.startsWith('!'))
  if (!entries.length)
    throw new MigrationDiscoveryError(`${of} ${JSON.stringify(paths)} names no files`)
  const files: string[] = []
  for (const entry of entries) {
    const found = await fg([entry, ...exclusions], {
      cwd: baseDirectory,
      absolute: true,
      onlyFiles: true,
      unique: true,
      dot: true,
      followSymbolicLinks: false,
    })
    if (!found.length) {
      throw new MigrationDiscoveryError(`${of} ${JSON.stringify(entry)} matched no files`)
    }
    const matches = found
      .map((match) => {
        const absolutePath = resolve(match)
        return { absolutePath, path: displayPath(baseDirectory, absolutePath) }
      })
      .sort(
        (left, right) =>
          compareMigrationPaths(left.path, right.path) || compareText(left.path, right.path),
      )
    const seen = new Set(files)
    for (const { absolutePath, path } of matches) {
      if (seen.has(absolutePath)) {
        throw new MigrationDiscoveryError(
          `${of}s ${JSON.stringify(paths)} include ${JSON.stringify(path)} twice`,
        )
      }
      files.push(absolutePath)
    }
  }
  return files
}

// The names of a directory's entries that are not directories, as the tools list them.
const fileNames = async (directory: string): Promise<readonly string[]> => {
  try {
    const entries = await readdir(directory, { withFileTypes: true })
    return entries.filter((entry) => !entry.isDirectory()).map((entry) => entry.name)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new MigrationDiscoveryError(
        `Migration directory ${JSON.stringify(directory)} does not exist`,
      )
    }
    throw error
  }
}

interface Listed {
  directory: string
  names: readonly string[]
}

// The migrations each tool applies, in its order.
const toolFiles = (tool: Exclude<MigrationTool, 'sql'>, listed: readonly Listed[]): string[] => {
  switch (tool) {
    case 'golang-migrate':
      return golangMigrateFiles(listed[0]!)
    case 'goose':
      return gooseFiles(listed[0]!)
    case 'dbmate':
      return dbmateFiles(listed)
    case 'sql-migrate':
      return sqlMigrateFiles(listed[0]!)
    case 'tern':
      return ternFiles(listed[0]!)
  }
}

const INT64_MAX = 2n ** 63n - 1n
const UINT64_MAX = 2n ** 64n - 1n
const INT32_MAX = 2n ** 31n - 1n

const byVersion = (left: { version: bigint }, right: { version: bigint }): number =>
  left.version < right.version ? -1 : left.version > right.version ? 1 : 0

// `<version>_<title>.up.<ext>` and its `.down.` twin; a name of another shape, or a version past
// an unsigned 64-bit integer, is not a migration to it.
const golangMigrateName = /^([0-9]+)_(.*)\.(down|up)\.(.*)$/u

const golangMigrateFiles = ({ directory, names }: Listed): string[] => {
  const ups = new Map<bigint, string>()
  for (const name of names) {
    const match = golangMigrateName.exec(name)
    if (!match || match[3] !== 'up') continue
    const version = BigInt(match[1]!)
    if (version > UINT64_MAX) continue
    const existing = ups.get(version)
    if (existing !== undefined) {
      throw new MigrationDiscoveryError(
        `golang-migrate migrations ${JSON.stringify(existing)} and ${JSON.stringify(name)} in ${JSON.stringify(directory)} share version ${version}`,
      )
    }
    ups.set(version, name)
  }
  return [...ups]
    .map(([version, name]) => ({ version, name }))
    .sort(byVersion)
    .map(({ name }) => join(directory, name))
}

// goose reads every `*.sql` file and every `*.go` file but tests as a migration whose name starts
// with a positive 64-bit version and an underscore. A SQL file of another name stops it; a Go file
// of another name is a helper it skips.
const gooseVersion = (name: string): bigint | undefined => {
  const separator = name.indexOf('_')
  if (separator < 0) return undefined
  const digits = /^[+-]?[0-9]+$/u.exec(name.slice(0, separator))?.[0]
  if (digits === undefined) return undefined
  const version = BigInt(digits)
  return version >= 1n && version <= INT64_MAX ? version : undefined
}

const gooseFiles = ({ directory, names }: Listed): string[] => {
  const versions = new Map<bigint, string>()
  const files: { version: bigint; name: string }[] = []
  for (const name of names) {
    const sql = name.endsWith('.sql')
    if (!sql && (!name.endsWith('.go') || name.endsWith('_test.go'))) continue
    const version = gooseVersion(name)
    if (version === undefined) {
      if (!sql) continue
      throw new MigrationDiscoveryError(
        `goose cannot read a version from ${JSON.stringify(join(directory, name))}: its name must start with a positive number and an underscore`,
      )
    }
    if (!sql) {
      throw new MigrationDiscoveryError(
        `${JSON.stringify(join(directory, name))} is a goose migration written in Go, which pgsid cannot apply`,
      )
    }
    const existing = versions.get(version)
    if (existing !== undefined) {
      throw new MigrationDiscoveryError(
        `goose migrations ${JSON.stringify(existing)} and ${JSON.stringify(name)} in ${JSON.stringify(directory)} share version ${version}`,
      )
    }
    versions.set(version, name)
    files.push({ version, name })
  }
  return files.sort(byVersion).map(({ name }) => join(directory, name))
}

// dbmate takes every `<digits>….sql` file of its directories, the digits its version, and applies
// them in byte order of their names, whichever directory holds them.
const dbmateName = /^([0-9]+).*\.sql$/u

const dbmateFiles = (listed: readonly Listed[]): string[] => {
  const versions = new Map<string, string>()
  const files: { name: string; path: string }[] = []
  for (const { directory, names } of listed) {
    for (const name of names) {
      const version = dbmateName.exec(name)?.[1]
      if (version === undefined) continue
      const path = join(directory, name)
      const existing = versions.get(version)
      if (existing !== undefined) {
        throw new MigrationDiscoveryError(
          `dbmate migrations ${JSON.stringify(existing)} and ${JSON.stringify(path)} share version ${version}`,
        )
      }
      versions.set(version, path)
      files.push({ name, path })
    }
  }
  return files
    .sort((left, right) => Buffer.compare(Buffer.from(left.name), Buffer.from(right.name)))
    .map(({ path }) => path)
}

// sql-migrate takes every `*.sql` file. Names with a leading number come first, by that number,
// then the rest; names that tie compare by their bytes.
const sqlMigrateFiles = ({ directory, names }: Listed): string[] => {
  const files = names
    .filter((name) => name.endsWith('.sql'))
    .map((name) => {
      const digits = /^([0-9]+)/u.exec(name)?.[1]
      const version = digits === undefined ? undefined : BigInt(digits)
      if (version !== undefined && version > INT64_MAX) {
        throw new MigrationDiscoveryError(
          `sql-migrate cannot read the number ${digits} that ${JSON.stringify(join(directory, name))} starts with: it exceeds a 64-bit integer`,
        )
      }
      return { name, version }
    })
  return files
    .sort((left, right) => {
      if (left.version !== undefined && right.version !== undefined) {
        if (left.version !== right.version) return left.version < right.version ? -1 : 1
      } else if (left.version !== undefined) return -1
      else if (right.version !== undefined) return 1
      return Buffer.compare(Buffer.from(left.name), Buffer.from(right.name))
    })
    .map(({ name }) => join(directory, name))
}

// tern numbers its migrations `1_….sql` upward without a gap, and applies them by number.
const ternName = /^([0-9]+)_.+\.sql$/u

const ternFiles = ({ directory, names }: Listed): string[] => {
  const numbered: (string | undefined)[] = []
  for (const name of names) {
    const digits = ternName.exec(name)?.[1]
    if (digits === undefined) continue
    const number = BigInt(digits)
    if (number < 1n || number > INT32_MAX) {
      throw new MigrationDiscoveryError(
        `tern cannot number ${JSON.stringify(join(directory, name))}: its number must be from 1 to ${INT32_MAX}`,
      )
    }
    const index = Number(number) - 1
    if (numbered[index] !== undefined) {
      throw new MigrationDiscoveryError(
        `tern migrations ${JSON.stringify(numbered[index])} and ${JSON.stringify(name)} in ${JSON.stringify(directory)} share number ${number}`,
      )
    }
    numbered[index] = name
  }
  const files: string[] = []
  for (let index = 0; index < numbered.length; index++) {
    const name = numbered[index]
    if (name === undefined) {
      throw new MigrationDiscoveryError(
        `tern migrations in ${JSON.stringify(directory)} skip number ${index + 1}`,
      )
    }
    files.push(join(directory, name))
  }
  return files
}

// The part of a migration its tool applies to set the schema up. Every other byte but a line break
// becomes a space, so that a position in the result is the same line and column in the file.
export function migrationUpSection(tool: MigrationTool, content: Buffer, path: string): Buffer {
  switch (tool) {
    case 'sql':
    case 'golang-migrate':
      return content
    case 'goose':
      return gooseUpSection(content, path)
    case 'dbmate':
      return dbmateUpSection(content, path)
    case 'sql-migrate':
      return sqlMigrateUpSection(content, path)
    case 'tern':
      return ternUpSection(content, path)
  }
}

interface Line {
  start: number
  end: number
  // The line as the tools' line scanners give it: without its line feed or a carriage return
  // before it.
  text: string
}

const lines = (content: Buffer): Line[] => {
  const result: Line[] = []
  let start = 0
  while (start < content.length) {
    const newline = content.indexOf(0x0a, start)
    const end = newline < 0 ? content.length : newline + 1
    let textEnd = newline < 0 ? content.length : newline
    if (textEnd > start && content[textEnd - 1] === 0x0d) textEnd--
    result.push({ start, end, text: content.toString('utf8', start, textEnd) })
    start = end
  }
  return result
}

const blankOutside = (content: Buffer, kept: readonly (readonly [number, number])[]): Buffer => {
  const result = Buffer.from(content)
  let position = 0
  for (const [start, end] of [...kept, [content.length, content.length] as const]) {
    for (let index = position; index < start; index++) {
      if (result[index] !== 0x0a && result[index] !== 0x0d) result[index] = 0x20
    }
    position = Math.max(position, end)
  }
  return result
}

// The characters Go's unicode.IsSpace holds, by which strings.TrimSpace and strings.Fields cut.
// Unlike String.prototype.trim they leave a byte order mark.
const goUnicodeSpace =
  '\\t\\n\\v\\f\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000'
const goTrimmed = new RegExp(`^[${goUnicodeSpace}]+|[${goUnicodeSpace}]+$`, 'gu')
const goFields = new RegExp(`[${goUnicodeSpace}]+`, 'u')
const goTrimSpace = (text: string): string => text.replace(goTrimmed, '')

const gooseAnnotations = [
  'Up',
  'Down',
  'StatementBegin',
  'StatementEnd',
  'NO TRANSACTION',
  'ENVSUB ON',
  'ENVSUB OFF',
] as const

const gooseAnnotation = (text: string, path: string): (typeof gooseAnnotations)[number] => {
  const refuse = (why: string) =>
    new MigrationDiscoveryError(
      `goose cannot read the annotation ${JSON.stringify(text)} in ${path}: ${why}`,
    )
  if (text.startsWith(' ') || text.startsWith('\t')) throw refuse('it starts with whitespace')
  const command = text.replaceAll('--', '').replace('+goose', '')
  if (command.includes('+goose')) throw refuse('it holds more than one +goose')
  const name = goTrimSpace(command)
  const annotation = gooseAnnotations.find(
    (candidate) => candidate.toLowerCase() === name.toLowerCase(),
  )
  if (!annotation)
    throw refuse(name === '' ? 'it names no annotation' : 'goose has no such annotation')
  return annotation
}

// goose starts the up part at `-- +goose Up`, which only blank lines and comments may precede, and
// ends it at `-- +goose Down`; it reads the whole file either way. Under `-- +goose ENVSUB ON` it
// substitutes environment variables into the SQL, which is then not the text in the file.
const gooseUpSection = (content: Buffer, path: string): Buffer => {
  let state: 'start' | 'up' | 'down' = 'start'
  let block = false
  let substituting = false
  let down: number | undefined
  const fail = (why: string) => new MigrationDiscoveryError(`${path} ${why}`)
  for (const line of lines(content)) {
    const trimmed = goTrimSpace(line.text)
    if (trimmed.startsWith('--') && line.text.includes('+goose')) {
      switch (gooseAnnotation(line.text, path)) {
        case 'Up':
          if (state !== 'start') throw fail('has more than one -- +goose Up')
          state = 'up'
          break
        case 'Down':
          if (state !== 'up' || block) {
            throw fail(
              state === 'start'
                ? 'must start with -- +goose Up'
                : state === 'down'
                  ? 'has more than one -- +goose Down'
                  : 'reaches -- +goose Down inside a -- +goose StatementBegin block',
            )
          }
          state = 'down'
          down = line.start
          break
        case 'StatementBegin':
          if (state === 'start' || block) {
            throw fail('has a -- +goose StatementBegin outside a direction or inside a block')
          }
          block = true
          break
        case 'StatementEnd':
          if (!block) throw fail('has a -- +goose StatementEnd without a -- +goose StatementBegin')
          block = false
          break
        case 'ENVSUB ON':
          substituting = true
          break
        case 'ENVSUB OFF':
          substituting = false
          break
        case 'NO TRANSACTION':
          break
      }
      continue
    }
    if (trimmed === '' || trimmed.startsWith('--')) continue
    if (state === 'start') throw fail('must start with -- +goose Up')
    if (state === 'up' && substituting) {
      throw fail(
        'substitutes environment variables into its SQL (-- +goose ENVSUB ON), which pgsid does not apply',
      )
    }
  }
  if (state === 'start') throw fail('must start with -- +goose Up')
  if (block) throw fail('has a -- +goose StatementBegin it never ends')
  return down === undefined ? content : blankOutside(content, [[0, down]])
}

// Go's regular expression `\s`, which holds no character past ASCII.
const goSpace = '[\\t\\n\\f\\r ]'
const dbmateDirective = (direction: 'up' | 'down') =>
  new RegExp(`(?<=^|\\n)--${goSpace}*migrate:${direction}(?=${goSpace}|$)`, 'gu')
const dbmateUp = dbmateDirective('up')
const dbmateDown = dbmateDirective('down')

// dbmate splits a file at each `-- migrate:up`, which only blank lines and comments may precede.
// Each part holds one `-- migrate:down`, and it applies the text from each up directive to that
// part's down directive.
const dbmateUpSection = (content: Buffer, path: string): Buffer => {
  // One character per byte, so that the expressions' indexes are positions in the file.
  const file = content.toString('latin1')
  const bom = file.startsWith('\xef\xbb\xbf') ? 3 : 0
  const text = file.slice(bom)
  const ups = [...text.matchAll(dbmateUp)].map((match) => match.index)
  if (!ups.length) {
    throw new MigrationDiscoveryError(`${path} must define an up block with -- migrate:up`)
  }
  const preceding = text.slice(0, ups[0]).split('\n')
  if (preceding.some((line) => !new RegExp(`^${goSpace}*(?:--|$)`, 'u').test(line))) {
    throw new MigrationDiscoveryError(`${path} has statements before its first -- migrate:up`)
  }
  const kept: [number, number][] = []
  for (const [index, start] of ups.entries()) {
    const end = ups[index + 1] ?? text.length
    const downs = [...text.slice(start, end).matchAll(dbmateDown)].map(
      (match) => start + match.index,
    )
    if (downs.length !== 1) {
      throw new MigrationDiscoveryError(
        downs.length
          ? `${path} has more than one -- migrate:down after one -- migrate:up`
          : `${path} must define a down block with -- migrate:down after each -- migrate:up`,
      )
    }
    kept.push([bom + start, bom + downs[0]!])
  }
  return blankOutside(content, kept)
}

// sql-migrate applies the lines after each `-- +migrate Up` up to the next `-- +migrate Down`, and
// none before the first of either.
const sqlMigrateUpSection = (content: Buffer, path: string): Buffer => {
  const prefix = '-- +migrate '
  const kept: [number, number][] = []
  let upFrom: number | undefined
  let annotated = false
  for (const line of lines(content)) {
    if (!line.text.startsWith(prefix)) continue
    const command = line.text.slice(prefix.length).split(goFields).find(Boolean)
    if (command === undefined) {
      throw new MigrationDiscoveryError(`${path} has an incomplete -- +migrate command`)
    }
    if (command === 'Up') {
      annotated = true
      upFrom ??= line.start
    } else if (command === 'Down') {
      annotated = true
      if (upFrom !== undefined) kept.push([upFrom, line.start])
      upFrom = undefined
    }
  }
  if (!annotated) {
    throw new MigrationDiscoveryError(`${path} has no -- +migrate Up or -- +migrate Down`)
  }
  if (upFrom !== undefined) kept.push([upFrom, content.length])
  return blankOutside(content, kept)
}

// tern applies the text before `---- create above / drop below ----` as a Go template.
const ternUpSection = (content: Buffer, path: string): Buffer => {
  const marker = content.indexOf('---- create above / drop below ----')
  const up = marker < 0 ? content : content.subarray(0, marker)
  if (up.includes('{{')) {
    throw new MigrationDiscoveryError(
      `${path} holds {{, which tern evaluates as a Go template; pgsid applies only SQL`,
    )
  }
  const hasSql = up
    .toString('utf8')
    .split('\n')
    .some((line) => {
      const trimmed = goTrimSpace(line)
      return trimmed !== '' && !trimmed.startsWith('--')
    })
  if (!hasSql) throw new MigrationDiscoveryError(`${path} holds no SQL before its rollback`)
  return marker < 0 ? content : blankOutside(content, [[0, marker]])
}

// Directory by directory, with runs of digits compared by their value, so that `2_x.sql` precedes
// `10_x.sql` and version prefixes of any width, timestamps among them, apply in order. Names that
// differ only in leading zeros compare equal here.
const compareMigrationPaths = (left: string, right: string): number => {
  const leftSegments = left.split('/')
  const rightSegments = right.split('/')
  const shared = Math.min(leftSegments.length, rightSegments.length)
  for (let index = 0; index < shared; index++) {
    const order = compareNatural(leftSegments[index]!, rightSegments[index]!)
    if (order !== 0) return order
  }
  return leftSegments.length - rightSegments.length
}

const compareNatural = (left: string, right: string): number => {
  const leftRuns = left.match(runs) ?? []
  const rightRuns = right.match(runs) ?? []
  const shared = Math.min(leftRuns.length, rightRuns.length)
  for (let index = 0; index < shared; index++) {
    const leftRun = leftRuns[index]!
    const rightRun = rightRuns[index]!
    if (isDigits(leftRun) && isDigits(rightRun)) {
      const leftValue = leftRun.replace(/^0+/u, '')
      const rightValue = rightRun.replace(/^0+/u, '')
      if (leftValue.length !== rightValue.length) return leftValue.length - rightValue.length
      const order = compareText(leftValue, rightValue)
      if (order !== 0) return order
    } else {
      const order = compareText(leftRun, rightRun)
      if (order !== 0) return order
    }
  }
  return leftRuns.length - rightRuns.length
}

const runs = /[0-9]+|[^0-9]+/gu
const isDigits = (run: string): boolean => run.charCodeAt(0) >= 0x30 && run.charCodeAt(0) <= 0x39

export const displayPath = (baseDirectory: string, absolutePath: string): string => {
  const local = relative(baseDirectory, absolutePath)
  return normalizePath(local.startsWith('..') || isAbsolute(local) ? absolutePath : local)
}

const normalizePath = (path: string): string => (sep === '/' ? path : path.replaceAll(sep, '/'))
const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0
