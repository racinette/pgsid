use std::cmp::Ordering;
use std::collections::HashSet;

use bytes::BytesMut;
use pgsid::{unwrap, wrap, SqlError, Time, TimeFields, Timetz, TimetzFields};
use postgres_types::{FromSql, ToSql, Type};

const DAY: i64 = 86400000000;

fn time(hour: i32, minute: i32, second: i32, microsecond: i32) -> Time {
    Time::new(hour, minute, second, microsecond).unwrap()
}

fn tz(text: &str) -> Timetz {
    Timetz::parse(text).unwrap()
}

fn refused<T: std::fmt::Debug>(result: Result<T, SqlError>, code: &str, message: &str) {
    let error = result.unwrap_err();
    assert_eq!((error.code(), error.message()), (code, message));
}

fn sent(value: &dyn ToSql, ty: &Type) -> Vec<u8> {
    let mut out = BytesMut::new();
    value.to_sql_checked(ty, &mut out).unwrap();
    out.to_vec()
}

#[test]
fn times_are_made_from_their_fields_or_their_count() {
    for (value, count, text) in [
        (time(10, 11, 12, 500000), 36672500000, "10:11:12.500000"),
        (time(10, 0, 0, 0), 36000000000, "10:00:00.000000"),
        (time(0, 0, 0, 0), 0, "00:00:00.000000"),
        (time(24, 0, 0, 0), DAY, "24:00:00.000000"),
        (time(10, 11, 60, 0), 36720000000, "10:12:00.000000"),
        (time(23, 59, 60, 0), DAY, "24:00:00.000000"),
    ] {
        assert_eq!(value.microseconds(), count);
        assert_eq!(value.to_string(), text);
        assert_eq!(value.key(), text);
        assert_eq!(Time::from_microseconds(count).unwrap(), value);
        assert_eq!(text.parse::<Time>().unwrap(), value);
        assert_eq!(sent(&value, &Type::TIME), count.to_be_bytes());
        assert_eq!(Time::from_sql(&Type::TIME, &count.to_be_bytes()).unwrap(), value);
    }
    for (fields, text) in [
        ((23, 59, 60, 1), "23:59:60.000001"),
        ((24, 0, 0, 1), "24:00:00.000001"),
        ((25, 0, 0, 0), "25:00:00"),
        ((-1, 0, 0, 0), "-1:00:00"),
        ((10, 60, 0, 0), "10:60:00"),
    ] {
        let message = format!("time field value out of range: {text}");
        refused(Time::new(fields.0, fields.1, fields.2, fields.3), "22008", &message);
        refused(Timetz::new(fields.0, fields.1, fields.2, fields.3, 0), "22008", &message);
    }
    for count in [DAY + 1, -1] {
        refused(Time::from_microseconds(count), "22008", "time out of range");
        assert!(Time::from_sql(&Type::TIME, &count.to_be_bytes()).is_err());
    }
}

#[test]
fn time_text_is_read_as_the_server_rounds_it() {
    assert_eq!(Time::parse("10:11:12.5").unwrap(), time(10, 11, 12, 500000));
    for text in ["23:59:59.9999995", "23:59:60", "24:00:00"] {
        assert_eq!(Time::parse(text).unwrap(), time(24, 0, 0, 0));
    }
    for text in ["24:00:00.000001", "25:00:00"] {
        refused(Time::parse(text), "22008", &format!("date/time field value out of range: \"{text}\""));
    }
    for text in ["10:11:12+02", "10:11:12Z", "10:11", "101112", "infinity"] {
        refused(Time::parse(text), "22007", &format!("invalid input syntax for type time: \"{text}\""));
    }
}

#[test]
fn times_have_fields_and_order() {
    let end = time(24, 0, 0, 0);
    assert_eq!(end.fields(), TimeFields { hour: 24, minute: 0, second: 0, microsecond: 0 });
    assert_eq!(
        time(10, 11, 12, 13).fields(),
        TimeFields { hour: 10, minute: 11, second: 12, microsecond: 13 }
    );
    assert!(end > time(23, 59, 59, 999999));
    assert_ne!(end, time(0, 0, 0, 0));
}

#[test]
fn an_offset_is_east_of_utc_and_the_wire_west() {
    let value = Timetz::new(10, 11, 12, 0, 7200).unwrap();
    assert_eq!(value.offset_seconds(), 7200);
    assert_eq!(value.microseconds(), 36672000000);
    assert_eq!(value.time(), time(10, 11, 12, 0));
    assert_eq!(
        value.fields(),
        TimetzFields { hour: 10, minute: 11, second: 12, microsecond: 0, offset_seconds: 7200 }
    );
    let mut wire = 36672000000i64.to_be_bytes().to_vec();
    wire.extend((-7200i32).to_be_bytes());
    assert_eq!(sent(&value, &Type::TIMETZ), wire);
    assert_eq!(Timetz::from_sql(&Type::TIMETZ, &wire).unwrap(), value);
    for (count, zone) in [(DAY + 1, 0), (-1, 0), (0, 57600), (0, -57600), (0, i32::MIN)] {
        let mut wire = i64::to_be_bytes(count).to_vec();
        wire.extend(i32::to_be_bytes(zone));
        assert!(Timetz::from_sql(&Type::TIMETZ, &wire).is_err(), "{count} {zone}");
    }
    for offset in [57599, -57599] {
        assert_eq!(Timetz::of(time(10, 0, 0, 0), offset).unwrap().offset_seconds(), offset);
    }
    for offset in [57600, -57600, i32::MIN, i32::MAX] {
        refused(
            Timetz::of(time(10, 0, 0, 0), offset),
            "22009",
            "time zone displacement out of range",
        );
    }
}

