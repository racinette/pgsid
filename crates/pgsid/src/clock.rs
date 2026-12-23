//! PostgreSQL's times of day, with and without a UTC offset.

use std::cmp::Ordering;
use std::error::Error;
use std::fmt;
use std::hash::{Hash, Hasher};
use std::str::FromStr;

use bytes::{Buf, BufMut, BytesMut};
use postgres_types::{to_sql_checked, FromSql, IsNull, ToSql, Type};

use super::evaluator::{checkruntime as runtime, pg_catalog as operations};
use super::temporal::{accepts_base, exact};
use super::SqlError;

type BoxError = Box<dyn Error + Sync + Send>;

/// The fields of a clock reading, which has hour 24 at the end of the day alone.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct TimeFields {
    pub hour: i32,
    pub minute: i32,
    pub second: i32,
    pub microsecond: i32,
}

/// The fields of a clock reading with its offset, in seconds east of UTC.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct TimetzFields {
    pub hour: i32,
    pub minute: i32,
    pub second: i32,
    pub microsecond: i32,
    pub offset_seconds: i32,
}

/// A PostgreSQL time: a time of day to the microsecond, from midnight to 24:00:00, which is a
/// value of its own and the greatest. It refuses what the server refuses.
///
/// Its stored form is private:
///
/// ```compile_fail
/// let count = pgsid::Time::from_microseconds(0).unwrap().count;
/// ```
#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Time {
    // Microseconds since midnight.
    count: i64,
}

impl Time {
    /// The time of an hour, a minute, a second and a microsecond, as the server's `make_time` has
    /// it: second 60 with no microseconds is the next minute, and hour 24 is the end of the day.
    pub fn new(hour: i32, minute: i32, second: i32, microsecond: i32) -> Result<Self, SqlError> {
        Self::read(operations::time_from_fields(hour, minute, second, microsecond))
    }

    /// The time of a count of microseconds since midnight, up to 86400000000 inclusive.
    pub fn from_microseconds(count: i64) -> Result<Self, SqlError> {
        Self::read(operations::time_from_microseconds(count))
    }

    /// Reads ISO 8601 text, `HH:MM:SS` with an optional fraction, which the server's rounding
    /// brings to six digits. No other form the server takes is read, an offset least of all, which
    /// it ignores.
    pub fn parse(text: &str) -> Result<Self, SqlError> {
        Self::read(operations::time_from_iso_text(text))
    }

    /// The count of microseconds since midnight.
    pub fn microseconds(&self) -> i64 {
        self.count
    }

    pub fn fields(&self) -> TimeFields {
        let fields = operations::clock_fields(self.count);
        TimeFields {
            hour: fields.hour,
            minute: fields.minute,
            second: fields.second,
            microsecond: fields.microsecond,
        }
    }

    /// A text two times share exactly when they are equal, which is the time's own.
    pub fn key(&self) -> String {
        self.to_string()
    }

    /// The time of a chrono time, whose nanoseconds within a microsecond are dropped. A leap second
    /// at the end of the day passes 24:00:00 and is refused with the server's error.
    #[cfg(feature = "chrono")]
    pub fn from_chrono(time: chrono::NaiveTime) -> Result<Self, SqlError> {
        use chrono::Timelike;
        let seconds = i64::from(time.num_seconds_from_midnight());
        Self::from_microseconds(seconds * 1_000_000 + i64::from(time.nanosecond() / 1000))
    }

    /// The chrono time; none for 24:00:00, which chrono does not have.
    #[cfg(feature = "chrono")]
    pub fn to_chrono(&self) -> Option<chrono::NaiveTime> {
        let (seconds, micros) = (self.count / 1_000_000, self.count % 1_000_000);
        chrono::NaiveTime::from_num_seconds_from_midnight_opt(seconds as u32, micros as u32 * 1000)
    }

    fn read(value: runtime::TimeValue) -> Result<Self, SqlError> {
        match value {
            runtime::TimeValue::Value(count) => Ok(Self { count }),
            runtime::TimeValue::Error(error) => Err(super::check::refusal(error)),
            _ => panic!("the evaluator left a time undecided"),
        }
    }

