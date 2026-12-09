const JSONPATH_METHOD_BIGINT: i32 = 115;
const JSONPATH_METHOD_NUMBER: i32 = 118;
const JSONPATH_METHOD_STRING: i32 = 121;
const JSONPATH_METHOD_BOOLEAN: i32 = 122;
const JSONPATH_METHOD_DECIMAL: i32 = 124;
const JSONPATH_METHOD_INTEGER: i32 = 125;

fn jsonpath_conversion_kind(kind: i32) -> bool {
    kind == JSONPATH_METHOD_BIGINT
        || kind == JSONPATH_METHOD_NUMBER
        || kind == JSONPATH_METHOD_STRING
        || kind == JSONPATH_METHOD_BOOLEAN
        || kind == JSONPATH_METHOD_DECIMAL
        || kind == JSONPATH_METHOD_INTEGER
}

fn jsonpath_conversion_invalid_argument(
    argument: &str,
    method: &str,
    type_name: &str,
) -> SqlError {
    let mut message = "argument \"".to_owned();
    message.push_str(argument);
    message.push_str("\" of jsonpath item method .");
    message.push_str(method);
    message.push_str("() is invalid for type ");
    message.push_str(type_name);
    make_sql_error_owned(JSONPATH_METHOD_NON_NUMERIC, message)
}

fn jsonpath_conversion_integer_text(
    input: TextValue,
    wide: bool,
    method: &str,
    type_name: &str,
) -> NumericValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Value(value) = input {
        let characters: Vec<char> = value.chars().collect();
        let mut start: usize = 0;
        let mut end = characters.len();
        while start < end && numeric_space(characters[start]) {
            start += 1;
        }
        while end > start && numeric_space(characters[end - 1]) {
            end = end - 1;
        }
        let mut negative = false;
        if start < end && (characters[start] == '+' || characters[start] == '-') {
            negative = characters[start] == '-';
            start += 1;
        };
        let mut radix: i64 = 10i64;
        let mut prefixed = false;
        if start + 1 < end && characters[start] == '0' {
            let prefix = characters[start + 1].to_ascii_lowercase();
            if prefix == 'x' {
                radix = 16i64;
                prefixed = true;
            };
            if prefix == 'o' {
                radix = 8i64;
                prefixed = true;
            };
            if prefix == 'b' {
                radix = 2i64;
                prefixed = true;
            };
            if prefixed {
                start += 2;
            };
        };
        let mut minimum: i64 = -2147483647i64;
        if negative {
            minimum = -2147483648i64;
        };
        if wide {
            minimum = -9223372036854775807i64;
            if negative {
                minimum = -9223372036854775808i64;
            };
        };
        let mut number: i64 = 0i64;
        let mut digits = false;
        let mut previous = prefixed;
        while start < end {
            let character = characters[start];
            let digit = jsonpath_scan_hex(character) as i64;
            if character == '_' {
                if previous == false || start + 1 == end {
                    return NumericValue::Error(jsonpath_conversion_invalid_argument(
                        value.as_str(),
                        method,
                        type_name,
                    ));
                };
                let next = jsonpath_scan_hex(characters[start + 1]) as i64;
                if next < 0i64 || next >= radix {
                    return NumericValue::Error(jsonpath_conversion_invalid_argument(
                        value.as_str(),
                        method,
                        type_name,
                    ));
                };
                previous = false;
            } else {
                if digit < 0i64 || digit >= radix {
                    return NumericValue::Error(jsonpath_conversion_invalid_argument(
                        value.as_str(),
                        method,
                        type_name,
                    ));
                };
                if number < (minimum + digit) / radix {
                    return NumericValue::Error(jsonpath_conversion_invalid_argument(
                        value.as_str(),
                        method,
                        type_name,
                    ));
                };
                number = number * radix - digit;
                digits = true;
                previous = true;
            };
            start += 1;
        }
        if digits == false {
            return NumericValue::Error(jsonpath_conversion_invalid_argument(
                value.as_str(),
                method,
                type_name,
            ));
        };
        if negative == false {
            number = 0i64 - number;
        };
        return make_numeric_value(text_signed_number(number).as_str());
    };
    numeric_unresolved(unresolved_flavor)
}

