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
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'
import { publicValueConstructors } from './public-value-constructors.js'

// Every parameter no check reads is still read by the server before any check runs. Valid unread
// parameters must not leave a later check undecided (the failing row is rejected unsent); invalid
// unread parameters must report the server's input error rather than the later check's violation.
const schema = `CREATE TYPE pair AS (d date, n int4);
CREATE TABLE items (
  num numeric,
  d date,
  ts timestamp,
  tstz timestamptz,
  tm time,
  tz timetz,
  iv interval,
  pt point,
  ls lseg,
  bx box,
  ln line,
  ci circle,
  pa path,
  po polygon,
  j json,
  jb jsonb,
  u uuid,
  ip inet,
  net cidr,
  mac macaddr,
  mac8 macaddr8,
  ia int4[],
  da date[],
  pr pair,
  ir int4range,
  dr daterange,
  nr numrange,
  trr tstzrange,
  imr int4multirange,
  x int4 CONSTRAINT x_pos CHECK (x > 0)
);
`

const queries = `-- name: InsertNum :exec
INSERT INTO items (num, x) VALUES (@num, @x);

-- name: InsertD :exec
INSERT INTO items (d, x) VALUES (@d, @x);

-- name: InsertTs :exec
INSERT INTO items (ts, x) VALUES (@ts, @x);

-- name: InsertTstz :exec
INSERT INTO items (tstz, x) VALUES (@tstz, @x);

-- name: InsertTm :exec
INSERT INTO items (tm, x) VALUES (@tm, @x);

-- name: InsertTz :exec
INSERT INTO items (tz, x) VALUES (@tz, @x);

-- name: InsertIv :exec
INSERT INTO items (iv, x) VALUES (@iv, @x);

-- name: InsertPt :exec
INSERT INTO items (pt, x) VALUES (@pt, @x);

-- name: InsertLs :exec
INSERT INTO items (ls, x) VALUES (@ls, @x);

-- name: InsertBx :exec
INSERT INTO items (bx, x) VALUES (@bx, @x);

-- name: InsertLn :exec
INSERT INTO items (ln, x) VALUES (@ln, @x);

-- name: InsertCi :exec
INSERT INTO items (ci, x) VALUES (@ci, @x);

-- name: InsertPa :exec
INSERT INTO items (pa, x) VALUES (@pa, @x);

-- name: InsertPo :exec
INSERT INTO items (po, x) VALUES (@po, @x);

-- name: InsertJ :exec
INSERT INTO items (j, x) VALUES (@j, @x);

-- name: InsertJb :exec
INSERT INTO items (jb, x) VALUES (@jb, @x);

-- name: InsertU :exec
INSERT INTO items (u, x) VALUES (@u, @x);

-- name: InsertIp :exec
INSERT INTO items (ip, x) VALUES (@ip, @x);

-- name: InsertNet :exec
INSERT INTO items (net, x) VALUES (@net, @x);

-- name: InsertMac :exec
INSERT INTO items (mac, x) VALUES (@mac, @x);

-- name: InsertMac8 :exec
INSERT INTO items (mac8, x) VALUES (@mac8, @x);

-- name: InsertIa :exec
INSERT INTO items (ia, x) VALUES (@ia, @x);

-- name: InsertDa :exec
INSERT INTO items (da, x) VALUES (@da, @x);

-- name: InsertPr :exec
INSERT INTO items (pr, x) VALUES (@pr, @x);

-- name: InsertIr :exec
INSERT INTO items (ir, x) VALUES (@ir, @x);

-- name: InsertDr :exec
INSERT INTO items (dr, x) VALUES (@dr, @x);

-- name: InsertNr :exec
INSERT INTO items (nr, x) VALUES (@nr, @x);

-- name: InsertTrr :exec
INSERT INTO items (trr, x) VALUES (@trr, @x);

-- name: InsertImr :exec
INSERT INTO items (imr, x) VALUES (@imr, @x);
`

