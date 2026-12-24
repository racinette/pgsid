// aclitem: the class and its constructor, beside what generated code reads of it. Its NULL is declared
// here, so that a bundle of the class alone leaves it out.
import { Typed, typedToken } from './typed.js'

export { Aclitem, aclitem } from '../aclitem.js'

class AclitemNull extends Typed<'aclitem', null> {
  constructor() {
    super(typedToken(), 'aclitem', null)
  }
}

/** The NULL of aclitem. */
export const nullAclitem: Typed<'aclitem', null> = /* @__PURE__ */ new AclitemNull()
