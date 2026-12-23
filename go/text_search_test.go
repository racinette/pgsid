package pgsid_test

import (
	"encoding/json"
	"fmt"
	"reflect"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	pgsid "github.com/racinette/pgsid/go"
)

const tsqueryOID, tsqueryArrayOID = 3615, 3645

func encoded(encoding pgsid.ServerEncoding) pgsid.Settings {
	return pgsid.Settings{ServerEncoding: pgsid.Null[pgsid.ServerEncoding]{V: encoding, Valid: true}}
}

var utf8Settings = encoded(pgsid.ServerEncodingUTF8)

func vector(text string) pgsid.Tsvector { return pgsid.MustParseTsvector(utf8Settings, text) }
func query(text string) pgsid.Tsquery   { return pgsid.MustParseTsquery(utf8Settings, text) }

// panicked is what a call panics with, as text.
func panicked(call func()) (message string) {
	defer func() { message = fmt.Sprint(recover()) }()
	call()
	return ""
}

func TestVectorIsReadAsItsInputReadsIt(t *testing.T) {
	for _, c := range [][2]string{
		{"b a a:3 a:1A c:2B,5", "'a':1A,3 'b' 'c':2B,5"},
		{"a:1A a:1B a:2", "'a':1A,2"},
		{"a:16384", "'a':16383"},
		{"", ""},
		{`'a b':1 'it''s' c\:d`, "'a b':1 'c:d' 'it''s'"},
		{"é:1", "'é':1"},
	} {
		if value := vector(c[0]); value.String() != c[1] || value.Key() != c[1] {
			t.Errorf("%s is %s", c[0], value)
		}
	}
	for _, encoding := range []pgsid.ServerEncoding{pgsid.ServerEncodingUTF8, pgsid.ServerEncodingLATIN1, pgsid.ServerEncodingSQLASCII} {
		for text, message := range map[string]string{
			"a:0":                     `42601 wrong position info in tsvector: "a:0"`,
			strings.Repeat("x", 2047): "54000 word is too long (2047 bytes, max 2046 bytes)",
		} {
			_, err := pgsid.ParseTsvector(encoded(encoding), text)
			if refused, ok := err.(*pgsid.SQLError); !ok || refused.SQLState()+" "+refused.Message() != message {
				t.Errorf("%v under %v", err, encoding)
			}
		}
		if pgsid.MustParseTsvector(encoded(encoding), strings.Repeat("x", 2046)).Len() != 1 {
			t.Error("a word of the greatest length")
		}
	}
	var zero pgsid.Tsvector
	if zero.String() != "" || zero.Len() != 0 || !zero.Equal(vector("")) {
		t.Error("the zero value is the empty vector")
	}
}

func TestVectorGivesItsLexemes(t *testing.T) {
	var read []string
	for _, lexeme := range vector("b a:3,1A c:2B,5C").Lexemes() {
		text := lexeme.Text()
		for _, at := range lexeme.Positions() {
			text += fmt.Sprintf(" %d%s", at.Position(), at.Weight())
		}
		read = append(read, text)
	}
	if want := []string{"a 1A 3D", "b", "c 2B 5C"}; !reflect.DeepEqual(read, want) {
		t.Error(read)
	}
}

func TestVectorsCompareAsTheServerHasIt(t *testing.T) {
	for _, c := range []struct {
		left, right string
		order       int
	}{{"a", "b", -1}, {"ab", "b", 1}, {"a", "a:1", -1}, {"a:1", "a:2", 1}, {"a:1", "a:1D", 0}} {
		left, right := vector(c.left), vector(c.right)
		if left.Compare(right) != c.order || right.Compare(left) != -c.order || left.Equal(right) != (c.order == 0) || (left.Key() == right.Key()) != (c.order == 0) {
			t.Errorf("%s compares with %s as %d", left, right, left.Compare(right))
		}
	}
	message := panicked(func() { vector("a").Equal(pgsid.MustParseTsvector(encoded(pgsid.ServerEncodingLATIN1), "a")) })
	if !strings.Contains(message, "two server encodings, UTF8 and LATIN1") {
		t.Error(message)
	}
}

func TestTheEncodingDecidesTextBeyondASCII(t *testing.T) {
	waits := "(waits on serverEncoding)"
	latin1 := encoded(pgsid.ServerEncodingLATIN1)
	for _, settings := range []pgsid.Settings{latin1, encoded(pgsid.ServerEncodingSQLASCII), {}} {
		text := "é"
		if !settings.ServerEncoding.Valid {
			text = "a"
		}
		for _, message := range []string{
			panicked(func() { pgsid.ParseTsvector(settings, text) }),
			panicked(func() { pgsid.ParseTsquery(settings, text) }),
		} {
			if !strings.HasSuffix(message, waits) {
				t.Error(message)
			}
		}
	}
	// The C library's reading of a long number waits on no setting.
	for _, settings := range []pgsid.Settings{utf8Settings, latin1} {
		message := panicked(func() { pgsid.ParseTsvector(settings, "a:99999999999") })
		if !strings.Contains(message, "C library") || strings.Contains(message, "waits") {
			t.Error(message)
		}
	}
	for state, err := range map[string]error{
		"22P05": func() error { _, err := pgsid.ParseTsvector(latin1, "€:1"); return err }(),
		"22021": func() error { _, err := pgsid.ParseTsquery(utf8Settings, "a\x00"); return err }(),
	} {
		if refused, ok := err.(*pgsid.SQLError); !ok || refused.SQLState() != state {
			t.Error(err)
		}
	}
}

