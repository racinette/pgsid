use std::collections::HashSet;

use bytes::BytesMut;
use pgsid::Money;
use postgres_types::{FromSql, ToSql, Type};

#[test]
fn an_amount_is_its_count() {
    for (units, text) in [
        (0, "0"),
        (123450, "123450"),
        (-1, "-1"),
        (i64::MAX, "9223372036854775807"),
        (i64::MIN, "-9223372036854775808"),
    ] {
        let value = Money::new(units);
        assert_eq!(
            (
                value.units(),
                value.to_string().as_str(),
                value.key().as_str()
            ),
            (units, text, text)
        );
        let json = serde_json::to_string(&value).unwrap();
        assert_eq!(json, format!("\"{text}\""));
        assert_eq!(serde_json::from_str::<Money>(&json).unwrap(), value);
        let mut sent = BytesMut::new();
        value.to_sql(&Type::MONEY, &mut sent).unwrap();
        assert_eq!(&sent[..], units.to_be_bytes());
        assert_eq!(Money::from_sql(&Type::MONEY, &sent).unwrap(), value);
    }
    assert!(serde_json::from_str::<Money>("\"9223372036854775808\"").is_err());
    assert!(serde_json::from_str::<Money>("\"1.5\"").is_err());
    assert!(Money::from_sql(&Type::MONEY, &[0; 7]).is_err());
}

#[test]
fn amounts_compare_by_their_counts() {
    assert!(Money::new(-1) < Money::new(1));
    assert_eq!(
        HashSet::from([Money::new(100), Money::new(100), Money::new(1)]).len(),
        2
    );
}
