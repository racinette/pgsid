fn dt_same_prefix(label: &str, requested: &str) -> bool {
    let left: Vec<char> = label.chars().collect();
    let right: Vec<char> = requested.chars().collect();
    if left.len() < 10 || right.len() < 10 {
        return false;
    };
    let mut index: usize = 0;
    while index < 10 {
        if left[index] != right[index] {
            return false;
        };
        index = index + 1;
    }
    true
}

// TimeZoneAbbrevIsKnown in the session zone: state 0 when it is not one there, 1 when it is,
// 2 when the session's zone is not known. A lookup cached under the same first ten characters can
// answer for another abbreviation, so a long one that shares them with another is not known.
fn dt_session_abbrev(token: &str, session: &str) -> DtAbbrev {
    let undecided = dt_make_abbrev(2, DT_UNKNOWN_FIELD, 0, 0, false);
    if session == "" {
        return undecided;
    };
    let zone = find_zone_name(session, false);
    let mut count: usize = 2;
    if zone < ZONE_NAMES.len() {
        count = ZONE_TYPE_ENDS[zone] - ZONE_TYPE_STARTS[zone];
    } else {
        let profile = session_timezone_profile(session, 0i64, false);
        if profile.valid == false {
            return undecided;
        };
    };
    let requested = timezone_lookup_ascii(token, true);
    let mut found = false;
    let mut fixed = true;
    let mut seconds: i32 = 0;
    let mut daylight: i32 = 0;
    let mut cursor: usize = 0;
    while cursor < count {
        let candidate = timezone_lookup_candidate(session, zone, cursor);
        if candidate.valid {
            if candidate.label == requested {
                if found == false {
                    seconds = candidate.seconds;
                    daylight = candidate.daylight;
                    found = true;
                } else if seconds != candidate.seconds || daylight != candidate.daylight {
                    fixed = false;
                };
            } else if dt_same_prefix(candidate.label.as_str(), requested.as_str()) {
                return undecided;
            };
        };
        cursor = cursor + 1;
    }
    if found == false {
        return dt_make_abbrev(0, DT_UNKNOWN_FIELD, 0, 0, true);
    };
    if fixed == false {
        return dt_make_abbrev(1, DT_DYNTZ, 0, -1, true);
    };
    if daylight != 0 {
        return dt_make_abbrev(1, DT_DTZ, seconds, 0, true);
    };
    dt_make_abbrev(1, DT_TZ, seconds, 0, true)
}

// The abbreviation table: state 0 when the word is not in it, 1 when it is, 2 when the table is
// not known. A dynamic abbreviation names the table's zone by its entry.
fn dt_table_abbrev(token: &str, abbreviations: bool) -> DtAbbrev {
    if abbreviations == false {
        return dt_make_abbrev(2, DT_UNKNOWN_FIELD, 0, 0, false);
    };
    let mut index: usize = 0;
    while index < ZONE_DEFAULT_ABBREVIATION_NAMES.len() {
        if dt_token_matches(token, ZONE_DEFAULT_ABBREVIATION_NAMES[index]) {
            if timezone_lookup_length(ZONE_DEFAULT_ABBREVIATION_ZONES[index]) > 0 {
                let known =
                    find_zone_name(ZONE_DEFAULT_ABBREVIATION_ZONES[index], false) < ZONE_NAMES.len();
                return dt_make_abbrev(1, DT_DYNTZ, 0, index as i32, known);
            };
            let mut kind = DT_TZ;
            if ZONE_DEFAULT_ABBREVIATION_DAYLIGHT[index] != 0 {
                kind = DT_DTZ;
            };
            return dt_make_abbrev(1, kind, ZONE_DEFAULT_ABBREVIATION_SECONDS[index], 0, true);
        };
        index = index + 1;
    }
    dt_make_abbrev(0, DT_UNKNOWN_FIELD, 0, 0, true)
}

