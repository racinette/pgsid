package documents

import (
	"context"
	"encoding/json"
	"errors"
	"example.com/pgsidtest"
	"reflect"
	"strings"
	"sync"
	"testing"

	support "example.com/pgsid-validation/generated/queries/pgsid/pgx"
	"example.com/pgsid-validation/generated/schema/jsonschemas"
	"example.com/pgsid-validation/generated/schema/jsonschemas/jsonvalues"
	validation "example.com/pgsid-validation/generated/schema/jsonschemas/pgsid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	pgsid "github.com/racinette/pgsid/go"
	"github.com/santhosh-tekuri/jsonschema/v6"
)

const valid = `{"id":9007199254740992,"name":"alice","flags":["active"],"node":{"id":2,"next":{"id":3}},"mode":"b"}`

type fakeRows struct {
	pgx.Rows
	format int16
	values [][]byte
	oids   []uint32
	batch  [][][]byte
	index  int
	closed bool
	err    error
}

func (r *fakeRows) Conn() *pgx.Conn { return nil }
func (r *fakeRows) FieldDescriptions() []pgconn.FieldDescription {
	fields := make([]pgconn.FieldDescription, len(r.oids))
	for i, oid := range r.oids {
		fields[i].DataTypeOID = oid
	}
	return fields
}
func (r *fakeRows) Scan(dest ...any) error {
	if r.err != nil {
		return r.err
	}
	if len(dest) == 1 {
		if scanner, ok := dest[0].(pgx.RowScanner); ok {
			return scanner.ScanRow(r)
		}
	}
	if len(dest) != len(r.values) {
		return errors.New("wrong scan arity")
	}
	m := pgtype.NewMap()
	pgsid.RegisterCodecs(m)
	base, _ := m.TypeForOID(pgtype.JSONBOID)
	m.RegisterType(&pgtype.Type{Name: "public.json_domain", OID: 90000, Codec: base.Codec})
	for i, target := range dest {
		if err := m.Scan(r.oids[i], r.format, r.values[i], target); err != nil {
			return err
		}
	}
	return nil
}
func (r *fakeRows) Next() bool {
	if r.index == len(r.batch) {
		r.Close()
		return false
	}
	r.values = r.batch[r.index]
	r.index++
	return true
}
func (r *fakeRows) Close()     { r.closed = true }
func (r *fakeRows) Err() error { return r.err }

type fakeDB struct{ rows *fakeRows }

func (d *fakeDB) QueryRow(context.Context, string, ...any) pgx.Row        { return d.rows }
func (d *fakeDB) Query(context.Context, string, ...any) (pgx.Rows, error) { return d.rows, nil }
func (d *fakeDB) Exec(context.Context, string, ...any) (pgconn.CommandTag, error) {
	panic("unexpected exec")
}

func document(values ...string) *fakeRows {
	row := &fakeRows{oids: make([]uint32, len(values)), values: make([][]byte, len(values))}
	for i, value := range values {
		row.oids[i] = pgtype.JSONBOID
		row.values[i] = []byte(value)
	}
	return row
}
func getDocument(payload string) *fakeRows {
	r := document(payload, `{"id":2}`, `{}`, valid, "null", "")
	r.values[5] = nil
	return r
}
func detail(t *testing.T, err error, query, column string) *jsonschema.ValidationError {
	t.Helper()
	var context *support.QueryValidationError
	var issue *jsonschema.ValidationError
	if !errors.As(err, &context) || context.Query != query || context.Column != column || !errors.As(err, &issue) {
		t.Fatalf("missing structured error for %s.%s: %v", query, column, err)
	}
	if !strings.Contains(err.Error(), query+"."+column) {
		t.Fatal(err)
	}
	return issue
}

// read decodes a JSON column's document, through the pointer or null struct a nullable column holds
// it in, and returns what the document's Value returns.
func read(t *testing.T, field any) (any, error) {
	t.Helper()
	value := reflect.ValueOf(field)
	if value.Kind() == reflect.Pointer {
		if value.IsNil() {
			t.Fatal("the document is SQL NULL")
		}
		value = value.Elem()
	}
	if valid := value.FieldByName("Valid"); valid.IsValid() {
		if !valid.Bool() {
			t.Fatal("the document is SQL NULL")
		}
		value = value.FieldByName("V")
	}
	result := value.MethodByName("Value").Call(nil)
	err, _ := result[1].Interface().(error)
	return result[0].Interface(), err
}

