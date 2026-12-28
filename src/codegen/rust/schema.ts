import { join } from 'node:path'
import type { CatalogSnapshot, DomainInfo, TableInfo } from '../../catalog/types.js'
import type { Config } from '../../config/schema.js'
import { columnFacts } from '../shared/column-facts.js'
import type { OutputCheckCases } from '../../query/check-cases.js'
import type { SchemaRelationAnalyses } from '../../schema-analysis.js'
import { enumType } from '../../sql-semantics/expressions.js'
import {
  printRustFile,
  rust,
  type RustExpression,
  type RustFunction,
  type RustItem,
  type RustStatement,
  type RustType,
} from './ast.js'
import {
  assertUniqueRustNames,
  GeneratedRustNameCollisionError,
  rustCompositeNames,
  rustEnumVariants,
  rustFieldName,
  rustFieldsName,
  rustTypeName,
} from './names.js'
import {
  nullableRustType,
  rustArrayBound,
  rustArrayText,
  rustDomain,
  rustModifiedType,
  rustTextArray,
  rustTypeRules,
  rustTextType,
  resolveRustColumnType,
  resolveRustType,
  rustDeclaredCopy,
  rustDeclaredMultirangeReached,
  rustDeclaredType,
  rustDomainAccess,
  rustDomainBase,
  rustDomainTraits,
  rustRowTypeDeclared,
  rustRowTypeModule,
  rustSetAccess,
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
import {
  rustMessageName,
  rustSettings,
  rustSettingsParameter,
  type RustSettingReads,
} from './setting-parameter.js'
import { rustValueArtifacts } from './values.js'
import { rustVersionAssertion } from './version.js'
import {
  catalogComposite,
  type CatalogComposite,
  type CatalogCompositeField,
} from '../shared/catalog-composites.js'
import {
  columnCollation,
  domainCollation,
  type ColumnCollation,
} from '../shared/column-collations.js'
import {
  domainConstructor,
  domainModifier,
  domainNull,
  domainPlanningMayFail,
  unlistedDomainChecks,
  type RenderedDomainChecks,
  type UntranslatedDomainCheck,
} from '../shared/domain-constructors.js'
import {
  domainSet,
  setChecks,
  tableSets,
  type LiteralSet,
  type SetColumn,
} from '../shared/literal-sets.js'
import {
  rustColumnSetItems,
  rustColumnTypeNames,
  rustDomainSetItems,
  rustNumberDomain,
  rustSetBottom,
  rustSetRefusals,
} from './literal-sets.js'
import { domainChainTypeMod } from '../shared/check-type-modifiers.js'
import { domainMessageName } from '../shared/check-inputs.js'
import { formatSqlTypeBe } from '../shared/check-rust-evaluator.js'
import { printedTypeName, rangeSupport, type RangeSupport } from '../shared/range-support.js'
import {
  domainChain,
  fieldChecking,
  parsingReadsSettings,
  typeOperators,
} from '../shared/type-operators.js'
import { declaredExternalTypes, parsesHere, type ExternalType } from '../shared/external-types.js'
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

// An enum's variants, in the type's order, which the derived order is. What it does beside is the runtime's,
// told the label of each.
function enumItems(schema: string, name: string, labels: readonly string[]): RustItem[] {
  const variants = rustEnumVariants(labels)
  const typeName = rustTypeName(name)
  return [
    {
      kind: 'enum',
      name: typeName,
      visibility: 'pub',
      attributes: [
        rust.derive('Debug', 'Clone', 'Copy', 'PartialEq', 'Eq', 'Hash', 'PartialOrd', 'Ord'),
      ],
      doc: `The enum ${schema}.${name}.`,
      variants: variants.map((variant) => ({ name: variant })),
    },
    {
      kind: 'macro',
      path: [...rustRuntime, 'enum_type'],
      arguments: [
        rust.ident(typeName),
        rust.string(schema),
        rust.string(name),
        rust.string(formatSqlTypeBe(enumType({ schema, name }))),
        {
          kind: 'array',
          items: labels.map((label, index) => ({
            kind: 'tuple',
            items: [rust.ident(variants[index]!), rust.string(label)],
          })),
        },
      ],
    },
  ]
}

// The type of an external type, whose values are the server's alone. What it does is the runtime's.
function externalItems({ schema, name, delimiter }: ExternalType): RustItem[] {
  const typeName = rustTypeName(name)
  return [
    {
      kind: 'struct',
      name: typeName,
      visibility: 'pub',
      attributes: [rust.derive('Debug', 'Clone')],
      doc: `The type ${schema}.${name}, which pgsid knows nothing of: the server alone makes its values.`,
      fields: { kind: 'tuple', items: [{ type: runtimeType('external', 'Held') }] },
    },
    {
      kind: 'macro',
      path: [...rustRuntime, 'external_type'],
      arguments: [
        rust.ident(typeName),
        rust.string(schema),
        rust.string(name),
        { kind: 'char', value: delimiter },
      ],
    },
  ]
}

const runtimeType = (...names: string[]): RustType => rust.path(...rustRuntime, ...names)
const staticText = rust.ref(rust.path('str'), 'static')
const cow = (variant: string): RustExpression =>
  rust.expressionPath('', 'std', 'borrow', 'Cow', variant)
const owned = (value: RustExpression): RustExpression => rust.call(cow('Owned'), value)

// What makes a domain an element of an array through its base type.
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
    // The constants of the trait that are not its defaults.
    constants: readonly { name: string; type: RustType; value: RustExpression }[]
    // Further functions of the trait.
    functions?: readonly RustFunction[]
  },
): RustItem {
  const { base, value, from, domain, constants, functions = [] } = declared
  return {
    kind: 'impl',
    trait: runtimeType('element', 'Declared'),
    type,
    items: [
      { kind: 'type', name: 'Base', type: base },
      ...constants.map((item) => ({ kind: 'const' as const, ...item })),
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
  set: LiteralSet | null,
  checked: boolean,
): RustItem {
  const chain = domainChain(domain, catalog)
  // A domain of a list is read as the type beneath every domain it is over.
  const read = set ? chain.at(-1)! : domain
  const base = rustDomainBase(read, catalog, context)
  const made: RustStatement[] = [
    rust.return(
      set
        ? rust.call(
            rust.expressionPath(...rustRuntime, 'literal_set', 'from_base'),
            rustSettings(),
            rust.ref_(rust.ident('base')),
          )
        : rust.call(rust.stdValue('Ok'), rust.call(rust.ident('Self'), rust.ident('base'))),
    ),
  ]
  // A domain none of whose checks has a result here answers for a NULL by its NOT NULL alone.
  const answer = checked
    ? domainNull(domain, catalog)
    : chain.some((layer) => layer.notNull)
      ? 'refuses'
      : 'accepts'
  const textType = rustTextType(read.baseTypeName, catalog, read.baseTypeOid)
  const functions: RustFunction[] = []
  const ownName = rustMessageName(domainMessageName(domain), domainMessageName(domain, true))
  functions.push({
    kind: 'fn',
    name: 'domain_name',
    parameters: [rustSettingsParameter(ownName)],
    result: staticText,
    body: [rust.return(ownName)],
  })
  if (checked)
    functions.push({
      kind: 'fn',
      name: 'constraints',
      parameters: [
        rustSettingsParameter(rustSettings()),
        {
          pattern: rust.binding('value'),
          type: rust.generic([...rustRuntime, 'CheckValue'], rust.ref(rust.path('Self'))),
        },
      ],
      result: rust.vec(runtimeType('CheckEvaluation')),
      body: [
        rust.return(
          rust.call(
            rust.expressionPath('Self', 'check_constraints'),
            rustSettings(),
            rust.ident('value'),
          ),
        ),
      ],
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
  const modified = set
    ? (domainModifier(domain, catalog)?.typeMod ?? -1)
    : (domain.baseTypeMod ?? -1)
  if (rustModifiedType(read.baseTypeName, modified))
    functions.push({
      kind: 'fn',
      name: 'modifier',
      parameters: [],
      result: rust.option({
        kind: 'tuple',
        items: [runtimeType('element', 'TextKind'), rust.path('i32')],
      }),
      body: [
        rust.return(
          rust.call(rust.stdValue('Some'), {
            kind: 'tuple',
            items: [
              textKind(
                textType ??
                  rustArrayText(domain.baseTypeName, catalog, domain.baseTypeOid) ??
                  'text',
              ),
              rust.number(modified),
            ],
          }),
        ),
      ],
    })
  if (rustTextArray(domain.baseTypeName, catalog, domain.baseTypeOid))
    functions.push({
      kind: 'fn',
      name: 'texts',
      receiver: '&mut self',
      parameters: [],
      result: rust.option({ kind: 'reference', mutable: true, type: base }),
      body: [
        rust.return(
          rust.call(rust.stdValue('Some'), {
            kind: 'unary',
            operator: '&mut ',
            operand: rust.field(rust.ident('self'), '0'),
          }),
        ),
      ],
    })
  if (textType) {
    if (!set)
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
    value: set
      ? owned(
          rust.call(
            rust.expressionPath(...rustRuntime, 'literal_set', 'Literal', 'held'),
            rust.method(rust.ident('self'), 'value'),
          ),
        )
      : rust.call(cow('Borrowed'), rust.ref_(rust.field(rust.ident('self'), '0'))),
    from: made,
    constants: [
      ...(set ? [{ name: 'LISTED', type: rust.path('bool'), value: rust.bool(true) }] : []),
      ...(answer === 'accepts'
        ? []
        : [
            {
              name: 'NULL',
              type: runtimeType('element', 'DomainNull'),
              value: rust.expressionPath(
                ...rustRuntime,
                'element',
                'DomainNull',
                answer === 'refuses' ? 'Refused' : 'Evaluated',
              ),
            },
          ]),
      ...(checked && domainPlanningMayFail(domain, catalog)
        ? [{ name: 'PLANNED', type: rust.path('bool'), value: rust.bool(true) }]
        : []),
    ],
    functions,
  })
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

const textKind = (name: string): RustExpression =>
  rust.expressionPath(
    ...rustRuntime,
    'element',
    'TextKind',
    `${name[0]!.toUpperCase()}${name.slice(1)}`,
  )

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
        items: [textKind(textType), collationValue(collation, context)],
      }),
    ),
  ],
})

