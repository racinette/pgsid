use std::collections::{BTreeMap, HashSet};
use std::panic::{catch_unwind, AssertUnwindSafe};

use bytes::BytesMut;
use pgsid::evaluator::checkruntime::{JsonValue, JsonbValue};
use pgsid::{CarriesSettings, DefaultCollation, Json, Jsonb, ServerEncoding, Settings, SqlError};
use postgres_types::{FromSql, ToSql, Type};

fn settings(encoding: ServerEncoding) -> Settings {
    Settings { server_encoding: Some(encoding), ..Default::default() }
}
fn utf8() -> Settings {
    settings(ServerEncoding::Utf8)
}
fn json(text: &str) -> Json {
    Json::parse(&utf8(), text).unwrap()
}
fn jsonb(text: &str) -> Jsonb {
    Jsonb::parse(&utf8(), text).unwrap()
}
fn read(text: &str) -> Jsonb {
    Jsonb::from_sql(&Type::JSONB, &[b"\x01", text.as_bytes()].concat()).unwrap()
}
fn sent<V: ToSql>(value: &V, ty: &Type) -> Vec<u8> {
    let mut out = BytesMut::new();
    value.to_sql(ty, &mut out).unwrap();
    out.to_vec()
}
fn code<V>(made: Result<V, SqlError>) -> String {
    made.err().map_or("made".to_owned(), |error| error.code().to_owned())
}
fn panics<R>(call: impl FnOnce() -> R) -> String {
    let caught = catch_unwind(AssertUnwindSafe(call)).err().expect("the call answered");
    caught.downcast_ref::<String>().cloned().unwrap_or_else(|| (*caught.downcast_ref::<&str>().unwrap()).to_owned())
}

