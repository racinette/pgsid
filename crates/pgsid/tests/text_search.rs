use std::collections::HashSet;

use bytes::BytesMut;
use pgsid::{
    Bound, CarriesSettings, CheckedRangeType, Range, RangeType, ServerEncoding, Settings, TsWeight, Tsquery, TsqueryNode, Tsvector,
};
use postgres_types::{FromSql, ToSql, Type};

// A range type a project has over tsvector.
enum Vectors {}
impl RangeType for Vectors {
    type Bound = Tsvector;
    const RANGE: (&'static str, &'static str) = ("public", "vectors");
    const MULTIRANGE: (&'static str, &'static str) = ("public", "multivectors");
}
impl CheckedRangeType for Vectors {}

fn settings(encoding: ServerEncoding) -> Settings {
    Settings { server_encoding: Some(encoding), ..Default::default() }
}
fn vector(text: &str) -> Tsvector {
    Tsvector::parse(&settings(ServerEncoding::Utf8), text).unwrap()
}
fn query(text: &str) -> Tsquery {
    Tsquery::parse(&settings(ServerEncoding::Utf8), text).unwrap()
}
fn panics<T>(call: impl FnOnce() -> T) -> String {
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(call)) {
        Ok(_) => panic!("the call answered"),
        Err(message) => match message.downcast::<String>() {
            Ok(message) => *message,
            Err(message) => (*message.downcast::<&str>().unwrap()).to_owned(),
        },
    }
}
fn sent(value: &impl ToSql, ty: &Type) -> Vec<u8> {
    let mut out = BytesMut::new();
    value.to_sql(ty, &mut out).unwrap();
    out.to_vec()
}

#[test]
fn a_vector_is_read_as_its_input_reads_it() {
    for (text, canonical) in [
        ("b a a:3 a:1A c:2B,5", "'a':1A,3 'b' 'c':2B,5"),
        ("a:1A a:1B a:2", "'a':1A,2"),
        ("a:16384", "'a':16383"),
        ("", ""),
        (r"'a b':1 'it''s' c\:d", "'a b':1 'c:d' 'it''s'"),
        ("é:1", "'é':1"),
    ] {
        assert_eq!(vector(text).to_string(), canonical);
        assert_eq!(vector(text).key(), canonical);
    }
    for encoding in [ServerEncoding::Utf8, ServerEncoding::Latin1, ServerEncoding::SqlAscii] {
        let refused = |text: &str| {
            let error = Tsvector::parse(&settings(encoding), text).unwrap_err();
            format!("{} {}", error.code(), error.message())
        };
        assert_eq!(refused("a:0"), "42601 wrong position info in tsvector: \"a:0\"");
        assert_eq!(refused(&"x".repeat(2047)), "54000 word is too long (2047 bytes, max 2046 bytes)");
        assert_eq!(Tsvector::parse(&settings(encoding), &"x".repeat(2046)).unwrap().len(), 1);
    }
}

#[test]
fn a_vector_gives_its_lexemes() {
    let value = vector("b a:3,1A c:2B,5C");
    let read: Vec<_> = value
        .lexemes()
        .iter()
        .map(|item| (item.text(), item.positions().iter().map(|at| (at.position(), at.weight())).collect::<Vec<_>>()))
        .collect();
    assert_eq!(
        read,
        [
            ("a", vec![(1, TsWeight::A), (3, TsWeight::D)]),
            ("b", vec![]),
            ("c", vec![(2, TsWeight::B), (5, TsWeight::C)]),
        ]
    );
    assert!(vector("").is_empty());
}

#[test]
fn vectors_compare_as_the_server_has_it() {
    assert!(vector("a") < vector("b"));
    assert!(vector("ab") > vector("b"));
    assert!(vector("a") < vector("a:1"));
    assert!(vector("a:1") > vector("a:2"));
    assert_eq!(vector("a:1"), vector("a:1D"));
    assert_ne!(vector("a:1A"), vector("a:1B"));
    assert_eq!(HashSet::from([vector("a b"), vector("b a"), vector("a:1")]).len(), 2);
    let elsewhere = Tsvector::parse(&settings(ServerEncoding::Latin1), "a").unwrap();
    let message = panics(|| vector("a") == elsewhere);
    assert!(message.contains("two server encodings, UTF8 and LATIN1"), "{message}");
    let elsewhere = Tsquery::parse(&settings(ServerEncoding::Latin1), "a").unwrap();
    assert!(query("a").is_identical(&elsewhere));
}

#[test]
fn the_encoding_decides_text_beyond_ascii() {
    for encoding in [ServerEncoding::Latin1, ServerEncoding::SqlAscii] {
        for message in [
            panics(|| Tsvector::parse(&settings(encoding), "é:1")),
            panics(|| Tsquery::parse(&settings(encoding), "é")),
        ] {
            assert!(message.contains(&encoding.to_string()), "{message}");
            assert!(message.ends_with("(waits on serverEncoding)"), "{message}");
        }
    }
    for message in [
        panics(|| Tsvector::parse(&Settings::default(), "a")),
        panics(|| Tsquery::parse(&Settings::default(), "a")),
    ] {
        assert!(message.ends_with("(waits on serverEncoding)"), "{message}");
    }
    // The C library's reading of a long number waits on no setting.
    for encoding in [ServerEncoding::Utf8, ServerEncoding::Latin1] {
        let message = panics(|| Tsvector::parse(&settings(encoding), "a:99999999999"));
        assert!(message.contains("C library") && !message.contains("waits"), "{message}");
    }
    let latin1 = settings(ServerEncoding::Latin1);
    assert_eq!(Tsvector::parse(&latin1, "€:1").unwrap_err().code(), "22P05");
    assert_eq!(Tsquery::parse(&latin1, "€").unwrap_err().code(), "22P05");
    assert_eq!(Tsquery::parse(&settings(ServerEncoding::Utf8), "a\0").unwrap_err().code(), "22021");
}

