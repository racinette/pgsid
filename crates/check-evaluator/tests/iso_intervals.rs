use pgsid_check_evaluator::checkruntime::{
    make_float8_value, make_int4_value, make_interval_value, make_text_value, sql_error_message,
    BoolValue, Int4Value, IntervalPayload, IntervalValue, TextValue,
};
use pgsid_check_evaluator::pg_catalog::{
    interval_fields, interval_from_fields, interval_from_iso_text, interval_from_text_context,
    interval_iso_text, interval_key, interval_length, interval_output_context,
    sql__pg_catalog__interval_cmp__swxt, sql__pg_catalog__interval_eq__3wnh,
    sql__pg_catalog__make_interval__nlc1,
};

type Counts = (i32, i32, i64);
type Read = Result<Counts, (String, String)>;

const INFINITY: Counts = (i32::MAX, i32::MAX, i64::MAX);
const NEG_INFINITY: Counts = (i32::MIN, i32::MIN, i64::MIN);

fn read(value: IntervalValue) -> Read {
    match value {
        IntervalValue::Value(value) => Ok((value.months, value.days, value.time)),
        IntervalValue::Error(error) => {
            let mut digits = Vec::new();
            let mut state = error.state;
            for _ in 0..5 {
                let digit = char::from_digit(state % 36, 36).unwrap();
                digits.push(digit.to_ascii_uppercase());
                state /= 36;
            }
            Err((
                digits.iter().rev().collect(),
                sql_error_message(error).message,
            ))
        }
        _ => panic!("an interval left undecided"),
    }
}

fn payload((months, days, time): Counts) -> IntervalPayload {
    IntervalPayload { months, days, time }
}

fn value((months, days, time): Counts) -> IntervalValue {
    make_interval_value(months, days, time)
}

fn out_of_range() -> Read {
    Err(("22008".to_owned(), "interval out of range".to_owned()))
}

#[test]
fn fields_fold_into_three_counts() {
    let made = |parts: [i32; 7], microseconds: i64| {
        let [years, months, weeks, days, hours, minutes, seconds] = parts;
        read(interval_from_fields(
            years,
            months,
            weeks,
            days,
            hours,
            minutes,
            seconds,
            microseconds,
        ))
    };
    for (parts, microseconds, counts) in [
        ([0; 7], 0, (0, 0, 0)),
        ([1, 2, 3, 4, 5, 6, 7], 500000, (14, 25, 18367500000)),
        ([1, -1, 1, -8, 1, -61, 1], -2000001, (11, -1, -61000001)),
        ([0, i32::MAX, 0, 0, 0, 0, 0], 0, (i32::MAX, 0, 0)),
        (
            [0, 0, 0, 0, i32::MAX, i32::MAX, i32::MAX],
            0,
            (0, 0, 2147483647 * 3661000000),
        ),
        ([0, 0, 0, 0, 0, 0, 0], i64::MAX, (0, 0, i64::MAX)),
        (
            [0, 0, 0, 0, -1, 0, 0],
            i64::MIN + 3600000000,
            (0, 0, i64::MIN),
        ),
        (
            [0, i32::MAX, 0, i32::MAX, 0, 0, 0],
            i64::MAX - 1,
            (i32::MAX, i32::MAX, i64::MAX - 1),
        ),
    ] {
        assert_eq!(made(parts, microseconds), Ok(counts), "{parts:?}");
    }
    for (parts, microseconds) in [
        ([178956971, 0, 0, 0, 0, 0, 0], 0),
        // The years leave the range before the months bring them back.
        ([178956971, -12, 0, 0, 0, 0, 0], 0),
        ([178956970, 8, 0, 0, 0, 0, 0], 0),
        ([0, 0, 306783379, -7, 0, 0, 0], 0),
        ([0, 0, 306783378, 2, 0, 0, 0], 0),
        ([0, 0, 0, 0, 0, 0, 1], i64::MAX),
        ([0, 0, 0, 0, -1, 0, 0], i64::MIN),
        // The counts of the infinities.
        ([0, i32::MAX, 0, i32::MAX, 0, 0, 0], i64::MAX),
        ([0, i32::MIN, 0, i32::MIN, 0, 0, 0], i64::MIN),
    ] {
        assert_eq!(made(parts, microseconds), out_of_range(), "{parts:?}");
    }
}

