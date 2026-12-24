import { join } from 'node:path'
import type { CatalogSnapshot, DomainInfo, TableInfo } from '../../catalog/types.js'
import type { Config } from '../../config/schema.js'
import type { OutputCheckCases, OutputLiterals } from '../../query/check-cases.js'
import type { SchemaDomainLiterals, SchemaRelationAnalyses } from '../../schema-analysis.js'
import {
  isRustStd,
  printRustFile,
  rust,
  type RustExpression,
  type RustFunction,
  type RustItem,
  type RustPattern,
  type RustStatement,
  type RustType,
} from './ast.js'
import {
  assertUniqueRustNames,
  GeneratedRustNameCollisionError,
  rustEnumVariants,
  rustFieldName,
  rustTypeName,
  uniqueNames,
} from './names.js'
import {
  nullableRustType,
  rustArrayBound,
  rustTextArray,
  rustTextType,
  resolveRustColumnType,
  resolveRustType,
  rustDeclaredCopy,
  rustDeclaredMultirangeReached,
  rustDeclaredType,
  rustDomainBase,
  rustRowTypeDeclared,
  rustRowTypeModule,
  rustRangeTypeModule,
  rustRowTypeRelations,
  rustTextRange,
  rustTextSettled,
  rustProjectPath,
  rustRuntime,
  rustSchemaModule,
  rustTypeIsCopy,
  rustValues,
  UnsupportedRustTypeError,
  type RustTypeContext,
  rustValueDerive,
  rustEncodedReached,
} from './type-mapping.js'
import { rustMessageName, rustSettings, rustSettingsParameter } from './setting-parameter.js'
import { rustValueArtifacts } from './values.js'
import { rustVersionAssertion } from './version.js'
import {
  columnCollation,
  compositeFieldCollation,
  domainCollation,
  type ColumnCollation,
} from '../shared/column-collations.js'
import { domainMessageName } from '../shared/check-inputs.js'
import { rangeSupport, type RangeSupport } from '../shared/range-support.js'
import { generatorVersion } from '../shared/generator-version.js'
import {
  planRustChecks,
  rustCheckItems,
  rustInputReadings,
  rustParameterReading,
  type Input,
  type RustCheckPlan,
} from './checks.js'

type Artifact = { path: string; content: string }

const postgres = (name: string): string => `postgres(name = ${JSON.stringify(name)})`
const boxError: RustType = rust.boxError()
const typeParameter: { pattern: { kind: 'ident'; name: string }; type: RustType } = {
  pattern: { kind: 'ident', name: 'ty' },
  type: rust.ref(rust.path('postgres_types', 'Type')),
}

const outParameter: { pattern: RustPattern; type: RustType } = {
  pattern: rust.binding('out'),
  type: { kind: 'reference', mutable: true, type: rust.path('bytes', 'BytesMut') },
}

// `ToSql::to_sql_checked` as postgres-types' `to_sql_checked!` writes it, but with the standard
// library's names global: the macro names `Box` unqualified, which an item of the module the impl
// is in may take.
const toSqlChecked = (): RustFunction => ({
  kind: 'fn',
  name: 'to_sql_checked',
  receiver: '&self',
  parameters: [typeParameter, outParameter],
  result: rust.result(rust.path('postgres_types', 'IsNull'), boxError),
  body: [
    rust.if(
      {
        kind: 'unary',
        operator: '!',
        operand: rust.call(
          {
            kind: 'qualified',
            type: rust.path('Self'),
            trait: rust.path('postgres_types', 'ToSql'),
            name: 'accepts',
          },
          rust.ident('ty'),
        ),
      },
      [
        rust.expression({
          kind: 'return',
          value: rust.call(
            rust.stdValue('Err'),
            rust.call(
              rust.stdValue('Box', 'new'),
              rust.call(
                {
                  kind: 'path',
                  path: ['postgres_types', 'WrongType', 'new'],
                  generics: [rust.path('Self')],
                },
                rust.method(rust.ident('ty'), 'clone'),
              ),
            ),
          ),
        }),
      ],
    ),
    rust.return(
      rust.call(
        rust.expressionPath('postgres_types', 'ToSql', 'to_sql'),
        rust.ident('self'),
        rust.ident('ty'),
        rust.ident('out'),
      ),
    ),
  ],
})

// An enum is read by the derived `FromSql` and written by its own `ToSql`, which is the derived
// one's but for `to_sql_checked`: it writes a label and accepts the enum of the same labels.
function enumItems(schema: string, name: string, labels: readonly string[]): RustItem[] {
  const variants = rustEnumVariants(labels)
  const typeName = rustTypeName(name)
  return [
    {
      kind: 'enum',
      name: typeName,
      visibility: 'pub',
      attributes: [
        rust.derive('Debug', 'Clone', 'Copy', 'PartialEq', 'Eq', 'Hash', 'postgres_types::FromSql'),
        { path: postgres(name) },
      ],
      doc: `The enum ${schema}.${name}.`,
      variants: labels.map((label, index) => ({
        name: variants[index]!,
        attributes: [{ path: postgres(label) }],
      })),
    },
    {
      kind: 'impl',
      trait: rust.path('postgres_types', 'ToSql'),
      type: rust.path(typeName),
      items: [
        {
          kind: 'fn',
          name: 'to_sql',
          receiver: '&self',
          // The label alone is written, whatever the type.
          parameters: [{ ...typeParameter, pattern: rust.binding('_ty') }, outParameter],
          result: rust.result(rust.path('postgres_types', 'IsNull'), boxError),
          body: [
            rust.expression(
              rust.method(
                rust.ident('out'),
                'extend_from_slice',
                rust.method(
                  {
                    kind: 'match',
                    value: { kind: 'unary', operator: '*', operand: rust.ident('self') },
                    arms: labels.map((label, index) => ({
                      pattern: { kind: 'path' as const, path: ['Self', variants[index]!] },
                      body: rust.string(label),
                    })),
                  },
                  'as_bytes',
                ),
              ),
            ),
            rust.return(
              rust.call(rust.stdValue('Ok'), rust.expressionPath('postgres_types', 'IsNull', 'No')),
            ),
          ],
        },
        {
          kind: 'fn',
          name: 'accepts',
          parameters: [typeParameter],
          result: rust.path('bool'),
          body: [
            rust.return({
              kind: 'binary',
              operator: '&&',
              left: {
                kind: 'binary',
                operator: '==',
                left: rust.method(rust.ident('ty'), 'name'),
                right: rust.string(name),
              },
              right: {
                kind: 'match',
                value: rust.method(rust.ident('ty'), 'kind'),
                arms: [
                  {
                    pattern: {
                      kind: 'tuple-struct',
                      path: ['postgres_types', 'Kind', 'Enum'],
                      items: [rust.binding('labels')],
                    },
                    body: {
                      kind: 'binary',
                      operator: '&&',
                      left: {
                        kind: 'binary',
                        operator: '==',
                        left: rust.method(rust.ident('labels'), 'len'),
                        right: rust.number(labels.length),
                      },
                      right: rust.method(rust.method(rust.ident('labels'), 'iter'), 'all', {
                        kind: 'closure',
                        parameters: [{ pattern: rust.binding('label') }],
                        body: rust.method(
                          { kind: 'array', items: labels.map((label) => rust.string(label)) },
                          'contains',
                          rust.ref_(rust.method(rust.ident('label'), 'as_str')),
                        ),
                      }),
                    },
                  },
                  { pattern: { kind: 'wild' }, body: rust.bool(false) },
                ],
              },
            }),
          ],
        },
        toSqlChecked(),
      ],
    },
    declaredImpl(rust.path(typeName), {
      base: runtimeType('element', 'EnumLabel'),
      value: owned({
        kind: 'match',
        value: { kind: 'unary', operator: '*', operand: rust.ident('self') },
        arms: labels.map((label, index) => ({
          pattern: { kind: 'path' as const, path: ['Self', variants[index]!] },
          body: rust.call(
            rust.expressionPath(...rustRuntime, 'element', 'EnumLabel', 'new'),
            rust.number(index),
            rust.string(label),
          ),
        })),
      }),
      from: [
        rust.return({
          kind: 'match',
          value: rust.method(rust.ident('base'), 'label'),
          arms: [
            ...labels.map((label, index) => ({
              pattern: { kind: 'literal' as const, value: rust.string(label) },
              body: rust.call(rust.stdValue('Ok'), rust.expressionPath('Self', variants[index]!)),
            })),
            {
              pattern: { kind: 'wild' as const },
              body: rust.call(
                rust.stdValue('Err'),
                rust.method(rust.ident('base'), 'refused', rust.string(quotedName(name))),
              ),
            },
          ],
        }),
      ],
    }),
  ]
}

