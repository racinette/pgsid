package pgsid

import (
	"encoding/json"
	"fmt"
	"math"
	"slices"

	"github.com/jackc/pgx/v5/pgtype"
	checkruntime "github.com/racinette/pgsid/go/checkruntime"
	pg_catalog "github.com/racinette/pgsid/go/pg_catalog"
)

// The geometric types hold float8 coordinates: any float, NaN, the infinities and negative zero
// among them. The server has no equality of them that is the values' own, so == compiles on none.

// notComparable is a field that takes no space and keeps == from compiling on its struct.
type notComparable [0]func()

func floatBits(value float64) int64 { return int64(math.Float64bits(value)) }
func bitsFloat(bits int64) float64  { return math.Float64frombits(uint64(bits)) }

func geometryNull(name string) error { return fmt.Errorf("cannot scan NULL into pgsid.%s", name) }

// The value a constructor or a parser makes, or the server's refusal. A value the evaluator leaves
// undecided is unanswered: its reason is that of a number in a text, the only one a value of a
// size a program holds has.
func geometryResult[T, P any](name string, kind, value, failure, unknown int, payload P, refused checkruntime.SqlError, of func(P) T) (T, error) {
	switch kind {
	case value:
		return of(payload), nil
	case failure:
		var none T
		return none, refusal(refused)
	case unknown:
		panic(UnansweredError{Function: name, Reason: "The server's C library decides how it reads a hexadecimal number, or a NaN with a sign or a payload."})
	}
	panic(UnansweredError{Function: name, Reason: "The value is longer than the evaluator reads."})
}

// Point is a PostgreSQL point: two float8 coordinates. Its fields are unexported. The zero value is
// the origin.
type Point struct {
	_    notComparable
	x, y float64
}

// NewPoint is the point of two coordinates, each kept with its exact bits.
func NewPoint(x, y float64) Point { return Point{x: x, y: y} }

func (v Point) X() float64 { return v.x }
func (v Point) Y() float64 { return v.y }

// IsIdentical is whether both coordinates have the same bits: 0 is not -0, and a NaN is itself.
func (v Point) IsIdentical(other Point) bool {
	return floatBits(v.x) == floatBits(other.x) && floatBits(v.y) == floatBits(other.y)
}

func (v Point) vec() pgtype.Vec2  { return pgtype.Vec2{X: v.x, Y: v.y} }
func pointOf(v pgtype.Vec2) Point { return Point{x: v.X, y: v.Y} }

func pointResult(read checkruntime.PointValue) (Point, error) {
	return geometryResult("point", int(read.Kind), int(checkruntime.PointValueValue), int(checkruntime.PointValueError), int(checkruntime.PointValueUnknown), read.Value, read.Error, UnwrapPoint)
}

// ParsePoint reads text as the server reads a point parameter; anything else is refused with its
// error, a *SQLError. It panics with an UnansweredError where the server's C library decides the
// text: a hexadecimal number, or a NaN with a sign or a payload.
func ParsePoint(text string) (Point, error) {
	return pointResult(pg_catalog.PointFromText(WrapText(text)))
}

// MustParsePoint is ParsePoint for text known to be a point; it panics on any other.
func MustParsePoint(text string) Point { return must(ParsePoint(text)) }

// String is the server's text, each coordinate as the shortest text that reads back as it is.
func (v Point) String() string {
	return pg_catalog.GeometryPointOutputContext(WrapPoint(v), 1, true).Value
}

// ScanPoint reads the point from pgx's point codec, which holds any the server does.
func (v *Point) ScanPoint(from pgtype.Point) error {
	if !from.Valid {
		return geometryNull("Point")
	}
	*v = pointOf(from.P)
	return nil
}

// PointValue gives pgx's point codec the point.
func (v Point) PointValue() (pgtype.Point, error) {
	return pgtype.Point{P: v.vec(), Valid: true}, nil
}

// TextValue is the text of the point where pgx has no parameter type to plan by.
func (v Point) TextValue() (pgtype.Text, error) {
	return pgtype.Text{String: v.String(), Valid: true}, nil
}

func (v Point) MarshalText() ([]byte, error) { return []byte(v.String()), nil }

// UnmarshalText reads text as ParsePoint does.
func (v *Point) UnmarshalText(text []byte) error {
	value, err := ParsePoint(string(text))
	if err == nil {
		*v = value
	}
	return err
}

