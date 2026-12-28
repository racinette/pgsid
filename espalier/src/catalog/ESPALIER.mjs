export const description = "the snapshot of a project's database that every later stage reads"
export const guidance = `
\`snapshot.ts\` reads the snapshot and \`types.ts\` declares it. A stage that needs another fact of the
database gets it by a new field here, never by a query of its own, so that a build is a function of
the snapshot and a cached render is known to be stale when the snapshot differs.

A constant in a stored expression is kept by PostgreSQL as bytes of its type's internal form. Each
\`*-constant-storage.ts\` reads one family of those forms, and says when it cannot.

Tests are in \`tests/unit/catalog/\`.
`
