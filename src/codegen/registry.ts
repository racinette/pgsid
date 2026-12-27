import { createHash } from 'node:crypto'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { ConfigError } from '../config/loader.js'
import type { Config, JsonSchemaDocument } from '../config/schema.js'
import type { CatalogSnapshot } from '../catalog/types.js'
import type { CodegenTarget } from './target.js'
import type { QueryAnalysisItem } from '../query-analysis.js'
import { deploymentTypeHolder, snapshotTypeName } from '../catalog/type-lookup.js'
import type { CheckCaseCatalog } from '../query/types.js'
import { createGoCodegenTarget } from './go/target.js'
import { createRustCodegenTarget } from './rust/target.js'
import { createTypescriptCodegenTarget } from './typescript/target.js'

export interface CreateCodegenTargetsOptions {
  baseDirectory?: string
  catalog?: CatalogSnapshot
  // The analysis catalog, which reads CHECK cases for parameter types.
  checkCases?: CheckCaseCatalog
}

export function createCodegenTargets(
  config: Config,
  schemas: Readonly<Record<string, JsonSchemaDocument>>,
  options: CreateCodegenTargetsOptions = {},
): readonly CodegenTarget[] {
  // Everything a target's output depends on but the analyzed queries: a CHECK or a query may reach
  // any object of the catalog, such as a routine whose body is inlined, and what its names mean
  // turns on the search path.
  const common = [config.sql.searchPath, options.catalog ? hash(stableJson(options.catalog)) : null]
  const key = (...own: readonly unknown[]): string => hash(stableJson([...common, ...own]))
  const targets = [
    createTypescriptCodegenTarget(config, schemas, {
      baseDirectory: options.baseDirectory ?? process.cwd(),
      key: key(config.sql.codegen?.typescript ?? null, schemas),
      catalog: options.catalog,
      ...(options.checkCases ? { checkCases: options.checkCases } : {}),
    }),
    createGoCodegenTarget(config, schemas, {
      baseDirectory: options.baseDirectory ?? process.cwd(),
      key: key(config.sql.codegen?.go ?? null, schemas),
      catalog: options.catalog,
      ...(options.checkCases ? { checkCases: options.checkCases } : {}),
    }),
    createRustCodegenTarget(config, {
      baseDirectory: options.baseDirectory ?? process.cwd(),
      key: key(config.sql.codegen?.rust ?? null),
      catalog: options.catalog,
      ...(options.checkCases ? { checkCases: options.checkCases } : {}),
    }),
  ]
    .filter((target): target is CodegenTarget => target !== undefined)
    .map((target) => withSnapshotTypeNames(target, config.sql.searchPath, options.catalog))
  assertUniqueTargetIds(targets)
  assertOutputsBesideProject(targets, resolve(options.baseDirectory ?? process.cwd()))
  return targets
}

// An output directory that is or holds the project directory would count every input among the
// outputs.
const assertOutputsBesideProject = (
  targets: readonly CodegenTarget[],
  baseDirectory: string,
): void => {
  for (const target of targets)
    for (const root of target.outputRoots) {
      const local = relative(root, baseDirectory)
      if (local === '' || (local.split(sep)[0] !== '..' && !isAbsolute(local)))
        throw new ConfigError(
          `The ${target.id} output directory ${root} is or holds the project directory ${baseDirectory}`,
        )
    }
}

const assertUniqueTargetIds = (targets: readonly CodegenTarget[]): void => {
  const ids = new Set<string>()
  for (const target of targets) {
    if (ids.has(target.id)) throw new Error(`Duplicate codegen target ${JSON.stringify(target.id)}`)
    ids.add(target.id)
  }
}

const stableJson = (value: unknown): string => JSON.stringify(canonical(value))
const canonical = (value: unknown): unknown => {
  // A sequence's bounds may be bigints, which JSON does not write.
  if (typeof value === 'bigint') return `${value}n`
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => compareText(left, right))
        .map(([key, item]) => [key, canonical(item)]),
    )
  }
  return value
}

const hash = (content: string): string => createHash('sha256').update(content).digest('hex')
const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0

// The server describes a statement's types as format_type prints them under the project's search
// path, where a type of the deployment the path finds is unqualified and a built-in type it hides
// is qualified by pg_catalog. A target reads every type name as the catalog snapshot prints it,
// under an empty search path, so the described names are printed that way before it sees them.
const withSnapshotTypeNames = (
  target: CodegenTarget,
  searchPath: readonly string[],
  catalog: CatalogSnapshot | undefined,
): CodegenTarget => {
  const holds = deploymentTypeHolder(catalog ?? {})
  const printed = (types: readonly string[] | undefined) =>
    types?.map((type) => snapshotTypeName(type, searchPath, holds))
  const reprinted = (analyses: readonly QueryAnalysisItem[]): QueryAnalysisItem[] =>
    analyses.map((analysis) => {
      const description = analysis.description
      if (!description) return analysis
      const columnTypes = printed(description.columnTypes)
      const parameterTypes = printed(description.parameterTypes)
      return {
        ...analysis,
        description: {
          ...description,
          ...(columnTypes ? { columnTypes } : {}),
          ...(parameterTypes ? { parameterTypes } : {}),
        },
      }
    })
  // The target is fresh and its own, and some of its members are getters read after renders, so
  // its render functions are replaced in place.
  const { renderQueries, renderExpressions, renderSchema } = target
  target.renderQueries = (analyses, route) => renderQueries.call(target, reprinted(analyses), route)
  if (renderExpressions)
    target.renderExpressions = (analyses, route) =>
      renderExpressions.call(target, reprinted(analyses), route)
  if (renderSchema)
    target.renderSchema = (input) =>
      renderSchema.call(target, {
        ...input,
        ...(input.queries ? { queries: reprinted(input.queries) } : {}),
      })
  return target
}
