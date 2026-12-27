export const description = "runs the evaluator's suites and records what each depended on"
export const guidance = `
Every run of a suite leaves a record of what it read and called. \`affected.ts\` compares the records
with the tree and prints the suites whose result can differ, each with the reason. \`check-fast.sh\`
runs those, \`check.sh\` runs all, and \`check-tools.sh\` runs what is not a suite.
`
export const fold = true
