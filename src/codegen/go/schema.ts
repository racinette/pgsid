import { dirname, join, posix } from 'node:path'
import type {
  CatalogSnapshot,
  ColumnInfo,
  DomainInfo,
  EnumInfo,
  RangeTypeInfo,
  TableInfo,
  ViewInfo,
} from '../../catalog/types.js'
import type { Config, GoTypeImport, JsonSchemaDocument } from '../../config/schema.js'
import { interpretValueLineage } from '../../query/value-lineage.js'
import { unreadCasesCode, unreadCasesMessages } from '../shared/unread-cases.js'
import { checkTriggerWarning } from '../shared/check-trigger-warning.js'
import { checkRustParses, goDeclaredNames } from '../shared/check-rust-transpile.js'
import { InvalidTypeMappingError } from '../shared/invalid-type-mapping.js'
import type { SchemaRelationAnalyses } from '../../schema-analysis.js'
import {
  go,
  goValueNames,
  printGoFile,
  type GoDeclaration,
  type GoExpression,
  type GoField,
  type GoStatement,
} from './ast.js'
import { renderGoEvaluators, type GoEvaluatorUse } from './evaluator.js'
import { renderGoSchemaCheckArtifacts, type GoCheckName } from './sql/catalog-checks.js'
import {
  goProjectAlias,
  goProjectPackage,
  goValueArtifacts,
  goNullsOutDir,
  goNullsImportPath,
} from './nulls.js'
import { setChecks, setColumns, type LiteralSet } from '../shared/literal-sets.js'
import {
  goCompositeFunctions,
  goDomainSet,
  goSchemaNames,
  goSchemaRelations,
  type GoSchemaNames,
} from './schema-names.js'
import { columnCollation, directColumn, domainCollation } from '../shared/column-collations.js'
import type { CatalogComposite, CatalogCompositeField } from '../shared/catalog-composites.js'
import {
  builtinTypeName,
  domainChain,
  fieldChecking,
  parsingReadsSettings,
  typeModifiers,
  typeOperators,
  type FieldChecking,
  type TypeRules,
} from '../shared/type-operators.js'
import { domainMessageName } from '../shared/check-inputs.js'
import { goMessageName, goSettingsParameter } from './setting-parameter.js'
import { normalizeGoImports } from './imports.js'
import { goRuntimeModule } from './runtime-source.js'
import { goCompositeDeclarations, type GoCompositeNames } from './composite-types.js'
import { goExternalDeclarations } from './external-types.js'
import { goEnumDeclarations, goEnumNames, type GoEnumNames } from './enum-types.js'
import {
  goDomainDeclarations,
  type GoDomainBottom,
  type GoColumnSetNames,
  type GoDomainNames,
} from './domain-types.js'
import {
  domainConstructor,
  domainModifier,
  domainNull,
  type DomainNull,
  domainPlanningMayFail,
  uncheckedDomainMessages,
  unlistedDomainChecks,
  type RenderedDomainChecks,
} from '../shared/domain-constructors.js'
import {
  declaredExternalTypes,
  externalType,
  parsesHere,
  type ExternalType,
} from '../shared/external-types.js'
import { splitQualifiedName } from '../../catalog/qualified-name.js'
import { enumType } from '../../sql-semantics/expressions.js'
import { formatSqlTypeBe } from '../shared/check-rust-evaluator.js'
import { goRangeDeclarations } from './range-types.js'
import { printedTypeName, uncheckedRangeMessage } from '../shared/range-support.js'
import {
  goJsonSchemasOutDir,
  referencedGoJsonSchemas,
  renderGoJsonSchemaArtifacts,
  runtimeGoJsonSchemas,
  goJsonSchemasImportPath,
} from './jsonschemas.js'
import {
  assertUniqueGoNames,
  assertUniqueGoPackageNames,
  GeneratedGoNameCollisionError,
  goName,
  goPackageName,
  goSchemaDirectory,
  assertUniqueGoSchemaDirectories,
  byQualifiedName,
  compareText,
} from './names.js'
import {
  createGoTypeContext,
  type GoTypeContext,
  goBoundText,
  goCollation,
  goColumnSet,
  goColumnSetType,
  goSchemaMember,
  type GoColumnSets,
  goComposites,
  goDomainIsMapped,
  goHoldsMapped,
  goProjectRanges,
  goRangeNames,
  goRangeSupport,
  goSchemaCompositeNames,
  goTypeIsMapped,
  nullableGoType,
  addGoNullImport,
  resolveGoColumnType,
  resolveGoDomainBase,
  goBeneathDomains,
  resolveGoPgType,
  resolveGoRangeBound,
  resolveGoValueType,
  goValueTypes,
  type GoValueType,
  type GoValueTypes,
  type ResolvedGoType,
} from './type-mapping.js'

const runtimeType = (name: string) => go.selector(go.ident('pgsid'), name)

const enumDeclarations = (
  enumeration: EnumInfo,
  names: ReadonlyMap<EnumInfo, GoEnumNames>,
  imports: GoTypeImport[],
): GoDeclaration[] => {
  imports.push({ path: goRuntimeModule, as: 'pgsid' })
  return goEnumDeclarations(
    enumeration,
    names.get(enumeration)!,
    formatSqlTypeBe(enumType(enumeration)),
    runtimeType,
  )
}

const externalDeclarations = (type: ExternalType, imports: GoTypeImport[]): GoDeclaration[] => {
  imports.push({ path: goRuntimeModule, as: 'pgsid' })
  return goExternalDeclarations(type, runtimeType)
}

