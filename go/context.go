package pgsid

import "strings"

// A context holds the settings a function reads. The function's context parameter is an interface
// with a method for each setting it reads, so a context with those and any others fits it: a
// struct embedding the settings' types, one setting alone, or a PgContext, which has every one.

// The setting a context gives a function. A context can hold a type's zero value, which for most
// settings is no value they can have, so reading one that is not panics, naming the setting.
func givenSetting[T interface{ Valid() bool }](value T, setting string) T {
	if !value.Valid() {
		panic(&SettingError{Setting: setting, Expected: "a value it can have where a context holds it"})
	}
	return value
}

// HasServerEncoding is a context with that setting.
type HasServerEncoding interface{ ServerEncodingSetting() ServerEncoding }

// HasClientEncoding is a context with that setting.
type HasClientEncoding interface{ ClientEncodingSetting() ClientEncoding }

// HasDefaultCollation is a context with that setting.
type HasDefaultCollation interface{ DefaultCollationSetting() DefaultCollation }

// HasDefaultCtype is a context with that setting.
type HasDefaultCtype interface{ DefaultCtypeSetting() DefaultCtype }

// HasRegexCharacterProfile is a context with that setting.
type HasRegexCharacterProfile interface{ RegexCharacterProfileSetting() RegexCharacterProfile }

// HasNativeByteOrder is a context with that setting.
type HasNativeByteOrder interface{ NativeByteOrderSetting() NativeByteOrder }

// HasMaxIdentifierBytes is a context with that setting.
type HasMaxIdentifierBytes interface{ MaxIdentifierBytesSetting() MaxIdentifierBytes }

// HasTrigonometry is a context with that setting.
type HasTrigonometry interface{ TrigonometrySetting() Trigonometry }

// HasMathLibrary is a context with that setting.
type HasMathLibrary interface{ MathLibrarySetting() MathLibrary }

// HasArrayNulls is a context with that setting.
type HasArrayNulls interface{ ArrayNullsSetting() ArrayNulls }

// HasQuoteAllIdentifiers is a context with that setting.
type HasQuoteAllIdentifiers interface{ QuoteAllIdentifiersSetting() QuoteAllIdentifiers }

// HasByteaOutput is a context with that setting.
type HasByteaOutput interface{ ByteaOutputSetting() ByteaOutput }

// HasTimeZoneAbbreviations is a context with that setting.
type HasTimeZoneAbbreviations interface{ TimeZoneAbbreviationsSetting() TimeZoneAbbreviations }

// HasTimeZone is a context with that setting.
type HasTimeZone interface{ TimeZoneSetting() TimeZone }

// HasIntervalStyle is a context with that setting.
type HasIntervalStyle interface{ IntervalStyleSetting() IntervalStyle }

// HasDateStyle is a context with that setting.
type HasDateStyle interface{ DateStyleSetting() DateStyle }

// HasXMLOption is a context with that setting.
type HasXMLOption interface{ XMLOptionSetting() XMLOption }

// HasXMLBinary is a context with that setting.
type HasXMLBinary interface{ XMLBinarySetting() XMLBinary }

// HasTimeLocale is a context with that setting.
type HasTimeLocale interface{ TimeLocaleSetting() TimeLocale }

// HasMoneyLocale is a context with that setting.
type HasMoneyLocale interface{ MoneyLocaleSetting() MoneyLocale }

// HasNumericLocale is a context with that setting.
type HasNumericLocale interface{ NumericLocaleSetting() NumericLocale }

// HasMoneyFractionDigits is a context with that setting.
type HasMoneyFractionDigits interface{ MoneyFractionDigitsSetting() MoneyFractionDigits }

// HasExtraFloatDigits is a context with that setting.
type HasExtraFloatDigits interface{ ExtraFloatDigitsSetting() ExtraFloatDigits }

// HasXPathRecursionLimit is a context with that setting.
type HasXPathRecursionLimit interface{ XPathRecursionLimitSetting() XPathRecursionLimit }

// HasXPathPowerOfTenBits is a context with that setting.
type HasXPathPowerOfTenBits interface{ XPathPowerOfTenBitsSetting() XPathPowerOfTenBits }

// Each setting is itself a context of one. The method's name differs from the type's, which a
// struct embedding the type takes for its field.

