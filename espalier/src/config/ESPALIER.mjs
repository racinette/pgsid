export const description = "the project's config file: its schema and its loading"
export const guidance = `
A new key goes in \`schema.ts\` with its default and bounds, and in the page of \`docs/\` that documents
its section: \`configuration.md\`, or the one of its language.
\`tests/unit/config-reference.test.ts\` compares the schema with those pages, both ways. A target
receives the config whole, so a key that changes output needs no wiring to invalidate a build.
`
export const fold = true
