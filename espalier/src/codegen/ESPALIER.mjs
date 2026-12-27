export const description = 'renders analysed schemas and queries as code in each language'
export const guidance = `
\`target.ts\` is the interface of a language, and \`registry.ts\` makes the targets a config asks for. A
target only renders: it does not read the database, and it returns its files instead of writing them.
Every file starts with the header of \`generated-header.ts\`, by which a later build knows it for its
own.

## A change of generated code

1. Find the text in the goldens under \`tests/fixtures/codegen/\`, and from there the module of the
   target that builds it. When the same fact shows in several languages, it belongs in \`shared/\`.
2. Build it with the AST helpers of the language (rule 26 of the root document).
3. Rewrite the goldens with \`pnpm codegen-goldens:update\` and read the difference: it shows every
   program that changes.
4. Run the target's own suites: \`tests/unit/{go,rust,typescript}-*.test.ts\`, and those of
   \`tests/sql-semantics/\` that compile and run the output.

A name that generated code calls in a runtime package is public to it. Changing it changes \`go/\`,
\`crates/pgsid\` or \`packages/runtime\` in the same commit.
`