const runtimeType = (...names: string[]): RustType => rust.path(...rustRuntime, ...names)
const staticText = rust.ref(rust.path('str'), 'static')
const cow = (variant: string): RustExpression =>
  rust.expressionPath('', 'std', 'borrow', 'Cow', variant)
const owned = (value: RustExpression): RustExpression => rust.call(cow('Owned'), value)

// What makes a type an element of an array through another: a domain through its base type, and an
// enum through its label.
function declaredImpl(
  type: RustType,
  declared: {
    base: RustType
    // The base type's value, from `self`.
    value: RustExpression
    // The value of `base`, which text was read as.
    from: RustStatement[]
    // What `from` names the domain the text is read as by, where it does.
    domain?: string
    // Further functions of the trait.
    functions?: readonly RustFunction[]
  },
): RustItem {
  const { base, value, from, domain, functions = [] } = declared
  return {
    kind: 'impl',
    trait: runtimeType('element', 'Declared'),
    type,
    items: [
      { kind: 'type', name: 'Base', type: base },
      {
        kind: 'fn',
        name: 'base',
        receiver: '&self',
        parameters: [],
        result: rust.generic(['', 'std', 'borrow', 'Cow'], { kind: 'lifetime', name: '_' }, base),
        body: [rust.return(value)],
      },
      {
        kind: 'fn',
        name: 'from_base',
        parameters: [
          rustSettingsParameter(from),
          { pattern: rust.binding('base'), type: base },
          { pattern: rust.binding(domain ?? '_domain'), type: staticText },
        ],
        result: rust.result(rust.path('Self'), runtimeType('SqlError')),
        body: from,
      },
      ...functions,
    ],
  }
}

// A domain as an array's element: read of text through its base type and its constraints, and a NULL
// refused as they refuse it.
function domainElement(
  domain: DomainInfo,
  catalog: CatalogSnapshot,
  context: RustTypeContext,
  literals: { base: string; literals: OutputLiterals; variants: readonly string[] } | null,
  checked: boolean,
): RustItem {
  const base = rustDomainBase(domain, catalog, context)
  const chain: DomainInfo[] = []
  for (
    let layer: DomainInfo | undefined = domain;
    layer && !chain.includes(layer);
    layer = catalog.domains.find((item) => item.oid === layer!.baseTypeOid)
  )
    chain.push(layer)
  const message = (text: (name: string) => string) =>
    rustMessageName(text(domainMessageName(domain)), text(domainMessageName(domain, true)))
  const refusal = (value: RustExpression): RustExpression =>
    rust.call(
      rust.expressionPath(...rustRuntime, 'element', 'domain_refusal'),
      message((name) => name),
      rust.call(rust.expressionPath('Self', 'check_constraints'), rustSettings(), value),
    )
  const checkValue = (name: string) => rust.expressionPath(...rustRuntime, 'CheckValue', name)
  const sqlError = (code: string, text: RustExpression): RustExpression =>
    rust.call(
      rust.expressionPath(...rustRuntime, 'SqlError', 'new'),
      rust.method(rust.string(code), 'to_owned'),
      rust.method(text, 'to_owned'),
    )
  const checks = chain.flatMap((layer) => layer.checks)
  const made: RustStatement[] = literals
    ? [
        rust.return({
          kind: 'match',
          value:
            literals.base === 'String'
              ? rust.method(rust.ident('base'), 'as_str')
              : rust.ident('base'),
          arms: [
            ...literals.literals.values.map((value, index) => ({
              pattern: {
                kind: 'literal' as const,
                value: literals.base === 'String' ? rust.string(value) : rust.number(value),
              },
              body: rust.call(
                rust.stdValue('Ok'),
                rust.expressionPath('Self', literals.variants[index]!),
              ),
            })),
            {
              pattern: { kind: 'wild' as const },
              // Which of several constraints refuses a value the enum has not is not known here.
              body:
                checks.length === 1
                  ? rust.call(
                      rust.stdValue('Err'),
                      rust.call(
                        rust.expressionPath(...rustRuntime, 'SqlError', 'new'),
                        rust.method(rust.string('23514'), 'to_owned'),
                        rust.macro(
                          'format',
                          rust.string(
                            `value for domain {domain} violates check constraint "${checks[0]!.name.replaceAll('{', '{{').replaceAll('}', '}}')}"`,
                          ),
                        ),
                      ),
                    )
                  : rust.call(
                      rust.expressionPath(...rustRuntime, 'unanswered'),
                      rust.string(`${domain.schema}.${domain.name}`),
                      rust.string('Which constraint refuses the value is not known.'),
                      rust.ref_({ kind: 'array', items: [] }),
                      rust.stdValue('None'),
                    ),
            },
          ],
        }),
      ]
    : [
        rust.return(
          rust.call(rust.stdValue('Ok'), rust.call(rust.ident('Self'), rust.ident('base'))),
        ),
      ]
  const nullRefused = checked
    ? refusal(checkValue('Null'))
    : chain.some((layer) => layer.notNull)
      ? rust.call(
          rust.stdValue('Some'),
          sqlError(
            '23502',
            message((name) => `domain ${name} does not allow null values`),
          ),
        )
      : null
  const textType = rustTextType(domain.baseTypeName, catalog, domain.baseTypeOid)
  const functions: RustFunction[] = []
  const ownName = message((name) => name)
  functions.push({
    kind: 'fn',
    name: 'domain_name',
    parameters: [rustSettingsParameter(ownName)],
    result: staticText,
    body: [rust.return(ownName)],
  })
  if (checked) {
    const refused = refusal(rust.call(checkValue('Value'), rust.ident('self')))
    functions.push({
      kind: 'fn',
      name: 'refused',
      receiver: '&self',
      parameters: [rustSettingsParameter(refused)],
      result: rust.option(runtimeType('SqlError')),
      body: [rust.return(refused)],
    })
  }
  if (nullRefused)
    functions.push({
      kind: 'fn',
      name: 'null_refused',
      parameters: [rustSettingsParameter(nullRefused)],
      result: rust.option(runtimeType('SqlError')),
      body: [rust.return(nullRefused)],
    })
  if (rustEncodedReached(domain.baseTypeName, catalog, domain.baseTypeOid))
    functions.push({
      kind: 'fn',
      name: 'carry_declared',
      receiver: '&mut self',
      parameters: [{ pattern: rust.binding('settings'), type: rust.ref(runtimeType('Settings')) }],
      body: [
        rust.expression(
          rust.call(
            rust.expressionPath(...rustRuntime, 'CarriesSettings', 'carry_settings'),
            rust.ident('self'),
            rust.ident('settings'),
          ),
        ),
      ],
    })
  if (textType) {
    if (!literals)
      functions.push({
        kind: 'fn',
        name: 'cut_declared',
        receiver: '&mut self',
        parameters: [{ pattern: rust.binding('string'), type: rust.std('String') }],
        body: [
          rust.expression(
            rust.call(
              rust.expressionPath(...rustRuntime, 'Element', 'cut'),
              { kind: 'unary', operator: '&mut ', operand: rust.field(rust.ident('self'), '0') },
              rust.ident('string'),
            ),
          ),
        ],
      })
    functions.push(textFunction(textType, domainCollation(domain, catalog) ?? 'default', context))
  }
  return declaredImpl(rust.path(rustTypeName(domain.name)), {
    base,
    value: literals
      ? owned(
          literals.base === 'String'
            ? rust.method(rust.method(rust.ident('self'), 'value'), 'to_owned')
            : rust.method(rust.ident('self'), 'value'),
        )
      : rust.call(cow('Borrowed'), rust.ref_(rust.field(rust.ident('self'), '0'))),
    from: made,
    ...(literals && checks.length === 1 ? { domain: 'domain' } : {}),
    functions,
  })
}

