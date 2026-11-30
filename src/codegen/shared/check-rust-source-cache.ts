import type { CheckRustSource } from './check-rust-source.js'

export function checkRustSourceCallables(source: CheckRustSource): Set<string> {
  return new Set(
    source.modules.flatMap((module) =>
      module.files.flatMap((file) =>
        [...file.source.matchAll(/\bfn (sql__[a-z0-9_]+)\s*\(/gu)].map((match) => match[1]!),
      ),
    ),
  )
}

// Every function the maintained sources define, callables among them, read from their declarations.
export function checkRustSourceFunctions(source: CheckRustSource): Set<string> {
  return new Set(
    source.modules.flatMap((module) =>
      module.files.flatMap((file) =>
        [...file.source.matchAll(/\bfn ([A-Za-z_][A-Za-z0-9_]*)\s*[<(]/gu)].map(
          (match) => match[1]!,
        ),
      ),
    ),
  )
}

// The parameter names of a function the source defines, in order, read as its name is: the
// identifier before each colon at the top level of its parameter list; none where it defines none.
export function checkRustSourceParameters(source: CheckRustSource, name: string): string[] {
  const opening = `fn ${name}(`
  for (const module of source.modules)
    for (const file of module.files) {
      const start = file.source.indexOf(opening)
      if (start < 0) continue
      const names: string[] = []
      let depth = 0
      let segment = ''
      for (let index = start + opening.length; index < file.source.length; index++) {
        const character = file.source[index]!
        if (depth === 0 && (character === ',' || character === ')')) {
          const parameter = /^\s*(?:mut\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*:/u.exec(segment)
          if (parameter) names.push(parameter[1]!)
          segment = ''
          if (character === ')') return names
          continue
        }
        if ('(<['.includes(character)) depth++
        else if (')>]'.includes(character)) depth--
        segment += character
      }
    }
  return []
}

function copySource(source: CheckRustSource): CheckRustSource {
  return {
    ...source,
    modules: source.modules.map((module) => ({
      ...module,
      dependencies: [...module.dependencies],
      files: module.files.map((file) => ({ ...file })),
    })),
  }
}

export function createCheckRustSourceCache(
  read: () => Buffer,
  parse: (text: string) => CheckRustSource = (text) => JSON.parse(text) as CheckRustSource,
): { source(): CheckRustSource; callables(): Set<string> } {
  let cached: { bytes: Buffer; source: CheckRustSource; callables: ReadonlySet<string> } | undefined
  const current = () => {
    const bytes = read()
    if (!cached || !bytes.equals(cached.bytes)) {
      const key = Buffer.from(bytes)
      const source = copySource(parse(key.toString('utf8')))
      cached = { bytes: key, source, callables: checkRustSourceCallables(source) }
    }
    return cached
  }
  return {
    source: () => copySource(current().source),
    callables: () => new Set(current().callables),
  }
}
