import { dirname, join, posix } from 'node:path'
import type {
  CatalogSnapshot,
  ColumnInfo,
  CompositeTypeInfo,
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
import {
  columnCollation,
  compositeFieldCollation,
  domainCollation,
} from '../shared/column-collations.js'
import { domainMessageName } from '../shared/check-inputs.js'
import { goMessageName, goSettings, goSettingsParameter } from './setting-parameter.js'
import { normalizeGoImports } from './imports.js'
import { goRuntimeModule } from './runtime-source.js'
import { goRangeDeclarations } from './range-types.js'
import {
  printedTypeName,
  rangeSupport,
  uncheckedRangeMessage,
  uncheckedRangeTypes,
} from '../shared/range-support.js'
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
} from './names.js'
import {
  createGoTypeContext,
  type GoTypeContext,
  goBoundText,
  goCollation,
  goProjectRanges,
  goRangeNames,
  goTextSettled,
  goTextType,
  goTypeIsMapped,
  nullableGoType,
  storedGoColumnNotNull,
  addGoNullImport,
  resolveGoColumnType,
  resolveGoDomainBase,
  ownsGoValue,
  resolveGoPgType,
  resolveGoRangeBound,
  resolveGoValueType,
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

// An enum's type, a string, and a constant of it for each label.
export const goEnumDeclarations = (
  enumeration: EnumInfo,
  imports: GoTypeImport[],
): GoDeclaration[] => {
  const typeName = goName(enumeration.name)
  assertUniqueGoNames(
    enumeration.values.map((value) => ({
      source: value,
      generated: `${typeName}${goName(value)}`,
    })),
    `enum ${enumeration.schema}.${enumeration.name} value`,
  )
  return [
    go.type(typeName, go.ident('string')),
    ...enumeration.values.map((value) =>
      go.const(`${typeName}${goName(value)}`, go.string(value), go.ident(typeName)),
    ),
    elementMethod(
      typeName,
      go.call(go.index(runtimeType('EnumElement'), go.ident(typeName)), [
        go.string(quotedName(enumeration.name)),
        ...enumeration.values.map((value) => go.ident(`${typeName}${goName(value)}`)),
      ]),
      imports,
    ),
  ]
}

// A domain that is a type of its own as an array's element, which is its base type's under its
// constraints; none where a configured type is beneath it, which the method could not be given.
const domainElement = (
  domain: DomainInfo,
  base: GoExpression,
  catalog: CatalogSnapshot,
  config: Config,
  imports: GoTypeImport[],
  // The functions of the package's checks, each with whether it takes the settings.
  functions: ReadonlyMap<string, boolean>,
): GoDeclaration[] => {
  const chain: DomainInfo[] = []
  for (
    let layer: DomainInfo | undefined = domain;
    layer && !chain.includes(layer);
    layer = catalog.domains.find((item) => item.oid === layer!.baseTypeOid)
  )
    chain.push(layer)
  if (
    chain.some((layer) => goTypeIsMapped(layer.baseTypeName, config)) ||
    (base.kind === 'parsed' && base.value === 'any')
  )
    return []
  const typeName = goName(domain.name)
  const own = go.ident(typeName)
  const value = go.ident('value')
  const text = goTextType(chain.at(-1)!.baseTypeName, config)
  const collation = text && domainCollation(domain, catalog)
  const message = (of: (name: string) => string) =>
    goMessageName(of(domainMessageName(domain)), of(domainMessageName(domain, true)))
  const input = goName(`${domain.schema}_${domain.name}`)
  const constraints = `Evaluate${input}DomainConstraints`
  const refusal: GoStatement[] | null = functions.has(constraints)
    ? [
        go.assign(
          [go.ident('evaluations'), go.ident('err')],
          [
            go.call(go.ident(constraints), [
              ...(functions.get(constraints) ? [goSettings()] : []),
              go.composite(go.ident(`${input}CheckInput`), [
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
    : chain.some((layer) => layer.notNull)
      ? [
          go.if(go.selector(value, 'Valid'), [go.return(go.ident('nil'))]),
          go.return(
            go.call(runtimeType('NewSQLError'), [
              go.string('23502'),
              message((name) => `domain ${name} does not allow null values`),
            ]),
          ),
        ]
      : null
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
          ...(refusal
            ? [
                go.keyValue('Refuse', {
                  kind: 'function-literal',
                  parameters: [
                    goSettingsParameter(),
                    { names: ['value'], type: go.index(runtimeType('Null'), own) },
                  ],
                  results: [{ type: go.ident('error') }],
                  body: refusal,
                }),
              ]
            : []),
          ...(collation ? [go.keyValue('Collation', goCollation(collation))] : []),
        ]),
      ]),
      imports,
    ),
  ]
}

// A composite's struct, a field for each attribute, which may be NULL.
export const goCompositeDeclaration = (
  composite: CompositeTypeInfo,
  config: Config,
  catalog: CatalogSnapshot | undefined,
  context: GoTypeContext,
  imports: GoTypeImport[],
  // The catalog that has the collations of the fields.
  collations: CatalogSnapshot,
): GoDeclaration[] => {
  assertUniqueGoNames(
    composite.attributes.map((attribute) => ({
      source: attribute.name,
      generated: goName(attribute.name),
    })),
    `attribute in composite ${composite.schema}.${composite.name}`,
  )
  const fields = composite.attributes.map((attribute) => {
    const resolved = resolveGoPgType(
      attribute.typeName,
      config,
      catalog,
      attribute.typeOid,
      context,
    )
    imports.push(...resolved.imports)
    addGoNullImport(imports, context, nullableGoType(resolved.type, false))
    const collation = resolved.arrayDimensions
      ? compositeFieldCollation(composite, attribute, collations)
      : null
    const place = go.address(go.selector(go.ident('value'), goName(attribute.name)))
    return {
      declared: {
        names: [goName(attribute.name)],
        type: nullableGoType(resolved.type, false),
        tag: `db:${JSON.stringify(attribute.name)}`,
      },
      element: collation
        ? go.call(runtimeType('TextArrayField'), [place, goCollation(collation)])
        : go.call(runtimeType('FieldElement'), [place]),
    }
  })
  const typeName = goName(composite.name)
  const listed = go.slice(runtimeType('ElementField'))
  return [
    go.type(typeName, go.struct(fields.map(({ declared }) => declared))),
    elementMethod(
      typeName,
      go.call(runtimeType('CompositeElement'), [
        go.string(quotedName(composite.name)),
        {
          kind: 'function-literal',
          parameters: [{ names: ['value'], type: go.pointer(go.ident(typeName)) }],
          results: [{ type: listed }],
          body: [
            go.return(
              go.composite(
                listed,
                fields.map(({ element }) => element),
              ),
            ),
          ],
        },
      ]),
      imports,
    ),
  ]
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
): GoDeclaration[] => {
  const of = rangeSupport(range.schema, range.name, catalog)!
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
      parsedUnderSettings: !goTextSettled(of.subtype, config, catalog),
    },
    runtimeType,
  )
}