#[test]
fn a_query_gives_its_tree() {
    assert!(query("").root().is_none());
    let value = query("a:AB* & !(b <3> c)");
    assert_eq!(value.to_string(), "'a':*AB & !( 'b' <3> 'c' )");
    let Some(TsqueryNode::And(left, right)) = value.root() else { panic!("{value}") };
    let TsqueryNode::Term { text: "a", weights, prefix: true } = left.node() else { panic!("{left:?}") };
    assert_eq!(weights, [TsWeight::A, TsWeight::B]);
    let TsqueryNode::Not(operand) = right.node() else { panic!("{right:?}") };
    let TsqueryNode::Phrase { left, right, distance: 3 } = operand.node() else { panic!("{operand:?}") };
    for (term, expected) in [(left, "b"), (right, "c")] {
        assert!(matches!(term.node(), TsqueryNode::Term { text, weights, prefix: false } if text == expected && weights.is_empty()));
    }
    for (text, message) in [
        ("a &", "42601 no operand in tsquery: \"a &\""),
        ("a b", "42601 syntax error in tsquery: \"a b\""),
        (
            "a <16385> b",
            "22023 distance in phrase operator must be an integer value between zero and 16384 inclusive",
        ),
    ] {
        let error = Tsquery::parse(&settings(ServerEncoding::Utf8), text).unwrap_err();
        assert_eq!(format!("{} {}", error.code(), error.message()), message);
    }
}

#[test]
fn queries_are_identical_as_trees() {
    let cases = ["a", "a:A", "a:B", "a:*", "a:ABCD", "a & (b & c)", "(a & b) & c", "a <-> b", "a <2> b", "b <-> a"];
    for left in cases {
        for right in cases {
            assert_eq!(query(left).is_identical(&query(right)), left == right, "{left} {right}");
        }
    }
    assert!(query("a <-> b").is_identical(&query("a <1> b")));
    assert_eq!(query("a & (b & c)").to_string(), query("(a & b) & c").to_string());
}

// Bytes no server sends are sent back as they came, so sending reads nothing of them.
#[test]
fn a_read_value_is_sent_back_unread() {
    let raw = b"no text search value";
    let vector = Tsvector::from_sql(&Type::TS_VECTOR, raw).unwrap();
    assert_eq!(sent(&vector, &Type::TS_VECTOR), raw);
    let query = Tsquery::from_sql(&Type::TSQUERY, raw).unwrap();
    assert_eq!(sent(&query, &Type::TSQUERY), raw);
    for message in [panics(|| vector.to_string()), panics(|| vector.len())] {
        assert_eq!(message, "pgsid: the server sent an invalid tsvector");
    }
    for message in [panics(|| query.to_string()), panics(|| query.root().is_some())] {
        assert_eq!(message, "pgsid: the server sent an invalid tsquery");
    }
}

#[test]
fn a_value_read_without_a_client_prints_and_waits_on_the_encoding() {
    let raw = sent(&vector("é:1A"), &Type::TS_VECTOR);
    let read = Tsvector::from_sql(&Type::TS_VECTOR, &raw).unwrap();
    assert_eq!(read.to_string(), "'é':1A");
    assert_eq!(serde_json::to_string(&read).unwrap(), "\"'é':1A\"");
    assert_eq!(sent(&read, &Type::TS_VECTOR), raw);
    for message in [panics(|| read.len()), panics(|| read.key()), panics(|| read.clone() == vector("é"))] {
        assert!(message.ends_with("(waits on serverEncoding)"), "{message}");
    }
    let raw = sent(&query("é & b"), &Type::TSQUERY);
    let read = Tsquery::from_sql(&Type::TSQUERY, &raw).unwrap();
    assert_eq!(read.to_string(), "'é' & 'b'");
    let message = panics(|| read.root().is_some());
    assert!(message.ends_with("(waits on serverEncoding)"), "{message}");
    // The encoding reaches a value wherever it lies, and never one that has an encoding.
    let raw = sent(&vector("é:1A"), &Type::TS_VECTOR);
    let read = || Tsvector::from_sql(&Type::TS_VECTOR, &raw).unwrap();
    let from = |lower| Range::<Tsvector, Vectors>::new(Bound::Included(lower), Bound::Unbounded).unwrap();
    let mut held = vec![Some(from(read())), None];
    held.carry_settings(&settings(ServerEncoding::Utf8));
    assert_eq!(held[0], Some(from(vector("é:1A"))));
    held.carry_settings(&settings(ServerEncoding::Latin1));
    assert_eq!(held[0], Some(from(vector("é:1A"))));
    // ASCII text is held alike in every encoding.
    let raw = sent(&vector("a:1"), &Type::TS_VECTOR);
    assert_eq!(Tsvector::from_sql(&Type::TS_VECTOR, &raw).unwrap(), vector("a:1"));
}
