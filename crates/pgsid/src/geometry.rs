//! PostgreSQL's geometric types, whose coordinates are float8 numbers. `Box` is the crate's name
//! for the server's box, so the standard library's is written in full here.

use std::error::Error;
use std::fmt;
use std::str::FromStr;

use bytes::{Buf, BufMut, BytesMut};
use postgres_types::{FromSql, IsNull, ToSql, Type, WrongType};

use super::evaluator::{checkruntime as runtime, pg_catalog as operations};
use super::temporal::accepts_base;
use super::{wrap, SqlError};

type BoxError = std::boxed::Box<dyn Error + Sync + Send>;

fn bits(value: f64) -> i64 {
    value.to_bits() as i64
}
fn float(bits: i64) -> f64 {
    f64::from_bits(bits as u64)
}

/// A PostgreSQL point: any two float8 coordinates, NaN, the infinities and negative zero among
/// them. The server has no equality of points, so there is no `==`:
///
/// ```compile_fail
/// let same = pgsid::Point::new(1.0, 2.0) == pgsid::Point::new(1.0, 2.0);
/// ```
///
/// Its coordinates are private:
///
/// ```compile_fail
/// let x = pgsid::Point::new(1.0, 2.0).x;
/// ```
#[derive(Clone, Copy)]
pub struct Point {
    x: f64,
    y: f64,
}

/// A PostgreSQL line: the points where `ax + by + c = 0`.
#[derive(Clone, Copy)]
pub struct Line {
    a: f64,
    b: f64,
    c: f64,
}

/// A PostgreSQL lseg: a line segment between two points, in the order given.
#[derive(Clone, Copy)]
pub struct Lseg {
    start: Point,
    end: Point,
}

/// A PostgreSQL box: a rectangle, kept as its upper right and lower left corners. It shares its
/// name with the standard library's `Box`, so write it `pgsid::Box`.
#[derive(Clone, Copy)]
pub struct Box {
    high: Point,
    low: Point,
}

/// A PostgreSQL path: points joined in order, open, or closed by a segment from the last to the
/// first.
#[derive(Clone)]
pub struct Path {
    closed: bool,
    points: Vec<Point>,
}

/// A PostgreSQL polygon: the points of its boundary, in order.
#[derive(Clone)]
pub struct Polygon {
    points: Vec<Point>,
}

/// A PostgreSQL circle: a centre and a radius.
#[derive(Clone, Copy)]
pub struct Circle {
    center: Point,
    radius: f64,
}

impl Point {
    /// The point of two coordinates, each kept with its exact bits.
    pub const fn new(x: f64, y: f64) -> Self {
        Self { x, y }
    }
    pub const fn x(&self) -> f64 {
        self.x
    }
    pub const fn y(&self) -> f64 {
        self.y
    }
    /// Whether every coordinate has the same bits: 0 is not -0, and a NaN is itself.
    pub fn is_identical(&self, other: &Self) -> bool {
        bits(self.x) == bits(other.x) && bits(self.y) == bits(other.y)
    }
    pub(crate) fn payload(&self) -> runtime::PointPayload {
        runtime::PointPayload { x: bits(self.x), y: bits(self.y), wire_known: true }
    }
    pub(crate) fn of_payload(payload: runtime::PointPayload) -> Self {
        Self { x: float(payload.x), y: float(payload.y) }
    }
}

impl Line {
    /// The line of three coefficients. The server refuses `a` and `b` both within 1e-6 of zero,
    /// with 22P02.
    pub fn new(a: f64, b: f64, c: f64) -> Result<Self, SqlError> {
        Self::made(operations::line_from_parts(Self { a, b, c }.payload()))
    }
    pub const fn a(&self) -> f64 {
        self.a
    }
    pub const fn b(&self) -> f64 {
        self.b
    }
    pub const fn c(&self) -> f64 {
        self.c
    }
    /// Whether every coefficient has the same bits. Two lines of the same points may differ.
    pub fn is_identical(&self, other: &Self) -> bool {
        bits(self.a) == bits(other.a) && bits(self.b) == bits(other.b) && bits(self.c) == bits(other.c)
    }
    pub(crate) fn payload(&self) -> runtime::LinePayload {
        runtime::LinePayload { a: bits(self.a), b: bits(self.b), c: bits(self.c), wire_known: true }
    }
    pub(crate) fn of_payload(payload: runtime::LinePayload) -> Self {
        Self { a: float(payload.a), b: float(payload.b), c: float(payload.c) }
    }
}

