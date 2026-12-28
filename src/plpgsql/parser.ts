import type { ScanToken } from 'libpg-query-scanner'
import createParserModule from 'libpg-query-scanner/wasm/libpg-query.js'

type ParserModule = Awaited<ReturnType<typeof createParserModule>>

/** PostgreSQL's PL/pgSQL parser and its scanner, in a WebAssembly instance of their own. */
export interface PlpgsqlParser {
  /** The parser's tree of one CREATE FUNCTION statement, or null where it refuses the statement. */
  parse(statement: string): unknown
  /** The tokens of a text, or null where the scanner refuses it. */
  scan(text: string): readonly ScanToken[] | null
}

let instance: Promise<ParserModule> | undefined

/**
 * The parser aborts its whole instance on a statement it was not made for, so an instance that
 * aborted answers nothing more and the next caller gets a new one.
 */
export async function plpgsqlParser(): Promise<PlpgsqlParser> {
  const loading = (instance ??= createParserModule())
  const module = await loading
  let aborted = false
  const call = (
    text: string,
    run: (module: ParserModule, input: number) => number,
  ): string | null => {
    if (aborted) return null
    try {
      const length = module.lengthBytesUTF8(text) + 1
      const input = module._malloc(length)
      module.stringToUTF8(text, input, length)
      const output = run(module, input)
      const answer = module.UTF8ToString(output)
      module._free(input)
      if (output) module._wasm_free_string(output)
      return answer.startsWith('{') ? answer : null
    } catch {
      aborted = true
      if (instance === loading) instance = undefined
      return null
    }
  }
  return {
    parse: (statement) => {
      const answer = call(statement, (parser, input) => parser._wasm_parse_plpgsql(input))
      return answer === null ? null : (JSON.parse(answer) as unknown)
    },
    scan: (text) => {
      if (text.trim() === '') return []
      const answer = call(text, (parser, input) => parser._wasm_scan(input))
      return answer === null ? null : (JSON.parse(answer) as { tokens: ScanToken[] }).tokens
    },
  }
}
