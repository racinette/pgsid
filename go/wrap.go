package pgsid

import (
	"bytes"
	"math"

	checkruntime "github.com/racinette/pgsid/go/checkruntime"
	pg_catalog "github.com/racinette/pgsid/go/pg_catalog"
)

// The Wrap functions give the evaluator its value of a type from the public value, and the Unwrap
// functions the public value from the payload of the evaluator's. They are for generated code. A
// wrap converts and does not parse; that of a string is the one that can refuse, since a Go string
// can hold what PostgreSQL text cannot.

func WrapBool(value bool) checkruntime.BoolValue  { return checkruntime.MakeBoolValue(value) }
func WrapInt2(value int16) checkruntime.Int2Value { return checkruntime.MakeInt2Value(int(value)) }
func WrapInt4(value int32) checkruntime.Int4Value { return checkruntime.MakeInt4Value(int(value)) }
func WrapInt8(value int64) checkruntime.Int8Value { return checkruntime.MakeInt8Value(value) }
func WrapOID(value OID) checkruntime.OidValue     { return checkruntime.MakeOidValue(int64(value.value)) }
func WrapXID(value XID) checkruntime.XidValue     { return checkruntime.MakeXidValue(int64(value.value)) }
func WrapCID(value CID) checkruntime.CidValue     { return checkruntime.MakeCidValue(int64(value.value)) }
func WrapXID8(value XID8) checkruntime.Xid8Value {
	return checkruntime.MakeXid8Bits(int64(value.value))
}
func WrapUUID(value UUID) checkruntime.UuidValue {
	return checkruntime.UuidValue{Kind: checkruntime.UuidValueValue, Value: value.value}
}
func WrapDate(value Date) checkruntime.DateValue {
	return checkruntime.DateValue{Kind: checkruntime.DateValueValue, Value: int(value.days)}
}
func WrapTimestamp(value Timestamp) checkruntime.TimestampValue {
	return checkruntime.TimestampValue{Kind: checkruntime.TimestampValueValue, Value: value.count}
}
func WrapTimestamptz(value Timestamptz) checkruntime.TimestamptzValue {
	return checkruntime.TimestamptzValue{Kind: checkruntime.TimestamptzValueValue, Value: value.count}
}
func WrapInterval(value Interval) checkruntime.IntervalValue {
	return checkruntime.MakeIntervalValue(int(value.months), int(value.days), value.microseconds)
}
func WrapInet(value Inet) checkruntime.NetworkValue { return value.held.wrap() }
func WrapCidr(value Cidr) checkruntime.NetworkValue { return value.held.wrap() }
func WrapMacaddr(value Macaddr) checkruntime.MacaddrValue {
	return checkruntime.MacaddrValue{Kind: checkruntime.MacaddrValueValue, Value: value.payload()}
}
func WrapMacaddr8(value Macaddr8) checkruntime.Macaddr8Value {
	return checkruntime.Macaddr8Value{Kind: checkruntime.Macaddr8ValueValue, Value: value.payload()}
}
func WrapBit(value Bit) checkruntime.BitValue       { return wrapBits(value.payload) }
func WrapVarbit(value Varbit) checkruntime.BitValue { return wrapBits(value.payload) }
func WrapPoint(value Point) checkruntime.PointValue {
	return checkruntime.MakePointBits(floatBits(value.x), floatBits(value.y))
}
func WrapLine(value Line) checkruntime.LineValue {
	return checkruntime.MakeStoredLineBits(floatBits(value.a), floatBits(value.b), floatBits(value.c))
}
func WrapLseg(value Lseg) checkruntime.LsegValue {
	return checkruntime.MakeLsegBits(floatBits(value.start.x), floatBits(value.start.y), floatBits(value.end.x), floatBits(value.end.y))
}
func WrapBox(value Box) checkruntime.BoxValue {
	return checkruntime.MakeBoxBits(floatBits(value.high.x), floatBits(value.high.y), floatBits(value.low.x), floatBits(value.low.y))
}
func WrapPath(value Path) checkruntime.PathValue {
	return checkruntime.PathValue{Kind: checkruntime.PathValueValue, Value: value.payload}
}

