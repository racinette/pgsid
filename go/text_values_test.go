package pgsid

import (
	"errors"
	"reflect"
	"strings"
	"testing"

	"github.com/racinette/pgsid/go/checkruntime"
)

func given[T any](value T) Null[T] { return Null[T]{V: value, Valid: true} }

func textSettings(encoding ServerEncoding) Settings {
	return Settings{
		ServerEncoding:   given(encoding),
		DefaultCollation: given(DefaultCollationC),
		DefaultCtype:     given(DefaultCtypeCUTF8),
	}
}

func recovered(call func()) (failure any) {
	defer func() { failure = recover() }()
	call()
	return nil
}

func TestTextValuesCarryTheEncodingAndACollation(t *testing.T) {
	settings := textSettings(ServerEncodingUTF8)
	german := MustNewCollation(CollationParts{Name: "de_DE.utf8", Deterministic: true})
	for _, c := range []struct {
		value, collated TextArgument
		collation       string
	}{
		{MustNewText(settings, "é "), MustNewTextWithCollation(settings, "é ", german), "default"},
		{MustNewVarchar(settings, "é "), MustNewVarcharWithCollation(settings, "é ", german), "default"},
		{MustNewBpchar(settings, "é "), MustNewBpcharWithCollation(settings, "é ", german), "default"},
		{MustNewName(settings, "é "), MustNewNameWithCollation(settings, "é ", german), "C"},
	} {
		if c.value.String() != "é " || c.value.Encoding() != ServerEncodingUTF8 || c.value.Collation().Name() != c.collation ||
			c.value.Collation().IsDefault() != (c.collation == "default") {
			t.Errorf("%T: %+v", c.value, c.value)
		}
		if order, ok := c.value.Collation().Order(); !ok || order != DefaultCollationC {
			t.Errorf("%T has the order %v, %v", c.value, order, ok)
		}
		if _, ok := c.value.Collation().RegexCharacterProfile(); ok != (c.collation == "C") {
			t.Errorf("%T has a profile the settings lack, or lacks its own", c.value)
		}
		if c.collated.Collation().Name() != "de_DE.utf8" {
			t.Errorf("%T: %+v", c.collated, c.collated)
		}
		if v := WrapTextValue(c.value); v.Kind != checkruntime.TextValueValue || v.Value != "é " {
			t.Errorf("%T is wrapped as %+v", c.value, v)
		}
		// Two text values are compared by a function, which reads the collation.
		if reflect.TypeOf(c.value).Comparable() {
			t.Errorf("%T is comparable", c.value)
		}
	}
}

func TestTheDefaultCollationGivenIsAsNoneGiven(t *testing.T) {
	known := textSettings(ServerEncodingUTF8)
	profile, _ := CollationC().RegexCharacterProfile()
	known.RegexCharacterProfile = given(profile)
	for _, settings := range []Settings{known, {ServerEncoding: given(ServerEncodingUTF8)}} {
		own := MustNewTextWithCollation(settings, "a", CollationDefault()).Collation()
		if !reflect.DeepEqual(own, MustNewText(settings, "a").Collation()) {
			t.Errorf("%+v", own)
		}
		if order, ok := own.Order(); ok != settings.DefaultCollation.Valid || order != settings.DefaultCollation.V {
			t.Error(order, ok)
		}
		if own, ok := own.RegexCharacterProfile(); ok != settings.RegexCharacterProfile.Valid || !reflect.DeepEqual(own, settings.RegexCharacterProfile.V) {
			t.Error(own, ok)
		}
	}
	// Only what it lacks is taken from the settings.
	own := MustNewNameWithCollation(known, "a", MustNewCollation(CollationParts{
		Name: "default", Default: true, Deterministic: true, CharacterType: given(DefaultCtypeC),
	})).Collation()
	if character, _ := own.CharacterType(); character != DefaultCtypeC {
		t.Error(character)
	}
	if order, _ := own.Order(); order != DefaultCollationC {
		t.Error(order)
	}
}