fn dt_zone_fixed(name: &str) -> DtFixed {
    let zone = find_zone_name(name, false);
    if zone < ZONE_NAMES.len() {
        let start = ZONE_TYPE_STARTS[zone];
        let end = ZONE_TYPE_ENDS[zone];
        let mut index = start + 1;
        while index < end {
            if ZONE_TYPE_OFFSET_SECONDS[index] != ZONE_TYPE_OFFSET_SECONDS[start] {
                return DtFixed {
                    state: 0,
                    seconds: 0,
                };
            };
            index = index + 1;
        }
        let mut seconds: i32 = 0;
        if start < end {
            seconds = ZONE_TYPE_OFFSET_SECONDS[start];
        };
        return DtFixed {
            state: 1,
            seconds: seconds,
        };
    };
    dt_rule_fixed(timezone_lookup_ascii(name, true).as_str())
}

// pg_tzset with the zone tables, whose zones are taken as the database's own. The zone database
// adds names only of the Area/Location form, so a database may have a zone the tables lack only
// under a name with a slash.
fn dt_zone_set(name: &str) -> i32 {
    if find_zone_name(name, false) < ZONE_NAMES.len() {
        return 1;
    };
    dt_zone_set_rules(name)
}

// The offset, in seconds west, that DetermineTimeZoneOffset or DetermineTimeZoneAbbrevOffset gives
// at the decoded local time: state 0 known, 2 the database's, 3 not computed.
fn dt_zone_offset(text: &DtText, decoded: DtDecoded, session: &str) -> DtOutcome {
    if decoded.zone == 0 {
        if decoded.tz_known {
            return dt_value(decoded.tz as i64);
        };
        return dt_outcome_undecided();
    };
    if dt_valid_julian(decoded.year, decoded.mon) == false {
        return dt_value(0i64);
    };
    let local = dt_local_seconds(decoded);
    if local.state != 0 {
        return dt_outcome_unimplemented();
    };
    let mut name = session.to_owned();
    if decoded.zone == 2 {
        if decoded.zone_rules == false {
            return dt_outcome_undecided();
        };
        let field = text.fields[decoded.zone_field];
        name = dt_field_string(text, field.start, field.end);
    } else if decoded.zone == 3 {
        if decoded.zone_rules == false || decoded.zone_source == -2 {
            return dt_outcome_undecided();
        };
        if decoded.zone_source >= 0 {
            name = ZONE_DEFAULT_ABBREVIATION_ZONES[usize::try_from(decoded.zone_source).unwrap_or(0)]
                .to_owned();
        };
        if name == "" {
            return dt_outcome_undecided();
        };
        let field = text.fields[decoded.zone_field];
        let token = dt_field_string(text, field.start, field.end);
        let east = timezone_forced_offset(name.as_str(), token.as_str(), local.micros, true);
        if let Int4Value::Value(seconds) = east {
            return dt_value(0i64 - (seconds as i64));
        };
        return dt_outcome_undecided();
    };
    if name == "" {
        return dt_outcome_undecided();
    };
    let profile = session_timezone_profile(name.as_str(), local.micros, true);
    if profile.valid {
        return dt_value(0i64 - (profile.seconds as i64));
    };
    dt_outcome_undecided()
}

// What the zone tables, the session zone and the abbreviation table make of each field.
fn dt_zones_linked(text: &DtText, session: &str, abbreviations: bool) -> DtZones {
    let mut fields: Vec<DtFieldZone> = Vec::new();
    let mut index: usize = 0;
    while index < text.fields.len() {
        let field = text.fields[index];
        if dt_field_named(text, field) {
            let name = dt_field_string(text, field.start, field.end);
            let set = dt_zone_set(name.as_str());
            let mut fixed: i32 = 2;
            let mut seconds: i32 = 0;
            if set == 1 {
                let rules = dt_zone_fixed(name.as_str());
                fixed = rules.state;
                seconds = rules.seconds;
            };
            fields.push(DtFieldZone {
                session: dt_session_abbrev(name.as_str(), session),
                table: dt_table_abbrev(name.as_str(), abbreviations),
                set: set,
                fixed: fixed,
                seconds: seconds,
            });
        } else {
            fields.push(dt_field_zone_unlinked(0));
        };
        index = index + 1;
    }
    DtZones { fields: fields }
}

// The offset the input function applies, in seconds west. A timetz without a date takes the
// session zone's offset at the current date, which only a zone of one offset fixes.
fn dt_offset_linked(text: &DtText, kind: i32, decoded: DtDecoded, session: &str) -> DtOutcome {
    if kind == 4 && decoded.has_date == false && (decoded.zone == 1 || decoded.zone == 3) {
        if decoded.zone == 1 && session != "" {
            let fixed = session_timezone_fixed_offset(session);
            if let Int4Value::Value(seconds) = fixed {
                return dt_value(0i64 - (seconds as i64));
            };
        };
        return dt_outcome_undecided();
    };
    dt_zone_offset(text, decoded, session)
}

