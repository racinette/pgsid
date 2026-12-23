// tsvector and tsquery: opaque values, whose classes and constructors modules of the runtime hold
// beside what generated code reads of them. Each NULL is declared here, so that a bundle of a class
// alone leaves it out.
import { Typed, typedToken } from './typed.js'

export { Tsvector, parseTsvector } from '../tsvector.js'
export type { TsvectorLexeme, TsvectorPosition, TsvectorResult } from '../tsvector.js'
export { Tsquery, parseTsquery } from '../tsquery.js'
export type { TsqueryNode, TsqueryResult } from '../tsquery.js'
export type { TsWeight } from '../text-search-value.js'

class TsvectorNull extends Typed<'tsvector', null> {
  constructor() {
    super(typedToken(), 'tsvector', null)
  }
}
class TsqueryNull extends Typed<'tsquery', null> {
  constructor() {
    super(typedToken(), 'tsquery', null)
  }
}

/** The NULL of tsvector. */
export const nullTsvector: Typed<'tsvector', null> = /* @__PURE__ */ new TsvectorNull()
/** The NULL of tsquery. */
export const nullTsquery: Typed<'tsquery', null> = /* @__PURE__ */ new TsqueryNull()
