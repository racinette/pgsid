//! PostgreSQL's json and jsonb: a document, held as its text and as the evaluator's document, each made
//! once something first needs it.

use std::error::Error;
use std::fmt;
use std::hash::{Hash, Hasher};
use std::marker::PhantomData;
use std::sync::OnceLock;

use bytes::{BufMut, BytesMut};
use postgres_types::{to_sql_checked, FromSql, IsNull, ToSql, Type};
use serde::de::DeserializeOwned;
use serde::{Serialize, Serializer};

use super::evaluator::{checkruntime as runtime, pg_catalog as operations};
use super::json_numbers::holds_unwritten_number;
use super::server_encoding::{carry, of_settings, same, undecided, utf8, CarriesSettings};
use super::temporal::accepts_base;
use super::{unanswered, Collation, ServerEncoding, Settings, SqlError};

type BoxError = Box<dyn Error + Sync + Send>;

// The text is there wherever the payload is not.
#[derive(Clone)]
struct Held<Payload> {
    encoding: Option<ServerEncoding>,
    text: OnceLock<String>,
    payload: OnceLock<Payload>,
    // Whether every server reads the document: its stack may refuse one nested deep.
    sure: OnceLock<bool>,
}

impl<Payload> Held<Payload> {
    fn sent(text: String) -> Self {
        Self { encoding: None, text: text.into(), payload: OnceLock::new(), sure: OnceLock::new() }
    }
    // The payload, which `read` makes of the text at the first call. Panics on a text that is no
    // document.
    #[track_caller]
    fn payload(&self, name: &str, read: impl FnOnce(&str) -> Option<Payload>) -> &Payload {
        if self.payload.get().is_none() {
            match read(self.text.get().expect("a value without its document has its text")) {
                Some(payload) => drop(self.payload.set(payload)),
                None => panic!("pgsid: the server sent an invalid {name}"),
            }
        }
        self.payload.get().expect("the document was read")
    }
}

/// Why a [`Json`] or a [`Jsonb`] has no value of the type asked for.
#[derive(Debug)]
#[non_exhaustive]
pub enum JsonError {
    /// The text does not decode into the type, or is no document.
    Decode(serde_json::Error),
}
impl fmt::Display for JsonError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Decode(error) => error.fmt(formatter),
        }
    }
}
impl Error for JsonError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::Decode(error) => Some(error),
        }
    }
}

/// A PostgreSQL json value: the text of one document, kept as written. [`Json::new`] makes one of a
/// value serde writes, and [`Json::parse`] of text. SQL NULL is `None` around it; the document `null`
/// is a value.
///
/// The server has no equality for json, so there is none here; [`Json::is_identical`] compares the
/// texts. There is no `FromStr`, which cannot be given the settings.
///
/// ```compile_fail
/// fn equal(left: pgsid::Json, right: pgsid::Json) -> bool { left == right }
/// ```
pub struct Json<T = serde_json::Value> {
    held: Held<runtime::JsonPayload>,
    value: PhantomData<fn() -> T>,
}

/// A PostgreSQL jsonb value: one document, whose text the server writes in one form. [`Jsonb::new`]
/// makes one of a value serde writes, and [`Jsonb::parse`] of text. SQL NULL is `None` around it; the
/// document `null` is a value.
///
/// Equality is the server's, and the hash agrees with it. There is no order, which reads the database's
/// default collation, and no `FromStr`, which cannot be given the settings.
///
/// ```compile_fail
/// fn before(left: pgsid::Jsonb, right: pgsid::Jsonb) -> bool { left < right }
/// ```
pub struct Jsonb<T = serde_json::Value> {
    held: Held<runtime::JsonbPayload>,
    // The database's default collation, which orders the strings.
    collation: Option<Collation>,
    value: PhantomData<fn() -> T>,
}

// The text of a value as serde_json writes it, which refuses what it would change without a word: a
// number that is not finite, which it writes as null.
fn serialised<T: Serialize + ?Sized>(value: &T) -> Result<String, SqlError> {
    let refused = |reason: &str| SqlError::new("22023".to_owned(), format!("a value has no JSON document: {reason}"));
    let text = serde_json::to_string(value).map_err(|error| refused(&error.to_string()))?;
    if text.contains("null") && holds_unwritten_number(value) {
        return Err(refused("a number is not finite"));
    }
    Ok(text)
}

