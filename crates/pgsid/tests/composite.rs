//! Composites: what a generated type is of its fields, how one is read from the server's bytes and sent, and
//! what refuses bytes of other fields.

use std::panic::{catch_unwind, AssertUnwindSafe};

use bytes::BytesMut;
use pgsid::composite::{FieldType, Held};
use pgsid::element::TextKind;
use pgsid::{
    composite_type, CarriesSettings, Collation, Composite, DefaultCollation, EqualComposite, Numeric, PgArray, Point,
    ServerEncoding, Settings, SqlError,
};
use postgres_types::{Field, FromSql, Kind, ToSql, Type};

#[derive(Clone)]
struct Address {
    held: Held,
    street: Option<String>,
    zip: Option<String>,
}
composite_type!(Address, "app", "address", held, ordered, settings, [
    (street, FieldType::text("street", TextKind::Varchar, Collation::DEFAULT).modified(7)),
    (zip, FieldType::text("zip", TextKind::Bpchar, Collation::C))
]);

#[derive(Clone)]
struct Place {
    held: Held,
    home: Option<Address>,
    sums: Option<PgArray<Numeric, 1>>,
}
composite_type!(Place, "app", "place", held, equal, settings, [
    (home, FieldType::new("home")),
    (sums, FieldType::new("sums").modified(327_686))
]);

#[derive(Clone)]
struct Spot {
    held: Held,
    at: Option<Point>,
}
composite_type!(Spot, "app", "spot", held, none, settled, [(at, FieldType::new("at"))]);

fn settings() -> Settings {
    Settings {
        server_encoding: Some(ServerEncoding::Utf8),
        default_collation: Some(DefaultCollation::C),
        array_nulls: Some(pgsid::ArrayNulls::new(true)),
        ..Settings::default()
    }
}
fn address(settings: &Settings, street: Option<&str>, zip: Option<&str>) -> Result<Address, SqlError> {
    let (street, zip) = (street.map(str::to_owned), zip.map(str::to_owned));
    pgsid::composite::checked(settings, Address { held: Held::new(), street, zip })
}
fn code<T: std::fmt::Debug>(made: Result<T, SqlError>) -> String {
    made.unwrap_err().code().to_owned()
}
fn panicked<T>(call: impl FnOnce() -> T) -> String {
    let caught = catch_unwind(AssertUnwindSafe(call)).err().expect("the call did not panic");
    *caught.downcast::<String>().unwrap()
}

fn of(name: &str, fields: Vec<(&str, Type)>) -> Type {
    let fields = fields.into_iter().map(|(name, ty)| Field::new(name.to_owned(), ty)).collect();
    Type::new(name.to_owned(), 70_001, Kind::Composite(fields), "app".to_owned())
}
fn address_type() -> Type {
    of("address", vec![("street", Type::VARCHAR), ("zip", Type::BPCHAR)])
}
fn sent(value: &impl ToSql, ty: &Type) -> Vec<u8> {
    let mut out = BytesMut::new();
    value.to_sql(ty, &mut out).unwrap();
    out.to_vec()
}
fn refused(ty: &Type, raw: &[u8]) -> String {
    Address::from_sql(ty, raw).unwrap_err().to_string()
}

#[test]
fn a_field_is_held_under_its_modifier() {
    let settings = &settings();
    let home = address(settings, Some("abc  "), Some("a \"b\"")).unwrap();
    assert_eq!(home.to_string(), "(abc,\"a \"\"b\"\"\")");
    assert_eq!(format!("{home:?}"), format!("Address{home}"));
    assert_eq!(code(address(settings, Some("abcd"), None)), "22001");
    assert_eq!(code(address(settings, Some("a\0"), None)), "22021");
    let sums = Some(PgArray::new(vec![Some("1.005".parse().unwrap()), None]).unwrap());
    let place = pgsid::composite::checked(settings, Place { held: Held::new(), home: Some(home), sums }).unwrap();
    assert_eq!(place.sums.as_ref().unwrap().to_string(), "{1.01,NULL}");
    assert_eq!(Place::parse(settings, &place.to_string()).unwrap(), place);
    assert_eq!(code(Place::parse(settings, "(,{1000})")), "22003");
    assert!(panicked(|| address(&Settings::default(), None, None)).contains("waits on serverEncoding"));
}

