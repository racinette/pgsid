use std::collections::HashSet;

use bytes::BytesMut;
use pgsid::{unwrap, wrap, DateStyle, DateStyleFormat, DateStyleOrder, Numeric, Settings, SqlError, TimeZone, Timestamp, TimestampFields, Timestamptz};
use postgres_types::{FromSql, IsNull, ToSql, Type};

const UNIX_EPOCH: i64 = 946_684_800_000_000;
const LOWEST: i64 = -211_813_488_000_000_000;
const HIGHEST: i64 = 9_223_371_331_199_999_999;

fn midnight(year: i32, month: i32, day: i32) -> Timestamp {
    Timestamp::new(year, month, day, 0, 0, 0, 0).unwrap()
}

fn sent(value: &dyn ToSql, kind: &Type) -> i64 {
    let mut out = BytesMut::new();
    assert!(matches!(value.to_sql_checked(kind, &mut out), Ok(IsNull::No)));
    i64::from_be_bytes(out.to_vec().try_into().unwrap())
}

fn received(count: i64) -> (Timestamp, Timestamptz) {
    let bytes = count.to_be_bytes();
    (Timestamp::from_sql(&Type::TIMESTAMP, &bytes).unwrap(), Timestamptz::from_sql(&Type::TIMESTAMPTZ, &bytes).unwrap())
}

fn refused<T: std::fmt::Debug>(result: Result<T, SqlError>, code: &str, message: &str) {
    let error = result.unwrap_err();
    assert_eq!((error.code(), error.message()), (code, message));
}

#[test]
fn a_timestamp_is_made_from_its_fields() {
    for (value, text, count) in [
        (Timestamp::new(2026, 12, 20, 10, 11, 12, 500_000).unwrap(), "2026-12-20T10:11:12.500000", 851_076_672_500_000),
        (midnight(2000, 1, 1), "2000-01-01T00:00:00.000000", 0),
        (midnight(1970, 1, 1), "1970-01-01T00:00:00.000000", -UNIX_EPOCH),
        (Timestamp::new(2026, 12, 20, 23, 59, 60, 0).unwrap(), "2026-12-21T00:00:00.000000", 851_126_400_000_000),
        (Timestamp::new(2026, 12, 20, 24, 0, 0, 0).unwrap(), "2026-12-21T00:00:00.000000", 851_126_400_000_000),
        (midnight(0, 1, 1), "0000-01-01T00:00:00.000000", -63_113_904_000_000_000),
        (midnight(-4713, 11, 24), "-004713-11-24T00:00:00.000000", LOWEST),
        (Timestamp::new(294276, 12, 31, 23, 59, 59, 999_999).unwrap(), "+294276-12-31T23:59:59.999999", HIGHEST),
        (Timestamp::INFINITY, "infinity", i64::MAX),
        (Timestamp::NEG_INFINITY, "-infinity", i64::MIN),
    ] {
        assert_eq!(sent(&value, &Type::TIMESTAMP), count, "{text}");
        assert_eq!((value.to_string().as_str(), value.key().as_str()), (text, text));
        assert_eq!(text.parse::<Timestamp>().unwrap(), value);
        assert_eq!(received(count).0, value);
        match value.fields() {
            None => assert!(!value.is_finite()),
            Some(TimestampFields { year, month, day, hour, minute, second, microsecond }) => {
                assert!(value.is_finite());
                assert_eq!(Timestamp::new(year, month, day, hour, minute, second, microsecond).unwrap(), value);
            }
        }
    }
    let fields = Timestamp::new(-43, 3, 15, 1, 2, 3, 4).unwrap().fields().unwrap();
    assert_eq!((fields.year, fields.month, fields.day), (-43, 3, 15));
    assert_eq!((fields.hour, fields.minute, fields.second, fields.microsecond), (1, 2, 3, 4));
    assert_eq!(format!("{:?}", midnight(2026, 12, 20)), "Timestamp(2026-12-20T00:00:00.000000)");
}

