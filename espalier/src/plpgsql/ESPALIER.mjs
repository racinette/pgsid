export const description =
  'what a PL/pgSQL function returns, concluded from its body without running it'
export const guidance = `
The path of a body:

1. \`parser.ts\` has the server's own parser read it, \`declarations.ts\` finds in the text what the
   parser does not give, and \`tree.ts\` makes of both the statements that are followed.
2. \`analysis.ts\` follows the statements with a state of the variables, whose form and joins are in
   \`values.ts\`.
3. \`expressions.ts\` reads an expression or a query of the body by the analysis of \`query/\`, with the
   variables as columns, which \`names.ts\` binds and \`types.ts\` types.
4. \`conclusions.ts\` draws from the outcomes the conditions and what a query asks of them.
   \`index.ts\` answers by function and follows calls between functions.

\`temporary-relations.ts\` is apart: it makes the temporary tables a body creates before
plpgsql_check judges the body.

## A new conclusion

- What a statement or a kind of value says: \`analysis.ts\` or \`expressions.ts\`. A shape that is not
  followed gives unknown and leaves every variable it can set unknown; it never keeps what was known.
- What the outcomes say together: \`conclusions.ts\`.
- What a query takes from it: \`query/nullability-walk.ts\` or \`query/value-lineage.ts\`, through the
  catalog.

Begin with a case in \`tests/unit/plpgsql/conclusions.test.ts\`, which runs the function and compares
its rows with what is concluded. A construct that \`random-bodies.ts\` there can write belongs in it too:
it finds the wrong claims nobody thought of. The model is in \`docs/plpgsql-bodies.md\`.
`
