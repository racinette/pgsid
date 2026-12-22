//! Collations as text values carry them.

use std::borrow::Cow;

use crate::{DefaultCollation, DefaultCtype, RegexCharacterProfile, Settings};

/// A collation: its name, whether it is the database's default, whether it is deterministic, and
/// its order, its character type and its regular expressions' character profile, each absent
/// where it is not implemented here.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Collation {
    pub name: Cow<'static, str>,
    pub is_default: bool,
    pub deterministic: bool,
    pub order: Option<DefaultCollation>,
    pub character_type: Option<DefaultCtype>,
    pub regex_character_profile: Option<RegexCharacterProfile>,
}

impl Collation {
    pub const C: Self = Self::c_named("C");
    /// `C` under its other name.
    pub const POSIX: Self = Self::c_named("POSIX");

    /// The database's default collation, with those of its parts the settings have.
    pub(crate) fn database(settings: &Settings) -> Self {
        Self {
            name: Cow::Borrowed("default"),
            is_default: true,
            deterministic: true,
            order: settings.default_collation,
            character_type: settings.default_ctype,
            regex_character_profile: settings.regex_character_profile.clone(),
        }
    }

    const fn c_named(name: &'static str) -> Self {
        Self {
            name: Cow::Borrowed(name),
            is_default: false,
            deterministic: true,
            order: Some(DefaultCollation::C),
            character_type: Some(DefaultCtype::C),
            regex_character_profile: Some(RegexCharacterProfile::declared(C_RANGES, &C_CASES)),
        }
    }
}

#[rustfmt::skip]
const C_RANGES: &[u32] = &[
    0, 8, 160,
    9, 9, 232,
    10, 13, 168,
    14, 31, 160,
    32, 32, 1128,
    33, 47, 3360,
    48, 57, 13617,
    58, 64, 3360,
    65, 70, 13622,
    71, 90, 9526,
    91, 94, 3360,
    95, 95, 11552,
    96, 96, 3360,
    97, 102, 14130,
    103, 122, 10034,
    123, 126, 3360,
    127, 127, 160,
    128, 159, 128,
    160, 0x10FFFF, 0,
];

// The ASCII letters', the upper case ones first.
const C_CASES: [u32; 156] = {
    let mut cases = [0; 156];
    let mut index = 0;
    while index < 26 {
        let (upper, lower) = (65 + index as u32, 97 + index as u32);
        cases[index * 3] = upper;
        cases[index * 3 + 1] = lower;
        cases[index * 3 + 2] = upper;
        cases[78 + index * 3] = lower;
        cases[78 + index * 3 + 1] = lower;
        cases[78 + index * 3 + 2] = upper;
        index += 1;
    }
    cases
};
