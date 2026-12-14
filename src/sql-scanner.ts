import type { ScanToken } from 'libpg-query-scanner'
import createScannerModule from 'libpg-query-scanner/wasm/libpg-query.js'
import { SqlError } from 'libpg-query'
import { parseSync } from './sql-parser.js'

// A text PostgreSQL's scanner refuses: its message, and the bytes of the character where it
// stopped, the start of the token it could not finish or read.
export interface SqlScanError {
  message: string
  start: number
  end: number
}

export type SqlScan = { tokens: ScanToken[] } | { error: SqlScanError }

let scanner: ReturnType<typeof createScannerModule> | undefined

// The scanner's text for `sql`: a JSON object of its tokens, or its error message. The package's
// own wrapper hands an error message to JSON.parse and throws what JSON.parse says of it, so the
// scanner is called as that wrapper calls it.
const scanText = async (sql: string): Promise<string> => {
  const module = await (scanner ??= createScannerModule())
  const length = module.lengthBytesUTF8(sql) + 1
  const input = module._malloc(length)
  let output = 0
  try {
    module.stringToUTF8(sql, input, length)
    output = module._wasm_scan(input)
    return module.UTF8ToString(output)
  } finally {
    module._free(input)
    if (output) module._wasm_free_string(output)
  }
}

export async function scanSql(sql: string): Promise<SqlScan> {
  // The package's scanner refuses an empty text, in which PostgreSQL's finds no tokens.
  if (sql === '') return { tokens: [] }
  const text = await scanText(sql)
  if (text.startsWith('{')) return { tokens: (JSON.parse(text) as { tokens: ScanToken[] }).tokens }
  const characters = Array.from(sql)
  const at = (await errorCharacter(sql, text)) ?? 0
  const start = Buffer.byteLength(characters.slice(0, at).join(''))
  return {
    error: { message: text, start, end: start + Buffer.byteLength(characters[at] ?? '') },
  }
}

// The character, counted from 0, at which the scanner stopped. PostgreSQL's parser reads tokens as
// it parses, so its error is the scanner's with the scanner's position unless a syntax error
// comes first. A syntax error names the token it stopped at; with the text through that token
// blanked, characters kept in place, the parser reads on, until it meets the scanner's error.
// Failing that, the scanner's message names the text from its position: to the end of the input
// for a construct left open, else the token it refused. Of the places that text appears, it is
// the one the text before scans up to and the text through fails on as a whole.
const errorCharacter = async (sql: string, message: string): Promise<number | undefined> => {
  let characters = Array.from(sql)
  let blanked = 0
  for (;;) {
    let error: SqlError
    try {
      parseSync(characters.join(''))
      break
    } catch (caught) {
      if (!(caught instanceof SqlError)) throw caught
      error = caught
    }
    const at = error.sqlDetails?.cursorPosition
    if (at === undefined) break
    if (error.message === message) return at
    const token = /^syntax error at or near "(.*)"$/su.exec(error.message)?.[1]
    if (token === undefined) break
    const end = at + Array.from(token).length
    if (end <= blanked) break
    blanked = end
    characters = characters.map((character, index) =>
      index < end && character !== '\n' && character !== '\r' ? ' ' : character,
    )
  }
  const marker = ' at or near "'
  const index = message.indexOf(marker)
  if (index < 0 || !message.endsWith('"')) return undefined
  const near = message.slice(index + marker.length, -1)
  for (let found = sql.indexOf(near); found >= 0; found = sql.indexOf(near, found + 1)) {
    if (!(await scanText(sql.slice(0, found))).startsWith('{')) continue
    if ((await scanText(sql.slice(0, found + near.length))) === message)
      return Array.from(sql.slice(0, found)).length
  }
  return undefined
}
