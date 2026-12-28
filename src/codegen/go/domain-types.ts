import type { DomainInfo } from '../../catalog/types.js'
import type { DomainConstructor, DomainNull } from '../shared/domain-constructors.js'
import { go, type GoDeclaration, type GoExpression, type GoField } from './ast.js'
import { setNames as valuesNames, type LiteralSet, type SetColumn } from '../shared/literal-sets.js'
import { byQualifiedName, compareText, goLabelNames, goName } from './names.js'

/** The names a domain's declarations have in its package. */
export interface GoDomainNames {
  readonly type: string
  /** Its constructor's, or that of the reader of one with a list of values. */
  readonly new: string
  readonly mustNew: string
  /** Those of the functions that take a number, of one with a list of numbers. */
  readonly from?: { readonly new: string; readonly mustNew: string }
  /** Those of the values of its list, by the value, where it has one. */
  readonly members: ReadonlyMap<string, string>
}
export type GoColumnSetNames = GoDomainNames

const giver = (taken: Iterable<string>): ((name: string) => string) => {
  const used = new Set(taken)
  const made = (name: string): string => {
    if (used.has(name)) return made(`${name}_`)
    used.add(name)
    return name
  }
  return made
}

// What belongs to a type with a list of values, named as what belongs to an enum is, a number after its digits.
const setNames = (type: string, set: LiteralSet, made: (name: string) => string): GoDomainNames => {
  const names = valuesNames(set, goLabelNames)
  return {
    type,
    new: made(`Parse${type}`),
    mustNew: made(`MustParse${type}`),
    members: new Map(
      set.members.flatMap(({ value, constant }) =>
        constant ? [[value, made(`${type}${names.get(value)!}`)] as const] : [],
      ),
    ),
    ...(set.kind === 'string'
      ? {}
      : { from: { new: made(`${type}From`), mustNew: made(`Must${type}From`) } }),
  }
}

/** Every name the declarations of a domain have beside its type's. */
export const goNamesBeside = ({ new: made, mustNew, from, members }: GoDomainNames): string[] => [
  made,
  mustNew,
  ...(from ? [from.new, from.mustNew] : []),
  ...members.values(),
]

/** The names of a type with a list of values in a package that gives none of them. */
export const goListNames = (type: string, set: LiteralSet): GoDomainNames =>
  setNames(type, set, (name) => name)

/**
 * The names the columns of a package's tables that have a list of values declare, of which `taken` are all its other
 * names, to which a type's gives way as a function's does.
 */
export function goColumnSetNames(
  columns: readonly SetColumn[],
  taken: Iterable<string>,
): ReadonlyMap<SetColumn, GoColumnSetNames> {
  const made = giver(taken)
  const qualified = ({ schema, table, column }: SetColumn) => `${schema}.${table}.${column}`
  return new Map(
    [...columns]
      .sort((left, right) => compareText(qualified(left), qualified(right)))
      .map((column) => [
        column,
        setNames(made(`${goName(column.table)}${goName(column.column)}`), column.set, made),
      ]),
  )
}

/**
 * The names the domains of a package declare, of which `taken` are the names of its other types and of what is
 * named after them. A name made of a domain's gives way to one of those, to a domain of that name, and to one made
 * before it in the order of the domains' names: it ends in an underscore.
 */
export function goDomainNames(
  domains: readonly DomainInfo[],
  taken: Iterable<string>,
  setOf: (domain: DomainInfo) => LiteralSet | null,
): ReadonlyMap<DomainInfo, GoDomainNames> {
  const made = giver([...taken, ...domains.map(({ name }) => goName(name))])
  return new Map(
    [...domains].sort(byQualifiedName).map((domain) => {
      const type = goName(domain.name)
      const set = setOf(domain)
      return [
        domain,
        set
          ? setNames(type, set, made)
          : {
              type,
              new: made(`New${type}`),
              mustNew: made(`MustNew${type}`),
              members: new Map(),
            },
      ]
    }),
  )
}

