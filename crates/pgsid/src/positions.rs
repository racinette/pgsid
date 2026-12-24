//! PostgreSQL's positions: pg_lsn, one in the write-ahead log, and tid, one of a row in its table.

use std::error::Error;
use std::fmt;
use std::str::FromStr;

use bytes::{Buf, BufMut, BytesMut};
use postgres_types::{to_sql_checked, FromSql, IsNull, ToSql, Type};

use super::evaluator::{checkruntime as runtime, pg_catalog as operations};
use super::setting_arguments::identifier_input;
use super::temporal::{accepts_base, exact};
use super::{unanswered, Settings, SqlError};

type BoxError = Box<dyn Error + Sync + Send>;

/// A PostgreSQL pg_lsn: a position in the write-ahead log, a 64-bit unsigned number. Its number is
/// private:
///
/// ```compile_fail
/// let number: u64 = pgsid::PgLsn::from_u64(1).0;
/// ```
#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct PgLsn(u64);

impl PgLsn {
    /// Reads text as the server reads a pg_lsn parameter: two halves of one to eight hexadecimal
    /// digits, as `16/B374D848`. Anything else is refused with the server's error.
    pub fn parse(text: &str) -> Result<Self, SqlError> {
        match operations::pg_lsn_from_text(super::wrap::text(text)) {
            runtime::PgLsnValue::Value(bits) => Ok(Self(bits as u64)),
            runtime::PgLsnValue::Error(error) => Err(super::check::refusal(error)),
            _ => unreachable!("a text is a pg_lsn or is refused"),
        }
    }
    /// The position of this number.
    pub const fn from_u64(value: u64) -> Self {
        Self(value)
    }
    /// Its number.
    pub const fn to_u64(self) -> u64 {
        self.0
    }
}
impl From<u64> for PgLsn {
    fn from(value: u64) -> Self {
        Self(value)
    }
}
impl From<PgLsn> for u64 {
    fn from(value: PgLsn) -> Self {
        value.0
    }
}
impl FromStr for PgLsn {
    type Err = SqlError;
    fn from_str(text: &str) -> Result<Self, SqlError> {
        Self::parse(text)
    }
}
/// The server's text: the two halves in upper-case hexadecimal.
impl fmt::Display for PgLsn {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{:X}/{:X}", self.0 >> 32, self.0 & 0xFFFF_FFFF)
    }
}
impl fmt::Debug for PgLsn {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "PgLsn({self})")
    }
}
impl<'a> FromSql<'a> for PgLsn {
    fn from_sql(_: &Type, raw: &'a [u8]) -> Result<Self, BoxError> {
        Ok(Self(exact(raw, 8)?.get_u64()))
    }
    fn accepts(ty: &Type) -> bool {
        accepts_base(ty, &Type::PG_LSN)
    }
}
impl ToSql for PgLsn {
    fn to_sql(&self, _: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
        out.put_u64(self.0);
        Ok(IsNull::No)
    }
    fn accepts(ty: &Type) -> bool {
        accepts_base(ty, &Type::PG_LSN)
    }
    to_sql_checked!();
}

/// A PostgreSQL tid: the place of a row version in its table, a block and a line pointer within it. Its
/// parts are private:
///
/// ```compile_fail
/// let block = pgsid::Tid::new(1, 2).block;
/// ```
#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Tid {
    block: u32,
    offset: u16,
}

impl Tid {
    /// The tid of a block and a line pointer.
    pub const fn new(block: u32, offset: u16) -> Self {
        Self { block, offset }
    }
    /// Reads text as the server reads a tid parameter, whose block wraps where it is a small negative
    /// number: `(-1,1)` is `(4294967295,1)`. What the server refuses is refused with its error.
    ///
    /// Panics where the text turns on the width of the server's C `long`, as `(-4294967295,1)` does,
    /// and the settings do not have its `identifier_input`; and for a part without digits, which some C
    /// libraries take for 0.
    #[track_caller]
    pub fn parse(settings: &Settings, text: &str) -> Result<Self, SqlError> {
        let read = |library| operations::tid_from_text(super::wrap::text(text), library);
        match read(identifier_input(settings)) {
            runtime::TidValue::Value(bits) => Ok(Self::of_payload(bits)),
            runtime::TidValue::Error(error) => Err(super::check::refusal(error)),
            _ if settings.identifier_input.is_none() && !matches!(read(1), runtime::TidValue::Unknown) => unanswered(
                "tid",
                "The width of the server's C long decides how it reads it.",
                &["identifierInput"],
                None,
            ),
            _ => unanswered(
                "tid",
                "The server's C library decides whether a part without digits is 0 or is refused.",
                &[],
                None,
            ),
        }
    }
    /// The block.
    pub const fn block(&self) -> u32 {
        self.block
    }
    /// The line pointer within the block.
    pub const fn offset(&self) -> u16 {
        self.offset
    }
    // The evaluator holds a tid as one number, the block above the 16 bits of the line pointer.
    pub(crate) const fn payload(&self) -> i64 {
        ((self.block as i64) << 16) | self.offset as i64
    }
    pub(crate) const fn of_payload(payload: i64) -> Self {
        Self { block: (payload >> 16) as u32, offset: payload as u16 }
    }
}
/// The server's text: `(12,3)`.
impl fmt::Display for Tid {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "({},{})", self.block, self.offset)
    }
}
impl fmt::Debug for Tid {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "Tid{self}")
    }
}
impl<'a> FromSql<'a> for Tid {
    fn from_sql(_: &Type, raw: &'a [u8]) -> Result<Self, BoxError> {
        let mut raw = exact(raw, 6)?;
        Ok(Self { block: raw.get_u32(), offset: raw.get_u16() })
    }
    fn accepts(ty: &Type) -> bool {
        accepts_base(ty, &Type::TID)
    }
}
impl ToSql for Tid {
    fn to_sql(&self, _: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
        out.put_u32(self.block);
        out.put_u16(self.offset);
        Ok(IsNull::No)
    }
    fn accepts(ty: &Type) -> bool {
        accepts_base(ty, &Type::TID)
    }
    to_sql_checked!();
}

macro_rules! serialized {
    ($($type:ident)*) => {
        $(/// The server's text, as a string.
        impl serde::Serialize for $type {
            fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serializer.collect_str(self)
            }
        })*
    };
}
serialized!(PgLsn Tid);
/// Reads a string as [`PgLsn::parse`] does.
impl<'de> serde::Deserialize<'de> for PgLsn {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = <std::borrow::Cow<'de, str>>::deserialize(deserializer)?;
        Self::parse(&text).map_err(serde::de::Error::custom)
    }
}
/// Reads a string, which must be the text of a tid under every server.
impl<'de> serde::Deserialize<'de> for Tid {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = <std::borrow::Cow<'de, str>>::deserialize(deserializer)?;
        match operations::tid_from_text(super::wrap::text(&text), 0) {
            runtime::TidValue::Value(bits) => Ok(Self::of_payload(bits)),
            _ => Err(serde::de::Error::custom("the string is no text the server prints of a tid")),
        }
    }
}
