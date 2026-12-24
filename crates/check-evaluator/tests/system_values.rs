use pgsid_check_evaluator::pg_catalog::*;
use pgsid_check_evaluator::{
    make_text_value, sql_error_message, BoolValue, Int4Value, InternalCharValue,
    AclitemValue, ArrayElement, JsonpathValue, PgLsnValue, SqlError, TextValue, TidValue, TEXT_ENCODING_LATIN1,
    TEXT_ENCODING_SQL_ASCII, TEXT_ENCODING_UNKNOWN, TEXT_ENCODING_UTF8,
};

const LONG64: i32 = 1;
const LONG32: i32 = 5;

fn text(value: TextValue) -> String {
    match value {
        TextValue::Value(text) => text,
        _ => panic!("no text"),
    }
}
fn message(error: SqlError) -> String {
    sql_error_message(error).message
}
// A tid's text, or none where it is refused; undecided is a panic.
fn tid(input: &str, library: i32) -> Option<String> {
    match tid_from_text(make_text_value(input), library) {
        TidValue::Error(error) => {
            assert_eq!(message(error), format!("invalid input syntax for type tid: \"{input}\""));
            None
        }
        value => Some(text(tid_to_text(value))),
    }
}

#[test]
fn tid_text_is_read_as_the_width_of_a_long_has_it() {
    for (input, wide, narrow) in [
        ("(12,3)", Some("(12,3)"), Some("(12,3)")),
        (" (12,3)", Some("(12,3)"), Some("(12,3)")),
        ("( 12, 3) ", Some("(12,3)"), Some("(12,3)")),
        ("(12 ,3)", None, None),
        ("(-0,-0)", Some("(0,0)"), Some("(0,0)")),
        ("(-1,1)", Some("(4294967295,1)"), Some("(4294967295,1)")),
        ("(-2147483648,1)", Some("(2147483648,1)"), Some("(2147483648,1)")),
        ("(-2147483649,1)", None, Some("(2147483647,1)")),
        ("(-4294967295,1)", None, Some("(1,1)")),
        ("(4294967296,1)", None, None),
        ("(18446744073709551615,1)", Some("(4294967295,1)"), None),
        ("(-18446744073709551615,1)", Some("(1,1)"), None),
        ("(18446744073709551616,1)", None, None),
        ("(1,65536)", None, None),
        ("(1,-1)", None, None),
        ("(1,-4294967295)", None, Some("(1,1)")),
        ("(1,-18446744073709551615)", Some("(1,1)"), None),
    ] {
        assert_eq!(tid(input, LONG64).as_deref(), wide, "{input}");
        assert_eq!(tid(input, LONG32).as_deref(), narrow, "{input}");
        let undecided = matches!(tid_from_text(make_text_value(input), 0), TidValue::Unknown);
        assert_eq!(undecided, wide != narrow, "{input}");
    }
    assert!(matches!(tid_from_text(make_text_value("(,1)"), LONG64), TidValue::Unknown));
}

#[test]
fn parts_do_not_wrap() {
    assert_eq!(text(tid_to_text(tid_from_parts("4294967295", "65535"))), "(4294967295,65535)");
    for (block, offset) in [("4294967296", "1"), ("1", "65536"), ("-1", "1"), ("1.5", "1"), ("NaN", "1")] {
        match tid_from_parts(block, offset) {
            TidValue::Error(error) => assert_eq!(
                message(error),
                format!("invalid input syntax for type tid: \"({block},{offset})\"")
            ),
            _ => panic!("({block},{offset}) is taken"),
        }
    }
    assert!(internal_char_from_integer_text("255") == InternalCharValue::Value(255));
    for byte in ["256", "-1", "1.5"] {
        match internal_char_from_integer_text(byte) {
            InternalCharValue::Error(error) => assert_eq!(message(error), "\"char\" out of range"),
            _ => panic!("{byte} is taken"),
        }
    }
    assert!(pg_lsn_from_integer_text("18446744073709551615") == PgLsnValue::Value(-1));
    for number in ["-1", "18446744073709551616"] {
        match pg_lsn_from_integer_text(number) {
            PgLsnValue::Error(error) => assert_eq!(message(error), "pg_lsn out of range"),
            _ => panic!("{number} is taken"),
        }
    }
}

#[test]
fn a_char_is_the_first_byte_in_the_servers_encoding() {
    let read = |input: &str, encoding| internal_char_from_text(make_text_value(input), encoding);
    for encoding in [TEXT_ENCODING_UNKNOWN, TEXT_ENCODING_UTF8, TEXT_ENCODING_SQL_ASCII, TEXT_ENCODING_LATIN1] {
        for (input, byte) in [("abc", 97), ("", 0), ("\\303", 195), ("\\0", 92), ("aé", 97)] {
            assert!(read(input, encoding) == InternalCharValue::Value(byte), "{input}");
        }
    }
    assert!(read("é", TEXT_ENCODING_UTF8) == InternalCharValue::Value(195));
    assert!(read("é", TEXT_ENCODING_SQL_ASCII) == InternalCharValue::Value(195));
    assert!(read("é", TEXT_ENCODING_LATIN1) == InternalCharValue::Value(233));
    assert!(read("é", TEXT_ENCODING_UNKNOWN) == InternalCharValue::Unknown);
}

