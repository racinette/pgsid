//! PostgreSQL's xml: a document or content, as its text.

use std::error::Error;
use std::fmt;
use std::sync::OnceLock;

use bytes::{BufMut, BytesMut};
use postgres_types::{to_sql_checked, Format, FromSql, IsNull, Kind, ToSql, Type};

use super::evaluator::{checkruntime as runtime, pg_catalog as operations};
use super::server_encoding::{carry, of_settings, CarriesSettings};
use super::settings::XmlOption;
use super::temporal::accepts_base;
use super::wrap::encoding_argument;
use super::{unanswered, ServerEncoding, Settings, SqlError};

type BoxError = Box<dyn Error + Sync + Send>;

/// A PostgreSQL xml value: a document, or content, which may hold several elements or text alone.
/// [`Xml::document`] and [`Xml::content`] make one of text. Neither reads the session's `xmloption`,
/// which decides what a bare text is, so there is no `FromStr`.
///
/// The server has no equality for xml, so there is none here; [`Xml::is_identical`] compares the text
/// held.
///
/// Its parts are private:
///
/// ```compile_fail
/// fn text(value: pgsid::Xml) -> String { value.0 }
/// ```
#[derive(Clone)]
pub struct Xml {
    encoding: Option<ServerEncoding>,
    // The text the server stores, or the one it sent, which it prints without some declarations.
    text: String,
    received: bool,
    document: OnceLock<Option<bool>>,
}

impl Xml {
    /// The document of a text, read as `XMLPARSE(DOCUMENT …)` reads it: one element, with comments
    /// and processing instructions beside it. The text is kept as written.
    ///
    /// What the server refuses is refused with its error, without the parser's detail. Panics where
    /// the settings do not have the server's encoding, or where the server's XML library may refuse
    /// the text: for a byte order mark it begins with, or for the encoding its declaration names,
    /// unless that is `UTF-8`, `UTF-16`, `ISO-8859-1` or `US-ASCII`.
    #[track_caller]
    pub fn document(settings: &Settings, value: &str) -> Result<Self, SqlError> {
        let read = Self::parsed(settings, value, true)?;
        let _ = read.document.set(Some(true));
        Ok(read)
    }

    /// The content of a text, read as `XMLPARSE(CONTENT …)` reads it: elements and text side by
    /// side, or nothing, and a document too. The text is kept as written. It refuses and panics as
    /// [`Xml::document`] does, but a declaration may name any encoding unless the text has a DOCTYPE,
    /// and a byte order mark is text.
    #[track_caller]
    pub fn content(settings: &Settings, value: &str) -> Result<Self, SqlError> {
        Self::parsed(settings, value, false)
    }

    // Whether a text is well formed is the same in every encoding that holds it.
    #[track_caller]
    fn parsed(settings: &Settings, value: &str, document: bool) -> Result<Self, SqlError> {
        let encoding = of_settings("xml", settings, value)?;
        let mode = if document { 1 } else { 2 };
        match operations::xml_from_text_context(runtime::make_text_value(value), mode, true) {
            runtime::XmlValue::Value(text) => {
                Ok(Self { encoding: Some(encoding), text, received: false, document: OnceLock::new() })
            }
            runtime::XmlValue::Error(error) => Err(crate::check::refusal(error)),
            _ => library_decides("xml"),
        }
    }

    /// Whether the value is one document, as the server's `IS DOCUMENT` tells. Panics where the
    /// server's XML library may refuse the text, as [`Xml::document`] does.
    #[track_caller]
    pub fn is_document(&self) -> bool {
        self.document_answer().unwrap_or_else(|| library_decides("IS DOCUMENT"))
    }
    // Whether the value is a document, or nothing where the server's XML library decides.
    pub(crate) fn document_answer(&self) -> Option<bool> {
        *self.document.get_or_init(|| match operations::xml_is_document_context(self.payload(), true) {
            runtime::BoolValue::Value(document) => Some(document),
            _ => None,
        })
    }

    /// Whether the values hold the same text, a declaration included: `<a/>` and `<a></a>` differ,
    /// and so do a value and what the server sends back of it, where it drops the declaration.
    pub fn is_identical(&self, other: &Self) -> bool {
        self.text == other.text
    }

