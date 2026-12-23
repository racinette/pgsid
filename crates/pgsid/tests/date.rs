use std::collections::HashSet;

use bytes::BytesMut;
use pgsid::{wrap, Date, SqlError};
use postgres_types::{FromSql, IsNull, ToSql, Type};

fn date(year: i32, month: i32, day: i32) -> Date {
    Date::new(year, month, day).unwrap()
}

fn sent(value: &Date) -> Vec<u8> {
    let mut out = BytesMut::new();
    assert!(matches!(value.to_sql(&Type::DATE, &mut out), Ok(IsNull::No)));
    out.to_vec()
}

fn received(days: i32) -> Date {
    Date::from_sql(&Type::DATE, &days.to_be_bytes()).unwrap()
}

fn days(value: Date) -> i32 {
    i32::from_be_bytes(sent(&value).try_into().unwrap())
}

fn refused(result: Result<Date, SqlError>, code: &str, message: &str) {
    let error = result.unwrap_err();
    assert_eq!((error.code(), error.message()), (code, message));
}

#[test]
fn days_are_made_from_an_astronomical_year_a_month_and_a_day() {
    for (value, text, count) in [
        (date(2026, 12, 20), "2026-12-20", 9850),
        (date(2000, 1, 1), "2000-01-01", 0),
        (date(2024, 2, 29), "2024-02-29", 8825),
        (date(-4713, 11, 24), "-004713-11-24", -2451545),
        (date(5874897, 12, 31), "+5874897-12-31", 2145031948),
        (date(0, 1, 1), "0000-01-01", -730485),
        (date(-43, 3, 15), "-000043-03-15", -746117),
        (date(10000, 1, 1), "+010000-01-01", 2921940),
        (Date::INFINITY, "infinity", i32::MAX),
        (Date::NEG_INFINITY, "-infinity", i32::MIN),
    ] {
        assert_eq!(days(value), count, "{text}");
        assert_eq!(value.to_string(), text);
        assert_eq!(value.key(), text);
        assert_eq!(text.parse::<Date>().unwrap(), value);
        assert_eq!(received(count), value);
    }
    assert_eq!(format!("{:?}", date(2026, 12, 20)), "Date(2026-12-20)");
    refused(Date::new(2026, 2, 30), "22008", "date field value out of range: 2026-02-30");
    refused(Date::new(2026, 13, 1), "22008", "date field value out of range: 2026-13-01");
    refused(Date::new(2026, 1, 0), "22008", "date field value out of range: 2026-01-00");
    refused(Date::new(-43, 2, 30), "22008", "date field value out of range: -43-02-30");
    refused(Date::new(-4713, 11, 23), "22008", "date out of range: -4713-11-23");
    refused(Date::new(5874898, 1, 1), "22008", "date out of range: 5874898-01-01");
}

#[test]
fn other_text_is_refused() {
    for text in ["01/02/2026", "20261220", "0044-03-15 BC", " 2026-12-20", ""] {
        refused(Date::parse(text), "22007", &format!("invalid input syntax for type date: \"{text}\""));
    }
    refused(Date::parse("2026-02-30"), "22008", "date/time field value out of range: \"2026-02-30\"");
    refused(Date::parse("-004713-11-17"), "22008", "date out of range: \"-004713-11-17\"");
}

#[test]
fn an_infinity_has_no_fields() {
    assert_eq!(date(2026, 12, 20).ymd(), Some((2026, 12, 20)));
    assert_eq!(date(0, 1, 1).ymd(), Some((0, 1, 1)));
    assert!(date(0, 1, 1).is_finite());
    for infinity in [Date::INFINITY, Date::NEG_INFINITY] {
        assert_eq!(infinity.ymd(), None);
        assert!(!infinity.is_finite());
    }
}

#[test]
fn order_equality_and_hash_are_the_servers() {
    let ordered = [
        Date::NEG_INFINITY,
        date(-4713, 11, 24),
        date(0, 12, 31),
        date(1, 1, 1),
        date(2026, 12, 20),
        date(5874897, 12, 31),
        Date::INFINITY,
    ];
    for (left, a) in ordered.iter().enumerate() {
        for (right, b) in ordered.iter().enumerate() {
            assert_eq!(a.cmp(b), left.cmp(&right));
            assert_eq!(a.key() == b.key(), a == b);
        }
    }
    assert_eq!(ordered.iter().collect::<HashSet<_>>().len(), ordered.len());
}

// The server holds a few days before those it reads, and refuses them itself as parameters.
#[test]
fn a_day_only_the_server_holds_is_kept() {
    let stored = received(-2451552);
    assert_eq!(stored.ymd(), Some((-4713, 11, 17)));
    assert_eq!(stored.to_string(), "-004713-11-17");
    assert_eq!(sent(&stored), (-2451552i32).to_be_bytes());
    assert!(stored < date(-4713, 11, 24));
    for count in [-2451553i32, 2145031949] {
        assert!(Date::from_sql(&Type::DATE, &count.to_be_bytes()).is_err());
    }
    assert!(Date::from_sql(&Type::DATE, &[0; 8]).is_err());
}

#[test]
fn a_check_takes_the_day_as_it_is_held() {
    use pgsid::evaluator::checkruntime::DateValue;
    assert!(wrap::date(&date(2026, 12, 20)) == DateValue::Value(9850));
    assert!(wrap::date(&Date::INFINITY) == DateValue::Value(i32::MAX));
    assert_eq!(pgsid::unwrap::date(9850), date(2026, 12, 20));
}

#[test]
fn json_is_the_text() {
    let json = serde_json::to_string(&date(2026, 12, 20)).unwrap();
    assert_eq!(json, "\"2026-12-20\"");
    assert_eq!(serde_json::from_str::<Date>(&json).unwrap(), date(2026, 12, 20));
    assert!(serde_json::from_str::<Date>("\"20261220\"").is_err());
}

#[cfg(feature = "chrono")]
#[test]
fn chrono_dates_convert_where_both_types_reach() {
    use chrono::NaiveDate;
    let day = NaiveDate::from_ymd_opt(2026, 12, 20).unwrap();
    assert_eq!(Date::from_chrono(day).unwrap(), date(2026, 12, 20));
    assert_eq!(Date::try_from(day).unwrap(), date(2026, 12, 20));
    assert_eq!(date(2026, 12, 20).to_chrono(), Some(day));
    let ancient = NaiveDate::from_ymd_opt(-43, 3, 15).unwrap();
    assert_eq!(date(-43, 3, 15).to_chrono(), Some(ancient));
    assert_eq!(Date::from_chrono(ancient).unwrap(), date(-43, 3, 15));
    for value in [date(5874897, 12, 31), Date::INFINITY, Date::NEG_INFINITY] {
        assert_eq!(value.to_chrono(), None);
    }
    refused(Date::from_chrono(NaiveDate::MIN), "22008", "date out of range");
}
