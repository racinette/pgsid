export const description =
  "what is known of a statement's rows and parameters beyond PostgreSQL's description"
export const guidance = `
## A nullability rule

\`nullability-walk.ts\` decides each output column, and defaults to nullable: a claim of not null needs
a reason PostgreSQL enforces, for every row, under every search path and setting. The parts it calls
each hold one kind of reason:

- \`operators.ts\` and \`builtin-totality-tables.ts\`: which builtins never turn a value into NULL. They
  are data, checked against the server by \`tests/unit/query/totality-probe.test.ts\`.
- \`check-entailment.ts\` and \`check-grounder.ts\`: what validated constraints prove
- \`closed-truths.ts\`, \`comparison-groundings.ts\`, \`subtree-evaluator.ts\`, \`written-value-guards.ts\`:
  what PostgreSQL answers for the closed parts of the statement
- \`param-nullability.ts\`: which parameters the statement refuses as NULL
- \`value-lineage.ts\`: where a column's value comes from

Start with a failing fixture in \`tests/unit/query/fixtures/\`, or in a world when it needs a schema of
its own, whose contract is derived from PostgreSQL before the engine is asked. The model is in
\`docs/nullability-walk.md\`, \`docs/argument-nullability.md\` and \`docs/output-contract.md\`.

A shape the analysis does not cover widens to nullable or refuses the statement. It never guesses.
`
