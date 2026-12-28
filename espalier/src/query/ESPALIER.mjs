export const description =
  "what is known of a statement's rows and parameters beyond PostgreSQL's description"
export const guidance = `
## A nullability rule

\`nullability-walk.ts\` decides each output column, and defaults to nullable: a claim of not null needs
a reason PostgreSQL enforces, for every row, under every search path and setting. The parts it calls
each hold one kind of reason:

- \`statement-nodes.ts\`, \`scope.ts\`, \`relation-keys.ts\` and \`row-counts.ts\`: what the parse tree says,
  which relations are visible with what is known of their rows, which row must be there, and how many
  rows a part gives. The \`walk-parts\` rule holds their order.
- \`operators.ts\` and \`builtin-totality-tables.ts\`: which builtins never turn a value into NULL. They
  are data, checked against the server by \`tests/unit/query/totality-probe.test.ts\`.
- \`check-entailment.ts\` and \`check-grounder.ts\`: what validated constraints prove
- \`closed-truths.ts\`, \`comparison-groundings.ts\`, \`subtree-evaluator.ts\`, \`written-value-guards.ts\`:
  what PostgreSQL answers for the closed parts of the statement
- \`param-nullability.ts\`: which parameters the statement refuses as NULL
- \`function-columns.ts\` and \`plpgsql/\`: which columns a called function declares, and what its body
  says of NULL in them
- \`check-cases.ts\` and \`case-cover.ts\`: which states of several columns occur together
- \`value-lineage.ts\`: where a column's value comes from

## A claim that is wrong

A column claimed not null that PostgreSQL returns as NULL is worse than one left nullable: generated code
relies on it. First see it, and which rule claims it:

\`\`\`sh
node --import tsx --input-type=module -e "
import { ProbeLoop } from './tests/probe/harness.ts'
const loop = await ProbeLoop.create(['CREATE TABLE held (id int, n int)'])
const seen = await loop.run({ id: 'held', sql: 'SELECT max(n) AS n FROM held', seed: ['INSERT INTO held VALUES (1, NULL)'] })
console.log(seen.violations, seen.traced, seen.error, seen.pgError)
process.exit(0)"
\`\`\`

\`violations\` names the columns a row contradicts, and \`traced\` gives the reason of each claim, whose
words are in the source of the rule. The case, with rows that show the NULL, goes in
\`tests/unit/query/null-claims.test.ts\`, or in \`row-evidence-inference.test.ts\` where a WHERE or a CHECK
was believed of another version of the row. Narrow the rule to what PostgreSQL enforces; do not except
the one query. Then run \`null-claims\`, \`nullability-soundness\`, \`nullability-walk\` and \`worlds-contract\`
there.

## A claim that is missing

Start with a failing fixture in \`tests/unit/query/fixtures/\`, or in a world when it needs a schema of
its own, whose contract is derived from PostgreSQL before the engine is asked. The model is in
\`docs/nullability-walk.md\`, \`docs/row-versions.md\`, \`docs/argument-nullability.md\` and
\`docs/output-contract.md\`.

A shape the analysis does not cover widens to nullable or refuses the statement. It never guesses.
`
