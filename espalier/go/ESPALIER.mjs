export const description =
  'the Go runtime module: PostgreSQL values with their pgx codecs, which generated Go imports'
export const guidance = `
A file holds one family of types, with its test beside it. A value does nothing by itself that
PostgreSQL decides: it calls the evaluator, translated into \`checkruntime/\`, \`langruntime/\`,
\`pg_catalog/\` and \`regexengine/\`. Those directories, and the files a rule here calls written, come
from \`pnpm runtime-packages:build\` and are absent in a new checkout.

Everything exported is public API. The names and the behaviour are those of \`docs/go-values.md\`.
`
