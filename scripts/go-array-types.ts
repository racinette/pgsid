import { go, type GoDeclaration, type GoExpression, type GoField } from '../src/codegen/go/ast.js'

// The functions of the Go module's array types that differ by the number of dimensions alone.

export const goArrayCounts = [1, 2, 3, 4, 5, 6] as const

const id = go.ident
const element = id('T')
const anyElement: GoField[] = [{ names: ['T'], type: go.any() }]
const textElement: GoField[] = [{ names: ['T'], type: go.parsed('~string') }]
const nullable = go.index(id('Null'), element)
const elements = go.slice(nullable)
const arrayOf = (count: number): GoExpression => go.index(id(`Array${count}`), element)
const nestedList = (count: number): GoExpression =>
  Array.from({ length: count }).reduce<GoExpression>((type) => go.slice(type), nullable)
const field = (name: string, type: GoExpression): GoField => ({ names: [name], type })
const settings = field('settings', id('Settings'))
const collation = field('collation', id('Collation'))
const dimensions = field('dimensions', go.slice(id('ArrayDimension')))
const error = { type: id('error') }

const plural = (count: number): string => (count === 1 ? 'one dimension' : `${count} dimensions`)

// A constructor that gives an array of its number of dimensions, or why there is none, and the form of
// it for what is known to make one.
const constructor = (
  count: number,
  name: string,
  must: string,
  parameters: GoField[],
  made: GoExpression,
  comment: string,
  typeParams = anyElement,
): GoDeclaration[] => [
  go.function(
    name,
    parameters,
    [{ type: arrayOf(count) }, error],
    [
      go.assign([id('made'), id('err')], [made]),
      go.return(go.composite(arrayOf(count), [id('made')]), id('err')),
    ],
    undefined,
    typeParams,
    `${name} ${comment}`,
  ),
  go.function(
    must,
    parameters,
    [{ type: arrayOf(count) }],
    [
      go.return(
        go.call(id('mustArray'), [
          go.call(
            go.index(id(name), element),
            parameters.flatMap((parameter) => parameter.names!.map(id)),
          ),
        ]),
      ),
    ],
    undefined,
    typeParams,
    `${must} is ${name} for what is known to make an array; it panics with the error on any other.`,
  ),
]

const textKinds = [
  ['Text', 'plainText', 'text'],
  ['Varchar', 'varcharText', 'varchar'],
  ['Bpchar', 'bpcharText', 'bpchar'],
  ['Name', 'nameText', 'name'],
] as const

