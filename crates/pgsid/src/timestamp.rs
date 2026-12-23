//! PostgreSQL's timestamps, without time zone and with it.

use std::error::Error;
use std::fmt;
use std::str::FromStr;

use bytes::{Buf, BufMut, BytesMut};
use postgres_types::{to_sql_checked, FromSql, IsNull, ToSql, Type};

use super::evaluator::{checkruntime as runtime, pg_catalog as operations};
use super::temporal::{accepts_base, exact};
use super::{setting_arguments, unanswered, wrap, Numeric, Settings, SqlError};

type BoxError = Box<dyn Error + Sync + Send>;

// Both count from 2000-01-01; chrono from 1970-01-01.
#[cfg(feature = "chrono")]
const EPOCH_MICROSECONDS: i64 = 946_684_800_000_000;

// The stored count of an instant chrono has, whose years are few enough for its count of
// microseconds to be one of 64 bits.
#[cfg(feature = "chrono")]
fn since_epoch(instant: chrono::DateTime<chrono::Utc>) -> i64 {
    instant.timestamp_micros() - EPOCH_MICROSECONDS
}

/// A PostgreSQL timestamp without time zone: a day and a clock from 4714-11-24 00:00:00 BC to
/// 294276-12-31 23:59:59.999999, or one of the two infinities. It is no instant, and has no count
/// from the Unix epoch. It is made from its fields or from ISO 8601 text, and refuses what the
/// server refuses.
///
/// Years are numbered astronomically everywhere: 1 BC is year 0, and 44 BC is year -43. The order
/// is PostgreSQL's, with the infinities at its ends.
///
/// Its stored form is private, and it is no `Timestamptz`:
///
/// ```compile_fail
/// let count = pgsid::Timestamp::INFINITY.count;
/// ```
/// ```compile_fail
/// let instant: pgsid::Timestamptz = pgsid::Timestamp::INFINITY;
/// ```
#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Timestamp {
    // Microseconds since 2000-01-01 00:00:00, whose extremes are the infinities.
    count: i64,
}

/// The fields of a finite timestamp, whose year is astronomical.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct TimestampFields {
    pub year: i32,
    pub month: i32,
    pub day: i32,
    pub hour: i32,
    pub minute: i32,
    pub second: i32,
    pub microsecond: i32,
}

impl Timestamp {
    pub const INFINITY: Self = Self { count: i64::MAX };
    pub const NEG_INFINITY: Self = Self { count: i64::MIN };

    /// The timestamp of a year, a month, a day, an hour, a minute, a second and a microsecond, as
    /// the server's `make_timestamp` has it, but with an astronomical year. Second 60 with no
    /// microseconds is the next minute, and hour 24 is the end of the day. Fields that are no
    /// timestamp are refused with the server's error.
    pub fn new(
        year: i32,
        month: i32,
        day: i32,
        hour: i32,
        minute: i32,
        second: i32,
        microsecond: i32,
    ) -> Result<Self, SqlError> {
        Self::made(operations::timestamp_from_fields(year, month, day, hour, minute, second, microsecond))
    }

    /// Reads ISO 8601 text of the form `Display` writes, `2026-12-20T10:11:12.500000`, with a
    /// fraction of any length, which the server's rounding brings to six digits, or none. No other
    /// form the server takes is read, since those depend on the session, an offset least of all,
    /// which it ignores.
    pub fn parse(text: &str) -> Result<Self, SqlError> {
        Self::made(operations::timestamp_from_iso_text(text))
    }

    pub fn is_finite(&self) -> bool {
        *self != Self::INFINITY && *self != Self::NEG_INFINITY
    }

    /// The astronomical year, the month, the day and the clock; none for an infinity.
    pub fn fields(&self) -> Option<TimestampFields> {
        self.is_finite().then(|| {
            let fields = operations::timestamp_fields(self.count);
            TimestampFields {
                year: fields.year,
                month: fields.month,
                day: fields.day,
                hour: fields.hour,
                minute: fields.minute,
                second: fields.second,
                microsecond: fields.microsecond,
            }
        })
    }

    /// A text two timestamps share exactly when they are equal, which is the timestamp's own.
    pub fn key(&self) -> String {
        self.to_string()
    }

    /// The day and clock of a chrono date and time, at the microsecond that contains it. One before
    /// 4714-11-24 BC is refused with the server's error.
    #[cfg(feature = "chrono")]
    pub fn from_chrono(reading: chrono::NaiveDateTime) -> Result<Self, SqlError> {
        Self::made(runtime::make_timestamp_value(since_epoch(reading.and_utc())))
    }

    /// The chrono date and time; none for an infinity and for a year chrono does not reach, past
    /// about 262000 either way.
    #[cfg(feature = "chrono")]
    pub fn to_chrono(&self) -> Option<chrono::NaiveDateTime> {
        Timestamptz { count: self.count }.to_chrono().map(|instant| instant.naive_utc())
    }

