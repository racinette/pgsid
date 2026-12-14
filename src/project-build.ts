import { createHash } from 'node:crypto'
import type { SqlDiagnostic } from './errors.js'
import type { CatalogSnapshot } from './catalog/types.js'
import type { SchemaDomainLiterals, SchemaRelationAnalyses } from './schema-analysis.js'
import { hasGeneratedHeader } from './codegen/generated-header.js'
import {
  type CodegenArtifact,
  type CodegenDiagnostic,
  type CodegenTarget,
  type QueryCodegenRoute,
} from './codegen/target.js'
import {
  EMPTY_QUERY_ANALYSIS_STATE,
  reconcileQueryAnalysis,
  type QueryAnalysisDiagnostic,
  type QueryAnalysisItem,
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

// The outputs of one source for one target, which an error kept from being generated again; the
// files generated from it before stay as they are.
export interface HeldOutput {
  target: string
  sourcePath: string
}

// What the output last generated from a source for one route took from the files its target
// builds from every source's renders: the parts it left for the shared files, and the queries
// writing rows and the declared dimensions the schema render was given. A source held for an error
// keeps its files, so these stay in what those renders are given while it is held. `known: false`
// where a source was held from the first build, whose files come from a build this state never saw.
export type SourceUse = KnownSourceUse | { known: false }
interface KnownSourceUse {
  known: true
  shared: readonly unknown[]
  writing: readonly QueryAnalysisItem[]
  dimensions: readonly (number | readonly number[])[]
}

export interface ProjectBuildState {
  queryBatch: QueryBatchState
  queryAnalysis: QueryAnalysisState
  artifacts: Readonly<Record<string, ProjectArtifact>>
  held: readonly HeldOutput[]
  // By source path and route, which names the target.
  uses: Readonly<Record<string, SourceUse>>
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
  uses: {},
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
  const files = Object.values(batch.state.files)
    .sort((left, right) => compareText(left.path, right.path))
    .map((file) => {
      const analyses = file.queries
        .map((query) => analysis.state.analyses[query.id]!)
        .filter(Boolean)
      const hasErrors =
        file.diagnostics.length > 0 ||
        analyses.some((item) =>
          item.diagnostics.some((diagnostic) => diagnostic.severity === 'error'),
        )
      return { file, analyses, hasErrors }
    })
  const uses: Record<string, SourceUse> = {}
  // In a state no build made, a source held now has the output of a build the state never saw. A
  // source that first appears held later has none.
  const first = previous === EMPTY_PROJECT_BUILD_STATE
  const lastUse = (file: QueryBatchFileState, route: QueryCodegenRoute): SourceUse | undefined =>
    previous.uses[useKey(file.path, route)] ?? (first ? { known: false } : undefined)
  // What the held sources routed to a target last gave its schema render, or `unknown` where one
  // of them has output the state never saw.
  const schemaUses = (target: CodegenTarget) => {
    const kept = new Map<string, KnownSourceUse>()
    for (const { file, hasErrors } of files) {
      const route = hasErrors ? file.routes.find((item) => item.target === target.id) : undefined
      const use = route && lastUse(file, route)
      if (!use) continue
      if (!use.known) return 'unknown' as const
      kept.set(file.path, use)
    }
    return kept
  }

  // The targets whose schema render is held, since a held source's output it would have to serve
  // is from a build the state never saw; every source of the target calls what it wrote.
  const unknownSchema = new Set<string>()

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
      held.push({ target: target.id, sourcePath: configSource })
      continue
    }
    for (const artifact of rendered.artifacts)
      addArtifact(artifacts, artifact, configSource, target.id)
    shared.get(target.id)!.push(...(rendered.shared ?? []))
  }

  if (options.schema) {
    for (const target of options.targets) {
      if (!target.renderSchema) continue
      // A held source's last output calls what its queries wrote and declared then.
      const kept = target.schemaReadsQueries
        ? schemaUses(target)
        : new Map<string, KnownSourceUse>()
      if (kept === 'unknown') {
        unknownSchema.add(target.id)
        held.push({ target: target.id, sourcePath: options.schema.sourcePath })
        continue
      }
      const declaredDimensions = files.flatMap(
        ({ file }) => kept.get(file.path)?.dimensions ?? declaredDimensionsOf(file),
      )
      const queries = files.flatMap(({ file, analyses }) => {
        if (!file.routes.some((route) => route.target === target.id && !route.expressions))
          return []
        return kept.get(file.path)?.writing ?? writingOf(analyses)
      })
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
        held.push({ target: target.id, sourcePath: options.schema.sourcePath })
        continue
      }
      for (const artifact of rendered.artifacts) {
        addArtifact(artifacts, artifact, options.schema.sourcePath, target.id)
      }
      shared.get(target.id)!.push(...(rendered.shared ?? []))
    }
  }

  // What the held sources' last outputs left for the shared files, by target; and the targets one
  // of whose held sources left what no state knows, whose shared files and the sources leaving
  // parts for them keep what they last wrote.
  const heldShared = new Map<string, unknown[]>(options.targets.map((target) => [target.id, []]))
  const unknownShared = new Set<string>()
  const hold = (file: QueryBatchFileState, route: QueryCodegenRoute): void => {
    held.push({ target: route.target, sourcePath: file.path })
    const use = lastUse(file, route)
    if (!use) return
    uses[useKey(file.path, route)] = use
    if (!targets[route.target]?.renderShared) return
    if (use.known) heldShared.get(route.target)!.push(...use.shared)
    else unknownShared.add(route.target)
  }
  const rendered: {
    file: QueryBatchFileState
    route: QueryCodegenRoute
    target: CodegenTarget
    result: ProjectRenderCacheEntry
    use: SourceUse
  }[] = []

  for (const { file, analyses: fileAnalyses, hasErrors } of files) {
    if (hasErrors) {
      for (const route of file.routes) hold(file, route)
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
      let result = renderCache[renderKey] ?? previous.renderCache[renderKey]
      if (result) renderCacheHits++
      else {
        result = route.expressions
          ? (target.renderExpressions?.(fileAnalyses, route) ?? { artifacts: [], diagnostics: [] })
          : target.renderQueries(fileAnalyses, route)
        renderCacheMisses++
      }
      renderCache[renderKey] = result
      diagnostics.push(
        ...result.diagnostics.map((diagnostic) => ({
          source: 'codegen' as const,
          target: target.id,
          queryId: diagnostic.queryId,
          diagnostic,
        })),
      )
      if (result.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) {
        hold(file, route)
        continue
      }
      rendered.push({
        file,
        route,
        target,
        result,
        use: {
          known: true,
          shared: result.shared ?? [],
          writing: writingOf(fileAnalyses),
          dimensions: declaredDimensionsOf(file),
        },
      })
    }
  }

  for (const { file, route, target, result, use } of rendered) {
    const key = useKey(file.path, route)
    if (unknownSchema.has(target.id) || (result.shared?.length && unknownShared.has(target.id))) {
      held.push({ target: target.id, sourcePath: file.path })
      uses[key] = { known: false }
      continue
    }
    uses[key] = use
    for (const artifact of result.artifacts) addArtifact(artifacts, artifact, file.path, target.id)
    shared.get(target.id)!.push(...(result.shared ?? []))
  }

  for (const target of options.targets) {
    // The held sources' parts come last, so that an entry a source generates now wins.
    const parts = [...shared.get(target.id)!, ...heldShared.get(target.id)!]
    if (!target.renderShared || !parts.length) continue
    if (unknownShared.has(target.id)) {
      held.push({ target: target.id, sourcePath: configSource })
      continue
    }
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
      held.push({ target: target.id, sourcePath: configSource })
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
    uses,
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

const useKey = (sourcePath: string, route: QueryCodegenRoute): string =>
  JSON.stringify([sourcePath, route])

const writingOf = (analyses: readonly QueryAnalysisItem[]): QueryAnalysisItem[] =>
  analyses.filter((item) => item.writeLineage?.length)

const declaredDimensionsOf = (file: QueryBatchFileState): (number | readonly number[])[] =>
  file.queries
    .flatMap((query) => [
      ...query.definition.dimensions.parameters.values(),
      ...query.definition.dimensions.columns.values(),
    ])
    .map((mapping) => mapping.dimensions)

// One entry for each source and target.
const mergeHeld = (held: readonly HeldOutput[]): HeldOutput[] =>
  [...new Map(held.map((output) => [`${output.target}\u0000${output.sourcePath}`, output]))]
    .sort(([left], [right]) => compareText(left, right))
    .map(([, output]) => output)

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
