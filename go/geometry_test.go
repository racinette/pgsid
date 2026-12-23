package pgsid_test

import (
	"encoding/json"
	"math"
	"reflect"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	pgsid "github.com/racinette/pgsid/go"
)

// Each answer is PostgreSQL 18.1's for the same parts, or for the text of those it refuses.
func TestGeometryIsMadeFromItsParts(t *testing.T) {
	point := pgsid.NewPoint
	origin := point(0, 0)
	box := pgsid.NewBox(point(0, 3), point(2, 0))
	if box.High().X() != 2 || box.High().Y() != 3 || box.Low().X() != 0 || box.Low().Y() != 0 {
		t.Errorf("the corners are %v and %v", box.High(), box.Low())
	}
	for _, item := range []struct{ got, want string }{
		{point(math.NaN(), math.Inf(1)).String(), "(NaN,Infinity)"},
		{point(math.Copysign(0, -1), 1e-320).String(), "(-0,1e-320)"},
		{pgsid.NewLseg(point(1, 1), origin).String(), "[(1,1),(0,0)]"},
		{box.String(), "(2,3),(0,0)"},
		{pgsid.NewBox(point(1, 1), point(math.NaN(), 0)).String(), "(NaN,1),(1,0)"},
		{shownNumeric(pgsid.NewLine(0, 0, 1)), "22P02 invalid line specification: A and B cannot both be zero"},
		{shownNumeric(pgsid.NewLine(1e-6, 1e-7, 1)), "22P02 invalid line specification: A and B cannot both be zero"},
		{shownNumeric(pgsid.NewLine(1.1e-6, 0, 1)), "ok {1.1e-06,0,1}"},
		{shownNumeric(pgsid.NewCircle(origin, -1)), `22P02 invalid input syntax for type circle: "<(0,0),-1>"`},
		{shownNumeric(pgsid.NewCircle(origin, 0)), "ok <(0,0),0>"},
		{shownNumeric(pgsid.NewCircle(origin, math.NaN())), "ok <(0,0),NaN>"},
		{shownNumeric(pgsid.NewCircle(origin, math.Inf(1))), "ok <(0,0),Infinity>"},
		{shownNumeric(pgsid.NewPath(nil, false)), `22P02 invalid input syntax for type path: "[]"`},
		{shownNumeric(pgsid.NewPath(nil, true)), `22P02 invalid input syntax for type path: "()"`},
		{shownNumeric(pgsid.NewPolygon(nil)), `22P02 invalid input syntax for type polygon: "()"`},
		{shownNumeric(pgsid.NewPath([]pgsid.Point{origin}, false)), "ok [(0,0)]"},
		{shownNumeric(pgsid.NewPolygon([]pgsid.Point{origin})), "ok ((0,0))"},
	} {
		if item.got != item.want {
			t.Errorf("%s, not %s", item.got, item.want)
		}
	}
	line := pgsid.MustNewLine(1, 2, 3)
	if line.A() != 1 || line.B() != 2 || line.C() != 3 {
		t.Errorf("%v has other coefficients", line)
	}
	mustPanic(t, func() { pgsid.MustNewLine(0, 0, 1) })
	mustPanic(t, func() { pgsid.MustNewCircle(origin, -1) })
	mustPanic(t, func() { pgsid.MustNewPath(nil, true) })
	mustPanic(t, func() { pgsid.MustNewPolygon(nil) })
}

