import { Typed, taggingType, typedToken, type TaggingType } from './typed.js'

class BoolValue<V extends boolean | null> extends Typed<'bool', V> {
  constructor(value: V) {
    super(typedToken(), 'bool', value)
  }
}

/** bool: every boolean is one. */
export const bool: TaggingType<'bool', boolean, boolean> = taggingType(
  (value: boolean | null) => new BoolValue(value),
)