func (v Point) MarshalJSON() ([]byte, error) { return json.Marshal(v.String()) }

// UnmarshalJSON reads a JSON string as ParsePoint reads text.
func (v *Point) UnmarshalJSON(data []byte) error { return unmarshalJSONText(data, v) }

// Line is a PostgreSQL line: the points where Ax + By + C = 0. Its fields are unexported, and what
// makes one refuses what the server refuses, with the server's error, a *SQLError. The zero value is
// no line: the server refuses it.
type Line struct {
	_       notComparable
	a, b, c float64
}

// NewLine is the line of three coefficients. The server refuses a and b both within 1e-6 of zero.
func NewLine(a, b, c float64) (Line, error) {
	return lineResult(pg_catalog.LineFromParts(WrapLine(Line{a: a, b: b, c: c}).Value))
}

// MustNewLine is NewLine for coefficients known to be a line's; it panics on any other.
func MustNewLine(a, b, c float64) Line { return must(NewLine(a, b, c)) }

func (v Line) A() float64 { return v.a }
func (v Line) B() float64 { return v.b }
func (v Line) C() float64 { return v.c }

// IsIdentical is whether the coefficients have the same bits. Two lines of the same points may
// differ.
func (v Line) IsIdentical(other Line) bool {
	return floatBits(v.a) == floatBits(other.a) && floatBits(v.b) == floatBits(other.b) && floatBits(v.c) == floatBits(other.c)
}

func lineResult(read checkruntime.LineValue) (Line, error) {
	return geometryResult("line", int(read.Kind), int(checkruntime.LineValueValue), int(checkruntime.LineValueError), int(checkruntime.LineValueUnknown), read.Value, read.Error, UnwrapLine)
}

// ParseLine reads text as the server reads a line parameter; anything else is refused with its
// error, a *SQLError. It panics with an UnansweredError where the server's C library decides the
// text: a hexadecimal number, or a NaN with a sign or a payload.
func ParseLine(text string) (Line, error) { return lineResult(pg_catalog.LineFromText(WrapText(text))) }

// MustParseLine is ParseLine for text known to be a line; it panics on any other.
func MustParseLine(text string) Line { return must(ParseLine(text)) }

// String is the server's text, each coordinate as the shortest text that reads back as it is.
func (v Line) String() string {
	return pg_catalog.GeometryLineOutputContext(WrapLine(v), 1, true).Value
}

// ScanLine reads the line from pgx's line codec, which holds any the server does.
func (v *Line) ScanLine(from pgtype.Line) error {
	if !from.Valid {
		return geometryNull("Line")
	}
	*v = Line{a: from.A, b: from.B, c: from.C}
	return nil
}

// LineValue gives pgx's line codec the line.
func (v Line) LineValue() (pgtype.Line, error) {
	return pgtype.Line{A: v.a, B: v.b, C: v.c, Valid: true}, nil
}

// TextValue is the text of the line where pgx has no parameter type to plan by.
func (v Line) TextValue() (pgtype.Text, error) {
	return pgtype.Text{String: v.String(), Valid: true}, nil
}

func (v Line) MarshalText() ([]byte, error) { return []byte(v.String()), nil }

// UnmarshalText reads text as ParseLine does.
func (v *Line) UnmarshalText(text []byte) error {
	value, err := ParseLine(string(text))
	if err == nil {
		*v = value
	}
	return err
}

func (v Line) MarshalJSON() ([]byte, error) { return json.Marshal(v.String()) }

// UnmarshalJSON reads a JSON string as ParseLine reads text.
func (v *Line) UnmarshalJSON(data []byte) error { return unmarshalJSONText(data, v) }

// Lseg is a PostgreSQL lseg: a line segment between two points, in the order given. Its fields are
// unexported.
type Lseg struct{ start, end Point }

func NewLseg(start, end Point) Lseg { return Lseg{start: start, end: end} }

func (v Lseg) Start() Point { return v.start }
func (v Lseg) End() Point   { return v.end }

// IsIdentical is whether both points are identical, in the same order.
func (v Lseg) IsIdentical(other Lseg) bool {
	return v.start.IsIdentical(other.start) && v.end.IsIdentical(other.end)
}