func TestGeometryTextIsReadAsTheServerReadsIt(t *testing.T) {
	for _, item := range []struct{ got, want string }{
		{shownNumeric(pgsid.ParsePoint(" ( 1 , 2 ) ")), "ok (1,2)"},
		{shownNumeric(pgsid.ParsePoint("(-0,1e-320)")), "ok (-0,1e-320)"},
		{shownNumeric(pgsid.ParsePoint("(1e400,0)")), `22003 "1e400" is out of range for type double precision`},
		{shownNumeric(pgsid.ParsePoint("x")), `22P02 invalid input syntax for type point: "x"`},
		{shownNumeric(pgsid.ParsePoint("1\x00")), `22021 invalid byte sequence for encoding "UTF8": 0x00`},
		{shownNumeric(pgsid.ParseLine("[(0,0),(1,1)]")), "ok {1,-1,0}"},
		{shownNumeric(pgsid.ParseLine("(0,0),(0,0)")), "22P02 invalid line specification: must be two distinct points"},
		{shownNumeric(pgsid.ParseLseg("1,2,3,4")), "ok [(1,2),(3,4)]"},
		{shownNumeric(pgsid.ParseBox("1,2,3,4")), "ok (3,4),(1,2)"},
		{shownNumeric(pgsid.ParsePath("(0,0),(1,1)")), "ok ((0,0),(1,1))"},
		{shownNumeric(pgsid.ParsePolygon("(0,0),(1,1)")), "ok ((0,0),(1,1))"},
		{shownNumeric(pgsid.ParseCircle("1,2,3")), "ok <(1,2),3>"},
	} {
		if item.got != item.want {
			t.Errorf("%s, not %s", item.got, item.want)
		}
	}
	if !pgsid.MustParsePath("(0,0),(1,1)").Closed() {
		t.Error("a path without brackets is open")
	}
	for _, text := range []string{"(0x1p3,0)", "(0,+nan)", "(0,nan(1))"} {
		mustBeUnanswered(t, "point", func() { _, _ = pgsid.ParsePoint(text) })
	}
	mustPanic(t, func() { pgsid.MustParseCircle("<(0,0),-1>") })
}

func TestGeometryIdentityIsThatOfTheBits(t *testing.T) {
	zero, negative := pgsid.NewPoint(0, 0), pgsid.NewPoint(math.Copysign(0, -1), 0)
	nan, other := pgsid.NewPoint(math.NaN(), 0), pgsid.NewPoint(math.Copysign(math.NaN(), -1), 0)
	open := pgsid.MustNewPath([]pgsid.Point{zero, nan}, false)
	for index, item := range []struct{ got, want bool }{
		{zero.IsIdentical(zero), true},
		{zero.IsIdentical(negative), false},
		{nan.IsIdentical(nan), true},
		{nan.IsIdentical(other), false},
		{pgsid.NewPoint(1, 1).IsIdentical(pgsid.NewPoint(1, 1.0000001)), false},
		{open.IsIdentical(pgsid.MustNewPath([]pgsid.Point{zero, nan}, false)), true},
		{open.IsIdentical(pgsid.MustNewPath([]pgsid.Point{zero, nan}, true)), false},
		{open.IsIdentical(pgsid.MustNewPath([]pgsid.Point{zero}, false)), false},
		{pgsid.NewLseg(zero, nan).IsIdentical(pgsid.NewLseg(nan, zero)), false},
		{pgsid.MustNewLine(1, 2, 3).IsIdentical(pgsid.MustNewLine(2, 4, 6)), false},
		{pgsid.MustNewCircle(zero, 1).IsIdentical(pgsid.MustNewCircle(zero, 1)), true},
		{pgsid.NewBox(zero, pgsid.NewPoint(1, 1)).IsIdentical(pgsid.NewBox(pgsid.NewPoint(1, 1), zero)), true},
	} {
		if item.got != item.want {
			t.Errorf("identity %d is %t", index, item.got)
		}
	}
}

func TestGeometryPointsAreCopied(t *testing.T) {
	points := []pgsid.Point{pgsid.NewPoint(1, 2)}
	polygon := pgsid.MustNewPolygon(points)
	points[0] = pgsid.NewPoint(3, 4)
	polygon.Points()[0] = pgsid.NewPoint(5, 6)
	if polygon.String() != "((1,2))" {
		t.Errorf("the polygon became %s", polygon)
	}
}

// The server's functions make a circle of a negative radius, which its input refuses. A zero value
// of a type that has none is refused as the server refuses it.
func TestGeometryTheServerRefuses(t *testing.T) {
	var circle pgsid.Circle
	if err := circle.ScanCircle(pgtype.Circle{R: -1, Valid: true}); err != nil {
		t.Fatal(err)
	}
	if circle.Radius() != -1 || circle.String() != "<(0,0),-1>" {
		t.Errorf("the circle is read as %s", circle)
	}
	if sent, err := circle.CircleValue(); err != nil || sent.R != -1 {
		t.Errorf("the circle is sent as %v, %v", sent, err)
	}
	for _, item := range []struct{ got, want string }{
		{pgsid.ReceiveCircle(circle).Error.Message, `invalid radius in external "circle" value`},
		{pgsid.ReceiveLine(pgsid.Line{}).Error.Message, "invalid line specification: A and B cannot both be zero"},
		{pgsid.ReceivePath(pgsid.Path{}).Error.Message, `invalid number of points in external "path" value`},
		{pgsid.ReceivePolygon(pgsid.Polygon{}).Error.Message, `invalid number of points in external "polygon" value`},
		{pgsid.Path{}.String(), "[]"},
		{pgsid.Polygon{}.String(), "()"},
	} {
		if item.got != item.want {
			t.Errorf("%s, not %s", item.got, item.want)
		}
	}
	if err := circle.ScanCircle(pgtype.Circle{}); err == nil {
		t.Error("NULL is read as a circle")
	}
}