fn jsonpath_conversion_number_text(
    input: TextValue,
    method: &str,
    special_message: &'static str,
) -> NumericValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Value(value) = input {
        let parsed = scalar_numeric_from_text(TextValue::Value(value.clone()));
        if let NumericValue::Error(_) = parsed {
            return NumericValue::Error(jsonpath_conversion_invalid_argument(
                value.as_str(),
                method,
                "numeric",
            ));
        };
        if let NumericValue::Value(number_numeric) = parsed {
            let number = numeric_text(&number_numeric);
            let parts = numeric_parts(number.as_str());
            if parts.valid && parts.special == 1 {
                return make_numeric_value(number.as_str());
            };
            return NumericValue::Error(make_sql_error_message(JSONPATH_METHOD_NON_NUMERIC, special_message));
        };
    };
    numeric_unresolved(unresolved_flavor)
}

fn jsonpath_conversion_boolean_text(input: TextValue) -> BoolValue {
    let mut raw = String::new();
    let copy = input.clone();
    if let TextValue::Value(value) = copy {
        raw = value;
    };
    let result = scalar_boolean_word(input);
    if let BoolValue::Error(_) = result {
        return BoolValue::Error(jsonpath_conversion_invalid_argument(
            raw.as_str(),
            "boolean",
            "boolean",
        ));
    };
    result
}

fn jsonpath_conversion_boolean_value(
    number: NumericValue,
    text: TextValue,
    value_kind: i32,
) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let NumericValue::Unknown = number { unresolved_flavor = 1; };
    if let TextValue::Unknown = text { unresolved_flavor = 1; };
    if let TextValue::NonNull = text { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let NumericValue::Unimplemented = number { unresolved_flavor = 2; };
    if let TextValue::Unimplemented = text { unresolved_flavor = 2; };
    if value_kind == 1 || value_kind == 2 {
        return BoolValue::Value(value_kind == 2);
    };
    if value_kind == 4 {
        return jsonpath_conversion_boolean_text(text);
    };
    if value_kind == 3 {
        if let NumericValue::Value(value_numeric) = number {
            let value = numeric_text(&value_numeric);
            let parsed = jsonpath_conversion_integer_text(
                TextValue::Value(value),
                false,
                "boolean",
                "boolean",
            );
            if let NumericValue::Error(error) = parsed {
                return BoolValue::Error(error);
            };
            if let NumericValue::Value(value_numeric) = parsed {
                let value = numeric_text(&value_numeric);
                return BoolValue::Value(value != "0".to_owned());
            };
        };
        return bool_unresolved(unresolved_flavor);
    };
    BoolValue::Error(make_sql_error_message(JSONPATH_METHOD_NON_NUMERIC, "jsonpath item method .boolean() can only be applied to a boolean, string, or numeric value"))
}

fn jsonpath_conversion_string_value(
    number: NumericValue,
    text: TextValue,
    value_kind: i32,
) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let NumericValue::Unknown = number { unresolved_flavor = 1; };
    if let TextValue::Unknown = text { unresolved_flavor = 1; };
    if let TextValue::NonNull = text { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let NumericValue::Unimplemented = number { unresolved_flavor = 2; };
    if let TextValue::Unimplemented = text { unresolved_flavor = 2; };
    if value_kind == 4 {
        return text;
    };
    if value_kind == 1 {
        return TextValue::Value("false".to_owned());
    };
    if value_kind == 2 {
        return TextValue::Value("true".to_owned());
    };
    if value_kind == 3 {
        if let NumericValue::Value(value_numeric) = number {
            let value = numeric_text(&value_numeric);
            return TextValue::Value(value);
        };
        return text_unresolved(unresolved_flavor);
    };
    TextValue::Error(make_sql_error_message(JSONPATH_METHOD_NON_NUMERIC, "jsonpath item method .string() can only be applied to a boolean, string, numeric, or datetime value"))
}

