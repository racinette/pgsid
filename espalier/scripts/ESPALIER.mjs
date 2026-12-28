export const description = 'commands that build the assets, write generated sources, and measure'
export const guidance = `
Run them by the script of \`package.json\` that names them; those with a \`:generate\` have a \`:check\`,
which fails where the stored file differs. \`build-check-rust-wasm.sh\` runs the asset builds in their
order.
`
