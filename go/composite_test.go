package pgsid_test

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	pgsid "github.com/racinette/pgsid/go"
	"github.com/racinette/pgsid/go/checkruntime"
)

type document_held = pgsid.Composite[document]
type document struct{ document_held }

func (document) Composite_type() pgsid.CompositeType {
	return pgsid.CompositeTypeOf("public", "document", pgsid.FieldOf[pgsid.JSON[any]]("body"))
}

// A field of each kind of type a type modifier changes, and those a name's limit does.
type limited_held = pgsid.Composite[limited]
type limited struct{ limited_held }

func (limited) Composite_type() pgsid.CompositeType {
	text := pgsid.CollationDefault()
	return pgsid.CompositeTypeOf("app", "Limited",
		pgsid.FieldOf[string]("short").Text("varchar", text).Modified(4+3),
		pgsid.FieldOf[string]("code").Text("bpchar", text).Modified(4+3),
		pgsid.FieldOf[pgsid.Numeric]("amount").Modified(5<<16|2+4),
		pgsid.FieldOf[pgsid.Timestamp]("moment").Modified(0),
		pgsid.FieldOf[string]("label").Text("name", pgsid.CollationC()),
		pgsid.FieldOf[pgsid.Array1[string]]("shorts").Text("varchar", pgsid.CollationC()).Modified(4+3),
		pgsid.FieldOf[pgsid.Array1[string]]("labels").Text("name", pgsid.CollationC()),
		pgsid.FieldOf[pgsid.Array1[pgsid.Numeric]]("amounts").Modified(5<<16|2+4),
		pgsid.FieldOf[[]byte]("raw"),
	)
}

// Domains: one with a Go type of its own, and one whose values are of its base type; and a composite.
type held_held = pgsid.Composite[held]
type held struct{ held_held }

func (held) Composite_type() pgsid.CompositeType {
	return pgsid.CompositeTypeOf("app", "held",
		pgsid.FieldOf[domainText]("tag").Text("varchar", pgsid.CollationC()),
		pgsid.FieldOf[int32]("positive").Constrained(func(_ pgsid.Settings, value pgsid.Null[int32]) error {
			if value.Valid && value.V <= 0 {
				return pgsid.NewSQLError("23514", `value for domain positive violates check constraint "positive_check"`)
			}
			return nil
		}),
		pgsid.FieldOf[labelled]("inner"),
		pgsid.FieldOf[mood]("mood"),
	)
}

func compositeSettings() pgsid.Settings {
	settings := rangeSettings()
	settings.DefaultCollation = given(pgsid.DefaultCollationC)
	return settings
}

func limitedOf(text string) limited {
	return pgsid.MustComposite(pgsid.ParseComposite[limited](compositeSettings(), text))
}

func refusedAs(t *testing.T, err error, wants string) {
	t.Helper()
	if fmt.Sprint(err) != wants {
		t.Errorf("%v is not %s", err, wants)
	}
}

func TestCompositesInTheFormTheServerStores(t *testing.T) {
	stored := `(abc,"a  ",1.24,2024-01-01T00:00:01,abcdefgh,"{abc}","{abcdefgh,NULL}",{1.24},\\x01)`
	read := limitedOf(`("abc  ",a,1.235,"2024-01-01T00:00:00.6",abcdefghi,"{abc  }","{abcdefghi,NULL}",{1.235},"\\x01")`)
	expect(t, read.String(), limitedOf(stored).String())
	expect(t, pgsid.CompositeIsIdentical(read.limited_held, limitedOf(read.String()).limited_held), true)
	expect(t, pgsid.CompositeField[pgsid.Array1[string]](read.limited_held, 6).V.String(), "{abcdefgh,NULL}")
	made := pgsid.MustComposite(pgsid.NewComposite[limited](compositeSettings(),
		given("abc  "), given("a"), given(pgsid.MustParseNumeric("1.235")), given(pgsid.MustParseTimestamp("2024-01-01T00:00:00.6")), given("abcdefghi"),
		given(pgsid.MustNewTextArray1(compositeSettings(), nulls[string]("abc  "))), given(pgsid.MustNewTextArray1(compositeSettings(), nulls[string]("abcdefghi", nil))),
		given(pgsid.MustNewArray1(nulls[pgsid.Numeric](pgsid.MustParseNumeric("1.235")))), given([]byte{1})))
	expect(t, pgsid.CompositeIsIdentical(read.limited_held, made.limited_held), true)
	expect(t, pgsid.CompositeEqual(read.limited_held, made.limited_held), true)
	expect(t, pgsid.CompositeCompare(read.limited_held, made.limited_held), 0)
	expect(t, pgsid.CompositeKey(read.limited_held), pgsid.CompositeKey(made.limited_held))
	// What an accessor gives is the caller's to change.
	pgsid.CompositeField[[]byte](made.limited_held, 8).V[0] = 9
	expect(t, pgsid.CompositeIsIdentical(read.limited_held, made.limited_held), true)
	written, err := json.Marshal(struct{ Value limited }{read})
	if err != nil {
		t.Fatal(err)
	}
	expect(t, len(written) > 0 && written[10] == '(', true)
}