func lsegResult(read checkruntime.LsegValue) (Lseg, error) {
	return geometryResult("lseg", int(read.Kind), int(checkruntime.LsegValueValue), int(checkruntime.LsegValueError), int(checkruntime.LsegValueUnknown), read.Value, read.Error, UnwrapLseg)
}

// ParseLseg reads text as the server reads an lseg parameter; anything else is refused with its
// error, a *SQLError. It panics with an UnansweredError where the server's C library decides the
// text: a hexadecimal number, or a NaN with a sign or a payload.
func ParseLseg(text string) (Lseg, error) { return lsegResult(pg_catalog.LsegFromText(WrapText(text))) }

// MustParseLseg is ParseLseg for text known to be an lseg; it panics on any other.
func MustParseLseg(text string) Lseg { return must(ParseLseg(text)) }

// String is the server's text, each coordinate as the shortest text that reads back as it is.
func (v Lseg) String() string {
	return pg_catalog.GeometryLsegOutputContext(WrapLseg(v), 1, true).Value
}

// ScanLseg reads the lseg from pgx's lseg codec, which holds any the server does.
func (v *Lseg) ScanLseg(from pgtype.Lseg) error {
	if !from.Valid {
		return geometryNull("Lseg")
	}
	*v = NewLseg(pointOf(from.P[0]), pointOf(from.P[1]))
	return nil
}

// LsegValue gives pgx's lseg codec the lseg.
func (v Lseg) LsegValue() (pgtype.Lseg, error) {
	return pgtype.Lseg{P: [2]pgtype.Vec2{v.start.vec(), v.end.vec()}, Valid: true}, nil
}

// TextValue is the text of the lseg where pgx has no parameter type to plan by.
func (v Lseg) TextValue() (pgtype.Text, error) {
	return pgtype.Text{String: v.String(), Valid: true}, nil
}

func (v Lseg) MarshalText() ([]byte, error) { return []byte(v.String()), nil }

// UnmarshalText reads text as ParseLseg does.
func (v *Lseg) UnmarshalText(text []byte) error {
	value, err := ParseLseg(string(text))
	if err == nil {
		*v = value
	}
	return err
}

func (v Lseg) MarshalJSON() ([]byte, error) { return json.Marshal(v.String()) }

// UnmarshalJSON reads a JSON string as ParseLseg reads text.
func (v *Lseg) UnmarshalJSON(data []byte) error { return unmarshalJSONText(data, v) }

// Box is a PostgreSQL box: a rectangle, kept as its upper right and lower left corners. Its fields
// are unexported.
type Box struct{ high, low Point }

// NewBox is the box of two opposite corners, whichever they are, as the server's box(point, point)
// makes it: each axis keeps its higher coordinate in the upper right corner, and NaN is higher than
// every number.
func NewBox(corner, opposite Point) Box {
	return UnwrapBox(pg_catalog.Box3i2n(WrapPoint(corner), WrapPoint(opposite)).Value)
}

// High is the upper right corner.
func (v Box) High() Point { return v.high }

// Low is the lower left corner.
func (v Box) Low() Point { return v.low }

// IsIdentical is whether both corners are identical.
func (v Box) IsIdentical(other Box) bool {
	return v.high.IsIdentical(other.high) && v.low.IsIdentical(other.low)
}

func boxResult(read checkruntime.BoxValue) (Box, error) {
	return geometryResult("box", int(read.Kind), int(checkruntime.BoxValueValue), int(checkruntime.BoxValueError), int(checkruntime.BoxValueUnknown), read.Value, read.Error, UnwrapBox)
}

// ParseBox reads text as the server reads a box parameter; anything else is refused with its
// error, a *SQLError. It panics with an UnansweredError where the server's C library decides the
// text: a hexadecimal number, or a NaN with a sign or a payload.
func ParseBox(text string) (Box, error) { return boxResult(pg_catalog.BoxFromText(WrapText(text))) }

// MustParseBox is ParseBox for text known to be a box; it panics on any other.
func MustParseBox(text string) Box { return must(ParseBox(text)) }

// String is the server's text, each coordinate as the shortest text that reads back as it is.
func (v Box) String() string {
	return pg_catalog.GeometryBoxOutputContext(WrapBox(v), 1, true).Value
}

