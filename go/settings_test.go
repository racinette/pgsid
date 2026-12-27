package pgsid

import (
	"errors"
	"reflect"
	"slices"
	"strings"
	"testing"
)

func TestSettingConstructorsRefuseWhatTheSettingCannotHold(t *testing.T) {
	encoding, err := ParseServerEncoding("LATIN1")
	if err != nil || encoding != ServerEncodingLATIN1 || encoding.String() != "LATIN1" {
		t.Fatal(encoding, err)
	}
	_, err = ParseServerEncoding("WIN1252")
	var refused *SettingError
	if !errors.As(err, &refused) || refused.Setting != "ServerEncoding" ||
		err.Error() != `pgsid: ServerEncoding must be "UTF8", "SQL_ASCII" or "LATIN1"` {
		t.Fatal(err)
	}
	// The zero value of an enumeration is none of its values.
	if ServerEncoding(0).Valid() || ServerEncoding(4).Valid() || ServerEncoding(0).String() != "invalid" {
		t.Fatal("a value outside the enumeration passes for one of it")
	}
	if MustParseIntervalStyle("iso_8601") != IntervalStyleISO8601 || !IntervalStyleISO8601.Valid() {
		t.Fatal("iso_8601")
	}
	if _, err := NewExtraFloatDigits(4); err == nil {
		t.Fatal("extra float digits above the range")
	}
	if digits, err := NewExtraFloatDigits(-15); err != nil || digits != -15 {
		t.Fatal(digits, err)
	}
	if _, err := NewXPathRecursionLimit(0); err == nil {
		t.Fatal("a recursion limit of none")
	}
	for _, name := range []string{"", "a\x00b", strings.Repeat("z", 256)} {
		if _, err := NewTimeZone(name); err == nil {
			t.Fatal(name)
		}
	}
	if zone := MustNewTimeZone("Europe/Paris"); zone != "Europe/Paris" || !zone.Valid() {
		t.Fatal(zone)
	}
	if (DateStyle{}).Valid() || !(DateStyle{Format: DateStyleFormatISO, Order: DateStyleOrderMDY}).Valid() {
		t.Fatal("date style")
	}
	if (IdentifierInput{BinaryPrefix: true}).Valid() || (IdentifierInput{LongBits: 16}).Valid() || !(IdentifierInput{LongBits: 32}).Valid() {
		t.Fatal("identifier input")
	}
}

func TestSettingsOfSeveralPartsKeepTheirOwnCopies(t *testing.T) {
	ranges, cases := []int32{0, 64, 0, 65, 0x10FFFF, 1}, []int32{65, 97, 65}
	profile, err := NewRegexCharacterProfile(ranges, cases)
	if err != nil || !profile.Valid() {
		t.Fatal(err)
	}
	ranges[0] = 9
	profile.Ranges()[1] = 9
	if got := profile.Ranges(); got[0] != 0 || got[1] != 64 {
		t.Fatal(got)
	}
	if _, err := NewRegexCharacterProfile([]int32{0, 64, 0}, nil); err == nil {
		t.Fatal("ranges that stop before the last code point")
	}
	if _, err := NewRegexCharacterProfile([]int32{0, 0x10FFFF, 0}, []int32{65, 97, 65, 65, 97, 65}); err == nil {
		t.Fatal("case mappings out of order")
	}
	if (RegexCharacterProfile{}).Valid() || (XPathPowerOfTenBits{}).Valid() {
		t.Fatal("a zero value passes for a setting")
	}
	words := make([]uint64, 632)
	for index := range words {
		words[index] = uint64(index + 1)
	}
	powers, err := NewXPathPowerOfTenBits(words)
	if err != nil || len(powers.Words()) != 632 {
		t.Fatal(err)
	}
	words[631] = 0x7FF0000000000000
	if _, err := NewXPathPowerOfTenBits(words); err == nil {
		t.Fatal("a word that is no finite number")
	}
	if _, err := NewXPathPowerOfTenBits(words[:631]); err == nil {
		t.Fatal("too few words")
	}
}

func givenAs[T any](value T) Null[T] { return Null[T]{V: value, Valid: true} }

