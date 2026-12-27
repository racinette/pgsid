export const description = 'loads the parser before its synchronous entry point is used'
export const guidance = `
Import \`parseSync\` from here, never from \`libpg-query\`: it fails until the parser's module is loaded.
`
