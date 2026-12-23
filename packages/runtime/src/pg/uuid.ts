// uuid: an opaque value, whose class and constructors a module of the runtime holds beside what generated
// code reads of it. The NULL is declared here, so that a bundle of it alone leaves them out.
import { Typed, typedToken } from './typed.js'

export { Uuid, uuid, uuidFromBytes, uuidV4, uuidV7 } from '../uuid.js'
export type { UuidResult } from '../uuid.js'

class UuidNull extends Typed<'uuid', null> {
  constructor() {
    super(typedToken(), 'uuid', null)
  }
}

/** The NULL of uuid. */
export const nullUuid: Typed<'uuid', null> = /* @__PURE__ */ new UuidNull()
