import { elementText } from './array.js'

// PostgreSQL's text of a composite, over the public values of its fields. No field's text turns on a setting
// of a session.

const partText = (value: unknown): string => {
  // A part's type is not at hand, and the numbers of two of them print alike.
  if (typeof value === 'number') return String(value).replace(/e([+-])(\d)$/u, 'e$10$2')
  if (typeof value === 'object' && value !== null && value.toString === Object.prototype.toString)
    return printComposite(value)
  return elementText({ type: 'part' } as never, value)
}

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
