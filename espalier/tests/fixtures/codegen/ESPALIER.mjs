export const description = 'whole projects and the code they generate'
export const guidance = `
Each scenario has the project under \`project/\`, the code it generates under a directory whose name ends
in \`expected\`, and Go tests that compile with that code under \`go-tests/\`. The main scenario lies at
this level. The expected trees are not rules' business: \`pnpm codegen-goldens:update\` writes them.
`
export const fold = true
