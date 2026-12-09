const INVALID_TIMEZONE_NAME: u32 = 3452619;

struct TimezoneText {
    chars: Vec<char>,
}

struct TimezoneNumber {
    next: usize,
    value: i32,
    valid: bool,
}

fn timezone_digit(value: char) -> i32 {
    if value == '0' {
        return 0;
    }
    if value == '1' {
        return 1;
    }
    if value == '2' {
        return 2;
    }
    if value == '3' {
        return 3;
    }
    if value == '4' {
        return 4;
    }
    if value == '5' {
        return 5;
    }
    if value == '6' {
        return 6;
    }
    if value == '7' {
        return 7;
    }
    if value == '8' {
        return 8;
    }
    if value == '9' {
        return 9;
    }
    -1
}

fn read_timezone_number(text: &TimezoneText, start: usize, maximum: i32) -> TimezoneNumber {
    let mut index = start;
    let mut value: i32 = 0;
    let mut valid = false;
    while index < text.chars.len() && timezone_digit(text.chars[index]) >= 0 {
        valid = true;
        value = value * 10 + timezone_digit(text.chars[index]);
        if value > maximum {
            return TimezoneNumber {
                next: index,
                value: 0,
                valid: false,
            };
        }
        index += 1;
    }
    TimezoneNumber {
        next: index,
        value: value,
        valid: valid,
    }
}

// Text that is not a numeric offset is a zone name, which the server's zone database resolves.
fn timezone_fixed_offset(name: &str) -> Int4Value {
    let unresolved_flavor: i32 = 0;
    let chars: Vec<char> = name.chars().collect();
    if chars.len() > 128 {
        return int4_unresolved(resolution_context(unresolved_flavor));
    }
    let text = TimezoneText { chars: chars };
    let mut index = 0;
    if text.chars.len() >= 3 {
        let utc = text.chars[0].to_ascii_lowercase() == 'u'
            && text.chars[1].to_ascii_lowercase() == 't'
            && text.chars[2].to_ascii_lowercase() == 'c';
        let gmt = text.chars[0].to_ascii_lowercase() == 'g'
            && text.chars[1].to_ascii_lowercase() == 'm'
            && text.chars[2].to_ascii_lowercase() == 't';
        if utc || gmt {
            index = 3;
            if index == text.chars.len() {
                return Int4Value::Value(0);
            }
        }
    }
    if index < text.chars.len()
        && timezone_digit(text.chars[index]) < 0
        && text.chars[index] != '+'
        && text.chars[index] != '-'
    {
        return int4_unresolved(resolution_context(unresolved_flavor));
    }
    let mut scan = index;
    while scan < text.chars.len() {
        let character = text.chars[scan];
        if timezone_digit(character) < 0 && character != '+' && character != '-' && character != ':'
        {
            return int4_unresolved(resolution_context(unresolved_flavor));
        }
        scan += 1;
    }
    let mut sign: i32 = 1;
    if index < text.chars.len() && (text.chars[index] == '+' || text.chars[index] == '-') {
        if text.chars[index] == '-' {
            sign = -1;
        }
        index += 1;
    }
    let hour = read_timezone_number(&text, index, 167);
    if hour.valid == false {
        return Int4Value::Error(sql_error_with_text(
            INVALID_TIMEZONE_NAME,
            "time zone \"",
            name,
            "\" not recognized",
        ));
    }
    index = hour.next;
    let mut minute: i32 = 0;
    let mut second: i32 = 0;
    if index < text.chars.len() && text.chars[index] == ':' {
        index += 1;
        let number = read_timezone_number(&text, index, 59);
        if number.valid == false {
            return Int4Value::Error(sql_error_with_text(
            INVALID_TIMEZONE_NAME,
            "time zone \"",
            name,
            "\" not recognized",
        ));
        }
        minute = number.value;
        index = number.next;
        if index < text.chars.len() && text.chars[index] == ':' {
            index += 1;
            let number = read_timezone_number(&text, index, 60);
            if number.valid == false {
                return Int4Value::Error(sql_error_with_text(
            INVALID_TIMEZONE_NAME,
            "time zone \"",
            name,
            "\" not recognized",
        ));
            }
            second = number.value;
            index = number.next;
        }
    }
    if index < text.chars.len() {
        return int4_unresolved(resolution_context(unresolved_flavor));
    }
    // POSIX signs measure seconds west of UTC, unlike timestamp literal offsets.
    Int4Value::Value(sign * (hour.value * 3600 + minute * 60 + second))
}

