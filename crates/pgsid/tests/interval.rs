use std::cmp::Ordering;
use std::collections::HashSet;

use bytes::BytesMut;
use pgsid::{unwrap, wrap, Interval, IntervalFields, IntervalParts, SqlError};
use postgres_types::{FromSql, ToSql, Type};

const DAY: i64 = 86400000000;

fn iv(parts: IntervalParts) -> Interval {
    Interval::new(parts).unwrap()
}

fn months(months: i32) -> IntervalParts {
    IntervalParts { months, ..IntervalParts::default() }
}

fn days(days: i32) -> IntervalParts {
    IntervalParts { days, ..IntervalParts::default() }
}

fn hours(hours: i32) -> IntervalParts {
    IntervalParts { hours, ..IntervalParts::default() }
}

fn counts(value: Interval) -> (i32, i32, i64) {
    (value.months().unwrap(), value.days().unwrap(), value.microseconds().unwrap())
}

fn refused<T: std::fmt::Debug>(result: Result<T, SqlError>, code: &str, message: &str) {
    let error = result.unwrap_err();
    assert_eq!((error.code(), error.message()), (code, message));
}

fn sent(value: &dyn ToSql) -> Vec<u8> {
    let mut out = BytesMut::new();
    value.to_sql_checked(&Type::INTERVAL, &mut out).unwrap();
    out.to_vec()
}

fn values() -> Vec<Interval> {
    vec![
        Interval::of(0, 0, 0),
        Interval::of(1, 0, 0),
        Interval::of(0, 30, 0),
        Interval::of(1, -30, 0),
        Interval::of(0, 31, 0),
        Interval::of(0, 29, DAY + 1),
        Interval::of(0, 1, 0),
        Interval::of(0, 0, DAY),
        Interval::of(0, 0, -1),
        Interval::of(1, 2, 3),
        Interval::of(14, 25, 18367500000),
        Interval::of(-14, 40, -91806500000),
        Interval::of(i32::MAX, i32::MAX, i64::MAX - 1),
        Interval::of(i32::MIN, i32::MIN, i64::MIN + 1),
        Interval::INFINITY,
        Interval::NEG_INFINITY,
    ]
}

#[test]
fn parts_fold_into_the_three_counts() {
    assert_eq!(counts(iv(IntervalParts::default())), (0, 0, 0));
    let all = IntervalParts {
        years: 1,
        months: 2,
        weeks: 3,
        days: 4,
        hours: 5,
        minutes: 6,
        seconds: 7,
        microseconds: 500000,
    };
    assert_eq!(counts(iv(all)), (14, 25, 18367500000));
    assert_eq!(iv(all).to_string(), "P1Y2M25DT5H6M7.5S");
    assert_eq!(counts(iv(months(i32::MAX))), (i32::MAX, 0, 0));
    let zero = IntervalParts::default();
    for parts in [
        IntervalParts { years: 178956971, ..zero },
        IntervalParts { weeks: 306783378, days: 2, ..zero },
        IntervalParts { months: i32::MAX, days: i32::MAX, microseconds: i64::MAX, ..zero },
        IntervalParts { seconds: 1, microseconds: i64::MAX, ..zero },
    ] {
        refused(Interval::new(parts), "22008", "interval out of range");
    }
}

#[test]
fn the_reserved_counts_are_the_infinities() {
    assert!(Interval::of(i32::MAX, i32::MAX, i64::MAX).is_identical(&Interval::INFINITY));
    assert!(Interval::of(i32::MAX, i32::MAX, i64::MAX - 1).is_finite());
    for (value, text) in [(Interval::INFINITY, "infinity"), (Interval::NEG_INFINITY, "-infinity")] {
        assert!(!value.is_finite());
        assert_eq!((value.months(), value.days(), value.microseconds()), (None, None, None));
        assert_eq!(value.fields(), None);
        assert_eq!((value.to_string().as_str(), value.key().as_str()), (text, text));
        assert!(text.parse::<Interval>().unwrap().is_identical(&value));
    }
}

#[test]
fn iso_text_is_read_and_no_other() {
    for (text, read) in [
        ("P1Y2M3DT4H5M6.789S", (14, 3, 14706789000)),
        ("P1Y2M3W4D", (14, 25, 0)),
        ("P1.5M", (1, 15, 0)),
        ("PT0.0000015S", (0, 0, 1)),
        ("PT0S", (0, 0, 0)),
    ] {
        assert_eq!(counts(Interval::parse(text).unwrap()), read, "{text}");
    }
    for text in ["1 year", "P", "-P1Y", "p1y", ""] {
        refused(Interval::parse(text), "22007", &format!("invalid input syntax for type interval: \"{text}\""));
    }
    let text = "P2147483648M";
    refused(Interval::parse(text), "22015", &format!("interval field value out of range: \"{text}\""));
    refused(Interval::parse("P178956971Y"), "22008", "interval out of range");
    for value in values() {
        assert!(Interval::parse(&value.to_string()).unwrap().is_identical(&value), "{value}");
    }
}

