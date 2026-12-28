export const description =
  'the compiler: it reads migrations and queries, analyses them, and writes typed code'
export const guidance = `
## The path of a query

1. \`migration-discovery.ts\` lists the migrations as the project's migration tool orders them, and
   \`schema-builder.ts\` applies them to an embedded PostgreSQL. An extension that server lacks is
   created from a stub, by \`extensions/\`. Files that declare what the migrations do not make are applied
   last, held to that by \`stub-declarations.ts\`. The notes in the comments of all of them are read and
   followed by \`notes/\`.
2. \`catalog/\` reads that database into one snapshot. Everything after this step reads the snapshot;
   nothing asks the database what a type or a routine is again.
3. \`query-discovery.ts\`, \`query-source-loader.ts\` and \`query-file.ts\` find the query files and split
   them into named statements.
4. \`query-analysis.ts\` has PostgreSQL describe each statement through \`contract-gate.ts\`, then
   derives nullability, value lineage and the other facts with \`query/\`. \`schema-analysis.ts\` does
   the same for the relations. What a PL/pgSQL function returns is concluded in \`plpgsql/\`, which
   \`query/\` asks for each call and which reads the statements of a body by \`query/\`.
   \`note-contradictions.ts\` finds the notes that a body proves false.
5. Each target in \`codegen/\` renders the analyses to artifacts, held in memory.
6. \`artifact-writer.ts\` writes the artifacts that changed.

\`project-build.ts\` computes steps 3 to 5 for one state of the inputs, \`project-coordinator.ts\` orders
builds, \`project-runtime.ts\` acquires the inputs, and \`project-watcher.ts\` starts it again. The
command line and the language server are two consumers of \`project-runtime.ts\`.

A CHECK, or any expression evaluated outside the server, takes another path: \`sql-semantics/\` binds
it to the routines PostgreSQL would call, \`codegen/shared/\` writes it as Rust that calls the
maintained evaluator, and the transpiler gives the same program in Go and TypeScript.

## Directions

A module imports from its own layer and the layers listed before it, for types as for values:

1. text: \`ast.ts\`, \`errors.ts\`, \`logger.ts\`, \`query-file.ts\`, \`sql-parser.ts\`, \`sql-scanner.ts\`,
   \`config/\` and \`extensions/extension-name.ts\`
2. \`extensions/\`
3. the TypeScript part of the transpiler, \`tools/check-transpiler/typescript/\`
4. \`postgres/\`
5. \`catalog/\`
6. \`notes/\`
7. \`sql-semantics/\`
8. the form of what a PL/pgSQL body concludes: \`plpgsql/conclusions.ts\` and \`plpgsql/values.ts\`
9. \`query/\`
10. the rest of \`plpgsql/\`
11. analysis: \`contract-gate.ts\`, \`note-contradictions.ts\`, \`query-analysis.ts\`, \`query-batch.ts\`,
    \`schema-analysis.ts\`, \`schema-builder.ts\`, \`stub-declarations.ts\`, and the target interface, \`codegen/target.ts\`
12. \`codegen/shared/\`
13. \`codegen/go/\`, \`codegen/rust/\` and \`codegen/typescript/\`, none of which imports another
14. \`codegen/registry.ts\` and \`codegen/runtime-version.ts\`
15. project: discovery, loading, building, coordinating, watching and writing
16. \`language-server/\`
17. the entry points

The \`module-directions\` rule holds this list. An import that goes the other way today carries an
\`espalier-debt\` comment that says what would pay it. Such an import is not a precedent. A new one
fails the check: move the shared part down a layer instead of adding a comment.

A new directory takes a place in the list, in the rule, and an \`ESPALIER.mjs\`.

## A new diagnostic

The stage that finds the fault reports it, with a \`code\` in kebab case (or PostgreSQL's SQLSTATE), a severity and a message that
says what the reader can change:

- a migration or a function body: \`errors.ts\` and \`schema-builder.ts\`
- a stub of an extension: \`extensions/stub-file.ts\`, with its place in the stub
- a declaration of what the migrations do not make: \`stub-declarations.ts\`
- a note: \`notes/\`, and \`note-contradictions.ts\` where a body proves it false
- the text of a query file: \`query-file.ts\` and \`query-batch.ts\`
- a statement's description, nullability or lineage: \`query-analysis.ts\`
- what a language cannot express: the query or schema module of that target, through the
  \`CodegenDiagnostic\` of \`codegen/target.ts\`; look for the same refusal in the other two targets

Its test is in the suite of that module in \`tests/unit/\`.

\`diagnostic-location.ts\` gives every diagnostic its place in the source, for the command line and
the editor alike. A diagnostic with another kind of source needs a case there and in
\`language-server/diagnostics.ts\`.

## A new migration tool

Add the tool to \`migrationSourceSchema\` in \`config/schema.ts\`, then the files it takes and their
order, and the part of a file that sets the schema up, in \`migration-discovery.ts\`. Take both from
the tool's source, not from its documentation. The switches over the tools are exhaustive, so the
type checker names what is missing. Document the key in \`docs/configuration.md\` and in the
example of \`README.md\`, and test in \`tests/unit/migration-discovery.test.ts\`.
`
