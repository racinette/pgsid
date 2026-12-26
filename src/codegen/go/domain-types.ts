import type { DomainInfo } from '../../catalog/types.js'
import type { DomainConstructor, DomainNull } from '../shared/domain-constructors.js'
import { go, type GoDeclaration, type GoExpression, type GoField } from './ast.js'
import { byQualifiedName, goName } from './names.js'

/** The names a domain's declarations have in its package. */
export interface GoDomainNames {
  readonly type: string
  readonly new: string
  readonly mustNew: string
}

/**
 * The names the domains of a package declare, of which `taken` are the names of its other types and of what is
 * named after them. A name made of a domain's gives way to one of those, to a domain of that name, and to one made
 * before it in the order of the domains' names: it ends in an underscore.
 */
export function goDomainNames(
  domains: readonly DomainInfo[],
  taken: Iterable<string>,
): ReadonlyMap<DomainInfo, GoDomainNames> {
  const used = new Set([...taken, ...domains.map(({ name }) => goName(name))])
  const made = (name: string): string => {
    if (used.has(name)) return made(`${name}_`)
    used.add(name)
    return name
  }
  return new Map(
    [...domains].sort(byQualifiedName).map((domain) => {
      const type = goName(domain.name)
      return [domain, { type, new: made(`New${type}`), mustNew: made(`MustNew${type}`) }]
    }),
  )
}

/** The Go type beneath every domain, by what its values are compared and written with. */
export type GoDomainBottom =
  /** A type of the runtime package, by its name, or an array of it. */
  | { readonly kind: 'runtime'; readonly name: string }
  | { readonly kind: 'array' }
  | { readonly kind: 'enum' }
  | { readonly kind: 'composite' }
  | { readonly kind: 'range'; readonly checked: boolean }
  /** A string or an integer. */
  | { readonly kind: 'plain' }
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
  /** The text type of the values, or of their elements, with their collation. */
  readonly text: { readonly type: string; readonly collation: GoExpression } | null
  readonly modifier: number | null
  readonly mapped: boolean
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
}

const id = go.ident

/**
 * What a domain is in Go: a struct that holds the runtime's part of it, its constructor where a value can be
 * decided here, the method that tells the runtime what the domain is, and the methods of the type it is over.
 */
export function goDomainDeclarations(
  domain: GoDomainType,
  runtime: (name: string) => GoExpression,
): GoDeclaration[] {
  const { names, schema, name, constraints, bottom } = domain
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
  if (domain.mapped) told('Mapped')
  const nulls = {
    accepts: 'DomainAcceptsNull',
    refuses: 'DomainRefusesNull',
    evaluated: 'DomainChecksNull',
  }
  const parameters: GoField[] = [
    ...(settings ? [{ names: ['settings'], type: runtime('Settings') }] : []),
    { names: ['value'], type: bottom },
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
          go.call(
            go.selector(base, called),
            called === 'Key' ? [] : [go.call(go.selector(id('other'), 'Base'), [])],
          ),
        ),
      ],
      receiver,
    )
  }
  return [
    go.type(
      names.type,
      go.struct([{ type: id(part) }]),
      undefined,
      `${names.type} is a value of the domain ${schema}.${name}. The zero value is none of it.${constructed ? '' : ' A check of the domain is left to the server, which alone makes its values.'}`,
    ),
    ...(!constructed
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
              go.keyValue('Null', runtime(nulls[domain.null])),
              ...(domain.planned && constraints ? [go.keyValue('Planned', id('true'))] : []),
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
