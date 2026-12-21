import { checkRustParses } from '../shared/check-rust-transpile.js'
import { renderTypescriptEvaluator } from './evaluator.js'
import picomatch from 'picomatch'
import ts from 'typescript'
import { isAbsolute, posix, relative, resolve, sep, join } from 'node:path'
import type { CatalogSnapshot } from '../../catalog/types.js'
import type { Config, JsonSchemaDocument } from '../../config/schema.js'
import type { CheckCaseCatalog } from '../../query/types.js'
import type {
  CodegenDiagnostic,
  CodegenOutput,
  CodegenRenderResult,
  CodegenRouteOutput,
  CodegenTarget,
} from '../target.js'
import type { CheckRustParts } from '../shared/check-rust-source.js'
import type { CheckTypescriptConsumer } from '../../../tools/check-transpiler/typescript/prune.js'
import type { JsonSchemaAlternative } from '../shared/json-schema-lineage.js'
import {
  renderTypescriptQueryArtifacts,
  renderTypescriptQueryChecksModule,
  renderTypescriptQueryHelpers,
  type TypescriptCheckModuleUse,
} from './query.js'
import { renderTypescriptExpressionArtifacts } from './expression.js'
import { renderTypescriptRuntimeHelpers } from './runtime-helpers.js'
import { renderTypescriptSchemaArtifacts } from './schema.js'
import { typescriptNumericArtifacts, typescriptNumericModule } from './numeric-module.js'
import { renderTypescriptBinding, typescriptRuntimeIdentity } from './binding.js'
import { bindingManifest, generatorVersion } from '../shared/binding-manifest.js'
import { typescriptJsonSchemaLocations } from './json-schema-validator-graph.js'
import { UnsupportedJsonSchemaError } from './json-schema-validator.js'
import { InvalidTypeMappingError } from '../shared/invalid-type-mapping.js'
import {
  createTypescriptJsonSchemaGraphs,
  renderTypescriptJsonSchemaArtifacts,
  renderTypescriptJsonSchemaRuntimeArtifacts,
} from './jsonschemas.js'
import { typescriptModuleSpecifier, typescriptSchemaDirectory } from './paths.js'

export interface CreateTypescriptCodegenTargetOptions {
  baseDirectory: string
  key: string
  catalog?: CatalogSnapshot
  checkCases?: CheckCaseCatalog
}
interface OutputRoute {
  source: string
  types: string
  runtime?: string
}
// What a render needs of a support directory: either a runtime root's support modules (queryable,
// checks, runtime helpers) or a schema output's evaluator and numeric use, merged into one shared
// evaluator under the schema output where configured, else per runtime root.
type TypescriptSupportUse =
  | {
      kind: 'runtime'
      root: string
      validation: boolean
      numeric: boolean
      checkModule: TypescriptCheckModuleUse[]
      // What the files call of the shared runtime helpers.
      runtimeHelpers: string[]
      checks: { parts: CheckRustParts[]; consumers: CheckTypescriptConsumer[] } | null
    }
  | {
      kind: 'schema'
      root: string
      numeric: boolean
      checks: {
        parts: readonly CheckRustParts[]
        consumers: readonly CheckTypescriptConsumer[]
      } | null
    }
// The support directory of an output root.
const supportDirectory = (root: string): string => join(root, 'pgsid')
const evaluatorEntry = (root: string): string =>
  join(supportDirectory(root), 'evaluator', 'checks.ts')
const numericModule = (root: string): string => join(supportDirectory(root), 'numeric.ts')
// The checks of the tables and domains the root's queries write, which they import.
const checksModule = (root: string): string => join(supportDirectory(root), 'checks.ts')
// The codecs, parameter readers and other helpers the root's files share.
const runtimeHelpersModule = (root: string): string => join(supportDirectory(root), 'runtime.ts')

