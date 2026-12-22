// Each setting a function reads, from the function's context, as the evaluator takes it. An
// enumerated setting is given as its place among the setting's values, counted from one.

use crate::settings::*;
use crate::*;

pub fn server_utf8(ctx: &impl HasServerEncoding) -> bool {
    *ctx.server_encoding() == ServerEncoding::Utf8
}

// A context that has the setting knows it.
pub fn server_known(ctx: &impl HasServerEncoding) -> bool {
    let _: &ServerEncoding = ctx.server_encoding();
    true
}

pub fn client_utf8(ctx: &impl HasClientEncoding) -> bool {
    match ctx.client_encoding() {
        ClientEncoding::Utf8 => true,
    }
}

pub fn default_collation_c(ctx: &impl HasDefaultCollation) -> bool {
    match ctx.default_collation() {
        DefaultCollation::C => true,
    }
}

pub fn default_ctype(ctx: &impl HasDefaultCtype) -> i32 {
    match ctx.default_ctype() {
        DefaultCtype::C => 1,
        DefaultCtype::CUtf8 => 2,
    }
}

pub fn regex_ranges(ctx: &impl HasRegexCharacterProfile) -> String {
    decimal_text(ctx.regex_character_profile().ranges())
}

pub fn regex_cases(ctx: &impl HasRegexCharacterProfile) -> String {
    decimal_text(ctx.regex_character_profile().cases())
}

pub fn native_byte_order(ctx: &impl HasNativeByteOrder) -> i32 {
    match ctx.native_byte_order() {
        NativeByteOrder::Little => 1,
        NativeByteOrder::Big => 2,
    }
}

pub fn identifier_limit(ctx: &impl HasMaxIdentifierBytes) -> i32 {
    ctx.max_identifier_bytes().get()
}

pub fn fdlibm(ctx: &impl HasTrigonometry) -> bool {
    match ctx.trigonometry() {
        Trigonometry::Fdlibm => true,
    }
}

pub fn musl(ctx: &impl HasMathLibrary) -> bool {
    match ctx.math_library() {
        MathLibrary::Musl => true,
    }
}

pub fn array_nulls(ctx: &impl HasArrayNulls) -> i32 {
    ctx.array_nulls().get().into()
}

pub fn quote_identifiers(ctx: &impl HasQuoteAllIdentifiers) -> i32 {
    ctx.quote_all_identifiers().get().into()
}

pub fn bytea_output(ctx: &impl HasByteaOutput) -> i32 {
    match ctx.bytea_output() {
        ByteaOutput::Hex => 1,
        ByteaOutput::Escape => 2,
    }
}

pub fn zone_abbreviations(ctx: &impl HasTimeZoneAbbreviations) -> bool {
    match ctx.time_zone_abbreviations() {
        TimeZoneAbbreviations::Default => true,
    }
}

pub fn time_zone(ctx: &impl HasTimeZone) -> String {
    ctx.time_zone().as_str().to_owned()
}

pub fn interval_style(ctx: &impl HasIntervalStyle) -> i32 {
    match ctx.interval_style() {
        IntervalStyle::Postgres => 1,
        IntervalStyle::PostgresVerbose => 2,
        IntervalStyle::SqlStandard => 3,
        IntervalStyle::Iso8601 => 4,
    }
}

pub fn date_order(ctx: &impl HasDateStyle) -> i32 {
    match ctx.date_style().order {
        DateStyleOrder::Mdy => 1,
        DateStyleOrder::Dmy => 2,
        DateStyleOrder::Ymd => 3,
    }
}

// SQL's and Postgres's output each differ by whether the day comes first.
pub fn date_output(ctx: &impl HasDateStyle) -> i32 {
    let style = ctx.date_style();
    let day_first = i32::from(style.order == DateStyleOrder::Dmy);
    match style.format {
        DateStyleFormat::Iso => 1,
        DateStyleFormat::Sql => 2 + day_first,
        DateStyleFormat::Postgres => 4 + day_first,
        DateStyleFormat::German => 6,
    }
}

pub fn xml_option(ctx: &impl HasXmlOption) -> i32 {
    match ctx.xml_option() {
        XmlOption::Document => 1,
        XmlOption::Content => 2,
    }
}

pub fn xml_binary(ctx: &impl HasXmlBinary) -> i32 {
    match ctx.xml_binary() {
        XmlBinary::Hex => 1,
        XmlBinary::Base64 => 2,
    }
}

pub fn time_locale_c(ctx: &impl HasTimeLocale) -> bool {
    match ctx.time_locale() {
        TimeLocale::C => true,
    }
}

pub fn money_locale_c(ctx: &impl HasMoneyLocale) -> bool {
    match ctx.money_locale() {
        MoneyLocale::C => true,
    }
}

pub fn numeric_locale_c(ctx: &impl HasNumericLocale) -> bool {
    match ctx.numeric_locale() {
        NumericLocale::C => true,
    }
}

pub fn money_digits(ctx: &impl HasMoneyFractionDigits) -> i32 {
    ctx.money_fraction_digits().get()
}

pub fn float_digits(ctx: &impl HasExtraFloatDigits) -> i32 {
    ctx.extra_float_digits().get()
}

// A context that has the setting knows it.
pub fn float_digits_known(ctx: &impl HasExtraFloatDigits) -> bool {
    let _: &ExtraFloatDigits = ctx.extra_float_digits();
    true
}

pub fn xpath_recursion(ctx: &impl HasXpathRecursionLimit) -> i32 {
    ctx.xpath_recursion_limit().get()
}

pub fn xpath_power_bits(ctx: &impl HasXpathPowerOfTenBits) -> String {
    ctx.xpath_power_of_ten_bits()
        .words()
        .iter()
        .map(|word| format!("{word:016x}"))
        .collect()
}

fn decimal_text(values: &[u32]) -> String {
    let mut text = String::with_capacity(8 * values.len());
    for (index, value) in values.iter().enumerate() {
        if index > 0 {
            text.push(',');
        }
        text.push_str(&value.to_string());
    }
    text
}