impl Lseg {
    pub const fn new(start: Point, end: Point) -> Self {
        Self { start, end }
    }
    pub const fn start(&self) -> Point {
        self.start
    }
    pub const fn end(&self) -> Point {
        self.end
    }
    /// Whether both points are identical, in the same order.
    pub fn is_identical(&self, other: &Self) -> bool {
        self.start.is_identical(&other.start) && self.end.is_identical(&other.end)
    }
    pub(crate) fn payload(&self) -> runtime::LsegPayload {
        runtime::LsegPayload {
            x1: bits(self.start.x),
            y1: bits(self.start.y),
            x2: bits(self.end.x),
            y2: bits(self.end.y),
            wire_known: true,
        }
    }
    pub(crate) fn of_payload(payload: runtime::LsegPayload) -> Self {
        Self {
            start: Point::new(float(payload.x1), float(payload.y1)),
            end: Point::new(float(payload.x2), float(payload.y2)),
        }
    }
}

impl Box {
    /// The box of two opposite corners, whichever they are, as the server's `box(point, point)`
    /// makes it: each axis keeps its higher coordinate in the upper right corner, and NaN is higher
    /// than every number.
    pub fn new(corner: Point, opposite: Point) -> Self {
        match operations::sql__pg_catalog__box__3i2n(wrap::point(&corner), wrap::point(&opposite)) {
            runtime::BoxValue::Value(payload) => Self::of_payload(payload),
            _ => unreachable!("two points make a box"),
        }
    }
    /// The upper right corner.
    pub const fn high(&self) -> Point {
        self.high
    }
    /// The lower left corner.
    pub const fn low(&self) -> Point {
        self.low
    }
    /// Whether both corners are identical.
    pub fn is_identical(&self, other: &Self) -> bool {
        self.high.is_identical(&other.high) && self.low.is_identical(&other.low)
    }
    pub(crate) fn payload(&self) -> runtime::BoxPayload {
        runtime::BoxPayload {
            high_x: bits(self.high.x),
            high_y: bits(self.high.y),
            low_x: bits(self.low.x),
            low_y: bits(self.low.y),
            wire_known: true,
        }
    }
    pub(crate) fn of_payload(payload: runtime::BoxPayload) -> Self {
        Self {
            high: Point::new(float(payload.high_x), float(payload.high_y)),
            low: Point::new(float(payload.low_x), float(payload.low_y)),
        }
    }
}

fn payloads(points: &[Point]) -> Vec<runtime::PointPayload> {
    points.iter().map(Point::payload).collect()
}
fn identical(left: &[Point], right: &[Point]) -> bool {
    left.len() == right.len() && left.iter().zip(right).all(|(left, right)| left.is_identical(right))
}

impl Path {
    /// The path of the points, closed or open. The server refuses one without points, with 22P02.
    pub fn new(points: Vec<Point>, closed: bool) -> Result<Self, SqlError> {
        let checked = Self { closed, points };
        if !checked.points.is_empty() {
            return Ok(checked);
        }
        Self::made(operations::path_from_parts(checked.payload()))
    }
    pub const fn closed(&self) -> bool {
        self.closed
    }
    pub fn points(&self) -> &[Point] {
        &self.points
    }
    /// Whether both are closed or both open, and their points are identical, in the same order.
    pub fn is_identical(&self, other: &Self) -> bool {
        self.closed == other.closed && identical(&self.points, &other.points)
    }
    pub(crate) fn payload(&self) -> runtime::PathPayload {
        runtime::PathPayload { closed: self.closed, points: payloads(&self.points) }
    }
    pub(crate) fn of_payload(payload: runtime::PathPayload) -> Self {
        Self { closed: payload.closed, points: payload.points.into_iter().map(Point::of_payload).collect() }
    }
}

