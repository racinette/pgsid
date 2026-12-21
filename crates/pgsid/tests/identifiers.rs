use bytes::BytesMut;
use pgsid::evaluator::checkruntime::TextValue;
use pgsid::{Cid, Oid, Xid, Xid8};
use postgres_types::{FromSql, ToSql, Type};

fn round_trip<T: ToSql + for<'a> FromSql<'a> + PartialEq + std::fmt::Debug>(
    value: T,
    ty: Type,
) -> Vec<u8> {
    let mut wire = BytesMut::new();
    value.to_sql_checked(&ty, &mut wire).unwrap();
    assert_eq!(T::from_sql(&ty, &wire).unwrap(), value);
    wire.to_vec()
}

#[test]
fn identifiers_cross_the_wire_unchanged_at_their_bounds() {
    for number in [0u32, 2147483648, 4294967295] {
        assert_eq!(
            round_trip(Oid::new(number), Type::OID),
            number.to_be_bytes()
        );
        assert_eq!(
            round_trip(Xid::new(number), Type::XID),
            number.to_be_bytes()
        );
        assert_eq!(
            round_trip(Cid::new(number), Type::CID),
            number.to_be_bytes()
        );
    }
    for number in [0u64, 9223372036854775808, 18446744073709551615] {
        assert_eq!(
            round_trip(Xid8::new(number), Type::XID8),
            number.to_be_bytes()
        );
    }
    assert!(!<Oid as ToSql>::accepts(&Type::XID));
    assert!(!<Xid as FromSql>::accepts(&Type::CID));
}

#[test]
fn identifiers_give_their_number_and_print_it_as_the_server_does() {
    assert_eq!(Oid::new(4294967295).to_u32(), 4294967295);
    assert_eq!(u32::from(Xid::from(7)), 7);
    assert_eq!(Cid::new(3).to_string(), "3");
    assert_eq!(Xid8::new(u64::MAX).to_string(), "18446744073709551615");
    assert_eq!(u64::from(Xid8::new(5)), 5);
}

#[test]
fn wraps_convert_and_the_text_wrap_refuses_a_nul() {
    use pgsid::evaluator::checkruntime::{Float4Value, Float8Value, OidValue, Xid8Value};
    assert!(matches!(
        pgsid::wrap::oid(&Oid::new(4294967295)),
        OidValue::Value(4294967295)
    ));
    assert!(matches!(
        pgsid::wrap::xid8(&Xid8::new(u64::MAX)),
        Xid8Value::Value(-1)
    ));
    assert_eq!(pgsid::unwrap::xid8(-1), Xid8::new(u64::MAX));
    assert_eq!(pgsid::unwrap::oid(4294967295), Oid::new(4294967295));
    assert_eq!(pgsid::unwrap::int2(-32768), -32768i16);
    match pgsid::wrap::float4(&-0.0) {
        Float4Value::Value(bits) => {
            assert_eq!(pgsid::unwrap::float4(bits).to_bits(), (-0.0f32).to_bits())
        }
        _ => panic!("float4 wrap"),
    }
    match pgsid::wrap::float8(&f64::NAN) {
        Float8Value::Value(bits) => assert!(pgsid::unwrap::float8(bits).is_nan()),
        _ => panic!("float8 wrap"),
    }
    for refused in [pgsid::wrap::text("a\0b"), pgsid::wrap::name("\0")] {
        match refused {
            TextValue::Error(error) => {
                assert_eq!(error.state, 3452617);
                assert_eq!(
                    error.message,
                    "invalid byte sequence for encoding \"UTF8\": 0x00"
                );
            }
            _ => panic!("a NUL was not refused"),
        }
    }
    assert!(matches!(pgsid::wrap::text("é"), TextValue::Value(text) if text == "é"));
}