// Documents are checked against their schema when read, not when scanned.
func TestValidationWhenRead(t *testing.T) {
	cases := []struct{ name, payload, keyword string }{
		{"required", `{}`, "required"},
		{"unknown", strings.Replace(valid, `"mode":"b"`, `"mode":"b","surprise":1`, 1), "additionalProperties"},
		{"nested", strings.Replace(valid, `"id":3`, `"id":0`, 1), "minimum"},
		{"pattern", strings.Replace(valid, `"alice"`, `"ab"`, 1), "pattern"},
		{"unique", strings.Replace(valid, `["active"]`, `["active","active"]`, 1), "uniqueItems"},
		{"contains", strings.Replace(valid, `["active"]`, `["inactive"]`, 1), "contains"},
		{"conditional", strings.Replace(valid, `"mode":"b"`, `"mode":"a"`, 1), "required"},
		{"precision", strings.Replace(valid, "9007199254740992", "9007199254740993", 1), "maximum"},
		{"json null", "null", "type"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			row, err := New(pgsidtest.Connection(&fakeDB{getDocument(c.payload)}, pgsid.Settings{})).GetDocument(context.Background())
			if err != nil {
				t.Fatal(err)
			}
			_, err = read(t, row.Payload)
			issue := detail(t, err, "GetDocument", "payload")
			output, _ := json.Marshal(issue.BasicOutput())
			if !strings.Contains(string(output), c.keyword) {
				t.Fatalf("missing keyword %s: %s", c.keyword, output)
			}
			if c.name == "nested" && !strings.Contains(string(output), "/node/next/id") {
				t.Fatal(string(output))
			}
		})
	}
}