const goTest = `package items

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"

	pgsid "github.com/racinette/pgsid/go"
	pgsidpgx "example.com/pgsid-unread-parameters/generated/go/queries/pgsid/pgx"
	schema "example.com/pgsid-unread-parameters/generated/go/schema/public"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
)

func elements[T any](values []T) []pgsid.Null[T] {
	out := make([]pgsid.Null[T], len(values))
	for index, value := range values {
		out[index] = pgsid.Null[T]{V: value, Valid: true}
	}
	return out
}

func array[T any](values []T) pgsid.Null[[]pgsid.Null[T]] {
	if values == nil {
		return pgsid.Null[[]pgsid.Null[T]]{}
	}
	return pgsid.Null[[]pgsid.Null[T]]{V: elements(values), Valid: true}
}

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
		return refused.SQLState() + " " + refused.Message() + " []"
	}
	return "unsent " + err.Error()
}

func mustNumeric(text string) *pgsid.Numeric {
	v, err := pgsid.ParseNumeric(text)
	if err != nil {
		panic(err)
	}
	return &v
}

func mustTime(us int64) *pgsid.Time {
	v, err := pgsid.TimeFromMicroseconds(us)
	if err != nil {
		panic(err)
	}
	return &v
}

func mustTimetz(us int64, offset int32) *pgsid.Timetz {
	v, err := pgsid.TimetzOf(*mustTime(us), offset)
	if err != nil {
		panic(err)
	}
	return &v
}

func mustJson(text string) *pgsid.JSON[any] {
	v, err := pgsid.JSONText[any](text)
	if err != nil {
		panic(err)
	}
	return &v
}

func strPtr(s string) *string { return &s }
func uuidPtr(text string) *pgsid.UUID { value := pgsid.MustParseUUID(text); return &value }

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

func TestUnreadParameters(t *testing.T) {
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, os.Getenv("PGSID_GO_TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close(ctx) })
	if err := pgsidpgx.RegisterTypes(ctx, conn); err != nil {
		t.Fatal(err)
	}
	badX := int32(-1)
	dOk := pgsid.MustNewDate(2024, 6, 15)
	dBad := heldDate()
	dInf := pgsid.DateInfinity
	tsBad, tstzBad := heldTimestamps()
	tsOk := pgsid.MustTimestampFromTime(time.Date(2024, 6, 15, 12, 0, 0, 0, time.UTC))
	tstzOk := pgsid.MustTimestamptzFromTime(time.Date(2024, 6, 15, 12, 0, 0, 0, time.UTC))
	ivOk := pgsid.IntervalOf(1, 2, 3000)
	pt := pgsid.Point{X: 1, Y: 2}
	ls := pgsid.Lseg{Start: pt, End: pgsid.Point{X: 3, Y: 4}}
	bx := pgsid.Box{High: pgsid.Point{X: 3, Y: 4}, Low: pt}
	lnOk := pgsid.Line{A: 1, B: 1, C: 0}
	lnBad := pgsid.Line{A: 0, B: 0, C: 1}
	ciOk := pgsid.Circle{Center: pt, Radius: 2}
	ciBad := pgsid.Circle{Center: pt, Radius: -1}
	paOk := pgsid.Path{Closed: true, Points: []pgsid.Point{pt}}
	paBad := pgsid.Path{Closed: true}
	poOk := pgsid.Polygon{Points: []pgsid.Point{pt, {X: 2, Y: 0}, {X: 0, Y: 2}}}
	poBad := pgsid.Polygon{}
	jOk := mustJson(${JSON.stringify('{"a":1}')})
	jbOk := mustJson(${JSON.stringify('{"a":1}')})
	jbNul := mustJson(${JSON.stringify('{"a":"\\u0000"}')})
	uOk := uuidPtr("550e8400-e29b-41d4-a716-446655440000")
	ipOk := strPtr("192.168.1.1/24")
	ipBad := strPtr("999.1.1.1")
	netOk := strPtr("192.168.1.0/24")
	netHostBits := strPtr("192.168.1.1/24")
	macOk := strPtr("08:00:2b:01:02:03")
	mac8Ok := strPtr("08:00:2b:01:02:03:04:05")
	prOk := schema.Pair{D: pgsid.NullFromPtr(&dOk), N: pgsid.NullFromPtr(&badX)}
	prBad := schema.Pair{D: pgsid.NullFromPtr(&dBad), N: pgsid.NullFromPtr(&badX)}
	irOk := pgsid.RangeOf(pgsid.Inclusive(int32(1)), pgsid.Exclusive(int32(5)))
	irRev := pgsid.RangeOf(pgsid.Inclusive(int32(5)), pgsid.Inclusive(int32(1)))
	drOk := pgsid.RangeOf(pgsid.Inclusive(dOk), pgsid.Unbounded[pgsid.Date]())
	drBad := pgsid.RangeOf(pgsid.Inclusive(dBad), pgsid.Unbounded[pgsid.Date]())
	nrOk := pgsid.RangeOf(pgsid.Inclusive(*mustNumeric("1.5")), pgsid.Inclusive(*mustNumeric("2.5")))
	nrRev := pgsid.RangeOf(pgsid.Inclusive(*mustNumeric("2.5")), pgsid.Inclusive(*mustNumeric("1.5")))
	trrOk := pgsid.RangeOf(pgsid.Inclusive(tstzOk), pgsid.Unbounded[pgsid.Timestamptz]())
	trrBad := pgsid.RangeOf(pgsid.Inclusive(tstzBad), pgsid.Unbounded[pgsid.Timestamptz]())
	imrOk := pgsid.Multirange[int32]{irOk}
	imrNil := pgsid.Multirange[int32](nil)
	imrRev := pgsid.Multirange[int32]{irRev}

	for _, c := range []struct {
		name      string
		sql       string
		arg       any
		generated func(q *Queries) error
	}{
		{"numeric valid", "INSERT INTO items (num, x) VALUES ($1, $2)", mustNumeric("123.45"),
			func(q *Queries) error { return q.InsertNum(ctx, InsertNumParams{Num: pgsid.NullFromPtr(mustNumeric("123.45")), X: pgsid.NullFromPtr(&badX)}) }},
		{"date valid", "INSERT INTO items (d, x) VALUES ($1, $2)", &dOk,
			func(q *Queries) error { return q.InsertD(ctx, InsertDParams{D: pgsid.NullFromPtr(&dOk), X: pgsid.NullFromPtr(&badX)}) }},
		{"date infinity", "INSERT INTO items (d, x) VALUES ($1, $2)", &dInf,
			func(q *Queries) error { return q.InsertD(ctx, InsertDParams{D: pgsid.NullFromPtr(&dInf), X: pgsid.NullFromPtr(&badX)}) }},
		{"date out of range", "INSERT INTO items (d, x) VALUES ($1, $2)", &dBad,
			func(q *Queries) error { return q.InsertD(ctx, InsertDParams{D: pgsid.NullFromPtr(&dBad), X: pgsid.NullFromPtr(&badX)}) }},
		{"timestamp valid", "INSERT INTO items (ts, x) VALUES ($1, $2)", &tsOk,
			func(q *Queries) error { return q.InsertTs(ctx, InsertTsParams{Ts: pgsid.NullFromPtr(&tsOk), X: pgsid.NullFromPtr(&badX)}) }},
		{"timestamp out of range", "INSERT INTO items (ts, x) VALUES ($1, $2)", &tsBad,
			func(q *Queries) error { return q.InsertTs(ctx, InsertTsParams{Ts: pgsid.NullFromPtr(&tsBad), X: pgsid.NullFromPtr(&badX)}) }},
		{"timestamptz valid", "INSERT INTO items (tstz, x) VALUES ($1, $2)", &tstzOk,
			func(q *Queries) error { return q.InsertTstz(ctx, InsertTstzParams{Tstz: pgsid.NullFromPtr(&tstzOk), X: pgsid.NullFromPtr(&badX)}) }},
		{"timestamptz out of range", "INSERT INTO items (tstz, x) VALUES ($1, $2)", &tstzBad,
			func(q *Queries) error { return q.InsertTstz(ctx, InsertTstzParams{Tstz: pgsid.NullFromPtr(&tstzBad), X: pgsid.NullFromPtr(&badX)}) }},
		{"time valid", "INSERT INTO items (tm, x) VALUES ($1, $2)", mustTime(3600000000),
			func(q *Queries) error { return q.InsertTm(ctx, InsertTmParams{Tm: pgsid.NullFromPtr(mustTime(3600000000)), X: pgsid.NullFromPtr(&badX)}) }},
		{"timetz valid", "INSERT INTO items (tz, x) VALUES ($1, $2)", mustTimetz(3600000000, 3600),
			func(q *Queries) error { return q.InsertTz(ctx, InsertTzParams{Tz: pgsid.NullFromPtr(mustTimetz(3600000000, 3600)), X: pgsid.NullFromPtr(&badX)}) }},
		{"interval valid", "INSERT INTO items (iv, x) VALUES ($1, $2)", &ivOk,
			func(q *Queries) error { return q.InsertIv(ctx, InsertIvParams{Iv: pgsid.NullFromPtr(&ivOk), X: pgsid.NullFromPtr(&badX)}) }},
		{"point valid", "INSERT INTO items (pt, x) VALUES ($1, $2)", &pt,
			func(q *Queries) error { return q.InsertPt(ctx, InsertPtParams{Pt: pgsid.NullFromPtr(&pt), X: pgsid.NullFromPtr(&badX)}) }},
		{"lseg valid", "INSERT INTO items (ls, x) VALUES ($1, $2)", &ls,
			func(q *Queries) error { return q.InsertLs(ctx, InsertLsParams{Ls: pgsid.NullFromPtr(&ls), X: pgsid.NullFromPtr(&badX)}) }},
		{"box valid", "INSERT INTO items (bx, x) VALUES ($1, $2)", &bx,
			func(q *Queries) error { return q.InsertBx(ctx, InsertBxParams{Bx: pgsid.NullFromPtr(&bx), X: pgsid.NullFromPtr(&badX)}) }},
		{"line valid", "INSERT INTO items (ln, x) VALUES ($1, $2)", &lnOk,
			func(q *Queries) error { return q.InsertLn(ctx, InsertLnParams{Ln: pgsid.NullFromPtr(&lnOk), X: pgsid.NullFromPtr(&badX)}) }},
		{"line zero AB", "INSERT INTO items (ln, x) VALUES ($1, $2)", &lnBad,
			func(q *Queries) error { return q.InsertLn(ctx, InsertLnParams{Ln: pgsid.NullFromPtr(&lnBad), X: pgsid.NullFromPtr(&badX)}) }},
		{"circle valid", "INSERT INTO items (ci, x) VALUES ($1, $2)", &ciOk,
			func(q *Queries) error { return q.InsertCi(ctx, InsertCiParams{Ci: pgsid.NullFromPtr(&ciOk), X: pgsid.NullFromPtr(&badX)}) }},
		{"circle negative radius", "INSERT INTO items (ci, x) VALUES ($1, $2)", &ciBad,
			func(q *Queries) error { return q.InsertCi(ctx, InsertCiParams{Ci: pgsid.NullFromPtr(&ciBad), X: pgsid.NullFromPtr(&badX)}) }},
		{"path valid", "INSERT INTO items (pa, x) VALUES ($1, $2)", &paOk,
			func(q *Queries) error { return q.InsertPa(ctx, InsertPaParams{Pa: pgsid.NullFromPtr(&paOk), X: pgsid.NullFromPtr(&badX)}) }},
		{"path empty", "INSERT INTO items (pa, x) VALUES ($1, $2)", &paBad,
			func(q *Queries) error { return q.InsertPa(ctx, InsertPaParams{Pa: pgsid.NullFromPtr(&paBad), X: pgsid.NullFromPtr(&badX)}) }},
		{"polygon valid", "INSERT INTO items (po, x) VALUES ($1, $2)", &poOk,
			func(q *Queries) error { return q.InsertPo(ctx, InsertPoParams{Po: pgsid.NullFromPtr(&poOk), X: pgsid.NullFromPtr(&badX)}) }},
		{"polygon empty", "INSERT INTO items (po, x) VALUES ($1, $2)", &poBad,
			func(q *Queries) error { return q.InsertPo(ctx, InsertPoParams{Po: pgsid.NullFromPtr(&poBad), X: pgsid.NullFromPtr(&badX)}) }},
		{"json valid", "INSERT INTO items (j, x) VALUES ($1, $2)", jOk,
			func(q *Queries) error { return q.InsertJ(ctx, InsertJParams{J: pgsid.NullFromPtr(jOk), X: pgsid.NullFromPtr(&badX)}) }},
		{"jsonb valid", "INSERT INTO items (jb, x) VALUES ($1, $2)", jbOk,
			func(q *Queries) error { return q.InsertJb(ctx, InsertJbParams{Jb: pgsid.NullFromPtr(jbOk), X: pgsid.NullFromPtr(&badX)}) }},
		{"jsonb nul escape", "INSERT INTO items (jb, x) VALUES ($1, $2)", jbNul,
			func(q *Queries) error { return q.InsertJb(ctx, InsertJbParams{Jb: pgsid.NullFromPtr(jbNul), X: pgsid.NullFromPtr(&badX)}) }},
		{"uuid valid", "INSERT INTO items (u, x) VALUES ($1, $2)", uOk,
			func(q *Queries) error { return q.InsertU(ctx, InsertUParams{U: pgsid.NullFromPtr(uOk), X: pgsid.NullFromPtr(&badX)}) }},
		{"inet valid", "INSERT INTO items (ip, x) VALUES ($1, $2)", ipOk,
			func(q *Queries) error { return q.InsertIp(ctx, InsertIpParams{Ip: pgsid.NullFromPtr(ipOk), X: pgsid.NullFromPtr(&badX)}) }},
		{"inet invalid", "INSERT INTO items (ip, x) VALUES ($1, $2)", ipBad,
			func(q *Queries) error { return q.InsertIp(ctx, InsertIpParams{Ip: pgsid.NullFromPtr(ipBad), X: pgsid.NullFromPtr(&badX)}) }},
		{"cidr valid", "INSERT INTO items (net, x) VALUES ($1, $2)", netOk,
			func(q *Queries) error { return q.InsertNet(ctx, InsertNetParams{Net: pgsid.NullFromPtr(netOk), X: pgsid.NullFromPtr(&badX)}) }},
		{"cidr host bits", "INSERT INTO items (net, x) VALUES ($1, $2)", netHostBits,
			func(q *Queries) error { return q.InsertNet(ctx, InsertNetParams{Net: pgsid.NullFromPtr(netHostBits), X: pgsid.NullFromPtr(&badX)}) }},
		{"macaddr valid", "INSERT INTO items (mac, x) VALUES ($1, $2)", macOk,
			func(q *Queries) error { return q.InsertMac(ctx, InsertMacParams{Mac: pgsid.NullFromPtr(macOk), X: pgsid.NullFromPtr(&badX)}) }},
		{"macaddr8 valid", "INSERT INTO items (mac8, x) VALUES ($1, $2)", mac8Ok,
			func(q *Queries) error { return q.InsertMac8(ctx, InsertMac8Params{Mac8: pgsid.NullFromPtr(mac8Ok), X: pgsid.NullFromPtr(&badX)}) }},
		{"int4 array valid", "INSERT INTO items (ia, x) VALUES ($1, $2)", []int32{1, 2},
			func(q *Queries) error { return q.InsertIa(ctx, InsertIaParams{Ia: array([]int32{1, 2}), X: pgsid.NullFromPtr(&badX)}) }},
		{"date array valid", "INSERT INTO items (da, x) VALUES ($1, $2)", []pgsid.Date{dOk},
			func(q *Queries) error { return q.InsertDa(ctx, InsertDaParams{Da: array([]pgsid.Date{dOk}), X: pgsid.NullFromPtr(&badX)}) }},
		{"date array out of range", "INSERT INTO items (da, x) VALUES ($1, $2)", []pgsid.Date{dBad},
			func(q *Queries) error { return q.InsertDa(ctx, InsertDaParams{Da: array([]pgsid.Date{dBad}), X: pgsid.NullFromPtr(&badX)}) }},
		{"composite valid", "INSERT INTO items (pr, x) VALUES ($1, $2)", &prOk,
			func(q *Queries) error { return q.InsertPr(ctx, InsertPrParams{Pr: pgsid.NullFromPtr(&prOk), X: pgsid.NullFromPtr(&badX)}) }},
		{"composite bad field", "INSERT INTO items (pr, x) VALUES ($1, $2)", &prBad,
			func(q *Queries) error { return q.InsertPr(ctx, InsertPrParams{Pr: pgsid.NullFromPtr(&prBad), X: pgsid.NullFromPtr(&badX)}) }},
		{"int4range valid", "INSERT INTO items (ir, x) VALUES ($1, $2)", &irOk,
			func(q *Queries) error { return q.InsertIr(ctx, InsertIrParams{Ir: pgsid.NullFromPtr(&irOk), X: pgsid.NullFromPtr(&badX)}) }},
		{"int4range reversed", "INSERT INTO items (ir, x) VALUES ($1, $2)", pgsid.NullFromPtr(&irRev),
			func(q *Queries) error { return q.InsertIr(ctx, InsertIrParams{Ir: pgsid.NullFromPtr(&irRev), X: pgsid.NullFromPtr(&badX)}) }},
		{"daterange valid", "INSERT INTO items (dr, x) VALUES ($1, $2)", &drOk,
			func(q *Queries) error { return q.InsertDr(ctx, InsertDrParams{Dr: pgsid.NullFromPtr(&drOk), X: pgsid.NullFromPtr(&badX)}) }},
		{"daterange bad bound", "INSERT INTO items (dr, x) VALUES ($1, $2)", &drBad,
			func(q *Queries) error { return q.InsertDr(ctx, InsertDrParams{Dr: pgsid.NullFromPtr(&drBad), X: pgsid.NullFromPtr(&badX)}) }},
		{"numrange valid", "INSERT INTO items (nr, x) VALUES ($1, $2)", &nrOk,
			func(q *Queries) error { return q.InsertNr(ctx, InsertNrParams{Nr: pgsid.NullFromPtr(&nrOk), X: pgsid.NullFromPtr(&badX)}) }},
		{"numrange reversed", "INSERT INTO items (nr, x) VALUES ($1, $2)", &nrRev,
			func(q *Queries) error { return q.InsertNr(ctx, InsertNrParams{Nr: pgsid.NullFromPtr(&nrRev), X: pgsid.NullFromPtr(&badX)}) }},
		{"tstzrange valid", "INSERT INTO items (trr, x) VALUES ($1, $2)", &trrOk,
			func(q *Queries) error { return q.InsertTrr(ctx, InsertTrrParams{Trr: pgsid.NullFromPtr(&trrOk), X: pgsid.NullFromPtr(&badX)}) }},
		{"tstzrange bad bound", "INSERT INTO items (trr, x) VALUES ($1, $2)", &trrBad,
			func(q *Queries) error { return q.InsertTrr(ctx, InsertTrrParams{Trr: pgsid.NullFromPtr(&trrBad), X: pgsid.NullFromPtr(&badX)}) }},
		{"int4multirange valid", "INSERT INTO items (imr, x) VALUES ($1, $2)", pgsid.NullFromPtr(&imrOk),
			func(q *Queries) error { return q.InsertImr(ctx, InsertImrParams{Imr: pgsid.NullFromPtr(&imrOk), X: pgsid.NullFromPtr(&badX)}) }},
		{"int4multirange nil empty", "INSERT INTO items (imr, x) VALUES ($1, $2)", &imrNil,
			func(q *Queries) error { return q.InsertImr(ctx, InsertImrParams{Imr: pgsid.NullFromPtr(&imrNil), X: pgsid.NullFromPtr(&badX)}) }},
		{"int4multirange reversed", "INSERT INTO items (imr, x) VALUES ($1, $2)", &imrRev,
			func(q *Queries) error { return q.InsertImr(ctx, InsertImrParams{Imr: pgsid.NullFromPtr(&imrRev), X: pgsid.NullFromPtr(&badX)}) }},
	} {
		_, err := conn.Exec(ctx, c.sql, c.arg, &badX)
		server := describe(err)
		db := &counting{DBTX: conn}
		got := describe(c.generated(New(db)))
		if got != server {
			t.Errorf("%s: generated query gives %q, server %q", c.name, got, server)
		}
		if db.sent != 0 {
			t.Errorf("%s: sent %d (expected 0 unsent)", c.name, db.sent)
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
  root = await mkdtemp(join(tmpdir(), 'pgsid-unread-parameters-'))
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/items.sql'), queries)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
      queries:
        out:
          queries:
            types: generated/ts/types
            runtime: generated/ts/runtime
    go:
      schema: { outDir: generated/go/schema }
      queries:
        out:
          queries: generated/go/queries
`,
  )
  await writeGoModule(root, 'example.com/pgsid-unread-parameters')
  db = await PGlite.create()
  await db.exec(schema)
  server = await servePglite(db)
}, 120_000)

