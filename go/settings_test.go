package pgsid

import (
	"errors"
	"reflect"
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

func TestNewPgContextTakesEverySettingOrNamesTheOthers(t *testing.T) {
	given := everySettingGiven()
	context, err := NewPgContext(given)
	if err != nil {
		t.Fatal(err)
	}
	names := settingNames()
	if len(names) != 25 {
		t.Fatal(names)
	}
	for _, name := range names {
		// The context's own method gives the setting back.
		got := reflect.ValueOf(context).MethodByName(name + "Setting").Call(nil)[0].Interface()
		if want := reflect.ValueOf(given).FieldByName(name).FieldByName("V").Interface(); !reflect.DeepEqual(got, want) {
			t.Errorf("%s: %v, not %v", name, got, want)
		}
		lacking := given
		field := reflect.ValueOf(&lacking).Elem().FieldByName(name)
		field.SetZero()
		var refused *ContextError
		if _, err := NewPgContext(lacking); !errors.As(err, &refused) || !reflect.DeepEqual(refused.Missing, []string{name}) || refused.Invalid != nil || err.Error() != "pgsid: the context lacks "+name {
			t.Errorf("%s: %v", name, err)
		}
	}
	var refused *ContextError
	if _, err := NewPgContext(Settings{}); !errors.As(err, &refused) || !reflect.DeepEqual(refused.Missing, names) || err.Error() != "pgsid: the context lacks "+strings.Join(names, ", ") {
		t.Error(err)
	}
	// A setting given a value it cannot have is refused beside the missing ones.
	given.DateStyle.V, given.TimeZone = DateStyle{}, Null[TimeZone]{}
	if _, err := NewPgContext(given); err == nil || err.Error() != "pgsid: the context lacks TimeZone and holds no value the setting can have for DateStyle" {
		t.Error(err)
	}
}

func recovered(call func()) (value any) {
	defer func() { value = recover() }()
	call()
	return nil
}

func TestAPartialContextHasItsSettings(t *testing.T) {
	zone := func(context HasTimeZone) string { return string(context.TimeZoneSetting()) }
	style := func(context HasDateStyle) string { return context.DateStyleSetting().Format.String() }
	partial := struct {
		TimeZone
		DateStyle
	}{"UTC", DateStyle{Format: DateStyleFormatISO, Order: DateStyleOrderDMY}}
	if zone(partial) != "UTC" || style(partial) != "ISO" || zone(TimeZone("Europe/Paris")) != "Europe/Paris" {
		t.Error(zone(partial), style(partial))
	}
	// A zero value placed in a context by hand is no setting, and reading it panics.
	partial.DateStyle, partial.TimeZone = DateStyle{}, ""
	var refused *SettingError
	if err, _ := recovered(func() { style(partial) }).(error); !errors.As(err, &refused) || refused.Setting != "DateStyle" {
		t.Errorf("DateStyle: %v", err)
	}
	if err, _ := recovered(func() { zone(partial) }).(error); !errors.As(err, &refused) || refused.Setting != "TimeZone" {
		t.Errorf("TimeZone: %v", err)
	}
	if err, _ := recovered(func() { zone(PgContext{}) }).(error); !errors.As(err, &refused) || refused.Setting != "TimeZone" {
		t.Errorf("an empty PgContext: %v", err)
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