// An input function with the zone tables, where the session zone is `session` ("" when not known)
// and the abbreviation table the Default one when `abbreviations`; `failure_only` where the caller
// sees only whether the input fails.
fn dt_read_linked(
    input: &str,
    kind: i32,
    order: i32,
    session: &str,
    abbreviations: bool,
    constant: bool,
    failure_only: bool,
) -> DtOutcome {
    let text = dt_parse(input, dt_buffer(kind));
    if text.error != 0 {
        return dt_error_outcome(text.error);
    };
    let mut zones = dt_zones_linked(&text, session, abbreviations);
    if constant {
        zones = dt_zones_constant(zones);
    };
    let runs = dt_decode_all(&text, kind, order, &zones);
    if runs.state != 0 {
        return dt_outcome_unimplemented();
    };
    let mut agreed = dt_outcome_unimplemented();
    let mut index: usize = 0;
    while index < runs.decoded.len() {
        let decoded = runs.decoded[index];
        let mut offset = dt_outcome_undecided();
        if dt_needs_offset(kind, decoded) {
            offset = dt_offset_linked(&text, kind, decoded, session);
        };
        let outcome = dt_finish(kind, decoded, offset);
        agreed = dt_agree(agreed, outcome, index == 0, failure_only);
        if agreed.state >= 2 {
            return agreed;
        };
        index = index + 1;
    }
    agreed
}

// Date and time input, given the session's date order (0 when it is not known), its zone ("" when
// it is not known) and whether its abbreviation table is the Default one. Where the caller sees only
// whether the input fails, `failure_only` lets readings that fail with different SQLSTATEs agree.
pub fn date_from_text_zone(
    input: TextValue,
    date_order: i32,
    zone: &str,
    abbreviations: bool,
    failure_only: bool,
) -> DateValue {
    let flavor = dt_input_flavor(input.clone());
    if let TextValue::Error(error) = input {
        return DateValue::Error(error);
    };
    if input == TextValue::Null {
        return DateValue::Null;
    };
    if let TextValue::Value(text) = input {
        return dt_date_value(dt_read_linked(text.as_str(), 0, date_order, zone, abbreviations, false, failure_only), text.as_str());
    };
    date_unresolved(flavor)
}

pub fn timestamp_from_text_zone(
    input: TextValue,
    date_order: i32,
    zone: &str,
    abbreviations: bool,
    failure_only: bool,
) -> TimestampValue {
    let flavor = dt_input_flavor(input.clone());
    if let TextValue::Error(error) = input {
        return TimestampValue::Error(error);
    };
    if input == TextValue::Null {
        return TimestampValue::Null;
    };
    if let TextValue::Value(text) = input {
        return dt_timestamp_value(dt_read_linked(text.as_str(), 1, date_order, zone, abbreviations, false, failure_only), text.as_str());
    };
    timestamp_unresolved(flavor)
}

pub fn timestamptz_from_text_zone(
    input: TextValue,
    date_order: i32,
    abbreviations: bool,
    failure_only: bool,
) -> TimestamptzValue {
    timestamptz_from_text_context(input, "", date_order, abbreviations, -1, true, failure_only)
}

pub fn time_from_text_zone(
    input: TextValue,
    date_order: i32,
    zone: &str,
    abbreviations: bool,
    failure_only: bool,
) -> TimeValue {
    let flavor = dt_input_flavor(input.clone());
    if let TextValue::Error(error) = input {
        return TimeValue::Error(error);
    };
    if input == TextValue::Null {
        return TimeValue::Null;
    };
    if let TextValue::Value(text) = input {
        return dt_time_value(dt_read_linked(text.as_str(), 3, date_order, zone, abbreviations, false, failure_only), text.as_str());
    };
    time_unresolved(flavor)
}

pub fn timetz_from_text_zone(
    input: TextValue,
    date_order: i32,
    abbreviations: bool,
    failure_only: bool,
) -> TimetzValue {
    timetz_from_text_context(input, "", date_order, abbreviations, failure_only)
}

