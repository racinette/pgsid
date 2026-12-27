export const description = 'measures how much of PostgreSQL the evaluator decides'
export const guidance = `
The reports go to \`artifacts/\`, which is not tracked. The suites of \`tests/sql-semantics/\` import the
collectors, so a change here selects them.
`
export const fold = true
