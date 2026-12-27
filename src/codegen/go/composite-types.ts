import { go, type GoDeclaration, type GoExpression, type GoField } from './ast.js'
import { byQualifiedName, goName } from './names.js'
import type { TypeOperators } from '../shared/type-operators.js'

/** The names a composite type's declarations have in its package. */
export interface GoCompositeNames {
  readonly type: string
  /** The name of one of the type's functions, or of the type of its fields, which begins or ends with the type's. */
  readonly of: (operation: GoCompositeOperation) => string
}
const operations = {
  fields: (type: string) => `${type}Fields`,
  new: (type: string) => `New${type}`,
  mustNew: (type: string) => `MustNew${type}`,
  parse: (type: string) => `Parse${type}`,
  mustParse: (type: string) => `MustParse${type}`,
  string: (type: string) => `${type}String`,
  isIdentical: (type: string) => `${type}IsIdentical`,
  equal: (type: string) => `${type}Equal`,
  key: (type: string) => `${type}Key`,
  compare: (type: string) => `${type}Compare`,
}
export type GoCompositeOperation = keyof typeof operations
export const goCompositeOperations = Object.keys(operations) as readonly GoCompositeOperation[]

/**
 * The names the composite types of a package declare, of which `taken` are the names of its other types. A
 * relation's row type is named after the relation, whose own name its table has. A name made of another
 * gives way to a type of that name, and to one made before it in the order of the types' names: it ends in
 * an underscore, which no other generated name does.
 */
export function goCompositeNames<
  T extends { readonly schema: string; readonly name: string; readonly row: boolean },
>(composites: readonly T[], taken: Iterable<string>): ReadonlyMap<T, GoCompositeNames> {
  const used = new Set(taken)
  for (const { name, row } of composites) if (!row) used.add(goName(name))
  const made = (name: string): string => {
    if (used.has(name)) return made(`${name}_`)
    used.add(name)
    return name
  }
  const sorted = [...composites].sort(
    (left, right) => Number(left.row) - Number(right.row) || byQualifiedName(left, right),
  )
  const types = sorted.map((composite) =>
    composite.row ? made(`${goName(composite.name)}RowType`) : goName(composite.name),
  )
  return new Map(
    sorted.map((composite, index) => {
      const functions = new Map(
        Object.entries(operations).map(([operation, of]) => [operation, made(of(types[index]!))]),
      )
      return [composite, { type: types[index]!, of: (operation) => functions.get(operation)! }]
    }),
  )
}

export interface GoCompositeField {
  readonly name: string
  /** The Go type of a value that is present. */
  readonly type: GoExpression
  /** The field as the runtime package is told of it. */
  readonly declaration: GoExpression
}

/** A composite type as its Go declarations are made of it. */
export interface GoCompositeType {
  readonly names: GoCompositeNames
  readonly schema: string
  readonly name: string
  /** Whether it is the row type of a relation. */
  readonly row: boolean
  readonly fields: readonly GoCompositeField[]
  /** Whether the constructor may refuse a field, and whether it reads the settings. */
  readonly refuses: boolean
  readonly settings: boolean
  readonly parsedUnderSettings: boolean
  /** Whether the text of each field is one that is read here. */
  readonly parses: boolean
  readonly operators: TypeOperators
}

const id = go.ident
const error: GoField = { type: id('error') }

/**
 * What a composite type is in Go: a struct that holds the runtime's part of it, the struct of its fields, its
 * constructor and reader, an accessor of each field, the method that tells the runtime its fields, and the functions of its values.
 */
