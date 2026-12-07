import { loadModule, parseSync, SqlError } from 'libpg-query'

// The parser's synchronous entry point works only once its module is loaded. Loading it as this
// module is imported makes every synchronous parse find it loaded, whatever ran before.
await loadModule()

export { parseSync }

// The parse of a text that need not be SQL, such as a name that may not be a type's: null where
// the parser rejects it.
export function parseIfSql(query: string): ReturnType<typeof parseSync> | null {
  try {
    return parseSync(query)
  } catch (error) {
    if (error instanceof SqlError) return null
    throw error
  }
}
