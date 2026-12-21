import { Typed, typedToken, type NullType } from './typed.js'

class ByteaValue<V extends Uint8Array | null> extends Typed<'bytea', V> {
  constructor(value: V) {
    super(typedToken(), 'bytea', value)
  }
}

/** bytea: a Uint8Array says its type itself, so the type object only has its NULL. */
export const bytea: NullType<'bytea'> = Object.freeze({ null: new ByteaValue(null) })
