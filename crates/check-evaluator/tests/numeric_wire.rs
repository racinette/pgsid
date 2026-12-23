use pgsid_check_evaluator::checkruntime::{
    make_int4_value, make_numeric_value, numeric_text, sql_error_message, ByteaValue, NumericValue,
    NumericVar, OidValue,
};
use pgsid_check_evaluator::pg_catalog::{
    numeric_exact_integer, numeric_from_wire, numeric_is_integer, numeric_wire_dscale,
    numeric_wire_sign, sql__pg_catalog__numeric_recv__hyf6, sql__pg_catalog__numeric_send__3mnb,
};

// PostgreSQL 18.1's numeric_send of each value.
const SENT: [(&str, &str); 11] = [
    ("1.50", "000200000000000200011388"),
    ("-10000.5", "0003000140000001000100001388"),
    ("0.00", "0000000000000002"),
    ("0", "0000000000000000"),
    ("100", "00010000000000000064"),
    ("10000", "00010001000000000001"),
    ("0.00012", "0002ffff00000005000107d0"),
    ("-0.0010", "0001ffff40000004000a"),
    ("NaN", "00000000c0000000"),
    ("Infinity", "00000000d0000020"),
    ("-Infinity", "00000000f0000020"),
];

fn bytes(hex: &str) -> Vec<u8> {
    (0..hex.len() / 2)
        .map(|index| u8::from_str_radix(&hex[index * 2..index * 2 + 2], 16).unwrap())
        .collect()
}

fn var(value: NumericValue) -> NumericVar {
    match value {
        NumericValue::Value(var) => var,
        _ => panic!("expected a numeric value"),
    }
}

fn parts(value: &NumericVar) -> (i32, i32, i32, Vec<usize>) {
    (value.sign, value.weight, value.dscale, value.digits.clone())
}

fn error(value: NumericValue) -> String {
    match value {
        NumericValue::Error(error) => {
            let state = error.state;
            let code: String = (0..5)
                .rev()
                .map(|place| std::char::from_digit(state / 36u32.pow(place) % 36, 36).unwrap())
                .collect();
            format!("{} {}", code.to_uppercase(), sql_error_message(error).message)
        }
        NumericValue::Value(var) => format!("value {}", numeric_text(&var)),
        _ => "undecided".to_owned(),
    }
}

// The words of a message: weight, sign, display scale and digits.
fn words(message: &[u8]) -> (i32, i32, i32, Vec<usize>) {
    let word = |index: usize| (i32::from(message[index]) << 8) | i32::from(message[index + 1]);
    let weight = i32::from(word(2) as u16 as i16);
    let digits = (8..message.len()).step_by(2).map(|at| word(at) as usize).collect();
    (weight, word(4), word(6), digits)
}

fn receive(message: Vec<u8>) -> NumericValue {
    sql__pg_catalog__numeric_recv__hyf6(
        ByteaValue::Value(message),
        OidValue::Value(0),
        make_int4_value(-1),
        true,
    )
}

#[test]
fn the_wire_parts_are_those_the_server_sends() {
    for (text, hex) in SENT {
        let message = bytes(hex);
        let value = var(make_numeric_value(text));
        let (weight, sign, scale, digits) = words(&message);
        assert_eq!(numeric_wire_sign(&value), sign, "{text}");
        assert_eq!(numeric_wire_dscale(&value), scale, "{text}");
        assert_eq!((value.weight, value.digits.clone()), (weight, digits.clone()), "{text}");
        let read = var(numeric_from_wire(weight, sign, scale, digits));
        assert_eq!(parts(&read), parts(&value), "{text}");
        assert_eq!(numeric_text(&read), text);
        assert_eq!(parts(&var(receive(message.clone()))), parts(&value), "{text}");
        match sql__pg_catalog__numeric_send__3mnb(NumericValue::Value(value)) {
            ByteaValue::Value(sent) => assert_eq!(sent, message, "{text}"),
            _ => panic!("{text} was not sent"),
        }
    }
}

// Zero digits at either end and digits past the display scale, which the server drops.
#[test]
fn wire_parts_take_the_stored_form() {
    for (weight, sign, scale, digits, text) in [
        (1, 0, 0, vec![0, 5, 0], "5"),
        (0, 0, 1, vec![1, 2345], "1.2"),
        (0, 0x4000, 0, vec![0], "0"),
        (3, 0x4000, 2, vec![], "0.00"),
        (0, 0xC000, 7, vec![1], "NaN"),
    ] {
        let read = var(numeric_from_wire(weight, sign, scale, digits));
        assert_eq!(parts(&read), parts(&var(make_numeric_value(text))), "{text}");
    }
}

#[test]
fn wire_parts_are_refused_as_numeric_recv_refuses_them() {
    let sign = "22P03 invalid sign in external \"numeric\" value";
    let scale = "22P03 invalid scale in external \"numeric\" value";
    let digit = "22P03 invalid digit in external \"numeric\" value";
    for (hex, message) in [
        ("0001000012340000 0001", sign),
        ("0001000080004000 2710", sign),
        ("0001000000004000 0001", scale),
        ("00010000d0008000 2710", scale),
        ("0001000000000000 2710", digit),
        ("0001000000000000 ffff", digit),
        ("00010000c0000000 2710", digit),
    ] {
        let message_bytes = bytes(&hex.replace(' ', ""));
        let (weight, sign, scale, digits) = words(&message_bytes);
        assert_eq!(error(numeric_from_wire(weight, sign, scale, digits)), message, "{hex}");
        assert_eq!(error(receive(message_bytes)), message, "{hex}");
    }
}

#[test]
fn a_finite_whole_number_is_an_integer() {
    for (text, whole) in [
        ("1.00", Some("1")),
        ("0.00", Some("0")),
        ("-100", Some("-100")),
        ("120000.000", Some("120000")),
        ("1.50", None),
        ("0.0001", None),
        ("10000.5", None),
    ] {
        let value = var(make_numeric_value(text));
        assert_eq!(numeric_is_integer(&value), whole.is_some(), "{text}");
        let expected = whole.map_or(
            "22023 cannot convert a value with a fraction to bigint".to_owned(),
            |whole| format!("value {whole}"),
        );
        assert_eq!(error(numeric_exact_integer(value)), expected, "{text}");
    }
    for (text, message) in [
        ("NaN", "0A000 cannot convert NaN to bigint"),
        ("Infinity", "0A000 cannot convert infinity to bigint"),
        ("-Infinity", "0A000 cannot convert infinity to bigint"),
    ] {
        let value = var(make_numeric_value(text));
        assert!(!numeric_is_integer(&value), "{text}");
        assert_eq!(error(numeric_exact_integer(value)), message);
    }
    let largest = format!("1{}", "0".repeat(131071));
    let value = var(make_numeric_value(&largest));
    assert!(numeric_is_integer(&value));
    assert_eq!(numeric_text(&var(numeric_exact_integer(value))), largest);
}
