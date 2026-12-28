export const description = 'binds an expression to the routines PostgreSQL would call for it'
export const guidance = `
Binding follows PostgreSQL's parser and planner: overloads, coercions, collations, domains and
constant folding resolve as \`parse_func.c\`, \`parse_coerce.c\` and \`clauses.c\` resolve them. Read the
rule in PostgreSQL's source before writing it, and never pick a candidate because the evaluator has
it.

What a routine computes is not decided here. That is the Rust operation of the same identity in
\`crates/check-evaluator\`; an unsupported routine is refused, by name.
`
