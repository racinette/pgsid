package pgsid

import (
	"fmt"
	"slices"
	"strings"
)

// The facts of a database and its sessions that a value's reading or a function's answer can turn
// on. Each is a type of its own, so that a setting cannot be given in another's place, and a function
// that reads any takes Settings, which holds those that are known. A connection keeps
// those its server reported and the application gave; a project's generated settings package holds
// those the project declares, as constants.

// SettingError says that a value is not one a setting can have.
type SettingError struct {
	// The setting's type.
	Setting string
	// What the setting can hold.
	Expected string
}

func (e *SettingError) Error() string { return "pgsid: " + e.Setting + " must be " + e.Expected }

func settingText(value uint8, texts []string) string {
	if value >= 1 && int(value) <= len(texts) {
		return texts[value-1]
	}
	return "invalid"
}

// The place of a text among a setting's, counted from one.
func settingIndex(setting, text string, texts []string) (uint8, error) {
	for index, known := range texts {
		if known == text {
			return uint8(index + 1), nil
		}
	}
	expected := ""
	for index, known := range texts {
		switch {
		case index > 0 && index == len(texts)-1:
			expected += " or "
		case index > 0:
			expected += ", "
		}
		expected += `"` + known + `"`
	}
	return 0, &SettingError{Setting: setting, Expected: expected}
}

func mustSetting[T any](value T, err error) T {
	if err != nil {
		panic(err)
	}
	return value
}

// DefaultCollation is the database's default collation: "C". The zero value is none of them.
type DefaultCollation uint8

const (
	DefaultCollationC DefaultCollation = iota + 1
)

func defaultCollationTexts() []string { return []string{"C"} }

// String is the value as the configuration writes it.
func (value DefaultCollation) String() string {
	return settingText(uint8(value), defaultCollationTexts())
}

// Valid reports whether the value is one of the type's constants.
func (value DefaultCollation) Valid() bool {
	return value >= 1 && int(value) <= len(defaultCollationTexts())
}

// ParseDefaultCollation reads the value as the configuration writes it.
func ParseDefaultCollation(text string) (DefaultCollation, error) {
	index, err := settingIndex("DefaultCollation", text, defaultCollationTexts())
	return DefaultCollation(index), err
}

// MustParseDefaultCollation is ParseDefaultCollation for a text known to be a value, and panics on any other.
func MustParseDefaultCollation(text string) DefaultCollation {
	return mustSetting(ParseDefaultCollation(text))
}

// DefaultCtype is the database's character classification: "C" or "C.UTF-8". The zero value is none of them.
type DefaultCtype uint8

const (
	DefaultCtypeC DefaultCtype = iota + 1
	DefaultCtypeCUTF8
)

func defaultCtypeTexts() []string { return []string{"C", "C.UTF-8"} }

// String is the value as the configuration writes it.
func (value DefaultCtype) String() string { return settingText(uint8(value), defaultCtypeTexts()) }

// Valid reports whether the value is one of the type's constants.
func (value DefaultCtype) Valid() bool { return value >= 1 && int(value) <= len(defaultCtypeTexts()) }

// ParseDefaultCtype reads the value as the configuration writes it.
func ParseDefaultCtype(text string) (DefaultCtype, error) {
	index, err := settingIndex("DefaultCtype", text, defaultCtypeTexts())
	return DefaultCtype(index), err
}

// MustParseDefaultCtype is ParseDefaultCtype for a text known to be a value, and panics on any other.
func MustParseDefaultCtype(text string) DefaultCtype { return mustSetting(ParseDefaultCtype(text)) }

// ServerEncoding is the database's encoding: "UTF8", "SQL_ASCII" or "LATIN1". The zero value is none of them.
type ServerEncoding uint8

const (
	ServerEncodingUTF8 ServerEncoding = iota + 1
	ServerEncodingSQLASCII
	ServerEncodingLATIN1
)

