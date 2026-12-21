//! Contexts, which hold the settings a function reads, and the settings an application assumes.

use crate::settings::*;

// Every setting: its key, its trait, its type and the text of a context that lacks it.
macro_rules! settings {
    ($($key:ident $has:ident $setting:ident $lacks:literal;)+) => {
        $(
            #[doc = concat!("A context with the `", stringify!($key), "` setting.")]
            #[diagnostic::on_unimplemented(
                message = $lacks,
                label = "a context with this setting is required",
                note = "add it to `context! {{ .. }}`, or pass the full `PgContext`"
            )]
            pub trait $has {
                fn $key(&self) -> &$setting;
            }
            impl $has for $setting {
                fn $key(&self) -> &$setting {
                    self
                }
            }
            impl $has for PgContext {
                fn $key(&self) -> &$setting {
                    &self.$key
                }
            }
            impl<C: $has + ?Sized> $has for &C {
                fn $key(&self) -> &$setting {
                    (**self).$key()
                }
            }
        )+

        /// Every setting. A function that reads settings names the trait of each it reads, so a
        /// context with them and any others fits it.
        #[derive(Debug, Clone, PartialEq, Eq)]
        pub struct PgContext {
            $(pub $key: $setting,)+
        }

        /// What an application assumes about a server: any of the settings, and whether one that
        /// neither it nor the server gives fails the connection.
        #[derive(Debug, Clone, Default, PartialEq, Eq)]
        pub struct Settings {
            $(pub $key: Option<$setting>,)+
            pub strict: bool,
        }

        /// Each setting's type and trait under its key, for `context!`.
        #[doc(hidden)]
        #[allow(non_camel_case_types)]
        pub mod context_keys {
            pub mod setting {
                $(pub type $key = $crate::$setting;)+
            }
            pub mod has {
                $(pub use $crate::$has as $key;)+
            }
        }
    };
}

settings! {
    server_encoding HasServerEncoding ServerEncoding "this context lacks the `server_encoding` setting";
    client_encoding HasClientEncoding ClientEncoding "this context lacks the `client_encoding` setting";
    default_collation HasDefaultCollation DefaultCollation "this context lacks the `default_collation` setting";
    default_ctype HasDefaultCtype DefaultCtype "this context lacks the `default_ctype` setting";
    regex_character_profile HasRegexCharacterProfile RegexCharacterProfile "this context lacks the `regex_character_profile` setting";
    native_byte_order HasNativeByteOrder NativeByteOrder "this context lacks the `native_byte_order` setting";
    max_identifier_bytes HasMaxIdentifierBytes MaxIdentifierBytes "this context lacks the `max_identifier_bytes` setting";
    trigonometry HasTrigonometry Trigonometry "this context lacks the `trigonometry` setting";
    math_library HasMathLibrary MathLibrary "this context lacks the `math_library` setting";
    array_nulls HasArrayNulls ArrayNulls "this context lacks the `array_nulls` setting";
    quote_all_identifiers HasQuoteAllIdentifiers QuoteAllIdentifiers "this context lacks the `quote_all_identifiers` setting";
    bytea_output HasByteaOutput ByteaOutput "this context lacks the `bytea_output` setting";
    time_zone_abbreviations HasTimeZoneAbbreviations TimeZoneAbbreviations "this context lacks the `time_zone_abbreviations` setting";
    time_zone HasTimeZone TimeZone "this context lacks the `time_zone` setting";
    interval_style HasIntervalStyle IntervalStyle "this context lacks the `interval_style` setting";
    date_style HasDateStyle DateStyle "this context lacks the `date_style` setting";
    xml_option HasXmlOption XmlOption "this context lacks the `xml_option` setting";
    xml_binary HasXmlBinary XmlBinary "this context lacks the `xml_binary` setting";
    time_locale HasTimeLocale TimeLocale "this context lacks the `time_locale` setting";
    money_locale HasMoneyLocale MoneyLocale "this context lacks the `money_locale` setting";
    numeric_locale HasNumericLocale NumericLocale "this context lacks the `numeric_locale` setting";
    money_fraction_digits HasMoneyFractionDigits MoneyFractionDigits "this context lacks the `money_fraction_digits` setting";
    extra_float_digits HasExtraFloatDigits ExtraFloatDigits "this context lacks the `extra_float_digits` setting";
    xpath_recursion_limit HasXpathRecursionLimit XpathRecursionLimit "this context lacks the `xpath_recursion_limit` setting";
    xpath_power_of_ten_bits HasXpathPowerOfTenBits XpathPowerOfTenBits "this context lacks the `xpath_power_of_ten_bits` setting";
}

/// A context of the settings listed, by their keys in any order, whose type has those and no
/// other: `context! { time_zone: TimeZone::new("UTC")? }`.
#[macro_export]
macro_rules! context {
    ($($key:ident : $value:expr),+ $(,)?) => {
        // The values are taken before the type is declared, so that it hides no name of theirs.
        match ($($value,)+) {
            ($($key,)+) => {
                #[derive(Debug, Clone)]
                struct PartialContext {
                    $($key: $crate::context_keys::setting::$key,)+
                }
                $(impl $crate::context_keys::has::$key for PartialContext {
                    fn $key(&self) -> &$crate::context_keys::setting::$key {
                        &self.$key
                    }
                })+
                PartialContext { $($key,)+ }
            }
        }
    };
}
