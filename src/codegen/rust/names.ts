import { rustIdentifier } from './ast.js'

const words = (name: string): string[] =>
  name
    .replace(/([a-z0-9])([A-Z])/gu, '$1_$2')
    .split(/[^A-Za-z0-9]+/u)
    .filter(Boolean)

// The words of a SQL name, each capitalized.
const capitalized = (name: string): string => {
  let result = words(name)
    .map((word) => `${word[0]!.toUpperCase()}${word.slice(1).toLowerCase()}`)
    .join('')
  if (!result) result = 'Unnamed'
  return /^[0-9]/u.test(result) ? `N${result}` : result
}

// A type or variant name: the words of the SQL name, each capitalized.
export const rustTypeName = (name: string): string => {
  const result = capitalized(name)
  return result === 'Self' ? 'SelfValue' : result
}

// A field, module or function name: the words of the SQL name in lower case, joined by
// underscores; a keyword is written raw.
export const rustFieldName = (name: string): string => {
  let result = words(name)
    .map((word) => word.toLowerCase())
    .join('_')
  if (!result) result = 'unnamed'
  if (/^[0-9]/u.test(result)) result = `n${result}`
  if (['self', 'super', 'crate'].includes(result)) result = `${result}_value`
  rustIdentifier(result)
  return result
}

export class GeneratedRustNameCollisionError extends Error {}

export const assertUniqueRustNames = (
  values: readonly { source: string; generated: string }[],
  kind: string,
): void => {
  const names = new Map<string, string>()
  for (const value of values) {
    const previous = names.get(value.generated)
    if (previous !== undefined)
      throw new GeneratedRustNameCollisionError(
        `${kind} names ${JSON.stringify(previous)} and ${JSON.stringify(value.source)} both generate ${value.generated}`,
      )
    names.set(value.generated, value.source)
  }
}

/**
 * What a composite type's struct names, by its fields' names: the part that is no field, and for each field
 * its own and its accessor. An accessor has its field's name whatever a trait of the type has, but one of the
 * type's own functions: it then ends in `_value`, and in an underscore more for as long as another field has
 * that name.
 */
export function rustCompositeNames(names: readonly string[]): {
  readonly held: string
  readonly fields: readonly {
    readonly field: string
    readonly accessor: string
  }[]
} {
  const fields = names.map(rustFieldName)
  const free = (name: string): string => (fields.includes(name) ? free(`${name}_`) : name)
  return {
    held: free('held'),
    fields: fields.map((field) => ({
      field,
      accessor: ['new', 'parse', 'into_fields'].includes(field) ? free(`${field}_value`) : field,
    })),
  }
}

/**
 * The name of a composite type's struct of fields, which no object of the database gives: an underscore ends it for
 * as long as another type of the module has it. `taken` then holds it too.
 */
export const rustFieldsName = (type: string, taken: Set<string>): string => {
  let name = `${type}Fields`
  while (taken.has(name)) name += '_'
  taken.add(name)
  return name
}

// A name unique among others generated in one scope, numbered after the first where none of them has the number.
export const uniqueNames = (names: readonly string[]): string[] => {
  const taken = new Set(names)
  const seen = new Map<string, number>()
  return names.map((name) => {
    let count = (seen.get(name) ?? 0) + 1
    while (count > 1 && taken.has(`${name}${count}`)) count++
    seen.set(name, count)
    if (count === 1) return name
    taken.add(`${name}${count}`)
    return `${name}${count}`
  })
}

// The variant of each label of a PostgreSQL enum.
export const rustEnumVariants = (labels: readonly string[]): string[] =>
  uniqueNames(labels.map(capitalized)).map((name) => (name === 'Self' ? 'Self_' : name))
