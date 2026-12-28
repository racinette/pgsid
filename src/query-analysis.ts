import { unreadCasesMessage } from './query/check-cases.js'
import { createHash } from 'node:crypto'
import {
  compareShapes,
  gateContract,
  type DescribeStatement,
  type DescribedShape,
  type GateOutcome,
  type StatementDescription,
} from './contract-gate.js'
import type { EntityId } from './catalog/types.js'
import type { QueryBatchItem, QueryBatchState } from './query-batch.js'
import { tokenAtCharacter } from './query-file.js'
import {
  inferQueryContract,
  NestingTooDeepError,
  UnsupportedNodeError,
  type QueryContract,
  type WalkOptions,
} from './query/nullability-walk.js'
import { extractDeps } from './query/resolver.js'
import type { DepCatalog, NullabilityCatalog, SubtreeEvaluationCatalog } from './query/types.js'
import {
  bindBinaryExpressionFunction,
  bindExpressionFunction,
  exchangesPayload,
  type ExpressionFunctionBindings,
} from './query/expression-functions.js'
import {
  traceStatementValueLineage,
  UnsupportedValueLineageError,
  type OutputValueLineage,
  type WriteValueLineage,
  type ValueLineageCatalog,
} from './query/value-lineage.js'

export type QueryAnalysisCatalog = NullabilityCatalog & DepCatalog & ValueLineageCatalog

export type QueryAnalysisDiagnosticCode =
  | 'check-cases-unread'
  | 'contract-shape'
  | 'describe-error'
  | 'expression-unsupported'
  | 'lineage-shape'
  | 'lineage-unsupported'
  | 'nullability-unsupported'
  | 'parameter-types-shape'
  | 'planning-fails'

// PostgreSQL's refusal points at the token it reports, as a byte range of the statement as sent,
// where it reports one.
export type QueryAnalysisDiagnostic =
  | {
      code: 'describe-error'
      severity: 'error'
      message: string
      position?: { start: number; end: number }
    }
  | {
      code: Exclude<QueryAnalysisDiagnosticCode, 'describe-error'>
      severity: 'warning' | 'error'
      message: string
    }

export interface QueryAnalysisResult {
  description: DescribedShape | null
  contract: QueryContract
  contractGate: GateOutcome | null
  rawLineage: readonly OutputValueLineage[] | null
  writeLineage?: readonly WriteValueLineage[]
  lineageGate: GateOutcome | null
  dependencies: readonly EntityId[]
  // The bound form of an expression file's entry, which its generated function evaluates.
  expressionBindings?: ExpressionFunctionBindings
  diagnostics: readonly QueryAnalysisDiagnostic[]
}

export interface QueryAnalysisItem extends QueryAnalysisResult {
  query: QueryBatchItem
  cacheKey: string
  resultHash: string
}

export interface QueryAnalysisCacheEntry {
  result: QueryAnalysisResult
  resultHash: string
  // The statement as sent, which a diagnostic's position counts in; a statement whose tree is the
  // same may differ from it in layout or comments.
  sql: string
}

export interface QueryAnalysisState {
  analyses: Readonly<Record<string, QueryAnalysisItem>>
  cache: Readonly<Record<string, QueryAnalysisCacheEntry>>
}

export type QueryAnalysisEvent =
  | { kind: 'analysis-added'; analysis: QueryAnalysisItem }
  | { kind: 'analysis-changed'; previous: QueryAnalysisItem; analysis: QueryAnalysisItem }
  | { kind: 'analysis-removed'; analysis: QueryAnalysisItem }
  | {
      kind: 'analysis-diagnostics-changed'
      queryId: string
      previous: readonly QueryAnalysisDiagnostic[]
      diagnostics: readonly QueryAnalysisDiagnostic[]
    }

export interface QueryAnalysisStats {
  cacheHits: number
  cacheMisses: number
}

export interface QueryAnalysisUpdate {
  state: QueryAnalysisState
  events: readonly QueryAnalysisEvent[]
  stats: QueryAnalysisStats
}

export interface ReconcileQueryAnalysisOptions {
  schemaKey: string
  analysisKey: string
  catalog: QueryAnalysisCatalog
  searchPath: readonly string[]
  describe: DescribeStatement
  walkOptions?: Pick<WalkOptions, 'evaluate' | 'materializedViews' | 'resolveColumnTypes'>
}

export const EMPTY_QUERY_ANALYSIS_STATE: QueryAnalysisState = { analyses: {}, cache: {} }