export function goCompositeDeclarations(
  type: GoCompositeType,
  runtime: (name: string) => GoExpression,
): GoDeclaration[] {
  const { names, fields, refuses } = type
  const own = id(names.type)
  // The underscore, which no accessor has, tells the part from a field.
  const part = `${names.type[0]!.toLowerCase()}${names.type.slice(1)}_held`
  const partOf = (value: string): GoExpression => go.selector(id(value), part)
  const settings: GoField = { names: ['settings'], type: runtime('Settings') }
  const under = (taken: boolean): GoExpression =>
    taken ? id('settings') : go.composite(runtime('Settings'))
  const called = (parameters: readonly GoField[]): GoExpression[] =>
    parameters.flatMap((parameter) => parameter.names!.map(id))
  // A function that may refuse what it is given, with the form of it that panics instead.
  const refusing = (
    name: string,
    must: string,
    parameters: GoField[],
    made: GoExpression,
    comment: string,
  ): GoDeclaration[] => [
    go.function(
      name,
      parameters,
      [{ type: own }, error],
      [go.return(made)],
      undefined,
      undefined,
      `${name} ${comment}`,
    ),
    go.function(
      must,
      parameters,
      [{ type: own }],
      [go.return(go.call(runtime('MustComposite'), [go.call(id(name), called(parameters))]))],
      undefined,
      undefined,
      `${must} is ${name} for what is known to make one; it panics with the error on any other.`,
    ),
  ]
  const operation = (
    of: 'string' | 'isIdentical' | 'equal' | 'key' | 'compare',
    values: string[],
    result: string,
    comment: string,
  ): GoDeclaration => {
    const name = names.of(of)
    const functions = {
      string: 'CompositeString',
      isIdentical: 'CompositeIsIdentical',
      equal: 'CompositeEqual',
      key: 'CompositeKey',
      compare: 'CompositeCompare',
    }
    return go.function(
      name,
      [{ names: values, type: own }],
      [{ type: id(result) }],
      [go.return(go.call(runtime(functions[of]), values.map(partOf)))],
      undefined,
      undefined,
      `${name} ${comment}`,
    )
  }
  // A type of no fields has no struct of them, and its constructor takes none.
  const given = fields.length ? id(names.of('fields')) : null
  const makes = [
    ...(type.settings ? [settings] : []),
    ...(given ? [{ names: ['fields'], type: given }] : []),
  ]
  const made = go.call(go.index(runtime('NewComposite'), own), [
    under(type.settings),
    ...fields.map(({ name }) => go.selector(id('fields'), goName(name))),
  ])
  // A field of this name has the accessor.
  const back = fields.some(({ name }) => goName(name) === 'Fields') ? 'Fields_' : 'Fields'
  const equality = type.operators !== 'none'
  return [
    go.alias(part, go.index(runtime('Composite'), own)),
    go.type(
      names.type,
      go.struct([{ type: id(part) }]),
      undefined,
      `${names.type} is ${type.row ? 'the row type of' : 'the composite type'} ${type.schema}.${type.name}. The zero value has NULL for every field.`,
    ),
    ...(given
      ? [
          go.type(
            names.of('fields'),
            go.struct(
              fields.map(({ name, type: held }) => ({
                names: [goName(name)],
                type: go.index(runtime('Null'), held),
              })),
            ),
            undefined,
            `${names.of('fields')} is what ${names.of('new')} makes a value of. A field that is left out is NULL.`,
          ),
        ]
      : []),
    ...(refuses
      ? refusing(
          names.of('new'),
          names.of('mustNew'),
          makes,
          made,
          `is the value of its fields. A field the server rounds, pads or cuts is held so, and the error, a *SQLError, is the server's for the first it refuses.${type.settings ? ' It panics where the settings lack one the answer turns on.' : ''}`,
        )
      : [
          go.function(
            names.of('new'),
            makes,
            [{ type: own }],
            [go.return(go.call(runtime('MustComposite'), [made]))],
            undefined,
            undefined,
            `${names.of('new')} is the value of its fields.`,
          ),
        ]),
    ...(type.parses
      ? refusing(
          names.of('parse'),
          names.of('mustParse'),
          [
            ...(type.parsedUnderSettings ? [settings] : []),
            { names: ['text'], type: id('string') },
          ],
          go.call(go.index(runtime('ParseComposite'), own), [
            under(type.parsedUnderSettings),
            id('text'),
          ]),
          `reads PostgreSQL's record syntax, (a,), as the server reads a parameter, each field by its type's own reader.${type.parsedUnderSettings ? ' It panics where the settings lack one the reading turns on.' : ''}`,
        )
      : []),
    ...fields.map(({ name, type: held }, index) =>
      go.function(
        goName(name),
        [],
        [{ type: go.index(runtime('Null'), held) }],
        [
          go.return(
            go.call(go.index(runtime('CompositeField'), held), [partOf('value'), go.number(index)]),
          ),
        ],
        [{ names: ['value'], type: own }],
      ),
    ),
    ...(given
      ? [
          go.function(
            back,
            [],
            [{ type: given }],
            [
              go.return(
                go.composite(
                  given,
                  fields.map(({ name }) =>
                    go.keyValue(goName(name), go.call(go.selector(id('value'), goName(name)), [])),
                  ),
                ),
              ),
            ],
            [{ names: ['value'], type: own }],
            undefined,
            `${back} is every field of the value.`,
          ),
        ]
      : []),
    go.function(
      'Composite_type',
      [],
      [{ type: runtime('CompositeType') }],
      [
        go.return(
          go.call(runtime('CompositeTypeOf'), [
            go.string(type.schema),
            go.string(type.name),
            ...fields.map(({ declaration }) => declaration),
          ]),
        ),
      ],
      [{ type: own }],
    ),
    operation(
      'string',
      ['value'],
      'string',
      "is PostgreSQL's record syntax over each field's own text, nothing for NULL. No setting of a session changes it.",
    ),
    operation(
      'isIdentical',
      ['left', 'right'],
      'bool',
      "is whether each field is the other's, told apart where values that are equal differ.",
    ),
    ...(equality
      ? [
          operation(
            'equal',
            ['left', 'right'],
            'bool',
            "is PostgreSQL's equality: of each field, two NULLs being equal. It panics where the answer is not known here.",
          ),
          operation(
            'key',
            ['value'],
            'string',
            'is a string two values share exactly when they are equal, the same in each language pgsid has values for.',
          ),
        ]
      : []),
    ...(equality && type.operators !== 'equality'
      ? [
          operation(
            'compare',
            ['left', 'right'],
            'int',
            "is PostgreSQL's order, -1, 0 or 1: of the first field that differs, a NULL after every value. It panics where the order of a text's collation is not known here.",
          ),
        ]
      : []),
  ]
}
