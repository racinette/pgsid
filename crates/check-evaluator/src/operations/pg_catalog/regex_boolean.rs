fn regex_boolean(
    subject: TextValue,
    pattern: TextValue,
    flags: TextValue,
    negate: bool,
    profile_supplied: bool,
    profile_ranges: Vec<usize>,
    profile_cases: Vec<usize>,
) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = subject { unresolved_flavor = 1; };
    if let TextValue::NonNull = subject { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unknown = pattern { unresolved_flavor = 1; };
    if let TextValue::NonNull = pattern { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unknown = flags { unresolved_flavor = 1; };
    if let TextValue::NonNull = flags { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = subject { unresolved_flavor = 2; };
    if let TextValue::Unimplemented = pattern { unresolved_flavor = 2; };
    if let TextValue::Unimplemented = flags { unresolved_flavor = 2; };
    if let TextValue::Error(error) = subject {
        return BoolValue::Error(error);
    }
    if let TextValue::Error(error) = pattern {
        return BoolValue::Error(error);
    }
    if let TextValue::Error(error) = flags {
        return BoolValue::Error(error);
    }
    let mut condition_flavor_23_4: i32 = unresolved_flavor; if let TextValue::Unknown = subject { if condition_flavor_23_4 < 1 { condition_flavor_23_4 = 1; }; }; if let TextValue::Unimplemented = subject { condition_flavor_23_4 = 2; }; if let TextValue::Unknown = pattern { if condition_flavor_23_4 < 1 { condition_flavor_23_4 = 1; }; }; if let TextValue::Unimplemented = pattern { condition_flavor_23_4 = 2; }; if let TextValue::Unknown = flags { if condition_flavor_23_4 < 1 { condition_flavor_23_4 = 1; }; }; if let TextValue::Unimplemented = flags { condition_flavor_23_4 = 2; }; if ((subject == TextValue::Unknown || subject == TextValue::Unimplemented) || subject == TextValue::NonNull) || ((pattern == TextValue::Unknown || pattern == TextValue::Unimplemented) || pattern == TextValue::NonNull) || ((flags == TextValue::Unknown || flags == TextValue::Unimplemented) || flags == TextValue::NonNull)
    {
        return bool_unresolved(condition_flavor_23_4);
    }
    if subject == TextValue::Null || pattern == TextValue::Null || flags == TextValue::Null {
        return BoolValue::Null;
    }
    if let TextValue::Value(subject_value) = subject {
        if let TextValue::Value(pattern_value) = pattern {
            if let TextValue::Value(flags_value) = flags {
                let configuration = parse_regex_flags(flags_value.as_str());
                if configuration.valid == false {
                    return BoolValue::Error(regex_invalid_option_error(configuration.invalid_flag));
                }
                if configuration.global {
                    return BoolValue::Error(make_sql_error_message(
                        REGEX_PARAMETER_ERROR,
                        "regexp_like() does not support the \"global\" option",
                    ));
                }
                let result = regex_profiled_find(
                    pattern_value.as_str(),
                    subject_value.as_str(),
                    0,
                    configuration.options,
                    profile_supplied,
                    profile_ranges,
                    profile_cases,
                );
                if result == MatchOutcome::InvalidPattern {
                    return BoolValue::Error(make_sql_error(SQLSTATE_INVALID_REGEX));
                }
                if result == MatchOutcome::Uncertain {
                    return bool_unresolved(unresolved_flavor);
                }
                return BoolValue::Value((result != MatchOutcome::NoMatch) != negate);
            }
        }
    }
    bool_unresolved(unresolved_flavor)
}

// Each function below has a second entry point that classifies characters by the declared
// character profile of a libc ctype other than C; the first runs under C rules.

pub fn sql__pg_catalog__bpcharicregexeq__9nfg(subject: TextValue, pattern: TextValue) -> BoolValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__bpcharicregexeq__9nfg(
        subject,
        pattern,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__bpcharicregexeq__9nfg(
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

pub fn sql__pg_catalog__bpcharicregexne__7eml(subject: TextValue, pattern: TextValue) -> BoolValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__bpcharicregexne__7eml(
        subject,
        pattern,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__bpcharicregexne__7eml(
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

pub fn sql__pg_catalog__bpcharregexeq__47kg(subject: TextValue, pattern: TextValue) -> BoolValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__bpcharregexeq__47kg(
        subject,
        pattern,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__bpcharregexeq__47kg(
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

pub fn sql__pg_catalog__bpcharregexne__w9ql(subject: TextValue, pattern: TextValue) -> BoolValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__bpcharregexne__w9ql(
        subject,
        pattern,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__bpcharregexne__w9ql(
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

pub fn sql__pg_catalog__regexp_like__k08m(subject: TextValue, pattern: TextValue) -> BoolValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__regexp_like__k08m(
        subject,
        pattern,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__regexp_like__k08m(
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

pub fn sql__pg_catalog__regexp_like__e0p7(
    subject: TextValue,
    pattern: TextValue,
    flags: TextValue,
) -> BoolValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__regexp_like__e0p7(
        subject,
        pattern,
        flags,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__regexp_like__e0p7(
    subject: TextValue,
    pattern: TextValue,
    flags: TextValue,
    regex_profile_supplied: bool,
    regex_profile_ranges: Vec<usize>,
    regex_profile_cases: Vec<usize>,
) -> BoolValue {
    regex_boolean(
        subject,
        pattern,
        flags,
        false,
        regex_profile_supplied,
        regex_profile_ranges,
        regex_profile_cases,
    )
}

pub fn sql__pg_catalog__texticregexeq__adni(subject: TextValue, pattern: TextValue) -> BoolValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__texticregexeq__adni(
        subject,
        pattern,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__texticregexeq__adni(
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

pub fn sql__pg_catalog__texticregexne__qddm(subject: TextValue, pattern: TextValue) -> BoolValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__texticregexne__qddm(
        subject,
        pattern,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__texticregexne__qddm(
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

pub fn sql__pg_catalog__textregexeq__u1ia(subject: TextValue, pattern: TextValue) -> BoolValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__textregexeq__u1ia(
        subject,
        pattern,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__textregexeq__u1ia(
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

pub fn sql__pg_catalog__textregexne__aatj(subject: TextValue, pattern: TextValue) -> BoolValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__textregexne__aatj(
        subject,
        pattern,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__textregexne__aatj(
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
