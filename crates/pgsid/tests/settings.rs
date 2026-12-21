use std::borrow::Cow;

use pgsid::{DateStyle, RegexCharacterProfile, Settings};

// Every field is a constant expression, so a project's settings are a constant.
const DECLARED: Settings = Settings {
    server_encoding: Some(Cow::Borrowed("UTF8")),
    extra_float_digits: Some(-3),
    array_nulls: Some(true),
    date_style: Some(DateStyle { format: Cow::Borrowed("ISO"), order: Cow::Borrowed("MDY") }),
    regex_character_profile: Some(RegexCharacterProfile {
        ranges: Cow::Borrowed(&[1, 2, 3]),
        cases: Cow::Borrowed(&[]),
    }),
    xpath_power_of_ten_bits: Some(Cow::Borrowed(&[Cow::Borrowed("0000000000000001")])),
    default_collation: None,
    default_ctype: None,
    native_byte_order: None,
    max_identifier_bytes: None,
    trigonometry: None,
    math_library: None,
    quote_all_identifiers: None,
    bytea_output: None,
    time_zone_abbreviations: None,
    time_zone: None,
    interval_style: None,
    xml_option: None,
    xml_binary: None,
    time_locale: None,
    money_locale: None,
    numeric_locale: None,
    money_fraction_digits: None,
    xpath_recursion_limit: None,
    client_encoding: None,
};
const NONE: Settings = Settings::new();
const _: () = assert!(pgsid::version_is(env!("CARGO_PKG_VERSION")));
const _: () = assert!(!pgsid::version_is("0.0.0"));

#[test]
fn settings_are_a_constant_of_optional_fields() {
    assert_eq!(DECLARED.server_encoding.as_deref(), Some("UTF8"));
    assert_eq!(DECLARED.extra_float_digits, Some(-3));
    assert_eq!(NONE, Settings::default());
    assert_eq!(NONE.server_encoding, None);
    // A settings value read at run time holds owned text in the same type.
    let read = Settings { time_zone: Some(Cow::Owned(String::from("UTC"))), ..Settings::new() };
    assert_eq!(read.time_zone.as_deref(), Some("UTC"));
}

#[test]
fn the_version_constant_is_the_manifest_version() {
    assert_eq!(pgsid::VERSION, env!("CARGO_PKG_VERSION"));
}
