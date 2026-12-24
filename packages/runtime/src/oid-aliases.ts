import { plainValue } from './codecs.js'
import type { Oid, Typed } from './pg/typed.js'

// The classes and constructors of the eleven OID aliases, types whose value is an object's identifier and
// whose text is the object's name. Only the server, with its catalog and its search_path, tells one from
// the other, so a value holds the one it was made of.

const making = /* @__PURE__ */ Symbol('pgsid.oid alias')

type Held = Oid | string
let typeOf: (value: object) => string | undefined
type Make<Alias> = (held: Held) => Alias

/** What the eleven types share: `Name` tells them apart. */
abstract class OidAlias<Name extends string> {
  readonly #type: Name
  readonly #held: Held
  declare private readonly alias: Name
  protected constructor(token: symbol, type: Name, held: Held) {
    if (token !== making)
      throw new TypeError(`A ${type} is made by pg.${type}FromOid or pg.${type}FromName`)
    this.#type = type
    this.#held = held
    Object.freeze(this)
  }
  static {
    typeOf = (value) => (#type in value ? (value as OidAlias<string>).#type : undefined)
  }
  /** The object's OID, null where the value has its name. */
  get oid(): Oid | null {
    return typeof this.#held === 'number' ? this.#held : null
  }
  /** The object's name, null where the value has its OID. */
  get name(): string | null {
    return typeof this.#held === 'string' ? this.#held : null
  }
  /** The name, or the OID's digits: what the server is sent, and not always what it prints. */
  toString(): string {
    return String(this.#held)
  }
  /** A value is a JSON string of its text. */
  toJSON(): string {
    return this.toString()
  }
  /**
   * Whether the values hold the same OID, or the same name. One that holds an object's name and one that
   * holds its OID are not identical, and neither are two names of one object.
   */
  isIdentical(other: OidAlias<Name>): boolean {
    if (!(other instanceof OidAlias) || other.#type !== this.#type)
      throw new TypeError(`A ${this.#type} is compared with a ${this.#type}`)
    return this.#held === other.#held
  }
  [Symbol.toPrimitive](hint: string): string {
    // Operators would act on the text, which does not tell whether two values are of one object.
    if (hint !== 'string') throw new TypeError(`A ${this.#type} has no operators`)
    return this.toString()
  }
}

const ofOid = <Alias>(type: string, make: Make<Alias>, oid: Oid | Typed<'oid', Oid>): Alias => {
  const value = plainValue(oid)
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 4294967295)
    throw new TypeError(`A ${type} is made from an oid`)
  return make(value as Oid)
}
const ofName = <Alias>(type: string, make: Make<Alias>, name: string): Alias => {
  if (typeof name !== 'string') throw new TypeError(`A ${type} is made from a string`)
  return make(name)
}

let madeRegclass: Make<Regclass>
/**
 * A PostgreSQL regclass: a table, index, sequence or view. Its constructor is private: `pg.regclassFromOid` makes one from the
 * object's OID and `pg.regclassFromName` from its name. It is frozen, and has one of the two.
 */
export class Regclass extends OidAlias<'regclass'> {
  private constructor(token: symbol, held: Held) {
    super(token, 'regclass', held)
  }
  static {
    madeRegclass = (held) => new Regclass(making, held)
  }
}
/** The regclass of an OID. */
export const regclassFromOid = (oid: Oid | Typed<'oid', Oid>): Regclass =>
  ofOid('regclass', madeRegclass, oid)
/** The regclass of a name such as `pg_class`, which the server resolves, or refuses, when it is sent. */
export const regclassFromName = (name: string): Regclass => ofName('regclass', madeRegclass, name)

let madeRegcollation: Make<Regcollation>
/**
 * A PostgreSQL regcollation: a collation. Its constructor is private: `pg.regcollationFromOid` makes one from the
 * object's OID and `pg.regcollationFromName` from its name. It is frozen, and has one of the two.
 */
export class Regcollation extends OidAlias<'regcollation'> {
  private constructor(token: symbol, held: Held) {
    super(token, 'regcollation', held)
  }
  static {
    madeRegcollation = (held) => new Regcollation(making, held)
  }
}
/** The regcollation of an OID. */
export const regcollationFromOid = (oid: Oid | Typed<'oid', Oid>): Regcollation =>
  ofOid('regcollation', madeRegcollation, oid)
/** The regcollation of a name such as `"C"`, which the server resolves, or refuses, when it is sent. */
export const regcollationFromName = (name: string): Regcollation =>
  ofName('regcollation', madeRegcollation, name)

let madeRegconfig: Make<Regconfig>
/**
 * A PostgreSQL regconfig: a text search configuration. Its constructor is private: `pg.regconfigFromOid` makes one from the
 * object's OID and `pg.regconfigFromName` from its name. It is frozen, and has one of the two.
 */
export class Regconfig extends OidAlias<'regconfig'> {
  private constructor(token: symbol, held: Held) {
    super(token, 'regconfig', held)
  }
  static {
    madeRegconfig = (held) => new Regconfig(making, held)
  }
}
/** The regconfig of an OID. */
export const regconfigFromOid = (oid: Oid | Typed<'oid', Oid>): Regconfig =>
  ofOid('regconfig', madeRegconfig, oid)
/** The regconfig of a name such as `english`, which the server resolves, or refuses, when it is sent. */
export const regconfigFromName = (name: string): Regconfig =>
  ofName('regconfig', madeRegconfig, name)

let madeRegdictionary: Make<Regdictionary>
/**
 * A PostgreSQL regdictionary: a text search dictionary. Its constructor is private: `pg.regdictionaryFromOid` makes one from the
 * object's OID and `pg.regdictionaryFromName` from its name. It is frozen, and has one of the two.
 */
export class Regdictionary extends OidAlias<'regdictionary'> {
  private constructor(token: symbol, held: Held) {
    super(token, 'regdictionary', held)
  }
  static {
    madeRegdictionary = (held) => new Regdictionary(making, held)
  }
}
/** The regdictionary of an OID. */
export const regdictionaryFromOid = (oid: Oid | Typed<'oid', Oid>): Regdictionary =>
  ofOid('regdictionary', madeRegdictionary, oid)
/** The regdictionary of a name such as `simple`, which the server resolves, or refuses, when it is sent. */
export const regdictionaryFromName = (name: string): Regdictionary =>
  ofName('regdictionary', madeRegdictionary, name)

let madeRegnamespace: Make<Regnamespace>
/**
 * A PostgreSQL regnamespace: a schema. Its constructor is private: `pg.regnamespaceFromOid` makes one from the
 * object's OID and `pg.regnamespaceFromName` from its name. It is frozen, and has one of the two.
 */
export class Regnamespace extends OidAlias<'regnamespace'> {
  private constructor(token: symbol, held: Held) {
    super(token, 'regnamespace', held)
  }
  static {
    madeRegnamespace = (held) => new Regnamespace(making, held)
  }
}
/** The regnamespace of an OID. */
export const regnamespaceFromOid = (oid: Oid | Typed<'oid', Oid>): Regnamespace =>
  ofOid('regnamespace', madeRegnamespace, oid)
/** The regnamespace of a name such as `pg_catalog`, which the server resolves, or refuses, when it is sent. */
export const regnamespaceFromName = (name: string): Regnamespace =>
  ofName('regnamespace', madeRegnamespace, name)

let madeRegoper: Make<Regoper>
/**
 * A PostgreSQL regoper: an operator, by its name alone. Its constructor is private: `pg.regoperFromOid` makes one from the
 * object's OID and `pg.regoperFromName` from its name. It is frozen, and has one of the two.
 */
export class Regoper extends OidAlias<'regoper'> {
  private constructor(token: symbol, held: Held) {
    super(token, 'regoper', held)
  }
  static {
    madeRegoper = (held) => new Regoper(making, held)
  }
}
/** The regoper of an OID. */
export const regoperFromOid = (oid: Oid | Typed<'oid', Oid>): Regoper =>
  ofOid('regoper', madeRegoper, oid)
/** The regoper of a name such as `pg_catalog.||/`, which the server resolves, or refuses, when it is sent. */
export const regoperFromName = (name: string): Regoper => ofName('regoper', madeRegoper, name)

let madeRegoperator: Make<Regoperator>
/**
 * A PostgreSQL regoperator: an operator, with the types of its operands. Its constructor is private: `pg.regoperatorFromOid` makes one from the
 * object's OID and `pg.regoperatorFromName` from its name. It is frozen, and has one of the two.
 */
export class Regoperator extends OidAlias<'regoperator'> {
  private constructor(token: symbol, held: Held) {
    super(token, 'regoperator', held)
  }
  static {
    madeRegoperator = (held) => new Regoperator(making, held)
  }
}
/** The regoperator of an OID. */
export const regoperatorFromOid = (oid: Oid | Typed<'oid', Oid>): Regoperator =>
  ofOid('regoperator', madeRegoperator, oid)
/** The regoperator of a name such as `+(integer,integer)`, which the server resolves, or refuses, when it is sent. */
export const regoperatorFromName = (name: string): Regoperator =>
  ofName('regoperator', madeRegoperator, name)

let madeRegproc: Make<Regproc>
/**
 * A PostgreSQL regproc: a function, by its name alone. Its constructor is private: `pg.regprocFromOid` makes one from the
 * object's OID and `pg.regprocFromName` from its name. It is frozen, and has one of the two.
 */
export class Regproc extends OidAlias<'regproc'> {
  private constructor(token: symbol, held: Held) {
    super(token, 'regproc', held)
  }
  static {
    madeRegproc = (held) => new Regproc(making, held)
  }
}
/** The regproc of an OID. */
export const regprocFromOid = (oid: Oid | Typed<'oid', Oid>): Regproc =>
  ofOid('regproc', madeRegproc, oid)
/** The regproc of a name such as `now`, which the server resolves, or refuses, when it is sent. */
export const regprocFromName = (name: string): Regproc => ofName('regproc', madeRegproc, name)

let madeRegprocedure: Make<Regprocedure>
/**
 * A PostgreSQL regprocedure: a function, with the types of its arguments. Its constructor is private: `pg.regprocedureFromOid` makes one from the
 * object's OID and `pg.regprocedureFromName` from its name. It is frozen, and has one of the two.
 */
export class Regprocedure extends OidAlias<'regprocedure'> {
  private constructor(token: symbol, held: Held) {
    super(token, 'regprocedure', held)
  }
  static {
    madeRegprocedure = (held) => new Regprocedure(making, held)
  }
}
/** The regprocedure of an OID. */
export const regprocedureFromOid = (oid: Oid | Typed<'oid', Oid>): Regprocedure =>
  ofOid('regprocedure', madeRegprocedure, oid)
/** The regprocedure of a name such as `abs(numeric)`, which the server resolves, or refuses, when it is sent. */
export const regprocedureFromName = (name: string): Regprocedure =>
  ofName('regprocedure', madeRegprocedure, name)

let madeRegrole: Make<Regrole>
/**
 * A PostgreSQL regrole: a role. Its constructor is private: `pg.regroleFromOid` makes one from the
 * object's OID and `pg.regroleFromName` from its name. It is frozen, and has one of the two.
 */
export class Regrole extends OidAlias<'regrole'> {
  private constructor(token: symbol, held: Held) {
    super(token, 'regrole', held)
  }
  static {
    madeRegrole = (held) => new Regrole(making, held)
  }
}
/** The regrole of an OID. */
export const regroleFromOid = (oid: Oid | Typed<'oid', Oid>): Regrole =>
  ofOid('regrole', madeRegrole, oid)
/** The regrole of a name such as `postgres`, which the server resolves, or refuses, when it is sent. */
export const regroleFromName = (name: string): Regrole => ofName('regrole', madeRegrole, name)

let madeRegtype: Make<Regtype>
/**
 * A PostgreSQL regtype: a type. Its constructor is private: `pg.regtypeFromOid` makes one from the
 * object's OID and `pg.regtypeFromName` from its name. It is frozen, and has one of the two.
 */
export class Regtype extends OidAlias<'regtype'> {
  private constructor(token: symbol, held: Held) {
    super(token, 'regtype', held)
  }
  static {
    madeRegtype = (held) => new Regtype(making, held)
  }
}
/** The regtype of an OID. */
export const regtypeFromOid = (oid: Oid | Typed<'oid', Oid>): Regtype =>
  ofOid('regtype', madeRegtype, oid)
/** The regtype of a name such as `integer`, which the server resolves, or refuses, when it is sent. */
export const regtypeFromName = (name: string): Regtype => ofName('regtype', madeRegtype, name)

// The type a value is of, or undefined for one that is of none of the eleven.
export const oidAliasType = (value: unknown): string | undefined =>
  typeof value === 'object' && value !== null ? typeOf(value) : undefined