#[test]
fn timetz_text_has_its_offset() {
    for (text, canonical) in [
        ("10:11:12+02:00", "10:11:12.000000+02:00"),
        ("10:11:12+05:30:15", "10:11:12.000000+05:30:15"),
        ("08:00:00Z", "08:00:00.000000+00:00"),
        ("08:00:00-00:00", "08:00:00.000000+00:00"),
        ("24:00:00-15:59:59", "24:00:00.000000-15:59:59"),
        ("10:11:12.5-05:30", "10:11:12.500000-05:30"),
    ] {
        assert_eq!(tz(text).to_string(), canonical);
        assert_eq!(tz(text).key(), canonical);
        assert_eq!(tz(canonical), tz(text));
    }
    for text in ["10:11:12", "10:11:12+02", "10:11:12z"] {
        refused(
            Timetz::parse(text),
            "22007",
            &format!("invalid input syntax for type time with time zone: \"{text}\""),
        );
    }
    refused(
        Timetz::parse("10:11:12+16:00"),
        "22009",
        "time zone displacement out of range: \"10:11:12+16:00\"",
    );
}

#[test]
fn timetz_order_and_equality_are_the_servers() {
    let cases = [
        ("10:00:00+02:00", "08:00:00+00:00", Ordering::Less),
        ("09:00:00+02:00", "08:00:00+00:00", Ordering::Less),
        ("00:30:00+02:00", "23:00:00+00:00", Ordering::Less),
        ("23:00:00-02:00", "01:00:00+00:00", Ordering::Greater),
        ("24:00:00+00:00", "00:00:00+00:00", Ordering::Greater),
        ("10:00:00+02:00", "10:00:00+02:00", Ordering::Equal),
    ];
    for (left, right, order) in cases {
        let (left, right) = (tz(left), tz(right));
        assert_eq!(left.cmp(&right), order);
        assert_eq!(right.cmp(&left), order.reverse());
        assert_eq!(left == right, order == Ordering::Equal);
        assert_eq!(left.key() == right.key(), left == right);
        assert_eq!(HashSet::from([left, right]).len(), if left == right { 1 } else { 2 });
    }
    for (value, utc) in [
        ("10:00:00+02:00", "08:00:00"),
        ("00:30:00+02:00", "22:30:00"),
        ("24:00:00+00:00", "00:00:00"),
        ("24:00:00+02:00", "22:00:00"),
        ("23:30:00-02:00", "01:30:00"),
    ] {
        assert_eq!(tz(value).to_utc(), Time::parse(utc).unwrap());
    }
}

#[test]
fn a_check_takes_what_is_held() {
    use pgsid::evaluator::checkruntime::{TimeValue, TimetzPayload, TimetzValue};
    let payload = TimetzPayload { time: 36672000000, zone: -7200 };
    assert!(wrap::time(&time(24, 0, 0, 0)) == TimeValue::Value(DAY));
    assert!(wrap::timetz(&tz("10:11:12+02:00")) == TimetzValue::Value(payload));
    assert_eq!(unwrap::time(DAY), time(24, 0, 0, 0));
    assert_eq!(unwrap::timetz(payload), tz("10:11:12+02:00"));
}

#[test]
fn json_is_the_text() {
    let json = serde_json::to_string(&(time(10, 11, 12, 0), tz("10:11:12Z"))).unwrap();
    assert_eq!(json, "[\"10:11:12.000000\",\"10:11:12.000000+00:00\"]");
    let read: (Time, Timetz) = serde_json::from_str(&json).unwrap();
    assert_eq!(read, (time(10, 11, 12, 0), tz("10:11:12Z")));
}

#[cfg(feature = "chrono")]
#[test]
fn chrono_times_convert_but_the_end_of_the_day() {
    use chrono::{FixedOffset, NaiveTime};
    let clock = NaiveTime::from_hms_nano_opt(10, 11, 12, 1999).unwrap();
    assert_eq!(Time::from_chrono(clock).unwrap().microseconds(), 36672000001);
    assert_eq!(Time::try_from(clock).unwrap(), time(10, 11, 12, 1));
    assert_eq!(time(10, 11, 12, 1).to_chrono(), NaiveTime::from_hms_micro_opt(10, 11, 12, 1));
    assert_eq!(time(24, 0, 0, 0).to_chrono(), None);
    let leap = |nanosecond| NaiveTime::from_hms_nano_opt(23, 59, 59, nanosecond).unwrap();
    assert_eq!(Time::from_chrono(leap(1_000_000_000)).unwrap(), time(24, 0, 0, 0));
    refused(Time::from_chrono(leap(1_500_000_000)), "22008", "time out of range");
    let east = FixedOffset::east_opt(7200).unwrap();
    let value = Timetz::from_chrono(clock, east).unwrap();
    assert_eq!(value.to_string(), "10:11:12.000001+02:00");
    assert_eq!(value.to_chrono(), Some((NaiveTime::from_hms_micro_opt(10, 11, 12, 1).unwrap(), east)));
    assert_eq!(tz("24:00:00Z").to_chrono(), None);
    refused(
        Timetz::from_chrono(clock, FixedOffset::east_opt(57600).unwrap()),
        "22009",
        "time zone displacement out of range",
    );
}