// The functions the checks of a schema's package declare, each with whether it takes the settings; none for a
// schema whose package the code does not name.
type GoCheckFunctions = (schema: string) => ReadonlyMap<string, boolean> | undefined

const domainConstraints = (domain: DomainInfo): { evaluate: string; input: string } => {
  const name = goName(`${domain.schema}_${domain.name}`)
  return { evaluate: `Evaluate${name}DomainConstraints`, input: `${name}CheckInput` }
}

// What a domain answers for a NULL. One none of whose checks has a result here answers by its NOT NULL alone.
const domainNullAnswer = (
  domain: DomainInfo,
  catalog: CatalogSnapshot,
  functions: GoCheckFunctions,
): DomainNull => {
  const chain = domainChain(domain, catalog)
  if (
    functions(domain.schema)?.has(domainConstraints(domain).evaluate) ||
    !chain.some((layer) => layer.checks.length)
  )
    return domainNull(domain, catalog)
  return chain.some((layer) => layer.notNull) ? 'refuses' : 'accepts'
}

// Whether what a domain answers for a NULL turns on a setting: its generated checks read one, or its name in a
// message does.
const domainNullReadsSettings = (
  domain: DomainInfo,
  catalog: CatalogSnapshot,
  functions: GoCheckFunctions,
): boolean => {
  const answer = domainNullAnswer(domain, catalog, functions)
  return (
    (answer === 'evaluated' &&
      functions(domain.schema)?.get(domainConstraints(domain).evaluate) === true) ||
    (answer !== 'accepts' && domainMessageName(domain) !== domainMessageName(domain, true))
  )
}

// Whether the generated checks of a domain read a setting, or its name in a message turns on one.
const domainReadsSettings = (domain: DomainInfo, functions: GoCheckFunctions): boolean =>
  functions(domain.schema)?.get(domainConstraints(domain).evaluate) === true ||
  domainMessageName(domain) !== domainMessageName(domain, true)

// The body of a function of the settings and a `value`, which gives the error of a domain that has no Go type of its
// own refusing a NULL; nothing where it takes one.
const nullRefusal = (domain: DomainInfo, catalog: CatalogSnapshot): GoStatement[] | null => {
  if (!domainChain(domain, catalog).some((layer) => layer.notNull)) return null
  const message = (name: string) => `domain ${name} does not allow null values`
  return [
    go.if(go.selector(go.ident('value'), 'Valid'), [go.return(go.ident('nil'))]),
    go.return(
      go.call(runtimeType('NewSQLError'), [
        go.string('23502'),
        goMessageName(message(domainMessageName(domain)), message(domainMessageName(domain, true))),
      ]),
    ),
  ]
}

const refusalFunction = (type: GoExpression, body: GoStatement[]): GoExpression => ({
  kind: 'function-literal',
  parameters: [
    goSettingsParameter(),
    { names: ['value'], type: go.index(runtimeType('Null'), type) },
  ],
  results: [{ type: go.ident('error') }],
  body,
})

// A type modifier the server applies to the values of a type, or to the elements of an array type.
const appliedModifier = (type: string, typeMod: number | null | undefined): number | null =>
  typeMod !== null &&
  typeMod !== undefined &&
  typeMod >= 0 &&
  typeModifiers.has(builtinTypeName(type.replace(/\[\]$/u, '')))
    ? typeMod
    : null

// What a domain is in the package of its schema.
const domainDeclarations = (
  domain: DomainInfo,
  names: GoDomainNames,
  namesOf: (schema: string) => GoSchemaNames,
  checks: RenderedDomainChecks,
  config: Config,
  catalog: CatalogSnapshot,
  context: GoTypeContext,
  imports: GoTypeImport[],
  functions: GoCheckFunctions,
): { declarations: GoDeclaration[]; unchecked: readonly string[] } => {
  const chain = domainChain(domain, catalog)
  const base = resolveGoDomainBase(domain, catalog, config, context)
  const bottom = goBeneathDomains(base)
  imports.push(...base.imports, ...bottom.imports, { path: goRuntimeModule, as: 'pgsid' })
  const mapped = goDomainIsMapped(domain, config, catalog)
  const { evaluate, input } = domainConstraints(domain)
  const settings = functions(domain.schema)?.get(evaluate)
  const { untranslated } = checks
  const rules = goTypeRules(catalog, functions)
  const set = goDomainSet(domain, config, catalog)
  const memberValue = (set: LiteralSet, value: string) =>
    bottom.enumeration ? enumLabel(chain.at(-1)!, value) : goMemberValue(set, value)
  const decided = domainConstructor(
    domain,
    catalog,
    set ? setChecks(domain, catalog, checks) : checks,
    rules.textArrays,
  )
  const unmade = unmadeChecking(chain.at(-1)!.baseTypeName, catalog, rules, true)
  // The modifier of a type the application chose the Go type of is the server's alone to apply.
  const constructor = {
    constructed: mapped ? untranslated.length === 0 : decided.constructed,
    refuses: mapped ? checks.translated > 0 : decided.refuses || unmade.refuses,
    settings: mapped
      ? checks.translated > 0 && checks.settings.length > 0
      : decided.settings || unmade.settings,
  }
  const text = mapped ? null : goBoundText(domain.baseTypeName, config, catalog)
  // The variable the package of an enum has for a label.
  const enumLabel = ({ baseTypeName }: DomainInfo, label: string): GoExpression => {
    const { schema, name } = splitQualifiedName(baseTypeName)
    const enumeration = catalog.enums.find((item) => item.schema === schema && item.name === name)!
    const { labels } = namesOf(enumeration.schema).enums.get(enumeration)!
    return goSchemaMember(labels[enumeration.values.indexOf(label)]!, enumeration.schema, context)
      .type
  }
  return {
    declarations: goDomainDeclarations(
      {
        names,
        schema: domain.schema,
        name: domain.name,
        message: domainMessageName(domain),
        quoted: domainMessageName(domain, true),
        base: base.type,
        bottom: bottom.type,
        of: mapped ? { kind: 'other' } : domainBottom(chain.at(-1)!, bottom, config, catalog),
        text: text
          ? {
              type: text,
              collation: goCollation(
                domainCollation(domain, catalog) ?? (text === 'name' ? 'C' : 'default'),
              ),
            }
          : null,
        modifier: mapped ? null : (domainModifier(domain, catalog)?.typeMod ?? null),
        mapped,
        null: domainNullAnswer(domain, catalog, functions),
        planned: settings !== undefined && domainPlanningMayFail(domain, catalog),
        constraints: settings === undefined ? null : { evaluate, input, settings },
        constructor,
        set: set && {
          members: set.members.map(({ value }) => ({ value, expression: memberValue(set, value) })),
          refusals: set.refusals && {
            usual: set.refusals.usual.constraint,
            named: set.refusals.named.map(({ value, check }) => ({
              expression: memberValue(set, value),
              constraint: check.constraint,
            })),
          },
          integers: set.kind !== 'string',
          alone: set.alone,
          column: null,
        },
      },
      runtimeType,
    ),
    unchecked: uncheckedDomainMessages(domain, catalog, untranslated, set !== null, mapped),
  }
}