func serverEncodingTexts() []string { return []string{"UTF8", "SQL_ASCII", "LATIN1"} }

// String is the value as the configuration writes it.
func (value ServerEncoding) String() string { return settingText(uint8(value), serverEncodingTexts()) }

// Valid reports whether the value is one of the type's constants.
func (value ServerEncoding) Valid() bool {
	return value >= 1 && int(value) <= len(serverEncodingTexts())
}

// ParseServerEncoding reads the value as the configuration writes it.
func ParseServerEncoding(text string) (ServerEncoding, error) {
	index, err := settingIndex("ServerEncoding", text, serverEncodingTexts())
	return ServerEncoding(index), err
}

// MustParseServerEncoding is ParseServerEncoding for a text known to be a value, and panics on any other.
func MustParseServerEncoding(text string) ServerEncoding {
	return mustSetting(ParseServerEncoding(text))
}

// NativeByteOrder is the byte order of the server's machine: "little" or "big". The zero value is none of them.
type NativeByteOrder uint8

const (
	NativeByteOrderLittle NativeByteOrder = iota + 1
	NativeByteOrderBig
)

func nativeByteOrderTexts() []string { return []string{"little", "big"} }

// String is the value as the configuration writes it.
func (value NativeByteOrder) String() string {
	return settingText(uint8(value), nativeByteOrderTexts())
}

// Valid reports whether the value is one of the type's constants.
func (value NativeByteOrder) Valid() bool {
	return value >= 1 && int(value) <= len(nativeByteOrderTexts())
}

// ParseNativeByteOrder reads the value as the configuration writes it.
func ParseNativeByteOrder(text string) (NativeByteOrder, error) {
	index, err := settingIndex("NativeByteOrder", text, nativeByteOrderTexts())
	return NativeByteOrder(index), err
}

// MustParseNativeByteOrder is ParseNativeByteOrder for a text known to be a value, and panics on any other.
func MustParseNativeByteOrder(text string) NativeByteOrder {
	return mustSetting(ParseNativeByteOrder(text))
}

// Trigonometry is the library the server's trigonometric functions come from: "fdlibm". The zero value is none of them.
type Trigonometry uint8

const (
	TrigonometryFdlibm Trigonometry = iota + 1
)

func trigonometryTexts() []string { return []string{"fdlibm"} }

// String is the value as the configuration writes it.
func (value Trigonometry) String() string { return settingText(uint8(value), trigonometryTexts()) }

// Valid reports whether the value is one of the type's constants.
func (value Trigonometry) Valid() bool { return value >= 1 && int(value) <= len(trigonometryTexts()) }

// ParseTrigonometry reads the value as the configuration writes it.
func ParseTrigonometry(text string) (Trigonometry, error) {
	index, err := settingIndex("Trigonometry", text, trigonometryTexts())
	return Trigonometry(index), err
}

// MustParseTrigonometry is ParseTrigonometry for a text known to be a value, and panics on any other.
func MustParseTrigonometry(text string) Trigonometry { return mustSetting(ParseTrigonometry(text)) }

// MathLibrary is the library the server's other mathematical functions come from: "musl". The zero value is none of them.
type MathLibrary uint8

const (
	MathLibraryMusl MathLibrary = iota + 1
)

func mathLibraryTexts() []string { return []string{"musl"} }

// String is the value as the configuration writes it.
func (value MathLibrary) String() string { return settingText(uint8(value), mathLibraryTexts()) }

// Valid reports whether the value is one of the type's constants.
func (value MathLibrary) Valid() bool { return value >= 1 && int(value) <= len(mathLibraryTexts()) }

// ParseMathLibrary reads the value as the configuration writes it.
func ParseMathLibrary(text string) (MathLibrary, error) {
	index, err := settingIndex("MathLibrary", text, mathLibraryTexts())
	return MathLibrary(index), err
}

// MustParseMathLibrary is ParseMathLibrary for a text known to be a value, and panics on any other.
func MustParseMathLibrary(text string) MathLibrary { return mustSetting(ParseMathLibrary(text)) }