    fn made(value: runtime::TimestampValue) -> Result<Self, SqlError> {
        match value {
            runtime::TimestampValue::Value(count) => Ok(Self { count }),
            runtime::TimestampValue::Error(error) => Err(super::check::refusal(error)),
            _ => panic!("the evaluator left a timestamp undecided"),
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
impl TryFrom<chrono::NaiveDateTime> for Timestamp {
    type Error = SqlError;
    fn try_from(reading: chrono::NaiveDateTime) -> Result<Self, SqlError> {
        Self::from_chrono(reading)
    }
}

/// ISO 8601 text with six fraction digits, `2026-12-20T10:11:12.500000`, with a sign and at least
/// six digits for a year outside 0 to 9999, or `infinity` or `-infinity`.
impl fmt::Display for Timestamp {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&operations::timestamp_canonical_text(self.count))
    }
}

impl fmt::Debug for Timestamp {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "Timestamp({self})")
    }
}

impl FromStr for Timestamp {
    type Err = SqlError;
    fn from_str(text: &str) -> Result<Self, SqlError> {
        Self::parse(text)
    }
}

impl<'a> FromSql<'a> for Timestamp {
    fn from_sql(_: &Type, raw: &'a [u8]) -> Result<Self, BoxError> {
        // The server holds the moment after the last it reads, and a few days before the first.
        Ok(Self::made(runtime::make_stored_timestamp_value(exact(raw, 8)?.get_i64()))?)
    }
    fn accepts(ty: &Type) -> bool {
        accepts_base(ty, &Type::TIMESTAMP)
    }
}

impl ToSql for Timestamp {
    fn to_sql(&self, _: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
        out.put_i64(self.count);
        Ok(IsNull::No)
    }
    fn accepts(ty: &Type) -> bool {
        accepts_base(ty, &Type::TIMESTAMP)
    }
    to_sql_checked!();
}

impl serde::Serialize for Timestamp {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

impl<'de> serde::Deserialize<'de> for Timestamp {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = <std::borrow::Cow<'de, str>>::deserialize(deserializer)?;
        Self::parse(&text).map_err(serde::de::Error::custom)
    }
}

/// A PostgreSQL timestamp with time zone: an instant from 4714-11-24 00:00:00 BC to 294276-12-31
/// 23:59:59.999999, both at UTC, or one of the two infinities. It holds no time zone, and so has no
/// fields. It is made from a count of microseconds since the Unix epoch or from text, and refuses
/// what the server refuses. The order is PostgreSQL's, with the infinities at its ends.
///
/// Its stored form is private, and it is no `Timestamp`:
///
/// ```compile_fail
/// let count = pgsid::Timestamptz::INFINITY.count;
/// ```
/// ```compile_fail
/// let reading: pgsid::Timestamp = pgsid::Timestamptz::INFINITY;
/// ```
#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Timestamptz {
    // Microseconds since 2000-01-01 00:00:00 UTC, whose extremes are the infinities.
    count: i64,
}

impl Timestamptz {
    pub const INFINITY: Self = Self { count: i64::MAX };
    pub const NEG_INFINITY: Self = Self { count: i64::MIN };

    /// The instant of a count of whole microseconds since 1970-01-01 00:00:00 UTC; a numeric
    /// infinity gives that infinity. NaN, a fraction and a count out of range are refused.
    ///
    /// It takes a `Numeric` because the count of an instant after `294247-01-10T04:00:54.775807Z` does not
    /// fit 64 bits, although the count from 2000-01-01 the server stores does. The server's
    /// `extract(epoch from ...)` is a numeric too, with infinities. That one is in seconds, which the
    /// server rounds near the top of the range; whole microseconds are exact everywhere.
    pub fn from_epoch_microseconds(count: impl Into<Numeric>) -> Result<Self, SqlError> {
        Self::made(operations::timestamptz_from_unix_microseconds(count.into().payload().clone()))
    }

    /// The whole microseconds since 1970-01-01 00:00:00 UTC, whose scale is 0; an infinity gives the
    /// numeric infinity.
    ///
    /// It is a `Numeric` because the count of an instant after `294247-01-10T04:00:54.775807Z` does not
    /// fit 64 bits, although the count from 2000-01-01 the server stores does. The server's
    /// `extract(epoch from ...)` is a numeric too, with infinities. That one is in seconds, which the
    /// server rounds near the top of the range; whole microseconds are exact everywhere.
    pub fn epoch_microseconds(&self) -> Numeric {
        Numeric::of_payload(operations::timestamptz_unix_microseconds(self.count))
    }

    /// Reads ISO 8601 text of the form `Display` writes, `2026-12-20T10:11:12.500000Z`, with `Z` or
    /// an offset of `±HH:MM` or `±HH:MM:SS` and a fraction of any length, which the server's
    /// rounding brings to six digits, or none. No other form the server takes is read, since those
    /// depend on the session, least of all one with no offset.
    pub fn parse(text: &str) -> Result<Self, SqlError> {
        Self::made(operations::timestamptz_from_iso_text(text))
    }

