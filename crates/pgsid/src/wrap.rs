//! Each type's value as the evaluator holds it, from the public value. A wrap converts and does
//! not parse; that of a string is the one that can refuse, since a Rust string can hold a NUL
//! character, which PostgreSQL text cannot.

use pgsid_check_evaluator::checkruntime::{
    convert_client_text, make_bool_value, make_cid_value, make_float4_bits, make_float8_bits, make_int2_value,
    make_int4_value, make_int8_value, make_name_text_value, make_oid_value,
    make_text_value, make_xid8_bits, make_xid_value, BitValue, BoolValue,
    ByteaValue, CidValue, DateValue, Float4Value, Float8Value, Int2Value, Int4Value, Int8Value, IntervalValue, Macaddr8Value, MacaddrValue, NetworkValue, NumericValue, OidValue,
    TextConversion, TextValue, TimeValue, TimestampValue, TimestamptzValue, TimetzValue, UuidValue, Xid8Value, XidValue, TEXT_ENCODING_LATIN1,
    TEXT_ENCODING_SQL_ASCII, TEXT_ENCODING_UNKNOWN, TEXT_ENCODING_UTF8,
};

use crate::text_arguments::TextArgument;
use crate::{Bit, Cid, Cidr, Date, Inet, Interval, Macaddr, Macaddr8, Numeric, Oid, ServerEncoding, Time, Timestamp, Timestamptz, Timetz, Uuid, Varbit, Xid, Xid8};

pub fn boolean(value: &bool) -> BoolValue {
    make_bool_value(*value)
}
pub fn int2(value: &i16) -> Int2Value {
    make_int2_value(i32::from(*value))
}
pub fn int4(value: &i32) -> Int4Value {
    make_int4_value(*value)
}
pub fn int8(value: &i64) -> Int8Value {
    make_int8_value(*value)
}
/// A float keeps its exact bits, signed zero and NaN payloads included.
pub fn float4(value: &f32) -> Float4Value {
    make_float4_bits(value.to_bits() as i32)
}
pub fn float8(value: &f64) -> Float8Value {
    make_float8_bits(value.to_bits() as i64)
}
pub fn bytea(value: &[u8]) -> ByteaValue {
    ByteaValue::Value(value.to_vec())
}
pub fn oid(value: &Oid) -> OidValue {
    make_oid_value(i64::from(value.to_u32()))
}
pub fn xid(value: &Xid) -> XidValue {
    make_xid_value(i64::from(value.to_u32()))
}
pub fn cid(value: &Cid) -> CidValue {
    make_cid_value(i64::from(value.to_u32()))
}
/// The evaluator keeps the unsigned identifier's bits as a signed integer.
pub fn xid8(value: &Xid8) -> Xid8Value {
    make_xid8_bits(value.to_u64() as i64)
}
pub fn numeric(value: &Numeric) -> NumericValue {
    NumericValue::Value(value.payload().clone())
}
pub fn date(value: &Date) -> DateValue {
    DateValue::Value(value.payload())
}
pub fn time(value: &Time) -> TimeValue {
    TimeValue::Value(value.payload())
}
pub fn timetz(value: &Timetz) -> TimetzValue {
    TimetzValue::Value(value.payload())
}
pub fn timestamp(value: &Timestamp) -> TimestampValue {
    TimestampValue::Value(value.payload())
}
pub fn timestamptz(value: &Timestamptz) -> TimestamptzValue {
    TimestamptzValue::Value(value.payload())
}
pub fn interval(value: &Interval) -> IntervalValue {
    IntervalValue::Value(value.payload())
}
pub fn inet(value: &Inet) -> NetworkValue {
    NetworkValue::Value(value.payload())
}
pub fn cidr(value: &Cidr) -> NetworkValue {
    NetworkValue::Value(value.payload())
}
pub fn macaddr(value: &Macaddr) -> MacaddrValue {
    MacaddrValue::Value(value.payload())
}
pub fn macaddr8(value: &Macaddr8) -> Macaddr8Value {
    Macaddr8Value::Value(value.payload())
}
pub fn bit(value: &Bit) -> BitValue {
    BitValue::Value(value.payload())
}
pub fn varbit(value: &Varbit) -> BitValue {
    BitValue::Value(value.payload())
}
pub fn uuid(value: &Uuid) -> UuidValue {
    UuidValue::Value(value.payload())
}

/// A string as the server converts it from UTF8 to its encoding, which `TextConversion` says what
/// becomes of. Every encoding keeps ASCII but for a NUL, so such a string is not read.
pub fn conversion(value: &str, encoding: Option<ServerEncoding>) -> TextConversion {
    if value.bytes().all(|byte| byte != 0 && byte.is_ascii()) {
        return TextConversion::Converted;
    }
    convert_client_text(value.as_bytes().to_vec(), encoding_argument(encoding))
}

/// The server's encoding as the evaluator takes it.
pub fn encoding_argument(encoding: Option<ServerEncoding>) -> i32 {
    match encoding {
        None => TEXT_ENCODING_UNKNOWN,
        Some(ServerEncoding::Utf8) => TEXT_ENCODING_UTF8,
        Some(ServerEncoding::SqlAscii) => TEXT_ENCODING_SQL_ASCII,
        Some(ServerEncoding::Latin1) => TEXT_ENCODING_LATIN1,
    }
}

// The server refuses a NUL whatever its encoding, which UTF8 stands for here: what else it
// refuses, the encoding decides.
fn refused(value: &str) -> Option<TextValue> {
    match conversion(value, Some(ServerEncoding::Utf8)) {
        TextConversion::Refused(error) => Some(TextValue::Error(error)),
        _ => None,
    }
}
/// `text`, `varchar` and `bpchar`.
pub fn text(value: &str) -> TextValue {
    refused(value).unwrap_or_else(|| make_text_value(value))
}
pub fn name(value: &str) -> TextValue {
    refused(value).unwrap_or_else(|| make_name_text_value(value))
}
/// A value of any of the four types, which its constructor checked.
pub fn text_value(value: &impl TextArgument) -> TextValue {
    make_text_value(value.string())
}
