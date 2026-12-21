export const description = 'the runtime crate: values of PostgreSQL types over the evaluator crates'
export const fold = true
export const guidance = `
Native only: nothing here is translated, and no manifest module lists a file of
it. The crate holds the values of PostgreSQL types with their driver codecs, and
reaches the evaluator through the two evaluator crates, as path dependencies.
`
