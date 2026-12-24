//! PostgreSQL's vectors, the lists the catalogs hold: int2vector and oidvector.

use std::cmp::Ordering;
use std::error::Error;
use std::fmt;
use std::hash::{Hash, Hasher};
use std::str::FromStr;
use std::sync::OnceLock;

use bytes::{BufMut, BytesMut};
use postgres_types::{to_sql_checked, Format, FromSql, IsNull, ToSql, Type};

use super::evaluator::{checkruntime as runtime, pg_catalog as operations};
use super::setting_arguments::identifier_input;
use super::temporal::accepts_base;
use super::text_form::{accepts_marked, marked};
use super::{unanswered, Oid, Settings, SqlError};

type BoxError = Box<dyn Error + Sync + Send>;

macro_rules! vector {
    ($type:ident, $item:ty, $sql:expr, $ty:expr, $doc:expr, $list:expr) => {
        #[doc = $doc]
        #[derive(Clone)]
        pub struct $type {
            items: Vec<$item>,
            // The array the evaluator holds the vector as, made once something first needs it.
            array: OnceLock<runtime::ArrayValue>,
        }

        impl $type {
            #[doc = $list]
            pub fn new(items: Vec<$item>) -> Self {
                Self { items, array: OnceLock::new() }
            }
            /// How many numbers the vector has.
            pub fn len(&self) -> usize {
                self.items.len()
            }
            /// Whether the vector has none.
            pub fn is_empty(&self) -> bool {
                self.items.is_empty()
            }
            /// The numbers in order.
            pub fn to_list(&self) -> Vec<$item> {
                self.items.clone()
            }
        }
        impl From<Vec<$item>> for $type {
            fn from(items: Vec<$item>) -> Self {
                Self::new(items)
            }
        }
        impl PartialEq for $type {
            fn eq(&self, other: &Self) -> bool {
                self.items == other.items
            }
        }
        impl Eq for $type {}
        impl PartialOrd for $type {
            fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
                Some(self.cmp(other))
            }
        }
        /// The server's text: the numbers separated by spaces.
        impl fmt::Display for $type {
            fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                for (index, item) in self.items.iter().enumerate() {
                    write!(formatter, "{}{item}", if index == 0 { "" } else { " " })?;
                }
                Ok(())
            }
        }
        impl fmt::Debug for $type {
            fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                write!(formatter, "{}({self})", stringify!($type))
            }
        }
        impl<'a> FromSql<'a> for $type {
            fn from_sql(_: &Type, raw: &'a [u8]) -> Result<Self, BoxError> {
                Ok(Self::new(Vec::from_sql(&$ty, raw)?))
            }
            fn accepts(ty: &Type) -> bool {
                accepts_base(ty, &$ty)
            }
        }
        /// Sent in the binary format, which the server refuses of a vector without a number: that one is
        /// sent as text by a [`Client`](crate::Client) where it is a parameter alone, and is an error
        /// inside another value.
        impl ToSql for $type {
            fn to_sql(&self, ty: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
                if marked(ty) {
                    out.put_slice(self.to_string().as_bytes());
                    return Ok(IsNull::No);
                }
                if self.is_empty() {
                    return Err(concat!(
                        "an empty ", $sql, " has no binary form the server takes, so it cannot be sent inside another \
                         value: send that value as text, as in $1::text[]::", $sql, "[]"
                    ).into());
                }
                self.items.to_sql(&$ty, out)
            }
            fn accepts(ty: &Type) -> bool {
                accepts_marked(ty, &$ty)
            }
            fn encode_format(&self, _: &Type) -> Format {
                if self.is_empty() { Format::Text } else { Format::Binary }
            }
            to_sql_checked!();
        }
    };
}

vector!(
    Int2vector, i16, "int2vector", Type::INT2_VECTOR,
    "A PostgreSQL int2vector: a list of smallints, as catalogs hold them.\n\nThe server compares it as an array, number by number, a shorter vector before a longer one it begins; `Ord` is that order.",
    "The int2vector of a list."
);
vector!(
    Oidvector, Oid, "oidvector", Type::OID_VECTOR,
    "A PostgreSQL oidvector: a list of OIDs, as catalogs hold them.\n\nThe server orders a shorter vector first, and those of one length number by number; `Ord` is that order.",
    "The oidvector of a list."
);

