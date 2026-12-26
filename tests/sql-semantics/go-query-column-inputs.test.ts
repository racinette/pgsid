import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../support/declared-settings.js'
import { servePglite } from '../support/pglite-server.js'
import { writeGoModule } from '../support/go-module.js'
import { goSentRanges } from '../support/go-ranges.js'
import { goArrays } from '../support/go-arrays.js'

// A Go query writing a column of a type whose CHECK input reads the value pgx sends as the server
// reads it checks the row before sending: date, time, timetz, timestamp, timestamptz, point, line,
// lseg, box, path, polygon, circle, json, jsonb, range, multirange and array, each also under a
// type modifier or a domain. Each value goes through the generated query and through pgx alone;
// the generated query gives the server's answer, sending the statement only where the server stores
// the row.
const schema = `CREATE DOMAIN spot AS point CONSTRAINT spot_not_left CHECK (point_send(VALUE) <> '\\xbff00000000000000000000000000000');
CREATE DOMAIN pos AS int4 CONSTRAINT pos_check CHECK (VALUE > 0);
CREATE TABLE shapes (
  tm time CONSTRAINT tm_late CHECK (tm > '01:00'),
  tr time(0) CONSTRAINT tr_late CHECK (tr >= '01:00'),
  tz timetz CONSTRAINT tz_late CHECK (tz > '01:00+00'),
  d date CONSTRAINT d_recent CHECK (d > '2024-01-01'),
  ts timestamp CONSTRAINT ts_recent CHECK (ts > '2024-01-01 00:00:00'),
  ts0 timestamp(0) CONSTRAINT ts0_recent CHECK (ts0 >= '2024-01-01 00:00:01'),
  tstz timestamptz CONSTRAINT tstz_recent CHECK (tstz > '2024-01-01 00:00:00+00'),
  p point CONSTRAINT p_not_left CHECK (point_send(p) <> '\\xbff00000000000000000000000000000'),
  ln line CONSTRAINT ln_not_this CHECK (line_send(ln) <> '\\x3ff000000000000000000000000000000000000000000000'),
  ls lseg CONSTRAINT ls_not_this CHECK (lseg_send(ls) <> '\\xbff0000000000000000000000000000040000000000000004000000000000000'),
  b box CONSTRAINT b_not_this CHECK (box_send(b) <> '\\x40000000000000004000000000000000bff0000000000000bff0000000000000'),
  pa path CONSTRAINT pa_closed CHECK (isclosed(pa)),
  po polygon CONSTRAINT po_small CHECK (npoints(po) >= 3),
  c circle CONSTRAINT c_big CHECK (radius(c) >= 2),
  j json CONSTRAINT j_text CHECK (j::text COLLATE "C" = '  { "a" : "<>&" }  '),
  jb jsonb CONSTRAINT jb_ok CHECK (jb->>'k' COLLATE "C" = 'ok'),
  ir int4range CONSTRAINT ir_pos CHECK (lower(ir) > 0),
  dr daterange CONSTRAINT dr_recent CHECK (lower(dr) >= '2024-01-01'),
  trr tstzrange CONSTRAINT trr_recent CHECK (lower(trr) >= '2024-01-01 00:00:00+00'),
  imr int4multirange CONSTRAINT imr_nonempty CHECK (NOT isempty(imr)),
  ia int4[] CONSTRAINT ia_first CHECK (ia[1] > 0),
  da date[] CONSTRAINT da_first CHECK (da[1] > '2024-01-01'),
  ja json[] CONSTRAINT ja_first CHECK (ja[1]::text COLLATE "C" = '  { "a" : "<>&" }  '),
  pa_dom pos[] CONSTRAINT pa_dom_len CHECK (array_length(pa_dom, 1) >= 1),
  sp spot
);
`
const queries = `-- name: InsertTm :exec
INSERT INTO shapes (tm) VALUES (@tm);

-- name: InsertTr :exec
INSERT INTO shapes (tr) VALUES (@tr);

-- name: InsertTz :exec
INSERT INTO shapes (tz) VALUES (@tz);

-- name: InsertD :exec
INSERT INTO shapes (d) VALUES (@d);

-- name: InsertTs :exec
INSERT INTO shapes (ts) VALUES (@ts);

-- name: InsertTs0 :exec
INSERT INTO shapes (ts0) VALUES (@ts0);

-- name: InsertTstz :exec
INSERT INTO shapes (tstz) VALUES (@tstz);

-- name: InsertP :exec
INSERT INTO shapes (p) VALUES (@p);

-- name: InsertLn :exec
INSERT INTO shapes (ln) VALUES (@ln);

-- name: InsertLs :exec
INSERT INTO shapes (ls) VALUES (@ls);

-- name: InsertB :exec
INSERT INTO shapes (b) VALUES (@b);

-- name: InsertPa :exec
INSERT INTO shapes (pa) VALUES (@pa);

-- name: InsertPo :exec
INSERT INTO shapes (po) VALUES (@po);

-- name: InsertC :exec
INSERT INTO shapes (c) VALUES (@c);

-- name: InsertJ :exec
INSERT INTO shapes (j) VALUES (@j);

-- name: InsertJb :exec
INSERT INTO shapes (jb) VALUES (@jb);

-- name: InsertIr :exec
INSERT INTO shapes (ir) VALUES (@ir);

-- name: InsertDr :exec
INSERT INTO shapes (dr) VALUES (@dr);

-- name: InsertTrr :exec
INSERT INTO shapes (trr) VALUES (@trr);

-- name: InsertImr :exec
INSERT INTO shapes (imr) VALUES (@imr);

-- name: InsertIa :exec
INSERT INTO shapes (ia) VALUES (@ia);

-- name: InsertDa :exec
INSERT INTO shapes (da) VALUES (@da);

-- name: InsertJa :exec
INSERT INTO shapes (ja) VALUES (@ja);

-- name: InsertPaDom :exec
INSERT INTO shapes (pa_dom) VALUES (@pa_dom);

-- name: InsertSp :exec
INSERT INTO shapes (sp) VALUES (@sp);
`

