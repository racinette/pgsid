import type { SqlError } from '../queryable.js'

// A native type's brand is one property, valued with the SQL type's name, which no value holds: a
// branded value is the primitive itself at run time. Its key is a name rather than a symbol, so that
// the declarations a program emits for a value of an inferred type can always spell it; it is not
// the key of a domain's brand, so the two compose.
type NativeBrand<Name extends string> = { readonly __native: Name }

export type Int2 = number & NativeBrand<'int2'>
export type Int4 = number & NativeBrand<'int4'>
export type Int8 = bigint & NativeBrand<'int8'>
export type Float4 = number & NativeBrand<'float4'>
export type Oid = number & NativeBrand<'oid'>
export type Xid = number & NativeBrand<'xid'>
export type Cid = number & NativeBrand<'cid'>
export type Xid8 = bigint & NativeBrand<'xid8'>
// A number that carries no native brand: a bare number or a float8 a row gave.
export type Float8 = number & { readonly __native?: never }

// Only the modules of the native types make a typed value; the class refuses any other caller.
const making = Symbol('pgsid.making')
export const typedKey = Symbol.for('pgsid.typed')

/**
 * A native value with its SQL type: what a function overloaded across native types reads its
 * type from, since a branded number is a number at run time. Each native type has a class of its
 * own deriving from this one; only its type object makes one, so a typed value holds a valid
 * value. It is frozen, and its members are its type and its value, null for a typed NULL, and for
 * text the encoding and the collation it carries.
 */
export class Typed<Name extends string, V> {
  readonly type: Name
  readonly value: V
  declare private readonly typed: Name
  protected constructor(token: symbol, type: Name, value: V, carried?: object) {
    if (token !== making) throw new TypeError('A typed value is made by its type object')
    this.type = type
    this.value = value
    Object.assign(this, carried)
    Object.freeze(this)
  }
}
// Code that holds no import of this module, such as a codec, knows a typed value by this key.
Object.defineProperty(Typed.prototype, typedKey, { value: true })

// The token the classes of the native types pass to make a typed value.
export const typedToken = (): symbol => making

export type TypedResult<Name extends string, V> =
  | { readonly ok: true; readonly value: Typed<Name, V> }
  | { readonly ok: false; readonly error: SqlError }

// A type object whose call can refuse: it returns a result, and its must form throws the error.
export interface CheckedType<Name extends string, V, Input> {
  (value: Input): TypedResult<Name, V>
  must(value: Input): Typed<Name, V>
  readonly null: Typed<Name, null>
}
// A type object whose call cannot refuse and returns the typed value.
export interface TaggingType<Name extends string, V, Input> {
  (value: Input): Typed<Name, V>
  readonly null: Typed<Name, null>
}
// A type object with no call form, whose values say their type themselves.
export interface NullType<Name extends string> {
  readonly null: Typed<Name, null>
}

export function checkedType<Name extends string, V, Input>(
  make: (value: V | null) => Typed<Name, V | null>,
  read: (value: Input) => { readonly value: V } | { readonly error: SqlError },
): CheckedType<Name, V, Input> {
  const call = (value: Input): TypedResult<Name, V> => {
    const read_ = read(value)
    return 'error' in read_
      ? { ok: false, error: read_.error }
      : { ok: true, value: make(read_.value) as Typed<Name, V> }
  }
  return Object.freeze(
    Object.assign(call, {
      must(value: Input): Typed<Name, V> {
        const result = call(value)
        if (!result.ok) throw result.error
        return result.value
      },
      null: make(null) as Typed<Name, null>,
    }),
  )
}

export function taggingType<Name extends string, V>(
  make: (value: V | null) => Typed<Name, V | null>,
): TaggingType<Name, V, V> {
  return Object.freeze(
    Object.assign((value: V) => make(value) as Typed<Name, V>, {
      null: make(null) as Typed<Name, null>,
    }),
  )
}