#[track_caller]
fn undecided_depth(name: &str) -> ! {
    unanswered(name, "The server's stack and memory decide whether it reads a document so deep or so large.", &[], None)
}

impl<T: Serialize> Json<T> {
    /// The json of a value, as serde_json writes it.
    ///
    /// What has no document is refused with the code `22023`: a map whose key is no string, a number
    /// that is not finite, and what the value's own `Serialize` refuses. A character the server's
    /// encoding lacks is refused with the server's error. Panics where the settings do not have the
    /// server's encoding, and for a document nested deeper than 500 levels, which a server may refuse to
    /// read.
    #[track_caller]
    pub fn new(settings: &Settings, value: &T) -> Result<Self, SqlError> {
        Self::parse(settings, &serialised(value)?)
    }
}

impl<T> Json<T> {
    /// The json of a text, which is kept as written: its spaces, the order of its keys, a key given
    /// twice and how a number is spelled.
    ///
    /// What the server refuses is refused with its error, without the parser's detail. Panics as
    /// [`Json::new`] does.
    #[track_caller]
    pub fn parse(settings: &Settings, text: &str) -> Result<Self, SqlError> {
        let encoding = of_settings("json", settings, text)?;
        match operations::json_from_text(runtime::make_text_value(text)) {
            runtime::JsonValue::Value(payload) => Ok(Self::of(Held {
                encoding: Some(encoding),
                text: text.to_owned().into(),
                payload: payload.into(),
                sure: true.into(),
            })),
            runtime::JsonValue::Error(error) => Err(crate::check::refusal(error)),
            _ => undecided_depth("json"),
        }
    }

    /// Whether the values hold the same text, character by character.
    pub fn is_identical(&self, other: &Self) -> bool {
        self.text() == other.text()
    }

    fn of(held: Held<runtime::JsonPayload>) -> Self {
        Self { held, value: PhantomData }
    }
    pub(crate) fn of_payload(payload: runtime::JsonPayload) -> Self {
        let held = Held::sent(payload.source.clone());
        Self::of(Held { payload: payload.into(), ..held })
    }
    fn text(&self) -> &str {
        self.held.text.get().expect("a json value has its text")
    }
    #[track_caller]
    pub(crate) fn payload(&self) -> &runtime::JsonPayload {
        self.held.payload("json", |text| match runtime::make_json_value(text) {
            runtime::JsonValue::Value(payload) => Some(payload),
            _ => None,
        })
    }
    fn surely_read(&self) -> bool {
        *self.held.sure.get_or_init(|| {
            matches!(operations::json_sent_value(self.payload().clone()), runtime::JsonValue::Value(_))
        })
    }
}

impl<T: Serialize> Jsonb<T> {
    /// The jsonb of a value, as serde_json writes it.
    ///
    /// What [`Json::new`] refuses is refused, and a string with the character U+0000, which the server's
    /// jsonb refuses. Panics where the settings do not have the server's encoding, under `LATIN1` for a
    /// key beyond ASCII beside another, and for a document nested deeper than 500 levels, which a server
    /// may refuse to read. The value takes the database's default collation from the settings where they
    /// have it.
    #[track_caller]
    pub fn new(settings: &Settings, value: &T) -> Result<Self, SqlError> {
        Self::read(settings, &serialised(value)?, true)
    }
}

impl<T> Jsonb<T> {
    /// The jsonb of a text, read as `jsonb` input reads it: of a key given twice the last is kept, and a
    /// number keeps every digit.
    ///
    /// What the server refuses is refused with its error, without the parser's detail. Panics as
    /// [`Jsonb::new`] does, and for an escape beyond ASCII, such as `\u00e9`, under another encoding
    /// than `UTF8`.
    #[track_caller]
    pub fn parse(settings: &Settings, text: &str) -> Result<Self, SqlError> {
        Self::read(settings, text, false)
    }

