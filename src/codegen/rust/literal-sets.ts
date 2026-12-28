import type { CatalogSnapshot, DomainInfo, TableInfo } from '../../catalog/types.js'
import { splitQualifiedName } from '../../catalog/qualified-name.js'
import type { OutputCheckCases, OutputLiterals } from '../../query/check-cases.js'
import {
  domainSet,
  listedSet,
  setColumns,
  setNames,
  type LiteralKind,
  type LiteralSet,
  type SetColumn,
} from '../shared/literal-sets.js'
import { domainChain } from '../shared/type-operators.js'
import {
  isRustStd,
  rust,
  type RustExpression,
  type RustFunction,
  type RustItem,
  type RustPattern,
  type RustType,
} from './ast.js'
import { rustEnumVariants, rustFreeName, rustTypeName } from './names.js'
import {
  rustDeclaredType,
  rustDomainBase,
  rustRuntime,
  type RustTypeContext,
} from './type-mapping.js'

// The Rust type of a list of values: an enum with a variant for each, whose order is that of the type beneath. A
// domain's and a column's differ in what refuses a value that is none of them.

/** The variant of each value of a list, by the value: named as an enum's labels are, a number after its digits. */
export const rustSetVariants = (set: LiteralSet): ReadonlyMap<string, string> =>
  setNames(set, rustEnumVariants)

/** The pattern that matches a value of a list of the type `path` names, or null for one that is not in it. */
export const rustSetPattern = (
  set: LiteralSet,
  path: readonly string[],
  value: string,
): RustPattern | null => {
  const variant = rustSetVariants(set).get(value)
  if (variant === undefined) return null
  const named = [...path, variant]
  return set.members.find((member) => member.value === value)!.constant
    ? { kind: 'path', path: named }
    : { kind: 'tuple-struct', path: named, items: [{ kind: 'wild' }] }
}

/** The list a query's result column holds where no column or domain has it, of the Rust type it would have. */
export function rustListedSet(type: RustType, literals: OutputLiterals): LiteralSet | null {
  const kind = ((): LiteralKind | null => {
    if (isRustStd(type, 'String')) return 'string'
    if (type.kind !== 'path' || type.path.length !== 1 || type.generics) return null
    if (type.path[0] === 'i64') return 'bigint'
    return type.path[0] === 'i16' || type.path[0] === 'i32' ? 'number' : null
  })()
  const integer = literals.kind === 'number' || literals.kind === 'bigint'
  return kind !== null &&
    (literals.kind === 'string' ? kind === 'string' : integer && kind !== 'string')
    ? listedSet(kind, literals.written)
    : null
}

/**
 * The names of the types of a schema's columns that hold one of a list, which no object of the database gives: an
 * underscore ends one for as long as another type of the module has it.
 */
export function rustColumnTypeNames(
  schema: string,
  catalog: CatalogSnapshot,
  casesOf: (table: TableInfo) => Pick<OutputCheckCases, 'literals'> | undefined,
): (column: Pick<SetColumn, 'table' | 'column'>) => string {
  const tables = catalog.tables.filter(({ relkind }) => relkind !== 'S')
  const taken = new Set(
    [
      ...[...catalog.enums, ...catalog.domains, ...catalog.compositeTypes, ...tables].map(
        (item) => ({
          schema: item.schema,
          names: [rustTypeName(item.name)],
        }),
      ),
      ...tables.map((item) => ({
        schema: item.schema,
        names: [`${rustTypeName(item.name)}CheckInput`],
      })),
      ...(catalog.rangeTypes ?? []).flatMap((range) => [
        { schema: range.schema, names: [rustTypeName(range.name)] },
        { schema: range.multirangeSchema, names: [rustTypeName(range.multirangeName)] },
      ]),
    ].flatMap((item) => (item.schema === schema ? item.names : [])),
  )
  const names = new Map(
    setColumns(catalog, casesOf)
      .filter((item) => item.schema === schema)
      .map(({ table, column }) => [
        JSON.stringify([table, column]),
        rustFreeName(`${rustTypeName(table)}${rustTypeName(column)}`, taken),
      ]),
  )
  return ({ table, column }) => names.get(JSON.stringify([table, column]))!
}

const text = rust.ref(rust.path('str'), 'static')
const own = rust.path('Self')
const refused = rust.result(own, rust.path(...rustRuntime, 'SqlError'))
const runtime = (...path: string[]): RustExpression =>
  rust.expressionPath(...rustRuntime, 'literal_set', ...path)

// A value as the runtime is told it: a string, an integer, or the variant of an enum's label.
interface Written {
  readonly type: RustType
  readonly value: (value: string) => RustExpression
}
const integerTypes = new Set(['i16', 'i32', 'i64'])
const plainWritten = (bottom: RustType): Written =>
  bottom.kind === 'path' && integerTypes.has(bottom.path.at(-1)!)
    ? { type: bottom, value: (value) => rust.number(value) }
    : { type: text, value: rust.string }

