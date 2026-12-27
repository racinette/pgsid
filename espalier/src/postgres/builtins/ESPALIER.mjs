export const description =
  "the inventory of PostgreSQL's builtin functions, operators, casts and types"
export const guidance = `
The generated files are the server's own catalog, so a missing or wrong entry is never corrected in
them: change \`scripts/generate-builtin-inventory.ts\` and run \`pnpm builtin-inventory:generate\`.
\`rust-name.ts\` makes the name a callable has in the evaluator from its identity in \`pg_proc\`.
`
export const fold = true
