import { dirname, relative, sep } from 'node:path'

export const typescriptModuleSpecifier = (source: string, destination: string): string => {
  let path = relative(dirname(source), destination)
    .split(sep)
    .join('/')
    .replace(/(?:\.d)?\.ts$/u, '.js')
  if (!path.startsWith('.')) path = `./${path}`
  return path
}
export const typescriptSchemaDirectory = (schema: string): string =>
  encodeURIComponent(schema).replaceAll('.', '%2E')

/**
 * A type a schema's modules declare: a domain, an enum, a composite type, a relation's row type or a type pgsid
 * knows nothing of.
 */
export type TypescriptNativeKind = 'domain' | 'enum' | 'composite' | 'row' | 'external'

const nativeModules: Readonly<Record<TypescriptNativeKind, string>> = {
  domain: 'domains',
  enum: 'enums',
  composite: 'types',
  row: 'row-types',
  external: 'types',
}

/** The module of a schema's directory that declares a type, without its extension. */
export const typescriptNativeModule = (kind: TypescriptNativeKind): string => nativeModules[kind]