// A composite as an array's element, whose text is made of its fields'.
function compositeElement(type: RustType, fields: readonly string[], carries: boolean): RustItem[] {
  const element = (name: string) => rust.expressionPath(...rustRuntime, 'element', name)
  const own = (field: string) => rust.ref_(rust.field(rust.ident('self'), field))
  return [
    { kind: 'impl', trait: runtimeType('PlainElement'), type, items: [] },
    {
      kind: 'impl',
      trait: runtimeType('Element'),
      type,
      items: [
        ...(carries
          ? [
              {
                kind: 'const' as const,
                name: 'CARRIES',
                type: rust.path('bool'),
                value: rust.bool(true),
              },
            ]
          : []),
        {
          kind: 'fn',
          name: 'element_text',
          receiver: '&self',
          parameters: [],
          result: rust.std('String'),
          body: [
            rust.return(
              rust.call(
                element('composite_text'),
                rust.ref_({
                  kind: 'array',
                  items: fields.map((field) => rust.call(element('field_text'), own(field))),
                }),
              ),
            ),
          ],
        },
        {
          kind: 'fn',
          name: 'is_identical_element',
          receiver: '&self',
          parameters: [
            {
              pattern: rust.binding(fields.length ? 'other' : '_other'),
              type: rust.ref(rust.path('Self')),
            },
          ],
          result: rust.path('bool'),
          body: [
            rust.return(
              fields
                .map((field) =>
                  rust.call(
                    element('identical_fields'),
                    own(field),
                    rust.ref_(rust.field(rust.ident('other'), field)),
                  ),
                )
                .reduce<RustExpression | null>(
                  (left, right) => (left ? { kind: 'binary', operator: '&&', left, right } : right),
                  null,
                ) ?? rust.bool(true),
            ),
          ],
        },
        ...(carries
          ? [
              {
                kind: 'fn' as const,
                name: 'carry',
                receiver: '&mut self' as const,
                parameters: [
                  { pattern: rust.binding('settings'), type: rust.ref(runtimeType('Settings')) },
                ],
                body: [
                  rust.expression(
                    rust.call(
                      rust.expressionPath(...rustRuntime, 'CarriesSettings', 'carry_settings'),
                      rust.ident('self'),
                      rust.ident('settings'),
                    ),
                  ),
                ],
              },
            ]
          : []),
      ],
    },
  ]
}

// The range types and multirange types the schema modules declare: a project's, each over a type that has a
// mapping.
const declaredRanges = (
  catalog: CatalogSnapshot,
): (RangeSupport['range'] & { of: RangeSupport })[] =>
  catalog.rangeTypes.flatMap((range) => {
    const of = rangeSupport(range.schema, range.name, catalog)
    if (!of) return []
    try {
      resolveRustType(of.subtype, catalog, { depth: 0 })
    } catch (cause) {
      if (cause instanceof UnsupportedRustTypeError) return []
      throw cause
    }
    return [of.range, of.multirange]
      .filter(({ schema }) => schema !== 'pg_catalog')
      .map((named) => ({ ...named, of }))
  })

// A range type's alias, or a multirange type's, of the crate's type over its subtype and its marker.
function rangeAlias(
  { schema, name, of }: ReturnType<typeof declaredRanges>[number],
  catalog: CatalogSnapshot,
  context: RustTypeContext,
): RustItem {
  const kind = name === of.range.name && schema === of.range.schema ? 'Range' : 'Multirange'
  const marker = [rustRangeTypeModule, rustTypeName(of.range.name)]
  return {
    kind: 'type',
    name: rustTypeName(name),
    visibility: 'pub',
    doc:
      `The ${kind.toLowerCase()} type ${schema}.${name}.` +
      (of.unchecked === null ? '' : ` It is unchecked: ${of.unchecked}.`),
    type: rust.generic(
      [...rustRuntime, `${of.unchecked === null ? '' : 'Unchecked'}${kind}`],
      resolveRustType(of.subtype, catalog, context),
      of.range.schema === context.schema
        ? rust.path(...marker)
        : rust.path(
            ...Array.from({ length: context.depth }, () => 'super'),
            rustSchemaModule(of.range.schema, context),
            ...marker,
          ),
    ),
  }
}

// What tells a range type apart from every other, and what it is told of its bounds.
function rangeMarker(
  of: RangeSupport,
  catalog: CatalogSnapshot,
  context: RustTypeContext,
): RustItem[] {
  const { schema, name } = of.range
  const type = rust.path(rustTypeName(name))
  const named = ({ schema, name }: RangeSupport['range']): RustExpression => ({
    kind: 'tuple',
    items: [rust.string(schema), rust.string(name)],
  })
  const marked = (trait: string): RustItem => ({
    kind: 'impl',
    trait: runtimeType(trait),
    type,
    items: [],
  })
  const nameType = runtimeType('range', 'TypeName')
  return [
    {
      kind: 'enum',
      name: rustTypeName(name),
      visibility: 'pub',
      doc: `Tells ranges of ${schema}.${name} from those of every other type.`,
      variants: [],
    },
    {
      kind: 'impl',
      trait: runtimeType('RangeType'),
      type,
      items: [
        { kind: 'type', name: 'Bound', type: resolveRustType(of.subtype, catalog, context) },
        { kind: 'const', name: 'RANGE', type: nameType, value: named(of.range) },
        { kind: 'const', name: 'MULTIRANGE', type: nameType, value: named(of.multirange) },
        ...(of.collation === null
          ? []
          : [textFunction(rustTextRange(schema, name, catalog) ?? 'text', of.collation, context)]),
      ],
    },
    marked(of.unchecked === null ? 'CheckedRangeType' : 'UncheckedRangeType'),
    ...(of.collation === null && rustTextSettled(of.subtype, catalog)
      ? [marked('PlainRangeType')]
      : []),
  ]
}

// A function giving the text type of a domain or of a range's bounds, and its collation.
const textFunction = (
  textType: string,
  collation: ColumnCollation,
  context: RustTypeContext,
): RustFunction => ({
  kind: 'fn',
  name: 'text',
  parameters: [],
  result: rust.option({
    kind: 'tuple',
    items: [runtimeType('element', 'TextKind'), runtimeType('Collation')],
  }),
  body: [
    rust.return(
      rust.call(rust.stdValue('Some'), {
        kind: 'tuple',
        items: [
          rust.expressionPath(
            ...rustRuntime,
            'element',
            'TextKind',
            `${textType[0]!.toUpperCase()}${textType.slice(1)}`,
          ),
          collationValue(collation, context),
        ],
      }),
    ),
  ],
})

// A type's name as the text of its refusals has it.
const quotedName = (name: string): string =>
  /^[a-z_][a-z0-9_$]*$/u.test(name) ? name : `"${name.replaceAll('"', '""')}"`