#[test]
fn fields_agree_with_make_interval() {
    let counts = [
        i32::MIN,
        -306783379,
        -178956971,
        -178956970,
        -7,
        0,
        1,
        12,
        178956971,
        i32::MAX,
    ];
    for a in counts {
        for b in counts {
            for (years, months, weeks, days) in [(a, b, 0, 0), (0, 0, a, b), (a, 0, b, 0)] {
                for (hours, minutes, seconds, microseconds) in
                    [(0, 0, 0, 0), (a, b, 7, 500000), (b, a, -59, -250000)]
                {
                    let exact = f64::from(seconds) + microseconds as f64 / 1000000.0;
                    assert_eq!(
                        read(interval_from_fields(
                            years,
                            months,
                            weeks,
                            days,
                            hours,
                            minutes,
                            seconds,
                            microseconds,
                        )),
                        read(sql__pg_catalog__make_interval__nlc1(
                            make_int4_value(years),
                            make_int4_value(months),
                            make_int4_value(weeks),
                            make_int4_value(days),
                            make_int4_value(hours),
                            make_int4_value(minutes),
                            make_float8_value(exact),
                        )),
                    );
                }
            }
        }
    }
}

#[test]
fn a_count_has_the_fields_of_its_own_sign() {
    let fields = interval_fields(payload((-14, 40, -91806500000)));
    assert_eq!((fields.years, fields.months, fields.days), (-1, -2, 40));
    assert_eq!(
        (
            fields.hours,
            fields.minutes,
            fields.seconds,
            fields.microseconds
        ),
        (-25, -30, -6, -500000)
    );
    let greatest = interval_fields(payload((i32::MAX, i32::MAX, i64::MAX)));
    assert_eq!((greatest.hours, greatest.minutes), (2562047788, 0));
    let least = interval_fields(payload((i32::MIN, i32::MIN, i64::MIN)));
    assert_eq!(
        (least.years, least.months, least.hours),
        (-178956970, -8, -2562047788)
    );
    assert_eq!((least.seconds, least.microseconds), (-54, -775808));
}

#[test]
fn iso_text_is_read_whole_under_no_style() {
    for (text, counts) in [
        ("P1Y2M3DT4H5M6.789S", (14, 3, 14706789000)),
        ("P-1Y-2M40DT-25H-30M-6.5S", (-14, 40, -91806500000)),
        ("P1Y2M3W4D", (14, 25, 0)),
        ("P1W", (0, 7, 0)),
        ("P-1Y2M", (-10, 0, 0)),
        ("P1.5D", (0, 1, 43200000000)),
        ("P1.5M", (1, 15, 0)),
        ("P1.5Y", (18, 0, 0)),
        ("PT1.5H", (0, 0, 5400000000)),
        ("PT-0.5S", (0, 0, -500000)),
        ("PT.5S", (0, 0, 500000)),
        ("P1Y2Y", (36, 0, 0)),
        ("PT0S", (0, 0, 0)),
        ("PT", (0, 0, 0)),
        // The alternative form, whole and cut short.
        ("P0001-02-03T04:05:06", (14, 3, 14706000000)),
        ("P20000102T010203", (24001, 2, 3723000000)),
        ("P1-2", (14, 0, 0)),
        ("PT-1:-2:-3.5", (0, 0, -3723500000)),
        // Fractions of a microsecond.
        ("P1Y2M3DT4H5M6.1234567S", (14, 3, 14706123457)),
        ("PT0.0000015S", (0, 0, 1)),
        ("PT0.0000025S", (0, 0, 2)),
        // What strtod reads.
        ("P1e3D", (0, 1000, 0)),
        ("P0x10Y", (192, 0, 0)),
        ("PT0x7ffffffffff.ff6S", (0, 0, 8796093022207998047)),
        ("PT0x7ffffffffff.ffaS", (0, 0, 8796093022207998047)),
        ("PT0x7ffffffffff.ffa0000000000001S", (0, 0, 8796093022207999023)),
        ("infinity", INFINITY),
        ("-infinity", NEG_INFINITY),
        ("P178956970Y7M2147483647DT2562047788H54.775807S", INFINITY),
        (
            "P-178956970Y-8M-2147483648DT-2562047788H-54.775808S",
            NEG_INFINITY,
        ),
    ] {
        let iso = read(interval_from_iso_text(text));
        assert_eq!(iso, Ok(counts), "{text}");
        for style in 1..=4 {
            let whole = interval_from_text_context(make_text_value(text), style);
            assert_eq!(iso, read(whole), "{text}");
        }
    }
}

