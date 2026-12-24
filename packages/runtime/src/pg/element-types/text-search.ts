import {
  type ElementType,
  orderedElementType,
  type OrderedElementType,
  valueElementType,
} from '../../element-type.js'
import { arrayElementFromTsvector } from '../../evaluator/checkruntime/values.js'
import { sentTsvector } from '../../text-search-codec.js'
import { parseTsquery, Tsquery } from '../../tsquery.js'
import { parseTsvector, Tsvector } from '../../tsvector.js'

/** The element type of tsvector. */
export const tsvectorType: OrderedElementType<Tsvector> =
  /* @__PURE__ */ orderedElementType<Tsvector>({
    type: 'tsvector',
    identity: 'pg_catalog.tsvector',
    family: 47,
    is: (value) => value instanceof Tsvector,
    parse: (text, settings) => parseTsvector(settings, text),
    wrap: (value) => arrayElementFromTsvector(sentTsvector(value)),
  })

/** The element type of tsquery. */
export const tsqueryType: ElementType<Tsquery> = /* @__PURE__ */ valueElementType<Tsquery>({
  type: 'tsquery',
  identity: 'pg_catalog.tsquery',
  family: 48,
  is: (value) => value instanceof Tsquery,
  parse: (text, settings) => parseTsquery(settings, text),
})
