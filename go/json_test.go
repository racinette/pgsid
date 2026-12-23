package pgsid_test

import (
	"encoding/json"
	"errors"
	"math"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	pgsid "github.com/racinette/pgsid/go"
)

func parsedJSONB(text string) pgsid.JSONB[any] { return pgsid.MustParseJSONB[any](utf8Settings, text) }

func refusedWith(t *testing.T, name string, err error, code string) {
	t.Helper()
	var refused *pgsid.SQLError
	if !errors.As(err, &refused) || refused.SQLState() != code {
		t.Errorf("%s: %v, want %s", name, err, code)
	}
}

// decidedBy is what a call that is not answered here panics with: the settings that would decide it.
func decidedBy(call func()) (reason string) {
	defer func() {
		if unanswered, ok := recover().(pgsid.UnansweredError); ok {
			reason = "unanswered " + strings.Join(unanswered.Settings, ",")
		}
	}()
	call()
	return "an answer"
}

func TestJSONTextIsKept(t *testing.T) {
	text := ` { "b" : 1.00, "a":[1 ,2], "b": 2 } `
	check(t, "json", pgsid.MustParseJSON[any](utf8Settings, text).String(), text)
	check(t, "jsonb", parsedJSONB(text).String(), `{"a": [1, 2], "b": 2}`)
	check(t, "null", pgsid.MustParseJSON[any](utf8Settings, " null ").IsIdentical(pgsid.MustParseJSON[any](utf8Settings, "null")), false)
	number := "12345678901234567890.123456789012345678901234567890"
	check(t, "number", parsedJSONB(number).String(), number)
	check(t, "made", pgsid.MustNewJSONB(utf8Settings, map[string]int{"b": 1, "aa": 2, "c": 3}).String(), `{"b": 1, "c": 3, "aa": 2}`)
	check(t, "html", pgsid.MustNewJSON(utf8Settings, "<&>\u2028").String(), "\"<&>\u2028\"")
	check(t, "replacement", pgsid.MustNewJSON(utf8Settings, "\ufffd").String(), "\"\ufffd\"")
	check(t, "backslash", pgsid.MustNewJSON(utf8Settings, `\u2028\ufffd`).String(), `"\\u2028\\ufffd"`)
	var zero pgsid.JSONB[any]
	check(t, "zero", zero.String(), "null")
}

func TestJSONBEquality(t *testing.T) {
	for _, pair := range [][2]string{{"1.0", "1.00"}, {`{"a":1.0}`, `{"a":1.00}`}, {"100.0", "1e2"}, {`{"a":1, "b":2}`, `{"b":2,"a":1}`}, {"0.0", "-0"}} {
		left, right := parsedJSONB(pair[0]), parsedJSONB(pair[1])
		check(t, pair[0], left.Equal(right) && left.Key() == right.Key(), true)
	}
	for _, pair := range [][2]string{{"[1,2]", "[1,3]"}, {"null", "1"}, {"[1]", "1"}, {`"1"`, "1"}} {
		left, right := parsedJSONB(pair[0]), parsedJSONB(pair[1])
		check(t, pair[0], left.Equal(right) || left.Key() == right.Key(), false)
	}
	check(t, "key", parsedJSONB("1.00").Key(), "1")
	check(t, "identical", parsedJSONB("1.0").IsIdentical(parsedJSONB("1.00")), false)
	latin1 := encoded(pgsid.ServerEncodingLATIN1)
	check(t, "two servers", decidedBy(func() { parsedJSONB("1").Equal(pgsid.MustParseJSONB[any](latin1, "1")) }), "unanswered ")
}