function compositeItems(
  schema: string,
  name: string,
  attributes: readonly { name: string; typeName: string; typeOid: number }[],
  catalog: CatalogSnapshot,
  context: RustTypeContext,
  doc = `The composite type ${schema}.${name}.`,
): RustItem[] {
  assertUniqueRustNames(
    attributes.map((attribute) => ({
      source: attribute.name,
      generated: rustFieldName(attribute.name),
    })),
    `attribute in composite ${schema}.${name}`,
  )
  const typeName = rustTypeName(name)
  const self = rust.path(typeName)
  const fields = attributes.map((attribute) => ({
    pgName: attribute.name,
    rustName: rustFieldName(attribute.name),
    type: rust.option(resolveRustType(attribute.typeName, catalog, context, attribute.typeOid)),
  }))
  const fromSql: RustType = {
    kind: 'path',
    path: ['postgres_types', 'FromSql'],
    generics: [{ kind: 'lifetime', name: 'a' }],
  }
  const toSql = rust.path('postgres_types', 'ToSql')
  const boxError = rust.boxError()
  const typeParameter = {
    pattern: rust.binding('ty'),
    type: rust.ref(rust.path('postgres_types', 'Type')),
  }
  const compositeFieldsFn = {
    kind: 'path' as const,
    path: (rustValues(context, 'composite_fields') as { path: string[] }).path,
  }
  const writeCompositeFieldFn = {
    kind: 'path' as const,
    path: (rustValues(context, 'write_composite_field') as { path: string[] }).path,
  }
  const acceptsMethod = (trait: RustType) => ({
    kind: 'fn' as const,
    name: 'accepts',
    parameters: [typeParameter],
    result: rust.path('bool'),
    body: [
      rust.return({
        kind: 'if' as const,
        condition: {
          kind: 'binary' as const,
          operator: '&&',
          left: {
            kind: 'binary' as const,
            operator: '==',
            left: rust.method(rust.ident('ty'), 'name'),
            right: rust.string(name),
          },
          right: {
            kind: 'binary' as const,
            operator: '==',
            left: rust.method(rust.ident('ty'), 'schema'),
            right: rust.string(schema),
          },
        },
        then: [
          rust.return({
            kind: 'match' as const,
            value: rust.method(rust.ident('ty'), 'kind'),
            arms: [
              {
                pattern: {
                  kind: 'tuple-struct' as const,
                  path: ['postgres_types', 'Kind', 'Composite'],
                  items: [rust.binding('fields')],
                },
                body: {
                  kind: 'binary' as const,
                  operator: '&&',
                  left: {
                    kind: 'binary' as const,
                    operator: '==',
                    left: rust.method(rust.ident('fields'), 'len'),
                    right: rust.number(fields.length),
                  },
                  right:
                    fields.length === 0
                      ? rust.bool(true)
                      : rust.method(rust.method(rust.ident('fields'), 'iter'), 'all', {
                          kind: 'closure' as const,
                          parameters: [{ pattern: rust.binding('field') }],
                          body: {
                            kind: 'match' as const,
                            value: rust.method(rust.ident('field'), 'name'),
                            arms: [
                              ...fields.map((field) => ({
                                pattern: {
                                  kind: 'literal' as const,
                                  value: rust.string(field.pgName),
                                },
                                body: rust.call(
                                  {
                                    kind: 'qualified' as const,
                                    type: field.type,
                                    trait,
                                    name: 'accepts',
                                  },
                                  rust.method(rust.ident('field'), 'type_'),
                                ),
                              })),
                              { pattern: { kind: 'wild' as const }, body: rust.bool(false) },
                            ],
                          },
                        }),
                },
              },
              { pattern: { kind: 'wild' as const }, body: rust.bool(false) },
            ],
          }),
        ],
        else: [rust.return(rust.bool(false))],
      }),
    ],
  })

  const fromSqlBody: RustStatement[] =
    fields.length === 0
      ? [
          rust.expression(
            rust.try(rust.call(compositeFieldsFn, rust.ident('ty'), rust.ident('raw'))),
          ),
          rust.return(
            rust.call(rust.stdValue('Ok'), { kind: 'struct', path: ['Self'], fields: [] }),
          ),
        ]
      : [
          ...fields.map((field): RustStatement => ({
            kind: 'let',
            pattern: { kind: 'ident', name: field.rustName, mutable: true },
            type: field.type,
            value: rust.stdValue('None'),
          })),
          {
            kind: 'for',
            pattern: {
              kind: 'tuple',
              items: [rust.binding('field'), rust.binding('raw_field')],
            },
            iterable: rust.try(rust.call(compositeFieldsFn, rust.ident('ty'), rust.ident('raw'))),
            body: [
              rust.expression({
                kind: 'match',
                value: rust.method(rust.ident('field'), 'name'),
                arms: [
                  ...fields.map((field) => ({
                    pattern: { kind: 'literal' as const, value: rust.string(field.pgName) },
                    body: {
                      kind: 'binary' as const,
                      operator: '=',
                      left: rust.ident(field.rustName),
                      right: rust.try(
                        rust.call(
                          {
                            kind: 'qualified' as const,
                            type: field.type,
                            trait: fromSql,
                            name: 'from_sql_nullable',
                          },
                          rust.method(rust.ident('field'), 'type_'),
                          rust.ident('raw_field'),
                        ),
                      ),
                    },
                  })),
                  {
                    pattern: rust.binding('other'),
                    body: {
                      kind: 'return' as const,
                      value: rust.call(
                        rust.stdValue('Err'),
                        rust.method(
                          rust.macro(
                            'format',
                            rust.string(`unexpected composite field {other} in ${schema}.${name}`),
                          ),
                          'into',
                        ),
                      ),
                    },
                  },
                ],
              }),
            ],
          },
          rust.return(
            rust.call(rust.stdValue('Ok'), {
              kind: 'struct',
              path: ['Self'],
              fields: fields.map((field) => ({ name: field.rustName })),
            }),
          ),
        ]

  const toSqlBody: RustStatement[] = [
    {
      kind: 'let',
      pattern: rust.binding('fields'),
      value: {
        kind: 'match',
        value: rust.method(rust.ident('ty'), 'kind'),
        arms: [
          {
            pattern: {
              kind: 'tuple-struct',
              path: ['postgres_types', 'Kind', 'Composite'],
              items: [rust.binding('fields')],
            },
            body: rust.ident('fields'),
          },
          {
            pattern: { kind: 'wild' },
            body: {
              kind: 'return',
              value: rust.call(
                rust.stdValue('Err'),
                rust.method(
                  rust.macro('format', rust.string('expected composite type, got {ty}')),
                  'into',
                ),
              ),
            },
          },
        ],
      },
    },
    rust.expression(
      rust.method(
        rust.ident('out'),
        'extend_from_slice',
        rust.ref_(
          rust.method(
            {
              kind: 'paren',
              value: {
                kind: 'cast',
                value: rust.method(rust.ident('fields'), 'len'),
                type: rust.path('i32'),
              },
            },
            'to_be_bytes',
          ),
        ),
      ),
    ),
    ...(fields.length === 0
      ? []
      : [
          {
            kind: 'for' as const,
            pattern: rust.binding('field'),
            iterable: rust.ident('fields'),
            body: [
              rust.expression({
                kind: 'match',
                value: rust.method(rust.ident('field'), 'name'),
                arms: [
                  ...fields.map((field) => ({
                    pattern: { kind: 'literal' as const, value: rust.string(field.pgName) },
                    body: rust.try(
                      rust.call(
                        writeCompositeFieldFn,
                        rust.ref_(rust.field(rust.ident('self'), field.rustName)),
                        rust.method(rust.ident('field'), 'type_'),
                        rust.ident('out'),
                      ),
                    ),
                  })),
                  {
                    pattern: rust.binding('other'),
                    body: {
                      kind: 'return' as const,
                      value: rust.call(
                        rust.stdValue('Err'),
                        rust.method(
                          rust.macro(
                            'format',
                            rust.string(`unexpected composite field {other} in ${schema}.${name}`),
                          ),
                          'into',
                        ),
                      ),
                    },
                  },
                ],
              }),
            ],
          },
        ]),
    rust.return(
      rust.call(rust.stdValue('Ok'), rust.expressionPath('postgres_types', 'IsNull', 'No')),
    ),
  ]

  return [
    {
      kind: 'struct',
      name: typeName,
      visibility: 'pub',
      attributes: [
        rustValueDerive(
          fields.map(({ type }) => type),
          'Debug',
          'Clone',
          'PartialEq',
        ),
      ],
      doc,
      fields: {
        kind: 'struct',
        items: fields.map((field) => ({
          name: field.rustName,
          visibility: 'pub',
          type: field.type,
        })),
      },
    },
    {
      kind: 'impl',
      generics: [{ name: 'a', lifetime: true }],
      trait: fromSql,
      type: self,
      items: [
        {
          kind: 'fn',
          name: 'from_sql',
          parameters: [
            typeParameter,
            {
              pattern: rust.binding('raw'),
              type: rust.ref({ kind: 'slice', type: rust.path('u8') }, 'a'),
            },
          ],
          result: rust.result(self, boxError),
          body: fromSqlBody,
        },
        acceptsMethod(fromSql),
      ],
    },
    {
      kind: 'impl',
      trait: toSql,
      type: self,
      items: [
        {
          kind: 'fn',
          name: 'to_sql',
          receiver: '&self',
          parameters: [
            typeParameter,
            {
              pattern: rust.binding('out'),
              type: { kind: 'reference', mutable: true, type: rust.path('bytes', 'BytesMut') },
            },
          ],
          result: rust.result(rust.path('postgres_types', 'IsNull'), boxError),
          body: toSqlBody,
        },
        acceptsMethod(toSql),
        toSqlChecked(),
      ],
    },
    ...carryingItems(
      self,
      attributes.map((attribute) => ({
        ...attribute,
        name: rustFieldName(attribute.name),
        collation: compositeFieldCollation({ schema, name }, attribute, catalog),
      })),
      catalog,
      context,
    ),
    ...compositeElement(
      self,
      fields.map((field) => field.rustName),
      attributes.some((attribute) =>
        rustEncodedReached(attribute.typeName, catalog, attribute.typeOid),
      ),
    ),
  ]
}

