import type { ServerEncoding } from './settings.js'

// The xml value's class, with the accessors of what a value holds that its constructors, the codec and
// the checks call. It holds nothing that parses or prints xml: a value read from the server has its
// printed text, and one made of a text is given what prints it.

const making = /* @__PURE__ */ Symbol('pgsid.xml')
let storedText: (value: Xml) => string
let encodingOf: (value: Xml) => ServerEncoding | undefined
let documentOf: (value: Xml) => boolean | undefined
let setDocument: (value: Xml, document: boolean) => void
let made: (
  text: string,
  printed: string | ((text: string) => string),
  encoding: ServerEncoding | undefined,
) => Xml

/**
 * A PostgreSQL xml value: a document, or content, which may hold several elements or text alone.
 * Its constructor is private: `pg.xmlDocument` and `pg.xmlContent` make one of text. It is frozen.
 *
 * The server has no equality for xml, so there is none here; `isIdentical` compares the text held.
 */
export class Xml {
  readonly #encoding: ServerEncoding | undefined
  // The text the server stores, or the one it sent, which it prints without some declarations.
  readonly #text: string
  // What the server prints, or what makes it of the text held.
  #printed: string | ((text: string) => string)
  #document: boolean | undefined
  private constructor(
    token: symbol,
    text: string,
    printed: string | ((text: string) => string),
    encoding: ServerEncoding | undefined,
  ) {
    if (token !== making)
      throw new TypeError('An xml value is made by pg.xmlDocument or pg.xmlContent')
    this.#text = text
    this.#printed = printed
    this.#encoding = encoding
    Object.freeze(this)
  }
  static {
    storedText = (value) => value.#text
    encodingOf = (value) => value.#encoding
    documentOf = (value) => value.#document
    setDocument = (value, document) => {
      value.#document = document
    }
    made = (text, printed, encoding) => new Xml(making, text, printed, encoding)
  }
  /** What the server prints: the text, without a declaration of version 1.0 or an encoding alone. */
  toString(): string {
    if (typeof this.#printed !== 'string') this.#printed = this.#printed(this.#text)
    return this.#printed
  }
  /** An xml value is a JSON string of what the server prints. */
  toJSON(): string {
    return this.toString()
  }
  /**
   * Whether the values hold the same text, a declaration included: `<a/>` and `<a></a>` differ, and
   * so do a value and what the server sends back of it, where it drops the declaration.
   */
  isIdentical(other: Xml): boolean {
    if (!(other instanceof Xml)) throw new TypeError('An xml value is compared with an xml value')
    return this.#text === other.#text
  }
  [Symbol.toPrimitive](hint: string): string {
    // Comparison operators would act on the text, and the server has none for xml.
    if (hint !== 'string') throw new TypeError('An xml value has no operators')
    return this.toString()
  }
}

// The text the server stores for a value, or the one it sent, and the value's encoding.
export const xmlText = (value: Xml): string => storedText(value)
export const xmlEncoding = (value: Xml): ServerEncoding | undefined => encodingOf(value)
// Whether the value is a document, where something found it out, and the note of it.
export const xmlKnownDocument = (value: Xml): boolean | undefined => documentOf(value)
export const xmlNoteDocument = (value: Xml, document: boolean): void => setDocument(value, document)
// The value of a text the server stores, printed as given, and of a text the server sent.
export const xmlOfText = (
  text: string,
  printed: string | ((text: string) => string),
  encoding: ServerEncoding | undefined,
): Xml => made(text, printed, encoding)