func TestTextValuesNeedWhatTheyRead(t *testing.T) {
	limit := func(call func()) []string {
		unanswered, ok := recovered(call).(UnansweredError)
		if !ok {
			t.Fatal("the constructor answered")
		}
		return unanswered.Settings
	}
	for _, settings := range []Settings{{}, {ServerEncoding: given(ServerEncoding(9))}} {
		for _, call := range []func(){
			func() { NewText(settings, "") }, func() { NewVarchar(settings, "a") },
			func() { NewBpchar(settings, "a\x00") }, func() { NewName(settings, "a") },
		} {
			if got := limit(call); !reflect.DeepEqual(got, []string{"serverEncoding"}) {
				t.Error(got)
			}
		}
	}
	settings := textSettings(ServerEncodingUTF8)
	if short := strings.Repeat("a", 26); MustNewName(settings, short).String() != short {
		t.Error("a name every server keeps is cut")
	}
	if got := limit(func() { NewName(settings, strings.Repeat("a", 100)) }); !reflect.DeepEqual(got, []string{"maxIdentifierBytes"}) {
		t.Error(got)
	}
	settings.MaxIdentifierBytes = given(MustNewMaxIdentifierBytes(5))
	if got := MustNewName(settings, "éééé").String(); got != "éé" {
		t.Error(got)
	}
	settings.ServerEncoding = given(ServerEncodingLATIN1)
	if got := MustNewName(settings, "éééééé").String(); got != "ééééé" {
		t.Error(got)
	}
	_, err := NewText(settings, "€")
	var refused *SQLError
	if !errors.As(err, &refused) || refused.SQLState() != "22P05" {
		t.Error(err)
	}
	if failure, ok := recovered(func() { MustNewText(settings, "€") }).(*SQLError); !ok || failure.SQLState() != "22P05" {
		t.Error("MustNewText panics with another value")
	}
}

func TestTextArgumentsOfOneCall(t *testing.T) {
	settings := textSettings(ServerEncodingUTF8)
	plain := MustNewText(settings, "a")
	c := MustNewVarcharWithCollation(settings, "a", CollationC())
	posix := MustNewBpcharWithCollation(settings, "a", CollationPOSIX())
	if encoding, ok := ArgumentEncoding("f", plain, c, posix); !ok || encoding != ServerEncodingUTF8 {
		t.Error(encoding, ok)
	}
	if _, ok := ArgumentEncoding("f"); ok {
		t.Error("no value has an encoding")
	}
	foreign := MustNewText(textSettings(ServerEncodingLATIN1), "a")
	unanswered, _ := recovered(func() { ArgumentEncoding("f", plain, c, foreign) }).(UnansweredError)
	if unanswered.Error() != "pgsid: f is unanswered: Its arguments are text of two encodings, UTF8 and LATIN1." {
		t.Error(unanswered)
	}
	if _, ok := recovered(func() { ArgumentEncoding("f", Text{}) }).(UnansweredError); !ok {
		t.Error("a value no constructor made has an encoding")
	}

	for _, values := range [][]TextArgument{{plain, c}, {c, plain}, {c, c, plain}, {MustNewName(settings, "a"), plain}} {
		if derived, ok := ArgumentCollation("string comparison", values...); !ok || derived.Name() != "C" {
			t.Error(derived, ok)
		}
	}
	if derived, _ := ArgumentCollation("string comparison", plain, plain); !derived.IsDefault() {
		t.Error(derived)
	}
	if _, ok := ArgumentCollation("string comparison"); ok {
		t.Error("no value has a collation")
	}
	for _, values := range [][]TextArgument{{c, posix}, {plain, c, posix}, {c, plain, posix}} {
		conflict, ok := recovered(func() { ArgumentCollation("string comparison", values...) }).(*SQLError)
		if !ok || conflict.SQLState() != "42P22" ||
			conflict.Message() != "could not determine which collation to use for string comparison" {
			t.Error(conflict)
		}
	}
}

func TestCollationParts(t *testing.T) {
	c := CollationC()
	if CollationOrder("lt", c) != DefaultCollationC || CollationCharacterType("upper", c) != DefaultCtypeC ||
		!CollationRegexCharacterProfile("~", c).Valid() {
		t.Error("C lacks a part")
	}
	bare := MustNewText(Settings{ServerEncoding: given(ServerEncodingUTF8)}, "a").Collation()
	german := MustNewCollation(CollationParts{Name: "de_DE.utf8", Deterministic: true})
	for _, part := range []struct {
		name, setting string
		read          func(Collation)
	}{
		{"order", "defaultCollation", func(c Collation) { CollationOrder("f", c) }},
		{"character type", "defaultCtype", func(c Collation) { CollationCharacterType("f", c) }},
		{"regex character profile", "regexCharacterProfile", func(c Collation) { CollationRegexCharacterProfile("f", c) }},
	} {
		missing, _ := recovered(func() { part.read(bare) }).(UnansweredError)
		if !reflect.DeepEqual(missing.Settings, []string{part.setting}) {
			t.Error(missing)
		}
		missing, _ = recovered(func() { part.read(german) }).(UnansweredError)
		if missing.Settings != nil || missing.Collation != "de_DE.utf8" || missing.CollationPart != part.name {
			t.Error(missing)
		}
	}
}
