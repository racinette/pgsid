import { checkSourceGraph } from '../../../tools/check-transpiler/dialects/source-graph.mjs'
import { sqlErrorCodeIssues } from '../../../tools/check-transpiler/dialects/sql-error-codes.mjs'

export const description = 'the linked graph of transpiled modules'
export const guidance = `
The modules the manifest names link into one graph the CHECK transpiler
accepts: its syntax, types and ownership, and each module referring only to the
modules it declares. The generated tables link in as the asset build produces
them. A rejection is reported at the item the transpiler stopped at, or on the
manifest when no single item failed.

Every SQL error raised in the linked graph carries a fixed, named, non-zero
\`u32\` constant at the raising site; only the thin \`SqlError\` constructors in
\`check-evaluator/src/values.rs\` forward a \`u32\` error-code parameter.
`

// The manifest's paths are relative to the crates.
const crates = 'crates/'
const manifest = `${crates}check-sources.json`

export const aggregate = true
export const targets = ['check-sources.json', '**/*.rs']

export async function lint({ read, files, emit, addons }) {
  const graph = await checkSourceGraph(JSON.parse(await read(manifest)), {
    list: async (directory) =>
      (await files(`${crates}${directory}/*.rs`)).map((path) => path.slice(crates.length)),
    read: (path) => read(crates + path),
    generated: addons.generated,
  })
  const { document, error } = addons.parse({ ...graph, locations: true })
  if (error !== undefined) {
    const located = /^(crates\/[^:]+?)(?::(\d+):(\d+))?: ([^]*)$/.exec(error)
    if (!located)
      return emit({
        code: 'outside_transpiler_dialect',
        message: error,
        path: manifest,
      })
    const [, path, line, column, message] = located
    return emit({
      code: 'outside_transpiler_dialect',
      message,
      path,
      ...(line && { line: Number(line), column: Number(column) }),
    })
  }
  for (const issue of sqlErrorCodeIssues(document)) emit(issue)
}