// Where the session zone is known too, and whether its abbreviation table is the Default one.
pub fn timestamptz_from_text_context(
    input: TextValue,
    zone: &str,
    date_order: i32,
    abbreviations: bool,
    _limit: i32,
    _utf8: bool,
    failure_only: bool,
) -> TimestamptzValue {
    let flavor = dt_input_flavor(input.clone());
    if let TextValue::Error(error) = input {
        return TimestamptzValue::Error(error);
    };
    if input == TextValue::Null {
        return TimestamptzValue::Null;
    };
    if let TextValue::Value(text) = input {
        return dt_timestamptz_value(dt_read_linked(text.as_str(), 2, date_order, zone, abbreviations, false, failure_only), text.as_str());
    };
    timestamptz_unresolved(flavor)
}

pub fn timetz_from_text_context(
    input: TextValue,
    zone: &str,
    date_order: i32,
    abbreviations: bool,
    failure_only: bool,
) -> TimetzValue {
    let flavor = dt_input_flavor(input.clone());
    if let TextValue::Error(error) = input {
        return TimetzValue::Error(error);
    };
    if input == TextValue::Null {
        return TimetzValue::Null;
    };
    if let TextValue::Value(text) = input {
        return dt_timetz_value(dt_read_linked(text.as_str(), 4, date_order, zone, abbreviations, false, failure_only), text.as_str());
    };
    timetz_unresolved(flavor)
}

// The text of a constant with the zone tables, given the session's date order (0 when it is not
// known) and zone ("" when it is not known).
pub fn date_from_constant_text_zone(input: TextValue, date_order: i32, zone: &str) -> DateValue {
    let flavor = dt_input_flavor(input.clone());
    if let TextValue::Error(error) = input {
        return DateValue::Error(error);
    };
    if input == TextValue::Null {
        return DateValue::Null;
    };
    if let TextValue::Value(text) = input {
        return dt_date_value(dt_read_linked(text.as_str(), 0, date_order, zone, false, true, false), text.as_str());
    };
    date_unresolved(flavor)
}

pub fn timestamp_from_constant_text_zone(input: TextValue, date_order: i32, zone: &str) -> TimestampValue {
    let flavor = dt_input_flavor(input.clone());
    if let TextValue::Error(error) = input {
        return TimestampValue::Error(error);
    };
    if input == TextValue::Null {
        return TimestampValue::Null;
    };
    if let TextValue::Value(text) = input {
        return dt_timestamp_value(dt_read_linked(text.as_str(), 1, date_order, zone, false, true, false), text.as_str());
    };
    timestamp_unresolved(flavor)
}

pub fn timestamptz_from_constant_text_zone(input: TextValue, date_order: i32, zone: &str) -> TimestamptzValue {
    let flavor = dt_input_flavor(input.clone());
    if let TextValue::Error(error) = input {
        return TimestamptzValue::Error(error);
    };
    if input == TextValue::Null {
        return TimestamptzValue::Null;
    };
    if let TextValue::Value(text) = input {
        return dt_timestamptz_value(dt_read_linked(text.as_str(), 2, date_order, zone, false, true, false), text.as_str());
    };
    timestamptz_unresolved(flavor)
}

pub fn time_from_constant_text_zone(input: TextValue, zone: &str) -> TimeValue {
    let flavor = dt_input_flavor(input.clone());
    if let TextValue::Error(error) = input {
        return TimeValue::Error(error);
    };
    if input == TextValue::Null {
        return TimeValue::Null;
    };
    if let TextValue::Value(text) = input {
        return dt_time_value(dt_read_linked(text.as_str(), 3, 0, zone, false, true, false), text.as_str());
    };
    time_unresolved(flavor)
}

pub fn timetz_from_constant_text_zone(input: TextValue, zone: &str) -> TimetzValue {
    let flavor = dt_input_flavor(input.clone());
    if let TextValue::Error(error) = input {
        return TimetzValue::Error(error);
    };
    if input == TextValue::Null {
        return TimetzValue::Null;
    };
    if let TextValue::Value(text) = input {
        return dt_timetz_value(dt_read_linked(text.as_str(), 4, 0, zone, false, true, false), text.as_str());
    };
    timetz_unresolved(flavor)
}
