export const description = 'the TypeScript runtime package, which generated TypeScript imports'
export const guidance = `
A family of types has three modules: the class in \`src/\`, its \`-codec.ts\` for the wire, and its
functions in \`src/pg/\`, which take and return the class. \`src/pg/element-types/\` gives each type as an
element of arrays and ranges.

The package imports nothing of the compiler. \`src/evaluator/\` is the evaluator translated; it is
absent in a new checkout, and \`pnpm runtime-packages:build\` writes it. A new module that programs
import takes an entry in the \`exports\` of \`package.json\`. After a change of an export, the same
command also rewrites the facts the compiler keeps of them.
`
export const fold = true