// What a render without a schema output leaves for the project package it writes into: the
// catalog's enums, composites and range types its files name, and the names its files there declare.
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
 * Without a schema output, each project package's file of the catalog's enums, composites and range
 * types its output names, each declared as a schema package declares it, with the types those name. A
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
  const named = new Set<GoValueType>()
  for (const { schema, name } of group.flatMap((use) => use.types)) {
    const found = [...catalog.enums, ...catalog.compositeTypes, ...goProjectRanges(catalog)].find(
      (item) => item.schema === schema && item.name === name,
    )
    if (!found) throw new Error(`Go output names ${schema}.${name}, which the catalog lacks`)
    named.add(found)
  }
  if (!named.size) return []
  const types: GoValueTypes = {
    enums: catalog.enums,
    composites: catalog.compositeTypes,
    ranges: goProjectRanges(catalog),
    named,
  }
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
          ? goEnumDeclarations(item, imports)
          : 'multirange' in item
            ? goRangeTypeDeclarations(item, config, catalog, undefined, context, imports)
            : goCompositeDeclaration(item, config, undefined, context, imports, catalog),
      )
    pending = [...named].filter((item) => !declarations.has(item))
  }
  const ordered = [
    ...catalog.enums.filter((item) => declarations.has(item)).sort(byQualifiedName),
    ...catalog.compositeTypes.filter((item) => declarations.has(item)).sort(byQualifiedName),
    ...goProjectRanges(catalog)
      .filter((item) => declarations.has(item))
      .sort(byQualifiedName),
  ]
  const declared = ordered.flatMap((item) => declarations.get(item)!)
  assertUniqueGoNames(
    [
      ...ordered.flatMap((item) =>
        packageLevel(declarations.get(item)!).map((declaration) => ({
          source: `${'values' in item ? 'enum' : 'multirange' in item ? 'range type' : 'composite'} ${item.schema}.${item.name}`,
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
    for (const scope of scopes) {
      const context = createGoTypeContext(importPath, config, catalog, scope)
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

      const directory = goSchemaDirectory(scope, target.schema.names)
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
      // Each declaration's name, with the object it is generated from.
      const declared: GoCheckName[] = []
      const declare = (source: string, items: readonly GoDeclaration[]) => {
        declarations.push(...items)
        declared.push(...packageLevel(items).map((item) => ({ source, generated: item.name })))
      }
      for (const enumeration of catalog.enums
        .filter((item) => item.schema === scope)
        .sort(byQualifiedName))
        declare(
          `enum ${enumeration.schema}.${enumeration.name}`,
          goEnumDeclarations(enumeration, imports),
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
                    imports,
                    checks.functions,
                  ),
                ]),
          ])
        }
      }
      for (const composite of catalog.compositeTypes
        .filter((item) => item.schema === scope)
        .sort(byQualifiedName))
        declare(
          `composite ${composite.schema}.${composite.name}`,
          goCompositeDeclaration(composite, config, catalog, context, imports, catalog),
        )
      for (const { type } of ranges.filter((item) => item.schema === scope))
        declare(
          `range type ${type.schema}.${type.name}`,
          goRangeTypeDeclarations(type, config, catalog, catalog, context, imports),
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
    for (const range of uncheckedRangeTypes(catalog))
      diagnostics.push({
        code: 'unchecked-range-type',
        severity: 'info',
        message: uncheckedRangeMessage(range),
      })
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

const byQualifiedName = <T extends { schema: string; name: string }>(left: T, right: T): number =>
  compareText(`${left.schema}.${left.name}`, `${right.schema}.${right.name}`)

const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0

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