impl Int2vector {
    /// Reads text as the server reads an int2vector parameter: smallints separated by spaces. What the
    /// server refuses is refused with its error.
    pub fn parse(text: &str) -> Result<Self, SqlError> {
        match operations::catalog_vector_from_text(super::wrap::text(text), false, 0) {
            runtime::ArrayValue::Value(payload) => Ok(Self::of_payload(payload)),
            runtime::ArrayValue::Error(error) => Err(super::check::refusal(error)),
            _ => unreachable!("a text is an int2vector or is refused"),
        }
    }
    pub(crate) fn of_payload(payload: runtime::ArrayPayload) -> Self {
        Self::new(
            payload
                .elements
                .iter()
                .map(|item| match item {
                    runtime::ArrayElement::Int2(value) => *value as i16,
                    _ => unreachable!("an int2vector holds smallints"),
                })
                .collect(),
        )
    }
    pub(crate) fn value(&self) -> runtime::ArrayValue {
        self.array
            .get_or_init(|| {
                let elements = self.items.iter().map(|item| runtime::ArrayElement::Int2(i32::from(*item))).collect();
                operations::catalog_vector_from_elements(elements, false)
            })
            .clone()
    }
}
impl FromStr for Int2vector {
    type Err = SqlError;
    fn from_str(text: &str) -> Result<Self, SqlError> {
        Self::parse(text)
    }
}
impl Ord for Int2vector {
    fn cmp(&self, other: &Self) -> Ordering {
        self.items.cmp(&other.items)
    }
}
impl Hash for Int2vector {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.items.hash(state);
    }
}
/// A list of its numbers.
impl serde::Serialize for Int2vector {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_seq(&self.items)
    }
}
/// Reads a list of the numbers.
impl<'de> serde::Deserialize<'de> for Int2vector {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Vec::deserialize(deserializer).map(Self::new)
    }
}

impl Oidvector {
    /// Reads text as the server reads an oidvector parameter: OIDs separated by spaces, of which a small
    /// negative one wraps: `-1` is 4294967295. What the server refuses is refused with its error.
    ///
    /// Panics where the text turns on the server's C library, as `0b1` does, and the settings do not have
    /// its `identifier_input`.
    #[track_caller]
    pub fn parse(settings: &Settings, text: &str) -> Result<Self, SqlError> {
        match operations::catalog_vector_from_text(super::wrap::text(text), true, identifier_input(settings)) {
            runtime::ArrayValue::Value(payload) => Ok(Self::of_payload(payload)),
            runtime::ArrayValue::Error(error) => Err(super::check::refusal(error)),
            _ => unanswered(
                "oidvector",
                "The server's C library decides how it reads a number of the text.",
                &["identifierInput"],
                None,
            ),
        }
    }
    pub(crate) fn of_payload(payload: runtime::ArrayPayload) -> Self {
        Self::new(
            payload
                .elements
                .iter()
                .map(|item| match item {
                    runtime::ArrayElement::Oid(value) => Oid::new(*value as u32),
                    _ => unreachable!("an oidvector holds OIDs"),
                })
                .collect(),
        )
    }
    pub(crate) fn value(&self) -> runtime::ArrayValue {
        self.array
            .get_or_init(|| {
                let elements =
                    self.items.iter().map(|item| runtime::ArrayElement::Oid(i64::from(item.to_u32()))).collect();
                operations::catalog_vector_from_elements(elements, true)
            })
            .clone()
    }
    fn numbers(&self) -> impl Iterator<Item = u32> + '_ {
        self.items.iter().map(|item| item.to_u32())
    }
}
impl Ord for Oidvector {
    fn cmp(&self, other: &Self) -> Ordering {
        self.len().cmp(&other.len()).then_with(|| self.numbers().cmp(other.numbers()))
    }
}
impl Hash for Oidvector {
    fn hash<H: Hasher>(&self, state: &mut H) {
        state.write_usize(self.len());
        self.numbers().for_each(|number| number.hash(state));
    }
}
/// A list of its numbers.
impl serde::Serialize for Oidvector {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_seq(self.numbers())
    }
}
/// Reads a list of the numbers.
impl<'de> serde::Deserialize<'de> for Oidvector {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let numbers = Vec::<u32>::deserialize(deserializer)?;
        Ok(Self::new(numbers.into_iter().map(Oid::new).collect()))
    }
}