impl Polygon {
    /// The polygon of the points. The server refuses one without points, with 22P02.
    pub fn new(points: Vec<Point>) -> Result<Self, SqlError> {
        let checked = Self { points };
        match operations::polygon_from_parts(checked.payload()) {
            runtime::PolygonValue::Value(_) => Ok(checked),
            refused => Self::made(refused),
        }
    }
    pub fn points(&self) -> &[Point] {
        &self.points
    }
    /// Whether the points are identical, in the same order.
    pub fn is_identical(&self, other: &Self) -> bool {
        identical(&self.points, &other.points)
    }
    // The points alone: the evaluator calculates the bounds a polygon carries.
    pub(crate) fn payload(&self) -> runtime::PolygonPayload {
        runtime::PolygonPayload { points: payloads(&self.points), bounds: runtime::BoxValue::Unknown }
    }
    pub(crate) fn of_payload(payload: runtime::PolygonPayload) -> Self {
        Self { points: payload.points.into_iter().map(Point::of_payload).collect() }
    }
}

impl Circle {
    /// The circle of a centre and a radius. The server refuses a negative radius, with 22P02, and
    /// takes zero, NaN and infinity.
    pub fn new(center: Point, radius: f64) -> Result<Self, SqlError> {
        Self::made(operations::circle_from_parts(Self { center, radius }.payload()))
    }
    pub const fn center(&self) -> Point {
        self.center
    }
    /// The radius, which is negative only in a circle the server sent: its functions make such
    /// circles, and its input refuses them.
    pub const fn radius(&self) -> f64 {
        self.radius
    }
    /// Whether the centres are identical and the radii have the same bits.
    pub fn is_identical(&self, other: &Self) -> bool {
        self.center.is_identical(&other.center) && bits(self.radius) == bits(other.radius)
    }
    pub(crate) fn payload(&self) -> runtime::CirclePayload {
        runtime::CirclePayload {
            x: bits(self.center.x),
            y: bits(self.center.y),
            radius: bits(self.radius),
            wire_known: true,
        }
    }
    pub(crate) fn of_payload(payload: runtime::CirclePayload) -> Self {
        Self { center: Point::new(float(payload.x), float(payload.y)), radius: float(payload.radius) }
    }
}

fn floats<const COUNT: usize>(raw: &mut &[u8]) -> Result<[f64; COUNT], BoxError> {
    if raw.remaining() < COUNT * 8 {
        return Err("invalid geometric value".into());
    }
    Ok(std::array::from_fn(|_| raw.get_f64()))
}
fn read_point(raw: &mut &[u8]) -> Result<Point, BoxError> {
    floats(raw).map(|[x, y]| Point { x, y })
}
fn read_points(raw: &mut &[u8]) -> Result<Vec<Point>, BoxError> {
    if raw.remaining() < 4 {
        return Err("invalid geometric value".into());
    }
    let count = usize::try_from(raw.get_i32()).map_err(|_| "invalid point count")?;
    if raw.remaining() / 16 < count {
        return Err("invalid geometric value".into());
    }
    (0..count).map(|_| read_point(raw)).collect()
}
fn put_point(out: &mut BytesMut, point: Point) {
    out.put_f64(point.x);
    out.put_f64(point.y);
}
fn put_points(out: &mut BytesMut, points: &[Point]) -> Result<(), BoxError> {
    out.put_i32(i32::try_from(points.len())?);
    for point in points {
        put_point(out, *point);
    }
    Ok(())
}

