//! Each type's public value, from the payload of the evaluator's value of it. An unwrap converts
//! and cannot fail: the evaluator holds only values of the type.

use crate::evaluator::checkruntime::{
    BitPayload, BoxPayload, CirclePayload, IntervalPayload, JsonPayload, JsonbPayload, LinePayload, LsegPayload, MacAddress, NetworkAddress, NumericVar, PathPayload,
    PointPayload, PolygonPayload, TimetzPayload, TsqueryPayload, TsvectorPayload, Uuid as UuidPayload,
};
use crate::{Bit, Box as PgBox, Cid, Cidr, Circle, Date, Inet, Interval, Json, Jsonb, Line, Lseg, Macaddr, Macaddr8, Money, Numeric, Oid, Path, Point, Polygon, Time, Timestamp, Timestamptz, Timetz, Tsquery, Tsvector, Uuid, Varbit, Xid, Xid8, Xml};

pub fn boolean(payload: bool) -> bool {
    payload
}
/// The evaluator holds a smallint in a 32-bit integer, within the type's range.
pub fn int2(payload: i32) -> i16 {
    payload as i16
}
pub fn int4(payload: i32) -> i32 {
    payload
}
pub fn int8(payload: i64) -> i64 {
    payload
}
pub fn float4(payload: i32) -> f32 {
    f32::from_bits(payload as u32)
}
pub fn float8(payload: i64) -> f64 {
    f64::from_bits(payload as u64)
}
pub fn bytea(payload: Vec<u8>) -> Vec<u8> {
    payload
}
/// The text family's, `name` included.
pub fn text(payload: String) -> String {
    payload
}
/// The evaluator holds a 32-bit identifier in a 64-bit integer, within 0 to 4294967295.
pub fn oid(payload: i64) -> Oid {
    Oid::new(payload as u32)
}
pub fn xid(payload: i64) -> Xid {
    Xid::new(payload as u32)
}
pub fn cid(payload: i64) -> Cid {
    Cid::new(payload as u32)
}
/// The evaluator keeps the unsigned identifier's bits as a signed integer.
pub fn xid8(payload: i64) -> Xid8 {
    Xid8::new(payload as u64)
}
pub fn numeric(payload: NumericVar) -> Numeric {
    Numeric::of_payload(payload)
}
pub fn date(payload: i32) -> Date {
    Date::of_payload(payload)
}
pub fn time(payload: i64) -> Time {
    Time::of_payload(payload)
}
pub fn timetz(payload: TimetzPayload) -> Timetz {
    Timetz::of_payload(payload)
}
pub fn timestamp(payload: i64) -> Timestamp {
    Timestamp::of_payload(payload)
}
pub fn timestamptz(payload: i64) -> Timestamptz {
    Timestamptz::of_payload(payload)
}
pub fn interval(payload: IntervalPayload) -> Interval {
    Interval::of_payload(payload)
}
pub fn inet(payload: NetworkAddress) -> Inet {
    Inet::of_payload(payload)
}
pub fn cidr(payload: NetworkAddress) -> Cidr {
    Cidr::of_payload(payload)
}
pub fn macaddr(payload: MacAddress) -> Macaddr {
    Macaddr::of_payload(payload)
}
pub fn money(payload: i64) -> Money {
    Money::new(payload)
}
pub fn macaddr8(payload: MacAddress) -> Macaddr8 {
    Macaddr8::of_payload(payload)
}
pub fn bit(payload: BitPayload) -> Bit {
    Bit::of_payload(payload)
}
pub fn varbit(payload: BitPayload) -> Varbit {
    Varbit::of_payload(payload)
}
pub fn point(payload: PointPayload) -> Point {
    Point::of_payload(payload)
}
pub fn line(payload: LinePayload) -> Line {
    Line::of_payload(payload)
}
pub fn lseg(payload: LsegPayload) -> Lseg {
    Lseg::of_payload(payload)
}
pub fn pg_box(payload: BoxPayload) -> PgBox {
    PgBox::of_payload(payload)
}
pub fn path(payload: PathPayload) -> Path {
    Path::of_payload(payload)
}
pub fn polygon(payload: PolygonPayload) -> Polygon {
    Polygon::of_payload(payload)
}
pub fn circle(payload: CirclePayload) -> Circle {
    Circle::of_payload(payload)
}
pub fn tsvector(payload: TsvectorPayload) -> Tsvector {
    Tsvector::of_payload(payload)
}
pub fn tsquery(payload: TsqueryPayload) -> Tsquery {
    Tsquery::of_payload(payload)
}
/// The text the server stores.
pub fn json<T>(payload: JsonPayload) -> Json<T> {
    Json::of_payload(payload)
}
pub fn jsonb<T>(payload: JsonbPayload) -> Jsonb<T> {
    Jsonb::of_payload(payload)
}
pub fn xml(payload: String) -> Xml {
    Xml::of_payload(payload)
}
pub fn uuid(payload: UuidPayload) -> Uuid {
    Uuid::of_payload(payload)
}
