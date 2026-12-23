// json and jsonb: the classes, which one module of the runtime holds, and what reads, prints and
// compares documents, which another does. Their NULLs are declared here, so that a bundle of the
// classes alone leaves them out.
import { Typed, typedToken } from './typed.js'

export { Json, Jsonb } from '../json.js'
export type { JsonValue } from '../json.js'
export { json, jsonb, jsonbEquals, jsonbKey, parseJson, parseJsonb } from '../json-text.js'
export type { JsonbResult, JsonResult } from '../json-text.js'

class JsonNull extends Typed<'json', null> {
  constructor() {
    super(typedToken(), 'json', null)
  }
}
class JsonbNull extends Typed<'jsonb', null> {
  constructor() {
    super(typedToken(), 'jsonb', null)
  }
}

/** The NULL of json, which is not the document `null`. */
export const nullJson: Typed<'json', null> = /* @__PURE__ */ new JsonNull()
/** The NULL of jsonb, which is not the document `null`. */
export const nullJsonb: Typed<'jsonb', null> = /* @__PURE__ */ new JsonbNull()
