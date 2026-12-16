import { createHash } from 'node:crypto'
import type { SqlDiagnostic } from './errors.js'
import type { CatalogSnapshot } from './catalog/types.js'
import type { SchemaDomainLiterals, SchemaRelationAnalyses } from './schema-analysis.js'
import { hasGeneratedHeader } from './codegen/generated-header.js'
import {
  type CodegenArtifact,
  type CodegenDiagnostic,
  type CodegenTarget,
} from './codegen/target.js'
import {
  EMPTY_QUERY_ANALYSIS_STATE,
  reconcileQueryAnalysis,
  type QueryAnalysisDiagnostic,
  type QueryAnalysisState,
  type ReconcileQueryAnalysisOptions,
} from './query-analysis.js'
import {
  EMPTY_QUERY_BATCH_STATE,
  reconcileQueryBatch,
  type QueryBatchDiagnostic,
  type QueryBatchFileState,
  type QueryBatchState,
  type QuerySourceInput,
} from './query-batch.js'

export interface ProjectArtifact {
  path: string
  sourcePath: string
  target: string
  kind: string
  content: string
  hash: string
}

export type ProjectDiagnostic =
  | { source: 'schema'; path: string | null; content?: Buffer; diagnostic: SqlDiagnostic }
  | { source: 'query'; path: string; diagnostic: QueryBatchDiagnostic }
  | { source: 'analysis'; queryId: string; diagnostic: QueryAnalysisDiagnostic }
  | {
      source: 'codegen'
      target: string
      queryId: string
      diagnostic: CodegenDiagnostic
    }

export interface ProjectRenderCacheEntry {
  artifacts: readonly CodegenArtifact[]
  diagnostics: readonly CodegenDiagnostic[]
  shared?: readonly unknown[]
}

export interface ProjectSchemaRenderCacheEntry extends ProjectRenderCacheEntry {
  key: string
}

export interface ProjectBuildState {
  queryBatch: QueryBatchState
  queryAnalysis: QueryAnalysisState
  // What the outputs hold: the files of the last build without an error, which is this one where
  // `blocked` is false.
  artifacts: Readonly<Record<string, ProjectArtifact>>
  // Whether an error diagnostic kept this build's files from being written.
  blocked: boolean
  renderCache: Readonly<Record<string, ProjectRenderCacheEntry>>
  schemaRenderCache: Readonly<Record<string, ProjectSchemaRenderCacheEntry>>
  diagnostics: readonly ProjectDiagnostic[]
}

export type ProjectBuildEvent =
  | { kind: 'artifact-added'; artifact: ProjectArtifact }
  | { kind: 'artifact-changed'; previous: ProjectArtifact; artifact: ProjectArtifact }
  | { kind: 'artifact-removed'; artifact: ProjectArtifact }
  | {
      kind: 'project-diagnostics-changed'
      previous: readonly ProjectDiagnostic[]
      diagnostics: readonly ProjectDiagnostic[]
    }

export interface ProjectBuildStats {
  parseCacheHits: number
  parseCacheMisses: number
  analysisCacheHits: number
  analysisCacheMisses: number
  renderCacheHits: number
  renderCacheMisses: number
}

// Files generated before that the build no longer generates, removed, then the directories that
// left empty, each after the ones in it and ending with a slash. Paths are relative to the project
// where they lie inside it.
export interface ProjectOutputChanges {
  removed: readonly string[]
}

export interface ProjectBuildUpdate {
  state: ProjectBuildState
  events: readonly ProjectBuildEvent[]
  stats: ProjectBuildStats
  outputs?: ProjectOutputChanges
}

export interface ReconcileProjectBuildOptions {
  targets: readonly CodegenTarget[]
  // Query analysis's warnings are errors, which keep the build's files from being written.
  strict?: boolean
  analysis: ReconcileQueryAnalysisOptions
  schemaDiagnostics?: readonly ProjectSchemaDiagnostic[]
  schema?: {
    catalog: CatalogSnapshot
    relations: SchemaRelationAnalyses
    domains?: SchemaDomainLiterals
    key: string
    sourcePath: string
  }
}

