import { valueNames } from '../shared/literal-sets.js'

const goKeywords = new Set([
  'break',
  'case',
  'chan',
  'const',
  'continue',
  'default',
  'defer',
  'else',
  'fallthrough',
  'for',
  'func',
  'go',
  'goto',
  'if',
  'import',
  'interface',
  'map',
  'package',
  'range',
  'return',
  'select',
  'struct',
  'switch',
  'type',
  'var',
])

export const isGoKeyword = (word: string): boolean => goKeywords.has(word)

export const goName = (name: string): string => {
  const words = name.split(/[^A-Za-z0-9]+/u).filter(Boolean)
  let result = words.map((word) => `${word[0]?.toUpperCase() ?? ''}${word.slice(1)}`).join('')
  if (!result) result = 'Unnamed'
  if (/^[0-9]/u.test(result)) result = `N${result}`
  if (goKeywords.has(result.toLowerCase())) result = `${result}Value`
  return result
}

/** The names of the labels of an enum, or of a list's texts, without that of their type before them. */
export const goLabelNames = (labels: readonly string[]): string[] => valueNames(labels.map(goName))

export const goPackageName = (name: string): string => {
  const words = name
    .toLowerCase()
    .split(/[^a-z0-9_]+/u)
    .filter(Boolean)
  let result = words.join('_') || 'db'
  if (/^[0-9]/u.test(result)) result = `schema_${result}`
  if (goKeywords.has(result)) result = `${result}_pkg`
  return result
}

export const assertUniqueGoNames = (
  values: readonly { source: string; generated: string }[],
  kind: string,
): void => {
  const names = new Map<string, string>()
  for (const value of values) {
    const previous = names.get(value.generated)
    if (previous !== undefined) {
      throw new GeneratedGoNameCollisionError(
        `${kind} names ${JSON.stringify(previous)} and ${JSON.stringify(value.source)} both generate ${value.generated}`,
      )
    }
    names.set(value.generated, value.source)
  }
}

export class GeneratedGoNameCollisionError extends Error {}

// The names a Go package's generated files make from user objects, each distinct from every
// other's: a package declares a name once.
export const assertUniqueGoPackageNames = (
  names: readonly { source: string; generated: string }[],
  directory: string,
): void => {
  const sources = new Map<string, string>()
  for (const { source, generated } of names) {
    const previous = sources.get(generated)
    if (previous !== undefined && previous !== source)
      throw new GeneratedGoNameCollisionError(
        `${previous} and ${source} both declare ${generated} in the Go package ${directory}`,
      )
    sources.set(generated, source)
  }
}

export const isPortableGoSchemaDirectory = (name: string): boolean =>
  /^[a-z0-9][a-z0-9._-]*$/u.test(name) &&
  !name.endsWith('.') &&
  !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/u.test(name)

export const goSchemaDirectory = (
  schema: string,
  overrides: Readonly<Record<string, string>> = {},
): string =>
  Object.hasOwn(overrides, schema)
    ? overrides[schema]!
    : isPortableGoSchemaDirectory(schema)
      ? schema
      : `schema_${Buffer.from(schema, 'utf8').toString('hex')}`

// `reserved`: the directories of the schema output that generated packages other than a schema's
// take, with what each holds.
export const assertUniqueGoSchemaDirectories = (
  schemas: readonly string[],
  overrides: Readonly<Record<string, string>> = {},
  reserved: Readonly<Record<string, string>> = {},
): void => {
  const directories = new Map<string, string>()
  for (const schema of schemas) {
    const directory = goSchemaDirectory(schema, overrides)
    if (Object.hasOwn(reserved, directory))
      throw new GeneratedGoNameCollisionError(
        `Database schema ${JSON.stringify(schema)} generates Go directory ${JSON.stringify(directory)}, which holds generated ${reserved[directory]}; set a sql.codegen.go.schema.names override`,
      )
    const previous = directories.get(directory)
    if (previous !== undefined && previous !== schema) {
      throw new GeneratedGoNameCollisionError(
        `Database schemas ${JSON.stringify(previous)} and ${JSON.stringify(schema)} both generate Go directory ${JSON.stringify(directory)}; set distinct sql.codegen.go.schema.names overrides`,
      )
    }
    directories.set(directory, schema)
  }
}

export const byQualifiedName = <T extends { schema: string; name: string }>(
  left: T,
  right: T,
): number => compareText(`${left.schema}.${left.name}`, `${right.schema}.${right.name}`)

export const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0
