//! PostgreSQL's OID aliases, types whose value is an object's identifier and whose text is the object's
//! name. Only the server, with its catalog and its search_path, tells one from the other, so a value holds
//! the one it was made of.

use std::error::Error;
use std::fmt;

use bytes::{Buf, BufMut, BytesMut};
use postgres_types::{to_sql_checked, Format, FromSql, IsNull, ToSql, Type};

use super::evaluator::{checkruntime as runtime, pg_catalog as operations};
use super::temporal::{accepts_base, exact};
use super::text_form::{accepts_marked, marked};
use super::Oid;

type BoxError = Box<dyn Error + Sync + Send>;

// What a value of any of the types holds.
#[derive(Clone)]
enum Held {
    Oid(Oid),
    Name(String),
}
impl fmt::Display for Held {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Held::Oid(oid) => oid.fmt(formatter),
            Held::Name(name) => formatter.write_str(name),
        }
    }
}
impl Held {
    fn identical(&self, other: &Self) -> bool {
        match (self, other) {
            (Held::Oid(left), Held::Oid(right)) => left == right,
            (Held::Name(left), Held::Name(right)) => left == right,
            _ => false,
        }
    }
    fn write(&self, sql: &str, ty: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
        match self {
            _ if marked(ty) => out.put_slice(self.to_string().as_bytes()),
            Held::Oid(oid) => out.put_u32(oid.to_u32()),
            // The bytes of a name would be read as an identifier.
            Held::Name(_) => {
                return Err(format!(
                    "a {sql} that holds a name has no binary form, so it cannot be sent inside another value: use its \
                     OID, or send that value as text, as in $1::text[]::{sql}[]"
                )
                .into())
            }
        }
        Ok(IsNull::No)
    }
}

/// An OID alias, which the evaluator reads with the names of its type.
#[doc(hidden)]
pub trait OidAlias {
    fn read(&self, name: impl FnOnce(&str) -> runtime::TextValue, identifier_input: i32) -> runtime::OidValue;
}

impl<T: OidAlias> OidAlias for &T {
    fn read(&self, name: impl FnOnce(&str) -> runtime::TextValue, identifier_input: i32) -> runtime::OidValue {
        (**self).read(name, identifier_input)
    }
}

macro_rules! alias {
    ($type:ident, $sql:expr, $ty:expr, $dash:expr, $grammar:expr, $doc:expr) => {
        #[doc = concat!("A PostgreSQL ", $sql, ": ", $doc, ".")]
        ///
        /// A value read from a row holds the object's OID, which is what the binary format has. There is no
        /// equality, since a name and an OID may be of one object; `is_identical` compares what the values
        /// hold.
        #[derive(Clone)]
        pub struct $type(Held);

        impl $type {
            /// The value of an object's OID.
            pub fn from_oid(oid: Oid) -> Self {
                Self(Held::Oid(oid))
            }
            /// The value of an object's name, which the server resolves, or refuses, when it is sent.
            pub fn from_name(name: &str) -> Self {
                Self(Held::Name(name.to_owned()))
            }
            /// The object's OID, or none where the value holds its name.
            pub fn oid(&self) -> Option<Oid> {
                match &self.0 {
                    Held::Oid(oid) => Some(*oid),
                    Held::Name(_) => None,
                }
            }
            /// The object's name, or none where the value holds its OID.
            pub fn name(&self) -> Option<&str> {
                match &self.0 {
                    Held::Oid(_) => None,
                    Held::Name(name) => Some(name),
                }
            }
            /// Whether the values hold the same OID, or the same name. One that holds an object's name and
            /// one that holds its OID are not identical, and neither are two names of one object.
            pub fn is_identical(&self, other: &Self) -> bool {
                self.0.identical(&other.0)
            }
        }
        impl OidAlias for $type {
            fn read(&self, name: impl FnOnce(&str) -> runtime::TextValue, identifier_input: i32) -> runtime::OidValue {
                match &self.0 {
                    Held::Oid(oid) => super::wrap::oid(oid),
                    Held::Name(text) => operations::oid_alias_from_text(name(text), $dash, $grammar, identifier_input),
                }
            }
        }
        /// The name, or the OID's digits: what the server reads the value by, and not always what it prints.
        impl fmt::Display for $type {
            fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                self.0.fmt(formatter)
            }
        }
        impl fmt::Debug for $type {
            fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                write!(formatter, "{}({self})", stringify!($type))
            }
        }
        /// The text, as a string.
        impl serde::Serialize for $type {
            fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serializer.collect_str(self)
            }
        }
        /// Reads a string: digits as an OID, `-` as OID 0 where the type takes it, and any other as a name.
        impl<'de> serde::Deserialize<'de> for $type {
            fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                let text = <std::borrow::Cow<'de, str>>::deserialize(deserializer)?;
                let digits = !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit());
                Ok(match text.parse::<u32>() {
                    Ok(number) if digits => Self::from_oid(Oid::new(number)),
                    _ if $dash && text == "-" => Self::from_oid(Oid::new(0)),
                    _ => Self::from_name(&text),
                })
            }
        }
        impl<'a> FromSql<'a> for $type {
            fn from_sql(_: &Type, raw: &'a [u8]) -> Result<Self, BoxError> {
                Ok(Self::from_oid(Oid::new(exact(raw, 4)?.get_u32())))
            }
            fn accepts(ty: &Type) -> bool {
                accepts_base(ty, &$ty)
            }
        }
        /// Sent in the binary format where the value holds an OID. One that holds a name is sent as text by a
        /// [`Client`](crate::Client) where it is a parameter alone, and is an error inside another value.
        impl ToSql for $type {
            fn to_sql(&self, ty: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
                self.0.write($sql, ty, out)
            }
            fn accepts(ty: &Type) -> bool {
                accepts_marked(ty, &$ty)
            }
            fn encode_format(&self, _: &Type) -> Format {
                match self.0 {
                    Held::Oid(_) => Format::Binary,
                    Held::Name(_) => Format::Text,
                }
            }
            to_sql_checked!();
        }
    };
}

// Each type with its name, whether `-` stands for OID 0 in its text, and the grammar of its names.
alias!(Regproc, "regproc", Type::REGPROC, true, 0, "a function, by its name alone");
alias!(Regprocedure, "regprocedure", Type::REGPROCEDURE, true, 1, "a function, with the types of its arguments");
alias!(Regoper, "regoper", Type::REGOPER, false, 0, "an operator, by its name alone");
alias!(Regoperator, "regoperator", Type::REGOPERATOR, false, 1, "an operator, with the types of its operands");
alias!(Regclass, "regclass", Type::REGCLASS, true, 0, "a table, index, sequence or view");
alias!(Regtype, "regtype", Type::REGTYPE, true, 2, "a type");
alias!(Regconfig, "regconfig", Type::REGCONFIG, true, 0, "a text search configuration");
alias!(Regdictionary, "regdictionary", Type::REGDICTIONARY, true, 0, "a text search dictionary");
alias!(Regnamespace, "regnamespace", Type::REGNAMESPACE, true, 3, "a schema");
alias!(Regrole, "regrole", Type::REGROLE, true, 3, "a role");
alias!(Regcollation, "regcollation", Type::REGCOLLATION, true, 0, "a collation");
