import { join } from 'node:path'
import { go, printGoFile } from './ast.js'
import { goProjectPackage } from './nulls.js'
import { goRuntimeModule } from './runtime-source.js'
import { generatorVersion } from '../shared/generator-version.js'

// The constant the runtime package of a version declares, which code generated for it names.
export const goVersionConstant = (version: string): string =>
  `IsVersion${version.replace(/[^0-9A-Za-z]/gu, '_')}`

// The file of a project's own package that names the runtime package's version, so that the
// package compiles against no other.
export function renderGoVersion(version: string, runtimePath: string): string {
  return printGoFile({
    package: goProjectPackage,
    imports: [{ alias: 'pgsid', path: runtimePath }],
    declarations: [go.const('_', go.selector(go.ident('pgsid'), goVersionConstant(version)))],
  })
}

// The version's file in the project's own package beneath a value directory.
export const goVersionArtifact = (valueDirectory: string): { path: string; content: string } => ({
  path: join(valueDirectory, goProjectPackage, 'version.go'),
  content: renderGoVersion(generatorVersion(), goRuntimeModule),
})
