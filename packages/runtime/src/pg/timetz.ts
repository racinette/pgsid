// timetz: an opaque value, whose class and constructors a module of the runtime holds beside what generated
// code reads of it. The NULL is declared here, so that a bundle of it alone leaves them out.
import { Typed, typedToken } from './typed.js'

export { parseTimetz, Timetz, timetz, timetzOf } from '../timetz.js'
export type { TimetzResult } from '../timetz.js'

class TimetzNull extends Typed<'timetz', null> {
  constructor() {
    super(typedToken(), 'timetz', null)
  }
}

/** The NULL of timetz. */
export const nullTimetz: Typed<'timetz', null> = /* @__PURE__ */ new TimetzNull()
