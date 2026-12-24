//! PostgreSQL's refcursor: a cursor's name.

use std::error::Error;
use std::fmt;

use bytes::{BufMut, BytesMut};
use postgres_types::{to_sql_checked, FromSql, IsNull, ToSql, Type};

use super::temporal::accepts_base;

type BoxError = Box<dyn Error + Sync + Send>;

/// A PostgreSQL refcursor: the name of a cursor, any text. A name PostgreSQL text cannot hold is refused
/// by the server when it is sent.
///
/// The server has no equality for it, so there is none here; [`Refcursor::is_identical`] compares the
/// names. Its name is behind a private field:
///
/// ```compile_fail
/// let name = pgsid::Refcursor::new("c1").0;
/// ```
#[derive(Clone)]
pub struct Refcursor(String);

impl Refcursor {
    /// The refcursor of a cursor's name.
    pub fn new(name: impl Into<String>) -> Self {
        Self(name.into())
    }
    /// The cursor's name.
    pub fn name(&self) -> &str {
        &self.0
    }
    /// Whether the names are the same.
    pub fn is_identical(&self, other: &Self) -> bool {
        self.0 == other.0
    }
}
impl From<String> for Refcursor {
    fn from(name: String) -> Self {
        Self(name)
    }
}
impl From<&str> for Refcursor {
    fn from(name: &str) -> Self {
        Self(name.to_owned())
    }
}
/// The name, which is the server's text.
impl fmt::Display for Refcursor {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}
impl fmt::Debug for Refcursor {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "Refcursor({:?})", self.0)
    }
}
impl<'a> FromSql<'a> for Refcursor {
    fn from_sql(_: &Type, raw: &'a [u8]) -> Result<Self, BoxError> {
        Ok(Self(std::str::from_utf8(raw)?.to_owned()))
    }
    fn accepts(ty: &Type) -> bool {
        accepts_base(ty, &Type::REFCURSOR)
    }
}
impl ToSql for Refcursor {
    fn to_sql(&self, _: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
        out.put_slice(self.0.as_bytes());
        Ok(IsNull::No)
    }
    fn accepts(ty: &Type) -> bool {
        accepts_base(ty, &Type::REFCURSOR)
    }
    to_sql_checked!();
}
/// The name, as a string.
impl serde::Serialize for Refcursor {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.0)
    }
}
/// Reads a string as the name.
impl<'de> serde::Deserialize<'de> for Refcursor {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        String::deserialize(deserializer).map(Self)
    }
}