afterAll(async () => {
  await server?.close()
  await db?.close()
  if (root) await rm(root, { recursive: true, force: true })
})

it('decides unread numeric, temporal, geometric, json, network and container parameters in TypeScript and Go', async () => {
  const built = await buildProject({
    baseDirectory: root,
    settings: { defaultCollation: 'C', clientEncoding: 'UTF8', serverEncoding: 'UTF8' },
  })
  expect(built.state.diagnostics).toEqual([])

  // Import generated TypeScript queries directly and run all cases against live PGlite.
  const runtime = (await import(typescriptRuntimeModule('queryable'))) as {
    fromPglite: (db: PGlite) => {
      queryText: (sql: string, values: readonly (string | null)[]) => Promise<unknown>
    }
    jsonText: (text: string) => unknown
  }
  const { uuid } = (await import(typescriptRuntimeModule('pg/uuid'))) as {
    uuid: { must(text: string): unknown }
  }
  const numMod = (await import(typescriptRuntimeModule('pg/numeric'))) as {
    numeric: {
      (value: string | bigint): { ok: boolean; error?: unknown }
      must(value: string | bigint): unknown
    }
  }
  const numOf = (text: string) => numMod.numeric.must(text)
  const temporal = await publicValueConstructors()
  // The server holds these values and refuses to read them; only what decodes them gives one.
  const { decodeDate } = (await import(typescriptRuntimeModule('date-codec'))) as {
    decodeDate(text: string): unknown
  }
  const heldDate = decodeDate('4714-11-17 BC')
  const endOfRange = 9223371331200000000n + 946684800000000n

  const describeTs = (error: unknown): string => {
    const e = error as { code?: string; message?: string; constraint?: string } | undefined
    if (!e) return 'stored'
    return `${e.code ?? ''} ${e.message ?? ''} [${e.constraint ?? ''}]`
  }

  const baseQueryable = runtime.fromPglite(db)
  const tsCases: {
    name: string
    fn: string
    sql: string
    arg: unknown
    wire: string
    key: string
  }[] = [
    {
      name: 'numeric valid',
      fn: 'insertNum',
      sql: 'INSERT INTO items (num, x) VALUES ($1, $2)',
      arg: numOf('123.45'),
      wire: '123.45',
      key: 'num',
    },
    {
      name: 'date valid',
      fn: 'insertD',
      sql: 'INSERT INTO items (d, x) VALUES ($1, $2)',
      arg: temporal.date('2024-06-15'),
      wire: '2024-06-15',
      key: 'd',
    },
    {
      name: 'date out of range',
      fn: 'insertD',
      sql: 'INSERT INTO items (d, x) VALUES ($1, $2)',
      arg: heldDate,
      wire: '4714-11-17 BC',
      key: 'd',
    },
    {
      name: 'timestamp valid',
      fn: 'insertTs',
      sql: 'INSERT INTO items (ts, x) VALUES ($1, $2)',
      arg: temporal.timestamp(1718452800000000n),
      wire: '2024-06-15 12:00:00.000000',
      key: 'ts',
    },
    {
      name: 'timestamp out of range',
      fn: 'insertTs',
      sql: 'INSERT INTO items (ts, x) VALUES ($1, $2)',
      arg: temporal.timestamp(endOfRange),
      wire: '294277-01-01 00:00:00.000000',
      key: 'ts',
    },
    {
      name: 'timestamptz valid',
      fn: 'insertTstz',
      sql: 'INSERT INTO items (tstz, x) VALUES ($1, $2)',
      arg: temporal.timestamptz(1718452800000000n),
      wire: '2024-06-15 12:00:00.000000+00',
      key: 'tstz',
    },
    {
      name: 'timestamptz out of range',
      fn: 'insertTstz',
      sql: 'INSERT INTO items (tstz, x) VALUES ($1, $2)',
      arg: temporal.timestamptz(endOfRange),
      wire: '294277-01-01 00:00:00.000000+00',
      key: 'tstz',
    },
    {
      name: 'time valid',
      fn: 'insertTm',
      sql: 'INSERT INTO items (tm, x) VALUES ($1, $2)',
      arg: temporal.time(3600000000n),
      wire: '01:00:00.000000',
      key: 'tm',
    },
    {
      name: 'timetz valid',
      fn: 'insertTz',
      sql: 'INSERT INTO items (tz, x) VALUES ($1, $2)',
      arg: temporal.timetz(3600000000n, 3600),
      wire: '01:00:00.000000+01:00:00',
      key: 'tz',
    },
    {
      name: 'interval valid',
      fn: 'insertIv',
      sql: 'INSERT INTO items (iv, x) VALUES ($1, $2)',
      arg: { months: 1, days: 2, microseconds: 3000n },
      wire: '+1 mons +2 days +3000 microseconds',
      key: 'iv',
    },
    {
      name: 'point valid',
      fn: 'insertPt',
      sql: 'INSERT INTO items (pt, x) VALUES ($1, $2)',
      arg: { x: 1, y: 2 },
      wire: '(1,2)',
      key: 'pt',
    },
    {
      name: 'lseg valid',
      fn: 'insertLs',
      sql: 'INSERT INTO items (ls, x) VALUES ($1, $2)',
      arg: { start: { x: 1, y: 2 }, end: { x: 3, y: 4 } },
      wire: '[(1,2),(3,4)]',
      key: 'ls',
    },
    {
      name: 'box valid',
      fn: 'insertBx',
      sql: 'INSERT INTO items (bx, x) VALUES ($1, $2)',
      arg: { high: { x: 3, y: 4 }, low: { x: 1, y: 2 } },
      wire: '(3,4),(1,2)',
      key: 'bx',
    },
    {
      name: 'line valid',
      fn: 'insertLn',
      sql: 'INSERT INTO items (ln, x) VALUES ($1, $2)',
      arg: { a: 1, b: 1, c: 0 },
      wire: '{1,1,0}',
      key: 'ln',
    },
    {
      name: 'line zero AB',
      fn: 'insertLn',
      sql: 'INSERT INTO items (ln, x) VALUES ($1, $2)',
      arg: { a: 0, b: 0, c: 1 },
      wire: '{0,0,1}',
      key: 'ln',
    },
    {
      name: 'circle valid',
      fn: 'insertCi',
      sql: 'INSERT INTO items (ci, x) VALUES ($1, $2)',
      arg: { center: { x: 1, y: 2 }, radius: 2 },
      wire: '<(1,2),2>',
      key: 'ci',
    },
    {
      name: 'circle negative radius',
      fn: 'insertCi',
      sql: 'INSERT INTO items (ci, x) VALUES ($1, $2)',
      arg: { center: { x: 1, y: 2 }, radius: -1 },
      wire: '<(1,2),-1>',
      key: 'ci',
    },
    {
      name: 'path valid',
      fn: 'insertPa',
      sql: 'INSERT INTO items (pa, x) VALUES ($1, $2)',
      arg: { closed: true, points: [{ x: 1, y: 2 }] },
      wire: '((1,2))',
      key: 'pa',
    },
    {
      name: 'path empty',
      fn: 'insertPa',
      sql: 'INSERT INTO items (pa, x) VALUES ($1, $2)',
      arg: { closed: true, points: [] },
      wire: '()',
      key: 'pa',
    },
    {
      name: 'polygon valid',
      fn: 'insertPo',
      sql: 'INSERT INTO items (po, x) VALUES ($1, $2)',
      arg: { points: [{ x: 1, y: 2 }] },
      wire: '((1,2))',
      key: 'po',
    },
    {
      name: 'polygon empty',
      fn: 'insertPo',
      sql: 'INSERT INTO items (po, x) VALUES ($1, $2)',
      arg: { points: [] },
      wire: '()',
      key: 'po',
    },
    {
      name: 'json valid',
      fn: 'insertJ',
      sql: 'INSERT INTO items (j, x) VALUES ($1, $2)',
      arg: runtime.jsonText('{"a":1}'),
      wire: '{"a":1}',
      key: 'j',
    },
    {
      name: 'json invalid syntax',
      fn: 'insertJ',
      sql: 'INSERT INTO items (j, x) VALUES ($1, $2)',
      arg: runtime.jsonText('{bad}'),
      wire: '{bad}',
      key: 'j',
    },
    {
      name: 'jsonb valid',
      fn: 'insertJb',
      sql: 'INSERT INTO items (jb, x) VALUES ($1, $2)',
      arg: runtime.jsonText('{"a":1}'),
      wire: '{"a":1}',
      key: 'jb',
    },
    {
      name: 'jsonb nul escape',
      fn: 'insertJb',
      sql: 'INSERT INTO items (jb, x) VALUES ($1, $2)',
      arg: runtime.jsonText('{"a":"\\u0000"}'),
      wire: '{"a":"\\u0000"}',
      key: 'jb',
    },
    {
      name: 'jsonb numeric overflow',
      fn: 'insertJb',
      sql: 'INSERT INTO items (jb, x) VALUES ($1, $2)',
      arg: runtime.jsonText('1e131072'),
      wire: '1e131072',
      key: 'jb',
    },
    {
      name: 'uuid valid',
      fn: 'insertU',
      sql: 'INSERT INTO items (u, x) VALUES ($1, $2)',
      // A uuid is made by its type object, which refuses the text the server's input refuses.
      arg: uuid.must('550e8400-e29b-41d4-a716-446655440000'),
      wire: '550e8400-e29b-41d4-a716-446655440000',
      key: 'u',
    },
    {
      name: 'inet valid',
      fn: 'insertIp',
      sql: 'INSERT INTO items (ip, x) VALUES ($1, $2)',
      arg: '192.168.1.1/24',
      wire: '192.168.1.1/24',
      key: 'ip',
    },
    {
      name: 'inet invalid',
      fn: 'insertIp',
      sql: 'INSERT INTO items (ip, x) VALUES ($1, $2)',
      arg: '999.1.1.1',
      wire: '999.1.1.1',
      key: 'ip',
    },
    {
      name: 'cidr valid',
      fn: 'insertNet',
      sql: 'INSERT INTO items (net, x) VALUES ($1, $2)',
      arg: '192.168.1.0/24',
      wire: '192.168.1.0/24',
      key: 'net',
    },
    {
      name: 'cidr host bits',
      fn: 'insertNet',
      sql: 'INSERT INTO items (net, x) VALUES ($1, $2)',
      arg: '192.168.1.1/24',
      wire: '192.168.1.1/24',
      key: 'net',
    },
    {
      name: 'macaddr valid',
      fn: 'insertMac',
      sql: 'INSERT INTO items (mac, x) VALUES ($1, $2)',
      arg: '08:00:2b:01:02:03',
      wire: '08:00:2b:01:02:03',
      key: 'mac',
    },
    {
      name: 'macaddr invalid',
      fn: 'insertMac',
      sql: 'INSERT INTO items (mac, x) VALUES ($1, $2)',
      arg: 'zz:00:2b:01:02:03',
      wire: 'zz:00:2b:01:02:03',
      key: 'mac',
    },
    {
      name: 'macaddr8 valid',
      fn: 'insertMac8',
      sql: 'INSERT INTO items (mac8, x) VALUES ($1, $2)',
      arg: '08:00:2b:01:02:03:04:05',
      wire: '08:00:2b:01:02:03:04:05',
      key: 'mac8',
    },
    {
      name: 'macaddr8 trailing spacer accepted by PG',
      fn: 'insertMac8',
      sql: 'INSERT INTO items (mac8, x) VALUES ($1, $2)',
      arg: '08:00:2b:01:02:03:',
      wire: '08:00:2b:01:02:03:',
      key: 'mac8',
    },
    {
      name: 'macaddr8 invalid',
      fn: 'insertMac8',
      sql: 'INSERT INTO items (mac8, x) VALUES ($1, $2)',
      arg: 'zz:00:2b:01:02:03:04:05',
      wire: 'zz:00:2b:01:02:03:04:05',
      key: 'mac8',
    },
    {
      name: 'int4 array valid',
      fn: 'insertIa',
      sql: 'INSERT INTO items (ia, x) VALUES ($1, $2)',
      arg: [1, 2],
      wire: '{"1","2"}',
      key: 'ia',
    },
    {
      name: 'date array valid',
      fn: 'insertDa',
      sql: 'INSERT INTO items (da, x) VALUES ($1, $2)',
      arg: [temporal.date('2024-06-15')],
      wire: '{"2024-06-15"}',
      key: 'da',
    },
    {
      name: 'date array bad element',
      fn: 'insertDa',
      sql: 'INSERT INTO items (da, x) VALUES ($1, $2)',
      arg: [heldDate],
      wire: '{"4714-11-17 BC"}',
      key: 'da',
    },
    {
      name: 'composite valid',
      fn: 'insertPr',
      sql: 'INSERT INTO items (pr, x) VALUES ($1, $2)',
      arg: { d: temporal.date('2024-06-15'), n: 1 },
      wire: '("2024-06-15","1")',
      key: 'pr',
    },
    {
      name: 'composite bad field',
      fn: 'insertPr',
      sql: 'INSERT INTO items (pr, x) VALUES ($1, $2)',
      arg: { d: heldDate, n: 1 },
      wire: '("4714-11-17 BC","1")',
      key: 'pr',
    },
    {
      name: 'int4range valid',
      fn: 'insertIr',
      sql: 'INSERT INTO items (ir, x) VALUES ($1, $2)',
      arg: {
        empty: false,
        lower: { value: 1, inclusive: true },
        upper: { value: 5, inclusive: false },
      },
      wire: '["1","5")',
      key: 'ir',
    },
    {
      name: 'int4range reversed',
      fn: 'insertIr',
      sql: 'INSERT INTO items (ir, x) VALUES ($1, $2)',
      arg: {
        empty: false,
        lower: { value: 5, inclusive: true },
        upper: { value: 1, inclusive: true },
      },
      wire: '["5","1"]',
      key: 'ir',
    },
    {
      name: 'daterange valid',
      fn: 'insertDr',
      sql: 'INSERT INTO items (dr, x) VALUES ($1, $2)',
      arg: {
        empty: false,
        lower: { value: temporal.date('2024-06-15'), inclusive: true },
        upper: null,
      },
      wire: '["2024-06-15",)',
      key: 'dr',
    },
    {
      name: 'daterange reversed',
      fn: 'insertDr',
      sql: 'INSERT INTO items (dr, x) VALUES ($1, $2)',
      arg: {
        empty: false,
        lower: { value: temporal.date('2024-06-15'), inclusive: true },
        upper: { value: temporal.date('2024-01-01'), inclusive: true },
      },
      wire: '["2024-06-15","2024-01-01"]',
      key: 'dr',
    },
    {
      name: 'numrange valid',
      fn: 'insertNr',
      sql: 'INSERT INTO items (nr, x) VALUES ($1, $2)',
      arg: {
        empty: false,
        lower: { value: numOf('1.5'), inclusive: true },
        upper: { value: numOf('2.5'), inclusive: true },
      },
      wire: '["1.5","2.5"]',
      key: 'nr',
    },
    {
      name: 'numrange reversed',
      fn: 'insertNr',
      sql: 'INSERT INTO items (nr, x) VALUES ($1, $2)',
      arg: {
        empty: false,
        lower: { value: numOf('2.5'), inclusive: true },
        upper: { value: numOf('1.5'), inclusive: true },
      },
      wire: '["2.5","1.5"]',
      key: 'nr',
    },
    {
      name: 'tstzrange valid',
      fn: 'insertTrr',
      sql: 'INSERT INTO items (trr, x) VALUES ($1, $2)',
      arg: {
        empty: false,
        lower: { value: temporal.timestamptz(1718452800000000n), inclusive: true },
        upper: null,
      },
      wire: '["2024-06-15 12:00:00.000000+00",)',
      key: 'trr',
    },
    {
      name: 'int4multirange valid',
      fn: 'insertImr',
      sql: 'INSERT INTO items (imr, x) VALUES ($1, $2)',
      arg: [
        {
          empty: false,
          lower: { value: 1, inclusive: true },
          upper: { value: 5, inclusive: false },
        },
      ],
      wire: '{["1","5")}',
      key: 'imr',
    },
    {
      name: 'int4multirange reversed',
      fn: 'insertImr',
      sql: 'INSERT INTO items (imr, x) VALUES ($1, $2)',
      arg: [
        {
          empty: false,
          lower: { value: 5, inclusive: true },
          upper: { value: 1, inclusive: true },
        },
      ],
      wire: '{["5","1"]}',
      key: 'imr',
    },
  ]
  const mod: Record<
    string,
    (db: unknown, params: Record<string, unknown>) => Promise<{ ok: boolean; error?: unknown }>
  > = {}
  for (const fn of new Set(tsCases.map((c) => c.fn)))
    Object.assign(
      mod,
      await import(
        join(root, `generated/ts/runtime/items/${fn[0]!.toUpperCase()}${fn.slice(1)}.ts`)
      ),
    )

  for (const c of tsCases) {
    let serverErr: unknown
    try {
      await baseQueryable.queryText(c.sql, [c.wire, '-1'])
    } catch (error) {
      serverErr = error
    }
    let sent = 0
    const countingDb = {
      queryText(sql: string, values: readonly (string | null)[]) {
        sent++
        return baseQueryable.queryText(sql, values)
      },
    }
    const result = await mod[c.fn]!(countingDb, { [c.key]: c.arg, x: -1 })
    expect(result.ok, `TS ${c.name}`).toBe(false)
    expect(describeTs(result.error), `TS ${c.name}`).toBe(describeTs(serverErr))
    expect(sent, `TS ${c.name} sent`).toBe(0)
  }
  // An integer past numeric's range is refused before it is a numeric, as the server refuses it.
  const past = 10n ** 131073n
  let refused: unknown
  try {
    await baseQueryable.queryText('INSERT INTO items (num) VALUES ($1)', [past.toString()])
  } catch (error) {
    refused = error
  }
  const made = numMod.numeric(past)
  expect(made.ok).toBe(false)
  expect(describeTs(made.error)).toBe(describeTs(refused))

  // Run Go cases against live PGlite + pgx.
  await writeFile(join(root, 'generated/go/queries/items/unread_test.go'), goTest)
  const result = await promisify(execFile)(
    goBinary,
    ['test', '-count=1', '-v', '-mod=readonly', './generated/go/queries/items/'],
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