fn timezone_forced_type(entry: usize, spelling: &str) -> Int4Value {
    if ZONE_TYPE_VISIBLE[entry] != 0
        && ZONE_ABBREVIATIONS[ZONE_TYPE_ABBREVIATION_IDS[entry]] == spelling
    {
        return make_int4_value(ZONE_TYPE_OFFSET_SECONDS[entry]);
    };
    Int4Value::Null
}

fn timezone_forced_history(zone: usize, spelling: &str, seconds: i64) -> Int4Value {
    let mut left = ZONE_FORCE_STARTS[zone];
    let mut step: usize = 0;
    while step < ZONE_SEARCH_STEPS.len() {
        let candidate = left + ZONE_SEARCH_STEPS[step];
        if candidate <= ZONE_FORCE_ENDS[zone] && ZONE_FORCE_SECONDS[candidate - 1] <= seconds {
            left = candidate;
        };
        step += 1;
    }
    let cutoff = left;
    let mut index = cutoff;
    while index > ZONE_FORCE_STARTS[zone] {
        index = index - 1;
        let found = timezone_forced_type(ZONE_FORCE_TYPE_IDS[index] as usize, spelling);
        if found != Int4Value::Null {
            return found;
        };
    }
    let initial = timezone_forced_type(ZONE_FORCE_INITIAL_TYPES[zone], spelling);
    if initial != Int4Value::Null {
        return initial;
    };
    index = cutoff;
    while index < ZONE_FORCE_ENDS[zone] {
        let found = timezone_forced_type(ZONE_FORCE_TYPE_IDS[index] as usize, spelling);
        if found != Int4Value::Null {
            return found;
        };
        index += 1;
    }
    if ZONE_RECURRING[zone] != 0 {
        index = ZONE_TYPE_ENDS[zone] - 2;
        while index < ZONE_TYPE_ENDS[zone] {
            let found = timezone_forced_type(index, spelling);
            if found != Int4Value::Null {
                return found;
            };
            index += 1;
        }
    };
    Int4Value::Null
}

// An abbreviation's offset through its zone comes from the server's zone history.
fn timezone_forced_offset(name: &str, spelling: &str, microseconds: i64, local: bool) -> Int4Value {
    let unresolved_flavor: i32 = 0;
    let zone = find_zone_name(name, false);
    if zone >= ZONE_NAMES.len() {
        return int4_unresolved(resolution_context(unresolved_flavor));
    };
    let mut probe = microseconds / 1000000i64;
    let mut fallback: i32 = 0;
    if local {
        if microseconds % 1000000i64 < 0i64 {
            probe = probe - 1i64;
        };
        let profile = session_timezone_profile(name, microseconds, true);
        if profile.valid == false {
            return int4_unresolved(resolution_context(unresolved_flavor));
        };
        fallback = profile.seconds;
        probe = probe - (fallback as i64);
    };
    let upper = timezone_lookup_ascii(spelling, true);
    let found = timezone_forced_history(zone, upper.as_str(), probe);
    if found != Int4Value::Null {
        return found;
    };
    if local == false {
        let profile = session_timezone_profile(name, microseconds, false);
        if profile.valid == false {
            let mut local_flavor_233_12: i32 = unresolved_flavor; if let Int4Value::Unknown = found { if local_flavor_233_12 < 1 { local_flavor_233_12 = 1; }; }; if let Int4Value::Unimplemented = found { local_flavor_233_12 = 2; }; return int4_unresolved(resolution_context(local_flavor_233_12));
        };
        let projected = microseconds + (profile.seconds as i64) * 1000000i64;
        let adjusted = session_timezone_profile(name, projected, true);
        if adjusted.valid == false {
            let mut local_flavor_238_12: i32 = unresolved_flavor; if let Int4Value::Unknown = found { if local_flavor_238_12 < 1 { local_flavor_238_12 = 1; }; }; if let Int4Value::Unimplemented = found { local_flavor_238_12 = 2; }; return int4_unresolved(resolution_context(local_flavor_238_12));
        };
        fallback = adjusted.seconds;
    };
    make_int4_value(fallback)
}

