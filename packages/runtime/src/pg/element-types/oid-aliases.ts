import { valueElementType, type ElementType } from '../../element-type.js'
import {
  decodeRegclass,
  decodeRegcollation,
  decodeRegconfig,
  decodeRegdictionary,
  decodeRegnamespace,
  decodeRegoper,
  decodeRegoperator,
  decodeRegproc,
  decodeRegprocedure,
  decodeRegrole,
  decodeRegtype,
} from '../../oid-alias-codec.js'
import {
  Regclass,
  Regcollation,
  Regconfig,
  Regdictionary,
  Regnamespace,
  Regoper,
  Regoperator,
  Regproc,
  Regprocedure,
  Regrole,
  Regtype,
} from '../../oid-aliases.js'

/** The element type of regclass. */
export const regclassType: ElementType<Regclass> = /* @__PURE__ */ valueElementType<Regclass>({
  type: 'regclass',
  identity: 'pg_catalog.regclass',
  family: 33,
  is: (value) => value instanceof Regclass,
  parse: (text) => ({ ok: true, value: decodeRegclass(text)! }),
})

/** The element type of regcollation. */
export const regcollationType: ElementType<Regcollation> =
  /* @__PURE__ */ valueElementType<Regcollation>({
    type: 'regcollation',
    identity: 'pg_catalog.regcollation',
    family: 33,
    is: (value) => value instanceof Regcollation,
    parse: (text) => ({ ok: true, value: decodeRegcollation(text)! }),
  })

/** The element type of regconfig. */
export const regconfigType: ElementType<Regconfig> = /* @__PURE__ */ valueElementType<Regconfig>({
  type: 'regconfig',
  identity: 'pg_catalog.regconfig',
  family: 33,
  is: (value) => value instanceof Regconfig,
  parse: (text) => ({ ok: true, value: decodeRegconfig(text)! }),
})

/** The element type of regdictionary. */
export const regdictionaryType: ElementType<Regdictionary> =
  /* @__PURE__ */ valueElementType<Regdictionary>({
    type: 'regdictionary',
    identity: 'pg_catalog.regdictionary',
    family: 33,
    is: (value) => value instanceof Regdictionary,
    parse: (text) => ({ ok: true, value: decodeRegdictionary(text)! }),
  })

/** The element type of regnamespace. */
export const regnamespaceType: ElementType<Regnamespace> =
  /* @__PURE__ */ valueElementType<Regnamespace>({
    type: 'regnamespace',
    identity: 'pg_catalog.regnamespace',
    family: 33,
    is: (value) => value instanceof Regnamespace,
    parse: (text) => ({ ok: true, value: decodeRegnamespace(text)! }),
  })

/** The element type of regoper. */
export const regoperType: ElementType<Regoper> = /* @__PURE__ */ valueElementType<Regoper>({
  type: 'regoper',
  identity: 'pg_catalog.regoper',
  family: 33,
  is: (value) => value instanceof Regoper,
  parse: (text) => ({ ok: true, value: decodeRegoper(text)! }),
})

/** The element type of regoperator. */
export const regoperatorType: ElementType<Regoperator> =
  /* @__PURE__ */ valueElementType<Regoperator>({
    type: 'regoperator',
    identity: 'pg_catalog.regoperator',
    family: 33,
    is: (value) => value instanceof Regoperator,
    parse: (text) => ({ ok: true, value: decodeRegoperator(text)! }),
  })

/** The element type of regproc. */
export const regprocType: ElementType<Regproc> = /* @__PURE__ */ valueElementType<Regproc>({
  type: 'regproc',
  identity: 'pg_catalog.regproc',
  family: 33,
  is: (value) => value instanceof Regproc,
  parse: (text) => ({ ok: true, value: decodeRegproc(text)! }),
})

/** The element type of regprocedure. */
export const regprocedureType: ElementType<Regprocedure> =
  /* @__PURE__ */ valueElementType<Regprocedure>({
    type: 'regprocedure',
    identity: 'pg_catalog.regprocedure',
    family: 33,
    is: (value) => value instanceof Regprocedure,
    parse: (text) => ({ ok: true, value: decodeRegprocedure(text)! }),
  })

/** The element type of regrole. */
export const regroleType: ElementType<Regrole> = /* @__PURE__ */ valueElementType<Regrole>({
  type: 'regrole',
  identity: 'pg_catalog.regrole',
  family: 33,
  is: (value) => value instanceof Regrole,
  parse: (text) => ({ ok: true, value: decodeRegrole(text)! }),
})

/** The element type of regtype. */
export const regtypeType: ElementType<Regtype> = /* @__PURE__ */ valueElementType<Regtype>({
  type: 'regtype',
  identity: 'pg_catalog.regtype',
  family: 33,
  is: (value) => value instanceof Regtype,
  parse: (text) => ({ ok: true, value: decodeRegtype(text)! }),
})
