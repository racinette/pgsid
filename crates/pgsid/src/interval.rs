//! PostgreSQL's interval.

use std::cmp::Ordering;
use std::error::Error;
use std::fmt;
use std::hash::{Hash, Hasher};
use std::str::FromStr;

use bytes::{Buf, BufMut, BytesMut};
use postgres_types::{to_sql_checked, FromSql, IsNull, ToSql, Type};

use super::evaluator::{checkruntime as runtime, pg_catalog as operations};
use super::temporal::{accepts_base, exact};
use super::{wrap, SqlError};

type BoxError = Box<dyn Error + Sync + Send>;

/// A PostgreSQL interval: a count of months, one of days and one of microseconds, which are kept
/// apart, or one of the two infinities. It is made from its parts, from its three counts or from ISO
/// 8601 text, and refuses what the server refuses.
///
/// Two intervals can be equal and not the same: a month equals thirty days and a day twenty-four
/// hours, as PostgreSQL compares them. `==`, the order and the hash are of that reckoning, and
/// `is_identical` is whether the counts are the same.
///
/// Its stored form is private:
///
/// ```compile_fail
/// let payload = pgsid::Interval::INFINITY.payload;
/// ```
#[derive(Clone, Copy)]
pub struct Interval {
    payload: runtime::IntervalPayload,
}

/// The parts an interval is made of, each with a sign of its own.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub struct IntervalParts {
    pub years: i32,
    pub months: i32,
    pub weeks: i32,
    pub days: i32,
    pub hours: i32,
    pub minutes: i32,
    pub seconds: i32,
    pub microseconds: i64,
}

/// The fields PostgreSQL prints a finite interval by, each with the sign of the count it is of. The
/// hours pass 24, and a 32-bit integer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct IntervalFields {
    pub years: i32,
    pub months: i32,
    pub days: i32,
    pub hours: i64,
    pub minutes: i32,
    pub seconds: i32,
    pub microseconds: i32,
}

impl Interval {
    pub const INFINITY: Self = Self::of(i32::MAX, i32::MAX, i64::MAX);
    pub const NEG_INFINITY: Self = Self::of(i32::MIN, i32::MIN, i64::MIN);

    /// The interval of the parts, as the server's `make_interval` folds them: years into months,
    /// weeks into days, and the rest into microseconds. Nothing passes from one of the three counts
    /// to another. Parts whose interval is out of range are refused with the server's error.
    pub fn new(parts: IntervalParts) -> Result<Self, SqlError> {
        let IntervalParts { years, months, weeks, days, hours, minutes, seconds, microseconds } = parts;
        Self::made(operations::interval_from_fields(
            years,
            months,
            weeks,
            days,
            hours,
            minutes,
            seconds,
            microseconds,
        ))
    }

    /// The interval of the three counts it holds. The counts that stand for an infinity, each at its
    /// greatest or each at its least, are that infinity.
    pub const fn of(months: i32, days: i32, microseconds: i64) -> Self {
        Self { payload: runtime::IntervalPayload { months, days, time: microseconds } }
    }

    /// Reads an ISO 8601 duration, whatever begins with `P`, as the server reads it: with weeks, a
    /// sign and a fraction in any field, the form `P0001-02-03T04:05:06`, and seconds rounded to six
    /// digits; and `infinity` and `-infinity`. No other form the server takes is read, since those
    /// depend on the session. Panics where the server's C library decides the text: one with a number
    /// too small for a normal double.
    pub fn parse(text: &str) -> Result<Self, SqlError> {
        match operations::interval_from_iso_text(text) {
            runtime::IntervalValue::Unknown => super::unanswered(
                "interval",
                "The server's C library decides how it reads a number below the normal doubles.",
                &[],
                None,
            ),
            read => Self::made(read),
        }
    }

    pub fn is_finite(&self) -> bool {
        operations::interval_special(self.payload) == 0
    }

    /// The count of months; none for an infinity.
    pub fn months(&self) -> Option<i32> {
        self.is_finite().then_some(self.payload.months)
    }

    /// The count of days; none for an infinity.
    pub fn days(&self) -> Option<i32> {
        self.is_finite().then_some(self.payload.days)
    }

    /// The count of microseconds; none for an infinity.
    pub fn microseconds(&self) -> Option<i64> {
        self.is_finite().then_some(self.payload.time)
    }

    /// The years and months of the count of months, the days, and the clock of the count of
    /// microseconds; none for an infinity.
    pub fn fields(&self) -> Option<IntervalFields> {
        self.is_finite().then(|| {
            let fields = operations::interval_fields(self.payload);
            IntervalFields {
                years: fields.years,
                months: fields.months,
                days: fields.days,
                hours: fields.hours,
                minutes: fields.minutes,
                seconds: fields.seconds,
                microseconds: fields.microseconds,
            }
        })
    }

