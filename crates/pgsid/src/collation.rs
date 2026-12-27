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

    /// The database's default, whose parts a value made with it takes from the settings.
    pub const DEFAULT: Self = {
        let mut default = Self::named("default", true);
        default.is_default = true;
        default
    };

    /// A collation of which nothing more is implemented here.
    pub const fn named(name: &'static str, deterministic: bool) -> Self {
        Self {
            name: Cow::Borrowed(name),
            is_default: false,
            deterministic,
            order: None,
            character_type: None,
            regex_character_profile: None,
        }
    }

    /// The collation with an order, that of a locale.
    pub const fn ordered_by(name: &'static str, deterministic: bool, order: DefaultCollation) -> Self {
        Self {
            name: Cow::Borrowed(name),
            is_default: false,
            deterministic,
            order: Some(order),
            character_type: None,
            regex_character_profile: None,
        }
    }

    /// The collation as a value has it: the database's default takes from the settings the parts
    /// it lacks and they have, and any other with an order the library's profile, which that may
    /// turn on.
    pub(crate) fn within(&self, settings: &Settings) -> Self {
        let mut own = self.clone();
        if own.is_default {
            own.order = own.order.or_else(|| settings.default_collation.clone());
            own.character_type = own.character_type.or_else(|| settings.default_ctype.clone());
        }
        if own.is_default || own.order.is_some() {
            own.regex_character_profile =
                own.regex_character_profile.or_else(|| settings.regex_character_profile.clone());
        }
        own
    }

    /// Whether the order is the one implemented here, that of the characters' code points.
    pub(crate) fn ordered(&self) -> bool {
        crate::setting_arguments::codepoint_order(self.order.as_ref(), self.regex_character_profile.as_ref())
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
