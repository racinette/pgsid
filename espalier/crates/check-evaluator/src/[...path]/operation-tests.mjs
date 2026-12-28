export const description = 'every file of operations is named by a test'
export const guidance = `
A test names an operation when it holds the name of its PostgreSQL routine, as a call, a cast's
function or a case's identity does. \`byOperator\` names the files whose routines the tests reach only by
operators, with the suite that does. Whether each single operation is implemented and has a case is
what \`pnpm sql-semantics:coverage\` reports.
`
export const aggregate = true
export const targets = ['operations/pg_catalog/*.rs']

const directory = 'crates/check-evaluator/src/operations/pg_catalog/'
const byOperator = {
  'integer_bitwise.rs': 'tests/sql-semantics/check-bitwise.test.ts',
  'path_operations.rs': 'tests/sql-semantics/check-path-operations.test.ts',
  'regex_name.rs': 'tests/sql-semantics/check-name-patterns.test.ts',
  'timestamp.rs': 'tests/sql-semantics/check-timestamp.test.ts',
  'timestamptz.rs': 'tests/sql-semantics/check-timestamptz.test.ts',
  'tsquery_match.rs': 'tests/sql-semantics/check-tsquery-match.test.ts',
}
const callable = /^pub fn (sql__\w+?__(\w+)__\w+?)\(/gm

export async function lint({ matches, read, files, emit }) {
  const cases = [
    ...(await files('tests/{sql-semantics,fixtures/sql-semantics}/**/*.ts')),
    ...(await files('tests/unit/query/worlds/*/*.sql')),
  ]
  const words = new Set()
  for (const path of cases)
    for (const [word] of (await read(path)).matchAll(/\w+/g)) words.add(word.toLowerCase())
  for (const { path } of matches) {
    const name = path.slice(directory.length)
    const callables = [...(await read(path)).matchAll(callable)]
    const named =
      callables.length === 0 ||
      callables.some(
        ([, rust, sql]) => words.has(sql.toLowerCase()) || words.has(rust.toLowerCase()),
      )
    if (byOperator[name] === undefined) {
      if (!named)
        emit({
          code: 'untested_operations',
          path,
          message: `no case names ${callables[0][2]} or another routine of the file`,
        })
    } else if (named)
      emit({ code: 'stale_operator_exception', path, message: 'a case names its routines now' })
    else if (!cases.includes(byOperator[name]))
      emit({ code: 'untested_operations', path, message: `${byOperator[name]} is not here` })
  }
  for (const name of Object.keys(byOperator))
    if (!matches.some(({ path }) => path === directory + name))
      emit({ code: 'stale_operator_exception', message: `${name} is no longer here` })
}