const goMemberValue = ({ kind }: LiteralSet, value: string): GoExpression =>
  kind === 'string' ? go.string(value) : go.number(BigInt(value))

/** The type of a list of values that is no domain's: a column's, or that of a query's result column alone. */
export const goListDeclarations = (
  names: GoColumnSetNames,
  set: LiteralSet,
  owner: string,
  type: GoExpression,
): GoDeclaration[] =>
  goDomainDeclarations(
    {
      names,
      schema: '',
      name: owner,
      message: owner,
      quoted: owner,
      base: type,
      bottom: type,
      of: { kind: 'plain' },
      text: null,
      modifier: null,
      mapped: false,
      null: 'accepts',
      planned: false,
      constraints: null,
      constructor: { constructed: true, refuses: true, settings: false },
      set: {
        members: set.members.map(({ value }) => ({ value, expression: goMemberValue(set, value) })),
        refusals: null,
        integers: set.kind !== 'string',
        alone: true,
        column: owner,
      },
    },
    runtimeType,
  )

/** The types of the columns with a list of values, told what each table's CHECKs admit, with all a package's names. */
export function goColumnSets(
  catalog: CatalogSnapshot,
  config: Config,
  casesOf: Parameters<typeof setColumns>[1],
): GoColumnSets & { names: (schema: string) => GoSchemaNames } {
  const columns = setColumns(catalog, casesOf)
  const known = new Map<string, GoSchemaNames>()
  const names = (schema: string): GoSchemaNames => {
    const found = known.get(schema) ?? goSchemaNames(schema, catalog, config, columns)
    known.set(schema, found)
    return found
  }
  return { columns, names, type: (column) => names(column.schema).columns.get(column)!.type }
}

// What the type beneath every domain is, by what its values are compared and written with.
const domainBottom = (
  { baseTypeName }: DomainInfo,
  { type, enumeration, arrayDimensions }: ResolvedGoType,
  config: Config,
  catalog: CatalogSnapshot,
): GoDomainBottom => {
  if (enumeration) return { kind: 'enum' }
  if (externalType(baseTypeName, catalog) && !goTypeIsMapped(baseTypeName, config))
    return { kind: 'external' }
  if (arrayDimensions) return { kind: 'array' }
  if (goComposites(catalog).some((item) => printedTypeName(item) === baseTypeName))
    return { kind: 'composite' }
  const { schema, name } = splitQualifiedName(baseTypeName)
  const range = goRangeSupport(schema, name, config, catalog)
  if (range) return { kind: 'range', checked: range.unchecked === null }
  const held = type.kind === 'index' ? type.left : type
  if (held.kind === 'selector') return { kind: 'runtime', name: held.name }
  return held.kind === 'parsed' && ['string', 'int16', 'int32', 'int64'].includes(held.value)
    ? { kind: 'plain' }
    : { kind: 'other' }
}

const goTypeRules = (catalog: CatalogSnapshot, functions: GoCheckFunctions): TypeRules => ({
  catalog,
  // An array of strings is of any of the text types.
  textArrays: 'any',
  domainReadsSettings: (domain) => domainReadsSettings(domain, functions),
})

