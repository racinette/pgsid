export const description = 'the decidable part of the rules for documents'
export const guidance = `
An \`espalier-debt\` comment on a line records what the line breaks today. Remove it with the breach. Do
not add one for a new document: adding needs a person's approval, which CI asks for.
`

const longest = 300
// The configuration reference is about files of the user's project.
const aboutPaths = /^docs\/configuration/

export async function lint({ path, read, emit }) {
  const lines = (await read()).trimEnd().split('\n')
  const report = (code, message, line = 1) => emit({ code, message, line })
  if (!/^# \S/.test(lines[0])) report('missing_title', 'a document opens with its title')
  if (lines.length > longest)
    report('too_long', `${lines.length} lines; over ${longest} it is two subjects`, longest)
  let fenced = false
  for (const [index, line] of lines.entries()) {
    if (/^\s*```/.test(line)) fenced = !fenced
    if (/[\w-]+\.md\b/i.test(line))
      report('names_document', 'a document names no other document', index + 1)
    // A command a reader runs has to name its script.
    if (
      !fenced &&
      /(?<![\w./-])(src|crates|tests|tools|scripts|packages)\/[\w./-]+/.test(line) &&
      !aboutPaths.test(path)
    )
      report('names_source', 'a document names no source file', index + 1)
  }
}
