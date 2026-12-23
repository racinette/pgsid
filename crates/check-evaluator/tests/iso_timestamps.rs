use pgsid_check_evaluator::checkruntime::{
    make_float8_value, make_int4_value, make_numeric_value, make_stored_timestamp_value,
    make_text_value, numeric_text, sql_error_message, NumericValue, SqlError, TextValue,
    TimestampValue, TimestamptzValue,
};
use pgsid_check_evaluator::pg_catalog::{
    sql__pg_catalog__make_timestamp__n30u, timestamp_canonical_text, timestamp_fields,
    timestamp_from_constant_text, timestamp_from_fields, timestamp_from_iso_text,
    timestamptz_canonical_text, timestamptz_from_iso_text, timestamptz_from_text_context,
    timestamptz_from_unix_microseconds, timestamptz_text_waits, timestamptz_unix_microseconds,
};

const FIRST: i64 = -211813488000000000;
const LAST: i64 = 9223371331199999999;
const UNIX_EPOCH: i64 = 946684800000000;

type Read = Result<i64, (String, String)>;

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

fn timestamp(value: TimestampValue) -> Read {
    match value {
        TimestampValue::Value(count) => Ok(count),
        TimestampValue::Error(error) => Err(failure(error)),
        _ => panic!("a timestamp left undecided"),
    }
}

fn timestamptz(value: TimestamptzValue) -> Read {
    match value {
        TimestamptzValue::Value(count) => Ok(count),
        TimestamptzValue::Error(error) => Err(failure(error)),
        _ => panic!("a timestamptz left undecided"),
    }
}

fn refused(state: &str, message: &str) -> Read {
    Err((state.to_owned(), message.to_owned()))
}

type Fields = (i32, i32, i32, i32, i32, i32, i32);

fn made(fields: Fields) -> Read {
    let (year, month, day, hour, minute, second, microsecond) = fields;
    timestamp(timestamp_from_fields(
        year,
        month,
        day,
        hour,
        minute,
        second,
        microsecond,
    ))
}

// make_timestamp of the same fields, whose year has no zero and whose seconds are a double.
fn made_by_the_server(fields: Fields) -> Read {
    let (year, month, day, hour, minute, second, microsecond) = fields;
    timestamp(sql__pg_catalog__make_timestamp__n30u(
        make_int4_value(if year < 1 { year - 1 } else { year }),
        make_int4_value(month),
        make_int4_value(day),
        make_int4_value(hour),
        make_int4_value(minute),
        make_float8_value(f64::from(second) + f64::from(microsecond) / 1000000.0),
    ))
}

#[test]
fn timestamps_from_fields() {
    for (fields, count) in [
        ((2000, 1, 1, 0, 0, 0, 0), 0),
        ((2026, 12, 20, 10, 11, 12, 500000), 851076672500000),
        ((2026, 12, 20, 23, 59, 60, 0), 851126400000000),
        ((2026, 12, 20, 24, 0, 0, 0), 851126400000000),
        ((-4713, 11, 24, 0, 0, 0, 0), FIRST),
        // The end of the day before the first is its start.
        ((-4713, 11, 23, 24, 0, 0, 0), FIRST),
        ((294276, 12, 31, 23, 59, 59, 999999), LAST),
        ((0, 1, 1, 0, 0, 0, 0), -730485 * 86400000000),
    ] {
        assert_eq!(made(fields), Ok(count), "{fields:?}");
        assert_eq!(made_by_the_server(fields), Ok(count), "{fields:?}");
    }
    // The server's messages, which print make_timestamp's year where it is not positive.
    for (fields, message, server) in [
        (
            (2026, 2, 30, 0, 0, 0, 0),
            "date field value out of range: 2026-02-30",
            None,
        ),
        (
            (-43, 2, 30, 99, 0, 0, 0),
            "date field value out of range: -43-02-30",
            Some("date field value out of range: -44-02-30"),
        ),
        (
            (2026, 12, 20, 25, 0, 0, 0),
            "time field value out of range: 25:00:00",
            None,
        ),
        (
            (2026, 12, 20, 10, 60, 0, 0),
            "time field value out of range: 10:60:00",
            None,
        ),
        (
            (294277, 1, 1, 0, 0, 0, 0),
            "timestamp out of range: 294277-01-01 0:00:00",
            None,
        ),
        (
            (294277, 1, 1, 99, 0, 0, 0),
            "time field value out of range: 99:00:00",
            None,
        ),
        (
            (294276, 12, 31, 24, 0, 0, 0),
            "timestamp out of range: 294276-12-31 24:00:00",
            None,
        ),
        (
            (5874898, 1, 1, 0, 0, 0, 0),
            "timestamp out of range: 5874898-01-01 0:00:00",
            None,
        ),
        (
            (5874898, 6, 1, 0, 0, 0, 0),
            "date out of range: 5874898-06-01",
            None,
        ),
        (
            (i32::MAX, 1, 1, 0, 0, 0, 0),
            "date out of range: 2147483647-01-01",
            None,
        ),
        (
            (-4713, 11, 23, 23, 59, 59, 500000),
            "timestamp out of range: -4713-11-23 23:59:59.500000",
            Some("timestamp out of range: -4714-11-23 23:59:59.5"),
        ),
        (
            (-4713, 10, 31, 1, 2, 3, 0),
            "date out of range: -4713-10-31",
            Some("date out of range: -4714-10-31"),
        ),
        (
            (-4714, 1, 1, 99, 0, 0, 0),
            "date out of range: -4714-01-01",
            Some("date out of range: -4715-01-01"),
        ),
    ] {
        assert_eq!(made(fields), refused("22008", message));
        assert_eq!(
            made_by_the_server(fields),
            refused("22008", server.unwrap_or(message))
        );
    }
    for (fields, message) in [
        (
            (2026, 12, 20, 23, 59, 60, 1),
            "time field value out of range: 23:59:60.000001",
        ),
        (
            (2026, 12, 20, 24, 0, 0, 1),
            "time field value out of range: 24:00:00.000001",
        ),
        (
            (2026, 12, 20, 0, 0, 0, 1000000),
            "time field value out of range: 0:00:00.1000000",
        ),
        (
            (i32::MIN, 1, 1, 0, 0, 0, 0),
            "date out of range: -2147483648-01-01",
        ),
        (
            (-4713, 11, 23, 23, 59, 59, 999999),
            "timestamp out of range: -4713-11-23 23:59:59.999999",
        ),
    ] {
        assert_eq!(made(fields), refused("22008", message));
    }
}