// What a composite type or a relation's row type is in the package that declares it.
const goCompositeTypeDeclarations = (
  composite: CatalogComposite,
  names: GoCompositeNames,
  config: Config,
  catalog: CatalogSnapshot,
  // The catalog where a schema package declares its types, and nothing where the project's package does.
  declaring: CatalogSnapshot | undefined,
  context: GoTypeContext,
  imports: GoTypeImport[],
  functions: GoCheckFunctions,
): GoDeclaration[] => {
  const { schema, name, row } = composite
  assertUniqueGoNames(
    composite.fields.map((field) => ({ source: field.name, generated: goName(field.name) })),
    `${row ? 'column in the row type of' : 'attribute in composite'} ${schema}.${name}`,
  )
  imports.push({ path: goRuntimeModule, as: 'pgsid' })
  const rules = goTypeRules(catalog, functions)
  const fields = composite.fields.map((field) => {
    const { type, imports: named } = resolveGoPgType(
      field.type,
      config,
      declaring,
      field.typeOid,
      context,
    )
    imports.push(...named)
    return {
      name: field.name,
      type,
      ...goFieldDeclaration(field, type, config, catalog, declaring, {
        ...rules,
        // The constructor asks a domain of a NULL alone.
        domainReadsSettings: (domain) => domainNullReadsSettings(domain, catalog, functions),
      }),
    }
  })
  const printed = printedTypeName(composite)
  return goCompositeDeclarations(
    {
      names,
      schema,
      name,
      row,
      fields,
      refuses: fields.some(({ checking }) => checking.refuses),
      settings: fields.some(({ checking }) => checking.settings),
      parsedUnderSettings: parsingReadsSettings(printed, rules),
      parses: parsesHere(printed, catalog),
      operators: goHoldsMapped(printed, config, catalog) ? 'none' : typeOperators(printed, rules),
    },
    runtimeType,
  )
}

// What the runtime package is told of a composite's field, with what the constructor does with a value of it.
const goFieldDeclaration = (
  field: CatalogCompositeField,
  type: GoExpression,
  config: Config,
  catalog: CatalogSnapshot,
  declaring: CatalogSnapshot | undefined,
  rules: TypeRules,
): { declaration: GoExpression; checking: FieldChecking } => {
  const domain =
    catalog.domains.find((item) => item.oid === field.typeOid) ??
    catalog.domains.find((item) => printedTypeName(item) === field.type)
  const chain = domain ? domainChain(domain, catalog) : []
  const mapped =
    goTypeIsMapped(field.type, config) ||
    (domain !== undefined && goDomainIsMapped(domain, config, catalog))
  // A domain with a Go type of its own refuses a NULL by that type, as an array's elements do, and its values
  // are not checked again.
  const typed =
    domain !== undefined && declaring !== undefined && !goTypeIsMapped(field.type, config)
  let declaration = go.call(go.index(runtimeType('FieldOf'), type), [go.string(field.name)])
  const told = (method: string, ...given: GoExpression[]): void => {
    declaration = go.call(go.selector(declaration, method), given)
  }
  const text = mapped ? null : goBoundText(field.type, config, catalog)
  if (text)
    told(
      'Text',
      go.string(text),
      goCollation(field.collation ?? (text === 'name' ? 'C' : 'default')),
    )
  const base = chain.at(-1)
  const modifier = base
    ? appliedModifier(base.baseTypeName, base.baseTypeMod)
    : appliedModifier(field.type, field.typeMod)
  if (modifier !== null && !mapped && !typed) told('Modified', go.number(modifier))
  const refusal = domain && !typed ? nullRefusal(domain, catalog) : null
  if (refusal) told('Constrained', refusalFunction(type, refusal))
  if (mapped) told('Mapped')
  const checking = mapped
    ? { refuses: refusal !== null, settings: typed && rules.domainReadsSettings(domain) }
    : fieldChecking(field.type, field.typeMod, rules, typed ? 'own' : 'base')
  const unmade = unmadeChecking(field.type, catalog, rules, typed)
  return {
    declaration,
    checking: {
      refuses: checking.refuses || unmade.refuses,
      settings: checking.settings || unmade.settings,
    },
  }
}

// What a constructor does with a value of a Go type that its own constructor did not make: the zero value of an
// enum is no label, that of a domain is none of its values, and that of a composite has a NULL for each field, which
// a domain may refuse.
const unmadeChecking = (
  type: string,
  catalog: CatalogSnapshot,
  rules: TypeRules,
  // Whether a domain has a Go type of its own.
  typed: boolean,
): FieldChecking => {
  const named = (item: { schema: string; name: string }) => printedTypeName(item) === type
  if (catalog.enums.some(named) || externalType(type, catalog))
    return { refuses: true, settings: false }
  const domain = catalog.domains.find(named)
  if (domain)
    return typed
      ? { refuses: true, settings: false }
      : unmadeChecking(domain.baseTypeName, catalog, rules, typed)
  const parts = (goComposites(catalog).find(named)?.fields ?? []).map((field): FieldChecking => {
    const constrained = catalog.domains.find((item) => printedTypeName(item) === field.type)
    if (!constrained) return { refuses: false, settings: false }
    const refuses = domainChain(constrained, catalog).some(
      (layer) => layer.notNull || layer.checks.length > 0,
    )
    return { refuses, settings: refuses && rules.domainReadsSettings(constrained) }
  })
  return {
    refuses: parts.some(({ refuses }) => refuses),
    settings: parts.some(({ settings }) => settings),
  }
}

