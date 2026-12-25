import type { EnumInfo } from '../../catalog/types.js'
import { go, type GoDeclaration, type GoExpression } from './ast.js'
import { assertUniqueGoNames, byQualifiedName, goName } from './names.js'

/** The names an enum's declarations have in its package. */
export interface GoEnumNames {
  readonly type: string
  /** The value of each label. */
  readonly labels: readonly string[]
  readonly parse: string
  readonly mustParse: string
}

/**
 * The names the enums of a package declare, of which `taken` are the names of its other types and of what is
 * named after them. A name made of an enum's gives way to a type of that name, and to one made before it in
 * the order of the enums' names: it ends in an underscore. Two labels of an enum that come to one name are a
 * collision, since neither is the other's.
 */
export function goEnumNames(
  enums: readonly EnumInfo[],
  taken: Iterable<string>,
): ReadonlyMap<EnumInfo, GoEnumNames> {
  const used = new Set([...taken, ...enums.map(({ name }) => goName(name))])
  const made = (name: string): string => {
    if (used.has(name)) return made(`${name}_`)
    used.add(name)
    return name
  }
  return new Map(
    [...enums].sort(byQualifiedName).map((enumeration) => {
      const type = goName(enumeration.name)
      const labels = enumeration.values.map((label) => `${type}${goName(label)}`)
      assertUniqueGoNames(
        enumeration.values.map((source, index) => ({ source, generated: labels[index]! })),
        `enum ${enumeration.schema}.${enumeration.name} value`,
      )
      return [
        enumeration,
        {
          type,
          parse: made(`Parse${type}`),
          mustParse: made(`MustParse${type}`),
          labels: labels.map(made),
        },
      ]
    }),
  )
}

const id = go.ident

/**
 * What an enum is in Go: a struct that holds the runtime's part of it, the value of each label, its reader,
 * and the method that tells the runtime its labels.
 */
export function goEnumDeclarations(
  { schema, name, values }: EnumInfo,
  names: GoEnumNames,
  // The type's name as the server's messages have it.
  message: string,
  runtime: (name: string) => GoExpression,
): GoDeclaration[] {
  const own = id(names.type)
  // The underscore, which no name of a method has, tells the parts from what the type exports.
  const beginning = `${names.type[0]!.toLowerCase()}${names.type.slice(1)}`
  const part = `${beginning}_held`
  const kind = `${beginning}_enum`
  const text = [{ names: ['text'], type: id('string') }]
  const reading = (reader: string) =>
    go.return(go.call(go.index(runtime(reader), own), [id('text')]))
  return [
    go.type(
      names.type,
      go.struct([{ type: id(part) }]),
      undefined,
      `${names.type} is a label of the enum ${schema}.${name}. The zero value is none of them.`,
    ),
    go.alias(part, go.index(runtime('Enum'), own)),
    go.var(kind, go.call(runtime('EnumTypeOf'), [schema, name, message, ...values].map(go.string))),
    go.function(
      'Enum_type',
      [],
      [{ type: runtime('EnumType') }],
      [go.return(id(kind))],
      [{ type: own }],
    ),
    ...names.labels.map((label, index) =>
      go.var(label, go.call(go.index(runtime('EnumLabel'), own), [go.number(index + 1)])),
    ),
    go.function(
      names.parse,
      text,
      [{ type: own }, { type: id('error') }],
      [reading('ParseEnum')],
      undefined,
      undefined,
      `${names.parse} reads a label as it is written. The error of any other text, a *SQLError, is the server's.`,
    ),
    go.function(
      names.mustParse,
      text,
      [{ type: own }],
      [reading('MustParseEnum')],
      undefined,
      undefined,
      `${names.mustParse} is ${names.parse} for what is known to be a label; it panics with the error on any other.`,
    ),
  ]
}