func (value ServerEncoding) ServerEncodingSetting() ServerEncoding {
	return givenSetting(value, "ServerEncoding")
}
func (value ClientEncoding) ClientEncodingSetting() ClientEncoding {
	return givenSetting(value, "ClientEncoding")
}
func (value DefaultCollation) DefaultCollationSetting() DefaultCollation {
	return givenSetting(value, "DefaultCollation")
}
func (value DefaultCtype) DefaultCtypeSetting() DefaultCtype {
	return givenSetting(value, "DefaultCtype")
}
func (value RegexCharacterProfile) RegexCharacterProfileSetting() RegexCharacterProfile {
	return givenSetting(value, "RegexCharacterProfile")
}
func (value NativeByteOrder) NativeByteOrderSetting() NativeByteOrder {
	return givenSetting(value, "NativeByteOrder")
}
func (value MaxIdentifierBytes) MaxIdentifierBytesSetting() MaxIdentifierBytes {
	return givenSetting(value, "MaxIdentifierBytes")
}
func (value Trigonometry) TrigonometrySetting() Trigonometry {
	return givenSetting(value, "Trigonometry")
}
func (value MathLibrary) MathLibrarySetting() MathLibrary                         { return givenSetting(value, "MathLibrary") }
func (value ArrayNulls) ArrayNullsSetting() ArrayNulls                            { return value }
func (value QuoteAllIdentifiers) QuoteAllIdentifiersSetting() QuoteAllIdentifiers { return value }
func (value ByteaOutput) ByteaOutputSetting() ByteaOutput                         { return givenSetting(value, "ByteaOutput") }
func (value TimeZoneAbbreviations) TimeZoneAbbreviationsSetting() TimeZoneAbbreviations {
	return givenSetting(value, "TimeZoneAbbreviations")
}
func (value TimeZone) TimeZoneSetting() TimeZone { return givenSetting(value, "TimeZone") }
func (value IntervalStyle) IntervalStyleSetting() IntervalStyle {
	return givenSetting(value, "IntervalStyle")
}
func (value DateStyle) DateStyleSetting() DateStyle       { return givenSetting(value, "DateStyle") }
func (value XMLOption) XMLOptionSetting() XMLOption       { return givenSetting(value, "XMLOption") }
func (value XMLBinary) XMLBinarySetting() XMLBinary       { return givenSetting(value, "XMLBinary") }
func (value TimeLocale) TimeLocaleSetting() TimeLocale    { return givenSetting(value, "TimeLocale") }
func (value MoneyLocale) MoneyLocaleSetting() MoneyLocale { return givenSetting(value, "MoneyLocale") }
func (value NumericLocale) NumericLocaleSetting() NumericLocale {
	return givenSetting(value, "NumericLocale")
}
func (value MoneyFractionDigits) MoneyFractionDigitsSetting() MoneyFractionDigits {
	return givenSetting(value, "MoneyFractionDigits")
}
func (value ExtraFloatDigits) ExtraFloatDigitsSetting() ExtraFloatDigits {
	return givenSetting(value, "ExtraFloatDigits")
}
func (value XPathRecursionLimit) XPathRecursionLimitSetting() XPathRecursionLimit {
	return givenSetting(value, "XPathRecursionLimit")
}
func (value XPathPowerOfTenBits) XPathPowerOfTenBitsSetting() XPathPowerOfTenBits {
	return givenSetting(value, "XPathPowerOfTenBits")
}

// PgContext has every setting. NewPgContext makes one.
type PgContext struct{ everySetting }

type everySetting struct {
	ServerEncoding
	ClientEncoding
	DefaultCollation
	DefaultCtype
	RegexCharacterProfile
	NativeByteOrder
	MaxIdentifierBytes
	Trigonometry
	MathLibrary
	ArrayNulls
	QuoteAllIdentifiers
	ByteaOutput
	TimeZoneAbbreviations
	TimeZone
	IntervalStyle
	DateStyle
	XMLOption
	XMLBinary
	TimeLocale
	MoneyLocale
	NumericLocale
	MoneyFractionDigits
	ExtraFloatDigits
	XPathRecursionLimit
	XPathPowerOfTenBits
}

// Settings is what an application assumes about a server: any of the settings, and whether one
// that neither it nor the server gives fails the connection.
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

// ContextError says why settings make no PgContext: the settings that are missing, and those
// given a value they cannot have.
type ContextError struct{ Missing, Invalid []string }

func (e *ContextError) Error() string {
	var problems []string
	if len(e.Missing) > 0 {
		problems = append(problems, "lacks "+strings.Join(e.Missing, ", "))
	}
	if len(e.Invalid) > 0 {
		problems = append(problems, "holds no value the setting can have for "+strings.Join(e.Invalid, ", "))
	}
	return "pgsid: the context " + strings.Join(problems, " and ")
}

func (e *ContextError) take(setting string, given, valid bool) {
	switch {
	case !given:
		e.Missing = append(e.Missing, setting)
	case !valid:
		e.Invalid = append(e.Invalid, setting)
	}
}

