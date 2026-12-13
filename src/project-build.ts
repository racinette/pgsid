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

// The outputs of one source for one target, which an error kept from being generated again; the
// files generated from it before stay as they are. They lie at or under `paths`, which follow from
// the source's name: a query file's outputs, or every output root of a target whose own files
// failed.
export interface HeldOutput {
  target: string
  sourcePath: string
  paths: readonly string[]
}

export interface ProjectBuildState {
  queryBatch: QueryBatchState
  queryAnalysis: QueryAnalysisState
  artifacts: Readonly<Record<string, ProjectArtifact>>
  held: readonly HeldOutput[]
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

// Files generated before that the build no longer generates, removed. Paths are relative to the
// project where they lie inside it.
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
  held: [],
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
  const held: HeldOutput[] = []
  const configSource = options.schema?.sourcePath ?? '<codegen>'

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
    diagnostics.push(
      ...rendered.diagnostics.map((diagnostic) => ({
        source: 'codegen' as const,
        target: target.id,
        queryId: diagnostic.queryId,
        diagnostic,
      })),
    )
    if (rendered.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) {
      held.push({ target: target.id, sourcePath: configSource, paths: target.outputRoots })
      continue
    }
    for (const artifact of rendered.artifacts)
      addArtifact(artifacts, artifact, configSource, target.id)
    shared.get(target.id)!.push(...(rendered.shared ?? []))
  }

  if (options.schema) {
    const declaredDimensions = Object.values(batch.state.files)
      .flatMap((file) => file.queries)
      .flatMap((query) => [
        ...query.definition.dimensions.parameters.values(),
        ...query.definition.dimensions.columns.values(),
      ])
      .map((mapping) => mapping.dimensions)
    // The queries writing rows, with the targets their files are routed to.
    const writing = Object.values(batch.state.files)
      .sort((left, right) => compareText(left.path, right.path))
      .flatMap((file) =>
        file.queries.flatMap((query) => {
          const item = analysis.state.analyses[query.id]
          return item?.writeLineage?.length ? [{ item, routes: file.routes }] : []
        }),
      )
    for (const target of options.targets) {
      if (!target.renderSchema) continue
      const queries = writing
        .filter(({ routes }) =>
          routes.some((route) => route.target === target.id && !route.expressions),
        )
        .map(({ item }) => item)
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
      diagnostics.push(
        ...rendered.diagnostics.map((diagnostic) => ({
          source: 'codegen' as const,
          target: target.id,
          queryId: diagnostic.queryId,
          diagnostic,
        })),
      )
      if (rendered.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) {
        held.push({
          target: target.id,
          sourcePath: options.schema.sourcePath,
          paths: target.outputRoots,
        })
        continue
      }
      for (const artifact of rendered.artifacts) {
        addArtifact(artifacts, artifact, options.schema.sourcePath, target.id)
      }
      shared.get(target.id)!.push(...(rendered.shared ?? []))
    }
  }

  for (const file of Object.values(batch.state.files).sort((a, b) => compareText(a.path, b.path))) {
    const fileAnalyses = file.queries
      .map((query) => analysis.state.analyses[query.id]!)
      .filter(Boolean)
    const hasErrors =
      file.diagnostics.length > 0 ||
      fileAnalyses.some((item) =>
        item.diagnostics.some((diagnostic) => diagnostic.severity === 'error'),
      )
    if (hasErrors) {
      held.push(
        ...file.routes.map((route) => ({
          target: route.target,
          sourcePath: file.path,
          paths: route.outputs.map((output) => output.path),
        })),
      )
      continue
    }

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
      let rendered = renderCache[renderKey] ?? previous.renderCache[renderKey]
      if (rendered) renderCacheHits++
      else {
        rendered = route.expressions
          ? (target.renderExpressions?.(fileAnalyses, route) ?? { artifacts: [], diagnostics: [] })
          : target.renderQueries(fileAnalyses, route)
        renderCacheMisses++
      }
      renderCache[renderKey] = rendered
      diagnostics.push(
        ...rendered.diagnostics.map((diagnostic) => ({
          source: 'codegen' as const,
          target: target.id,
          queryId: diagnostic.queryId,
          diagnostic,
        })),
      )
      if (rendered.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) {
        held.push({
          target: target.id,
          sourcePath: file.path,
          paths: route.outputs.map((output) => output.path),
        })
        continue
      }
      for (const artifact of rendered.artifacts) {
        addArtifact(artifacts, artifact, file.path, target.id)
      }
      shared.get(target.id)!.push(...(rendered.shared ?? []))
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
    diagnostics.push(
      ...rendered.diagnostics.map((diagnostic) => ({
        source: 'codegen' as const,
        target: target.id,
        queryId: diagnostic.queryId,
        diagnostic,
      })),
    )
    if (rendered.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) {
      held.push({ target: target.id, sourcePath: configSource, paths: target.outputRoots })
      continue
    }
    for (const artifact of rendered.artifacts)
      addArtifact(artifacts, artifact, configSource, target.id)
  }

  diagnostics.sort((left, right) => compareText(diagnosticKey(left), diagnosticKey(right)))
  // Renders that meet the same problem of their target, such as an output it cannot place, each
  // report it.
  const reported = new Set<string>()
  const state = {
    queryBatch: batch.state,
    queryAnalysis: analysis.state,
    artifacts,
    held: mergeHeld(held),
    renderCache,
    schemaRenderCache,
    diagnostics: diagnostics.filter((diagnostic) => {
      if (diagnostic.source !== 'codegen') return true
      const key = JSON.stringify(diagnostic)
      if (reported.has(key)) return false
      reported.add(key)
      return true
    }),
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

// One entry for each source and target, with the paths of every route that held it.
const mergeHeld = (held: readonly HeldOutput[]): HeldOutput[] => {
  const merged = new Map<string, HeldOutput>()
  for (const output of held) {
    const key = `${output.target}\u0000${output.sourcePath}`
    const paths = [...(merged.get(key)?.paths ?? []), ...output.paths]
    merged.set(key, { ...output, paths: [...new Set(paths)].sort(compareText) })
  }
  return [...merged.entries()]
    .sort(([left], [right]) => compareText(left, right))
    .map(([, output]) => output)
}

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
