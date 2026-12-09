const JSONPATH_TEMPORAL_ARGUMENT: u32 = 3452653;
const JSONPATH_TEMPORAL_RANGE: u32 = 3452552;
const JSONPATH_TEMPORAL_FEATURE: u32 = 466560;

#[derive(Clone)]
struct JsonpathTemporalValue {
    kind: i32,
    value: i64,
    zone: i32,
    error: u32,
    error_message: String,
    unknown: bool,
    hard: bool,
    flavor: i32,
    abbreviation_token: usize,
}

#[derive(Clone)]
struct JsonpathTemporalSource {
    characters: Vec<char>,
}

#[derive(Clone, Copy)]
struct JsonpathTemporalRead {
    value: i32,
    end: usize,
    width: usize,
    valid: bool,
}

fn jsonpath_temporal_state(
    kind: i32,
    value: i64,
    zone: i32,
    error: u32,
    unknown: bool,
    hard: bool,
    flavor: i32,
) -> JsonpathTemporalValue {
    JsonpathTemporalValue {
        kind: kind,
        value: value,
        zone: zone,
        error: error,
        error_message: String::new(),
        unknown: unknown,
        hard: hard,
        flavor: flavor,
        abbreviation_token: 0,
    }
}

fn jsonpath_temporal_error_state(
    error: u32,
    message: String,
    hard: bool,
) -> JsonpathTemporalValue {
    JsonpathTemporalValue {
        kind: 0,
        value: 0i64,
        zone: 0,
        error: error,
        error_message: message,
        unknown: false,
        hard: hard,
        flavor: 0,
        abbreviation_token: 0,
    }
}

fn jsonpath_temporal_from_error(error: SqlError, hard: bool) -> JsonpathTemporalValue {
    jsonpath_temporal_error_state(error.state, error.message, hard)
}

fn jsonpath_temporal_method_name(method: i32) -> String {
    if method == 104 {
        return "date".to_owned();
    };
    if method == 109 {
        return "time".to_owned();
    };
    if method == 126 {
        return "time_tz".to_owned();
    };
    if method == 130 {
        return "timestamp".to_owned();
    };
    if method == 132 {
        return "timestamp_tz".to_owned();
    };
    "datetime".to_owned()
}

fn jsonpath_temporal_unrecognized(method: i32, raw: &str) -> JsonpathTemporalValue {
    let mut message = jsonpath_temporal_method_name(method);
    message.push_str(" format is not recognized: \"");
    message.push_str(raw);
    message.push('"');
    jsonpath_temporal_error_state(JSONPATH_TEMPORAL_ARGUMENT, message, false)
}

fn jsonpath_temporal_negative_precision(method: i32, precision: i32) -> JsonpathTemporalValue {
    let digits = sql_error_i64_text(precision as i64);
    let mut message = "TIMESTAMP(".to_owned();
    if method == 109 || method == 126 {
        message = "TIME(".to_owned();
    };
    message.push_str(digits.as_str());
    message.push(')');
    if method == 126 || method == 132 {
        message.push_str(" WITH TIME ZONE");
    };
    message.push_str(" precision must not be negative");
    jsonpath_temporal_error_state(3452619, message, true)
}

fn jsonpath_temporal_flavored(input: JsonpathTemporalValue, flavor: i32) -> JsonpathTemporalValue {
    let mut combined = input.flavor;
    if flavor > combined {
        combined = flavor;
    };
    JsonpathTemporalValue {
        kind: input.kind,
        value: input.value,
        zone: input.zone,
        error: input.error,
        error_message: input.error_message,
        unknown: input.unknown,
        hard: input.hard,
        flavor: combined,
        abbreviation_token: input.abbreviation_token,
    }
}

fn jsonpath_temporal_invalid() -> JsonpathTemporalValue {
    jsonpath_temporal_state(0, 0i64, 0, JSONPATH_TEMPORAL_ARGUMENT, false, false, 0)
}

