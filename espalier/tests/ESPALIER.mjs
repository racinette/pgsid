export const description = 'suites and their data, by what they judge'
export const guidance = `
## Which suites to run

Never the whole of it: it takes hours. Name the files, with few workers:

\`\`\`sh
pnpm exec vitest run --maxWorkers=4 tests/unit/config.test.ts tests/unit/config-reference.test.ts
\`\`\`

- Find the suites of what you changed by \`git grep\` for the module's or the callable's name in
  \`tests/\`, and by the document of the part you changed.
- \`node --import tsx tools/check-rust/affected.ts\` prints the suites whose last recorded run no longer
  stands for the tree, with the reason for each. A suite without a record is always printed, so in a
  new checkout it prints them all.
- \`pnpm check-rust:build-wasm\` first, in a new checkout and after any change of Rust in \`crates/\` or
  \`tools/\`: the suites read the built assets, and a stale one answers for the old source.
- CI runs the affected suites on a push and every suite at night.

## Kinds

| Where | Kind | Cost |
| --- | --- | --- |
| \`unit/\` | one module, or the pipeline in one process | seconds, with an embedded database |
| \`unit/catalog/\` | what the snapshot captures of a schema | seconds |
| \`unit/query/\` | nullability and lineage over corpora of queries, against the database | minutes for a corpus |
| \`sql-semantics/\` | parity: the same cases in PostgreSQL, Rust, Go and TypeScript | a minute and more each; they compile |
| \`probe/\` | tools to look for faults, run by hand | not suites |

\`unit/codegen-goldens.test.ts\` and \`sql-semantics/check-regex-replace.test.ts\` run alone, with
\`--maxWorkers=1\`: their time limits do not allow for a loaded machine.
\`sql-semantics/check-worlds.test.ts\` and \`check-measurements.test.ts\` are among the longest.

\`support/\` is shared by the suites; a helper used by one directory stays in it.
`
