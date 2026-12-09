// The captures of a pattern under C ctype rules, or under the declared character profile of a
// libc ctype other than C, which decides the classes and case mappings of characters past ASCII.
fn regex_profiled_captures(
    pattern: &str,
    subject: &str,
    from: usize,
    options: RegexOptions,
    profile_supplied: bool,
    profile_ranges: Vec<usize>,
    profile_cases: Vec<usize>,
) -> CaptureListOutcome {
    if profile_supplied == false {
        return captures_all(pattern, subject, from, options);
    };
    let compilation = compile_profile(
        pattern,
        options,
        make_regex_character_profile(profile_ranges, profile_cases),
    );
    if let CompileOutcome::InvalidPattern = compilation {
        return CaptureListOutcome::InvalidPattern;
    };
    if let CompileOutcome::Compiled(program) = compilation {
        return captures_all_compiled(&program, subject, from);
    };
    CaptureListOutcome::Uncertain
}

// The first match of a pattern, under C ctype rules or under the declared character profile.
fn regex_profiled_find(
    pattern: &str,
    subject: &str,
    from: usize,
    options: RegexOptions,
    profile_supplied: bool,
    profile_ranges: Vec<usize>,
    profile_cases: Vec<usize>,
) -> MatchOutcome {
    if profile_supplied == false {
        return find(pattern, subject, from, options);
    };
    find_profile(
        pattern,
        subject,
        from,
        options,
        make_regex_character_profile(profile_ranges, profile_cases),
    )
}

// The number of matches of a pattern, under C ctype rules or under the declared character profile.
fn regex_profiled_count(
    pattern: &str,
    subject: &str,
    from: usize,
    options: RegexOptions,
    profile_supplied: bool,
    profile_ranges: Vec<usize>,
    profile_cases: Vec<usize>,
) -> CountOutcome {
    if profile_supplied == false {
        return count(pattern, subject, from, options);
    };
    count_profile(
        pattern,
        subject,
        from,
        options,
        make_regex_character_profile(profile_ranges, profile_cases),
    )
}

// A pattern compiled under C ctype rules or under the declared character profile.
fn regex_profiled_compile(
    pattern: &str,
    options: RegexOptions,
    profile_supplied: bool,
    profile_ranges: Vec<usize>,
    profile_cases: Vec<usize>,
) -> CompileOutcome {
    if profile_supplied == false {
        return compile(pattern, options);
    };
    compile_profile(pattern, options, make_regex_character_profile(profile_ranges, profile_cases))
}

