//! PostgreSQL's intervals, each finite or one of its two infinities, and what the codecs of the
//! dates and times share.

use std::error::Error;

use bytes::{Buf, BufMut, BytesMut};
use postgres_types::{to_sql_checked, FromSql, IsNull, Kind, ToSql, Type};

type BoxError = Box<dyn Error + Sync + Send>;

// A type the value is, or a domain over one.
pub(crate) fn accepts_base(ty: &Type, expected: &Type) -> bool {
    match ty.kind() {
        Kind::Domain(base) => accepts_base(base, expected),
        _ => ty == expected,
    }
}

pub(crate) fn exact(raw: &[u8], width: usize) -> Result<&[u8], BoxError> {
    if raw.len() != width {
        return Err(format!("invalid {width}-byte value of {} bytes", raw.len()).into());
    }
    Ok(raw)
}

/// An interval: months, days and microseconds kept apart, as the server keeps them, since a month
/// has no fixed number of days and a day no fixed number of microseconds; or one of the two
/// infinities.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Interval {
    NegInfinity,
    Finite { months: i32, days: i32, microseconds: i64 },
    Infinity,
}

impl<'a> FromSql<'a> for Interval {
    fn from_sql(_: &Type, raw: &'a [u8]) -> Result<Self, BoxError> {
        let mut raw = exact(raw, 16)?;
        let (microseconds, days, months) = (raw.get_i64(), raw.get_i32(), raw.get_i32());
        Ok(match (months, days, microseconds) {
            (i32::MAX, i32::MAX, i64::MAX) => Self::Infinity,
            (i32::MIN, i32::MIN, i64::MIN) => Self::NegInfinity,
            _ => Self::Finite { months, days, microseconds },
        })
    }
    fn accepts(ty: &Type) -> bool {
        accepts_base(ty, &Type::INTERVAL)
    }
}
impl ToSql for Interval {
    fn to_sql(&self, _: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
        let (months, days, microseconds) = match *self {
            Self::Infinity => (i32::MAX, i32::MAX, i64::MAX),
            Self::NegInfinity => (i32::MIN, i32::MIN, i64::MIN),
            // The server keeps an infinite interval as every field at its extreme, so a finite
            // interval of that encoding is refused rather than read back as infinity.
            Self::Finite { months, days, microseconds }
                if (months, days, microseconds) == (i32::MAX, i32::MAX, i64::MAX)
                    || (months, days, microseconds) == (i32::MIN, i32::MIN, i64::MIN) =>
            {
                return Err("finite interval with the encoding of an infinity".into())
            }
            Self::Finite { months, days, microseconds } => (months, days, microseconds),
        };
        out.put_i64(microseconds);
        out.put_i32(days);
        out.put_i32(months);
        Ok(IsNull::No)
    }
    fn accepts(ty: &Type) -> bool {
        accepts_base(ty, &Type::INTERVAL)
    }
    to_sql_checked!();
}