func TestGeometryCodecs(t *testing.T) {
	codecs := pgtype.NewMap()
	odd := pgsid.NewPoint(math.Float64frombits(0xfff8000000000001), 0.30000000000000004)
	path := pgsid.MustNewPath([]pgsid.Point{odd, pgsid.NewPoint(math.Copysign(0, -1), 1e-320)}, false)
	for _, format := range []int16{pgtype.BinaryFormatCode, pgtype.TextFormatCode} {
		raw, err := codecs.Encode(pgtype.PathOID, format, path, nil)
		if err != nil {
			t.Fatal(err)
		}
		var read pgsid.Path
		if err := codecs.Scan(pgtype.PathOID, format, raw, &read); err != nil {
			t.Fatal(err)
		}
		// The text of a NaN has none of its bits.
		if read.String() != path.String() || format == pgtype.BinaryFormatCode && !read.IsIdentical(path) {
			t.Errorf("format %d reads %s as %s", format, path, read)
		}
	}
	document, err := json.Marshal(path)
	if err != nil || string(document) != `"[(NaN,0.30000000000000004),(-0,1e-320)]"` {
		t.Errorf("the path is %s, %v", document, err)
	}
	var read pgsid.Path
	if err := json.Unmarshal(document, &read); err != nil || read.String() != path.String() {
		t.Errorf("%s reads as %s, %v", document, read, err)
	}
	if err := json.Unmarshal([]byte(`"[]"`), &read); err == nil {
		t.Error("a path without points is read")
	}
}

func TestBoxArraysAreTheServersText(t *testing.T) {
	m := pgtype.NewMap()
	pgsid.RegisterCodecs(m)
	pgsid.RegisterCodecs(m)
	wide, unit := pgsid.MustParseBox("(3,4),(1,2)"), pgsid.MustParseBox("(1,1),(0,0)")
	sent, err := m.Encode(pgtype.BoxArrayOID, pgtype.TextFormatCode, []*pgsid.Box{&wide, nil, &unit}, nil)
	if err != nil || string(sent) != `{"(3,4),(1,2)";NULL;"(1,1),(0,0)"}` {
		t.Errorf("sent as %s, %v", sent, err)
	}
	for _, text := range []string{"{(3,4),(1,2);NULL;(1,1),(0,0)}", "[0:2]={(3,4),(1,2);NULL;(1,1),(0,0)}"} {
		var back []*pgsid.Box
		if err := m.Scan(pgtype.BoxArrayOID, pgtype.TextFormatCode, []byte(text), &back); err != nil || len(back) != 3 || !back[0].IsIdentical(wide) || back[1] != nil || !back[2].IsIdentical(unit) {
			t.Errorf("%s read as %v, %v", text, back, err)
		}
	}
	var nested [][]pgsid.Box
	if err := m.Scan(pgtype.BoxArrayOID, pgtype.TextFormatCode, []byte("{{(3,4),(1,2)};{(1,1),(0,0)}}"), &nested); err != nil || len(nested) != 2 || !nested[1][0].IsIdentical(unit) {
		t.Errorf("read as %v, %v", nested, err)
	}
	var none []pgsid.Box
	if err := m.Scan(pgtype.BoxArrayOID, pgtype.TextFormatCode, []byte("{}"), &none); err != nil || len(none) != 0 {
		t.Errorf("read as %v, %v", none, err)
	}
}

func TestGeometryHasNoEquality(t *testing.T) {
	for _, value := range []any{pgsid.Point{}, pgsid.Line{}, pgsid.Lseg{}, pgsid.Box{}, pgsid.Path{}, pgsid.Polygon{}, pgsid.Circle{}} {
		if reflect.TypeOf(value).Comparable() {
			t.Errorf("== compiles on %T", value)
		}
	}
}