    /// The instant the server reads any text as, or its error. A text with no offset is read in the
    /// settings' time zone, a date whose order is ambiguous in that of their date style, and a
    /// zone's abbreviation by their abbreviations.
    ///
    /// # Panics
    ///
    /// Where the text turns on a setting that is absent, or on the server's clock.
    #[track_caller]
    pub fn read(settings: &Settings, text: &str) -> Result<Self, SqlError> {
        match wrap::conversion(text, settings.server_encoding) {
            runtime::TextConversion::Refused(error) => return Err(super::check::refusal(error)),
            runtime::TextConversion::Unknown => {
                unanswered("timestamptz", "The server's encoding is not known.", &["serverEncoding"], None)
            }
            runtime::TextConversion::Converted => {}
        }
        let zone = setting_arguments::time_zone(settings);
        let order = setting_arguments::date_order(settings);
        let abbreviations = setting_arguments::zone_abbreviations(settings);
        let value = operations::timestamptz_from_text_context(
            runtime::make_text_value(text),
            zone,
            order,
            abbreviations,
            setting_arguments::identifier_limit(settings),
            setting_arguments::server_utf8(settings),
            false,
        );
        if !matches!(value, runtime::TimestamptzValue::Unknown | runtime::TimestamptzValue::Unimplemented) {
            return Self::made(value);
        }
        let waits = operations::timestamptz_text_waits(text, zone, order, abbreviations);
        let settings: Vec<&str> = waits
            .iter()
            .filter_map(|wait| match wait {
                runtime::TextValue::Value(name) => Some(name.as_str()),
                _ => None,
            })
            .collect();
        let reason = if settings.is_empty() {
            "The text's instant depends on the server's clock, or on rules not known here."
        } else {
            "The text's instant depends on a setting that is not known, or whose rules are not."
        };
        unanswered("timestamptz", reason, &settings, None)
    }

    pub fn is_finite(&self) -> bool {
        *self != Self::INFINITY && *self != Self::NEG_INFINITY
    }

    /// A text two values share exactly when they are equal, which is the value's own.
    pub fn key(&self) -> String {
        self.to_string()
    }

    /// The instant of a chrono one, at the microsecond that contains it. One before 4714-11-24 BC is
    /// refused with the server's error.
    #[cfg(feature = "chrono")]
    pub fn from_chrono(instant: chrono::DateTime<chrono::Utc>) -> Result<Self, SqlError> {
        Self::made(runtime::make_timestamptz_value(since_epoch(instant)))
    }

    /// The chrono instant; none for an infinity and for a year chrono does not reach, past about
    /// 262000 either way.
    #[cfg(feature = "chrono")]
    pub fn to_chrono(&self) -> Option<chrono::DateTime<chrono::Utc>> {
        if !self.is_finite() {
            return None;
        }
        self.count.checked_add(EPOCH_MICROSECONDS).and_then(chrono::DateTime::from_timestamp_micros)
    }

    fn made(value: runtime::TimestamptzValue) -> Result<Self, SqlError> {
        match value {
            runtime::TimestamptzValue::Value(count) => Ok(Self { count }),
            runtime::TimestamptzValue::Error(error) => Err(super::check::refusal(error)),
            _ => panic!("the evaluator left a timestamptz undecided"),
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
impl TryFrom<chrono::DateTime<chrono::Utc>> for Timestamptz {
    type Error = SqlError;
    fn try_from(instant: chrono::DateTime<chrono::Utc>) -> Result<Self, SqlError> {
        Self::from_chrono(instant)
    }
}

/// ISO 8601 text at UTC with six fraction digits, `2026-12-20T10:11:12.500000Z`, with a sign and at
/// least six digits for a year outside 0 to 9999, or `infinity` or `-infinity`.
impl fmt::Display for Timestamptz {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&operations::timestamptz_canonical_text(self.count))
    }
}

impl fmt::Debug for Timestamptz {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "Timestamptz({self})")
    }
}

impl FromStr for Timestamptz {
    type Err = SqlError;
    fn from_str(text: &str) -> Result<Self, SqlError> {
        Self::parse(text)
    }
}

impl<'a> FromSql<'a> for Timestamptz {
    fn from_sql(_: &Type, raw: &'a [u8]) -> Result<Self, BoxError> {
        // The server holds the moment after the last it reads.
        Ok(Self::made(runtime::make_stored_timestamptz_value(exact(raw, 8)?.get_i64()))?)
    }
    fn accepts(ty: &Type) -> bool {
        accepts_base(ty, &Type::TIMESTAMPTZ)
    }
}

impl ToSql for Timestamptz {
    fn to_sql(&self, _: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
        out.put_i64(self.count);
        Ok(IsNull::No)
    }
    fn accepts(ty: &Type) -> bool {
        accepts_base(ty, &Type::TIMESTAMPTZ)
    }
    to_sql_checked!();
}

impl serde::Serialize for Timestamptz {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

impl<'de> serde::Deserialize<'de> for Timestamptz {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = <std::borrow::Cow<'de, str>>::deserialize(deserializer)?;
        Self::parse(&text).map_err(serde::de::Error::custom)
    }
}
