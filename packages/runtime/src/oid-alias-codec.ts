import { makeTextValue, type OidValue } from './evaluator/checkruntime/values.js'
import { oidAliasFromText } from './evaluator/pg_catalog/oid_aliases.js'
import { encodeInvalid, encodeText, plainValue } from './codecs.js'
import {
  oidAliasType,
  Regclass,
  regclassFromName,
  regclassFromOid,
  Regcollation,
  regcollationFromName,
  regcollationFromOid,
  Regconfig,
  regconfigFromName,
  regconfigFromOid,
  Regdictionary,
  regdictionaryFromName,
  regdictionaryFromOid,
  Regnamespace,
  regnamespaceFromName,
  regnamespaceFromOid,
  Regoper,
  regoperFromName,
  regoperFromOid,
  Regoperator,
  regoperatorFromName,
  regoperatorFromOid,
  Regproc,
  regprocFromName,
  regprocFromOid,
  Regprocedure,
  regprocedureFromName,
  regprocedureFromOid,
  Regrole,
  regroleFromName,
  regroleFromOid,
  Regtype,
  regtypeFromName,
  regtypeFromOid,
} from './oid-aliases.js'
import type { Oid } from './pg/typed.js'
import { wrapOid } from './wraps.js'

// The OID aliases are read from the server's text and sent as theirs. Its text is an object's name, but
// for digits alone, which it prints of an OID no object has, and `-`, which it prints of OID 0: a name of
// digits is quoted, and an operator named `-` is printed with its schema or its operands. The two types of
// operators print OID 0 as `0`.

type Alias = { readonly oid: Oid | null; readonly name: string | null; toString(): string }

function decode<Value>(
  value: string | null,
  ofOid: (oid: Oid) => Value,
  ofName: (name: string) => Value,
  dash = true,
): Value | null {
  if (value === null) return null
  if (/^[0-9]+$/u.test(value)) return ofOid(Number(value) as Oid)
  return dash && value === '-' ? ofOid(0 as Oid) : ofName(value)
}
function encode(
  value: unknown,
  name: string,
  type: string,
  is: (value: unknown) => value is Alias,
): string | null | { readonly refused: string } {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  return is(value) ? encodeText(value.toString(), name) : encodeInvalid(name, type)
}
export const isOidAliasOf = (value: unknown, type: string): value is Alias =>
  oidAliasType(value) === type
// How each type reads a name: whether `-` stands for OID 0, and the grammar of its names.
const grammars: Readonly<Record<string, readonly [dash: boolean, grammar: number]>> = {
  regoper: [false, 0],
  regoperator: [false, 1],
  regprocedure: [true, 1],
  regtype: [true, 2],
  regnamespace: [true, 3],
  regrole: [true, 3],
}

/**
 * The evaluator's value of an alias. One that holds a name is what the type's input makes of it: the error
 * of a name no object can have, and otherwise unknown, since only the server's catalog tells the object.
 */
export function wrapOidAlias(value: Alias, identifierInput: number): OidValue {
  if (value.oid !== null) return wrapOid(value.oid)
  const [dash, grammar] = grammars[oidAliasType(value)!] ?? [true, 0]
  return oidAliasFromText(makeTextValue(value.name!), dash, grammar, identifierInput)
}

export function decodeRegclass(value: string | null): Regclass | null {
  return decode(value, regclassFromOid, regclassFromName)
}
export function encodeRegclass(
  value: unknown,
  name: string,
): string | null | { readonly refused: string } {
  return encode(value, name, 'regclass', isRegclass)
}
export const isRegclass = (value: unknown): value is Regclass => value instanceof Regclass

export function decodeRegcollation(value: string | null): Regcollation | null {
  return decode(value, regcollationFromOid, regcollationFromName)
}
export function encodeRegcollation(
  value: unknown,
  name: string,
): string | null | { readonly refused: string } {
  return encode(value, name, 'regcollation', isRegcollation)
}
export const isRegcollation = (value: unknown): value is Regcollation =>
  value instanceof Regcollation

export function decodeRegconfig(value: string | null): Regconfig | null {
  return decode(value, regconfigFromOid, regconfigFromName)
}
export function encodeRegconfig(
  value: unknown,
  name: string,
): string | null | { readonly refused: string } {
  return encode(value, name, 'regconfig', isRegconfig)
}
export const isRegconfig = (value: unknown): value is Regconfig => value instanceof Regconfig

export function decodeRegdictionary(value: string | null): Regdictionary | null {
  return decode(value, regdictionaryFromOid, regdictionaryFromName)
}
export function encodeRegdictionary(
  value: unknown,
  name: string,
): string | null | { readonly refused: string } {
  return encode(value, name, 'regdictionary', isRegdictionary)
}
export const isRegdictionary = (value: unknown): value is Regdictionary =>
  value instanceof Regdictionary

export function decodeRegnamespace(value: string | null): Regnamespace | null {
  return decode(value, regnamespaceFromOid, regnamespaceFromName)
}
export function encodeRegnamespace(
  value: unknown,
  name: string,
): string | null | { readonly refused: string } {
  return encode(value, name, 'regnamespace', isRegnamespace)
}
export const isRegnamespace = (value: unknown): value is Regnamespace =>
  value instanceof Regnamespace

export function decodeRegoper(value: string | null): Regoper | null {
  return decode(value, regoperFromOid, regoperFromName, false)
}
export function encodeRegoper(
  value: unknown,
  name: string,
): string | null | { readonly refused: string } {
  return encode(value, name, 'regoper', isRegoper)
}
export const isRegoper = (value: unknown): value is Regoper => value instanceof Regoper

export function decodeRegoperator(value: string | null): Regoperator | null {
  return decode(value, regoperatorFromOid, regoperatorFromName, false)
}
export function encodeRegoperator(
  value: unknown,
  name: string,
): string | null | { readonly refused: string } {
  return encode(value, name, 'regoperator', isRegoperator)
}
export const isRegoperator = (value: unknown): value is Regoperator => value instanceof Regoperator

export function decodeRegproc(value: string | null): Regproc | null {
  return decode(value, regprocFromOid, regprocFromName)
}
export function encodeRegproc(
  value: unknown,
  name: string,
): string | null | { readonly refused: string } {
  return encode(value, name, 'regproc', isRegproc)
}
export const isRegproc = (value: unknown): value is Regproc => value instanceof Regproc

export function decodeRegprocedure(value: string | null): Regprocedure | null {
  return decode(value, regprocedureFromOid, regprocedureFromName)
}
export function encodeRegprocedure(
  value: unknown,
  name: string,
): string | null | { readonly refused: string } {
  return encode(value, name, 'regprocedure', isRegprocedure)
}
export const isRegprocedure = (value: unknown): value is Regprocedure =>
  value instanceof Regprocedure

export function decodeRegrole(value: string | null): Regrole | null {
  return decode(value, regroleFromOid, regroleFromName)
}
export function encodeRegrole(
  value: unknown,
  name: string,
): string | null | { readonly refused: string } {
  return encode(value, name, 'regrole', isRegrole)
}
export const isRegrole = (value: unknown): value is Regrole => value instanceof Regrole

export function decodeRegtype(value: string | null): Regtype | null {
  return decode(value, regtypeFromOid, regtypeFromName)
}
export function encodeRegtype(
  value: unknown,
  name: string,
): string | null | { readonly refused: string } {
  return encode(value, name, 'regtype', isRegtype)
}
export const isRegtype = (value: unknown): value is Regtype => value instanceof Regtype