func TestQueryGivesItsTree(t *testing.T) {
	if _, ok := query("").Root(); ok {
		t.Error("the empty query has a root")
	}
	value := query("a:AB* & !(b <3> c)")
	if value.String() != "'a':*AB & !( 'b' <3> 'c' )" {
		t.Error(value)
	}
	root, _ := value.Root()
	term, not := root.Left(), root.Right()
	phrase := not.Operand()
	if root.Kind() != pgsid.TsqueryAnd || term.Text() != "a" || !term.Prefix() || !reflect.DeepEqual(term.Weights(), []pgsid.TsWeight{pgsid.TsWeightA, pgsid.TsWeightB}) ||
		not.Kind() != pgsid.TsqueryNot || phrase.Kind() != pgsid.TsqueryPhrase || phrase.Distance() != 3 ||
		phrase.Left().Text() != "b" || phrase.Right().Text() != "c" || phrase.Left().Weights() != nil || phrase.Left().Prefix() {
		t.Errorf("the tree of %s", value)
	}
	if message := panicked(func() { root.Text() }); message != "pgsid: a tsquery's and node has no Text" {
		t.Error(message)
	}
	for text, message := range map[string]string{
		"a &":           `42601 no operand in tsquery: "a &"`,
		"a b":           `42601 syntax error in tsquery: "a b"`,
		"a <16385> b":   "22023 distance in phrase operator must be an integer value between zero and 16384 inclusive",
		"a & (b | c":    `42601 syntax error in tsquery: "a & (b | c"`,
		"a & b & c & (": `42601 syntax error in tsquery: "a & b & c & ("`,
	} {
		_, err := pgsid.ParseTsquery(utf8Settings, text)
		if refused, ok := err.(*pgsid.SQLError); !ok {
			t.Error(err)
		} else if got := refused.SQLState() + " " + refused.Message(); got != message && !strings.HasPrefix(got, "42601 no operand") {
			t.Error(got)
		}
	}
}

func TestQueriesAreIdenticalAsTrees(t *testing.T) {
	cases := []string{"a", "a:A", "a:B", "a:*", "a:ABCD", "a & (b & c)", "(a & b) & c", "a <-> b", "a <2> b", "b <-> a"}
	for _, left := range cases {
		for _, right := range cases {
			if query(left).IsIdentical(query(right)) != (left == right) {
				t.Errorf("%s and %s", left, right)
			}
		}
	}
	if !query("a <-> b").IsIdentical(query("a <1> b")) || query("a & (b & c)").String() != query("(a & b) & c").String() {
		t.Error("the text and the tree")
	}
}

// A query whose text the server would read as another tree is sent with the parentheses it needs, one
// received in the binary format too.
func TestAQueryIsSentAsItsTree(t *testing.T) {
	m := pgtype.NewMap()
	pgsid.RegisterCodecs(m)
	made := query("a & (b & c) | !(a <-> (b <-> c))")
	const want = "'a' & ( 'b' & 'c' ) | !( 'a' <-> ( 'b' <-> 'c' ) )"
	const tsquery = 3615
	known, ok := m.TypeForOID(tsquery)
	if !ok {
		t.Fatal("tsquery is not registered")
	}
	raw, err := known.Codec.PlanEncode(m, tsquery, pgtype.BinaryFormatCode, made).Encode(made, nil)
	if err != nil {
		t.Fatal(err)
	}
	var read pgsid.Tsquery
	if err := known.Codec.PlanScan(m, tsquery, pgtype.BinaryFormatCode, &read).Scan(raw, &read); err != nil {
		t.Fatal(err)
	}
	for _, value := range []pgsid.Tsquery{made, read} {
		sent, err := m.Encode(tsquery, pgtype.TextFormatCode, value, nil)
		held, _ := value.Value()
		if err != nil || string(sent) != want || held != want || value.String() == want {
			t.Errorf("%s is sent as %q, %v, %v", value, sent, held, err)
		}
	}
	if !query("a").IsIdentical(pgsid.MustParseTsquery(encoded(pgsid.ServerEncodingLATIN1), "a")) {
		t.Error("the encoding tells two trees apart")
	}
}