#[test]
fn null_is_equal_to_null_and_follows_every_value() {
    let of = |street, zip| address(&settings(), street, zip).unwrap();
    assert_eq!(of(None, None), of(None, None));
    assert!(of(None, None) > of(Some("z"), None) && of(Some("a"), None) > of(Some("a"), Some("z")));
    // The spaces that end a value of bpchar are no part of it.
    let (padded, bare) = (of(None, Some("a  ")), of(None, Some("a")));
    assert!(padded == bare && !padded.is_identical(&bare) && padded.key() == bare.key());
    assert_eq!(of(Some(""), None).key(), "(\"\",)");
    let spot = |x| pgsid::composite::made(Spot { held: Held::new(), at: Some(Point::new(x, 0.0)) });
    assert!(spot(0.0).is_identical(&spot(0.0)) && !spot(0.0).is_identical(&spot(-0.0)));
    assert_eq!("(\"(1,0)\")".parse::<Spot>().unwrap().at.unwrap().to_string(), "(1,0)");
}

#[test]
fn a_value_read_carries_the_settings_once() {
    let settings = &settings();
    let made = address(settings, Some("a"), None).unwrap();
    let read = || Address::from_sql(&address_type(), &sent(&made, &address_type())).unwrap();
    let after = address(settings, Some("b"), None).unwrap();
    assert!(panicked(|| read() < read_other(&after)).contains("waits on defaultCollation"));
    let mut carried = read();
    carried.carry_settings(settings);
    assert!(carried < after && carried.is_identical(&made));
    // One value's own answer is enough where the other has none.
    assert!(read() < after);
    let latin1 = Settings { server_encoding: Some(ServerEncoding::Latin1), ..Settings::default() };
    carried = read();
    carried.carry_settings(&latin1);
    assert!(panicked(|| carried == made).contains("two server encodings"));
}
fn read_other(value: &Address) -> Address {
    Address::from_sql(&address_type(), &sent(value, &address_type())).unwrap()
}

#[test]
fn bytes_of_other_fields_are_refused() {
    let ty = address_type();
    let raw = sent(&address(&settings(), Some("ab"), None).unwrap(), &ty);
    assert_eq!(raw, [&[0, 0, 0, 2, 0, 0, 4, 19, 0, 0, 0, 2][..], b"ab", &[0, 0, 4, 18, 255, 255, 255, 255]].concat());
    assert!(Address::from_sql(&ty, &raw).unwrap().zip.is_none());
    for end in 0..raw.len() {
        assert_eq!(refused(&ty, &raw[..end]), "a composite's value is cut short");
    }
    assert_eq!(refused(&ty, &[&raw[..], &[0]].concat()), "bytes follow a composite's fields");
    let changed = |at: usize, byte: u8| {
        let mut raw = raw.clone();
        raw[at] = byte;
        refused(&ty, &raw)
    };
    assert_eq!(changed(3, 3), "the server sent app.address of 3 fields, and the generated type has 2");
    assert_eq!(changed(7, 25), "the field street of app.address is of the type 1049, and not 1043");
    for (fields, given) in [
        (vec![("street", Type::VARCHAR), ("zip", Type::BPCHAR), ("city", Type::TEXT)], "(street, zip, city)"),
        (vec![("street", Type::VARCHAR)], "(street)"),
        (vec![("zip", Type::BPCHAR), ("street", Type::VARCHAR)], "(zip, street)"),
    ] {
        let ty = of("address", fields);
        let words = format!("app.address has the fields {given} on the server and (street, zip) in the code generated for it");
        assert_eq!(refused(&ty, &raw), words);
        let value = address(&settings(), None, None).unwrap();
        assert_eq!(value.to_sql(&ty, &mut BytesMut::new()).err().unwrap().to_string(), words);
        let array = Type::new("_address".to_owned(), 70_002, Kind::Array(ty), "app".to_owned());
        let empty = PgArray::<Address, 1>::from_sql(&array, &[0; 12]).unwrap_err();
        assert_eq!(empty.to_string(), words);
    }
    let ty = of("address", vec![("street", Type::INT4), ("zip", Type::BPCHAR)]);
    let value = address(&settings(), None, None).unwrap();
    let error = value.to_sql(&ty, &mut BytesMut::new()).err().unwrap().to_string();
    assert_eq!(error, "the field street of app.address is of the type int4, which its generated type does not hold");
    assert!(<Address as ToSql>::accepts(&ty) && !<Address as ToSql>::accepts(&of("other", Vec::new())));
}