export async function reconcileQueryAnalysis(
  batch: QueryBatchState,
  options: ReconcileQueryAnalysisOptions,
  previous: QueryAnalysisState = EMPTY_QUERY_ANALYSIS_STATE,
): Promise<QueryAnalysisUpdate> {
  const queries = Object.values(batch.files)
    .flatMap((file) => file.queries)
    .sort((left, right) => compareText(left.id, right.id))
  const analyses: Record<string, QueryAnalysisItem> = {}
  const cache: Record<string, QueryAnalysisCacheEntry> = {}
  const stats: QueryAnalysisStats = { cacheHits: 0, cacheMisses: 0 }

  for (const query of queries) {
    const cacheKey = analysisCacheKey(query, options)
    let entry = cache[cacheKey] ?? previous.cache[cacheKey]
    if (entry && !positionsHold(entry, query)) entry = undefined
    if (entry) {
      stats.cacheHits++
    } else {
      const result = await analyzeQuery(query, options)
      // Bound expressions hold bigint constants.
      entry = {
        result,
        resultHash: hash(
          JSON.stringify(semanticResult(result), (_, value: unknown) =>
            typeof value === 'bigint' ? `${value}n` : value,
          ),
        ),
        sql: query.definition.sql,
      }
      stats.cacheMisses++
    }
    cache[cacheKey] = entry
    analyses[query.id] = { query, cacheKey, resultHash: entry.resultHash, ...entry.result }
  }

  const state = { analyses, cache }
  return { state, events: diffAnalysis(previous, state), stats }
}

const positionsHold = (entry: QueryAnalysisCacheEntry, query: QueryBatchItem): boolean =>
  entry.sql === query.definition.sql ||
  entry.result.diagnostics.every((diagnostic) => !('position' in diagnostic))

const analyzeQuery = async (
  query: QueryBatchItem,
  options: ReconcileQueryAnalysisOptions,
): Promise<QueryAnalysisResult> => {
  const diagnostics: QueryAnalysisDiagnostic[] = []
  const described = await describe(query, options.describe, diagnostics)
  const description = described.kind === 'described' ? described.shape : null
  const parameterTypes = validParameterTypes(description, diagnostics)
  const dependencies = extractDeps(query.definition.stmt, options.catalog, [...options.searchPath])
  // The walk reads type names as the snapshot prints them, so the described parameter types,
  // printed under the search path, are printed again so.
  const walkOptions: WalkOptions = {
    ...options.walkOptions,
    ...(parameterTypes
      ? { paramTypes: parameterTypes.map((type) => options.catalog.snapshotTypeName(type)) }
      : {}),
  }

  let contract: QueryContract
  let contractGate: GateOutcome | null = null
  try {
    const inferred = await inferQueryContract(query.definition.stmt, options.catalog, walkOptions)
    for (const message of new Set(
      (inferred.planningFails ?? []).map((error) => `${error.code}: ${error.message}`),
    ))
      diagnostics.push({
        code: 'planning-fails',
        severity: 'warning',
        message: `PostgreSQL fails while planning a part of this statement (${message}), so every execution whose plan keeps that part fails`,
      })
    for (const cases of inferred.outputCases?.unread ?? [])
      diagnostics.push({
        code: 'check-cases-unread',
        severity: 'warning',
        message: unreadCasesMessage(cases),
      })
    const gated = gateContract(inferred, described)
    contractGate = gated.gate
    contract = withoutGate(gated)
    if (gated.gate.kind !== 'agreed' && gated.gate.kind !== 'undescribed') {
      diagnostics.push({
        code: 'contract-shape',
        severity: 'error',
        message: gateMessage('Nullability contract', gated.gate),
      })
    }
  } catch (error) {
    if (!(error instanceof UnsupportedNodeError || error instanceof NestingTooDeepError)) {
      throw error
    }
    contract = degradedContract(description)
    diagnostics.push({
      code: 'nullability-unsupported',
      severity: 'warning',
      message: error.message,
    })
  }

  let rawLineage: readonly OutputValueLineage[] | null = null
  let writeLineage: readonly WriteValueLineage[] = []
  let lineageGate: GateOutcome | null = null
  try {
    // The lineage names a type as the catalog snapshot prints it, which the description's
    // parameter types, printed under the search path, are printed again as.
    const statementLineage = traceStatementValueLineage(query.definition.stmt, options.catalog, {
      ...(parameterTypes
        ? { parameterTypes: parameterTypes.map((type) => options.catalog.snapshotTypeName(type)) }
        : {}),
    })
    const traced = statementLineage.outputs
    writeLineage = statementLineage.writes
    if (description) {
      lineageGate = compareShapes(
        { columns: traced.map((output) => output.name), params: description.params },
        description,
      )
      if (lineageGate.kind === 'agreed') rawLineage = traced
      else {
        diagnostics.push({
          code: 'lineage-shape',
          severity: 'warning',
          message: gateMessage('Value lineage', lineageGate),
        })
      }
    }
  } catch (error) {
    if (!(error instanceof UnsupportedValueLineageError)) throw error
    diagnostics.push({
      code: 'lineage-unsupported',
      severity: 'warning',
      message: error.message,
    })
  }

  let expressionBindings: ExpressionFunctionBindings | undefined
  if (query.definition.command === 'value' && description) {
    const names = options.catalog as QueryAnalysisCatalog & SubtreeEvaluationCatalog
    const { stmt } = query.definition
    const text = await bindExpressionFunction(stmt, parameterTypes, description, names)
    expressionBindings = {
      text,
      payload: exchangesPayload(description.types ?? [])
        ? await bindExpressionFunction(stmt, parameterTypes, description, names, true)
        : text,
      binary: await bindBinaryExpressionFunction(stmt, description, names),
    }
  }

  return {
    description,
    contract,
    contractGate,
    rawLineage,
    ...(writeLineage.length ? { writeLineage } : {}),
    lineageGate,
    dependencies,
    ...(expressionBindings ? { expressionBindings } : {}),
    diagnostics,
  }
}