func everySettingGiven() Settings {
	words := make([]uint64, 632)
	for index := range words {
		words[index] = uint64(index + 1)
	}
	return Settings{
		ServerEncoding:        givenAs[ServerEncoding](ServerEncodingUTF8),
		ClientEncoding:        givenAs[ClientEncoding](ClientEncodingUTF8),
		DefaultCollation:      givenAs[DefaultCollation](DefaultCollationC),
		DefaultCtype:          givenAs[DefaultCtype](DefaultCtypeC),
		RegexCharacterProfile: givenAs[RegexCharacterProfile](MustNewRegexCharacterProfile([]int32{0, 0x10FFFF, 0}, nil)),
		NativeByteOrder:       givenAs[NativeByteOrder](MustParseNativeByteOrder("little")),
		MaxIdentifierBytes:    givenAs[MaxIdentifierBytes](63),
		Trigonometry:          givenAs[Trigonometry](MustParseTrigonometry("fdlibm")),
		MathLibrary:           givenAs[MathLibrary](MustParseMathLibrary("musl")),
		IdentifierInput:       givenAs[IdentifierInput](IdentifierInput{BinaryPrefix: true, LongBits: 64}),
		ArrayNulls:            givenAs[ArrayNulls](true),
		QuoteAllIdentifiers:   givenAs[QuoteAllIdentifiers](false),
		ByteaOutput:           givenAs[ByteaOutput](MustParseByteaOutput("hex")),
		TimeZoneAbbreviations: givenAs[TimeZoneAbbreviations](MustParseTimeZoneAbbreviations("Default")),
		TimeZone:              givenAs[TimeZone]("Europe/Paris"),
		IntervalStyle:         givenAs[IntervalStyle](IntervalStyleISO8601),
		DateStyle:             givenAs[DateStyle](DateStyle{Format: DateStyleFormatISO, Order: DateStyleOrderMDY}),
		XMLOption:             givenAs[XMLOption](MustParseXMLOption("content")),
		XMLBinary:             givenAs[XMLBinary](MustParseXMLBinary("base64")),
		TimeLocale:            givenAs[TimeLocale](MustParseTimeLocale("C")),
		MoneyLocale:           givenAs[MoneyLocale](MustParseMoneyLocale("C")),
		NumericLocale:         givenAs[NumericLocale](MustParseNumericLocale("C")),
		MoneyFractionDigits:   givenAs[MoneyFractionDigits](2),
		ExtraFloatDigits:      givenAs[ExtraFloatDigits](0),
		XPathRecursionLimit:   givenAs[XPathRecursionLimit](5000),
		XPathPowerOfTenBits:   givenAs[XPathPowerOfTenBits](MustNewXPathPowerOfTenBits(words)),
	}
}

// The settings' names, in the order Settings declares them.
func settingNames() []string {
	var names []string
	for _, field := range reflect.VisibleFields(reflect.TypeFor[Settings]()) {
		if field.Name != "Strict" {
			names = append(names, field.Name)
		}
	}
	return names
}

func TestAbsentSettingsNamesThoseAskedThatAreNotKnown(t *testing.T) {
	keys := make([]string, 0, 27)
	for _, setting := range connectionSettings() {
		keys = append(keys, setting.name)
	}
	names := settingNames()
	if len(names) != 27 || len(keys) != 27 {
		t.Fatal(names, keys)
	}
	// The version is last, and tells the character type of the builtin provider alone.
	if got := AbsentSettings(Settings{}, keys...); !reflect.DeepEqual(got, keys[:26]) {
		t.Error(got)
	}
	if got := AbsentSettings(everySettingGiven(), keys...); got != nil {
		t.Error(got)
	}
	if got := AbsentSettings(Settings{DefaultCtype: givenAs[DefaultCtype]("C.UTF-8 (builtin)")}, "serverVersion"); !reflect.DeepEqual(got, keys[26:]) {
		t.Error(got)
	}
	for _, name := range names {
		index := slices.IndexFunc(keys, func(key string) bool { return strings.EqualFold(name, key) })
		if index < 0 {
			t.Fatal(name)
		}
		lacking := everySettingGiven()
		reflect.ValueOf(&lacking).Elem().FieldByName(name).SetZero()
		want := []string{keys[index]}
		// The library says what the trigonometry is, and the locale how many digits money has.
		if name == "Trigonometry" || name == "MoneyFractionDigits" || name == "ServerVersion" {
			want = nil
		}
		if got := AbsentSettings(lacking, keys...); !reflect.DeepEqual(got, want) {
			t.Errorf("%s: %v", name, got)
		}
	}
	// A setting given a value it cannot have is not known, and one not asked for is not named.
	given := everySettingGiven()
	given.DateStyle.V, given.TimeZone = DateStyle{}, Null[TimeZone]{}
	if got := AbsentSettings(given, "dateStyle", "arrayNulls"); !reflect.DeepEqual(got, []string{"dateStyle"}) || DateOrderArgument(given) != 0 {
		t.Error(got)
	}
}