// ByteaOutput is the bytea_output setting: "hex" or "escape". The zero value is none of them.
type ByteaOutput uint8

const (
	ByteaOutputHex ByteaOutput = iota + 1
	ByteaOutputEscape
)

func byteaOutputTexts() []string { return []string{"hex", "escape"} }

// String is the value as the configuration writes it.
func (value ByteaOutput) String() string { return settingText(uint8(value), byteaOutputTexts()) }

// Valid reports whether the value is one of the type's constants.
func (value ByteaOutput) Valid() bool { return value >= 1 && int(value) <= len(byteaOutputTexts()) }

// ParseByteaOutput reads the value as the configuration writes it.
func ParseByteaOutput(text string) (ByteaOutput, error) {
	index, err := settingIndex("ByteaOutput", text, byteaOutputTexts())
	return ByteaOutput(index), err
}

// MustParseByteaOutput is ParseByteaOutput for a text known to be a value, and panics on any other.
func MustParseByteaOutput(text string) ByteaOutput { return mustSetting(ParseByteaOutput(text)) }

// TimeZoneAbbreviations is the timezone_abbreviations setting: "Default". The zero value is none of them.
type TimeZoneAbbreviations uint8

const (
	TimeZoneAbbreviationsDefault TimeZoneAbbreviations = iota + 1
)

func timeZoneAbbreviationsTexts() []string { return []string{"Default"} }

// String is the value as the configuration writes it.
func (value TimeZoneAbbreviations) String() string {
	return settingText(uint8(value), timeZoneAbbreviationsTexts())
}

// Valid reports whether the value is one of the type's constants.
func (value TimeZoneAbbreviations) Valid() bool {
	return value >= 1 && int(value) <= len(timeZoneAbbreviationsTexts())
}

// ParseTimeZoneAbbreviations reads the value as the configuration writes it.
func ParseTimeZoneAbbreviations(text string) (TimeZoneAbbreviations, error) {
	index, err := settingIndex("TimeZoneAbbreviations", text, timeZoneAbbreviationsTexts())
	return TimeZoneAbbreviations(index), err
}

// MustParseTimeZoneAbbreviations is ParseTimeZoneAbbreviations for a text known to be a value, and panics on any other.
func MustParseTimeZoneAbbreviations(text string) TimeZoneAbbreviations {
	return mustSetting(ParseTimeZoneAbbreviations(text))
}

// IntervalStyle is the IntervalStyle setting: "postgres", "postgres_verbose", "sql_standard" or "iso_8601". The zero value is none of them.
type IntervalStyle uint8

const (
	IntervalStylePostgres IntervalStyle = iota + 1
	IntervalStylePostgresVerbose
	IntervalStyleSQLStandard
	IntervalStyleISO8601
)

func intervalStyleTexts() []string {
	return []string{"postgres", "postgres_verbose", "sql_standard", "iso_8601"}
}

// String is the value as the configuration writes it.
func (value IntervalStyle) String() string { return settingText(uint8(value), intervalStyleTexts()) }

// Valid reports whether the value is one of the type's constants.
func (value IntervalStyle) Valid() bool { return value >= 1 && int(value) <= len(intervalStyleTexts()) }

// ParseIntervalStyle reads the value as the configuration writes it.
func ParseIntervalStyle(text string) (IntervalStyle, error) {
	index, err := settingIndex("IntervalStyle", text, intervalStyleTexts())
	return IntervalStyle(index), err
}

// MustParseIntervalStyle is ParseIntervalStyle for a text known to be a value, and panics on any other.
func MustParseIntervalStyle(text string) IntervalStyle { return mustSetting(ParseIntervalStyle(text)) }

// DateStyleFormat is the output format of the DateStyle setting: "ISO", "SQL", "Postgres" or "German". The zero value is none of them.
type DateStyleFormat uint8