const goTest = `package shapes

import (
	"context"
	"encoding/binary"
	"errors"
	"math"
	"os"
	"testing"
	"time"

	"example.com/pgsidtest"
	pgsid "github.com/racinette/pgsid/go"
	pgsidpgx "example.com/pgsid-query-column-inputs/generated/go/queries/pgsid/pgx"
	schema "example.com/pgsid-query-column-inputs/generated/go/schema/public"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
)

func given[T any](value T) *T { return &value }

${goArrays}
type counting struct {
	pgsidpgx.DBTX
	sent int
}

func (c *counting) Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error) {
	c.sent++
	return c.DBTX.Exec(ctx, sql, args...)
}

func describe(err error) string {
	var server *pgconn.PgError
	var evaluation *pgsid.CheckEvaluationFailure
	var violation *pgsid.CheckViolation
	var refused *pgsid.SQLError
	switch {
	case err == nil:
		return "stored"
	case errors.As(err, &server):
		return server.Code + " " + server.Message + " [" + server.ConstraintName + "]"
	case errors.As(err, &evaluation):
		return evaluation.SQLState() + " " + evaluation.Error() + " [" + evaluation.Constraint() + "]"
	case errors.As(err, &violation):
		return violation.SQLState() + " " + violation.Error() + " [" + violation.Constraint() + "]"
	case errors.As(err, &refused):
		return refused.SQLState() + " " + refused.Message() + " [" + pgsidtest.Violated(refused) + "]"
	}
	return "unsent " + err.Error()
}

func clock(microseconds int64) *pgsid.Time {
	value, err := pgsid.TimeFromMicroseconds(microseconds)
	if err != nil {
		panic(err)
	}
	return &value
}

func zoned(microseconds int64, offset int32) *pgsid.Timetz {
	value, err := pgsid.TimetzOf(*clock(microseconds), offset)
	if err != nil {
		panic(err)
	}
	return &value
}

func jsonText(text string) *pgsid.JSON[any] {
	value := pgsid.MustParseJSON[any](pgsid.Settings{ServerEncoding: pgsid.Null[pgsid.ServerEncoding]{V: pgsid.ServerEncodingUTF8, Valid: true}}, text)
	return &value
}

func jsonbText(text string) *pgsid.JSONB[any] {
	value := pgsid.MustParseJSONB[any](pgsid.Settings{ServerEncoding: pgsid.Null[pgsid.ServerEncoding]{V: pgsid.ServerEncodingUTF8, Valid: true}}, text)
	return &value
}

func datePtr(value pgsid.Date) *pgsid.Date             { return &value }
func tsPtr(value pgsid.Timestamp) *pgsid.Timestamp     { return &value }
func tstzPtr(value pgsid.Timestamptz) *pgsid.Timestamptz { return &value }

// A date before the first that date_recv takes, as a cast of a timestamp in a zone west of UTC gives.
func heldDate() pgsid.Date {
	var held pgsid.Date
	if err := held.ScanDate(pgtype.Date{Time: time.Date(-4713, 11, 17, 0, 0, 0, 0, time.UTC), Valid: true}); err != nil {
		panic(err)
	}
	return held
}

// A timestamp and an instant at the end of the range, which the server holds and refuses to read.
func heldTimestamps() (pgsid.Timestamp, pgsid.Timestamptz) {
	var local pgsid.Timestamp
	var instant pgsid.Timestamptz
	end := time.Date(294277, 1, 1, 0, 0, 0, 0, time.UTC)
	if err := local.ScanTimestamp(pgtype.Timestamp{Time: end, Valid: true}); err != nil {
		panic(err)
	}
	if err := instant.ScanTimestamptz(pgtype.Timestamptz{Time: end, Valid: true}); err != nil {
		panic(err)
	}
	return local, instant
}

// Times whose microseconds wrap round an int64 into an infinity or a recent year are refused.
func TestTimesBeyondTimestamps(t *testing.T) {
	for _, beyond := range []time.Time{
		time.Unix(946684800+math.MaxInt64/1000000, (math.MaxInt64%1000000)*1000).UTC(),
		time.Unix(946684800+18446744073709+800000000, 551616000).UTC(),
		time.Date(300000, 1, 1, 0, 0, 0, 0, time.UTC),
	} {
		_, local := pgsid.TimestampFromTime(beyond)
		_, instant := pgsid.TimestamptzFromTime(beyond)
		for _, err := range []error{local, instant} {
			if said := describe(err); said != "22008 timestamp out of range []" {
				t.Errorf("%v: %s", beyond, said)
			}
		}
	}
}

${goSentRanges}
func TestColumnInputs(t *testing.T) {
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, os.Getenv("PGSID_GO_TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close(ctx) })
	if err := pgsidpgx.RegisterTypes(ctx, conn); err != nil {
		t.Fatal(err)
	}
	const hour = int64(3600000000)
	point := pgsid.NewPoint
	dateOk := datePtr(pgsid.MustNewDate(2024, 6, 15))
	dateEarly := datePtr(pgsid.MustNewDate(2020, 1, 1))
	dateInf := datePtr(pgsid.DateInfinity)
	dateNegInf := datePtr(pgsid.DateNegInfinity)
	dateOutOfRange := datePtr(heldDate())

	tsOk := tsPtr(pgsid.MustTimestampFromTime(time.Date(2024, 6, 15, 12, 0, 0, 0, time.UTC)))
	tsEarly := tsPtr(pgsid.MustTimestampFromTime(time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)))
	tsZoned := tsPtr(pgsid.MustTimestampFromTime(time.Date(2024, 1, 1, 0, 0, 1, 0, time.FixedZone("PLUS", 5*3600))))
	tsRoundUp := tsPtr(pgsid.MustTimestampFromTime(time.Date(2024, 1, 1, 0, 0, 0, 600000000, time.UTC)))
	tsRoundDown := tsPtr(pgsid.MustTimestampFromTime(time.Date(2024, 1, 1, 0, 0, 0, 400000000, time.UTC)))
	endOfRange, endInstant := heldTimestamps()
	tsOutOfRange := tsPtr(endOfRange)

	tstzOk := tstzPtr(pgsid.MustTimestamptzFromTime(time.Date(2024, 6, 15, 12, 0, 0, 0, time.UTC)))
	tstzEarly := tstzPtr(pgsid.MustTimestamptzFromTime(time.Date(2024, 1, 1, 2, 0, 0, 0, time.FixedZone("PLUS", 5*3600))))
	tstzOutOfRange := tstzPtr(endInstant)

	lineBad := &pgsid.Line{}
	lineRefused := given(pgsid.MustNewLine(1, 0, 0))
	lineOk := given(pgsid.MustNewLine(1, 1, 0))

	circleNeg := &pgsid.Circle{}
	// The server sends such a circle, and its input refuses it.
	if err := circleNeg.ScanCircle(pgtype.Circle{R: -1, Valid: true}); err != nil {
		t.Fatal(err)
	}
	circleSmall := given(pgsid.MustNewCircle(point(0, 0), 1))
	circleOk := given(pgsid.MustNewCircle(point(0, 0), 3))

	pathEmpty := &pgsid.Path{}
	pathOpen := given(pgsid.MustNewPath([]pgsid.Point{point(0, 0), point(1, 1)}, false))
	pathClosed := given(pgsid.MustNewPath([]pgsid.Point{point(0, 0), point(1, 1)}, true))

	polyEmpty := &pgsid.Polygon{}
	polySmall := given(pgsid.MustNewPolygon([]pgsid.Point{point(0, 0), point(1, 1)}))
	polyOk := given(pgsid.MustNewPolygon([]pgsid.Point{point(0, 0), point(1, 0), point(0, 1)}))

	jsonOk := jsonText(${JSON.stringify('  { "a" : "<>&" }  ')})
	jsonBad := jsonText(${JSON.stringify('{"a":"other"}')})
	jsonbOk := jsonbText(${JSON.stringify('{"k":"ok"}')})
	jsonbWrong := jsonbText(${JSON.stringify('{"k":"no"}')})
	// A document the server refuses makes no value.
	var nul *pgsid.SQLError
	if _, err := pgsid.ParseJSONB[any](pgsid.Settings{ServerEncoding: pgsid.Null[pgsid.ServerEncoding]{V: pgsid.ServerEncodingUTF8, Valid: true}}, ${JSON.stringify('{"k":"\\u0000"}')}); !errors.As(err, &nul) || nul.SQLState() != "22P05" {
		t.Errorf("a jsonb of a zero character gave %v", err)
	}

	irOk := pgsid.MustParseInt4Range("[1,5)")
	irBad := pgsid.MustParseInt4Range("[0,5)")
	irRev := sentRange[pgsid.Int4Range](pgtype.Int4rangeOID, lowerIncluded|upperIncluded, boundBytes(pgtype.Int4OID, int32(5)), boundBytes(pgtype.Int4OID, int32(1)))
	irEmpty := pgsid.Int4Range{}

	drOk := pgsid.MustNewDateRange(pgsid.Inclusive(*dateOk), pgsid.Unbounded[pgsid.Date]())
	drEarly := pgsid.MustNewDateRange(pgsid.Inclusive(*dateEarly), pgsid.Unbounded[pgsid.Date]())
	drOutOfRange := pgsid.MustNewDateRange(pgsid.Inclusive(*dateOutOfRange), pgsid.Unbounded[pgsid.Date]())

	trrOk := pgsid.MustNewTstzRange(pgsid.Inclusive(*tstzOk), pgsid.Unbounded[pgsid.Timestamptz]())
	trrOutOfRange := pgsid.MustNewTstzRange(pgsid.Inclusive(*tstzOutOfRange), pgsid.Unbounded[pgsid.Timestamptz]())

	imrOk := pgsid.NewInt4Multirange([]pgsid.Int4Range{irOk})
	imrNil := pgsid.Int4Multirange{}
	imrRev := sentRanges[pgsid.Int4Multirange](pgtype.Int4multirangeOID, rangeBytes(lowerIncluded|upperIncluded, boundBytes(pgtype.Int4OID, int32(5)), boundBytes(pgtype.Int4OID, int32(1))))

	iaOk := []int32{1, 2}
	iaBad := []int32{-1, 2}
	daOk := []pgsid.Date{*dateOk}
	daOutOfRange := []pgsid.Date{*dateOutOfRange}
	jaOk := []pgsid.JSON[any]{*jsonOk}
	jaBad := []pgsid.JSON[any]{*jsonBad}
	paDomOk := []schema.Pos{schema.MustNewPos(1), schema.MustNewPos(2)}

	for _, c := range []struct {
		name      string
		sql       string
		arg       any
		generated func(q *Queries) error
	}{
		{"an early time", "INSERT INTO shapes (tm) VALUES ($1)", clock(hour / 2),
			func(q *Queries) error { return q.InsertTm(ctx, InsertTmParams{Tm: pgsid.NullFromPtr(clock(hour / 2))}) }},
		{"a late time", "INSERT INTO shapes (tm) VALUES ($1)", clock(2 * hour),
			func(q *Queries) error { return q.InsertTm(ctx, InsertTmParams{Tm: pgsid.NullFromPtr(clock(2 * hour))}) }},
		{"a time its modifier rounds up", "INSERT INTO shapes (tr) VALUES ($1)", clock(hour - 400000),
			func(q *Queries) error { return q.InsertTr(ctx, InsertTrParams{Tr: pgsid.NullFromPtr(clock(hour - 400000))}) }},
		{"a time its modifier rounds down", "INSERT INTO shapes (tr) VALUES ($1)", clock(hour - 600000),
			func(q *Queries) error { return q.InsertTr(ctx, InsertTrParams{Tr: pgsid.NullFromPtr(clock(hour - 600000))}) }},
		{"an early zoned time", "INSERT INTO shapes (tz) VALUES ($1)", zoned(3*hour, 3*3600),
			func(q *Queries) error { return q.InsertTz(ctx, InsertTzParams{Tz: pgsid.NullFromPtr(zoned(3*hour, 3*3600))}) }},
		{"a late zoned time", "INSERT INTO shapes (tz) VALUES ($1)", zoned(3*hour, -3600),
			func(q *Queries) error { return q.InsertTz(ctx, InsertTzParams{Tz: pgsid.NullFromPtr(zoned(3*hour, -3600))}) }},
		{"a recent date", "INSERT INTO shapes (d) VALUES ($1)", dateOk,
			func(q *Queries) error { return q.InsertD(ctx, InsertDParams{D: pgsid.NullFromPtr(dateOk)}) }},
		{"an early date", "INSERT INTO shapes (d) VALUES ($1)", dateEarly,
			func(q *Queries) error { return q.InsertD(ctx, InsertDParams{D: pgsid.NullFromPtr(dateEarly)}) }},
		{"date infinity", "INSERT INTO shapes (d) VALUES ($1)", dateInf,
			func(q *Queries) error { return q.InsertD(ctx, InsertDParams{D: pgsid.NullFromPtr(dateInf)}) }},
		{"date negative infinity", "INSERT INTO shapes (d) VALUES ($1)", dateNegInf,
			func(q *Queries) error { return q.InsertD(ctx, InsertDParams{D: pgsid.NullFromPtr(dateNegInf)}) }},
		{"date out of range", "INSERT INTO shapes (d) VALUES ($1)", dateOutOfRange,
			func(q *Queries) error { return q.InsertD(ctx, InsertDParams{D: pgsid.NullFromPtr(dateOutOfRange)}) }},
		{"a recent timestamp", "INSERT INTO shapes (ts) VALUES ($1)", tsOk,
			func(q *Queries) error { return q.InsertTs(ctx, InsertTsParams{Ts: pgsid.NullFromPtr(tsOk)}) }},
		{"an early timestamp", "INSERT INTO shapes (ts) VALUES ($1)", tsEarly,
			func(q *Queries) error { return q.InsertTs(ctx, InsertTsParams{Ts: pgsid.NullFromPtr(tsEarly)}) }},
		{"timestamp discards zone", "INSERT INTO shapes (ts) VALUES ($1)", tsZoned,
			func(q *Queries) error { return q.InsertTs(ctx, InsertTsParams{Ts: pgsid.NullFromPtr(tsZoned)}) }},
		{"timestamp(0) rounds up", "INSERT INTO shapes (ts0) VALUES ($1)", tsRoundUp,
			func(q *Queries) error { return q.InsertTs0(ctx, InsertTs0Params{Ts0: pgsid.NullFromPtr(tsRoundUp)}) }},
		{"timestamp(0) rounds down", "INSERT INTO shapes (ts0) VALUES ($1)", tsRoundDown,
			func(q *Queries) error { return q.InsertTs0(ctx, InsertTs0Params{Ts0: pgsid.NullFromPtr(tsRoundDown)}) }},
		{"timestamp out of range", "INSERT INTO shapes (ts) VALUES ($1)", tsOutOfRange,
			func(q *Queries) error { return q.InsertTs(ctx, InsertTsParams{Ts: pgsid.NullFromPtr(tsOutOfRange)}) }},
		{"a recent timestamptz", "INSERT INTO shapes (tstz) VALUES ($1)", tstzOk,
			func(q *Queries) error { return q.InsertTstz(ctx, InsertTstzParams{Tstz: pgsid.NullFromPtr(tstzOk)}) }},
		{"an early timestamptz with zone", "INSERT INTO shapes (tstz) VALUES ($1)", tstzEarly,
			func(q *Queries) error { return q.InsertTstz(ctx, InsertTstzParams{Tstz: pgsid.NullFromPtr(tstzEarly)}) }},
		{"timestamptz out of range", "INSERT INTO shapes (tstz) VALUES ($1)", tstzOutOfRange,
			func(q *Queries) error { return q.InsertTstz(ctx, InsertTstzParams{Tstz: pgsid.NullFromPtr(tstzOutOfRange)}) }},
		{"a point left", "INSERT INTO shapes (p) VALUES ($1)", given(point(-1, 0)),
			func(q *Queries) error { return q.InsertP(ctx, InsertPParams{P: pgsid.NullFromPtr(given(point(-1, 0)))}) }},
		{"a point right", "INSERT INTO shapes (p) VALUES ($1)", given(point(1, 0)),
			func(q *Queries) error { return q.InsertP(ctx, InsertPParams{P: pgsid.NullFromPtr(given(point(1, 0)))}) }},
		{"an invalid line", "INSERT INTO shapes (ln) VALUES ($1)", lineBad,
			func(q *Queries) error { return q.InsertLn(ctx, InsertLnParams{Ln: pgsid.NullFromPtr(lineBad)}) }},
		{"a refused line", "INSERT INTO shapes (ln) VALUES ($1)", lineRefused,
			func(q *Queries) error { return q.InsertLn(ctx, InsertLnParams{Ln: pgsid.NullFromPtr(lineRefused)}) }},
		{"a valid line", "INSERT INTO shapes (ln) VALUES ($1)", lineOk,
			func(q *Queries) error { return q.InsertLn(ctx, InsertLnParams{Ln: pgsid.NullFromPtr(lineOk)}) }},
		{"the refused segment", "INSERT INTO shapes (ls) VALUES ($1)", pgsid.NewLseg(point(-1, 0), point(2, 2)),
			func(q *Queries) error { return q.InsertLs(ctx, InsertLsParams{Ls: pgsid.NullFromPtr(given(pgsid.NewLseg(point(-1, 0), point(2, 2))))}) }},
		{"its reverse", "INSERT INTO shapes (ls) VALUES ($1)", pgsid.NewLseg(point(2, 2), point(-1, 0)),
			func(q *Queries) error { return q.InsertLs(ctx, InsertLsParams{Ls: pgsid.NullFromPtr(given(pgsid.NewLseg(point(2, 2), point(-1, 0))))}) }},
		{"the refused box", "INSERT INTO shapes (b) VALUES ($1)", pgsid.NewBox(point(2, 2), point(-1, -1)),
			func(q *Queries) error { return q.InsertB(ctx, InsertBParams{B: pgsid.NullFromPtr(given(pgsid.NewBox(point(2, 2), point(-1, -1))))}) }},
		{"the refused box given its corners swapped", "INSERT INTO shapes (b) VALUES ($1)", pgsid.NewBox(point(-1, -1), point(2, 2)),
			func(q *Queries) error { return q.InsertB(ctx, InsertBParams{B: pgsid.NullFromPtr(given(pgsid.NewBox(point(-1, -1), point(2, 2))))}) }},
		{"the refused box given other corners", "INSERT INTO shapes (b) VALUES ($1)", pgsid.NewBox(point(-1, 2), point(2, -1)),
			func(q *Queries) error { return q.InsertB(ctx, InsertBParams{B: pgsid.NullFromPtr(given(pgsid.NewBox(point(-1, 2), point(2, -1))))}) }},
		{"another box", "INSERT INTO shapes (b) VALUES ($1)", pgsid.NewBox(point(3, 2), point(-1, -1)),
			func(q *Queries) error { return q.InsertB(ctx, InsertBParams{B: pgsid.NullFromPtr(given(pgsid.NewBox(point(3, 2), point(-1, -1))))}) }},
		{"an empty path", "INSERT INTO shapes (pa) VALUES ($1)", pathEmpty,
			func(q *Queries) error { return q.InsertPa(ctx, InsertPaParams{Pa: pgsid.NullFromPtr(pathEmpty)}) }},
		{"an open path", "INSERT INTO shapes (pa) VALUES ($1)", pathOpen,
			func(q *Queries) error { return q.InsertPa(ctx, InsertPaParams{Pa: pgsid.NullFromPtr(pathOpen)}) }},
		{"a closed path", "INSERT INTO shapes (pa) VALUES ($1)", pathClosed,
			func(q *Queries) error { return q.InsertPa(ctx, InsertPaParams{Pa: pgsid.NullFromPtr(pathClosed)}) }},
		{"an empty polygon", "INSERT INTO shapes (po) VALUES ($1)", polyEmpty,
			func(q *Queries) error { return q.InsertPo(ctx, InsertPoParams{Po: pgsid.NullFromPtr(polyEmpty)}) }},
		{"a small polygon", "INSERT INTO shapes (po) VALUES ($1)", polySmall,
			func(q *Queries) error { return q.InsertPo(ctx, InsertPoParams{Po: pgsid.NullFromPtr(polySmall)}) }},
		{"a triangle polygon", "INSERT INTO shapes (po) VALUES ($1)", polyOk,
			func(q *Queries) error { return q.InsertPo(ctx, InsertPoParams{Po: pgsid.NullFromPtr(polyOk)}) }},
		{"a negative circle", "INSERT INTO shapes (c) VALUES ($1)", circleNeg,
			func(q *Queries) error { return q.InsertC(ctx, InsertCParams{C: pgsid.NullFromPtr(circleNeg)}) }},
		{"a small circle", "INSERT INTO shapes (c) VALUES ($1)", circleSmall,
			func(q *Queries) error { return q.InsertC(ctx, InsertCParams{C: pgsid.NullFromPtr(circleSmall)}) }},
		{"a big circle", "INSERT INTO shapes (c) VALUES ($1)", circleOk,
			func(q *Queries) error { return q.InsertC(ctx, InsertCParams{C: pgsid.NullFromPtr(circleOk)}) }},
		{"json top-level verbatim", "INSERT INTO shapes (j) VALUES ($1)", jsonOk,
			func(q *Queries) error { return q.InsertJ(ctx, InsertJParams{J: pgsid.NullFromPtr(jsonOk)}) }},
		{"json violating", "INSERT INTO shapes (j) VALUES ($1)", jsonBad,
			func(q *Queries) error { return q.InsertJ(ctx, InsertJParams{J: pgsid.NullFromPtr(jsonBad)}) }},
		{"jsonb valid", "INSERT INTO shapes (jb) VALUES ($1)", jsonbOk,
			func(q *Queries) error { return q.InsertJb(ctx, InsertJbParams{Jb: pgsid.NullFromPtr(jsonbOk)}) }},
		{"jsonb violating", "INSERT INTO shapes (jb) VALUES ($1)", jsonbWrong,
			func(q *Queries) error { return q.InsertJb(ctx, InsertJbParams{Jb: pgsid.NullFromPtr(jsonbWrong)}) }},
		{"int4range valid", "INSERT INTO shapes (ir) VALUES ($1)", &irOk,
			func(q *Queries) error { return q.InsertIr(ctx, InsertIrParams{Ir: pgsid.NullFromPtr(&irOk)}) }},
		{"int4range violating", "INSERT INTO shapes (ir) VALUES ($1)", &irBad,
			func(q *Queries) error { return q.InsertIr(ctx, InsertIrParams{Ir: pgsid.NullFromPtr(&irBad)}) }},
		{"int4range reversed bounds", "INSERT INTO shapes (ir) VALUES ($1)", &irRev,
			func(q *Queries) error { return q.InsertIr(ctx, InsertIrParams{Ir: pgsid.NullFromPtr(&irRev)}) }},
		{"int4range empty", "INSERT INTO shapes (ir) VALUES ($1)", &irEmpty,
			func(q *Queries) error { return q.InsertIr(ctx, InsertIrParams{Ir: pgsid.NullFromPtr(&irEmpty)}) }},
		{"daterange valid", "INSERT INTO shapes (dr) VALUES ($1)", &drOk,
			func(q *Queries) error { return q.InsertDr(ctx, InsertDrParams{Dr: pgsid.NullFromPtr(&drOk)}) }},
		{"daterange violating", "INSERT INTO shapes (dr) VALUES ($1)", &drEarly,
			func(q *Queries) error { return q.InsertDr(ctx, InsertDrParams{Dr: pgsid.NullFromPtr(&drEarly)}) }},
		{"daterange out-of-range bound", "INSERT INTO shapes (dr) VALUES ($1)", &drOutOfRange,
			func(q *Queries) error { return q.InsertDr(ctx, InsertDrParams{Dr: pgsid.NullFromPtr(&drOutOfRange)}) }},
		{"tstzrange valid", "INSERT INTO shapes (trr) VALUES ($1)", &trrOk,
			func(q *Queries) error { return q.InsertTrr(ctx, InsertTrrParams{Trr: pgsid.NullFromPtr(&trrOk)}) }},
		{"tstzrange out-of-range bound", "INSERT INTO shapes (trr) VALUES ($1)", &trrOutOfRange,
			func(q *Queries) error { return q.InsertTrr(ctx, InsertTrrParams{Trr: pgsid.NullFromPtr(&trrOutOfRange)}) }},
		{"int4multirange valid", "INSERT INTO shapes (imr) VALUES ($1)", &imrOk,
			func(q *Queries) error { return q.InsertImr(ctx, InsertImrParams{Imr: pgsid.NullFromPtr(&imrOk)}) }},
		{"int4multirange nil is empty not null", "INSERT INTO shapes (imr) VALUES ($1)", &imrNil,
			func(q *Queries) error { return q.InsertImr(ctx, InsertImrParams{Imr: pgsid.NullFromPtr(&imrNil)}) }},
		{"int4multirange reversed element", "INSERT INTO shapes (imr) VALUES ($1)", &imrRev,
			func(q *Queries) error { return q.InsertImr(ctx, InsertImrParams{Imr: pgsid.NullFromPtr(&imrRev)}) }},
		{"int4 array valid", "INSERT INTO shapes (ia) VALUES ($1)", iaOk,
			func(q *Queries) error { return q.InsertIa(ctx, InsertIaParams{Ia: array(iaOk)}) }},
		{"int4 array violating", "INSERT INTO shapes (ia) VALUES ($1)", iaBad,
			func(q *Queries) error { return q.InsertIa(ctx, InsertIaParams{Ia: array(iaBad)}) }},
		{"date array valid", "INSERT INTO shapes (da) VALUES ($1)", daOk,
			func(q *Queries) error { return q.InsertDa(ctx, InsertDaParams{Da: array(daOk)}) }},
		{"date array out-of-range element", "INSERT INTO shapes (da) VALUES ($1)", daOutOfRange,
			func(q *Queries) error { return q.InsertDa(ctx, InsertDaParams{Da: array(daOutOfRange)}) }},
		{"json array element verbatim", "INSERT INTO shapes (ja) VALUES ($1)", array(jaOk),
			func(q *Queries) error { return q.InsertJa(ctx, InsertJaParams{Ja: array(jaOk)}) }},
		{"json array violating", "INSERT INTO shapes (ja) VALUES ($1)", array(jaBad),
			func(q *Queries) error { return q.InsertJa(ctx, InsertJaParams{Ja: array(jaBad)}) }},
		{"domain array valid", "INSERT INTO shapes (pa_dom) VALUES ($1)", paDomOk,
			func(q *Queries) error { return q.InsertPaDom(ctx, InsertPaDomParams{PaDom: array(paDomOk)}) }},
		{"domain array violating element", "INSERT INTO shapes (pa_dom) VALUES ($1)", []int32{1, -3},
			func(*Queries) error { _, err := schema.NewPos(-3); return err }},
		{"a domain point left", "INSERT INTO shapes (sp) VALUES ($1)", given(point(-1, 0)),
			func(q *Queries) error {
				spot, err := schema.NewSpot(point(-1, 0))
				if err != nil {
					return err
				}
				return q.InsertSp(ctx, InsertSpParams{Sp: pgsid.NullFromPtr(&spot)})
			}},
		{"a domain point right", "INSERT INTO shapes (sp) VALUES ($1)", given(point(1, 0)),
			func(q *Queries) error {
				spot, err := schema.NewSpot(point(1, 0))
				if err != nil {
					return err
				}
				return q.InsertSp(ctx, InsertSpParams{Sp: pgsid.NullFromPtr(&spot)})
			}},
	} {
		_, err := conn.Exec(ctx, c.sql, c.arg)
		server := describe(err)
		db := &counting{DBTX: conn}
		got := describe(c.generated(New(db)))
		if got != server {
			t.Errorf("%s: the generated query gives %q, the server %q", c.name, got, server)
		}
		if (got == "stored") != (db.sent == 1) || db.sent > 1 {
			t.Errorf("%s: sent %d", c.name, db.sent)
		}
		t.Logf("%s: %s", c.name, got)
	}
}
`

