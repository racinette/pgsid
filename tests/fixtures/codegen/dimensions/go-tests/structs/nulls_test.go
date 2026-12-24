package arrays

import (
	"context"
	support "example.com/pgsid-validation/generated/queries/pgsid/pgx"
	"example.com/pgsidtest"
	"github.com/jackc/pgx/v5/pgtype"
	pgsid "github.com/racinette/pgsid/go"
	"testing"
)

func init() {
	newCodecMap = func() *pgtype.Map { m := pgtype.NewMap(); support.RegisterNulls(m); return m }
}

func TestNullElementsInNestedAndUnionArrays(t *testing.T) {
	m := newCodecMap()
	matrix, err := m.Encode(pgtype.Int4ArrayOID, pgtype.TextFormatCode, [][]*int32{{nil}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	var fixed GetArraysRow
	if err := m.Scan(pgtype.Int4ArrayOID, pgtype.TextFormatCode, matrix, &fixed.Matrix); err != nil {
		t.Fatal(err)
	}
	if fixed.Matrix.String() != "{{NULL}}" || fixed.Matrix.At(1, 1).Valid {
		t.Fatal(fixed.Matrix)
	}
	encoded, err := m.Encode(pgtype.Int4ArrayOID, pgtype.BinaryFormatCode, [][]*int32{{nil}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	db := &arrayDB{row: codecRow{mapping: m, data: [][]byte{encoded}}}
	id := pgsid.Null[int32]{V: 1, Valid: true}
	row, err := New(pgsidtest.Connection(db, pgsid.Settings{})).ReturnFlexible(context.Background(), ReturnFlexibleParams{Flexible: flat(e(1)), Id: id})
	flexible, ok := row.Flexible.(pgsid.Array2[int32])
	if err != nil || !ok || flexible.String() != "{{NULL}}" {
		t.Fatalf("%#v: %v", row, err)
	}
	db.row = codecRow{mapping: m, data: [][]byte{nil}}
	optional, err := New(pgsidtest.Connection(db, pgsid.Settings{})).OptionalFlexible(context.Background())
	if err != nil || optional.OptionalFlexible.Valid {
		t.Fatalf("SQL NULL read as %#v, %v", optional, err)
	}
}
