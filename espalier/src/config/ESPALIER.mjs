export const description = "the project's config file: its schema and its loading"
export const guidance = `
The config says what pgsid reads, where output goes and how it is generated. A fact about one table,
column, view or function is a note beside it in the SQL, never a key.

A new key goes in \`schema.ts\` with its default and bounds, and in the page of \`docs/\` that documents
its section: \`configuration.md\`, or the one of its language.
The page has a heading for each key, its whole path, and the first line under it states type, default,
allowed values and bounds. \`tests/unit/config-reference.test.ts\` compares the schema with the pages, both
ways; \`tests/unit/config.test.ts\` holds what is refused.

A target receives the config whole, so a key that changes only output needs no wiring. A key that
changes the database, the catalog or an analysis goes into the key under which \`project-runtime.ts\` keeps
that stage's result, or a running watch answers with the old one. A file that a key names is read there
too, by the reader that has it watched, and its content is part of the same key.
`
export const fold = true