const goBinary = process.env['PGSID_GO_BINARY'] ?? 'go'

let root: string
let db: PGlite
let server: Awaited<ReturnType<typeof servePglite>>

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-query-column-inputs-'))
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/shapes.sql'), queries)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    go:
      schema: { outDir: generated/go/schema }
      queries:
        out:
          queries: generated/go/queries
`,
  )
  await writeGoModule(root, 'example.com/pgsid-query-column-inputs')
  db = await PGlite.create()
  await db.exec(schema)
  server = await servePglite(db)
}, 120_000)

afterAll(async () => {
  await server?.close()
  await db?.close()
  if (root) await rm(root, { recursive: true, force: true })
})

it('checks a Go query writing temporal, geometric, json, range, multirange and array columns before sending', async () => {
  const built = await buildProject({
    baseDirectory: root,
    settings: { defaultCollation: 'C', clientEncoding: 'UTF8', serverEncoding: 'UTF8' },
  })
  expect(built.state.diagnostics).toEqual([])
  await writeFile(join(root, 'generated/go/queries/shapes/column_inputs_test.go'), goTest)
  const result = await promisify(execFile)(
    goBinary,
    ['test', '-count=1', '-v', '-mod=readonly', './generated/go/queries/shapes/'],
    {
      cwd: root,
      env: {
        ...process.env,
        GOTOOLCHAIN: 'local',
        PGSID_GO_TEST_DATABASE_URL: `postgres://postgres@127.0.0.1:${server.port}/postgres?sslmode=disable`,
      },
      timeout: 240_000,
    },
  ).catch((error: { stdout?: string; stderr?: string }) => {
    throw new Error(`Go tests failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
  })
  expect(result.stdout).toContain('ok')
}, 300_000)
