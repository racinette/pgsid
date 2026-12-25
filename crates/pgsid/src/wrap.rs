//! Each type's value as the evaluator holds it, from the public value. A wrap converts and does
//! not parse; that of a string is the one that can refuse, since a Rust string can hold a NUL
//! character, which PostgreSQL text cannot.

use pgsid_check_evaluator::checkruntime::{
    convert_client_text, make_bool_value, make_cid_value, make_enum_value, make_float4_bits, make_float8_bits, make_int2_value,
    make_int4_value, make_int8_value, make_name_text_value, make_oid_value, make_polygon_points,
    make_text_value, make_xid8_bits, make_xid_value, make_xml_knowledge, AclitemValue, ArrayValue, BitValue, BoolValue, BoxValue,
    ByteaValue, CidValue, CircleValue, DateValue, EnumValue, Float4Value, Float8Value, Int2Value, Int4Value, Int8Value, InternalCharValue, IntervalValue, JsonValue, JsonbValue, JsonpathValue, LineValue, LsegValue, Macaddr8Value, MacaddrValue, MoneyValue, NetworkValue, NumericValue, OidValue, PathValue, PgLsnValue, PointValue, PolygonValue, SnapshotValue,
    TextConversion, TextValue, TidValue, TimeValue, TimestampValue, TimestamptzValue, TimetzValue, TsqueryValue, TsvectorValue, UuidValue, Xid8Value, XidValue, XmlValue, TEXT_ENCODING_LATIN1,
    TEXT_ENCODING_SQL_ASCII, TEXT_ENCODING_UNKNOWN, TEXT_ENCODING_UTF8,
};