fn regex_substring_profiled(
    subject: TextValue,
    pattern: TextValue,
    starting: Int4Value,
    occurrence: Int4Value,
    flags: TextValue,
    subexpression: Int4Value,
    profile_supplied: bool,
    profile_ranges: Vec<usize>,
    profile_cases: Vec<usize>,
) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = subject { unresolved_flavor = 1; };
    if let TextValue::NonNull = subject { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unknown = pattern { unresolved_flavor = 1; };
    if let TextValue::NonNull = pattern { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let Int4Value::Unknown = starting { unresolved_flavor = 1; };
    if let Int4Value::Unknown = occurrence { unresolved_flavor = 1; };
    if let TextValue::Unknown = flags { unresolved_flavor = 1; };
    if let TextValue::NonNull = flags { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let Int4Value::Unknown = subexpression { unresolved_flavor = 1; };
    if let TextValue::Unimplemented = subject { unresolved_flavor = 2; };
    if let TextValue::Unimplemented = pattern { unresolved_flavor = 2; };
    if let Int4Value::Unimplemented = starting { unresolved_flavor = 2; };
    if let Int4Value::Unimplemented = occurrence { unresolved_flavor = 2; };
    if let TextValue::Unimplemented = flags { unresolved_flavor = 2; };
    if let Int4Value::Unimplemented = subexpression { unresolved_flavor = 2; };
    if let TextValue::Error(error) = subject {
        return TextValue::Error(error);
    }
    if let TextValue::Error(error) = pattern {
        return TextValue::Error(error);
    }
    if let Int4Value::Error(error) = starting {
        return TextValue::Error(error);
    }
    if let Int4Value::Error(error) = occurrence {
        return TextValue::Error(error);
    }
    if let TextValue::Error(error) = flags {
        return TextValue::Error(error);
    }
    if let Int4Value::Error(error) = subexpression {
        return TextValue::Error(error);
    }
    let mut condition_flavor_40_4: i32 = unresolved_flavor; if let TextValue::Unknown = subject { if condition_flavor_40_4 < 1 { condition_flavor_40_4 = 1; }; }; if let TextValue::Unimplemented = subject { condition_flavor_40_4 = 2; }; if let TextValue::Unknown = pattern { if condition_flavor_40_4 < 1 { condition_flavor_40_4 = 1; }; }; if let TextValue::Unimplemented = pattern { condition_flavor_40_4 = 2; }; if let Int4Value::Unknown = starting { if condition_flavor_40_4 < 1 { condition_flavor_40_4 = 1; }; }; if let Int4Value::Unimplemented = starting { condition_flavor_40_4 = 2; }; if let Int4Value::Unknown = occurrence { if condition_flavor_40_4 < 1 { condition_flavor_40_4 = 1; }; }; if let Int4Value::Unimplemented = occurrence { condition_flavor_40_4 = 2; }; if let TextValue::Unknown = flags { if condition_flavor_40_4 < 1 { condition_flavor_40_4 = 1; }; }; if let TextValue::Unimplemented = flags { condition_flavor_40_4 = 2; }; if let Int4Value::Unknown = subexpression { if condition_flavor_40_4 < 1 { condition_flavor_40_4 = 1; }; }; if let Int4Value::Unimplemented = subexpression { condition_flavor_40_4 = 2; }; if ((subject == TextValue::Unknown || subject == TextValue::Unimplemented) || subject == TextValue::NonNull)
        || ((pattern == TextValue::Unknown || pattern == TextValue::Unimplemented) || pattern == TextValue::NonNull)
        || (starting == Int4Value::Unknown || starting == Int4Value::Unimplemented)
        || (occurrence == Int4Value::Unknown || occurrence == Int4Value::Unimplemented)
        || ((flags == TextValue::Unknown || flags == TextValue::Unimplemented) || flags == TextValue::NonNull)
        || (subexpression == Int4Value::Unknown || subexpression == Int4Value::Unimplemented)
    {
        return text_unresolved(condition_flavor_40_4);
    }
    if subject == TextValue::Null
        || pattern == TextValue::Null
        || starting == Int4Value::Null
        || occurrence == Int4Value::Null
        || flags == TextValue::Null
        || subexpression == Int4Value::Null
    {
        return TextValue::Null;
    }
    if let TextValue::Value(subject_value) = subject {
        if let TextValue::Value(pattern_value) = pattern {
            if let Int4Value::Value(starting_value) = starting {
                if let Int4Value::Value(occurrence_value) = occurrence {
                    if let TextValue::Value(flags_value) = flags {
                        if let Int4Value::Value(subexpression_value) = subexpression {
                            if starting_value <= 0 {
                                return TextValue::Error(regex_invalid_parameter_error(
                                    "start",
                                    starting_value,
                                ));
                            }
                            if occurrence_value <= 0 {
                                return TextValue::Error(regex_invalid_parameter_error(
                                    "n",
                                    occurrence_value,
                                ));
                            }
                            if subexpression_value < 0 {
                                return TextValue::Error(regex_invalid_parameter_error(
                                    "subexpr",
                                    subexpression_value,
                                ));
                            }
                            let configuration = parse_regex_flags(flags_value.as_str());
                            if configuration.valid == false {
                                return TextValue::Error(regex_invalid_option_error(
                                    configuration.invalid_flag,
                                ));
                            }
                            if configuration.global {
                                return TextValue::Error(make_sql_error_message(
                                    REGEX_PARAMETER_ERROR,
                                    "regexp_substr() does not support the \"global\" option",
                                ));
                            }
                            let from: usize = usize::try_from(starting_value - 1).unwrap_or(0);
                            let mut subexpression_index: usize =
                                usize::try_from(subexpression_value).unwrap_or(0);
                            let result = regex_profiled_captures(
                                pattern_value.as_str(),
                                subject_value.as_str(),
                                from,
                                configuration.options,
                                profile_supplied,
                                profile_ranges,
                                profile_cases,
                            );
                            if let CaptureListOutcome::InvalidPattern = result {
                                return TextValue::Error(make_sql_error(SQLSTATE_INVALID_REGEX));
                            }
                            if let CaptureListOutcome::Matches(batch) = result {
                                if batch.groups_per_match == 1 && subexpression_index == 1 {
                                    subexpression_index = 0;
                                }
                                if batch.groups_per_match == 0
                                    || subexpression_index >= batch.groups_per_match
                                {
                                    return TextValue::Null;
                                }
                                let group_width: i32 = batch.groups_per_match as i32;
                                let group_count: i32 = batch.groups.len() as i32;
                                let matches: i32 = group_count / group_width;
                                if occurrence_value > matches {
                                    return TextValue::Null;
                                }
                                let selected_group: i32 = subexpression_index as i32;
                                let slot: i32 =
                                    (occurrence_value - 1) * group_width + selected_group;
                                let offset: usize = usize::try_from(slot).unwrap_or(0);
                                let span = batch.groups[offset];
                                if span.matched == false {
                                    return TextValue::Null;
                                }
                                let characters: Vec<char> = subject_value.chars().collect();
                                let mut output = String::new();
                                let mut index = span.start;
                                while index < span.end {
                                    output.push(characters[index]);
                                    index += 1;
                                }
                                return TextValue::Value(output);
                            }
                        }
                    }
                }
            }
        }
    }
    text_unresolved(unresolved_flavor)
}

// Each function below has a second entry point that classifies characters by the declared
// character profile of a libc ctype other than C; the first runs under C rules.

pub fn sql__pg_catalog__regexp_substr__8n0p(subject: TextValue, pattern: TextValue) -> TextValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__regexp_substr__8n0p(
        subject,
        pattern,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__regexp_substr__8n0p(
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
        make_int4_value(0),
        regex_profile_supplied,
        regex_profile_ranges,
        regex_profile_cases,
    )
}

pub fn sql__pg_catalog__regexp_substr__kezj(
    subject: TextValue,
    pattern: TextValue,
    starting: Int4Value,
) -> TextValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__regexp_substr__kezj(
        subject,
        pattern,
        starting,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__regexp_substr__kezj(
    subject: TextValue,
    pattern: TextValue,
    starting: Int4Value,
    regex_profile_supplied: bool,
    regex_profile_ranges: Vec<usize>,
    regex_profile_cases: Vec<usize>,
) -> TextValue {
    regex_substring_profiled(
        subject,
        pattern,
        starting,
        make_int4_value(1),
        make_text_value(""),
        make_int4_value(0),
        regex_profile_supplied,
        regex_profile_ranges,
        regex_profile_cases,
    )
}

pub fn sql__pg_catalog__regexp_substr__4p8m(
    subject: TextValue,
    pattern: TextValue,
    starting: Int4Value,
    occurrence: Int4Value,
) -> TextValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__regexp_substr__4p8m(
        subject,
        pattern,
        starting,
        occurrence,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__regexp_substr__4p8m(
    subject: TextValue,
    pattern: TextValue,
    starting: Int4Value,
    occurrence: Int4Value,
    regex_profile_supplied: bool,
    regex_profile_ranges: Vec<usize>,
    regex_profile_cases: Vec<usize>,
) -> TextValue {
    regex_substring_profiled(
        subject,
        pattern,
        starting,
        occurrence,
        make_text_value(""),
        make_int4_value(0),
        regex_profile_supplied,
        regex_profile_ranges,
        regex_profile_cases,
    )
}

pub fn sql__pg_catalog__regexp_substr__0t4k(
    subject: TextValue,
    pattern: TextValue,
    starting: Int4Value,
    occurrence: Int4Value,
    flags: TextValue,
) -> TextValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__regexp_substr__0t4k(
        subject,
        pattern,
        starting,
        occurrence,
        flags,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__regexp_substr__0t4k(
    subject: TextValue,
    pattern: TextValue,
    starting: Int4Value,
    occurrence: Int4Value,
    flags: TextValue,
    regex_profile_supplied: bool,
    regex_profile_ranges: Vec<usize>,
    regex_profile_cases: Vec<usize>,
) -> TextValue {
    regex_substring_profiled(
        subject,
        pattern,
        starting,
        occurrence,
        flags,
        make_int4_value(0),
        regex_profile_supplied,
        regex_profile_ranges,
        regex_profile_cases,
    )
}

pub fn sql__pg_catalog__regexp_substr__gfrh(
    subject: TextValue,
    pattern: TextValue,
    starting: Int4Value,
    occurrence: Int4Value,
    flags: TextValue,
    subexpression: Int4Value,
) -> TextValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__regexp_substr__gfrh(
        subject,
        pattern,
        starting,
        occurrence,
        flags,
        subexpression,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__regexp_substr__gfrh(
    subject: TextValue,
    pattern: TextValue,
    starting: Int4Value,
    occurrence: Int4Value,
    flags: TextValue,
    subexpression: Int4Value,
    regex_profile_supplied: bool,
    regex_profile_ranges: Vec<usize>,
    regex_profile_cases: Vec<usize>,
) -> TextValue {
    regex_substring_profiled(
        subject,
        pattern,
        starting,
        occurrence,
        flags,
        subexpression,
        regex_profile_supplied,
        regex_profile_ranges,
        regex_profile_cases,
    )
}
