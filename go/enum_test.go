package pgsid_test

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	pgsid "github.com/racinette/pgsid/go"
)

const zeroMood = "pgsid: the zero value of public.mood is none of its labels"

func TestEnums(t *testing.T) {
	expect(t, []string{sad.String(), happy.String(), mood{}.String(), fmt.Sprint(happy)}, []string{"sad", "happy", "", "happy"})
	expect(t, []bool{sad.IsValid(), mood{}.IsValid(), sad == happy, sad.Equal(sad), sad.Equal(happy)}, []bool{true, false, false, true, false})
	expect(t, []int{sad.Compare(happy), happy.Compare(sad), sad.Compare(sad), mood{}.Compare(sad), sad.Compare(mood{}), mood{}.Compare(mood{})}, []int{-1, 1, 0, -1, 1, 0})
	expect(t, []string{sad.Key(), happy.Key(), mood{}.Key()}, []string{"sad", "happy", "\x00"})
	sorted := []mood{happy, sad, happy, {}}
	slices.SortFunc(sorted, mood.Compare)
	expect(t, sorted, []mood{{}, sad, happy, happy})
	expect(t, pgsid.MustParseEnum[mood]("happy"), happy)
	for _, text := range []string{"glad", "", "Sad", " sad"} {
		value, err := pgsid.ParseEnum[mood](text)
		expect(t, value, mood{})
		if !strings.HasSuffix(fmt.Sprint(err), "(SQLSTATE 22P02)") {
			t.Fatalf("%q: %v", text, err)
		}
	}
	_, err := pgsid.ParseEnum[mood]("sad\x00happy")
	expect(t, fmt.Sprint(err), `invalid byte sequence for encoding "UTF8": 0x00 (SQLSTATE 22021)`)
	func() {
		defer func() { expect(t, fmt.Sprint(recover()), `invalid input value for enum mood: "glad" (SQLSTATE 22P02)`) }()
		pgsid.MustParseEnum[mood]("glad")
	}()
}

func TestEnumsInJSON(t *testing.T) {
	type held struct {
		Mood mood
		By   map[mood]int
	}
	written, err := json.Marshal(held{Mood: happy, By: map[mood]int{sad: 1}})
	expect(t, err, nil)
	expect(t, string(written), `{"Mood":"happy","By":{"sad":1}}`)
	var read held
	expect(t, json.Unmarshal(written, &read), nil)
	expect(t, read, held{Mood: happy, By: map[mood]int{sad: 1}})
	_, err = json.Marshal(held{})
	expect(t, strings.HasSuffix(fmt.Sprint(err), zeroMood), true)
	expect(t, fmt.Sprint(json.Unmarshal([]byte(`"glad"`), &read.Mood)), `invalid input value for enum mood: "glad" (SQLSTATE 22P02)`)
	expect(t, read.Mood, happy)
}

func TestEnumsOfAConnection(t *testing.T) {
	m := arrayMap(arraySettings())
	m.TryWrapScanPlanFuncs = append([]pgtype.TryWrapScanPlanFunc{scanNull}, m.TryWrapScanPlanFuncs...)
	kind := &pgtype.Type{Name: "mood", OID: 90020, Codec: pgtype.TextCodec{}}
	m.RegisterType(kind)
	m.RegisterType(&pgtype.Type{Name: "_mood", OID: 90021, Codec: pgsid.ArrayCodec(m, kind, kind.OID, ",")})
	const later = `"glad" is not among the labels public.mood had when this code was generated, which must be generated again`
	for _, format := range []int16{pgtype.TextFormatCode, pgtype.BinaryFormatCode} {
		sent, err := m.Encode(kind.OID, format, happy, nil)
		expect(t, err, nil)
		expect(t, string(sent), "happy")
		var read mood
		expect(t, m.Scan(kind.OID, format, sent, &read), nil)
		expect(t, read, happy)
		var null pgsid.Null[mood]
		expect(t, m.Scan(kind.OID, format, sent, &null), nil)
		expect(t, null, given(happy))
		expect(t, m.Scan(kind.OID, format, nil, &null), nil)
		expect(t, null, pgsid.Null[mood]{})
		if err := m.Scan(kind.OID, format, nil, &read); err == nil {
			t.Fatal("a NULL was read")
		}
		if err := m.Scan(kind.OID, format, []byte("glad"), &read); err == nil || !strings.Contains(err.Error(), later) {
			t.Fatal(err)
		}
		if _, err := m.Encode(kind.OID, format, mood{}, nil); err == nil || !strings.Contains(err.Error(), zeroMood) {
			t.Fatal(err)
		}
	}
	// A label the type was given since fails the read of the array that holds it.
	var moods pgsid.Array1[mood]
	if err := m.Scan(90021, pgtype.TextFormatCode, []byte("{sad,NULL,glad}"), &moods); err == nil || !strings.Contains(err.Error(), later) {
		t.Fatal(err)
	}
	expect(t, m.Scan(90021, pgtype.TextFormatCode, []byte("{sad,NULL}"), &moods), nil)
	expect(t, moods.String(), "{sad,NULL}")
}
