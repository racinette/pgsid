pub fn sql__pg_catalog__substring__qwhf(subject: TextValue, pattern: TextValue) -> TextValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__substring__qwhf(
        subject,
        pattern,
        false,
        profile_ranges,
        profile_cases,
    )
}

// The same function with the regular-expression character classes the server's ctype gives
// characters past ASCII, as a captured profile states them. A SQL entry point takes only values
// that cannot be mutated, so the profile's tables reach the runtime through this one.
pub fn regex_profiled__pg_catalog__substring__qwhf(
    subject: TextValue,
    pattern: TextValue,
    regex_profile_supplied: bool,
    regex_profile_ranges: Vec<usize>,
    regex_profile_cases: Vec<usize>,
) -> TextValue {
    regex_substring_profiled(
        subject,
        pattern,
        make_int4_value(1),
        make_int4_value(1),
        make_text_value(""),
        make_int4_value(1),
        regex_profile_supplied,
        regex_profile_ranges,
        regex_profile_cases,
    )
}

pub fn sql__pg_catalog__substring__knrk(
    subject: TextValue,
    pattern: TextValue,
    escape: TextValue,
) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = subject { unresolved_flavor = 1; };
    if let TextValue::NonNull = subject { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unknown = pattern { unresolved_flavor = 1; };
    if let TextValue::NonNull = pattern { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unknown = escape { unresolved_flavor = 1; };
    if let TextValue::NonNull = escape { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = subject { unresolved_flavor = 2; };
    if let TextValue::Unimplemented = pattern { unresolved_flavor = 2; };
    if let TextValue::Unimplemented = escape { unresolved_flavor = 2; };
    if let TextValue::Error(error) = subject {
        return TextValue::Error(error);
    }
    if let TextValue::Error(error) = pattern {
        return TextValue::Error(error);
    }
    if let TextValue::Error(error) = escape {
        return TextValue::Error(error);
    }
    // A CHECK runs the inlined body, substring($1, similar_to_escape($2, $3)), so the escape
    // translation runs before the outer strictness check: a NULL subject still raises an
    // invalid escape, while a NULL pattern or escape skips the translation.
    if pattern == TextValue::Null || escape == TextValue::Null {
        return TextValue::Null;
    }
    let mut condition_flavor_39_4: i32 = unresolved_flavor; if let TextValue::Unknown = pattern { if condition_flavor_39_4 < 1 { condition_flavor_39_4 = 1; }; }; if let TextValue::Unimplemented = pattern { condition_flavor_39_4 = 2; }; if let TextValue::Unknown = escape { if condition_flavor_39_4 < 1 { condition_flavor_39_4 = 1; }; }; if let TextValue::Unimplemented = escape { condition_flavor_39_4 = 2; }; if ((pattern == TextValue::Unknown || pattern == TextValue::Unimplemented) || pattern == TextValue::NonNull)
        || ((escape == TextValue::Unknown || escape == TextValue::Unimplemented) || escape == TextValue::NonNull)
    {
        return text_unresolved(condition_flavor_39_4);
    }
    let translated = sql__pg_catalog__similar_to_escape__9vor(pattern, escape);
    if let TextValue::Error(error) = translated {
        return TextValue::Error(error);
    }
    if subject == TextValue::Null {
        return TextValue::Null;
    }
    let mut condition_flavor_51_4: i32 = unresolved_flavor; if let TextValue::Unknown = subject { if condition_flavor_51_4 < 1 { condition_flavor_51_4 = 1; }; }; if let TextValue::Unimplemented = subject { condition_flavor_51_4 = 2; }; if (subject == TextValue::Unknown || subject == TextValue::Unimplemented) || subject == TextValue::NonNull {
        return text_unresolved(condition_flavor_51_4);
    }
    sql__pg_catalog__substring__qwhf(subject, translated)
}
