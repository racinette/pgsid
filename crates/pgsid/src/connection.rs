//! What a client knows of its server and session: the settings an application gives and the server
//! fills in.

use std::error::Error;
use std::fmt;

use crate::setting_arguments::codepoint_order;
use crate::settings::*;
use crate::{Collation, Settings};

/// The query whose one row has the server's settings and then its version, each as text, or NULL
/// where the server does not report it.
pub(crate) const QUERY: &str = include_str!("connection.sql");

/// A setting neither the application nor the server gives, and why.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SettingGap {
    pub setting: &'static str,
    pub reason: String,
}

/// A setting the application gives another value than the server has.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SettingContradiction {
    pub setting: &'static str,
    pub given: String,
    pub server: String,
}

/// Why no client is made: the database's error, or settings that do not hold for the server, which
/// are those given that contradict it and, where the settings are strict, those that stay empty.
#[derive(Debug)]
pub enum ConnectError {
    Database(tokio_postgres::Error),
    Settings { contradictions: Vec<SettingContradiction>, gaps: Vec<SettingGap> },
}

impl fmt::Display for ConnectError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Database(error) => error.fmt(formatter),
            Self::Settings { contradictions, gaps } => {
                let problems: Vec<String> = contradictions
                    .iter()
                    .map(|SettingContradiction { setting, given, server }| {
                        format!("{setting} is given as \"{given}\" and the server has \"{server}\"")
                    })
                    .chain(gaps.iter().map(|SettingGap { setting, reason }| format!("{setting} is not known: {reason}")))
                    .collect();
                write!(formatter, "pgsid: the settings do not hold for the server: {}", problems.join("; "))
            }
        }
    }
}
impl Error for ConnectError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::Database(error) => Some(error),
            Self::Settings { .. } => None,
        }
    }
}
impl From<tokio_postgres::Error> for ConnectError {
    fn from(error: tokio_postgres::Error) -> Self {
        Self::Database(error)
    }
}

/// The settings a client has, with those that are absent and why, and the server's version.
#[derive(Debug)]
pub(crate) struct Known {
    pub settings: Settings,
    pub gaps: Vec<SettingGap>,
    pub server_version: Option<u32>,
}

impl Known {
    /// The database's default collation, whose parts that are gaps are absent.
    pub fn default_collation(&self) -> Collation {
        Collation::DEFAULT.within(&self.settings)
    }
}

/// How many columns the settings query's row has.
pub(crate) const COLUMNS: usize = 27;