pub fn sql__pg_catalog__timezone__9nbk(
    zone: TextValue,
    value: TimestampValue,
    session: &str,
    limit: i32,
    utf8: bool,
    default_profile: bool,
) -> TimestamptzValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = zone { unresolved_flavor = 1; };
    if let TextValue::NonNull = zone { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TimestampValue::Unknown = value { unresolved_flavor = 1; };
    if let TextValue::Unimplemented = zone { unresolved_flavor = 2; };
    if let TimestampValue::Unimplemented = value { unresolved_flavor = 2; };
    if let TextValue::Error(error) = zone {
        return TimestamptzValue::Error(error);
    };
    if let TimestampValue::Error(error) = value {
        return TimestamptzValue::Error(error);
    };
    let mut condition_flavor_264_4: i32 = unresolved_flavor; if let TextValue::Unknown = zone { if condition_flavor_264_4 < 1 { condition_flavor_264_4 = 1; }; }; if let TextValue::Unimplemented = zone { condition_flavor_264_4 = 2; }; if let TimestampValue::Unknown = value { if condition_flavor_264_4 < 1 { condition_flavor_264_4 = 1; }; }; if let TimestampValue::Unimplemented = value { condition_flavor_264_4 = 2; }; if (zone == TextValue::Unknown || zone == TextValue::Unimplemented) || (value == TimestampValue::Unknown || value == TimestampValue::Unimplemented) {
        return timestamptz_unresolved(condition_flavor_264_4);
    };
    if zone == TextValue::Null || value == TimestampValue::Null {
        return TimestamptzValue::Null;
    };
    if let TimestampValue::Value(microseconds) = value {
        if microseconds == -9223372036854775808i64 || microseconds == 9223372036854775807i64 {
            return TimestamptzValue::Value(microseconds);
        };
        let selected = timezone_lookup_classify(zone, session, limit, utf8, default_profile);
        let selected_profile = selected.profile;
        if let TextValue::Error(error) = selected_profile {
            return TimestamptzValue::Error(error);
        };
        if let TextValue::Value(name) = selected_profile {
            let mut seconds = selected.seconds;
            if selected.kind != 1 {
                if microseconds < -211813488000000000i64 {
                    return TimestamptzValue::Error(make_sql_error_message(CLOCK_RANGE, "timestamp out of range"));
                };
                if selected.kind == 2 {
                    let forced = timezone_forced_offset(
                        name.as_str(),
                        selected.spelling.as_str(),
                        microseconds,
                        true,
                    );
                    if let Int4Value::Error(error) = forced {
                        return TimestamptzValue::Error(error);
                    };
                    let mut forced_flavor: i32 = unresolved_flavor;
                    if let Int4Value::Unknown = forced { if forced_flavor < 1 { forced_flavor = 1; }; };
                    if let Int4Value::Unimplemented = forced { forced_flavor = 2; };
                    let mut known = false;
                    if let Int4Value::Value(offset) = forced {
                        seconds = offset;
                        known = true;
                    };
                    if known == false {
                        return timestamptz_unresolved(forced_flavor);
                    };
                } else {
                    let profile = session_timezone_profile(name.as_str(), microseconds, true);
                    if profile.valid == false {
                        return timestamptz_unresolved(resolution_context(unresolved_flavor));
                    };
                    seconds = profile.seconds;
                };
            };
            return make_timestamptz_value(microseconds - (seconds as i64) * 1000000i64);
        };
    };
    timestamptz_unresolved(resolution_context(unresolved_flavor))
}

