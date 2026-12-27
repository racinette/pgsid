export const description = "suites of the compiler's modules and of the pipeline in one process"
export const guidance = `
A suite is named after the module or the behaviour it judges; \`go-\`, \`rust-\` and \`typescript-\` start
the names of a target's. A case that compares results with PostgreSQL in every language belongs in
\`tests/sql-semantics/\`.

\`codegen-goldens.test.ts\` generates whole projects and compares them with the trees of
\`tests/fixtures/codegen/\`; \`pnpm codegen-goldens:update\` rewrites them.
`
