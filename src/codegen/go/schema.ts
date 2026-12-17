import { dirname, join } from 'node:path'
import type {
  CatalogSnapshot,
  ColumnInfo,
  CompositeTypeInfo,
  DomainInfo,
  EnumInfo,
  TableInfo,
  ViewInfo,
} from '../../catalog/types.js'
import type { Config, GoTypeImport, JsonSchemaDocument } from '../../config/schema.js'
import { interpretValueLineage } from '../../query/value-lineage.js'
import { withGeneratedHeader } from '../generated-header.js'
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
} from './ast.js'
import type { GoEvaluatorLocation, GoEvaluatorUse } from './evaluator.js'
import { renderGoSchemaCheckArtifacts, type GoCheckName } from './sql/catalog-checks.js'
import {
  usesGoNullStructs,
  goValueArtifacts,
  goNullsOutDir,
  goJsonNulls,
  goNullsImportPath,
} from './nulls.js'
import { normalizeGoImports } from './imports.js'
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
  nullableGoType,
  storedGoColumnNotNull,
  addGoNullImport,
  resolveGoColumnType,
  resolveGoDomainBase,
  ownsGoValue,
  resolveGoPgType,
  resolveGoValueType,
  type GoValueTypes,
  type ResolvedGoType,
} from './type-mapping.js'

// An enum's type, a string, and a constant of it for each label.
export const goEnumDeclarations = (enumeration: EnumInfo): GoDeclaration[] => {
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
  ]
}

// A composite's struct, a field for each attribute, which may be NULL.
export const goCompositeDeclaration = (
  composite: CompositeTypeInfo,
  config: Config,
  catalog: CatalogSnapshot | undefined,
  context: GoTypeContext,
  imports: GoTypeImport[],
): GoDeclaration => {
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
    addGoNullImport(imports, config, context, nullableGoType(resolved.type, false, config))
    return {
      names: [goName(attribute.name)],
      type: nullableGoType(resolved.type, false, config),
      tag: `db:${JSON.stringify(attribute.name)}`,
    }
  })
  return go.type(goName(composite.name), go.struct(fields))
}

// What a render without a schema output leaves for the value package it writes into: the
// catalog's enums and composites its files name, and the names its files there declare.
export interface GoValueTypesUse {
  kind: 'value-types'
  directory: string
  importPath: string
  types: readonly { schema: string; name: string }[]
  declared: readonly string[]
}

// The use of a value package by files written into it, `files` being every file the render writes.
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
 * Without a schema output, each value package's file of the catalog's enums and composites its
 * output names, each declared as a schema package declares it, with the types those name, and the
 * value files the declarations name. A type's or label's name that another declaration of the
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
  const named = new Set<EnumInfo | CompositeTypeInfo>()
  for (const { schema, name } of group.flatMap((use) => use.types)) {
    const found = [...catalog.enums, ...catalog.compositeTypes].find(
      (item) => item.schema === schema && item.name === name,
    )
    if (!found) throw new Error(`Go output names ${schema}.${name}, which the catalog lacks`)
    named.add(found)
  }
  if (!named.size) return []
  const types: GoValueTypes = {
    enums: catalog.enums,
    composites: catalog.compositeTypes,
    named,
  }
  const context: GoTypeContext = {
    importPath,
    nullsImportPath: importPath,
    localNames: true,
    baseDomains: catalog.domains,
    valueTypes: types,
  }
  const imports: GoTypeImport[] = []
  // A composite names the types of its attributes, which are declared with it.
  const declarations = new Map<EnumInfo | CompositeTypeInfo, GoDeclaration[]>()
  let pending = [...named]
  while (pending.length) {
    for (const item of pending)
      declarations.set(
        item,
        'values' in item
          ? goEnumDeclarations(item)
          : [goCompositeDeclaration(item, config, undefined, context, imports)],
      )
    pending = [...named].filter((item) => !declarations.has(item))
  }
  const ordered = [
    ...catalog.enums.filter((item) => declarations.has(item)).sort(byQualifiedName),
    ...catalog.compositeTypes.filter((item) => declarations.has(item)).sort(byQualifiedName),
  ]
  const declared = ordered.flatMap((item) => declarations.get(item)!)
  // The file is in the value package, whose own types it names without a qualifier.
  const values = goValueArtifacts(
    directory,
    goValueNames(declared),
    importPath,
    usesGoNullStructs(config),
  )
  assertUniqueGoNames(
    [
      ...ordered.flatMap((item) =>
        declarations.get(item)!.map((declaration) => ({
          source: `${'values' in item ? 'enum' : 'composite'} ${item.schema}.${item.name}`,
          generated: declaration.name,
        })),
      ),
      ...[
        ...new Set([
          ...group.flatMap((use) => use.declared),
          ...goDeclaredNames(
            values.filter((file) => dirname(file.path) === directory).map((file) => file.content),
          ).flat(),
        ]),
      ].map((name) => ({ source: 'the pgsid value package', generated: name })),
    ],
    'declaration in Go value package',
  )
  return [
    {
      path: join(directory, 'catalog.go'),
      content: printGoFile({
        package: 'pgsid',
        imports: normalizeGoImports(imports.filter((item) => item.path !== importPath)),
        declarations: declared.map(unqualified),
      }),
    },
    ...values,
  ]
}

