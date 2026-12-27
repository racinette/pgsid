//! What the Rust type of a list of values does, the values a domain or a column of a table holds by its CHECKs, told
//! the list: one implementation for every such type, of which generated code makes each type's own.

use std::borrow::Cow;
use std::fmt::{Debug, Display};

use bytes::BytesMut;
use postgres_types::{FromSql, IsNull, Kind, ToSql, Type};

use crate::array::BoxError;
use crate::element::{planning_failure, refusal_among, violation, Declared, Element, ParsedElement};
use crate::enumeration::Enumeration;
use crate::{unanswered, CheckEvaluation, CheckValue, ClientEncoding, ServerEncoding, Settings, SqlError};

/// What marks the variant of a value no constant of which is had: a check that is not decided here, or one that new
/// values meet and stored ones may not, refuses it or may. A value from the server alone holds one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct FromServer(());

impl FromServer {
    #[doc(hidden)]
    pub const HELD: Self = Self(());
}

/// A value of a list as generated code writes it: a string, an integer or an enum's label.
#[doc(hidden)]
pub trait Literal: Copy + PartialEq + Debug + Display + ToSql + 'static {
    /// The type beneath the domain or of the column.
    type Bottom: Element + Clone + Debug + for<'a> FromSql<'a>;
    fn held(self) -> Self::Bottom;
    fn is(self, bottom: &Self::Bottom) -> bool;
    /// Reads a text as the server's input of that type does. A string is what it is given as.
    fn read(text: &str) -> Result<Self::Bottom, SqlError>;
    /// A value as a message has it.
    fn shown(bottom: &Self::Bottom) -> String {
        format!("{bottom:?}")
    }
}
impl Literal for &'static str {
    type Bottom = String;
    fn held(self) -> String {
        self.to_owned()
    }
    fn is(self, bottom: &String) -> bool {
        self == bottom
    }
    fn read(text: &str) -> Result<String, SqlError> {
        Ok(text.to_owned())
    }
}
macro_rules! integers {
    ($($integer:ident)*) => {
        $(impl Literal for $integer {
            type Bottom = Self;
            fn held(self) -> Self {
                self
            }
            fn is(self, bottom: &Self) -> bool {
                self == *bottom
            }
            fn read(text: &str) -> Result<Self, SqlError> {
                Self::parse_element(&Settings::default(), text)
            }
        })*
    };
}
integers!(i16 i32 i64);
impl<E: Enumeration + Debug + Display + Element + ToSql + for<'a> FromSql<'a>> Literal for E {
    type Bottom = Self;
    fn held(self) -> Self {
        self
    }
    fn is(self, bottom: &Self) -> bool {
        self == *bottom
    }
    fn read(text: &str) -> Result<Self, SqlError> {
        crate::enumeration::parse(text)
    }
    fn shown(bottom: &Self) -> String {
        format!("{:?}", bottom.to_string())
    }
}

/// A type each value of which is one of a list.
#[doc(hidden)]
pub trait LiteralSet: Copy + PartialEq + 'static {
    type Value: Literal;
    /// The domain, or the column with its table.
    const OWNER: &'static str;
    /// The domain's schema and name.
    const DOMAIN: Option<(&'static str, &'static str)>;
    const VALUES: &'static [Self];
    const LITERALS: &'static [Self::Value];

    fn literal(self) -> Self::Value {
        let place = Self::VALUES.iter().position(|value| *value == self);
        Self::LITERALS[place.expect("a value of a list is one of it")]
    }
    fn find(bottom: &Bottom<Self>) -> Option<Self> {
        Self::LITERALS.iter().position(|literal| literal.is(bottom)).map(|place| Self::VALUES[place])
    }
}
type Bottom<S> = <<S as LiteralSet>::Value as Literal>::Bottom;

