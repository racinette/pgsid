import { readdirSync } from 'node:fs'
import { join } from 'node:path'

// The module files of the tree: what a suite can import by a relative path, and so what its
// import graph is read from.

const moduleExtensions = /\.(?:ts|mts|cts|tsx|js|mjs|cjs|json)$/u

// Directories that hold no module a suite imports by a relative path: packages come from the lockfile,
// and the rest is build or tool output.
export const skippedDirectories = new Set([
  'node_modules',
  '.git',
  'artifacts',
  'dist',
  'release',
  'target',
  'coverage',
  '.pgsid',
])

export const isModulePath = (path: string): boolean =>
  moduleExtensions.test(path) && !path.split('/').some((part) => skippedDirectories.has(part))

// Every module file of the tree, as paths relative to the root.
export function moduleFiles(root: string): string[] {
  const files: string[] = []
  const walk = (directory: string) => {
    for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
      const path = directory ? `${directory}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (!skippedDirectories.has(entry.name)) walk(path)
      } else if (entry.isFile() && moduleExtensions.test(entry.name)) files.push(path)
    }
  }
  walk('')
  return files.sort()
}
