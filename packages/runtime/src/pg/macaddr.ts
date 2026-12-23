// macaddr and macaddr8: opaque values, whose classes and constructors modules of the runtime hold beside what
// generated code reads of them. The NULLs are declared here, so that a bundle of one alone leaves
// them out.
import { Typed, typedToken } from './typed.js'

export { Macaddr, macaddr, macaddrFromBytes } from '../macaddr.js'
export type { MacaddrResult } from '../macaddr.js'
export { Macaddr8, macaddr8, macaddr8FromBytes } from '../macaddr8.js'
export type { Macaddr8Result } from '../macaddr8.js'

class MacaddrNull extends Typed<'macaddr', null> {
  constructor() {
    super(typedToken(), 'macaddr', null)
  }
}

class Macaddr8Null extends Typed<'macaddr8', null> {
  constructor() {
    super(typedToken(), 'macaddr8', null)
  }
}

/** The NULL of macaddr. */
export const nullMacaddr: Typed<'macaddr', null> = /* @__PURE__ */ new MacaddrNull()
/** The NULL of macaddr8. */
export const nullMacaddr8: Typed<'macaddr8', null> = /* @__PURE__ */ new Macaddr8Null()
