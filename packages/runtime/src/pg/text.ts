import { nameFromEncodedText } from '../evaluator/checkruntime/text_encoding.js'
import { makeTextValue } from '../evaluator/checkruntime/values.js'
import type { SqlError } from '../queryable.js'
import type { ServerEncoding, Settings } from '../settings.js'
import { databaseCollation } from '../text-arguments.js'
import { convertString, encodingArgument } from '../text-encoding.js'
import { UnansweredError } from '../unanswered.js'
import { collation, type Collation } from './collation.js'
import { refusal } from './refusal.js'
import { Typed, typedToken } from './typed.js'

// What a text value carries beside its string.
interface Carried {
  readonly encoding: ServerEncoding
  readonly collation: Collation
}

class TextValue<V extends string | null> extends Typed<'text', V> {
  constructor(value: V, carried?: Carried) {
    super(typedToken(), 'text', value, carried)
  }
}
class VarcharValue<V extends string | null> extends Typed<'varchar', V> {
  constructor(value: V, carried?: Carried) {
    super(typedToken(), 'varchar', value, carried)
  }
}
class BpcharValue<V extends string | null> extends Typed<'bpchar', V> {
  constructor(value: V, carried?: Carried) {
    super(typedToken(), 'bpchar', value, carried)
  }
}
class NameValue<V extends string | null> extends Typed<'name', V> {
  constructor(value: V, carried?: Carried) {
    super(typedToken(), 'name', value, carried)
  }
}

/** A text value for a function: its string, the server's encoding and its collation. */
export type Text = Typed<'text', string> & Carried
/** A varchar value for a function: its string, the server's encoding and its collation. */
export type Varchar = Typed<'varchar', string> & Carried
/** A bpchar value for a function: its string, the server's encoding and its collation. */
export type Bpchar = Typed<'bpchar', string> & Carried
/** A name value for a function: its string, the server's encoding and its collation. */
export type Name = Typed<'name', string> & Carried

export type TextResult<Value> =
  { readonly ok: true; readonly value: Value } | { readonly ok: false; readonly error: SqlError }

/**
 * The type object of a text type. It makes a value of a string as the server reads one sent for the
 * type, and refuses what the server's encoding cannot hold with the server's error. The settings'
 * `serverEncoding` must be known: without it the call throws an `UnansweredError`. A value given
 * no collation has the database's default, which takes from the settings the parts they have.
 */
export interface TextType<Name extends string, Value> {
  (settings: Settings, value: string, collation?: Collation): TextResult<Value>
  /** As the call, throwing the error of a refused string. */
  must(settings: Settings, value: string, collation?: Collation): Value
  readonly null: Typed<Name, null>
}

type Read = { readonly value: string } | { readonly error: SqlError }

// The string as the server holds it, in an encoding that is known.
function read(type: string, encoding: ServerEncoding | undefined, value: string): Read {
  if (typeof value !== 'string') throw new TypeError('A ' + type + ' is made from a string')
  if (encoding === undefined)
    throw new UnansweredError(type, "The server's encoding is not known.", {
      settings: ['serverEncoding'],
    })
  const converted = convertString(value, encoding.value)
  return converted.kind === 'Refused' ? { error: refusal(converted.value) } : { value }
}

function textType<Name extends string, Value extends Typed<Name, string> & Carried>(
  type: Name,
  make: (value: string, carried: Carried) => Typed<Name, string>,
  none: Typed<Name, null>,
  own: Collation = collation.default,
  cut: (settings: Settings, value: string) => string = (_settings, value) => value,
): TextType<Name, Value> {
  const call = (settings: Settings, value: string, given: Collation = own): TextResult<Value> => {
    const held = read(type, settings.serverEncoding, value)
    if ('error' in held) return { ok: false, error: held.error }
    const carried = {
      encoding: settings.serverEncoding!,
      collation: given.isDefault
        ? databaseCollation(settings, given)
        : Object.isFrozen(given)
          ? given
          : collation(given),
    }
    return { ok: true, value: make(cut(settings, held.value), carried) as Value }
  }
  return Object.freeze(
    Object.assign(call, {
      must(settings: Settings, value: string, given?: Collation): Value {
        const result = call(settings, value, given)
        if (!result.ok) throw result.error
        return result.value
      },
      null: none,
    }),
  )
}

// The bytes of an identifier the server keeps, of a string it can hold.
function identifier(settings: Settings, value: string): string {
  const limit = settings.maxIdentifierBytes
  const kept = nameFromEncodedText(
    makeTextValue(value),
    limit?.value ?? -1,
    encodingArgument(settings.serverEncoding!.value),
  )
  if (kept.kind === 'Value') return kept.value
  if (limit === undefined)
    throw new UnansweredError('name', "The server's limit on an identifier's bytes is not known.", {
      settings: ['maxIdentifierBytes'],
    })
  throw new UnansweredError(
    'name',
    'The server cuts the text within the bytes of a character, which no string holds.',
  )
}

/** text. */
export const text: TextType<'text', Text> = /* @__PURE__ */ textType(
  'text',
  (value, carried) => new TextValue(value, carried),
  /* @__PURE__ */ new TextValue(null),
)
/** varchar, whose length limit stays with the column. */
export const varchar: TextType<'varchar', Varchar> = /* @__PURE__ */ textType(
  'varchar',
  (value, carried) => new VarcharValue(value, carried),
  /* @__PURE__ */ new VarcharValue(null),
)
/** bpchar, whose length stays with the column. */
export const bpchar: TextType<'bpchar', Bpchar> = /* @__PURE__ */ textType(
  'bpchar',
  (value, carried) => new BpcharValue(value, carried),
  /* @__PURE__ */ new BpcharValue(null),
)
/**
 * name, cut to the server's limit on an identifier's bytes, at the end of a character. Its
 * collation is C unless another is given. A text that may be longer than the limit needs the
 * settings' `maxIdentifierBytes`.
 */
export const name: TextType<'name', Name> = /* @__PURE__ */ textType(
  'name',
  (value, carried) => new NameValue(value, carried),
  /* @__PURE__ */ new NameValue(null),
  collation.c,
  identifier,
)
