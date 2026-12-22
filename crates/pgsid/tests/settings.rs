use pgsid::{
    ArrayNulls, Collation, DateStyle, DateStyleFormat, DateStyleOrder, ExtraFloatDigits,
    IdentifierInput, LongBits, MathLibrary, MoneyLocale, RegexCharacterProfile, ServerEncoding, Settings, TimeZone,
    XpathPowerOfTenBits,
};

// Each setting is a constant of its own type.
const SERVER_ENCODING: ServerEncoding = ServerEncoding::Utf8;
const EXTRA_FLOAT_DIGITS: ExtraFloatDigits = ExtraFloatDigits::declared(-3);
const ARRAY_NULLS: ArrayNulls = ArrayNulls::new(true);
const DATE_STYLE: DateStyle = DateStyle::new(DateStyleFormat::Iso, DateStyleOrder::Mdy);
const IDENTIFIER_INPUT: IdentifierInput = IdentifierInput::new(true, false, LongBits::Bits64);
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
    assert!(IDENTIFIER_INPUT.binary_prefix && !IDENTIFIER_INPUT.bare_hex_prefix);
    assert_eq!(IDENTIFIER_INPUT.long_bits.get(), 64);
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

#[test]
fn settings_are_each_optional() {
    let assumed = Settings { time_zone: Some(TIME_ZONE), strict: true, ..Settings::default() };
    assert_eq!(assumed.time_zone, Some(TIME_ZONE));
    assert_eq!(assumed.server_encoding, None);
    assert!(assumed.strict && !Settings::default().strict);
}

#[test]
fn names_the_settings_asked_that_are_absent() {
    let absent = pgsid::setting_arguments::absent;
    let names =
        ["timeZone", "dateStyle", "trigonometry", "mathLibrary", "moneyLocale", "moneyFractionDigits"];
    assert_eq!(absent(&Settings::default(), &names), names);
    let known = Settings { time_zone: Some(TIME_ZONE), ..Settings::default() };
    assert_eq!(absent(&known, &names), names[1..]);
    // The library says what the trigonometry is, and the locale how many digits money has.
    let known = Settings { math_library: Some(MathLibrary::Musl), ..Settings::default() };
    assert_eq!(absent(&known, &names[2..4]), Vec::<&str>::new());
    let known = Settings { money_locale: Some(MoneyLocale::C), ..Settings::default() };
    assert_eq!(absent(&known, &names[4..]), Vec::<&str>::new());
}

#[test]
fn c_and_posix_are_whole_collations() {
    for (collation, name) in [(Collation::C, "C"), (Collation::POSIX, "POSIX")] {
        assert_eq!(collation.name, name);
        assert!(!collation.is_default && collation.deterministic);
        assert_eq!(collation.order.unwrap().as_str(), "C");
        assert_eq!(collation.character_type.unwrap().as_str(), "C");
        // The parts are written as they are, so what a constructor refuses is not in them.
        let profile = collation.regex_character_profile.unwrap();
        assert_eq!(
            RegexCharacterProfile::new(profile.ranges().to_vec(), profile.cases().to_vec()),
            Ok(profile)
        );
    }
}

#[test]
fn an_unanswered_call_panics_with_what_it_waits_on() {
    let text = |call: fn()| {
        *std::panic::catch_unwind(call).unwrap_err().downcast::<String>().unwrap()
    };
    assert_eq!(
        text(|| pgsid::unanswered("sin(double precision)", "It is not implemented.", &[], None)),
        "pgsid: sin(double precision) is unanswered: It is not implemented."
    );
    assert_eq!(
        text(|| pgsid::unanswered(
            "lower(text)",
            "It is not implemented.",
            &["serverEncoding"],
            Some(("en_US.utf8", "character type")),
        )),
        "pgsid: lower(text) is unanswered: It is not implemented. \
         (waits on serverEncoding, the character type of collation \"en_US.utf8\")"
    );
}
