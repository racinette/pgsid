//! PostgreSQL's bit strings.

use std::cmp::Ordering;
use std::error::Error;
use std::fmt;
use std::hash::{Hash, Hasher};
use std::str::FromStr;

use bytes::{Buf, BufMut, BytesMut};
use postgres_types::{to_sql_checked, FromSql, IsNull, ToSql, Type};

use super::evaluator::{checkruntime as runtime, pg_catalog as operations};
use super::temporal::accepts_base;
use super::{wrap, SqlError};

type BoxError = Box<dyn Error + Sync + Send>;

/// A PostgreSQL bit: a string of bits. It is made from text, read as the server reads a bit
/// parameter, or from booleans. It has no declared length, which is a column's. Its stored form is
/// private:
///
/// ```compile_fail
/// let bytes = pgsid::Bit::parse("101").unwrap().payload;
/// ```
#[derive(Clone)]
pub struct Bit {
    payload: runtime::BitPayload,
}

/// A PostgreSQL varbit: a string of bits of a length that varies. It is made as a bit is, and its
/// stored form is private:
///
/// ```compile_fail
/// let bytes = pgsid::Varbit::parse("101").unwrap().payload;
/// ```
#[derive(Clone)]
pub struct Varbit {
    payload: runtime::BitPayload,
}

macro_rules! bits {
    ($type:ident, $wrap:path, $sql:expr, $name:literal, $compare:path) => {
        impl $type {
            fn made(value: runtime::BitValue) -> Result<Self, SqlError> {
                match value {
                    runtime::BitValue::Value(payload) => Ok(Self { payload }),
                    runtime::BitValue::Error(error) => Err(super::check::refusal(error)),
                    _ => panic!("the evaluator left a bit string undecided"),
                }
            }

            /// Reads text as the server reads a parameter of the type: binary digits, with or without
            /// a `b` before them, or hexadecimal digits after an `x`. Anything else is refused with
            /// the server's error.
            pub fn parse(text: &str) -> Result<Self, SqlError> {
                Self::made(runtime::bit_from_text(wrap::text(text)))
            }

            /// The value of these bits, the leftmost first. More than the type holds are refused with
            /// the server's error.
            pub fn from_bools(bits: &[bool]) -> Result<Self, SqlError> {
                let packed = bits
                    .chunks(8)
                    .map(|chunk| {
                        chunk
                            .iter()
                            .enumerate()
                            .fold(0, |byte, (index, bit)| if *bit { byte | (0x80 >> index) } else { byte })
                    })
                    .collect();
                Self::made(operations::bit_from_bytes(packed, bits.len() as i64))
            }

            /// The number of bits.
            pub fn len(&self) -> usize {
                self.payload.length as usize
            }

            pub fn is_empty(&self) -> bool {
                self.payload.length == 0
            }

            /// The bit at a position counted from the left, from 0; none where there is none.
            pub fn get(&self, position: usize) -> Option<bool> {
                (position < self.len()).then(|| self.payload.bytes[position / 8] & (0x80 >> (position % 8)) != 0)
            }

            /// Every bit, the leftmost first.
            pub fn to_bools(&self) -> Vec<bool> {
                (0..self.len()).filter_map(|position| self.get(position)).collect()
            }

            /// A text two values share exactly when they are equal: the server's text.
            pub fn key(&self) -> String {
                match runtime::bit_to_text($wrap(self)) {
                    runtime::TextValue::Value(text) => text,
                    _ => unreachable!("a bit string has text"),
                }
            }

            pub(crate) fn payload(&self) -> runtime::BitPayload {
                self.payload.clone()
            }

            pub(crate) fn of_payload(payload: runtime::BitPayload) -> Self {
                Self { payload }
            }
        }

        /// PostgreSQL's equality: the same bits, and as many.
        impl PartialEq for $type {
            fn eq(&self, other: &Self) -> bool {
                self.payload.length == other.payload.length && self.payload.bytes == other.payload.bytes
            }
        }

        impl Eq for $type {}

        impl PartialOrd for $type {
            fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
                Some(self.cmp(other))
            }
        }

        /// PostgreSQL's order, bit by bit from the left, a value before any other that begins with it.
        impl Ord for $type {
            fn cmp(&self, other: &Self) -> Ordering {
                // Only the sign: the server's difference of two bytes is its C library's.
                match $compare($wrap(self), $wrap(other), false, true) {
                    runtime::Int4Value::Value(order) => order.cmp(&0),
                    _ => panic!("the evaluator left a comparison of bit strings undecided"),
                }
            }
        }

        impl Hash for $type {
            fn hash<H: Hasher>(&self, state: &mut H) {
                (self.payload.length, &self.payload.bytes).hash(state);
            }
        }

        impl FromStr for $type {
            type Err = SqlError;
            fn from_str(text: &str) -> Result<Self, SqlError> {
                Self::parse(text)
            }
        }

        /// The server's text: a 0 or a 1 for each bit, without a prefix.
        impl fmt::Display for $type {
            fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str(&self.key())
            }
        }

        impl fmt::Debug for $type {
            fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                write!(formatter, concat!($name, "({})"), self)
            }
        }

        impl<'a> FromSql<'a> for $type {
            fn from_sql(_: &Type, mut raw: &'a [u8]) -> Result<Self, BoxError> {
                if raw.remaining() < 4 {
                    return Err("invalid bit string".into());
                }
                let count = raw.get_i32();
                Self::made(operations::bit_from_bytes(raw.to_vec(), i64::from(count))).map_err(Into::into)
            }
            fn accepts(ty: &Type) -> bool {
                accepts_base(ty, &$sql)
            }
        }

        impl ToSql for $type {
            fn to_sql(&self, _: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
                out.put_i32(self.payload.length);
                out.put_slice(&self.payload.bytes);
                Ok(IsNull::No)
            }
            fn accepts(ty: &Type) -> bool {
                accepts_base(ty, &$sql)
            }
            to_sql_checked!();
        }

        impl serde::Serialize for $type {
            fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serializer.collect_str(self)
            }
        }

        impl<'de> serde::Deserialize<'de> for $type {
            fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                let text = <std::borrow::Cow<'de, str>>::deserialize(deserializer)?;
                Self::parse(&text).map_err(serde::de::Error::custom)
            }
        }
    };
}
bits!(Bit, wrap::bit, Type::BIT, "Bit", operations::sql__pg_catalog__bitcmp__2r1v);
bits!(Varbit, wrap::varbit, Type::VARBIT, "Varbit", operations::sql__pg_catalog__varbitcmp__vqwo);

impl Bit {
    /// The varbit of the same bits.
    pub fn to_varbit(&self) -> Varbit {
        self.clone().into()
    }
}

impl Varbit {
    /// The bit of the same bits.
    pub fn to_bit(&self) -> Bit {
        self.clone().into()
    }
}

impl From<Bit> for Varbit {
    fn from(value: Bit) -> Self {
        Self { payload: value.payload }
    }
}

impl From<Varbit> for Bit {
    fn from(value: Varbit) -> Self {
        Self { payload: value.payload }
    }
}