// ScanBox reads the box from pgx's box codec, which holds any the server does.
func (v *Box) ScanBox(from pgtype.Box) error {
	if !from.Valid {
		return geometryNull("Box")
	}
	*v = Box{high: pointOf(from.P[0]), low: pointOf(from.P[1])}
	return nil
}

// BoxValue gives pgx's box codec the box.
func (v Box) BoxValue() (pgtype.Box, error) {
	return pgtype.Box{P: [2]pgtype.Vec2{v.high.vec(), v.low.vec()}, Valid: true}, nil
}

// TextValue is the text of the box where pgx has no parameter type to plan by.
func (v Box) TextValue() (pgtype.Text, error) {
	return pgtype.Text{String: v.String(), Valid: true}, nil
}

func (v Box) MarshalText() ([]byte, error) { return []byte(v.String()), nil }

// UnmarshalText reads text as ParseBox does.
func (v *Box) UnmarshalText(text []byte) error {
	value, err := ParseBox(string(text))
	if err == nil {
		*v = value
	}
	return err
}

func (v Box) MarshalJSON() ([]byte, error) { return json.Marshal(v.String()) }

// UnmarshalJSON reads a JSON string as ParseBox reads text.
func (v *Box) UnmarshalJSON(data []byte) error { return unmarshalJSONText(data, v) }

// The points as the evaluator holds them, which no value changes.
func pointPayloads(points []Point) []checkruntime.PointPayload {
	payloads := make([]checkruntime.PointPayload, len(points))
	for index, point := range points {
		payloads[index] = WrapPoint(point).Value
	}
	return payloads
}
func payloadPoints(payloads []checkruntime.PointPayload) []Point {
	points := make([]Point, len(payloads))
	for index, payload := range payloads {
		points[index] = UnwrapPoint(payload)
	}
	return points
}
func pointVecs(payloads []checkruntime.PointPayload) []pgtype.Vec2 {
	vecs := make([]pgtype.Vec2, len(payloads))
	for index, payload := range payloads {
		vecs[index] = UnwrapPoint(payload).vec()
	}
	return vecs
}
func vecPayloads(vecs []pgtype.Vec2) []checkruntime.PointPayload {
	payloads := make([]checkruntime.PointPayload, len(vecs))
	for index, vec := range vecs {
		payloads[index] = WrapPoint(pointOf(vec)).Value
	}
	return payloads
}
func identicalPoints(left, right []checkruntime.PointPayload) bool {
	return slices.EqualFunc(left, right, func(left, right checkruntime.PointPayload) bool {
		return left.X == right.X && left.Y == right.Y
	})
}

// Path is a PostgreSQL path: points joined in order, open, or closed by a segment from the last to
// the first. Its field is unexported, and what makes one refuses what the server refuses, with the
// server's error, a *SQLError. The zero value has no points and is no path: the server refuses it.
type Path struct{ payload checkruntime.PathPayload }

// NewPath is the path of the points, closed or open. The server refuses one without points.
func NewPath(points []Point, closed bool) (Path, error) {
	return pathResult(pg_catalog.PathFromParts(checkruntime.PathPayload{Closed: closed, Points: pointPayloads(points)}))
}

// MustNewPath is NewPath for points known to be some; it panics on none.
func MustNewPath(points []Point, closed bool) Path { return must(NewPath(points, closed)) }

func (v Path) Closed() bool { return v.payload.Closed }

// Points is the points in order, a fresh slice on each call.
func (v Path) Points() []Point { return payloadPoints(v.payload.Points) }

// IsIdentical is whether both are closed or both open, and their points are identical, in the same
// order.
func (v Path) IsIdentical(other Path) bool {
	return v.payload.Closed == other.payload.Closed && identicalPoints(v.payload.Points, other.payload.Points)
}

func pathResult(read checkruntime.PathValue) (Path, error) {
	return geometryResult("path", int(read.Kind), int(checkruntime.PathValueValue), int(checkruntime.PathValueError), int(checkruntime.PathValueUnknown), read.Value, read.Error, UnwrapPath)
}

// ParsePath reads text as the server reads a path parameter; anything else is refused with its
// error, a *SQLError. It panics with an UnansweredError where the server's C library decides the
// text: a hexadecimal number, or a NaN with a sign or a payload.
func ParsePath(text string) (Path, error) { return pathResult(pg_catalog.PathFromText(WrapText(text))) }

