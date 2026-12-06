// Name subjects match as their text; the C collation that name columns carry selects the same
// semantics as the text implementations, and other collations defer when bound.

// Each function below has a second entry point that classifies characters by the declared
// character profile of a libc ctype other than C; the first runs under C rules.

pub fn sql__pg_catalog__nameregexeq__rgkf(subject: TextValue, pattern: TextValue) -> BoolValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__nameregexeq__rgkf(
        subject,
        pattern,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__nameregexeq__rgkf(
    subject: TextValue,
    pattern: TextValue,
    regex_profile_supplied: bool,
    regex_profile_ranges: Vec<usize>,
    regex_profile_cases: Vec<usize>,
) -> BoolValue {
    regex_boolean(
        subject,
        pattern,
        make_text_value(""),
        false,
        regex_profile_supplied,
        regex_profile_ranges,
        regex_profile_cases,
    )
}

pub fn sql__pg_catalog__nameregexne__h0k0(subject: TextValue, pattern: TextValue) -> BoolValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__nameregexne__h0k0(
        subject,
        pattern,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__nameregexne__h0k0(
    subject: TextValue,
    pattern: TextValue,
    regex_profile_supplied: bool,
    regex_profile_ranges: Vec<usize>,
    regex_profile_cases: Vec<usize>,
) -> BoolValue {
    regex_boolean(
        subject,
        pattern,
        make_text_value(""),
        true,
        regex_profile_supplied,
        regex_profile_ranges,
        regex_profile_cases,
    )
}

pub fn sql__pg_catalog__nameicregexeq__3jtf(subject: TextValue, pattern: TextValue) -> BoolValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__nameicregexeq__3jtf(
        subject,
        pattern,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__nameicregexeq__3jtf(
    subject: TextValue,
    pattern: TextValue,
    regex_profile_supplied: bool,
    regex_profile_ranges: Vec<usize>,
    regex_profile_cases: Vec<usize>,
) -> BoolValue {
    regex_boolean(
        subject,
        pattern,
        make_text_value("i"),
        false,
        regex_profile_supplied,
        regex_profile_ranges,
        regex_profile_cases,
    )
}

pub fn sql__pg_catalog__nameicregexne__k2gb(subject: TextValue, pattern: TextValue) -> BoolValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__nameicregexne__k2gb(
        subject,
        pattern,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__nameicregexne__k2gb(
    subject: TextValue,
    pattern: TextValue,
    regex_profile_supplied: bool,
    regex_profile_ranges: Vec<usize>,
    regex_profile_cases: Vec<usize>,
) -> BoolValue {
    regex_boolean(
        subject,
        pattern,
        make_text_value("i"),
        true,
        regex_profile_supplied,
        regex_profile_ranges,
        regex_profile_cases,
    )
}