fn jsonpath_conversion_numeric_value(
    context: &JsonpathExecutionContext,
    method: JsonpathNode,
    number: NumericValue,
    text: TextValue,
    value_kind: i32,
) -> NumericValue {
    let mut unresolved_flavor: i32 = 0;
    if let NumericValue::Unknown = number { unresolved_flavor = 1; };
    if let TextValue::Unknown = text { unresolved_flavor = 1; };
    if let TextValue::NonNull = text { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let NumericValue::Unimplemented = number { unresolved_flavor = 2; };
    if let TextValue::Unimplemented = text { unresolved_flavor = 2; };
    if value_kind != 3 && value_kind != 4 {
        if method.kind == JSONPATH_METHOD_INTEGER {
            return NumericValue::Error(make_sql_error_message(JSONPATH_METHOD_NON_NUMERIC, "jsonpath item method .integer() can only be applied to a string or numeric value"));
        };
        if method.kind == JSONPATH_METHOD_BIGINT {
            return NumericValue::Error(make_sql_error_message(JSONPATH_METHOD_NON_NUMERIC, "jsonpath item method .bigint() can only be applied to a string or numeric value"));
        };
        if method.kind == JSONPATH_METHOD_DECIMAL {
            return NumericValue::Error(make_sql_error_message(JSONPATH_METHOD_NON_NUMERIC, "jsonpath item method .decimal() can only be applied to a string or numeric value"));
        };
        return NumericValue::Error(make_sql_error_message(JSONPATH_METHOD_NON_NUMERIC, "jsonpath item method .number() can only be applied to a string or numeric value"));
    };
    let mut converted = number;
    if method.kind == JSONPATH_METHOD_INTEGER || method.kind == JSONPATH_METHOD_BIGINT {
        if value_kind == 4 {
            if method.kind == JSONPATH_METHOD_BIGINT {
                return jsonpath_conversion_integer_text(text, true, "bigint", "bigint");
            };
            return jsonpath_conversion_integer_text(text, false, "integer", "integer");
        };
        let mut raw_number = String::new();
        let copied_number = converted.clone();
        if let NumericValue::Value(value_numeric) = copied_number {
            raw_number = numeric_text(&value_numeric);
        };
        if method.kind == JSONPATH_METHOD_INTEGER {
            let integer = sql__pg_catalog__int4__z4rh(converted);
            if let Int4Value::Error(_) = integer {
                return NumericValue::Error(jsonpath_conversion_invalid_argument(
                    raw_number.as_str(),
                    "integer",
                    "integer",
                ));
            };
            return sql__pg_catalog__numeric__ncrk(integer);
        };
        let integer = sql__pg_catalog__int8__xy54(converted);
        if let Int8Value::Error(_) = integer {
            return NumericValue::Error(jsonpath_conversion_invalid_argument(
                raw_number.as_str(),
                "bigint",
                "bigint",
            ));
        };
        return sql__pg_catalog__numeric__11bc(integer);
    };
    let mut decimal_raw = String::new();
    if value_kind == 4 {
        let copied_text = text.clone();
        if let TextValue::Value(value) = copied_text {
            decimal_raw = value;
        };
        if method.kind == JSONPATH_METHOD_DECIMAL {
            converted = jsonpath_conversion_number_text(
                text,
                "decimal",
                "NaN or Infinity is not allowed for jsonpath item method .decimal()",
            );
        } else {
            converted = jsonpath_conversion_number_text(
                text,
                "number",
                "NaN or Infinity is not allowed for jsonpath item method .number()",
            );
        };
    } else {
        let copied_number = converted.clone();
        if let NumericValue::Value(value_numeric) = copied_number {
            decimal_raw = numeric_text(&value_numeric);
        };
    };
    if method.kind == JSONPATH_METHOD_DECIMAL && method.left > 0 {
        if let NumericValue::Error(error) = converted {
            return NumericValue::Error(error);
        };
        let mut numeric_unknown_converted_1 = false; if let NumericValue::Unknown = converted { numeric_unknown_converted_1 = true; }; let mut numeric_unimplemented_converted_2 = false; if let NumericValue::Unimplemented = converted { numeric_unimplemented_converted_2 = true; };
        let mut condition_flavor_232_8: i32 = unresolved_flavor; if let NumericValue::Unknown = converted { if condition_flavor_232_8 < 1 { condition_flavor_232_8 = 1; }; }; if let NumericValue::Unimplemented = converted { condition_flavor_232_8 = 2; }; if numeric_unknown_converted_1 || numeric_unimplemented_converted_2 {
            return numeric_unresolved(condition_flavor_232_8);
        };
        let precision = sql__pg_catalog__int4__z4rh(jsonpath_execution_numeric(
            context,
            JsonpathReference {
                source: 2,
                node: method.left,
            },
        ));
        if let Int4Value::Error(_) = precision {
            return NumericValue::Error(make_sql_error_message(JSONPATH_METHOD_NON_NUMERIC, "precision of jsonpath item method .decimal() is out of range for type integer"));
        };
        let mut scale = Int4Value::Value(0);
        if method.right > 0 {
            scale = sql__pg_catalog__int4__z4rh(jsonpath_execution_numeric(
                context,
                JsonpathReference {
                    source: 2,
                    node: method.right,
                },
            ));
        };
        if let Int4Value::Error(_) = scale {
            return NumericValue::Error(make_sql_error_message(JSONPATH_METHOD_NON_NUMERIC, "scale of jsonpath item method .decimal() is out of range for type integer"));
        };
        if let Int4Value::Value(p) = precision {
            if let Int4Value::Value(s) = scale {
                if p < 1 || p > 1000 {
                    return NumericValue::Error(sql_error_with_two_i64(
                        JSONPATH_EXEC_PARAMETER,
                        "NUMERIC precision ",
                        p as i64,
                        " must be between 1 and ",
                        1000i64,
                        "",
                    ));
                };
                if s < -1000 || s > 1000 {
                    return NumericValue::Error(sql_error_with_two_i64(
                        JSONPATH_EXEC_PARAMETER,
                        "NUMERIC scale ",
                        s as i64,
                        " must be between -1000 and ",
                        1000i64,
                        "",
                    ));
                };
                let mut packed = s;
                if packed < 0 {
                    packed = packed + 2048;
                };
                return jsonpath_conversion_remap_numeric(
                    sql__pg_catalog__numeric__879l(
                        converted,
                        Int4Value::Value(p * 65536 + packed + 4),
                    ),
                    decimal_raw.as_str(),
                );
            };
        };
        let mut local_flavor_273_8: i32 = unresolved_flavor; if let Int4Value::Unknown = precision { if local_flavor_273_8 < 1 { local_flavor_273_8 = 1; }; }; if let Int4Value::Unimplemented = precision { local_flavor_273_8 = 2; }; return numeric_unresolved(local_flavor_273_8);
    };
    converted
}

fn jsonpath_conversion_remap_numeric(value: NumericValue, argument: &str) -> NumericValue {
    if let NumericValue::Error(_) = value {
        return NumericValue::Error(jsonpath_conversion_invalid_argument(
            argument, "decimal", "numeric",
        ));
    };
    value
}

fn jsonpath_conversion_text_predicate(
    kind: i32,
    left: TextValue,
    right: TextValue,
    utf8: bool,
) -> JsonpathPredicateValue {
    if let TextValue::Value(first) = left {
        if let TextValue::Value(second) = right {
            let a: Vec<char> = first.chars().collect();
            let b: Vec<char> = second.chars().collect();
            let mut index: usize = 0;
            let mut unicode = false;
            while index < a.len() {
                if a[index] as i32 > 127 {
                    unicode = true;
                };
                index += 1;
            }
            index = 0;
            while index < b.len() {
                if b[index] as i32 > 127 {
                    unicode = true;
                };
                index += 1;
            }
            if unicode && utf8 == false {
                return JsonpathPredicateValue {
                    state: 0,
                    deferred: 1,
                };
            };
            index = 0;
            let mut order: i32 = 0;
            while index < a.len() && index < b.len() && order == 0 {
                let x = a[index] as i32;
                let y = b[index] as i32;
                if x < y {
                    order = -1;
                };
                if x > y {
                    order = 1;
                };
                index += 1;
            }
            if order == 0 {
                if a.len() < b.len() {
                    order = -1;
                };
                if a.len() > b.len() {
                    order = 1;
                };
            };
            let mut result = false;
            if kind == JSONPATH_NODE_STARTS {
                result = b.len() <= a.len();
                index = 0;
                while result && index < b.len() {
                    if a[index] != b[index] {
                        result = false;
                    };
                    index += 1;
                }
            };
            if kind == JSONPATH_NODE_EQ {
                result = order == 0;
            };
            if kind == JSONPATH_NODE_NE {
                result = order != 0;
            };
            if kind == JSONPATH_NODE_LT {
                result = order < 0;
            };
            if kind == JSONPATH_NODE_LE {
                result = order <= 0;
            };
            if kind == JSONPATH_NODE_GT {
                result = order > 0;
            };
            if kind == JSONPATH_NODE_GE {
                result = order >= 0;
            };
            let mut state: i32 = 1;
            if result {
                state = 2;
            };
            return JsonpathPredicateValue {
                state: state,
                deferred: 0,
            };
        };
    };
    JsonpathPredicateValue {
        state: 0,
        deferred: 2,
    }
}
