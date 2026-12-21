use pgsid::{
    ArrayNulls, DateStyle, DateStyleFormat, DateStyleOrder, ExtraFloatDigits, RegexCharacterProfile,
    ServerEncoding, TimeZone, XpathPowerOfTenBits,
};

// Each setting is a constant of its own type.
const SERVER_ENCODING: ServerEncoding = ServerEncoding::Utf8;
const EXTRA_FLOAT_DIGITS: ExtraFloatDigits = ExtraFloatDigits::declared(-3);
const ARRAY_NULLS: ArrayNulls = ArrayNulls::new(true);
const DATE_STYLE: DateStyle = DateStyle::new(DateStyleFormat::Iso, DateStyleOrder::Mdy);
const TIME_ZONE: TimeZone = TimeZone::declared("Europe/Paris");
const REGEX_CHARACTER_PROFILE: RegexCharacterProfile =
    RegexCharacterProfile::declared(&[0, 64, 0, 65, 0x10FFFF, 1], &[65, 97, 65]);
const _: () = assert!(pgsid::version_is(env!("CARGO_PKG_VERSION")));
const _: () = assert!(!pgsid::version_is("0.0.0"));

#[test]
fn a_setting_is_a_constant_of_its_own_type() {
    assert_eq!(SERVER_ENCODING.as_str(), "UTF8");
    assert_eq!(EXTRA_FLOAT_DIGITS.get(), -3);
    assert!(ARRAY_NULLS.get());
    assert_eq!(DATE_STYLE.order.to_string(), "MDY");
    assert_eq!(TIME_ZONE.as_str(), "Europe/Paris");
    assert_eq!(REGEX_CHARACTER_PROFILE.cases(), &[65, 97, 65]);
}

#[test]
fn a_constructor_refuses_what_the_setting_cannot_hold() {
    assert_eq!("LATIN1".parse(), Ok(ServerEncoding::Latin1));
    let refused = "WIN1252".parse::<ServerEncoding>().unwrap_err();
    assert_eq!(refused.setting(), "ServerEncoding");
    assert_eq!(
        refused.to_string(),
        "pgsid: ServerEncoding must be `UTF8`, `SQL_ASCII` or `LATIN1`"
    );
    assert!(ExtraFloatDigits::new(4).is_err());
    assert!(ExtraFloatDigits::new(-15).is_ok());
    // A setting read at run time holds owned text in the same type.
    assert_eq!(TimeZone::new(String::from("UTC")).unwrap().as_str(), "UTC");
    assert!(TimeZone::new("").is_err());
    assert!(TimeZone::new("a\0b").is_err());
    assert!(TimeZone::new("z".repeat(256)).is_err());
    assert!(RegexCharacterProfile::new(vec![0, 64, 0], vec![]).is_err());
    assert!(RegexCharacterProfile::new(vec![0, 0x10FFFF, 0], vec![65, 97, 65, 65, 97, 65]).is_err());
    assert!(XpathPowerOfTenBits::new(vec![1, 2, 3]).is_err());
    let words: Vec<u64> = (1..=632).collect();
    assert_eq!(XpathPowerOfTenBits::new(words).unwrap().words().len(), 632);
}

#[test]
fn the_version_constant_is_the_manifest_version() {
    assert_eq!(pgsid::VERSION, env!("CARGO_PKG_VERSION"));
}
