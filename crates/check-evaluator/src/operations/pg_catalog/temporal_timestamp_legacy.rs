fn temporal_timestamp_legacy_value(number: NumericValue, unit: &str, time: i64) -> Float8Value {
    let mut unresolved_flavor: i32 = 0;
    if let NumericValue::Unknown = number { unresolved_flavor = 1; };
    if let NumericValue::Unimplemented = number { unresolved_flavor = 2; };
    if let NumericValue::Error(error) = number {
        return Float8Value::Error(error);
    };
    let mut numeric_unknown_number_1 = false; if let NumericValue::Unknown = number { numeric_unknown_number_1 = true; }; let mut numeric_unimplemented_number_2 = false; if let NumericValue::Unimplemented = number { numeric_unimplemented_number_2 = true; };
    let mut condition_flavor_8_4: i32 = unresolved_flavor; if let NumericValue::Unknown = number { if condition_flavor_8_4 < 1 { condition_flavor_8_4 = 1; }; }; if let NumericValue::Unimplemented = number { condition_flavor_8_4 = 2; }; if numeric_unknown_number_1 || numeric_unimplemented_number_2 {
        return float8_unresolved(condition_flavor_8_4);
    };
    let mut numeric_null_number_3 = false; if let NumericValue::Null = number { numeric_null_number_3 = true; };
    if numeric_null_number_3 {
        return Float8Value::Null;
    };
    if time != (-9223372036854775808i64) && time != 9223372036854775807i64 {
        let code = temporal_extract_code(unit);
        let mut day = time / 86400000000i64;
        let mut clock = time % 86400000000i64;
        if clock < 0i64 {
            day = day - 1i64;
            clock = clock + 86400000000i64;
        };
        let seconds = ((clock / 1000000i64) % 60i64) as i32;
        let fraction = (clock % 1000000i64) as i32;
        if code == 2 {
            return make_float8_value((seconds as f64) * 1000.0f64 + (fraction as f64) / 1000.0f64);
        };
        if code == 3 {
            return make_float8_value((seconds as f64) + (fraction as f64) / 1000000.0f64);
        };
        if code == 14 {
            let elapsed = (clock / 1000000i64) as i32;
            let julian = (day + 2451545i64) as i32;
            let result = (julian as f64)
                + ((elapsed as f64) + (fraction as f64) / 1000000.0f64) / 86400.0f64;
            return make_float8_value(result);
        };
        if code == 19 {
            if time < 9222425352054775807i64 {
                return make_float8_value(
                    interval_math_float(time + 946684800000000i64) / 1000000.0f64,
                );
            };
            return make_float8_value(
                (interval_math_float(time) + 946684800000000.0f64) / 1000000.0f64,
            );
        };
    };
    sql__pg_catalog__float8__bkfn(number)
}

// The server reads the unit through downcase_truncate_identifier, which clips it to the declared
// identifier byte limit in the server's encoding; NULL and failing arguments answer first.
pub fn sql__pg_catalog__date_part__nzwd(
    units: TextValue,
    input: TimestampValue,
    identifier_limit: i32,
    identifier_utf8: bool,
) -> Float8Value {
    if let TextValue::Error(error) = units {
        return Float8Value::Error(error);
    };
    if let TimestampValue::Error(error) = input {
        return Float8Value::Error(error);
    };
    if input == TimestampValue::Null || units == TextValue::Null {
        return Float8Value::Null;
    };
    timestamp_date_part_units(name_from_text_context(units, identifier_limit, identifier_utf8), input)
}

fn timestamp_date_part_units(units: TextValue, input: TimestampValue) -> Float8Value {
    let number = timestamp_extract_units(units.clone(), input.clone());
    if let TextValue::Value(unit) = units {
        if let TimestampValue::Value(time) = input {
            return temporal_timestamp_legacy_value(number, unit.as_str(), time);
        };
    };
    sql__pg_catalog__float8__bkfn(number)
}
