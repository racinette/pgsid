import { valueElementType, type ElementType } from '../../element-type.js'
import { UnansweredError } from '../../unanswered.js'
import { xmlContent, xmlDocument } from '../../xml-text.js'
import { Xml } from '../../xml.js'

/** The element type of xml, whose text the settings' `xmlOption` says to be content or a document. */
export const xmlType: ElementType<Xml> = /* @__PURE__ */ valueElementType<Xml>({
  type: 'xml',
  identity: 'pg_catalog.xml',
  family: 45,
  is: (value) => value instanceof Xml,
  parse: (text, settings) => {
    if (settings.xmlOption === undefined)
      throw new UnansweredError('xml', 'Whether the text is content or a document is not known.', {
        settings: ['xmlOption'],
      })
    return settings.xmlOption.value === 'content'
      ? xmlContent(settings, text)
      : xmlDocument(settings, text)
  },
})
