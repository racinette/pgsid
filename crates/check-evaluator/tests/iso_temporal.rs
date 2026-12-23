use pgsid_check_evaluator::checkruntime::{
    date_from_fields, date_from_ymd, make_interval_value, make_text_value, sql_error_message,
    DateValue, SqlError, TimeValue, TimetzPayload, TimetzValue,
};
use pgsid_check_evaluator::pg_catalog::{
    clock_fields, date_canonical_text, date_fields, date_from_constant_text, date_from_iso_text,
    sql__pg_catalog__time__3hf3, sql__pg_catalog__timezone__5q6e, time_from_constant_text,
    time_from_fields, time_from_iso_text, time_from_microseconds, time_iso_text,
    timetz_from_constant_text, timetz_from_fields, timetz_from_iso_text, timetz_from_microseconds,
    timetz_from_offset, timetz_iso_text, timetz_to_utc,
};

const DAY: i64 = 86400000000;

fn failure(error: SqlError) -> (String, String) {
    let mut digits = Vec::new();
    let mut state = error.state;
    for _ in 0..5 {
        digits.push(
            char::from_digit(state % 36, 36)
                .unwrap()
                .to_ascii_uppercase(),
        );
        state /= 36;
    }
    (
        digits.iter().rev().collect(),
        sql_error_message(error).message,
    )
}

fn date(value: DateValue) -> Result<i32, (String, String)> {
    match value {
        DateValue::Value(days) => Ok(days),
        DateValue::Error(error) => Err(failure(error)),
        _ => panic!("a date left undecided"),
    }
}

fn time(value: TimeValue) -> Result<i64, (String, String)> {
    match value {
        TimeValue::Value(count) => Ok(count),
        TimeValue::Error(error) => Err(failure(error)),
        _ => panic!("a time left undecided"),
    }
}

fn timetz(value: TimetzValue) -> Result<(i64, i32), (String, String)> {
    match value {
        TimetzValue::Value(value) => Ok((value.time, value.zone)),
        TimetzValue::Error(error) => Err(failure(error)),
        _ => panic!("a timetz left undecided"),
    }
}

fn refused<T>(state: &str, message: &str) -> Result<T, (String, String)> {
    Err((state.to_owned(), message.to_owned()))
}

#[test]
fn dates_from_fields_number_years_astronomically() {
    for (fields, days) in [
        ((2000, 1, 1), 0),
        ((2026, 12, 20), 9850),
        ((-4713, 11, 24), -2451545),
        ((5874897, 12, 31), 2145031948),
        ((0, 1, 1), -730485),
    ] {
        assert_eq!(
            date(date_from_fields(fields.0, fields.1, fields.2)),
            Ok(days),
            "{fields:?}"
        );
    }
    for (fields, message) in [
        ((2026, 2, 30), "date field value out of range: 2026-02-30"),
        ((-43, 2, 30), "date field value out of range: -43-02-30"),
        ((0, 2, 30), "date field value out of range: 0-02-30"),
        ((2026, 13, 1), "date field value out of range: 2026-13-01"),
        ((-4713, 11, 23), "date out of range: -4713-11-23"),
        ((5874898, 1, 1), "date out of range: 5874898-01-01"),
        ((i32::MIN, 1, 1), "date out of range: -2147483648-01-01"),
        ((i32::MAX, 1, 1), "date out of range: 2147483647-01-01"),
    ] {
        assert_eq!(
            date(date_from_fields(fields.0, fields.1, fields.2)),
            refused("22008", message)
        );
    }
    // make_date numbers the years without a zero.
    for year in [-4714, -44, -1, 1, 2026] {
        let astronomical = if year < 0 { year + 1 } else { year };
        assert_eq!(
            date(date_from_ymd(year, 12, 1)),
            date(date_from_fields(astronomical, 12, 1))
        );
    }
}