// What a range type and its multirange type are in the package that declares them.
const goRangeTypeDeclarations = (
  range: RangeTypeInfo,
  config: Config,
  catalog: CatalogSnapshot,
  // The catalog where a schema package declares its types, and nothing where the project's package does.
  declaring: CatalogSnapshot | undefined,
  context: GoTypeContext,
  imports: GoTypeImport[],
  functions: GoCheckFunctions,
): GoDeclaration[] => {
  const of = goRangeSupport(range.schema, range.name, config, catalog)!
  const bound = resolveGoRangeBound(of.subtype, config, catalog, declaring, context)
  imports.push(...bound.imports, { path: goRuntimeModule, as: 'pgsid' })
  const names = declaring
    ? goRangeNames(range, config, declaring)
    : { range: range.name, multirange: range.multirangeName }
  const text = of.collation === null ? null : goBoundText(of.subtype, config, catalog)
  return goRangeDeclarations(
    {
      name: goName(names.range),
      multirange: goName(names.multirange),
      sqlName: printedTypeName(of.range),
      sqlMultirange: printedTypeName(of.multirange),
      bound: bound.type,
      unchecked: of.unchecked,
      text: text === null ? null : { type: text, collation: goCollation(of.collation!) },
      parsedUnderSettings: parsingReadsSettings(
        printedTypeName(range),
        goTypeRules(catalog, functions),
      ),
      parses: parsesHere(of.subtype, catalog),
    },
    runtimeType,
  )
}

// What a render without a schema output leaves for the project package it writes into: the
// catalog's enums, composites, row types and range types its files name, and the names its files there declare.
export interface GoValueTypesUse {
  kind: 'value-types'
  directory: string
  importPath: string
  types: readonly { schema: string; name: string }[]
  declared: readonly string[]
}

// The use of a project package by files written into it, `files` being every file the render
// writes.
export const goValueTypesUse = (
  directory: string,
  importPath: string,
  types: GoValueTypes,
  files: readonly { path: string; content: string }[],
): GoValueTypesUse => ({
  kind: 'value-types',
  directory,
  importPath,
  types: [...types.named].map(({ schema, name }) => ({ schema, name })),
  declared: goDeclaredNames(
    files.filter((file) => dirname(file.path) === directory).map((file) => file.content),
  ).flat(),
})

interface GoValueTypesFailure {
  directory: string
  code: 'generated-name-collision' | 'invalid-type-mapping'
  message: string
}

export type GoValueTypesResult =
  | { kind: 'rendered'; files: readonly { path: string; content: string }[] }
  | { kind: 'failed'; failures: readonly [GoValueTypesFailure, ...GoValueTypesFailure[]] }

/**
 * Without a schema output, each project package's file of the catalog's enums, composites, row types
 * and range types its output names, each declared as a schema package declares it, with the types those name. A
 * type's or label's name that another declaration of the
 * package generates too is a collision.
 */
export function renderGoValueTypes(
  uses: readonly GoValueTypesUse[],
  catalog: CatalogSnapshot,
  config: Config,
): GoValueTypesResult {
  const directories = new Map(uses.map((use) => [use.directory, use.importPath]))
  const files: { path: string; content: string }[] = []
  const failures: GoValueTypesFailure[] = []
  for (const [directory, importPath] of directories) {
    try {
      files.push(...renderGoValueTypesFile(uses, catalog, config, directory, importPath))
    } catch (error) {
      if (error instanceof GeneratedGoNameCollisionError)
        failures.push({ directory, code: 'generated-name-collision', message: error.message })
      else if (error instanceof InvalidTypeMappingError)
        failures.push({ directory, code: 'invalid-type-mapping', message: error.message })
      else throw error
    }
  }
  const [first, ...rest] = failures
  return first ? { kind: 'failed', failures: [first, ...rest] } : { kind: 'rendered', files }
}

const renderGoValueTypesFile = (
  uses: readonly GoValueTypesUse[],
  catalog: CatalogSnapshot,
  config: Config,
  directory: string,
  importPath: string,
): { path: string; content: string }[] => {
  const group = uses.filter((use) => use.directory === directory)
  const types = goValueTypes(catalog)
  const { named } = types
  const enums = goEnumNames(types.enums, [
    ...types.externals.map(({ name }) => goName(name)),
    ...[...types.composites.values()].map(({ type }) => type),
    ...goCompositeFunctions(types.composites.values()),
    ...types.ranges.flatMap((range) => [goName(range.name), goName(range.multirangeName)]),
  ])
  for (const { schema, name } of group.flatMap((use) => use.types)) {
    const found = [
      ...types.enums,
      ...types.externals,
      ...types.composites.keys(),
      ...types.ranges,
    ].find((item) => item.schema === schema && item.name === name)
    if (!found) throw new Error(`Go output names ${schema}.${name}, which the catalog lacks`)
    named.add(found)
  }
  if (!named.size) return []
  const context: GoTypeContext = {
    importPath,
    nullsImportPath: posix.dirname(importPath),
    localNames: true,
    baseDomains: catalog.domains,
    valueTypes: types,
  }
  const imports: GoTypeImport[] = []
  // A composite names the types of its attributes, and a range type that of its bounds, which are
  // declared with it.
  const declarations = new Map<GoValueType, GoDeclaration[]>()
  let pending = [...named]
  while (pending.length) {
    for (const item of pending)
      declarations.set(
        item,
        'values' in item
          ? enumDeclarations(item, enums, imports)
          : 'delimiter' in item
            ? externalDeclarations(item, imports)
            : 'multirange' in item
              ? goRangeTypeDeclarations(
                  item,
                  config,
                  catalog,
                  undefined,
                  context,
                  imports,
                  () => undefined,
                )
              : goCompositeTypeDeclarations(
                  item,
                  types.composites.get(item)!,
                  config,
                  catalog,
                  undefined,
                  context,
                  imports,
                  () => undefined,
                ),
      )
    pending = [...named].filter((item) => !declarations.has(item))
  }
  const ordered = [
    ...catalog.enums.filter((item) => declarations.has(item)).sort(byQualifiedName),
    ...types.externals.filter((item) => declarations.has(item)).sort(byQualifiedName),
    ...[...types.composites.keys()].filter((item) => declarations.has(item)).sort(byQualifiedName),
    ...types.ranges.filter((item) => declarations.has(item)).sort(byQualifiedName),
  ]
  const declared = ordered.flatMap((item) => declarations.get(item)!)
  assertUniqueGoNames(
    [
      ...ordered.flatMap((item) =>
        packageLevel(declarations.get(item)!).map((declaration) => ({
          source: `${'values' in item ? 'enum' : 'delimiter' in item ? 'type' : 'multirange' in item ? 'range type' : item.row ? 'row type' : 'composite'} ${item.schema}.${item.name}`,
          generated: declaration.name,
        })),
      ),
      ...[...new Set(group.flatMap((use) => use.declared))].map((name) => ({
        source: "the project's pgsid package",
        generated: name,
      })),
    ],
    "declaration in the project's Go package",
  )
  return [
    {
      path: join(directory, 'catalog.go'),
      content: printGoFile({
        package: goProjectPackage,
        imports: normalizeGoImports(imports.filter((item) => item.path !== importPath)),
        declarations: declared.map(unqualified),
      }),
    },
  ]
}

