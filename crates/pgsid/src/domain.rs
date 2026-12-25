//! What the type of a domain does beside holding a value of the type it is over: one implementation for every
//! domain, of which generated code makes each type's own.

use crate::composite::FieldType;
use crate::element::{Declared, Element, TextKind};
use crate::held::checked_text;
use crate::{Settings, SqlError};

/// The type of a domain that holds a value of the type it is over, which may be another domain's.
#[doc(hidden)]
pub trait Newtype: Declared {
    /// The type beneath every domain it is over.
    type Bottom: Element + Clone;
    /// How the server reads a value of that type for the domain at the bottom: the text type and the collation
    /// of text or of an array of it, and the type modifier.
    fn beneath() -> FieldType;
    fn of(bottom: Self::Bottom) -> Self;
}

/// The value of a domain as the server makes it of one of the type beneath it, or the server's refusal: under
/// the domain's type modifier, and then by the constraints of every domain it is over and its own. Panics where
/// a check is met that is not decided here.
#[doc(hidden)]
#[track_caller]
pub fn checked<D: Newtype>(settings: &Settings, mut value: D::Bottom) -> Result<D, SqlError> {
    let given = D::PLANNED.then(|| value.clone());
    if let Err(error) = held(&D::beneath(), settings, &mut value) {
        // The server plans the checks before it reads the value, and may fail there.
        return Err(given.and_then(|given| D::of(given).refused(settings)).unwrap_or(error));
    }
    let value = D::of(value);
    value.refused(settings).map_or(Ok(value), Err)
}

/// The same for a domain that refuses no value.
#[doc(hidden)]
pub fn made<D: Newtype>(value: D::Bottom) -> D {
    checked(&Settings::default(), value).unwrap_or_else(|error| unreachable!("the domain refuses no value: {error}"))
}

#[track_caller]
fn held<T: Element>(field: &FieldType, settings: &Settings, value: &mut T) -> Result<(), SqlError> {
    if T::own_text().is_none() {
        return value.hold(field, settings);
    }
    let kind = field.collated().map_or(TextKind::Text, |(kind, _)| *kind);
    // What the encoding cannot hold is refused before the length is looked at. Text the domain does not change
    // is held as it is given, and is converted where a check reads it or it is sent.
    if kind == TextKind::Name || field.modifier() >= 0 && settings.server_encoding.is_some() {
        checked_text(kind.name(), settings, kind, value)?;
    }
    if field.modifier() < 0 {
        return Ok(());
    }
    value.modify(kind, field.modifier(), settings)
}

/// What the type of a domain is beside the value it holds, for generated code, told the traits it has as its
/// base has them: `domain_type!(Email, "app", "email", [Display, Serialize, Text])`.
#[doc(hidden)]
#[macro_export]
macro_rules! domain_type {
    ($type:ident, $schema:literal, $name:literal, [$($trait:ident),*]) => {
        // The server describes a parameter as the domain, and a result's column as the type beneath it.
        impl<'a> $crate::array::postgres_types::FromSql<'a> for $type {
            fn from_sql(
                ty: &$crate::array::postgres_types::Type,
                raw: &'a [u8],
            ) -> ::core::result::Result<Self, $crate::array::BoxError> {
                <<Self as $crate::element::Declared>::Base as $crate::array::postgres_types::FromSql<'a>>::from_sql(
                    $crate::domain_base(ty),
                    raw,
                )
                .map($type)
            }
            fn accepts(ty: &$crate::array::postgres_types::Type) -> bool {
                (ty.schema(), ty.name()) == ($schema, $name)
                    || <<Self as $crate::element::Declared>::Base as $crate::array::postgres_types::FromSql<'a>>::accepts(
                        $crate::domain_base(ty),
                    )
            }
        }
        impl $crate::array::postgres_types::ToSql for $type {
            fn to_sql(
                &self,
                ty: &$crate::array::postgres_types::Type,
                out: &mut $crate::array::bytes::BytesMut,
            ) -> ::core::result::Result<$crate::array::postgres_types::IsNull, $crate::array::BoxError> {
                $crate::array::postgres_types::ToSql::to_sql(&self.0, $crate::domain_base(ty), out)
            }
            fn accepts(ty: &$crate::array::postgres_types::Type) -> bool {
                (ty.schema(), ty.name()) == ($schema, $name)
                    || <<Self as $crate::element::Declared>::Base as $crate::array::postgres_types::ToSql>::accepts(
                        $crate::domain_base(ty),
                    )
            }
            fn encode_format(&self, ty: &$crate::array::postgres_types::Type) -> $crate::array::postgres_types::Format {
                $crate::array::postgres_types::ToSql::encode_format(&self.0, $crate::domain_base(ty))
            }
            fn to_sql_checked(
                &self,
                ty: &$crate::array::postgres_types::Type,
                out: &mut $crate::array::bytes::BytesMut,
            ) -> ::core::result::Result<$crate::array::postgres_types::IsNull, $crate::array::BoxError> {
                $crate::array::write_checked(self, ty, out)
            }
        }
        $($crate::domain_type! { @$trait $type })*
    };
    (@Display $type:ident) => {
        impl ::core::fmt::Display for $type {
            fn fmt(&self, formatter: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
                ::core::fmt::Display::fmt(&self.0, formatter)
            }
        }
    };
    (@Serialize $type:ident) => {
        /// As the type beneath the domain.
        impl $crate::array::serde::Serialize for $type {
            fn serialize<S: $crate::array::serde::Serializer>(&self, serializer: S) -> ::core::result::Result<S::Ok, S::Error> {
                $crate::array::serde::Serialize::serialize(&self.0, serializer)
            }
        }
    };
    (@Text $type:ident) => {
        /// A map keyed by the domain is asked for a string.
        impl ::core::borrow::Borrow<str> for $type {
            fn borrow(&self) -> &str {
                ::core::borrow::Borrow::borrow(&self.0)
            }
        }
    };
}