export interface ProjectSchemaDiagnostic {
  path: string | null
  content?: Buffer
  diagnostic: SqlDiagnostic
}

export const EMPTY_PROJECT_BUILD_STATE: ProjectBuildState = {
  queryBatch: EMPTY_QUERY_BATCH_STATE,
  queryAnalysis: EMPTY_QUERY_ANALYSIS_STATE,
  artifacts: {},
  blocked: false,
  renderCache: {},
  schemaRenderCache: {},
  diagnostics: [],
}

export async function reconcileProjectBuild(
  sources: readonly QuerySourceInput[],
  options: ReconcileProjectBuildOptions,
  previous: ProjectBuildState = EMPTY_PROJECT_BUILD_STATE,
): Promise<ProjectBuildUpdate> {
  const batch = await reconcileQueryBatch(sources, previous.queryBatch)
  const analysis = await reconcileQueryAnalysis(
    batch.state,
    options.analysis,
    previous.queryAnalysis,
  )
  const diagnostics = collectDiagnostics(
    batch.state,
    analysis.state,
    options.schemaDiagnostics ?? [],
  )
  const artifacts: Record<string, ProjectArtifact> = {}
  const renderCache: Record<string, ProjectRenderCacheEntry> = {}
  let renderCacheHits = 0
  let renderCacheMisses = 0
  const schemaRenderCache: Record<string, ProjectSchemaRenderCacheEntry> = {}
  const targets = targetIndex(options.targets)
  // What each target's renders left for the files it writes once for all of them.
  const shared = new Map<string, unknown[]>(options.targets.map((target) => [target.id, []]))
  const configSource = options.schema?.sourcePath ?? '<codegen>'
  // A file with an error is not rendered.
  const files = Object.values(batch.state.files)
    .sort((left, right) => compareText(left.path, right.path))
    .flatMap((file) => {
      const analyses = file.queries
        .map((query) => analysis.state.analyses[query.id]!)
        .filter(Boolean)
      const hasErrors =
        file.diagnostics.length > 0 ||
        analyses.some((item) =>
          item.diagnostics.some((diagnostic) => diagnostic.severity === 'error'),
        )
      return hasErrors ? [] : [{ file, analyses }]
    })
  // A render's diagnostics are reported; its files and the parts it left for the shared files are
  // taken only where none of them is an error.
  const place = (
    result: ProjectRenderCacheEntry,
    sourcePath: string,
    target: CodegenTarget,
  ): void => {
    diagnostics.push(
      ...result.diagnostics.map((diagnostic) => ({
        source: 'codegen' as const,
        target: target.id,
        queryId: diagnostic.queryId,
        diagnostic,
      })),
    )
    if (result.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) return
    for (const artifact of result.artifacts) addArtifact(artifacts, artifact, sourcePath, target.id)
    shared.get(target.id)!.push(...(result.shared ?? []))
  }

  for (const target of options.targets) {
    if (!target.renderSupport) continue
    const cacheKey = `${target.id}:support`
    let rendered = previous.schemaRenderCache[cacheKey]
    if (rendered?.key === target.key) renderCacheHits++
    else {
      rendered = { key: target.key, ...target.renderSupport() }
      renderCacheMisses++
    }
    schemaRenderCache[cacheKey] = rendered
    place(rendered, configSource, target)
  }

  if (options.schema) {
    const declaredDimensions = files.flatMap(({ file }) => declaredDimensionsOf(file))
    for (const target of options.targets) {
      if (!target.renderSchema) continue
      const queries = files.flatMap(({ file, analyses }) =>
        file.routes.some((route) => route.target === target.id && !route.expressions)
          ? analyses.filter((item) => item.writeLineage?.length)
          : [],
      )
      const renderKey = hash(
        JSON.stringify([
          target.key,
          options.schema.key,
          declaredDimensions,
          queries.map((item) => [item.query.id, item.query.semanticHash, item.resultHash]),
        ]),
      )
      let rendered = previous.schemaRenderCache[target.id]
      if (rendered?.key === renderKey) renderCacheHits++
      else {
        rendered = {
          key: renderKey,
          ...target.renderSchema({
            catalog: options.schema.catalog,
            relations: options.schema.relations,
            ...(options.schema.domains ? { domains: options.schema.domains } : {}),
            declaredDimensions,
            queries,
          }),
        }
        renderCacheMisses++
      }
      schemaRenderCache[target.id] = rendered
      place(rendered, options.schema.sourcePath, target)
    }
  }

  for (const { file, analyses: fileAnalyses } of files) {
    for (const route of file.routes) {
      const target = targets[route.target]
      if (!target) throw new Error(`Unknown codegen target ${JSON.stringify(route.target)}`)
      // The text a statement is sent as is generated too, and an edit can change it without
      // changing what the statement means.
      const renderKey = hash(
        JSON.stringify([
          target.key,
          route,
          fileAnalyses.map((item) => [
            item.query.name,
            item.query.semanticHash,
            item.query.definition.sql,
            item.resultHash,
          ]),
        ]),
      )
      let result = renderCache[renderKey] ?? previous.renderCache[renderKey]
      if (result) renderCacheHits++
      else {
        result = route.expressions
          ? (target.renderExpressions?.(fileAnalyses, route) ?? { artifacts: [], diagnostics: [] })
          : target.renderQueries(fileAnalyses, route)
        renderCacheMisses++
      }
      renderCache[renderKey] = result
      place(result, file.path, target)
    }
  }

  for (const target of options.targets) {
    const parts = shared.get(target.id)!
    if (!target.renderShared || !parts.length) continue
    const cacheKey = `${target.id}:shared`
    const renderKey = hash(JSON.stringify([target.key, parts]))
    let rendered = previous.schemaRenderCache[cacheKey]
    if (rendered?.key === renderKey) renderCacheHits++
    else {
      rendered = { key: renderKey, ...target.renderShared(parts) }
      renderCacheMisses++
    }
    schemaRenderCache[cacheKey] = rendered
    place(rendered, configSource, target)
  }

  diagnostics.sort((left, right) => compareText(diagnosticKey(left), diagnosticKey(right)))
  // Renders that meet the same problem of their target, such as an output it cannot place, each
  // report it.
  const reported = new Set<string>()
  const reportedDiagnostics = diagnostics.filter((diagnostic) => {
    if (diagnostic.source !== 'codegen') return true
    const key = JSON.stringify(diagnostic)
    if (reported.has(key)) return false
    reported.add(key)
    return true
  })
  // The output is written whole or not at all, so a build with an error leaves the outputs holding
  // the last build's files.
  const blocked = reportedDiagnostics.some(
    (diagnostic) => projectDiagnosticSeverity(diagnostic, options.strict ?? false) === 'error',
  )
  const state: ProjectBuildState = {
    queryBatch: batch.state,
    queryAnalysis: analysis.state,
    artifacts: blocked ? previous.artifacts : artifacts,
    blocked,
    renderCache,
    schemaRenderCache,
    diagnostics: reportedDiagnostics,
  }
  return {
    state,
    events: diffProject(previous, state),
    stats: {
      parseCacheHits: batch.stats.cacheHits,
      parseCacheMisses: batch.stats.cacheMisses,
      analysisCacheHits: analysis.stats.cacheHits,
      analysisCacheMisses: analysis.stats.cacheMisses,
      renderCacheHits,
      renderCacheMisses,
    },
  }
}

