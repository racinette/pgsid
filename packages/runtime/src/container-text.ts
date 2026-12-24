import { elementText } from './array.js'

// PostgreSQL's text of a composite, a range and a multirange, over the public values of their parts. No
// part's text turns on a setting of a session.

const partText = (value: unknown): string => {
  // A part's type is not at hand, and the numbers of two of them print alike.
  if (typeof value === 'number') return String(value).replace(/e([+-])(\d)$/u, 'e$10$2')
  if (Array.isArray(value)) return printMultirange(value)
  if (typeof value === 'object' && value !== null && value.toString === Object.prototype.toString)
    return isRange(value) ? printRange(value) : printComposite(value)
  return elementText({ type: 'part' } as never, value)
}

type Bound = { readonly value: unknown; readonly inclusive: boolean } | null
type Range =
  { readonly empty: true } | { readonly empty: false; readonly lower: Bound; readonly upper: Bound }
const isRange = (value: object): value is Range =>
  'empty' in value && typeof value.empty === 'boolean' && (value.empty || 'lower' in value)

const quoted = (text: string, needed: RegExp): string =>
  needed.test(text) ? '"' + text.replace(/["\\]/gu, '$&$&') + '"' : text

export function printComposite(value: unknown): string {
  return (
    '(' +
    Object.values(value as object)
      .map((part) =>
        part === null || part === undefined
          ? ''
          : quoted(partText(part), /^$|["\\(), \t\n\r\v\f]/u),
      )
      .join(',') +
    ')'
  )
}

export function printRange(value: unknown): string {
  const range = value as Range
  if (range.empty) return 'empty'
  const bound = (item: Bound): string =>
    item === null ? '' : quoted(partText(item.value), /^$|["\\()[\], \t\n\r\v\f]/u)
  return (
    (range.lower?.inclusive ? '[' : '(') +
    bound(range.lower) +
    ',' +
    bound(range.upper) +
    (range.upper?.inclusive ? ']' : ')')
  )
}

export function printMultirange(value: unknown): string {
  return '{' + (value as readonly unknown[]).map(printRange).join(',') + '}'
}