const constructors = (count: number): GoDeclaration[] => {
  const type = `Array${count}`
  const list = field('list', nestedList(count))
  const flat = field('elements', elements)
  const nested = (given: GoExpression): GoExpression =>
    go.call(go.selector(go.call(id(`flatten${count}`), [id('list')]), 'array'), [given])
  const parts = (given: GoExpression): GoExpression =>
    go.call(id('newArray'), [go.number(count), id('dimensions'), id('elements'), given])
  const none = go.composite(id('arrayGiven'))
  const under = go.composite(id('arrayGiven'), [go.keyValue('settings', id('settings'))])
  return [
    ...constructor(
      count,
      `New${type}`,
      `MustNew${type}`,
      [list],
      nested(none),
      `is the array of a list nested as deep as it has dimensions, ${plural(count)}, whose lower bounds are 1. The error, a *SQLError, is the server's for lists of one depth whose lengths differ, for more elements than an array holds, and for a NULL its element type refuses. An array of text is made by the constructors that take the settings.`,
    ),
    ...constructor(
      count,
      `New${type}WithSettings`,
      `MustNew${type}WithSettings`,
      [settings, list],
      nested(under),
      `is New${type} for elements of a domain over text, or of one whose constraints read a setting as they meet a NULL.`,
    ),
    ...constructor(
      count,
      `${type}Of`,
      `Must${type}Of`,
      [dimensions, flat],
      parts(none),
      `is the array of its dimensions, each with its lower bound, and its elements in one list, the last dimension varying fastest. Beside what New${type} refuses, dimensions of another number or another number of elements are refused, and a bound past the server's limits.`,
    ),
    ...constructor(
      count,
      `${type}OfWithSettings`,
      `Must${type}OfWithSettings`,
      [settings, dimensions, flat],
      parts(under),
      `is ${type}Of for elements of a domain over text, or of one whose constraints read a setting as they meet a NULL.`,
    ),
    ...constructor(
      count,
      `Parse${type}`,
      `MustParse${type}`,
      [settings, field('text', id('string'))],
      go.call(go.index(id('parseArray'), element), [
        go.number(count),
        id('settings'),
        id('noText'),
        id('text'),
      ]),
      `reads PostgreSQL's array syntax as the server reads a parameter, each element as its own type's text. It panics where the settings lack one the reading turns on: arrayNulls where NULL stands without quotes, and those of the elements.`,
    ),
    ...textKinds.flatMap(([title, kind, name]) => {
      const given = go.call(id('ofText'), [id('settings'), id(kind)])
      const collated = go.call(id('ofTextUnder'), [id('settings'), id(kind), id('collation')])
      const usual = title === 'Name' ? 'the collation C' : "the database's default collation"
      const cut =
        title === 'Name'
          ? ', each cut to the bytes the server keeps of a name, for which the settings hold MaxIdentifierBytes'
          : ''
      return [
        ...constructor(
          count,
          `New${title}${type}`,
          `MustNew${title}${type}`,
          [settings, list],
          nested(given),
          `is New${type} for elements of ${name}, under ${usual}${cut}. A string the server's encoding cannot hold is refused with its error. It panics where the settings lack that encoding.`,
          textElement,
        ),
        ...constructor(
          count,
          `New${title}${type}WithCollation`,
          `MustNew${title}${type}WithCollation`,
          [settings, list, collation],
          nested(collated),
          `is New${title}${type} under the collation given.`,
          textElement,
        ),
        ...constructor(
          count,
          `${title}${type}Of`,
          `Must${title}${type}Of`,
          [settings, dimensions, flat],
          parts(given),
          `is ${type}Of for elements of ${name}, as New${title}${type} takes them.`,
          textElement,
        ),
        ...constructor(
          count,
          `${title}${type}OfWithCollation`,
          `Must${title}${type}OfWithCollation`,
          [settings, dimensions, flat, collation],
          parts(collated),
          `is ${title}${type}Of under the collation given.`,
          textElement,
        ),
      ]
    }),
  ]
}