#[test]
fn numbers_of_any_size_are_read_or_refused() {
    let read = Interval::parse("PT0x1.23456789abcdefS").unwrap();
    assert!(read.is_identical(&Interval::of(0, 0, 1_137_778)));
    assert!(Interval::parse("PT1e-400S").is_err());
}

#[test]
#[should_panic(expected = "pgsid: interval is unanswered: The server's C library")]
fn a_number_below_the_normal_doubles_is_unanswered() {
    let _ = Interval::parse("PT1e-310S");
}

#[test]
fn fields_have_the_sign_of_their_count() {
    assert_eq!(
        Interval::of(-14, 40, -91806500000).fields(),
        Some(IntervalFields {
            years: -1,
            months: -2,
            days: 40,
            hours: -25,
            minutes: -30,
            seconds: -6,
            microseconds: -500000
        })
    );
    assert_eq!(Interval::of(0, 0, i64::MAX).fields().unwrap().hours, 2562047788);
}

#[test]
fn equality_reckons_and_identity_does_not() {
    for (left, right, key) in [
        (iv(months(1)), iv(days(30)), "30/0"),
        (iv(days(1)), iv(hours(24)), "1/0"),
        (Interval::of(1, -30, 0), Interval::of(0, 0, 0), "0/0"),
    ] {
        assert_eq!(left, right);
        assert!(!left.is_identical(&right));
        assert_ne!(left.to_string(), right.to_string());
        assert_eq!((left.key().as_str(), right.key().as_str()), (key, key));
        assert_eq!(HashSet::from([left, right]).len(), 1);
    }
    assert_eq!(Interval::of(0, 0, -1).key(), "-1/86399999999");
    assert!(iv(months(1)) < iv(days(31)));
    assert!(iv(months(1)) < Interval::of(0, 29, DAY + 1));
    assert!(Interval::INFINITY > Interval::of(i32::MAX, i32::MAX, i64::MAX - 1));
    assert!(Interval::NEG_INFINITY < Interval::of(i32::MIN, i32::MIN, i64::MIN + 1));
    for left in values() {
        for right in values() {
            let equal = left == right;
            assert_eq!(left.cmp(&right) == Ordering::Equal, equal);
            assert_eq!(left.cmp(&right), right.cmp(&left).reverse());
            assert_eq!(left.key() == right.key(), equal);
            assert_eq!(HashSet::from([left, right]).len(), if equal { 1 } else { 2 });
        }
    }
}

#[test]
fn the_wire_is_the_three_counts() {
    let wire = [0, 0, 0, 0, 0, 0, 0, 3, 0, 0, 0, 2, 0, 0, 0, 1];
    assert_eq!(sent(&Interval::of(1, 2, 3)), wire);
    for value in values() {
        let read = Interval::from_sql(&Type::INTERVAL, &sent(&value)).unwrap();
        assert!(read.is_identical(&value));
    }
    assert!(Interval::from_sql(&Type::INTERVAL, &wire[1..]).is_err());
}

#[test]
fn a_check_takes_what_is_held() {
    use pgsid::evaluator::checkruntime::{IntervalPayload, IntervalValue};
    let payload = IntervalPayload { months: 1, days: 2, time: 3 };
    assert!(wrap::interval(&Interval::of(1, 2, 3)) == IntervalValue::Value(payload));
    assert!(unwrap::interval(payload).is_identical(&Interval::of(1, 2, 3)));
}

#[test]
fn json_is_the_text() {
    let json = serde_json::to_string(&(Interval::of(1, 2, 3), Interval::INFINITY)).unwrap();
    assert_eq!(json, "[\"P1M2DT0.000003S\",\"infinity\"]");
    let read: (Interval, Interval) = serde_json::from_str(&json).unwrap();
    assert!(read.0.is_identical(&Interval::of(1, 2, 3)) && !read.1.is_finite());
    assert!(serde_json::from_str::<Interval>("\"1 day\"").is_err());
}

#[cfg(feature = "chrono")]
#[test]
fn a_chrono_duration_is_microseconds_alone() {
    use chrono::TimeDelta;
    for (duration, microseconds) in [
        (TimeDelta::nanoseconds(1999), 1),
        (TimeDelta::nanoseconds(-1), -1),
        (TimeDelta::microseconds(i64::MIN), i64::MIN),
        (TimeDelta::microseconds(i64::MAX), i64::MAX),
    ] {
        assert_eq!(counts(Interval::from_chrono(duration).unwrap()), (0, 0, microseconds));
        assert_eq!(counts(Interval::try_from(duration).unwrap()), (0, 0, microseconds));
    }
    for duration in [TimeDelta::MAX, TimeDelta::microseconds(i64::MIN) - TimeDelta::nanoseconds(1)] {
        refused(Interval::from_chrono(duration), "22008", "interval out of range");
    }
    assert_eq!(iv(hours(1)).to_chrono(), Some(TimeDelta::hours(1)));
    for value in [iv(days(1)), iv(months(1)), Interval::INFINITY, Interval::NEG_INFINITY] {
        assert_eq!(value.to_chrono(), None);
    }
}
