// The OID aliases, regclass and the ten beside it. Their NULLs are declared here, so that a bundle of the
// classes alone leaves them out.
import { Typed, typedToken } from './typed.js'

export {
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
} from '../oid-aliases.js'

class OidAliasNull<Name extends string> extends Typed<Name, null> {
  constructor(name: Name) {
    super(typedToken(), name, null)
  }
}

/** The NULL of regclass. */
export const nullRegclass: Typed<'regclass', null> = /* @__PURE__ */ new OidAliasNull('regclass')
/** The NULL of regcollation. */
export const nullRegcollation: Typed<'regcollation', null> = /* @__PURE__ */ new OidAliasNull(
  'regcollation',
)
/** The NULL of regconfig. */
export const nullRegconfig: Typed<'regconfig', null> = /* @__PURE__ */ new OidAliasNull('regconfig')
/** The NULL of regdictionary. */
export const nullRegdictionary: Typed<'regdictionary', null> = /* @__PURE__ */ new OidAliasNull(
  'regdictionary',
)
/** The NULL of regnamespace. */
export const nullRegnamespace: Typed<'regnamespace', null> = /* @__PURE__ */ new OidAliasNull(
  'regnamespace',
)
/** The NULL of regoper. */
export const nullRegoper: Typed<'regoper', null> = /* @__PURE__ */ new OidAliasNull('regoper')
/** The NULL of regoperator. */
export const nullRegoperator: Typed<'regoperator', null> = /* @__PURE__ */ new OidAliasNull(
  'regoperator',
)
/** The NULL of regproc. */
export const nullRegproc: Typed<'regproc', null> = /* @__PURE__ */ new OidAliasNull('regproc')
/** The NULL of regprocedure. */
export const nullRegprocedure: Typed<'regprocedure', null> = /* @__PURE__ */ new OidAliasNull(
  'regprocedure',
)
/** The NULL of regrole. */
export const nullRegrole: Typed<'regrole', null> = /* @__PURE__ */ new OidAliasNull('regrole')
/** The NULL of regtype. */
export const nullRegtype: Typed<'regtype', null> = /* @__PURE__ */ new OidAliasNull('regtype')
