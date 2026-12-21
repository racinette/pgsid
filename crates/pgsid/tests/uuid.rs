use bytes::BytesMut;
use pgsid::evaluator::checkruntime::UuidValue;
use pgsid::Uuid;
use postgres_types::{FromSql, ToSql, Type};

const SAMPLE: &str = "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11";
const SAMPLE_BYTES: [u8; 16] = [
    0xa0, 0xee, 0xbc, 0x99, 0x9c, 0x0b, 0x4e, 0xf8, 0xbb, 0x6d, 0x6b, 0xb9, 0xbd, 0x38, 0x0a, 0x11,
];

fn refused(result: Result<Uuid, pgsid::SqlError>) -> String {
    match result {
        Ok(value) => format!("ok {value}"),
        Err(error) => format!("{} {}", error.code(), error.message()),
    }
}

// Each answer is PostgreSQL 18.1's for the same text read as a uuid parameter.
#[test]
fn text_is_read_as_the_server_reads_it() {
    for text in [
        SAMPLE,
        "A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11",
        "a0eebc999c0b4ef8bb6d6bb9bd380a11",
        "{a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11}",
        "a0ee-bc99-9c0b-4ef8-bb6d-6bb9-bd38-0a11",
        "a0eebc99-9c0b4ef8-bb6d6bb9-bd380a11",
    ] {
        assert_eq!(refused(Uuid::parse(text)), format!("ok {SAMPLE}"), "{text}");
        assert_eq!(text.parse::<Uuid>().unwrap().to_string(), SAMPLE);
    }
    for text in [
        "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a1",
        "{a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11",
        "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11}",
        " a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11",
        "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11-",
        "a-0eebc999c0b4ef8bb6d6bb9bd380a11",
        "",
    ] {
        assert_eq!(
            refused(Uuid::parse(text)),
            format!("22P02 invalid input syntax for type uuid: \"{text}\""),
        );
    }
    // The server refuses a NUL as it converts the parameter's text, before uuid input reads it.
    assert_eq!(
        refused(Uuid::parse("a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a1\0")),
        "22021 invalid byte sequence for encoding \"UTF8\": 0x00",
    );
}

#[test]
#[should_panic]
fn unwrap_panics_on_refused_text() {
    Uuid::parse("not a uuid").unwrap();
}

#[test]
fn bytes_are_read_as_the_server_receives_them() {
    let value = Uuid::from_bytes(SAMPLE_BYTES);
    assert_eq!(value.to_string(), SAMPLE);
    assert_eq!(value.to_bytes(), SAMPLE_BYTES);
    assert_eq!(Uuid::from(SAMPLE_BYTES), value);
    assert_eq!(Uuid::try_from(&SAMPLE_BYTES[..]).unwrap(), value);
    let mut copy = value.to_bytes();
    copy[0] = 0;
    assert_ne!(copy, value.to_bytes());
    assert_eq!(value.to_string(), SAMPLE);
    for length in [15, 0] {
        assert_eq!(
            refused(Uuid::try_from(&[0u8; 17][..length])),
            "08P01 insufficient data left in message",
        );
    }
    assert_eq!(
        refused(Uuid::try_from(&[0u8; 17][..])),
        "22P03 invalid message format"
    );
    for (text, byte) in [
        ("00000000-0000-0000-0000-000000000000", 0u8),
        ("ffffffff-ffff-ffff-ffff-ffffffffffff", 0xff),
    ] {
        let value = Uuid::parse(text).unwrap();
        assert_eq!(value.to_bytes(), [byte; 16]);
        assert_eq!(Uuid::from_bytes([byte; 16]).to_string(), text);
    }
}

#[test]
fn version_is_read_as_uuid_extract_version_reads_it() {
    for (text, version) in [
        ("00000000-0000-0000-0000-000000000000", None),
        ("ffffffff-ffff-ffff-ffff-ffffffffffff", None),
        (SAMPLE, Some(4)),
        ("a0eebc99-9c0b-4ef8-3b6d-6bb9bd380a11", None),
        ("a0eebc99-9c0b-fef8-bb6d-6bb9bd380a11", Some(15)),
        ("018f4e9c-7a3b-7000-8000-000000000000", Some(7)),
        ("c232ab00-9414-11ec-b3c8-9f6bdeced846", Some(1)),
        ("00000000-0000-1000-8000-000000000000", Some(1)),
        ("ffffffff-ffff-7fff-bfff-ffffffffffff", Some(7)),
        ("ffffffff-ffff-1fff-bfff-ffffffffffff", Some(1)),
    ] {
        assert_eq!(Uuid::parse(text).unwrap().version(), version, "{text}");
    }
}

#[test]
fn generated_values_have_their_version_and_order() {
    let mut seen = std::collections::BTreeSet::new();
    for _ in 0..1000 {
        let value = Uuid::v4();
        assert_eq!(value.version(), Some(4));
        assert!(seen.insert(value.to_bytes()));
    }
    let mut last = Uuid::v7().to_bytes();
    for _ in 0..2000 {
        let next = Uuid::v7();
        assert_eq!(next.version(), Some(7));
        assert!(next.to_bytes() > last);
        last = next.to_bytes();
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64;
    let mut stamp = [0u8; 8];
    stamp[2..].copy_from_slice(&Uuid::v7().to_bytes()[..6]);
    assert!(u64::from_be_bytes(stamp).abs_diff(now) < 1000);
}

#[test]
fn sixteen_bytes_cross_the_wire_unchanged() {
    for bytes in [[0u8; 16], [0xff; 16], SAMPLE_BYTES] {
        let value = Uuid::from_bytes(bytes);
        let mut wire = BytesMut::new();
        value.to_sql_checked(&Type::UUID, &mut wire).unwrap();
        assert_eq!(&wire[..], &bytes[..]);
        assert_eq!(Uuid::from_sql(&Type::UUID, &wire).unwrap(), value);
    }
    assert!(Uuid::from_sql(&Type::UUID, &[0; 15]).is_err());
    assert!(Uuid::from_sql(&Type::UUID, &[0; 17]).is_err());
    assert!(!<Uuid as ToSql>::accepts(&Type::TEXT));
}

#[test]
fn wraps_hold_the_payload_and_unwraps_give_it_back() {
    let value = Uuid::parse(SAMPLE).unwrap();
    let wrapped = pgsid::wrap::uuid(&value);
    let UuidValue::Value(payload) = wrapped.clone() else {
        panic!("a wrapped uuid is a value")
    };
    assert!(
        wrapped
            == pgsid::evaluator::checkruntime::uuid_from_text(
                pgsid::evaluator::checkruntime::make_text_value(SAMPLE)
            )
    );
    assert_eq!(pgsid::unwrap::uuid(payload), value);
}

#[cfg(feature = "uuid")]
#[test]
fn converts_to_and_from_the_uuid_crate() {
    for text in [
        SAMPLE,
        "00000000-0000-0000-0000-000000000000",
        "ffffffff-ffff-ffff-ffff-ffffffffffff",
    ] {
        let value = Uuid::parse(text).unwrap();
        let other = ::uuid::Uuid::from(value);
        assert_eq!(other.to_string(), text);
        assert_eq!(Uuid::from(other), value);
    }
}
