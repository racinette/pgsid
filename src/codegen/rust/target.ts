import { unreadCasesCode, unreadCasesMessages } from '../shared/unread-cases.js'
import { domainSet } from '../shared/literal-sets.js'
import { existsSync } from 'node:fs'
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path'
import picomatch from 'picomatch'
import type { CatalogSnapshot } from '../../catalog/types.js'
import type { Config } from '../../config/schema.js'
import type { CheckCaseCatalog } from '../../query/types.js'
import type { CodegenOutput, CodegenRenderResult, CodegenTarget } from '../target.js'
import { normalizeQueryName } from '../../query-file.js'
import { renderRustExpressionModule } from './expression.js'
import { renderRustQueryModule, rustDimensionUnions, rustParameterReads } from './query.js'
import { GeneratedRustNameCollisionError } from './names.js'
import { renderRustSchemaArtifacts } from './schema.js'
import { UnsupportedRustTypeError } from './type-mapping.js'
import { externalTypeReports, usedExternalTypes } from '../shared/external-types.js'
import { uncheckedDomainMessages } from '../shared/domain-constructors.js'
import { uncheckedRangeMessage, uncheckedRangeTypes } from '../shared/range-support.js'

export interface CreateRustCodegenTargetOptions {
  baseDirectory: string
  key: string
  catalog?: CatalogSnapshot
  // The analysis catalog, which tells the columns of a table's CHECK input that hold literals.
  checkCases?: CheckCaseCatalog
}

interface OutputRoute {
  source: string
  output: string
}