func TestSuccessfulDecodingOptOutAndDefaults(t *testing.T) {
	row, err := New(pgsidtest.Connection(&fakeDB{getDocument(valid)}, pgsid.Settings{})).GetDocument(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	payload, err := read(t, row.Payload)
	if err != nil {
		t.Fatal(err)
	}
	unchecked, err := read(t, row.Unchecked)
	if err != nil {
		t.Fatal(err)
	}
	if payload.(jsonschemas.Document).Id != 9007199254740992 || unchecked.(jsonschemas.Document).Id != 0 {
		t.Fatalf("wrong row: %+v", row)
	}
	data, err := json.Marshal(row.Payload)
	if err != nil || strings.Contains(string(data), `"count"`) {
		t.Fatalf("default mutated payload: %s %v", data, err)
	}
	r := getDocument(valid)
	r.values[2] = []byte(strings.Replace(valid, `"mode":"b"`, `"mode":"b","extraKey":true`, 1))
	row, err = New(pgsidtest.Connection(&fakeDB{r}, pgsid.Settings{})).GetDocument(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := read(t, row.Unchecked); err != nil {
		t.Fatal(err)
	}
	r = getDocument(valid)
	r.values[3] = []byte(`{}`)
	if row, err = New(pgsidtest.Connection(&fakeDB{r}, pgsid.Settings{})).GetDocument(context.Background()); err != nil {
		t.Fatal(err)
	}
	_, err = read(t, row.Forced)
	detail(t, err, "GetDocument", "forced")
}

func TestSQLNullAndJSONNull(t *testing.T) {
	for _, maybe := range [][]byte{nil, []byte("null"), []byte(`{"value":0}`)} {
		r := getDocument(valid)
		r.values[4] = maybe
		row, err := New(pgsidtest.Connection(&fakeDB{r}, pgsid.Settings{})).GetDocument(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		v := reflect.ValueOf(row.Maybe)
		present := v.Kind() == reflect.Pointer && !v.IsNil()
		if v.Kind() == reflect.Struct {
			present = v.FieldByName("Valid").Bool()
		}
		if present != (maybe != nil) {
			t.Fatalf("SQL and JSON null conflated: %+v", row.Maybe)
		}
		if present {
			if _, err := read(t, row.Maybe); err != nil {
				t.Fatal(err)
			}
		}
	}
	r := getDocument(valid)
	r.values[5] = []byte("null")
	row, err := New(pgsidtest.Connection(&fakeDB{r}, pgsid.Settings{})).GetDocument(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	_, err = read(t, row.Strict)
	detail(t, err, "GetDocument", "strict")
}

func TestProjectedAndReturningValidation(t *testing.T) {
	for _, node := range []string{`{}`, `{"id":2,"next":{"id":0}}`, `{"id":2,"surprise":true}`} {
		row, err := New(pgsidtest.Connection(&fakeDB{document(node)}, pgsid.Settings{})).GetNode(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		_, err = read(t, row.Node)
		detail(t, err, "GetNode", "node")
	}
	row, err := New(pgsidtest.Connection(&fakeDB{document(`{"id":2,"next":{"id":3}}`)}, pgsid.Settings{})).GetNode(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := read(t, row.Node); err != nil {
		t.Fatal(err)
	}
	params := UpdateDocumentParams{}
	if err := json.Unmarshal([]byte(valid), &params.Payload); err != nil {
		t.Fatal(err)
	}
	updated, err := New(pgsidtest.Connection(&fakeDB{document(`{}`)}, pgsid.Settings{})).UpdateDocument(context.Background(), params)
	if err != nil {
		t.Fatal(err)
	}
	_, err = read(t, updated.Payload)
	detail(t, err, "UpdateDocument", "payload")
	// A document sent is checked before the statement runs.
	if err := json.Unmarshal([]byte(`{}`), &params.Payload); err != nil {
		t.Fatal(err)
	}
	_, err = New(pgsidtest.Connection(&fakeDB{document(valid)}, pgsid.Settings{})).UpdateDocument(context.Background(), params)
	detail(t, err, "UpdateDocument", "payload")
	r := document("alice")
	r.oids[0] = pgtype.TextOID
	if _, err := New(pgsidtest.Connection(&fakeDB{r}, pgsid.Settings{})).GetName(context.Background()); err != nil {
		t.Fatal(err)
	}
}

func TestUnusualOutputAlias(t *testing.T) {
	row, err := New(pgsidtest.Connection(&fakeDB{document(`{}`)}, pgsid.Settings{})).GetPrototype(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	_, err = read(t, row.Proto)
	detail(t, err, "GetPrototype", "__proto__")
	if row, err = New(pgsidtest.Connection(&fakeDB{document(valid)}, pgsid.Settings{})).GetPrototype(context.Background()); err != nil {
		t.Fatal(err)
	}
	if _, err := read(t, row.Proto); err != nil {
		t.Fatal(err)
	}
}

func TestManyReadsLazilyClosesAndPreservesDriverErrors(t *testing.T) {
	r := document(valid)
	r.batch = [][][]byte{{[]byte(valid)}, {[]byte(`{}`)}}
	rows, err := New(pgsidtest.Connection(&fakeDB{r}, pgsid.Settings{})).ListDocuments(context.Background())
	if err != nil || len(rows) != 2 || !r.closed {
		t.Fatalf("batch read %d rows, closed %v: %v", len(rows), r.closed, err)
	}
	if _, err := read(t, rows[0].Payload); err != nil {
		t.Fatal(err)
	}
	_, err = read(t, rows[1].Payload)
	detail(t, err, "ListDocuments", "payload")
	for _, failure := range []error{pgx.ErrNoRows, context.Canceled} {
		r := getDocument(valid)
		r.err = failure
		_, err := New(pgsidtest.Connection(&fakeDB{r}, pgsid.Settings{})).GetDocument(context.Background())
		if !errors.Is(err, failure) {
			t.Fatalf("lost driver error: %v", err)
		}
	}
}

func TestScannerChecksWhenReadAndConcurrently(t *testing.T) {
	var wg sync.WaitGroup
	for i := 0; i < 32; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			var value pgsid.JSONB[jsonschemas.Document]
			scan := func(text string) error {
				rows := &fakeRows{values: [][]byte{[]byte(text)}, oids: []uint32{pgtype.JSONBOID}}
				return support.ScanTargets(support.ValidatedJSON(&value, "pgsid:///jsonschemas/Document.json#", "GetDocument", "payload")).ScanRow(rows)
			}
			if err := scan(`{}`); err != nil || value.String() != `{}` {
				t.Errorf("an invalid document was not kept as sent: %s %v", value.String(), err)
			}
			if _, err := value.Value(); err == nil {
				t.Error("an invalid document decoded")
			}
			if err := scan(valid); err != nil || value.String() != valid {
				t.Errorf("a valid document changed: %s %v", value.String(), err)
			}
			if _, err := value.Value(); err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
}

func TestMalformedJSONAndDecodeErrorsKeepContext(t *testing.T) {
	for _, payload := range []string{`{`, valid + ` {}`, strings.Replace(valid, `"mode":"b"`, `"mode":"b","count":100000000000000000000`, 1)} {
		row, err := New(pgsidtest.Connection(&fakeDB{getDocument(payload)}, pgsid.Settings{})).GetDocument(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		_, err = read(t, row.Payload)
		var issue *support.QueryValidationError
		if !errors.As(err, &issue) || issue.Query != "GetDocument" || issue.Column != "payload" {
			t.Fatalf("lost error context: %v", err)
		}
	}
}

func TestJSONCodecsFormatsAndDomains(t *testing.T) {
	for _, oid := range []uint32{pgtype.JSONOID, pgtype.JSONBOID, 90000} {
		for _, format := range []int16{pgx.TextFormatCode, pgx.BinaryFormatCode} {
			for _, value := range []string{`{"id":1}`, `{"id":0}`} {
				r := document(value)
				r.oids[0] = oid
				r.format = format
				if format == pgx.BinaryFormatCode && oid != pgtype.JSONOID {
					r.values[0] = append([]byte{1}, r.values[0]...)
				}
				row, err := New(pgsidtest.Connection(&fakeDB{r}, pgsid.Settings{})).GetNode(context.Background())
				if err != nil {
					t.Fatalf("codec %d format %d: %v", oid, format, err)
				}
				if _, err = read(t, row.Node); value == `{"id":1}` {
					if err != nil {
						t.Fatalf("codec %d format %d: %v", oid, format, err)
					}
				} else {
					detail(t, err, "GetNode", "node")
				}
			}
		}
	}
}

// checkedBefore is whether a document was checked against the Document schema, failing the test where it
// refuses it.
func checkedBefore(t *testing.T, value any) bool {
	t.Helper()
	before := true
	refused, known := pgsid.CheckJSONSchema(value, pgsid.JSONSchema{
		Key:      validation.SchemaKey("pgsid:///jsonschemas/Document.json#"),
		Validate: func([]byte) error { before = false; return nil },
	})
	if refused != nil || !known {
		t.Fatal(refused, known)
	}
	return before
}

func TestADocumentIsCheckedOnce(t *testing.T) {
	settings := pgsid.Settings{ServerEncoding: pgsid.Null[pgsid.ServerEncoding]{V: pgsid.ServerEncodingUTF8, Valid: true}}
	var given jsonschemas.Document
	if err := json.Unmarshal([]byte(valid), &given); err != nil {
		t.Fatal(err)
	}
	made := jsonvalues.MustNewDocumentJSONB(settings, given)
	if !checkedBefore(t, made) || checkedBefore(t, pgsid.MustNewJSONB(settings, given)) {
		t.Fatal("the schema's constructor alone checks the document")
	}
	if _, err := jsonvalues.NewDocumentJSON(settings, jsonschemas.Document{}); err == nil {
		t.Fatal("the constructor took a document the schema refuses")
	}
	// The query checks a value made without the schema, and the value keeps that it was.
	unchecked := pgsid.MustNewJSONB(settings, given)
	if _, err := New(pgsidtest.Connection(&fakeDB{document(valid)}, settings)).UpdateDocument(context.Background(), UpdateDocumentParams{Payload: unchecked}); err != nil {
		t.Fatal(err)
	}
	if !checkedBefore(t, unchecked) {
		t.Fatal("the document would be checked again")
	}
}
