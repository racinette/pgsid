import { posix } from 'node:path'
import ts from 'typescript'

// From the lowest up.
const parts = [
  'walk-errors',
  'statement-nodes',
  'scope',
  'relation-keys',
  'row-counts',
  'nullability-walk',
]

export const description = 'the parts of the nullability walk import one way'
export const guidance = `
The walk lies in parts, from the lowest up: ${parts.map((part) => `\`${part}.ts\``).join(', ')}.
A part imports only parts before it. What a lower part needs of a higher one is handed to it as an
argument, or belongs lower.
`
export const targets = [`{${parts.join(',')}}.ts`]

export async function lint({ path, read, emit }) {
  const level = parts.indexOf(posix.basename(path, '.ts'))
  const source = await read(path)
  for (const { fileName, pos } of ts.preProcessFile(source, true, true).importedFiles) {
    if (parts.indexOf(/^\.\/(.*)\.js$/.exec(fileName)?.[1]) <= level) continue
    emit({
      code: 'walk_part_order',
      path,
      line: source.slice(0, pos).split('\n').length,
      message: `${parts[level]}.ts imports ${fileName}, a part above it`,
    })
  }
}