// Query files' own diagnostics are errors; `strict` makes query analysis's warnings errors too.
export const projectDiagnosticSeverity = (
  item: ProjectDiagnostic,
  strict: boolean,
): 'error' | 'warning' | 'info' => {
  if (item.source === 'query') return 'error'
  if (strict && item.source === 'analysis' && item.diagnostic.severity === 'warning') return 'error'
  return item.diagnostic.severity
}

const collectDiagnostics = (
  batch: QueryBatchState,
  analysis: QueryAnalysisState,
  schema: readonly ProjectSchemaDiagnostic[],
): ProjectDiagnostic[] => [
  ...schema.map(({ path, content, diagnostic }) => ({
    source: 'schema' as const,
    path,
    ...(content ? { content } : {}),
    diagnostic,
  })),
  ...Object.values(batch.files).flatMap((file) =>
    file.diagnostics.map((diagnostic) => ({
      source: 'query' as const,
      path: file.path,
      diagnostic,
    })),
  ),
  ...Object.values(analysis.analyses).flatMap((item) =>
    item.diagnostics.map((diagnostic) => ({
      source: 'analysis' as const,
      queryId: item.query.id,
      diagnostic,
    })),
  ),
]

const addArtifact = (
  artifacts: Record<string, ProjectArtifact>,
  artifact: CodegenArtifact,
  sourcePath: string,
  target: string,
): void => {
  // Only a file opening with the header is ever replaced or removed, so one without it is a defect.
  if (!hasGeneratedHeader(artifact.path, artifact.content))
    throw new Error(
      `Codegen target ${JSON.stringify(target)} emits ${JSON.stringify(artifact.path)} without pgsid's header`,
    )
  const owner = artifacts[artifact.path]
  // A target writes a shared support file from each render that needs it.
  if (owner?.target === target && owner.content === artifact.content) return
  if (owner) {
    throw new Error(
      `Codegen targets ${JSON.stringify(owner.target)} and ${JSON.stringify(target)} both emit ${JSON.stringify(artifact.path)}`,
    )
  }
  artifacts[artifact.path] = {
    ...artifact,
    sourcePath,
    target,
    hash: hash(artifact.content),
  }
}

