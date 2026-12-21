package pgsid

// Settings are the facts of a database and its sessions that a value's reading or a function's
// answer can turn on, each as the project declares it. A field that is not Valid is not declared:
// a call that needs it answers that the value is undecided and names the field, and never takes a
// default. A Settings is passed by value and nothing here keeps one.
type Settings struct {
	// "C".
	DefaultCollation Null[string]
	// "C" or "C.UTF-8".
	DefaultCtype          Null[string]
	RegexCharacterProfile Null[RegexCharacterProfile]
	// "UTF8", "SQL_ASCII" or "LATIN1".
	ServerEncoding Null[string]
	// "little" or "big".
	NativeByteOrder    Null[string]
	MaxIdentifierBytes Null[int32]
	// "fdlibm".
	Trigonometry Null[string]
	// "musl".
	MathLibrary         Null[string]
	ArrayNulls          Null[bool]
	QuoteAllIdentifiers Null[bool]
	// "hex" or "escape".
	ByteaOutput Null[string]
	// "Default".
	TimeZoneAbbreviations Null[string]
	TimeZone              Null[string]
	// "postgres", "postgres_verbose", "sql_standard" or "iso_8601".
	IntervalStyle Null[string]
	DateStyle     Null[DateStyle]
	// "document" or "content".
	XMLOption Null[string]
	// "base64" or "hex".
	XMLBinary Null[string]
	// "C".
	TimeLocale Null[string]
	// "C".
	MoneyLocale Null[string]
	// "C".
	NumericLocale       Null[string]
	MoneyFractionDigits Null[int32]
	ExtraFloatDigits    Null[int32]
	XPathRecursionLimit Null[int32]
	// The binary64 words of the decimal powers, each as sixteen hexadecimal digits.
	XPathPowerOfTenBits Null[[]string]
	// "UTF8".
	ClientEncoding Null[string]
}

// DateStyle is the DateStyle setting: its format, "ISO", "SQL", "Postgres" or "German", and its
// field order, "MDY", "DMY" or "YMD".
type DateStyle struct{ Format, Order string }

// RegexCharacterProfile is the character classes and case mappings of the database's locale, as
// code points: the bounds of each class's ranges, and each pair of a character and its other case.
type RegexCharacterProfile struct{ Ranges, Cases []int32 }
