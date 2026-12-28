import type { GoImport } from './ast.js'
import { InvalidTypeMappingError } from '../shared/invalid-type-mapping.js'

/** A package a type names, with the name its file gives it. */
export interface GoTypeImport {
  path: string
  as?: string
}

export const normalizeGoImports = (imports: readonly GoTypeImport[]): GoImport[] => {
  const aliases = new Map<string, string | undefined>()
  for (const item of imports) {
    const previous = aliases.get(item.path)
    if (aliases.has(item.path) && previous !== item.as) {
      throw new InvalidTypeMappingError(
        `Go import ${JSON.stringify(item.path)} is given conflicting aliases`,
      )
    }
    aliases.set(item.path, item.as)
  }
  const names = new Map<string, string>()
  for (const [path, configured] of aliases) {
    const alias = configured ?? path.split('/').at(-1)!
    if (alias === '_' || alias === '.') continue
    const previous = names.get(alias)
    if (previous && previous !== path)
      throw new InvalidTypeMappingError(
        `Go imports ${JSON.stringify(previous)} and ${JSON.stringify(path)} share alias ${JSON.stringify(alias)}`,
      )
    names.set(alias, path)
  }
  return [...aliases]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([path, alias]) => ({ path, ...(alias ? { alias } : {}) }))
}
