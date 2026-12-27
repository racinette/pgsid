// Each setting as the evaluator takes it: one that is absent as the value that stands for a setting
// not known, which leaves unanswered what turns on it. An enumerated setting is given as its place
// among the setting's values, counted from one.

use crate::evaluator::pg_catalog as operations;
use crate::*;

pub fn server_utf8(settings: &Settings) -> bool {
    settings.server_encoding == Some(ServerEncoding::Utf8)
}

pub fn server_known(settings: &Settings) -> bool {
    settings.server_encoding.is_some()
}

pub fn client_utf8(settings: &Settings) -> bool {
    settings.client_encoding == Some(ClientEncoding::Utf8)
}

/// Whether the database's default collation orders text by its characters' code points.
pub fn default_order_codepoint(settings: &Settings) -> bool {
    codepoint_order(settings.default_collation.as_ref(), settings.regex_character_profile.as_ref())
}

pub(crate) fn codepoint_order(order: Option<&DefaultCollation>, profile: Option<&RegexCharacterProfile>) -> bool {
    let library = profile.and_then(RegexCharacterProfile::library).unwrap_or("");
    operations::setting_codepoint_order(order.map_or("", DefaultCollation::as_str), library)
}

pub fn default_ctype(settings: &Settings) -> &str {
    settings.default_ctype.as_ref().map_or("", DefaultCtype::as_str)
}

pub fn server_version(settings: &Settings) -> i32 {
    settings.server_version.map_or(0, ServerVersion::get)
}

pub fn regex_ranges(settings: &Settings) -> &str {
    settings.regex_character_profile.as_ref().map_or("", RegexCharacterProfile::ranges_text)
}

pub fn regex_cases(settings: &Settings) -> &str {
    settings.regex_character_profile.as_ref().map_or("", RegexCharacterProfile::cases_text)
}

pub fn native_byte_order(settings: &Settings) -> i32 {
    match settings.native_byte_order {
        None => 0,
        Some(NativeByteOrder::Little) => 1,
        Some(NativeByteOrder::Big) => 2,
    }
}

pub fn identifier_limit(settings: &Settings) -> i32 {
    settings.max_identifier_bytes.map_or(-1, MaxIdentifierBytes::get)
}

// musl's trigonometry is fdlibm's, so a server whose library is musl has it too.
pub fn fdlibm(settings: &Settings) -> bool {
    settings.trigonometry == Some(Trigonometry::Fdlibm) || musl(settings)
}

pub fn musl(settings: &Settings) -> bool {
    settings.math_library == Some(MathLibrary::Musl)
}

// One more than the sum of 1 where the library takes a binary prefix, 2 where it takes a
// hexadecimal one alone, and 4 where its long is 32 bits wide.
pub fn identifier_input(settings: &Settings) -> i32 {
    settings.identifier_input.map_or(0, |input| {
        1 + i32::from(input.binary_prefix)
            + 2 * i32::from(input.bare_hex_prefix)
            + 4 * i32::from(input.long_bits == LongBits::Bits32)
    })
}

pub fn array_nulls(settings: &Settings) -> i32 {
    settings.array_nulls.map_or(-1, |value| value.get().into())
}

pub fn quote_identifiers(settings: &Settings) -> i32 {
    settings.quote_all_identifiers.map_or(-1, |value| value.get().into())
}

pub fn bytea_output(settings: &Settings) -> i32 {
    match settings.bytea_output {
        None => 0,
        Some(ByteaOutput::Hex) => 1,
        Some(ByteaOutput::Escape) => 2,
    }
}

pub fn zone_abbreviations(settings: &Settings) -> bool {
    settings.time_zone_abbreviations == Some(TimeZoneAbbreviations::Default)
}

pub fn time_zone(settings: &Settings) -> &str {
    settings.time_zone.as_ref().map_or("", TimeZone::as_str)
}

pub fn interval_style(settings: &Settings) -> i32 {
    match settings.interval_style {
        None => 0,
        Some(IntervalStyle::Postgres) => 1,
        Some(IntervalStyle::PostgresVerbose) => 2,
        Some(IntervalStyle::SqlStandard) => 3,
        Some(IntervalStyle::Iso8601) => 4,
    }
}

pub fn date_order(settings: &Settings) -> i32 {
    match settings.date_style.map(|style| style.order) {
        None => 0,
        Some(DateStyleOrder::Mdy) => 1,
        Some(DateStyleOrder::Dmy) => 2,
        Some(DateStyleOrder::Ymd) => 3,
    }
}

// SQL's and Postgres's output each differ by whether the day comes first.
pub fn date_output(settings: &Settings) -> i32 {
    let Some(style) = &settings.date_style else { return 0 };
    let day_first = i32::from(style.order == DateStyleOrder::Dmy);
    match style.format {
        DateStyleFormat::Iso => 1,
        DateStyleFormat::Sql => 2 + day_first,
        DateStyleFormat::Postgres => 4 + day_first,
        DateStyleFormat::German => 6,
    }
}