// The declarations whose names the package has, which a method's is not.
const packageLevel = (declarations: readonly GoDeclaration[]): GoDeclaration[] =>
  declarations.filter((item) => item.kind !== 'function' || !item.receiver)

// A declaration of the project's package, which names the package's own types without a qualifier.
const unqualified = <T extends GoDeclaration | GoExpression>(node: T): T => {
  const visit = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(visit)
    if (!value || typeof value !== 'object') return value
    const selector = value as Partial<Extract<GoExpression, { kind: 'selector' }>>
    if (
      selector.kind === 'selector' &&
      selector.left?.kind === 'ident' &&
      selector.left.name === goProjectAlias
    )
      return go.ident(selector.name!)
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, visit(item)]))
  }
  return visit(node) as T
}

export interface GoSchemaArtifacts {
  artifacts: readonly { path: string; content: string }[]
  // The packages' checks, where the caller translates them.
  evaluatorUses?: readonly GoEvaluatorUse[]
  diagnostics: readonly {
    code:
      | 'generated-name-collision'
      | 'invalid-type-mapping'
      | 'check-before-trigger'
      | typeof unreadCasesCode
      | 'unchecked-range-type'
      | 'unchecked-domain'
    severity: 'error' | 'warning' | 'info'
    message: string
  }[]
}

