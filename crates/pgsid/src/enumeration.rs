//! What the Rust type of an enum does, told the enum's labels: one implementation for every enum, of which
//! generated code makes each type's own.

use bytes::BytesMut;
use pgsid_check_evaluator::checkruntime::EnumValue;
use pgsid_check_evaluator::pg_catalog::scalar_enum_from_text;
use postgres_types::{IsNull, Kind, Type};

use crate::array::BoxError;
use crate::check::refusal;
use crate::SqlError;

/// An enum's type, each value of which is one of its labels.
#[doc(hidden)]
pub trait Enumeration: Copy + PartialEq + 'static {
    /// The type's schema and name.
    const NAME: (&'static str, &'static str);
    /// The type's name as the server's messages write it.
    const PRINTED: &'static str;
    /// The labels in the type's order, and the value of each.
    const LABELS: &'static [&'static str];
    const VALUES: &'static [Self];

    /// The value's place among the labels, which orders it.
    fn place(self) -> usize {
        Self::VALUES.iter().position(|value| *value == self).expect("a value of an enum is one of its labels")
    }
    fn label(self) -> &'static str {
        Self::LABELS[self.place()]
    }
}

/// The label a text is, or the server's error refusing it.
#[doc(hidden)]
pub fn parse<E: Enumeration>(text: &str) -> Result<E, SqlError> {
    let count = i32::try_from(E::LABELS.len()).expect("an enum has fewer labels");
    match scalar_enum_from_text(crate::wrap::text(text), &E::LABELS.join("\0"), count, E::PRINTED) {
        EnumValue::Value(payload) => Ok(E::VALUES[payload.ordinal as usize]),
        EnumValue::Error(error) => Err(refusal(error)),
        _ => unreachable!("a text is a label or none"),
    }
}

/// Whether a type is the enum, whatever labels it has: a label is matched where it is read or written.
#[doc(hidden)]
pub fn accepts<E: Enumeration>(ty: &Type) -> bool {
    (ty.schema(), ty.name()) == E::NAME && matches!(ty.kind(), Kind::Enum(_))
}

/// Reads a label, an error where it is none the code was generated with.
#[doc(hidden)]
pub fn receive<E: Enumeration>(raw: &[u8]) -> Result<E, BoxError> {
    let label = std::str::from_utf8(raw)?;
    let place = E::LABELS.iter().position(|known| *known == label).ok_or_else(|| {
        let (schema, name) = E::NAME;
        format!("{label:?} is not among the labels {schema}.{name} had when this code was generated, which must be generated again")
    })?;
    Ok(E::VALUES[place])
}

#[doc(hidden)]
pub fn send<E: Enumeration>(value: E, out: &mut BytesMut) -> IsNull {
    out.extend_from_slice(value.label().as_bytes());
    IsNull::No
}

/// What the type of an enum is beside its variants, for generated code:
/// `enum_type!(Level, "app", "level", "app.level", [(Low, "low"), (Mid, "mid")])`.
#[doc(hidden)]
#[macro_export]
macro_rules! enum_type {
    ($type:ident, $schema:literal, $name:literal, $printed:literal, [$(($variant:ident, $label:literal)),*]) => {
        impl $crate::enumeration::Enumeration for $type {
            const NAME: (&'static str, &'static str) = ($schema, $name);
            const PRINTED: &'static str = $printed;
            const LABELS: &'static [&'static str] = &[$($label),*];
            const VALUES: &'static [Self] = &[$(Self::$variant),*];
        }
        impl $type {
            /// Reads one of the type's labels, as it is written. Any other text is refused with the server's
            /// error.
            pub fn parse(text: &str) -> ::core::result::Result<Self, $crate::SqlError> {
                $crate::enumeration::parse(text)
            }
            /// The label, which two values share exactly where they are equal.
            pub fn key(&self) -> &'static str {
                $crate::enumeration::Enumeration::label(*self)
            }
        }
        /// The label.
        impl ::core::fmt::Display for $type {
            fn fmt(&self, formatter: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
                formatter.pad(self.key())
            }
        }
        impl ::core::str::FromStr for $type {
            type Err = $crate::SqlError;
            fn from_str(text: &str) -> ::core::result::Result<Self, $crate::SqlError> {
                Self::parse(text)
            }
        }
        /// The label, as a string.
        impl $crate::array::serde::Serialize for $type {
            fn serialize<S: $crate::array::serde::Serializer>(&self, serializer: S) -> ::core::result::Result<S::Ok, S::Error> {
                serializer.serialize_str(self.key())
            }
        }
        impl<'de> $crate::array::serde::Deserialize<'de> for $type {
            fn deserialize<D: $crate::array::serde::Deserializer<'de>>(deserializer: D) -> ::core::result::Result<Self, D::Error> {
                let text = <::std::string::String as $crate::array::serde::Deserialize>::deserialize(deserializer)?;
                Self::parse(&text).map_err($crate::array::serde::de::Error::custom)
            }
        }
        impl<'a> $crate::array::postgres_types::FromSql<'a> for $type {
            fn from_sql(
                _: &$crate::array::postgres_types::Type,
                raw: &'a [u8],
            ) -> ::core::result::Result<Self, $crate::array::BoxError> {
                $crate::enumeration::receive(raw)
            }
            fn accepts(ty: &$crate::array::postgres_types::Type) -> bool {
                $crate::enumeration::accepts::<Self>(ty)
            }
        }
        impl $crate::array::postgres_types::ToSql for $type {
            fn to_sql(
                &self,
                _: &$crate::array::postgres_types::Type,
                out: &mut $crate::array::bytes::BytesMut,
            ) -> ::core::result::Result<$crate::array::postgres_types::IsNull, $crate::array::BoxError> {
                ::core::result::Result::Ok($crate::enumeration::send(*self, out))
            }
            fn accepts(ty: &$crate::array::postgres_types::Type) -> bool {
                $crate::enumeration::accepts::<Self>(ty)
            }
            fn to_sql_checked(
                &self,
                ty: &$crate::array::postgres_types::Type,
                out: &mut $crate::array::bytes::BytesMut,
            ) -> ::core::result::Result<$crate::array::postgres_types::IsNull, $crate::array::BoxError> {
                $crate::array::write_checked(self, ty, out)
            }
        }
        impl $crate::PlainElement for $type {}
        impl $crate::PrintedElement for $type {}
        impl $crate::Element for $type {
            fn element_text(&self) -> ::std::string::String {
                self.key().to_owned()
            }
            fn is_identical_element(&self, other: &Self) -> bool {
                self == other
            }
            fn may_refuse() -> bool {
                true
            }
        }
        impl $crate::EqualElement for $type {
            fn equals_element(&self, other: &Self, _: ::core::option::Option<$crate::element::Compared<'_>>) -> bool {
                self == other
            }
            fn element_key(&self, _: ::core::option::Option<$crate::element::Compared<'_>>) -> ::std::string::String {
                self.key().to_owned()
            }
        }
        impl $crate::OrderedElement for $type {
            fn compare_element(&self, other: &Self, _: ::core::option::Option<$crate::element::Compared<'_>>) -> ::core::cmp::Ordering {
                ::core::cmp::Ord::cmp(self, other)
            }
        }
        impl $crate::ParsedElement for $type {
            fn parse_element(_: &$crate::Settings, text: &str) -> ::core::result::Result<Self, $crate::SqlError> {
                Self::parse(text)
            }
        }
    };
}
