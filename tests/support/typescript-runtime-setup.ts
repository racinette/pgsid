import { tmpdir } from 'node:os'
import { placeTypescriptRuntime } from './typescript-runtime.js'

// Suites write generated projects beneath the run's temporary directory, so the runtime package
// placed there once is the dependency of each of them. Vitest runs this before any worker starts.
export default function setup(): void {
  placeTypescriptRuntime(tmpdir())
}