export function createTypescriptCodegenTarget(
  config: Config,
  schemas: Readonly<Record<string, JsonSchemaDocument>>,
  options: CreateTypescriptCodegenTargetOptions,
): CodegenTarget<TypescriptSupportUse> | undefined {
  const target = config.sql.codegen?.typescript
  if (!target) return undefined
  const baseDirectory = resolve(options.baseDirectory)
  const excluded = picomatch(target.queries.exclude, { dot: true })
  const routes = outputRoutes(config)
  const expressionRoutes = expressionOutputRoutes(config)
  const schemaOutDir = target.schema ? resolve(baseDirectory, target.schema.outDir) : undefined
  // Where the CHECK evaluator and numeric module live: under the schema output where one is
  // configured, so schema, queries and expressions share one copy; else under each runtime root.
  const evaluatorRootFor = (root: string): string => schemaOutDir ?? root
  const jsonRuntime = target.jsonSchemas.runtime
    ? resolve(baseDirectory, target.jsonSchemas.runtime.outDir)
    : undefined
  const jsonTypes = target.jsonSchemas.types
    ? resolve(baseDirectory, target.jsonSchemas.types)
    : schemaOutDir
      ? join(schemaOutDir, 'jsonschemas')
      : jsonRuntime && routes[0]
        ? resolve(baseDirectory, routes[0].types, 'jsonschemas')
        : undefined
  const sharedJsonOutput = !!(target.jsonSchemas.types || jsonRuntime)
  const roots = new Set<string>([
    ...[...routes, ...expressionRoutes].flatMap((route) => [
      resolve(baseDirectory, route.types),
      ...(route.runtime ? [resolve(baseDirectory, route.runtime)] : []),
    ]),
    ...(schemaOutDir ? [schemaOutDir] : []),
    ...(jsonTypes ? [jsonTypes] : []),
    ...(jsonRuntime ? [jsonRuntime] : []),
  ])
  let sharedResult: CodegenRenderResult<TypescriptSupportUse> | undefined
  const renderShared = (): CodegenRenderResult<TypescriptSupportUse> => {
    if (sharedResult) return sharedResult
    sharedResult = buildShared()
    return sharedResult
  }
  const buildShared = (): CodegenRenderResult<TypescriptSupportUse> => {
    try {
      if (!jsonTypes) return failure('JSON Schema runtime output requires a types destination')
      if (jsonRuntime === jsonTypes)
        return failure('JSON Schema types and runtime must use different module destinations')
      return {
        artifacts: [
          ...renderTypescriptJsonSchemaArtifacts(config, schemas, jsonTypes).map((artifact) => ({
            ...artifact,
            kind: 'types',
          })),
          ...(jsonRuntime
            ? renderTypescriptJsonSchemaRuntimeArtifacts(
                config,
                schemas,
                jsonTypes,
                jsonRuntime,
              ).map((artifact) => ({ ...artifact, kind: 'runtime' }))
            : []),
        ],
        diagnostics: [],
      }
    } catch (error) {
      if (!(
        error instanceof InvalidTypeMappingError || error instanceof UnsupportedJsonSchemaError
      ))
        throw error
      return failure(error.message)
    }
  }
  return {
    id: 'typescript',
    key: options.key,
    outputRoots: [...roots],
    routeQuery(path) {
      if (excluded(path)) return undefined
      const outputs = outputFor(path, routes, baseDirectory)
      return outputs ? { target: 'typescript', outputs } : undefined
    },
    routeExpression(path) {
      const outputs = outputFor(path, expressionRoutes, baseDirectory)
      return outputs ? { target: 'typescript', outputs, expressions: true } : undefined
    },
    renderExpressions(analyses, route) {
      const typesDirectory = outputPath(route.outputs, 'types')
      const runtimeDirectory = outputPath(route.outputs, 'runtime')
      if (resolve(typesDirectory) === resolve(runtimeDirectory))
        return failure('TypeScript types and runtime must use different module destinations')
      const root = runtimeRoot(route.outputs) ?? runtimeDirectory
      const evalRoot = evaluatorRootFor(root)
      const helper = join(supportDirectory(root), 'queryable.ts')
      try {
        const results = analyses.map((analysis) => {
          const types = join(typesDirectory, `${analysis.query.name}.ts`)
          const runtime = join(runtimeDirectory, `${analysis.query.name}.ts`)
          const rendered = renderTypescriptExpressionArtifacts(analysis, config, {
            catalog: options.catalog,
            nativeModuleSpecifier: schemaOutDir
              ? (schema, kind) =>
                  typescriptModuleSpecifier(
                    types,
                    join(
                      schemaOutDir,
                      typescriptSchemaDirectory(schema),
                      `${kind === 'domain' ? 'domains' : 'enums'}.ts`,
                    ),
                  )
              : undefined,
            typesModuleSpecifier: typescriptModuleSpecifier(runtime, types),
            typesQueryableModuleSpecifier: typescriptModuleSpecifier(types, helper),
            queryableModuleSpecifier: typescriptModuleSpecifier(runtime, helper),
            numericModuleSpecifier: typescriptModuleSpecifier(runtime, numericModule(evalRoot)),
            checkRustModuleSpecifier: typescriptModuleSpecifier(runtime, evaluatorEntry(evalRoot)),
            runtimeHelpersModuleSpecifier: typescriptModuleSpecifier(
              runtime,
              runtimeHelpersModule(root),
            ),
            // The root's evaluator holds every file's expressions, so an entry names its file.
            module: analysis.query.path.replace(/\.sql$/u, ''),
          })
          return {
            artifacts: [
              ...(rendered.types === null
                ? []
                : [{ kind: 'types', path: types, content: rendered.types }]),
              ...(rendered.runtime === null
                ? []
                : [{ kind: 'runtime', path: runtime, content: rendered.runtime }]),
            ],
            checkRust: rendered.checkRustParts
              ? {
                  parts: rendered.checkRustParts,
                  consumer: {
                    source: rendered.runtime ?? '',
                    prefix: evaluatorPrefix(runtime, evalRoot),
                  },
                }
              : null,
            checkModule: null,
            runtimeHelpers: rendered.runtimeHelpers,
            usesNumeric: rendered.usesNumeric,
            diagnostics: rendered.diagnostics,
          }
        })
        return {
          artifacts: results.flatMap((result) => result.artifacts),
          diagnostics: results.flatMap((result) => result.diagnostics),
          shared: analyses.length ? [supportUse(root, false, results)] : [],
        }
      } catch (error) {
        if (!(error instanceof InvalidTypeMappingError)) throw error
        return failure(error.message)
      }
    },
    renderQueries(analyses, route) {
      if (
        sharedJsonOutput &&
        renderShared().diagnostics.some((diagnostic) => diagnostic.severity === 'error')
      )
        return { artifacts: [], diagnostics: renderShared().diagnostics }
      const typesDirectory = outputPath(route.outputs, 'types')
      const runtimeDirectory = route.outputs.find((output) => output.kind === 'runtime')?.path
      const root = runtimeRoot(route.outputs)
      const configured = routes.find(
        (item) =>
          analyses[0]?.query.path === item.source ||
          analyses[0]?.query.path.startsWith(`${item.source}/`) ||
          item.source === '',
      )
      const jsonTypesDirectory =
        jsonTypes ??
        (configured
          ? resolve(baseDirectory, configured.types, 'jsonschemas')
          : join(typesDirectory, 'jsonschemas'))
      if (runtimeDirectory && resolve(typesDirectory) === resolve(runtimeDirectory))
        return failure('TypeScript types and runtime must use different module destinations')
      const helper = root ? join(supportDirectory(root), 'queryable.ts') : undefined
      try {
        const graphs = createTypescriptJsonSchemaGraphs(config, schemas)
        const locations = new Map(
          [...graphs.keys()].map((name) => [
            schemas[name]!,
            {
              name,
              pointers: new Map(
                typescriptJsonSchemaLocations(schemas[name]!).map((entry) => [
                  entry.schema,
                  entry.pointer,
                ]),
              ),
            },
          ]),
        )
        const check = (
          schema: JsonSchemaDocument,
          document: JsonSchemaDocument,
          value: ts.Expression,
          diagnostic: boolean,
        ) => {
          if (!jsonRuntime) return undefined
          const location = locations.get(document)
          const pointer = location?.pointers.get(schema)
          if (!location || pointer === undefined) return undefined
          const factory = ts.factory
          return factory.createCallExpression(
            factory.createPropertyAccessExpression(
              factory.createElementAccessExpression(
                factory.createElementAccessExpression(
                  factory.createPropertyAccessExpression(
                    factory.createIdentifier('_jsonSchemas'),
                    'jsonSchemaValidators',
                  ),
                  factory.createStringLiteral(location.name),
                ),
                factory.createStringLiteral(pointer),
              ),
              diagnostic ? 'validate' : 'is',
            ),
            undefined,
            [value],
          )
        }
        const jsonSchemaName = (alternative: JsonSchemaAlternative) => {
          const graph = graphs.get(alternative.schemaName)
          return graph?.declarations.find(
            (declaration) =>
              declaration.sourceSchema === alternative.schema &&
              (declaration.schema === alternative.document ||
                (typeof alternative.schema === 'object' &&
                  (alternative.schema['type'] === 'object' ||
                    alternative.schema['type'] === 'array'))),
          )?.name
        }
        const results = analyses.map((analysis) => {
          const types = join(typesDirectory, `${analysis.query.name}.ts`)
          const runtime = runtimeDirectory
            ? join(runtimeDirectory, `${analysis.query.name}.ts`)
            : undefined
          const rendered = renderTypescriptQueryArtifacts([analysis], config, schemas, {
            emitRuntime: !!runtime,
            catalog: options.catalog,
            ...(options.checkCases ? { checkCases: options.checkCases } : {}),
            nativeModuleSpecifier: schemaOutDir
              ? (schema, kind) =>
                  typescriptModuleSpecifier(
                    types,
                    join(
                      schemaOutDir,
                      typescriptSchemaDirectory(schema),
                      `${kind === 'domain' ? 'domains' : 'enums'}.ts`,
                    ),
                  )
              : undefined,
            jsonSchemasModuleSpecifier: typescriptModuleSpecifier(
              types,
              join(jsonTypesDirectory, 'index.ts'),
            ),
            typesModuleSpecifier: runtime ? typescriptModuleSpecifier(runtime, types) : undefined,
            // Every query shares one evaluator: the schema output's where configured, else the
            // root's own support directory.
            ...(runtime && root
              ? {
                  checkRustModuleSpecifier: typescriptModuleSpecifier(
                    runtime,
                    evaluatorEntry(evaluatorRootFor(root)),
                  ),
                  numericModuleSpecifier: typescriptModuleSpecifier(
                    runtime,
                    numericModule(evaluatorRootFor(root)),
                  ),
                  checksModuleSpecifier: typescriptModuleSpecifier(runtime, checksModule(root)),
                  runtimeHelpersModuleSpecifier: typescriptModuleSpecifier(
                    runtime,
                    runtimeHelpersModule(root),
                  ),
                }
              : {}),
            deferCheckRust: true,
            queryableModuleSpecifier:
              runtime && helper ? typescriptModuleSpecifier(runtime, helper) : undefined,
            jsonSchemaRuntimeModuleSpecifier:
              runtime && jsonRuntime
                ? typescriptModuleSpecifier(runtime, join(jsonRuntime, 'index.ts'))
                : undefined,
            jsonSchemaValidator(alternative) {
              const name = jsonSchemaName(alternative)
              return name ? `is${name}` : undefined
            },
            jsonSchemaValidation(alternative) {
              const name = jsonSchemaName(alternative)
              return name ? `validate${name}` : undefined
            },
            jsonSchemaPredicate(schema, document, value) {
              return check(schema, document, value, false)
            },
            jsonSchemaDiagnostic(schema, document, value) {
              return check(schema, document, value, true)
            },
          })
          return {
            artifacts: [
              ...(rendered.types === null
                ? []
                : [{ kind: 'types', path: types, content: rendered.types }]),
              ...(runtime && rendered.runtime !== null
                ? [{ kind: 'runtime', path: runtime, content: rendered.runtime }]
                : []),
            ],
            checkRust:
              runtime && root && rendered.checkRustParts
                ? {
                    parts: rendered.checkRustParts,
                    consumer: {
                      source: rendered.runtime ?? '',
                      prefix: evaluatorPrefix(runtime, evaluatorRootFor(root)),
                    },
                  }
                : null,
            checkModule: rendered.checkModule ?? null,
            runtimeHelpers: rendered.runtimeHelpers ?? [],
            usesNumeric: Boolean(runtime && rendered.usesNumeric),
            diagnostics: rendered.diagnostics,
          }
        })
        return {
          artifacts: [
            ...results.flatMap((result) => result.artifacts),
            ...(!sharedJsonOutput && !schemaOutDir && analyses.length
              ? renderTypescriptJsonSchemaArtifacts(config, schemas, jsonTypesDirectory).map(
                  (artifact) => ({ ...artifact, kind: 'types' }),
                )
              : []),
          ],
          diagnostics: results.flatMap((result) => result.diagnostics),
          shared:
            root && analyses.length
              ? [supportUse(root, Boolean(jsonRuntime && graphs.size), results)]
              : [],
        }
      } catch (error) {
        if (!(error instanceof InvalidTypeMappingError)) throw error
        return failure(error.message)
      }
    },
    ...(sharedJsonOutput ? { renderSupport: renderShared } : {}),
    // Each runtime output root's support modules, and one shared CHECK evaluator and numeric
    // module per evaluator root (the schema output where configured, else each runtime root).
    renderShared(uses) {
      type RuntimeUse = Extract<TypescriptSupportUse, { kind: 'runtime' }>
      const runtimeRoots = new Map<string, RuntimeUse[]>()
      for (const use of uses)
        if (use.kind === 'runtime')
          runtimeRoots.set(use.root, [...(runtimeRoots.get(use.root) ?? []), use])
      const evaluatorGroups = new Map<
        string,
        {
          kind: 'schema' | 'runtime'
          parts: CheckRustParts[]
          consumers: CheckTypescriptConsumer[]
          numeric: boolean
        }
      >()
      const groupFor = (root: string, kind: 'schema' | 'runtime') => {
        let group = evaluatorGroups.get(root)
        if (!group) {
          group = { kind, parts: [], consumers: [], numeric: false }
          evaluatorGroups.set(root, group)
        } else if (kind === 'schema') group.kind = 'schema'
        return group
      }
      for (const use of uses) {
        if (use.kind !== 'schema') continue
        const group = groupFor(use.root, 'schema')
        group.numeric ||= use.numeric
        if (use.checks) {
          group.parts.push(...use.checks.parts)
          group.consumers.push(...use.checks.consumers)
        }
      }
      const artifacts: { kind: string; path: string; content: string }[] = []
      const diagnostics: CodegenDiagnostic[] = []
      for (const [root, used] of runtimeRoots) {
        const support = supportDirectory(root)
        const evalRoot = evaluatorRootFor(root)
        const evalEntry = evaluatorEntry(evalRoot)
        const helper = join(support, 'queryable.ts')
        const numeric = used.some((use) => use.numeric)
        // The checks of what the root's queries write, once for all of them.
        const checkUses = used.flatMap((use) => use.checkModule)
        const checksPath = checksModule(root)
        const checksEvaluatorSpecifier = typescriptModuleSpecifier(checksPath, evalEntry)
        let shared: ReturnType<typeof renderTypescriptQueryChecksModule> | null = null
        try {
          shared =
            checkUses.length && options.catalog
              ? renderTypescriptQueryChecksModule(
                  config,
                  options.catalog,
                  checkUses,
                  checksEvaluatorSpecifier,
                )
              : null
        } catch (error) {
          if (!(error instanceof InvalidTypeMappingError)) throw error
          diagnostics.push(...failure(error.message).diagnostics)
          continue
        }
        if (shared?.kind === 'collision') {
          diagnostics.push(
            collision(
              `${shared.sources[0]} and ${shared.sources[1]} both generate the TypeScript name ${shared.name} in ${normalizePath(relative(baseDirectory, checksPath))}, the checks module of the queries`,
            ),
          )
          continue
        }
        // The helpers the root's files call, once for all of them.
        const helpersPath = runtimeHelpersModule(root)
        const helpersEvaluatorSpecifier = typescriptModuleSpecifier(helpersPath, evalEntry)
        const helperNames = new Set(used.flatMap((use) => use.runtimeHelpers))
        const helpers = helperNames.size
          ? renderTypescriptRuntimeHelpers(helperNames, {
              evaluator: helpersEvaluatorSpecifier,
              numeric: typescriptModuleSpecifier(helpersPath, numericModule(evalRoot)),
            })
          : null
        const group = groupFor(evalRoot, schemaOutDir === evalRoot ? 'schema' : 'runtime')
        group.numeric ||= numeric
        if (shared?.rustParts) {
          group.parts.push(shared.rustParts)
          group.consumers.push({
            source: shared.source,
            prefix: checksEvaluatorSpecifier.replace(/checks\.js$/u, ''),
          })
        }
        for (const use of used)
          if (use.checks) {
            group.parts.push(...use.checks.parts)
            group.consumers.push(...use.checks.consumers)
          }
        if (helpers)
          group.consumers.push({
            source: helpers,
            prefix: helpersEvaluatorSpecifier.replace(/checks\.js$/u, ''),
          })
        artifacts.push(
          {
            kind: 'runtime',
            path: helper,
            content: renderTypescriptQueryHelpers(
              jsonRuntime && used.some((use) => use.validation)
                ? typescriptModuleSpecifier(helper, join(jsonRuntime, 'pgsid', 'validation.ts'))
                : undefined,
            ),
          },
          ...(shared ? [{ kind: 'runtime', path: checksPath, content: shared.source }] : []),
          ...(helpers ? [{ kind: 'runtime', path: helpersPath, content: helpers }] : []),
        )
      }
      const parses = options.catalog ? checkRustParses(options.catalog) : undefined
      // The binding goes where the evaluator does. The runtime it names is the copy of the
      // package's settings type and version written beside it.
      const version = generatorVersion()
      const binding = {
        ...typescriptRuntimeIdentity(version),
        ...renderTypescriptBinding({
          version,
          settings: config.sql.codegen?.checks ?? {},
          runtime: { kind: 'copy' },
          members: bindingManifest().members,
        }),
      }
      for (const [evalRoot, group] of evaluatorGroups) {
        const support = supportDirectory(evalRoot)
        artifacts.push(
          ...Object.entries(binding).map(([path, content]) => ({
            kind: group.kind,
            path: join(support, path),
            content,
          })),
        )
        const consumers = [
          ...group.consumers,
          ...(group.numeric ? [{ source: typescriptNumericModule, prefix: './evaluator/' }] : []),
        ]
        // One evaluator for the root's checks, pruned to what its files and the numeric module
        // call.
        const evaluator = group.parts.length
          ? renderTypescriptEvaluator(group.parts, consumers, parses).map((artifact) => ({
              kind: group.kind,
              path: join(support, 'evaluator', artifact.path),
              content: artifact.content,
            }))
          : []
        artifacts.push(
          ...evaluator,
          // The numeric module, once any file reads a numeric, with an evaluator of its own only
          // where no check needs one.
          ...(group.numeric
            ? typescriptNumericArtifacts(!evaluator.length).map((artifact) => ({
                kind: group.kind,
                path: join(support, artifact.path),
                content: artifact.content,
              }))
            : []),
        )
      }
      return { artifacts, diagnostics }
    },
    ...(schemaOutDir
      ? {
          renderSchema(input): CodegenRenderResult<TypescriptSupportUse> {
            if (
              sharedJsonOutput &&
              renderShared().diagnostics.some((diagnostic) => diagnostic.severity === 'error')
            )
              return { artifacts: [], diagnostics: renderShared().diagnostics }
            const rendered = renderTypescriptSchemaArtifacts(
              input.catalog,
              config,
              schemas,
              schemaOutDir,
              {
                relations: input.relations,
                ...(input.domains ? { domains: input.domains } : {}),
                jsonSchemasDirectory: jsonTypes,
                emitJsonSchemaTypes: !sharedJsonOutput,
                deferEvaluator: true,
              },
            )
            return {
              artifacts: rendered.artifacts.map((artifact) => ({ ...artifact, kind: 'schema' })),
              diagnostics: rendered.diagnostics.map((diagnostic) => ({
                ...diagnostic,
                queryId: '<schema>',
              })),
              shared: rendered.evaluatorUse
                ? [
                    {
                      kind: 'schema',
                      root: schemaOutDir,
                      numeric: rendered.evaluatorUse.numeric,
                      checks: rendered.evaluatorUse.parts.length
                        ? {
                            parts: rendered.evaluatorUse.parts,
                            consumers: rendered.evaluatorUse.consumers,
                          }
                        : null,
                    },
                  ]
                : [],
            }
          },
        }
      : {}),
  }
}
// The specifier prefix under which a runtime file reaches its evaluator.
const evaluatorPrefix = (runtime: string, evalRoot: string): string =>
  typescriptModuleSpecifier(runtime, evaluatorEntry(evalRoot)).replace(/checks\.js$/u, '')