/// What refuses the values that are none of a domain's list, where its checks say which those are and nothing else.
#[doc(hidden)]
pub struct Refusals<V: 'static> {
    usual: &'static str,
    /// The values that another constraint than the usual one refuses, with it.
    named: &'static [(V, &'static str)],
}
impl<V> Refusals<V> {
    pub const fn new(usual: &'static str, named: &'static [(V, &'static str)]) -> Self {
        Self { usual, named }
    }
}

/// A domain that holds one of a list, whose checks tell which one refuses any other value.
#[doc(hidden)]
pub trait DomainSet: LiteralSet + Declared<Base = Bottom<Self>> {
    /// Whether its checks judge a text alike under every encoding.
    const ALONE: bool;
    /// What refuses a value without a check being evaluated.
    const REFUSALS: Option<Refusals<Self::Value>>;
    fn base_constraints(settings: &Settings, value: CheckValue<&Bottom<Self>>) -> Vec<CheckEvaluation>;
}

fn under<S: DomainSet>(settings: &Settings) -> Cow<'_, Settings> {
    if !S::ALONE {
        return Cow::Borrowed(settings);
    }
    Cow::Owned(Settings {
        server_encoding: Some(ServerEncoding::Utf8),
        client_encoding: Some(ClientEncoding::Utf8),
        ..settings.clone()
    })
}

/// The results of a domain's constraints for one of its values.
#[doc(hidden)]
pub fn constraints<S: DomainSet>(settings: &Settings, value: CheckValue<&S>) -> Vec<CheckEvaluation> {
    let base = value.map(|value| value.literal().held());
    S::base_constraints(&under::<S>(settings), base.as_ref())
}

/// The value of the list a value of the type beneath is, or the refusal of the domain's constraints. Panics where one
/// is met that is not decided here.
#[doc(hidden)]
#[track_caller]
pub fn from_base<S: DomainSet>(settings: &Settings, base: &Bottom<S>) -> Result<S, SqlError> {
    if let Some(Refusals { usual, named }) = S::REFUSALS {
        let refusing = named.iter().find(|(value, _)| value.is(base)).map(|(_, constraint)| *constraint);
        return match (refusing, S::find(base)) {
            (None, Some(value)) => Ok(value),
            _ => Err(violation(S::domain_name(settings), refusing.unwrap_or(usual))),
        };
    }
    let evaluations = S::base_constraints(&under::<S>(settings), CheckValue::Value(base));
    if let Some(error) = refusal_among(S::domain_name(settings), evaluations) {
        return Err(error);
    }
    Ok(S::find(base).unwrap_or_else(|| {
        unanswered(S::OWNER, "Which constraint refuses the value is not known.", &[], None)
    }))
}

/// Reads the text of a value of a domain, under its type modifier, as the server reads one for a parameter of it.
#[doc(hidden)]
#[track_caller]
pub fn parse_domain<S: DomainSet>(settings: &Settings, text: &str) -> Result<S, SqlError> {
    let read = S::Value::read(text).and_then(|mut base| match S::modifier() {
        Some((kind, modifier)) => base.modify(kind, modifier, settings).map(|()| base),
        None => Ok(base),
    });
    // The server plans the checks before it reads the value, and may fail there.
    let base = read.map_err(|error| planning_failure::<S>(settings).unwrap_or(error))?;
    from_base(settings, &base)
}

/// Reads the text of a value of a column, which refuses what is none of the list with the code of the server's refusal.
#[doc(hidden)]
pub fn parse_column<S: LiteralSet>(text: &str) -> Result<S, SqlError> {
    from_column(&S::Value::read(text)?)
}

/// The value of a column's list that one of the column's type is.
#[doc(hidden)]
pub fn from_column<S: LiteralSet>(base: &Bottom<S>) -> Result<S, SqlError> {
    S::find(base).ok_or_else(|| {
        SqlError::new("23514".to_owned(), format!("{} is not a value the CHECKs of {} admit", S::Value::shown(base), S::OWNER))
    })
}

/// The type beneath every domain a type is.
#[doc(hidden)]
pub fn beneath(mut ty: &Type) -> &Type {
    while let Kind::Domain(base) = ty.kind() {
        ty = base;
    }
    ty
}

/// A value of the type beneath a column's list as one of it, or as one the caller does not have where it is none.
#[doc(hidden)]
pub fn given<S: LiteralSet>(value: CheckValue<Bottom<S>>) -> CheckValue<S> {
    match value {
        CheckValue::Omitted => CheckValue::Omitted,
        CheckValue::Null => CheckValue::Null,
        CheckValue::Value(value) => S::find(&value).map_or(CheckValue::Omitted, CheckValue::Value),
    }
}

#[doc(hidden)]
pub fn accepts<S: LiteralSet>(ty: &Type, base: fn(&Type) -> bool) -> bool {
    S::DOMAIN == Some((ty.schema(), ty.name())) || base(beneath(ty))
}

/// Reads a value, an error where it is none of the list the code was generated with.
#[doc(hidden)]
pub fn receive<'a, S: LiteralSet>(ty: &Type, raw: &'a [u8]) -> Result<S, BoxError> {
    let base = <Bottom<S> as FromSql<'a>>::from_sql(beneath(ty), raw)?;
    S::find(&base).ok_or_else(|| {
        let (value, owner) = (S::Value::shown(&base), S::OWNER);
        format!("{value} is not a value the CHECKs of {owner} admitted when this code was generated, which must be generated again").into()
    })
}

