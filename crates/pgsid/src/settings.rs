//! The facts of a database and its sessions that a value's reading or a function's answer can
//! turn on. Each is a type of its own, so that a setting cannot be given in another's place, and a
//! function that reads any takes [`Settings`], which holds those that are known. A client
//! keeps those its server reported and the application gave.

use std::borrow::Cow;
use std::sync::{Arc, OnceLock};
use std::fmt;

use crate::character_libraries::CHARACTER_LIBRARIES;

/// Says that a value is not one a setting can have.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SettingError {
    setting: &'static str,
    expected: &'static str,
}

impl SettingError {
    /// The setting's type.
    pub const fn setting(&self) -> &'static str {
        self.setting
    }

    /// What the setting can hold.
    pub const fn expected(&self) -> &'static str {
        self.expected
    }
}

impl fmt::Display for SettingError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "pgsid: {} must be {}", self.setting, self.expected)
    }
}

impl std::error::Error for SettingError {}

// A setting that is one of a few values, each with its text.
macro_rules! setting_enum {
    ($(#[$doc:meta])* $name:ident, $setting:literal, $expected:literal; $($variant:ident = $text:literal),+) => {
        $(#[$doc])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
        pub enum $name {
            $(#[doc = concat!("`", $text, "`.")] $variant,)+
        }

        impl $name {
            /// The value's text.
            pub const fn as_str(self) -> &'static str {
                match self {
                    $(Self::$variant => $text,)+
                }
            }
        }

        impl std::str::FromStr for $name {
            type Err = SettingError;

            fn from_str(text: &str) -> Result<Self, SettingError> {
                match text {
                    $($text => Ok(Self::$variant),)+
                    _ => Err(SettingError { setting: $setting, expected: $expected }),
                }
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str(self.as_str())
            }
        }
    };
}

// A setting that is on or off.
macro_rules! setting_bool {
    ($(#[$doc:meta])* $name:ident) => {
        $(#[$doc])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
        pub struct $name(bool);

        impl $name {
            pub const fn new(value: bool) -> Self {
                Self(value)
            }

            pub const fn get(self) -> bool {
                self.0
            }
        }
    };
}

// A setting that is an integer of a range.
macro_rules! setting_integer {
    ($(#[$doc:meta])* $name:ident, $setting:literal, $least:literal, $most:literal, $expected:literal) => {
        $(#[$doc])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
        pub struct $name(i32);

        impl $name {
            /// Refuses a value outside the setting's range.
            #[allow(unused_comparisons)]
            pub const fn new(value: i32) -> Result<Self, SettingError> {
                if value >= $least && value <= $most {
                    Ok(Self(value))
                } else {
                    Err(SettingError { setting: $setting, expected: $expected })
                }
            }

            /// The setting of a value known to be in range, for a constant: any other value
            /// panics, which in a constant fails the build.
            pub const fn declared(value: i32) -> Self {
                match Self::new(value) {
                    Ok(setting) => setting,
                    Err(_) => panic!(concat!("pgsid: ", $setting, " must be ", $expected)),
                }
            }

            pub const fn get(self) -> i32 {
                self.0
            }
        }
    };
}

setting_enum! {
    /// The database's encoding.
    ServerEncoding, "ServerEncoding", "`UTF8`, `SQL_ASCII` or `LATIN1`"; Utf8 = "UTF8", SqlAscii = "SQL_ASCII", Latin1 = "LATIN1"
}
setting_enum! {
    /// The byte order of the server's machine.
    NativeByteOrder, "NativeByteOrder", "`little` or `big`"; Little = "little", Big = "big"
}
setting_enum! {
    /// The library the server's trigonometric functions come from.
    Trigonometry, "Trigonometry", "`fdlibm`"; Fdlibm = "fdlibm"
}
setting_enum! {
    /// The library the server's other mathematical functions come from.
    MathLibrary, "MathLibrary", "`musl`"; Musl = "musl"
}
setting_enum! {
    /// The `bytea_output` setting.
    ByteaOutput, "ByteaOutput", "`hex` or `escape`"; Hex = "hex", Escape = "escape"
}
setting_enum! {
    /// The `timezone_abbreviations` setting.
    TimeZoneAbbreviations, "TimeZoneAbbreviations", "`Default`"; Default = "Default"
}
setting_enum! {
    /// The `IntervalStyle` setting.
    IntervalStyle, "IntervalStyle", "`postgres`, `postgres_verbose`, `sql_standard` or `iso_8601`"; Postgres = "postgres", PostgresVerbose = "postgres_verbose", SqlStandard = "sql_standard", Iso8601 = "iso_8601"
}
setting_enum! {
    /// The output format of the `DateStyle` setting.
    DateStyleFormat, "DateStyleFormat", "`ISO`, `SQL`, `Postgres` or `German`"; Iso = "ISO", Sql = "SQL", Postgres = "Postgres", German = "German"
}
setting_enum! {
    /// The field order of the `DateStyle` setting.
    DateStyleOrder, "DateStyleOrder", "`MDY`, `DMY` or `YMD`"; Mdy = "MDY", Dmy = "DMY", Ymd = "YMD"
}
setting_enum! {
    /// The `xmloption` setting.
    XmlOption, "XmlOption", "`document` or `content`"; Document = "document", Content = "content"
}
setting_enum! {
    /// The `xmlbinary` setting.
    XmlBinary, "XmlBinary", "`base64` or `hex`"; Base64 = "base64", Hex = "hex"
}
setting_enum! {
    /// The `lc_time` setting.
    TimeLocale, "TimeLocale", "`C`"; C = "C"
}
setting_enum! {
    /// The `lc_monetary` setting.
    MoneyLocale, "MoneyLocale", "`C`"; C = "C"
}
setting_enum! {
    /// The `lc_numeric` setting.
    NumericLocale, "NumericLocale", "`C`"; C = "C"
}
setting_enum! {
    /// The `client_encoding` setting.
    ClientEncoding, "ClientEncoding", "`UTF8`"; Utf8 = "UTF8"
}
setting_bool! {
    /// The `array_nulls` setting.
    ArrayNulls
}
setting_bool! {
    /// The `quote_all_identifiers` setting.
    QuoteAllIdentifiers
}
setting_integer! {
    /// The most bytes an identifier has, from 0 to 2147483647.
    MaxIdentifierBytes, "MaxIdentifierBytes", 0, 2147483647, "an integer from 0 to 2147483647"
}
setting_integer! {
    /// The server's version, as the number its `server_version_num` is, such as 180006.
    ServerVersion, "ServerVersion", 0, 2147483647, "an integer from 0 to 2147483647"
}
setting_integer! {
    /// The fractional digits of the monetary locale, from 0 to 10.
    MoneyFractionDigits, "MoneyFractionDigits", 0, 10, "an integer from 0 to 10"
}
setting_integer! {
    /// The `extra_float_digits` setting, from -15 to 3.
    ExtraFloatDigits, "ExtraFloatDigits", -15, 3, "an integer from -15 to 3"
}
setting_integer! {
    /// The depth XPath evaluation stops at, from 1 to 2147483647.
    XpathRecursionLimit, "XpathRecursionLimit", 1, 2147483647, "an integer from 1 to 2147483647"
}

// Whether a name is of the characters a locale's has, or one of the builtin provider's.
const fn accepts_locale(name: &str) -> bool {
    let bytes = name.as_bytes();
    if matches!(bytes, b"C.UTF-8 (builtin)" | b"PG_UNICODE_FAST (builtin)") {
        return true;
    }
    let mut index = 0;
    while index < bytes.len() {
        if !bytes[index].is_ascii_alphanumeric() && !matches!(bytes[index], b'_' | b'.' | b'@' | b'-') {
            return false;
        }
        index += 1;
    }
    index >= 1 && index <= 255
}

// Where a name's codeset starts and ends, if it is UTF-8 however spelled.
const fn codeset(name: &str) -> Option<(usize, usize)> {
    let bytes = name.as_bytes();
    let mut start = 0;
    while start < bytes.len() {
        if bytes[start] == b'@' {
            return None;
        }
        if bytes[start] == b'.' {
            let hyphen = start + 4 < bytes.len() && bytes[start + 4] == b'-';
            let digit = if hyphen { start + 5 } else { start + 4 };
            if digit < bytes.len()
                && bytes[start + 1].eq_ignore_ascii_case(&b'u')
                && bytes[start + 2].eq_ignore_ascii_case(&b't')
                && bytes[start + 3].eq_ignore_ascii_case(&b'f')
                && bytes[digit] == b'8'
                && (digit + 1 == bytes.len() || bytes[digit + 1] == b'@')
            {
                return Some((start, digit + 1));
            }
        }
        start += 1;
    }
    None
}

// Whether a name is one a setting holds: in the spelling its constructor gives.
const fn holds_locale(name: &str) -> bool {
    let bytes = name.as_bytes();
    accepts_locale(name)
        && match codeset(name) {
            Some((start, end)) => {
                end - start == 6 && bytes[start + 1] == b'U' && bytes[start + 2] == b'T' && bytes[start + 3] == b'F'
            }
            None => !matches!(bytes, b"POSIX"),
        }
}

fn locale(name: Cow<'static, str>) -> Option<Cow<'static, str>> {
    if !accepts_locale(&name) {
        return None;
    }
    if name == "POSIX" {
        return Some(Cow::Borrowed("C"));
    }
    Some(match codeset(&name) {
        Some((start, end)) if &name[start..end] != ".UTF-8" => {
            Cow::Owned(format!("{}.UTF-8{}", &name[..start], &name[end..]))
        }
        _ => name,
    })
}

// A setting that is a locale, by its name.
macro_rules! setting_locale {
    ($(#[$doc:meta])* $name:ident, $setting:literal) => {
        $(#[$doc])*
        #[derive(Debug, Clone, PartialEq, Eq, Hash)]
        pub struct $name(Cow<'static, str>);

        impl $name {
            pub const C: Self = Self::declared("C");
            pub const C_UTF8: Self = Self::declared("C.UTF-8");
            /// PostgreSQL's own `C.UTF-8`.
            pub const C_UTF8_BUILTIN: Self = Self::declared("C.UTF-8 (builtin)");
            pub const PG_UNICODE_FAST: Self = Self::declared("PG_UNICODE_FAST (builtin)");

            /// Refuses a name no locale has. `POSIX` is held as `C`, and the encoding UTF-8 as
            /// `.UTF-8` whichever way it is spelled.
            pub fn new(name: impl Into<Cow<'static, str>>) -> Result<Self, SettingError> {
                locale(name.into()).map(Self).ok_or(SettingError {
                    setting: $setting,
                    expected: "a locale's name of 1 to 255 ASCII letters, digits and `_`, `.`, `@`, `-`, `C.UTF-8 (builtin)` or `PG_UNICODE_FAST (builtin)`",
                })
            }

            /// The setting of a name in the spelling the setting holds, for a constant: any other
            /// panics, which in a constant fails the build.
            pub const fn declared(name: &'static str) -> Self {
                if !holds_locale(name) {
                    panic!(concat!("pgsid: ", $setting, " must be a locale's name, such as C or en_US.UTF-8"));
                }
                Self(Cow::Borrowed(name))
            }

            pub fn as_str(&self) -> &str {
                &self.0
            }
        }

        impl std::str::FromStr for $name {
            type Err = SettingError;

            fn from_str(text: &str) -> Result<Self, SettingError> {
                Self::new(text.to_owned())
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str(&self.0)
            }
        }
    };
}

setting_locale! {
    /// The order of the database's default collation, by the name of its locale, such as `C` or
    /// `en_US.UTF-8`. A name is the C library's, and one of PostgreSQL's builtin provider has
    /// ` (builtin)` after it.
    DefaultCollation, "DefaultCollation"
}
impl DefaultCtype {
    /// Whether the locale is of the builtin provider.
    pub(crate) fn is_builtin(&self) -> bool {
        self.0.ends_with(" (builtin)")
    }
}
setting_locale! {
    /// The database's character type, by the name of its locale, which is written as the order's
    /// is.
    DefaultCtype, "DefaultCtype"
}

const TIME_ZONE: SettingError = SettingError {
    setting: "TimeZone",
    expected: "a name of 1 to 255 UTF-16 code units without a NUL",
};

/// The name of the session's time zone, of 1 to 255 UTF-16 code units and without a NUL.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct TimeZone(Cow<'static, str>);

impl TimeZone {
    const fn accepts(name: &str) -> bool {
        let bytes = name.as_bytes();
        let (mut index, mut units) = (0, 0usize);
        while index < bytes.len() {
            let byte = bytes[index];
            if byte == 0 {
                return false;
            }
            // Each character is one unit, and two where its encoding starts with a byte of
            // 0xF0 or more.
            if byte & 0xC0 != 0x80 {
                units += if byte >= 0xF0 { 2 } else { 1 };
            }
            index += 1;
        }
        units >= 1 && units <= 255
    }

    /// Refuses a name the setting cannot hold.
    pub fn new(name: impl Into<Cow<'static, str>>) -> Result<Self, SettingError> {
        let name = name.into();
        if Self::accepts(&name) {
            Ok(Self(name))
        } else {
            Err(TIME_ZONE)
        }
    }

    /// The setting of a name known to be one, for a constant: any other name panics, which in a
    /// constant fails the build.
    pub const fn declared(name: &'static str) -> Self {
        if !Self::accepts(name) {
            panic!("pgsid: TimeZone must be a name of 1 to 255 UTF-16 code units without a NUL");
        }
        Self(Cow::Borrowed(name))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for TimeZone {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

/// The `DateStyle` setting: its output format and its field order.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct DateStyle {
    pub format: DateStyleFormat,
    pub order: DateStyleOrder,
}

impl DateStyle {
    pub const fn new(format: DateStyleFormat, order: DateStyleOrder) -> Self {
        Self { format, order }
    }
}

/// How many bits the `long` of the server's C library has.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum LongBits {
    Bits64,
    Bits32,
}

impl LongBits {
    pub const fn get(self) -> u32 {
        match self {
            Self::Bits64 => 64,
            Self::Bits32 => 32,
        }
    }
}

/// How the server's C library reads the text of an `oid`, `xid`, `cid` or `xid8`, by its
/// `strtoul`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct IdentifierInput {
    /// Whether a `0b` prefix is read as binary.
    pub binary_prefix: bool,
    /// Whether a `0x` prefix with no digit after it is read as zero.
    pub bare_hex_prefix: bool,
    /// The long's width, which decides what out of 32 bits is refused.
    pub long_bits: LongBits,
}

impl IdentifierInput {
    pub const fn new(binary_prefix: bool, bare_hex_prefix: bool, long_bits: LongBits) -> Self {
        Self { binary_prefix, bare_hex_prefix, long_bits }
    }
}

const REGEX_CHARACTER_PROFILE: SettingError = SettingError {
    setting: "RegexCharacterProfile",
    expected: "a library whose profile is held, or class ranges that cover every code point in order and case mappings in order of their characters",
};

/// The text an expression reads a long setting as, written once from the setting's own values: it
/// adds nothing to what the setting is, so settings compare and hash without it.
#[derive(Debug, Clone)]
struct Written(OnceLock<String>);

impl Written {
    const fn new() -> Self {
        Self(OnceLock::new())
    }
}

impl PartialEq for Written {
    fn eq(&self, _: &Self) -> bool {
        true
    }
}

impl Eq for Written {}

impl std::hash::Hash for Written {
    fn hash<H: std::hash::Hasher>(&self, _: &mut H) {}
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

/// The character classes and case mappings of the server's locales: the C library they are those of,
/// such as `glibc 2.41` or `musl 1.2`, or its name alone where the version is not known or not held, or the classes and
/// mappings of the database's own locale themselves, as code points. Those are, for each run of characters, its first, its last and the classes it is in, the runs covering every
/// code point in order; and for each character with another case, the character, its lower case and
/// its upper case, in the characters' order.
#[derive(Debug, Clone)]
pub struct RegexCharacterProfile(Held);

// A profile given at run time is shared by its copies, one of which each text value holds.
#[derive(Debug, Clone)]
enum Held {
    Declared(Profile),
    Given(Arc<Profile>),
    Library(&'static str),
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct Profile {
    ranges: Cow<'static, [u32]>,
    cases: Cow<'static, [u32]>,
    ranges_text: Written,
    cases_text: Written,
}

impl PartialEq for RegexCharacterProfile {
    fn eq(&self, other: &Self) -> bool {
        self.library() == other.library() && self.profile() == other.profile()
    }
}

impl Eq for RegexCharacterProfile {}

impl std::hash::Hash for RegexCharacterProfile {
    fn hash<H: std::hash::Hasher>(&self, state: &mut H) {
        self.library().hash(state);
        self.profile().hash(state);
    }
}

impl RegexCharacterProfile {
    // The parts it is given by, unless it is a library's.
    fn profile(&self) -> Option<&Profile> {
        match &self.0 {
            Held::Declared(profile) => Some(profile),
            Held::Given(profile) => Some(profile),
            Held::Library(_) => None,
        }
    }

    /// The setting of the profile of a C library, by the library's name and version, for a constant:
    /// any library whose profile is not held panics, which in a constant fails the build.
    pub const fn declared_library(library: &str) -> Self {
        match Self::held_library(library) {
            Some(library) => Self(Held::Library(library)),
            None => panic!("pgsid: RegexCharacterProfile holds no profile of the library"),
        }
    }

    const fn held_library(library: &str) -> Option<&'static str> {
        let sought = library.as_bytes();
        let mut index = 0;
        while index < CHARACTER_LIBRARIES.len() {
            let held = CHARACTER_LIBRARIES[index].as_bytes();
            let mut matched = 0;
            while matched < held.len() && matched < sought.len() && held[matched] == sought[matched] {
                matched += 1;
            }
            if matched == held.len() && matched == sought.len() {
                return Some(CHARACTER_LIBRARIES[index]);
            }
            index += 1;
        }
        None
    }

    /// The C library the profile is that of, unless it is given by its parts.
    pub fn library(&self) -> Option<&'static str> {
        match self.0 {
            Held::Library(library) => Some(library),
            _ => None,
        }
    }

    const fn accepts(ranges: &[u32], cases: &[u32]) -> bool {
        const LAST: u32 = 0x10FFFF;
        if ranges.is_empty() || ranges.len() % 3 != 0 || cases.len() % 3 != 0 {
            return false;
        }
        let (mut index, mut next) = (0, 0u32);
        while index < ranges.len() {
            let (first, last, classes) = (ranges[index], ranges[index + 1], ranges[index + 2]);
            if first != next || last < first || last > LAST || classes >= 16384 {
                return false;
            }
            next = last + 1;
            index += 3;
        }
        if next != LAST + 1 {
            return false;
        }
        // The character before a mapping's, as one more than it, so that none comes before the
        // first.
        let (mut index, mut after_previous) = (0, 0u32);
        while index < cases.len() {
            let (point, lower, upper) = (cases[index], cases[index + 1], cases[index + 2]);
            if point > LAST || lower > LAST || upper > LAST || point < after_previous {
                return false;
            }
            after_previous = point + 1;
            index += 3;
        }
        true
    }

    /// Refuses ranges that do not cover every code point in order, and case mappings that are
    /// not in their characters' order.
    pub fn new(
        ranges: impl Into<Cow<'static, [u32]>>,
        cases: impl Into<Cow<'static, [u32]>>,
    ) -> Result<Self, SettingError> {
        let (ranges, cases) = (ranges.into(), cases.into());
        if Self::accepts(&ranges, &cases) {
            Ok(Self(Held::Given(Arc::new(Profile {
                ranges,
                cases,
                ranges_text: Written::new(),
                cases_text: Written::new(),
            }))))
        } else {
            Err(REGEX_CHARACTER_PROFILE)
        }
    }

    /// The setting of parts known to be a profile, for a constant: any other parts panic, which
    /// in a constant fails the build.
    pub const fn declared(ranges: &'static [u32], cases: &'static [u32]) -> Self {
        if !Self::accepts(ranges, cases) {
            panic!("pgsid: RegexCharacterProfile must be class ranges that cover every code point in order, and case mappings in order of their characters");
        }
        Self(Held::Declared(Profile {
            ranges: Cow::Borrowed(ranges),
            cases: Cow::Borrowed(cases),
            ranges_text: Written::new(),
            cases_text: Written::new(),
        }))
    }

    /// The ranges as an expression reads them.
    #[doc(hidden)]
    pub fn ranges_text(&self) -> &str {
        match &self.0 {
            Held::Library(library) => library,
            _ => self.profile().map_or("", |parts| parts.ranges_text.0.get_or_init(|| decimal_text(&parts.ranges))),
        }
    }

    /// The case mappings as an expression reads them.
    #[doc(hidden)]
    pub fn cases_text(&self) -> &str {
        self.profile().map_or("", |parts| parts.cases_text.0.get_or_init(|| decimal_text(&parts.cases)))
    }

    /// The class ranges, of which a library's profile has none.
    pub fn ranges(&self) -> &[u32] {
        self.profile().map_or(&[], |parts| &parts.ranges)
    }

    /// The case mappings, of which a library's profile has none.
    pub fn cases(&self) -> &[u32] {
        self.profile().map_or(&[], |parts| &parts.cases)
    }
}

/// The profile of a C library, by the library's name and version.
impl std::str::FromStr for RegexCharacterProfile {
    type Err = SettingError;

    fn from_str(library: &str) -> Result<Self, SettingError> {
        Self::held_library(library).map(|library| Self(Held::Library(library))).ok_or(REGEX_CHARACTER_PROFILE)
    }
}

const XPATH_POWER_OF_TEN_BITS: SettingError = SettingError {
    setting: "XpathPowerOfTenBits",
    expected: "632 strictly increasing words of positive finite binary64 numbers",
};

/// The binary64 words of the decimal powers XPath's number reading multiplies by, in order.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct XpathPowerOfTenBits(Cow<'static, [u64]>, Written);

impl XpathPowerOfTenBits {
    const fn accepts(words: &[u64]) -> bool {
        if words.len() != 632 {
            return false;
        }
        let (mut index, mut previous) = (0, 0u64);
        while index < words.len() {
            if words[index] <= previous || words[index] >= 0x7FF0_0000_0000_0000 {
                return false;
            }
            previous = words[index];
            index += 1;
        }
        true
    }

    /// Refuses anything but 632 strictly increasing words of positive finite binary64 numbers.
    pub fn new(words: impl Into<Cow<'static, [u64]>>) -> Result<Self, SettingError> {
        let words = words.into();
        if Self::accepts(&words) {
            Ok(Self(words, Written::new()))
        } else {
            Err(XPATH_POWER_OF_TEN_BITS)
        }
    }

    /// The setting of words known to be the powers, for a constant: any other words panic, which
    /// in a constant fails the build.
    pub const fn declared(words: &'static [u64]) -> Self {
        if !Self::accepts(words) {
            panic!("pgsid: XpathPowerOfTenBits must be 632 strictly increasing words of positive finite binary64 numbers");
        }
        Self(Cow::Borrowed(words), Written::new())
    }

    /// The words as an expression reads them.
    #[doc(hidden)]
    pub fn text(&self) -> &str {
        self.1 .0.get_or_init(|| self.0.iter().map(|word| format!("{word:016x}")).collect())
    }

    pub fn words(&self) -> &[u64] {
        &self.0
    }
}

/// What is known of a server: any of the settings, and whether one that neither the application
/// nor the server gives fails the connection, which only connecting reads. A setting that is
/// absent is not known, which leaves unanswered what turns on it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Settings {
    pub server_encoding: Option<ServerEncoding>,
    pub client_encoding: Option<ClientEncoding>,
    pub default_collation: Option<DefaultCollation>,
    pub default_ctype: Option<DefaultCtype>,
    pub server_version: Option<ServerVersion>,
    pub regex_character_profile: Option<RegexCharacterProfile>,
    pub native_byte_order: Option<NativeByteOrder>,
    pub max_identifier_bytes: Option<MaxIdentifierBytes>,
    pub trigonometry: Option<Trigonometry>,
    pub math_library: Option<MathLibrary>,
    pub identifier_input: Option<IdentifierInput>,
    pub array_nulls: Option<ArrayNulls>,
    pub quote_all_identifiers: Option<QuoteAllIdentifiers>,
    pub bytea_output: Option<ByteaOutput>,
    pub time_zone_abbreviations: Option<TimeZoneAbbreviations>,
    pub time_zone: Option<TimeZone>,
    pub interval_style: Option<IntervalStyle>,
    pub date_style: Option<DateStyle>,
    pub xml_option: Option<XmlOption>,
    pub xml_binary: Option<XmlBinary>,
    pub time_locale: Option<TimeLocale>,
    pub money_locale: Option<MoneyLocale>,
    pub numeric_locale: Option<NumericLocale>,
    pub money_fraction_digits: Option<MoneyFractionDigits>,
    pub extra_float_digits: Option<ExtraFloatDigits>,
    pub xpath_recursion_limit: Option<XpathRecursionLimit>,
    pub xpath_power_of_ten_bits: Option<XpathPowerOfTenBits>,
    pub strict: bool,
}

impl Settings {
    /// These settings with an `xmloption` that takes any xml value.
    #[doc(hidden)]
    pub fn with_xml_content(&self) -> Self {
        Self { xml_option: Some(XmlOption::Content), ..self.clone() }
    }
}