#[test]
fn fields_that_are_no_timestamp_are_refused() {
    for ((year, month, day, hour, minute, second, microsecond), message) in [
        ((2026, 2, 30, 0, 0, 0, 0), "date field value out of range: 2026-02-30"),
        ((2026, 12, 20, 25, 0, 0, 0), "time field value out of range: 25:00:00"),
        ((2026, 12, 20, 10, 60, 0, 0), "time field value out of range: 10:60:00"),
        ((2026, 12, 20, 23, 59, 60, 1), "time field value out of range: 23:59:60.000001"),
        ((2026, 12, 20, 24, 0, 0, 1), "time field value out of range: 24:00:00.000001"),
        ((294277, 1, 1, 0, 0, 0, 0), "timestamp out of range: 294277-01-01 0:00:00"),
        ((-4713, 11, 23, 23, 59, 59, 999_999), "timestamp out of range: -4713-11-23 23:59:59.999999"),
    ] {
        refused(Timestamp::new(year, month, day, hour, minute, second, microsecond), "22008", message);
    }
}

#[test]
fn text_with_and_without_an_offset_is_of_one_type_each() {
    assert_eq!(Timestamp::parse("2026-12-20T10:11:12").unwrap(), Timestamp::new(2026, 12, 20, 10, 11, 12, 0).unwrap());
    for text in ["2026-12-20T10:11:12Z", "2026-12-20T10:11:12+05:30", "2026-12-20 10:11:12", ""] {
        refused(Timestamp::parse(text), "22007", &format!("invalid input syntax for type timestamp: \"{text}\""));
    }
    for (text, same) in [
        ("2026-12-20T10:11:12.123456+05:30", "2026-12-20T04:41:12.123456Z"),
        ("2026-12-20T10:11:12+05:30:15", "2026-12-20T04:40:57.000000Z"),
        ("2026-12-20T10:11:12.1234567Z", "2026-12-20T10:11:12.123457Z"),
        ("2026-12-20T23:59:60Z", "2026-12-21T00:00:00.000000Z"),
        ("2026-12-20T24:00:00Z", "2026-12-21T00:00:00.000000Z"),
    ] {
        assert_eq!(Timestamptz::parse(text).unwrap().to_string(), same);
    }
    for text in ["2026-12-20T10:11:12", "2026-12-20 10:11:12Z", "2026-12-20T10:11:12+05", "2026-12-20t10:11:12z"] {
        let message = format!("invalid input syntax for type timestamp with time zone: \"{text}\"");
        refused(Timestamptz::parse(text), "22007", &message);
    }
    let text = "2026-12-20T10:11:12+16:00";
    refused(Timestamptz::parse(text), "22009", &format!("time zone displacement out of range: \"{text}\""));
}

#[test]
fn an_instant_is_counted_from_the_unix_epoch() {
    for (count, text) in [
        ("0", "1970-01-01T00:00:00.000000Z"),
        ("-1", "1969-12-31T23:59:59.999999Z"),
        ("1797761472500000", "2026-12-20T10:11:12.500000Z"),
        ("5.00", "1970-01-01T00:00:00.000005Z"),
        ("-210866803200000000", "-004713-11-24T00:00:00.000000Z"),
        ("9223372036854775807", "+294247-01-10T04:00:54.775807Z"),
        ("9223372036854775808", "+294247-01-10T04:00:54.775808Z"),
        ("9224318015999999999", "+294276-12-31T23:59:59.999999Z"),
        ("Infinity", "infinity"),
        ("-Infinity", "-infinity"),
    ] {
        let count = Numeric::parse(count).unwrap();
        let value = Timestamptz::from_epoch_microseconds(count.clone()).unwrap();
        assert_eq!((value.to_string().as_str(), value.key().as_str()), (text, text));
        assert_eq!(value.epoch_microseconds(), count);
        assert_eq!(Timestamptz::parse(text).unwrap(), value);
    }
    let highest = Timestamptz::parse("+294276-12-31T23:59:59.999999Z").unwrap().epoch_microseconds();
    assert_eq!(highest.to_i64().unwrap_err().code(), "22003");
    let last = Timestamptz::parse("+294247-01-10T04:00:54.775807Z").unwrap();
    assert_eq!(last.epoch_microseconds().to_i64().unwrap(), i64::MAX);
    assert_eq!(Timestamptz::from_epoch_microseconds(i64::MAX).unwrap(), last);
    for (count, code, message) in [
        ("9224318016000000000", "22008", "timestamp out of range"),
        ("-210866803200000001", "22008", "timestamp out of range"),
        ("9224318721654775807", "22008", "timestamp out of range"),
        ("18446744073709551616", "22008", "timestamp out of range"),
        ("NaN", "22008", "timestamp cannot be NaN"),
        ("1.5", "22023", "timestamp cannot have a fraction of a microsecond"),
    ] {
        refused(Timestamptz::from_epoch_microseconds(Numeric::parse(count).unwrap()), code, message);
    }
}

