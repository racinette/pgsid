export const description = 'what the compiler ships beside its own code'
export const guidance = `
Most of this directory is built by \`pnpm check-rust:build-wasm\` and is not tracked. A test that reads
evaluator sources reads these assets, not the crates: build them again after a change of Rust, or it
tests the previous one.
`
export const fold = true
