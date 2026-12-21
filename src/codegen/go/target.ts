import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, posix, resolve, sep, relative, join } from 'node:path'
import picomatch from 'picomatch'
import type { CatalogSnapshot } from '../../catalog/types.js'
import type { Config, JsonSchemaDocument } from '../../config/schema.js'
import type {
  CodegenDiagnostic,
  CodegenOutput,
  CodegenRenderResult,
  CodegenTarget,
} from '../target.js'
import {
  goEvaluatorLocation,
  renderGoEvaluators,
  type GoEvaluatorUse,
  type GoValuePackage,
} from './evaluator.js'
import { normalizeQueryName } from '../../query-file.js'
import {
  goPackageName,
  goName,
  assertUniqueGoNames,
  assertUniqueGoPackageNames,
  GeneratedGoNameCollisionError,
} from './names.js'
import { goJsonSchemaBindings } from './json-schema-bindings.js'
import { renderGoValidation } from './json-schema-validation.js'
import {
  goRegisteredTypeNames,
  goRegisterRuntimeFile,
  renderGoExecutorBundle,
  renderGoExecutorInterface,
} from './executor.js'
import { renderGoQueryArtifacts } from './query.js'
import { renderGoExpressionPackage } from './expression.js'
import {
  goNullsImportPath,
  goNullsOutDir,
  usesGoNullStructs,
  goValueArtifacts,
  goJsonNulls,
  goArrayRuntimeFile,
  goCheckReadingDirectory,
  goCheckReadingImportPath,
} from './nulls.js'
import { goBindingArtifacts } from './binding.js'
import {
  goJsonSchemasOutDir,
  referencedGoJsonSchemas,
  renderGoJsonSchemaArtifacts,
  runtimeGoJsonSchemas,
  goJsonSchemasImportPath,
} from './jsonschemas.js'
import {
  createGoTypeContext,
  localGoTypeContext,
  type GoTypeContext,
  type GoValueTypes,
} from './type-mapping.js'
import {
  goValueTypesUse,
  renderGoSchemaArtifacts,
  renderGoValueTypes,
  type GoValueTypesUse,
} from './schema.js'
import { renderGoSchemaCheckArtifacts } from './sql/catalog-checks.js'
import { checkTriggerWarning } from '../shared/check-trigger-warning.js'
import { InvalidTypeMappingError } from '../shared/invalid-type-mapping.js'

export interface CreateGoCodegenTargetOptions {
  baseDirectory: string
  key: string
  catalog?: CatalogSnapshot
}

// What a Go render leaves for the files written once for all renders.
type GoSharedPart = GoEvaluatorUse | GoValueTypesUse

interface OutputRoute {
  source: string
  output: string
  importPath?: string
}

