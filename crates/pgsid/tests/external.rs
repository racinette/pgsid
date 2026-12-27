//! Types nothing is known of: what the server sent is held and sent back unchanged, alone and in containers.

use bytes::BytesMut;
use pgsid::composite::{FieldType, Held};
use pgsid::{composite_type, external_type, Composite, PgArray, PgNodeTree, Range};
use postgres_types::{Field, FromSql, IsNull, Kind, ToSql, Type};

#[derive(Clone, Debug)]
struct Label(pgsid::external::Held);
external_type!(Label, "ext", "label", ':');

#[derive(Clone)]
struct Tagged {
    held: Held,
    n: Option<i32>,
    label: Option<Label>,
}
composite_type!(Tagged, "app", "tagged", held, none, opaque, [(n, FieldType::new("n")), (label, FieldType::new("label"))]);

fn named(name: &str, kind: Kind, schema: &str) -> Type {
    Type::new(name.to_owned(), 90_000, kind, schema.to_owned())
}
fn label() -> Type {
    named("label", Kind::Simple, "ext")
}
fn sent<T: ToSql>(value: &T, ty: &Type) -> Vec<u8> {
    let mut out = BytesMut::new();
    assert!(matches!(value.to_sql(ty, &mut out), Ok(IsNull::No)));
    out.to_vec()
}
fn read(raw: &[u8]) -> Label {
    Label::from_sql(&label(), raw).unwrap()
}

#[test]
fn holds_the_bytes_the_server_sent() {
    let value = read(b"\x01a.b");
    assert_eq!(value.as_bytes(), b"\x01a.b");
    assert_eq!(sent(&value, &label()), b"\x01a.b");
    assert!(value.is_identical(&read(b"\x01a.b")));
    assert!(!value.is_identical(&read(b"\x01A.b")));
    assert_eq!(format!("{value:?}"), "Label(\\x01612e62)");
}

#[test]
fn accepts_its_own_type_alone() {
    assert!(<Label as FromSql>::accepts(&label()) && <Label as ToSql>::accepts(&label()));
    for other in [named("label", Kind::Simple, "public"), named("mark", Kind::Simple, "ext"), Type::TEXT] {
        assert!(!<Label as FromSql>::accepts(&other) && !<Label as ToSql>::accepts(&other));
    }
    assert!(<PgNodeTree as FromSql>::accepts(&Type::PG_NODE_TREE));
}

#[test]
fn is_held_in_containers() {
    let list = PgArray::<_, 1>::new(vec![Some(read(b"a")), None]).unwrap();
    let ty = named("_label", Kind::Array(label()), "ext");
    let raw = sent(&list, &ty);
    let back = PgArray::<Label, 1>::from_sql(&ty, &raw).unwrap();
    assert!(back.is_identical(&list));
    assert_eq!(format!("{back:?}"), "PgArray({\"\\\\x61\":NULL})");
    let ty = named("tagged", Kind::Composite(vec![Field::new("n".to_owned(), Type::INT4), Field::new("label".to_owned(), label())]), "app");
    let value = Tagged { held: Held::new(), n: Some(1), label: Some(read(b"a")) };
    let back = Tagged::from_sql(&ty, &sent(&value, &ty)).unwrap();
    assert!(back.is_identical(&value));
    assert_eq!(format!("{back:?}"), "Tagged(1,\"\\\\x61\")");
}

#[test]
fn prints_what_has_a_text() {
    fn printed<T: std::fmt::Display + pgsid::PrintedElement>(value: &T) -> String {
        value.to_string()
    }
    let range: Range<i32, _> = "[1,3)".parse::<pgsid::Int4Range>().unwrap();
    assert_eq!(printed(&range), "[1,3)");
}