    /// A text two intervals share exactly when they are equal.
    pub fn key(&self) -> String {
        operations::interval_key(self.payload)
    }

    /// Whether the three counts are the same, as two intervals of one text have them.
    pub fn is_identical(&self, other: &Self) -> bool {
        self.payload == other.payload
    }

    /// The interval of a chrono duration's microseconds, with no months and no days, at the
    /// microsecond that contains it. One past 64 bits of microseconds is refused.
    #[cfg(feature = "chrono")]
    pub fn from_chrono(duration: chrono::TimeDelta) -> Result<Self, SqlError> {
        let nanoseconds =
            i128::from(duration.num_seconds()) * 1_000_000_000 + i128::from(duration.subsec_nanos());
        i64::try_from(nanoseconds.div_euclid(1000))
            .map(|microseconds| Self::of(0, 0, microseconds))
            .map_err(|_| SqlError::new("22008".to_owned(), "interval out of range".to_owned()))
    }

    /// The chrono duration; none for an infinity and for an interval with months or days, which have
    /// no fixed length.
    #[cfg(feature = "chrono")]
    pub fn to_chrono(&self) -> Option<chrono::TimeDelta> {
        (self.payload.months == 0 && self.payload.days == 0)
            .then(|| chrono::TimeDelta::microseconds(self.payload.time))
    }

    fn made(value: runtime::IntervalValue) -> Result<Self, SqlError> {
        match value {
            runtime::IntervalValue::Value(payload) => Ok(Self { payload }),
            runtime::IntervalValue::Error(error) => Err(super::check::refusal(error)),
            _ => panic!("the evaluator left an interval undecided"),
        }
    }

    pub(crate) fn payload(&self) -> runtime::IntervalPayload {
        self.payload
    }

    pub(crate) fn of_payload(payload: runtime::IntervalPayload) -> Self {
        Self { payload }
    }
}

/// PostgreSQL's equality, in which a month is thirty days and a day twenty-four hours.
impl PartialEq for Interval {
    fn eq(&self, other: &Self) -> bool {
        self.cmp(other) == Ordering::Equal
    }
}

impl Eq for Interval {}

impl PartialOrd for Interval {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

/// PostgreSQL's order, which reckons as its equality does, with the infinities at its ends.
impl Ord for Interval {
    fn cmp(&self, other: &Self) -> Ordering {
        match operations::sql__pg_catalog__interval_cmp__swxt(wrap::interval(self), wrap::interval(other)) {
            runtime::Int4Value::Value(order) => order.cmp(&0),
            _ => panic!("the evaluator left an interval comparison undecided"),
        }
    }
}

impl Hash for Interval {
    fn hash<H: Hasher>(&self, state: &mut H) {
        let special = operations::interval_special(self.payload);
        special.hash(state);
        if special == 0 {
            let length = operations::interval_length(self.payload);
            (length.days, length.microseconds).hash(state);
        }
    }
}

#[cfg(feature = "chrono")]
impl TryFrom<chrono::TimeDelta> for Interval {
    type Error = SqlError;
    fn try_from(duration: chrono::TimeDelta) -> Result<Self, SqlError> {
        Self::from_chrono(duration)
    }
}

/// The ISO 8601 duration the server prints under the `iso_8601` style, `P1Y2M25DT5H6M7.5S`, each
/// field with its own sign and those of nothing left out, or `infinity` or `-infinity`.
impl fmt::Display for Interval {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&operations::interval_iso_text(self.payload))
    }
}

impl fmt::Debug for Interval {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "Interval({self})")
    }
}

impl FromStr for Interval {
    type Err = SqlError;
    fn from_str(text: &str) -> Result<Self, SqlError> {
        Self::parse(text)
    }
}

impl<'a> FromSql<'a> for Interval {
    fn from_sql(_: &Type, raw: &'a [u8]) -> Result<Self, BoxError> {
        let mut raw = exact(raw, 16)?;
        let (microseconds, days, months) = (raw.get_i64(), raw.get_i32(), raw.get_i32());
        Ok(Self::of(months, days, microseconds))
    }
    fn accepts(ty: &Type) -> bool {
        accepts_base(ty, &Type::INTERVAL)
    }
}

impl ToSql for Interval {
    fn to_sql(&self, _: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
        out.put_i64(self.payload.time);
        out.put_i32(self.payload.days);
        out.put_i32(self.payload.months);
        Ok(IsNull::No)
    }
    fn accepts(ty: &Type) -> bool {
        accepts_base(ty, &Type::INTERVAL)
    }
    to_sql_checked!();
}

impl serde::Serialize for Interval {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

impl<'de> serde::Deserialize<'de> for Interval {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = <std::borrow::Cow<'de, str>>::deserialize(deserializer)?;
        Self::parse(&text).map_err(serde::de::Error::custom)
    }
}