// What the settings have given to each part that carries it or holds values that do, an array of text
// with its collation; no implementation where none does. A domain over an array of text has the
// collation of the column it is read from first, `forwards`.
function carryingItems(
  type: RustType,
  parts: readonly {
    name: string
    typeName: string
    typeOid: number
    collation: ColumnCollation | null
  }[],
  catalog: CatalogSnapshot,
  context: RustTypeContext,
  forwards = false,
): RustItem[] {
  const trait = rustValues(context, 'CarriesSettings')
  const carrying = parts.filter((part) => rustEncodedReached(part.typeName, catalog, part.typeOid))
  if (!carrying.length) return []
  const textArray = (part: (typeof parts)[number]) =>
    rustTextArray(part.typeName, catalog, part.typeOid)
  const give = (method: string, part: { name: string }, given: RustExpression) =>
    rust.expression(
      rust.call(
        rust.expressionPath(...(trait as { path: string[] }).path, method),
        {
          kind: 'unary',
          operator: '&mut ',
          operand: rust.field(rust.ident('self'), part.name),
        },
        given,
      ),
    )
  return [
    {
      kind: 'impl',
      trait,
      type,
      items: [
        {
          kind: 'fn',
          name: 'carry_settings',
          receiver: '&mut self',
          parameters: [
            {
              pattern: rust.binding('settings'),
              type: rust.ref(rustValues(context, 'Settings')),
            },
          ],
          body: carrying.flatMap((part) => [
            ...(part.collation && textArray(part)
              ? [give('carry_collation', part, collationValue(part.collation, context))]
              : []),
            give('carry_settings', part, rust.ident('settings')),
          ]),
        },
        ...(forwards && carrying.some(textArray)
          ? [
              {
                kind: 'fn' as const,
                name: 'carry_collation',
                receiver: '&mut self' as const,
                parameters: [
                  {
                    pattern: rust.binding('collation'),
                    type: rustValues(context, 'Collation'),
                  },
                ],
                body: carrying.map((part) =>
                  give('carry_collation', part, rust.ident('collation')),
                ),
              },
            ]
          : []),
      ],
    },
  ]
}

// A domain is a newtype over its base type, read and written as either the domain or its base
// type: the server describes a parameter as the domain and a result column as its base type.
function domainItems(
  domain: DomainInfo,
  catalog: CatalogSnapshot,
  context: RustTypeContext,
): RustItem[] {
  const name = rustTypeName(domain.name)
  const base = rustDomainBase(domain, catalog, context)
  const self = rust.path(name)
  const baseOf: RustExpression = rust.call(
    { kind: 'path', path: (rustValues(context, 'domain_base') as { path: string[] }).path },
    rust.ident('ty'),
  )
  const fromSql: RustType = {
    kind: 'path',
    path: ['postgres_types', 'FromSql'],
    generics: [{ kind: 'lifetime', name: 'a' }],
  }
  const toSql = rust.path('postgres_types', 'ToSql')
  // The domain itself, or what its base type accepts.
  const accepts = (trait: RustType): RustExpression => ({
    kind: 'binary',
    operator: '||',
    left: {
      kind: 'paren',
      value: {
        kind: 'binary',
        operator: '&&',
        left: {
          kind: 'binary',
          operator: '==',
          left: rust.method(rust.ident('ty'), 'name'),
          right: rust.string(domain.name),
        },
        right: {
          kind: 'binary',
          operator: '==',
          left: rust.method(rust.ident('ty'), 'schema'),
          right: rust.string(domain.schema),
        },
      },
    },
    right: rust.call({ kind: 'qualified', type: base, trait, name: 'accepts' }, baseOf),
  })
  const acceptsFunction = (trait: RustType) => ({
    kind: 'fn' as const,
    name: 'accepts',
    parameters: [typeParameter],
    result: rust.path('bool'),
    body: [rust.return(accepts(trait))],
  })
  return [
    {
      kind: 'struct',
      name,
      visibility: 'pub',
      attributes: [rustValueDerive([base], 'Debug', 'Clone', 'PartialEq')],
      doc: `The domain ${domain.schema}.${domain.name}.`,
      fields: { kind: 'tuple', items: [{ type: base, visibility: 'pub' }] },
    },
    {
      kind: 'impl',
      generics: [{ name: 'a', lifetime: true }],
      trait: fromSql,
      type: self,
      items: [
        {
          kind: 'fn',
          name: 'from_sql',
          parameters: [
            typeParameter,
            {
              pattern: rust.binding('raw'),
              type: rust.ref({ kind: 'slice', type: rust.path('u8') }, 'a'),
            },
          ],
          result: rust.result(self, boxError),
          body: [
            rust.return(
              rust.call(
                rust.stdValue('Ok'),
                rust.call(
                  rust.ident(name),
                  rust.try(
                    rust.call(
                      { kind: 'qualified', type: base, trait: fromSql, name: 'from_sql' },
                      baseOf,
                      rust.ident('raw'),
                    ),
                  ),
                ),
              ),
            ),
          ],
        },
        acceptsFunction(fromSql),
      ],
    },
    {
      kind: 'impl',
      trait: toSql,
      type: self,
      items: [
        {
          kind: 'fn',
          name: 'to_sql',
          receiver: '&self',
          parameters: [
            typeParameter,
            {
              pattern: rust.binding('out'),
              type: { kind: 'reference', mutable: true, type: rust.path('bytes', 'BytesMut') },
            },
          ],
          result: rust.result(rust.path('postgres_types', 'IsNull'), boxError),
          body: [
            rust.return(
              rust.call(
                { kind: 'qualified', type: base, trait: toSql, name: 'to_sql' },
                rust.ref_(rust.field(rust.ident('self'), '0')),
                baseOf,
                rust.ident('out'),
              ),
            ),
          ],
        },
        acceptsFunction(toSql),
        {
          kind: 'fn',
          name: 'encode_format',
          receiver: '&self',
          parameters: [typeParameter],
          result: rust.path('postgres_types', 'Format'),
          body: [
            rust.return(
              rust.call(
                { kind: 'qualified', type: base, trait: toSql, name: 'encode_format' },
                rust.ref_(rust.field(rust.ident('self'), '0')),
                baseOf,
              ),
            ),
          ],
        },
        toSqlChecked(),
      ],
    },
    ...carryingItems(
      self,
      [
        {
          name: '0',
          typeName: domain.baseTypeName,
          typeOid: domain.baseTypeOid,
          collation: domainCollation(domain, catalog),
        },
      ],
      catalog,
      context,
      true,
    ),
  ]
}

// A Rust type a literal set narrows: text to an enum of its strings, an integer to an enum of its
// integers. Other types keep their values.
export const literalBase = (type: RustType, literals: OutputLiterals): string | null => {
  if (literals.kind === 'string' && isRustStd(type, 'String')) return 'String'
  if (type.kind !== 'path' || type.path.length !== 1 || type.generics) return null
  const name = type.path[0]!
  if (
    (literals.kind === 'number' || literals.kind === 'bigint') &&
    ['i16', 'i32', 'i64'].includes(name)
  )
    return literals.values.every((value) => /^-?\d+$/u.test(value)) ? name : null
  return null
}

export const literalVariant = (value: string, kind: OutputLiterals['kind']): string => {
  if (kind !== 'string') return `N${value.replace('-', 'Minus')}`
  const name = rustTypeName(value)
  return /^[A-Za-z]/u.test(value) && name !== 'Unnamed'
    ? name
    : `Value${name === 'Unnamed' ? '' : name}`
}

const literalVariants = (literals: OutputLiterals): string[] =>
  uniqueNames(literals.values.map((value) => literalVariant(value, literals.kind)))

/**
 * An enum of the values a column's or domain's CHECKs admit, read and written as its base type:
 * a value outside the set is an error, since the stored rows cannot hold it.
 */