const declaredDimensionsOf = (file: QueryBatchFileState): (number | readonly number[])[] =>
  file.queries
    .flatMap((query) => [
      ...query.definition.dimensions.parameters.values(),
      ...query.definition.dimensions.columns.values(),
    ])
    .map((mapping) => mapping.dimensions)

const targetIndex = (targets: readonly CodegenTarget[]): Record<string, CodegenTarget> => {
  const result: Record<string, CodegenTarget> = {}
  for (const target of targets) {
    if (result[target.id]) throw new Error(`Duplicate codegen target ${JSON.stringify(target.id)}`)
    result[target.id] = target
  }
  return result
}

const diffProject = (
  previous: ProjectBuildState,
  current: ProjectBuildState,
): ProjectBuildEvent[] => {
  const events: ProjectBuildEvent[] = []
  for (const path of new Set([
    ...Object.keys(previous.artifacts),
    ...Object.keys(current.artifacts),
  ])) {
    const before = previous.artifacts[path]
    const artifact = current.artifacts[path]
    if (!before && artifact) events.push({ kind: 'artifact-added', artifact })
    else if (before && !artifact) events.push({ kind: 'artifact-removed', artifact: before })
    else if (before && artifact && before.hash !== artifact.hash) {
      events.push({ kind: 'artifact-changed', previous: before, artifact })
    }
  }
  if (JSON.stringify(previous.diagnostics) !== JSON.stringify(current.diagnostics)) {
    events.push({
      kind: 'project-diagnostics-changed',
      previous: previous.diagnostics,
      diagnostics: current.diagnostics,
    })
  }
  return events.sort((left, right) => compareText(eventKey(left), eventKey(right)))
}

const eventKey = (event: ProjectBuildEvent): string =>
  event.kind === 'project-diagnostics-changed'
    ? '\uffffdiagnostics'
    : `${event.artifact.path}\u0000${event.kind}`

const diagnosticKey = (diagnostic: ProjectDiagnostic): string =>
  diagnostic.source === 'query' || diagnostic.source === 'schema'
    ? `${diagnostic.path ?? ''}\u0000${diagnostic.source}\u0000${diagnostic.diagnostic.code ?? ''}`
    : `${diagnostic.queryId}\u0000${diagnostic.source}\u0000${diagnostic.source === 'codegen' ? diagnostic.target : ''}\u0000${diagnostic.diagnostic.code}`

const hash = (content: string): string => createHash('sha256').update(content).digest('hex')
const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0
