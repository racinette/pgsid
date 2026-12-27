package pgsid

import (
	"slices"
	"strconv"
	"strings"

	"github.com/racinette/pgsid/go/pg_catalog"
)

// Each Argument function gives a setting as the evaluator takes it: one that is absent, or holds
// no value it can have, as the value that stands for a setting not known, which leaves unanswered
// what turns on it. An enumerated setting is given as its place among the setting's values,
// counted from one, which is what its type counts them by. They are for generated code.

func ServerUTF8Argument(settings Settings) bool {
	return knownSetting(settings.ServerEncoding) == ServerEncodingUTF8
}
func ServerKnownArgument(settings Settings) bool {
	return knownSetting(settings.ServerEncoding).Valid()
}
func ClientUTF8Argument(settings Settings) bool {
	return knownSetting(settings.ClientEncoding) == ClientEncodingUTF8
}

// DefaultOrderCodepointArgument is whether the database's default collation orders text by its
// characters' code points.
func DefaultOrderCodepointArgument(settings Settings) bool {
	return pg_catalog.SettingCodepointOrder(string(knownSetting(settings.DefaultCollation)), knownSetting(settings.RegexCharacterProfile).library)
}

// CodepointOrderArgument is whether a locale that is not the database's own orders text so.
func CodepointOrderArgument(settings Settings, locale string) bool {
	return pg_catalog.SettingCodepointOrder(locale, RegexRangesArgument(settings))
}
func DefaultCtypeArgument(settings Settings) string {
	return string(knownSetting(settings.DefaultCtype))
}
func ServerVersionArgument(settings Settings) int {
	return int(knownSetting(settings.ServerVersion))
}
func RegexRangesArgument(settings Settings) string {
	return knownSetting(settings.RegexCharacterProfile).rangesText
}
func RegexCasesArgument(settings Settings) string {
	return knownSetting(settings.RegexCharacterProfile).casesText
}
func NativeByteOrderArgument(settings Settings) int {
	return int(knownSetting(settings.NativeByteOrder))
}
func IdentifierLimitArgument(settings Settings) int {
	if limit := settings.MaxIdentifierBytes; limit.Valid && limit.V.Valid() {
		return int(limit.V)
	}
	return -1
}

// FdlibmArgument also holds where the library is musl, whose trigonometry is fdlibm's.
func FdlibmArgument(settings Settings) bool {
	return knownSetting(settings.Trigonometry) == TrigonometryFdlibm || MuslArgument(settings)
}
func MuslArgument(settings Settings) bool {
	return knownSetting(settings.MathLibrary) == MathLibraryMusl
}

// IdentifierInputArgument is one more than the sum of 1 where the library takes a binary prefix, 2
// where it takes a hexadecimal one alone, and 4 where its long is 32 bits wide.
func IdentifierInputArgument(settings Settings) int {
	input := settings.IdentifierInput
	if !input.Valid || !input.V.Valid() {
		return 0
	}
	argument := 1
	if input.V.BinaryPrefix {
		argument++
	}
	if input.V.BareHexPrefix {
		argument += 2
	}
	if input.V.LongBits == 32 {
		argument += 4
	}
	return argument
}
func ArrayNullsArgument(settings Settings) int {
	return knownToggle(bool(settings.ArrayNulls.V), settings.ArrayNulls.Valid)
}
func QuoteIdentifiersArgument(settings Settings) int {
	return knownToggle(bool(settings.QuoteAllIdentifiers.V), settings.QuoteAllIdentifiers.Valid)
}
func ByteaOutputArgument(settings Settings) int {
	return int(knownSetting(settings.ByteaOutput))
}
func ZoneAbbreviationsArgument(settings Settings) bool {
	return knownSetting(settings.TimeZoneAbbreviations) == TimeZoneAbbreviationsDefault
}
func TimeZoneArgument(settings Settings) string {
	return string(knownSetting(settings.TimeZone))
}
func IntervalStyleArgument(settings Settings) int {
	return int(knownSetting(settings.IntervalStyle))
}
func DateOrderArgument(settings Settings) int {
	return int(knownSetting(settings.DateStyle).Order)
}

// DateOutputArgument is 1 for ISO, 2 and 3 for SQL, 4 and 5 for Postgres, each by whether the day
// comes first, and 6 for German.
func DateOutputArgument(settings Settings) int {
	style := knownSetting(settings.DateStyle)
	output := 0
	switch style.Format {
	case DateStyleFormatISO:
		return 1
	case DateStyleFormatGerman:
		return 6
	case DateStyleFormatSQL:
		output = 2
	case DateStyleFormatPostgres:
		output = 4
	}
	if style.Order == DateStyleOrderDMY {
		output++
	}
	return output
}
func XMLOptionArgument(settings Settings) int {
	return int(knownSetting(settings.XMLOption))
}