#[test]
fn date_fields_undo_date_from_fields() {
    let mut days = -2451545i64;
    while days <= 2145031948 {
        let fields = date_fields(days as i32);
        assert_eq!(
            date(date_from_fields(fields.year, fields.month, fields.day)),
            Ok(days as i32)
        );
        let text = date_canonical_text(days as i32);
        assert_eq!(date(date_from_iso_text(&text)), Ok(days as i32), "{text}");
        days += if days < 800000 { 1 } else { 9973 };
    }
    // A stored date below the input range has fields and text, and is not read back.
    let stored = date_fields(-2451552);
    assert_eq!((stored.year, stored.month, stored.day), (-4713, 11, 17));
    assert_eq!(date_canonical_text(-2451552), "-004713-11-17");
    assert_eq!(
        date(date_from_iso_text("-004713-11-17")),
        refused("22008", "date out of range: \"-004713-11-17\"")
    );
}

#[test]
fn canonical_dates() {
    for (fields, text) in [
        ((2026, 12, 20), "2026-12-20"),
        ((0, 1, 1), "0000-01-01"),
        ((-43, 3, 15), "-000043-03-15"),
        ((9999, 12, 31), "9999-12-31"),
        ((10000, 1, 1), "+010000-01-01"),
        ((5874897, 12, 31), "+5874897-12-31"),
        ((-4713, 11, 24), "-004713-11-24"),
    ] {
        let days = date(date_from_fields(fields.0, fields.1, fields.2)).unwrap();
        assert_eq!(date_canonical_text(days), text);
        assert_eq!(date(date_from_iso_text(text)), Ok(days));
    }
    assert_eq!(date(date_from_iso_text("infinity")), Ok(i32::MAX));
    assert_eq!(date(date_from_iso_text("-infinity")), Ok(i32::MIN));
    assert_eq!(date_canonical_text(i32::MAX), "infinity");
    assert_eq!(date_canonical_text(i32::MIN), "-infinity");
}

#[test]
fn other_date_text_is_refused() {
    for text in [
        "",
        " ",
        "01/02/2026",
        "20261220",
        "0044-03-15 BC",
        " 2026-12-20",
        "2026-12-20 ",
        "2026-12-20x",
        "2026-12-2",
        "2026-1-20",
        "026-12-20",
        "10000-01-01",
        "+2026-12-20",
        "+02026-12-20",
        "-000000-01-01",
        "-0000000-01-01",
        "Infinity",
        "+infinity",
        "2026-12-20T00:00:00",
        "2026-12",
        "2026-12-",
        "-",
        "+",
        "\u{662}026-12-20",
        "2026-12-2\u{660}",
    ] {
        assert_eq!(
            date(date_from_iso_text(text)),
            refused(
                "22007",
                &format!("invalid input syntax for type date: \"{text}\"")
            ),
        );
    }
    for text in [
        "2026-02-30",
        "2026-13-01",
        "2026-00-01",
        "2026-01-00",
        "+9999999999-01-01",
        "+5874898-13-01",
    ] {
        assert_eq!(
            date(date_from_iso_text(text)),
            refused(
                "22008",
                &format!("date/time field value out of range: \"{text}\"")
            ),
        );
    }
    for text in [
        "+5874898-01-01",
        "+2147483647-01-01",
        "-004713-11-23",
        "-2147483647-12-31",
    ] {
        assert_eq!(
            date(date_from_iso_text(text)),
            refused("22008", &format!("date out of range: \"{text}\"")),
        );
    }
}

