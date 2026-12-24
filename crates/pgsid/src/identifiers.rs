//! PostgreSQL's identifiers, the numbers of objects, transactions and commands.

use std::error::Error;
use std::fmt;

use bytes::{Buf, BufMut, BytesMut};
use postgres_types::{to_sql_checked, FromSql, IsNull, ToSql, Type};

use super::temporal::{accepts_base, exact};

type BoxError = Box<dyn Error + Sync + Send>;

macro_rules! fixed {
    ($type:ident, $sql:expr, $width:expr, |$raw:ident| $read:expr, |$value:ident, $out:ident| $write:expr) => {
        impl<'a> FromSql<'a> for $type {
            fn from_sql(_: &Type, raw: &'a [u8]) -> Result<Self, BoxError> {
                let mut $raw = exact(raw, $width)?;
                Ok($read)
            }
            fn accepts(ty: &Type) -> bool {
                accepts_base(ty, &$sql)
            }
        }
        impl ToSql for $type {
            fn to_sql(&self, _: &Type, $out: &mut BytesMut) -> Result<IsNull, BoxError> {
                let $value = self;
                $write;
                Ok(IsNull::No)
            }
            fn accepts(ty: &Type) -> bool {
                accepts_base(ty, &$sql)
            }
            to_sql_checked!();
        }
    };
}

// An identifier number: a distinct type over its unsigned width, so that one kind cannot be passed
// for another, with the number behind a private field.
macro_rules! identifier {
    ($type:ident($int:ty), $to:ident, $sql:expr, $width:expr, $get:ident, $put:ident) => {
        impl $type {
            /// The identifier with this number.
            pub const fn new(value: $int) -> Self {
                Self(value)
            }
            /// Its number.
            pub const fn $to(self) -> $int {
                self.0
            }
        }
        impl From<$int> for $type {
            fn from(value: $int) -> Self {
                Self(value)
            }
        }
        impl From<$type> for $int {
            fn from(value: $type) -> Self {
                value.0
            }
        }
        impl fmt::Display for $type {
            fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                write!(formatter, "{}", self.0)
            }
        }
        fixed!($type, $sql, $width, |raw| $type(raw.$get()), |value, out| out.$put(value.0));
    };
}

/// An object identifier. Its number is behind a private field:
///
/// ```compile_fail
/// let number: u32 = pgsid::Oid::new(1).0;
/// ```
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Oid(u32);
identifier!(Oid(u32), to_u32, Type::OID, 4, get_u32, put_u32);
/// A transaction identifier.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Xid(u32);
identifier!(Xid(u32), to_u32, Type::XID, 4, get_u32, put_u32);
/// A command identifier. A transaction identifier, of the same width, is not one:
///
/// ```compile_fail
/// fn command(_: pgsid::Cid) {}
/// command(pgsid::Xid::new(1));
/// ```
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Cid(u32);
identifier!(Cid(u32), to_u32, Type::CID, 4, get_u32, put_u32);
/// A full transaction identifier, with its epoch.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Xid8(u64);
identifier!(Xid8(u64), to_u64, Type::XID8, 8, get_u64, put_u64);