const describe = async (
  query: QueryBatchItem,
  describeStatement: DescribeStatement,
  diagnostics: QueryAnalysisDiagnostic[],
): Promise<StatementDescription> => {
  const sql = query.definition.sql
  const described = await describeStatement(sql)
  if (described.kind === 'refused') {
    diagnostics.push({
      code: 'describe-error',
      severity: 'error',
      message: described.detail,
      ...(described.position === undefined
        ? {}
        : { position: await tokenAtCharacter(sql, described.position - 1) }),
    })
  }
  return described
}

const validParameterTypes = (
  description: DescribedShape | null,
  diagnostics: QueryAnalysisDiagnostic[],
): readonly string[] | undefined => {
  const types = description?.parameterTypes
  if (!types) return undefined
  if (types.length === description.params) return types
  diagnostics.push({
    code: 'parameter-types-shape',
    severity: 'error',
    message: `Description reported ${description.params} parameters but ${types.length} parameter types`,
  })
  return undefined
}

const degradedContract = (description: DescribedShape | null): QueryContract => ({
  outputs: (description?.columns ?? []).map((name) => ({ name, notNull: false })),
  params: Array.from({ length: description?.params ?? 0 }, (_, index) => ({
    number: index + 1,
    notNull: false,
  })),
  paramRejectionSets: [],
  outputPresenceGroups: [],
  alwaysRaises: false,
})

const withoutGate = <T extends QueryContract & { gate: GateOutcome }>({
  gate: _gate,
  ...contract
}: T): QueryContract => contract

const analysisCacheKey = (query: QueryBatchItem, options: ReconcileQueryAnalysisOptions): string =>
  hash(
    JSON.stringify([
      query.analysisHash,
      options.schemaKey,
      options.analysisKey,
      options.searchPath,
      options.walkOptions?.materializedViews ?? null,
    ]),
  )

const semanticResult = (result: QueryAnalysisResult): unknown => ({
  description: result.description,
  contract: result.contract,
  contractGate: result.contractGate,
  rawLineage: result.rawLineage,
  writeLineage: result.writeLineage,
  lineageGate: result.lineageGate,
  dependencies: result.dependencies,
  expressionBindings: result.expressionBindings,
})

const diffAnalysis = (
  previous: QueryAnalysisState,
  current: QueryAnalysisState,
): QueryAnalysisEvent[] => {
  const events: QueryAnalysisEvent[] = []
  for (const id of new Set([...Object.keys(previous.analyses), ...Object.keys(current.analyses)])) {
    const before = previous.analyses[id]
    const analysis = current.analyses[id]
    if (!before && analysis) events.push({ kind: 'analysis-added', analysis })
    else if (before && !analysis) events.push({ kind: 'analysis-removed', analysis: before })
    else if (before && analysis && before.resultHash !== analysis.resultHash) {
      events.push({ kind: 'analysis-changed', previous: before, analysis })
    }
    const beforeDiagnostics = before?.diagnostics ?? []
    const diagnostics = analysis?.diagnostics ?? []
    if (JSON.stringify(beforeDiagnostics) !== JSON.stringify(diagnostics)) {
      events.push({
        kind: 'analysis-diagnostics-changed',
        queryId: id,
        previous: beforeDiagnostics,
        diagnostics,
      })
    }
  }
  return events.sort((left, right) => compareText(eventKey(left), eventKey(right)))
}

const eventKey = (event: QueryAnalysisEvent): string =>
  event.kind === 'analysis-diagnostics-changed'
    ? `${event.queryId}\u0000diagnostics`
    : `${event.analysis.query.id}\u0000${event.kind}`

const gateMessage = (
  subject: string,
  outcome: Exclude<GateOutcome, { kind: 'agreed' }>,
): string => {
  if (outcome.kind === 'undescribed') return `${subject} was not described: ${outcome.detail}`
  if (outcome.kind === 'param-arity') {
    return `${subject} has ${outcome.engine} parameters; PostgreSQL described ${outcome.database}`
  }
  if (outcome.kind === 'column-order') {
    return `${subject} column ${outcome.at + 1} disagrees with PostgreSQL`
  }
  return `${subject} has ${outcome.engine.length} columns; PostgreSQL described ${outcome.database.length}`
}

const hash = (content: string): string => createHash('sha256').update(content).digest('hex')

const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0
