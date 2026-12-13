import fg from 'fast-glob'
import { basename, isAbsolute, relative, resolve, sep } from 'node:path'
import type { Config } from './config/schema.js'

export interface DiscoveredMigrationFile {
  path: string
  absolutePath: string
  index: number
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
  config: Config,
  options: DiscoverMigrationFilesOptions = {},
): Promise<readonly DiscoveredMigrationFile[]> {
  const baseDirectory = resolve(options.baseDirectory ?? process.cwd())
  const exclusions = config.schema.filter((entry) => entry.startsWith('!'))
  const entries = config.schema.filter((entry) => !entry.startsWith('!'))
  if (!entries.length) throw new MigrationDiscoveryError('Schema contains no migration sources')

  const discovered: DiscoveredMigrationFile[] = []
  const owners = new Map<string, string>()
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
      throw new MigrationDiscoveryError(
        `Migration source ${JSON.stringify(entry)} matched no files`,
      )
    }
    const matches = found
      .map((match) => {
        const absolutePath = resolve(match)
        return { absolutePath, path: displayPath(baseDirectory, absolutePath) }
      })
      .filter((match) => !isDownMigration(match.absolutePath))
      .sort(
        (left, right) =>
          compareMigrationPaths(left.path, right.path) || compareText(left.path, right.path),
      )
    if (!matches.length) {
      throw new MigrationDiscoveryError(
        `Migration source ${JSON.stringify(entry)} matched only down migrations (*.down.sql), which are not applied`,
      )
    }
    for (const { absolutePath, path } of matches) {
      const owner = owners.get(absolutePath)
      if (owner) {
        throw new MigrationDiscoveryError(
          `Migration sources ${JSON.stringify(owner)} and ${JSON.stringify(entry)} both include ${JSON.stringify(path)}`,
        )
      }
      owners.set(absolutePath, entry)
      discovered.push({ path, absolutePath, index: discovered.length })
    }
  }
  return discovered
}

// The part of a migration that sets the schema up. Migration tools that keep both directions in
// one file mark where the rollback starts: goose with `-- +goose Down`, sql-migrate with
// `-- +migrate Down`, dbmate with `-- migrate:down`, and tern with
// `---- create above / drop below ----`.
export function migrationUpSection(content: Buffer): Buffer {
  let lineStart = 0
  while (lineStart < content.length) {
    const newline = content.indexOf(0x0a, lineStart)
    const lineEnd = newline < 0 ? content.length : newline
    if (rollbackMarker.test(content.toString('utf8', lineStart, lineEnd))) {
      return content.subarray(0, lineStart)
    }
    lineStart = lineEnd + 1
  }
  return content
}

const rollbackMarker =
  /^[\t ]*(?:--[\t ]*\+(?:goose|migrate)[\t ]+down\b|--[\t ]*migrate:down\b|----[\t ]*create above[\t ]*\/[\t ]*drop below[\t ]*----)/iu

// golang-migrate keeps each rollback in a file of its own, `<version>_<title>.down.sql`.
const isDownMigration = (path: string): boolean => basename(path).endsWith('.down.sql')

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

const displayPath = (baseDirectory: string, absolutePath: string): string => {
  const local = relative(baseDirectory, absolutePath)
  return normalizePath(local.startsWith('..') || isAbsolute(local) ? absolutePath : local)
}

const normalizePath = (path: string): string => (sep === '/' ? path : path.replaceAll(sep, '/'))
const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0