/** The Go type beneath every domain, by what its values are compared and written with. */
export type GoDomainBottom =
  /** A type of the runtime package, by its name, or an array of it. */
  | { readonly kind: 'runtime'; readonly name: string }
  /** With the array type of each number of dimensions, where it has one of several. */
  | { readonly kind: 'array'; readonly choice: readonly GoExpression[] }
  | { readonly kind: 'enum' }
  | { readonly kind: 'composite' }
  | { readonly kind: 'range'; readonly checked: boolean }
  /** A string or an integer. */
  | { readonly kind: 'plain' }
  /** A type that nothing is known of. */
  | { readonly kind: 'external' }
  | { readonly kind: 'other' }

type Method = 'Equal' | 'Compare' | 'Key' | 'IsIdentical' | 'MarshalText'

const ordered: readonly Method[] = ['Equal', 'Compare', 'Key']
const plain: readonly Method[] = ['IsIdentical', 'MarshalText']
const methodsOf: Readonly<Record<string, readonly Method[]>> = {
  ...Object.fromEntries(
    [
      'Bit',
      'Char',
      'Cidr',
      'Date',
      'Inet',
      'LSN',
      'Macaddr',
      'Macaddr8',
      'Money',
      'TID',
      'Time',
      'Timestamp',
      'Timestamptz',
      'Timetz',
      'Tsvector',
      'Varbit',
    ].map((name) => [name, [...ordered, 'MarshalText']]),
  ),
  ...Object.fromEntries(
    [
      'ACLItem',
      'Box',
      'Circle',
      'JSONPath',
      'Line',
      'Lseg',
      'Path',
      'PgSnapshot',
      'Point',
      'Polygon',
      'Refcursor',
      'Regclass',
      'Regcollation',
      'Regconfig',
      'Regdictionary',
      'Regnamespace',
      'Regoper',
      'Regoperator',
      'Regproc',
      'Regprocedure',
      'Regrole',
      'Regtype',
      'Tsquery',
      'TxidSnapshot',
      'XML',
    ].map((name) => [name, plain]),
  ),
  Int2vector: ordered,
  OIDVector: ordered,
  Interval: [...ordered, ...plain],
  Numeric: [...ordered, ...plain],
  JSON: ['IsIdentical'],
  JSONB: ['Equal', 'Key', 'IsIdentical'],
}

const domainMethods = (bottom: GoDomainBottom): readonly Method[] => {
  switch (bottom.kind) {
    case 'runtime':
      return methodsOf[bottom.name] ?? []
    case 'array':
      return [...ordered, ...plain]
    case 'enum':
      return [...ordered, 'MarshalText']
    case 'range':
      return bottom.checked ? [...ordered, ...plain] : plain
    case 'external':
      return plain
    case 'composite':
    case 'plain':
      return ['MarshalText']
    case 'other':
      return []
  }
}

/** A domain as its Go declarations are made of it. */
export interface GoDomainType {
  readonly names: GoDomainNames
  readonly schema: string
  readonly name: string
  /** Its name as the server's messages have it, and under quote_all_identifiers. */
  readonly message: string
  readonly quoted: string
  /** The Go type it is over, and the one beneath every domain that one is over. */
  readonly base: GoExpression
  readonly bottom: GoExpression
  readonly of: GoDomainBottom
  /** Whether it is over another domain. */
  readonly layered: boolean
  /** The text type of the values, or of their elements, with their collation. */
  readonly text: { readonly type: string; readonly collation: GoExpression } | null
  readonly modifier: number | null
  readonly null: DomainNull
  /** Whether the server may fail as it plans the checks. */
  readonly planned: boolean
  /** The function of the domain's constraints with the type of its input; null where there is none. */
  readonly constraints: {
    readonly evaluate: string
    readonly input: string
    readonly settings: boolean
  } | null
  readonly constructor: DomainConstructor
  /** The values of one that has a list of them. */
  readonly set: {
    readonly members: readonly { readonly value: string; readonly expression: GoExpression }[]
    /** What refuses each other value of a domain, where no check has to be evaluated to tell. */
    readonly refusals: {
      readonly usual: string
      readonly named: readonly { readonly expression: GoExpression; readonly constraint: string }[]
    } | null
    readonly integers: boolean
    readonly alone: boolean
    /** The column whose list it is, with its table, where it is no domain's. */
    readonly column: string | null
  } | null
}

