import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import pg from 'pg'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../../src/project-runtime.js'
import { arrayQueries, arraySchema, thingColumns } from '../support/array-project.js'
import { servePglite } from '../support/pglite-server.js'
import { writeGoModule } from '../support/go-module.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'

// Arrays of every kind of element a project declares, written and read by the generated Go code: stored as
// the server's own text of them says, read back the same, and refused with the server's own error.
const source =
  `package arrays

import (
	"context"
	"errors"
	"fmt"
	"os"
	"reflect"
	"strings"
	"testing"

	pgsidpgx "example.com/pgsid-arrays/generated/queries/pgsid/pgx"
	public "example.com/pgsid-arrays/generated/schema/public"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"example.com/pgsidtest"
	pgsid "github.com/racinette/pgsid/go"
)

func connect(t *testing.T) (context.Context, *pgx.Conn, *Queries, pgsid.Settings) {
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, os.Getenv("PGSID_GO_TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close(ctx) })
	// Every connection reaches the one server session, which keeps the statements prepared before.
	if _, err := conn.Exec(ctx, "DEALLOCATE ALL"); err != nil {
		t.Fatal(err)
	}
	if err := pgsidpgx.RegisterTypes(ctx, conn); err != nil {
		t.Fatal(err)
	}
	connection, err := pgsid.Connect(ctx, conn, pgsid.Settings{ArrayNulls: some(pgsid.ArrayNulls(true))})
	if err != nil {
		t.Fatal(err)
	}
	return ctx, conn, New(connection), connection.Settings()
}

func some[T any](value T) pgsid.Null[T] { return pgsid.Null[T]{V: value, Valid: true} }
func list[T any](values ...T) []pgsid.Null[T] {
	out := make([]pgsid.Null[T], len(values))
	for index, value := range values {
		out[index] = some(value)
	}
	return out
}
func check(t *testing.T, name string, actual, expected any) {
	t.Helper()
	if !reflect.DeepEqual(actual, expected) {
		t.Errorf("%s: %v is not %v", name, actual, expected)
	}
}
// The text a value is written as, of an array or a wrapper of one.
func shown(value any) string {
	if held := reflect.ValueOf(value); held.Kind() == reflect.Struct && held.NumField() == 2 && held.Type().Field(0).Name == "V" {
		value = held.Field(0).Interface()
	}
	return value.(fmt.Stringer).String()
}
func fields(row any) []any {
	held := reflect.ValueOf(row)
	out := make([]any, held.NumField())
	for index := range out {
		out[index] = held.Field(index).Interface()
	}
	return out
}

// One row, by COPY where the server takes it, which the embedded one does not.
func written(ctx context.Context, conn *pgx.Conn, table pgx.Identifier, columns []string, source pgx.CopyFromSource) (int64, error) {
	if os.Getenv("PGSID_GO_TEST_COPIES") != "" {
		return conn.CopyFrom(ctx, table, columns, source)
	}
	source.Next()
	values, err := source.Values()
	if err != nil {
		return 0, err
	}
	parameters := make([]string, len(values))
	for index := range parameters {
		parameters[index] = fmt.Sprintf("$%d", index+1)
	}
	tag, err := conn.Exec(ctx, "INSERT INTO "+table.Sanitize()+" ("+strings.Join(columns, ", ")+") VALUES ("+strings.Join(parameters, ", ")+")", values...)
	return tag.RowsAffected(), err
}

func grids(settings pgsid.Settings) []struct {
	row   public.Grids
	texts [4]string
} {
	cube := pgsid.MustNewArray3WithSettings(settings, [][][]pgsid.Null[string]{{{some("a")}, {{}}}})
	return []struct {
		row   public.Grids
		texts [4]string
	}{
		{public.Grids{
			Id: 1, One: some(pgsid.MustNewArray1([]pgsid.Null[int32]{some[int32](1), {}})),
			Two:    some(pgsid.MustNewArray2([][]pgsid.Null[int32]{list[int32](1, 2), {some[int32](3), {}}})),
			Either: some[pgsid.Array1Or2[int32]](pgsid.MustNewArray2([][]pgsid.Null[int32]{list[int32](5), list[int32](6)})), Cube: some(cube),
		}, [4]string{"{1,NULL}", "{{1,2},{3,NULL}}", "{{5},{6}}", "{{{a},{NULL}}}"}},
		{public.Grids{
			Id: 2, One: some(pgsid.Array1[int32]{}),
			Two:    some(pgsid.MustArray2Of([]pgsid.ArrayDimension{pgsid.NewArrayDimension(0, 1), pgsid.NewArrayDimension(-4, 2)}, list[int32](1, 2))),
			Either: some[pgsid.Array1Or2[int32]](pgsid.MustNewArray1(list[int32](7))), Cube: some(pgsid.Array3[string]{}),
		}, [4]string{"{}", "[0:0][-4:-3]={{1,2}}", "{7}", "{}"}},
	}
}

func TestGrids(t *testing.T) {
	ctx, conn, q, settings := connect(t)
	read := func(id int32) (row public.Grids) {
		if err := conn.QueryRow(ctx, "SELECT * FROM grids WHERE id = $1", id).Scan(pgsidpgx.ScanTargets(&row.Id, pgsidpgx.Nullable(&row.One), pgsidpgx.Nullable(&row.Two), pgsid.ArrayChoiceTarget[pgsid.Array1Or2[int32]](&row.Either, pgsid.ArrayColumn{}, pgsid.Array1[int32]{}, pgsid.Array2[int32]{}), pgsidpgx.Nullable(&row.Cube))); err != nil {
			t.Fatal(err)
		}
		return row
	}
	texts := func(row public.Grids) [4]string {
		return [4]string{shown(row.One), shown(row.Two), shown(row.Either), shown(row.Cube)}
	}
	for _, c := range grids(settings) {
		// Each way pgx sends a statement: prepared, described anew, and as text beside one with no types.
		for _, mode := range []pgx.QueryExecMode{pgx.QueryExecModeCacheStatement, pgx.QueryExecModeDescribeExec, pgx.QueryExecModeSimpleProtocol} {
			if _, err := conn.Exec(ctx, "DELETE FROM grids"); err != nil {
				t.Fatal(err)
			}
			insert := "INSERT INTO grids VALUES ($1, $2, $3, $4, $5)"
			if _, err := conn.Exec(ctx, insert, mode, c.row.Id, c.row.One, c.row.Two, c.row.Either, c.row.Cube); err != nil {
				t.Fatal(mode, err)
			}
			var stored [4]string
			if err := conn.QueryRow(ctx, "SELECT one::text, two::text, either::text, cube::text FROM grids").Scan(&stored[0], &stored[1], &stored[2], &stored[3]); err != nil {
				t.Fatal(err)
			}
			back := read(c.row.Id)
			check(t, "stored", stored, c.texts)
			check(t, "printed", texts(back), c.texts)
			// What was read is written again with its bounds.
			var two, either string
			if err := conn.QueryRow(ctx, "SELECT $1::int4[]::text, $2::int4[]::text", mode, back.Two, back.Either).Scan(&two, &either); err != nil {
				t.Fatal(err)
			}
			check(t, "sent again", [2]string{two, either}, [2]string{c.texts[1], c.texts[2]})
		}
	}
	for index, c := range grids(settings) {
		c.row.Id = int32(10 + index)
		if _, err := written(ctx, conn, pgx.Identifier{"grids"}, []string{"id", "one", "two", "either", "cube"}, pgx.CopyFromRows([][]any{fields(c.row)})); err != nil {
			t.Fatal(err)
		}
		check(t, "copied", texts(read(c.row.Id)), c.texts)
	}
	// A query's columns and parameters have the counts of the columns they are.
	either := some[pgsid.Array1Or2[int32]](pgsid.MustNewArray2([][]pgsid.Null[int32]{list[int32](8, 9)}))
	if err := q.Regrid(ctx, RegridParams{Either: either, Id: some[int32](11)}); err != nil {
		t.Fatal(err)
	}
	row, err := q.Grid(ctx, GridParams{Id: some[int32](11)})
	if err != nil || row.Two.Valid || shown(row.Either) != "{{8,9}}" {
		t.Errorf("a query read %v, %v", row, err)
	}
	// The array of a column has its collation, and a computed one has none known.
	row, err = q.Grid(ctx, GridParams{Id: some[int32](10)})
	if err != nil {
		t.Fatal(err)
	}
	if equal, err := row.Cube.V.Equal(row.Cube.V); !equal || err != nil {
		t.Errorf("the cube is not itself: %v", err)
	}
	func() {
		defer func() {
			if _, ok := recover().(pgsid.UnansweredError); !ok {
				t.Error("a computed text was compared")
			}
		}()
		_, _ = row.Computed.V.Equal(row.Computed.V)
	}()
	// An array of a count the column does not declare is an error naming the note.
	if _, err := conn.Exec(ctx, "INSERT INTO grids (id, two) VALUES (3, '{1,2}')"); err != nil {
		t.Fatal(err)
	}
	_, err = q.Grid(ctx, GridParams{Id: some[int32](3)})
	var dimensions *pgsid.ArrayDimensionError
	if !errors.As(err, &dimensions) || !strings.Contains(err.Error(), "note or the CHECK of public.grids.two allows 2") {
		t.Errorf("an undeclared count: %v", err)
	}
}

// A domain over an array has the counts its note or its CHECK leaves, whichever way its values go.
func TestPlots(t *testing.T) {
	ctx, conn, q, settings := connect(t)
	matrix := public.NewMatrix(pgsid.MustNewArray2([][]pgsid.Null[int32]{list[int32](1, 2), list[int32](3, 4)}))
	layers := public.MustNewLayers(settings, pgsid.MustNewArray2([][]pgsid.Null[int32]{list[int32](5), list[int32](6)}))
	many := pgsid.MustNewArray1([]pgsid.Null[public.Matrix]{some(matrix), {}})
	if _, err := conn.Exec(ctx, "DELETE FROM plots"); err != nil {
		t.Fatal(err)
	}
	if err := q.AddPlot(ctx, AddPlotParams{Id: 1, M: some(matrix), L: some(layers), Many: some(many)}); err != nil {
		t.Fatal(err)
	}
	row, err := q.Plot(ctx, PlotParams{Id: some[int32](1)})
	if err != nil {
		t.Fatal(err)
	}
	var beneath pgsid.Array2[int32] = row.Beneath.V
	var sliced pgsid.Array1Or2[int32] = row.Sliced.V
	check(t, "plot", []string{shown(row.M), shown(row.L), shown(row.Many), shown(beneath), shown(sliced)},
		[]string{"{{1,2},{3,4}}", "{{5},{6}}", \`{"{{1,2},{3,4}}",NULL}\`, "{{1,2},{3,4}}", "{{5}}"})
	// The server holds nothing to a note, and an array it does not allow is an error naming it.
	if _, err := conn.Exec(ctx, "UPDATE plots SET m = '{1,2}'"); err != nil {
		t.Fatal(err)
	}
	if _, err := q.Plot(ctx, PlotParams{Id: some[int32](1)}); err == nil || !strings.Contains(err.Error(), "note or the CHECK of domain public.matrix allows 2") {
		t.Errorf("an array the domain does not allow: %v", err)
	}
}

func things(settings pgsid.Settings) public.Things {
	words := func(words ...string) pgsid.Array1[string] {
		return pgsid.MustNewTextArray1WithCollation(settings, list(words...), pgsid.CollationC())
	}
	corner := func(x float64) pgsid.Null[public.Corner] {
		return some(public.NewCorner(pgsid.NewBox(pgsid.NewPoint(x, x), pgsid.NewPoint(0, 0))))
	}
	digit := public.MustNewDigit
	label := func(text string) public.Label { return public.MustNewLabel(settings, text) }
	numeric := pgsid.MustParseNumeric
	return public.Things{
		Id:      1,
		Levels:  some(pgsid.MustNewArray1([]pgsid.Null[public.Level]{some(public.LevelHigh), {}, some(public.LevelAB)})),
		Digits:  some(pgsid.MustArray1FromSlice([]public.Digit{digit(1), digit(9)})),
		Sizes:   some(pgsid.MustNewArray1WithSettings(settings, []pgsid.Null[public.Size]{some(public.SizeSmall), {}})),
		Labels:  some(pgsid.MustNewArray1WithSettings(settings, list(label("NULL"), label("é"), label("a,b")))),
		Corners: some(pgsid.MustNewArray1([]pgsid.Null[public.Corner]{corner(1), {}, corner(2)})),
		Tag:     some(public.NewTags(words("x", "y z"))),
		Pairs: some(pgsid.MustNewArray1([]pgsid.Null[public.Pair]{
			some(public.MustNewPair(settings, public.PairFields{N: some(digit(3)), AWord: some("a (b), \\"c\\""), Words: some(words("w"))})),
			some(public.MustNewPair(settings, public.PairFields{N: some(digit(4))})),
			{},
		})),
		Spans: some(pgsid.MustNewArray1([]pgsid.Null[public.Span]{
			some(public.MustNewSpan(pgsid.Inclusive(numeric("1.5")), pgsid.Exclusive(numeric("3")))), some(public.Span{}), {},
		})),
		Multi:     some(pgsid.MustNewArray1(list(pgsid.MustParseInt4Multirange("{[1,2)}"), pgsid.Int4Multirange{}))),
		Names:     some(pgsid.MustNewNameArray1(settings, []pgsid.Null[string]{some(strings.Repeat("n", 70)), {}})),
		Padded:    some(pgsid.MustNewBpcharArray1(settings, list("ab "))),
		Dates:     some(pgsid.MustNewArray1(list(pgsid.MustNewDate(2024, 2, 29)))),
		Documents: some(pgsid.MustNewArray1([]pgsid.Null[pgsid.JSONB[any]]{some(pgsid.MustParseJSONB[any](settings, \`{"a": [1, null]}\`)), {}})),
		Numbers:   some(pgsid.MustNewArray1(list(numeric("1.50"), numeric("NaN"), numeric("0.00")))),
	}
}

const thingColumns = "${thingColumns}"

func TestThings(t *testing.T) {
	ctx, conn, _, settings := connect(t)
	row := things(settings)
	parameters := make([]string, len(fields(row)))
	for index := range parameters {
		parameters[index] = fmt.Sprintf("$%d", index+1)
	}
	insert := "INSERT INTO things VALUES (" + strings.Join(parameters, ", ") + ")"
	names := strings.Split(thingColumns, ", ")
	columns := append([]string{"id"}, names...)
	read := func(id int32) (row public.Things) {
		targets := []any{&row.Id}
		held := reflect.ValueOf(&row).Elem()
		for index := 1; index < held.NumField(); index++ {
			targets = append(targets, pgsidpgx.Nullable(held.Field(index).Addr().Interface().(interface {
			SQLTarget() any
			SetSQLValid(bool)
		})))
		}
		if err := conn.QueryRow(ctx, "SELECT * FROM things WHERE id = $1", id).Scan(pgsidpgx.ScanTargets(targets...)); err != nil {
			t.Fatal(err)
		}
		return row
	}
	if _, err := conn.Exec(ctx, insert, fields(row)...); err != nil {
		t.Fatal(err)
	}
	stored := make([]string, len(names))
	targets := make([]any, len(names))
	for index := range stored {
		targets[index] = &stored[index]
	}
	if err := conn.QueryRow(ctx, "SELECT "+strings.Join(names, "::text, ")+"::text FROM things WHERE id = 1").Scan(targets...); err != nil {
		t.Fatal(err)
	}
	back := read(1)
	for index, name := range names {
		check(t, name+" as made", shown(fields(row)[index+1]), stored[index])
		check(t, name+" as read", shown(fields(back)[index+1]), stored[index])
	}
	// What was read, whose elements are read by now, and what was not looked at are each sent again,
	// by a statement and by COPY; and what was made is copied.
	for id, given := range map[int32]public.Things{2: back, 3: read(1), 4: row, 5: read(1)} {
		given.Id = id
		var err error
		if id < 4 {
			_, err = conn.Exec(ctx, insert, fields(given)...)
		} else {
			_, err = written(ctx, conn, pgx.Identifier{"things"}, columns, pgx.CopyFromRows([][]any{fields(given)}))
		}
		if err != nil {
			t.Fatal(id, err)
		}
	}
	var count, distinct int
	if err := conn.QueryRow(ctx, "SELECT count(*), count(DISTINCT ("+thingColumns+")::text) FROM things").Scan(&count, &distinct); err != nil || count != 5 || distinct != 1 {
		t.Errorf("%d rows of %d kinds, %v", count, distinct, err)
	}
	// The elements are the values of the project's types.
	if list := back.Labels.V.List(); len(list) != 3 || list[1].V != public.MustNewLabel(settings, "é") {
		t.Errorf("labels %v", list)
	}
	if box := back.Corners.V.At(3).V; !box.IsIdentical(row.Corners.V.At(3).V) {
		t.Errorf("a corner %v", box)
	}
	if pair := back.Pairs.V.At(1).V; pair.N().V != public.MustNewDigit(3) || pair.Words().V.At(1).V != "w" || back.Pairs.V.At(3).Valid {
		t.Errorf("a pair %v", pair)
	}
}

// A label the server has been given since the code was generated fails the read of the array that holds it,
// and an array without it is read, sent and checked as before.
func TestALabelAddedSince(t *testing.T) {
	ctx, conn, _, settings := connect(t)
	if _, err := conn.Exec(ctx, "ALTER TYPE level ADD VALUE IF NOT EXISTS 'top'"); err != nil {
		t.Fatal(err)
	}
	var read pgsid.Array1[public.Level]
	if err := conn.QueryRow(ctx, "SELECT '{low,top}'::level[]").Scan(&read); err == nil || !strings.Contains(err.Error(), ` +
  '\`' +
  `"top" is not among the labels public.level had when this code was generated, which must be generated again` +
  '\`' +
  `) {
		t.Fatalf("an array of a later label is read: %v, %v", read, err)
	}
	if err := conn.QueryRow(ctx, "SELECT '{low,high}'::level[]").Scan(&read); err != nil {
		t.Fatal(err)
	}
	var text string
	if err := conn.QueryRow(ctx, "SELECT $1::level[]::text", read).Scan(&text); err != nil || text != "{low,high}" {
		t.Errorf("read %v and sent as %s, %v", read, text, err)
	}
	if evaluations, err := public.EvaluatePublicRankedChecks(settings, public.PublicRankedCheckInput{Levels: pgsid.KnownCheckValue(read)}); err != nil {
		t.Error(err)
	} else if rising, failure := evaluations[0].Result(); failure != nil || !rising.V {
		t.Errorf("a CHECK of labels known here: %v, %v", rising, failure)
	}
}

// What the server says of the text of an array, and what is said of it here.
func refused[T any](t *testing.T, ctx context.Context, conn *pgx.Conn, settings pgsid.Settings, sql string, texts ...string) {
	t.Helper()
	said := func(text string, err error) string {
		var server *pgconn.PgError
		var here *pgsid.SQLError
		switch {
		case errors.As(err, &server):
			return server.Code + " " + server.Message
		case errors.As(err, &here):
			return here.SQLState() + " " + here.Message()
		case err != nil:
			return err.Error()
		}
		return "taken " + text
	}
	for _, text := range texts {
		var taken string
		err := conn.QueryRow(ctx, "SELECT $1::text::"+sql+"[]::text", text).Scan(&taken)
		array, failure := pgsid.ParseArray1[T](settings, text)
		check(t, sql+"[] of "+text, said(array.String(), failure), said(taken, err))
	}
}

func ordered[T any](t *testing.T, ctx context.Context, conn *pgx.Conn, settings pgsid.Settings, sql string, texts ...string) {
	t.Helper()
	for _, left := range texts {
		for _, right := range texts {
			var order int
			if err := conn.QueryRow(ctx, "SELECT sign(btarraycmp($1::text::"+sql+"[], $2::text::"+sql+"[]))::int", left, right).Scan(&order); err != nil {
				t.Fatal(err)
			}
			a, b := pgsid.MustParseArray1[T](settings, left), pgsid.MustParseArray1[T](settings, right)
			sign, err := a.Compare(b)
			equal, equalErr := a.Equal(b)
			first, firstErr := a.Key()
			second, secondErr := b.Key()
			if err := errors.Join(err, equalErr, firstErr, secondErr); err != nil {
				t.Fatal(err)
			}
			check(t, sql+"[] "+left+" and "+right, []any{sign, equal, first == second}, []any{order, order == 0, order == 0})
		}
	}
}

func TestElements(t *testing.T) {
	ctx, conn, _, settings := connect(t)
	refused[public.Level](t, ctx, conn, settings, "level", "{none}", "{low,NULL}", \`{"a \\"b\\""}\`)
	refused[public.Positive](t, ctx, conn, settings, "positive", "{0}", "{2147483648}", "{1,NULL}", "[0:1]={1,2}")
	// The constraints of the domain beneath are checked first.
	refused[public.Digit](t, ctx, conn, settings, "digit", "{0}", "{10}", "{1,NULL}", "{9}")
	refused[public.Held](t, ctx, conn, settings, "held", "{1,NULL}")
	refused[public.Size](t, ctx, conn, settings, "size", "{small,NULL}", "{medium}")
	refused[public.Little](t, ctx, conn, settings, "little", "{medium}")
	refused[public.Label](t, ctx, conn, settings, "label", \`{a,""}\`)
	refused[public.Corner](t, ctx, conn, settings, "corner", "{(1,1);NULL}", \`{"(1,1),(0,0)","(1,1),(0,0)"}\`)
	refused[int32](t, ctx, conn, settings, "int4", "{1,2", "{{1,2},{3}}", "{1,a}", "[2:1]={}", "{1,null}")
	// A NULL a domain holds not is refused of a list too.
	_, err := pgsid.NewArray1([]pgsid.Null[public.Digit]{{}})
	check(t, "a NULL digit", fmt.Sprint(err), "domain digit does not allow null values (SQLSTATE 23502)")
	_, err = pgsid.NewArray1([]pgsid.Null[public.Held]{{}})
	check(t, "a NULL held", fmt.Sprint(err), "domain held does not allow null values (SQLSTATE 23502)")
	_, err = pgsid.NewArray1([]pgsid.Null[public.Positive]{{}})
	check(t, "a NULL positive", err, nil)
	ordered[public.Level](t, ctx, conn, settings, "level", "{low}", "{high}", "{mid,low}", "{NULL}")
	ordered[public.Positive](t, ctx, conn, settings, "positive", "{1}", "{2}", "{1,2}", "[0:0]={1}")
	ordered[public.Label](t, ctx, conn, settings, "label", "{a}", "{B}", "{é}")
	ordered[pgsid.Numeric](t, ctx, conn, settings, "numeric", "{1.0}", "{1.00}", "{1.0,2}", "{NaN}", "{NULL}", "{}")
	ordered[float64](t, ctx, conn, settings, "float8", "{0}", "{-0}", "{NaN}", "{Infinity}", "{NULL}")
	// A type without a binary form is sent as text, where NULL in an array is known to be an element.
	var text string
	grant := pgsid.MustNewArray1([]pgsid.Null[pgsid.ACLItem]{some(pgsid.ACLItemFromText(settings, "=r/postgres")), {}})
	if err := conn.QueryRow(ctx, "SELECT $1::aclitem[]::text", pgsid.ArrayArgument(settings, grant)).Scan(&text); err != nil || text != "{=r/postgres,NULL}" {
		t.Errorf("aclitems are sent as %s, %v", text, err)
	}
	if err := conn.QueryRow(ctx, "SELECT $1::aclitem[]::text", pgsid.ArrayArgument(pgsid.Settings{}, grant)).Scan(&text); !errors.Is(err, pgsid.ErrArrayNulls) || !strings.Contains(err.Error(), "arrayNulls") {
		t.Errorf("a NULL among aclitems: %v", err)
	}
	document := pgsid.MustParseArray1[pgsid.JSON[any]](settings, \`{"{\\"b\\": 1, \\"a\\":  2}",NULL}\`)
	if err := conn.QueryRow(ctx, "SELECT $1::json[]::text", document).Scan(&text); err != nil || text != document.String() {
		t.Errorf("a json is sent as %s, %v", text, err)
	}
}

// The checks of a table read the bounds, the elements and the collation of its arrays, and refuse what the
// server refuses before a statement is sent.
func TestBounds(t *testing.T) {
	ctx, conn, q, settings := connect(t)
	counts := func(lower int32) pgsid.Null[pgsid.Array1[int32]] {
		return some(pgsid.MustArray1Of([]pgsid.ArrayDimension{pgsid.NewArrayDimension(lower, 1)}, list[int32](5)))
	}
	words := func(words ...string) pgsid.Null[pgsid.Array1[string]] {
		return some(pgsid.MustNewVarcharArray1(settings, list(words...)))
	}
	level := func(value public.Positive) pgsid.Null[pgsid.Array1[public.Positive]] {
		return some(pgsid.MustNewArray1(list(value)))
	}
	row := BoundParams{Id: 1, Counts: counts(0), Words: words("b"), Level: level(public.MustNewPositive(1))}
	if err := q.Bound(ctx, row); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		name   string
		change func(*BoundParams)
	}{
		{"low", func(row *BoundParams) { row.Counts = counts(1) }},
		{"short", func(row *BoundParams) { row.Words = words("d") }},
		{"short", func(row *BoundParams) { row.Words = words("a", "b", "c") }},
		{"22001", func(row *BoundParams) { row.Words = words("abcd") }},
	} {
		changed := row
		changed.Id = 2
		c.change(&changed)
		here := q.Bound(ctx, changed)
		var sent *pgconn.PgError
		if here == nil || errors.As(here, &sent) {
			t.Errorf("%s was left to the server: %v", c.name, here)
		}
		_, err := conn.Exec(ctx, "INSERT INTO bounded VALUES ($1, $2, $3::text[], $4)", fields(changed)...)
		var server *pgconn.PgError
		if !errors.As(err, &server) || server.Code != c.name && server.ConstraintName != c.name {
			t.Errorf("%s: the server answers %v", c.name, err)
		}
		var violation *pgsid.CheckViolation
		var refusal *pgsid.SQLError
		if !(errors.As(here, &violation) && violation.Constraint() == c.name) && !(errors.As(here, &refusal) && refusal.SQLState() == c.name) {
			t.Errorf("%s: refused with %v", c.name, here)
		}
	}
	// An element's own constructor refuses what the domain does, and one past it is the server's to refuse.
	var made *pgsid.SQLError
	if _, err := public.NewPositive(0); !errors.As(err, &made) || pgsidtest.Violated(made) != "above" {
		t.Errorf("above: made with %v", err)
	}
	past := row
	past.Id, past.Level = 2, level(pgsidtest.SentInteger[public.Positive](0))
	var server *pgconn.PgError
	if err := q.Bound(ctx, past); !errors.As(err, &server) || server.ConstraintName != "above" {
		t.Errorf("above: the server answers %v", err)
	}
}
`

