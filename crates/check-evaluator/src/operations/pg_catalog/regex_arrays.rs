struct RegexArraySource {
    characters: Vec<char>,
}

fn regex_array_field(source: &RegexArraySource, start: usize, end: usize) -> ArrayElement {
    let mut text = String::new();
    let mut position = start;
    while position < end {
        text.push(source.characters[position]);
        position += 1;
    }
    array_element_from_text(TextValue::Value(text))
}

// Every match of a pattern, under C ctype rules or under the declared character profile.
fn regex_array_matches(
    pattern: &str,
    subject: &str,
    options: RegexOptions,
    profile_supplied: bool,
    profile_ranges: Vec<usize>,
    profile_cases: Vec<usize>,
) -> MatchListOutcome {
    if profile_supplied == false {
        return find_all(pattern, subject, 0, options);
    };
    find_all_profile(
        pattern,
        subject,
        0,
        options,
        make_regex_character_profile(profile_ranges, profile_cases),
    )
}

// The groups of a pattern's first match, under C ctype rules or under the declared profile.
fn regex_array_captures(
    pattern: &str,
    subject: &str,
    options: RegexOptions,
    profile_supplied: bool,
    profile_ranges: Vec<usize>,
    profile_cases: Vec<usize>,
) -> CaptureOutcome {
    if profile_supplied == false {
        return captures(pattern, subject, 0, options);
    };
    captures_profile(
        pattern,
        subject,
        0,
        options,
        make_regex_character_profile(profile_ranges, profile_cases),
    )
}

fn regex_array_value(
    subject: TextValue,
    pattern: TextValue,
    flags: TextValue,
    split: bool,
    c_collation: bool,
    profile_supplied: bool,
    profile_ranges: Vec<usize>,
    profile_cases: Vec<usize>,
) -> ArrayValue {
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
        return ArrayValue::Error(error);
    };
    if let TextValue::Error(error) = pattern {
        return ArrayValue::Error(error);
    };
    if let TextValue::Error(error) = flags {
        return ArrayValue::Error(error);
    };
    if subject == TextValue::Null || pattern == TextValue::Null || flags == TextValue::Null {
        return ArrayValue::Null;
    };
    if let TextValue::Value(source) = subject {
        if let TextValue::Value(expression) = pattern {
            if let TextValue::Value(options) = flags {
                let configuration = parse_regex_flags(options.as_str());
                if configuration.valid == false {
                    return ArrayValue::Error(regex_invalid_option_error(configuration.invalid_flag));
                };
                if configuration.global {
                    if split {
                        return ArrayValue::Error(make_sql_error_message(
                            REGEX_PARAMETER_ERROR,
                            "regexp_split_to_array() does not support the \"global\" option",
                        ));
                    };
                    return ArrayValue::Error(make_sql_error_message(
                        REGEX_PARAMETER_ERROR,
                        "regexp_match() does not support the \"global\" option",
                    ));
                };
                if c_collation == false && profile_supplied == false {
                    return array_unresolved(resolution_context(unresolved_flavor));
                };
                let characters = RegexArraySource {
                    characters: source.chars().collect(),
                };
                let mut output = make_array_arguments("pg_catalog.text", 8);
                let mut count: i32 = 0;
                if split {
                    let result = regex_array_matches(
                        expression.as_str(),
                        source.as_str(),
                        configuration.options,
                        profile_supplied,
                        profile_ranges,
                        profile_cases,
                    );
                    if let MatchListOutcome::InvalidPattern = result {
                        return ArrayValue::Error(make_sql_error(SQLSTATE_INVALID_REGEX));
                    };
                    if let MatchListOutcome::Matches(matches) = result {
                        let mut previous_end: usize = 0;
                        let mut field_start: usize = 0;
                        let mut position: usize = 0;
                        while position < matches.len() {
                            let span = matches[position];
                            if span.start < characters.characters.len() && span.end > previous_end {
                                let field = regex_array_field(&characters, field_start, span.start);
                                output = append_array_argument(output, field);
                                count = count + 1;
                                field_start = span.end;
                            };
                            previous_end = span.end;
                            position += 1;
                        }
                        let last = regex_array_field(
                            &characters,
                            field_start,
                            characters.characters.len(),
                        );
                        output = append_array_argument(output, last);
                        return array_string_finish(output, count + 1);
                    };
                } else {
                    let result = regex_array_captures(
                        expression.as_str(),
                        source.as_str(),
                        configuration.options,
                        profile_supplied,
                        profile_ranges,
                        profile_cases,
                    );
                    if let CaptureOutcome::InvalidPattern = result {
                        return ArrayValue::Error(make_sql_error(SQLSTATE_INVALID_REGEX));
                    };
                    if let CaptureOutcome::NoMatch = result {
                        return ArrayValue::Null;
                    };
                    if let CaptureOutcome::Found(groups) = result {
                        let mut position: usize = 0;
                        if groups.len() > 1 {
                            position = 1;
                        };
                        while position < groups.len() {
                            let span = groups[position];
                            let mut field = ArrayElement::Null;
                            if span.matched {
                                field = regex_array_field(&characters, span.start, span.end);
                            };
                            output = append_array_argument(output, field);
                            count = count + 1;
                            position += 1;
                        }
                        return array_string_finish(output, count);
                    };
                };
            };
        };
    };
    array_unresolved(unresolved_flavor)
}