const methods = (count: number): GoDeclaration[] => {
  const receiver = [field('a', arrayOf(count))]
  const other = field('other', arrayOf(count))
  const own = go.selector(id('a'), 'array')
  const theirs = go.selector(id('other'), 'array')
  const parts = go.call(go.selector(go.call(go.selector(id('a'), 'state')), 'whole'))
  const subscripts = ['i', 'j', 'k', 'l', 'm', 'n'].slice(0, count)
  const lists = (level: number): GoExpression =>
    level === 1 ? go.index(id('nested1'), element) : id(`nested${level}`)
  const compared = (
    name: string,
    result: string,
    method: string,
    comment: string,
    fails = true,
  ): GoDeclaration =>
    go.function(
      name,
      [other],
      [{ type: id(result) }, ...(fails ? [error] : [])],
      [go.return(go.call(go.selector(own, method), [theirs]))],
      receiver,
      undefined,
      `${name} ${comment}`,
    )
  return [
    go.function(
      `flatten${count}`,
      [field('list', nestedList(count))],
      [{ type: go.pointer(go.index(id('flatArray'), element)) }],
      [
        go.assign([id('flat')], [go.address(go.composite(go.index(id('flatArray'), element)))]),
        go.expression(go.call(id(`flat${count}`), [id('flat'), go.number(0), id('list')])),
        go.return(id('flat')),
      ],
      undefined,
      anyElement,
    ),
    go.function(
      'List',
      [],
      [{ type: nestedList(count) }],
      [
        go.assign([id('parts')], [parts]),
        go.return(
          go.call(lists(count), [
            go.selector(id('parts'), 'dimensions'),
            go.selector(id('parts'), 'elements'),
          ]),
        ),
      ],
      receiver,
      undefined,
      `List is the elements, nested as deep as the array has dimensions and counted from zero, in lists of their own. The empty array gives an empty list.`,
    ),
    go.function(
      'At',
      [{ names: subscripts, type: id('int32') }],
      [{ type: nullable }],
      [go.return(go.call(go.selector(own, 'at'), subscripts.map(id)))],
      receiver,
      undefined,
      `At is the element at PostgreSQL's own subscripts, counted from the lower bounds, and NULL outside the array, as the server has it.`,
    ),
    compared(
      'Equal',
      'bool',
      'equalTo',
      `is PostgreSQL's equality: of the bounds, and of the elements as their type has it, two NULLs being equal. The error is the server's, SQLSTATE 42883, where the element type has none. It panics where the answer is not known here, as for text whose collation is not.`,
    ),
    compared(
      'Compare',
      'int',
      'comparedTo',
      `is PostgreSQL's order, -1, 0 or 1: of the elements, a NULL after every value, then of the dimensions. It fails and panics as Equal does, and panics for text whose collation's order is not implemented.`,
    ),
    compared(
      'IsIdentical',
      'bool',
      'identicalTo',
      `is whether the arrays have the same bounds and the same elements, told apart where values that are equal differ.`,
      false,
    ),
    go.function(
      'declared',
      [],
      [{ type: id('int') }],
      [go.return(go.number(count))],
      [{ type: arrayOf(count) }],
    ),
    go.function(
      'receiveArray',
      [
        field('received', go.pointer(id('receivedArray'))),
        field('m', go.pointer(go.selector(id('pgtype'), 'Map'))),
      ],
      [error],
      [
        go.return(
          go.call(go.selector(id('a'), 'receiveInto'), [id('received'), id('m'), go.number(count)]),
        ),
      ],
      [field('a', go.pointer(arrayOf(count)))],
    ),
    go.function(
      'receivedAs',
      [
        field('received', go.pointer(id('receivedArray'))),
        field('m', go.pointer(go.selector(id('pgtype'), 'Map'))),
      ],
      [{ type: go.any() }, error],
      [
        go.assign(
          [id('err')],
          [go.call(go.selector(id('a'), 'receiveArray'), [id('received'), id('m')])],
        ),
        go.return(id('a'), id('err')),
      ],
      receiver,
    ),
    go.function(
      'parsedAs',
      [settings, field('kind', id('textKind')), field('text', id('string'))],
      [{ type: go.any() }, error],
      [
        go.assign(
          [id('made'), id('err')],
          [
            go.call(go.index(id('parseArray'), element), [
              go.number(count),
              id('settings'),
              id('kind'),
              id('text'),
            ]),
          ],
        ),
        go.return(go.composite(arrayOf(count), [id('made')]), id('err')),
      ],
      [{ type: arrayOf(count) }],
    ),
    ...(count === 1
      ? []
      : [
          go.function(
            `nested${count}`,
            [field('dimensions', go.slice(id('ArrayDimension'))), field('elements', elements)],
            [{ type: nestedList(count) }],
            [
              go.return(
                go.call(id('nested'), [
                  id('dimensions'),
                  id('elements'),
                  go.index(id(`nested${count - 1}`), element),
                ]),
              ),
            ],
            undefined,
            anyElement,
          ),
        ]),
  ]
}

export const goArrayDeclarations = (): GoDeclaration[] =>
  goArrayCounts.flatMap((count) => [...constructors(count), ...methods(count)])

// An array of one of several numbers of dimensions: a sealed interface over its element type that the
// array of each number implements. Its method takes the element type, so that an array of other
// elements is not one.
export const goArrayUnionDeclarations = (name: string): GoDeclaration[] => {
  const method = `${name[0]!.toLowerCase()}${name.slice(1)}`
  return [
    go.type(
      name,
      go.interface([
        { names: ['DimensionCount'], type: go.functionType([], [{ type: id('int') }]) },
        {
          names: ['Dimensions'],
          type: go.functionType([], [{ type: go.slice(id('ArrayDimension')) }]),
        },
        { names: ['String'], type: go.functionType([], [{ type: id('string') }]) },
        { names: [method], type: go.functionType([{ type: element }], []) },
      ]),
      anyElement,
    ),
    ...name
      .slice('Array'.length)
      .split('Or')
      .map((count) =>
        go.function(
          method,
          [{ type: element }],
          [],
          [],
          [{ type: go.index(go.ident(`Array${count}`), element) }],
        ),
      ),
  ]
}
