import { go, type GoDeclaration, type GoExpression, type GoField } from './ast.js'

/** A range type as its Go declarations are made of it. */
export interface GoRangeType {
  /** The Go names of the range type and of its multirange type. */
  readonly name: string
  readonly multirange: string
  /** Their names in PostgreSQL. */
  readonly sqlName: string
  readonly sqlMultirange: string
  /** The Go type of a bound's value. */
  readonly bound: GoExpression
  /** Why only the server orders the type's bounds, or null where they are ordered here too. */
  readonly unchecked: string | null
  /** The text type the bounds are or are arrays of, with the collation that orders them. */
  readonly text: { readonly type: string; readonly collation: GoExpression } | null
  /** Whether a setting may change how the text of a bound is read. */
  readonly parsedUnderSettings: boolean
  /** Whether the text of a bound is one that is read here. */
  readonly parses: boolean
  /** The runtime's function of the value after a bound's, where it has one. */
  readonly next?: string
}

/** The name of a range type's marker. The underscore, which no other generated name has, tells it from them. */
export const goRangeMarker = (name: string): string => `${name}_type`

/** The functions a range type or a multirange type of a name is made and read with. */
export const goRangeFunctions = (name: string): readonly string[] =>
  ['New', 'MustNew', 'Parse', 'MustParse'].map((function_) => `${function_}${name}`)

const id = go.ident
const error: GoField = { type: id('error') }
const field = (name: string, type: GoExpression): GoField => ({ names: [name], type })

/**
 * What a range type is in Go: the aliases of the range and its multirange, the marker that tells them from
 * those of every other type, and their constructors. `runtime` names what the runtime package declares.
 */
export function goRangeDeclarations(
  type: GoRangeType,
  runtime: (name: string) => GoExpression,
): GoDeclaration[] {
  const { name, multirange, bound, unchecked } = type
  const kind = unchecked === null ? '' : 'Unchecked'
  const marker = id(goRangeMarker(name))
  const generic = (function_: string): GoExpression =>
    go.index(runtime(function_.replace('*', kind)), marker)
  const settings = field('settings', runtime('Settings'))
  // The settings, or none where the function takes none.
  const under = (given: boolean): GoExpression =>
    given ? id('settings') : go.composite(runtime('Settings'))
  const text = field('text', id('string'))
  // A constructor that may refuse what it is given, with the form of it that panics instead.
  const refusing = (
    constructor: string,
    result: string,
    parameters: GoField[],
    made: GoExpression,
    comment: string,
  ): GoDeclaration[] => [
    go.function(
      constructor,
      parameters,
      [{ type: id(result) }, error],
      [go.return(made)],
      undefined,
      undefined,
      `${constructor} ${comment}`,
    ),
    go.function(
      `Must${constructor}`,
      parameters,
      [{ type: id(result) }],
      [
        go.assign(
          [id('made'), id('err')],
          [
            go.call(
              id(constructor),
              parameters.flatMap((parameter) => parameter.names!.map(id)),
            ),
          ],
        ),
        go.if(go.notEqual(id('err'), id('nil')), [
          go.expression(go.call(id('panic'), [id('err')])),
        ]),
        go.return(id('made')),
      ],
      undefined,
      undefined,
      `Must${constructor} is ${constructor} for what is known to make one; it panics with the error on any other.`,
    ),
  ]
  const textual = type.text !== null
  const bounds: GoField = { names: ['lower', 'upper'], type: go.index(runtime('Bound'), bound) }
  const makes = [...(textual ? [settings] : []), bounds]
  const reads = [...(type.parsedUnderSettings ? [settings] : []), text]
  const made = go.call(generic('New*Range'), [under(textual), id('lower'), id('upper')])
  const needs = textual ? " It panics where the settings lack the server's encoding" : ''
  const parsed = (constructor: string, result: string, function_: string, syntax: string) =>
    refusing(
      constructor,
      result,
      reads,
      go.call(generic(function_), [under(type.parsedUnderSettings), id('text')]),
      `reads PostgreSQL's ${syntax} as the server reads a parameter, each bound by its own type's reader.${type.parsedUnderSettings ? ' It panics where the settings lack one the reading turns on.' : ''}`,
    )
  const parts = go.index(runtime('RangeParts'), bound)
  return [
    go.alias(
      name,
      go.indexList(runtime(`${kind}Range`), [bound, marker]),
      undefined,
      `${name} is a PostgreSQL ${type.sqlName}.${unchecked === null ? '' : ` The type is unchecked: ${unchecked}.`}`,
    ),
    go.type(
      goRangeMarker(name),
      go.struct([]),
      undefined,
      `${goRangeMarker(name)} tells ranges of ${type.sqlName} from those of every other type.`,
    ),
    go.function(
      `${unchecked === null ? 'Checked' : 'Unchecked'}_range`,
      [],
      [{ type: parts }],
      [
        go.return(
          go.composite(parts, [
            go.keyValue('Name', go.string(type.sqlName)),
            go.keyValue('Multirange', go.string(type.sqlMultirange)),
            ...(type.text
              ? [
                  go.keyValue('Text', go.string(type.text.type)),
                  go.keyValue('Collation', {
                    kind: 'function-literal',
                    parameters: [],
                    results: [{ type: runtime('Collation') }],
                    body: [go.return(type.text.collation)],
                  }),
                ]
              : []),
            ...(type.next ? [go.keyValue('next', id(type.next))] : []),
          ]),
        ),
      ],
      [{ type: marker }],
    ),
    ...(unchecked === null
      ? refusing(
          `New${name}`,
          name,
          makes,
          made,
          `is the ${type.sqlName} of its bounds, in the form the server stores it. The error, a *SQLError, is the server's: for a lower bound above the upper one, and for a bound its type does not have. Bounds with nothing between them make the empty range.${needs && `${needs}, and for two bounds the order of the collation.`}`,
        )
      : [
          go.function(
            `New${name}`,
            makes,
            [{ type: id(name) }],
            [go.return(made)],
            undefined,
            undefined,
            `New${name} is the ${type.sqlName} of its bounds as they are given. The type is unchecked: ${unchecked}.${needs && `${needs}.`}`,
          ),
        ]),
    ...(type.parses
      ? parsed(`Parse${name}`, name, 'Parse*Range', 'range syntax, [1,5), (,5] or empty,')
      : []),
    go.alias(
      multirange,
      go.indexList(runtime(`${kind}Multirange`), [bound, marker]),
      undefined,
      `${multirange} is a PostgreSQL ${type.sqlMultirange}.`,
    ),
    go.function(
      `New${multirange}`,
      [field('ranges', go.slice(id(name)))],
      [{ type: id(multirange) }],
      [go.return(go.call(runtime(`New${kind}Multirange`), [id('ranges')]))],
      undefined,
      undefined,
      unchecked === null
        ? `New${multirange} is the ${type.sqlMultirange} of ranges in any order: sorted, without the empty ones, and with each that overlaps or touches another joined to it.`
        : `New${multirange} is the ${type.sqlMultirange} of ranges as they are given.`,
    ),
    ...(type.parses
      ? parsed(
          `Parse${multirange}`,
          multirange,
          'Parse*Multirange',
          'multirange syntax, {[1,3),[5,7)},',
        )
      : []),
  ]
}