export function literalItems(
  name: string,
  base: string,
  literals: OutputLiterals,
  owner: string,
  domain?: DomainInfo,
): RustItem[] {
  const variants = literalVariants(literals)
  const text = base === 'String'
  const valueType: RustType = text ? rust.ref(rust.path('str'), 'static') : rust.path(base)
  const storedType: RustType = text ? rust.std('String') : rust.path(base)
  const literal = (value: string): RustExpression =>
    text ? rust.string(value) : rust.number(value)
  const self = rust.path(name)
  const baseType: RustExpression = domain
    ? rust.call(rust.expressionPath(...rustRuntime, 'domain_base'), rust.ident('ty'))
    : rust.ident('ty')
  const fromSql: RustType = {
    kind: 'path',
    path: ['postgres_types', 'FromSql'],
    generics: [{ kind: 'lifetime', name: 'a' }],
  }
  const toSql = rust.path('postgres_types', 'ToSql')
  const named: RustExpression[] = domain
    ? [
        {
          kind: 'paren',
          value: {
            kind: 'binary',
            operator: '&&',
            left: {
              kind: 'binary',
              operator: '==',
              left: rust.method(rust.ident('ty'), 'name'),
              right: rust.string(domain.name),
            },
            right: {
              kind: 'binary',
              operator: '==',
              left: rust.method(rust.ident('ty'), 'schema'),
              right: rust.string(domain.schema),
            },
          },
        },
      ]
    : []
  const accepts = (trait: RustType) => ({
    kind: 'fn' as const,
    name: 'accepts',
    parameters: [typeParameter],
    result: rust.path('bool'),
    body: [
      rust.return(
        [
          ...named,
          rust.call({ kind: 'qualified', type: storedType, trait, name: 'accepts' }, baseType),
        ].reduce((left, right): RustExpression => ({
          kind: 'binary',
          operator: '||',
          left,
          right,
        })),
      ),
    ],
  })
  const read: RustExpression = rust.try(
    rust.call(
      { kind: 'qualified', type: storedType, trait: fromSql, name: 'from_sql' },
      baseType,
      rust.ident('raw'),
    ),
  )
  return [
    {
      kind: 'enum',
      name,
      visibility: 'pub',
      attributes: [rust.derive('Debug', 'Clone', 'Copy', 'PartialEq', 'Eq', 'Hash')],
      doc: `The values the CHECKs of ${owner} admit.`,
      variants: variants.map((variant) => ({ name: variant })),
    },
    {
      kind: 'impl',
      type: self,
      items: [
        {
          kind: 'fn',
          name: 'value',
          visibility: 'pub',
          doc: 'The value as the server stores it.',
          receiver: '&self',
          parameters: [],
          result: valueType,
          body: [
            rust.return({
              kind: 'match',
              value: rust.ident('self'),
              arms: variants.map((variant, index) => ({
                pattern: { kind: 'path', path: ['Self', variant] },
                body: literal(literals.values[index]!),
              })),
            }),
          ],
        },
      ],
    },
    {
      kind: 'impl',
      generics: [{ name: 'a', lifetime: true }],
      trait: fromSql,
      type: self,
      items: [
        {
          kind: 'fn',
          name: 'from_sql',
          parameters: [
            typeParameter,
            {
              pattern: rust.binding('raw'),
              type: rust.ref({ kind: 'slice', type: rust.path('u8') }, 'a'),
            },
          ],
          result: rust.result(self, boxError),
          body: [
            rust.return({
              kind: 'match',
              value: text ? rust.method(read, 'as_str') : read,
              arms: [
                ...variants.map((variant, index) => ({
                  pattern: {
                    kind: 'literal',
                    value: literal(literals.values[index]!),
                  } as RustPattern,
                  body: rust.call(rust.stdValue('Ok'), rust.expressionPath('Self', variant)),
                })),
                {
                  pattern: rust.binding('other'),
                  body: rust.call(
                    rust.stdValue('Err'),
                    rust.method(
                      rust.macro(
                        'format',
                        rust.string(`{:?} is not a value the CHECKs of ${owner} admit`),
                        rust.ident('other'),
                      ),
                      'into',
                    ),
                  ),
                },
              ],
            }),
          ],
        },
        accepts(fromSql),
      ],
    },
    {
      kind: 'impl',
      trait: toSql,
      type: self,
      items: [
        {
          kind: 'fn',
          name: 'to_sql',
          receiver: '&self',
          parameters: [
            typeParameter,
            {
              pattern: rust.binding('out'),
              type: { kind: 'reference', mutable: true, type: rust.path('bytes', 'BytesMut') },
            },
          ],
          result: rust.result(rust.path('postgres_types', 'IsNull'), boxError),
          body: [
            rust.return(
              rust.call(
                { kind: 'qualified', type: valueType, trait: toSql, name: 'to_sql' },
                rust.ref_(rust.method(rust.ident('self'), 'value')),
                baseType,
                rust.ident('out'),
              ),
            ),
          ],
        },
        accepts(toSql),
        toSqlChecked(),
      ],
    },
  ]
}

function tableItems(
  table: TableInfo,
  catalog: CatalogSnapshot,
  context: RustTypeContext,
  dimensions: (column: string) => number | readonly number[] | undefined,
  cases: OutputCheckCases | undefined,
  checks?: {
    plan: RustCheckPlan
    group: RustCheckPlan['groups'][number] | undefined
    literalDomain: (domain: DomainInfo) => boolean
    domainChecked: (domain: DomainInfo) => boolean
  },
): RustItem[] {
  const name = rustTypeName(table.name)
  const enums: RustItem[] = []
  // The columns that hold one of a set of literals, each with its literals' base type.
  const literal = new Map<string, string>()
  const columns = table.columns.map((column, index) => {
    let type = resolveRustColumnType(
      column,
      dimensions(`${table.schema}.${table.name}.${column.name}`),
      catalog,
      context,
    )
    // A column whose stored rows' CHECKs admit only some literals holds one of them.
    const literals = cases?.literals[index]
    const base = literals && literalBase(type, literals)
    if (literals && base) {
      const enumName = `${name}${rustTypeName(column.name)}`
      enums.push(
        ...literalItems(enumName, base, literals, `${table.schema}.${table.name}.${column.name}`),
      )
      type = rust.path(enumName)
      literal.set(column.name, base)
    }
    return {
      column,
      field: rustFieldName(column.name),
      set: type,
      // A read of the table reads every row of its inheritance tree, which holds the column NOT
      // NULL only where every relation of the tree does.
      type: nullableRustType(type, column.notNullTree),
    }
  })
  assertUniqueRustNames(
    columns.map(({ column, field }) => ({ source: column.name, generated: field })),
    `column in table ${table.schema}.${table.name}`,
  )
  // A column built from a multirange type a schema declares, which tokio-postgres knows only by
  // its name, is read through a client's types, which looked its subtype up.
  const typed = columns.map(({ column }) =>
    rustDeclaredMultirangeReached(column.typeName, catalog, column.typeOid),
  )
  // A value that carries the server's encoding is read with the client's.
  const encoded = columns.map(({ column }) =>
    rustEncodedReached(column.typeName, catalog, column.typeOid),
  )
  const checkItems = checks
    ? rustCheckItems(
        checks.group,
        {
          values: rustValuesPath(context),
          checks: rustProjectPath(context, 'checks'),
          catalog,
          containers: checks.plan.containers,
          enumType: (schema, enumName) => rustDeclaredType(schema, enumName, context),
          input: (input) => {
            const item = columns.find(({ column }) => column.name === input)
            if (!item) return null
            const literalType = literal.get(item.column.name)
            const base = literalType
              ? {
                  access: (value: RustExpression) =>
                    literalType === 'String'
                      ? rust.reference(rust.method(value, 'value'))
                      : rust.method(value, 'value'),
                  baseOid: item.column.typeOid,
                  typeMod: item.column.typeMod ?? -1,
                }
              : rustBaseAccess(
                  item.column.typeOid,
                  item.column.typeMod ?? -1,
                  catalog,
                  checks.literalDomain,
                )
            return { type: item.set, ...base }
          },
        },
        checks.plan.reads,
        {
          kind: 'table',
          table,
          row: name,
          fields: new Map(
            columns.map(({ column, field, set }) => [
              column.name,
              {
                field,
                nullable: !column.notNullTree,
                copy:
                  literal.has(column.name) ||
                  rustTypeIsCopy(
                    set,
                    rustValuesPath(context),
                    rustDeclaredCopy(catalog, context, checks.literalDomain),
                  ),
              },
            ]),
          ),
          domains: columns.flatMap(({ column, set }) => {
            const domain = catalog.domains.find((item) => item.oid === column.typeOid)
            return domain && checks.domainChecked(domain) && !literal.has(column.name)
              ? [
                  {
                    column: column.name,
                    type: set,
                    domain,
                  },
                ]
              : []
          }),
        },
      )
    : []
  return [
    ...enums,
    {
      kind: 'struct',
      name,
      visibility: 'pub',
      attributes: [
        rustValueDerive(
          columns.map(({ type }) => type),
          'Debug',
          'Clone',
          'PartialEq',
        ),
      ],
      doc: `A row of ${table.schema}.${table.name}.`,
      fields: {
        kind: 'struct',
        items: columns.map(({ field, type }) => ({ name: field, type, visibility: 'pub' })),
      },
    },
    {
      kind: 'impl',
      type: rust.path(name),
      items: [
        {
          kind: 'fn',
          name: 'from_row',
          visibility: 'pub',
          async: typed.some(Boolean),
          doc: typed.some(Boolean)
            ? "Reads a row holding these columns, by name, looking its types up through the client where the client's types lack them."
            : encoded.some(Boolean)
              ? "Reads a row holding these columns, by name, their values with what they carry of the client's settings."
              : 'Reads a row holding these columns, by name.',
          parameters: [
            ...(typed.some(Boolean) || encoded.some(Boolean)
              ? [
                  {
                    pattern: rust.binding('client'),
                    type: rust.ref({
                      kind: 'path' as const,
                      path: [...rustValuesPath(context), 'Client'],
                      generics: [
                        {
                          kind: 'impl' as const,
                          bounds: [rust.path(...rustValuesPath(context), 'AsClient')],
                        },
                      ],
                    }),
                  },
                ]
              : []),
            { pattern: rust.binding('row'), type: rust.ref(rust.path('tokio_postgres', 'Row')) },
          ],
          result: rust.result(
            rust.path('Self'),
            typed.some(Boolean)
              ? rust.path(...rustValuesPath(context), 'QueryError')
              : rust.path('tokio_postgres', 'Error'),
          ),
          body: [
            ...(typed.some(Boolean)
              ? [
                  rust.expression(
                    rust.try(
                      rust.await(
                        rust.method(rust.ident('client'), 'look_up_row', rust.ident('row')),
                      ),
                    ),
                  ),
                ]
              : []),
            rust.return(
              rust.call(rust.stdValue('Ok'), {
                kind: 'struct',
                path: ['Self'],
                fields: columns.map(({ column, field }, index) => {
                  const value = rust.try(
                    typed[index]
                      ? rust.await(
                          rust.method(
                            rust.ident('client'),
                            'read_column',
                            rust.ident('row'),
                            rust.string(column.name),
                          ),
                        )
                      : rust.method(rust.ident('row'), 'try_get', rust.string(column.name)),
                  )
                  return {
                    name: field,
                    value: encoded[index]
                      ? carriedValue(
                          value,
                          column,
                          columnCollation(column, catalog),
                          catalog,
                          context,
                        )
                      : value,
                  }
                }),
              }),
            ),
          ],
        },
        ...columns.flatMap(({ column, field }): RustFunction[] => {
          const collation = columnCollation(column, catalog)
          if (!collation) return []
          return [
            {
              kind: 'fn',
              name: `${field}_collation`,
              visibility: 'pub',
              doc: `The collation of ${table.schema}.${table.name}.${column.name}.`,
              parameters: [],
              result: rust.path(...rustValuesPath(context), 'Collation'),
              body: [rust.return(collationValue(collation, context))],
            },
          ]
        }),
      ],
    },
    ...checkItems,
  ]
}

