use pgsid_check_evaluator::pg_catalog::*;
use pgsid_check_evaluator::{TextValue, XmlValue};

// What a server prints of a stored text: a declaration is printed again of the parts it keeps.
#[test]
fn a_declaration_is_printed_as_the_server_prints_it() {
    for (stored, printed) in [
        ("<a/>", "<a/>"),
        ("", ""),
        ("plain text", "plain text"),
        (r#"<?xml version="1.0"?><a/>"#, "<a/>"),
        (r#"<?xml version="1.0" encoding="LATIN1"?><a/>"#, "<a/>"),
        ("<?xml   version = '1.0' ?><a/>", "<a/>"),
        (r#"<?xml version="1.0"?>text"#, "text"),
        (r#"<?xml version="1.0" standalone="yes"?><a/>"#, r#"<?xml version="1.0" standalone="yes"?><a/>"#),
        (
            r#"<?xml version="1.0" encoding="UTF-8" standalone="no"?><a/>"#,
            r#"<?xml version="1.0" standalone="no"?><a/>"#,
        ),
        (r#"<?xml version="1.1"?><a/>"#, r#"<?xml version="1.1"?><a/>"#),
        (r#"<?xml version="1.1" encoding="UTF-8"?><a/>"#, r#"<?xml version="1.1"?><a/>"#),
        // One line break after a declaration that is dropped, or where there is none, goes with it.
        ("<?xml version=\"1.0\"?>\n<a/>", "<a/>"),
        ("<?xml version=\"1.0\"?>\n\n<a/>", "\n<a/>"),
        ("\n<a/>", "<a/>"),
        ("<?xml version=\"1.1\"?>\n<a/>", "<?xml version=\"1.1\"?>\n<a/>"),
    ] {
        match xml_to_output_text(XmlValue::Value(stored.to_owned())) {
            TextValue::Value(text) => assert_eq!(text, printed, "{stored}"),
            _ => panic!("{stored} has no text"),
        }
    }
}
