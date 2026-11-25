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
}

export interface CodegenOutput {
  kind: string
  path: string
}

export interface QueryCodegenRoute {
  target: string
  outputs: readonly CodegenOutput[]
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

export interface CodegenRenderResult {
  artifacts: readonly CodegenArtifact[]
  diagnostics: readonly CodegenDiagnostic[]
}

export interface CodegenTarget {
  id: string
  key: string
  outputRoots: readonly string[]
  routeQuery(path: string): QueryCodegenRoute | undefined
  renderQueries(
    analyses: readonly QueryAnalysisItem[],
    route: QueryCodegenRoute,
  ): CodegenRenderResult
  routeExpression?(path: string): QueryCodegenRoute | undefined
  renderExpressions?(
    analyses: readonly QueryAnalysisItem[],
    route: QueryCodegenRoute,
  ): CodegenRenderResult
  renderSupport?(): CodegenRenderResult
  renderSchema?(input: CodegenSchemaInput): CodegenRenderResult
}
