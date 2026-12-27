const JSONPATH_METHOD_ABS: i32 = 102;
const JSONPATH_METHOD_SIZE: i32 = 108;
const JSONPATH_METHOD_TYPE: i32 = 111;
const JSONPATH_METHOD_FLOOR: i32 = 114;
const JSONPATH_METHOD_DOUBLE: i32 = 116;
const JSONPATH_METHOD_CEILING: i32 = 123;
const JSONPATH_METHOD_NON_NUMERIC: u32 = 3452658;
const JSONPATH_METHOD_TYPE_NAMES: &[&str] = &[
    "null",
    "boolean",
    "boolean",
    "number",
    "string",
    "array",
    "object",
    "date",
    "time without time zone",
    "time with time zone",
    "timestamp without time zone",
    "timestamp with time zone",
];

fn jsonpath_method_core(kind: i32) -> bool {
    kind == JSONPATH_METHOD_ABS
        || kind == JSONPATH_METHOD_SIZE
        || kind == JSONPATH_METHOD_TYPE
        || kind == JSONPATH_METHOD_FLOOR
        || kind == JSONPATH_METHOD_DOUBLE
        || kind == JSONPATH_METHOD_CEILING
        || jsonpath_conversion_kind(kind)
}

fn jsonpath_method_text(
    context: &JsonpathExecutionContext,
    reference: JsonpathReference,
) -> TextValue {
    let unresolved_flavor: i32 = 0;
    let node = jsonpath_execution_node(context, reference);
    if node.kind != 4 {
        return text_unresolved(unresolved_flavor);
    };
    let mut text = String::new();
    let mut position = node.text_start;
    while position < node.text_end {
        text.push(jsonpath_execution_character(
            context,
            reference.source,
            position,
        ));
        position += 1;
    }
    TextValue::Value(text)
}

fn jsonpath_method_nan_spelling(input: &str) -> bool {
    let characters: Vec<char> = input.chars().collect();
    let mut index: usize = 0;
    while index < characters.len() && numeric_space(characters[index]) {
        index += 1;
    }
    if index < characters.len() && (characters[index] == '+' || characters[index] == '-') {
        index += 1;
    };
    index + 2 < characters.len()
        && characters[index].to_ascii_lowercase() == 'n'
        && characters[index + 1].to_ascii_lowercase() == 'a'
        && characters[index + 2].to_ascii_lowercase() == 'n'
}

