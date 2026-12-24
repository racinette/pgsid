//! PostgreSQL's jsonpath. A value read from a row keeps the server's text, and its path is read once
//! something first needs it.

use std::error::Error;
use std::fmt;
use std::sync::OnceLock;

use bytes::{BufMut, BytesMut};
use postgres_types::{to_sql_checked, FromSql, IsNull, ToSql, Type};

use super::evaluator::{checkruntime as runtime, pg_catalog as operations};
use super::server_encoding::{carry, of_settings, undecided, utf8, CarriesSettings};
use super::setting_arguments::default_collation_c;
use super::temporal::accepts_base;
use super::wrap::encoding_argument;
use super::{unanswered, ServerEncoding, Settings, SqlError};

type BoxError = Box<dyn Error + Sync + Send>;

/// A PostgreSQL jsonpath: a path into a JSON document.
///
/// The server has no equality for it, so there is none here; [`Jsonpath::is_identical`] compares the
/// texts. Its parts are private:
///
/// ```compile_fail
/// fn text(value: pgsid::Jsonpath) -> String { value.text }
/// ```
#[derive(Clone)]
pub struct Jsonpath {
    encoding: Option<ServerEncoding>,
    // The text the server prints, or the path it is printed of: one at least.
    text: OnceLock<String>,
    path: OnceLock<runtime::JsonpathPayload>,
}

impl Jsonpath {
    /// The path of a text, read as `jsonpath` input reads it. The server keeps a normal form, which
    /// `Display` writes. What it refuses is refused with its error.
    ///
    /// The settings' `server_encoding` must be known. A `like_regex` without the flag `q` is compiled
    /// under the database's default collation, so the settings' `default_collation` must be `C` for one.
    /// Panics otherwise, and where another encoding than `UTF8` decides a path beyond ASCII: one with a
    /// backslash, and under `SQL_ASCII` one with such a `like_regex` too.
    #[track_caller]
    pub fn parse(settings: &Settings, text: &str) -> Result<Self, SqlError> {
        let encoding = of_settings("jsonpath", settings, text)?;
        let read = |collation_c| {
            operations::jsonpath_from_encoded_text(
                runtime::make_text_value(text),
                collation_c,
                encoding_argument(Some(encoding)),
            )
        };
        let known = default_collation_c(settings);
        match read(known) {
            runtime::JsonpathValue::Value(path) => Ok(Self { encoding: Some(encoding), ..Self::of_payload(path) }),
            runtime::JsonpathValue::Error(error) => Err(super::check::refusal(error)),
            runtime::JsonpathValue::Unimplemented => {
                unanswered("jsonpath", "The evaluator does not compile its regular expression.", &[], None)
            }
            _ if !known && !matches!(read(true), runtime::JsonpathValue::Unknown) => unanswered(
                "jsonpath",
                "The database's default collation, which its like_regex is compiled under, is not known to be C.",
                &["defaultCollation"],
                None,
            ),
            _ => undecided("jsonpath", Some(encoding)),
        }
    }
    /// Whether the server prints the two paths alike.
    pub fn is_identical(&self, other: &Self) -> bool {
        self.text() == other.text()
    }

    pub(crate) fn text(&self) -> &str {
        self.text.get_or_init(|| {
            let path = self.path.get().expect("a value without its text has its path");
            match operations::jsonpath_to_text(runtime::JsonpathValue::Value(path.clone())) {
                runtime::TextValue::Value(text) => text,
                _ => unreachable!("a jsonpath has a text"),
            }
        })
    }
    pub(crate) fn encoding(&self) -> Option<ServerEncoding> {
        self.encoding
    }
    // The path, which a text the server sent is read for at the first call. Panics where the text is
    // none.
    #[track_caller]
    pub(crate) fn path(&self) -> &runtime::JsonpathPayload {
        if self.path.get().is_none() {
            match operations::jsonpath_from_coerced_source_utf8(runtime::make_text_value(self.text())) {
                runtime::JsonpathValue::Value(path) => drop(self.path.set(path)),
                _ => panic!("pgsid: the server sent an invalid jsonpath"),
            }
        }
        self.path.get().expect("the path was just read")
    }
    // The path for a function, which the evaluator gives as a server of UTF8 does.
    #[track_caller]
    pub(crate) fn payload(&self) -> &runtime::JsonpathPayload {
        if !utf8(self.encoding) && !self.text().is_ascii() {
            undecided("jsonpath", self.encoding)
        }
        self.path()
    }
    pub(crate) fn of_payload(path: runtime::JsonpathPayload) -> Self {
        Self { encoding: None, text: OnceLock::new(), path: OnceLock::from(path) }
    }
}
/// The text the server prints: its keys quoted and `lax` left out, as `$."a"[*]?(@ > 1)`.
impl fmt::Display for Jsonpath {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.text())
    }
}
impl fmt::Debug for Jsonpath {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "Jsonpath({self})")
    }
}
/// The text, as a string.
impl serde::Serialize for Jsonpath {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.text())
    }
}
impl CarriesSettings for Jsonpath {
    fn carry_settings(&mut self, settings: &Settings) {
        carry(&mut self.encoding, settings);
    }
}
// The binary format is a version byte, then the text.
const VERSION: u8 = 1;
impl<'a> FromSql<'a> for Jsonpath {
    fn from_sql(_: &Type, raw: &'a [u8]) -> Result<Self, BoxError> {
        match raw.split_first() {
            Some((&VERSION, text)) => Ok(Self {
                encoding: None,
                text: OnceLock::from(std::str::from_utf8(text)?.to_owned()),
                path: OnceLock::new(),
            }),
            _ => Err("unsupported jsonpath version".into()),
        }
    }
    fn accepts(ty: &Type) -> bool {
        accepts_base(ty, &Type::JSONPATH)
    }
}
impl ToSql for Jsonpath {
    fn to_sql(&self, _: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
        out.put_u8(VERSION);
        out.put_slice(self.text().as_bytes());
        Ok(IsNull::No)
    }
    fn accepts(ty: &Type) -> bool {
        accepts_base(ty, &Type::JSONPATH)
    }
    to_sql_checked!();
}