#[doc(hidden)]
pub fn send<S: LiteralSet>(value: S, ty: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
    value.literal().to_sql(beneath(ty), out)
}

/// What the type of a list is beside its variants, for generated code:
/// `literal_set!(Status, "app.status", ::core::option::Option::Some(("app", "status")), &'static str, [(Self::Active, "active")])`.
#[doc(hidden)]
#[macro_export]
macro_rules! literal_set {
    ($type:ident, $owner:literal, $domain:expr, $value:ty, [$(($variant:expr, $literal:expr)),*]) => {
        impl $crate::literal_set::LiteralSet for $type {
            type Value = $value;
            const OWNER: &'static str = $owner;
            const DOMAIN: ::core::option::Option<(&'static str, &'static str)> = $domain;
            const VALUES: &'static [Self] = &[$($variant),*];
            const LITERALS: &'static [$value] = &[$($literal),*];
        }
        impl $type {
            /// The value as the type beneath has it.
            pub fn value(&self) -> $value {
                $crate::literal_set::LiteralSet::literal(*self)
            }
        }
        impl ::core::fmt::Display for $type {
            fn fmt(&self, formatter: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
                ::core::fmt::Display::fmt(&self.value(), formatter)
            }
        }
        /// As the value of the type beneath.
        impl $crate::array::serde::Serialize for $type {
            fn serialize<S: $crate::array::serde::Serializer>(&self, serializer: S) -> ::core::result::Result<S::Ok, S::Error> {
                $crate::array::serde::Serialize::serialize(&self.value(), serializer)
            }
        }
        impl<'a> $crate::array::postgres_types::FromSql<'a> for $type {
            fn from_sql(
                ty: &$crate::array::postgres_types::Type,
                raw: &'a [u8],
            ) -> ::core::result::Result<Self, $crate::array::BoxError> {
                $crate::literal_set::receive(ty, raw)
            }
            fn accepts(ty: &$crate::array::postgres_types::Type) -> bool {
                $crate::literal_set::accepts::<Self>(
                    ty,
                    <<$value as $crate::literal_set::Literal>::Bottom as $crate::array::postgres_types::FromSql<'a>>::accepts,
                )
            }
        }
        impl $crate::array::postgres_types::ToSql for $type {
            fn to_sql(
                &self,
                ty: &$crate::array::postgres_types::Type,
                out: &mut $crate::array::bytes::BytesMut,
            ) -> ::core::result::Result<$crate::array::postgres_types::IsNull, $crate::array::BoxError> {
                $crate::literal_set::send(*self, ty, out)
            }
            fn accepts(ty: &$crate::array::postgres_types::Type) -> bool {
                $crate::literal_set::accepts::<Self>(ty, <$value as $crate::array::postgres_types::ToSql>::accepts)
            }
            fn encode_format(&self, ty: &$crate::array::postgres_types::Type) -> $crate::array::postgres_types::Format {
                $crate::array::postgres_types::ToSql::encode_format(&self.value(), $crate::literal_set::beneath(ty))
            }
            fn to_sql_checked(
                &self,
                ty: &$crate::array::postgres_types::Type,
                out: &mut $crate::array::bytes::BytesMut,
            ) -> ::core::result::Result<$crate::array::postgres_types::IsNull, $crate::array::BoxError> {
                $crate::array::write_checked(self, ty, out)
            }
        }
    };
}

/// What reads a value of a list of its text or as JSON, for generated code, told the function that gives a value of
/// one of the type beneath: `literal_set_reading!(Status, |base| …)`.
#[doc(hidden)]
#[macro_export]
macro_rules! literal_set_reading {
    ($type:ident, $made:path $(, $settings:expr)?) => {
        impl ::core::str::FromStr for $type {
            type Err = $crate::SqlError;
            fn from_str(text: &str) -> ::core::result::Result<Self, $crate::SqlError> {
                Self::parse(text)
            }
        }
        /// Of the value of the type beneath.
        impl<'de> $crate::array::serde::Deserialize<'de> for $type {
            fn deserialize<D: $crate::array::serde::Deserializer<'de>>(deserializer: D) -> ::core::result::Result<Self, D::Error> {
                let base = <<<Self as $crate::literal_set::LiteralSet>::Value as $crate::literal_set::Literal>::Bottom
                    as $crate::array::serde::Deserialize>::deserialize(deserializer)?;
                $made($(&$settings,)? &base).map_err($crate::array::serde::de::Error::custom)
            }
        }
    };
}
