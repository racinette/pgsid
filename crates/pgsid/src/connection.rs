//! What a client knows of its server and session: the settings an application gives and the server
//! fills in.

use std::error::Error;
use std::fmt;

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
        Collation {
            name: "default".into(),
            is_default: true,
            deterministic: true,
            order: self.settings.default_collation,
            character_type: self.settings.default_ctype,
            regex_character_profile: self.settings.regex_character_profile.clone(),
        }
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
    // and the text the server has where it has the setting.
    macro_rules! take {
        ($($key:ident $name:literal $read:expr, $text:expr;)+) => {
            $({
                let server = columns.next().flatten();
                match (&settings.$key, server) {
                    (Some(own), Some(server)) => {
                        let given: String = $text(own);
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
                    (None, None) => {
                        gaps.push(SettingGap { setting: $name, reason: "the server does not report it".to_owned() });
                    }
                }
            })+
        };
    }
    take! {
        server_encoding "serverEncoding" parsed, ServerEncoding::to_string;
        client_encoding "clientEncoding" parsed, ClientEncoding::to_string;
        default_collation "defaultCollation" parsed, DefaultCollation::to_string;
        default_ctype "defaultCtype" parsed, DefaultCtype::to_string;
        // The server's answer names the character type whose profile is the same everywhere.
        regex_character_profile "regexCharacterProfile"
            |text: &str| if text == "C" { Collation::C.regex_character_profile } else { None },
            |own: &RegexCharacterProfile| {
                if Some(own) == Collation::C.regex_character_profile.as_ref() { "C" } else { "another profile" }.to_owned()
            };
        native_byte_order "nativeByteOrder" parsed, NativeByteOrder::to_string;
        max_identifier_bytes "maxIdentifierBytes" |text| integer(text, MaxIdentifierBytes::new), |own: &MaxIdentifierBytes| own.get().to_string();
        trigonometry "trigonometry" parsed, Trigonometry::to_string;
        math_library "mathLibrary" parsed, MathLibrary::to_string;
        identifier_input "identifierInput" identifier_input, |own: &IdentifierInput| {
            format!(
                "binaryPrefix {}, bareHexPrefix {}, longBits {}",
                toggled(own.binary_prefix), toggled(own.bare_hex_prefix), own.long_bits.get(),
            )
        };
        array_nulls "arrayNulls" |text| toggle(text).map(ArrayNulls::new), |own: &ArrayNulls| toggled(own.get());
        quote_all_identifiers "quoteAllIdentifiers" |text| toggle(text).map(QuoteAllIdentifiers::new), |own: &QuoteAllIdentifiers| toggled(own.get());
        bytea_output "byteaOutput" parsed, ByteaOutput::to_string;
        time_zone_abbreviations "timeZoneAbbreviations" parsed, TimeZoneAbbreviations::to_string;
        time_zone "timeZone" |text: &str| TimeZone::new(text.to_owned()).ok(), TimeZone::to_string;
        interval_style "intervalStyle" parsed, IntervalStyle::to_string;
        date_style "dateStyle"
            |text: &str| {
                let (format, order) = text.split_once(", ")?;
                Some(DateStyle::new(parsed(format)?, parsed(order)?))
            },
            |own: &DateStyle| format!("{}, {}", own.format, own.order);
        xml_option "xmlOption" parsed, XmlOption::to_string;
        xml_binary "xmlBinary" parsed, XmlBinary::to_string;
        time_locale "timeLocale" parsed, TimeLocale::to_string;
        money_locale "moneyLocale" parsed, MoneyLocale::to_string;
        numeric_locale "numericLocale" parsed, NumericLocale::to_string;
        money_fraction_digits "moneyFractionDigits" |text| integer(text, MoneyFractionDigits::new), |own: &MoneyFractionDigits| own.get().to_string();
        extra_float_digits "extraFloatDigits" |text| integer(text, ExtraFloatDigits::new), |own: &ExtraFloatDigits| own.get().to_string();
        xpath_recursion_limit "xpathRecursionLimit" |text| integer(text, XpathRecursionLimit::new), |own: &XpathRecursionLimit| own.get().to_string();
        // The server's answer has none.
        xpath_power_of_ten_bits "xpathPowerOfTenBits" |_: &str| None, |_: &XpathPowerOfTenBits| "given".to_owned();
    }
    let server_version = columns.next().flatten().and_then(|text| text.parse().ok());
    if !contradictions.is_empty() || (settings.strict && !gaps.is_empty()) {
        let gaps = if settings.strict { gaps } else { Vec::new() };
        return Err(ConnectError::Settings { contradictions, gaps });
    }
    Ok(Known { settings, gaps, server_version })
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
            assert_eq!(known.gaps.len(), COLUMNS - 1 - usize::from(zone), "{:?}", known.gaps);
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
}