export function createRustCodegenTarget(
  config: Config,
  options: CreateRustCodegenTargetOptions,
): CodegenTarget | undefined {
  const target = config.sql.codegen?.rust
  if (!target) return undefined
  const baseDirectory = resolve(options.baseDirectory)
  const schemaOutDir = target.schema ? resolve(baseDirectory, target.schema.outDir) : undefined
  const excluded = picomatch(target.queries.exclude, { dot: true })
  const routes = Object.entries(target.queries.out)
    .map(([source, output]) => ({
      source: normalizePath(source).replace(/^\.$|\/$/gu, ''),
      output,
    }))
    .sort((left, right) => right.source.length - left.source.length)
  const expressionRoutes = Object.entries(target.expressions.out)
    .map(([source, output]) => ({
      source: normalizePath(source).replace(/^\.$|\/$/gu, ''),
      output,
    }))
    .sort((left, right) => right.source.length - left.source.length)
  const queries = routes.length > 0 || expressionRoutes.length > 0
  const error = (queryId: string, message: string): CodegenRenderResult => ({
    artifacts: [],
    diagnostics: [{ code: 'rust-codegen', severity: 'error', queryId, message }],
  })
  const manifests = new Set<string>()
  const root: string[] | Error | undefined = schemaOutDir
    ? (target.schema?.module?.split('::') ??
      discoverModulePath(schemaOutDir, manifests) ??
      new Error(
        'Rust queries need the schema tree inside a crate source directory, or its path in sql.codegen.rust.schema.module',
      ))
    : undefined
  return {
    id: 'rust',
    key: JSON.stringify([options.key, schemaOutDir, root instanceof Error ? root.message : root]),
    outputRoots: [
      ...(schemaOutDir ? [schemaOutDir] : []),
      ...[...routes, ...expressionRoutes].map((route) => resolve(baseDirectory, route.output)),
    ],
    manifests: [...manifests],
    routeQuery(path) {
      if (excluded(path)) return undefined
      const output = outputFor(path, routes, baseDirectory)
      return output ? { target: 'rust', outputs: [output] } : undefined
    },
    routeExpression(path) {
      const output = outputFor(path, expressionRoutes, baseDirectory)
      return output ? { target: 'rust', outputs: [output], expressions: true } : undefined
    },
    renderExpressions(analyses, route): CodegenRenderResult {
      const queryId = analyses[0]?.query.id ?? '<expressions>'
      if (!options.catalog || !root)
        return error(
          queryId,
          'Rust expressions name the generated schema tree, so they need sql.codegen.rust.schema',
        )
      if (root instanceof Error) return error(queryId, root.message)
      const path = route.outputs.find((output) => output.kind === 'types')!.path
      const rendered = renderRustExpressionModule(analyses, options.catalog, config, root)
      // The module's own directory, where Rust looks for the modules it declares.
      const directory = path.replace(/\.rs$/u, '')
      return {
        artifacts: rendered.content
          ? [
              { kind: 'types', path, content: rendered.content },
              ...rendered.files.map((file) => ({
                kind: 'types' as const,
                path: join(directory, file.path),
                content: file.content,
              })),
            ]
          : [],
        diagnostics: rendered.diagnostics,
      }
    },
    renderQueries(analyses, route): CodegenRenderResult {
      const queryId = analyses[0]?.query.id ?? '<queries>'
      if (!options.catalog || !root)
        return error(
          queryId,
          'Rust queries name the generated schema tree, so they need sql.codegen.rust.schema',
        )
      if (root instanceof Error) return error(queryId, root.message)
      const path = route.outputs.find((output) => output.kind === 'types')!.path
      const rendered = renderRustQueryModule(
        analyses,
        options.catalog,
        config,
        root,
        options.checkCases,
      )
      return {
        artifacts: rendered.content ? [{ kind: 'types', path, content: rendered.content }] : [],
        diagnostics: rendered.diagnostics,
      }
    },
    ...(schemaOutDir
      ? {
          renderSchema(input): CodegenRenderResult {
            try {
              const { artifacts, domains } = renderRustSchemaArtifacts(
                input.catalog,
                schemaOutDir,
                config,
                input.relations,
                // Queries are rendered apart, so the project's module holds what they name.
                queries
                  ? { unions: rustDimensionUnions(config, input.declaredDimensions) }
                  : undefined,
                queries && Array.isArray(root)
                  ? rustParameterReads(
                      input.queries ?? [],
                      input.catalog,
                      config,
                      root,
                      options.checkCases,
                    )
                  : undefined,
              )
              return {
                artifacts: artifacts.map((artifact) => ({ ...artifact, kind: 'schema' })),
                diagnostics: [
                  ...unreadCasesMessages(input.relations ?? {}).map((message) => ({
                    code: unreadCasesCode,
                    severity: 'warning' as const,
                    queryId: '<schema>',
                    message,
                  })),
                  ...uncheckedRangeTypes(input.catalog).map((range) => ({
                    code: 'unchecked-range-type',
                    severity: 'info' as const,
                    queryId: '<schema>',
                    message: uncheckedRangeMessage(range),
                  })),
                  ...domains.flatMap(({ domain, untranslated }) =>
                    uncheckedDomainMessages(
                      domain,
                      input.catalog,
                      untranslated,
                      domainSet(domain, input.catalog) !== null,
                    ).map((message) => ({
                      code: 'unchecked-domain',
                      severity: 'info' as const,
                      queryId: '<schema>',
                      message,
                    })),
                  ),
                  ...externalTypeReports(usedExternalTypes(input.catalog)),
                ],
              }
            } catch (cause) {
              if (cause instanceof GeneratedRustNameCollisionError)
                return {
                  artifacts: [],
                  diagnostics: [
                    {
                      code: 'generated-name-collision',
                      severity: 'error',
                      queryId: '<schema>',
                      message: cause.message,
                    },
                  ],
                }
              if (!(cause instanceof UnsupportedRustTypeError)) throw cause
              return error('<schema>', cause.message)
            }
          },
        }
      : {}),
  }
}

// A query file's module: its path under the route's output, named as its file normalized.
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
  const directory = posix.dirname(tail)
  const file = `${normalizeQueryName(posix.basename(tail).replace(/\.sql$/u, ''))}.rs`
  return {
    kind: 'types',
    path: resolve(
      baseDirectory,
      normalizePath(route.output),
      directory === '.' ? file : posix.join(directory, file),
    ),
  }
}

const normalizePath = (path: string): string => {
  const normalized = sep === '/' ? path : path.replaceAll(sep, '/')
  return isAbsolute(normalized) ? normalized : posix.normalize(normalized).replace(/^\.\//u, '')
}

// The schema tree's path in its crate: the directories under the crate's source directory; null
// where no crate's source directory holds it. Each Cargo.toml looked for goes into `looked`, found
// or not.
const discoverModulePath = (outputDirectory: string, looked: Set<string>): string[] | null => {
  for (let directory = outputDirectory; ; directory = dirname(directory)) {
    const manifest = join(directory, 'Cargo.toml')
    looked.add(manifest)
    if (existsSync(manifest)) {
      const tail = relative(join(directory, 'src'), outputDirectory)
      if (tail === '' || tail.startsWith('..') || isAbsolute(tail)) break
      return ['crate', ...tail.split(sep)]
    }
    if (dirname(directory) === directory) break
  }
  return null
}