const (
	DateStyleFormatISO DateStyleFormat = iota + 1
	DateStyleFormatSQL
	DateStyleFormatPostgres
	DateStyleFormatGerman
)

func dateStyleFormatTexts() []string { return []string{"ISO", "SQL", "Postgres", "German"} }

// String is the value as the configuration writes it.
func (value DateStyleFormat) String() string {
	return settingText(uint8(value), dateStyleFormatTexts())
}

// Valid reports whether the value is one of the type's constants.
func (value DateStyleFormat) Valid() bool {
	return value >= 1 && int(value) <= len(dateStyleFormatTexts())
}

// ParseDateStyleFormat reads the value as the configuration writes it.
func ParseDateStyleFormat(text string) (DateStyleFormat, error) {
	index, err := settingIndex("DateStyleFormat", text, dateStyleFormatTexts())
	return DateStyleFormat(index), err
}

// MustParseDateStyleFormat is ParseDateStyleFormat for a text known to be a value, and panics on any other.
func MustParseDateStyleFormat(text string) DateStyleFormat {
	return mustSetting(ParseDateStyleFormat(text))
}

// DateStyleOrder is the field order of the DateStyle setting: "MDY", "DMY" or "YMD". The zero value is none of them.
type DateStyleOrder uint8

const (
	DateStyleOrderMDY DateStyleOrder = iota + 1
	DateStyleOrderDMY
	DateStyleOrderYMD
)

func dateStyleOrderTexts() []string { return []string{"MDY", "DMY", "YMD"} }

// String is the value as the configuration writes it.
func (value DateStyleOrder) String() string { return settingText(uint8(value), dateStyleOrderTexts()) }

// Valid reports whether the value is one of the type's constants.
func (value DateStyleOrder) Valid() bool {
	return value >= 1 && int(value) <= len(dateStyleOrderTexts())
}

// ParseDateStyleOrder reads the value as the configuration writes it.
func ParseDateStyleOrder(text string) (DateStyleOrder, error) {
	index, err := settingIndex("DateStyleOrder", text, dateStyleOrderTexts())
	return DateStyleOrder(index), err
}

// MustParseDateStyleOrder is ParseDateStyleOrder for a text known to be a value, and panics on any other.
func MustParseDateStyleOrder(text string) DateStyleOrder {
	return mustSetting(ParseDateStyleOrder(text))
}

// XMLOption is the xmloption setting: "document" or "content". The zero value is none of them.
type XMLOption uint8

const (
	XMLOptionDocument XMLOption = iota + 1
	XMLOptionContent
)

func xmlOptionTexts() []string { return []string{"document", "content"} }

// String is the value as the configuration writes it.
func (value XMLOption) String() string { return settingText(uint8(value), xmlOptionTexts()) }

// Valid reports whether the value is one of the type's constants.
func (value XMLOption) Valid() bool { return value >= 1 && int(value) <= len(xmlOptionTexts()) }

// ParseXMLOption reads the value as the configuration writes it.
func ParseXMLOption(text string) (XMLOption, error) {
	index, err := settingIndex("XMLOption", text, xmlOptionTexts())
	return XMLOption(index), err
}

// MustParseXMLOption is ParseXMLOption for a text known to be a value, and panics on any other.
func MustParseXMLOption(text string) XMLOption { return mustSetting(ParseXMLOption(text)) }

// XMLBinary is the xmlbinary setting: "base64" or "hex". The zero value is none of them.
type XMLBinary uint8

const (
	XMLBinaryBase64 XMLBinary = iota + 1
	XMLBinaryHex
)

func xmlBinaryTexts() []string { return []string{"base64", "hex"} }

// String is the value as the configuration writes it.
func (value XMLBinary) String() string { return settingText(uint8(value), xmlBinaryTexts()) }

// Valid reports whether the value is one of the type's constants.
func (value XMLBinary) Valid() bool { return value >= 1 && int(value) <= len(xmlBinaryTexts()) }

