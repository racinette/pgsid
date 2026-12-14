import type { ProjectBuildState, ProjectDiagnostic } from './project-build.js'
import { mapRewrittenOffset } from './query-file.js'

export interface ByteRange {
  start: number
  end: number
}

// Where a project diagnostic points, in the bytes the build read, which the file on disk may no
// longer hold. A null path is a schema diagnostic no migration file owns, or a diagnostic about a
// query the build no longer holds; a null range covers the whole file.
export interface ProjectDiagnosticLocation {
  path: string | null
  content?: Buffer
  range: ByteRange | null
  related: readonly { range: ByteRange; message: string }[]
  // The query an analysis or codegen diagnostic is about; its range is that query's statement,
  // or the token in it PostgreSQL reported.
  queryName?: string
}

export const locateProjectDiagnostic = (
  item: ProjectDiagnostic,
  state: ProjectBuildState,
): ProjectDiagnosticLocation => {
  if (item.source === 'schema') {
    return {
      path: item.path,
      ...(item.content ? { content: item.content } : {}),
      range: item.diagnostic.range,
      related: item.diagnostic.relatedLocations ?? [],
    }
  }
  if (item.source === 'query') {
    const content = state.queryBatch.files[item.path]?.content
    return {
      path: item.path,
      ...(content === undefined ? {} : { content: Buffer.from(content) }),
      range: { start: item.diagnostic.start, end: item.diagnostic.end },
      related: [],
    }
  }
  const query = state.queryAnalysis.analyses[item.queryId]?.query
  if (!query) return { path: null, range: null, related: [] }
  const content = state.queryBatch.files[query.path]?.content
  const { definition } = query
  const position =
    item.source === 'analysis' && 'position' in item.diagnostic
      ? item.diagnostic.position
      : undefined
  // A placeholder's `$n` maps to its `@name`; every other byte is sent as the file holds it.
  const sourceOffset = (offset: number): number =>
    definition.sourceStart + mapRewrittenOffset(definition, offset)
  return {
    path: query.path,
    ...(content === undefined ? {} : { content: Buffer.from(content) }),
    range: position
      ? { start: sourceOffset(position.start), end: sourceOffset(position.end) }
      : { start: definition.sourceStart, end: definition.sourceEnd },
    related: [],
    queryName: query.name,
  }
}

// 1-based line and column of a byte offset. Lines end at LF only, so a CR before it ends no line.
// A column counts Unicode code points, so a tab counts one, as does a character outside the Basic
// Multilingual Plane: rustc counts the same way, where tsc counts UTF-16 units and go counts bytes.
export const lineColumn = (content: Buffer, offset: number): { line: number; column: number } => {
  const prefix = content.subarray(0, Math.max(0, Math.min(offset, content.length))).toString('utf8')
  const lineStart = prefix.lastIndexOf('\n') + 1
  let line = 1
  for (let index = prefix.indexOf('\n'); index >= 0; index = prefix.indexOf('\n', index + 1)) line++
  return { line, column: Array.from(prefix.slice(lineStart)).length + 1 }
}