// What the runtime crate is told of a composite's field: its name, for text the text type and the collation, and
// the type modifier the server reads it under.
function fieldDeclaration(
  field: CatalogCompositeField,
  catalog: CatalogSnapshot,
  context: RustTypeContext,
): RustExpression {
  const fieldType = (name: string, ...given: RustExpression[]): RustExpression =>
    rust.call(
      rust.expressionPath(...rustRuntime, 'composite', 'FieldType', name),
      rust.string(field.name),
      ...given,
    )
  const text = rustTextType(field.type, catalog, field.typeOid)
  const texts = text ? null : rustArrayText(field.type, catalog, field.typeOid)
  const kind = text ?? texts
  const declared = kind
    ? fieldType(
        text ? 'text' : 'texts',
        textKind(kind),
        collationValue(field.collation ?? (kind === 'name' ? 'C' : 'default'), context),
      )
    : fieldType('new')
  return rustModifiedType(field.type, field.typeMod)
    ? rust.method(declared, 'modified', rust.number(field.typeMod))
    : declared
}

// A composite type's struct, whose fields are private: its constructor holds what the server makes of the
// values given, and an accessor gives each field. The rest of it is the runtime crate's.
function compositeItems(
  composite: CatalogComposite,
  catalog: CatalogSnapshot,
  context: RustTypeContext,
  reads: RustSettingReads,
  // The names of the module's types.
  taken: Set<string>,
): RustItem[] {
  const { schema, name } = composite
  assertUniqueRustNames(
    composite.fields.map((field) => ({ source: field.name, generated: rustFieldName(field.name) })),
    `attribute in composite ${schema}.${name}`,
  )
  const typeName = rustTypeName(name)
  const names = rustCompositeNames(composite.fields.map((field) => field.name))
  const rules = rustTypeRules(catalog)
  const fields = composite.fields.map((field, index) => ({
    ...field,
    ...names.fields[index]!,
    rustType: resolveRustType(field.type, catalog, context, field.typeOid),
    checking: fieldChecking(
      field.type,
      field.typeMod,
      { ...rules, domainReadsSettings: () => false },
      'own',
    ),
  }))
  const runtime = (...path: string[]): RustExpression =>
    rust.expressionPath(...rustRuntime, 'composite', ...path)
  const refuses = fields.some(({ checking }) => checking.refuses)
  const value: RustExpression = {
    kind: 'struct',
    path: ['Self'],
    fields: [
      { name: names.held, value: rust.call(runtime('Held', 'new')) },
      ...fields.map(({ field }) => ({
        name: field,
        value: rust.field(rust.ident('fields'), field),
      })),
    ],
  }
  // Whether the constructor takes the settings is known once every domain's checks are generated.
  const reading = `composite ${schema}.${name}${composite.row ? ' row' : ''}`
  reads.record(reading, [
    ...(fields.some(({ checking }) => checking.settings)
      ? [rust.expressionPath('setting_arguments')]
      : []),
    ...fields.flatMap(({ type, typeOid }) => {
      const domain = rustDomain(type, catalog, typeOid)
      return domain && domainChain(domain, catalog).some((layer) => layer.checks.length)
        ? [
            rust.expressionPath(
              ...(rustDeclaredType(domain.schema, domain.name, context) as { path: string[] }).path,
              'check_constraints',
            ),
          ]
        : []
    }),
  ])
  const own = rust.path('Self')
  const fieldsName = fields.length ? rustFieldsName(typeName, taken) : null
  const described = `${composite.row ? 'row' : 'composite'} type ${schema}.${name}`
  const constructor = {
    kind: 'fn' as const,
    name: 'new',
    visibility: 'pub' as const,
    doc:
      (fieldsName ? 'The value of its fields.' : 'The value of the type, which has no field.') +
      (refuses
        ? ' A field the server refuses is refused with its error, and one it rounds, pads or cuts is held so.'
        : ''),
    parameters: fieldsName
      ? [{ pattern: rust.binding('fields'), type: rust.path(fieldsName) }]
      : [],
    result: refuses ? rust.result(own, runtimeType('SqlError')) : own,
    // A setting that is not known is the caller's to give.
    attributes: refuses ? [{ path: 'track_caller' }] : [],
    body: [
      rust.return(
        refuses
          ? rust.call(runtime('checked'), rustSettings(), value)
          : rust.call(runtime('made'), value),
      ),
    ],
  }
  const operators = typeOperators(printedTypeName(composite), rules)
  return [
    {
      kind: 'struct',
      name: typeName,
      visibility: 'pub',
      attributes: [rust.derive('Clone')],
      doc: composite.row
        ? `The row type of ${schema}.${name}.`
        : `The composite type ${schema}.${name}.`,
      fields: {
        kind: 'struct',
        items: [
          { name: names.held, type: runtimeType('composite', 'Held') },
          ...fields.map(({ field, rustType }) => ({ name: field, type: rust.option(rustType) })),
        ],
      },
    },
    ...(fieldsName
      ? [
          {
            kind: 'struct' as const,
            name: fieldsName,
            visibility: 'pub' as const,
            attributes: [rust.derive('Debug', 'Clone')],
            doc: `The fields a value of the ${described} is made of, each \`None\` for NULL.`,
            fields: {
              kind: 'struct' as const,
              items: fields.map(({ field, rustType }) => ({
                name: field,
                type: rust.option(rustType),
                visibility: 'pub' as const,
              })),
            },
          },
        ]
      : []),
    {
      kind: 'impl',
      type: rust.path(typeName),
      // A field has any name, and a type any number of them.
      attributes: [
        {
          path: 'allow',
          arguments: ['new_without_default', 'should_implement_trait', 'wrong_self_convention'].map(
            (lint) => `clippy::${lint}`,
          ),
        },
      ],
      items: [
        refuses ? reads.public(reading, constructor) : constructor,
        ...(fieldsName
          ? [
              {
                kind: 'fn' as const,
                name: 'into_fields',
                visibility: 'pub' as const,
                doc: 'Its fields, each as the value holds it.',
                receiver: 'self' as const,
                parameters: [],
                result: rust.path(fieldsName),
                body: [
                  rust.return({
                    kind: 'struct',
                    path: [fieldsName],
                    fields: fields.map(({ field }) => ({
                      name: field,
                      value: rust.field(rust.ident('self'), field),
                    })),
                  }),
                ],
              },
            ]
          : []),
        ...fields.map(({ name: source, field, accessor, rustType }) => ({
          kind: 'fn' as const,
          name: accessor,
          visibility: 'pub' as const,
          ...(accessor === field ? {} : { doc: `The field ${JSON.stringify(source)}.` }),
          receiver: '&self' as const,
          parameters: [],
          result: rust.option(rust.ref(rustType)),
          body: [rust.return(rust.method(rust.field(rust.ident('self'), field), 'as_ref'))],
        })),
      ],
    },
    {
      kind: 'macro',
      path: [...rustRuntime, 'composite_type'],
      arguments: [
        rust.ident(typeName),
        rust.string(schema),
        rust.string(name),
        rust.ident(names.held),
        rust.ident(
          { none: 'none', equality: 'equal', order: 'ordered', text: 'ordered' }[operators],
        ),
        rust.ident(
          !parsesHere(printedTypeName(composite), catalog)
            ? 'opaque'
            : parsingReadsSettings(printedTypeName(composite), rules)
              ? 'settings'
              : 'settled',
        ),
        {
          kind: 'array',
          items: fields.map((field) => ({
            kind: 'tuple',
            items: [rust.ident(field.field), fieldDeclaration(field, catalog, context)],
          })),
        },
      ],
    },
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

/** What a domain's type is beside a value of the type it is over. */
interface DomainType {
  readonly checks: RenderedDomainChecks
  readonly reads: RustSettingReads
}

// A domain's type holds a value of the type it is over, which is another domain's where that is one. The field is
// private: a value is made by the constructor, or read from the server.
function domainItems(
  domain: DomainInfo,
  catalog: CatalogSnapshot,
  context: RustTypeContext,
  { checks, reads }: DomainType,
): RustItem[] {
  const name = rustTypeName(domain.name)
  const self = rust.path(name)
  const own = rust.path('Self')
  const base = rustDomainBase(domain, catalog, context)
  const held = rust.field(rust.ident('self'), '0')
  const { derived, forwarded } = rustDomainTraits(domain, catalog)
  const last = domainChain(domain, catalog).at(-1)!
  const bottom = rustDomainBase(last, catalog, context)
  const newtype = runtimeType('domain', 'Newtype')
  const within = rustDomain(domain.baseTypeName, catalog, domain.baseTypeOid)
  const given = [{ pattern: rust.binding('value'), type: bottom }]
  const decided = (settings: readonly string[]) =>
    domainConstructor(domain, catalog, { ...checks, settings }, rustTypeRules(catalog).textArrays)
  const { constructed, refuses } = decided([])
  const runtime = (...path: string[]): RustExpression =>
    rust.expressionPath(...rustRuntime, 'domain', ...path)
  const constructor: RustFunction[] = !constructed
    ? []
    : refuses
      ? [
          reads.public(
            name,
            {
              kind: 'fn' as const,
              name: 'new',
              visibility: 'pub' as const,
              doc: 'The value the server makes of one of the type beneath, or its refusal. Panics where a check is met that is not decided here.',
              attributes: [{ path: 'track_caller' }],
              parameters: given,
              result: rust.result(own, runtimeType('SqlError')),
              body: [
                rust.return(rust.call(runtime('checked'), rustSettings(), rust.ident('value'))),
              ],
            },
            (settings) => decided(settings).settings,
          ),
        ]
      : [
          {
            kind: 'fn',
            name: 'new',
            visibility: 'pub',
            doc: 'The value of the domain, which refuses none of the type beneath.',
            parameters: given,
            result: own,
            body: [rust.return(rust.call(runtime('made'), rust.ident('value')))],
          },
        ]
  return [
    {
      kind: 'struct',
      name,
      visibility: 'pub',
      attributes: [rust.derive(...derived)],
      doc: `The domain ${domain.schema}.${domain.name}.${constructed ? '' : ' A check of it is left to the server, which alone makes its values.'}`,
      fields: { kind: 'tuple', items: [{ type: base }] },
    },
    {
      kind: 'impl',
      type: self,
      items: [
        ...constructor,
        {
          kind: 'fn',
          name: 'into_base',
          visibility: 'pub',
          doc: 'The value of the type the domain is over.',
          receiver: 'self',
          parameters: [],
          result: base,
          body: [rust.return(held)],
        },
      ],
    },
    {
      kind: 'impl',
      trait: rust.path('', 'core', 'ops', 'Deref'),
      type: self,
      items: [
        { kind: 'type', name: 'Target', type: base },
        {
          kind: 'fn',
          name: 'deref',
          receiver: '&self',
          parameters: [],
          result: rust.ref(base),
          body: [rust.return(rust.ref_(held))],
        },
      ],
    },
    {
      kind: 'impl',
      trait: newtype,
      type: self,
      items: [
        { kind: 'type', name: 'Bottom', type: bottom },
        {
          kind: 'fn',
          name: 'beneath',
          parameters: [],
          result: runtimeType('composite', 'FieldType'),
          body: [
            rust.return(
              fieldDeclaration(
                {
                  name: domain.name,
                  type: last.baseTypeName,
                  typeOid: last.baseTypeOid,
                  typeMod: last.baseTypeMod ?? -1,
                  collation: domainCollation(domain, catalog),
                },
                catalog,
                context,
              ),
            ),
          ],
        },
        {
          kind: 'fn',
          name: 'of',
          parameters: [{ pattern: rust.binding('bottom'), type: bottom }],
          result: own,
          body: [
            rust.return(
              rust.call(
                rust.ident('Self'),
                within
                  ? rust.call(
                      { kind: 'qualified', type: base, trait: newtype, name: 'of' },
                      rust.ident('bottom'),
                    )
                  : rust.ident('bottom'),
              ),
            ),
          ],
        },
      ],
    },
    {
      kind: 'macro',
      path: [...rustRuntime, 'domain_type'],
      arguments: [
        rust.ident(name),
        rust.string(domain.schema),
        rust.string(domain.name),
        { kind: 'array', items: forwarded.map((trait) => rust.ident(trait)) },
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

// The type of a domain that holds one of a list, with its reader of texts, and how its checks judge a value of the type
// beneath, which names the one that refuses it.
function domainSetItems(
  domain: DomainInfo,
  set: LiteralSet,
  catalog: CatalogSnapshot,
  context: RustTypeContext,
  { checks, reads }: DomainType,
  checked: boolean,
): RustItem[] {
  const name = rustTypeName(domain.name)
  const runtime = (...path: string[]): RustExpression =>
    rust.expressionPath(...rustRuntime, 'literal_set', ...path)
  const decided = (settings: readonly string[]) =>
    domainConstructor(domain, catalog, setChecks(domain, catalog, { ...checks, settings }))
  const takes = (settings: readonly string[]) => decided(settings).settings
  const parse = decided([]).constructed
    ? reads.public(
        name,
        {
          kind: 'fn' as const,
          name: 'parse',
          visibility: 'pub' as const,
          doc: 'Reads the text of a value as the server reads one for a parameter of the domain, or gives its refusal. Panics where a check is met that is not decided here.',
          attributes: [{ path: 'track_caller' }],
          parameters: [{ pattern: rust.binding('text'), type: rust.ref(rust.path('str')) }],
          result: rust.result(rust.path('Self'), runtimeType('SqlError')),
          body: [
            rust.return(rust.call(runtime('parse_domain'), rustSettings(), rust.ident('text'))),
          ],
        },
        takes,
      )
    : null
  const evaluated = checked
    ? rust.call(rust.expressionPath('Self', 'check_base'), rustSettings(), rust.ident('value'))
    : rust.stdValue('Vec', 'new')
  return [
    ...rustDomainSetItems(domain, set, catalog, context, parse),
    ...(parse && set.kind !== 'string'
      ? [
          reads.either(
            name,
            (settings) => rustNumberDomain(domain, catalog, context, settings),
            takes,
          ),
        ]
      : []),
    {
      kind: 'impl',
      trait: runtimeType('literal_set', 'DomainSet'),
      type: rust.path(name),
      items: [
        { kind: 'const', name: 'ALONE', type: rust.path('bool'), value: rust.bool(set.alone) },
        {
          kind: 'const',
          name: 'REFUSALS',
          type: rust.option(
            rust.generic([...rustRuntime, 'literal_set', 'Refusals'], rust.path('Self', 'Value')),
          ),
          value: rustSetRefusals(domain, set, catalog, context),
        },
        {
          kind: 'fn',
          name: 'base_constraints',
          parameters: [
            rustSettingsParameter(evaluated),
            {
              pattern: rust.binding(checked ? 'value' : '_value'),
              type: rust.generic(
                [...rustRuntime, 'CheckValue'],
                rust.ref(rustSetBottom(domain, catalog, context)),
              ),
            },
          ],
          result: rust.vec(runtimeType('CheckEvaluation')),
          body: [rust.return(checked ? evaluated : rust.call(evaluated))],
        },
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
  columnTypeName: (column: Pick<SetColumn, 'table' | 'column'>) => string,
  checks?: {
    plan: RustCheckPlan
    group: RustCheckPlan['groups'][number] | undefined
    domainChecked: (domain: DomainInfo) => boolean
  },
): RustItem[] {
  const name = rustTypeName(table.name)
  const enums: RustItem[] = []
  const sets = tableSets(table, cases, catalog)
  const columns = table.columns.map((column) => {
    let type = resolveRustColumnType(
      column,
      dimensions(`${table.schema}.${table.name}.${column.name}`),
      catalog,
      context,
    )
    // A column whose stored rows' CHECKs admit only some values holds one of them.
    const set = sets.get(column.name)
    if (set) {
      const enumName = columnTypeName({ table: table.name, column: column.name })
      enums.push(
        ...rustColumnSetItems(enumName, `${table.schema}.${table.name}.${column.name}`, set, type),
      )
      type = rust.path(enumName)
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
            const set = sets.get(item.column.name)
            const base = set
              ? {
                  access: rustSetAccess(set.kind === 'string'),
                  baseOid: item.column.typeOid,
                  typeMod: item.column.typeMod ?? -1,
                }
              : rustBaseAccess(item.column.typeOid, item.column.typeMod ?? -1, catalog)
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
                  sets.has(column.name) ||
                  rustTypeIsCopy(set, rustValuesPath(context), rustDeclaredCopy(catalog, context)),
              },
            ]),
          ),
          domains: columns.flatMap(({ column, set }) => {
            const domain = catalog.domains.find((item) => item.oid === column.typeOid)
            return domain && checks.domainChecked(domain)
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
      ).items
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
    : collation.order === undefined
      ? rust.call(
          rust.expressionPath(...type, 'named'),
          rust.string(collation.name),
          rust.bool(collation.deterministic),
        )
      : rust.call(
          rust.expressionPath(...type, 'ordered_by'),
          rust.string(collation.name),
          rust.bool(collation.deterministic),
          rust.call(
            rust.expressionPath(...rustValuesPath(context), 'DefaultCollation', 'declared'),
            rust.string(collation.order),
          ),
        )
}

// The runtime crate's path, where its values are.
const rustValuesPath = (context: RustTypeContext): string[] =>
  (rustValues(context, 'x') as { path: string[] }).path.slice(0, -1)

/**
 * How a reference to a value of a type gives one to the value beneath its domains, whose type it is
 * then read as, under the type modifier the innermost of them declares.
 */
function rustBaseAccess(
  oid: number,
  typeMod: number,
  catalog: CatalogSnapshot,
  // Whether it is given a reference to such a reference.
  lent = false,
): { access: (value: RustExpression) => RustExpression; baseOid: number; typeMod: number } {
  const domain = catalog.domains.find((item) => item.oid === oid)
  if (!domain) return { access: (value) => value, baseOid: oid, typeMod }
  const chain = domainChain(domain, catalog)
  const access = rustDomainAccess(domain, catalog)
  return {
    // A method of the type of a list is called through either.
    access:
      lent && !domainSet(domain, catalog)
        ? (value) => access({ kind: 'unary', operator: '*', operand: value })
        : access,
    baseOid: chain.at(-1)!.baseTypeOid,
    typeMod: domainChainTypeMod(chain) ?? typeMod,
  }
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
    const base = rustBaseAccess(type.typeOid, -1, catalog, true)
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

const declaresType = (item: RustItem): boolean =>
  item.kind === 'struct' || item.kind === 'enum' || item.kind === 'type' || item.kind === 'mod'

const declaredTypeNames = (item: RustItem): string[] =>
  declaresType(item) && 'name' in item ? [item.name] : []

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
            ? declaresType(item)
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

/** A domain, and the checks that leave it without a constructor. */
export interface RenderedDomain {
  readonly domain: DomainInfo
  readonly untranslated: readonly UntranslatedDomainCheck[]
}

/**
 * The generated module tree for a catalog: a module per schema holding its enums, composite
 * types, domains and table rows, and the values module they use, under `directory`.
 * With it, the checks no code is generated for.
 */
export function renderRustSchemaArtifacts(
  catalog: CatalogSnapshot,
  directory: string,
  config?: Config,
  relations: SchemaRelationAnalyses = {},
  needs?: Parameters<typeof rustValueArtifacts>[2],
  parameterTypes?: readonly { typeName: string; typeOid: number }[],
): { artifacts: Artifact[]; domains: RenderedDomain[] } {
  const domains: RenderedDomain[] = []
  const columns = columnFacts(catalog)
  const checkPlan = planRustChecks(catalog)
  const checkGroup = (kind: 'table' | 'domain', schema: string, name: string) =>
    checkPlan.groups.find(
      ({ group }) =>
        group.kind === kind && group.source.schema === schema && group.source.name === name,
    )
  const modules = config?.sql.codegen?.rust?.schema?.names ?? {}
  const dimensions = (column: string) => columns[column]?.dimensions
  const casesOf = (table: TableInfo) => relations[`${table.schema}.${table.name}`]?.outputCases
  const rowTypes = rustRowTypeRelations(catalog).filter((relation) =>
    rustRowTypeDeclared(relation, catalog),
  )
  const ranges = declaredRanges(catalog)
  const externals = declaredExternalTypes(catalog)
  const schemas = [
    ...new Set(
      [
        ...catalog.enums,
        ...catalog.compositeTypes,
        ...catalog.domains,
        ...catalog.tables.filter((table) => table.relkind !== 'S'),
        ...rowTypes,
        ...ranges,
        ...externals,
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
  const modulesRendered = schemas.map((schema) => {
    const context: RustTypeContext = {
      depth: 1,
      schema,
      modules,
    }
    checkPlan.reads.enter(rustSchemaModule(schema, { modules }))
    const columnTypeName = rustColumnTypeNames(schema, catalog, casesOf)
    // Each object's items, with the object they are generated from.
    const before: { source: string; items: RustItem[] }[] = [
      ...externals
        .filter((item) => item.schema === schema)
        .map((item) => ({
          source: `type ${item.schema}.${item.name}`,
          items: externalItems(item),
        })),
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
    ]
    const after: { source: string; items: RustItem[] }[] = [
      ...catalog.domains
        .filter((item) => item.schema === schema)
        .map((item) => {
          const set = domainSet(item, catalog)
          const group = checkGroup('domain', item.schema, item.name)
          const access = rustBaseAccess(item.oid, -1, catalog, true)
          const bottom = set && rustSetBottom(item, catalog, context)
          const evaluated = group
            ? rustCheckItems(
                group,
                {
                  values: rustValuesPath(context),
                  checks: rustProjectPath(context, 'checks'),
                  catalog,
                  containers: checkPlan.containers,
                  enumType: (schema, enumName) => rustDeclaredType(schema, enumName, context),
                  input: () => ({
                    type: bottom ?? rust.path(rustTypeName(item.name)),
                    ...access,
                    ...(bottom ? { access: (value: RustExpression) => value } : {}),
                  }),
                },
                checkPlan.reads,
                {
                  kind: 'domain',
                  domain: item,
                  type: rustTypeName(item.name),
                  bottom,
                },
              )
            : null
          const checks = {
            ...(evaluated?.domain ?? {
              translated: 0,
              untranslated: unlistedDomainChecks(domainChain(item, catalog)),
            }),
            settings: [],
          }
          domains.push({ domain: item, untranslated: checks.untranslated })
          const items: RustItem[] = [
            ...(set
              ? domainSetItems(
                  item,
                  set,
                  catalog,
                  context,
                  { checks, reads: checkPlan.reads },
                  group !== undefined,
                )
              : domainItems(item, catalog, context, { checks, reads: checkPlan.reads })),
            domainElement(item, catalog, context, set, group !== undefined),
            ...(evaluated?.items ?? []),
          ]
          return { source: `domain ${item.schema}.${item.name}`, items }
        }),
      ...catalog.tables
        .filter((item) => item.schema === schema && item.relkind !== 'S')
        .map((item) => ({
          source: `table ${item.schema}.${item.name}`,
          items: tableItems(item, catalog, context, dimensions, casesOf(item), columnTypeName, {
            plan: checkPlan,
            group: checkGroup('table', item.schema, item.name),
            domainChecked: (domain) =>
              checkGroup('domain', domain.schema, domain.name) !== undefined,
          }),
        })),
    ]
    const composites = catalog.compositeTypes.filter((item) => item.schema === schema)
    // The database's objects have their names first.
    const typeNames = new Set([
      ...composites.map((item) => rustTypeName(item.name)),
      ...[...before, ...after].flatMap(({ items }) => items.flatMap(declaredTypeNames)),
    ])
    const sourced = [
      ...before,
      ...composites.map((item) => ({
        source: `composite ${item.schema}.${item.name}`,
        items: compositeItems(
          catalogComposite(schema, item.name, catalog)!,
          catalog,
          context,
          checkPlan.reads,
          typeNames,
        ),
      })),
      ...after,
    ]
    assertUniqueRustItemNames(sourced, schema)
    const items = sourced.flatMap((entry) => entry.items)
    const schemaRowTypes = rowTypes.filter((item) => item.schema === schema)
    assertUniqueRustNames(
      schemaRowTypes.map((item) => ({ source: item.name, generated: rustTypeName(item.name) })),
      `row type in schema ${schema}`,
    )
    const rowTypeNames = new Set(schemaRowTypes.map((item) => rustTypeName(item.name)))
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
            catalogComposite(schema, item.name, catalog)!,
            catalog,
            innerContext,
            checkPlan.reads,
            rowTypeNames,
          ),
        ),
      })
    return {
      path: join(directory, `${rustSchemaModule(schema, { modules })}.rs`),
      items,
    }
  })
  checkPlan.reads.settle()
  const artifacts = [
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
    ...modulesRendered.map(({ path, items }) => ({ path, content: printRustFile(items) })),
    ...rustValueArtifacts(
      join(directory, 'pgsid'),
      modulesRendered.flatMap((module) => module.items),
      (() => {
        // The readers name the converters they read through, which the checks module then holds;
        // without one no query checks what it writes.
        const parameters = checkPlan.groups.length
          ? parameterReaders(parameterTypes ?? [], catalog, checkPlan, {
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
  return { artifacts, domains }
}
