export const description =
  'what the targets have in common: an expression as Rust, its settings, its inputs, and types'
export const guidance = `
The \`check-*\` modules turn a bound expression into a call of the evaluator:

- \`check-inputs.ts\` decides which values a check reads, and \`check-atom-support.ts\` which forms the
  evaluator can take
- \`check-rust-evaluator.ts\` writes the evaluator of one expression in Rust, as a tree
- \`check-rust-source.ts\` links it with the maintained sources, and \`check-rust-transpile.ts\` runs the
  transpiler over the whole
- \`settings.ts\` lists every server setting generated code may depend on

The Rust written here selects maintained operations and orders their evaluation; it computes
nothing. It keeps to the narrow dialect stated at \`tests/fixtures/sql-semantics/projects/\`.
`