function setItems(
  name: string,
  owner: string,
  doc: string,
  set: LiteralSet,
  written: Written,
  domain: DomainInfo | null,
  functions: readonly RustFunction[],
): RustItem[] {
  const variants = rustSetVariants(set)
  const variantOf = (value: string): RustExpression =>
    rust.expressionPath('Self', variants.get(value)!)
  const held = rust.path(...rustRuntime, 'FromServer')
  return [
    {
      kind: 'enum',
      name,
      visibility: 'pub',
      attributes: [
        rust.derive('Debug', 'Clone', 'Copy', 'PartialEq', 'Eq', 'Hash', 'PartialOrd', 'Ord'),
      ],
      doc,
      variants: set.members.map(({ value, constant }) => ({
        name: variants.get(value)!,
        ...(constant ? {} : { fields: { kind: 'tuple' as const, items: [{ type: held }] } }),
      })),
    },
    {
      kind: 'macro',
      path: [...rustRuntime, 'literal_set'],
      arguments: [
        rust.ident(name),
        rust.string(owner),
        domain
          ? rust.call(rust.stdValue('Some'), {
              kind: 'tuple',
              items: [rust.string(domain.schema), rust.string(domain.name)],
            })
          : rust.stdValue('None'),
        { kind: 'type', type: written.type },
        {
          kind: 'array',
          items: set.members.map(({ value, constant }) => ({
            kind: 'tuple',
            items: [
              constant
                ? variantOf(value)
                : rust.call(
                    variantOf(value),
                    rust.expressionPath(...rustRuntime, 'FromServer', 'HELD'),
                  ),
              written.value(value),
            ],
          })),
        },
      ],
    },
    ...(functions.length
      ? [{ kind: 'impl' as const, type: rust.path(name), items: [...functions] }]
      : []),
  ]
}

const textParameter = { pattern: rust.binding('text'), type: rust.ref(rust.path('str')) }
const keyFunction = (label: boolean): RustFunction => ({
  kind: 'fn',
  name: 'key',
  visibility: 'pub',
  doc: 'The text, which two values share exactly where they are equal.',
  receiver: '&self',
  parameters: [],
  result: text,
  body: [
    rust.return(
      label
        ? rust.method(rust.method(rust.ident('self'), 'value'), 'key')
        : rust.method(rust.ident('self'), 'value'),
    ),
  ],
})

const reading = (name: string, made: string, ...settings: RustExpression[]): RustItem => ({
  kind: 'macro',
  path: [...rustRuntime, 'literal_set_reading'],
  arguments: [rust.ident(name), runtime(made), ...settings],
})

// What makes a value of one of the type beneath, where that is a number: as its text is read, with the settings before
// it where the reader of texts takes them.
const fromNumber = (
  name: string,
  bottom: RustType,
  settings: boolean,
  made: (settings: RustExpression, value: RustExpression) => RustExpression,
): RustItem => {
  const given: RustType = settings
    ? { kind: 'tuple', items: [rust.ref(rust.path(...rustRuntime, 'Settings')), bottom] }
    : bottom
  const value = rust.binding('value')
  return {
    kind: 'impl',
    trait: rust.generic(['', 'core', 'convert', 'TryFrom'], given),
    type: rust.path(name),
    items: [
      { kind: 'type', name: 'Error', type: rust.path(...rustRuntime, 'SqlError') },
      {
        kind: 'fn',
        name: 'try_from',
        attributes: [{ path: 'track_caller' }],
        doc: 'The value a number is, or its refusal, which is that of its text.',
        parameters: [
          {
            pattern: settings ? { kind: 'tuple', items: [rust.binding('settings'), value] } : value,
            type: given,
          },
        ],
        result: refused,
        body: [
          rust.return(
            made(
              settings
                ? rust.ident('settings')
                : rust.ref_(rust.call(rust.expressionPath(...rustRuntime, 'Settings', 'default'))),
              rust.ref_(rust.ident('value')),
            ),
          ),
        ],
      },
    ],
  }
}

/** What makes a value of a domain that holds one of a list of numbers of a number. */
export const rustNumberDomain = (
  domain: DomainInfo,
  catalog: CatalogSnapshot,
  context: RustTypeContext,
  settings: boolean,
): RustItem =>
  fromNumber(
    rustTypeName(domain.name),
    rustSetBottom(domain, catalog, context),
    settings,
    (given, value) => rust.call(runtime('from_base'), given, value),
  )

