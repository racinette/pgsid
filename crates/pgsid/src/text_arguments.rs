//! What a function of text reads of the values it is called with beside their strings: their one
//! encoding, and the collation PostgreSQL would derive for the call. A NULL carries neither, so a
//! caller gives the values present; of none, there is nothing to settle.

use crate::{unanswered, Collation, DefaultCollation, DefaultCtype, RegexCharacterProfile, ServerEncoding};

/// A value of `text`, `varchar`, `bpchar` or `name`.
pub trait TextArgument {
    fn string(&self) -> &str;
    fn encoding(&self) -> ServerEncoding;
    fn collation(&self) -> &Collation;
}

/// The encoding of a call's values. Those of two servers are no arguments of one call.
#[track_caller]
pub fn encoding(function: &str, values: &[&dyn TextArgument]) -> Option<ServerEncoding> {
    let first = values.first()?.encoding();
    for value in values {
        if value.encoding() != first {
            let reason = format!("Its arguments are text of two encodings, {first} and {}.", value.encoding());
            unanswered(function, &reason, &[], None)
        }
    }
    Some(first)
}

/// The collation of a call that reads it, as PostgreSQL derives it from columns: the database's
/// default gives way to another, and two others conflict, with the error the function raises. That
/// names what the function reads the collation for, such as `string comparison`.
#[track_caller]
pub fn collation<'a>(function: &str, purpose: &str, values: &[&'a dyn TextArgument]) -> Option<&'a Collation> {
    derived_collation(function, purpose, values.iter().map(|value| value.collation()))
}
#[track_caller]
pub(crate) fn derived_collation<'a>(
    function: &str,
    purpose: &str,
    collations: impl IntoIterator<Item = &'a Collation>,
) -> Option<&'a Collation> {
    let mut derived: Option<&'a Collation> = None;
    for given in collations {
        match derived {
            None => derived = Some(given),
            Some(of) if of.is_default && !given.is_default => derived = Some(given),
            Some(of) if !given.is_default && given.name != of.name => {
                panic!("pgsid: {function}: could not determine which collation to use for {purpose} (SQLSTATE 42P22)")
            }
            Some(_) => {}
        }
    }
    derived
}

#[track_caller]
fn missing(function: &str, collation: &Collation, part: &str, setting: &str) -> ! {
    if collation.is_default {
        let reason = format!("The {part} of the database's default collation is not known.");
        unanswered(function, &reason, &[setting], None)
    }
    let reason = format!("The collation's {part} is not implemented.");
    unanswered(function, &reason, &[], Some((&collation.name, part)))
}

/// The order a function reads, or where it is absent, a panic naming it.
#[track_caller]
pub fn order<'a>(function: &str, collation: &'a Collation) -> &'a DefaultCollation {
    match &collation.order {
        Some(order) if collation.ordered() => order,
        _ => missing(function, collation, "order", "defaultCollation"),
    }
}

/// The character type a function reads, or where it is absent, a panic naming it.
#[track_caller]
pub fn character_type<'a>(function: &str, collation: &'a Collation) -> &'a DefaultCtype {
    match &collation.character_type {
        Some(character_type) => character_type,
        None => missing(function, collation, "character type", "defaultCtype"),
    }
}

/// The character profile a function reads, or where it is absent, a panic naming it.
#[track_caller]
pub fn regex_character_profile<'a>(function: &str, collation: &'a Collation) -> &'a RegexCharacterProfile {
    match &collation.regex_character_profile {
        Some(profile) => profile,
        None => missing(function, collation, "regex character profile", "regexCharacterProfile"),
    }
}
