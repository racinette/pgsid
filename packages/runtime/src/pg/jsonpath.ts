// jsonpath: the class, which one module of the runtime holds, and what reads a path, which another does.
// Its NULL is declared here, so that a bundle of the class alone leaves it out.
import { Typed, typedToken } from './typed.js'

export { Jsonpath } from '../jsonpath.js'
export { jsonpath } from '../jsonpath-text.js'
export type { JsonpathResult } from '../jsonpath-text.js'

class JsonpathNull extends Typed<'jsonpath', null> {
  constructor() {
    super(typedToken(), 'jsonpath', null)
  }
}

/** The NULL of jsonpath. */
export const nullJsonpath: Typed<'jsonpath', null> = /* @__PURE__ */ new JsonpathNull()