export function createGoCodegenTarget(
  config: Config,
  schemas: Readonly<Record<string, JsonSchemaDocument>>,
  options: CreateGoCodegenTargetOptions,
): CodegenTarget<GoSharedPart> | undefined {
  const target = config.sql.codegen?.go
  if (!target) return undefined
  const baseDirectory = resolve(options.baseDirectory)
  const excluded = picomatch(target.queries.exclude, { dot: true })
  const routes = outputRoutes(config)
  const expressionRoutes = expressionOutputRoutes(config)
  const schemaOutDir = target.schema ? resolve(baseDirectory, target.schema.outDir) : undefined
  const roots = outputRoots(config, baseDirectory)
  const manifests = new Set<string>()
  const jsonOutDir =
    schemaOutDir && referencedGoJsonSchemas(config).length
      ? goJsonSchemasOutDir(schemaOutDir)
      : undefined
  const schemaModule = schemaOutDir
    ? (target.schema?.importPath ?? findGoImportPath(schemaOutDir, manifests))
    : undefined
  const schemaImportPath = typeof schemaModule === 'string' ? schemaModule : undefined
  // Why the schema output has no import path; every render that names its packages reports it.
  const schemaUnresolved = typeof schemaModule === 'object' ? schemaModule : undefined
  const typeContext = schemaImportPath
    ? createGoTypeContext(schemaImportPath, config, options.catalog)
    : undefined

  const helpers = new Map<string, { path: string; importPath: string }>()
  // A query output root whose helpers have no import path to be named by, with the reason.
  const unresolved = new Map<string, UnresolvedImportPath>()
  for (const route of routes) {
    const root = resolve(baseDirectory, route.output)
    const found = route.importPath ?? findGoImportPath(root, manifests)
    if (typeof found !== 'string') {
      unresolved.set(root, found)
      continue
    }
    const importPath = `${found.replace(/\/$/u, '')}/pgsid/pgx`
    const previous = helpers.get(root)
    if (previous && previous.importPath !== importPath)
      unresolved.set(root, {
        directory: root,
        missing: 'Go query outputs in this directory have conflicting import paths',
      })
    helpers.set(root, { path: join(root, 'pgsid', 'pgx', 'db.go'), importPath })
  }
  for (const root of unresolved.keys()) helpers.delete(root)
  // Reported at the output whose import path is unknown, by every render that names its packages.
  const unresolvedDiagnostic = (problem: UnresolvedImportPath): CodegenDiagnostic => ({
    code: 'go-import-path',
    severity: 'error',
    queryId: displayPath(baseDirectory, problem.directory),
    message: problem.missing,
  })

  for (const route of expressionRoutes) roots.push(resolve(baseDirectory, route.output))

  const queryRoute = (path: string): OutputRoute =>
    routes.find(
      (route) =>
        route.source === '' || path === route.source || path.startsWith(`${route.source}/`),
    )!

  // Null where the module the output lies in is unknown.
  const importPathOf = (route: OutputRoute): string | null => {
    const importPath =
      route.importPath ?? findGoImportPath(resolve(baseDirectory, route.output), manifests)
    return typeof importPath === 'string' ? importPath.replace(/\/$/u, '') : null
  }

  // The schema's value package serves every output; without a schema each query or expression
  // output has its own. An output whose import path is unknown fails where it is rendered.
  const valuePackages: GoValuePackage[] = schemaOutDir
    ? schemaImportPath === undefined
      ? []
      : [
          {
            directory: goNullsOutDir(schemaOutDir),
            importPath: goNullsImportPath(schemaImportPath),
            module: goModuleDirectory(schemaOutDir, manifests),
          },
        ]
    : [...routes, ...expressionRoutes].flatMap((route) => {
        const root = resolve(baseDirectory, route.output)
        const importPath = importPathOf(route)
        return importPath === null
          ? []
          : [
              {
                directory: join(root, 'pgsid'),
                importPath: `${importPath}/pgsid`,
                module: goModuleDirectory(root, manifests),
              },
            ]
      })

  // Without a schema output the value package of each output declares the catalog's enums and
  // composites that the output names, so that a query, a CHECK input and an expression there take
  // one type for each; a render collects the ones it names.
  const valueTypes = (): GoValueTypes | undefined =>
    !schemaOutDir &&
    options.catalog &&
    (options.catalog.enums.length || options.catalog.compositeTypes.length)
      ? {
          enums: options.catalog.enums,
          composites: options.catalog.compositeTypes,
          named: new Set(),
        }
      : undefined

  // The type context a query helper's CHECK inputs are declared in: the schema's, else the value
  // package beside the helpers, which the queries' own values come from.
  const helperCheckContext = (
    helper: { importPath: string },
    types: GoValueTypes | undefined,
  ): GoTypeContext =>
    typeContext ?? {
      importPath: helper.importPath,
      nullsImportPath: helper.importPath.replace(/\/pgx$/u, ''),
      ...(options.catalog ? { baseDomains: options.catalog.domains } : {}),
      ...(types ? { valueTypes: types } : {}),
    }

  const built: CodegenTarget<GoSharedPart> = {
    id: 'go',
    key: JSON.stringify([
      options.key,
      typeContext,
      schemaUnresolved,
      [...helpers],
      [...unresolved],
      valuePackages,
      expressionRoutes.map(importPathOf),
    ]),
    outputRoots: roots,
    get manifests() {
      return [...manifests]
    },
    routeQuery(path) {
      if (excluded(path)) return undefined
      const output = outputFor(path, routes, baseDirectory)
      return output ? { target: 'go', outputs: [output] } : undefined
    },
    routeExpression(path) {
      const output = outputFor(path, expressionRoutes, baseDirectory)
      return output ? { target: 'go', outputs: [output], expressions: true } : undefined
    },
    renderExpressions(analyses, route) {
      const directory = outputPath(route.outputs)
      const queryId = analyses[0]?.query.id ?? '<expressions>'
      try {
        const configured = expressionRoutes.find(
          (item) =>
            item.source === '' ||
            analyses[0]?.query.path === item.source ||
            analyses[0]?.query.path.startsWith(`${item.source}/`),
        )!
        const root = resolve(baseDirectory, configured.output)
        const found = configured.importPath ?? findGoImportPath(root, manifests)
        if (typeof found !== 'string')
          return { artifacts: [], diagnostics: [unresolvedDiagnostic(found)] }
        if (schemaUnresolved !== undefined)
          return { artifacts: [], diagnostics: [unresolvedDiagnostic(schemaUnresolved)] }
        const rootImportPath = found.replace(/\/$/u, '')
        const tail = relative(root, directory).split(sep).join('/')
        const importPath = tail ? `${rootImportPath}/${tail}` : rootImportPath
        // Without a schema output the value package sits under the expressions' own root, as a
        // query root's does.
        const valueDirectory = schemaOutDir ? goNullsOutDir(schemaOutDir) : join(root, 'pgsid')
        // An expression package may not lie in a package pgsid writes beside it.
        const reserved = [
          valueDirectory,
          ...[...helpers.values()].flatMap((helper) => [
            dirname(dirname(helper.path)),
            goCheckReadingDirectory(helper.path),
          ]),
        ].find((namespace) => within(namespace, directory))
        if (reserved)
          return {
            artifacts: [],
            diagnostics: [
              {
                code: 'reserved-output-path',
                severity: 'error',
                queryId,
                message: `Go expression output ${directory} occupies the reserved generated namespace ${reserved}`,
              },
            ],
          }
        const valueImportPath = schemaImportPath
          ? goNullsImportPath(schemaImportPath)
          : `${rootImportPath}/pgsid`
        const localContext = createGoTypeContext(rootImportPath, config)
        const outsideContext = usesGoNullStructs(config)
          ? localContext
          : localGoTypeContext(localContext)
        // Without a schema output a domain is written as its base type, as a query's is, and the
        // value package declares the enums and composites the package names.
        const types = valueTypes()
        const rendered = renderGoExpressionPackage(
          analyses,
          config,
          schemaOutDir ? options.catalog : undefined,
          {
            packageName: target.package ?? goPackageName(basename(directory)),
            importPath,
            valueImportPath,
            evaluator: goEvaluatorLocation(valueDirectory, valuePackages),
            context:
              typeContext ??
              (outsideContext && options.catalog
                ? {
                    ...outsideContext,
                    baseDomains: options.catalog.domains,
                    ...(types ? { valueTypes: types } : {}),
                  }
                : outsideContext),
          },
        )
        // The schema writes the null wrappers where it exists; otherwise the value package
        // beside the expressions holds them.
        const values = rendered.files.length
          ? goValueArtifacts(
              valueDirectory,
              rendered.values,
              valueImportPath,
              !schemaOutDir && usesGoNullStructs(config),
              rendered.failures,
            )
          : []
        return {
          artifacts: [
            ...rendered.files.map((file) => ({
              kind: 'types',
              path: join(directory, file.path),
              content: file.content,
            })),
            ...values.map((artifact) => ({ kind: 'helpers' as const, ...artifact })),
          ],
          diagnostics: rendered.diagnostics,
          shared: [
            ...(rendered.evaluatorUse
              ? [
                  {
                    ...rendered.evaluatorUse,
                    checks: {
                      ...rendered.evaluatorUse.checks,
                      path: join(directory, rendered.evaluatorUse.checks.path),
                    },
                  },
                ]
              : []),
            ...(types && rendered.files.length
              ? [goValueTypesUse(valueDirectory, valueImportPath, types, values)]
              : []),
          ],
        }
      } catch (error) {
        if (!(error instanceof InvalidTypeMappingError)) throw error
        return {
          artifacts: [],
          diagnostics: [
            {
              code: 'invalid-type-mapping',
              severity: 'error' as const,
              queryId,
              message: error.message,
            },
          ],
        }
      }
    },
    ...(helpers.size || unresolved.size
      ? {
          renderSupport() {
            const problems = [
              ...(schemaUnresolved === undefined ? [] : [schemaUnresolved]),
              ...unresolved.values(),
            ]
            if (problems.length)
              return {
                artifacts: [],
                diagnostics: problems.map(unresolvedDiagnostic),
              }
            try {
              const shared: GoSharedPart[] = []
              return {
                shared,
                artifacts: [...helpers.values()].flatMap((helper) => {
                  const types = valueTypes()
                  const checkContext = helperCheckContext(helper, types)
                  // The checks' results name the value package: the schema's where it exists,
                  // else the one above the helpers.
                  const valueDirectory = schemaOutDir
                    ? goNullsOutDir(schemaOutDir)
                    : dirname(dirname(helper.path))
                  const valueImportPath = schemaImportPath
                    ? goNullsImportPath(schemaImportPath)
                    : helper.importPath.replace(/\/pgx$/u, '')
                  const evaluator = goEvaluatorLocation(valueDirectory, valuePackages)
                  // The checks the output's statements read their parameters and rows through,
                  // which only the output's own packages import.
                  const checkDirectory = goCheckReadingDirectory(helper.path)
                  const checkImportPath = goCheckReadingImportPath(helper.importPath)
                  const checkSupport = options.catalog
                    ? renderGoSchemaCheckArtifacts(
                        options.catalog.tables,
                        'pgsidcheck',
                        options.catalog.domains,
                        options.catalog.domains,
                        options.catalog,
                        config,
                        checkContext,
                        checkImportPath,
                        false,
                        [],
                        valueImportPath,
                        evaluator.importPath,
                        true,
                      )
                    : { checks: '', parts: null, values: new Set<string>(), names: [] }
                  assertUniqueGoPackageNames(
                    checkSupport.names,
                    displayPath(baseDirectory, checkDirectory),
                  )
                  const values = goValueArtifacts(
                    valueDirectory,
                    checkSupport.values,
                    valueImportPath,
                    !schemaOutDir && usesGoNullStructs(config),
                  )
                  if (types)
                    shared.push(goValueTypesUse(valueDirectory, valueImportPath, types, values))
                  if (checkSupport.parts)
                    shared.push({
                      kind: 'evaluator',
                      location: evaluator,
                      checks: {
                        path: join(checkDirectory, 'evaluator', 'checks.go'),
                        parts: checkSupport.parts,
                      },
                      sources: [checkSupport.checks],
                    })
                  return [
                    {
                      kind: 'helpers',
                      path: helper.path,
                      content: renderGoExecutorInterface(
                        options.catalog,
                        target.nulls === 'structs',
                      ),
                    },
                    ...(goRegisteredTypeNames(options.catalog).length
                      ? [
                          {
                            kind: 'helpers' as const,
                            path: join(dirname(helper.path), 'register.go'),
                            content: goRegisterRuntimeFile(),
                          },
                        ]
                      : []),
                    ...(checkSupport.checks
                      ? [
                          {
                            kind: 'helpers' as const,
                            path: join(checkDirectory, 'checks.go'),
                            content: checkSupport.checks,
                          },
                        ]
                      : []),
                    // Dimensions a query declares beside its name need these as much as a
                    // column mapping's do, and support files are rendered without the queries.
                    {
                      kind: 'helpers' as const,
                      path: join(dirname(helper.path), 'array.go'),
                      content: goArrayRuntimeFile('pgsidpgx'),
                    },
                    ...(Object.values(goJsonSchemaBindings(config, schemas).columns).some(
                      (binding) => binding.runtimeValidation,
                    )
                      ? [
                          {
                            kind: 'helpers',
                            path: join(dirname(helper.path), 'validation.go'),
                            content: renderGoValidation(
                              schemaImportPath
                                ? `${goJsonSchemasImportPath(schemaImportPath)}/pgsid`
                                : `${helper.importPath.replace(/\/pgsid\/pgx$/u, '')}/jsonschemas/pgsid`,
                            ),
                          },
                        ]
                      : []),
                    ...values.map((artifact) => ({ kind: 'helpers' as const, ...artifact })),
                    ...(!schemaOutDir
                      ? renderGoJsonSchemaArtifacts(
                          referencedGoJsonSchemas(config),
                          schemas,
                          join(dirname(dirname(dirname(helper.path))), 'jsonschemas'),
                          {
                            nulls: goJsonNulls(config),
                            nullsImportPath: helper.importPath.replace(/\/pgx$/u, ''),
                            validationNames: runtimeGoJsonSchemas(config),
                            validationImportPath: `${helper.importPath.replace(/\/pgsid\/pgx$/u, '')}/jsonschemas/pgsid`,
                          },
                        ).map((item) => ({ ...item, kind: 'helpers' }))
                      : []),
                  ]
                }),
                diagnostics:
                  !schemaOutDir && options.catalog
                    ? options.catalog.tables.flatMap((table) => {
                        const message = checkTriggerWarning(table)
                        return message
                          ? [
                              {
                                code: 'check-before-trigger',
                                severity: 'warning' as const,
                                queryId: '<helpers>',
                                message,
                              },
                            ]
                          : []
                      })
                    : [],
              }
            } catch (error) {
              if (!(
                error instanceof GeneratedGoNameCollisionError ||
                error instanceof InvalidTypeMappingError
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
                    queryId: '<helpers>',
                    message: error.message,
                  },
                ],
              }
            }
          },
        }
      : {}),
    renderQueries(analyses, route) {
      const directory = outputPath(route.outputs)
      const reserved = [...helpers.values()]
        .flatMap((helper) => [dirname(dirname(helper.path)), goCheckReadingDirectory(helper.path)])
        .concat(jsonOutDir ? [jsonOutDir] : [])
        .concat(schemaOutDir ? [goNullsOutDir(schemaOutDir)] : [])
        .concat(
          !schemaOutDir && referencedGoJsonSchemas(config).length
            ? [...helpers.values()].map((helper) =>
                join(dirname(dirname(dirname(helper.path))), 'jsonschemas'),
              )
            : [],
        )
        .find((namespace) => within(namespace, directory))
      if (reserved) {
        return {
          artifacts: [],
          diagnostics: [
            {
              code: 'reserved-output-path',
              severity: 'error',
              queryId: analyses[0]?.query.id ?? '<queries>',
              message: `Go query output ${directory} occupies the reserved generated namespace ${reserved}`,
            },
          ],
        }
      }
      try {
        assertUniqueGoNames(
          analyses.map((analysis) => ({
            source: analysis.query.name,
            generated: goName(analysis.query.name),
          })),
          'query',
        )
      } catch (error) {
        if (!(error instanceof GeneratedGoNameCollisionError)) throw error
        return {
          artifacts: [],
          diagnostics: [
            {
              code: 'generated-name-collision',
              severity: 'error',
              queryId: analyses[0]?.query.id ?? '<queries>',
              message: error.message,
            },
          ],
        }
      }
      const helperRoot = [...helpers.keys(), ...unresolved.keys()]
        .filter((root) => {
          const tail = relative(root, directory)
          return tail === '' || (tail !== '..' && !tail.startsWith(`..${sep}`) && !isAbsolute(tail))
        })
        .sort((left, right) => right.length - left.length)[0]
      // The executor is named by the helpers of the root the queries are routed to.
      const routeRoot = analyses.length
        ? resolve(baseDirectory, queryRoute(analyses[0]!.query.path).output)
        : undefined
      const problem =
        [helperRoot, routeRoot]
          .map((root) => (root === undefined ? undefined : unresolved.get(root)))
          .find((found) => found !== undefined) ?? schemaUnresolved
      if (problem !== undefined)
        return { artifacts: [], diagnostics: [unresolvedDiagnostic(problem)] }
      const helper = helperRoot === undefined ? undefined : helpers.get(helperRoot)
      const helperContext = helper
        ? createGoTypeContext(helper.importPath.replace(/\/pgsid\/pgx$/u, ''), config)
        : undefined
      const outsideContext =
        usesGoNullStructs(config) || referencedGoJsonSchemas(config).length > 0
          ? helperContext
          : localGoTypeContext(helperContext)
      const types = helper ? valueTypes() : undefined
      const queryContext =
        typeContext ??
        (outsideContext && options.catalog
          ? {
              ...outsideContext,
              baseDomains: options.catalog.domains,
              ...(types ? { valueTypes: types } : {}),
            }
          : outsideContext)
      const results = analyses.map((analysis) => {
        const rendered = renderGoQueryArtifacts(
          [analysis],
          config,
          schemas,
          schemaOutDir ? options.catalog : undefined,
          target.package ?? goPackageName(basename(directory)),
          queryContext,
          {
            executor: true,
            helperImportPath: helper?.importPath,
            checkCatalog: options.catalog,
            checkContext: helper && helperCheckContext(helper, types),
          },
        )
        return {
          values: rendered.values,
          artifacts: rendered.types
            ? [
                {
                  kind: 'types',
                  path: join(directory, `${normalizeQueryName(analysis.query.name)}.go`),
                  content: rendered.types,
                },
              ]
            : [],
          diagnostics: rendered.diagnostics,
        }
      })
      const valueDirectory = schemaOutDir
        ? goNullsOutDir(schemaOutDir)
        : helper && dirname(dirname(helper.path))
      const valueImportPath = schemaImportPath
        ? goNullsImportPath(schemaImportPath)
        : helper?.importPath.replace(/\/pgx$/u, '')
      const values = valueDirectory
        ? goValueArtifacts(
            valueDirectory,
            new Set(results.flatMap((result) => [...result.values])),
            valueImportPath!,
          )
        : []
      return {
        shared:
          types && valueDirectory
            ? [goValueTypesUse(valueDirectory, valueImportPath!, types, values)]
            : [],
        artifacts: [
          ...results.flatMap((result) => result.artifacts),
          ...values.map((artifact) => ({ kind: 'helpers' as const, ...artifact })),
          ...(analyses.length
            ? [
                {
                  kind: 'executor',
                  path: join(directory, 'queries.go'),
                  content: renderGoExecutorBundle(
                    target.package ?? goPackageName(basename(directory)),
                    helpers.get(routeRoot!)!.importPath,
                    target.nulls === 'structs',
                  ),
                },
              ]
            : []),
        ],
        diagnostics: results.flatMap((result) => result.diagnostics),
      }
    },
    renderShared(uses) {
      const evaluators = uses.filter((use) => use.kind === 'evaluator')
      const valueUses = uses.filter((use) => use.kind === 'value-types')
      const types =
        options.catalog && valueUses.length
          ? renderGoValueTypes(valueUses, options.catalog, config)
          : ({ kind: 'rendered', files: [] } as const)
      if (types.kind === 'failed')
        return {
          artifacts: [],
          diagnostics: types.failures.map((failure) => ({
            code: failure.code,
            severity: 'error' as const,
            queryId: displayPath(baseDirectory, failure.directory),
            message: failure.message,
          })),
        }
      return {
        artifacts: [...renderGoEvaluators(evaluators), ...types.files].map((file) => ({
          kind: 'helpers',
          ...file,
        })),
        diagnostics: [],
      }
    },
    ...(schemaOutDir
      ? {
          renderSchema(input): CodegenRenderResult<GoSharedPart> {
            if (schemaImportPath === undefined)
              return {
                artifacts: [],
                diagnostics: [unresolvedDiagnostic(schemaUnresolved!)],
              }
            const rendered = renderGoSchemaArtifacts(
              input.catalog,
              config,
              schemas,
              schemaOutDir,
              schemaImportPath,
              input.relations,
              goEvaluatorLocation(goNullsOutDir(schemaOutDir), valuePackages),
            )
            return {
              shared: rendered.evaluatorUses ?? [],
              artifacts: rendered.artifacts.map((artifact) => ({
                ...artifact,
                kind: 'schema',
              })),
              diagnostics: rendered.diagnostics.map((diagnostic) => ({
                ...diagnostic,
                queryId: '<schema>',
              })),
            }
          },
        }
      : {}),
  }
  // The binding, in each value package's directory, with the runtime's settings type and version
  // beside it in a package of their own: the value package also declares a project's types, whose
  // names the runtime's would meet there. A target that writes no package writes no binding.
  const support = built.renderSupport?.bind(built)
  if (support || schemaOutDir)
    built.renderSupport = () => {
      const rendered = support?.() ?? { artifacts: [], diagnostics: [] }
      if (rendered.diagnostics.some((diagnostic) => diagnostic.severity === 'error'))
        return rendered
      const written = new Set(rendered.artifacts.map((artifact) => artifact.path))
      return {
        ...rendered,
        artifacts: [
          ...rendered.artifacts,
          ...valuePackages
            .flatMap(({ directory, importPath }) =>
              goBindingArtifacts(directory, importPath, config.sql.codegen?.checks ?? {}),
            )
            .filter((file) => !written.has(file.path))
            .map((file) => ({ kind: 'helpers', ...file })),
        ],
      }
    }
  return built
}

