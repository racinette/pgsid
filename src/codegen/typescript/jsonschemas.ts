import { join } from 'node:path'
import ts from 'typescript'
import type { Config, JsonSchemaDocument } from '../../config/schema.js'
import { exportModifier, factory, printFile } from './ast.js'
import {
  createTypescriptJsonSchemaTypes,
  assertUniqueTypescriptJsonSchemaNames,
  type TypescriptJsonSchemaTypes,
} from './json-schema-types.js'
import {
  typescriptJsonSchemaConstructor,
  typescriptJsonSchemaConstructors,
  typescriptJsonSchemaValidatorGraph,
  typescriptJsonSchemaValidationHelpers,
} from './json-schema-validator-graph.js'
import { typescriptModuleSpecifier } from './paths.js'
import { importedTypescriptType } from './type-mapping.js'
import { typeName } from './type-mapping.js'
import { typescriptQueryableModule } from './runtime-package.js'
import { InvalidTypeMappingError } from '../shared/invalid-type-mapping.js'

// The functions a schema's module exports, two for each type of it.
const exportedNames = (graph: TypescriptJsonSchemaTypes): string[] =>
  graph.declarations.flatMap(({ name }) => [`is${name}`, `validate${name}`])
const constructorNames = (graph: TypescriptJsonSchemaTypes): string[] =>
  (['Json', 'Jsonb'] as const).map((column) =>
    typescriptJsonSchemaConstructor(graph.declarations[0]!.name, column),
  )

export const createTypescriptJsonSchemaGraphs = (
  config: Config,
  schemas: Readonly<Record<string, JsonSchemaDocument>>,
) => {
  const names = new Set(
    Object.values(config.sql.codegen?.typescript?.mappings.column ?? {}).flatMap((mapping) =>
      typeof mapping === 'object' && 'jsonSchema' in mapping ? [mapping.jsonSchema] : [],
    ),
  )
  const graphs = new Map(
    [...names].sort().map((name) => {
      const schema = schemas[name]
      if (schema === undefined) throw new Error(`Missing JSON Schema ${JSON.stringify(name)}`)
      return [name, createTypescriptJsonSchemaTypes(schema, typeName(name))] as const
    }),
  )
  assertUniqueTypescriptJsonSchemaNames([...graphs.values()].flatMap((graph) => graph.declarations))
  assertUniqueTypescriptJsonSchemaNames(
    [...graphs.values()].flatMap((graph) => constructorNames(graph).map((name) => ({ name }))),
  )
  const filenames = new Set<string>()
  for (const name of graphs.keys()) {
    const file = typeName(name)
    if (file.toLowerCase() === 'index' || filenames.has(file.toLowerCase()))
      throw new InvalidTypeMappingError(`JSON Schema filenames collide as ${file}`)
    filenames.add(file.toLowerCase())
  }
  return graphs
}

export const renderTypescriptJsonSchemaArtifacts = (
  config: Config,
  schemas: Readonly<Record<string, JsonSchemaDocument>>,
  directory: string,
) => {
  const graphs = createTypescriptJsonSchemaGraphs(config, schemas)
  if (!graphs.size) return []
  return [
    ...[...graphs].map(([name, graph]) => ({
      path: join(directory, `${typeName(name)}.ts`),
      content: printFile(
        graph.declarations.map((entry) =>
          factory.createTypeAliasDeclaration([exportModifier], entry.name, undefined, entry.type),
        ),
      ),
    })),
    {
      path: join(directory, 'index.ts'),
      content: printFile(
        [...graphs.keys()].map((name) =>
          factory.createExportDeclaration(
            undefined,
            true,
            undefined,
            factory.createStringLiteral(`./${typeName(name)}.js`),
          ),
        ),
      ),
    },
  ]
}

