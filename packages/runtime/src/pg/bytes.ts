import { Typed, typedToken } from './typed.js'

class ByteaNull extends Typed<'bytea', null> {
  constructor() {
    super(typedToken(), 'bytea', null)
  }
}

/** The NULL of bytea, whose values, a Uint8Array each, say their type themselves. */
export const nullBytea: Typed<'bytea', null> = /* @__PURE__ */ new ByteaNull()
