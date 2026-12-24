package arrays

import (
	"context"
	"errors"
	"example.com/pgsidtest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	pgsid "github.com/racinette/pgsid/go"
)

type element = pgsid.Null[int32]

func e(value int32) element { return element{V: value, Valid: true} }

func present[T any](value T) pgsid.Null[T] { return pgsid.Null[T]{V: value, Valid: true} }

func flat(values ...element) pgsid.Array1[int32]    { return pgsid.MustNewArray1(values) }
func nested(lists ...[]element) pgsid.Array2[int32] { return pgsid.MustNewArray2(lists) }

// An array of a dimension count the column does not declare is not a value of its type, and a nested
// list that is no rectangle makes no array: what is left to refuse is a choice of no array.
func TestAChoiceOfNoArrayIsNotSent(t *testing.T) {
	db := &arrayDB{}
	q := New(pgsidtest.Connection(db, pgsid.Settings{}))
	if _, err := q.UpdateFlexible(context.Background(), UpdateFlexibleParams{Id: e(1)}); err != nil {
		t.Fatal(err)
	}
	if _, err := newCodecMap().Encode(pgtype.Int4ArrayOID, pgtype.BinaryFormatCode, db.args[0], nil); err == nil || !strings.Contains(err.Error(), "is given none") {
		t.Fatalf("a choice of no array was sent: %v", err)
	}
	if _, err := pgsid.NewArray2([][]element{{e(1), e(2)}, {e(3)}}); err == nil || !strings.Contains(err.Error(), "matching dimensions") {
		t.Fatalf("ragged array accepted: %v", err)
	}
}

func TestValidInputIsSentByItsDimensions(t *testing.T) {
	db := &arrayDB{}
	q := New(pgsidtest.Connection(db, pgsid.Settings{}))
	flexible := pgsid.MustArray2Of([]pgsid.ArrayDimension{pgsid.NewArrayDimension(0, 2), pgsid.NewArrayDimension(-1, 2)}, []element{e(1), {}, e(3), e(4)})
	input := InsertFromCteParams{Matrix: present(nested([]element{e(1), e(2)})), Flexible: present[pgsid.Array1Or2[int32]](flexible)}
	if err := q.InsertFromCte(context.Background(), input); err != nil {
		t.Fatal(err)
	}
	codecs := newCodecMap()
	for index, want := range []string{"{{1,2}}", "[0:1][-1:0]={{1,NULL},{3,4}}"} {
		data, err := codecs.Encode(pgtype.Int4ArrayOID, pgtype.BinaryFormatCode, db.args[index], nil)
		if err != nil {
			t.Fatal(err)
		}
		var decoded pgsid.Array2[int32]
		if err := newCodecMap().Scan(pgtype.Int4ArrayOID, pgtype.BinaryFormatCode, data, &decoded); err != nil || decoded.String() != want {
			t.Fatalf("parameter %d encoded as %v, %v", index, decoded, err)
		}
	}
	// An empty array of any count is the empty array, never NULL.
	if err := q.SharedDimensions(context.Background(), SharedDimensionsParams{}); err != nil {
		t.Fatal(err)
	}
	data, err := codecs.Encode(pgtype.Int4ArrayOID, pgtype.BinaryFormatCode, db.args[0], nil)
	if err != nil || len(data) != 12 {
		t.Fatalf("empty array sent as %v, %v", data, err)
	}
}

func TestReadsFixedShapesAndUnionCounts(t *testing.T) {
	db := &arrayDB{row: encoded(t, []int32{1, 2}, [][]int32{{1, 2}, {3, 4}}, [][][]int32{{{1, 2}, {3, 4}}, {{5, 6}, {7, 8}}}, [][]int32{{1, 2}, {3, 4}}, nil, [][]int32{{1, 2}})}
	row, err := New(pgsidtest.Connection(db, pgsid.Settings{})).GetArrays(context.Background(), GetArraysParams{Id: e(1)})
	if err != nil {
		t.Fatal(err)
	}
	if flexible, ok := row.Flexible.(pgsid.Array2[int32]); !ok || flexible.String() != "{{1,2},{3,4}}" || row.OptionalFlexible.Valid {
		t.Fatalf("union read as %#v", row)
	}
	if len(row.Ordinary.List()) != 2 || row.Matrix.String() != "{{1,2},{3,4}}" || row.Cube.V.String() != "{{{1,2},{3,4}},{{5,6},{7,8}}}" {
		t.Fatal(row)
	}
	db.row = encoded(t, [][][]int32{{{1}}})
	_, err = New(pgsidtest.Connection(db, pgsid.Settings{})).ReturnFlexible(context.Background(), ReturnFlexibleParams{Flexible: flat(e(1)), Id: e(1)})
	depthError(t, err, "ReturnFlexible", "flexible")
	if !strings.Contains(err.Error(), `sql.codegen.go.mappings.column["public.arrays.flexible"].dimensions allows 1 or 2`) {
		t.Fatalf("the error does not name the setting: %v", err)
	}
	db.row = encoded(t, [][]int32{{1}}, [][]int32{{1}}, [][][]int32{{{1}}}, []int32{1}, nil, []int32{1})
	_, err = New(pgsidtest.Connection(db, pgsid.Settings{})).GetArrays(context.Background(), GetArraysParams{Id: e(1)})
	var detail *pgsid.ArrayDimensionError
	if !errors.As(err, &detail) || detail.Column != "ordinary" || detail.Actual != 2 || len(detail.Allowed) != 1 {
		t.Fatalf("an array of an undeclared number of dimensions read: %v", err)
	}
}

func TestEmptyAndSQLNullAreSeparate(t *testing.T) {
	db := &arrayDB{row: encoded(t, flat())}
	q := New(pgsidtest.Connection(db, pgsid.Settings{}))
	row, err := q.ReturnFlexible(context.Background(), ReturnFlexibleParams{Flexible: flat(), Id: e(1)})
	if empty, ok := row.Flexible.(pgsid.Array1[int32]); err != nil || !ok || empty.DimensionCount() != 0 {
		t.Fatalf("empty array read as %#v, %v", row, err)
	}
	db.row = encoded(t, nil)
	_, err = q.ReturnFlexible(context.Background(), ReturnFlexibleParams{Flexible: flat(e(1)), Id: e(1)})
	if err == nil || !strings.Contains(err.Error(), "ReturnFlexible.flexible: SQL NULL array is not allowed") {
		t.Fatalf("SQL NULL accepted for nonnullable array: %v", err)
	}
	optional, err := q.OptionalFlexible(context.Background())
	if err != nil || optional.OptionalFlexible.Valid {
		t.Fatalf("SQL NULL read as %#v, %v", optional, err)
	}
}

func TestSharedParameterIntersectsDestinationDimensions(t *testing.T) {
	db := &arrayDB{}
	q := New(pgsidtest.Connection(db, pgsid.Settings{}))
	// The destinations share two dimensions alone, so the parameter is an array of two.
	if err := q.SharedDimensions(context.Background(), SharedDimensionsParams{Shared: nested([]element{e(1), e(2)}, []element{e(3), e(4)})}); err != nil {
		t.Fatal(err)
	}
	if db.calls != 1 {
		t.Fatal("the shared parameter did not reach the driver")
	}
}