func TestSettingsQueryRow(t *testing.T) {
	settings := connectionSettings()
	// A value of no form the setting has is a gap, and the version is absent.
	for _, text := range []string{"", "of another version", "1.5", "99999999999", strings.Repeat("z", 256)} {
		row := make([]*string, len(settings))
		for index := range row {
			row[index] = &text
		}
		known, gaps, err := knownSettings(row, Settings{})
		if err != nil {
			t.Fatal(err)
		}
		var want []SettingGap
		for _, setting := range settings {
			// Any name may be a time zone's, and one without a space a locale's.
			named := text != "" && len(text) < 256
			if !(named && setting.name == "timeZone") && !(named && !strings.Contains(text, " ") && setting.name == "defaultCtype") {
				want = append(want, SettingGap{setting.name, `the server has "` + text + `", which pgsid does not implement`})
			}
		}
		known.DefaultCtype = Null[DefaultCtype]{}
		if known.TimeZone = (Null[TimeZone]{}); !reflect.DeepEqual(gaps, want) || !reflect.DeepEqual(known, Settings{}) {
			t.Error(text, gaps, known)
		}
		if version := knownVersion(row); version.Valid {
			t.Error(text, version)
		}
	}
	version := "140025"
	row := make([]*string, len(settings))
	if got := knownVersion(row); got.Valid {
		t.Error(got)
	}
	row[len(settings)-1] = &version
	if got, ok := (&Connection{version: knownVersion(row)}).With(nil).ServerVersion(); got != 140025 || !ok {
		t.Error(got, ok)
	}
	_, _, err := knownSettings(row, Settings{Strict: true})
	var refused *ConnectionSettingsError
	if !errors.As(err, &refused) || len(refused.Gaps) != len(settings)-1 {
		t.Error(err)
	}
}

func TestCharacterProfileGivenIsComparedWithTheAnswer(t *testing.T) {
	settings := connectionSettings()
	answered := func(server string, given ...RegexCharacterProfile) (Null[RegexCharacterProfile], string) {
		row := make([]*string, len(settings))
		for index, setting := range settings {
			if setting.name == "regexCharacterProfile" {
				row[index] = &server
			}
		}
		var asked Settings
		for _, profile := range given {
			asked.RegexCharacterProfile = Null[RegexCharacterProfile]{V: profile, Valid: true}
		}
		known, _, err := knownSettings(row, asked)
		var refused *ConnectionSettingsError
		if errors.As(err, &refused) {
			return Null[RegexCharacterProfile]{}, refused.Contradictions[0].Given
		}
		return known.RegexCharacterProfile, ""
	}
	named, unversioned := MustParseRegexCharacterProfile("glibc 2.41"), MustParseRegexCharacterProfile("glibc")
	musl, unversionedMusl := MustParseRegexCharacterProfile("musl 1.2"), MustParseRegexCharacterProfile("musl")
	captured := MustNewRegexCharacterProfile([]int32{0, 0x10FFFF, 0}, nil)
	for _, item := range []struct {
		server  string
		given   []RegexCharacterProfile
		known   *RegexCharacterProfile
		refused string
	}{
		{"glibc 2.41", nil, &named, ""},
		{"glibc 2.99", nil, &unversioned, ""},
		{"glibc 2.41 (changed)", nil, &unversioned, ""},
		{"glibc", nil, &unversioned, ""},
		{"musl", nil, &unversionedMusl, ""},
		{"musl 1.2", nil, &musl, ""},
		{"musl 9.9", nil, &unversionedMusl, ""},
		{"bionic", nil, nil, ""},
		{"musl", []RegexCharacterProfile{musl}, &musl, ""},
		{"musl 1.2", []RegexCharacterProfile{named}, nil, "glibc 2.41"},
		{"glibc 2.41", []RegexCharacterProfile{named}, &named, ""},
		{"glibc", []RegexCharacterProfile{named}, &named, ""},
		{"glibc 2.41", []RegexCharacterProfile{unversioned}, &unversioned, ""},
		{"glibc 2.41", []RegexCharacterProfile{captured}, &captured, ""},
		{"glibc 2.39", []RegexCharacterProfile{named}, nil, "glibc 2.41"},
		{"glibc 2.99", []RegexCharacterProfile{named}, nil, "glibc 2.41"},
		{"glibc 2.41 (changed)", []RegexCharacterProfile{named}, nil, "glibc 2.41"},
	} {
		known, refused := answered(item.server, item.given...)
		if refused != item.refused || known.Valid != (item.known != nil) || known.Valid && !reflect.DeepEqual(known.V, *item.known) {
			t.Error(item.server, item.given, known, refused)
		}
	}
}

