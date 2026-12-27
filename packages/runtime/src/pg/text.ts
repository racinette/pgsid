import { nameFromEncodedText } from '../evaluator/checkruntime/text_encoding.js'
import { makeTextValue } from '../evaluator/checkruntime/values.js'
import type { Result, SqlError } from '../queryable.js'
import type { ServerEncoding, Settings } from '../settings.js'
import { databaseCollation } from '../text-arguments.js'
import { convertString, encodingArgument } from '../text-encoding.js'
import { UnansweredError } from '../unanswered.js'
import { collation, collationC, collationDefault, type Collation } from './collation.js'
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

export type TextResult<Value> = Result<Value, SqlError>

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

// A value of a text type made of a string as the server reads one sent for the type.
function textValue<Value extends Typed<string, string> & Carried>(
  type: string,
  settings: Settings,
  value: string,
  given: Collation,
  make: (value: string, carried: Carried) => Typed<string, string>,
): TextResult<Value> {
  const held = read(type, settings.serverEncoding, value)
  if ('error' in held) return { ok: false, error: held.error }
  const carried = {
    encoding: settings.serverEncoding!,
    collation:
      given.isDefault || (given.order && !given.regexCharacterProfile)
        ? databaseCollation(settings, given)
        : Object.isFrozen(given)
          ? given
          : collation(given),
  }
  return { ok: true, value: make(held.value, carried) as Value }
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

/**
 * A value of text made of a string as the server reads one sent for the type. What the server's
 * encoding cannot hold is refused with the server's error. The settings' `serverEncoding` must be
 * known: without it the call throws an `UnansweredError`. A value given no collation has the
 * database's default, which takes from the settings the parts they have.
 */
export const text = (
  settings: Settings,
  value: string,
  collation: Collation = collationDefault,
): TextResult<Text> =>
  textValue('text', settings, value, collation, (held, carried) => new TextValue(held, carried))
/** The NULL of text. */
export const nullText: Typed<'text', null> = /* @__PURE__ */ new TextValue(null)

/**
 * A value of varchar made of a string as the server reads one sent for the type. What the server's
 * encoding cannot hold is refused with the server's error. The settings' `serverEncoding` must be
 * known: without it the call throws an `UnansweredError`. A value given no collation has the
 * database's default, which takes from the settings the parts they have. Its length limit stays with
 * the column.
 */
export const varchar = (
  settings: Settings,
  value: string,
  collation: Collation = collationDefault,
): TextResult<Varchar> =>
  textValue(
    'varchar',
    settings,
    value,
    collation,
    (held, carried) => new VarcharValue(held, carried),
  )
/** The NULL of varchar. */
export const nullVarchar: Typed<'varchar', null> = /* @__PURE__ */ new VarcharValue(null)

/**
 * A value of bpchar made of a string as the server reads one sent for the type. What the server's
 * encoding cannot hold is refused with the server's error. The settings' `serverEncoding` must be
 * known: without it the call throws an `UnansweredError`. A value given no collation has the
 * database's default, which takes from the settings the parts they have. Its length stays with the
 * column.
 */
export const bpchar = (
  settings: Settings,
  value: string,
  collation: Collation = collationDefault,
): TextResult<Bpchar> =>
  textValue('bpchar', settings, value, collation, (held, carried) => new BpcharValue(held, carried))
/** The NULL of bpchar. */
export const nullBpchar: Typed<'bpchar', null> = /* @__PURE__ */ new BpcharValue(null)

/**
 * A value of name made of a string as the server reads one sent for the type, cut to the server's
 * limit on an identifier's bytes, at the end of a character. What the server's encoding cannot hold
 * is refused with the server's error. The settings' `serverEncoding` must be known, and for a
 * string that may be longer than the limit their `maxIdentifierBytes`: without them the call throws
 * an `UnansweredError`. Its collation is C unless another is given.
 */
export const name = (
  settings: Settings,
  value: string,
  collation: Collation = collationC,
): TextResult<Name> =>
  textValue(
    'name',
    settings,
    value,
    collation,
    (held, carried) => new NameValue(identifier(settings, held), carried),
  )
/** The NULL of name. */
export const nullName: Typed<'name', null> = /* @__PURE__ */ new NameValue(null)