#[test]
fn order_equality_and_hash_are_the_servers() {
    let counts = [i64::MIN, LOWEST, -UNIX_EPOCH, -1, 0, 1, HIGHEST, i64::MAX];
    for (left, a) in counts.iter().enumerate() {
        for (right, b) in counts.iter().enumerate() {
            let ((a, c), (b, d)) = (received(*a), received(*b));
            assert_eq!((a.cmp(&b), c.cmp(&d)), (left.cmp(&right), left.cmp(&right)));
            assert_eq!((a.key() == b.key(), c.key() == d.key()), (a == b, c == d));
        }
    }
    assert_eq!(counts.map(|count| received(count).0).iter().collect::<HashSet<_>>().len(), counts.len());
    assert_eq!(counts.map(|count| received(count).1).iter().collect::<HashSet<_>>().len(), counts.len());
}

// The server holds the moment after the last it reads, and a few days before the first timestamp,
// and refuses them itself as parameters.
#[test]
fn a_moment_only_the_server_holds_is_kept() {
    let (local, instant) = received(HIGHEST + 1);
    assert_eq!(local.to_string(), "+294277-01-01T00:00:00.000000");
    assert_eq!(instant.to_string(), "+294277-01-01T00:00:00.000000Z");
    assert_eq!((sent(&local, &Type::TIMESTAMP), sent(&instant, &Type::TIMESTAMPTZ)), (HIGHEST + 1, HIGHEST + 1));
    let early = Timestamp::from_sql(&Type::TIMESTAMP, &(LOWEST - 1).to_be_bytes()).unwrap();
    assert_eq!(early.to_string(), "-004713-11-23T23:59:59.999999");
    for count in [LOWEST - 1, HIGHEST + 2] {
        assert!(Timestamptz::from_sql(&Type::TIMESTAMPTZ, &count.to_be_bytes()).is_err());
    }
    assert!(Timestamp::from_sql(&Type::TIMESTAMP, &(HIGHEST + 2).to_be_bytes()).is_err());
    assert!(Timestamp::from_sql(&Type::TIMESTAMP, &[0; 4]).is_err());
}

#[test]
fn a_check_takes_the_count_as_it_is_held() {
    use pgsid::evaluator::checkruntime::{TimestampValue, TimestamptzValue};
    let (local, instant) = received(851_076_672_500_000);
    assert!(wrap::timestamp(&local) == TimestampValue::Value(851_076_672_500_000));
    assert!(wrap::timestamptz(&instant) == TimestamptzValue::Value(851_076_672_500_000));
    assert!(wrap::timestamp(&Timestamp::INFINITY) == TimestampValue::Value(i64::MAX));
    assert_eq!(unwrap::timestamp(851_076_672_500_000), local);
    assert_eq!(unwrap::timestamptz(851_076_672_500_000), instant);
}

#[test]
fn json_is_the_text() {
    let (local, instant) = received(851_076_672_500_000);
    let json = serde_json::to_string(&(local, instant)).unwrap();
    assert_eq!(json, "[\"2026-12-20T10:11:12.500000\",\"2026-12-20T10:11:12.500000Z\"]");
    assert_eq!(serde_json::from_str::<(Timestamp, Timestamptz)>(&json).unwrap(), (local, instant));
    assert!(serde_json::from_str::<Timestamptz>("\"2026-12-20T10:11:12\"").is_err());
}