func TestJSONRefusals(t *testing.T) {
	for _, text := range []string{`{"a":1,}`, "", "NaN"} {
		_, err := pgsid.ParseJSON[any](utf8Settings, text)
		refusedWith(t, "json "+text, err, "22P02")
		_, err = pgsid.ParseJSONB[any](utf8Settings, text)
		refusedWith(t, "jsonb "+text, err, "22P02")
	}
	for text, code := range map[string]string{`"\u0000"`: "22P05", `"\ud83d"`: "22P02"} {
		pgsid.MustParseJSON[any](utf8Settings, text)
		_, err := pgsid.ParseJSONB[any](utf8Settings, text)
		refusedWith(t, text, err, code)
	}
	pgsid.MustNewJSON(utf8Settings, "\x00")
	_, err := pgsid.NewJSONB(utf8Settings, "\x00")
	refusedWith(t, "a NUL", err, "22P05")
	invalid := "\ufffd\xff"
	cycle := map[string]any{}
	cycle["self"] = cycle
	for name, value := range map[string]any{"NaN": math.NaN(), "infinity": []float64{math.Inf(1)}, "function": func() {}, "bytes": "\xff", "key": map[string]int{"\xff": 1}, "field": struct{ A *string }{&invalid}, "cycle": cycle} {
		_, err := pgsid.NewJSONB(utf8Settings, value)
		refusedWith(t, name, err, "22023")
		_, err = pgsid.NewJSON(utf8Settings, value)
		refusedWith(t, name, err, "22023")
	}
	check(t, "must", panicked(func() { pgsid.MustParseJSONB[any](utf8Settings, "{") }), "invalid input syntax for type json (SQLSTATE 22P02)")
}

func TestJSONEncodings(t *testing.T) {
	escape := `"\u00e9"`
	latin1, ascii := encoded(pgsid.ServerEncodingLATIN1), encoded(pgsid.ServerEncodingSQLASCII)
	check(t, "UTF8", pgsid.MustParseJSONB[any](utf8Settings, escape).String(), `"é"`)
	for _, settings := range []pgsid.Settings{{}, latin1, ascii} {
		check(t, "escape", decidedBy(func() { pgsid.ParseJSONB[any](settings, escape) }), "unanswered serverEncoding")
	}
	check(t, "raw", pgsid.MustParseJSONB[any](latin1, `"é"`).String(), `"é"`)
	check(t, "made", pgsid.MustNewJSONB(latin1, "é").String(), `"é"`)
	_, err := pgsid.NewJSON(latin1, "€")
	refusedWith(t, "json", err, "22P05")
	_, err = pgsid.NewJSONB(latin1, "€")
	refusedWith(t, "jsonb", err, "22P05")
	keys := map[string]int{"é": 1, "ab": 2}
	check(t, "keys", decidedBy(func() { pgsid.NewJSONB(latin1, keys) }), "unanswered serverEncoding")
	check(t, "SQL_ASCII keys", pgsid.MustNewJSONB(ascii, keys).String(), `{"ab": 2, "é": 1}`)
}

func TestJSONDepth(t *testing.T) {
	nested := func(depth int) string { return strings.Repeat("[", depth) + strings.Repeat("]", depth) }
	pgsid.MustParseJSON[any](utf8Settings, nested(500))
	parsedJSONB(nested(500))
	check(t, "json", decidedBy(func() { pgsid.ParseJSON[any](utf8Settings, nested(501)) }), "unanswered ")
	check(t, "jsonb", decidedBy(func() { parsedJSONB(nested(501)) }), "unanswered ")
}

func scannedJSON(t *testing.T, m *pgtype.Map, oid uint32, format int16, raw string, target any) {
	t.Helper()
	if err := m.Scan(oid, format, []byte(raw), target); err != nil {
		t.Fatal(err)
	}
}