    pub(crate) fn payload(&self) -> i64 {
        self.count
    }

    pub(crate) fn of_payload(count: i64) -> Self {
        Self { count }
    }
}

#[cfg(feature = "chrono")]
impl TryFrom<chrono::NaiveTime> for Time {
    type Error = SqlError;
    fn try_from(time: chrono::NaiveTime) -> Result<Self, SqlError> {
        Self::from_chrono(time)
    }
}

impl FromStr for Time {
    type Err = SqlError;
    fn from_str(text: &str) -> Result<Self, SqlError> {
        Self::parse(text)
    }
}

/// ISO 8601 text with six fraction digits: `10:11:12.500000`.
impl fmt::Display for Time {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&operations::time_iso_text(self.count))
    }
}

impl fmt::Debug for Time {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "Time({self})")
    }
}

/// A PostgreSQL time with time zone: a time of day and the offset from UTC it was read at, within
/// fifteen hours, fifty-nine minutes and fifty-nine seconds either way. It refuses what the server
/// refuses.
///
/// Two are equal when both parts are. The order is PostgreSQL's: by the time less the offset, which
/// is not brought within one day, then by the offset, the larger first.
///
/// Its stored form is private:
///
/// ```compile_fail
/// let zone = pgsid::Timetz::parse("10:11:12Z").unwrap().payload;
/// ```
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct Timetz {
    // The reading in microseconds, and the server's zone field, seconds west of UTC.
    payload: runtime::TimetzPayload,
}

impl Timetz {
    /// The fields of a time, as [`Time::new`] takes them, at an offset in seconds east of UTC.
    pub fn new(
        hour: i32,
        minute: i32,
        second: i32,
        microsecond: i32,
        offset_seconds: i32,
    ) -> Result<Self, SqlError> {
        Self::read(operations::timetz_from_fields(hour, minute, second, microsecond, offset_seconds))
    }

    /// A time at an offset in seconds east of UTC.
    pub fn of(time: Time, offset_seconds: i32) -> Result<Self, SqlError> {
        Self::read(operations::timetz_from_offset(time.count, offset_seconds))
    }

    /// Reads a time's text followed by its offset, `Z`, `+02:00` or `+05:30:15`. No other form the
    /// server takes is read, text without an offset least of all, which depends on the session.
    pub fn parse(text: &str) -> Result<Self, SqlError> {
        Self::read(operations::timetz_from_iso_text(text))
    }

    /// The time of day as written, whatever the offset.
    pub fn time(&self) -> Time {
        Time { count: self.payload.time }
    }

    /// The count of microseconds since midnight of the time as written.
    pub fn microseconds(&self) -> i64 {
        self.payload.time
    }

    /// The offset in seconds east of UTC.
    pub fn offset_seconds(&self) -> i32 {
        -self.payload.zone
    }

    pub fn fields(&self) -> TimetzFields {
        let TimeFields { hour, minute, second, microsecond } = self.time().fields();
        TimetzFields { hour, minute, second, microsecond, offset_seconds: self.offset_seconds() }
    }

    /// The time of day at UTC, within one day: 24:00:00 at UTC is midnight.
    pub fn to_utc(&self) -> Time {
        Time::read(operations::timetz_to_utc(self.payload)).expect("every timetz has a time at UTC")
    }

    /// A text two values share exactly when they are equal, which is the value's own.
    pub fn key(&self) -> String {
        self.to_string()
    }

    /// The time of a chrono time, as [`Time::from_chrono`] reads it, at a chrono offset. An offset
    /// past fifteen hours, fifty-nine minutes and fifty-nine seconds is refused with the server's
    /// error.
    #[cfg(feature = "chrono")]
    pub fn from_chrono(time: chrono::NaiveTime, offset: chrono::FixedOffset) -> Result<Self, SqlError> {
        Self::of(Time::from_chrono(time)?, offset.local_minus_utc())
    }