func TestALibraryNotToldIsNoGapUnderC(t *testing.T) {
	settings := connectionSettings()
	for ctype, want := range map[string]bool{"C": false, "C.UTF-8 (builtin)": false, "en_US.UTF-8": true} {
		row := make([]*string, len(settings))
		for index, setting := range settings {
			if setting.name == "defaultCtype" {
				row[index] = &ctype
			}
		}
		_, gaps, err := knownSettings(row, Settings{})
		got := false
		for _, gap := range gaps {
			got = got || gap.Setting == "regexCharacterProfile"
		}
		if err != nil || got != want {
			t.Error(ctype, gaps, err)
		}
	}
}

func TestADefaultCollationIsHeldWhereItOrdersByCodePoint(t *testing.T) {
	for _, item := range []struct {
		order, library string
		held           bool
	}{
		{"C", "", true},
		{"PG_UNICODE_FAST (builtin)", "", true},
		{"en_US.UTF-8", "musl 1.2", true},
		{"C.UTF-8", "glibc 2.35", true},
		{"C.UTF-8", "glibc 2.34", false},
		{"en_US.UTF-8", "glibc 2.41", false},
		{"en_US.UTF-8", "", false},
		{"en-US (icu)", "musl 1.2", false},
	} {
		settings := connectionSettings()
		row := make([]*string, len(settings))
		for index, setting := range settings {
			if setting.name == "defaultCollation" {
				row[index] = &item.order
			} else if setting.name == "regexCharacterProfile" && item.library != "" {
				row[index] = &item.library
			}
		}
		known, gaps, err := knownSettings(row, Settings{})
		if refused := slices.ContainsFunc(gaps, func(gap SettingGap) bool { return gap.Setting == "defaultCollation" }); err != nil || refused == item.held || known.DefaultCollation.Valid != item.held {
			t.Error(item, known.DefaultCollation, gaps, err)
		}
	}
}

func TestCollations(t *testing.T) {
	for name, collation := range map[string]Collation{"C": CollationC(), "POSIX": CollationPOSIX()} {
		order, ordered := collation.Order()
		character, typed := collation.CharacterType()
		profile, profiled := collation.RegexCharacterProfile()
		if collation.Name() != name || collation.IsDefault() || !collation.Deterministic() ||
			!ordered || order != DefaultCollationC || !typed || character != DefaultCtypeC || !profiled || !profile.Valid() {
			t.Errorf("%s: %v", name, collation)
		}
	}
	french := MustNewCollation(CollationParts{Name: "fr_FR.utf8", Default: true, Deterministic: true})
	_, ordered := french.Order()
	_, typed := french.CharacterType()
	_, profiled := french.RegexCharacterProfile()
	if !french.IsDefault() || ordered || typed || profiled {
		t.Error(french)
	}
	var refused *SettingError
	if _, err := NewCollation(CollationParts{Order: Null[DefaultCollation]{Valid: true}}); !errors.As(err, &refused) || refused.Setting != "DefaultCollation" {
		t.Error(err)
	}
}

func TestUnansweredError(t *testing.T) {
	answer := UnansweredError{Function: "sin(double precision)", Reason: "It is not implemented."}
	if answer.Error() != "pgsid: sin(double precision) is unanswered: It is not implemented." {
		t.Error(answer)
	}
	answer = UnansweredError{Function: "lower(text)", Reason: "It is not implemented.", Settings: []string{"serverEncoding"}, Collation: "en_US.utf8", CollationPart: "character type"}
	if answer.Error() != `pgsid: lower(text) is unanswered: It is not implemented. (waits on serverEncoding, the character type of collation "en_US.utf8")` {
		t.Error(answer)
	}
}
