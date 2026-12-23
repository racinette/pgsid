// bit and varbit: opaque values, whose classes and constructors a module of the runtime holds beside what
// generated code reads of them. The NULLs are declared here, so that a bundle of one alone leaves
// them out.
import { Typed, typedToken } from './typed.js'

export { Bit, bit, bitFromBools, Varbit, varbit, varbitFromBools } from '../bits.js'
export type { BitResult, VarbitResult } from '../bits.js'

class BitNull extends Typed<'bit', null> {
  constructor() {
    super(typedToken(), 'bit', null)
  }
}

class VarbitNull extends Typed<'varbit', null> {
  constructor() {
    super(typedToken(), 'varbit', null)
  }
}

/** The NULL of bit. */
export const nullBit: Typed<'bit', null> = /* @__PURE__ */ new BitNull()
/** The NULL of varbit. */
export const nullVarbit: Typed<'varbit', null> = /* @__PURE__ */ new VarbitNull()