func TestRefusedComposites(t *testing.T) {
	parse := func(text string) error {
		_, err := pgsid.ParseComposite[limited](compositeSettings(), text)
		return err
	}
	refusedAs(t, parse("(abcd,,,,,,,,)"), "value too long for type character varying(3) (SQLSTATE 22001)")
	refusedAs(t, parse("(,abcd,1000,,,,,,)"), "value too long for type character(3) (SQLSTATE 22001)")
	refusedAs(t, parse("(,,1000,,,,,,)"), "numeric field overflow (SQLSTATE 22003)")
	refusedAs(t, parse("(,,,,,{abcd},,,)"), "value too long for type character varying(3) (SQLSTATE 22001)")
	refusedAs(t, parse("(,)"), "malformed record literal: \"(,)\" (SQLSTATE 22P02)")
	panics(t, "app.\"Limited\"", func() { _, _ = pgsid.ParseComposite[limited](pgsid.Settings{}, "(,,,,,,,,)") })

	make := func(tag pgsid.Null[domainText], positive pgsid.Null[int32], inner pgsid.Null[labelled], feeling pgsid.Null[mood]) error {
		_, err := pgsid.NewComposite[held](compositeSettings(), tag, positive, inner, feeling)
		return err
	}
	good := given(domainText("a"))
	refusedAs(t, make(pgsid.Null[domainText]{}, given(int32(-1)), pgsid.Null[labelled]{}, pgsid.Null[mood]{}), "domain tag does not allow null values (SQLSTATE 23502)")
	refusedAs(t, make(good, given(int32(-1)), pgsid.Null[labelled]{}, pgsid.Null[mood]{}), `value for domain positive violates check constraint "positive_check" (SQLSTATE 23514)`)
	refusedAs(t, make(good, pgsid.Null[int32]{}, pgsid.Null[labelled]{}, given(mood("odd"))), `invalid input value for enum mood: "odd" (SQLSTATE 22P02)`)
	refusedAs(t, make(good, given(int32(1)), given(labelled{}), given(mood("sad"))), "<nil>")
	// The zero value was not checked as it was made, and is where it becomes a part of another value.
	_, err := pgsid.NewArray1([]pgsid.Null[held]{given(held{})})
	refusedAs(t, err, "domain tag does not allow null values (SQLSTATE 23502)")
	expect(t, held{}.String(), "(,,,)")
	cells, ok := pgsid.CompositeCells(held{})
	expect(t, ok, true)
	expect(t, cells, []any{pgsid.Null[domainText]{}, pgsid.Null[int32]{}, pgsid.Null[labelled]{}, pgsid.Null[mood]{}})
}

func TestComparedComposites(t *testing.T) {
	make := func(name pgsid.Null[string], tags ...any) labelled_held {
		return newLabelled(name, given(textsC(tags...))).labelled_held
	}
	undecided := make(given("a"), "x")
	expect(t, pgsid.CompositeEqual(undecided, make(given("a"), "x")), true)
	expect(t, pgsid.CompositeEqual(make(pgsid.Null[string]{}), make(pgsid.Null[string]{})), true)
	expect(t, pgsid.CompositeEqual(make(pgsid.Null[string]{}), undecided), false)
	expect(t, pgsid.CompositeCompare(make(pgsid.Null[string]{}), undecided), 1)
	expect(t, pgsid.CompositeKey(make(given(`a"b`), "x")), `("a\"b","{\"x\"}")`)
	panics(t, "defaultCollation", func() { pgsid.CompositeCompare(undecided, make(given("b"))) })
	// An array keeps what it knows of the default collation where the composite is made under less.
	ordered := func(tag string) labelled_held {
		tags := pgsid.MustNewTextArray1(compositeSettings(), nulls[string](tag))
		return pgsid.MustComposite(pgsid.NewComposite[labelled](arraySettings(), pgsid.Null[string]{}, given(tags))).labelled_held
	}
	expect(t, pgsid.CompositeCompare(ordered("a"), ordered("b")), -1)
	settings := arraySettings()
	settings.ServerEncoding = given(pgsid.ServerEncodingLATIN1)
	other := pgsid.MustComposite(pgsid.NewComposite[labelled](settings, given("a"), pgsid.Null[pgsid.Array1[string]]{}))
	panics(t, "two server encodings", func() { pgsid.CompositeEqual(undecided, other.labelled_held) })
	panics(t, "two server encodings", func() {
		_, _ = pgsid.NewComposite[labelled](settings, given("a"), given(textsC("x")))
	})
}

