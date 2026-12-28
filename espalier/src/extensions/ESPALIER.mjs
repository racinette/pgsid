export const description =
  'stubs: SQL files that stand for the extensions the embedded server does not have'
export const guidance = `
\`stub-writer.ts\` reads the catalogs of a database that has the extension and writes its stub, for
\`pgsid stub\`. \`stub-file.ts\` reads a stub and has the embedded server create the extension from it.
\`stub-options.ts\` takes out of a migration the storage options the server would refuse.

What a kind of object needs is a pair: the writer declares it, and the embedded server must accept the
declaration unedited. \`tests/sql-semantics/extension-stub-command.test.ts\` holds both against real
extensions and needs \`PGSID_TEST_SERVER_URL\`; without it the suite is skipped, not passed.
\`tests/unit/extension-stubs.test.ts\` judges how migrations and generated code use a stub.

A stub declares and does not do. What its body says is not evidence: no fact is concluded from a
function of a stub. What the writer leaves out it lists in the file, for the reader to see.
The model is in \`docs/extension-stubs.md\`.
`