#[test]
fn counts_have_fields_and_canonical_text() {
    for (count, text) in [
        (0, "2000-01-01T00:00:00.000000"),
        (-1, "1999-12-31T23:59:59.999999"),
        (1, "2000-01-01T00:00:00.000001"),
        (-86400000000, "1999-12-31T00:00:00.000000"),
        (-86400000001, "1999-12-30T23:59:59.999999"),
        (851076672500000, "2026-12-20T10:11:12.500000"),
        (-UNIX_EPOCH, "1970-01-01T00:00:00.000000"),
        (FIRST, "-004713-11-24T00:00:00.000000"),
        (LAST, "+294276-12-31T23:59:59.999999"),
        (-730485 * 86400000000, "0000-01-01T00:00:00.000000"),
        (i64::MAX, "infinity"),
        (i64::MIN, "-infinity"),
    ] {
        assert_eq!(timestamp_canonical_text(count), text);
        assert_eq!(timestamp(timestamp_from_iso_text(text)), Ok(count));
        let zoned = if text.ends_with("infinity") {
            text.to_owned()
        } else {
            format!("{text}Z")
        };
        assert_eq!(timestamptz_canonical_text(count), zoned);
        assert_eq!(timestamptz(timestamptz_from_iso_text(&zoned)), Ok(count));
    }
    // Every day's start, its last microsecond and a clock in it, over a span the calendar turns in.
    let mut day = -2451545i64;
    while day <= 106751982 {
        for clock in [0, 1, 36672500000, 86399999999] {
            let count = day * 86400000000 + clock;
            let fields = timestamp_fields(count);
            assert_eq!(
                made((
                    fields.year,
                    fields.month,
                    fields.day,
                    fields.hour,
                    fields.minute,
                    fields.second,
                    fields.microsecond
                )),
                Ok(count)
            );
        }
        day += 9973;
    }
    // The count the server holds past the input range has fields and text, and is not read back.
    let TimestampValue::Value(stored) = make_stored_timestamp_value(LAST + 1) else {
        panic!("a stored count refused")
    };
    assert_eq!(timestamp_fields(stored).year, 294277);
    let text = timestamp_canonical_text(stored);
    assert_eq!(text, "+294277-01-01T00:00:00.000000");
    assert_eq!(
        timestamp(timestamp_from_iso_text(&text)),
        refused(
            "22008",
            "timestamp out of range: \"+294277-01-01T00:00:00.000000\""
        )
    );
}

const CLOCKS: [&str; 14] = [
    "10:11:12",
    "10:11:12.5",
    "10:11:12.123456",
    "10:11:12.1234565",
    "10:11:12.1234567",
    "23:59:59.9999995",
    "23:59:59.99999999",
    "23:59:60",
    "10:11:60.7",
    "23:59:60.5",
    "24:00:00",
    "24:00:00.0000001",
    "24:00:01",
    "25:00:00",
];

