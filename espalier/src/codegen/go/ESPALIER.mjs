export const description = 'the Go target: packages for schemas and queries over pgx'
export const guidance = `
Trees are made in \`ast.ts\` and printed by Go's own printer, compiled to WebAssembly from \`wasm/\`.
\`type-mapping.ts\` chooses the Go type of a PostgreSQL type; the values themselves are in \`go/\`.
`
export const fold = true
