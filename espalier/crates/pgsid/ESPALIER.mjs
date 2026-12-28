export const description =
  'the Rust runtime crate: PostgreSQL values with their driver codecs, which generated Rust uses'
export const guidance = `
Native only: nothing here is translated, and no manifest module lists a file of
it. The crate holds the values of PostgreSQL types with their driver codecs, and
reaches the evaluator through the two evaluator crates, as path dependencies.

\`connection.sql\` is the one query every language asks its server's settings with. After a change,
\`pnpm runtime-packages:build\` copies it into the Go module and the TypeScript package.
`
export const fold = true
