use pgsid_check_evaluator::checkruntime::check_requirement_message;
use pgsid_check_evaluator::pg_catalog::*;
use pgsid_check_evaluator::{BoolValue, TextValue, XmlValue};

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

// libxml2 is given the declaration with a document, and with content that has a DOCTYPE, alone.
#[test]
fn the_xml_library_decides_an_encoding_it_may_not_know() {
    let text = |value: &str| TextValue::Value(value.to_owned());
    let xml = |value: &str| XmlValue::Value(value.to_owned());
    let named = |name: &str, body: &str| format!("<?xml version='1.0'  encoding = '{name}' ?>{body}");
    let known = [
        "UTF-8", "utf8", "UTF-16", "Utf16", "UTF-16LE", "utf-16be", "ISO-8859-1", "iso-latin-1", "ascii", "US-ASCII",
    ];
    for name in known {
        for body in ["<a/>", "<!DOCTYPE a><a/>"] {
            let source = named(name, body);
            assert!(xml_is_document_context(xml(&source), true) == BoolValue::Value(true), "{source}");
            assert!(matches!(xml_from_text_context(text(&source), 0, true), XmlValue::Value(_)), "{source}");
        }
    }
    for name in ["LATIN1", "UTF-32", "ISO-8859-2", "EUC-JP", "bogus", "HTML", "utf16le"] {
        let source = named(name, "<a/>");
        let is = |value: BoolValue, wanted: BoolValue| assert!(value == wanted, "{source}");
        is(xml_is_document_context(xml(&source), true), BoolValue::Unknown);
        is(sql__pg_catalog__xml_is_well_formed_document__0whq(text(&source)), BoolValue::Unknown);
        is(sql__pg_catalog__xml_is_well_formed_content__94vi(text(&source)), BoolValue::Value(true));
        is(sql__pg_catalog__xml_is_well_formed__wikq(text(&source), 0), BoolValue::Unknown);
        assert!(matches!(xml_from_text_context(text(&source), 0, true), XmlValue::Unknown));
        assert!(matches!(xml_from_text_context(text(&source), 1, true), XmlValue::Unknown));
        assert!(matches!(xml_from_text_context(text(&source), 2, true), XmlValue::Value(_)));
        for indent in [false, true] {
            assert!(matches!(xml_serialize_context(xml(&source), 1, indent, true), TextValue::Unknown));
            assert!(matches!(xml_serialize_context(xml(&source), 2, indent, true), TextValue::Value(_)));
        }
        let typed = named(name, " <!-- c --><?p?><!DOCTYPE a><a/>");
        assert!(matches!(xml_from_text_context(text(&typed), 2, true), XmlValue::Unknown));
        // What is ill-formed besides is refused by every library.
        for body in ["<a/><b/>", "text", ""] {
            is(xml_is_document_context(xml(&named(name, body)), true), BoolValue::Value(false));
        }
    }
}

// Before a document a byte order mark is the library's to take, and in content it is text.
#[test]
fn the_xml_library_decides_a_byte_order_mark() {
    let text = |value: &str| TextValue::Value(value.to_owned());
    let xml = |value: &str| XmlValue::Value(value.to_owned());
    for (body, content) in [
        ("<a/>", true),
        (" <!-- c --><a/>", true),
        ("<!DOCTYPE a><a/>", false),
        ("<?xml version='1.0'?><a/>", false),
        ("<?xml version='1.0' encoding='UTF-8'?><a/>", false),
    ] {
        let source = format!("\u{feff}{body}");
        let is = |value: BoolValue, wanted: BoolValue| assert!(value == wanted, "{body}");
        is(xml_is_document_context(xml(&source), true), BoolValue::Unknown);
        is(sql__pg_catalog__xml_is_well_formed_document__0whq(text(&source)), BoolValue::Unknown);
        is(sql__pg_catalog__xml_is_well_formed_content__94vi(text(&source)), BoolValue::Value(content));
        is(sql__pg_catalog__xml_is_well_formed__wikq(text(&source), 0), BoolValue::Unknown);
        assert!(matches!(xml_from_text_context(text(&source), 0, true), XmlValue::Unknown));
        assert!(matches!(xml_from_text_context(text(&source), 1, true), XmlValue::Unknown));
        assert_eq!(matches!(xml_from_text_context(text(&source), 2, true), XmlValue::Value(_)), content);
        for indent in [false, true] {
            assert!(matches!(xml_serialize_context(xml(&source), 1, indent, true), TextValue::Unknown));
        }
    }
    for body in ["", "text", "<a/><b/>", "\u{feff}<a/>", "<a>"] {
        let source = xml(&format!("\u{feff}{body}"));
        assert!(xml_is_document_context(source, true) == BoolValue::Value(false), "{body}");
    }
}

// XPath reads a document by its mark or by the encoding named after it, as the library has it.
#[test]
fn the_xml_library_decides_the_encoding_of_a_marked_document() {
    let exists = |source: &str| {
        let path = TextValue::Value("/a".to_owned());
        sql__pg_catalog__xpath_exists__s9ul(path, XmlValue::Value(source.to_owned()), true, 5000, 1, true, "", false)
    };
    for source in [
        "\u{feff}<a/>",
        "\u{feff}<?xml version='1.0'?><a/>",
        "\u{feff}<?xml version='1.0' encoding='Utf-8'?><a/>",
        "\u{feff}<?xml version='1.0' encoding='utf8'?><a/>",
        "<?xml version='1.0' encoding='bogus'?><a/>",
    ] {
        assert!(exists(source) == BoolValue::Value(true), "{source}");
    }
    for name in ["ISO-8859-1", "UTF-16", "US-ASCII", "LATIN1", "bogus"] {
        assert!(exists(&format!("\u{feff}<?xml version='1.0' encoding='{name}'?><a/>")) == BoolValue::Unknown, "{name}");
    }
    assert!(matches!(check_requirement_message(2048), TextValue::Value(message) if message.contains("byte order mark")));
}