#[test]
fn json_keeps_the_text_and_jsonb_writes_its_own() {
    let text = r#" { "b" : 1.00, "a":[1 ,2], "b": 2 } "#;
    assert_eq!(json(text).to_string(), text);
    assert_eq!(jsonb(text).to_string(), r#"{"a": [1, 2], "b": 2}"#);
    assert!(!json(" null ").is_identical(&json("null")));
    let number = "12345678901234567890.123456789012345678901234567890";
    assert_eq!(jsonb(number).to_string(), number);
    let made = Jsonb::new(&utf8(), &BTreeMap::from([("b", 1), ("aa", 2), ("c", 3)])).unwrap();
    assert_eq!(made.to_string(), r#"{"b": 1, "c": 3, "aa": 2}"#);
}

#[test]
fn equality_is_the_servers() {
    for (left, right) in [("1.0", "1.00"), (r#"{"a":1.0}"#, r#"{"a":1.00}"#), ("100.0", "1e2"), (r#"{"a":1, "b":2}"#, r#"{"b":2,"a":1}"#), ("0.0", "-0")] {
        assert_eq!(jsonb(left), jsonb(right));
        assert_eq!(jsonb(left).key(), jsonb(right).key());
    }
    for (left, right) in [("[1,2]", "[1,3]"), ("null", "1"), ("[1]", "1"), (r#""1""#, "1")] {
        assert_ne!(jsonb(left), jsonb(right));
        assert_ne!(jsonb(left).key(), jsonb(right).key());
    }
    assert_eq!(jsonb("1.00").key(), "1");
    assert!(!jsonb("1.0").is_identical(&jsonb("1.00")));
    assert_eq!(HashSet::from([jsonb("1.0"), jsonb("1.00"), jsonb("2")]).len(), 2);
    let latin1 = Jsonb::parse(&settings(ServerEncoding::Latin1), "1").unwrap();
    assert!(panics(|| jsonb("1") == latin1).contains("two server encodings"));
}

#[test]
fn what_the_server_refuses_is_refused() {
    let utf8 = utf8();
    for text in [r#"{"a":1,}"#, "", "NaN"] {
        assert_eq!(code(Json::<()>::parse(&utf8, text)), "22P02");
        assert_eq!(code(Jsonb::<()>::parse(&utf8, text)), "22P02");
    }
    for (text, refused) in [(r#""\u0000""#, "22P05"), (r#""\ud83d""#, "22P02")] {
        json(text);
        assert_eq!(code(Jsonb::<()>::parse(&utf8, text)), refused);
    }
    assert_eq!(code(Json::new(&utf8, &"\0")), "made");
    assert_eq!(code(Jsonb::new(&utf8, &"\0")), "22P05");
}

#[derive(serde::Serialize)]
enum Shape {
    Named { x: f64 },
    Pair(f32, Option<u8>),
    One(f64),
}

#[test]
fn a_value_without_a_document_is_refused() {
    let utf8 = utf8();
    let refused = |value: &dyn Fn(&Settings) -> Result<Jsonb<()>, SqlError>| code(value(&utf8));
    assert_eq!(code(Jsonb::new(&utf8, &f64::NAN)), "22023");
    assert_eq!(code(Json::new(&utf8, &vec![Some(1.0), None, Some(f64::INFINITY)])), "22023");
    assert_eq!(code(Jsonb::new(&utf8, &BTreeMap::from([("a", [f32::NEG_INFINITY])]))), "22023");
    assert_eq!(code(Jsonb::new(&utf8, &Shape::Named { x: f64::NAN })), "22023");
    assert_eq!(code(Jsonb::new(&utf8, &Shape::Pair(f32::NAN, None))), "22023");
    assert_eq!(code(Jsonb::new(&utf8, &Shape::One(f64::NAN))), "22023");
    assert_eq!(code(Jsonb::new(&utf8, &BTreeMap::from([(vec![1], 1)]))), "22023");
    assert_eq!(refused(&|settings| Jsonb::parse(settings, "1")), "made");
    // A null the value has is written, beside finite numbers.
    assert_eq!(Jsonb::new(&utf8, &(Shape::Pair(1.5, None), "null", 1.0)).unwrap().to_string(), r#"[{"Pair": [1.5, null]}, "null", 1.0]"#);
}

#[test]
fn the_encoding_of_the_server_decides_what_it_reads() {
    let (latin1, ascii) = (settings(ServerEncoding::Latin1), settings(ServerEncoding::SqlAscii));
    let escape = r#""\u00e9""#;
    assert_eq!(jsonb(escape).to_string(), r#""é""#);
    for settings in [&Settings::default(), &latin1, &ascii] {
        assert!(panics(|| Jsonb::<()>::parse(settings, escape)).ends_with("(waits on serverEncoding)"));
    }
    assert_eq!(Jsonb::<()>::parse(&latin1, r#""é""#).unwrap().to_string(), r#""é""#);
    assert_eq!(Jsonb::new(&latin1, &"é").unwrap().to_string(), r#""é""#);
    assert_eq!(code(Json::new(&latin1, &"€")), "22P05");
    assert_eq!(code(Jsonb::new(&latin1, &"€")), "22P05");
    let keys = BTreeMap::from([("é", 1), ("ab", 2)]);
    assert!(panics(|| Jsonb::new(&latin1, &keys)).ends_with("(waits on serverEncoding)"));
    assert_eq!(Jsonb::new(&ascii, &keys).unwrap().to_string(), r#"{"ab": 2, "é": 1}"#);
}

#[test]
fn a_document_the_servers_stack_may_refuse_is_left_to_it() {
    let nested = |depth| "[".repeat(depth) + &"]".repeat(depth);
    json(&nested(500));
    jsonb(&nested(500));
    assert!(panics(|| json(&nested(501))).contains("stack"));
    assert!(panics(|| jsonb(&nested(501))).contains("stack"));
    // One the server sent has an equality and a key, and a check does not know that it is read.
    let deep = read(&nested(501));
    assert_eq!(deep.key(), nested(501));
    assert!(matches!(pgsid::wrap::sent_jsonb(&deep), JsonbValue::Unknown));
    let deep = Json::<()>::from_sql(&Type::JSON, nested(501).as_bytes()).unwrap();
    assert!(matches!(pgsid::wrap::sent_json(&deep), JsonValue::Unknown));
}

#[test]
fn the_wire_has_the_text() {
    let value = read(r#"{"é": 1, "ab": 2}"#);
    assert_eq!(value.to_string(), r#"{"é": 1, "ab": 2}"#);
    assert_eq!(sent(&value, &Type::JSONB), "\u{1}{\"é\": 1, \"ab\": 2}".as_bytes());
    assert_eq!(value, jsonb(r#"{"é":1,"ab":2}"#));
    assert_eq!(value.key(), jsonb(r#"{"é":1,"ab":2}"#).key());
    let kept = Json::<()>::from_sql(&Type::JSON, b" null ").unwrap();
    assert_eq!(sent(&kept, &Type::JSON), b" null ");
    assert!(Jsonb::<()>::from_sql(&Type::JSONB, b"\x02{}").is_err());
    assert!(!<Json as FromSql>::accepts(&Type::JSONB) && !<Jsonb as ToSql>::accepts(&Type::JSON));
    // An array has the version byte in each element.
    let raw = sent(&vec![Some(jsonb("[1]")), None], &Type::JSONB_ARRAY);
    assert!(raw.ends_with(b"\x00\x00\x00\x04\x01[1]\xff\xff\xff\xff"));
    assert_eq!(Vec::<Option<Jsonb>>::from_sql(&Type::JSONB_ARRAY, &raw).unwrap(), [Some(jsonb("[1]")), None]);
}

#[test]
fn a_text_that_is_no_document_is_sent_as_it_came() {
    let value = read(r#"{"a":"#);
    assert_eq!(sent(&value, &Type::JSONB), b"\x01{\"a\":");
    assert!(value.value().is_err());
    for message in [panics(|| value == jsonb("1")), panics(|| value.key()), panics(|| pgsid::wrap::jsonb(&value))] {
        assert_eq!(message, "pgsid: the server sent an invalid jsonb");
    }
}

#[test]
fn a_value_carries_what_the_settings_have() {
    let given = Settings { default_collation: Some(DefaultCollation::C), ..settings(ServerEncoding::Latin1) };
    let order = |value: &Jsonb| pgsid::wrap::jsonb_collation(value).and_then(|collation| collation.order.clone());
    assert_eq!(order(&Jsonb::parse(&given, "1").unwrap()), Some(DefaultCollation::C));
    let mut held = vec![Some(read("1"))];
    assert_eq!(order(held[0].as_ref().unwrap()), None);
    held.carry_settings(&given);
    assert_eq!(order(held[0].as_ref().unwrap()), Some(DefaultCollation::C));
    assert!(panics(|| held[0] == Some(jsonb("1.0"))).contains("two server encodings"));
}

#[test]
fn a_document_is_itself_in_json_and_decodes_with_serde() {
    #[derive(serde::Serialize)]
    struct Row {
        kept: Json,
        document: Jsonb<Vec<i32>>,
    }
    let row = Row { kept: json(r#"{"b":1.0,"a":2}"#), document: Jsonb::parse(&utf8(), "[1,2]").unwrap() };
    assert_eq!(serde_json::to_string(&row).unwrap(), r#"{"kept":{"b":1.0,"a":2},"document":[1, 2]}"#);
    assert_eq!(serde_json::to_value(&row).unwrap()["document"][1], 2);
    assert_eq!(row.document.value().unwrap(), [1, 2]);
    assert!(jsonb("null").value().unwrap().is_null());
}