/** A value read through a client, with what it carries: an array of text its column's collation too. */
export const carriedValue = (
  value: RustExpression,
  type: { typeName: string; typeOid?: number | undefined },
  collation: ColumnCollation | null,
  catalog: CatalogSnapshot,
  context: RustTypeContext,
): RustExpression =>
  collation && rustTextArray(type.typeName, catalog, type.typeOid)
    ? rust.method(rust.ident('client'), 'carried_under', value, collationValue(collation, context))
    : rust.method(rust.ident('client'), 'carried', value)

const collationValue = (collation: ColumnCollation, context: RustTypeContext): RustExpression => {
  const type = [...rustValuesPath(context), 'Collation']
  return typeof collation === 'string'
    ? rust.expressionPath(...type, collation.toUpperCase())
    : rust.call(
        rust.expressionPath(...type, 'named'),
        rust.string(collation.name),
        rust.bool(collation.deterministic),
      )
}

// The runtime crate's path, where its values are.
const rustValuesPath = (context: RustTypeContext): string[] =>
  (rustValues(context, 'x') as { path: string[] }).path.slice(0, -1)

/**
 * How a value of a type reaches the built-in type beneath its domains: a domain's newtype holds
 * its base, and a domain that is an enum of literals gives its value. The innermost type modifier
 * a domain declares applies.
 */
function rustBaseAccess(
  oid: number,
  typeMod: number,
  catalog: CatalogSnapshot,
  literalDomain: (domain: DomainInfo) => boolean,
): { access: (value: RustExpression) => RustExpression; baseOid: number; typeMod: number } {
  let access = (value: RustExpression) => value
  let unwrapped = false
  const seen = new Set<number>()
  for (
    let domain = catalog.domains.find((item) => item.oid === oid);
    domain && !seen.has(domain.oid);
    domain = catalog.domains.find((item) => item.oid === oid)
  ) {
    seen.add(domain.oid)
    if ((domain.baseTypeMod ?? -1) >= 0) typeMod = domain.baseTypeMod!
    const outer = access
    if (!unwrapped) {
      if (literalDomain(domain)) {
        // A text literal's value is a `&'static str`, an integer's the integer.
        const text = isRustStd(rustDomainBase(domain, catalog, { depth: 0 }), 'String')
        access = (value) =>
          text
            ? rust.reference(rust.method(outer(value), 'value'))
            : rust.method(outer(value), 'value')
        unwrapped = true
      } else access = (value) => rust.field(outer(value), '0')
    }
    oid = domain.baseTypeOid
  }
  return { access, baseOid: oid, typeMod }
}

/**
 * A reader of each type a writing query's parameter has whose reading may fail, which a query calls
 * before it sends its statement: the server reads every parameter by its type's input first. A
 * reader gives the error that input raises, else whether the reading is decided here.
 */
function parameterReaders(
  types: readonly { typeName: string; typeOid: number }[],
  catalog: CatalogSnapshot,
  checkPlan: RustCheckPlan,
  literalDomain: (domain: DomainInfo) => boolean,
  context: RustTypeContext,
): RustItem[] {
  const values = rustValuesPath(context)
  const checksExpression = (...segments: string[]): RustExpression => ({
    kind: 'path',
    path: rustProjectPath(context, 'checks', ...segments),
  })
  return types.flatMap((type): RustItem[] => {
    const reading = rustParameterReading(type, catalog)
    if (reading.kind !== 'reader') return []
    let parameterType: RustType
    try {
      parameterType = resolveRustColumnType(
        { typeName: type.typeName, typeOid: 0 },
        undefined,
        catalog,
        context,
      )
    } catch (error) {
      if (error instanceof UnsupportedRustTypeError) return []
      throw error
    }
    // An array is taken with whichever dimension counts the parameter declares.
    const element =
      type.typeName.endsWith('[]') && parameterType.kind === 'path'
        ? parameterType.generics?.[0]
        : undefined
    const base = rustBaseAccess(type.typeOid, -1, catalog, literalDomain)
    const input: Input = {
      name: 'value',
      rustName: 'reading',
      type: reading.resolved.type,
      rustType: reading.resolved.rustType,
      ...(reading.resolved.enum ? { enum: reading.resolved.enum } : {}),
    }
    const { read, fault } = rustInputReadings(
      {
        values,
        checks: rustProjectPath(context, 'checks'),
        catalog,
        containers: checkPlan.containers,
        enumType: (schema, name) => rustDeclaredType(schema, name, context),
        input: () => ({
          type: parameterType,
          ...base,
          ...(element ? { access: rust.reference } : {}),
        }),
      },
      () => rust.ref_(rust.ident('value')),
      true,
    )
    const value = read(input, input.rustType)
    const taken = element ? rustArrayBound(element) : parameterType
    const decided = value ? fault(input, input.rustType, rust.ident('reading')) : null
    return [
      {
        kind: 'fn',
        name: `read_${type.typeOid}`,
        visibility: 'pub',
        doc: `Reads a parameter of ${type.typeName} as the server's input reads it.`,
        parameters: [
          rustSettingsParameter([value, decided]),
          {
            pattern: rust.binding('parameter'),
            type: rust.ref(rust.path('str'), 'static'),
          },
          {
            pattern: rust.binding('value'),
            type: rust.generic([...values, 'CheckValue'], rust.ref(taken)),
          },
        ],
        result: rust.result(rust.path('bool'), rust.path(...values, 'QueryError')),
        body: [
          rust.return(
            rust.call(
              checksExpression('parameter_reading'),
              rust.ident('parameter'),
              rust.ref_(rust.ident('value')),
              {
                kind: 'closure',
                parameters: [],
                body:
                  value && decided
                    ? {
                        kind: 'block',
                        statements: [rust.let('reading', value), rust.return(decided)],
                      }
                    : rust.call(rust.stdValue('Some'), checksExpression('Fault', 'Unsupported')),
              },
            ),
          ),
        ],
      },
    ]
  })
}

