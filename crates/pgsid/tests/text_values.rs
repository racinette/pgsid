use pgsid::evaluator::checkruntime::TextValue;
use pgsid::text_arguments::{character_type, collation, encoding, order, regex_character_profile, TextArgument};
use pgsid::wrap::text_value;
use pgsid::{
    Bpchar, Collation, DefaultCollation, DefaultCtype, MaxIdentifierBytes, Name, RegexCharacterProfile,
    ServerEncoding, Settings, Text, Varchar,
};

fn settings(encoding: ServerEncoding) -> Settings {
    Settings {
        server_encoding: Some(encoding),
        default_collation: Some(DefaultCollation::C),
        default_ctype: Some(DefaultCtype::C_UTF8),
        ..Default::default()
    }
}

fn german() -> Collation {
    Collation {
        name: "de_DE.utf8".into(),
        is_default: false,
        deterministic: true,
        order: None,
        character_type: None,
        regex_character_profile: None,
    }
}

fn panics<T>(call: impl FnOnce() -> T) -> String {
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(call)) {
        Ok(_) => panic!("the call answered"),
        Err(message) => *message.downcast::<String>().unwrap(),
    }
}

#[test]
fn values_carry_the_encoding_and_a_collation() {
    let known = &settings(ServerEncoding::Utf8);
    let check = |value: &dyn TextArgument, collated: &dyn TextArgument, collation: &str| {
        assert_eq!((value.string(), value.encoding()), ("é ", ServerEncoding::Utf8));
        let of = value.collation();
        assert_eq!((&*of.name, of.is_default), (collation, collation == "default"));
        assert_eq!(of.order, Some(DefaultCollation::C));
        assert_eq!(of.regex_character_profile.is_some(), collation == "C");
        assert_eq!(collated.collation(), &german());
    };
    check(&Text::new(known, "é ").unwrap(), &Text::with_collation(known, "é ", &german()).unwrap(), "default");
    check(&Varchar::new(known, "é ").unwrap(), &Varchar::with_collation(known, "é ", &german()).unwrap(), "default");
    check(&Bpchar::new(known, "é ").unwrap(), &Bpchar::with_collation(known, "é ", &german()).unwrap(), "default");
    check(&Name::new(known, "é ").unwrap(), &Name::with_collation(known, "é ", &german()).unwrap(), "C");
    let value = Text::new(known, "é").unwrap();
    assert!(text_value(&value) == TextValue::Value("é".to_owned()));
    assert_eq!((value.as_str(), value.collation().is_default), ("é", true));
    assert_eq!(value.into_string(), "é");
}

#[test]
fn the_default_collation_given_is_as_none_given() {
    let known = &Settings {
        regex_character_profile: Collation::C.regex_character_profile,
        ..settings(ServerEncoding::Utf8)
    };
    let bare = &Settings { server_encoding: Some(ServerEncoding::Utf8), ..Default::default() };
    for settings in [known, bare] {
        let given = Text::with_collation(settings, "a", &Collation::DEFAULT).unwrap();
        assert_eq!(given.collation(), Text::new(settings, "a").unwrap().collation());
        assert_eq!(given.collation().order, settings.default_collation);
        assert_eq!(given.collation().regex_character_profile, settings.regex_character_profile);
    }
    // Only what it lacks is taken from the settings, and nothing by another collation.
    let own = Collation { character_type: Some(DefaultCtype::C), ..Collation::DEFAULT };
    let value = Name::with_collation(known, "a", &own).unwrap();
    assert_eq!(value.collation().character_type, Some(DefaultCtype::C));
    assert_eq!(value.collation().order, known.default_collation);
    assert_eq!(Collation::named("de_DE.utf8", true), german());
}