export function renderGoSchemaArtifacts(
  catalog: CatalogSnapshot,
  config: Config,
  schemas: Readonly<Record<string, JsonSchemaDocument>>,
  outDir: string,
  importPath: string,
  relations: SchemaRelationAnalyses = {},
  // Leaves each package's checks untranslated for a caller that translates them with the checks
  // of its other renders; otherwise the translated checks are among the artifacts.
  deferChecks = false,
): GoSchemaArtifacts {
  const target = config.sql.codegen?.go
  if (!target?.schema) return { artifacts: [], diagnostics: [] }
  try {
    const jsonArtifacts = renderGoJsonSchemaArtifacts(
      referencedGoJsonSchemas(config),
      schemas,
      goJsonSchemasOutDir(outDir),
      {
        nullsImportPath: goNullsImportPath(importPath),
        validationNames: runtimeGoJsonSchemas(config),
        validationImportPath: `${goJsonSchemasImportPath(importPath)}/pgsid`,
      },
    )
    const artifacts: { path: string; content: string }[] = []
    const evaluatorUses: GoEvaluatorUse[] = []
    // The pgsid value package's types the schema's files name.
    const values = new Set<string>()
    const dependencies = new Map<string, string[]>()
    const unchecked: string[] = []
    const ranges = goProjectRanges(catalog)
      .map((range) => ({ ...goRangeNames(range, config, catalog), type: range }))
      .sort((left, right) => byQualifiedName(left.type, right.type))
    const externals = declaredExternalTypes(catalog)
    const scopes: string[] = [
      ...new Set(
        [
          ...catalog.enums,
          ...externals,
          ...catalog.domains,
          ...catalog.compositeTypes,
          ...ranges,
          ...goSchemaRelations(catalog),
        ].map((item) => item.schema),
      ),
    ].sort(compareText)
    assertUniqueGoSchemaDirectories(scopes, target.schema.names, {
      pgsid: 'values',
      ...(jsonArtifacts.length ? { jsonschemas: 'JSON Schema types' } : {}),
    })
    const composites = goSchemaCompositeNames(catalog, config)
    const columnSets = goColumnSets(
      catalog,
      config,
      (table) => relations[`${table.schema}.${table.name}`]?.outputCases,
    )
    const namesOf = columnSets.names
    const packages = new Map(
      scopes.map((scope) => {
        const context = createGoTypeContext(importPath, config, catalog, scope, columnSets)
        const directory = goSchemaDirectory(scope, target.schema!.names)
        const currentPath = `${importPath.replace(/\/$/u, '')}/${directory}`
        const checks = renderGoSchemaCheckArtifacts(
          catalog.tables.filter((table) => table.schema === scope && table.relkind !== 'S'),
          goPackageName(directory),
          catalog.domains,
          catalog.domains.filter((domain) => domain.schema === scope),
          catalog,
          config,
          context,
          // The package's own translated checks sit in an internal directory beneath it.
          `${currentPath}/internal`,
          [],
        )
        return [scope, { context, directory, currentPath, checks }]
      }),
    )
    for (const [scope, { context, directory, currentPath, checks }] of packages) {
      const functions: GoCheckFunctions = (schema) => packages.get(schema)?.checks.functions
      const declarations: GoDeclaration[] = []
      const imports: GoTypeImport[] = []
      const { enums, domains: domainNames, columns: columnNames } = namesOf(scope)
      const own = catalog.enums.filter((item) => item.schema === scope)
      const domains = catalog.domains.filter((item) => item.schema === scope)

      // Each declaration's name, with the object it is generated from.
      const declared: GoCheckName[] = []
      const declare = (source: string, items: readonly GoDeclaration[]) => {
        declarations.push(...items)
        declared.push(...packageLevel(items).map((item) => ({ source, generated: item.name })))
      }
      for (const enumeration of [...own].sort(byQualifiedName))
        declare(
          `enum ${enumeration.schema}.${enumeration.name}`,
          enumDeclarations(enumeration, enums, imports),
        )
      for (const external of externals
        .filter((item) => item.schema === scope)
        .sort(byQualifiedName))
        declare(`type ${external.schema}.${external.name}`, externalDeclarations(external, imports))
      for (const domain of [...domains].sort(byQualifiedName)) {
        const made = domainDeclarations(
          domain,
          domainNames.get(domain)!,
          namesOf,
          checks.domains.get(domain) ?? {
            translated: 0,
            untranslated: unlistedDomainChecks(domainChain(domain, catalog)),
            settings: [],
          },
          config,
          catalog,
          context,
          imports,
          functions,
        )
        declare(`domain ${domain.schema}.${domain.name}`, made.declarations)
        unchecked.push(...made.unchecked)
      }
      for (const composite of [...composites.keys()]
        .filter((item) => item.schema === scope)
        .sort(
          (left, right) => Number(left.row) - Number(right.row) || byQualifiedName(left, right),
        ))
        declare(
          `${composite.row ? 'row type' : 'composite'} ${composite.schema}.${composite.name}`,
          goCompositeTypeDeclarations(
            composite,
            composites.get(composite)!,
            config,
            catalog,
            catalog,
            context,
            imports,
            functions,
          ),
        )
      for (const { type } of ranges.filter((item) => item.schema === scope))
        declare(
          `range type ${type.schema}.${type.name}`,
          goRangeTypeDeclarations(type, config, catalog, catalog, context, imports, functions),
        )
      for (const table of [...catalog.tables]
        .filter((item) => item.relkind !== 'S' && item.schema === scope)
        .sort(byQualifiedName)) {
        for (const [column, names] of columnNames) {
          if (column.table !== table.name) continue
          const type = table.columns.find((item) => item.name === column.column)!
          const resolved = resolveGoColumnType(
            table.schema,
            table.name,
            type,
            catalog,
            config,
            context,
          )
          if (!resolved.domain?.column) continue
          imports.push({ path: goRuntimeModule, as: 'pgsid' })
          declare(
            `column ${table.schema}.${table.name}.${column.column}`,
            goListDeclarations(
              names,
              column.set,
              `${table.schema}.${table.name}.${column.column}`,
              resolved.domain.base.type,
            ),
          )
        }
        const fields = tableFields(table, catalog, config, imports, context)
        declare(`table ${table.schema}.${table.name}`, [
          go.type(goName(table.name), go.struct(fields)),
          ...collationDeclarations(table, catalog, imports),
        ])
      }
      for (const view of [...catalog.views, ...catalog.materializedViews]
        .filter((item) => item.schema === scope)
        .sort(byQualifiedName)) {
        const fields = viewFields(view, catalog, config, schemas, relations, imports, context)
        declare(`view ${view.schema}.${view.name}`, [
          go.type(goName(view.name), go.struct(fields)),
          ...collationDeclarations(view, catalog, imports),
        ])
      }

      assertUniqueGoNames(
        packageLevel(declarations).map((declaration) => ({
          source: declaration.name,
          generated: declaration.name,
        })),
        `declaration in Go schema package ${scope ?? 'JSON Schemas'}`,
      )
      const normalizedImports = normalizeGoImports(imports)
      dependencies.set(
        currentPath,
        normalizedImports.map((item) => item.path),
      )
      for (const name of goValueNames(declarations)) values.add(name)
      if (declarations.length)
        artifacts.push({
          path: join(outDir, directory, 'schema.go'),
          content: printGoFile({
            package: goPackageName(directory),
            imports: normalizedImports,
            declarations,
          }),
        })
      for (const name of checks.values) values.add(name)
      assertUniqueGoPackageNames([...declared, ...checks.names], directory)
      if (checks.checks)
        artifacts.push({ path: join(outDir, directory, 'checks.go'), content: checks.checks })
      if (checks.parts)
        evaluatorUses.push({
          kind: 'evaluator',
          checks: {
            path: join(outDir, directory, 'internal', 'evaluator', 'checks.go'),
            parts: checks.parts,
            parses: checkRustParses(catalog),
          },
          sources: [checks.checks],
        })
    }
    assertAcyclicPackages(dependencies)
    const diagnostics: GoSchemaArtifacts['diagnostics'][number][] = []
    for (const table of catalog.tables.filter((item) => item.relkind !== 'S')) {
      const message = checkTriggerWarning(table)
      if (message) diagnostics.push({ code: 'check-before-trigger', severity: 'warning', message })
    }
    for (const message of unreadCasesMessages(relations))
      diagnostics.push({ code: unreadCasesCode, severity: 'warning', message })
    for (const { schema, name } of goProjectRanges(catalog)) {
      const { range, unchecked } = goRangeSupport(schema, name, config, catalog)!
      if (unchecked !== null)
        diagnostics.push({
          code: 'unchecked-range-type',
          severity: 'info',
          message: uncheckedRangeMessage({ type: printedTypeName(range), reason: unchecked }),
        })
    }
    for (const message of unchecked)
      diagnostics.push({ code: 'unchecked-domain', severity: 'info', message })
    return {
      artifacts: [
        ...artifacts,
        ...jsonArtifacts,
        ...goValueArtifacts(
          goNullsOutDir(outDir),
          new Set([
            ...values,
            ...jsonArtifacts.flatMap((artifact) => [...(artifact.values ?? [])]),
          ]),
        ),
        ...(deferChecks ? [] : renderGoEvaluators(evaluatorUses)),
      ],
      ...(deferChecks ? { evaluatorUses } : {}),
      diagnostics,
    }
  } catch (error) {
    if (!(
      error instanceof GeneratedGoNameCollisionError || error instanceof InvalidTypeMappingError
    ))
      throw error
    return {
      artifacts: [],
      diagnostics: [
        {
          code:
            error instanceof GeneratedGoNameCollisionError
              ? 'generated-name-collision'
              : 'invalid-type-mapping',
          severity: 'error',
          message: error.message,
        },
      ],
    }
  }
}

