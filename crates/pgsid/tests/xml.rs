use bytes::BytesMut;
use pgsid::{ServerEncoding, Settings, Xml};
use postgres_types::{Format, FromSql, ToSql, Type};

fn settings(encoding: ServerEncoding) -> Settings {
    Settings { server_encoding: Some(encoding), ..Default::default() }
}
fn document(text: &str) -> Xml {
    Xml::document(&settings(ServerEncoding::Utf8), text).unwrap()
}
fn content(text: &str) -> Xml {
    Xml::content(&settings(ServerEncoding::Utf8), text).unwrap()
}
fn sent(value: &Xml) -> Vec<u8> {
    let mut out = BytesMut::new();
    assert!(matches!(value.encode_format(&Type::XML), Format::Binary));
    value.to_sql(&Type::XML, &mut out).unwrap();
    out.to_vec()
}

#[test]
fn the_binary_format_is_in_the_encoding_declared() {
    let named = |name: &str, text: &str| format!(r#"<?xml version="1.0" encoding="{name}"?><a>{text}</a>"#);
    let latin = named("iso-8859-1", "é");
    let written = [latin.split('é').next().unwrap().as_bytes(), b"\xe9</a>"].concat();
    assert_eq!(sent(&document(&latin)), written);
    for text in [named("UTF-8", "日"), "<a>日</a>".to_owned(), named("KOI8-R", "e")] {
        assert_eq!(sent(&content(&text)), text.as_bytes());
    }
    let refused = |value: &Xml| value.to_sql(&Type::XML, &mut BytesMut::new()).err().unwrap().to_string();
    for (text, reason) in [
        (named("bogus", "e"), "\"bogus\", which the server does not know. A text parameter cast"),
        (named("KOI8-R", "é"), "\"KOI8-R\", which text beyond ASCII is not written in here"),
        (named("LATIN1", "日"), "\"LATIN1\", which lacks a character of its text"),
    ] {
        assert!(refused(&content(&text)).contains(reason), "{}", refused(&content(&text)));
    }
    let ascii = Xml::document(&settings(ServerEncoding::SqlAscii), &latin).unwrap();
    assert!(refused(&ascii).contains("SQL_ASCII does not convert"));
    let unread = Xml::from_sql(&Type::XML, latin.as_bytes()).unwrap();
    assert!(refused(&unread).contains("is not known"));
}

#[test]
fn a_text_is_read_as_the_constructor_reads_it() {
    let utf8 = settings(ServerEncoding::Utf8);
    let refused = |made: Result<Xml, pgsid::SqlError>| {
        let error = made.unwrap_err();
        format!("{} {}", error.code(), error.message())
    };
    assert_eq!(refused(Xml::document(&utf8, "<a/><b/>")), "2200M invalid XML document");
    assert_eq!(refused(Xml::content(&utf8, "<a>")), "2200N invalid XML content");
    assert_eq!(
        refused(Xml::content(&utf8, r#"<?xml version="1.0" foo?><a/>"#)),
        "2200N invalid XML content: invalid XML declaration"
    );
    let refused = Xml::content(&settings(ServerEncoding::Latin1), "<a>€</a>").unwrap_err();
    assert_eq!(refused.code(), "22P05");
    for (text, is_document) in [("<a/>", true), ("<a/><b/>", false), ("", false), ("plain text", false)] {
        assert_eq!(Xml::content(&utf8, text).unwrap().is_document(), is_document, "{text}");
    }
}

#[test]
fn it_holds_the_text_and_prints_what_the_server_does() {
    let declared = r#"<?xml version="1.0"?><a/>"#;
    let value = document(declared);
    assert_eq!((value.to_string().as_str(), sent(&value).as_slice()), ("<a/>", declared.as_bytes()));
    assert!(!value.is_identical(&document("<a/>")));
    assert!(document("<a/>").is_identical(&Xml::content(&settings(ServerEncoding::Latin1), "<a/>").unwrap()));
    assert_eq!(serde_json::to_string(&value).unwrap(), r#""<a/>""#);
}

#[test]
fn a_received_value_is_sent_as_it_came() {
    // A text no server sends shows that nothing reads it.
    let read = Xml::from_sql(&Type::XML, b"\n<a <b").unwrap();
    assert_eq!((read.to_string().as_str(), sent(&read).as_slice()), ("\n<a <b", b"\n<a <b".as_slice()));
    assert!(Xml::from_sql(&Type::XML, "<a>é</a>".as_bytes()).unwrap().is_document());
}

const EUC_JP: &str = r#"<?xml version="1.0" encoding="EUC_JP"?><a/>"#;

#[test]
#[should_panic(expected = "xml is unanswered: The server's XML library decides")]
fn a_document_of_an_encoding_a_library_may_lack_is_not_read() {
    let _ = document(EUC_JP);
}

#[test]
#[should_panic(expected = "IS DOCUMENT is unanswered: The server's XML library decides")]
fn content_of_an_encoding_a_library_may_lack_is_no_known_document() {
    content(EUC_JP).is_document();
}

#[test]
#[should_panic(expected = "xml is unanswered: The server's XML library decides")]
fn a_document_after_a_byte_order_mark_is_not_read() {
    let _ = document("\u{feff}<a/>");
}

#[test]
#[should_panic(expected = "IS DOCUMENT is unanswered: The server's XML library decides")]
fn content_of_a_byte_order_mark_is_no_known_document() {
    let parts = content("\u{feff}<a/><b/>");
    assert!(!parts.is_document() && parts.to_string() == "\u{feff}<a/><b/>");
    content("\u{feff}<a/>").is_document();
}

#[test]
#[should_panic(expected = "xml is unanswered: The server's encoding is not known.")]
fn a_constructor_needs_the_encoding() {
    let _ = Xml::content(&Settings::default(), "<a/>");
}
