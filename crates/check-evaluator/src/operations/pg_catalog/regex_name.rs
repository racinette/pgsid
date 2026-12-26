// Name subjects match as their text; the C collation that name columns carry selects the same
// semantics as the text implementations, and other collations defer when bound.

// Each function below has a second entry point that takes how far the collation's character type is
// known, with the character profile; the first runs under the C rules.

pub fn sql__pg_catalog__nameregexeq__rgkf(subject: TextValue, pattern: TextValue) -> BoolValue {
    regex_profiled__pg_catalog__nameregexeq__rgkf(
        subject,
        pattern,
        1,
        "",
        "",
    )
}

pub fn regex_profiled__pg_catalog__nameregexeq__rgkf(
    subject: TextValue,
    pattern: TextValue,
    regex_ctype: i32,
    regex_profile_ranges: &str,
    regex_profile_cases: &str,
) -> BoolValue {
    regex_boolean(
        subject,
        pattern,
        make_text_value(""),
        false,
        regex_ctype,
        regex_profile_ranges,
        regex_profile_cases,
    )
}

pub fn sql__pg_catalog__nameregexne__h0k0(subject: TextValue, pattern: TextValue) -> BoolValue {
    regex_profiled__pg_catalog__nameregexne__h0k0(
        subject,
        pattern,
        1,
        "",
        "",
    )
}

pub fn regex_profiled__pg_catalog__nameregexne__h0k0(
    subject: TextValue,
    pattern: TextValue,
    regex_ctype: i32,
    regex_profile_ranges: &str,
    regex_profile_cases: &str,
) -> BoolValue {
    regex_boolean(
        subject,
        pattern,
        make_text_value(""),
        true,
        regex_ctype,
        regex_profile_ranges,
        regex_profile_cases,
    )
}

pub fn sql__pg_catalog__nameicregexeq__3jtf(subject: TextValue, pattern: TextValue) -> BoolValue {
    regex_profiled__pg_catalog__nameicregexeq__3jtf(
        subject,
        pattern,
        1,
        "",
        "",
    )
}

pub fn regex_profiled__pg_catalog__nameicregexeq__3jtf(
    subject: TextValue,
    pattern: TextValue,
    regex_ctype: i32,
    regex_profile_ranges: &str,
    regex_profile_cases: &str,
) -> BoolValue {
    regex_boolean(
        subject,
        pattern,
        make_text_value("i"),
        false,
        regex_ctype,
        regex_profile_ranges,
        regex_profile_cases,
    )
}

pub fn sql__pg_catalog__nameicregexne__k2gb(subject: TextValue, pattern: TextValue) -> BoolValue {
    regex_profiled__pg_catalog__nameicregexne__k2gb(
        subject,
        pattern,
        1,
        "",
        "",
    )
}

pub fn regex_profiled__pg_catalog__nameicregexne__k2gb(
    subject: TextValue,
    pattern: TextValue,
    regex_ctype: i32,
    regex_profile_ranges: &str,
    regex_profile_cases: &str,
) -> BoolValue {
    regex_boolean(
        subject,
        pattern,
        make_text_value("i"),
        true,
        regex_ctype,
        regex_profile_ranges,
        regex_profile_cases,
    )
}