// A schema module's items, each object's distinct from every other's: two items of one name in a
// namespace do not compile.
const assertUniqueRustItemNames = (
  sourced: readonly { source: string; items: readonly RustItem[] }[],
  schema: string,
): void => {
  const named = (namespace: 'type' | 'value') =>
    sourced.flatMap(({ source, items }) =>
      items.flatMap((item) => {
        const inNamespace =
          namespace === 'type'
            ? item.kind === 'struct' ||
              item.kind === 'enum' ||
              item.kind === 'type' ||
              item.kind === 'mod'
            : item.kind === 'fn' ||
              item.kind === 'const' ||
              (item.kind === 'struct' && item.fields.kind !== 'struct')
        return inNamespace && 'name' in item ? [{ source, generated: item.name }] : []
      }),
    )
  for (const namespace of ['type', 'value'] as const) {
    const seen = new Map<string, string>()
    for (const { source, generated } of named(namespace)) {
      const previous = seen.get(generated)
      if (previous !== undefined)
        throw new GeneratedRustNameCollisionError(
          `${previous} and ${source} both generate the Rust ${namespace} ${generated} in the module of schema ${schema}`,
        )
      seen.set(generated, source)
    }
  }
}

/**
 * The generated module tree for a catalog: a module per schema holding its enums, composite
 * types, domains and table rows, and the values module they use, under `directory`.
 */
export function renderRustSchemaArtifacts(
  catalog: CatalogSnapshot,
  directory: string,
  config?: Config,
  relations: SchemaRelationAnalyses = {},
  domainLiterals: SchemaDomainLiterals = {},
  needs?: Parameters<typeof rustValueArtifacts>[2],
  parameterTypes?: readonly { typeName: string; typeOid: number }[],
): Artifact[] {
  const mappings = config?.sql.codegen?.rust?.mappings.column ?? {}
  const checkPlan = planRustChecks(catalog, (domain) => literalDomain(domain))
  const checkGroup = (kind: 'table' | 'domain', schema: string, name: string) =>
    checkPlan.groups.find(
      ({ group }) =>
        group.kind === kind && group.source.schema === schema && group.source.name === name,
    )
  const modules = config?.sql.codegen?.rust?.schema?.names ?? {}
  // A domain whose CHECKs admit only some literals is an enum of them.
  const literalDomain = (domain: DomainInfo): boolean => {
    const literals = domainLiterals[`${domain.schema}.${domain.name}`]
    return Boolean(literals && literalBase(rustDomainBase(domain, catalog, { depth: 1 }), literals))
  }
  const dimensions = (column: string) => mappings[column]?.dimensions
  const rowTypes = rustRowTypeRelations(catalog).filter((relation) =>
    rustRowTypeDeclared(relation, catalog),
  )
  const ranges = declaredRanges(catalog)
  const schemas = [
    ...new Set(
      [
        ...catalog.enums,
        ...catalog.compositeTypes,
        ...catalog.domains,
        ...catalog.tables.filter((table) => table.relkind !== 'S'),
        ...rowTypes,
        ...ranges,
      ].map((item) => item.schema),
    ),
  ].sort()
  assertUniqueRustNames(
    schemas.map((schema) => ({ source: schema, generated: rustSchemaModule(schema, { modules }) })),
    'schema',
  )
  for (const schema of schemas)
    if (rustSchemaModule(schema, { modules }) === 'pgsid')
      throw new GeneratedRustNameCollisionError(
        `Database schema ${JSON.stringify(schema)} generates Rust module pgsid, which holds the generated values; set a sql.codegen.rust.schema.names override`,
      )
  const artifacts = schemas.map((schema) => {
    const context: RustTypeContext = {
      depth: 1,
      schema,
      modules,
    }
    // Each object's items, with the object they are generated from.
    const sourced: { source: string; items: RustItem[] }[] = [
      ...ranges
        .filter((item) => item.schema === schema)
        .map((item) => ({
          source: `range type ${item.schema}.${item.name}`,
          items: [rangeAlias(item, catalog, context)],
        })),
      ...catalog.enums
        .filter((item) => item.schema === schema)
        .map((item) => ({
          source: `enum ${item.schema}.${item.name}`,
          items: enumItems(schema, item.name, item.values),
        })),
      ...catalog.compositeTypes
        .filter((item) => item.schema === schema)
        .map((item) => ({
          source: `composite ${item.schema}.${item.name}`,
          items: compositeItems(schema, item.name, item.attributes, catalog, context),
        })),
      ...catalog.domains
        .filter((item) => item.schema === schema)
        .map((item) => {
          // A domain whose CHECKs admit only some literals is an enum of them.
          const literals = domainLiterals[`${item.schema}.${item.name}`]
          const base = literals && literalBase(rustDomainBase(item, catalog, context), literals)
          const group = checkGroup('domain', item.schema, item.name)
          const access = rustBaseAccess(item.oid, -1, catalog, literalDomain)
          const items: RustItem[] = [
            ...(literals && base
              ? literalItems(
                  rustTypeName(item.name),
                  base,
                  literals,
                  `${item.schema}.${item.name}`,
                  item,
                )
              : domainItems(item, catalog, context)),
            domainElement(
              item,
              catalog,
              context,
              literals && base ? { base, literals, variants: literalVariants(literals) } : null,
              group !== undefined,
            ),
            ...(group
              ? rustCheckItems(
                  group,
                  {
                    values: rustValuesPath(context),
                    checks: rustProjectPath(context, 'checks'),
                    catalog,
                    containers: checkPlan.containers,
                    enumType: (schema, enumName) => rustDeclaredType(schema, enumName, context),
                    input: () => ({ type: rust.path(rustTypeName(item.name)), ...access }),
                  },
                  checkPlan.reads,
                  { kind: 'domain', domain: item, type: rustTypeName(item.name) },
                )
              : []),
          ]
          return { source: `domain ${item.schema}.${item.name}`, items }
        }),
      ...catalog.tables
        .filter((item) => item.schema === schema && item.relkind !== 'S')
        .map((item) => ({
          source: `table ${item.schema}.${item.name}`,
          items: tableItems(
            item,
            catalog,
            context,
            dimensions,
            relations[`${item.schema}.${item.name}`]?.outputCases,
            {
              plan: checkPlan,
              group: checkGroup('table', item.schema, item.name),
              literalDomain,
              domainChecked: (domain) =>
                checkGroup('domain', domain.schema, domain.name) !== undefined,
            },
          ),
        })),
    ]
    assertUniqueRustItemNames(sourced, schema)
    const items = sourced.flatMap((entry) => entry.items)
    const schemaRowTypes = rowTypes.filter((item) => item.schema === schema)
    assertUniqueRustNames(
      schemaRowTypes.map((item) => ({ source: item.name, generated: rustTypeName(item.name) })),
      `row type in schema ${schema}`,
    )
    // A module within the schema's is a level below it, so it names every type by its path.
    const innerContext: RustTypeContext = {
      depth: 2,
      modules,
    }
    const markers = ranges.filter(
      ({ of, name }) => of.range.schema === schema && of.range.name === name,
    )
    if (markers.length)
      items.push({
        kind: 'mod',
        name: rustRangeTypeModule,
        visibility: 'pub',
        items: markers.flatMap(({ of }) => rangeMarker(of, catalog, innerContext)),
      })
    if (schemaRowTypes.length)
      items.push({
        kind: 'mod',
        name: rustRowTypeModule,
        visibility: 'pub',
        items: schemaRowTypes.flatMap((item) =>
          compositeItems(
            schema,
            item.name,
            item.columns,
            catalog,
            innerContext,
            `The row type of ${schema}.${item.name}.`,
          ),
        ),
      })
    return {
      path: join(directory, `${rustSchemaModule(schema, { modules })}.rs`),
      items,
    }
  })
  checkPlan.reads.settle()
  return [
    {
      path: join(directory, 'mod.rs'),
      // A crate uses some of the generated types, so the rest are not reported as unused.
      content: printRustFile(
        [
          { kind: 'mod', name: 'pgsid', visibility: 'pub' },
          ...schemas.map((schema): RustItem => ({
            kind: 'mod',
            name: rustSchemaModule(schema, { modules }),
            visibility: 'pub',
          })),
          rustVersionAssertion(generatorVersion(), rustRuntime),
        ],
        [{ path: 'allow', arguments: ['dead_code', 'unused_imports'] }],
      ),
    },
    ...artifacts.map(({ path, items }) => ({ path, content: printRustFile(items) })),
    ...rustValueArtifacts(
      join(directory, 'pgsid'),
      artifacts.flatMap((artifact) => artifact.items),
      (() => {
        // The readers name the converters they read through, which the checks module then holds;
        // without one no query checks what it writes.
        const parameters = checkPlan.groups.length
          ? parameterReaders(parameterTypes ?? [], catalog, checkPlan, literalDomain, {
              depth: 2,
              modules,
            })
          : []
        const checks = checkPlan.module()
        return {
          ...needs,
          ...(checks ? { checks: checks.items } : {}),
          ...(parameters.length ? { parameters } : {}),
        }
      })(),
    ),
  ]
}
