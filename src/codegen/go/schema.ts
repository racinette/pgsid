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
import { columnCollation, domainCollation } from '../shared/column-collations.js'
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
import { goMessageName, goSettings, goSettingsParameter } from './setting-parameter.js'
import { normalizeGoImports } from './imports.js'
import { goRuntimeModule } from './runtime-source.js'
import {
  goCompositeDeclarations,
  goCompositeOperations,
  type GoCompositeNames,
} from './composite-types.js'
import { goEnumDeclarations, goEnumNames, type GoEnumNames } from './enum-types.js'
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
  goComposites,
  goDomainIsMapped,
  goHoldsMapped,
  goProjectRanges,
  goRangeNames,
  goRangeSupport,
  goSchemaCompositeNames,
  goSchemaMember,
  goTextType,
  goTypeIsMapped,
  nullableGoType,
  nullableGoValue,
  storedGoColumnNotNull,
  addGoNullImport,
  resolveGoColumnType,
  resolveGoDomainBase,
  ownsGoValue,
  resolveGoPgType,
  resolveGoRangeBound,
  resolveGoValueType,
  goValueTypes,
  type GoValueType,
  type GoValueTypes,
  type ResolvedGoType,
} from './type-mapping.js'

const runtimeType = (name: string) => go.selector(go.ident('pgsid'), name)

// What an array does with elements of a type the generated code declares. The underscore, which no
// other generated name has, tells the method from a field.
const elementMethod = (
  typeName: string,
  element: GoExpression,
  imports: GoTypeImport[],
): GoDeclaration => {
  imports.push({ path: goRuntimeModule, as: 'pgsid' })
  return go.function(
    'Array_element',
    [],
    [{ type: runtimeType('ElementType') }],
    [go.return(element)],
    [{ type: go.ident(typeName) }],
  )
}

// A type's name as the text of its refusals has it.
const quotedName = (name: string): string =>
  /^[a-z_][a-z0-9_$]*$/u.test(name) ? name : `"${name.replaceAll('"', '""')}"`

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

// What the composite types of a package declare beside their types.
const compositeFunctions = (composites: Iterable<GoCompositeNames>): string[] =>
  [...composites].flatMap(({ of }) => goCompositeOperations.map(of))

// The functions the checks of a schema's package declare, each with whether it takes the settings; none for a
// schema whose package the code does not name.
type GoCheckFunctions = (schema: string) => ReadonlyMap<string, boolean> | undefined

const domainConstraints = (domain: DomainInfo): { evaluate: string; input: string } => {
  const name = goName(`${domain.schema}_${domain.name}`)
  return { evaluate: `Evaluate${name}DomainConstraints`, input: `${name}CheckInput` }
}

// Whether the generated checks of a domain read a setting, or its name in a message turns on one.
const domainReadsSettings = (domain: DomainInfo, functions: GoCheckFunctions): boolean =>
  functions(domain.schema)?.get(domainConstraints(domain).evaluate) === true ||
  domainMessageName(domain) !== domainMessageName(domain, true)