const goBinary = process.env['PGSID_GO_BINARY'] ?? 'go'
const goAvailable = spawnSync(goBinary, ['version'], { encoding: 'utf8' }).status === 0
const schema = `${arraySchema}CREATE TABLE ranked (levels level[] CONSTRAINT rising CHECK (levels[1] < levels[2]));
`

const serverUrl = process.env['PGSID_TEST_SERVER_URL']
const database = `pgsid_go_arrays_${process.pid}`

let root: string

const administered = async (sql: string) => {
  const administrator = new pg.Client({ connectionString: serverUrl })
  await administrator.connect()
  await administrator.query(sql).finally(() => administrator.end())
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-go-arrays-'))
  await writeGoModule(root, 'example.com/pgsid-arrays')
  await writeFile(join(root, 'schema.sql'), schema)
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'queries/arrays.sql'), arrayQueries)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  codegen:
    go:
      schema: { outDir: generated/schema }
      queries:
        out:
          queries: generated/queries
`,
  )
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  await writeFile(join(root, 'generated/queries/arrays/arrays_test.go'), source)
}, 120_000)

afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

async function tested(environment: Record<string, string>) {
  await promisify(execFile)(goBinary, ['test', '-race', '-count=1', './generated/...'], {
    cwd: root,
    env: {
      ...process.env,
      GOCACHE: join(sharedTempDirectory, 'pgsid-codegen-go-cache'),
      GOTOOLCHAIN: 'local',
      ...environment,
    },
    timeout: 540_000,
  }).catch((error: { stdout?: string; stderr?: string }) => {
    throw new Error(`Go tests failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
  })
}

describe.skipIf(!goAvailable)('Go arrays of their declared dimension counts', () => {
  it('are written and read', async () => {
    const db = await PGlite.create()
    let server: Awaited<ReturnType<typeof servePglite>> | undefined
    try {
      await db.exec(schema)
      server = await servePglite(db)
      await tested({
        PGSID_GO_TEST_DATABASE_URL: `postgres://postgres@127.0.0.1:${server.port}/postgres?sslmode=disable`,
      })
    } finally {
      await server?.close()
      await db.close()
    }
  }, 600_000)

  it.skipIf(serverUrl === undefined)(
    'are written, copied and read over a server',
    async () => {
      await administered(
        `CREATE DATABASE ${database} ENCODING 'UTF8' LOCALE 'C' TEMPLATE template0`,
      )
      try {
        const at = new URL(serverUrl!)
        at.pathname = `/${database}`
        const client = new pg.Client({ connectionString: at.href })
        await client.connect()
        await client.query(schema).finally(() => client.end())
        await tested({ PGSID_GO_TEST_DATABASE_URL: at.href, PGSID_GO_TEST_COPIES: '1' })
      } finally {
        await administered(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`)
      }
    },
    600_000,
  )
})
