//! The settings of a database and its sessions, as a project declares them.

use std::borrow::Cow;

/// The facts of a database and its sessions that a value's reading or a function's answer can turn
/// on, each as the project declares it. A field that is `None` is not declared: a call that needs
/// it answers that the value is undecided and names the field, and never takes a default. Nothing
/// in the crate keeps one; a call that reads a setting is given the settings.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Settings {
    /// `"C"`.
    pub default_collation: Option<Cow<'static, str>>,
    /// `"C"` or `"C.UTF-8"`.
    pub default_ctype: Option<Cow<'static, str>>,
    pub regex_character_profile: Option<RegexCharacterProfile>,
    /// `"UTF8"`, `"SQL_ASCII"` or `"LATIN1"`.
    pub server_encoding: Option<Cow<'static, str>>,
    /// `"little"` or `"big"`.
    pub native_byte_order: Option<Cow<'static, str>>,
    pub max_identifier_bytes: Option<i32>,
    /// `"fdlibm"`.
    pub trigonometry: Option<Cow<'static, str>>,
    /// `"musl"`.
    pub math_library: Option<Cow<'static, str>>,
    pub array_nulls: Option<bool>,
    pub quote_all_identifiers: Option<bool>,
    /// `"hex"` or `"escape"`.
    pub bytea_output: Option<Cow<'static, str>>,
    /// `"Default"`.
    pub time_zone_abbreviations: Option<Cow<'static, str>>,
    pub time_zone: Option<Cow<'static, str>>,
    /// `"postgres"`, `"postgres_verbose"`, `"sql_standard"` or `"iso_8601"`.
    pub interval_style: Option<Cow<'static, str>>,
    pub date_style: Option<DateStyle>,
    /// `"document"` or `"content"`.
    pub xml_option: Option<Cow<'static, str>>,
    /// `"base64"` or `"hex"`.
    pub xml_binary: Option<Cow<'static, str>>,
    /// `"C"`.
    pub time_locale: Option<Cow<'static, str>>,
    /// `"C"`.
    pub money_locale: Option<Cow<'static, str>>,
    /// `"C"`.
    pub numeric_locale: Option<Cow<'static, str>>,
    pub money_fraction_digits: Option<i32>,
    pub extra_float_digits: Option<i32>,
    pub xpath_recursion_limit: Option<i32>,
    /// The binary64 words of the decimal powers, each as sixteen hexadecimal digits.
    pub xpath_power_of_ten_bits: Option<Cow<'static, [Cow<'static, str>]>>,
    /// `"UTF8"`.
    pub client_encoding: Option<Cow<'static, str>>,
}

impl Settings {
    /// The settings of a project that declares none.
    pub const fn new() -> Self {
        Self {
            default_collation: None,
            default_ctype: None,
            regex_character_profile: None,
            server_encoding: None,
            native_byte_order: None,
            max_identifier_bytes: None,
            trigonometry: None,
            math_library: None,
            array_nulls: None,
            quote_all_identifiers: None,
            bytea_output: None,
            time_zone_abbreviations: None,
            time_zone: None,
            interval_style: None,
            date_style: None,
            xml_option: None,
            xml_binary: None,
            time_locale: None,
            money_locale: None,
            numeric_locale: None,
            money_fraction_digits: None,
            extra_float_digits: None,
            xpath_recursion_limit: None,
            xpath_power_of_ten_bits: None,
            client_encoding: None,
        }
    }
}

impl Default for Settings {
    fn default() -> Self {
        Self::new()
    }
}

/// The `DateStyle` setting: its format, `"ISO"`, `"SQL"`, `"Postgres"` or `"German"`, and its
/// field order, `"MDY"`, `"DMY"` or `"YMD"`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DateStyle {
    pub format: Cow<'static, str>,
    pub order: Cow<'static, str>,
}

/// The character classes and case mappings of the database's locale, as code points: the bounds
/// of each class's ranges, and each pair of a character and its other case.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegexCharacterProfile {
    pub ranges: Cow<'static, [u32]>,
    pub cases: Cow<'static, [u32]>,
}