// ParseXMLBinary reads the value as the configuration writes it.
func ParseXMLBinary(text string) (XMLBinary, error) {
	index, err := settingIndex("XMLBinary", text, xmlBinaryTexts())
	return XMLBinary(index), err
}

// MustParseXMLBinary is ParseXMLBinary for a text known to be a value, and panics on any other.
func MustParseXMLBinary(text string) XMLBinary { return mustSetting(ParseXMLBinary(text)) }

// TimeLocale is the lc_time setting: "C". The zero value is none of them.
type TimeLocale uint8

const (
	TimeLocaleC TimeLocale = iota + 1
)

func timeLocaleTexts() []string { return []string{"C"} }

// String is the value as the configuration writes it.
func (value TimeLocale) String() string { return settingText(uint8(value), timeLocaleTexts()) }

// Valid reports whether the value is one of the type's constants.
func (value TimeLocale) Valid() bool { return value >= 1 && int(value) <= len(timeLocaleTexts()) }

// ParseTimeLocale reads the value as the configuration writes it.
func ParseTimeLocale(text string) (TimeLocale, error) {
	index, err := settingIndex("TimeLocale", text, timeLocaleTexts())
	return TimeLocale(index), err
}

// MustParseTimeLocale is ParseTimeLocale for a text known to be a value, and panics on any other.
func MustParseTimeLocale(text string) TimeLocale { return mustSetting(ParseTimeLocale(text)) }

// MoneyLocale is the lc_monetary setting: "C". The zero value is none of them.
type MoneyLocale uint8

const (
	MoneyLocaleC MoneyLocale = iota + 1
)

func moneyLocaleTexts() []string { return []string{"C"} }

// String is the value as the configuration writes it.
func (value MoneyLocale) String() string { return settingText(uint8(value), moneyLocaleTexts()) }

// Valid reports whether the value is one of the type's constants.
func (value MoneyLocale) Valid() bool { return value >= 1 && int(value) <= len(moneyLocaleTexts()) }

// ParseMoneyLocale reads the value as the configuration writes it.
func ParseMoneyLocale(text string) (MoneyLocale, error) {
	index, err := settingIndex("MoneyLocale", text, moneyLocaleTexts())
	return MoneyLocale(index), err
}

// MustParseMoneyLocale is ParseMoneyLocale for a text known to be a value, and panics on any other.
func MustParseMoneyLocale(text string) MoneyLocale { return mustSetting(ParseMoneyLocale(text)) }

// NumericLocale is the lc_numeric setting: "C". The zero value is none of them.
type NumericLocale uint8

const (
	NumericLocaleC NumericLocale = iota + 1
)

func numericLocaleTexts() []string { return []string{"C"} }

// String is the value as the configuration writes it.
func (value NumericLocale) String() string { return settingText(uint8(value), numericLocaleTexts()) }

// Valid reports whether the value is one of the type's constants.
func (value NumericLocale) Valid() bool { return value >= 1 && int(value) <= len(numericLocaleTexts()) }

// ParseNumericLocale reads the value as the configuration writes it.
func ParseNumericLocale(text string) (NumericLocale, error) {
	index, err := settingIndex("NumericLocale", text, numericLocaleTexts())
	return NumericLocale(index), err
}

// MustParseNumericLocale is ParseNumericLocale for a text known to be a value, and panics on any other.
func MustParseNumericLocale(text string) NumericLocale { return mustSetting(ParseNumericLocale(text)) }

// ClientEncoding is the client_encoding setting: "UTF8". The zero value is none of them.
type ClientEncoding uint8

const (
	ClientEncodingUTF8 ClientEncoding = iota + 1
)

func clientEncodingTexts() []string { return []string{"UTF8"} }

// String is the value as the configuration writes it.
func (value ClientEncoding) String() string { return settingText(uint8(value), clientEncodingTexts()) }