// MustParsePath is ParsePath for text known to be a path; it panics on any other.
func MustParsePath(text string) Path { return must(ParsePath(text)) }

// String is the server's text, each coordinate as the shortest text that reads back as it is.
func (v Path) String() string {
	return pg_catalog.GeometryPathOutputContext(WrapPath(v), 1, true).Value
}

// ScanPath reads the path from pgx's path codec, which holds any the server does.
func (v *Path) ScanPath(from pgtype.Path) error {
	if !from.Valid {
		return geometryNull("Path")
	}
	*v = Path{checkruntime.PathPayload{Closed: from.Closed, Points: vecPayloads(from.P)}}
	return nil
}

// PathValue gives pgx's path codec the path.
func (v Path) PathValue() (pgtype.Path, error) {
	return pgtype.Path{P: pointVecs(v.payload.Points), Closed: v.payload.Closed, Valid: true}, nil
}

// TextValue is the text of the path where pgx has no parameter type to plan by.
func (v Path) TextValue() (pgtype.Text, error) {
	return pgtype.Text{String: v.String(), Valid: true}, nil
}

func (v Path) MarshalText() ([]byte, error) { return []byte(v.String()), nil }

// UnmarshalText reads text as ParsePath does.
func (v *Path) UnmarshalText(text []byte) error {
	value, err := ParsePath(string(text))
	if err == nil {
		*v = value
	}
	return err
}

func (v Path) MarshalJSON() ([]byte, error) { return json.Marshal(v.String()) }

// UnmarshalJSON reads a JSON string as ParsePath reads text.
func (v *Path) UnmarshalJSON(data []byte) error { return unmarshalJSONText(data, v) }

// Polygon is a PostgreSQL polygon: the points of its boundary, in order. Its field is unexported, and
// what makes one refuses what the server refuses, with the server's error, a *SQLError. The zero
// value has no points and is no polygon: the server refuses it.
type Polygon struct{ points []checkruntime.PointPayload }

// NewPolygon is the polygon of the points. The server refuses one without points.
func NewPolygon(points []Point) (Polygon, error) {
	return polygonResult(pg_catalog.PolygonFromParts(checkruntime.PolygonPayload{Points: pointPayloads(points)}))
}

// MustNewPolygon is NewPolygon for points known to be some; it panics on none.
func MustNewPolygon(points []Point) Polygon { return must(NewPolygon(points)) }

// Points is the points in order, a fresh slice on each call.
func (v Polygon) Points() []Point { return payloadPoints(v.points) }

// IsIdentical is whether the points are identical, in the same order.
func (v Polygon) IsIdentical(other Polygon) bool { return identicalPoints(v.points, other.points) }

func polygonResult(read checkruntime.PolygonValue) (Polygon, error) {
	return geometryResult("polygon", int(read.Kind), int(checkruntime.PolygonValueValue), int(checkruntime.PolygonValueError), int(checkruntime.PolygonValueUnknown), read.Value, read.Error, UnwrapPolygon)
}

// ParsePolygon reads text as the server reads a polygon parameter; anything else is refused with its
// error, a *SQLError. It panics with an UnansweredError where the server's C library decides the
// text: a hexadecimal number, or a NaN with a sign or a payload.
func ParsePolygon(text string) (Polygon, error) {
	return polygonResult(pg_catalog.PolygonFromText(WrapText(text)))
}

// MustParsePolygon is ParsePolygon for text known to be a polygon; it panics on any other.
func MustParsePolygon(text string) Polygon { return must(ParsePolygon(text)) }

// String is the server's text, each coordinate as the shortest text that reads back as it is.
func (v Polygon) String() string {
	return pg_catalog.GeometryPolygonOutputContext(WrapPolygon(v), 1, true).Value
}

// ScanPolygon reads the polygon from pgx's polygon codec, which holds any the server does.
func (v *Polygon) ScanPolygon(from pgtype.Polygon) error {
	if !from.Valid {
		return geometryNull("Polygon")
	}
	*v = Polygon{vecPayloads(from.P)}
	return nil
}

// PolygonValue gives pgx's polygon codec the polygon.
func (v Polygon) PolygonValue() (pgtype.Polygon, error) {
	return pgtype.Polygon{P: pointVecs(v.points), Valid: true}, nil
}