    // `escapes` tells whether an escape beyond ASCII is one the serialiser wrote of a character it was
    // given, rather than one the server converts to its encoding.
    #[track_caller]
    fn read(settings: &Settings, text: &str, escapes: bool) -> Result<Self, SqlError> {
        let encoding = of_settings("jsonb", settings, text)?;
        let of_utf8 = utf8(Some(encoding));
        let read = |utf8| runtime::jsonb_from_text_context(runtime::make_text_value(text), utf8);
        let payload = match read(escapes || of_utf8) {
            runtime::JsonbValue::Value(payload) => payload,
            runtime::JsonbValue::Error(error) => return Err(crate::check::refusal(error)),
            _ => {
                if !escapes && !of_utf8 && matches!(read(true), runtime::JsonbValue::Value(_) | runtime::JsonbValue::Error(_)) {
                    undecided("jsonb", Some(encoding))
                }
                undecided_depth("jsonb")
            }
        };
        let made = Self {
            held: Held { encoding: Some(encoding), text: OnceLock::new(), payload: payload.into(), sure: true.into() },
            collation: Some(Collation::DEFAULT.within(settings)),
            value: PhantomData,
        };
        if !of_utf8 {
            // A server of LATIN1 has keys beyond ASCII in an order of its own, which is not written here.
            let ordered = || runtime::jsonb_to_text(runtime::JsonbValue::Value(made.payload().clone()));
            if encoding == ServerEncoding::Latin1 && !matches!(ordered(), runtime::TextValue::Value(_)) {
                undecided("jsonb", Some(encoding))
            }
            of_settings("jsonb", settings, made.text())?;
        }
        Ok(made)
    }

    /// Whether the values have the same text: `1.0` and `1.00`, which are equal, differ.
    pub fn is_identical(&self, other: &Self) -> bool {
        self.text() == other.text()
    }

    /// A string two values share exactly when they are equal.
    #[track_caller]
    pub fn key(&self) -> String {
        match operations::jsonb_key_text(self.payload().clone()) {
            runtime::TextValue::Value(key) => key,
            _ => unreachable!("a document has a key"),
        }
    }

    fn of(held: Held<runtime::JsonbPayload>) -> Self {
        Self { held, collation: None, value: PhantomData }
    }
    pub(crate) fn of_payload(payload: runtime::JsonbPayload) -> Self {
        Self::of(Held { encoding: None, text: OnceLock::new(), payload: payload.into(), sure: OnceLock::new() })
    }
    fn text(&self) -> &str {
        self.held.text.get_or_init(|| {
            let payload = self.held.payload.get().expect("a value without its text has its document");
            match operations::jsonb_text_context(runtime::JsonbValue::Value(payload.clone()), true) {
                runtime::TextValue::Value(text) => text,
                _ => unreachable!("a document has a text"),
            }
        })
    }
    #[track_caller]
    pub(crate) fn payload(&self) -> &runtime::JsonbPayload {
        self.held.payload("jsonb", |text| match runtime::jsonb_from_output_text(runtime::make_text_value(text)) {
            runtime::JsonbValue::Value(payload) => Some(payload),
            _ => None,
        })
    }
    fn surely_read(&self) -> bool {
        *self.held.sure.get_or_init(|| {
            matches!(operations::jsonb_sent_value(self.payload().clone()), runtime::JsonbValue::Value(_))
        })
    }
    pub(crate) fn collation(&self) -> Option<&Collation> {
        self.collation.as_ref()
    }
}

/// The server's `=`: a number is compared by its value, so that `1.0` equals `1.00`, and keys in any
/// order. Panics for values of two server encodings.
impl<T> PartialEq for Jsonb<T> {
    #[track_caller]
    fn eq(&self, other: &Self) -> bool {
        same("jsonb_eq", self.held.encoding, other.held.encoding);
        if let (Some(left), Some(right)) = (self.held.text.get(), other.held.text.get()) {
            if left == right {
                return true;
            }
        }
        let value = |of: &Self| runtime::JsonbValue::Value(of.payload().clone());
        match operations::sql__pg_catalog__jsonb_eq__tfah(value(self), value(other)) {
            runtime::BoolValue::Value(equal) => equal,
            _ => unreachable!("two documents are equal or not"),
        }
    }
}
impl<T> Eq for Jsonb<T> {}
impl<T> Hash for Jsonb<T> {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.key().hash(state);
    }
}