/// What the settings query's row and the settings given come to.
pub(crate) fn known(row: &[Option<String>], given: Settings) -> Result<Known, ConnectError> {
    let mut settings = given;
    let (mut gaps, mut contradictions) = (Vec::new(), Vec::new());
    let mut columns = row.iter().map(Option::as_deref);
    // Each setting, in the order of the query's columns: its name, how the server's text is read,
    // and the text the server has where it has the setting, which is the server's own where that says
    // nothing of the setting.
    macro_rules! take {
        ($($key:ident $name:literal $read:expr, $text:expr;)+) => {
            $({
                let server = columns.next().flatten();
                match (&settings.$key, server) {
                    (Some(own), Some(server)) => {
                        let given: String = $text(own, server);
                        if given != server {
                            contradictions.push(SettingContradiction { setting: $name, given, server: server.to_owned() });
                        }
                    }
                    (Some(_), None) => {}
                    (None, Some(server)) => {
                        settings.$key = $read(server);
                        if settings.$key.is_none() {
                            gaps.push(SettingGap {
                                setting: $name,
                                reason: format!("the server has \"{server}\", which pgsid does not implement"),
                            });
                        }
                    }
                    // C asks the library nothing, and neither does a locale of the builtin provider.
                    (None, None) if $name == "regexCharacterProfile"
                        && settings.default_ctype.as_ref().is_some_and(|ctype| *ctype == DefaultCtype::C || ctype.is_builtin()) => {}
                    (None, None) => {
                        gaps.push(SettingGap { setting: $name, reason: "the server does not report it".to_owned() });
                    }
                }
            })+
        };
    }
    take! {
        server_encoding "serverEncoding" parsed, own_text;
        client_encoding "clientEncoding" parsed, own_text;
        default_ctype "defaultCtype" parsed, own_text;
        // The server's answer is the name of the library, with its version where that is told, which
        // one whose version is not held is without. It says nothing of a captured profile.
        regex_character_profile "regexCharacterProfile"
            |text: &str| parsed(text).or_else(|| parsed(text.split(' ').next()?)),
            |own: &RegexCharacterProfile, server: &str| {
                // Whether the second names the library of the first without its version.
                let of = |version: &str, library: &str| version.split_once(' ').is_some_and(|(name, _)| name == library);
                own.library().filter(|library| !of(library, server) && !of(server, library)).unwrap_or(server).to_owned()
            };
        // An order that no setting before this one tells is one not implemented here.
        default_collation "defaultCollation"
            |text: &str| {
                let order = parsed(text);
                order.filter(|order| codepoint_order(Some(order), settings.regex_character_profile.as_ref()))
            },
            own_text;
        native_byte_order "nativeByteOrder" parsed, own_text;
        max_identifier_bytes "maxIdentifierBytes" |text| integer(text, MaxIdentifierBytes::new), |own: &MaxIdentifierBytes, _: &str| own.get().to_string();
        trigonometry "trigonometry" parsed, own_text;
        math_library "mathLibrary" parsed, own_text;
        identifier_input "identifierInput" identifier_input, |own: &IdentifierInput, _: &str| {
            format!(
                "binaryPrefix {}, bareHexPrefix {}, longBits {}",
                toggled(own.binary_prefix), toggled(own.bare_hex_prefix), own.long_bits.get(),
            )
        };
        array_nulls "arrayNulls" |text| toggle(text).map(ArrayNulls::new), |own: &ArrayNulls, _: &str| toggled(own.get());
        quote_all_identifiers "quoteAllIdentifiers" |text| toggle(text).map(QuoteAllIdentifiers::new), |own: &QuoteAllIdentifiers, _: &str| toggled(own.get());
        bytea_output "byteaOutput" parsed, own_text;
        time_zone_abbreviations "timeZoneAbbreviations" parsed, own_text;
        time_zone "timeZone" |text: &str| TimeZone::new(text.to_owned()).ok(), own_text;
        interval_style "intervalStyle" parsed, own_text;
        date_style "dateStyle"
            |text: &str| {
                let (format, order) = text.split_once(", ")?;
                Some(DateStyle::new(parsed(format)?, parsed(order)?))
            },
            |own: &DateStyle, _: &str| format!("{}, {}", own.format, own.order);
        xml_option "xmlOption" parsed, own_text;
        xml_binary "xmlBinary" parsed, own_text;
        time_locale "timeLocale" parsed, own_text;
        money_locale "moneyLocale" parsed, own_text;
        numeric_locale "numericLocale" parsed, own_text;
        money_fraction_digits "moneyFractionDigits" |text| integer(text, MoneyFractionDigits::new), |own: &MoneyFractionDigits, _: &str| own.get().to_string();
        extra_float_digits "extraFloatDigits" |text| integer(text, ExtraFloatDigits::new), |own: &ExtraFloatDigits, _: &str| own.get().to_string();
        xpath_recursion_limit "xpathRecursionLimit" |text| integer(text, XpathRecursionLimit::new), |own: &XpathRecursionLimit, _: &str| own.get().to_string();
        // The server's answer has none.
        xpath_power_of_ten_bits "xpathPowerOfTenBits" |_: &str| None, |_: &XpathPowerOfTenBits, _: &str| "given".to_owned();
        server_version "serverVersion" |text| integer(text, ServerVersion::new), |own: &ServerVersion, _: &str| own.get().to_string();
    }
    let server_version = row.last().and_then(|text| text.as_ref()?.parse().ok());
    if !contradictions.is_empty() || (settings.strict && !gaps.is_empty()) {
        let gaps = if settings.strict { gaps } else { Vec::new() };
        return Err(ConnectError::Settings { contradictions, gaps });
    }
    Ok(Known { settings, gaps, server_version })
}

fn own_text<T: ToString>(own: &T, _: &str) -> String {
    own.to_string()
}

fn parsed<T: std::str::FromStr>(text: &str) -> Option<T> {
    text.parse().ok()
}

fn integer<T>(text: &str, make: impl Fn(i32) -> Result<T, SettingError>) -> Option<T> {
    make(text.parse().ok()?).ok()
}

fn toggle(text: &str) -> Option<bool> {
    match text {
        "on" => Some(true),
        "off" => Some(false),
        _ => None,
    }
}