// Valid reports whether the value is one of the type's constants.
func (value ClientEncoding) Valid() bool {
	return value >= 1 && int(value) <= len(clientEncodingTexts())
}

// ParseClientEncoding reads the value as the configuration writes it.
func ParseClientEncoding(text string) (ClientEncoding, error) {
	index, err := settingIndex("ClientEncoding", text, clientEncodingTexts())
	return ClientEncoding(index), err
}

// MustParseClientEncoding is ParseClientEncoding for a text known to be a value, and panics on any other.
func MustParseClientEncoding(text string) ClientEncoding {
	return mustSetting(ParseClientEncoding(text))
}

// ArrayNulls is the array_nulls setting.
type ArrayNulls bool

// QuoteAllIdentifiers is the quote_all_identifiers setting.
type QuoteAllIdentifiers bool

// MaxIdentifierBytes is the most bytes an identifier has, from 0 to 2147483647.
type MaxIdentifierBytes int32

// Valid reports whether the value is in the setting's range.
func (value MaxIdentifierBytes) Valid() bool { return value >= 0 && value <= 2147483647 }

// NewMaxIdentifierBytes refuses a value outside the setting's range.
func NewMaxIdentifierBytes(value int32) (MaxIdentifierBytes, error) {
	if !MaxIdentifierBytes(value).Valid() {
		return 0, &SettingError{Setting: "MaxIdentifierBytes", Expected: "an integer from 0 to 2147483647"}
	}
	return MaxIdentifierBytes(value), nil
}

// MustNewMaxIdentifierBytes is NewMaxIdentifierBytes for a value known to be in range, and panics on any other.
func MustNewMaxIdentifierBytes(value int32) MaxIdentifierBytes {
	return mustSetting(NewMaxIdentifierBytes(value))
}

// MoneyFractionDigits is the fractional digits of the monetary locale, from 0 to 10.
type MoneyFractionDigits int32

// Valid reports whether the value is in the setting's range.
func (value MoneyFractionDigits) Valid() bool { return value >= 0 && value <= 10 }

// NewMoneyFractionDigits refuses a value outside the setting's range.
func NewMoneyFractionDigits(value int32) (MoneyFractionDigits, error) {
	if !MoneyFractionDigits(value).Valid() {
		return 0, &SettingError{Setting: "MoneyFractionDigits", Expected: "an integer from 0 to 10"}
	}
	return MoneyFractionDigits(value), nil
}

// MustNewMoneyFractionDigits is NewMoneyFractionDigits for a value known to be in range, and panics on any other.
func MustNewMoneyFractionDigits(value int32) MoneyFractionDigits {
	return mustSetting(NewMoneyFractionDigits(value))
}

// ExtraFloatDigits is the extra_float_digits setting, from -15 to 3.
type ExtraFloatDigits int32

// Valid reports whether the value is in the setting's range.
func (value ExtraFloatDigits) Valid() bool { return value >= -15 && value <= 3 }

// NewExtraFloatDigits refuses a value outside the setting's range.
func NewExtraFloatDigits(value int32) (ExtraFloatDigits, error) {
	if !ExtraFloatDigits(value).Valid() {
		return 0, &SettingError{Setting: "ExtraFloatDigits", Expected: "an integer from -15 to 3"}
	}
	return ExtraFloatDigits(value), nil
}

// MustNewExtraFloatDigits is NewExtraFloatDigits for a value known to be in range, and panics on any other.
func MustNewExtraFloatDigits(value int32) ExtraFloatDigits {
	return mustSetting(NewExtraFloatDigits(value))
}

// XPathRecursionLimit is the depth XPath evaluation stops at, from 1 to 2147483647.
type XPathRecursionLimit int32

// Valid reports whether the value is in the setting's range.
func (value XPathRecursionLimit) Valid() bool { return value >= 1 && value <= 2147483647 }