// The body of a function of the settings and a \`value\`, which gives the error of the first of a domain's
// constraints that refuses it; nothing where there is no constraint that is decided here.
const domainRefusal = (
  domain: DomainInfo,
  catalog: CatalogSnapshot,
  functions: GoCheckFunctions,
  context: GoTypeContext,
  imports: GoTypeImport[],
): GoStatement[] | null => {
  const value = go.ident('value')
  const message = (of: (name: string) => string) =>
    goMessageName(of(domainMessageName(domain)), of(domainMessageName(domain, true)))
  const { evaluate, input } = domainConstraints(domain)
  const settings = functions(domain.schema)?.get(evaluate)
  if (settings !== undefined) {
    const member = (name: string): GoExpression => {
      const found = goSchemaMember(name, domain.schema, context)
      imports.push(...found.imports)
      return found.type
    }
    return [
      go.assign(
        [go.ident('evaluations'), go.ident('err')],
        [
          go.call(member(evaluate), [
            ...(settings ? [goSettings()] : []),
            go.composite(member(input), [
              go.keyValue('Value', go.call(runtimeType('CheckValueOfNull'), [value])),
            ]),
          ]),
        ],
      ),
      go.return(
        go.call(runtimeType('DomainRefusal'), [
          message((name) => name),
          go.ident('evaluations'),
          go.ident('err'),
        ]),
      ),
    ]
  }
  if (!domainChain(domain, catalog).some((layer) => layer.notNull)) return null
  return [
    go.if(go.selector(value, 'Valid'), [go.return(go.ident('nil'))]),
    go.return(
      go.call(runtimeType('NewSQLError'), [
        go.string('23502'),
        message((name) => `domain ${name} does not allow null values`),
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

// A domain that is a type of its own as an array's element, which is its base type's under its
// constraints; none where a configured type is beneath it, which the method could not be given.
const domainElement = (
  domain: DomainInfo,
  base: GoExpression,
  catalog: CatalogSnapshot,
  config: Config,
  context: GoTypeContext,
  imports: GoTypeImport[],
  functions: GoCheckFunctions,
): GoDeclaration[] => {
  const chain = domainChain(domain, catalog)
  if (
    chain.some((layer) => goTypeIsMapped(layer.baseTypeName, config)) ||
    (base.kind === 'parsed' && base.value === 'any')
  )
    return []
  const typeName = goName(domain.name)
  const own = go.ident(typeName)
  const text = goTextType(chain.at(-1)!.baseTypeName, config)
  const collation = text && domainCollation(domain, catalog)
  // A domain over another has the other's modifier with its reading.
  const modifier =
    text && chain.length === 1 ? appliedModifier(domain.baseTypeName, domain.baseTypeMod) : null
  const refusal = domainRefusal(domain, catalog, functions, context, imports)
  const convert = (parameter: string, from: GoExpression, to: GoExpression): GoExpression => ({
    kind: 'function-literal',
    parameters: [{ names: [parameter], type: from }],
    results: [{ type: to }],
    body: [go.return(go.call(to, [go.ident(parameter)]))],
  })
  return [
    elementMethod(
      typeName,
      go.call(runtimeType('DomainElement'), [
        convert('value', own, base),
        convert('base', base, own),
        go.composite(go.index(runtimeType('DomainParts'), own), [
          go.keyValue('Name', go.string(quotedName(domain.name))),
          ...(text ? [go.keyValue('Text', go.string(text))] : []),
          ...(modifier === null
            ? []
            : [go.keyValue('Modifier', nullableGoValue(go.number(modifier), go.ident('int32')))]),
          ...(refusal ? [go.keyValue('Refuse', refusalFunction(own, refusal))] : []),
          ...(collation ? [go.keyValue('Collation', goCollation(collation))] : []),
        ]),
      ]),
      imports,
    ),
  ]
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
      ...goFieldDeclaration(
        field,
        type,
        config,
        catalog,
        declaring,
        context,
        imports,
        functions,
        rules,
      ),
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
  context: GoTypeContext,
  imports: GoTypeImport[],
  functions: GoCheckFunctions,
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
    domain !== undefined &&
    declaring !== undefined &&
    config.sql.codegen?.go?.domains === true &&
    !mapped &&
    !ownsGoValue(domain, catalog, config, context)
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
  if (modifier !== null && !mapped) told('Modified', go.number(modifier))
  const refusal =
    domain && !typed
      ? domainRefusal(
          domain,
          catalog,
          // A value of a mapped type is not one the checks here read.
          mapped ? () => undefined : functions,
          context,
          imports,
        )
      : null
  if (refusal) told('Constrained', refusalFunction(type, refusal))
  if (mapped) told('Mapped')
  const checking = mapped
    ? { refuses: refusal !== null, settings: false }
    : fieldChecking(field.type, field.typeMod, rules, typed ? 'own' : 'base')
  const unmade = unmadeChecking(field.type, catalog, rules)
  return {
    declaration,
    checking: {
      refuses: checking.refuses || unmade.refuses,
      settings: checking.settings || unmade.settings,
    },
  }
}

// What a constructor does with a value of a Go type that its own constructor did not make: the zero value of an
// enum is no label, and that of a composite has a NULL for each field, which a domain may refuse.
const unmadeChecking = (
  type: string,
  catalog: CatalogSnapshot,
  rules: TypeRules,
): FieldChecking => {
  const named = (item: { schema: string; name: string }) => printedTypeName(item) === type
  if (catalog.enums.some(named)) return { refuses: true, settings: false }
  const domain = catalog.domains.find(named)
  if (domain) return unmadeChecking(domain.baseTypeName, catalog, rules)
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
    ...[...types.composites.values()].map(({ type }) => type),
    ...compositeFunctions(types.composites.values()),
    ...types.ranges.flatMap((range) => [goName(range.name), goName(range.multirangeName)]),
  ])
  for (const { schema, name } of group.flatMap((use) => use.types)) {
    const found = [...types.enums, ...types.composites.keys(), ...types.ranges].find(
      (item) => item.schema === schema && item.name === name,
    )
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
    ...[...types.composites.keys()].filter((item) => declarations.has(item)).sort(byQualifiedName),
    ...types.ranges.filter((item) => declarations.has(item)).sort(byQualifiedName),
  ]
  const declared = ordered.flatMap((item) => declarations.get(item)!)
  assertUniqueGoNames(
    [
      ...ordered.flatMap((item) =>
        packageLevel(declarations.get(item)!).map((declaration) => ({
          source: `${'values' in item ? 'enum' : 'multirange' in item ? 'range type' : item.row ? 'row type' : 'composite'} ${item.schema}.${item.name}`,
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
      | 'unchecked-range-type'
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
    const ranges = goProjectRanges(catalog)
      .map((range) => ({ ...goRangeNames(range, config, catalog), type: range }))
      .sort((left, right) => byQualifiedName(left.type, right.type))
    const scopes: string[] = [
      ...new Set(
        [
          ...catalog.enums,
          ...catalog.domains,
          ...catalog.compositeTypes,
          ...ranges,
          ...schemaRelations(catalog),
        ].map((item) => item.schema),
      ),
    ].sort(compareText)
    assertUniqueGoSchemaDirectories(scopes, target.schema.names, {
      pgsid: 'values',
      ...(jsonArtifacts.length ? { jsonschemas: 'JSON Schema types' } : {}),
    })
    const composites = goSchemaCompositeNames(catalog, config)
    const packages = new Map(
      scopes.map((scope) => {
        const context = createGoTypeContext(importPath, config, catalog, scope)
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
      // A domain of another schema has a package to name only where its values have its Go type.
      const functions: GoCheckFunctions = (schema) =>
        schema === scope || target.domains ? packages.get(schema)?.checks.functions : undefined
      const declarations: GoDeclaration[] = []
      const imports: GoTypeImport[] = []
      const named = [
        ...catalog.enums
          .filter((item) => item.schema === scope)
          .map((item) => ({
            source: `enum ${item.schema}.${item.name}`,
            generated: goName(item.name),
          })),
        ...(target.domains
          ? catalog.domains
              .filter((item) => item.schema === scope)
              .map((item) => ({
                source: `domain ${item.schema}.${item.name}`,
                generated: goName(item.name),
              }))
          : []),
        ...catalog.compositeTypes
          .filter((item) => item.schema === scope)
          .map((item) => ({
            source: `composite ${item.schema}.${item.name}`,
            generated: goName(item.name),
          })),
        ...ranges
          .filter((item) => item.schema === scope)
          .flatMap(({ range, multirange, type }) => [
            { source: `range type ${type.schema}.${type.name}`, generated: goName(range) },
            {
              source: `multirange type ${type.multirangeSchema}.${type.multirangeName}`,
              generated: goName(multirange),
            },
          ]),
        ...schemaRelations(catalog)
          .filter((item) => item.schema === scope)
          .map((item) => ({
            source: `relation ${item.schema}.${item.name}`,
            generated: goName(item.name),
          })),
      ]
      assertUniqueGoNames(named, 'generated Go type')
      const own = catalog.enums.filter((item) => item.schema === scope)
      const enums = goEnumNames(own, [
        ...named.map(({ generated }) => generated),
        ...[...composites].flatMap(([{ schema }, names]) =>
          schema === scope ? [names.type, ...compositeFunctions([names])] : [],
        ),
      ])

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
      if (target.domains) {
        for (const domain of orderedDomains(catalog.domains).filter(
          (item) => item.schema === scope,
        )) {
          const resolved = resolveGoDomainBase(domain, catalog, config, context)
          imports.push(...resolved.imports)
          addGoNullImport(imports, context, resolved.type)
          // A defined type drops the methods pgx moves a pgsid value with; an alias keeps them.
          declare(`domain ${domain.schema}.${domain.name}`, [
            ...(ownsGoValue(domain, catalog, config, context)
              ? [go.alias(goName(domain.name), resolved.type)]
              : [
                  go.type(goName(domain.name), resolved.type),
                  ...domainElement(
                    domain,
                    resolved.type,
                    catalog,
                    config,
                    context,
                    imports,
                    functions,
                  ),
                ]),
          ])
        }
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
    for (const { schema, name } of goProjectRanges(catalog)) {
      const { range, unchecked } = goRangeSupport(schema, name, config, catalog)!
      if (unchecked !== null)
        diagnostics.push({
          code: 'unchecked-range-type',
          severity: 'info',
          message: uncheckedRangeMessage({ type: printedTypeName(range), reason: unchecked }),
        })
    }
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
    addGoNullImport(
      imports,
      context,
      nullableGoType(resolved.type, storedGoColumnNotNull(column, catalog)),
    )
    return field(column, resolved, storedGoColumnNotNull(column, catalog))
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
    const resolved =
      inferred ?? resolveGoColumnType(view.schema, view.name, column, catalog, config, context)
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

const orderedDomains = (domains: readonly DomainInfo[]): DomainInfo[] => {
  const result: DomainInfo[] = []
  const remaining = new Map(domains.map((domain) => [domain.oid, domain]))
  while (remaining.size) {
    const ready = [...remaining.values()]
      .filter((domain) => !remaining.has(domain.baseTypeOid))
      .sort(byQualifiedName)
    if (ready.length === 0) return [...result, ...remaining.values()].sort(byQualifiedName)
    for (const domain of ready) {
      result.push(domain)
      remaining.delete(domain.oid)
    }
  }
  return result
}

const assertUniqueFields = (columns: readonly ColumnInfo[], relation: string): void =>
  assertUniqueGoNames(
    columns.map((column) => ({ source: column.name, generated: goName(column.name) })),
    `column in ${relation}`,
  )

const schemaRelations = (catalog: CatalogSnapshot): { schema: string; name: string }[] => [
  ...catalog.tables.filter((item) => item.relkind !== 'S'),
  ...catalog.views,
  ...catalog.materializedViews,
]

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