fn jsonpath_temporal_number(source: &JsonpathTemporalSource, begin: usize) -> JsonpathTemporalRead {
    let mut position = begin;
    while position < source.characters.len() && numeric_space(source.characters[position]) {
        position += 1;
    }
    let mut negative = false;
    if position < source.characters.len()
        && (source.characters[position] == '+' || source.characters[position] == '-')
    {
        negative = source.characters[position] == '-';
        position += 1;
    };
    let start = position;
    let mut number: i64 = 0i64;
    let mut valid = true;
    while position < source.characters.len()
        && numeric_wire_decimal_digit(source.characters[position]) >= 0
    {
        let digit = numeric_wire_decimal_digit(source.characters[position]) as i64;
        if number > (2147483648i64 - digit) / 10i64 {
            valid = false;
        };
        if valid {
            number = number * 10i64 + digit;
        };
        position += 1;
    }
    if position == start || (negative == false && number > 2147483647i64) {
        valid = false;
    };
    if negative {
        number = 0i64 - number;
    };
    JsonpathTemporalRead {
        value: number as i32,
        end: position,
        width: position - begin,
        valid: valid,
    }
}

fn jsonpath_temporal_letter(character: char) -> bool {
    let code = character as i32;
    (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
}

fn jsonpath_temporal_decode(input: TextValue) -> JsonpathTemporalValue {
    let mut input_flavor: i32 = 2;
    if let TextValue::Unknown = input { input_flavor = 1; };
    if let TextValue::NonNull = input { input_flavor = 1; };
    if let TextValue::Null = input {
        return jsonpath_temporal_state(-1, 0i64, 0, 0, false, false, 0);
    };
    if let TextValue::Error(error) = input {
        return jsonpath_temporal_from_error(error, false);
    };
    if let TextValue::Value(text) = input {
        let source = JsonpathTemporalSource {
            characters: text.chars().collect(),
        };
        let length = source.characters.len();
        let first = jsonpath_temporal_number(&source, 0);
        if first.valid == false || first.end == length {
            return jsonpath_temporal_invalid();
        };
        let mut has_date = false;
        let mut day: i32 = 0;
        let mut position = first.end;
        let mut hour = first.value;
        if source.characters[position] == '-' {
            has_date = true;
            let month = jsonpath_temporal_number(&source, position + 1);
            if month.valid == false || month.end == length || source.characters[month.end] != '-' {
                return jsonpath_temporal_invalid();
            };
            let date = jsonpath_temporal_number(&source, month.end + 1);
            if date.valid == false {
                return jsonpath_temporal_invalid();
            };
            let calendar = jsonpath_template_calendar(
                first.value,
                4,
                0,
                0,
                0,
                0,
                0,
                0,
                month.value,
                date.value,
                0,
                1,
                true,
                text.as_str(),
            );
            let mut valid = false;
            if let Int8Value::Value(number) = calendar {
                day = number as i32;
                valid = true;
            };
            if valid == false {
                return jsonpath_temporal_invalid();
            };
            position = date.end;
            let mut following = position;
            while following < length && numeric_space(source.characters[following]) {
                following += 1;
            }
            if following == length {
                return jsonpath_temporal_state(1, day as i64, 0, 0, false, false, 0);
            };
            if source.characters[position] != ' ' && source.characters[position] != 'T' {
                return jsonpath_temporal_invalid();
            };
            let hours = jsonpath_temporal_number(&source, position + 1);
            if hours.valid == false {
                return jsonpath_temporal_invalid();
            };
            hour = hours.value;
            position = hours.end;
        };
        if position == length || source.characters[position] != ':' {
            return jsonpath_temporal_invalid();
        };
        let minute = jsonpath_temporal_number(&source, position + 1);
        if minute.valid == false || minute.end == length || source.characters[minute.end] != ':' {
            return jsonpath_temporal_invalid();
        };
        let second = jsonpath_temporal_number(&source, minute.end + 1);
        if second.valid == false
            || hour < 0
            || hour > 23
            || minute.value < 0
            || minute.value > 59
            || second.value < 0
            || second.value > 59
        {
            return jsonpath_temporal_invalid();
        };
        position = second.end;
        let mut fraction: i32 = 0;
        if position < length && source.characters[position] == '.' {
            let microseconds = jsonpath_temporal_number(&source, position + 1);
            if microseconds.valid == false {
                return jsonpath_temporal_invalid();
            };
            fraction = microseconds.value;
            let mut width = microseconds.width;
            while width < 6 {
                fraction = fraction * 10;
                width += 1;
            }
            if fraction < 0 || fraction > 999999 {
                return jsonpath_temporal_invalid();
            };
            position = microseconds.end;
        };
        let mut zone: i32 = 0;
        let mut zoned = false;
        let mut following = position;
        while following < length && numeric_space(source.characters[following]) {
            following += 1;
        }
        if following < length {
            let character = source.characters[position];
            if jsonpath_temporal_letter(character) {
                let mut cursor = position;
                while cursor < length && jsonpath_temporal_letter(source.characters[cursor]) {
                    cursor += 1;
                }
                while cursor < length && numeric_space(source.characters[cursor]) {
                    cursor += 1;
                }
                if cursor != length {
                    return jsonpath_temporal_invalid();
                };
                let mut partial_kind: i32 = 3;
                if has_date {
                    partial_kind = 5;
                };
                return jsonpath_temporal_state(partial_kind, 0i64, 0, 0, true, false, 1);
            };
            if character != '+' && character != '-' && character != ' ' {
                return jsonpath_temporal_invalid();
            };
            zoned = true;
            let mut sign: i32 = -1;
            if character == '-' {
                sign = 1;
            };
            let hours = jsonpath_temporal_number(&source, position + 1);
            if hours.valid == false || hours.value < 0 || hours.value > 15 {
                return jsonpath_temporal_invalid();
            };
            position = hours.end;
            let mut minutes: i32 = 0;
            if position < length && source.characters[position] == ':' {
                let read = jsonpath_temporal_number(&source, position + 1);
                if read.valid == false || read.value < 0 || read.value > 59 {
                    return jsonpath_temporal_invalid();
                };
                minutes = read.value;
                position = read.end;
            };
            zone = sign * (hours.value * 3600 + minutes * 60);
        };
        while position < length && numeric_space(source.characters[position]) {
            position += 1;
        }
        if position != length {
            return jsonpath_temporal_invalid();
        };
        let time = (hour as i64) * 3600000000i64
            + (minute.value as i64) * 60000000i64
            + (second.value as i64) * 1000000i64
            + fraction as i64;
        if has_date {
            let parsed = jsonpath_temporal_timestamp(day, time, zone);
            if let Int8Value::Value(value) = parsed {
                let mut kind: i32 = 4;
                if zoned {
                    kind = 5;
                };
                return jsonpath_temporal_state(kind, value, zone, 0, false, false, 0);
            };
            return jsonpath_temporal_invalid();
        };
        let mut kind: i32 = 2;
        if zoned {
            kind = 3;
        };
        return jsonpath_temporal_state(kind, time, zone, 0, false, false, 0);
    };
    jsonpath_temporal_state(0, 0i64, 0, 0, true, false, input_flavor)
}

fn jsonpath_temporal_convert(
    input: TextValue,
    method: i32,
    precision: i32,
) -> JsonpathTemporalValue {
    jsonpath_temporal_convert_mode(input, method, precision, false)
}

fn jsonpath_temporal_timezone_for(
    use_timezone: bool,
    from_type: &str,
    to_type: &str,
) -> JsonpathTemporalValue {
    if use_timezone {
        return jsonpath_temporal_state(0, 0i64, 0, 0, true, false, 1);
    };
    let mut message = "cannot convert value from ".to_owned();
    message.push_str(from_type);
    message.push_str(" to ");
    message.push_str(to_type);
    message.push_str(" without time zone usage");
    jsonpath_temporal_error_state(JSONPATH_TEMPORAL_FEATURE, message, true)
}

fn jsonpath_temporal_convert_mode(
    input: TextValue,
    method: i32,
    precision: i32,
    use_timezone: bool,
) -> JsonpathTemporalValue {
    let mut raw = String::new();
    let copy = input.clone();
    if let TextValue::Value(text) = copy {
        raw = text;
    };
    jsonpath_temporal_convert_parsed(
        jsonpath_temporal_decode(input),
        raw.as_str(),
        method,
        precision,
        use_timezone,
    )
}

fn jsonpath_temporal_convert_parsed(
    parsed: JsonpathTemporalValue,
    raw: &str,
    method: i32,
    precision: i32,
    use_timezone: bool,
) -> JsonpathTemporalValue {
    if parsed.unknown && parsed.kind == 3 && (method == 104 || method == 130 || method == 132) {
        return jsonpath_temporal_unrecognized(method, raw);
    };
    if parsed.error == JSONPATH_TEMPORAL_ARGUMENT && parsed.error_message.as_str() == "" {
        return jsonpath_temporal_unrecognized(method, raw);
    };
    if parsed.kind < 0 || parsed.error > 0 || parsed.unknown {
        return parsed;
    };
    let mut kind = parsed.kind;
    let mut value = parsed.value;
    let mut zone = parsed.zone;
    if method == 104 {
        if kind == 5 {
            return jsonpath_temporal_timezone_for(use_timezone, "timestamptz", "date");
        };
        if kind == 2 || kind == 3 {
            return jsonpath_temporal_unrecognized(method, raw);
        };
        if kind == 4 {
            let date = sql__pg_catalog__date__bvna(TimestampValue::Value(value));
            if let DateValue::Value(day) = date {
                value = day as i64;
            };
        };
        kind = 1;
        zone = 0;
    };
    if method == 109 {
        if kind == 5 {
            return jsonpath_temporal_timezone_for(use_timezone, "timestamptz", "time");
        };
        if kind == 3 && use_timezone == false {
            return jsonpath_temporal_timezone_for(use_timezone, "timetz", "time");
        };
        if kind == 1 {
            return jsonpath_temporal_unrecognized(method, raw);
        };
        if kind == 4 {
            value = value % 86400000000i64;
            if value < 0i64 {
                value = value + 86400000000i64;
            };
        };
        kind = 2;
        zone = 0;
    };
    if method == 126 {
        if kind == 1 || kind == 4 {
            return jsonpath_temporal_unrecognized(method, raw);
        };
        if kind == 2 {
            return jsonpath_temporal_timezone_for(use_timezone, "time", "timetz");
        };
        if kind == 5 {
            return jsonpath_temporal_state(0, 0i64, 0, 0, true, false, 1);
        };
        kind = 3;
    };
    if method == 130 {
        if kind == 2 || kind == 3 {
            return jsonpath_temporal_unrecognized(method, raw);
        };
        if kind == 5 {
            return jsonpath_temporal_timezone_for(use_timezone, "timestamptz", "timestamp");
        };
        if kind == 1 {
            let timestamp = sql__pg_catalog__timestamp__swxj(DateValue::Value(value as i32));
            if let TimestampValue::Error(error) = timestamp {
                return jsonpath_temporal_from_error(error, true);
            };
            if let TimestampValue::Value(number) = timestamp {
                value = number;
            };
        };
        kind = 4;
    };
    if method == 132 {
        if kind == 2 || kind == 3 {
            return jsonpath_temporal_unrecognized(method, raw);
        };
        if kind == 1 {
            return jsonpath_temporal_timezone_for(use_timezone, "date", "timestamptz");
        };
        if kind == 4 {
            return jsonpath_temporal_timezone_for(use_timezone, "timestamp", "timestamptz");
        };
        kind = 5;
    };
    if method != 104 && method != 128 && precision != -1 {
        let mut digits = precision;
        if digits > 6 {
            digits = 6;
        };
        if digits < 0 {
            return jsonpath_temporal_negative_precision(method, precision);
        };
        if kind == 2 || kind == 3 {
            let scaled = clock_scale_value(TimeValue::Value(value), Int4Value::Value(digits));
            if let TimeValue::Value(number) = scaled {
                value = number;
            };
        } else {
            let scaled = temporal_adjust_precision(value, digits);
            if let Int8Value::Value(number) = scaled {
                value = number;
            };
        };
    };
    jsonpath_temporal_state(kind, value, zone, 0, false, false, 0)
}

fn jsonpath_temporal_render(input: JsonpathTemporalValue) -> TextValue {
    let unresolved_flavor: i32 = 0;
    if input.kind < 0 {
        return TextValue::Null;
    };
    if input.error > 0 {
        return TextValue::Error(make_sql_error_owned(input.error, input.error_message));
    };
    if input.unknown {
        let mut input_flavor: i32 = unresolved_flavor;
        if input.flavor > input_flavor { input_flavor = input.flavor; };
        return text_unresolved(input_flavor);
    };
    let mut output = String::new();
    let mut bc = false;
    let mut local = input.value;
    if input.kind == 5 {
        let shifted = sql__pg_catalog__int8mi__jasl(
            Int8Value::Value(local),
            Int8Value::Value((input.zone as i64) * 1000000i64),
        );
        if let Int8Value::Error(error) = shifted {
            return TextValue::Error(error);
        };
        if let Int8Value::Value(value) = shifted {
            local = value;
        };
    };
    if input.kind == 1 || input.kind == 4 || input.kind == 5 {
        let mut day = local;
        if input.kind != 1 {
            day = local / 86400000000i64;
            if local < 0i64 && local % 86400000000i64 != 0i64 {
                day = day - 1i64;
            };
            local = local - day * 86400000000i64;
        };
        let calendar = temporal_calendar_from_julian(day + 2451545i64);
        output = jsonb_calendar_text(calendar);
        bc = calendar.year <= 0;
        if input.kind != 1 {
            output.push('T');
        };
    };
    if input.kind != 1 {
        let clock = clock_output_time(local);
        output.push_str(clock.as_str());
    };
    if input.kind == 3 || input.kind == 5 {
        let mut offset = input.zone;
        if offset > 0 {
            output.push('-');
        } else {
            output.push('+');
            offset = 0 - offset;
        };
        let hour = clock_output_pair(offset / 3600);
        let minute = clock_output_pair((offset / 60) % 60);
        output.push_str(hour.as_str());
        output.push(':');
        output.push_str(minute.as_str());
        if offset % 60 != 0 {
            output.push(':');
            output.push_str(clock_output_pair(offset % 60).as_str());
        };
    };
    if bc {
        output.push_str(" BC");
    };
    TextValue::Value(output)
}

fn jsonpath_temporal_method(kind: i32) -> bool {
    kind == 104 || kind == 109 || kind == 126 || kind == 128 || kind == 130 || kind == 132
}

fn jsonpath_temporal_compare(
    left: JsonpathTemporalValue,
    right: JsonpathTemporalValue,
) -> Int4Value {
    jsonpath_temporal_compare_mode(left, right, false)
}

fn jsonpath_temporal_compare_mode(
    left: JsonpathTemporalValue,
    right: JsonpathTemporalValue,
    use_timezone: bool,
) -> Int4Value {
    let unresolved_flavor: i32 = 0;
    if left.kind == right.kind {
        if left.kind == 3 {
            return sql__pg_catalog__timetz_cmp__wy50(
                TimetzValue::Value(TimetzPayload {
                    time: left.value,
                    zone: left.zone,
                }),
                TimetzValue::Value(TimetzPayload {
                    time: right.value,
                    zone: right.zone,
                }),
            );
        };
        return Int4Value::Value(temporal_compare(left.value, right.value));
    };
    if left.kind == 1 && right.kind == 4 {
        return sql__pg_catalog__date_cmp_timestamp__ppmh(
            DateValue::Value(left.value as i32),
            TimestampValue::Value(right.value),
        );
    };
    if left.kind == 4 && right.kind == 1 {
        return sql__pg_catalog__timestamp_cmp_date__rsh8(
            TimestampValue::Value(left.value),
            DateValue::Value(right.value as i32),
        );
    };
    let left_calendar = left.kind == 1 || left.kind == 4 || left.kind == 5;
    let right_calendar = right.kind == 1 || right.kind == 4 || right.kind == 5;
    let left_clock = left.kind == 2 || left.kind == 3;
    let right_clock = right.kind == 2 || right.kind == 3;
    if (left_calendar && right_calendar) || (left_clock && right_clock) {
        if use_timezone {
            // Comparing across zoned and unzoned kinds needs the session time zone.
            return int4_unresolved(resolution_context(unresolved_flavor));
        };
        if left_clock {
            return Int4Value::Error(make_sql_error_message(JSONPATH_TEMPORAL_FEATURE, "cannot convert value from time to timetz without time zone usage"));
        };
        if left.kind == 1 || right.kind == 1 {
            return Int4Value::Error(make_sql_error_message(JSONPATH_TEMPORAL_FEATURE, "cannot convert value from date to timestamptz without time zone usage"));
        };
        return Int4Value::Error(make_sql_error_message(JSONPATH_TEMPORAL_FEATURE, "cannot convert value from timestamp to timestamptz without time zone usage"));
    };
    Int4Value::Null
}

fn jsonpath_temporal_timestamp(day: i32, clock: i64, zone: i32) -> Int8Value {
    let days = day as i64;
    if days < -2451545i64 || days > 106751983i64 {
        return Int8Value::Error(make_sql_error_message(
            JSONPATH_TEMPORAL_RANGE,
            "timestamp out of range",
        ));
    };
    let value = days * 86400000000i64 + clock + (zone as i64) * 1000000i64;
    let checked = make_timestamp_value(value);
    if let TimestampValue::Error(error) = checked {
        return Int8Value::Error(error);
    };
    Int8Value::Value(value)
}
