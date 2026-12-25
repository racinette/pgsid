import { textCarried, type ArrayCollation } from './array.js'
import { encodeInvalid, plainValue } from './codecs.js'
import {
  compositeForm,
  compositeHeld,
  compositeOfValues,
  isComposite,
  type AnyComposite,
  type CompositeCodec,
} from './composite.js'
import type { Settings } from './settings.js'

// A composite is read when it arrives, field by field, and its constructor's rules are not applied again: the
// server applied them.

type Decoder = (item: string | null) => unknown
type Encoder = (item: unknown, name: string) => string | null | { readonly refused: string }

/** A field's name, the reader of its text, and the printer of its value where that has no text of its own. */
export type CompositeFieldReading =
  | readonly [name: string, read: Decoder]
  | readonly [name: string, read: Decoder, print: (value: unknown) => string]

/** How a composite's fields are read, where one of them is text. */
export interface CompositeReading {
  readonly text: true
  readonly settings?: Settings | undefined
}

const defaultCollation: ArrayCollation = { name: 'default', isDefault: true, deterministic: true }

// The texts of the fields of the server's text, an unquoted empty one of which is NULL.
function fieldTexts(value: string, type: string): (string | null)[] {
  const malformed = (): never => {
    throw new TypeError('The server sent a malformed ' + type)
  }
  if (value[0] !== '(') malformed()
  const texts: (string | null)[] = []
  let index = 1
  for (;;) {
    let text: string | null = null
    let quoted = false
    for (; quoted || (value[index] !== ',' && value[index] !== ')'); index++) {
      const character = value[index]
      if (character === undefined) malformed()
      text ??= ''
      if (character === '"') {
        if (quoted && value[index + 1] === '"') text += value[++index]
        else quoted = !quoted
      } else if (character === '\\') text += value[++index] ?? malformed()
      else text += character
    }
    texts.push(text)
    if (value[index++] === ')') break
  }
  if (index !== value.length) malformed()
  return texts
}

export function decodeComposite(
  value: string | null,
  type: string,
  fields: readonly CompositeFieldReading[],
  reading?: CompositeReading,
): AnyComposite | null {
  if (value === null) return null
  const codec: CompositeCodec = {
    type,
    fields: fields.map(([name, , print]) => ({ name, print })),
  }
  // The text of a type with no fields has one that is not there.
  const texts = fields.length === 0 && value === '()' ? [] : fieldTexts(value, type)
  // A field added to the type or dropped from it moves the others.
  if (texts.length !== fields.length)
    throw new TypeError(
      'The server sent ' +
        texts.length +
        ' fields of ' +
        type +
        ', which had ' +
        fields.length +
        ' when this code was generated',
    )
  return compositeOfValues(
    codec,
    fields.map(([, read], index) => read(texts[index]!)),
    reading && textCarried(reading.settings, defaultCollation),
  )
}

export function encodeComposite(
  value: unknown,
  type: string,
  fields: readonly Encoder[],
  name: string,
): string | null | { readonly refused: string } {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  if (!isComposite(value, type)) return encodeInvalid(name, type)
  const texts: string[] = []
  for (const [index, field] of fields.entries()) {
    const text = field(compositeHeld(value)!.values[index], name)
    if (text !== null && typeof text !== 'string') return text
    texts.push(text === null ? '' : '"' + text.replace(/["\\]/gu, '\\$&') + '"')
  }
  return '(' + texts.join(',') + ')'
}

// What a check reads of a composite: its fields' values, and the evaluator's form made of them once.
export const compositeValues = (value: AnyComposite): readonly unknown[] =>
  compositeHeld(value)!.values
/** Whether a value is of any composite type. */
export const compositeOfAny = (value: unknown): boolean => compositeHeld(value) !== undefined
export { compositeForm, isComposite }
