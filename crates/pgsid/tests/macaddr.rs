use std::collections::HashSet;

use bytes::BytesMut;
use pgsid::{Macaddr, Macaddr8, SqlError};
use postgres_types::{FromSql, ToSql, Type};

fn shown<T: ToString>(result: Result<T, SqlError>) -> String {
    match result {
        Ok(value) => format!("ok {}", value.to_string()),
        Err(error) => format!("{} {}", error.code(), error.message()),
    }
}

// Each answer is PostgreSQL 18.1's for the same text read as a parameter.
#[test]
fn text_is_read_as_the_server_reads_it() {
    let long = format!("{}08:00:2b:01:02:03", " ".repeat(300));
    for (text, want) in [
        ("08:00:2b:01:02:03", "ok 08:00:2b:01:02:03"),
        ("08002B-010203", "ok 08:00:2b:01:02:03"),
        (&long, "ok 08:00:2b:01:02:03"),
        ("x", "22P02 invalid input syntax for type macaddr: \"x\""),
        (
            "300:0:0:0:0:0",
            "22003 invalid octet value in \"macaddr\" value: \"300:0:0:0:0:0\"",
        ),
        (
            "1\0",
            "22021 invalid byte sequence for encoding \"UTF8\": 0x00",
        ),
    ] {
        assert_eq!(shown(Macaddr::parse(text)), want);
        assert_eq!(shown(text.parse::<Macaddr>()), want);
    }
    for (text, want) in [
        ("08:00:2b:01:02:03:04:05", "ok 08:00:2b:01:02:03:04:05"),
        ("08:00:2b:01:02:03", "ok 08:00:2b:ff:fe:01:02:03"),
        ("x", "22P02 invalid input syntax for type macaddr8: \"x\""),
    ] {
        assert_eq!(shown(Macaddr8::parse(text)), want);
        assert_eq!(shown(text.parse::<Macaddr8>()), want);
    }
}

#[test]
#[should_panic(expected = "pgsid: macaddr is unanswered: The server's C library")]
fn a_prefix_without_digits_is_unanswered() {
    let _ = Macaddr::parse("0x:1:2:3:4:5");
}

#[test]
fn bytes_make_an_address() {
    let six = [8, 0, 0x2b, 1, 2, 3];
    assert_eq!(Macaddr::from(six).to_string(), "08:00:2b:01:02:03");
    assert_eq!(Macaddr::from_bytes(six).to_bytes(), six);
    assert_eq!(
        Macaddr::try_from(&six[..]).unwrap(),
        Macaddr::from_bytes(six)
    );
    assert_eq!(
        shown(Macaddr::try_from(&six[..5])),
        "08P01 no data left in message"
    );
    assert_eq!(
        shown(Macaddr::try_from(&[0; 7][..])),
        "22P03 invalid message format"
    );
    let eight = [1, 2, 3, 4, 5, 6, 7, 8];
    assert_eq!(Macaddr8::from(eight).to_bytes(), eight);
    assert_eq!(
        shown(Macaddr8::try_from(&six[..])),
        "ok 08:00:2b:ff:fe:01:02:03"
    );
    assert_eq!(
        shown(Macaddr8::try_from(&[0; 9][..])),
        "22P03 invalid message format"
    );
    assert_eq!(
        format!("{:?}", Macaddr::from(six)),
        "Macaddr(08:00:2b:01:02:03)"
    );
}

#[test]
fn the_order_is_of_the_bytes() {
    let values: Vec<Macaddr> = [
        [0, 0, 0, 0, 0, 255],
        [0, 0, 0, 0, 1, 0],
        [0, 1, 0, 0, 0, 0],
        [255, 0, 0, 0, 0, 0],
    ]
    .map(Macaddr::from_bytes)
    .to_vec();
    assert!(values.windows(2).all(|pair| pair[0] < pair[1]));
    assert_eq!(
        values
            .iter()
            .chain(&values)
            .copied()
            .collect::<HashSet<_>>()
            .len(),
        4
    );
    assert!(
        Macaddr8::from_bytes([0, 0, 0, 0, 0, 0, 0, 1])
            < Macaddr8::from_bytes([255, 0, 0, 0, 0, 0, 0, 0])
    );
}

#[test]
fn the_wire_form_is_the_bytes() {
    let value = Macaddr::from_bytes([1, 2, 3, 4, 5, 6]);
    let mut out = BytesMut::new();
    value.to_sql(&Type::MACADDR, &mut out).unwrap();
    assert_eq!(out[..], [1, 2, 3, 4, 5, 6]);
    assert_eq!(Macaddr::from_sql(&Type::MACADDR, &out).unwrap(), value);
    assert!(Macaddr8::from_sql(&Type::MACADDR8, &out).is_err());
}

#[test]
fn json_is_the_text() {
    let value = Macaddr8::from_bytes([0; 8]);
    let text = serde_json::to_string(&value).unwrap();
    assert_eq!(text, "\"00:00:00:00:00:00:00:00\"");
    assert_eq!(serde_json::from_str::<Macaddr8>(&text).unwrap(), value);
    assert!(serde_json::from_str::<Macaddr>("\"x\"").is_err());
}