impl<T> Clone for Json<T> {
    fn clone(&self) -> Self {
        Self::of(self.held.clone())
    }
}
impl<T> Clone for Jsonb<T> {
    fn clone(&self) -> Self {
        Self { held: self.held.clone(), collation: self.collation.clone(), value: PhantomData }
    }
}

impl<T> CarriesSettings for Json<T> {
    fn carry_settings(&mut self, settings: &Settings) {
        carry(&mut self.held.encoding, settings);
    }
}
impl<T> CarriesSettings for Jsonb<T> {
    fn carry_settings(&mut self, settings: &Settings) {
        carry(&mut self.held.encoding, settings);
        self.collation.get_or_insert_with(|| Collation::DEFAULT.within(settings));
    }
}

/// A json or jsonb value as generated code reads it, whatever type its document decodes into.
#[doc(hidden)]
pub trait Document {
    fn document_text(&self) -> &str;
    fn encoding(&self) -> Option<ServerEncoding>;
}

impl<D: Document> Document for &D {
    fn document_text(&self) -> &str {
        (**self).document_text()
    }
    fn encoding(&self) -> Option<ServerEncoding> {
        (**self).encoding()
    }
}

macro_rules! document {
    ($type:ident, $sql:ident, $name:literal, $version:expr) => {
        impl<T: DeserializeOwned> $type<T> {
            /// The document decoded as serde_json decodes it, anew at each call, or why it does not
            /// decode.
            pub fn value(&self) -> Result<T, JsonError> {
                serde_json::from_str(self.text()).map_err(JsonError::Decode)
            }
        }
        impl<T> Document for $type<T> {
            fn document_text(&self) -> &str {
                self.text()
            }
            fn encoding(&self) -> Option<ServerEncoding> {
                self.held.encoding
            }
        }
        /// The text, as the server prints it.
        impl<T> fmt::Display for $type<T> {
            fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str(self.text())
            }
        }
        impl<T> fmt::Debug for $type<T> {
            fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                write!(formatter, concat!(stringify!($type), "({})"), self.text())
            }
        }
        // The document itself, as serde_json writes it: another format is given it as the serde_json type
        // of raw text.
        impl<T> Serialize for $type<T> {
            fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serde_json::from_str::<&serde_json::value::RawValue>(self.text())
                    .map_err(serde::ser::Error::custom)?
                    .serialize(serializer)
            }
        }
        // The text is kept and not read: one that is no document panics only where something needs the
        // document.
        impl<'a, T> FromSql<'a> for $type<T> {
            fn from_sql(_: &Type, raw: &'a [u8]) -> Result<Self, BoxError> {
                let version: &[u8] = $version;
                let text = raw.strip_prefix(version).ok_or(concat!("unsupported ", $name, " version"))?;
                Ok(Self::of(Held::sent(std::str::from_utf8(text)?.to_owned())))
            }
            fn accepts(ty: &Type) -> bool {
                accepts_base(ty, &Type::$sql)
            }
        }
        impl<T> ToSql for $type<T> {
            fn to_sql(&self, _: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
                out.put_slice($version);
                out.put_slice(self.text().as_bytes());
                Ok(IsNull::No)
            }
            fn accepts(ty: &Type) -> bool {
                accepts_base(ty, &Type::$sql)
            }
            to_sql_checked!();
        }
    };
}
document!(Json, JSON, "json", b"");
// The binary format of a jsonb is a version byte, then the text.
document!(Jsonb, JSONB, "jsonb", b"\x01");

/// The value as every server reads it, unknown where one may refuse a document nested so deep.
#[track_caller]
pub(crate) fn sent_json<T>(value: &Json<T>) -> runtime::JsonValue {
    match value.surely_read() {
        true => runtime::JsonValue::Value(value.payload().clone()),
        false => runtime::JsonValue::Unknown,
    }
}
#[track_caller]
pub(crate) fn sent_jsonb<T>(value: &Jsonb<T>) -> runtime::JsonbValue {
    match value.surely_read() {
        true => runtime::JsonbValue::Value(value.payload().clone()),
        false => runtime::JsonbValue::Unknown,
    }
}