// TextValue is the text of the polygon where pgx has no parameter type to plan by.
func (v Polygon) TextValue() (pgtype.Text, error) {
	return pgtype.Text{String: v.String(), Valid: true}, nil
}

func (v Polygon) MarshalText() ([]byte, error) { return []byte(v.String()), nil }

// UnmarshalText reads text as ParsePolygon does.
func (v *Polygon) UnmarshalText(text []byte) error {
	value, err := ParsePolygon(string(text))
	if err == nil {
		*v = value
	}
	return err
}

func (v Polygon) MarshalJSON() ([]byte, error) { return json.Marshal(v.String()) }

// UnmarshalJSON reads a JSON string as ParsePolygon reads text.
func (v *Polygon) UnmarshalJSON(data []byte) error { return unmarshalJSONText(data, v) }

// Circle is a PostgreSQL circle: a centre and a radius. Its fields are unexported, and what makes
// one refuses what the server refuses, with the server's error, a *SQLError. The zero value is the
// circle of radius 0 at the origin.
type Circle struct {
	center Point
	radius float64
}

// NewCircle is the circle of a centre and a radius. The server refuses a negative radius, and takes
// zero, NaN and infinity.
func NewCircle(center Point, radius float64) (Circle, error) {
	return circleResult(pg_catalog.CircleFromParts(WrapCircle(Circle{center: center, radius: radius}).Value))
}

// MustNewCircle is NewCircle for a radius known to be a circle's; it panics on a negative one.
func MustNewCircle(center Point, radius float64) Circle { return must(NewCircle(center, radius)) }

func (v Circle) Center() Point { return v.center }

// Radius is negative only in a circle the server sent: its functions make such circles, and its
// input refuses them.
func (v Circle) Radius() float64 { return v.radius }

// IsIdentical is whether the centres are identical and the radii have the same bits.
func (v Circle) IsIdentical(other Circle) bool {
	return v.center.IsIdentical(other.center) && floatBits(v.radius) == floatBits(other.radius)
}

func circleResult(read checkruntime.CircleValue) (Circle, error) {
	return geometryResult("circle", int(read.Kind), int(checkruntime.CircleValueValue), int(checkruntime.CircleValueError), int(checkruntime.CircleValueUnknown), read.Value, read.Error, UnwrapCircle)
}

// ParseCircle reads text as the server reads a circle parameter; anything else is refused with its
// error, a *SQLError. It panics with an UnansweredError where the server's C library decides the
// text: a hexadecimal number, or a NaN with a sign or a payload.
func ParseCircle(text string) (Circle, error) {
	return circleResult(pg_catalog.CircleFromText(WrapText(text)))
}

// MustParseCircle is ParseCircle for text known to be a circle; it panics on any other.
func MustParseCircle(text string) Circle { return must(ParseCircle(text)) }

// String is the server's text, each coordinate as the shortest text that reads back as it is.
func (v Circle) String() string {
	return pg_catalog.GeometryCircleOutputContext(WrapCircle(v), 1, true).Value
}

// ScanCircle reads the circle from pgx's circle codec, which holds any the server does.
func (v *Circle) ScanCircle(from pgtype.Circle) error {
	if !from.Valid {
		return geometryNull("Circle")
	}
	*v = Circle{center: pointOf(from.P), radius: from.R}
	return nil
}

// CircleValue gives pgx's circle codec the circle.
func (v Circle) CircleValue() (pgtype.Circle, error) {
	return pgtype.Circle{P: v.center.vec(), R: v.radius, Valid: true}, nil
}

// TextValue is the text of the circle where pgx has no parameter type to plan by.
func (v Circle) TextValue() (pgtype.Text, error) {
	return pgtype.Text{String: v.String(), Valid: true}, nil
}

func (v Circle) MarshalText() ([]byte, error) { return []byte(v.String()), nil }

// UnmarshalText reads text as ParseCircle does.
func (v *Circle) UnmarshalText(text []byte) error {
	value, err := ParseCircle(string(text))
	if err == nil {
		*v = value
	}
	return err
}

func (v Circle) MarshalJSON() ([]byte, error) { return json.Marshal(v.String()) }

// UnmarshalJSON reads a JSON string as ParseCircle reads text.
func (v *Circle) UnmarshalJSON(data []byte) error { return unmarshalJSONText(data, v) }
