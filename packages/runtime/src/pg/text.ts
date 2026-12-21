import { Typed, taggingType, typedToken, type TaggingType } from './typed.js'

class TextValue<V extends string | null> extends Typed<'text', V> {
  constructor(value: V) {
    super(typedToken(), 'text', value)
  }
}
class VarcharValue<V extends string | null> extends Typed<'varchar', V> {
  constructor(value: V) {
    super(typedToken(), 'varchar', value)
  }
}
class BpcharValue<V extends string | null> extends Typed<'bpchar', V> {
  constructor(value: V) {
    super(typedToken(), 'bpchar', value)
  }
}
class NameValue<V extends string | null> extends Typed<'name', V> {
  constructor(value: V) {
    super(typedToken(), 'name', value)
  }
}

// The text types tag a string and check nothing: a string PostgreSQL cannot store is refused
// where it is sent or evaluated, as a plain string is.

/** text. */
export const text: TaggingType<'text', string, string> = taggingType(
  (value: string | null) => new TextValue(value),
)
/** varchar, whose length limit stays with the column. */
export const varchar: TaggingType<'varchar', string, string> = taggingType(
  (value: string | null) => new VarcharValue(value),
)
/** bpchar, whose length stays with the column. */
export const bpchar: TaggingType<'bpchar', string, string> = taggingType(
  (value: string | null) => new BpcharValue(value),
)
/** name. */
export const name: TaggingType<'name', string, string> = taggingType(
  (value: string | null) => new NameValue(value),
)
