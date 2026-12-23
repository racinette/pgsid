use std::cmp::Ordering;
use std::collections::HashMap;

use bytes::BytesMut;
use pgsid::evaluator::checkruntime::{numeric_text, NumericValue};
use pgsid::{Numeric, SqlError};
use postgres_types::{FromSql, ToSql, Type};

fn numeric(text: &str) -> Numeric {
    Numeric::parse(text).unwrap()
}

fn shown<T: std::fmt::Display>(result: Result<T, SqlError>) -> String {
    match result {
        Ok(value) => format!("ok {value}"),
        Err(error) => format!("{} {}", error.code(), error.message()),
    }
}

fn wire(value: &Numeric) -> String {
    let mut out = BytesMut::new();
    value.to_sql_checked(&Type::NUMERIC, &mut out).unwrap();
    out.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn received(hex: &str) -> Result<Numeric, String> {
    let bytes: Vec<u8> = (0..hex.len() / 2)
        .map(|index| u8::from_str_radix(&hex[index * 2..index * 2 + 2], 16).unwrap())
        .collect();
    Numeric::from_sql(&Type::NUMERIC, &bytes).map_err(|error| error.to_string())
}

const OVERFLOW: &str = "22003 value overflows numeric format";

// Each answer is PostgreSQL 18.1's for the same text read as numeric.
#[test]
fn text_is_read_as_the_server_reads_it() {
    for (text, value) in [
        ("19.90", "19.90"),
        ("-0.00", "0.00"),
        (" 1e3 ", "1000"),
        ("0x1F", "31"),
        ("1_000", "1000"),
        (".5", "0.5"),
        ("nan", "NaN"),
        ("-infinity", "-Infinity"),
    ] {
        assert_eq!(numeric(text).to_string(), value, "{text}");
        assert_eq!(text.parse::<Numeric>().unwrap().to_string(), value);
    }
    for text in ["", "1 000", "1e", "0x", "x"] {
        assert_eq!(
            shown(Numeric::parse(text)),
            format!("22P02 invalid input syntax for type numeric: \"{text}\""),
        );
    }
    assert_eq!(numeric("1e131071").to_string(), format!("1{}", "0".repeat(131071)));
    assert_eq!(shown(Numeric::parse("1e131072")), OVERFLOW);
    let fraction = format!("0.{}1", "0".repeat(16382));
    assert_eq!(numeric(&fraction).to_string(), fraction);
    assert_eq!(shown(Numeric::parse(&format!("0.{}1", "0".repeat(16383)))), OVERFLOW);
    // The server refuses a NUL as it converts the parameter's text, before numeric input reads it.
    assert_eq!(
        shown(Numeric::parse("1\0")),
        "22021 invalid byte sequence for encoding \"UTF8\": 0x00",
    );
}

#[test]
fn text_of_any_length_is_read_or_refused() {
    let zeros = "0".repeat(1_100_000);
    assert_eq!(numeric(&format!("{zeros}7")).to_string(), "7");
    assert_eq!(shown(Numeric::parse(&format!("1{zeros}"))), OVERFLOW);
    assert_eq!(shown(Numeric::parse(&format!("0.{zeros}"))), OVERFLOW);
}

#[test]
fn integers_and_doubles_are_converted() {
    assert_eq!(Numeric::from(5).to_string(), "5");
    assert_eq!(Numeric::from(5).scale(), Some(0));
    for value in [i64::MIN, -1, 0, 10_000, i64::MAX] {
        assert_eq!(Numeric::from(value).to_string(), value.to_string());
        assert_eq!(Numeric::from(value).to_i64(), Ok(value));
    }
    assert_eq!(Numeric::default().to_string(), "0");
    for (value, text) in [
        (0.1 + 0.2, "0.3"),
        (123456789012345678.0, "123456789012346000"),
        (-0.0, "0"),
        (f64::NAN, "NaN"),
        (f64::INFINITY, "Infinity"),
        (f64::NEG_INFINITY, "-Infinity"),
    ] {
        assert_eq!(Numeric::from_float8(value).to_string(), text);
    }
    assert!(Numeric::from_float8(f64::MAX).to_string().starts_with("179769313486232000"));
    assert!(Numeric::from_float8(5e-324).to_f64().is_ok());
}

#[test]
fn accessors_read_the_value() {
    assert_eq!(numeric("1.5").to_f64(), Ok(1.5));
    assert!(numeric("NaN").to_f64().unwrap().is_nan());
    assert_eq!(numeric("-Infinity").to_f64(), Ok(f64::NEG_INFINITY));
    for text in ["1e400", "1e-400"] {
        assert_eq!(
            shown(numeric(text).to_f64()),
            format!("22003 \"{}\" is out of range for type double precision", numeric(text)),
        );
    }
    assert_eq!(numeric("5.00").to_i64(), Ok(5));
    assert_eq!(numeric("-9223372036854775808").to_i64(), Ok(i64::MIN));
    for (text, refusal) in [
        ("2.5", "22023 cannot convert a value with a fraction to bigint"),
        ("NaN", "0A000 cannot convert NaN to bigint"),
        ("Infinity", "0A000 cannot convert infinity to bigint"),
        ("9223372036854775808", "22003 bigint out of range"),
        ("1e131071", "22003 bigint out of range"),
    ] {
        assert_eq!(shown(numeric(text).to_i64()), refusal, "{text}");
    }
    for (text, scale, whole, sign) in [
        ("1.00", Some(2), true, Some(1)),
        ("1.50", Some(2), false, Some(1)),
        ("-0.5", Some(1), false, Some(-1)),
        ("0.00", Some(2), true, Some(0)),
        ("NaN", None, false, None),
        ("Infinity", None, false, Some(1)),
        ("-Infinity", None, false, Some(-1)),
    ] {
        let value = numeric(text);
        assert_eq!(value.scale(), scale, "{text}");
        assert_eq!(value.is_integer(), whole, "{text}");
        assert_eq!(value.sign(), sign, "{text}");
        assert_eq!(value.is_nan(), text == "NaN");
        assert_eq!(value.is_infinite(), text.ends_with("Infinity"));
    }
}

#[test]
fn equality_order_identity_and_key_are_the_servers() {
    let (long, short) = (numeric("1.50"), numeric("1.5"));
    assert_eq!(long, short);
    assert_eq!(long.cmp(&short), Ordering::Equal);
    assert!(!long.is_identical(&short));
    assert!(long.is_identical(&numeric("1.50")));
    assert_eq!(long.key(), "1.5");
    let mut map = HashMap::new();
    map.insert(long, 1);
    map.insert(short, 2);
    assert_eq!(map.len(), 1);
    let nan = numeric("NaN");
    assert_eq!(nan, numeric("nan"));
    assert!(nan.is_identical(&numeric("nan")));
    assert!(nan > numeric("Infinity"));
    assert!(numeric("-Infinity") < numeric("-1e131071"));
    for (text, key) in [
        ("100.000", "100"),
        ("0.00", "0"),
        ("-0.0010", "-0.001"),
        ("1e3", "1000"),
        ("NaN", "NaN"),
        ("Infinity", "Infinity"),
        ("-Infinity", "-Infinity"),
    ] {
        assert_eq!(numeric(text).key(), key);
    }
}

#[test]
fn arithmetic_is_the_servers_and_leaves_its_operands() {
    let (a, b) = (numeric("1.10"), numeric("-7"));
    assert_eq!(shown(a.mul(&a)), "ok 1.2100");
    assert_eq!(shown(a.add(&numeric("1.1"))), "ok 2.20");
    assert_eq!(shown(a.sub(&numeric("1.1"))), "ok 0.00");
    assert_eq!(shown(Numeric::from(1).div(&Numeric::from(3))), "ok 0.33333333333333333333");
    assert_eq!(shown(Numeric::from(1).div(&Numeric::from(0))), "22012 division by zero");
    assert_eq!(shown(numeric("1e131071").mul(&numeric("1e10"))), OVERFLOW);
    assert_eq!(shown(b.rem(&Numeric::from(3))), "ok -1");
    assert_eq!(shown(numeric("2.5").round(0)), "ok 3");
    assert_eq!(shown(numeric("-2.5").round(0)), "ok -3");
    assert_eq!(shown(numeric("1234.5678").round(-2)), "ok 1200");
    let nines = numeric(&"9".repeat(131072));
    assert_eq!(shown(nines.round(-131071)), OVERFLOW);
    assert_eq!(nines.trunc(-131071).to_string(), format!("9{}", "0".repeat(131071)));
    let price = numeric("1234.5678");
    assert_eq!(price.trunc(2).to_string(), "1234.56");
    assert_eq!(shown(price.round(2)), "ok 1234.57");
    assert_eq!(price.to_string(), "1234.5678");
    let infinity = numeric("Infinity");
    assert_eq!(shown(infinity.sub(&infinity)), "ok NaN");
    assert_eq!(numeric("NaN").neg().to_string(), "NaN");
    assert_eq!(numeric("-Infinity").abs().to_string(), "Infinity");
    assert_eq!(numeric("-0.00").abs().to_string(), "0.00");
    assert_eq!((a.to_string(), b.to_string()), ("1.10".to_owned(), "-7".to_owned()));
}

// PostgreSQL 18.1's numeric_send of each value.
#[test]
fn the_wire_holds_what_the_server_sends() {
    for (text, hex) in [
        ("0", "0000000000000000"),
        ("0.00", "0000000000000002"),
        ("1.50", "000200000000000200011388"),
        ("-10000.5", "0003000140000001000100001388"),
        ("NaN", "00000000c0000000"),
        ("Infinity", "00000000d0000020"),
        ("-Infinity", "00000000f0000020"),
    ] {
        assert_eq!(wire(&numeric(text)), hex, "{text}");
        let read = received(hex).unwrap();
        assert_eq!(read.to_string(), text);
        assert_eq!(wire(&read), hex);
    }
    for text in [
        numeric("1e131071").to_string(),
        format!("-0.{}9", "0".repeat(16382)),
        format!("{}.{}", "9".repeat(131072), "9".repeat(16383)),
    ] {
        assert_eq!(received(&wire(&numeric(&text))).unwrap().to_string(), text);
    }
    assert!(!<Numeric as ToSql>::accepts(&Type::TEXT));
}

#[test]
fn a_malformed_wire_form_is_refused() {
    for (hex, message) in [
        ("0001000012340000", "invalid numeric"),
        ("00000000000000", "invalid numeric"),
        ("000000000000000000", "invalid numeric"),
        ("0000000012340000", "invalid sign in external \"numeric\" value (SQLSTATE 22P03)"),
        ("0000000000004000", "invalid scale in external \"numeric\" value (SQLSTATE 22P03)"),
        ("00010000000000002710", "invalid digit in external \"numeric\" value (SQLSTATE 22P03)"),
    ] {
        assert_eq!(received(hex).unwrap_err(), message, "{hex}");
    }
}

#[test]
fn json_holds_the_text() {
    assert_eq!(serde_json::to_string(&numeric("19.90")).unwrap(), "\"19.90\"");
    for (json, text) in [("\"19.90\"", "19.90"), ("5", "5"), ("\"NaN\"", "NaN")] {
        assert_eq!(serde_json::from_str::<Numeric>(json).unwrap().to_string(), text);
    }
    assert!(serde_json::from_str::<Numeric>("\"x\"").is_err());
}

#[test]
fn wraps_hold_the_payload_and_unwraps_give_it_back() {
    let value = numeric("-10000.50");
    let NumericValue::Value(payload) = pgsid::wrap::numeric(&value) else {
        panic!("a wrapped numeric is a value")
    };
    assert_eq!((payload.sign, payload.weight, payload.dscale), (-1, 1, 2));
    assert_eq!(payload.digits, [1, 0, 5000]);
    assert_eq!(numeric_text(&payload), "-10000.50");
    assert!(pgsid::unwrap::numeric(payload).is_identical(&value));
}