const tableFields = (
  table: TableInfo,
  catalog: CatalogSnapshot,
  config: Config,
  imports: GoTypeImport[],
  context: GoTypeContext,
): GoField[] => {
  assertUniqueFields(table.columns, `${table.schema}.${table.name}`)
  return table.columns.map((column) => {
    const resolved = resolveGoColumnType(table.schema, table.name, column, catalog, config, context)
    imports.push(...resolved.imports)
    addGoNullImport(imports, context, nullableGoType(resolved.type, column.notNullTree))
    // A read of the table reads every row of its inheritance tree.
    return field(column, resolved, column.notNullTree)
  })
}

const viewFields = (
  view: ViewInfo,
  catalog: CatalogSnapshot,
  config: Config,
  schemas: Readonly<Record<string, JsonSchemaDocument>>,
  relations: SchemaRelationAnalyses,
  imports: GoTypeImport[],
  context: GoTypeContext,
): GoField[] => {
  assertUniqueFields(view.columns, `${view.schema}.${view.name}`)
  const analysis = relations[`${view.schema}.${view.name}`]
  return view.columns.map((column, index) => {
    const mapped =
      config.sql.codegen?.go?.mappings.column[`${view.schema}.${view.name}.${column.name}`]
    const inferred =
      mapped === undefined && analysis?.columns[index]?.value
        ? resolveGoValueType(
            interpretValueLineage(analysis.columns[index]!.value!),
            config,
            schemas,
            catalog,
            context,
          )
        : null
    const value = analysis?.columns[index]?.value
    const passed = value && directColumn(interpretValueLineage(value))
    const resolved = goColumnSetType(
      passed ? goColumnSet(passed, context) : undefined,
      inferred ?? resolveGoColumnType(view.schema, view.name, column, catalog, config, context),
      context,
    )
    imports.push(...resolved.imports)
    addGoNullImport(
      imports,
      context,
      nullableGoType(resolved.type, analysis?.columns[index]?.notNull ?? column.notNull),
    )
    return field(column, resolved, analysis?.columns[index]?.notNull ?? column.notNull)
  })
}

// A function of each text column's collation. The underscore, which no other generated name has,
// tells it from a relation named as the two names run together.
const collationDeclarations = (
  relation: TableInfo | ViewInfo,
  catalog: CatalogSnapshot,
  imports: GoTypeImport[],
): GoDeclaration[] =>
  relation.columns.flatMap((column) => {
    const collation = columnCollation(column, catalog)
    if (!collation) return []
    imports.push({ path: goRuntimeModule, as: 'pgsid' })
    const name = `${goName(relation.name)}_${goName(column.name)}Collation`
    return [
      go.function(
        name,
        [],
        [{ type: go.selector(go.ident('pgsid'), 'Collation') }],
        [go.return(goCollation(collation))],
        undefined,
        undefined,
        `${name} is the collation of ${relation.schema}.${relation.name}.${column.name}.`,
      ),
    ]
  })

const field = (column: ColumnInfo, resolved: ResolvedGoType, notNull: boolean): GoField => ({
  names: [goName(column.name)],
  type: nullableGoType(resolved.type, notNull),
  tag: `db:${JSON.stringify(column.name)}`,
})

const assertUniqueFields = (columns: readonly ColumnInfo[], relation: string): void =>
  assertUniqueGoNames(
    columns.map((column) => ({ source: column.name, generated: goName(column.name) })),
    `column in ${relation}`,
  )

const assertAcyclicPackages = (dependencies: ReadonlyMap<string, readonly string[]>): void => {
  const done = new Set<string>()
  const visit = (path: string, stack: readonly string[]): void => {
    if (stack.includes(path))
      throw new InvalidTypeMappingError(
        `Generated Go schema packages have an import cycle: ${[...stack, path].join(' -> ')}`,
      )
    if (done.has(path) || !dependencies.has(path)) return
    for (const dependency of dependencies.get(path)!) visit(dependency, [...stack, path])
    done.add(path)
  }
  for (const path of dependencies.keys()) visit(path, [])
}