export const renderTypescriptJsonSchemaRuntimeArtifacts = (
  config: Config,
  schemas: Readonly<Record<string, JsonSchemaDocument>>,
  typesDirectory: string,
  directory: string,
) => {
  const graphs = createTypescriptJsonSchemaGraphs(config, schemas)
  if (!graphs.size) return []
  const constructors = join(directory, 'jsonvalues', 'index.ts')
  return [
    {
      path: join(directory, 'pgsid', 'validation.ts'),
      // The error a query fails with and the validators' issue types are the runtime package's,
      // which the query modules name too.
      content: printFile([
        factory.createExportDeclaration(
          undefined,
          false,
          factory.createNamedExports([
            factory.createExportSpecifier(false, undefined, 'QueryValidationError'),
            factory.createExportSpecifier(false, undefined, 'ValidationError'),
            factory.createExportSpecifier(true, undefined, 'ValidationIssue'),
            factory.createExportSpecifier(true, undefined, 'ValidationResult'),
          ]),
          factory.createStringLiteral(typescriptQueryableModule),
        ),
      ]),
    },
    {
      path: join(directory, 'pgsid', 'json-schema.ts'),
      content: printFile(typescriptJsonSchemaValidationHelpers()),
    },
    ...[...graphs].map(([name, graph]) => {
      const path = join(directory, `${typeName(name)}.ts`)
      const typesModule = typescriptModuleSpecifier(
        path,
        join(typesDirectory, `${typeName(name)}.ts`),
      )
      return {
        path,
        content: printFile(
          typescriptJsonSchemaValidatorGraph(schemas[name]!, graph, (name) =>
            importedTypescriptType(typesModule, name),
          ),
        ),
      }
    }),
    {
      path: constructors,
      content: printFile(
        typescriptJsonSchemaConstructors(
          [...graphs].map(([name, graph]) => {
            const type = graph.declarations[0]!.name
            const typesModule = typescriptModuleSpecifier(
              constructors,
              join(typesDirectory, `${typeName(name)}.ts`),
            )
            return {
              module: `../${typeName(name)}.js`,
              name: type,
              type: importedTypescriptType(typesModule, type),
            }
          }),
        ),
      ),
    },
    {
      path: join(directory, 'index.ts'),
      content: printFile(
        [...graphs]
          .flatMap<ts.Statement>(([name, graph], index) => [
            factory.createImportDeclaration(
              undefined,
              factory.createImportClause(
                false,
                undefined,
                factory.createNamedImports([
                  factory.createImportSpecifier(
                    false,
                    factory.createIdentifier('schemaValidators'),
                    factory.createIdentifier(`_schema${index}`),
                  ),
                ]),
              ),
              factory.createStringLiteral(`./${typeName(name)}.js`),
            ),
            factory.createExportDeclaration(
              undefined,
              false,
              factory.createNamedExports(
                exportedNames(graph).map((name) =>
                  factory.createExportSpecifier(false, undefined, factory.createIdentifier(name)),
                ),
              ),
              factory.createStringLiteral(`./${typeName(name)}.js`),
            ),
          ])
          .concat([
            factory.createExportDeclaration(
              undefined,
              false,
              factory.createNamespaceExport(factory.createIdentifier('jsonSchemaHelpers')),
              factory.createStringLiteral('./pgsid/json-schema.js'),
            ),
            factory.createVariableStatement(
              [exportModifier],
              factory.createVariableDeclarationList(
                [
                  factory.createVariableDeclaration(
                    'jsonSchemaValidators',
                    undefined,
                    undefined,
                    factory.createObjectLiteralExpression(
                      [...graphs.keys()].map((name, index) =>
                        factory.createPropertyAssignment(
                          factory.createComputedPropertyName(factory.createStringLiteral(name)),
                          factory.createIdentifier(`_schema${index}`),
                        ),
                      ),
                      true,
                    ),
                  ),
                ],
                ts.NodeFlags.Const,
              ),
            ),
            factory.createExportDeclaration(
              undefined,
              false,
              undefined,
              factory.createStringLiteral('./pgsid/validation.js'),
            ),
          ]),
      ),
    },
  ]
}