// WrapPolygon gives the evaluator the bounds it calculates from the points beside them; the zero
// value has neither.
func WrapPolygon(value Polygon) checkruntime.PolygonValue {
	payload := checkruntime.PolygonPayload{Points: value.points}
	if len(value.points) == 0 {
		return checkruntime.PolygonValue{Kind: checkruntime.PolygonValueValue, Value: payload}
	}
	return checkruntime.MakePolygonPoints(payload)
}
func WrapCircle(value Circle) checkruntime.CircleValue {
	return checkruntime.MakeCircleBits(floatBits(value.center.x), floatBits(value.center.y), floatBits(value.radius))
}
func WrapTime(value Time) checkruntime.TimeValue {
	return checkruntime.TimeValue{Kind: checkruntime.TimeValueValue, Value: value.microseconds}
}
func WrapTimetz(value Timetz) checkruntime.TimetzValue {
	return checkruntime.TimetzValue{Kind: checkruntime.TimetzValueValue, Value: value.value}
}

// WrapNumeric shares the value's digits, which neither the evaluator nor this package changes.
func WrapNumeric(value Numeric) checkruntime.NumericValue {
	return checkruntime.NumericValue{Kind: checkruntime.NumericValueValue, Value: value.payload()}
}
func WrapBytea(value []byte) checkruntime.ByteaValue {
	return checkruntime.ByteaValue{Kind: checkruntime.ByteaValueValue, Value: bytes.Clone(value)}
}

// WrapFloat4 keeps the float's exact bits, signed zero and NaN payloads included.
func WrapFloat4(value float32) checkruntime.Float4Value {
	return checkruntime.MakeFloat4Bits(int(int32(math.Float32bits(value))))
}

// WrapFloat8 keeps the float's exact bits, signed zero and NaN payloads included.
func WrapFloat8(value float64) checkruntime.Float8Value {
	return checkruntime.MakeFloat8Bits(int64(math.Float64bits(value)))
}

// The server refuses a NUL, and bytes that are no UTF-8, whatever its encoding, which UTF8 stands
// for here: what else it refuses, the encoding decides.
func textRefusal(value string) (checkruntime.TextValue, bool) {
	converted := convertText(value, ServerEncodingUTF8)
	if converted.Kind != checkruntime.TextConversionRefused {
		return checkruntime.TextValue{}, false
	}
	return checkruntime.TextValue{Kind: checkruntime.TextValueError, Error: converted.Refused}, true
}

// WrapText is the evaluator's value of text, varchar and bpchar.
func WrapText(value string) checkruntime.TextValue {
	if refused, ok := textRefusal(value); ok {
		return refused
	}
	return checkruntime.MakeTextValue(value)
}

// WrapName is the evaluator's value of name.
func WrapName(value string) checkruntime.TextValue {
	if refused, ok := textRefusal(value); ok {
		return refused
	}
	return checkruntime.MakeNameTextValue(value)
}

// WrapTextValue is the evaluator's value of one of any of the four types, which its constructor
// checked.
func WrapTextValue(value TextArgument) checkruntime.TextValue {
	return checkruntime.MakeTextValue(value.String())
}

func UnwrapBool(payload bool) bool { return payload }

// UnwrapInt2 narrows the evaluator's integer, which holds a smallint within its range.
func UnwrapInt2(payload int) int16     { return int16(payload) }
func UnwrapInt4(payload int) int32     { return int32(payload) }
func UnwrapInt8(payload int64) int64   { return payload }
func UnwrapFloat4(payload int) float32 { return math.Float32frombits(uint32(int32(payload))) }
func UnwrapFloat8(payload int64) float64 {
	return math.Float64frombits(uint64(payload))
}
func UnwrapBytea(payload []byte) []byte           { return payload }
func UnwrapText(payload string) string            { return payload }
func UnwrapOID(payload int64) OID                 { return OID{uint32(payload)} }
func UnwrapXID(payload int64) XID                 { return XID{uint32(payload)} }
func UnwrapCID(payload int64) CID                 { return CID{uint32(payload)} }
func UnwrapXID8(payload int64) XID8               { return XID8{uint64(payload)} }
func UnwrapUUID(payload checkruntime.Uuid) UUID   { return UUID{payload} }
func UnwrapDate(payload int) Date                 { return Date{int32(payload)} }
func UnwrapTimestamp(payload int64) Timestamp     { return Timestamp{payload} }
func UnwrapTimestamptz(payload int64) Timestamptz { return Timestamptz{payload} }
func UnwrapInterval(payload checkruntime.IntervalPayload) Interval {
	return IntervalOf(int32(payload.Months), int32(payload.Days), payload.Time)
}
func UnwrapPoint(payload checkruntime.PointPayload) Point {
	return Point{x: bitsFloat(payload.X), y: bitsFloat(payload.Y)}
}
func UnwrapLine(payload checkruntime.LinePayload) Line {
	return Line{a: bitsFloat(payload.A), b: bitsFloat(payload.B), c: bitsFloat(payload.C)}
}
func UnwrapLseg(payload checkruntime.LsegPayload) Lseg {
	return NewLseg(NewPoint(bitsFloat(payload.X1), bitsFloat(payload.Y1)), NewPoint(bitsFloat(payload.X2), bitsFloat(payload.Y2)))
}
func UnwrapBox(payload checkruntime.BoxPayload) Box {
	return Box{high: NewPoint(bitsFloat(payload.HighX), bitsFloat(payload.HighY)), low: NewPoint(bitsFloat(payload.LowX), bitsFloat(payload.LowY))}
}
func UnwrapPath(payload checkruntime.PathPayload) Path          { return Path{payload} }
func UnwrapPolygon(payload checkruntime.PolygonPayload) Polygon { return Polygon{payload.Points} }
func UnwrapCircle(payload checkruntime.CirclePayload) Circle {
	return Circle{center: NewPoint(bitsFloat(payload.X), bitsFloat(payload.Y)), radius: bitsFloat(payload.Radius)}
}