#[test]
fn vectors_are_the_array_their_text_reads_as() {
    let int2 = |items: &[i32]| catalog_vector_from_elements(items.iter().copied().map(ArrayElement::Int2).collect(), false);
    let oid = |items: &[i64]| catalog_vector_from_elements(items.iter().copied().map(ArrayElement::Oid).collect(), true);
    let read = catalog_vector_from_text(make_text_value("1 5"), true, 0);
    assert_eq!(text(catalog_vector_to_text(int2(&[1, -2, 3]), false)), "1 -2 3");
    assert_eq!(text(catalog_vector_to_text(oid(&[4294967295, 0]), true)), "4294967295 0");
    assert_eq!(text(catalog_vector_to_text(oid(&[]), true)), "");
    assert!(sql__pg_catalog__btoidvectorcmp__6oyf(oid(&[2]), read.clone()) == Int4Value::Value(-1));
    assert!(sql__pg_catalog__oidvectoreq__bpvf(oid(&[1, 5]), read) == BoolValue::Value(true));
}

// What a server of each encoding makes of a path: its text, its error, or nothing where it is undecided.
fn path(input: &str, encoding: i32) -> Option<Result<String, String>> {
    match jsonpath_from_encoded_text(make_text_value(input), true, encoding) {
        JsonpathValue::Error(error) => Some(Err(message(error))),
        JsonpathValue::Unknown => None,
        value => Some(Ok(text(jsonpath_to_text(value)))),
    }
}

#[test]
fn a_path_beyond_ascii_is_read_where_the_encoding_does_not_tell() {
    let ok = |text: &str| Some(Ok(text.to_owned()));
    let end = || Some(Err("syntax error at end of jsonpath input".to_owned()));
    for (input, utf8, latin1, sql_ascii) in [
        ("$.é", ok("$.\"é\""), ok("$.\"é\""), ok("$.\"é\"")),
        ("$ ? (@ == \"é\")", ok("$?(@ == \"é\")"), ok("$?(@ == \"é\")"), ok("$?(@ == \"é\")")),
        ("$.é[", end(), end(), end()),
        ("$ ? (@ like_regex \"[à-é]\")", ok("$?(@ like_regex \"[à-é]\")"), ok("$?(@ like_regex \"[à-é]\")"), None),
        ("$ ? (@ like_regex \"[é-à]\" flag \"q\")", ok("$?(@ like_regex \"[é-à]\" flag \"q\")"), ok("$?(@ like_regex \"[é-à]\" flag \"q\")"), ok("$?(@ like_regex \"[é-à]\" flag \"q\")")),
        ("$.\"\\u00e9\"", ok("$.\"é\""), None, None),
        ("$.\"\\u4e00\"", ok("$.\"一\""), None, None),
        ("$.\"\\u0041\"", ok("$.\"A\""), ok("$.\"A\""), ok("$.\"A\"")),
    ] {
        assert_eq!(path(input, TEXT_ENCODING_UTF8), utf8, "{input}");
        assert_eq!(path(input, TEXT_ENCODING_LATIN1), latin1, "{input}");
        assert_eq!(path(input, TEXT_ENCODING_SQL_ASCII), sql_ascii, "{input}");
    }
    assert!(path("$.é", TEXT_ENCODING_UNKNOWN).is_none());
    for encoding in [TEXT_ENCODING_UTF8, TEXT_ENCODING_LATIN1] {
        assert!(matches!(path("$ ? (@ like_regex \"[é-à]\")", encoding), Some(Err(_))));
    }
}

#[test]
fn an_aclitem_counts_a_name_in_the_servers_encoding() {
    let name = "é".repeat(40);
    let read = |encoding| aclitem_from_text_encoding(make_text_value(&format!("=r/{name}")), 63, encoding);
    let long = |value| match value {
        AclitemValue::Error(error) => message(error) == "identifier too long",
        _ => false,
    };
    assert!(long(read(TEXT_ENCODING_UTF8)));
    assert!(long(read(TEXT_ENCODING_SQL_ASCII)));
    assert!(matches!(read(TEXT_ENCODING_LATIN1), AclitemValue::Catalog(_) | AclitemValue::Unknown));
    assert!(matches!(read(TEXT_ENCODING_UNKNOWN), AclitemValue::Catalog(_) | AclitemValue::Unknown));
}
