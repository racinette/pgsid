//! PostgreSQL's uuid.

use std::error::Error;
use std::fmt;
use std::str::FromStr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use bytes::{BufMut, BytesMut};
use postgres_types::{to_sql_checked, FromSql, IsNull, ToSql, Type};

use super::evaluator::{checkruntime as runtime, pg_catalog as operations};
use super::temporal::{accepts_base, exact};
use super::SqlError;

type BoxError = Box<dyn Error + Sync + Send>;

/// A PostgreSQL uuid. It is made from text, read as the server reads a uuid parameter, from its
/// sixteen bytes, or generated, and its stored form is private:
///
/// ```compile_fail
/// let words = pgsid::Uuid::from_bytes([0; 16]).payload;
/// ```
#[derive(Clone, Copy, PartialEq)]
pub struct Uuid {
    payload: runtime::Uuid,
}

impl Uuid {
    /// Reads text as the server reads a uuid parameter: 32 hexadecimal digits in either case, a
    /// hyphen allowed after any group of four but the last, the whole optionally in one pair of
    /// braces. Anything else is refused with the server's error.
    pub fn parse(text: &str) -> Result<Self, SqlError> {
        Self::read(runtime::uuid_from_text(super::wrap::text(text)))
    }

    /// The uuid of these sixteen bytes, in the order its text writes them.
    pub fn from_bytes(bytes: [u8; 16]) -> Self {
        Self::read(operations::sql__pg_catalog__uuid_recv__aac1(
            runtime::ByteaValue::Value(bytes.to_vec()),
            true,
        ))
        .expect("sixteen bytes are a uuid")
    }

    /// The sixteen bytes, in the order its text writes them.
    pub fn to_bytes(&self) -> [u8; 16] {
        let words = [
            self.payload.word0,
            self.payload.word1,
            self.payload.word2,
            self.payload.word3,
            self.payload.word4,
            self.payload.word5,
            self.payload.word6,
            self.payload.word7,
        ];
        let mut bytes = [0; 16];
        for (index, word) in words.iter().enumerate() {
            bytes[index * 2] = (word >> 8) as u8;
            bytes[index * 2 + 1] = (word & 0xff) as u8;
        }
        bytes
    }

    /// The version, as `uuid_extract_version` gives it: none unless the variant is RFC 9562's.
    pub fn version(&self) -> Option<i16> {
        match operations::sql__pg_catalog__uuid_extract_version__ydwe(self.value()) {
            runtime::Int2Value::Value(version) => Some(version as i16),
            _ => None,
        }
    }

    /// A random uuid of version 4.
    pub fn v4() -> Self {
        let mut bytes = random_bytes();
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        Self::from_bytes(bytes)
    }

    /// A uuid of version 7 laid out as the server's `uuidv7()`: the Unix time in milliseconds,
    /// twelve bits of the millisecond's fraction, and random bits. Each one this process makes is
    /// greater than the one before.
    pub fn v7() -> Self {
        let elapsed = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("the clock reads a time after 1970");
        let milliseconds = elapsed.as_millis() as u64 & 0xffff_ffff_ffff;
        let fraction = u64::from(elapsed.subsec_nanos() % 1_000_000) * 4096 / 1_000_000;
        let clock = (milliseconds << 12) | fraction;
        let mut issued = LAST_V7.load(Ordering::Relaxed);
        let stamp = loop {
            let next = if clock > issued { clock } else { issued + 1 };
            match LAST_V7.compare_exchange_weak(issued, next, Ordering::Relaxed, Ordering::Relaxed) {
                Ok(_) => break next,
                Err(current) => issued = current,
            }
        };
        let mut bytes = random_bytes();
        bytes[..6].copy_from_slice(&(stamp >> 12).to_be_bytes()[2..]);
        bytes[6] = 0x70 | ((stamp >> 8) & 0x0f) as u8;
        bytes[7] = stamp as u8;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        Self::from_bytes(bytes)
    }

    fn value(&self) -> runtime::UuidValue {
        runtime::UuidValue::Value(self.payload)
    }

    fn read(value: runtime::UuidValue) -> Result<Self, SqlError> {
        match value {
            runtime::UuidValue::Value(payload) => Ok(Self { payload }),
            runtime::UuidValue::Error(error) => Err(super::check::refusal(error)),
            _ => panic!("the evaluator left a uuid constructor undecided"),
        }
    }

    pub(crate) fn payload(&self) -> runtime::Uuid {
        self.payload
    }

    pub(crate) fn of_payload(payload: runtime::Uuid) -> Self {
        Self { payload }
    }
}

// The 60 bits of time of the last version 7 uuid made, which the next one exceeds.
static LAST_V7: AtomicU64 = AtomicU64::new(0);

fn random_bytes() -> [u8; 16] {
    let mut bytes = [0; 16];
    getrandom::fill(&mut bytes).expect("the operating system's random source failed");
    bytes
}

impl From<[u8; 16]> for Uuid {
    fn from(bytes: [u8; 16]) -> Self {
        Self::from_bytes(bytes)
    }
}

/// Bytes of any length, refused as the server's uuid receive refuses them: fewer than sixteen with
/// 08P01, more with 22P03.
impl TryFrom<&[u8]> for Uuid {
    type Error = SqlError;
    fn try_from(bytes: &[u8]) -> Result<Self, SqlError> {
        Self::read(operations::sql__pg_catalog__uuid_recv__aac1(
            runtime::ByteaValue::Value(bytes.to_vec()),
            true,
        ))
    }
}

impl FromStr for Uuid {
    type Err = SqlError;
    fn from_str(text: &str) -> Result<Self, SqlError> {
        Self::parse(text)
    }
}

/// The server's text: lower case, hyphenated 8-4-4-4-12, without braces.
impl fmt::Display for Uuid {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match operations::uuid_to_text(self.value()) {
            runtime::TextValue::Value(text) => formatter.write_str(&text),
            _ => unreachable!("a uuid has text"),
        }
    }
}

impl fmt::Debug for Uuid {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "Uuid({self})")
    }
}

impl<'a> FromSql<'a> for Uuid {
    fn from_sql(_: &Type, raw: &'a [u8]) -> Result<Self, BoxError> {
        let mut bytes = [0; 16];
        bytes.copy_from_slice(exact(raw, 16)?);
        Ok(Self::from_bytes(bytes))
    }
    fn accepts(ty: &Type) -> bool {
        accepts_base(ty, &Type::UUID)
    }
}

impl ToSql for Uuid {
    fn to_sql(&self, _: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
        out.put_slice(&self.to_bytes());
        Ok(IsNull::No)
    }
    fn accepts(ty: &Type) -> bool {
        accepts_base(ty, &Type::UUID)
    }
    to_sql_checked!();
}

#[cfg(feature = "uuid")]
impl From<::uuid::Uuid> for Uuid {
    fn from(value: ::uuid::Uuid) -> Self {
        Self::from_bytes(*value.as_bytes())
    }
}

#[cfg(feature = "uuid")]
impl From<Uuid> for ::uuid::Uuid {
    fn from(value: Uuid) -> Self {
        ::uuid::Uuid::from_bytes(value.to_bytes())
    }
}
