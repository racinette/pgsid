export const description =
  'the TypeScript target: types, query functions, validators and zod schemas'
export const guidance = `
Trees are made with \`ts.factory\`, through \`ast.ts\`. \`type-mapping.ts\` chooses the TypeScript type of a
PostgreSQL type; the values themselves are in \`packages/runtime\`, and \`runtime-helpers.ts\` knows what
that package exports.
`
export const fold = true
