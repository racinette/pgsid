import { Typed, typedToken } from './typed.js'

class BoolValue<V extends boolean | null> extends Typed<'bool', V> {
  constructor(value: V) {
    super(typedToken(), 'bool', value)
  }
}

/** bool: every boolean is one. */
export const bool = (value: boolean): Typed<'bool', boolean> => new BoolValue(value)
/** The NULL of bool. */
export const nullBool: Typed<'bool', null> = /* @__PURE__ */ new BoolValue(null)
