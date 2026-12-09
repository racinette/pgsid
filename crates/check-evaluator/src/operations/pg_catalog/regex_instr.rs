fn regex_position_value(
    subject: TextValue,
    pattern: TextValue,
    starting: Int4Value,
    occurrence: Int4Value,
    end_option: Int4Value,
    flags: TextValue,
    subexpression: Int4Value,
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
    if let Int4Value::Unknown = occurrence { unresolved_flavor = 1; };
    if let Int4Value::Unknown = end_option { unresolved_flavor = 1; };
    if let TextValue::Unknown = flags { unresolved_flavor = 1; };
    if let TextValue::NonNull = flags { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let Int4Value::Unknown = subexpression { unresolved_flavor = 1; };
    if let TextValue::Unimplemented = subject { unresolved_flavor = 2; };
    if let TextValue::Unimplemented = pattern { unresolved_flavor = 2; };
    if let Int4Value::Unimplemented = starting { unresolved_flavor = 2; };
    if let Int4Value::Unimplemented = occurrence { unresolved_flavor = 2; };
    if let Int4Value::Unimplemented = end_option { unresolved_flavor = 2; };
    if let TextValue::Unimplemented = flags { unresolved_flavor = 2; };
    if let Int4Value::Unimplemented = subexpression { unresolved_flavor = 2; };
    if let TextValue::Error(error) = subject {
        return Int4Value::Error(error);
    }
    if let TextValue::Error(error) = pattern {
        return Int4Value::Error(error);
    }
    if let Int4Value::Error(error) = starting {
        return Int4Value::Error(error);
    }
    if let Int4Value::Error(error) = occurrence {
        return Int4Value::Error(error);
    }
    if let Int4Value::Error(error) = end_option {
        return Int4Value::Error(error);
    }
    if let TextValue::Error(error) = flags {
        return Int4Value::Error(error);
    }
    if let Int4Value::Error(error) = subexpression {
        return Int4Value::Error(error);
    }
    let mut condition_flavor_46_4: i32 = unresolved_flavor; if let TextValue::Unknown = subject { if condition_flavor_46_4 < 1 { condition_flavor_46_4 = 1; }; }; if let TextValue::Unimplemented = subject { condition_flavor_46_4 = 2; }; if let TextValue::Unknown = pattern { if condition_flavor_46_4 < 1 { condition_flavor_46_4 = 1; }; }; if let TextValue::Unimplemented = pattern { condition_flavor_46_4 = 2; }; if let Int4Value::Unknown = starting { if condition_flavor_46_4 < 1 { condition_flavor_46_4 = 1; }; }; if let Int4Value::Unimplemented = starting { condition_flavor_46_4 = 2; }; if let Int4Value::Unknown = occurrence { if condition_flavor_46_4 < 1 { condition_flavor_46_4 = 1; }; }; if let Int4Value::Unimplemented = occurrence { condition_flavor_46_4 = 2; }; if let Int4Value::Unknown = end_option { if condition_flavor_46_4 < 1 { condition_flavor_46_4 = 1; }; }; if let Int4Value::Unimplemented = end_option { condition_flavor_46_4 = 2; }; if let TextValue::Unknown = flags { if condition_flavor_46_4 < 1 { condition_flavor_46_4 = 1; }; }; if let TextValue::Unimplemented = flags { condition_flavor_46_4 = 2; }; if let Int4Value::Unknown = subexpression { if condition_flavor_46_4 < 1 { condition_flavor_46_4 = 1; }; }; if let Int4Value::Unimplemented = subexpression { condition_flavor_46_4 = 2; }; if ((subject == TextValue::Unknown || subject == TextValue::Unimplemented) || subject == TextValue::NonNull)
        || ((pattern == TextValue::Unknown || pattern == TextValue::Unimplemented) || pattern == TextValue::NonNull)
        || (starting == Int4Value::Unknown || starting == Int4Value::Unimplemented)
        || (occurrence == Int4Value::Unknown || occurrence == Int4Value::Unimplemented)
        || (end_option == Int4Value::Unknown || end_option == Int4Value::Unimplemented)
        || ((flags == TextValue::Unknown || flags == TextValue::Unimplemented) || flags == TextValue::NonNull)
        || (subexpression == Int4Value::Unknown || subexpression == Int4Value::Unimplemented)
    {
        return int4_unresolved(condition_flavor_46_4);
    }
    if subject == TextValue::Null
        || pattern == TextValue::Null
        || starting == Int4Value::Null
        || occurrence == Int4Value::Null
        || end_option == Int4Value::Null
        || flags == TextValue::Null
        || subexpression == Int4Value::Null
    {
        return Int4Value::Null;
    }
    if let TextValue::Value(subject_value) = subject {
        if let TextValue::Value(pattern_value) = pattern {
            if let Int4Value::Value(starting_value) = starting {
                if let Int4Value::Value(occurrence_value) = occurrence {
                    if let Int4Value::Value(end_option_value) = end_option {
                        if let TextValue::Value(flags_value) = flags {
                            if let Int4Value::Value(subexpression_value) = subexpression {
                                if starting_value <= 0 {
                                    return Int4Value::Error(regex_invalid_parameter_error(
                                        "start",
                                        starting_value,
                                    ));
                                }
                                if occurrence_value <= 0 {
                                    return Int4Value::Error(regex_invalid_parameter_error(
                                        "n",
                                        occurrence_value,
                                    ));
                                }
                                if end_option_value != 0 && end_option_value != 1 {
                                    return Int4Value::Error(regex_invalid_parameter_error(
                                        "endoption",
                                        end_option_value,
                                    ));
                                }
                                if subexpression_value < 0 {
                                    return Int4Value::Error(regex_invalid_parameter_error(
                                        "subexpr",
                                        subexpression_value,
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
                                        "regexp_instr() does not support the \"global\" option",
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
                                    return Int4Value::Error(make_sql_error(
                                        SQLSTATE_INVALID_REGEX,
                                    ));
                                }
                                if let CaptureListOutcome::Matches(batch) = result {
                                    if batch.groups_per_match == 1 && subexpression_index == 1 {
                                        subexpression_index = 0;
                                    }
                                    if batch.groups_per_match == 0
                                        || subexpression_index >= batch.groups_per_match
                                    {
                                        return Int4Value::Value(0);
                                    }
                                    let group_width: i32 = batch.groups_per_match as i32;
                                    let group_count: i32 = batch.groups.len() as i32;
                                    let matches: i32 = group_count / group_width;
                                    if occurrence_value > matches {
                                        return Int4Value::Value(0);
                                    }
                                    let selected_group: i32 = subexpression_index as i32;
                                    let slot: i32 =
                                        (occurrence_value - 1) * group_width + selected_group;
                                    let offset: usize = usize::try_from(slot).unwrap_or(0);
                                    let span = batch.groups[offset];
                                    if span.matched == false {
                                        return Int4Value::Value(0);
                                    }
                                    let mut position = span.start;
                                    if end_option_value == 1 {
                                        position = span.end;
                                    }
                                    if position >= 2147483647 {
                                        return int4_unresolved(unresolved_flavor);
                                    }
                                    let sql_position: i32 = (position + 1) as i32;
                                    return Int4Value::Value(sql_position);
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    int4_unresolved(unresolved_flavor)
}

// Each function below has a second entry point that classifies characters by the declared
// character profile of a libc ctype other than C; the first runs under C rules.

pub fn sql__pg_catalog__regexp_instr__xoyv(subject: TextValue, pattern: TextValue) -> Int4Value {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__regexp_instr__xoyv(
        subject,
        pattern,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__regexp_instr__xoyv(
    subject: TextValue,
    pattern: TextValue,
    regex_profile_supplied: bool,
    regex_profile_ranges: Vec<usize>,
    regex_profile_cases: Vec<usize>,
) -> Int4Value {
    regex_position_value(
        subject,
        pattern,
        make_int4_value(1),
        make_int4_value(1),
        make_int4_value(0),
        make_text_value(""),
        make_int4_value(0),
        regex_profile_supplied,
        regex_profile_ranges,
        regex_profile_cases,
    )
}

pub fn sql__pg_catalog__regexp_instr__41nk(
    subject: TextValue,
    pattern: TextValue,
    starting: Int4Value,
) -> Int4Value {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__regexp_instr__41nk(
        subject,
        pattern,
        starting,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__regexp_instr__41nk(
    subject: TextValue,
    pattern: TextValue,
    starting: Int4Value,
    regex_profile_supplied: bool,
    regex_profile_ranges: Vec<usize>,
    regex_profile_cases: Vec<usize>,
) -> Int4Value {
    regex_position_value(
        subject,
        pattern,
        starting,
        make_int4_value(1),
        make_int4_value(0),
        make_text_value(""),
        make_int4_value(0),
        regex_profile_supplied,
        regex_profile_ranges,
        regex_profile_cases,
    )
}

pub fn sql__pg_catalog__regexp_instr__kr2u(
    subject: TextValue,
    pattern: TextValue,
    starting: Int4Value,
    occurrence: Int4Value,
) -> Int4Value {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__regexp_instr__kr2u(
        subject,
        pattern,
        starting,
        occurrence,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__regexp_instr__kr2u(
    subject: TextValue,
    pattern: TextValue,
    starting: Int4Value,
    occurrence: Int4Value,
    regex_profile_supplied: bool,
    regex_profile_ranges: Vec<usize>,
    regex_profile_cases: Vec<usize>,
) -> Int4Value {
    regex_position_value(
        subject,
        pattern,
        starting,
        occurrence,
        make_int4_value(0),
        make_text_value(""),
        make_int4_value(0),
        regex_profile_supplied,
        regex_profile_ranges,
        regex_profile_cases,
    )
}

pub fn sql__pg_catalog__regexp_instr__deia(
    subject: TextValue,
    pattern: TextValue,
    starting: Int4Value,
    occurrence: Int4Value,
    end_option: Int4Value,
) -> Int4Value {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__regexp_instr__deia(
        subject,
        pattern,
        starting,
        occurrence,
        end_option,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__regexp_instr__deia(
    subject: TextValue,
    pattern: TextValue,
    starting: Int4Value,
    occurrence: Int4Value,
    end_option: Int4Value,
    regex_profile_supplied: bool,
    regex_profile_ranges: Vec<usize>,
    regex_profile_cases: Vec<usize>,
) -> Int4Value {
    regex_position_value(
        subject,
        pattern,
        starting,
        occurrence,
        end_option,
        make_text_value(""),
        make_int4_value(0),
        regex_profile_supplied,
        regex_profile_ranges,
        regex_profile_cases,
    )
}

pub fn sql__pg_catalog__regexp_instr__fyhq(
    subject: TextValue,
    pattern: TextValue,
    starting: Int4Value,
    occurrence: Int4Value,
    end_option: Int4Value,
    flags: TextValue,
) -> Int4Value {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__regexp_instr__fyhq(
        subject,
        pattern,
        starting,
        occurrence,
        end_option,
        flags,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__regexp_instr__fyhq(
    subject: TextValue,
    pattern: TextValue,
    starting: Int4Value,
    occurrence: Int4Value,
    end_option: Int4Value,
    flags: TextValue,
    regex_profile_supplied: bool,
    regex_profile_ranges: Vec<usize>,
    regex_profile_cases: Vec<usize>,
) -> Int4Value {
    regex_position_value(
        subject,
        pattern,
        starting,
        occurrence,
        end_option,
        flags,
        make_int4_value(0),
        regex_profile_supplied,
        regex_profile_ranges,
        regex_profile_cases,
    )
}

pub fn sql__pg_catalog__regexp_instr__n0r5(
    subject: TextValue,
    pattern: TextValue,
    starting: Int4Value,
    occurrence: Int4Value,
    end_option: Int4Value,
    flags: TextValue,
    subexpression: Int4Value,
) -> Int4Value {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__regexp_instr__n0r5(
        subject,
        pattern,
        starting,
        occurrence,
        end_option,
        flags,
        subexpression,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__regexp_instr__n0r5(
    subject: TextValue,
    pattern: TextValue,
    starting: Int4Value,
    occurrence: Int4Value,
    end_option: Int4Value,
    flags: TextValue,
    subexpression: Int4Value,
    regex_profile_supplied: bool,
    regex_profile_ranges: Vec<usize>,
    regex_profile_cases: Vec<usize>,
) -> Int4Value {
    regex_position_value(
        subject,
        pattern,
        starting,
        occurrence,
        end_option,
        flags,
        subexpression,
        regex_profile_supplied,
        regex_profile_ranges,
        regex_profile_cases,
    )
}