/** The type of a column's list, or of a query's result column that has one of its own. */
export function rustColumnSetItems(
  name: string,
  owner: string,
  set: LiteralSet,
  bottom: RustType,
): RustItem[] {
  return [
    ...setItems(
      name,
      owner,
      `The values the CHECKs of ${owner} admit.`,
      set,
      plainWritten(bottom),
      null,
      [
        {
          kind: 'fn',
          name: 'parse',
          visibility: 'pub',
          doc: "Reads the text of a value as the type beneath is read, and refuses what the CHECKs do not admit with the code of the server's refusal.",
          parameters: [textParameter],
          result: refused,
          body: [rust.return(rust.call(runtime('parse_column'), rust.ident('text')))],
        },
        ...(set.kind === 'string' ? [keyFunction(false)] : []),
      ],
    ),
    reading(name, 'from_column'),
    ...(set.kind === 'string'
      ? []
      : [fromNumber(name, bottom, false, (_, value) => rust.call(runtime('from_column'), value))]),
  ]
}

/** The type beneath every domain a domain is over. */
export const rustSetBottom = (
  domain: DomainInfo,
  catalog: CatalogSnapshot,
  context: RustTypeContext,
): RustType => rustDomainBase(domainChain(domain, catalog).at(-1)!, catalog, context)

// How the values of a domain that holds one of a list are written, and whether they are an enum's labels.
function domainWritten(
  domain: DomainInfo,
  catalog: CatalogSnapshot,
  context: RustTypeContext,
): Written & { readonly label: boolean } {
  const bottom = rustSetBottom(domain, catalog, context)
  const base = splitQualifiedName(domainChain(domain, catalog).at(-1)!.baseTypeName)
  const enumeration = catalog.enums.find(
    (item) => item.schema === base.schema && item.name === base.name,
  )
  if (!enumeration) return { ...plainWritten(bottom), label: false }
  const labels = rustEnumVariants(enumeration.values)
  const { path } = rustDeclaredType(enumeration.schema, enumeration.name, context) as {
    path: string[]
  }
  return {
    type: bottom,
    value: (value) => rust.expressionPath(...path, labels[enumeration.values.indexOf(value)]!),
    label: true,
  }
}

/** What refuses each value that is none of a domain's list, as the runtime is told it; none where the checks tell. */
export function rustSetRefusals(
  domain: DomainInfo,
  { refusals }: LiteralSet,
  catalog: CatalogSnapshot,
  context: RustTypeContext,
): RustExpression {
  if (!refusals) return rust.stdValue('None')
  const { value } = domainWritten(domain, catalog, context)
  return rust.call(
    rust.stdValue('Some'),
    rust.call(
      runtime('Refusals', 'new'),
      rust.string(refusals.usual.constraint),
      rust.ref_({
        kind: 'array',
        items: refusals.named.map((item) => ({
          kind: 'tuple',
          items: [value(item.value), rust.string(item.check.constraint)],
        })),
      }),
    ),
  )
}

/**
 * The type of a domain that holds one of a list. `parse` is its reader of texts where it has one.
 */
export function rustDomainSetItems(
  domain: DomainInfo,
  set: LiteralSet,
  catalog: CatalogSnapshot,
  context: RustTypeContext,
  parse: RustFunction | null,
): RustItem[] {
  const name = rustTypeName(domain.name)
  const chain = domainChain(domain, catalog)
  const written = domainWritten(domain, catalog, context)
  const within = chain[1]
  const over = within && domainSet(within, catalog)
  const beneath = rustDomainBase(domain, catalog, context)
  const value = rust.method(rust.ident('self'), 'value')
  const intoBase: RustFunction = {
    kind: 'fn',
    name: 'into_base',
    visibility: 'pub',
    doc: 'The value of the type the domain is over.',
    receiver: 'self',
    parameters: [],
    result: beneath,
    body: [
      rust.return(
        over
          ? rust.method(
              rust.call(
                {
                  kind: 'qualified',
                  type: beneath,
                  trait: rust.path(...rustRuntime, 'literal_set', 'LiteralSet'),
                  name: 'find',
                },
                rust.ref_(rust.call(runtime('Literal', 'held'), value)),
              ),
              'expect',
              rust.string('a value of the domain is one of the domain beneath'),
            )
          : within
            ? rust.call(
                {
                  kind: 'qualified',
                  type: beneath,
                  trait: rust.path(...rustRuntime, 'domain', 'Newtype'),
                  name: 'of',
                },
                rust.call(runtime('Literal', 'held'), value),
              )
            : rust.call(runtime('Literal', 'held'), value),
      ),
    ],
  }
  return [
    ...setItems(
      name,
      `${domain.schema}.${domain.name}`,
      `The values of the domain ${domain.schema}.${domain.name}.${parse ? '' : ' A check of it is left to the server, which alone reads its texts.'}`,
      set,
      written,
      domain,
      [
        ...(parse ? [parse] : []),
        intoBase,
        ...(set.kind === 'string' ? [keyFunction(written.label)] : []),
      ],
    ),
    ...(parse && set.alone
      ? [
          reading(
            name,
            'from_base',
            rust.call(rust.expressionPath(...rustRuntime, 'Settings', 'default')),
          ),
        ]
      : []),
  ]
}