func compositeMap(t *testing.T, fields ...string) *pgtype.Map {
	m := arrayMap(compositeSettings())
	oids := map[string]uint32{"name": pgtype.TextOID, "tags": pgtype.TextArrayOID, "more": pgtype.Int4OID}
	var held []pgtype.CompositeCodecField
	for _, name := range fields {
		known, _ := m.TypeForOID(oids[name])
		held = append(held, pgtype.CompositeCodecField{Name: name, Type: known})
	}
	m.RegisterType(&pgtype.Type{Name: "labelled", OID: 90010, Codec: pgsid.CompositeCodec(m, "public", "labelled", held)})
	return m
}

func TestExchangedComposites(t *testing.T) {
	m := compositeMap(t, "name", "tags")
	value := newLabelled(given("a, b"), given(textsC("x", nil)))
	for _, format := range []int16{pgtype.TextFormatCode, pgtype.BinaryFormatCode} {
		for _, value := range []labelled{value, {}, newLabelled(given(""), pgsid.Null[pgsid.Array1[string]]{})} {
			raw, err := m.Encode(90010, format, value, nil)
			if err != nil {
				t.Fatal(err)
			}
			var back labelled
			if err := m.Scan(90010, format, raw, &back); err != nil {
				t.Fatal(err)
			}
			expect(t, back.String(), value.String())
			expect(t, pgsid.CompositeIsIdentical(back.labelled_held, value.labelled_held), true)
			expect(t, pgsid.CompositeKey(back.labelled_held), pgsid.CompositeKey(value.labelled_held))
			expect(t, pgsid.CompositeCompare(back.labelled_held, value.labelled_held), 0)
		}
	}
	for raw, wants := range map[string]string{"": "", "(a,)": "(a,)"} {
		back := &value
		var sent []byte
		if raw != "" {
			sent = []byte(raw)
		}
		if err := m.Scan(90010, pgtype.TextFormatCode, sent, &back); err != nil {
			t.Fatal(err)
		}
		expect(t, back != nil, wants != "")
		if back != nil {
			expect(t, back.String(), wants)
		}
	}
	// The simple protocol has no type to plan by.
	raw, err := m.Encode(0, pgtype.TextFormatCode, value, nil)
	if err != nil {
		t.Fatal(err)
	}
	expect(t, string(raw), `("a, b","{""x"",NULL}")`)

	// The type has changed on the server since the code was generated.
	for _, fields := range [][]string{{"name"}, {"name", "tags", "more"}, {"tags", "name"}} {
		m := compositeMap(t, fields...)
		wants := fmt.Sprintf("pgsid: public.labelled has the fields (%s) on the server and (name, tags) in the code generated for it", strings.Join(fields, ", "))
		for _, format := range []int16{pgtype.TextFormatCode, pgtype.BinaryFormatCode} {
			_, err := m.Encode(90010, format, value, nil)
			expect(t, err != nil && strings.Contains(err.Error(), wants), true)
			var back labelled
			err = m.Scan(90010, format, []byte("(a,)"), &back)
			expect(t, err != nil && strings.Contains(err.Error(), wants), true)
		}
	}
	var back labelled
	good := append(append(append(word(2), word(pgtype.TextOID)...), word(1<<32-1)...), append(word(pgtype.TextArrayOID), word(1<<32-1)...)...)
	if err := m.Scan(90010, 1, good, &back); err != nil {
		t.Fatal(err)
	}
	for _, malformed := range [][]byte{{}, word(3), good[:12], good[:19], append(append([]byte{}, good...), 1), append(append(word(2), word(23)...), good[8:]...)} {
		if err := m.Scan(90010, 1, malformed, &back); err == nil {
			t.Errorf("%x was read", malformed)
		}
	}
	// Another type of the same fields.
	m.RegisterType(&pgtype.Type{Name: "other", OID: 90012, Codec: pgsid.CompositeCodec(m, "public", "other", nil)})
	if _, err := m.Encode(90012, 1, value, nil); err == nil {
		t.Error("a composite was sent as one of another type")
	}
}

func TestKeptFormsOfComposites(t *testing.T) {
	value := newLabelled(given("a"), pgsid.Null[pgsid.Array1[string]]{})
	made := 0
	form := func() (checkruntime.CompositeValue, bool) { made++; return checkruntime.CompositeValue{}, true }
	for range 2 {
		pgsid.CompositeForm(value, "maker", arraySettings(), form)
		pgsid.CompositeForm(labelled{}, "maker", arraySettings(), form)
	}
	expect(t, made, 3)
}