fn jsonpath_method_double_value(
    number: NumericValue,
    text: TextValue,
    numeric: bool,
) -> NumericValue {
    let mut unresolved_flavor: i32 = 0;
    if let NumericValue::Unknown = number { unresolved_flavor = 1; };
    if let TextValue::Unknown = text { unresolved_flavor = 1; };
    if let TextValue::NonNull = text { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let NumericValue::Unimplemented = number { unresolved_flavor = 2; };
    if let TextValue::Unimplemented = text { unresolved_flavor = 2; };
    let mut input = text;
    if numeric {
        let copied = number.clone();
        if let NumericValue::Value(value_numeric) = copied {
            let value = numeric_text(&value_numeric);
            input = TextValue::Value(value);
        };
    };
    let mut raw_text = String::new();
    let copied_input = input.clone();
    if let TextValue::Value(value) = copied_input {
        if jsonpath_method_nan_spelling(value.as_str()) {
            return NumericValue::Error(make_sql_error_message(JSONPATH_METHOD_NON_NUMERIC, "NaN or Infinity is not allowed for jsonpath item method .double()"));
        };
        raw_text = value;
    };
    let converted = float8_semantic(float8_from_text(input));
    if let Float8Value::Error(_) = converted {
        return NumericValue::Error(sql_error_with_text(
            JSONPATH_METHOD_NON_NUMERIC,
            "argument \"",
            raw_text.as_str(),
            "\" of jsonpath item method .double() is invalid for type double precision",
        ));
    };
    if let Float8Value::Value(bits) = converted {
        let value = float8_number(bits);
        let infinity = 1.0f64 / 0.0f64;
        if value != value || value.abs() == infinity {
            return NumericValue::Error(make_sql_error_message(JSONPATH_METHOD_NON_NUMERIC, "NaN or Infinity is not allowed for jsonpath item method .double()"));
        };
        if numeric {
            return number;
        };
        return sql__pg_catalog__numeric__ev2s(Float8Value::Value(bits));
    };
    let mut local_flavor_108_4: i32 = unresolved_flavor; if let Float8Value::Unknown = converted { if local_flavor_108_4 < 1 { local_flavor_108_4 = 1; }; }; if let Float8Value::Unimplemented = converted { local_flavor_108_4 = 2; }; numeric_unresolved(local_flavor_108_4)
}

fn jsonpath_method_numeric(
    kind: i32,
    number: NumericValue,
    text: TextValue,
    value_kind: i32,
) -> NumericValue {
    if kind == JSONPATH_METHOD_DOUBLE {
        if value_kind != 3 && value_kind != 4 {
            return NumericValue::Error(make_sql_error_message(JSONPATH_METHOD_NON_NUMERIC, "jsonpath item method .double() can only be applied to a string or numeric value"));
        };
        return jsonpath_method_double_value(number, text, value_kind == 3);
    };
    if value_kind != 3 {
        if kind == JSONPATH_METHOD_ABS {
            return NumericValue::Error(make_sql_error_message(JSONPATH_METHOD_NON_NUMERIC, "jsonpath item method .abs() can only be applied to a numeric value"));
        };
        if kind == JSONPATH_METHOD_FLOOR {
            return NumericValue::Error(make_sql_error_message(JSONPATH_METHOD_NON_NUMERIC, "jsonpath item method .floor() can only be applied to a numeric value"));
        };
        return NumericValue::Error(make_sql_error_message(JSONPATH_METHOD_NON_NUMERIC, "jsonpath item method .ceiling() can only be applied to a numeric value"));
    };
    if kind == JSONPATH_METHOD_ABS {
        return sql__pg_catalog__numeric_abs__6g5e(number);
    };
    if kind == JSONPATH_METHOD_FLOOR {
        return sql__pg_catalog__floor__x7mh(number);
    };
    sql__pg_catalog__ceiling__pr5v(number)
}

fn jsonpath_temporal_apply(
    context: &JsonpathExecutionContext,
    method: JsonpathNode,
    input: TextValue,
    value_kind: i32,
) -> JsonpathTemporalValue {
    if value_kind != 4 {
        let method_name = jsonpath_temporal_method_name(method.kind);
        let mut message = "jsonpath item method .".to_owned();
        message.push_str(method_name.as_str());
        message.push_str("() can only be applied to a string");
        return jsonpath_temporal_from_error(
            make_sql_error_owned(JSONPATH_TEMPORAL_ARGUMENT, message),
            false,
        );
    };
    if method.kind == 128 && method.left > 0 {
        return jsonpath_template_parse_context(
            input,
            jsonpath_method_text(
                context,
                JsonpathReference {
                    source: 2,
                    node: method.left,
                },
            ),
            context.session_timezone.as_str(),
            context.abbreviations_default,
            context.utf8,
            context.time_locale_c,
            setting_ctype_names(context.ctype, context.regex_cases.as_str()),
        );
    };
    let mut precision: i32 = -1;
    if method.left > 0 {
        let converted = sql__pg_catalog__int4__z4rh(jsonpath_execution_numeric(
            context,
            JsonpathReference {
                source: 2,
                node: method.left,
            },
        ));
        if let Int4Value::Error(_) = converted {
            let method_name = jsonpath_temporal_method_name(method.kind);
            let mut message = "time precision of jsonpath item method .".to_owned();
            message.push_str(method_name.as_str());
            message.push_str("() is out of range for type integer");
            return jsonpath_temporal_from_error(
                make_sql_error_owned(JSONPATH_TEMPORAL_ARGUMENT, message),
                false,
            );
        };
        if let Int4Value::Value(number) = converted {
            precision = number;
        };
        let mut precision_flavor: i32 = 0;
        if let Int4Value::Unknown = converted { precision_flavor = 1; };
        if let Int4Value::Unimplemented = converted { precision_flavor = 2; };
        if converted == Int4Value::Unknown || converted == Int4Value::Unimplemented {
            return jsonpath_temporal_state(0, 0i64, 0, true, false, precision_flavor);
        };
    };
    jsonpath_temporal_convert_session(
        input,
        method.kind,
        precision,
        context.use_timezone,
        context.session_timezone.as_str(),
        context.abbreviations_default,
        context.utf8,
    )
}
