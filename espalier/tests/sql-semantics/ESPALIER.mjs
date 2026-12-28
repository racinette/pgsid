export const description = "parity suites: PostgreSQL's answer against Rust, Go and TypeScript"
export const guidance = `
A suite observes its cases in PostgreSQL and runs the same cases through what production generates, in
each language. An expected value is PostgreSQL's, observed when the suite runs or stored by a
generator, never written from the evaluator's answer. Unknown and Unimplemented are answers too:
assert which.

\`check-<family>*.test.ts\` judges the evaluation of one family of types or callables;
\`<language>-*.test.ts\` what one target makes of it; \`<family>-values.test.ts\` the runtime packages'
public values.

A suite that compiles takes its directory and caches from \`tools/check-rust/parity.ts\` and
\`tests/support/\`, so that a killed run leaves nothing and its dependencies are recorded.
`
