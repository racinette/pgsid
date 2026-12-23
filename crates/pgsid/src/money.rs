//! PostgreSQL's money.

use std::error::Error;
use std::fmt;

use bytes::{BufMut, BytesMut};
use postgres_types::{to_sql_checked, FromSql, IsNull, ToSql, Type};

use super::temporal::{accepts_base, exact};

type BoxError = Box<dyn Error + Sync + Send>;

/// A PostgreSQL money amount: a count of the currency's smallest unit, which is behind a private
/// field:
///
/// ```compile_fail
/// let units = pgsid::Money::new(1).0;
/// ```
///
/// Equality, order and hash are the count's, as the server's are.
#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Money(i64);

impl Money {
    /// The amount of a count of the currency's smallest unit, such as cents. For a decimal amount,
    /// cast one to money in the query: `$1::numeric::money`.
    pub const fn new(units: i64) -> Self {
        Self(units)
    }

    /// The count of the currency's smallest unit.
    pub const fn units(self) -> i64 {
        self.0
    }

    /// A text two amounts share exactly when they are equal: the count's digits.
    pub fn key(self) -> String {
        self.to_string()
    }
}

/// The count's digits. The server's text depends on the session's monetary locale: this is not that
/// text, and is never sent.
impl fmt::Display for Money {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Display::fmt(&self.0, formatter)
    }
}

impl fmt::Debug for Money {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "Money({})", self.0)
    }
}

impl<'a> FromSql<'a> for Money {
    fn from_sql(_: &Type, raw: &'a [u8]) -> Result<Self, BoxError> {
        Ok(Self(i64::from_be_bytes(exact(raw, 8)?.try_into()?)))
    }
    fn accepts(ty: &Type) -> bool {
        accepts_base(ty, &Type::MONEY)
    }
}

impl ToSql for Money {
    fn to_sql(&self, _: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
        out.put_i64(self.0);
        Ok(IsNull::No)
    }
    fn accepts(ty: &Type) -> bool {
        accepts_base(ty, &Type::MONEY)
    }
    to_sql_checked!();
}

/// The count's digits, as a string.
impl serde::Serialize for Money {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

impl<'de> serde::Deserialize<'de> for Money {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let digits = String::deserialize(deserializer)?;
        digits.parse().map(Self).map_err(serde::de::Error::custom)
    }
}