// Texts of the forms both readers take: the server's reader answers the same for each.
#[test]
fn iso_text_reads_as_the_server_reads_it() {
    for year in ["0001", "1900", "2000", "2023", "2024", "9999"] {
        for month in 0..=14 {
            for day in [0, 1, 28, 29, 30, 31, 32, 99] {
                let text = format!("{year}-{month:02}-{day:02}");
                assert_eq!(
                    date(date_from_iso_text(&text)),
                    date(date_from_constant_text(make_text_value(&text))),
                );
            }
        }
    }
    let long = |digits: usize| format!(".{}", "9".repeat(digits));
    let fractions = [
        String::new(),
        ".0".into(),
        ".5".into(),
        ".000001".into(),
        ".0000005".into(),
        ".0000015".into(),
        ".0000025".into(),
        ".4999995".into(),
        ".9999995".into(),
        ".9999994".into(),
        ".123456789".into(),
        ".99999949999999999999".into(),
        long(110),
        long(111),
        long(112),
        long(113),
        long(114),
        long(118),
        long(119),
        long(120),
        long(121),
        long(200),
    ];
    let mut offsets = Vec::new();
    for sign in ["+", "-"] {
        for offset in [
            "00:00", "02:00", "05:30", "05:30:15", "15:59:59", "15:59:60", "15:60", "14:60:10",
            "16:00", "99:99:99", "15:59", "00:00:01",
        ] {
            offsets.push(format!("{sign}{offset}"));
        }
    }
    for hour in [0, 9, 10, 23, 24, 25, 99] {
        for minute in [0, 11, 59, 60, 99] {
            for second in [0, 12, 59, 60, 61, 99] {
                for fraction in &fractions {
                    let clock = format!("{hour:02}:{minute:02}:{second:02}{fraction}");
                    assert_eq!(
                        time(time_from_iso_text(&clock)),
                        time(time_from_constant_text(make_text_value(&clock))),
                    );
                    // Without the session's abbreviations the server's reader leaves Z undecided,
                    // which reads as +00:00 but for the text an error quotes.
                    if clock.len() < 120 {
                        let zulu = timetz(timetz_from_iso_text(&format!("{clock}Z")));
                        let utc = timetz(timetz_from_iso_text(&format!("{clock}+00:00")));
                        let quoted =
                            utc.map_err(|(state, text)| (state, text.replace("+00:00\"", "Z\"")));
                        assert_eq!(zulu, quoted);
                    }
                    for offset in &offsets {
                        let text = format!("{clock}{offset}");
                        assert_eq!(
                            timetz(timetz_from_iso_text(&text)),
                            timetz(timetz_from_constant_text(make_text_value(&text))),
                            "{text}",
                        );
                    }
                }
            }
        }
    }
}

#[test]
fn other_clock_text_is_refused() {
    for text in [
        "",
        "10:11",
        "101112",
        "T10:11:12",
        "10:11:12+02",
        "10:11:12Z",
        "10:11:12+02:00",
        "infinity",
        " 10:11:12",
        "10:11:12 ",
        "10:11:12.",
        "10:11:12,5",
        "1:11:12",
        "10:1:12",
        "10:11:1",
        "-10:11:12",
    ] {
        assert_eq!(
            time(time_from_iso_text(text)),
            refused(
                "22007",
                &format!("invalid input syntax for type time: \"{text}\"")
            ),
        );
    }
    for text in [
        "",
        "10:11:12",
        "10:11:12+02",
        "10:11:12+0200",
        "10:11:12z",
        "10:11:12 +02:00",
        "10:11:12+02:00 ",
        "10:11:12+02:00:",
        "10:11:12+02:00:1",
        "10:11:12.+02:00",
        "10:11:12ZZ",
        "10:11:12*02:00",
        "10:11:12 UTC",
        "infinity",
        "10:11Z",
    ] {
        assert_eq!(
            timetz(timetz_from_iso_text(text)),
            refused(
                "22007",
                &format!("invalid input syntax for type time with time zone: \"{text}\"")
            ),
        );
    }
}

