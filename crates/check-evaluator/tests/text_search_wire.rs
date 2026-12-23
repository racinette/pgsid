use pgsid_check_evaluator::pg_catalog::*;
use pgsid_check_evaluator::{
    make_text_value, tsquery_identical, ByteaValue, TextValue, TsqueryPayload, TsqueryValue,
    TsvectorPayload, TsvectorValue,
};

fn vector(text: &str) -> TsvectorPayload {
    match tsvector_from_text_context(make_text_value(text), true) {
        TsvectorValue::Value(payload) => payload,
        _ => panic!("{text} is no vector"),
    }
}
fn query(text: &str) -> TsqueryPayload {
    match tsquery_from_text_context(make_text_value(text), true) {
        TsqueryValue::Value(payload) => payload,
        _ => panic!("{text} is no query"),
    }
}
fn text(value: TextValue) -> Option<String> {
    match value {
        TextValue::Value(text) => Some(text),
        _ => None,
    }
}
fn bytes(value: ByteaValue) -> Vec<u8> {
    match value {
        ByteaValue::Value(bytes) => bytes,
        _ => panic!("no bytes"),
    }
}
fn sent_vector(bytes: &[u8]) -> Option<String> {
    text(tsvector_sent_to_text(ByteaValue::Value(bytes.to_vec())))
}
fn sent_query(bytes: &[u8]) -> Option<String> {
    text(tsquery_sent_to_text(ByteaValue::Value(bytes.to_vec())))
}

#[test]
fn sent_bytes_print_as_the_value_does() {
    for case in [
        "", "a", "b a a:3 a:1A c:2B,5", "'it''s' 'a\\\\b' 'x y':1C", "é:1 漢字:2A,16383", "a:1,2,3D",
    ] {
        let value = vector(case);
        let printed = text(tsvector_to_text(TsvectorValue::Value(value.clone())));
        let sent = bytes(sql__pg_catalog__tsvectorsend__37x7(TsvectorValue::Value(value), true));
        assert_eq!(sent_vector(&sent), printed, "{case}");
        for length in 0..sent.len() {
            assert_eq!(sent_vector(&sent[..length]), None, "{case} cut to {length}");
        }
        assert_eq!(sent_vector(&[&sent[..], b"x"].concat()), None, "{case} and a byte");
    }
    for case in [
        "", "a", "!a", "a & b | c", "a & (b | !c:*AB)", "a & (b & c)", "a <-> (b <3> c:D)", "!(a <-> !b) | 'é ''x'",
        "!(!(!a)) <0> b",
    ] {
        let value = query(case);
        let printed = text(tsquery_to_text(TsqueryValue::Value(value.clone())));
        let sent = bytes(sql__pg_catalog__tsquerysend__0660(TsqueryValue::Value(value), true));
        assert_eq!(sent_query(&sent), printed, "{case}");
        for length in 0..sent.len() {
            assert_eq!(sent_query(&sent[..length]), None, "{case} cut to {length}");
        }
        assert_eq!(sent_query(&[&sent[..], b"x"].concat()), None, "{case} and a byte");
    }
    // An unknown node, an unknown operator, and an operator without its operands.
    for bytes in [&[0, 0, 0, 1, 3, 0][..], &[0, 0, 0, 1, 2, 5], &[0, 0, 0, 1, 2, 2]] {
        assert_eq!(sent_query(bytes), None);
    }
    assert_eq!(sent_vector(&[255, 255, 255, 255]), None);
}

// A server that holds a character in one byte takes a lexeme whose UTF8 is past the length limit.
#[test]
fn a_lexeme_prints_past_the_limit_of_its_utf8_bytes() {
    let long = "é".repeat(2000);
    let mut sent = vec![0, 0, 0, 1];
    sent.extend(long.as_bytes());
    sent.extend([0, 0, 0]);
    assert_eq!(sent_vector(&sent), Some(format!("'{long}'")));
    let mut sent = vec![0, 0, 0, 1, 1, 0, 0];
    sent.extend(long.as_bytes());
    sent.push(0);
    assert_eq!(sent_query(&sent), Some(format!("'{long}'")));
}

