// numeric: an opaque value, whose class and constructors a module of the runtime holds beside what generated
// code reads of it. The NULL is declared here, so that a bundle of it alone leaves them out.
import { Typed, typedToken } from './typed.js'

export { Numeric, numeric, numericFromFloat8 } from '../numeric.js'
export type { NumericResult } from '../numeric.js'

class NumericNull extends Typed<'numeric', null> {
  constructor() {
    super(typedToken(), 'numeric', null)
  }
}

/** The NULL of numeric. */
export const nullNumeric: Typed<'numeric', null> = /* @__PURE__ */ new NumericNull()