macro_rules! geometry {
    (
        $type:ident,
        $value:ident,
        $wrap:path,
        $sql:expr,
        $name:literal,
        $read:path,
        $print:path,
        |$raw:ident| $decode:expr,
        |$shape:ident, $out:ident| $encode:expr
    ) => {
        impl $type {
            /// Reads text as the server reads a parameter of the type; anything else is refused with
            /// its error. Panics where the server's C library decides the text: a hexadecimal
            /// number, or a NaN with a sign or a payload.
            pub fn parse(text: &str) -> Result<Self, SqlError> {
                match $read(wrap::text(text)) {
                    runtime::$value::Unknown => super::unanswered(
                        $name,
                        "The server's C library decides how it reads a hexadecimal number, or a NaN with a sign or a payload.",
                        &[],
                        None,
                    ),
                    read => Self::made(read),
                }
            }

            fn made(value: runtime::$value) -> Result<Self, SqlError> {
                match value {
                    runtime::$value::Value(payload) => Ok(Self::of_payload(payload)),
                    runtime::$value::Error(error) => Err(super::check::refusal(error)),
                    _ => super::unanswered($name, "The value is longer than the evaluator reads.", &[], None),
                }
            }
        }

        impl FromStr for $type {
            type Err = SqlError;
            fn from_str(text: &str) -> Result<Self, SqlError> {
                Self::parse(text)
            }
        }

        /// The server's text, each coordinate as the shortest text that reads back as it is.
        impl fmt::Display for $type {
            fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                match $print($wrap(self), 1, true) {
                    runtime::TextValue::Value(text) => formatter.write_str(&text),
                    _ => unreachable!("a geometric value has text"),
                }
            }
        }

        impl fmt::Debug for $type {
            fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                write!(formatter, concat!(stringify!($type), "({})"), self)
            }
        }

        impl<'a> FromSql<'a> for $type {
            fn from_sql(_: &Type, raw: &'a [u8]) -> Result<Self, BoxError> {
                let mut rest = raw;
                let $raw = &mut rest;
                let value = $decode;
                if !rest.is_empty() {
                    return Err("invalid geometric value".into());
                }
                Ok(value)
            }
            fn accepts(ty: &Type) -> bool {
                accepts_base(ty, &$sql)
            }
        }

        impl ToSql for $type {
            fn to_sql(&self, _: &Type, $out: &mut BytesMut) -> Result<IsNull, BoxError> {
                let $shape = self;
                $encode;
                Ok(IsNull::No)
            }
            fn accepts(ty: &Type) -> bool {
                accepts_base(ty, &$sql)
            }
            // As postgres_types' to_sql_checked! writes it, which names the standard Box bare.
            fn to_sql_checked(&self, ty: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
                if !<Self as ToSql>::accepts(ty) {
                    return Err(std::boxed::Box::new(WrongType::new::<Self>(ty.clone())));
                }
                self.to_sql(ty, out)
            }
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

geometry!(
    Point,
    PointValue,
    wrap::point,
    Type::POINT,
    "point",
    operations::point_from_text,
    operations::geometry_point_output_context,
    |raw| read_point(raw)?,
    |value, out| put_point(out, *value)
);
geometry!(
    Line,
    LineValue,
    wrap::line,
    Type::LINE,
    "line",
    operations::line_from_text,
    operations::geometry_line_output_context,
    |raw| {
        let [a, b, c] = floats(raw)?;
        Line { a, b, c }
    },
    |value, out| for coefficient in [value.a, value.b, value.c] {
        out.put_f64(coefficient);
    }
);
geometry!(
    Lseg,
    LsegValue,
    wrap::lseg,
    Type::LSEG,
    "lseg",
    operations::lseg_from_text,
    operations::geometry_lseg_output_context,
    |raw| Lseg { start: read_point(raw)?, end: read_point(raw)? },
    |value, out| {
        put_point(out, value.start);
        put_point(out, value.end);
    }
);
geometry!(
    Box,
    BoxValue,
    wrap::pg_box,
    Type::BOX,
    "box",
    operations::box_from_text,
    operations::geometry_box_output_context,
    |raw| Box { high: read_point(raw)?, low: read_point(raw)? },
    |value, out| {
        put_point(out, value.high);
        put_point(out, value.low);
    }
);
geometry!(
    Path,
    PathValue,
    wrap::path,
    Type::PATH,
    "path",
    operations::path_from_text,
    operations::geometry_path_output_context,
    |raw| {
        if raw.is_empty() {
            return Err("invalid geometric value".into());
        }
        Path { closed: raw.get_u8() != 0, points: read_points(raw)? }
    },
    |value, out| {
        out.put_u8(u8::from(value.closed));
        put_points(out, &value.points)?;
    }
);
geometry!(
    Polygon,
    PolygonValue,
    wrap::polygon,
    Type::POLYGON,
    "polygon",
    operations::polygon_from_text,
    operations::geometry_polygon_output_context,
    |raw| Polygon { points: read_points(raw)? },
    |value, out| put_points(out, &value.points)?
);
geometry!(
    Circle,
    CircleValue,
    wrap::circle,
    Type::CIRCLE,
    "circle",
    operations::circle_from_text,
    operations::geometry_circle_output_context,
    |raw| {
        let center = read_point(raw)?;
        let [radius] = floats(raw)?;
        Circle { center, radius }
    },
    |value, out| {
        put_point(out, value.center);
        out.put_f64(value.radius);
    }
);
