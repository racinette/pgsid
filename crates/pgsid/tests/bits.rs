use std::collections::HashSet;

use bytes::BytesMut;
use pgsid::{Bit, SqlError, Varbit};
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
    for (text, want) in [
        ("", "ok "),
        ("101", "ok 101"),
        ("B101", "ok 101"),
        ("x1F", "ok 00011111"),
        ("102", "22P02 \"2\" is not a valid binary digit"),
        ("xg", "22P02 \"g\" is not a valid hexadecimal digit"),
        (
            "1\0",
            "22021 invalid byte sequence for encoding \"UTF8\": 0x00",
        ),
    ] {
        assert_eq!(shown(Bit::parse(text)), want);
        assert_eq!(shown(text.parse::<Varbit>()), want);
    }
}

#[test]
fn bits_are_read_by_their_position() {
    let bools = [true, false, true, true, false, false, false, false, true];
    let value = Bit::from_bools(&bools).unwrap();
    assert_eq!(value.to_string(), "101100001");
    assert_eq!((value.len(), value.is_empty()), (9, false));
    assert_eq!(value.to_bools(), bools);
    assert_eq!(
        (value.get(0), value.get(1), value.get(8), value.get(9)),
        (Some(true), Some(false), Some(true), None)
    );
    assert_eq!(value.to_varbit(), Varbit::from_bools(&bools).unwrap());
    assert_eq!(Bit::from(Varbit::from(value.clone())), value);
    assert_eq!(value.to_varbit().to_bit(), value);
    assert!(Varbit::from_bools(&[]).unwrap().is_empty());
    assert_eq!(format!("{value:?}"), "Bit(101100001)");
}

#[test]
fn the_order_is_the_servers() {
    let ordered = [
        "",
        "0",
        "00",
        "00000000",
        "000000001",
        "01",
        "1",
        "10",
        "100000000",
        "11",
    ];
    let mut values: Vec<Varbit> = ordered
        .iter()
        .rev()
        .map(|text| Varbit::parse(text).unwrap())
        .collect();
    values.sort();
    assert_eq!(
        values.iter().map(Varbit::to_string).collect::<Vec<_>>(),
        ordered
    );
    assert_eq!(
        values
            .iter()
            .chain(&values)
            .cloned()
            .collect::<HashSet<_>>()
            .len(),
        ordered.len()
    );
    assert_eq!(
        values.iter().map(Varbit::key).collect::<HashSet<_>>().len(),
        ordered.len()
    );
}

#[test]
fn the_wire_form_is_the_servers() {
    let raw = [0, 0, 0, 9, 0b1011_0000, 0x80];
    let value = Bit::parse("101100001").unwrap();
    let mut out = BytesMut::new();
    value.to_sql(&Type::BIT, &mut out).unwrap();
    assert_eq!(out[..], raw);
    assert_eq!(Bit::from_sql(&Type::BIT, &raw).unwrap(), value);
    // The bits past the last are cleared, whatever a sender left in them.
    assert_eq!(
        Varbit::from_sql(&Type::VARBIT, &[0, 0, 0, 3, 0xff]).unwrap(),
        Varbit::parse("111").unwrap()
    );
    for raw in [
        &[][..],
        &[0, 0, 0, 1],
        &[0, 0, 0, 1, 0, 0],
        &[255, 255, 255, 255],
    ] {
        assert!(Bit::from_sql(&Type::BIT, raw).is_err());
    }
    assert!(<Bit as FromSql>::accepts(&Type::BIT) && !<Bit as FromSql>::accepts(&Type::VARBIT));
}

#[test]
fn json_is_the_text() {
    let value = Bit::parse("101").unwrap();
    assert_eq!(serde_json::to_string(&value).unwrap(), "\"101\"");
    assert_eq!(serde_json::from_str::<Bit>("\"b101\"").unwrap(), value);
    assert!(serde_json::from_str::<Bit>("\"2\"").is_err());
}