pub fn xml_option(settings: &Settings) -> i32 {
    match settings.xml_option {
        None => 0,
        Some(XmlOption::Document) => 1,
        Some(XmlOption::Content) => 2,
    }
}

pub fn xml_binary(settings: &Settings) -> i32 {
    match settings.xml_binary {
        None => 0,
        Some(XmlBinary::Hex) => 1,
        Some(XmlBinary::Base64) => 2,
    }
}

pub fn time_locale_c(settings: &Settings) -> bool {
    settings.time_locale == Some(TimeLocale::C)
}

// The C locale's money is one of two fractional digits, which is what the server writes under it:
// with any other count given the locale is not that one, and neither is known.
pub fn money_locale_c(settings: &Settings) -> bool {
    settings.money_locale == Some(MoneyLocale::C)
        && settings.money_fraction_digits.map_or(2, MoneyFractionDigits::get) == 2
}

pub fn money_digits(settings: &Settings) -> i32 {
    if money_locale_c(settings) {
        2
    } else if settings.money_locale.is_some() {
        -1
    } else {
        settings.money_fraction_digits.map_or(-1, MoneyFractionDigits::get)
    }
}

pub fn numeric_locale_c(settings: &Settings) -> bool {
    settings.numeric_locale == Some(NumericLocale::C)
}

pub fn float_digits(settings: &Settings) -> i32 {
    settings.extra_float_digits.map_or(0, ExtraFloatDigits::get)
}

pub fn float_digits_known(settings: &Settings) -> bool {
    settings.extra_float_digits.is_some()
}

pub fn xpath_recursion(settings: &Settings) -> i32 {
    settings.xpath_recursion_limit.map_or(0, XpathRecursionLimit::get)
}

pub fn xpath_power_bits(settings: &Settings) -> &str {
    settings.xpath_power_of_ten_bits.as_ref().map_or("", XpathPowerOfTenBits::text)
}

/// Those of the settings named, by the names a panic gives them, that are not known. The server's
/// trigonometry is also known from its mathematics library, and its money's fractional digits from
/// its locale; its version tells nothing unless its character type is of the builtin provider.
pub fn absent(settings: &Settings, names: &[&'static str]) -> Vec<&'static str> {
    let known = |name: &str| match name {
        "serverEncoding" => settings.server_encoding.is_some(),
        "clientEncoding" => settings.client_encoding.is_some(),
        "defaultCollation" => settings.default_collation.is_some(),
        "defaultCtype" => settings.default_ctype.is_some(),
        "serverVersion" => settings.server_version.is_some() || !settings.default_ctype.as_ref().is_some_and(DefaultCtype::is_builtin),
        "regexCharacterProfile" => settings.regex_character_profile.is_some(),
        "nativeByteOrder" => settings.native_byte_order.is_some(),
        "maxIdentifierBytes" => settings.max_identifier_bytes.is_some(),
        "trigonometry" => fdlibm(settings),
        "mathLibrary" => settings.math_library.is_some(),
        "identifierInput" => settings.identifier_input.is_some(),
        "arrayNulls" => settings.array_nulls.is_some(),
        "quoteAllIdentifiers" => settings.quote_all_identifiers.is_some(),
        "byteaOutput" => settings.bytea_output.is_some(),
        "timeZoneAbbreviations" => settings.time_zone_abbreviations.is_some(),
        "timeZone" => settings.time_zone.is_some(),
        "intervalStyle" => settings.interval_style.is_some(),
        "dateStyle" => settings.date_style.is_some(),
        "xmlOption" => settings.xml_option.is_some(),
        "xmlBinary" => settings.xml_binary.is_some(),
        "timeLocale" => settings.time_locale.is_some(),
        "moneyLocale" => settings.money_locale.is_some(),
        "numericLocale" => settings.numeric_locale.is_some(),
        "moneyFractionDigits" => settings.money_fraction_digits.is_some() || settings.money_locale.is_some(),
        "extraFloatDigits" => settings.extra_float_digits.is_some(),
        "xpathRecursionLimit" => settings.xpath_recursion_limit.is_some(),
        "xpathPowerOfTenBits" => settings.xpath_power_of_ten_bits.is_some(),
        _ => panic!("pgsid: no setting is named {name}"),
    };
    names.iter().copied().filter(|name| !known(name)).collect()
}

/// A name as the server's messages write it: quoted under quote_all_identifiers.
pub fn message_name<'a>(settings: &Settings, plain: &'a str, quoted: &'a str) -> &'a str {
    if quote_identifiers(settings) == 1 {
        quoted
    } else {
        plain
    }
}

/// A check's hint: of its sentences, those its settings leave to say.
pub fn hint(sentences: &[(bool, &str)]) -> String {
    let said: Vec<&str> =
        sentences.iter().filter(|(said, _)| *said).map(|(_, sentence)| *sentence).collect();
    said.join(" ")
}