    /// The chrono time as written and its offset; none for 24:00:00, which chrono does not have.
    #[cfg(feature = "chrono")]
    pub fn to_chrono(&self) -> Option<(chrono::NaiveTime, chrono::FixedOffset)> {
        Some((self.time().to_chrono()?, chrono::FixedOffset::east_opt(self.offset_seconds())?))
    }

    fn read(value: runtime::TimetzValue) -> Result<Self, SqlError> {
        match value {
            runtime::TimetzValue::Value(payload) => Ok(Self { payload }),
            runtime::TimetzValue::Error(error) => Err(super::check::refusal(error)),
            _ => panic!("the evaluator left a timetz undecided"),
        }
    }

    pub(crate) fn payload(&self) -> runtime::TimetzPayload {
        self.payload
    }

    pub(crate) fn of_payload(payload: runtime::TimetzPayload) -> Self {
        Self { payload }
    }
}

impl FromStr for Timetz {
    type Err = SqlError;
    fn from_str(text: &str) -> Result<Self, SqlError> {
        Self::parse(text)
    }
}

/// A time's text followed by the offset, with seconds only where it has them:
/// `10:11:12.500000+02:00`.
impl fmt::Display for Timetz {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&operations::timetz_iso_text(self.payload))
    }
}

impl fmt::Debug for Timetz {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "Timetz({self})")
    }
}

impl Hash for Timetz {
    fn hash<H: Hasher>(&self, state: &mut H) {
        (self.payload.time, self.payload.zone).hash(state);
    }
}

impl PartialOrd for Timetz {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for Timetz {
    fn cmp(&self, other: &Self) -> Ordering {
        match operations::sql__pg_catalog__timetz_cmp__wy50(
            runtime::TimetzValue::Value(self.payload),
            runtime::TimetzValue::Value(other.payload),
        ) {
            runtime::Int4Value::Value(order) => order.cmp(&0),
            _ => panic!("the evaluator left a timetz comparison undecided"),
        }
    }
}

impl<'a> FromSql<'a> for Time {
    fn from_sql(_: &Type, raw: &'a [u8]) -> Result<Self, BoxError> {
        Ok(Self::from_microseconds(exact(raw, 8)?.get_i64())?)
    }
    fn accepts(ty: &Type) -> bool {
        accepts_base(ty, &Type::TIME)
    }
}

impl ToSql for Time {
    fn to_sql(&self, _: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
        out.put_i64(self.count);
        Ok(IsNull::No)
    }
    fn accepts(ty: &Type) -> bool {
        accepts_base(ty, &Type::TIME)
    }
    to_sql_checked!();
}

impl<'a> FromSql<'a> for Timetz {
    fn from_sql(_: &Type, raw: &'a [u8]) -> Result<Self, BoxError> {
        let mut raw = exact(raw, 12)?;
        let (count, zone) = (raw.get_i64(), raw.get_i32());
        Ok(Self::read(operations::timetz_from_microseconds(count, zone))?)
    }
    fn accepts(ty: &Type) -> bool {
        accepts_base(ty, &Type::TIMETZ)
    }
}

impl ToSql for Timetz {
    fn to_sql(&self, _: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
        out.put_i64(self.payload.time);
        out.put_i32(self.payload.zone);
        Ok(IsNull::No)
    }
    fn accepts(ty: &Type) -> bool {
        accepts_base(ty, &Type::TIMETZ)
    }
    to_sql_checked!();
}

impl serde::Serialize for Time {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

impl<'de> serde::Deserialize<'de> for Time {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = <std::borrow::Cow<'de, str>>::deserialize(deserializer)?;
        Self::parse(&text).map_err(serde::de::Error::custom)
    }
}

impl serde::Serialize for Timetz {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

impl<'de> serde::Deserialize<'de> for Timetz {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = <std::borrow::Cow<'de, str>>::deserialize(deserializer)?;
        Self::parse(&text).map_err(serde::de::Error::custom)
    }
}