// Whether a directory is the namespace or lies beneath it.
const within = (namespace: string, directory: string): boolean => {
  const tail = relative(namespace, directory)
  return tail === '' || (tail !== '..' && !tail.startsWith(`..${sep}`) && !isAbsolute(tail))
}

const outputRoutes = (config: Config): OutputRoute[] =>
  Object.entries(config.sql.codegen?.go?.queries.out ?? {})
    .map(([source, output]) => ({
      source: normalizePath(source).replace(/^\.$|\/$/gu, ''),
      output: typeof output === 'string' ? output : output.outDir,
      importPath: typeof output === 'string' ? undefined : output.importPath,
    }))
    .sort((left, right) => right.source.length - left.source.length)

const expressionOutputRoutes = (config: Config): OutputRoute[] =>
  Object.entries(config.sql.codegen?.go?.expressions.out ?? {})
    .map(([source, output]) => ({
      source: normalizePath(source).replace(/^\.$|\/$/gu, ''),
      output: typeof output === 'string' ? output : output.outDir,
      importPath: typeof output === 'string' ? undefined : output.importPath,
    }))
    .sort((left, right) => right.source.length - left.source.length)

const outputFor = (
  path: string,
  routes: readonly OutputRoute[],
  baseDirectory: string,
): CodegenOutput | undefined => {
  const route = routes.find(
    ({ source }) => source === '' || path === source || path.startsWith(`${source}/`),
  )
  if (!route) return undefined
  const tail =
    route.source === ''
      ? path
      : path === route.source
        ? posix.basename(path)
        : path.slice(route.source.length + 1)
  const outputTail = tail.endsWith('.sql') ? tail.slice(0, -4) : tail
  return { kind: 'types', path: resolve(baseDirectory, normalizePath(route.output), outputTail) }
}