// A declaration of the value package, which names the package's own types without a qualifier.
const unqualified = <T extends GoDeclaration | GoExpression>(node: T): T => {
  const visit = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(visit)
    if (!value || typeof value !== 'object') return value
    const selector = value as Partial<Extract<GoExpression, { kind: 'selector' }>>
    if (
      selector.kind === 'selector' &&
      selector.left?.kind === 'ident' &&
      selector.left.name === 'pgsid'
    )
      return go.ident(selector.name!)
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, visit(item)]))
  }
  return visit(node) as T
}

export interface GoSchemaArtifacts {
  artifacts: readonly { path: string; content: string }[]
  // The packages' checks, for the caller to write with the evaluator they share.
  evaluatorUses?: readonly GoEvaluatorUse[]
  diagnostics: readonly {
    code: 'generated-name-collision' | 'invalid-type-mapping' | 'check-before-trigger'
    severity: 'error' | 'warning'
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
  // Where the evaluator the packages share is written; without one each package with checks holds
  // its own whole evaluator.
  evaluator?: GoEvaluatorLocation,
): GoSchemaArtifacts {
  const target = config.sql.codegen?.go
  if (!target?.schema) return { artifacts: [], diagnostics: [] }
  try {
    const jsonArtifacts = renderGoJsonSchemaArtifacts(
      referencedGoJsonSchemas(config),
      schemas,
      goJsonSchemasOutDir(outDir),
      {
        nulls: goJsonNulls(config),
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
    const scopes: string[] = [
      ...new Set(
        [
          ...catalog.enums,
          ...catalog.domains,
          ...catalog.compositeTypes,
          ...schemaRelations(catalog),
        ].map((item) => item.schema),
      ),
    ].sort(compareText)
    assertUniqueGoSchemaDirectories(scopes, target.schema.names, {
      pgsid: 'values',
      internal: 'the CHECK evaluator',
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
        ...schemaRelations(catalog)
          .filter((item) => item.schema === scope)
          .map((item) => ({
            source: `relation ${item.schema}.${item.name}`,
            generated: goName(item.name),
          })),
      ]
      assertUniqueGoNames(named, 'generated Go type')

      // Each declaration's name, with the object it is generated from.
      const declared: GoCheckName[] = []
      const declare = (source: string, items: readonly GoDeclaration[]) => {
        declarations.push(...items)
        declared.push(...items.map((item) => ({ source, generated: item.name })))
      }
      for (const enumeration of catalog.enums
        .filter((item) => item.schema === scope)
        .sort(byQualifiedName))
        declare(`enum ${enumeration.schema}.${enumeration.name}`, goEnumDeclarations(enumeration))
      if (target.domains) {
        for (const domain of orderedDomains(catalog.domains).filter(
          (item) => item.schema === scope,
        )) {
          const resolved = resolveGoDomainBase(domain, catalog, config, context)
          imports.push(...resolved.imports)
          addGoNullImport(imports, config, context, resolved.type)
          // A defined type drops the methods pgx moves a pgsid value with; an alias keeps them.
          declare(`domain ${domain.schema}.${domain.name}`, [
            (ownsGoValue(domain, catalog, config, context) ? go.alias : go.type)(
              goName(domain.name),
              resolved.type,
            ),
          ])
        }
      }
      for (const composite of catalog.compositeTypes
        .filter((item) => item.schema === scope)
        .sort(byQualifiedName))
        declare(`composite ${composite.schema}.${composite.name}`, [
          goCompositeDeclaration(composite, config, catalog, context, imports),
        ])
      for (const table of [...catalog.tables]
        .filter((item) => item.relkind !== 'S' && item.schema === scope)
        .sort(byQualifiedName)) {
        const fields = tableFields(table, catalog, config, imports, context)
        declare(`table ${table.schema}.${table.name}`, [
          go.type(goName(table.name), go.struct(fields)),
        ])
      }
      for (const view of [...catalog.views, ...catalog.materializedViews]
        .filter((item) => item.schema === scope)
        .sort(byQualifiedName)) {
        const fields = viewFields(view, catalog, config, schemas, relations, imports, context)
        declare(`view ${view.schema}.${view.name}`, [go.type(goName(view.name), go.struct(fields))])
      }

      const directory = goSchemaDirectory(scope, target.schema.names)
      assertUniqueGoNames(
        declarations.map((declaration) => ({
          source: declaration.name,
          generated: declaration.name,
        })),
        `declaration in Go schema package ${scope ?? 'JSON Schemas'}`,
      )
      const currentPath = `${importPath.replace(/\/$/u, '')}/${directory}`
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
        false,
        [],
        undefined,
        evaluator?.importPath,
      )
      for (const name of checks.values) values.add(name)
      assertUniqueGoPackageNames([...declared, ...checks.names], directory)
      if (checks.checks)
        artifacts.push({ path: join(outDir, directory, 'checks.go'), content: checks.checks })
      if (evaluator && checks.parts)
        evaluatorUses.push({
          kind: 'evaluator',
          location: evaluator,
          checks: {
            path: join(outDir, directory, 'internal', 'checkrust', 'checks.go'),
            parts: checks.parts,
            parses: checkRustParses(catalog),
          },
          sources: [checks.checks],
        })
      if (checks.rust)
        artifacts.push({
          path: join(outDir, directory, 'internal', 'checkrust', 'checks.go'),
          content: withGeneratedHeader('go', checks.rustFiles?.checks ?? checks.rust),
        })
      if (checks.rustFiles) {
        for (const [module, content] of [
          ['checkruntime', checks.rustFiles.runtime],
          ['langruntime', checks.rustFiles.language],
        ] as const)
          artifacts.push({
            path: join(outDir, directory, 'internal', 'checkrust', module, 'runtime.go'),
            content: withGeneratedHeader('go', content),
          })
        artifacts.push({
          path: join(outDir, directory, 'internal', 'checkrust', 'pg_catalog', 'operations.go'),
          content: withGeneratedHeader('go', checks.rustFiles.operations),
        })
        if (checks.rustFiles.regex)
          artifacts.push({
            path: join(outDir, directory, 'internal', 'checkrust', 'regexengine', 'regex.go'),
            content: withGeneratedHeader('go', checks.rustFiles.regex),
          })
      }
    }
    assertAcyclicPackages(dependencies)
    const diagnostics: GoSchemaArtifacts['diagnostics'][number][] = []
    for (const table of catalog.tables.filter((item) => item.relkind !== 'S')) {
      const message = checkTriggerWarning(table)
      if (message) diagnostics.push({ code: 'check-before-trigger', severity: 'warning', message })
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
          goNullsImportPath(importPath),
          usesGoNullStructs(config),
        ),
      ],
      ...(evaluator ? { evaluatorUses } : {}),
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
      config,
      context,
      nullableGoType(resolved.type, storedGoColumnNotNull(column, catalog), config),
    )
    return field(column, resolved, storedGoColumnNotNull(column, catalog), config)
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
      config,
      context,
      nullableGoType(resolved.type, analysis?.columns[index]?.notNull ?? column.notNull, config),
    )
    return field(column, resolved, analysis?.columns[index]?.notNull ?? column.notNull, config)
  })
}

const field = (
  column: ColumnInfo,
  resolved: ResolvedGoType,
  notNull: boolean,
  config: Config,
): GoField => ({
  names: [goName(column.name)],
  type: nullableGoType(resolved.type, notNull, config),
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
