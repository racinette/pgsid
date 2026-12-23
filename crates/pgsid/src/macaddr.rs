//! PostgreSQL's MAC addresses.

use std::cmp::Ordering;
use std::error::Error;
use std::fmt;
use std::hash::{Hash, Hasher};
use std::str::FromStr;

use bytes::{BufMut, BytesMut};
use postgres_types::{to_sql_checked, FromSql, IsNull, ToSql, Type};

use super::evaluator::{checkruntime as runtime, pg_catalog as operations};
use super::temporal::{accepts_base, exact};
use super::{wrap, SqlError};

type BoxError = Box<dyn Error + Sync + Send>;

/// A PostgreSQL macaddr: a six-byte MAC address. It is made from text, read as the server reads a
/// macaddr parameter, or from its bytes, and its stored form is private:
///
/// ```compile_fail
/// let words = pgsid::Macaddr::from_bytes([0; 6]).payload;
/// ```
#[derive(Clone, Copy)]
pub struct Macaddr {
    payload: runtime::MacAddress,
}

/// A PostgreSQL macaddr8: an eight-byte MAC address. It is made as a macaddr is, and its stored form
/// is private:
///
/// ```compile_fail
/// let words = pgsid::Macaddr8::from_bytes([0; 8]).payload;
/// ```
#[derive(Clone, Copy)]
pub struct Macaddr8 {
    payload: runtime::MacAddress,
}

macro_rules! mac {
    ($type:ident, $value:ident, $width:literal, $wrap:path, $sql:expr, $name:literal, $receive:path, $compare:path, $to_text:path) => {
        impl $type {
            /// The bytes, in the order the text writes them.
            pub fn to_bytes(&self) -> [u8; $width] {
                let words = [self.payload.word0, self.payload.word1, self.payload.word2, self.payload.word3];
                let mut bytes = [0; $width];
                for (index, byte) in bytes.iter_mut().enumerate() {
                    *byte = (words[index / 2] >> if index % 2 == 0 { 8 } else { 0 }) as u8;
                }
                bytes
            }

            /// The address of the bytes, in the order the text writes them.
            pub fn from_bytes(bytes: [u8; $width]) -> Self {
                let word = |index: usize| match bytes.get(index * 2..index * 2 + 2) {
                    Some(pair) => i32::from(u16::from_be_bytes([pair[0], pair[1]])),
                    None => 0,
                };
                Self::of_payload(runtime::MacAddress { word0: word(0), word1: word(1), word2: word(2), word3: word(3) })
            }

            /// A text two addresses share exactly when they are equal: the server's text.
            pub fn key(&self) -> String {
                match $to_text($wrap(self)) {
                    runtime::TextValue::Value(text) => text,
                    _ => unreachable!("a MAC address has text"),
                }
            }

            fn made(value: runtime::$value) -> Result<Self, SqlError> {
                match value {
                    runtime::$value::Value(payload) => Ok(Self::of_payload(payload)),
                    runtime::$value::Error(error) => Err(super::check::refusal(error)),
                    _ => panic!("the evaluator left a MAC address undecided"),
                }
            }

            pub(crate) fn payload(&self) -> runtime::MacAddress {
                self.payload
            }

            pub(crate) fn of_payload(payload: runtime::MacAddress) -> Self {
                Self { payload }
            }
        }

        impl From<[u8; $width]> for $type {
            fn from(bytes: [u8; $width]) -> Self {
                Self::from_bytes(bytes)
            }
        }

        /// Bytes of any length, refused as the server's binary input refuses them: too few with
        /// 08P01, too many with 22P03.
        impl TryFrom<&[u8]> for $type {
            type Error = SqlError;
            fn try_from(bytes: &[u8]) -> Result<Self, SqlError> {
                Self::made($receive(runtime::ByteaValue::Value(bytes.to_vec()), true))
            }
        }

        /// PostgreSQL's equality, that of the bytes.
        impl PartialEq for $type {
            fn eq(&self, other: &Self) -> bool {
                self.cmp(other) == Ordering::Equal
            }
        }

        impl Eq for $type {}

        impl PartialOrd for $type {
            fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
                Some(self.cmp(other))
            }
        }

        /// PostgreSQL's order, byte by byte.
        impl Ord for $type {
            fn cmp(&self, other: &Self) -> Ordering {
                match $compare($wrap(self), $wrap(other)) {
                    runtime::Int4Value::Value(order) => order.cmp(&0),
                    _ => panic!("the evaluator left a comparison of MAC addresses undecided"),
                }
            }
        }

        impl Hash for $type {
            fn hash<H: Hasher>(&self, state: &mut H) {
                self.to_bytes().hash(state);
            }
        }

        impl FromStr for $type {
            type Err = SqlError;
            fn from_str(text: &str) -> Result<Self, SqlError> {
                Self::parse(text)
            }
        }

        /// The server's text: lower case, a colon between each two bytes.
        impl fmt::Display for $type {
            fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str(&self.key())
            }
        }

        impl fmt::Debug for $type {
            fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                write!(formatter, concat!($name, "({})"), self)
            }
        }

        impl<'a> FromSql<'a> for $type {
            fn from_sql(_: &Type, raw: &'a [u8]) -> Result<Self, BoxError> {
                Ok(Self::from_bytes(exact(raw, $width)?.try_into()?))
            }
            fn accepts(ty: &Type) -> bool {
                accepts_base(ty, &$sql)
            }
        }

        impl ToSql for $type {
            fn to_sql(&self, _: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
                out.put_slice(&self.to_bytes());
                Ok(IsNull::No)
            }
            fn accepts(ty: &Type) -> bool {
                accepts_base(ty, &$sql)
            }
            to_sql_checked!();
        }

        impl serde::Serialize for $type {
            fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serializer.collect_str(self)
            }
        }

        impl<'de> serde::Deserialize<'de> for $type {
            fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                let text = <std::borrow::Cow<'de, str>>::deserialize(deserializer)?;
                Self::parse(&text).map_err(serde::de::Error::custom)
            }
        }
    };
}
mac!(
    Macaddr,
    MacaddrValue,
    6,
    wrap::macaddr,
    Type::MACADDR,
    "Macaddr",
    operations::sql__pg_catalog__macaddr_recv__28ms,
    operations::sql__pg_catalog__macaddr_cmp__jv7y,
    operations::macaddr_to_text
);
mac!(
    Macaddr8,
    Macaddr8Value,
    8,
    wrap::macaddr8,
    Type::MACADDR8,
    "Macaddr8",
    operations::sql__pg_catalog__macaddr8_recv__kzl1,
    operations::sql__pg_catalog__macaddr8_cmp__id7f,
    operations::macaddr8_to_text
);

impl Macaddr {
    /// Reads text as the server reads a macaddr parameter; anything else is refused with its error.
    /// Panics where the server's C library decides the text: one that turns on a `0x` that no digit
    /// follows.
    pub fn parse(text: &str) -> Result<Self, SqlError> {
        match runtime::macaddr_from_text(wrap::text(text)) {
            runtime::MacaddrValue::Unknown => {
                super::unanswered("macaddr", "The server's C library decides how it reads a 0x without digits.", &[], None)
            }
            read => Self::made(read),
        }
    }
}

impl Macaddr8 {
    /// Reads text as the server reads a macaddr8 parameter, six bytes included, which become eight
    /// with `ff:fe` between the third and the fourth; anything else is refused with its error.
    pub fn parse(text: &str) -> Result<Self, SqlError> {
        Self::made(runtime::macaddr8_from_text(wrap::text(text)))
    }
}
