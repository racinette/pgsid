// inet and cidr: opaque values, whose classes and constructors modules of the runtime hold beside what
// generated code reads of them. The NULLs are declared here, so that a bundle of one alone leaves
// them out.
import { Typed, typedToken } from './typed.js'

export { Cidr, cidr, cidrFromInet, cidrOf } from '../cidr.js'
export type { CidrResult } from '../cidr.js'
export { Inet, inet, inetOf } from '../inet.js'
export type { InetResult } from '../inet.js'

class InetNull extends Typed<'inet', null> {
  constructor() {
    super(typedToken(), 'inet', null)
  }
}

class CidrNull extends Typed<'cidr', null> {
  constructor() {
    super(typedToken(), 'cidr', null)
  }
}

/** The NULL of inet. */
export const nullInet: Typed<'inet', null> = /* @__PURE__ */ new InetNull()
/** The NULL of cidr. */
export const nullCidr: Typed<'cidr', null> = /* @__PURE__ */ new CidrNull()