const id = go.ident

/**
 * What a domain is in Go: a struct that holds the runtime's part of it, its constructor where a value can be
 * decided here, the method that tells the runtime what the domain is, and the methods of the type it is over. One
 * with a list of values has a variable for each in place of a constructor, and a reader of their texts.
 */
export function goDomainDeclarations(
  domain: GoDomainType,
  runtime: (name: string) => GoExpression,
): GoDeclaration[] {
  const { names, schema, name, constraints, bottom, set } = domain
  const { constructed, refuses, settings } = domain.constructor
  const own = id(names.type)
  // The underscore, which no name of a method has, tells the part from what the type exports.
  const part = `${names.type[0]!.toLowerCase()}${names.type.slice(1)}_held`
  const receiver = [{ names: ['value'], type: own }]
  let beneath = go.call(go.index(runtime('FieldOf'), bottom), [go.string(name)])
  const told = (method: string, ...given: GoExpression[]): void => {
    beneath = go.call(go.selector(beneath, method), given)
  }
  if (domain.text) told('Text', go.string(domain.text.type), domain.text.collation)
  if (domain.modifier !== null) told('Modified', go.number(domain.modifier))
  const nulls = {
    accepts: 'DomainAcceptsNull',
    refuses: 'DomainRefusesNull',
    evaluated: 'DomainChecksNull',
  }
  const parameters: GoField[] = [
    ...(settings ? [{ names: ['settings'], type: runtime('Settings') }] : []),
    set ? { names: ['text'], type: id('string') } : { names: ['value'], type: bottom },
  ]
  const under = settings ? id('settings') : go.composite(runtime('Settings'))
  const typed = (function_: string) => go.index(runtime(function_), own)
  const method = (called: Method): GoDeclaration => {
    if (called === 'MarshalText')
      return go.function(
        called,
        [],
        [{ type: go.slice(id('byte')) }, { type: id('error') }],
        [go.return(go.call(runtime('DomainText'), [id('value')]))],
        receiver,
      )
    const base = go.call(go.selector(id('value'), 'Base'), [])
    // The arrays of a choice are compared by functions: their interface has no method of two of its values.
    const choice = domain.of.kind === 'array' && domain.of.choice.length > 0
    const other = called === 'Key' ? [] : [go.call(go.selector(id('other'), 'Base'), [])]
    const result = { Equal: 'bool', Compare: 'int', Key: 'string', IsIdentical: 'bool' }[called]
    return go.function(
      called,
      called === 'Key' ? [] : [{ names: ['other'], type: own }],
      [
        { type: id(result) },
        // An array's elements may have no order.
        ...(domain.of.kind === 'array' && called !== 'IsIdentical' ? [{ type: id('error') }] : []),
      ],
      [
        go.return(
          choice && !domain.layered
            ? go.call(runtime(`ArrayChoice${called}`), [base, ...other])
            : go.call(go.selector(base, called), other),
        ),
      ],
      receiver,
    )
  }
  // The functions that take a number of a list as the type beneath has it.
  const fromNumber = (from: NonNullable<GoDomainNames['from']>): GoDeclaration[] => {
    const given = [...(settings ? parameters.slice(0, 1) : []), { names: ['value'], type: bottom }]
    return [
      go.function(
        from.new,
        given,
        [{ type: own }, { type: id('error') }],
        [go.return(go.call(typed('NewDomain'), [under, id('value')]))],
        undefined,
        undefined,
        `${from.new} is ${names.new} for a number.`,
      ),
      go.function(
        from.mustNew,
        given,
        [{ type: own }],
        [
          go.return(
            go.call(runtime('MustDomain'), [
              go.call(id(from.new), [...(settings ? [id('settings')] : []), id('value')]),
            ]),
          ),
        ],
        undefined,
        undefined,
        `${from.mustNew} is ${from.new} for what is known to be a value; it panics with the error on any other.`,
      ),
    ]
  }
  // What a type with a list of values has beside what any domain has.
  const members = ({ members, integers, column }: NonNullable<GoDomainType['set']>) => {
    const pointer = [{ names: ['value'], type: go.pointer(own) }]
    const other = [{ names: ['other'], type: own }]
    const read = (called: string, function_: GoExpression): GoDeclaration =>
      go.function(
        called,
        [{ names: ['text'], type: go.slice(id('byte')) }],
        [{ type: id('error') }],
        [go.return(go.call(function_, [id('value'), id('text')]))],
        pointer,
      )
    const on = (
      called: string,
      given: GoField[],
      result: string,
      value: GoExpression,
    ): GoDeclaration =>
      go.function(called, given, [{ type: id(result) }], [go.return(value)], receiver)
    return [
      ...members.flatMap(({ value, expression }) => {
        const constant = names.members.get(value)
        return constant === undefined
          ? []
          : [
              go.var(
                constant,
                go.call(go.indexList(runtime('DomainMember'), [own, bottom]), [expression]),
              ),
            ]
      }),
      ...(constructed
        ? [
            go.function(
              names.new,
              parameters,
              [{ type: own }, { type: id('error') }],
              [go.return(go.call(typed('ParseMember'), [under, id('text')]))],
              undefined,
              undefined,
              column
                ? `${names.new} reads the text of a value as the type of the column is read. The error of any other, a *SQLError, has the code of the server's.`
                : `${names.new} reads the text of a value as the server reads one for a parameter of the domain. The error, a *SQLError, is the server's refusing it. It panics where a check turns on what is not known here.`,
            ),
            go.function(
              names.mustNew,
              parameters,
              [{ type: own }],
              [
                go.return(
                  go.call(runtime('MustDomain'), [
                    go.call(id(names.new), [...(settings ? [id('settings')] : []), id('text')]),
                  ]),
                ),
              ],
              undefined,
              undefined,
              `${names.mustNew} is ${names.new} for what is known to be a value; it panics with the error on any other.`,
            ),
          ]
        : []),
      ...(constructed && names.from ? fromNumber(names.from) : []),
      ...(constructed && !settings
        ? [
            read('UnmarshalJSON', go.indexList(runtime('UnmarshalMember'), [own, bottom])),
            read('UnmarshalText', typed('UnmarshalMemberText')),
          ]
        : []),
      on('IsValid', [], 'bool', go.call(runtime('IsMember'), [id('value')])),
      // An enum's label has these of its own.
      ...(domain.of.kind === 'enum'
        ? []
        : [
            on('Equal', other, 'bool', go.equal(id('value'), id('other'))),
            on('Key', [], 'string', go.call(runtime('MemberKey'), [id('value')])),
            ...(integers
              ? [
                  on(
                    'Compare',
                    other,
                    'int',
                    go.call(runtime('CompareMembers'), [id('value'), id('other')]),
                  ),
                ]
              : []),
          ]),
    ]
  }
  return [
    go.type(
      names.type,
      go.struct([{ type: id(part) }]),
      undefined,
      set?.column
        ? `${names.type} is a value the CHECKs of ${set.column} admit. The zero value is none of them.`
        : `${names.type} is a value of the domain ${schema}.${name}. The zero value is none of it.${constructed ? '' : ` A check of the domain is left to the server, which alone ${set ? 'reads its texts' : 'makes its values'}.`}`,
    ),
    ...(set ? members(set) : []),
    ...(!constructed || set
      ? []
      : refuses
        ? [
            go.function(
              names.new,
              parameters,
              [{ type: own }, { type: id('error') }],
              [go.return(go.call(typed('NewDomain'), [under, id('value')]))],
              undefined,
              undefined,
              `${names.new} is the value of the domain the server makes of this one. The error, a *SQLError, is the server's refusing it.${constraints ? ' It panics where a check turns on what is not known here.' : settings ? ' It panics where the settings lack one the answer turns on.' : ''}`,
            ),
            go.function(
              names.mustNew,
              parameters,
              [{ type: own }],
              [
                go.return(
                  go.call(runtime('MustDomain'), [
                    go.call(id(names.new), [...(settings ? [id('settings')] : []), id('value')]),
                  ]),
                ),
              ],
              undefined,
              undefined,
              `${names.mustNew} is ${names.new} for what is known to make one; it panics with the error on any other.`,
            ),
          ]
        : [
            go.function(
              names.new,
              parameters,
              [{ type: own }],
              [go.return(go.call(typed('DirectDomain'), [id('value')]))],
              undefined,
              undefined,
              `${names.new} is the value of the domain, which refuses none of the type beneath it.`,
            ),
          ]),
    go.alias(part, go.indexList(runtime('Domain'), [own, domain.base])),
    go.function(
      'Domain_type',
      [],
      [{ type: runtime('DomainType') }],
      [
        go.return(
          go.call(runtime('DomainTypeOf'), [
            go.composite(go.indexList(runtime('DomainParts'), [own, bottom]), [
              go.keyValue('Schema', go.string(schema)),
              go.keyValue('Name', go.string(name)),
              go.keyValue('Message', go.string(domain.message)),
              go.keyValue('Quoted', go.string(domain.quoted)),
              go.keyValue('Beneath', beneath),
              ...(domain.of.kind === 'array' && domain.of.choice.length > 0
                ? [
                    go.keyValue(
                      'Arrays',
                      go.composite(
                        go.slice(bottom),
                        domain.of.choice.map((array) => go.composite(array)),
                      ),
                    ),
                  ]
                : []),
              go.keyValue('Null', runtime(nulls[domain.null])),
              ...(domain.planned && constraints ? [go.keyValue('Planned', id('true'))] : []),
              ...(set
                ? [
                    go.keyValue(
                      'Members',
                      go.composite(
                        go.slice(bottom),
                        set.members.map(({ expression }) => expression),
                      ),
                    ),
                    ...(set.refusals
                      ? [
                          go.keyValue('Refusing', go.string(set.refusals.usual)),
                          ...(set.refusals.named.length
                            ? [
                                go.keyValue(
                                  'Refused',
                                  go.composite(
                                    go.slice(go.index(runtime('DomainRefusal'), bottom)),
                                    set.refusals.named.map(({ expression, constraint }) =>
                                      go.composite(go.index(runtime('DomainRefusal'), bottom), [
                                        go.keyValue('Value', expression),
                                        go.keyValue('Constraint', go.string(constraint)),
                                      ]),
                                    ),
                                  ),
                                ),
                              ]
                            : []),
                        ]
                      : []),
                    ...(set.alone ? [go.keyValue('Alone', id('true'))] : []),
                    ...(set.column ? [go.keyValue('Column', go.string(set.column))] : []),
                  ]
                : []),
              ...(constraints
                ? [
                    go.keyValue('Constraints', {
                      kind: 'function-literal',
                      parameters: [
                        { names: ['settings'], type: runtime('Settings') },
                        { names: ['value'], type: go.index(runtime('CheckValue'), own) },
                      ],
                      results: [
                        { type: go.slice(runtime('CheckEvaluation')) },
                        { type: id('error') },
                      ],
                      body: [
                        go.return(
                          go.call(id(constraints.evaluate), [
                            ...(constraints.settings ? [id('settings')] : []),
                            go.composite(id(constraints.input), [
                              go.keyValue('Value', id('value')),
                            ]),
                          ]),
                        ),
                      ],
                    }),
                  ]
                : []),
            ]),
          ]),
        ),
      ],
      [{ type: own }],
    ),
    ...domainMethods(domain.of).map(method),
  ]
}