const outputPath = (outputs: readonly CodegenOutput[]): string => {
  const path = outputs.find((output) => output.kind === 'types')?.path
  if (!path) throw new Error('Go codegen route has no types output')
  return path
}

const outputRoots = (config: Config, baseDirectory: string): string[] => {
  const target = config.sql.codegen?.go
  if (!target) return []
  const roots = new Set<string>()
  if (target.schema) roots.add(resolve(baseDirectory, target.schema.outDir))
  for (const output of Object.values(target.queries.out)) {
    roots.add(resolve(baseDirectory, typeof output === 'string' ? output : output.outDir))
  }
  return [...roots]
}

// An output directory as a diagnostic locates it: relative to the project where it lies inside it.
const displayPath = (baseDirectory: string, path: string): string => {
  const local = relative(baseDirectory, path)
  const shown = local === '' || local.startsWith('..') || isAbsolute(local) ? path : local
  return sep === '/' ? shown : shown.replaceAll(sep, '/')
}

const normalizePath = (path: string): string => {
  const normalized = sep === '/' ? path : path.replaceAll(sep, '/')
  return isAbsolute(normalized) ? normalized : posix.normalize(normalized).replace(/^\.\//u, '')
}

// The directory of the module an output belongs to, which the nearest go.mod decides. Each go.mod
// looked for goes into `looked`, found or not.
const goModuleDirectory = (outputDirectory: string, looked: Set<string>): string | undefined => {
  for (let directory = outputDirectory; ; directory = dirname(directory)) {
    const manifest = join(directory, 'go.mod')
    looked.add(manifest)
    if (existsSync(manifest)) return directory
    if (dirname(directory) === directory) return undefined
  }
}

interface UnresolvedImportPath {
  readonly directory: string
  readonly missing: string
}

// An output's import path, from the module the nearest go.mod declares; where there is none to
// read, why.
const findGoImportPath = (
  outputDirectory: string,
  looked: Set<string>,
): string | UnresolvedImportPath => {
  const directory = goModuleDirectory(outputDirectory, looked)
  if (directory === undefined)
    return {
      directory: outputDirectory,
      missing:
        'No go.mod encloses this Go output, so its import path is unknown: add a go.mod or set importPath on the output',
    }
  const file = join(directory, 'go.mod')
  const source = readFileSync(file, 'utf8')
  const module = /^\s*module\s+(?:"([^"\n]+)"|([^\s]+))/mu.exec(source)
  const modulePath = module?.[1] ?? module?.[2]
  if (!modulePath)
    return { directory: outputDirectory, missing: `Cannot read a module path from ${file}` }
  const tail = relative(directory, outputDirectory).split(sep).join('/')
  return tail ? `${modulePath}/${tail}` : modulePath
}