// XMLBinaryArgument is 1 for hex and 2 for base64.
func XMLBinaryArgument(settings Settings) int {
	switch knownSetting(settings.XMLBinary) {
	case XMLBinaryHex:
		return 1
	case XMLBinaryBase64:
		return 2
	}
	return 0
}
func TimeLocaleCArgument(settings Settings) bool {
	return knownSetting(settings.TimeLocale) == TimeLocaleC
}

// MoneyLocaleCArgument holds for the C locale's money of two fractional digits, which is what
// the server writes under it: with any other count given the locale is not that one.
func MoneyLocaleCArgument(settings Settings) bool {
	digits := knownSetting(settings.MoneyFractionDigits)
	return knownSetting(settings.MoneyLocale) == MoneyLocaleC &&
		(!settings.MoneyFractionDigits.Valid || digits == 2)
}
func NumericLocaleCArgument(settings Settings) bool {
	return knownSetting(settings.NumericLocale) == NumericLocaleC
}
func MoneyDigitsArgument(settings Settings) int {
	switch {
	case MoneyLocaleCArgument(settings):
		return 2
	case knownSetting(settings.MoneyLocale) == MoneyLocaleC,
		!settings.MoneyFractionDigits.Valid,
		!settings.MoneyFractionDigits.V.Valid():
		return -1
	}
	return int(settings.MoneyFractionDigits.V)
}
func FloatDigitsArgument(settings Settings) int {
	if digits := settings.ExtraFloatDigits; digits.Valid && digits.V.Valid() {
		return int(digits.V)
	}
	return 0
}
func FloatDigitsKnownArgument(settings Settings) bool {
	return settings.ExtraFloatDigits.Valid && settings.ExtraFloatDigits.V.Valid()
}
func XPathRecursionArgument(settings Settings) int {
	return int(knownSetting(settings.XPathRecursionLimit))
}
func XPathPowerBitsArgument(settings Settings) string {
	return knownSetting(settings.XPathPowerOfTenBits).text
}

// AbsentSettings gives those of the settings named, by the names an UnansweredError gives them,
// that are not known. The server's trigonometry is also known from its mathematics library, and its
// money's fractional digits from its locale; its version tells nothing unless its character type is of
// the builtin provider.
func AbsentSettings(settings Settings, names ...string) []string {
	var absent []string
	known := connectionSettings()
	for _, name := range names {
		if name == "trigonometry" && FdlibmArgument(settings) ||
			name == "moneyFractionDigits" && knownSetting(settings.MoneyLocale).Valid() ||
			name == "serverVersion" && !settings.DefaultCtype.V.builtin() {
			continue
		}
		setting := known[slices.IndexFunc(known, func(item connectionSetting) bool { return item.name == name })]
		if _, valid, given := setting.given(&settings, ""); !given || !valid {
			absent = append(absent, setting.name)
		}
	}
	return absent
}

// CheckServerEncodingName is the server's encoding by its name, empty where it is not known.
func CheckServerEncodingName(settings Settings) string {
	if encoding := knownSetting(settings.ServerEncoding); encoding.Valid() {
		return encoding.String()
	}
	return ""
}

// CheckMessageName is a name as the server's messages write it: quoted under quote_all_identifiers.
func CheckMessageName(settings Settings, plain, quoted string) string {
	if QuoteIdentifiersArgument(settings) == 1 {
		return quoted
	}
	return plain
}

// CheckHint is a check's hint: of its sentences, those its settings leave to say.
func CheckHint(sentences ...string) string {
	said := make([]string, 0, len(sentences))
	for _, sentence := range sentences {
		if sentence != "" {
			said = append(said, sentence)
		}
	}
	return strings.Join(said, " ")
}

// CheckHintWhen is a sentence of a hint where the settings leave it to say.
func CheckHintWhen(said bool, sentence string) string {
	if said {
		return sentence
	}
	return ""
}

// A setting's value where it is given one it can have, else its type's zero value.
func knownSetting[T interface{ Valid() bool }](setting Null[T]) T {
	if setting.Valid && setting.V.Valid() {
		return setting.V
	}
	var none T
	return none
}

func knownToggle(value, known bool) int {
	if !known {
		return -1
	}
	if value {
		return 1
	}
	return 0
}

func decimalText(values []int32) string {
	text := make([]byte, 0, 8*len(values))
	for index, value := range values {
		if index > 0 {
			text = append(text, ',')
		}
		text = strconv.AppendInt(text, int64(value), 10)
	}
	return string(text)
}
