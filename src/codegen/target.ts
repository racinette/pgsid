import type { CatalogSnapshot } from '../catalog/types.js'
import type { QueryAnalysisItem } from '../query-analysis.js'
import type { SchemaDomainLiterals, SchemaRelationAnalyses } from '../schema-analysis.js'

export interface CodegenSchemaInput {
  catalog: CatalogSnapshot
  relations: SchemaRelationAnalyses
  domains?: SchemaDomainLiterals
  // The dimension counts query and expression entries declare, which values the schema output
  // holds may have to represent.
  declaredDimensions?: readonly (number | readonly number[])[]
  // The analysed queries routed to the target that write rows, whose checks before a statement is
  // sent may call code the schema output holds.
  queries?: readonly QueryAnalysisItem[]
}

export interface CodegenOutput {
  kind: string
  path: string
}

// An output of a route, with the output root it lies under: what every output under one root
// shares, the target writes once there. An output without a root is its own.
export interface CodegenRouteOutput extends CodegenOutput {
  root?: string
}

export interface QueryCodegenRoute {
  target: string
  outputs: readonly CodegenRouteOutput[]
  // Set on the route of an expression file, whose entries render as expression functions.
  expressions?: true
}

export interface CodegenArtifact extends CodegenOutput {
  content: string
}

export interface CodegenDiagnostic {
  code: string
  severity: 'warning' | 'error'
  queryId: string
  message: string
}

// `Shared` is what a render leaves for files the target writes once for all its renders.
export interface CodegenRenderResult<Shared = unknown> {
  artifacts: readonly CodegenArtifact[]
  diagnostics: readonly CodegenDiagnostic[]
  shared?: readonly Shared[]
}

export interface CodegenTarget<Shared = unknown> {
  id: string
  key: string
  outputRoots: readonly string[]
  // The manifests the target looked for, found or not, such as the go.mod whose module path an
  // output's import path starts with: one appearing, changing or going away changes the output.
  readonly manifests?: readonly string[]
  routeQuery(path: string): QueryCodegenRoute | undefined
  renderQueries(
    analyses: readonly QueryAnalysisItem[],
    route: QueryCodegenRoute,
  ): CodegenRenderResult<Shared>
  routeExpression?(path: string): QueryCodegenRoute | undefined
  renderExpressions?(
    analyses: readonly QueryAnalysisItem[],
    route: QueryCodegenRoute,
  ): CodegenRenderResult<Shared>
  renderSupport?(): CodegenRenderResult<Shared>
  renderSchema?(input: CodegenSchemaInput): CodegenRenderResult<Shared>
  // Set where the schema render writes what the modules of the queries routed to the target call.
  readonly schemaReadsQueries?: true
  // The files built from what the other renders left, in any order.
  renderShared?(shared: readonly Shared[]): CodegenRenderResult
}
