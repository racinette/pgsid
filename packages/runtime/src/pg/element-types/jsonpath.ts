import { type ElementType, valueElementType } from '../../element-type.js'
import { jsonpath } from '../../jsonpath-text.js'
import { Jsonpath } from '../../jsonpath.js'

/** The element type of jsonpath. */
export const jsonpathType: ElementType<Jsonpath> = /* @__PURE__ */ valueElementType<Jsonpath>({
  type: 'jsonpath',
  identity: 'pg_catalog.jsonpath',
  family: 40,
  is: (value) => value instanceof Jsonpath,
  parse: (text, settings) => jsonpath(settings, text),
})