/** PostgreSQL's own range types, by their names; a multirange type is of the range type it is listed with. */
export const goBuiltinRanges = {
  int4range: ['Int4Range', 'Int4Multirange', 'int4multirange', 'int32', 'nextInt4'],
  int8range: ['Int8Range', 'Int8Multirange', 'int8multirange', 'int64', 'nextInt8'],
  numrange: ['NumRange', 'NumMultirange', 'nummultirange', 'Numeric', undefined],
  daterange: ['DateRange', 'DateMultirange', 'datemultirange', 'Date', 'nextDate'],
  tsrange: ['TsRange', 'TsMultirange', 'tsmultirange', 'Timestamp', undefined],
  tstzrange: ['TstzRange', 'TstzMultirange', 'tstzmultirange', 'Timestamptz', undefined],
} as const

/** The name the runtime package has for a range or multirange type of PostgreSQL's own. */
export const goBuiltinRange = (sqlName: string): string => {
  for (const [range, [name, multirange, sqlMultirange]] of Object.entries(goBuiltinRanges)) {
    if (range === sqlName) return name
    if (sqlMultirange === sqlName) return multirange
  }
  throw new Error(`${sqlName} is no range type of PostgreSQL's own`)
}

/** The declarations of PostgreSQL's own range types, in the runtime package itself. */
export const goBuiltinRangeDeclarations = (): GoDeclaration[] =>
  Object.entries(goBuiltinRanges).flatMap(
    ([sqlName, [name, multirange, sqlMultirange, bound, next]]) =>
      goRangeDeclarations(
        {
          name,
          multirange,
          sqlName,
          sqlMultirange,
          bound: id(bound),
          unchecked: null,
          text: null,
          parsedUnderSettings: false,
          parses: true,
          ...(next ? { next } : {}),
        },
        id,
      ),
  )