func TestJSONWire(t *testing.T) {
	m := pgtype.NewMap()
	pgsid.RegisterCarriedSettings(m, encoded(pgsid.ServerEncodingLATIN1))
	pgsid.RegisterCodecs(m)
	encode := func(oid uint32, format int16, value any) string {
		sent, err := m.Encode(oid, format, value, nil)
		if err != nil {
			t.Fatal(err)
		}
		return string(sent)
	}
	var value pgsid.JSONB[any]
	scannedJSON(t, m, pgtype.JSONBOID, pgtype.BinaryFormatCode, "\x01{\"é\": 1, \"ab\": 2}", &value)
	check(t, "read", value.String(), `{"é": 1, "ab": 2}`)
	check(t, "text", encode(pgtype.JSONBOID, pgtype.TextFormatCode, value), `{"é": 1, "ab": 2}`)
	check(t, "binary", encode(pgtype.JSONBOID, pgtype.BinaryFormatCode, value), "\x01{\"é\": 1, \"ab\": 2}")
	check(t, "key", value.Key(), parsedJSONB(`{"é":1,"ab":2}`).Key())
	var kept pgsid.JSON[any]
	scannedJSON(t, m, pgtype.JSONOID, pgtype.BinaryFormatCode, " null ", &kept)
	check(t, "json", encode(pgtype.JSONOID, pgtype.BinaryFormatCode, kept), " null ")

	// An array is sent in the binary format, each element with its version byte.
	made := []pgsid.JSONB[any]{parsedJSONB("[1]"), {}}
	sent := encode(pgtype.JSONBArrayOID, pgtype.BinaryFormatCode, made)
	check(t, "elements", strings.HasSuffix(sent, "\x00\x00\x00\x04\x01[1]\x00\x00\x00\x05\x01null"), true)
	var read []pgsid.JSONB[any]
	scannedJSON(t, m, pgtype.JSONBArrayOID, pgtype.BinaryFormatCode, sent, &read)
	check(t, "array", len(read) == 2 && read[0].Key() == made[0].Key() && read[1].Key() == made[1].Key(), true)
}

func TestMalformedJSON(t *testing.T) {
	m := pgtype.NewMap()
	pgsid.RegisterCodecs(m)
	var value pgsid.JSONB[any]
	scannedJSON(t, m, pgtype.JSONBOID, pgtype.TextFormatCode, `{"a":`, &value)
	sent, err := m.Encode(pgtype.JSONBOID, pgtype.TextFormatCode, value, nil)
	check(t, "sent", string(sent), `{"a":`)
	if err != nil {
		t.Error(err)
	}
	if _, err := value.Value(); err == nil {
		t.Error("the malformed document was decoded")
	}
	other := parsedJSONB("1")
	for name, call := range map[string]func(){"Equal": func() { value.Equal(other) }, "Key": func() { value.Key() }, "check": func() { pgsid.WrapJSONB(value) }} {
		check(t, name, panicked(call), "pgsid: the server sent an invalid jsonb")
	}
}

func TestJSONInsideJSON(t *testing.T) {
	type row struct {
		Kept     pgsid.JSON[any]    `json:"kept"`
		Document pgsid.JSONB[[]int] `json:"document"`
	}
	var read row
	if err := json.Unmarshal([]byte(`{"kept": {"b":1.0,"a":2}, "document": [1, 2]}`), &read); err != nil {
		t.Fatal(err)
	}
	written, err := json.Marshal(read)
	if err != nil {
		t.Fatal(err)
	}
	check(t, "document", string(written), `{"kept":{"b":1.0,"a":2},"document":[1,2]}`)
	numbers, err := read.Document.Value()
	check(t, "value", err == nil && len(numbers) == 2, true)
}

func TestJSONSchemaIsCheckedOnce(t *testing.T) {
	validated := 0
	schema := pgsid.JSONSchema{Key: "object", Validate: func(document []byte) error {
		validated++
		if document[0] != '{' {
			return errors.New("no object")
		}
		return nil
	}}
	made, err := pgsid.NewSchemaJSONB(utf8Settings, map[string]int{"a": 1}, schema)
	for range 2 {
		if refused, known := pgsid.CheckJSONSchema(made, schema); err != nil || refused != nil || !known {
			t.Fatal(err, refused, known)
		}
	}
	check(t, "made", validated, 1)

	m := pgtype.NewMap()
	pgsid.RegisterCodecs(m)
	refusal := errors.New("the column refuses it")
	var read pgsid.JSONB[any]
	scannedJSON(t, m, pgtype.JSONBOID, pgtype.TextFormatCode, "1", &read)
	if err := pgsid.BindJSONSchema(&read, schema, func(error) error { return refusal }); err != nil {
		t.Fatal(err)
	}
	check(t, "read", validated, 1)
	for range 2 {
		if _, err := read.Value(); err != refusal {
			t.Error(err)
		}
	}
	if refused, _ := pgsid.CheckJSONSchema(read, schema); refused == nil {
		t.Error("the schema admitted the document")
	}
	check(t, "asked", validated, 2)
	if _, known := pgsid.CheckJSONSchema(1, schema); known {
		t.Error("an int was taken for a document")
	}
}
