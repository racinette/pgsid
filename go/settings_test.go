package pgsid

import (
	"errors"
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