// NewXPathRecursionLimit refuses a value outside the setting's range.
func NewXPathRecursionLimit(value int32) (XPathRecursionLimit, error) {
	if !XPathRecursionLimit(value).Valid() {
		return 0, &SettingError{Setting: "XPathRecursionLimit", Expected: "an integer from 1 to 2147483647"}
	}
	return XPathRecursionLimit(value), nil
}

// MustNewXPathRecursionLimit is NewXPathRecursionLimit for a value known to be in range, and panics on any other.
func MustNewXPathRecursionLimit(value int32) XPathRecursionLimit {
	return mustSetting(NewXPathRecursionLimit(value))
}

// TimeZone is the name of the session's time zone, of 1 to 255 UTF-16 code units and without a
// NUL.
type TimeZone string

// Valid reports whether the name is one the setting can hold.
func (value TimeZone) Valid() bool {
	units := 0
	for _, char := range string(value) {
		if char == 0 {
			return false
		}
		units++
		if char > 0xFFFF {
			units++
		}
	}
	return units >= 1 && units <= 255
}

// NewTimeZone refuses a name the setting cannot hold.
func NewTimeZone(name string) (TimeZone, error) {
	if !TimeZone(name).Valid() {
		return "", &SettingError{Setting: "TimeZone", Expected: "a name of 1 to 255 UTF-16 code units without a NUL"}
	}
	return TimeZone(name), nil
}

// MustNewTimeZone is NewTimeZone for a name known to be one, and panics on any other.
func MustNewTimeZone(name string) TimeZone { return mustSetting(NewTimeZone(name)) }

// DateStyle is the DateStyle setting: its output format and its field order.
type DateStyle struct {
	Format DateStyleFormat
	Order  DateStyleOrder
}

// Valid reports whether both parts are values of their types.
func (value DateStyle) Valid() bool { return value.Format.Valid() && value.Order.Valid() }

// RegexCharacterProfile is the character classes and case mappings of the database's locale, as
// code points: for each run of characters its first, its last and the classes it is in, the runs
// covering every code point in order; and for each character with another case, the character,
// its lower case and its upper case, in the characters' order. The zero value is no profile.
type RegexCharacterProfile struct {
	ranges, cases []int32
	// Each part as an expression reads it.
	rangesText, casesText string
}

// NewRegexCharacterProfile refuses ranges that do not cover every code point in order, and case
// mappings that are not in their characters' order. It keeps copies of both.
func NewRegexCharacterProfile(ranges, cases []int32) (RegexCharacterProfile, error) {
	refused := &SettingError{
		Setting:  "RegexCharacterProfile",
		Expected: "class ranges that cover every code point in order, and case mappings in order of their characters",
	}
	const last = 0x10FFFF
	if len(ranges) == 0 || len(ranges)%3 != 0 || len(cases)%3 != 0 {
		return RegexCharacterProfile{}, refused
	}
	next := int32(0)
	for index := 0; index < len(ranges); index += 3 {
		first, end, classes := ranges[index], ranges[index+1], ranges[index+2]
		if first != next || end < first || end > last || classes < 0 || classes >= 16384 {
			return RegexCharacterProfile{}, refused
		}
		next = end + 1
	}
	if next != last+1 {
		return RegexCharacterProfile{}, refused
	}
	previous := int32(-1)
	for index := 0; index < len(cases); index += 3 {
		for _, part := range cases[index : index+3] {
			if part < 0 || part > last {
				return RegexCharacterProfile{}, refused
			}
		}
		if cases[index] <= previous {
			return RegexCharacterProfile{}, refused
		}
		previous = cases[index]
	}
	return RegexCharacterProfile{
		ranges: slices.Clone(ranges), cases: slices.Clone(cases),
		rangesText: decimalText(ranges), casesText: decimalText(cases),
	}, nil
}

// MustNewRegexCharacterProfile is NewRegexCharacterProfile for parts known to be a profile, and
// panics on any other.
func MustNewRegexCharacterProfile(ranges, cases []int32) RegexCharacterProfile {
	return mustSetting(NewRegexCharacterProfile(ranges, cases))
}