pub fn sql__pg_catalog__timezone__blof(
    zone: TextValue,
    value: TimestamptzValue,
    session: &str,
    limit: i32,
    utf8: bool,
    default_profile: bool,
) -> TimestampValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = zone { unresolved_flavor = 1; };
    if let TextValue::NonNull = zone { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TimestamptzValue::Unknown = value { unresolved_flavor = 1; };
    if let TextValue::Unimplemented = zone { unresolved_flavor = 2; };
    if let TimestamptzValue::Unimplemented = value { unresolved_flavor = 2; };
    if let TextValue::Error(error) = zone {
        return TimestampValue::Error(error);
    };
    if let TimestamptzValue::Error(error) = value {
        return TimestampValue::Error(error);
    };
    let mut condition_flavor_336_4: i32 = unresolved_flavor; if let TextValue::Unknown = zone { if condition_flavor_336_4 < 1 { condition_flavor_336_4 = 1; }; }; if let TextValue::Unimplemented = zone { condition_flavor_336_4 = 2; }; if let TimestamptzValue::Unknown = value { if condition_flavor_336_4 < 1 { condition_flavor_336_4 = 1; }; }; if let TimestamptzValue::Unimplemented = value { condition_flavor_336_4 = 2; }; if (zone == TextValue::Unknown || zone == TextValue::Unimplemented) || (value == TimestamptzValue::Unknown || value == TimestamptzValue::Unimplemented) {
        return timestamp_unresolved(condition_flavor_336_4);
    };
    if zone == TextValue::Null || value == TimestamptzValue::Null {
        return TimestampValue::Null;
    };
    if let TimestamptzValue::Value(microseconds) = value {
        if microseconds == -9223372036854775808i64 || microseconds == 9223372036854775807i64 {
            return TimestampValue::Value(microseconds);
        };
        let selected = timezone_lookup_classify(zone, session, limit, utf8, default_profile);
        let selected_profile = selected.profile;
        if let TextValue::Error(error) = selected_profile {
            return TimestampValue::Error(error);
        };
        if let TextValue::Value(name) = selected_profile {
            let mut seconds = selected.seconds;
            if selected.kind == 2 {
                let forced = timezone_forced_offset(
                    name.as_str(),
                    selected.spelling.as_str(),
                    microseconds,
                    false,
                );
                if let Int4Value::Error(error) = forced {
                    return TimestampValue::Error(error);
                };
                let mut forced_flavor: i32 = unresolved_flavor;
                if let Int4Value::Unknown = forced { if forced_flavor < 1 { forced_flavor = 1; }; };
                if let Int4Value::Unimplemented = forced { forced_flavor = 2; };
                let mut known = false;
                if let Int4Value::Value(offset) = forced {
                    seconds = offset;
                    known = true;
                };
                if known == false {
                    return timestamp_unresolved(forced_flavor);
                };
            } else if selected.kind == 0 {
                let profile = session_timezone_profile(name.as_str(), microseconds, false);
                if profile.valid == false {
                    return timestamp_unresolved(resolution_context(unresolved_flavor));
                };
                seconds = profile.seconds;
            };
            return make_timestamp_value(microseconds + (seconds as i64) * 1000000i64);
        };
    };
    timestamp_unresolved(resolution_context(unresolved_flavor))
}