fn settings(zone: &'static str, order: DateStyleOrder) -> Settings {
    Settings {
        time_zone: Some(TimeZone::new(zone).unwrap()),
        date_style: Some(DateStyle::new(DateStyleFormat::Iso, order)),
        ..Settings::default()
    }
}

#[test]
fn any_text_is_read_by_the_settings_given() {
    let (utc, york) = (settings("UTC", DateStyleOrder::Mdy), settings("America/New_York", DateStyleOrder::Dmy));
    let text = "01/02/2026 10:00";
    for _ in 0..2 {
        assert_eq!(Timestamptz::read(&utc, text).unwrap().to_string(), "2026-01-02T10:00:00.000000Z");
        assert_eq!(Timestamptz::read(&york, text).unwrap().to_string(), "2026-02-01T15:00:00.000000Z");
    }
    let offset = Timestamptz::read(&Settings::default(), "2026-01-02 10:00+02").unwrap();
    assert_eq!(offset.to_string(), "2026-01-02T08:00:00.000000Z");
    let text = "2026-02-30 10:00";
    refused(Timestamptz::read(&utc, text), "22008", &format!("date/time field value out of range: \"{text}\""));
}

#[test]
fn a_text_that_turns_on_an_absent_setting_panics_naming_it() {
    let utc = settings("UTC", DateStyleOrder::Mdy);
    for (settings, text, named) in [
        (Settings::default(), "2026-01-02 10:00", "timeZone"),
        (Settings::default(), "2026-01-02 10:00 EST", "timeZoneAbbreviations"),
        (Settings::default(), "\u{e9}", "serverEncoding"),
        (utc, "now", "clock"),
    ] {
        let panic = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| Timestamptz::read(&settings, text)));
        let message = *panic.unwrap_err().downcast::<String>().unwrap();
        assert!(message.contains("timestamptz") && message.contains(named), "{text}: {message}");
    }
}

#[cfg(feature = "chrono")]
#[test]
fn chrono_types_convert_where_both_reach() {
    use chrono::{DateTime, NaiveDate, Utc};
    let reading = NaiveDate::from_ymd_opt(2026, 12, 20).unwrap().and_hms_nano_opt(10, 11, 12, 500_000_999).unwrap();
    let local = Timestamp::new(2026, 12, 20, 10, 11, 12, 500_000).unwrap();
    assert_eq!(Timestamp::from_chrono(reading).unwrap(), local);
    assert_eq!(Timestamp::try_from(reading).unwrap(), local);
    assert_eq!(Timestamp::from_chrono(local.to_chrono().unwrap()).unwrap(), local);
    let instant = Timestamptz::parse("2026-12-20T10:11:12.5Z").unwrap();
    assert_eq!(Timestamptz::from_chrono(reading.and_utc()).unwrap(), instant);
    assert_eq!(Timestamptz::try_from(reading.and_utc()).unwrap(), instant);
    assert_eq!(Timestamptz::from_chrono(instant.to_chrono().unwrap()).unwrap(), instant);
    // The microsecond that contains the instant.
    let before = DateTime::<Utc>::from_timestamp(-1, 999_999_999).unwrap();
    assert_eq!(Timestamptz::from_chrono(before).unwrap().epoch_microseconds(), Numeric::from(-1));
    for count in [HIGHEST, i64::MAX, i64::MIN] {
        let (local, instant) = received(count);
        assert_eq!((local.to_chrono(), instant.to_chrono()), (None, None));
        assert_eq!(sent(&instant, &Type::TIMESTAMPTZ), count);
    }
    let ancient = NaiveDate::from_ymd_opt(-43, 3, 15).unwrap().and_hms_opt(1, 2, 3).unwrap();
    assert_eq!(Timestamp::new(-43, 3, 15, 1, 2, 3, 0).unwrap().to_chrono(), Some(ancient));
    refused(Timestamptz::from_chrono(DateTime::<Utc>::MIN_UTC), "22008", "timestamp out of range");
}