fn identifier_input(text: &str) -> Option<IdentifierInput> {
    let (binary_prefix, rest) = text.strip_prefix("binaryPrefix ")?.split_once(", bareHexPrefix ")?;
    let (bare_hex_prefix, long_bits) = rest.split_once(", longBits ")?;
    let long_bits = match long_bits {
        "64" => LongBits::Bits64,
        "32" => LongBits::Bits32,
        _ => return None,
    };
    Some(IdentifierInput::new(toggle(binary_prefix)?, toggle(bare_hex_prefix)?, long_bits))
}

fn toggled(value: bool) -> String {
    if value { "on" } else { "off" }.to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_value_of_no_form_the_setting_has_is_a_gap() {
        let long = "z".repeat(256);
        for text in ["", "of another version", "1.5", "99999999999", &long] {
            let known = known(&vec![Some(text.to_owned()); COLUMNS], Settings::default()).unwrap();
            // Any name may be a time zone's.
            let zone = !text.is_empty() && text.len() < 256;
            assert_eq!(known.settings.time_zone.as_ref().map(TimeZone::as_str), zone.then_some(text));
            // And one without a space may be a locale's.
            let locale = zone && !text.contains(' ');
            assert_eq!(known.settings.default_ctype.as_ref().map(DefaultCtype::as_str), locale.then_some(text));
            assert_eq!(known.gaps.len(), COLUMNS - usize::from(zone) - usize::from(locale), "{:?}", known.gaps);
            let reason = format!("the server has \"{text}\", which pgsid does not implement");
            assert!(known.gaps.iter().all(|gap| gap.reason == reason));
            assert_eq!(known.server_version, None);
        }
    }

    #[test]
    fn the_version_is_read_beside_the_settings_and_is_no_gap() {
        let mut row = vec![None; COLUMNS];
        assert_eq!(known(&row, Settings::default()).unwrap().server_version, None);
        row[COLUMNS - 1] = Some("140025".to_owned());
        assert_eq!(known(&row, Settings::default()).unwrap().server_version, Some(140025));
        let Err(ConnectError::Settings { gaps, .. }) = known(&row, Settings { strict: true, ..Settings::default() }) else {
            panic!("strict settings with gaps hold");
        };
        assert_eq!(gaps.len(), COLUMNS - 1);
    }

    #[test]
    fn a_character_profile_given_is_compared_with_what_the_answer_says_of_it() {
        let answered = |server: &str, given: Option<&RegexCharacterProfile>| {
            let mut row = vec![None; COLUMNS];
            row[3] = Some(server.to_owned());
            match known(&row, Settings { regex_character_profile: given.cloned(), ..Settings::default() }) {
                Ok(known) => Ok(known.settings.regex_character_profile),
                Err(ConnectError::Settings { contradictions, .. }) => Err(contradictions[0].given.clone()),
                Err(error) => panic!("{error}"),
            }
        };
        let named = RegexCharacterProfile::declared_library("glibc 2.41");
        let unversioned = RegexCharacterProfile::declared_library("glibc");
        let musl = RegexCharacterProfile::declared_library("musl 1.2");
        let captured = RegexCharacterProfile::declared(&[0, 0x10FFFF, 0], &[]);
        assert_eq!(answered("glibc 2.41", None), Ok(Some(named.clone())));
        assert_eq!(answered("glibc 2.99", None), Ok(Some(unversioned.clone())));
        assert_eq!(answered("glibc", None), Ok(Some(unversioned.clone())));
        assert_eq!(answered("musl 1.2", None), Ok(Some(musl.clone())));
        assert_eq!(answered("musl 9.9", None), Ok(Some(RegexCharacterProfile::declared_library("musl"))));
        assert_eq!(answered("bionic", None), Ok(None));
        for (server, given) in [
            ("glibc 2.41", &named),
            ("glibc", &named),
            ("glibc 2.41", &unversioned),
            ("glibc 2.41", &captured),
            ("musl", &musl),
        ] {
            assert_eq!(answered(server, Some(given)), Ok(Some(given.clone())));
        }
        for server in ["glibc 2.39", "glibc 2.99", "glibc 2.41 (changed)", "musl 1.2", "musl"] {
            assert_eq!(answered(server, Some(&named)), Err("glibc 2.41".to_owned()));
        }
    }

    #[test]
    fn a_library_not_told_is_no_gap_under_c() {
        for (ctype, gap) in [("C", false), ("C.UTF-8 (builtin)", false), ("en_US.UTF-8", true)] {
            let mut row = vec![None; COLUMNS];
            row[2] = Some(ctype.to_owned());
            let known = known(&row, Settings::default()).unwrap();
            assert_eq!(known.gaps.iter().any(|gap| gap.setting == "regexCharacterProfile"), gap);
        }
    }
}