// Each function below has a second entry point that classifies characters by the declared
// character profile of a libc ctype other than C, which it then takes in place of the C ctype.
pub fn sql__pg_catalog__regexp_match__v82p(
    subject: TextValue,
    pattern: TextValue,
    c_collation: bool,
) -> ArrayValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__regexp_match__v82p(
        subject,
        pattern,
        c_collation,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__regexp_match__v82p(
    subject: TextValue,
    pattern: TextValue,
    c_collation: bool,
    regex_profile_supplied: bool,
    regex_profile_ranges: Vec<usize>,
    regex_profile_cases: Vec<usize>,
) -> ArrayValue {
    regex_array_value(
        subject,
        pattern,
        make_text_value(""),
        false,
        c_collation,
        regex_profile_supplied,
        regex_profile_ranges,
        regex_profile_cases,
    )
}

pub fn sql__pg_catalog__regexp_match__816h(
    subject: TextValue,
    pattern: TextValue,
    flags: TextValue,
    c_collation: bool,
) -> ArrayValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__regexp_match__816h(
        subject,
        pattern,
        flags,
        c_collation,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__regexp_match__816h(
    subject: TextValue,
    pattern: TextValue,
    flags: TextValue,
    c_collation: bool,
    regex_profile_supplied: bool,
    regex_profile_ranges: Vec<usize>,
    regex_profile_cases: Vec<usize>,
) -> ArrayValue {
    regex_array_value(
        subject,
        pattern,
        flags,
        false,
        c_collation,
        regex_profile_supplied,
        regex_profile_ranges,
        regex_profile_cases,
    )
}

pub fn sql__pg_catalog__regexp_split_to_array__b4o9(
    subject: TextValue,
    pattern: TextValue,
    c_collation: bool,
) -> ArrayValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__regexp_split_to_array__b4o9(
        subject,
        pattern,
        c_collation,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__regexp_split_to_array__b4o9(
    subject: TextValue,
    pattern: TextValue,
    c_collation: bool,
    regex_profile_supplied: bool,
    regex_profile_ranges: Vec<usize>,
    regex_profile_cases: Vec<usize>,
) -> ArrayValue {
    regex_array_value(
        subject,
        pattern,
        make_text_value(""),
        true,
        c_collation,
        regex_profile_supplied,
        regex_profile_ranges,
        regex_profile_cases,
    )
}

pub fn sql__pg_catalog__regexp_split_to_array__pmgu(
    subject: TextValue,
    pattern: TextValue,
    flags: TextValue,
    c_collation: bool,
) -> ArrayValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__regexp_split_to_array__pmgu(
        subject,
        pattern,
        flags,
        c_collation,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__regexp_split_to_array__pmgu(
    subject: TextValue,
    pattern: TextValue,
    flags: TextValue,
    c_collation: bool,
    regex_profile_supplied: bool,
    regex_profile_ranges: Vec<usize>,
    regex_profile_cases: Vec<usize>,
) -> ArrayValue {
    regex_array_value(
        subject,
        pattern,
        flags,
        true,
        c_collation,
        regex_profile_supplied,
        regex_profile_ranges,
        regex_profile_cases,
    )
}
