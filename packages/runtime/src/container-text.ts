import { elementText } from './array.js'
import { compositeHeld } from './composite.js'

/**
 * PostgreSQL's text of a composite over each field's own text: `("1 Main St",)`. It does not turn on a
 * setting of a session.
 */
export function printComposite(value: unknown): string {
  const held = compositeHeld(value)
  if (!held) throw new TypeError('A composite is made by the constructor of its type')
  const { type, fields } = held.codec
  return (
    '(' +
    held.values
      .map((item, index) => {
        if (item === null) return ''
        const text = elementText({ type, print: fields[index]!.print }, item)
        return /^$|["\\(), \t\n\r\v\f]/u.test(text)
          ? '"' + text.replace(/["\\]/gu, '$&$&') + '"'
          : text
      })
      .join(',') +
    ')'
  )
}
