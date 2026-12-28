import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { locateProjectDiagnostic } from '../../src/diagnostic-location.js'
import { ProjectSchemaError, buildProject } from '../../src/project-runtime.js'

export interface BuiltNotes {
  /** Each diagnostic as `severity path "the text at its place": message`. */
  readonly diagnostics: readonly string[]
  /** The columns a query is known to give no NULL in, by the query's name. */
  readonly notNull: Readonly<Record<string, readonly string[]>>
  /** The columns of a query that are NULL together, by the query's name. */
  readonly together: Readonly<Record<string, readonly (readonly string[])[]>>
}

const CONFIG = `migrations: [{ tool: sql, paths: [migrations/*.sql] }]
sql:
  paths: [queries/*.sql]
`

/** Builds a project of the files given, whose config may be among them. */
export async function buildNotes(files: Readonly<Record<string, string>>): Promise<BuiltNotes> {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-notes-'))
  try {
    await mkdir(join(root, 'queries'))
    for (const [path, content] of Object.entries({ 'pgsid.yaml': CONFIG, ...files })) {
      await mkdir(dirname(join(root, path)), { recursive: true })
      await writeFile(join(root, path), content)
    }
    const placed = (
      path: string | null,
      content: Buffer | undefined,
      range: { start: number; end: number } | null,
      { severity = 'error', message }: { severity?: string; message: string },
    ) =>
      `${severity} ${path}${range && content ? ` ${JSON.stringify(content.subarray(range.start, range.end).toString())}` : ''}: ${message}`
    try {
      const { state } = await buildProject({ baseDirectory: root })
      const analyses = Object.values(state.queryAnalysis.analyses)
      return {
        diagnostics: state.diagnostics.map((item) => {
          const { path, content, range } = locateProjectDiagnostic(item, state)
          return placed(path, content, range, item.diagnostic)
        }),
        notNull: Object.fromEntries(
          analyses.map(({ query, contract }) => [
            query.name,
            contract.outputs.flatMap(({ name, notNull }) => (notNull ? [name] : [])),
          ]),
        ),
        together: Object.fromEntries(
          analyses.map(({ query, contract }) => [
            query.name,
            contract.outputPresenceGroups.map(({ columns }) =>
              columns.map((column) => contract.outputs[column]!.name),
            ),
          ]),
        ),
      }
    } catch (error) {
      if (!(error instanceof ProjectSchemaError)) throw error
      return {
        diagnostics: error.diagnostics.map((item) =>
          placed(error.path, error.content, item.range, item),
        ),
        notNull: {},
        together: {},
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
