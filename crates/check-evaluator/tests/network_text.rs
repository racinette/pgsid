use pgsid_check_evaluator::pg_catalog::*;
use pgsid_check_evaluator::{
    cidr_from_text, macaddr8_from_text, macaddr_from_text,
    network_from_text, Macaddr8Value, MacaddrValue, NetworkValue, TextValue,
};

fn text(value: TextValue) -> String {
    match value {
        TextValue::Value(text) => text,
        _ => panic!("a value has no text"),
    }
}
fn refused(state: u32, message: &str) -> String {
    let mut code = String::new();
    let mut rest = state;
    while rest > 0 {
        code.insert(
            0,
            char::from_digit(rest % 36, 36)
                .unwrap()
                .to_ascii_uppercase(),
        );
        rest /= 36;
    }
    format!("{code:0>5} {message}")
}
fn network(value: NetworkValue, cidr: bool) -> String {
    match value {
        NetworkValue::Value(_) => text(network_to_text(value, cidr)),
        NetworkValue::Error(error) => refused(error.state, &error.message),
        _ => "unanswered".to_owned(),
    }
}
fn six(value: MacaddrValue) -> String {
    match value {
        MacaddrValue::Value(_) => text(macaddr_to_text(value)),
        MacaddrValue::Error(error) => refused(error.state, &error.message),
        _ => "unanswered".to_owned(),
    }
}
fn eight(value: Macaddr8Value) -> String {
    match value {
        Macaddr8Value::Value(_) => text(macaddr8_to_text(value)),
        Macaddr8Value::Error(error) => refused(error.state, &error.message),
        _ => "unanswered".to_owned(),
    }
}

#[test]
fn parts_make_an_address_as_the_binary_input_does() {
    let four = vec![192, 168, 1, 5];
    let parts =
        |bytes: Vec<u8>, prefix, cidr| network(network_from_parts(bytes, prefix, cidr), cidr);
    assert_eq!(parts(four.clone(), 24, false), "192.168.1.5/24");
    assert_eq!(parts(four.clone(), 32, true), "192.168.1.5/32");
    assert_eq!(parts(vec![0; 16], 0, true), "::/0");
    assert_eq!(
        parts(four.clone(), 24, true),
        "22P03 invalid external \"cidr\" value"
    );
    for prefix in [-1, 33] {
        assert_eq!(
            parts(four.clone(), prefix, false),
            "22P03 invalid bits in external \"inet\" value"
        );
        assert_eq!(
            parts(four.clone(), prefix, true),
            "22P03 invalid bits in external \"cidr\" value"
        );
    }
    assert_eq!(
        parts(vec![0; 16], 129, false),
        "22P03 invalid bits in external \"inet\" value"
    );
    for length in [0, 3, 5, 15, 17] {
        assert_eq!(
            parts(vec![0; length], 0, false),
            "22P03 invalid length in external \"inet\" value"
        );
    }
}

#[test]
fn text_of_any_length_is_answered() {
    let spaces = " ".repeat(5000);
    let given = |value: &str| TextValue::Value(value.to_owned());
    assert_eq!(
        six(macaddr_from_text(given(&format!(
            "{spaces}08:00:2b:1:2:3{spaces}"
        )))),
        "08:00:2b:01:02:03"
    );
    assert_eq!(
        eight(macaddr8_from_text(given(&format!(
            "{spaces}08002b0102030405{spaces}"
        )))),
        "08:00:2b:01:02:03:04:05"
    );
    assert!(six(macaddr_from_text(given(&format!("{spaces}x")))).starts_with("22P02 "));
    assert!(eight(macaddr8_from_text(given(&format!("{spaces}x")))).starts_with("22P02 "));
    assert!(network(network_from_text(given(&spaces)), false).starts_with("22P02 "));
    assert!(network(cidr_from_text(given(&"1".repeat(5000))), true).starts_with("22P02 "));
}

// A 0x without digits is zero to one C library's scanf and no number to another's.
#[test]
fn a_prefix_without_digits_is_left_to_the_server() {
    let given = TextValue::Value("0x:1:2:3:4:5".to_owned());
    assert_eq!(six(macaddr_from_text(given)), "unanswered");
    assert_eq!(
        six(macaddr_from_text(TextValue::Value(
            "0x1:1:2:3:4:5".to_owned()
        ))),
        "01:01:02:03:04:05"
    );
}
