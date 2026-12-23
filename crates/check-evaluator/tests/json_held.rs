use pgsid_check_evaluator::pg_catalog::*;
use pgsid_check_evaluator::{
    json_syntax_scan, jsonb_from_output_text, jsonb_from_text_context, make_numeric_value,
    make_text_value, numeric_text, BoolValue, JsonPayload, JsonValue, JsonbPayload, JsonbValue,
    NumericValue, TextValue,
};

fn document(text: &str) -> JsonbPayload {
    match jsonb_from_text_context(make_text_value(text), true) {
        JsonbValue::Value(payload) => payload,
        _ => panic!("{text} is no jsonb"),
    }
}
fn text(value: TextValue) -> String {
    match value {
        TextValue::Value(text) => text,
        _ => panic!("no text"),
    }
}
fn printed(payload: &JsonbPayload) -> String {
    text(jsonb_text_context(JsonbValue::Value(payload.clone()), true))
}
fn key(text_: &str) -> String {
    text(jsonb_key_text(document(text_)))
}
fn equal(left: &str, right: &str) -> bool {
    sql__pg_catalog__jsonb_eq__tfah(
        JsonbValue::Value(document(left)),
        JsonbValue::Value(document(right)),
    ) == BoolValue::Value(true)
}
fn nested(levels: usize) -> String {
    "[".repeat(levels) + &"]".repeat(levels)
}

#[test]
fn input_prints_as_the_server_does() {
    for (input, output) in [
        (r#" { "b" : 1.00, "a":[1 ,2], "b": 2 } "#, r#"{"a": [1, 2], "b": 2}"#),
        (r#"{"b":1,"aa":2,"c":3}"#, r#"{"b": 1, "c": 3, "aa": 2}"#),
        (r#"{"é":1,"ab":2}"#, r#"{"ab": 2, "é": 1}"#),
        ("1e2", "100"),
        ("1E-2", "0.01"),
        ("1.00", "1.00"),
        ("-0.00", "0.00"),
        (r#""\u00e9\u0001\/""#, "\"é\\u0001/\""),
        (
            "12345678901234567890.123456789012345678901234567890",
            "12345678901234567890.123456789012345678901234567890",
        ),
        ("[]", "[]"),
        (r#"{"":{}}"#, r#"{"": {}}"#),
    ] {
        assert_eq!(printed(&document(input)), output, "{input}");
        // What the server printed reads back, without its encoding, as what prints the same.
        match jsonb_from_output_text(make_text_value(output)) {
            JsonbValue::Value(payload) => assert_eq!(printed(&payload), output),
            _ => panic!("{output} is not read back"),
        }
    }
}

#[test]
fn keys_are_shared_by_equal_documents() {
    for (input, expected) in [
        ("1.0", "1"),
        ("1.00", "1"),
        ("100.0", "100"),
        ("1e2", "100"),
        ("0.00", "0"),
        ("-0", "0"),
        ("-1.050", "-1.05"),
        ("0.0010", "0.001"),
        (r#"{"a":1.50}"#, r#"{"a": 1.5}"#),
        (r#"["1.0",{"1.0":10}]"#, r#"["1.0", {"1.0": 10}]"#),
        (r#"{"é":1.0,"ab":2}"#, r#"{"ab": 2, "é": 1}"#),
    ] {
        assert_eq!(key(input), expected);
    }
    let documents = [
        "1.0", "1.00", "1", "0.0", "-0", "null", "\"1\"", "[1]", "[1,2]", "[1,3]", "[1.0,2]",
        r#"{"a":1.0}"#, r#"{"a":1.00}"#, r#"{"a":1,"b":2}"#, r#"{"b":2,"a":1}"#, "{}", "[]",
    ];
    for left in documents {
        for right in documents {
            assert_eq!(key(left) == key(right), equal(left, right), "{left} {right}");
        }
    }
}

#[test]
fn a_number_is_written_as_trim_scale_writes_it() {
    for number in ["0", "0.0", "10", "10.00", "-10.10", "0.00100", "1e-20", "1.5e3", "99999.990"] {
        let trimmed = sql__pg_catalog__trim_scale__3rbp(make_numeric_value(&printed(&document(number))));
        match trimmed {
            NumericValue::Value(value) => assert_eq!(key(number), numeric_text(&value)),
            _ => panic!("{number} is no numeric"),
        }
    }
}

#[test]
fn a_document_past_what_every_stack_reads_is_undecided() {
    let read = |levels: usize| {
        let given = nested(levels);
        (
            json_from_text(make_text_value(&given)),
            jsonb_from_text_context(make_text_value(&given), true),
        )
    };
    assert!(matches!(read(500), (JsonValue::Value(_), JsonbValue::Value(_))));
    assert!(matches!(read(501), (JsonValue::Unknown, JsonbValue::Unknown)));
    // A fault found before that depth is one every server finds.
    let faulty = "[1 1".to_owned() + &nested(501);
    assert!(matches!(json_from_text(make_text_value(&faulty)), JsonValue::Error(_)));
    assert!(matches!(jsonb_from_text_context(make_text_value(&faulty), true), JsonbValue::Error(_)));

    // The server holds such a document all the same, and only sending it again is undecided.
    for (levels, known) in [(1, true), (500, true), (501, false), (20000, false)] {
        for given in [nested(levels), "[1,".to_owned() + &nested(levels - 1) + ",{}]"] {
            if levels == 1 && given != nested(1) {
                continue;
            }
            let JsonbValue::Value(held) = jsonb_from_output_text(make_text_value(&given)) else {
                panic!("a document of {levels} levels is not read")
            };
            assert_eq!(matches!(jsonb_sent_value(held), JsonbValue::Value(_)), known);
            let scanned = json_syntax_scan(&given);
            let payload = JsonPayload { source: given, kind: scanned.kind, depth: scanned.max_depth };
            assert_eq!(matches!(json_sent_value(payload), JsonValue::Value(_)), known);
        }
    }
}

#[test]
fn text_the_server_does_not_print_is_none_of_its_output() {
    for given in ["", "{\"a\":", "NaN", r#""\u00e9""#] {
        assert!(!matches!(
            jsonb_from_output_text(make_text_value(given)),
            JsonbValue::Value(_)
        ));
    }
}