// Bytes no server sends are sent back as they came, so sending reads nothing of them.
func TestAReadValueIsSentBackUnread(t *testing.T) {
	m := pgtype.NewMap()
	pgsid.RegisterCodecs(m)
	raw := []byte("no 'text search value")
	for _, format := range []int16{pgtype.BinaryFormatCode, pgtype.TextFormatCode} {
		var read pgsid.Tsvector
		if err := m.Scan(pgtype.TSVectorOID, format, raw, &read); err != nil {
			t.Fatal(err)
		}
		if sent, err := m.Encode(pgtype.TSVectorOID, format, read, nil); err != nil || string(sent) != string(raw) {
			t.Errorf("sent back as %q, %v", sent, err)
		}
		for range 2 {
			if message := panicked(func() { read.Len() }); message != "pgsid: the server sent an invalid tsvector" {
				t.Error(message)
			}
		}
		other := pgtype.BinaryFormatCode + pgtype.TextFormatCode - format
		if format == pgtype.TextFormatCode {
			if _, err := m.Encode(pgtype.TSVectorOID, int16(other), read, nil); err == nil {
				t.Error("text that is no vector has a binary form")
			}
		}
	}
	var read pgsid.Tsquery
	if err := m.Scan(tsqueryOID, pgtype.TextFormatCode, raw, &read); err != nil {
		t.Fatal(err)
	}
	if sent, err := m.Encode(tsqueryOID, pgtype.TextFormatCode, read, nil); err != nil || string(sent) != string(raw) || read.String() != string(raw) {
		t.Errorf("sent back as %q, %v", sent, err)
	}
	if message := panicked(func() { read.Root() }); message != "pgsid: the server sent an invalid tsquery" {
		t.Error(message)
	}
}

func TestAValueCarriesTheEncodingOfItsConnection(t *testing.T) {
	// An array's codec, made before the settings are given, reads by them all the same.
	for _, settings := range []pgsid.Settings{utf8Settings, encoded(pgsid.ServerEncodingLATIN1), {}} {
		m := pgtype.NewMap()
		pgsid.RegisterCodecs(m)
		pgsid.RegisterSettings(m, settings)
		pgsid.RegisterCodecs(m)
		source, _ := m.Encode(pgtype.TSVectorOID, pgtype.BinaryFormatCode, vector("'é':1 'a':2A"), nil)
		check := func(printed, want string, open func() int, back []byte, sent []byte) {
			t.Helper()
			if printed != want || string(back) != string(sent) {
				t.Errorf("read as %s, sent back as %q", printed, back)
			}
			message := panicked(func() {
				if open() != 2 {
					t.Error("the parts")
				}
			})
			if settings.ServerEncoding.Valid && settings.ServerEncoding.V == pgsid.ServerEncodingUTF8 {
				if message != "<nil>" {
					t.Error(message)
				}
			} else if !strings.HasSuffix(message, "(waits on serverEncoding)") {
				t.Error(message)
			}
		}
		var read pgsid.Tsvector
		if err := m.Scan(pgtype.TSVectorOID, pgtype.BinaryFormatCode, source, &read); err != nil {
			t.Fatal(err)
		}
		back, _ := m.Encode(pgtype.TSVectorOID, pgtype.BinaryFormatCode, read, nil)
		check(read.String(), "'a':2A 'é':1", read.Len, back, source)
		var inArray []pgsid.Tsvector
		text := []byte(`{'a':2A 'é':1}`)
		if err := m.Scan(pgtype.TSVectorArrayOID, pgtype.TextFormatCode, text, &inArray); err != nil {
			t.Fatal(err)
		}
		back, _ = m.Encode(pgtype.TSVectorArrayOID, pgtype.TextFormatCode, inArray, nil)
		check(inArray[0].String(), "'a':2A 'é':1", inArray[0].Len, back, text)
		var queries []pgsid.Tsquery
		text = []byte(`{'a' & 'é'}`)
		if err := m.Scan(tsqueryArrayOID, pgtype.TextFormatCode, text, &queries); err != nil {
			t.Fatal(err)
		}
		back, err := m.Encode(tsqueryArrayOID, m.FormatCodeForOID(tsqueryArrayOID), queries, nil)
		if err != nil {
			t.Error(err)
		}
		check(queries[0].String(), "'a' & 'é'", func() int {
			root, _ := queries[0].Root()
			return len(root.Left().Text() + root.Right().Text()[:1])
		}, back, text)
		// Read from text, a vector has the binary form the server would send for it.
		if sent, err := m.Encode(pgtype.TSVectorOID, pgtype.BinaryFormatCode, inArray[0], nil); err != nil || string(sent) != string(source) {
			t.Errorf("%x, %v", sent, err)
		}
	}
}

func TestTextSearchWithoutTheCodecs(t *testing.T) {
	m := pgtype.NewMap()
	var read pgsid.Tsvector
	if err := m.Scan(pgtype.TSVectorOID, pgtype.TextFormatCode, []byte("'a':1"), &read); err != nil || read.String() != "'a':1" {
		t.Error(read, err)
	}
	for _, value := range []any{vector("a:1"), query("a:A")} {
		if _, err := json.Marshal(value); err != nil {
			t.Error(err)
		}
	}
	if sent, err := m.Encode(pgtype.TSVectorOID, pgtype.TextFormatCode, vector("a:1"), nil); err != nil || string(sent) != "'a':1" {
		t.Errorf("%q, %v", sent, err)
	}
	if text, _ := json.Marshal(vector("a:1")); string(text) != `"'a':1"` {
		t.Error(string(text))
	}
}