// Valid reports whether the value was made by the type's constructor.
func (value RegexCharacterProfile) Valid() bool { return len(value.ranges) > 0 }

// Ranges is a copy of the class ranges.
func (value RegexCharacterProfile) Ranges() []int32 { return slices.Clone(value.ranges) }

// Cases is a copy of the case mappings.
func (value RegexCharacterProfile) Cases() []int32 { return slices.Clone(value.cases) }

// XPathPowerOfTenBits is the binary64 words of the decimal powers XPath's number reading
// multiplies by, in order. The zero value is no words.
type XPathPowerOfTenBits struct {
	words []uint64
	// The words as an expression reads them.
	text string
}

// NewXPathPowerOfTenBits refuses anything but 632 strictly increasing words of positive finite
// binary64 numbers. It keeps a copy.
func NewXPathPowerOfTenBits(words []uint64) (XPathPowerOfTenBits, error) {
	refused := &SettingError{
		Setting:  "XPathPowerOfTenBits",
		Expected: "632 strictly increasing words of positive finite binary64 numbers",
	}
	if len(words) != 632 {
		return XPathPowerOfTenBits{}, refused
	}
	previous := uint64(0)
	for _, word := range words {
		if word <= previous || word >= 0x7FF0000000000000 {
			return XPathPowerOfTenBits{}, refused
		}
		previous = word
	}
	var text strings.Builder
	for _, word := range words {
		fmt.Fprintf(&text, "%016x", word)
	}
	return XPathPowerOfTenBits{words: slices.Clone(words), text: text.String()}, nil
}

// MustNewXPathPowerOfTenBits is NewXPathPowerOfTenBits for words known to be the powers, and
// panics on any other.
func MustNewXPathPowerOfTenBits(words []uint64) XPathPowerOfTenBits {
	return mustSetting(NewXPathPowerOfTenBits(words))
}

// Valid reports whether the value was made by the type's constructor.
func (value XPathPowerOfTenBits) Valid() bool { return len(value.words) > 0 }

// Words is a copy of the words.
func (value XPathPowerOfTenBits) Words() []uint64 { return slices.Clone(value.words) }

// Settings is what is known of a server: any of the settings, and whether one that neither the
// application nor the server gives fails the connection, which only connecting reads. A setting
// that is absent, or holds no value it can have, is not known, which leaves unanswered what turns
// on it.
type Settings struct {
	ServerEncoding        Null[ServerEncoding]
	ClientEncoding        Null[ClientEncoding]
	DefaultCollation      Null[DefaultCollation]
	DefaultCtype          Null[DefaultCtype]
	RegexCharacterProfile Null[RegexCharacterProfile]
	NativeByteOrder       Null[NativeByteOrder]
	MaxIdentifierBytes    Null[MaxIdentifierBytes]
	Trigonometry          Null[Trigonometry]
	MathLibrary           Null[MathLibrary]
	ArrayNulls            Null[ArrayNulls]
	QuoteAllIdentifiers   Null[QuoteAllIdentifiers]
	ByteaOutput           Null[ByteaOutput]
	TimeZoneAbbreviations Null[TimeZoneAbbreviations]
	TimeZone              Null[TimeZone]
	IntervalStyle         Null[IntervalStyle]
	DateStyle             Null[DateStyle]
	XMLOption             Null[XMLOption]
	XMLBinary             Null[XMLBinary]
	TimeLocale            Null[TimeLocale]
	MoneyLocale           Null[MoneyLocale]
	NumericLocale         Null[NumericLocale]
	MoneyFractionDigits   Null[MoneyFractionDigits]
	ExtraFloatDigits      Null[ExtraFloatDigits]
	XPathRecursionLimit   Null[XPathRecursionLimit]
	XPathPowerOfTenBits   Null[XPathPowerOfTenBits]
	Strict                bool
}
