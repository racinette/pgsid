//! PostgreSQL's date.

use std::error::Error;
use std::fmt;
use std::str::FromStr;

use bytes::{Buf, BufMut, BytesMut};
use postgres_types::{to_sql_checked, FromSql, IsNull, ToSql, Type};

use super::evaluator::{checkruntime as runtime, pg_catalog as operations};
use super::temporal::{accepts_base, exact};
use super::SqlError;

type BoxError = Box<dyn Error + Sync + Send>;

/// A PostgreSQL date: a calendar day from 4714-11-24 BC to 5874897-12-31, or one of the two
/// infinities. It is made from a year, month and day or from ISO 8601 text, and refuses what the
/// server refuses.
///
/// Years are numbered astronomically everywhere: 1 BC is year 0, and 44 BC is year -43. The order
/// is PostgreSQL's, with the infinities at its ends.
///
/// Its stored form is private:
///
/// ```compile_fail
/// let days = pgsid::Date::INFINITY.days;
/// ```
#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Date {
    // Days since 2000-01-01, whose extremes are the infinities.
    days: i32,
}

impl Date {
    pub const INFINITY: Self = Self { days: i32::MAX };
    pub const NEG_INFINITY: Self = Self { days: i32::MIN };

    /// The day of a year, a month and a day, as the server's `make_date` has it, but with an
    /// astronomical year. A day the calendar does not have, or a date does not reach, is refused
    /// with the server's error.
    pub fn new(year: i32, month: i32, day: i32) -> Result<Self, SqlError> {
        Self::read(runtime::date_from_fields(year, month, day))
    }

    /// Reads ISO 8601 text of the forms `Display` writes: `2026-12-20`, a sign and at least six
    /// digits for a year four digits do not hold, `-000043-03-15`, `infinity` and `-infinity`. No
    /// other form the server takes is read, since those depend on the session.
    pub fn parse(text: &str) -> Result<Self, SqlError> {
        Self::read(operations::date_from_iso_text(text))
    }

    pub fn is_finite(&self) -> bool {
        *self != Self::INFINITY && *self != Self::NEG_INFINITY
    }

    /// The astronomical year, the month and the day; none for an infinity.
    pub fn ymd(&self) -> Option<(i32, i32, i32)> {
        self.is_finite().then(|| {
            let fields = operations::date_fields(self.days);
            (fields.year, fields.month, fields.day)
        })
    }

    /// A text two dates share exactly when they are equal, which is the date's own.
    pub fn key(&self) -> String {
        self.to_string()
    }

    /// The day of a chrono date. One before 4714-11-24 BC is refused with the server's error.
    #[cfg(feature = "chrono")]
    pub fn from_chrono(date: chrono::NaiveDate) -> Result<Self, SqlError> {
        // chrono's dates are fewer days from this one than an i32 holds.
        let epoch = chrono::NaiveDate::from_ymd_opt(2000, 1, 1).expect("a day chrono has");
        Self::read(runtime::make_date_value(date.signed_duration_since(epoch).num_days() as i32))
    }

    /// The chrono date; none for an infinity and for a year chrono does not reach, past about
    /// 262000 either way.
    #[cfg(feature = "chrono")]
    pub fn to_chrono(&self) -> Option<chrono::NaiveDate> {
        let (year, month, day) = self.ymd()?;
        chrono::NaiveDate::from_ymd_opt(year, month as u32, day as u32)
    }

    fn read(value: runtime::DateValue) -> Result<Self, SqlError> {
        match value {
            runtime::DateValue::Value(days) => Ok(Self { days }),
            runtime::DateValue::Error(error) => Err(super::check::refusal(error)),
            _ => panic!("the evaluator left a date undecided"),
        }
    }

    pub(crate) fn payload(&self) -> i32 {
        self.days
    }

    pub(crate) fn of_payload(days: i32) -> Self {
        Self { days }
    }
}

#[cfg(feature = "chrono")]
impl TryFrom<chrono::NaiveDate> for Date {
    type Error = SqlError;
    fn try_from(date: chrono::NaiveDate) -> Result<Self, SqlError> {
        Self::from_chrono(date)
    }
}

impl FromStr for Date {
    type Err = SqlError;
    fn from_str(text: &str) -> Result<Self, SqlError> {
        Self::parse(text)
    }
}

/// ISO 8601 text: `2026-12-20`, with a sign and at least six digits for a year outside 0 to 9999,
/// or `infinity` or `-infinity`.
impl fmt::Display for Date {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&operations::date_canonical_text(self.days))
    }
}

impl fmt::Debug for Date {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "Date({self})")
    }
}

impl<'a> FromSql<'a> for Date {
    fn from_sql(_: &Type, raw: &'a [u8]) -> Result<Self, BoxError> {
        // The server holds a few days before those it reads, which a cast of a timestamp in a zone
        // west of UTC reaches.
        Ok(Self::read(runtime::make_stored_date_value(exact(raw, 4)?.get_i32()))?)
    }
    fn accepts(ty: &Type) -> bool {
        accepts_base(ty, &Type::DATE)
    }
}

impl ToSql for Date {
    fn to_sql(&self, _: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
        out.put_i32(self.days);
        Ok(IsNull::No)
    }
    fn accepts(ty: &Type) -> bool {
        accepts_base(ty, &Type::DATE)
    }
    to_sql_checked!();
}

impl serde::Serialize for Date {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

impl<'de> serde::Deserialize<'de> for Date {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = <std::borrow::Cow<'de, str>>::deserialize(deserializer)?;
        Self::parse(&text).map_err(serde::de::Error::custom)
    }
}
