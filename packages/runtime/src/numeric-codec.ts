import { numericFromServer, type PgsidNumeric } from './numeric.js'

// A numeric is read into the numeric module's value, whose arithmetic is PostgreSQL's. It is apart
// from the other codecs because the numeric module is the one that loads part of the evaluator.
export function decodeNumeric(value: string | null): PgsidNumeric | null {
  return value === null ? null : numericFromServer(value)
}
