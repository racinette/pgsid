export const description = 'the decidable part of the rules for documents'
export const guidance = `
\`outside\` names what each document breaks today. An entry that no longer holds is reported.
`

const longest = 300
const outside = {
  'docs/postgres-array-dimensions.md': ['missing_title'],
  'docs/configuration-rust.md': ['names_document'],
  'docs/consumer-design.md': ['names_document'],
  'docs/typescript-zod.md': ['names_document'],
  'docs/deparser-limitations.md': ['names_document', 'names_source'],
  'docs/character-types.md': ['names_source'],
}
// The configuration reference is about files of the user's project.
const aboutPaths = /^docs\/configuration/

export async function lint({ path, read, emit }) {
  const lines = (await read()).trimEnd().split('\n')
  const known = new Set(outside[path])
  const met = new Set()
  const report = (code, message, line = 1) => {
    met.add(code)
    if (!known.has(code)) emit({ code, message, line })
  }
  if (!/^# \S/.test(lines[0])) report('missing_title', 'a document opens with its title')
  if (lines.length > longest)
    report('too_long', `${lines.length} lines; over ${longest} it is two subjects`, longest)
  for (const [index, line] of lines.entries()) {
    if (/[\w-]+\.md\b/i.test(line))
      report('names_document', 'a document names no other document', index + 1)
    if (
      /(?<![\w./-])(src|crates|tests|tools|scripts|packages)\/[\w./-]+/.test(line) &&
      !aboutPaths.test(path)
    )
      report('names_source', 'a document names no source file', index + 1)
  }
  for (const code of known)
    if (!met.has(code))
      emit({ code: 'stale_doc_exception', message: `the doc-form rule still excuses ${code}` })
}
