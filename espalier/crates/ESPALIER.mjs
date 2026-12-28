export const description = 'Rust crates that run natively and translate to Go and TypeScript'
export const guidance = `
The Rust here runs natively and is also translated to Go and TypeScript by the
CHECK transpiler. The manifest names the modules the transpiler links into one
graph, and the transpiler accepts one Rust dialect across that graph. A module
may be held to a narrower dialect, stated by a constraint beside its files, so
that each module keeps to the constructs its own translation needs.

Crate roots, build scripts and integration tests are native only and are never
translated.

The runtime crate is native only. It depends on the translated crates and is
not one of them.

## The semantics of a builtin

1. \`pnpm sql-semantics:coverage\` prints, for every callable, whether the evaluator has it. One it
   lacks may still be answered: \`git grep\` for its name in \`src/sql-semantics/\` and
   \`src/codegen/shared/\`, which rewrite some to others. Then
   \`node --import tsx scripts/dump-pg-callable-identifiers.ts\` writes the name each routine has in the
   evaluator to \`artifacts/check-rust-spike/catalog-identifiers.tsv\`. An operator and a cast use the
   routine beneath them.
2. Read the routine in PostgreSQL's source: its result, its errors in their order, and every setting
   or catalog row it reads.
3. Write it in the file of its family in \`check-evaluator/src/operations/pg_catalog/\`. A new file is
   also included in \`check-evaluator/src/lib.rs\`; the manifest takes the directory whole. The rules
   for the body are in the document of \`check-evaluator/\`, and what is particular to the family in
   \`check-evaluator/families/\`.
4. An ordinary call needs nothing more: binding finds it by its identity. A routine that takes facts
   beside its arguments, such as a collation or a time zone, is prepared in \`src/sql-semantics/\` and
   \`src/codegen/shared/\`; follow one of its family.
5. Build the assets with \`pnpm check-rust:build-wasm\`, run
   \`cargo test --locked --manifest-path crates/check-evaluator/Cargo.toml\`, and give the routine cases
   in the suite of its family in \`tests/sql-semantics/\`, compared with PostgreSQL in every language.

## A value type

One change carries all of it, and \`docs/{rust,go,typescript}-values.md\` describe the result:

- the values: \`pgsid/src/\`, declared in its \`values.rs\`, or in \`evaluator-values.rs\` where it calls
  the evaluator; \`go/\`; \`packages/runtime/src/\`, a class and a \`-codec\`, with its functions in \`pg/\`,
  their place in \`pg/index.ts\` and \`pg/element-types/\`, and an entry in the package's \`exports\`
- its conversion to the evaluator's value and back: \`check-evaluator/src/values.rs\`, \`wrap\` and
  \`unwrap\` in each package, and Go's \`codecs.go\` or \`system_codecs.go\`
- which catalog type it is: \`src/sql-semantics/catalog-types.ts\`
- the type each target gives a column and a parameter: \`type-mapping.ts\` in each of
  \`src/codegen/{go,rust,typescript}/\`, and how a check takes it: \`catalog-checks.ts\` and
  \`check-public-inputs.ts\` in \`go/sql/\`, \`catalog-checks.ts\` and \`codecs.ts\` in \`typescript/sql/\`,
  \`checks.ts\` and \`assets/check-inputs.rs\` in \`rust/\`
- the family's entry in the \`value-families\` rule, its tests in the crate and in \`go/\`, and its suite
  \`tests/sql-semantics/<family>-values.test.ts\`, which holds the three against PostgreSQL;
  suites that need such a value make it through \`tests/sql-semantics/public-value-constructors.ts\`

What a value computes comes from the evaluator. A language that computes it by itself gives, sooner
or later, another answer than the other two.
`