// A file's use of its root's support directory, from what each of its renders needs.
const supportUse = (
  root: string,
  validation: boolean,
  results: readonly {
    checkRust: { parts: CheckRustParts; consumer: CheckTypescriptConsumer } | null
    checkModule: TypescriptCheckModuleUse | null
    runtimeHelpers: readonly string[]
    usesNumeric: boolean
  }[],
): TypescriptSupportUse => {
  const checks = results.flatMap((result) => (result.checkRust ? [result.checkRust] : []))
  return {
    kind: 'runtime',
    root,
    validation,
    numeric: results.some((result) => result.usesNumeric),
    checkModule: results.flatMap((result) => (result.checkModule ? [result.checkModule] : [])),
    runtimeHelpers: [...new Set(results.flatMap((result) => result.runtimeHelpers))].sort(),
    checks: checks.length
      ? {
          parts: checks.map((item) => item.parts),
          consumers: checks.map((item) => item.consumer),
        }
      : null,
  }
}
const collision = (message: string): CodegenDiagnostic => ({
  code: 'generated-name-collision',
  severity: 'error',
  queryId: '<typescript>',
  message,
})
const failure = (message: string): CodegenRenderResult<TypescriptSupportUse> => ({
  artifacts: [],
  diagnostics: [
    { code: 'invalid-type-mapping', severity: 'error', queryId: '<typescript>', message },
  ],
})
const outputRoutes = (config: Config): OutputRoute[] =>
  Object.entries(config.sql.codegen?.typescript?.queries.out ?? {})
    .map(([source, output]) => ({
      source: normalizePath(source).replace(/^\.$|\/$/gu, ''),
      types: typeof output === 'string' ? output : output.types,
      runtime: typeof output === 'string' ? undefined : output.runtime,
    }))
    .sort((left, right) => right.source.length - left.source.length)
