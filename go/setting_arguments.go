package pgsid

import (
	"fmt"
	"strconv"
	"strings"
)

// Each Argument function gives a setting a function reads, from the function's context, as the
// evaluator takes it. They are for generated code. An enumerated setting is given as its place
// among the setting's values, counted from one, which is what its type counts them by.

func ServerUTF8Argument(ctx HasServerEncoding) bool {
	return givenSetting(ctx.ServerEncodingSetting(), "ServerEncoding") == ServerEncodingUTF8
}
func ServerKnownArgument(ctx HasServerEncoding) bool {
	return givenSetting(ctx.ServerEncodingSetting(), "ServerEncoding").Valid()
}
func ClientUTF8Argument(ctx HasClientEncoding) bool {
	return givenSetting(ctx.ClientEncodingSetting(), "ClientEncoding") == ClientEncodingUTF8
}
func DefaultCollationCArgument(ctx HasDefaultCollation) bool {
	return givenSetting(ctx.DefaultCollationSetting(), "DefaultCollation") == DefaultCollationC
}
func DefaultCtypeArgument(ctx HasDefaultCtype) int {
	return int(givenSetting(ctx.DefaultCtypeSetting(), "DefaultCtype"))
}
func RegexRangesArgument(ctx HasRegexCharacterProfile) string {
	return decimalText(givenSetting(ctx.RegexCharacterProfileSetting(), "RegexCharacterProfile").ranges)
}
func RegexCasesArgument(ctx HasRegexCharacterProfile) string {
	return decimalText(givenSetting(ctx.RegexCharacterProfileSetting(), "RegexCharacterProfile").cases)
}
func NativeByteOrderArgument(ctx HasNativeByteOrder) int {
	return int(givenSetting(ctx.NativeByteOrderSetting(), "NativeByteOrder"))
}
func IdentifierLimitArgument(ctx HasMaxIdentifierBytes) int {
	return int(givenSetting(ctx.MaxIdentifierBytesSetting(), "MaxIdentifierBytes"))
}
func FdlibmArgument(ctx HasTrigonometry) bool {
	return givenSetting(ctx.TrigonometrySetting(), "Trigonometry") == TrigonometryFdlibm
}
func MuslArgument(ctx HasMathLibrary) bool {
	return givenSetting(ctx.MathLibrarySetting(), "MathLibrary") == MathLibraryMusl
}
func ArrayNullsArgument(ctx HasArrayNulls) int {
	return toggleArgument(bool(ctx.ArrayNullsSetting()))
}
func QuoteIdentifiersArgument(ctx HasQuoteAllIdentifiers) int {
	return toggleArgument(bool(ctx.QuoteAllIdentifiersSetting()))
}
func ByteaOutputArgument(ctx HasByteaOutput) int {
	return int(givenSetting(ctx.ByteaOutputSetting(), "ByteaOutput"))
}
func ZoneAbbreviationsArgument(ctx HasTimeZoneAbbreviations) bool {
	return givenSetting(ctx.TimeZoneAbbreviationsSetting(), "TimeZoneAbbreviations") == TimeZoneAbbreviationsDefault
}
func TimeZoneArgument(ctx HasTimeZone) string {
	return string(givenSetting(ctx.TimeZoneSetting(), "TimeZone"))
}
func IntervalStyleArgument(ctx HasIntervalStyle) int {
	return int(givenSetting(ctx.IntervalStyleSetting(), "IntervalStyle"))
}
func DateOrderArgument(ctx HasDateStyle) int {
	return int(givenSetting(ctx.DateStyleSetting(), "DateStyle").Order)
}

// DateOutputArgument is 1 for ISO, 2 and 3 for SQL, 4 and 5 for Postgres, each by whether the day
// comes first, and 6 for German.
func DateOutputArgument(ctx HasDateStyle) int {
	style := givenSetting(ctx.DateStyleSetting(), "DateStyle")
	output := 4
	switch style.Format {
	case DateStyleFormatISO:
		return 1
	case DateStyleFormatGerman:
		return 6
	case DateStyleFormatSQL:
		output = 2
	}
	if style.Order == DateStyleOrderDMY {
		output++
	}
	return output
}
func XMLOptionArgument(ctx HasXMLOption) int {
	return int(givenSetting(ctx.XMLOptionSetting(), "XMLOption"))
}

// XMLBinaryArgument is 1 for hex and 2 for base64.
func XMLBinaryArgument(ctx HasXMLBinary) int {
	if givenSetting(ctx.XMLBinarySetting(), "XMLBinary") == XMLBinaryHex {
		return 1
	}
	return 2
}
func TimeLocaleCArgument(ctx HasTimeLocale) bool {
	return givenSetting(ctx.TimeLocaleSetting(), "TimeLocale") == TimeLocaleC
}
func MoneyLocaleCArgument(ctx HasMoneyLocale) bool {
	return givenSetting(ctx.MoneyLocaleSetting(), "MoneyLocale") == MoneyLocaleC
}
func NumericLocaleCArgument(ctx HasNumericLocale) bool {
	return givenSetting(ctx.NumericLocaleSetting(), "NumericLocale") == NumericLocaleC
}
func MoneyDigitsArgument(ctx HasMoneyFractionDigits) int {
	return int(givenSetting(ctx.MoneyFractionDigitsSetting(), "MoneyFractionDigits"))
}
func FloatDigitsArgument(ctx HasExtraFloatDigits) int {
	return int(givenSetting(ctx.ExtraFloatDigitsSetting(), "ExtraFloatDigits"))
}
func FloatDigitsKnownArgument(ctx HasExtraFloatDigits) bool {
	return givenSetting(ctx.ExtraFloatDigitsSetting(), "ExtraFloatDigits").Valid()
}
func XPathRecursionArgument(ctx HasXPathRecursionLimit) int {
	return int(givenSetting(ctx.XPathRecursionLimitSetting(), "XPathRecursionLimit"))
}
func XPathPowerBitsArgument(ctx HasXPathPowerOfTenBits) string {
	var text strings.Builder
	for _, word := range givenSetting(ctx.XPathPowerOfTenBitsSetting(), "XPathPowerOfTenBits").words {
		fmt.Fprintf(&text, "%016x", word)
	}
	return text.String()
}

func toggleArgument(value bool) int {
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
