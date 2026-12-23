//! PostgreSQL types whose value is their text: jsonpath and ACL items.

use std::error::Error;
use std::fmt;

use bytes::{BufMut, BytesMut};
use postgres_types::{to_sql_checked, Format, FromSql, IsNull, Kind, ToSql, Type};

type BoxError = Box<dyn Error + Sync + Send>;

fn named(ty: &Type, name: &str) -> bool {
    match ty.kind() {
        Kind::Domain(base) => named(base, name),
        _ => ty.schema() == "pg_catalog" && ty.name() == name,
    }
}
fn utf8(raw: &[u8]) -> Result<String, BoxError> {
    Ok(std::str::from_utf8(raw)?.to_owned())
}

macro_rules! text_value {
    ($type:ident, $doc:expr) => {
        #[doc = $doc]
        #[derive(Debug, Clone, PartialEq, Eq, Hash)]
        pub struct $type(pub String);
        impl fmt::Display for $type {
            fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str(&self.0)
            }
        }
    };
}
// A value sent as its text, which the server reads with the type's input function.
macro_rules! text_parameter {
    ($type:ident, $sql:expr) => {
        impl ToSql for $type {
            fn to_sql(&self, _: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
                out.put_slice(self.0.as_bytes());
                Ok(IsNull::No)
            }
            fn accepts(ty: &Type) -> bool {
                named(ty, $sql)
            }
            fn encode_format(&self, _: &Type) -> Format {
                Format::Text
            }
            to_sql_checked!();
        }
    };
}

text_value!(Jsonpath, "A jsonpath expression, as its text.");
text_value!(Aclitem, "An access privilege item, as its text. The server has no binary output for it, so it can be written but not read.");

text_parameter!(Jsonpath, "jsonpath");
text_parameter!(Aclitem, "aclitem");

// jsonpath's binary format is a version byte, then the text.
impl<'a> FromSql<'a> for Jsonpath {
    fn from_sql(_: &Type, raw: &'a [u8]) -> Result<Self, BoxError> {
        match raw.split_first() {
            Some((1, text)) => Ok(Self(utf8(text)?)),
            _ => Err("unsupported jsonpath version".into()),
        }
    }
    fn accepts(ty: &Type) -> bool {
        named(ty, "jsonpath")
    }
}
impl<'a> FromSql<'a> for Aclitem {
    fn from_sql(_: &Type, _: &'a [u8]) -> Result<Self, BoxError> {
        Err("aclitem has no binary format".into())
    }
    fn accepts(ty: &Type) -> bool {
        named(ty, "aclitem")
    }
}
