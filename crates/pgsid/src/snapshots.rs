//! PostgreSQL's snapshots: which transactions one sees, under the two types the server has for them.

use std::error::Error;
use std::fmt;
use std::str::FromStr;

use bytes::{BufMut, BytesMut};
use postgres_types::{to_sql_checked, FromSql, IsNull, ToSql, Type};

use super::evaluator::{checkruntime as runtime, pg_catalog as operations};
use super::temporal::accepts_base;
use super::{SqlError, Xid8};

type BoxError = Box<dyn Error + Sync + Send>;

macro_rules! snapshot {
    ($type:ident, $sql:expr, $ty:expr, $receive:ident, $id:ty, $to_id:expr, $doc:expr) => {
        #[doc = $doc]
        ///
        /// The server has no equality for it, so there is none here; `is_identical` compares the parts.
        /// Its parts are private.
        #[derive(Clone)]
        pub struct $type(runtime::SnapshotPayload);

        impl $type {
            /// Reads text as the server reads a parameter of the type: the oldest running transaction,
            /// the first not assigned and the running ones between, as `10:20:10,14,15`. A transaction
            /// given twice is kept once. What the server refuses is refused with its error.
            pub fn parse(text: &str) -> Result<Self, SqlError> {
                match operations::snapshot_from_text(super::wrap::text(text)) {
                    runtime::SnapshotValue::Value(payload) => Ok(Self(payload)),
                    runtime::SnapshotValue::Error(error) => Err(super::check::refusal(error)),
                    _ => unreachable!("a text is a snapshot or is refused"),
                }
            }
            /// The oldest transaction that was still running: every one before it is over.
            pub fn xmin(&self) -> $id {
                $to_id(self.0.xmin)
            }
            /// The first transaction not yet assigned: none from it on is visible.
            pub fn xmax(&self) -> $id {
                $to_id(self.0.xmax)
            }
            /// The transactions between the two that were running, ascending as unsigned numbers.
            pub fn running(&self) -> Vec<$id> {
                self.0.xip.iter().map(|id| $to_id(id.bits)).collect()
            }
            /// Whether the three parts are the same.
            pub fn is_identical(&self, other: &Self) -> bool {
                let ids = |value: &Self| value.0.xip.iter().map(|id| id.bits).collect::<Vec<_>>();
                self.0.xmin == other.0.xmin && self.0.xmax == other.0.xmax && ids(self) == ids(other)
            }
            pub(crate) fn payload(&self) -> runtime::SnapshotPayload {
                self.0.clone()
            }
            pub(crate) fn of_payload(payload: runtime::SnapshotPayload) -> Self {
                Self(payload)
            }
        }
        impl FromStr for $type {
            type Err = SqlError;
            fn from_str(text: &str) -> Result<Self, SqlError> {
                Self::parse(text)
            }
        }
        /// The server's text: `10:20:10,14,15`.
        impl fmt::Display for $type {
            fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                match operations::snapshot_to_text(runtime::SnapshotValue::Value(self.payload())) {
                    runtime::TextValue::Value(text) => formatter.write_str(&text),
                    _ => unreachable!("a snapshot has a text"),
                }
            }
        }
        impl fmt::Debug for $type {
            fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                write!(formatter, "{}({self})", stringify!($type))
            }
        }
        /// The text, as a string.
        impl serde::Serialize for $type {
            fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serializer.collect_str(self)
            }
        }
        /// Reads a string as `parse` does.
        impl<'de> serde::Deserialize<'de> for $type {
            fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                let text = <std::borrow::Cow<'de, str>>::deserialize(deserializer)?;
                Self::parse(&text).map_err(serde::de::Error::custom)
            }
        }
        // A message is read as the server receives one, which refuses transactions out of order.
        impl<'a> FromSql<'a> for $type {
            fn from_sql(_: &Type, raw: &'a [u8]) -> Result<Self, BoxError> {
                match operations::$receive(runtime::ByteaValue::Value(raw.to_vec()), true) {
                    runtime::SnapshotValue::Value(payload) => Ok(Self(payload)),
                    _ => Err(concat!("the server sent an invalid ", $sql).into()),
                }
            }
            fn accepts(ty: &Type) -> bool {
                accepts_base(ty, &$ty)
            }
        }
        impl ToSql for $type {
            fn to_sql(&self, _: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
                out.put_i32(i32::try_from(self.0.xip.len())?);
                out.put_i64(self.0.xmin);
                out.put_i64(self.0.xmax);
                for id in &self.0.xip {
                    out.put_i64(id.bits);
                }
                Ok(IsNull::No)
            }
            fn accepts(ty: &Type) -> bool {
                accepts_base(ty, &$ty)
            }
            to_sql_checked!();
        }
    };
}
fn full(bits: i64) -> Xid8 {
    Xid8::new(bits as u64)
}
fn signed(bits: i64) -> i64 {
    bits
}

snapshot!(PgSnapshot, "pg_snapshot", Type::PG_SNAPSHOT, sql__pg_catalog__pg_snapshot_recv__6omf, Xid8, full, "A PostgreSQL pg_snapshot: which transactions a snapshot sees.");
snapshot!(TxidSnapshot, "txid_snapshot", Type::TXID_SNAPSHOT, sql__pg_catalog__txid_snapshot_recv__8vzg, i64, signed, "A PostgreSQL txid_snapshot, the older form of pg_snapshot, whose functions give bigints: a number past `i64::MAX` is negative, as they give it.");
