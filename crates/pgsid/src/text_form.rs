//! Parameters sent as text where a value has no binary form the server takes, or not always one.

use postgres_types::{Kind, Type};

use super::temporal::accepts_base;

// The types of a value that is sent as text where it is a parameter alone, by their names: xml, whose
// binary form is read by its declaration; a vector, which has no binary form where it is empty; and an
// alias, which has none where it holds a name.
const TEXT_FORMS: &[&str] = &[
    "xml", "int2vector", "oidvector", "regproc", "regprocedure", "regoper", "regoperator", "regclass",
    "regtype", "regconfig", "regdictionary", "regnamespace", "regrole", "regcollation",
];
// The schema that marks a type a value writes its text for: `ToSql` is not told the format otherwise.
const MARK: &str = "pgsid";

/// The type a parameter is written by to be sent as text, itself or under domains; the type itself where
/// its value has one form.
#[doc(hidden)]
pub fn text_type(ty: Type) -> Type {
    as_text(&ty).unwrap_or(ty)
}
pub(crate) fn as_text(ty: &Type) -> Option<Type> {
    match ty.kind() {
        Kind::Domain(base) => {
            Some(Type::new(ty.name().to_owned(), ty.oid(), Kind::Domain(as_text(base)?), ty.schema().to_owned()))
        }
        _ => (ty.schema() == "pg_catalog" && TEXT_FORMS.contains(&ty.name()))
            .then(|| Type::new(ty.name().to_owned(), ty.oid(), Kind::Simple, MARK.to_owned())),
    }
}
// Whether a type is one marked for text, itself or under domains.
pub(crate) fn marked(ty: &Type) -> bool {
    match ty.kind() {
        Kind::Domain(base) => marked(base),
        _ => ty.schema() == MARK && TEXT_FORMS.contains(&ty.name()),
    }
}
// Whether a type is the one of the server's own, marked or not, itself or under domains.
pub(crate) fn accepts_marked(ty: &Type, expected: &Type) -> bool {
    accepts_base(ty, expected) || as_text(expected).is_some_and(|text| accepts_base(ty, &text))
}
