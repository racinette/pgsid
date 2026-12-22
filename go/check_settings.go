package pgsid

import "strings"

// Each Check…Argument function gives a setting a CHECK reads as the evaluator takes it, from
// settings that may lack it: one that is absent, or holds no value it can have, is given as the
// value that stands for a setting not known, which leaves undecided what turns on it. They are for
// generated code.

func CheckServerUTF8Argument(settings Settings) bool {
	return knownSetting(settings.ServerEncoding) == ServerEncodingUTF8
}
func CheckServerKnownArgument(settings Settings) bool {
	return knownSetting(settings.ServerEncoding).Valid()
}
func CheckClientUTF8Argument(settings Settings) bool {
	return knownSetting(settings.ClientEncoding) == ClientEncodingUTF8
}
func CheckDefaultCollationCArgument(settings Settings) bool {
	return knownSetting(settings.DefaultCollation) == DefaultCollationC
}
func CheckDefaultCtypeArgument(settings Settings) int {
	return int(knownSetting(settings.DefaultCtype))
}
func CheckRegexRangesArgument(settings Settings) string {
	return knownSetting(settings.RegexCharacterProfile).rangesText
}
func CheckRegexCasesArgument(settings Settings) string {
	return knownSetting(settings.RegexCharacterProfile).casesText
}
func CheckNativeByteOrderArgument(settings Settings) int {
	return int(knownSetting(settings.NativeByteOrder))
}
func CheckIdentifierLimitArgument(settings Settings) int {
	if limit := settings.MaxIdentifierBytes; limit.Valid && limit.V.Valid() {
		return int(limit.V)
	}
	return -1
}

// CheckFdlibmArgument also holds where the library is musl, whose trigonometry is fdlibm's.
func CheckFdlibmArgument(settings Settings) bool {
	return knownSetting(settings.Trigonometry) == TrigonometryFdlibm || CheckMuslArgument(settings)
}
func CheckMuslArgument(settings Settings) bool {
	return knownSetting(settings.MathLibrary) == MathLibraryMusl
}
func CheckArrayNullsArgument(settings Settings) int {
	return knownToggle(bool(settings.ArrayNulls.V), settings.ArrayNulls.Valid)
}
func CheckQuoteIdentifiersArgument(settings Settings) int {
	return knownToggle(bool(settings.QuoteAllIdentifiers.V), settings.QuoteAllIdentifiers.Valid)
}
func CheckByteaOutputArgument(settings Settings) int {
	return int(knownSetting(settings.ByteaOutput))
}
func CheckZoneAbbreviationsArgument(settings Settings) bool {
	return knownSetting(settings.TimeZoneAbbreviations) == TimeZoneAbbreviationsDefault
}
func CheckTimeZoneArgument(settings Settings) string {
	return string(knownSetting(settings.TimeZone))
}
func CheckIntervalStyleArgument(settings Settings) int {
	return int(knownSetting(settings.IntervalStyle))
}
func CheckDateOrderArgument(settings Settings) int {
	return int(knownSetting(settings.DateStyle).Order)
}
func CheckDateOutputArgument(settings Settings) int {
	if style := knownSetting(settings.DateStyle); style.Valid() {
		return DateOutputArgument(style)
	}
	return 0
}
func CheckXMLOptionArgument(settings Settings) int {
	return int(knownSetting(settings.XMLOption))
}
func CheckXMLBinaryArgument(settings Settings) int {
	if format := knownSetting(settings.XMLBinary); format.Valid() {
		return XMLBinaryArgument(format)
	}
	return 0
}
func CheckTimeLocaleCArgument(settings Settings) bool {
	return knownSetting(settings.TimeLocale) == TimeLocaleC
}

// CheckMoneyLocaleCArgument holds for the C locale's money of two fractional digits, which is what
// the server writes under it: with any other count given the locale is not that one.
func CheckMoneyLocaleCArgument(settings Settings) bool {
	digits := knownSetting(settings.MoneyFractionDigits)
	return knownSetting(settings.MoneyLocale) == MoneyLocaleC &&
		(!settings.MoneyFractionDigits.Valid || digits == 2)
}
func CheckNumericLocaleCArgument(settings Settings) bool {
	return knownSetting(settings.NumericLocale) == NumericLocaleC
}
func CheckMoneyDigitsArgument(settings Settings) int {
	switch {
	case CheckMoneyLocaleCArgument(settings):
		return 2
	case knownSetting(settings.MoneyLocale) == MoneyLocaleC,
		!settings.MoneyFractionDigits.Valid,
		!settings.MoneyFractionDigits.V.Valid():
		return -1
	}
	return int(settings.MoneyFractionDigits.V)
}
func CheckFloatDigitsArgument(settings Settings) int {
	if digits := settings.ExtraFloatDigits; digits.Valid && digits.V.Valid() {
		return int(digits.V)
	}
	return 0
}
func CheckFloatDigitsKnownArgument(settings Settings) bool {
	return settings.ExtraFloatDigits.Valid && settings.ExtraFloatDigits.V.Valid()
}
func CheckXPathRecursionArgument(settings Settings) int {
	return int(knownSetting(settings.XPathRecursionLimit))
}
func CheckXPathPowerBitsArgument(settings Settings) string {
	return knownSetting(settings.XPathPowerOfTenBits).text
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
	if CheckQuoteIdentifiersArgument(settings) == 1 {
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
	return toggleArgument(value)
}