    pub(crate) fn of_payload(text: String) -> Self {
        Self { encoding: None, text, received: false, document: OnceLock::new() }
    }
    pub(crate) fn payload(&self) -> runtime::XmlValue {
        runtime::XmlValue::Value(self.text.clone())
    }
    pub(crate) fn text(&self) -> &str {
        &self.text
    }
    pub(crate) fn encoding(&self) -> Option<ServerEncoding> {
        self.encoding
    }
    // The error a session of the settings reads the value with, whose `xmloption` is `document` and
    // the value none; nothing where it takes the value, or where the option is not known or the server's
    // XML library decides.
    pub(crate) fn reading_refusal(&self, settings: &Settings) -> Option<runtime::SqlError> {
        if settings.xml_option != Some(XmlOption::Document) || self.document_answer() != Some(false) {
            return None;
        }
        match operations::xml_from_text_context(runtime::make_text_value(&self.text), 1, true) {
            runtime::XmlValue::Error(error) => Some(error),
            _ => unreachable!("content that is no document is not read as one"),
        }
    }
}

#[track_caller]
fn library_decides(name: &str) -> ! {
    unanswered(name, "The server's XML library decides whether it takes the text: it may refuse the encoding the declaration names, or a byte order mark.", &[], None)
}

/// What the server prints: the text, without a declaration of version 1.0 or an encoding alone.
impl fmt::Display for Xml {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.received {
            return formatter.write_str(&self.text);
        }
        match operations::xml_to_output_text(self.payload()) {
            runtime::TextValue::Value(text) => formatter.write_str(&text),
            _ => unreachable!("an xml value has a text"),
        }
    }
}

impl fmt::Debug for Xml {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "Xml({self})")
    }
}

/// The type an xml parameter is written by to be sent as text, which `ToSql` alone cannot be asked for.
#[doc(hidden)]
pub fn xml_text_type() -> Type {
    Type::new("xml".to_owned(), Type::XML.oid(), Kind::Simple, "pgsid".to_owned())
}
// The type of a parameter with xml_text_type in place of xml, itself or under domains.
pub(crate) fn as_text(ty: &Type) -> Option<Type> {
    match ty.kind() {
        Kind::Domain(base) => {
            Some(Type::new(ty.name().to_owned(), ty.oid(), Kind::Domain(as_text(base)?), ty.schema().to_owned()))
        }
        _ => (*ty == Type::XML).then(xml_text_type),
    }
}

impl CarriesSettings for Xml {
    fn carry_settings(&mut self, settings: &Settings) {
        carry(&mut self.encoding, settings);
    }
}

// The text the server sends in either format, since the client's encoding is UTF8.
impl<'a> FromSql<'a> for Xml {
    fn from_sql(_: &Type, raw: &'a [u8]) -> Result<Self, BoxError> {
        let text = std::str::from_utf8(raw)?.to_owned();
        Ok(Self { encoding: None, text, received: true, document: OnceLock::new() })
    }
    fn accepts(ty: &Type) -> bool {
        accepts_base(ty, &Type::XML)
    }
}

/// Sent in the binary format, which the server reads in the encoding the text's declaration names, so
/// the text is written in that one. It is an error where the declaration names an encoding the server
/// does not know, or where the text is beyond ASCII and the encoding is neither UTF8 nor LATIN1.
///
/// A [`Client`](crate::Client) sends a parameter that is an xml value alone as text, which takes any
/// declaration.
impl ToSql for Xml {
    fn to_sql(&self, ty: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
        if accepts_base(ty, &xml_text_type()) {
            out.put_slice(self.text.as_bytes());
            return Ok(IsNull::No);
        }
        match operations::xml_to_binary(runtime::make_text_value(&self.text), encoding_argument(self.encoding)) {
            runtime::ByteaValue::Value(bytes) => {
                out.put_slice(&bytes);
                Ok(IsNull::No)
            }
            runtime::ByteaValue::Error(error) => Err(format!(
                "an xml value cannot be sent in the binary format: {}. A text parameter cast to the type, as in \
                 $1::text::xml or $1::text[]::xml[], takes any declaration",
                runtime::sql_error_message(error).message
            )
            .into()),
            _ => unreachable!("a text has a binary form or not"),
        }
    }
    fn accepts(ty: &Type) -> bool {
        accepts_base(ty, &Type::XML) || accepts_base(ty, &xml_text_type())
    }
    fn encode_format(&self, ty: &Type) -> Format {
        if accepts_base(ty, &xml_text_type()) {
            Format::Text
        } else {
            Format::Binary
        }
    }
    to_sql_checked!();
}

/// What the server prints, as a string.
impl serde::Serialize for Xml {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}
