//! PostgreSQL's numeric, with PostgreSQL's own arithmetic from the CHECK evaluator.

use std::cmp::Ordering;
use std::error::Error;
use std::fmt;
use std::hash::{Hash, Hasher};
use std::str::FromStr;

use bytes::{Buf, BufMut, BytesMut};
use postgres_types::{to_sql_checked, FromSql, IsNull, ToSql, Type};

use super::evaluator::{checkruntime as runtime, pg_catalog as operations};
use super::temporal::accepts_base;
use super::SqlError;

type BoxError = Box<dyn Error + Sync + Send>;

/// A PostgreSQL numeric: exact, keeping its display scale, NaN and the infinities. It is made from
/// text, read as numeric input reads it, from an integer or from a double.
///
/// Equality and order are PostgreSQL's: 1.50 equals 1.5, and NaN equals itself and follows every
/// other value. A column's precision and scale are no part of a value: the server rounds what is
/// written to a `numeric(5,2)` column, or refuses it.
///
/// Its stored form is private:
///
/// ```compile_fail
/// let digits = pgsid::Numeric::from(1).payload;
/// ```
#[derive(Clone)]
pub struct Numeric {
    payload: runtime::NumericVar,
}

impl Numeric {
    /// Reads text as numeric input does, so it accepts what the server accepts, keeps the scale
    /// written, and refuses the rest with the server's error.
    pub fn parse(text: &str) -> Result<Self, SqlError> {
        read(operations::scalar_numeric_from_text(super::wrap::text(text)))
    }

    /// The server's cast from `double precision`, which keeps 15 significant digits: the double
    /// 0.1 + 0.2 becomes 0.3.
    pub fn from_float8(value: f64) -> Self {
        present(operations::sql__pg_catalog__numeric__ev2s(super::wrap::float8(&value)))
    }

    /// The server's cast to `double precision`: the nearest double, which keeps neither the scale
    /// nor the digits beyond a double's. A finite value too large or too small for one is refused.
    pub fn to_f64(&self) -> Result<f64, SqlError> {
        match operations::sql__pg_catalog__float8__bkfn(self.value()) {
            runtime::Float8Value::Value(bits) => Ok(super::unwrap::float8(bits)),
            runtime::Float8Value::UnspecifiedNan => Ok(f64::NAN),
            runtime::Float8Value::Error(error) => Err(super::check::refusal(error)),
            _ => undecided(),
        }
    }

    /// The whole number the value is. It never rounds: a value with a fraction is refused, as are
    /// NaN, the infinities and a number a `bigint` does not hold.
    pub fn to_i64(&self) -> Result<i64, SqlError> {
        let whole = read(operations::numeric_exact_integer(self.payload.clone()))?;
        match operations::sql__pg_catalog__int8__xy54(whole.value()) {
            runtime::Int8Value::Value(integer) => Ok(integer),
            runtime::Int8Value::Error(error) => Err(super::check::refusal(error)),
            _ => undecided(),
        }
    }

    /// The number of digits after the decimal point its text shows; none for NaN and the
    /// infinities.
    pub fn scale(&self) -> Option<i32> {
        match operations::sql__pg_catalog__scale__svql(self.value()) {
            runtime::Int4Value::Value(scale) => Some(scale),
            runtime::Int4Value::Null => None,
            _ => undecided(),
        }
    }

    /// Whether the value is a finite whole number, whatever its scale: 1.00 is one.
    pub fn is_integer(&self) -> bool {
        operations::numeric_is_integer(&self.payload)
    }

    pub fn is_nan(&self) -> bool {
        self.payload.sign == runtime::NUMERIC_SIGN_NAN
    }

    pub fn is_infinite(&self) -> bool {
        self.payload.sign == runtime::NUMERIC_SIGN_PINF || self.payload.sign == runtime::NUMERIC_SIGN_NINF
    }

    /// -1, 0 or 1; none for NaN.
    pub fn sign(&self) -> Option<i32> {
        match self.payload.sign {
            runtime::NUMERIC_SIGN_NAN => None,
            runtime::NUMERIC_SIGN_PINF => Some(1),
            runtime::NUMERIC_SIGN_NINF => Some(-1),
            _ if self.payload.digits.is_empty() => Some(0),
            sign => Some(sign),
        }
    }

    /// Whether the other is the same value at the same scale, so that both have one text: 1.50 is
    /// not identical to 1.5.
    pub fn is_identical(&self, other: &Self) -> bool {
        runtime::numeric_value_identical(self.value(), other.value())
    }

    /// A text two values share exactly when they are equal: the value's without the zeros that end
    /// its fraction.
    pub fn key(&self) -> String {
        present(operations::sql__pg_catalog__trim_scale__3rbp(self.value())).to_string()
    }

    pub fn add(&self, other: &Self) -> Result<Self, SqlError> {
        read(operations::sql__pg_catalog__numeric_add__o3d7(self.value(), other.value()))
    }

    pub fn sub(&self, other: &Self) -> Result<Self, SqlError> {
        read(operations::sql__pg_catalog__numeric_sub__ys09(self.value(), other.value()))
    }

    pub fn mul(&self, other: &Self) -> Result<Self, SqlError> {
        read(operations::sql__pg_catalog__numeric_mul__bj4l(self.value(), other.value()))
    }

    pub fn div(&self, other: &Self) -> Result<Self, SqlError> {
        read(operations::sql__pg_catalog__numeric_div__pnzm(self.value(), other.value()))
    }