use crate::enumeration::Enumeration;
use crate::settings::XmlOption;
use crate::text_arguments::TextArgument;
use crate::{Aclitem, Bit, Box as PgBox, Char, Cid, Cidr, Circle, Date, Inet, Int2vector, Interval, Json, Jsonb, Jsonpath, Line, Lseg, Macaddr, Macaddr8, Money, Numeric, Oid, OidAlias, Oidvector, Path, PgLsn, PgSnapshot, Point, Polygon, ServerEncoding, Settings, Tid, Time, Timestamp, Timestamptz, Timetz, Tsquery, Tsvector, TxidSnapshot, Uuid, Varbit, Xid, Xid8, Xml};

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
/// A label's place among those of its type.
pub fn enumeration<E: Enumeration>(value: &E) -> EnumValue {
    make_enum_value(i32::try_from(value.place()).expect("an enum has fewer labels"))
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
pub fn money(value: &Money) -> MoneyValue {
    MoneyValue::Value(value.units())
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
pub fn point(value: &Point) -> PointValue {
    PointValue::Value(value.payload())
}
pub fn line(value: &Line) -> LineValue {
    LineValue::Value(value.payload())
}
pub fn lseg(value: &Lseg) -> LsegValue {
    LsegValue::Value(value.payload())
}
pub fn pg_box(value: &PgBox) -> BoxValue {
    BoxValue::Value(value.payload())
}
pub fn path(value: &Path) -> PathValue {
    PathValue::Value(value.payload())
}
pub fn polygon(value: &Polygon) -> PolygonValue {
    make_polygon_points(value.payload())
}
pub fn circle(value: &Circle) -> CircleValue {
    CircleValue::Value(value.payload())
}
/// A value a check sends to the server of the settings, unknown where it holds text the evaluator does
/// not read under the encoding of that server or its own.
pub fn sent_tsvector(settings: &Settings, value: &Tsvector) -> TsvectorValue {
    value.payload_in(settings).map_or(TsvectorValue::Unknown, |payload| TsvectorValue::Value(payload.clone()))
}
pub fn sent_tsquery(settings: &Settings, value: &Tsquery) -> TsqueryValue {
    value.payload_in(settings).map_or(TsqueryValue::Unknown, |payload| TsqueryValue::Value(payload.clone()))
}
/// Panics where the value holds text the evaluator does not read under the server's encoding.
#[track_caller]
pub fn tsvector(value: &Tsvector) -> TsvectorValue {
    TsvectorValue::Value(value.payload().clone())
}
#[track_caller]
pub fn tsquery(value: &Tsquery) -> TsqueryValue {
    TsqueryValue::Value(value.payload().clone())
}
/// An xml value as a session of the settings reads the text it is sent as: refused where the server's
/// encoding does not hold the text or the session takes documents alone; unknown where the text is
/// beyond ASCII and neither the settings nor the value tell the encoding; and known only not to be NULL
/// where the settings do not tell whether the session takes the value, which is no document, or where the
/// server's XML library decides whether it is one, which is then unknown.
pub fn sent_xml(settings: &Settings, value: &Xml) -> XmlValue {
    match conversion(value.text(), settings.server_encoding.or(value.encoding())) {
        TextConversion::Refused(error) => XmlValue::Error(error),
        TextConversion::Converted if settings.xml_option == Some(XmlOption::Content) => value.payload(),
        TextConversion::Converted if value.document_answer().is_none() => make_xml_knowledge(BoolValue::Unknown, make_bool_value(true)),
        TextConversion::Converted if settings.xml_option.is_none() && value.document_answer() == Some(false) => {
            make_xml_knowledge(make_bool_value(false), make_bool_value(true))
        }
        TextConversion::Converted => value.reading_refusal(settings).map_or_else(|| value.payload(), XmlValue::Error),
        _ => XmlValue::Unknown,
    }
}
/// A document as every server reads it, unknown where one may refuse a document nested so deep. Panics
/// where the value is a text the server sent that is no document.
#[track_caller]
pub fn sent_json<T>(value: &Json<T>) -> JsonValue {
    crate::json::sent_json(value)
}
#[track_caller]
pub fn sent_jsonb<T>(value: &Jsonb<T>) -> JsonbValue {
    crate::json::sent_jsonb(value)
}
/// Panics where the value is a text the server sent that is no document.
#[track_caller]
pub fn json<T>(value: &Json<T>) -> JsonValue {
    JsonValue::Value(value.payload().clone())
}
#[track_caller]
pub fn jsonb<T>(value: &Jsonb<T>) -> JsonbValue {
    JsonbValue::Value(value.payload().clone())
}
/// The database's default collation as a jsonb value carries it.
pub fn jsonb_collation<T>(value: &Jsonb<T>) -> Option<&crate::Collation> {
    value.collation()
}
pub fn xml(value: &Xml) -> XmlValue {
    value.payload()
}
pub fn uuid(value: &Uuid) -> UuidValue {
    UuidValue::Value(value.payload())
}

/// The evaluator holds the position's 64 bits as a signed integer.
pub fn pg_lsn(value: &PgLsn) -> PgLsnValue {
    PgLsnValue::Value(value.to_u64() as i64)
}
pub fn tid(value: &Tid) -> TidValue {
    TidValue::Value(value.payload())
}
pub fn internal_char(value: &Char) -> InternalCharValue {
    InternalCharValue::Value(i32::from(value.byte()))
}
pub fn pg_snapshot(value: &PgSnapshot) -> SnapshotValue {
    SnapshotValue::Value(value.payload())
}
pub fn txid_snapshot(value: &TxidSnapshot) -> SnapshotValue {
    SnapshotValue::Value(value.payload())
}
/// A vector as the array the evaluator holds it as, which is made once.
pub fn int2vector(value: &Int2vector) -> ArrayValue {
    value.value()
}
pub fn oidvector(value: &Oidvector) -> ArrayValue {
    value.value()
}
/// Panics where the value is a text the server sent that is no jsonpath, or holds text the evaluator does
/// not read under the server's encoding.
#[track_caller]
pub fn jsonpath(value: &Jsonpath) -> JsonpathValue {
    JsonpathValue::Value(value.payload().clone())
}
/// The value of its text's input, of the settings the value carries.
pub fn aclitem(value: &Aclitem) -> AclitemValue {
    value.value()
}
// A text a check sends to the server of the settings, or where they do not have its encoding, of the one
// the value carries: refused where that encoding does not hold it, unknown where neither tells, and not
// evaluated beyond ASCII under another encoding than UTF8.
fn sent(settings: &Settings, own: Option<ServerEncoding>, value: &str) -> Option<TextValue> {
    let encoding = settings.server_encoding.or(own);
    match conversion(value, encoding) {
        TextConversion::Refused(error) => Some(TextValue::Error(error)),
        TextConversion::Unknown => Some(TextValue::Unknown),
        TextConversion::Converted => {
            (encoding != Some(ServerEncoding::Utf8) && !value.is_ascii()).then_some(TextValue::Unimplemented)
        }
    }
}
/// A jsonpath as the server reads the text it is sent as. The path it holds is not read again.
#[track_caller]
pub fn sent_jsonpath(settings: &Settings, value: &Jsonpath) -> JsonpathValue {
    match sent(settings, value.encoding(), value.text()) {
        None => JsonpathValue::Value(value.path().clone()),
        Some(TextValue::Error(error)) => JsonpathValue::Error(error),
        Some(TextValue::Unimplemented) => JsonpathValue::Unimplemented,
        Some(_) => JsonpathValue::Unknown,
    }
}
/// An aclitem as the server reads the text it is sent as: unknown where it names a role.
pub fn sent_aclitem(settings: &Settings, value: &Aclitem) -> AclitemValue {
    match sent(settings, value.encoding(), value.text()) {
        None => value.value_under(settings.max_identifier_bytes, settings.server_encoding.or(value.encoding())),
        Some(TextValue::Error(error)) => AclitemValue::Error(error),
        Some(TextValue::Unimplemented) => AclitemValue::Unimplemented,
        Some(_) => AclitemValue::Unknown,
    }
}
/// An alias's OID. One that holds a name is what the type's input makes of the text: the error of a name
/// no object can have, and otherwise unknown, since only the server's catalog tells the object.
pub fn sent_oid_alias(settings: &Settings, value: &impl OidAlias) -> OidValue {
    value.read(
        |name| sent(settings, None, name).unwrap_or_else(|| text(name)),
        crate::setting_arguments::identifier_input(settings),
    )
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
