//! PostgreSQL's aclitem: privileges one role grants another, as its text.

use std::error::Error;
use std::fmt;
use std::sync::OnceLock;

use bytes::{BufMut, BytesMut};
use postgres_types::{to_sql_checked, Format, FromSql, IsNull, ToSql, Type};

use super::evaluator::{checkruntime as runtime, pg_catalog as operations};
use super::server_encoding::{carry, CarriesSettings};
use super::temporal::accepts_base;
use super::wrap::encoding_argument;
use super::{MaxIdentifierBytes, ServerEncoding, Settings};

type BoxError = Box<dyn Error + Sync + Send>;

/// A PostgreSQL aclitem: privileges one role grants another, as `reader=r/postgres`.
///
/// The server's `=` compares the identifiers of the roles, which the value does not hold, so there is
/// no equality here; [`Aclitem::is_identical`] compares the texts.
///
/// The server has no binary form for it: a value can be written, as text, and not read, and not written
/// inside another value. Its text is private:
///
/// ```compile_fail
/// fn text(value: pgsid::Aclitem) -> String { value.text }
/// ```
#[derive(Clone)]
pub struct Aclitem {
    text: String,
    encoding: Option<ServerEncoding>,
    limit: Option<MaxIdentifierBytes>,
    read: OnceLock<runtime::AclitemValue>,
}

impl Aclitem {
    /// The aclitem of a text. Nothing is read of it here, since only the server knows its roles: it
    /// refuses a text that is none when it is sent. The value takes the settings' `server_encoding` and
    /// `max_identifier_bytes`, which tell whether a role's name is too long.
    pub fn from_text(settings: &Settings, text: &str) -> Self {
        Self {
            text: text.to_owned(),
            encoding: settings.server_encoding,
            limit: settings.max_identifier_bytes,
            read: OnceLock::new(),
        }
    }
    /// Whether the texts are the same.
    pub fn is_identical(&self, other: &Self) -> bool {
        self.text == other.text
    }

    pub(crate) fn text(&self) -> &str {
        &self.text
    }
    pub(crate) fn encoding(&self) -> Option<ServerEncoding> {
        self.encoding
    }
    // The evaluator's value, read of the text once: the error of the server's input where the text is
    // none, and unknown where it names a role, which only the server knows.
    pub(crate) fn value(&self) -> runtime::AclitemValue {
        self.read.get_or_init(|| read(&self.text, self.limit, self.encoding)).clone()
    }
    // The same under a check's settings, which hold where they are not the value's own.
    pub(crate) fn value_under(
        &self,
        limit: Option<MaxIdentifierBytes>,
        encoding: Option<ServerEncoding>,
    ) -> runtime::AclitemValue {
        let number = |limit: Option<MaxIdentifierBytes>| limit.map(MaxIdentifierBytes::get);
        if encoding == self.encoding && number(limit) == number(self.limit) {
            return self.value();
        }
        read(&self.text, limit, encoding)
    }
}
fn read(text: &str, limit: Option<MaxIdentifierBytes>, encoding: Option<ServerEncoding>) -> runtime::AclitemValue {
    operations::aclitem_from_text_encoding(
        super::wrap::text(text),
        limit.map_or(-1, MaxIdentifierBytes::get),
        encoding_argument(encoding),
    )
}
/// The text, as it was given.
impl fmt::Display for Aclitem {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.text)
    }
}
impl fmt::Debug for Aclitem {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "Aclitem({})", self.text)
    }
}
/// The text, as a string.
impl serde::Serialize for Aclitem {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.text)
    }
}
impl CarriesSettings for Aclitem {
    fn carry_settings(&mut self, settings: &Settings) {
        carry(&mut self.encoding, settings);
        self.limit = self.limit.or(settings.max_identifier_bytes);
        self.read = OnceLock::new();
    }
}
impl<'a> FromSql<'a> for Aclitem {
    fn from_sql(_: &Type, _: &'a [u8]) -> Result<Self, BoxError> {
        Err("aclitem has no binary format".into())
    }
    fn accepts(ty: &Type) -> bool {
        accepts_base(ty, &Type::ACLITEM)
    }
}
impl ToSql for Aclitem {
    fn to_sql(&self, _: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
        out.put_slice(self.text.as_bytes());
        Ok(IsNull::No)
    }
    fn accepts(ty: &Type) -> bool {
        accepts_base(ty, &Type::ACLITEM)
    }
    fn encode_format(&self, _: &Type) -> Format {
        Format::Text
    }
    to_sql_checked!();
}