#[test]
fn an_output_text_is_read_where_the_input_refuses_it() {
    let most = "x".repeat(2047);
    for case in ["'a':0", &format!("'{most}'"), "'a':0A,1 'b'"] {
        let value = make_text_value(case);
        assert!(matches!(tsvector_from_text_context(value.clone(), true), TsvectorValue::Error(_)));
        let TsvectorValue::Value(payload) = tsvector_from_output_text(value, true) else {
            panic!("{case} is not read");
        };
        assert_eq!(text(tsvector_to_text(TsvectorValue::Value(payload))).as_deref(), Some(case));
    }
    let negations = format!("{}'a'", "!".repeat(40));
    for case in [
        "''", &format!("'{most}'"), "'' & 'b'", "'a' <-1> 'b'", "'a' <-32768> 'b'", "'a' <16385> 'b'",
        "'a' <32767> 'b'", &negations,
    ] {
        let value = make_text_value(case);
        assert!(matches!(tsquery_from_text_context(value.clone(), true), TsqueryValue::Error(_)));
        let TsqueryValue::Value(payload) = tsquery_from_output_text(value, true) else {
            panic!("{case} is not read");
        };
        assert_eq!(text(tsquery_to_text(TsqueryValue::Value(payload))).as_deref(), Some(case));
    }
    for case in ["'a", "'a':", "'b' 'a'"] {
        assert!(matches!(tsvector_from_output_text(make_text_value(case), true), TsvectorValue::Unimplemented));
    }
    for case in ["'a", "'a' &", "'a' <> 'b'", "'a' <40000> 'b'"] {
        assert!(matches!(tsquery_from_output_text(make_text_value(case), true), TsqueryValue::Unimplemented));
    }
    assert!(matches!(tsvector_from_output_text(make_text_value("'é'"), false), TsvectorValue::Unknown));
    assert!(matches!(tsquery_from_output_text(make_text_value("'é'"), false), TsqueryValue::Unknown));
}

#[test]
fn a_tree_is_identical_to_itself_alone() {
    let cases = [
        "", "a", "b", "a:*", "a:A", "a:B", "a:ABCD", "a & b", "b & a", "a | b", "a <-> b", "a <2> b", "!a",
        "a & (b & c)", "a & b & c",
    ];
    for (index, left) in cases.iter().enumerate() {
        for (other, right) in cases.iter().enumerate() {
            assert_eq!(tsquery_identical(&query(left), &query(right)), index == other, "{left}, {right}");
        }
    }
    assert!(tsquery_identical(&query("a <-> b"), &query("(a <1> b)")));
}

#[test]
fn an_input_text_reads_as_the_same_tree() {
    for (case, written) in [
        ("a & (b & c)", "'a' & ( 'b' & 'c' )"),
        ("(a & b) & c", "'a' & 'b' & 'c'"),
        ("a | (b | (c & d))", "'a' | ( 'b' | 'c' & 'd' )"),
        ("a <-> (b <-> c)", "'a' <-> ( 'b' <-> 'c' )"),
        ("!(a & (b & !c))", "!( 'a' & ( 'b' & !'c' ) )"),
        ("", ""),
    ] {
        let value = query(case);
        let sent = bytes(sql__pg_catalog__tsquerysend__0660(TsqueryValue::Value(value.clone()), true));
        let read = text(tsquery_to_input_text(TsqueryValue::Value(value.clone()))).unwrap();
        assert_eq!(read, written);
        assert!(tsquery_identical(&query(&read), &value), "{case}");
        assert_eq!(text(tsquery_sent_to_input_text(ByteaValue::Value(sent))).as_deref(), Some(written));
    }
}