#[test]
fn values_need_what_they_read() {
    let none = &Settings::default();
    for message in [
        panics(|| Text::new(none, "")),
        panics(|| Varchar::new(none, "a")),
        panics(|| Bpchar::new(none, "a\0")),
        panics(|| Name::new(none, "a")),
    ] {
        assert!(message.ends_with("(waits on serverEncoding)"), "{message}");
    }
    let mut known = settings(ServerEncoding::Utf8);
    assert_eq!(Name::new(&known, "a".repeat(26)).unwrap().as_str(), "a".repeat(26));
    let message = panics(|| Name::new(&known, "a".repeat(100)));
    assert!(message.ends_with("(waits on maxIdentifierBytes)"), "{message}");
    known.max_identifier_bytes = Some(MaxIdentifierBytes::new(5).unwrap());
    assert_eq!(Name::new(&known, "éééé").unwrap().as_str(), "éé");
    known.server_encoding = Some(ServerEncoding::Latin1);
    assert_eq!(Name::new(&known, "éééééé").unwrap().as_str(), "ééééé");
    assert_eq!(Text::new(&known, "€").unwrap_err().code(), "22P05");
}

#[test]
fn values_of_one_call() {
    let known = &settings(ServerEncoding::Utf8);
    let plain = &Text::new(known, "a").unwrap();
    let name = &Name::new(known, "a").unwrap();
    let c = &Varchar::with_collation(known, "a", &Collation::C).unwrap();
    let posix = &Bpchar::with_collation(known, "a", &Collation::POSIX).unwrap();
    assert_eq!(encoding("f", &[plain, c, posix]), Some(ServerEncoding::Utf8));
    assert_eq!(encoding("f", &[]), None);
    let foreign = &Text::new(&settings(ServerEncoding::Latin1), "a").unwrap();
    assert_eq!(
        panics(|| encoding("f", &[plain, c, foreign])),
        "pgsid: f is unanswered: Its arguments are text of two encodings, UTF8 and LATIN1."
    );
    let derived = |values: &[&dyn TextArgument]| {
        collation("lt", "string comparison", values).map(|derived| derived.name.to_string())
    };
    let cases: [&[&dyn TextArgument]; 4] = [&[plain, c], &[c, plain], &[c, c, plain], &[name, plain]];
    for values in cases {
        assert_eq!(derived(values).as_deref(), Some("C"));
    }
    assert_eq!(derived(&[plain, plain]).as_deref(), Some("default"));
    assert_eq!(derived(&[]), None);
    let conflicts: [&[&dyn TextArgument]; 3] = [&[c, posix], &[plain, c, posix], &[c, plain, posix]];
    for values in conflicts {
        assert_eq!(
            panics(|| derived(values)),
            "pgsid: lt: could not determine which collation to use for string comparison (SQLSTATE 42P22)"
        );
    }
}

#[test]
fn a_part_of_a_collation_or_what_is_missing() {
    let c = Collation::C;
    assert_eq!((order("lt", &c), character_type("upper", &c)), (&DefaultCollation::C, &DefaultCtype::C));
    assert_eq!(Some(regex_character_profile("~", &c)), c.regex_character_profile.as_ref());
    let bare = Text::new(&Settings { server_encoding: Some(ServerEncoding::Utf8), ..Default::default() }, "a").unwrap();
    let (bare, german) = (bare.collation(), &german());
    for (default, named, setting, part) in [
        (panics(|| order("f", bare)), panics(|| order("f", german)), "defaultCollation", "order"),
        (panics(|| character_type("f", bare)), panics(|| character_type("f", german)), "defaultCtype", "character type"),
        (
            panics(|| regex_character_profile("f", bare).clone()),
            panics(|| regex_character_profile("f", german).clone()),
            "regexCharacterProfile",
            "regex character profile",
        ),
    ] {
        assert!(default.ends_with(&format!("(waits on {setting})")), "{default}");
        assert!(named.ends_with(&format!("(waits on the {part} of collation \"de_DE.utf8\")")), "{named}");
    }
}

#[test]
fn copies_of_a_profile_share_it() {
    let given = RegexCharacterProfile::new(vec![0, 0x10FFFF, 0], vec![]).unwrap();
    let copy = given.clone();
    assert!(std::ptr::eq(given.ranges(), copy.ranges()));
    assert_eq!(given, copy);
}