#[test]
fn iso_text_reads_as_the_server_reads_it() {
    let constant = |text: &str| timestamp(timestamp_from_constant_text(make_text_value(text)));
    let zoned = |text: &str| {
        timestamptz(timestamptz_from_text_context(
            make_text_value(text),
            "UTC",
            1,
            true,
            -1,
            true,
            false,
        ))
    };
    let last = "10:60:00";
    let long = |digits: usize| format!("10:11:12.{}", "1".repeat(digits));
    let mut clocks: Vec<String> = CLOCKS.iter().map(|clock| (*clock).to_owned()).collect();
    clocks.push(last.to_owned());
    for digits in [122, 123, 124, 127, 128, 129, 130, 131, 140] {
        clocks.push(long(digits));
    }
    for date in [
        "2026-12-20",
        "2024-02-29",
        "2026-02-29",
        "2026-13-01",
        "0001-01-01",
        "9999-12-31",
    ] {
        for clock in &clocks {
            let text = format!("{date}T{clock}");
            assert_eq!(
                timestamp(timestamp_from_iso_text(&text)),
                constant(&text),
                "{text}"
            );
            for offset in [
                "Z",
                "+00:00",
                "-00:00",
                "+05:30",
                "-05:30:15",
                "+15:59:59",
                "-15:59:59",
                "+16:00",
                "+15:60",
                "-15:59:60",
                "+99:99:99",
            ] {
                let text = format!("{text}{offset}");
                assert_eq!(
                    timestamptz(timestamptz_from_iso_text(&text)),
                    zoned(&text),
                    "{text}"
                );
            }
        }
    }
    // Where the server writes the year another way, the count is the same.
    for (text, server) in [
        ("-004713-11-24T00:00:00", "4714-11-24T00:00:00 BC"),
        ("-004713-11-23T24:00:00", "4714-11-23T24:00:00 BC"),
        ("+010000-01-01T10:11:12", "10000-01-01T10:11:12"),
        (
            "+294276-12-31T23:59:59.999999",
            "294276-12-31T23:59:59.999999",
        ),
    ] {
        let read = timestamp(timestamp_from_iso_text(text));
        assert!(read.is_ok());
        assert_eq!(read, constant(server), "{text}");
    }
    // The range is the instant's, so an offset can lead to it from a day beyond.
    for (text, server) in [
        (
            "-004713-11-23T23:00:00-02:00",
            "4714-11-23T23:00:00-02:00 BC",
        ),
        (
            "-004713-11-23T08:00:01-15:59:59",
            "4714-11-23T08:00:01-15:59:59 BC",
        ),
        (
            "+294277-01-01T00:30:00+01:00",
            "294277-01-01T00:30:00+01:00",
        ),
    ] {
        let read = timestamptz(timestamptz_from_iso_text(text));
        assert!(read.is_ok());
        assert_eq!(read, zoned(server), "{text}");
    }
    for text in [
        "-004713-11-23T23:59:59.999999Z",
        "-004713-11-24T00:00:00+01:00",
        "-004713-11-22T24:00:00-15:59:59",
        "-004713-10-31T24:00:00-15:59:59",
        "-004714-12-31T00:00:00Z",
        "+294276-12-31T23:59:59.999999-01:00",
        "+294276-12-31T23:59:59.9999995Z",
        "+294277-01-01T00:00:00Z",
        "+5874898-01-01T00:00:00Z",
        "+2147483647-01-01T00:00:00Z",
    ] {
        assert_eq!(
            timestamptz(timestamptz_from_iso_text(text)),
            refused("22008", &format!("timestamp out of range: \"{text}\""))
        );
    }
    assert_eq!(
        timestamp(timestamp_from_iso_text("+2147483648-01-01T00:00:00")),
        refused(
            "22008",
            "date/time field value out of range: \"+2147483648-01-01T00:00:00\""
        )
    );
}