// NewPgContext refuses settings of which one is missing or is no value it can have. The error is
// a *ContextError, which names each.
func NewPgContext(settings Settings) (PgContext, error) {
	var refused ContextError
	refused.take("ServerEncoding", settings.ServerEncoding.Valid, settings.ServerEncoding.V.Valid())
	refused.take("ClientEncoding", settings.ClientEncoding.Valid, settings.ClientEncoding.V.Valid())
	refused.take("DefaultCollation", settings.DefaultCollation.Valid, settings.DefaultCollation.V.Valid())
	refused.take("DefaultCtype", settings.DefaultCtype.Valid, settings.DefaultCtype.V.Valid())
	refused.take("RegexCharacterProfile", settings.RegexCharacterProfile.Valid, settings.RegexCharacterProfile.V.Valid())
	refused.take("NativeByteOrder", settings.NativeByteOrder.Valid, settings.NativeByteOrder.V.Valid())
	refused.take("MaxIdentifierBytes", settings.MaxIdentifierBytes.Valid, settings.MaxIdentifierBytes.V.Valid())
	refused.take("Trigonometry", settings.Trigonometry.Valid, settings.Trigonometry.V.Valid())
	refused.take("MathLibrary", settings.MathLibrary.Valid, settings.MathLibrary.V.Valid())
	refused.take("ArrayNulls", settings.ArrayNulls.Valid, true)
	refused.take("QuoteAllIdentifiers", settings.QuoteAllIdentifiers.Valid, true)
	refused.take("ByteaOutput", settings.ByteaOutput.Valid, settings.ByteaOutput.V.Valid())
	refused.take("TimeZoneAbbreviations", settings.TimeZoneAbbreviations.Valid, settings.TimeZoneAbbreviations.V.Valid())
	refused.take("TimeZone", settings.TimeZone.Valid, settings.TimeZone.V.Valid())
	refused.take("IntervalStyle", settings.IntervalStyle.Valid, settings.IntervalStyle.V.Valid())
	refused.take("DateStyle", settings.DateStyle.Valid, settings.DateStyle.V.Valid())
	refused.take("XMLOption", settings.XMLOption.Valid, settings.XMLOption.V.Valid())
	refused.take("XMLBinary", settings.XMLBinary.Valid, settings.XMLBinary.V.Valid())
	refused.take("TimeLocale", settings.TimeLocale.Valid, settings.TimeLocale.V.Valid())
	refused.take("MoneyLocale", settings.MoneyLocale.Valid, settings.MoneyLocale.V.Valid())
	refused.take("NumericLocale", settings.NumericLocale.Valid, settings.NumericLocale.V.Valid())
	refused.take("MoneyFractionDigits", settings.MoneyFractionDigits.Valid, settings.MoneyFractionDigits.V.Valid())
	refused.take("ExtraFloatDigits", settings.ExtraFloatDigits.Valid, settings.ExtraFloatDigits.V.Valid())
	refused.take("XPathRecursionLimit", settings.XPathRecursionLimit.Valid, settings.XPathRecursionLimit.V.Valid())
	refused.take("XPathPowerOfTenBits", settings.XPathPowerOfTenBits.Valid, settings.XPathPowerOfTenBits.V.Valid())
	if len(refused.Missing)+len(refused.Invalid) > 0 {
		return PgContext{}, &refused
	}
	return PgContext{everySetting{
		ServerEncoding:        settings.ServerEncoding.V,
		ClientEncoding:        settings.ClientEncoding.V,
		DefaultCollation:      settings.DefaultCollation.V,
		DefaultCtype:          settings.DefaultCtype.V,
		RegexCharacterProfile: settings.RegexCharacterProfile.V,
		NativeByteOrder:       settings.NativeByteOrder.V,
		MaxIdentifierBytes:    settings.MaxIdentifierBytes.V,
		Trigonometry:          settings.Trigonometry.V,
		MathLibrary:           settings.MathLibrary.V,
		ArrayNulls:            settings.ArrayNulls.V,
		QuoteAllIdentifiers:   settings.QuoteAllIdentifiers.V,
		ByteaOutput:           settings.ByteaOutput.V,
		TimeZoneAbbreviations: settings.TimeZoneAbbreviations.V,
		TimeZone:              settings.TimeZone.V,
		IntervalStyle:         settings.IntervalStyle.V,
		DateStyle:             settings.DateStyle.V,
		XMLOption:             settings.XMLOption.V,
		XMLBinary:             settings.XMLBinary.V,
		TimeLocale:            settings.TimeLocale.V,
		MoneyLocale:           settings.MoneyLocale.V,
		NumericLocale:         settings.NumericLocale.V,
		MoneyFractionDigits:   settings.MoneyFractionDigits.V,
		ExtraFloatDigits:      settings.ExtraFloatDigits.V,
		XPathRecursionLimit:   settings.XPathRecursionLimit.V,
		XPathPowerOfTenBits:   settings.XPathPowerOfTenBits.V,
	}}, nil
}