// The Receive functions are the wraps of the types that hold a value their binary receive refuses:
// one the server sent, or a zero value that is none of the type's. That value is its refusal.

func ReceiveLine(value Line) checkruntime.LineValue {
	return pg_catalog.LineReceived(WrapLine(value).Value)
}
func ReceivePath(value Path) checkruntime.PathValue { return pg_catalog.PathReceived(value.payload) }
func ReceivePolygon(value Polygon) checkruntime.PolygonValue {
	return pg_catalog.PolygonReceived(checkruntime.PolygonPayload{Points: value.points})
}
func ReceiveCircle(value Circle) checkruntime.CircleValue {
	return pg_catalog.CircleReceived(WrapCircle(value).Value)
}

// The Input functions are the same wraps for a value sent as text, whose errors are the text
// input's.

func InputLine(value Line) checkruntime.LineValue {
	return pg_catalog.LineFromParts(WrapLine(value).Value)
}
func InputPath(value Path) checkruntime.PathValue { return pg_catalog.PathFromParts(value.payload) }
func InputPolygon(value Polygon) checkruntime.PolygonValue {
	return pg_catalog.PolygonFromParts(checkruntime.PolygonPayload{Points: value.points})
}
func InputCircle(value Circle) checkruntime.CircleValue {
	return pg_catalog.CircleFromParts(WrapCircle(value).Value)
}

// GeometryRefusal is the error the server's binary receive refuses a line, a path, a polygon or a
// circle with, nil for one it takes, and false for a value of another type.
func GeometryRefusal(value any) (refused *SQLError, ok bool) {
	of := func(refuses bool, failure checkruntime.SqlError) (*SQLError, bool) {
		if refuses {
			return refusal(failure), true
		}
		return nil, true
	}
	switch value := value.(type) {
	case Line:
		read := ReceiveLine(value)
		return of(read.Kind == checkruntime.LineValueError, read.Error)
	case Path:
		read := ReceivePath(value)
		return of(read.Kind == checkruntime.PathValueError, read.Error)
	case Polygon:
		read := ReceivePolygon(value)
		return of(read.Kind == checkruntime.PolygonValueError, read.Error)
	case Circle:
		read := ReceiveCircle(value)
		return of(read.Kind == checkruntime.CircleValueError, read.Error)
	}
	return nil, false
}

func UnwrapTime(payload int64) Time                           { return Time{payload} }
func UnwrapTimetz(payload checkruntime.TimetzPayload) Timetz  { return Timetz{payload} }
func UnwrapNumeric(payload checkruntime.NumericVar) Numeric   { return Numeric{payload} }
func UnwrapInet(payload checkruntime.NetworkAddress) Inet     { return Inet{unwrapNetwork(payload)} }
func UnwrapCidr(payload checkruntime.NetworkAddress) Cidr     { return Cidr{unwrapNetwork(payload)} }
func UnwrapMacaddr(payload checkruntime.MacAddress) Macaddr   { return macaddrOf(payload) }
func UnwrapMacaddr8(payload checkruntime.MacAddress) Macaddr8 { return macaddr8Of(payload) }
func UnwrapBit(payload checkruntime.BitPayload) Bit           { return Bit{payload} }
func UnwrapVarbit(payload checkruntime.BitPayload) Varbit     { return Varbit{payload} }
