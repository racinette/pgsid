use std::collections::HashSet;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

use bytes::BytesMut;
use pgsid::{Cidr, Inet, SqlError};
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
        ("192.168.1.5/24", "ok 192.168.1.5/24"),
        ("192.168.1.5/32", "ok 192.168.1.5"),
        ("2001:DB8::1", "ok 2001:db8::1"),
        ("::ffff:1.2.3.4/120", "ok ::ffff:1.2.3.4/120"),
        ("10.1", "22P02 invalid input syntax for type inet: \"10.1\""),
        (
            "1.2.3.4\0",
            "22021 invalid byte sequence for encoding \"UTF8\": 0x00",
        ),
    ] {
        assert_eq!(shown(Inet::parse(text)), want);
        assert_eq!(shown(text.parse::<Inet>()), want);
    }
    for (text, want) in [
        ("10", "ok 10.0.0.0/8"),
        ("192.168.1", "ok 192.168.1.0/24"),
        ("1.2.3.4", "ok 1.2.3.4/32"),
        (
            "192.168.1.5/24",
            "22P02 invalid cidr value: \"192.168.1.5/24\"",
        ),
    ] {
        assert_eq!(shown(Cidr::parse(text)), want);
        assert_eq!(shown(text.parse::<Cidr>()), want);
    }
}

#[test]
fn bytes_and_a_prefix_make_an_address() {
    let inet = Inet::of(&[192, 168, 1, 5], 24).unwrap();
    assert_eq!(inet.to_string(), "192.168.1.5/24");
    assert_eq!((inet.family(), inet.prefix()), (4, 24));
    assert_eq!(inet.to_bytes(), [192, 168, 1, 5]);
    assert_eq!(inet.address(), IpAddr::V4(Ipv4Addr::new(192, 168, 1, 5)));
    let six = Inet::of(&[0; 16], 64).unwrap();
    assert_eq!(
        (six.family(), six.prefix(), six.to_bytes().len()),
        (6, 64, 16)
    );
    assert_eq!(
        shown(Inet::of(&[1, 2, 3, 4], 33)),
        "22P03 invalid bits in external \"inet\" value"
    );
    assert_eq!(
        shown(Cidr::of(&[1, 2, 3], 8)),
        "22P03 invalid length in external \"cidr\" value"
    );
    assert_eq!(
        shown(Cidr::of(&[1, 2, 3, 4], 8)),
        "22P03 invalid external \"cidr\" value"
    );
}

#[test]
fn a_cidr_is_the_network_of_an_inet() {
    let cidr = Cidr::from_inet(Inet::parse("192.168.1.5/24").unwrap());
    assert_eq!(cidr.to_string(), "192.168.1.0/24");
    assert_eq!(Inet::from(cidr), cidr.to_inet());
    let full = Cidr::parse("1.2.3.4").unwrap();
    assert_eq!(full.to_string(), "1.2.3.4/32");
    assert_eq!(full.key(), full.to_inet().key());
    assert_eq!(
        format!("{full:?} {:?}", full.to_inet()),
        "Cidr(1.2.3.4/32) Inet(1.2.3.4)"
    );
}

#[test]
fn standard_addresses_convert() {
    let address = Ipv4Addr::new(10, 0, 0, 1);
    assert_eq!(Inet::from(address).to_string(), "10.0.0.1");
    assert_eq!(Cidr::from(IpAddr::V4(address)).to_string(), "10.0.0.1/32");
    assert_eq!(Inet::from(Ipv6Addr::LOCALHOST).to_string(), "::1");
    assert_eq!(
        Cidr::from(Ipv6Addr::LOCALHOST).address(),
        IpAddr::V6(Ipv6Addr::LOCALHOST)
    );
}

#[test]
fn the_order_is_the_servers() {
    let ordered = [
        "0.0.0.0/0",
        "10.0.0.0/8",
        "10.0.0.1/8",
        "10.0.0.0/9",
        "10.0.0.1",
        "11.0.0.0/8",
        "192.168.1.5/24",
        "::/0",
        "::1",
        "2001:db8::/32",
    ];
    let mut values: Vec<Inet> = ordered
        .iter()
        .rev()
        .map(|text| Inet::parse(text).unwrap())
        .collect();
    values.sort();
    assert_eq!(
        values.iter().map(Inet::to_string).collect::<Vec<_>>(),
        ordered
    );
    let set: HashSet<Inet> = values.iter().chain(&values).copied().collect();
    assert_eq!(set.len(), ordered.len());
    assert!(Cidr::parse("10/8").unwrap() < Cidr::parse("10/9").unwrap());
}

#[test]
fn the_wire_form_is_the_servers() {
    for (text, raw) in [
        ("192.168.1.0/24", vec![2, 24, 0, 4, 192, 168, 1, 0]),
        (
            "::1",
            vec![
                3, 128, 0, 16, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1,
            ],
        ),
    ] {
        let mut out = BytesMut::new();
        let inet = Inet::parse(text).unwrap();
        inet.to_sql(&Type::INET, &mut out).unwrap();
        assert_eq!(out, raw);
        assert_eq!(Inet::from_sql(&Type::INET, &raw).unwrap(), inet);
        let mut raw = raw;
        raw[2] = 1;
        let cidr = Cidr::from_sql(&Type::CIDR, &raw).unwrap();
        let mut out = BytesMut::new();
        cidr.to_sql(&Type::CIDR, &mut out).unwrap();
        assert_eq!(out, raw);
    }
    for raw in [
        &[][..],
        &[2, 33, 0, 4, 1, 2, 3, 4],
        &[3, 8, 0, 4, 1, 2, 3, 4],
        &[2, 8, 0, 4, 1],
    ] {
        assert!(Inet::from_sql(&Type::INET, raw).is_err());
    }
}

#[test]
fn json_is_the_text() {
    let cidr = Cidr::parse("10/8").unwrap();
    assert_eq!(serde_json::to_string(&cidr).unwrap(), "\"10.0.0.0/8\"");
    assert_eq!(serde_json::from_str::<Cidr>("\"10\"").unwrap(), cidr);
    assert!(serde_json::from_str::<Inet>("\"x\"").is_err());
}
