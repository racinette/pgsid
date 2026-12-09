fn regex_count_value(
    subject: TextValue,
    pattern: TextValue,
    starting: Int4Value,
    flags: TextValue,
    profile_supplied: bool,
    profile_ranges: Vec<usize>,
    profile_cases: Vec<usize>,
) -> Int4Value {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = subject { unresolved_flavor = 1; };
    if let TextValue::NonNull = subject { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unknown = pattern { unresolved_flavor = 1; };
    if let TextValue::NonNull = pattern { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let Int4Value::Unknown = starting { unresolved_flavor = 1; };
    if let TextValue::Unknown = flags { unresolved_flavor = 1; };
    if let TextValue::NonNull = flags { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = subject { unresolved_flavor = 2; };
    if let TextValue::Unimplemented = pattern { unresolved_flavor = 2; };
    if let Int4Value::Unimplemented = starting { unresolved_flavor = 2; };
    if let TextValue::Unimplemented = flags { unresolved_flavor = 2; };
    if let TextValue::Error(error) = subject {
        return Int4Value::Error(error);
    }
    if let TextValue::Error(error) = pattern {
        return Int4Value::Error(error);
    }
    if let Int4Value::Error(error) = starting {
        return Int4Value::Error(error);
    }
    if let TextValue::Error(error) = flags {
        return Int4Value::Error(error);
    }
    let mut condition_flavor_28_4: i32 = unresolved_flavor; if let TextValue::Unknown = subject { if condition_flavor_28_4 < 1 { condition_flavor_28_4 = 1; }; }; if let TextValue::Unimplemented = subject { condition_flavor_28_4 = 2; }; if let TextValue::Unknown = pattern { if condition_flavor_28_4 < 1 { condition_flavor_28_4 = 1; }; }; if let TextValue::Unimplemented = pattern { condition_flavor_28_4 = 2; }; if let Int4Value::Unknown = starting { if condition_flavor_28_4 < 1 { condition_flavor_28_4 = 1; }; }; if let Int4Value::Unimplemented = starting { condition_flavor_28_4 = 2; }; if let TextValue::Unknown = flags { if condition_flavor_28_4 < 1 { condition_flavor_28_4 = 1; }; }; if let TextValue::Unimplemented = flags { condition_flavor_28_4 = 2; }; if ((subject == TextValue::Unknown || subject == TextValue::Unimplemented) || subject == TextValue::NonNull)
        || ((pattern == TextValue::Unknown || pattern == TextValue::Unimplemented) || pattern == TextValue::NonNull)
        || (starting == Int4Value::Unknown || starting == Int4Value::Unimplemented)
        || ((flags == TextValue::Unknown || flags == TextValue::Unimplemented) || flags == TextValue::NonNull)
    {
        return int4_unresolved(condition_flavor_28_4);
    }
    if subject == TextValue::Null
        || pattern == TextValue::Null
        || starting == Int4Value::Null
        || flags == TextValue::Null
    {
        return Int4Value::Null;
    }
    if let TextValue::Value(subject_value) = subject {
        if let TextValue::Value(pattern_value) = pattern {
            if let Int4Value::Value(starting_value) = starting {
                if let TextValue::Value(flags_value) = flags {
                    if starting_value <= 0 {
                        return Int4Value::Error(regex_invalid_parameter_error(
                            "start",
                            starting_value,
                        ));
                    }
                    let configuration = parse_regex_flags(flags_value.as_str());
                    if configuration.valid == false {
                        return Int4Value::Error(regex_invalid_option_error(
                            configuration.invalid_flag,
                        ));
                    }
                    if configuration.global {
                        return Int4Value::Error(make_sql_error_message(
                            REGEX_PARAMETER_ERROR,
                            "regexp_count() does not support the \"global\" option",
                        ));
                    }
                    let from: usize = usize::try_from(starting_value - 1).unwrap_or(0);
                    let result = regex_profiled_count(
                        pattern_value.as_str(),
                        subject_value.as_str(),
                        from,
                        configuration.options,
                        profile_supplied,
                        profile_ranges,
                        profile_cases,
                    );
                    if let CountOutcome::InvalidPattern = result {
                        return Int4Value::Error(make_sql_error(SQLSTATE_INVALID_REGEX));
                    }
                    if let CountOutcome::Count(value) = result {
                        if value > 2147483647 {
                            return int4_unresolved(unresolved_flavor);
                        }
                        let matches: i32 = value as i32;
                        return Int4Value::Value(matches);
                    }
                }
            }
        }
    }
    int4_unresolved(unresolved_flavor)
}

// Each function below has a second entry point that classifies characters by the declared
// character profile of a libc ctype other than C; the first runs under C rules.

pub fn sql__pg_catalog__regexp_count__qve5(subject: TextValue, pattern: TextValue) -> Int4Value {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__regexp_count__qve5(
        subject,
        pattern,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__regexp_count__qve5(
    subject: TextValue,
    pattern: TextValue,
    regex_profile_supplied: bool,
    regex_profile_ranges: Vec<usize>,
    regex_profile_cases: Vec<usize>,
) -> Int4Value {
    regex_count_value(
        subject,
        pattern,
        make_int4_value(1),
        make_text_value(""),
        regex_profile_supplied,
        regex_profile_ranges,
        regex_profile_cases,
    )
}

pub fn sql__pg_catalog__regexp_count__42sy(
    subject: TextValue,
    pattern: TextValue,
    starting: Int4Value,
) -> Int4Value {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__regexp_count__42sy(
        subject,
        pattern,
        starting,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__regexp_count__42sy(
    subject: TextValue,
    pattern: TextValue,
    starting: Int4Value,
    regex_profile_supplied: bool,
    regex_profile_ranges: Vec<usize>,
    regex_profile_cases: Vec<usize>,
) -> Int4Value {
    regex_count_value(
        subject,
        pattern,
        starting,
        make_text_value(""),
        regex_profile_supplied,
        regex_profile_ranges,
        regex_profile_cases,
    )
}

pub fn sql__pg_catalog__regexp_count__lcbk(
    subject: TextValue,
    pattern: TextValue,
    starting: Int4Value,
    flags: TextValue,
) -> Int4Value {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__regexp_count__lcbk(
        subject,
        pattern,
        starting,
        flags,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__regexp_count__lcbk(
    subject: TextValue,
    pattern: TextValue,
    starting: Int4Value,
    flags: TextValue,
    regex_profile_supplied: bool,
    regex_profile_ranges: Vec<usize>,
    regex_profile_cases: Vec<usize>,
) -> Int4Value {
    regex_count_value(
        subject,
        pattern,
        starting,
        flags,
        regex_profile_supplied,
        regex_profile_ranges,
        regex_profile_cases,
    )
}
