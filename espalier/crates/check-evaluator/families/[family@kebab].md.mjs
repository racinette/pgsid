export const description = 'the rules of one family of types'
export const guidance = `
What an author of the family's operations would do wrong without it: how the payload holds a value,
which rule of PostgreSQL is easy to miss, what is unknown and why, which suites judge it. After the
title, a line \`Files:\` names its operations by patterns. A rule for every operation belongs in the
document of the crate, not here.
`

const operations = 'crates/check-evaluator/src/operations/pg_catalog'

export async function lint({ read, files, emit }) {
  const lines = (await read()).split('\n')
  if (!/^# \S/.test(lines[0]))
    emit({ code: 'missing_title', message: 'a document opens with its title', line: 1 })
  if (!lines[2]?.startsWith('Files: '))
    emit({ code: 'missing_files', message: 'the title is followed by a line `Files: `', line: 3 })
  for (const [index, line] of lines.entries())
    for (const [, name] of line.matchAll(/`([\w*/.-]+\.(?:rs|ts))`/g)) {
      const pattern = name.includes('/') ? name : `${operations}/${name}`
      if ((await files(pattern)).length === 0)
        emit({ code: 'no_such_file', message: `${pattern} matches no file`, line: index + 1 })
    }
}
