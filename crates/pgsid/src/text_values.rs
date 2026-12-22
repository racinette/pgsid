//! Values of `text`, `varchar`, `bpchar` and `name` for a function: a column gives a plain string,
//! and a parameter takes one.

use crate::evaluator::checkruntime::{make_text_value, name_from_encoded_text, TextConversion, TextValue};
use crate::text_arguments::TextArgument;
use crate::wrap::{conversion, encoding_argument};
use crate::{unanswered, Collation, MaxIdentifierBytes, ServerEncoding, Settings, SqlError};

#[derive(Debug, Clone)]
struct Held {
    value: String,
    encoding: ServerEncoding,
    collation: Collation,
}

impl Held {
    #[track_caller]
    fn new(name: &str, settings: &Settings, value: String, collation: Collation) -> Result<Self, SqlError> {
        let Some(encoding) = settings.server_encoding else {
            unanswered(name, "The server's encoding is not known.", &["serverEncoding"], None)
        };
        match conversion(&value, Some(encoding)) {
            TextConversion::Refused(error) => Err(crate::check::refusal(error)),
            _ => Ok(Self { value, encoding, collation }),
        }
    }
}

macro_rules! text_type {
    ($type:ident, $sql:literal, $default:expr, $cut:expr, $doc:literal, $new:literal) => {
        #[doc = $doc]
        ///
        /// It is made of a string by its constructors, which refuse what the server's encoding
        /// cannot hold, and its parts are private:
        ///
        /// ```compile_fail
        #[doc = concat!("fn string(value: pgsid::", stringify!($type), ") -> String { value.held.value }")]
        /// ```
        #[derive(Debug, Clone)]
        pub struct $type {
            held: Held,
        }

        impl $type {
            #[doc = $new]
            ///
            /// A string the server refuses to read is refused with its error. Panics where the
            /// settings do not have the server's encoding.
            #[track_caller]
            pub fn new(settings: &Settings, value: impl Into<String>) -> Result<Self, SqlError> {
                let default: fn(&Settings) -> Collation = $default;
                Self::made(settings, value.into(), default(settings))
            }

            /// As `new`, with a collation of its own.
            #[track_caller]
            pub fn with_collation(
                settings: &Settings,
                value: impl Into<String>,
                collation: &Collation,
            ) -> Result<Self, SqlError> {
                Self::made(settings, value.into(), collation.clone())
            }

            #[track_caller]
            fn made(settings: &Settings, value: String, collation: Collation) -> Result<Self, SqlError> {
                let cut: fn(&Settings, Held) -> Held = $cut;
                Ok(Self { held: cut(settings, Held::new($sql, settings, value, collation)?) })
            }

            pub fn as_str(&self) -> &str {
                &self.held.value
            }

            pub fn into_string(self) -> String {
                self.held.value
            }

            /// The encoding of the server the value is of.
            pub fn encoding(&self) -> ServerEncoding {
                self.held.encoding
            }

            pub fn collation(&self) -> &Collation {
                &self.held.collation
            }
        }

        impl TextArgument for $type {
            fn string(&self) -> &str {
                self.as_str()
            }
            fn encoding(&self) -> ServerEncoding {
                self.held.encoding
            }
            fn collation(&self) -> &Collation {
                &self.held.collation
            }
        }
    };
}

text_type!(
    Text, "text", Collation::database, |_, held| held,
    "A `text` value for a function: its string, the server's encoding and its collation.",
    "The value of a string, with the database's default collation, whose parts the settings give."
);
text_type!(
    Varchar, "varchar", Collation::database, |_, held| held,
    "A `varchar` value for a function: its string, the server's encoding and its collation. A length limit stays with the column.",
    "The value of a string, with the database's default collation, whose parts the settings give."
);
text_type!(
    Bpchar, "bpchar", Collation::database, |_, held| held,
    "A `bpchar` value for a function: its string, the server's encoding and its collation. A length stays with the column.",
    "The value of a string, with the database's default collation, whose parts the settings give."
);
text_type!(
    Name, "name", |_| Collation::C, identifier,
    "A `name` value for a function: its string, the server's encoding and its collation. A string longer than the server's limit on an identifier's bytes is cut to it, at the end of a character; one that may be longer panics where the settings do not have the limit.",
    "The value of a string, with the collation `C`."
);

#[track_caller]
fn identifier(settings: &Settings, held: Held) -> Held {
    let limit = settings.max_identifier_bytes;
    let kept = name_from_encoded_text(
        make_text_value(&held.value),
        limit.map_or(-1, MaxIdentifierBytes::get),
        encoding_argument(Some(held.encoding)),
    );
    match kept {
        TextValue::Value(value) => Held { value, ..held },
        _ if limit.is_none() => unanswered(
            "name",
            "The server's limit on an identifier's bytes is not known.",
            &["maxIdentifierBytes"],
            None,
        ),
        _ => unanswered(
            "name",
            "The server cuts the text within the bytes of a character, which no string holds.",
            &[],
            None,
        ),
    }
}