#[test]
fn other_text_is_refused() {
    for text in [
        "",
        "2026-12-20",
        "2026-12-20 10:11:12",
        "2026-12-20t10:11:12",
        "2026-12-20T10:11",
        "2026-12-20T10",
        "2026-12-20T",
        "20261220T101112",
        "2026-12-20T101112",
        "2026-12-20T10:11:12.",
        "2026-12-20T10:11:12,5",
        " 2026-12-20T10:11:12",
        "2026-12-20T10:11:12 ",
        "2026-12-20T10:11:12Z",
        "2026-12-20T10:11:12+05:30",
        "0044-03-15T10:11:12 BC",
        "-0043-03-15T10:11:12",
        "10000-01-01T10:11:12",
        "-000000-01-01T10:11:12",
        "Infinity",
        "+infinity",
        "now",
        "epoch",
        "2026-13-40T99:99:99x",
        "2026-12-20T10:11:12\u{0}",
        "２０２６-12-20T10:11:12",
    ] {
        assert_eq!(
            timestamp(timestamp_from_iso_text(text)),
            refused(
                "22007",
                &format!("invalid input syntax for type timestamp: \"{text}\"")
            )
        );
    }
    for text in [
        "",
        "2026-12-20T10:11:12",
        "2026-12-20 10:11:12Z",
        "2026-12-20T10:11:12z",
        "2026-12-20t10:11:12Z",
        "2026-12-20T10:11:12+05",
        "2026-12-20T10:11:12+0530",
        "2026-12-20T10:11:12+05:30:1",
        "2026-12-20T10:11:12+05:30:15.5",
        "2026-12-20T10:11:12 +05:30",
        "2026-12-20T10:11:12 UTC",
        "2026-12-20T10:11:12Europe/Warsaw",
        "2026-12-20T10:11:12ZZ",
        "2026-12-20Z",
        "infinityZ",
    ] {
        assert_eq!(
            timestamptz(timestamptz_from_iso_text(text)),
            refused(
                "22007",
                &format!("invalid input syntax for type timestamp with time zone: \"{text}\"")
            )
        );
    }
}

fn unix(text: &str) -> Read {
    let NumericValue::Value(count) = make_numeric_value(text) else {
        panic!("{text} is no numeric")
    };
    timestamptz(timestamptz_from_unix_microseconds(count))
}

#[test]
fn unix_counts() {
    for (text, count) in [
        ("0", -UNIX_EPOCH),
        ("-1", -UNIX_EPOCH - 1),
        ("1797761472500000", 851076672500000),
        ("-210866803200000000", FIRST),
        ("9224318015999999999", LAST),
        // Either side of the end of a signed 64-bit count.
        ("9223372036854775807", i64::MAX - UNIX_EPOCH),
        ("9223372036854775808", i64::MAX - UNIX_EPOCH + 1),
        ("Infinity", i64::MAX),
        ("-Infinity", i64::MIN),
    ] {
        assert_eq!(unix(text), Ok(count));
        assert_eq!(numeric_text(&timestamptz_unix_microseconds(count)), text);
    }
    assert_eq!(unix("5.00"), Ok(5 - UNIX_EPOCH));
    assert_eq!(unix("NaN"), refused("22008", "timestamp cannot be NaN"));
    for text in ["1.5", "0.000001", "-0.5", "9224318016000000000.5"] {
        assert_eq!(
            unix(text),
            refused("22023", "timestamp cannot have a fraction of a microsecond")
        );
    }
    let nines = "9".repeat(40);
    for text in [
        "-210866803200000001",
        "9224318016000000000",
        // The counts whose stored form would be an infinity's.
        "9224318721654775807",
        "-9222425352054775808",
        "18446744073709551616",
        nines.as_str(),
    ] {
        assert_eq!(unix(text), refused("22008", "timestamp out of range"));
    }
}

#[test]
fn text_waits_on_the_settings_its_answer_turns_on() {
    let waits = |text: &str, zone: &str, order: i32, abbreviations: bool| -> Vec<String> {
        assert!(
            matches!(
                timestamptz_from_text_context(
                    make_text_value(text),
                    zone,
                    order,
                    abbreviations,
                    -1,
                    true,
                    false
                ),
                TimestamptzValue::Unknown
            ),
            "{text} is decided"
        );
        timestamptz_text_waits(text, zone, order, abbreviations)
            .into_iter()
            .map(|wait| match wait {
                TextValue::Value(name) => name,
                _ => panic!("a wait with no name"),
            })
            .collect()
    };
    assert_eq!(waits("2026-12-20 10:11:12", "", 0, false), ["timeZone"]);
    assert_eq!(waits("01/02/2026 10:00+00", "", 0, false), ["dateStyle"]);
    assert_eq!(
        waits("01/02/2026 10:00", "", 0, false),
        ["timeZone", "dateStyle"]
    );
    assert_eq!(
        waits("2026-12-20 10:11:12 EST", "UTC", 1, false),
        ["timeZoneAbbreviations"]
    );
    assert_eq!(
        waits("2026-12-20 10:11:12", "No/Such", 1, true),
        ["timeZone"]
    );
    // Known settings do not decide what the clock does.
    assert!(waits("now", "UTC", 1, true).is_empty());
    assert!(waits("now", "", 0, false).is_empty());
}
