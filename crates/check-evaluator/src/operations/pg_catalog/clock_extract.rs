#[derive(Clone)]
struct ClockFieldInput {
    value: IntervalValue,
    zone: i32,
    family: i32,
}
fn clock_fields_time(input: TimeValue) -> ClockFieldInput {
    let mut value = IntervalValue::Unknown;
    if input == TimeValue::Null {
        value = IntervalValue::Null;
    };
    if input == TimeValue::Unimplemented {
        value = IntervalValue::Unimplemented;
    };
    if let TimeValue::Value(time) = input {
        value = make_interval_value(0, 0, time);
    };
    if let TimeValue::Error(error) = input {
        value = IntervalValue::Error(error);
    };
    return ClockFieldInput {
        value,
        zone: 0,
        family: 1,
    };
}
fn clock_fields_timetz(input: TimetzValue) -> ClockFieldInput {
    let mut value = IntervalValue::Unknown;
    let mut zone: i32 = 0;
    if input == TimetzValue::Null {
        value = IntervalValue::Null;
    };
    if input == TimetzValue::Unimplemented {
        value = IntervalValue::Unimplemented;
    };
    if let TimetzValue::Value(time) = input {
        value = make_interval_value(0, 0, time.time);
        zone = time.zone;
    };
    if let TimetzValue::Error(error) = input {
        value = IntervalValue::Error(error);
    };
    return ClockFieldInput {
        value,
        zone,
        family: 2,
    };
}
fn clock_fields_code(unit: &str) -> i32 {
    let code = temporal_extract_code(unit);
    if code == -2 {
        return 0;
    };
    if code != -1 && code != 0 {
        return code;
    };
    let letters: Vec<char> = unit.chars().collect();
    let mut key = String::new();
    let mut index: usize = 0;
    while index < letters.len() && index < 10 {
        key.push(letters[index].to_ascii_lowercase());
        index += 1;
    }
    if key == "timezone" {
        return 20;
    };
    if key == "timezone_h" {
        return 21;
    };
    if key == "timezone_m" {
        return 22;
    };
    if code == -1 {
        return 90;
    };
    0
}
fn clock_fields_type_name(family: i32) -> String {
    if family == 1 {
        return "time without time zone".to_owned();
    };
    if family == 2 {
        return "time with time zone".to_owned();
    };
    "interval".to_owned()
}
fn clock_fields_component(
    span: IntervalPayload,
    zone: i32,
    family: i32,
    code: i32,
    unit: &str,
) -> Int8Value {
    if code <= 0 || code == 90 {
        let type_name = clock_fields_type_name(family);
        return Int8Value::Error(sql_error_unit_not_recognized(
            TEMPORAL_FIELD_UNIT_ERROR,
            unit,
            type_name.as_str(),
        ));
    };
    if code == 1 || code == 2 || code == 3 {
        return make_int8_value(span.time % 60000000i64);
    };
    if code == 4 {
        return make_int8_value((span.time / 60000000i64) % 60i64);
    };
    if code == 5 {
        return make_int8_value(span.time / 3600000000i64);
    };
    if family == 2 {
        let offset = fixed_zone_wrapped_seconds(0i64 - (zone as i64)) as i64;
        if code == 20 {
            return make_int8_value(offset);
        };
        if code == 21 {
            return make_int8_value(offset / 3600i64);
        };
        if code == 22 {
            return make_int8_value((offset / 60i64) % 60i64);
        };
    };
    if family == 3 {
        let months = span.months as i64;
        let years = months / 12i64;
        if code == 6 {
            return make_int8_value(span.days as i64);
        };
        if code == 7 {
            return make_int8_value((span.days as i64) / 7i64);
        };
        if code == 8 {
            return make_int8_value(months % 12i64);
        };
        if code == 9 {
            if months == (-2147483648i64) {
                return make_int8_value(1i64);
            };
            if months < 0i64 {
                return make_int8_value(0i64 - (((0i64 - months) % 12i64) / 3i64 + 1i64));
            };
            return make_int8_value((months % 12i64) / 3i64 + 1i64);
        };
        if code == 10 {
            return make_int8_value(years);
        };
        if code == 11 {
            return make_int8_value(years / 10i64);
        };
        if code == 12 {
            return make_int8_value(years / 100i64);
        };
        if code == 13 {
            return make_int8_value(years / 1000i64);
        };
    };
    let type_name = clock_fields_type_name(family);
    Int8Value::Error(sql_error_unit_not_supported(
        TEMPORAL_FIELD_UNSUPPORTED_ERROR,
        unit,
        type_name.as_str(),
    ))
}
fn clock_fields_numeric_value(
    span: IntervalPayload,
    zone: i32,
    family: i32,
    code: i32,
    unit: &str,
) -> NumericValue {
    let unresolved_flavor: i32 = 0;
    if code <= 0 {
        let type_name = clock_fields_type_name(family);
        return NumericValue::Error(sql_error_unit_not_recognized(
            TEMPORAL_FIELD_UNIT_ERROR,
            unit,
            type_name.as_str(),
        ));
    };
    if family == 3 {
        let special = interval_special(span);
        if special != 0 {
            if code == 1
                || code == 2
                || code == 3
                || code == 4
                || code == 7
                || code == 8
                || code == 9
            {
                return NumericValue::Null;
            };
            if code == 5
                || code == 6
                || code == 10
                || code == 11
                || code == 12
                || code == 13
                || code == 19
            {
                if special < 0 {
                    return make_numeric_value("-Infinity");
                };
                return make_numeric_value("Infinity");
            };
            let type_name = clock_fields_type_name(family);
            return NumericValue::Error(sql_error_unit_not_supported(
                TEMPORAL_FIELD_UNSUPPORTED_ERROR,
                unit,
                type_name.as_str(),
            ));
        };
    };
    if code == 19 {
        if family == 1 {
            return temporal_scaled_number(span.time, 6);
        };
        if family == 2 {
            return temporal_scaled_number(span.time + (zone as i64) * 1000000i64, 6);
        };
        let years = (span.months as i64) / 12i64;
        let months = (span.months as i64) % 12i64;
        let seconds = (1461i64 * years + 120i64 * months + 4i64 * (span.days as i64)) * 21600i64;
        let whole = make_numeric_value(text_signed_number(seconds).as_str());
        let clock = temporal_scaled_number(span.time, 6);
        return sql__pg_catalog__numeric_add__o3d7(clock, whole);
    };
    let component = clock_fields_component(span, zone, family, code, unit);
    if let Int8Value::Error(error) = component {
        return NumericValue::Error(error);
    };
    if let Int8Value::Value(number) = component {
        let mut scale: i32 = 0;
        if code == 2 {
            scale = 3;
        };
        if code == 3 {
            scale = 6;
        };
        return temporal_scaled_number(number, scale);
    };
    let mut local_flavor_200_4: i32 = unresolved_flavor; if let Int8Value::Unknown = component { if local_flavor_200_4 < 1 { local_flavor_200_4 = 1; }; }; if let Int8Value::Unimplemented = component { local_flavor_200_4 = 2; }; numeric_unresolved(local_flavor_200_4)
}
fn clock_fields_numeric(units: TextValue, input: ClockFieldInput) -> NumericValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = units { unresolved_flavor = 1; };
    if let TextValue::NonNull = units { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = units { unresolved_flavor = 2; };
    if let TextValue::Error(error) = units {
        return NumericValue::Error(error);
    };
    let interval_value = input.value.clone();
    if let IntervalValue::Error(error) = interval_value {
        return NumericValue::Error(error);
    };
    if let IntervalValue::Unknown = interval_value { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let IntervalValue::Unimplemented = interval_value { unresolved_flavor = 2; };
    let mut condition_flavor_213_4: i32 = unresolved_flavor; if let TextValue::Unknown = units { if condition_flavor_213_4 < 1 { condition_flavor_213_4 = 1; }; }; if let TextValue::Unimplemented = units { condition_flavor_213_4 = 2; }; if ((units == TextValue::Unknown || units == TextValue::Unimplemented) || units == TextValue::NonNull) || (input.value == IntervalValue::Unknown || input.value == IntervalValue::Unimplemented) {
        return numeric_unresolved(condition_flavor_213_4);
    };
    if units == TextValue::Null || input.value == IntervalValue::Null {
        return NumericValue::Null;
    };
    if let TextValue::Value(unit) = units {
        if let IntervalValue::Value(span) = interval_value {
            return clock_fields_numeric_value(
                span,
                input.zone,
                input.family,
                clock_fields_code(unit.as_str()),
                unit.as_str(),
            );
        };
    };
    numeric_unresolved(unresolved_flavor)
}
fn clock_fields_legacy(units: TextValue, input: ClockFieldInput) -> Float8Value {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = units { unresolved_flavor = 1; };
    if let TextValue::NonNull = units { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = units { unresolved_flavor = 2; };
    let interval_value = input.value.clone();
    let number = clock_fields_numeric(units.clone(), input.clone());
    if let NumericValue::Error(error) = number {
        return Float8Value::Error(error);
    };
    let mut numeric_unknown_number_1 = false; if let NumericValue::Unknown = number { numeric_unknown_number_1 = true; }; let mut numeric_unimplemented_number_2 = false; if let NumericValue::Unimplemented = number { numeric_unimplemented_number_2 = true; };
    let mut condition_flavor_240_4: i32 = unresolved_flavor; if let NumericValue::Unknown = number { if condition_flavor_240_4 < 1 { condition_flavor_240_4 = 1; }; }; if let NumericValue::Unimplemented = number { condition_flavor_240_4 = 2; }; if numeric_unknown_number_1 || numeric_unimplemented_number_2 {
        return float8_unresolved(condition_flavor_240_4);
    };
    let mut numeric_null_number_3 = false; if let NumericValue::Null = number { numeric_null_number_3 = true; };
    if numeric_null_number_3 {
        return Float8Value::Null;
    };
    if let TextValue::Value(unit) = units {
        if let IntervalValue::Value(span) = interval_value {
            let code = clock_fields_code(unit.as_str());
            if input.family != 3 || interval_special(span) == 0 {
                let seconds = ((span.time / 1000000i64) % 60i64) as i32;
                let fraction = (span.time % 1000000i64) as i32;
                if code == 2 {
                    return make_float8_value(
                        (seconds as f64) * 1000.0f64 + (fraction as f64) / 1000.0f64,
                    );
                };
                if code == 3 {
                    return make_float8_value((seconds as f64) + (fraction as f64) / 1000000.0f64);
                };
                if code == 19 {
                    let mut result = interval_math_float(span.time) / 1000000.0f64;
                    if input.family == 2 {
                        result = result + (input.zone as f64);
                    };
                    if input.family == 3 {
                        let years = span.months / 12;
                        let months = span.months % 12;
                        result = result + 31557600.0f64 * (years as f64);
                        result = result + 2592000.0f64 * (months as f64);
                        result = result + 86400.0f64 * (span.days as f64);
                    };
                    return make_float8_value(result);
                };
            };
        };
    };
    sql__pg_catalog__float8__bkfn(number)
}
// The server reads the unit through downcase_truncate_identifier, which clips it to the declared
// identifier byte limit in the server's encoding; NULL and failing arguments answer first.
pub fn sql__pg_catalog__extract__5l0q(
    units: TextValue,
    input: TimeValue,
    identifier_limit: i32,
    identifier_utf8: bool,
) -> NumericValue {
    if let TextValue::Error(error) = units {
        return NumericValue::Error(error);
    };
    if let TimeValue::Error(error) = input {
        return NumericValue::Error(error);
    };
    if input == TimeValue::Null || units == TextValue::Null {
        return NumericValue::Null;
    };
    time_extract_units(name_from_text_context(units, identifier_limit, identifier_utf8), input)
}

fn time_extract_units(units: TextValue, input: TimeValue) -> NumericValue {
    clock_fields_numeric(units, clock_fields_time(input))
}
// The server reads the unit through downcase_truncate_identifier, which clips it to the declared
// identifier byte limit in the server's encoding; NULL and failing arguments answer first.
pub fn sql__pg_catalog__extract__o3bx(
    units: TextValue,
    input: TimetzValue,
    identifier_limit: i32,
    identifier_utf8: bool,
) -> NumericValue {
    if let TextValue::Error(error) = units {
        return NumericValue::Error(error);
    };
    if let TimetzValue::Error(error) = input {
        return NumericValue::Error(error);
    };
    if input == TimetzValue::Null || units == TextValue::Null {
        return NumericValue::Null;
    };
    timetz_extract_units(name_from_text_context(units, identifier_limit, identifier_utf8), input)
}

fn timetz_extract_units(units: TextValue, input: TimetzValue) -> NumericValue {
    clock_fields_numeric(units, clock_fields_timetz(input))
}
// The server reads the unit through downcase_truncate_identifier, which clips it to the declared
// identifier byte limit in the server's encoding; NULL and failing arguments answer first.
pub fn sql__pg_catalog__extract__xn2y(
    units: TextValue,
    input: IntervalValue,
    identifier_limit: i32,
    identifier_utf8: bool,
) -> NumericValue {
    if let TextValue::Error(error) = units {
        return NumericValue::Error(error);
    };
    if let IntervalValue::Error(error) = input {
        return NumericValue::Error(error);
    };
    if input == IntervalValue::Null || units == TextValue::Null {
        return NumericValue::Null;
    };
    interval_extract_units(name_from_text_context(units, identifier_limit, identifier_utf8), input)
}

fn interval_extract_units(units: TextValue, input: IntervalValue) -> NumericValue {
    clock_fields_numeric(
        units,
        ClockFieldInput {
            value: input,
            zone: 0,
            family: 3,
        },
    )
}
// The server reads the unit through downcase_truncate_identifier, which clips it to the declared
// identifier byte limit in the server's encoding; NULL and failing arguments answer first.
pub fn sql__pg_catalog__date_part__jht9(
    units: TextValue,
    input: TimeValue,
    identifier_limit: i32,
    identifier_utf8: bool,
) -> Float8Value {
    if let TextValue::Error(error) = units {
        return Float8Value::Error(error);
    };
    if let TimeValue::Error(error) = input {
        return Float8Value::Error(error);
    };
    if input == TimeValue::Null || units == TextValue::Null {
        return Float8Value::Null;
    };
    time_date_part_units(name_from_text_context(units, identifier_limit, identifier_utf8), input)
}

fn time_date_part_units(units: TextValue, input: TimeValue) -> Float8Value {
    clock_fields_legacy(units, clock_fields_time(input))
}
// The server reads the unit through downcase_truncate_identifier, which clips it to the declared
// identifier byte limit in the server's encoding; NULL and failing arguments answer first.
pub fn sql__pg_catalog__date_part__yjvq(
    units: TextValue,
    input: TimetzValue,
    identifier_limit: i32,
    identifier_utf8: bool,
) -> Float8Value {
    if let TextValue::Error(error) = units {
        return Float8Value::Error(error);
    };
    if let TimetzValue::Error(error) = input {
        return Float8Value::Error(error);
    };
    if input == TimetzValue::Null || units == TextValue::Null {
        return Float8Value::Null;
    };
    timetz_date_part_units(name_from_text_context(units, identifier_limit, identifier_utf8), input)
}

fn timetz_date_part_units(units: TextValue, input: TimetzValue) -> Float8Value {
    clock_fields_legacy(units, clock_fields_timetz(input))
}
// The server reads the unit through downcase_truncate_identifier, which clips it to the declared
// identifier byte limit in the server's encoding; NULL and failing arguments answer first.
pub fn sql__pg_catalog__date_part__fb3a(
    units: TextValue,
    input: IntervalValue,
    identifier_limit: i32,
    identifier_utf8: bool,
) -> Float8Value {
    if let TextValue::Error(error) = units {
        return Float8Value::Error(error);
    };
    if let IntervalValue::Error(error) = input {
        return Float8Value::Error(error);
    };
    if input == IntervalValue::Null || units == TextValue::Null {
        return Float8Value::Null;
    };
    interval_date_part_units(name_from_text_context(units, identifier_limit, identifier_utf8), input)
}

fn interval_date_part_units(units: TextValue, input: IntervalValue) -> Float8Value {
    clock_fields_legacy(
        units,
        ClockFieldInput {
            value: input,
            zone: 0,
            family: 3,
        },
    )
}
