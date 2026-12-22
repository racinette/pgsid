// Each setting a CHECK reads as the evaluator takes it, from settings that may lack it: one that is
// absent is given as the value that stands for a setting not known, which leaves undecided what
// turns on it. An enumerated setting is given as its place among the setting's values, counted
// from one.

use crate::setting_arguments as given;
use crate::*;

pub fn server_utf8(settings: &Settings) -> bool {
    settings.server_encoding.as_ref().is_some_and(given::server_utf8)
}

pub fn server_known(settings: &Settings) -> bool {
    settings.server_encoding.is_some()
}

pub fn client_utf8(settings: &Settings) -> bool {
    settings.client_encoding.as_ref().is_some_and(given::client_utf8)
}

pub fn default_collation_c(settings: &Settings) -> bool {
    settings.default_collation.as_ref().is_some_and(given::default_collation_c)
}

pub fn default_ctype(settings: &Settings) -> i32 {
    settings.default_ctype.as_ref().map_or(0, given::default_ctype)
}

pub fn regex_ranges(settings: &Settings) -> &str {
    settings.regex_character_profile.as_ref().map_or("", RegexCharacterProfile::ranges_text)
}

pub fn regex_cases(settings: &Settings) -> &str {
    settings.regex_character_profile.as_ref().map_or("", RegexCharacterProfile::cases_text)
}

pub fn native_byte_order(settings: &Settings) -> i32 {
    settings.native_byte_order.as_ref().map_or(0, given::native_byte_order)
}

pub fn identifier_limit(settings: &Settings) -> i32 {
    settings.max_identifier_bytes.as_ref().map_or(-1, given::identifier_limit)
}

// musl's trigonometry is fdlibm's, so a server whose library is musl has it too.
pub fn fdlibm(settings: &Settings) -> bool {
    settings.trigonometry.as_ref().is_some_and(given::fdlibm) || musl(settings)
}

pub fn musl(settings: &Settings) -> bool {
    settings.math_library.as_ref().is_some_and(given::musl)
}

pub fn array_nulls(settings: &Settings) -> i32 {
    settings.array_nulls.as_ref().map_or(-1, given::array_nulls)
}

pub fn quote_identifiers(settings: &Settings) -> i32 {
    settings.quote_all_identifiers.as_ref().map_or(-1, given::quote_identifiers)
}

pub fn bytea_output(settings: &Settings) -> i32 {
    settings.bytea_output.as_ref().map_or(0, given::bytea_output)
}

pub fn zone_abbreviations(settings: &Settings) -> bool {
    settings.time_zone_abbreviations.as_ref().is_some_and(given::zone_abbreviations)
}

pub fn time_zone(settings: &Settings) -> &str {
    settings.time_zone.as_ref().map_or("", TimeZone::as_str)
}

pub fn interval_style(settings: &Settings) -> i32 {
    settings.interval_style.as_ref().map_or(0, given::interval_style)
}

pub fn date_order(settings: &Settings) -> i32 {
    settings.date_style.as_ref().map_or(0, given::date_order)
}

pub fn date_output(settings: &Settings) -> i32 {
    settings.date_style.as_ref().map_or(0, given::date_output)
}

pub fn xml_option(settings: &Settings) -> i32 {
    settings.xml_option.as_ref().map_or(0, given::xml_option)
}

pub fn xml_binary(settings: &Settings) -> i32 {
    settings.xml_binary.as_ref().map_or(0, given::xml_binary)
}

pub fn time_locale_c(settings: &Settings) -> bool {
    settings.time_locale.as_ref().is_some_and(given::time_locale_c)
}

// A CHECK takes the C locale's money for one of two fractional digits, which is what the server
// writes under it: with any other count given the locale is not that one, and neither is known.
pub fn money_locale_c(settings: &Settings) -> bool {
    settings.money_locale.as_ref().is_some_and(given::money_locale_c)
        && settings.money_fraction_digits.as_ref().map_or(2, given::money_digits) == 2
}

pub fn money_digits(settings: &Settings) -> i32 {
    if money_locale_c(settings) {
        2
    } else if settings.money_locale.is_some() {
        -1
    } else {
        settings.money_fraction_digits.as_ref().map_or(-1, given::money_digits)
    }
}

pub fn numeric_locale_c(settings: &Settings) -> bool {
    settings.numeric_locale.as_ref().is_some_and(given::numeric_locale_c)
}

pub fn float_digits(settings: &Settings) -> i32 {
    settings.extra_float_digits.as_ref().map_or(0, given::float_digits)
}

pub fn float_digits_known(settings: &Settings) -> bool {
    settings.extra_float_digits.is_some()
}

pub fn xpath_recursion(settings: &Settings) -> i32 {
    settings.xpath_recursion_limit.as_ref().map_or(0, given::xpath_recursion)
}

pub fn xpath_power_bits(settings: &Settings) -> &str {
    settings.xpath_power_of_ten_bits.as_ref().map_or("", XpathPowerOfTenBits::text)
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