fn timezone_forced_fixed_offset(name: &str, spelling: &str) -> Int4Value {
    let unresolved_flavor: i32 = 0;
    let zone = find_zone_name(name, false);
    if zone >= ZONE_NAMES.len() {
        return int4_unresolved(resolution_context(unresolved_flavor));
    };
    let upper = timezone_lookup_ascii(spelling, true);
    let mut fixed = timezone_forced_type(ZONE_FORCE_INITIAL_TYPES[zone], upper.as_str());
    let mut index = ZONE_FORCE_STARTS[zone];
    while index < ZONE_FORCE_ENDS[zone] {
        let found = timezone_forced_type(ZONE_FORCE_TYPE_IDS[index] as usize, upper.as_str());
        if found != Int4Value::Null {
            if fixed != Int4Value::Null && fixed != found {
                return int4_unresolved(resolution_context(unresolved_flavor));
            };
            fixed = found;
        };
        index += 1;
    }
    if ZONE_RECURRING[zone] != 0 {
        index = ZONE_TYPE_ENDS[zone] - 2;
        while index < ZONE_TYPE_ENDS[zone] {
            let found = timezone_forced_type(index, upper.as_str());
            if found != Int4Value::Null {
                if fixed != Int4Value::Null && fixed != found {
                    return int4_unresolved(resolution_context(unresolved_flavor));
                };
                fixed = found;
            };
            index += 1;
        }
    };
    if fixed == Int4Value::Null {
        return session_timezone_fixed_offset(name);
    };
    fixed
}

pub fn sql__pg_catalog__timezone__nsm6(
    zone: TextValue,
    value: TimetzValue,
    session: &str,
    limit: i32,
    utf8: bool,
    default_profile: bool,
) -> TimetzValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = zone { unresolved_flavor = 1; };
    if let TextValue::NonNull = zone { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TimetzValue::Unknown = value { unresolved_flavor = 1; };
    if let TextValue::Unimplemented = zone { unresolved_flavor = 2; };
    if let TimetzValue::Unimplemented = value { unresolved_flavor = 2; };
    if let TextValue::Error(error) = zone {
        return TimetzValue::Error(error);
    };
    if let TimetzValue::Error(error) = value {
        return TimetzValue::Error(error);
    };
    let mut condition_flavor_441_4: i32 = unresolved_flavor; if let TextValue::Unknown = zone { if condition_flavor_441_4 < 1 { condition_flavor_441_4 = 1; }; }; if let TextValue::Unimplemented = zone { condition_flavor_441_4 = 2; }; if let TimetzValue::Unknown = value { if condition_flavor_441_4 < 1 { condition_flavor_441_4 = 1; }; }; if let TimetzValue::Unimplemented = value { condition_flavor_441_4 = 2; }; if (zone == TextValue::Unknown || zone == TextValue::Unimplemented) || (value == TimetzValue::Unknown || value == TimetzValue::Unimplemented) {
        return timetz_unresolved(condition_flavor_441_4);
    };
    if zone == TextValue::Null || value == TimetzValue::Null {
        return TimetzValue::Null;
    };
    let selected = timezone_lookup_classify(zone, session, limit, utf8, default_profile);
    let selected_profile = selected.profile;
    if let TextValue::Error(error) = selected_profile {
        return TimetzValue::Error(error);
    };
    if let TextValue::Value(name) = selected_profile {
        let mut offset = make_int4_value(selected.seconds);
        if selected.kind == 2 {
            offset = timezone_forced_fixed_offset(name.as_str(), selected.spelling.as_str());
        } else if selected.kind == 0 {
            offset = session_timezone_fixed_offset(name.as_str());
        };
        if let Int4Value::Value(seconds) = offset {
            return sql__pg_catalog__timezone__5q6e(
                IntervalValue::Value(IntervalPayload {
                    months: 0,
                    days: 0,
                    time: (seconds as i64) * 1000000i64,
                }),
                value,
            );
        };
    };
    timetz_unresolved(resolution_context(unresolved_flavor))
}