    /// The remainder of the division, with the sign of this value.
    pub fn rem(&self, other: &Self) -> Result<Self, SqlError> {
        read(operations::sql__pg_catalog__numeric_mod__8ywz(self.value(), other.value()))
    }

    /// Rounds half away from zero to `scale` digits after the decimal point, before it where
    /// `scale` is negative.
    pub fn round(&self, scale: i32) -> Result<Self, SqlError> {
        read(operations::sql__pg_catalog__round__otcq(self.value(), super::wrap::int4(&scale)))
    }

    /// Truncates to `scale` digits after the decimal point, before it where `scale` is negative.
    pub fn trunc(&self, scale: i32) -> Self {
        present(operations::sql__pg_catalog__trunc__hay3(self.value(), super::wrap::int4(&scale)))
    }

    pub fn neg(&self) -> Self {
        present(operations::sql__pg_catalog__numeric_uminus__wcmy(self.value()))
    }

    pub fn abs(&self) -> Self {
        present(operations::sql__pg_catalog__numeric_abs__6g5e(self.value()))
    }

    fn value(&self) -> runtime::NumericValue {
        runtime::NumericValue::Value(self.payload.clone())
    }

    pub(crate) fn payload(&self) -> &runtime::NumericVar {
        &self.payload
    }

    pub(crate) fn of_payload(payload: runtime::NumericVar) -> Self {
        Self { payload }
    }
}

fn read(value: runtime::NumericValue) -> Result<Numeric, SqlError> {
    match value {
        runtime::NumericValue::Value(payload) => Ok(Numeric { payload }),
        runtime::NumericValue::Error(error) => Err(super::check::refusal(error)),
        _ => undecided(),
    }
}

// The value of an operation the server refuses for no numeric.
fn present(value: runtime::NumericValue) -> Numeric {
    read(value).expect("the server refuses this for no numeric")
}

fn undecided<T>() -> T {
    panic!("the evaluator left a numeric operation undecided")
}

/// Zero.
impl Default for Numeric {
    fn default() -> Self {
        Self::from(0)
    }
}

impl From<i64> for Numeric {
    fn from(value: i64) -> Self {
        present(operations::sql__pg_catalog__numeric__11bc(super::wrap::int8(&value)))
    }
}

impl From<i32> for Numeric {
    fn from(value: i32) -> Self {
        Self::from(i64::from(value))
    }
}

impl FromStr for Numeric {
    type Err = SqlError;
    fn from_str(text: &str) -> Result<Self, SqlError> {
        Self::parse(text)
    }
}

/// The server's text, which shows the value's scale: 19.90.
impl fmt::Display for Numeric {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&runtime::numeric_text(&self.payload))
    }
}

impl fmt::Debug for Numeric {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "Numeric({self})")
    }
}

impl PartialEq for Numeric {
    fn eq(&self, other: &Self) -> bool {
        matches!(
            operations::sql__pg_catalog__numeric_eq__fw7r(self.value(), other.value()),
            runtime::BoolValue::Value(true)
        )
    }
}

impl Eq for Numeric {}

impl PartialOrd for Numeric {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for Numeric {
    fn cmp(&self, other: &Self) -> Ordering {
        match operations::sql__pg_catalog__numeric_cmp__6h4s(self.value(), other.value()) {
            runtime::Int4Value::Value(order) => order.cmp(&0),
            _ => undecided(),
        }
    }
}

/// Equal values hash alike whatever their scales.
impl Hash for Numeric {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.key().hash(state);
    }
}

impl<'a> FromSql<'a> for Numeric {
    fn from_sql(_: &Type, mut raw: &'a [u8]) -> Result<Self, BoxError> {
        if raw.len() < 8 {
            return Err("invalid numeric".into());
        }
        let (count, weight, sign, scale) = (raw.get_u16(), raw.get_i16(), raw.get_u16(), raw.get_u16());
        if raw.len() != usize::from(count) * 2 {
            return Err("invalid numeric".into());
        }
        let digits = raw.chunks_exact(2).map(|digit| usize::from(u16::from_be_bytes([digit[0], digit[1]])));
        Ok(read(operations::numeric_from_wire(
            i32::from(weight),
            i32::from(sign),
            i32::from(scale),
            digits.collect(),
        ))?)
    }
    fn accepts(ty: &Type) -> bool {
        accepts_base(ty, &Type::NUMERIC)
    }
}

impl ToSql for Numeric {
    fn to_sql(&self, _: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
        // The evaluator keeps the digits, the weight and the scale of a value in the ranges of
        // these words.
        out.put_u16(self.payload.digits.len() as u16);
        out.put_i16(self.payload.weight as i16);
        out.put_u16(operations::numeric_wire_sign(&self.payload) as u16);
        out.put_u16(operations::numeric_wire_dscale(&self.payload) as u16);
        for digit in &self.payload.digits {
            out.put_u16(*digit as u16);
        }
        Ok(IsNull::No)
    }
    fn accepts(ty: &Type) -> bool {
        accepts_base(ty, &Type::NUMERIC)
    }
    to_sql_checked!();
}

// JSON writes the exact text as a string, since a JSON number would round it, and reads a string
// or a number.
impl serde::Serialize for Numeric {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

impl<'de> serde::Deserialize<'de> for Numeric {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(serde::Deserialize)]
        #[serde(untagged)]
        enum Written {
            Text(String),
            Number(serde_json::Number),
        }
        let text = match Written::deserialize(deserializer)? {
            Written::Text(text) => text,
            Written::Number(number) => number.to_string(),
        };
        Numeric::parse(&text).map_err(serde::de::Error::custom)
    }
}