const expressionOutputRoutes = (config: Config): OutputRoute[] =>
  Object.entries(config.sql.codegen?.typescript?.expressions.out ?? {})
    .map(([source, output]) => ({
      source: normalizePath(source).replace(/^\.$|\/$/gu, ''),
      types: output.types,
      runtime: output.runtime,
    }))
    .sort((left, right) => right.source.length - left.source.length)
const routeFor = (path: string, routes: readonly OutputRoute[]): OutputRoute | undefined =>
  routes.find(({ source }) => source === '' || path === source || path.startsWith(`${source}/`))
const outputFor = (
  path: string,
  routes: readonly OutputRoute[],
  baseDirectory: string,
): CodegenRouteOutput[] | undefined => {
  const route = routeFor(path, routes)
  if (!route) return undefined
  const tail =
    route.source === ''
      ? path
      : path === route.source
        ? posix.basename(path)
        : path.slice(route.source.length + 1)
  const outputTail = tail.endsWith('.sql') ? tail.slice(0, -4) : tail
  return [
    { kind: 'types', path: resolve(baseDirectory, normalizePath(route.types), outputTail) },
    ...(route.runtime
      ? [
          {
            kind: 'runtime',
            path: resolve(baseDirectory, normalizePath(route.runtime), outputTail),
            root: resolve(baseDirectory, normalizePath(route.runtime)),
          },
        ]
      : []),
  ]
}
// The runtime output root of a route, whose support directory its runtime modules import.
const runtimeRoot = (outputs: readonly CodegenRouteOutput[]): string | undefined => {
  const runtime = outputs.find((output) => output.kind === 'runtime')
  return runtime && (runtime.root ?? runtime.path)
}
const outputPath = (outputs: readonly CodegenOutput[], kind: string): string => {
  const path = outputs.find((output) => output.kind === kind)?.path
  if (!path) throw new Error(`TypeScript codegen route has no ${JSON.stringify(kind)} output`)
  return path
}
const normalizePath = (path: string): string => {
  const normalized = sep === '/' ? path : path.replaceAll(sep, '/')
  return isAbsolute(normalized) ? normalized : posix.normalize(normalized).replace(/^\.\//u, '')
}
