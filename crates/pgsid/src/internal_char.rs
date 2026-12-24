//! PostgreSQL's one-byte type "char".

use std::error::Error;
use std::fmt;

use bytes::{BufMut, BytesMut};
use postgres_types::{to_sql_checked, FromSql, IsNull, ToSql, Type};

use super::evaluator::{checkruntime as runtime, pg_catalog as operations};
use super::server_encoding::of_settings;
use super::temporal::{accepts_base, exact};
use super::wrap::encoding_argument;
use super::{Settings, SqlError};

type BoxError = Box<dyn Error + Sync + Send>;

/// PostgreSQL's one-byte type `"char"`, which is not `char(1)`: a byte, behind a private field:
///
/// ```compile_fail
/// let byte: u8 = pgsid::Char::new(97).0;
/// ```
#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Char(u8);

impl Char {
    /// The `"char"` of a byte.
    pub const fn new(byte: u8) -> Self {
        Self(byte)
    }
    /// Reads text as the server reads a `"char"` parameter: its first byte in the server's encoding, or
    /// the byte that a backslash and three octal digits give, or byte 0 of the empty text. `é` is byte
    /// 195 under `UTF8` and 233 under `LATIN1`. Panics where the settings do not have the server's
    /// encoding.
    #[track_caller]
    pub fn parse(settings: &Settings, text: &str) -> Result<Self, SqlError> {
        let encoding = of_settings("\"char\"", settings, text)?;
        match operations::internal_char_from_text(runtime::make_text_value(text), encoding_argument(Some(encoding))) {
            runtime::InternalCharValue::Value(byte) => Ok(Self(byte as u8)),
            _ => unreachable!("a text of a known encoding has a first byte or none"),
        }
    }
    /// The byte.
    pub const fn byte(&self) -> u8 {
        self.0
    }
}
impl From<u8> for Char {
    fn from(byte: u8) -> Self {
        Self(byte)
    }
}
impl From<Char> for u8 {
    fn from(value: Char) -> Self {
        value.0
    }
}
/// The server's text: the character, empty for byte 0, and `\310` in octal for a byte above 127.
impl fmt::Display for Char {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match operations::sql__pg_catalog__text__j1jh(super::wrap::internal_char(self)) {
            runtime::TextValue::Value(text) => formatter.write_str(&text),
            _ => unreachable!("a \"char\" has a text"),
        }
    }
}
impl fmt::Debug for Char {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "Char({})", self.0)
    }
}
impl<'a> FromSql<'a> for Char {
    fn from_sql(_: &Type, raw: &'a [u8]) -> Result<Self, BoxError> {
        Ok(Self(exact(raw, 1)?[0]))
    }
    fn accepts(ty: &Type) -> bool {
        accepts_base(ty, &Type::CHAR)
    }
}
impl ToSql for Char {
    fn to_sql(&self, _: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
        out.put_u8(self.0);
        Ok(IsNull::No)
    }
    fn accepts(ty: &Type) -> bool {
        accepts_base(ty, &Type::CHAR)
    }
    to_sql_checked!();
}
/// The server's text, as a string.
impl serde::Serialize for Char {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}
/// Reads a string, which must be the text the server prints of a byte.
impl<'de> serde::Deserialize<'de> for Char {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = <std::borrow::Cow<'de, str>>::deserialize(deserializer)?;
        match operations::internal_char_from_text(runtime::make_text_value(&text), encoding_argument(Some(crate::ServerEncoding::Utf8))) {
            runtime::InternalCharValue::Value(byte) if Self(byte as u8).to_string() == text => Ok(Self(byte as u8)),
            _ => Err(serde::de::Error::custom("the string is no text the server prints of a \"char\"")),
        }
    }
}