#[test]
fn clocks_from_fields() {
    for (fields, count) in [
        ((10, 11, 12, 500000), 36672500000),
        ((0, 0, 0, 0), 0),
        ((24, 0, 0, 0), DAY),
        ((10, 11, 60, 0), 36720000000),
        ((23, 59, 60, 0), DAY),
        ((23, 59, 59, 999999), DAY - 1),
    ] {
        assert_eq!(
            time(time_from_fields(fields.0, fields.1, fields.2, fields.3)),
            Ok(count)
        );
    }
    for (fields, text) in [
        ((23, 59, 60, 1), "23:59:60.000001"),
        ((24, 0, 0, 1), "24:00:00.000001"),
        ((24, 0, 1, 0), "24:00:01"),
        ((24, 1, 0, 0), "24:01:00"),
        ((25, 0, 0, 0), "25:00:00"),
        ((-1, 0, 0, 0), "-1:00:00"),
        ((10, 60, 0, 0), "10:60:00"),
        ((10, -1, 0, 0), "10:-1:00"),
        ((10, 0, 61, 0), "10:00:61"),
        ((10, 0, 0, 1000000), "10:00:00.1000000"),
        ((10, 0, 0, -1), "10:00:00.-1"),
        ((i32::MIN, 0, 0, 120), "-2147483648:00:00.000120"),
    ] {
        let message = format!("time field value out of range: {text}");
        assert_eq!(
            time(time_from_fields(fields.0, fields.1, fields.2, fields.3)),
            refused("22008", &message)
        );
        assert_eq!(
            timetz(timetz_from_fields(
                fields.0, fields.1, fields.2, fields.3, 0
            )),
            refused("22008", &message)
        );
    }
    assert_eq!(
        timetz(timetz_from_fields(10, 11, 12, 0, 7200)),
        Ok((36672000000, -7200))
    );
    for offset in [57599, -57599, 0] {
        assert_eq!(timetz(timetz_from_offset(0, offset)), Ok((0, -offset)));
    }
    for offset in [57600, -57600, i32::MIN, i32::MAX] {
        assert_eq!(
            timetz(timetz_from_offset(0, offset)),
            refused("22009", "time zone displacement out of range")
        );
        assert_eq!(
            timetz(timetz_from_microseconds(0, offset)),
            refused("22009", "time zone displacement out of range")
        );
    }
    for count in [-1, DAY + 1, i64::MIN, i64::MAX] {
        assert_eq!(
            time(time_from_microseconds(count)),
            refused("22008", "time out of range")
        );
        assert_eq!(
            timetz(timetz_from_microseconds(count, 0)),
            refused("22008", "time out of range")
        );
    }
}

#[test]
fn clocks_have_fields_and_text() {
    for (count, text) in [
        (0, "00:00:00.000000"),
        (DAY, "24:00:00.000000"),
        (DAY - 1, "23:59:59.999999"),
        (36672500000, "10:11:12.500000"),
        (1, "00:00:00.000001"),
    ] {
        assert_eq!(time_iso_text(count), text);
        assert_eq!(time(time_from_iso_text(text)), Ok(count));
        let fields = clock_fields(count);
        assert_eq!(
            time(time_from_fields(
                fields.hour,
                fields.minute,
                fields.second,
                fields.microsecond
            )),
            Ok(count)
        );
    }
    assert_eq!(clock_fields(DAY).hour, 24);
    for (zone, text) in [
        (0, "10:11:12.000000+00:00"),
        (-7200, "10:11:12.000000+02:00"),
        (19800, "10:11:12.000000-05:30"),
        (-19815, "10:11:12.000000+05:30:15"),
        (57599, "10:11:12.000000-15:59:59"),
        (1, "10:11:12.000000-00:00:01"),
    ] {
        let value = TimetzPayload {
            time: 36672000000,
            zone,
        };
        assert_eq!(timetz_iso_text(value), text);
        assert_eq!(timetz(timetz_from_iso_text(text)), Ok((36672000000, zone)));
        assert_eq!(
            timetz(timetz_from_constant_text(make_text_value(text))),
            Ok((36672000000, zone))
        );
    }
}

#[test]
fn utc_is_the_servers_zone_conversion() {
    for (count, zone, utc) in [
        (36000000000, -7200, 28800000000),
        (1800000000, -7200, 81000000000),
        (DAY, 0, 0),
        (DAY, -7200, 79200000000),
        (84600000000, 7200, 5400000000),
    ] {
        assert_eq!(
            time(timetz_to_utc(TimetzPayload { time: count, zone })),
            Ok(utc)
        );
    }
    for count in [0, 1, 1800000000, 43200000000, DAY - 1, DAY] {
        for zone in [-57599, -3600, -1, 0, 1, 19815, 57599] {
            let value = TimetzPayload { time: count, zone };
            let moved = sql__pg_catalog__timezone__5q6e(
                make_interval_value(0, 0, 0),
                TimetzValue::Value(value),
            );
            assert_eq!(
                time(timetz_to_utc(value)),
                time(sql__pg_catalog__time__3hf3(moved))
            );
        }
    }
}