#[test]
fn text_of_another_form_is_refused() {
    for text in [
        "",
        "P",
        "p1y",
        "-P1Y",
        "+P1Y",
        " P1Y",
        "P1Y ",
        "P 1Y",
        "P+1Y",
        "P1Y2",
        "P1H",
        "PT1D",
        "PT1S1",
        "P-",
        "P.Y",
        "P1Y,2M",
        "P1e999Y",
        "P1e-999Y",
        "P0x0ep-9999Y",
        "P1é",
        "é",
        "1 year",
        "1-2",
        "@ 1 day",
        "0",
        "+infinity",
        "INFINITY",
        "epoch",
    ] {
        assert_eq!(
            read(interval_from_iso_text(text)),
            Err((
                "22007".to_owned(),
                format!("invalid input syntax for type interval: \"{text}\"")
            ))
        );
    }
    for text in [
        "P2147483648M",
        "P2147483648D",
        "PT9223372036855S",
        "P1e16D",
        "P-infinityY",
        "P-nanY",
    ] {
        assert_eq!(
            read(interval_from_iso_text(text)),
            Err((
                "22015".to_owned(),
                format!("interval field value out of range: \"{text}\"")
            ))
        );
    }
    for text in ["P178956971Y", "P178956970Y8M"] {
        assert_eq!(read(interval_from_iso_text(text)), out_of_range(), "{text}");
    }
}

// Only some C libraries read a number below the normal doubles.
#[test]
fn a_number_below_the_normal_doubles_is_left_to_the_server() {
    for text in ["P1e-310Y", "PT-1e-310S"] {
        assert!(interval_from_iso_text(text) == IntervalValue::Unknown, "{text}");
    }
}

const VALUES: [Counts; 20] = [
    (0, 0, 0),
    (0, 0, 1),
    (0, 0, -1),
    (0, 0, 500000),
    (0, 0, 86400000000),
    (0, 1, 0),
    (0, 30, 0),
    (0, 31, 0),
    (0, 29, 86400000001),
    (1, 0, 0),
    (1, -30, 0),
    (12, 0, 0),
    (0, 360, 0),
    (11, 0, 0),
    (-14, 40, -91806500000),
    (14, 25, 18367500000),
    (i32::MAX, i32::MAX, i64::MAX - 1),
    (i32::MIN, i32::MIN, i64::MIN + 1),
    INFINITY,
    NEG_INFINITY,
];

#[test]
fn canonical_text_reads_back() {
    for (counts, text) in [
        ((0, 0, 0), "PT0S"),
        ((11, 0, 0), "P11M"),
        ((14, 25, 18367500000), "P1Y2M25DT5H6M7.5S"),
        ((-14, 40, -91806500000), "P-1Y-2M40DT-25H-30M-6.5S"),
        ((1, 2, 3), "P1M2DT0.000003S"),
        ((0, 0, -500000), "PT-0.5S"),
        (
            (i32::MAX, i32::MAX, i64::MAX - 1),
            "P178956970Y7M2147483647DT2562047788H54.775806S",
        ),
        (INFINITY, "infinity"),
        (NEG_INFINITY, "-infinity"),
    ] {
        assert_eq!(interval_iso_text(payload(counts)), text);
    }
    for counts in VALUES {
        let text = interval_iso_text(payload(counts));
        assert_eq!(read(interval_from_iso_text(&text)), Ok(counts), "{text}");
        assert!(interval_output_context(value(counts), 4) == TextValue::Value(text));
    }
}

#[test]
fn a_key_is_shared_exactly_by_equals() {
    for (counts, key) in [
        ((1, 0, 0), "30/0"),
        ((0, 30, 0), "30/0"),
        ((0, 1, 0), "1/0"),
        ((0, 0, 86400000000), "1/0"),
        ((0, 0, 1), "0/1"),
        ((0, 0, -1), "-1/86399999999"),
        (INFINITY, "infinity"),
        (NEG_INFINITY, "-infinity"),
    ] {
        assert_eq!(interval_key(payload(counts)), key);
    }
    let length = interval_length(payload((1, -31, -1)));
    assert_eq!((length.days, length.microseconds), (-2, 86399999999));
    for left in VALUES {
        for right in VALUES {
            let same = interval_key(payload(left)) == interval_key(payload(right));
            assert!(
                sql__pg_catalog__interval_eq__3wnh(value(left), value(right))
                    == BoolValue::Value(same)
            );
            assert_eq!(
                sql__pg_catalog__interval_cmp__swxt(value(left), value(right))
                    == Int4Value::Value(0),
                same
            );
        }
    }
}
