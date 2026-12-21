//! Each type's value as the evaluator holds it, from the public value. A wrap converts and does
//! not parse; the text family's is the one that can refuse, since a Rust string can hold a NUL
//! character, which PostgreSQL text cannot.

use pgsid_check_evaluator::checkruntime::{
    make_bool_value, make_cid_value, make_float4_bits, make_float8_bits, make_int2_value,
    make_int4_value, make_int8_value, make_name_text_value, make_oid_value,
    make_sql_error_message, make_text_value, make_xid8_bits, make_xid_value, BoolValue,
    ByteaValue, CidValue, Float4Value, Float8Value, Int2Value, Int4Value, Int8Value, OidValue,
    TextValue, UuidValue, Xid8Value, XidValue,
};

use crate::{Cid, Oid, Uuid, Xid, Xid8};

const CHARACTER_NOT_IN_REPERTOIRE: u32 = 3452617;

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
pub fn uuid(value: &Uuid) -> UuidValue {
    UuidValue::Value(value.payload())
}

// The server refuses a NUL as it converts a parameter's text from the client's UTF8 encoding,
// before any input function reads it, with this error.
fn nul_refusal(value: &str) -> Option<TextValue> {
    value.contains('\0').then(|| {
        TextValue::Error(make_sql_error_message(
            CHARACTER_NOT_IN_REPERTOIRE,
            "invalid byte sequence for encoding \"UTF8\": 0x00",
        ))
    })
}
/// `text`, `varchar` and `bpchar`.
pub fn text(value: &str) -> TextValue {
    nul_refusal(value).unwrap_or_else(|| make_text_value(value))
}
pub fn name(value: &str) -> TextValue {
    nul_refusal(value).unwrap_or_else(|| make_name_text_value(value))
}
