// xml: an opaque value, whose class one module of the runtime holds, and what parses its text
// another. Its NULL is declared here, so that a bundle of the class alone leaves
// it out.
import { Typed, typedToken } from './typed.js'

export { Xml } from '../xml.js'
export { xmlContent, xmlDocument, xmlIsDocument } from '../xml-text.js'
export type { XmlResult } from '../xml-text.js'

class XmlNull extends Typed<'xml', null> {
  constructor() {
    super(typedToken(), 'xml', null)
  }
}

/** The NULL of xml. */
export const nullXml: Typed<'xml', null> = /* @__PURE__ */ new XmlNull()
