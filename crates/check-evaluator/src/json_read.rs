#[derive(Clone, Copy)]
struct JsonReadToken {
    start: usize,
    end: usize,
    kind: i32,
    syntax: i32,
}

const JSON_READ_END: i32 = 0;
const JSON_READ_QUOTE: i32 = 1;
const JSON_READ_ATOM: i32 = 2;
const JSON_READ_OBJECT_OPEN: i32 = 3;
const JSON_READ_OBJECT_CLOSE: i32 = 4;
const JSON_READ_ARRAY_OPEN: i32 = 5;
const JSON_READ_ARRAY_CLOSE: i32 = 6;
const JSON_READ_COLON: i32 = 7;
const JSON_READ_COMMA: i32 = 8;
const JSON_READ_ZERO: u32 = 3484949;
const JSON_READ_NON_ARRAY: u32 = 3452619;

const JSON_READ_INVALID_TEXT: u32 = 3484946;

fn json_read_next_token(source: &JsonSyntaxSource, begin: usize) -> JsonReadToken {
    let mut start = begin;
    while start < source.characters.len() && json_syntax_space(source.characters[start]) {
        start += 1;
    }
    let token = json_syntax_read_token(source, start);
    let mut kind = JSON_READ_ATOM;
    if token.kind == JSON_SYNTAX_STRING {
        kind = JSON_READ_QUOTE;
    } else if token.kind == JSON_SYNTAX_OBJECT_START {
        kind = JSON_READ_OBJECT_OPEN;
    } else if token.kind == JSON_SYNTAX_OBJECT_END {
        kind = JSON_READ_OBJECT_CLOSE;
    } else if token.kind == JSON_SYNTAX_ARRAY_START {
        kind = JSON_READ_ARRAY_OPEN;
    } else if token.kind == JSON_SYNTAX_ARRAY_END {
        kind = JSON_READ_ARRAY_CLOSE;
    } else if token.kind == JSON_SYNTAX_COLON {
        kind = JSON_READ_COLON;
    } else if token.kind == JSON_SYNTAX_COMMA {
        kind = JSON_READ_COMMA;
    } else if token.kind == JSON_SYNTAX_END {
        kind = JSON_READ_END;
    };
    JsonReadToken {
        start: start,
        end: token.end,
        kind: kind,
        syntax: token.kind,
    }
}

fn json_read_hex(character: char) -> i32 {
    let code = character as i32;
    if code >= 48 && code <= 57 {
        return code - 48;
    };
    if code >= 65 && code <= 70 {
        return code - 55;
    };
    code - 87
}

fn json_read_decode_string_context(
    source: &JsonSyntaxSource,
    token: JsonReadToken,
    utf8: bool,
) -> TextValue {
    let unresolved_flavor: i32 = 0;
    let mut position = token.start + 1;
    let mut high: i32 = -1;
    let mut output = String::new();
    while position < source.characters.len() {
        let character = source.characters[position];
        position += 1;
        if character == '"' {
            if high >= 0 {
                return TextValue::Error(make_sql_error_message(JSON_READ_INVALID_TEXT, "invalid input syntax for type json"));
            };
            return TextValue::Value(output);
        };
        if (character as i32) < 32 {
            return TextValue::Error(make_sql_error_message(JSON_READ_INVALID_TEXT, "invalid input syntax for type json"));
        };
        if character == '\\' {
            if position == source.characters.len() {
                return TextValue::Error(make_sql_error_message(JSON_READ_INVALID_TEXT, "invalid input syntax for type json"));
            };
            let escape = source.characters[position];
            position += 1;
            if escape == 'u' {
                let mut code: i32 = 0;
                let mut digit: usize = 0;
                while digit < 4 {
                    if position == source.characters.len()
                        || json_syntax_hex(source.characters[position]) == false
                    {
                        return TextValue::Error(make_sql_error_message(JSON_READ_INVALID_TEXT, "invalid input syntax for type json"));
                    };
                    code = code * 16 + json_read_hex(source.characters[position]);
                    position += 1;
                    digit += 1;
                }
                if code >= 55296 && code <= 56319 {
                    if high >= 0 {
                        return TextValue::Error(make_sql_error_message(JSON_READ_INVALID_TEXT, "invalid input syntax for type json"));
                    };
                    high = code;
                } else {
                    if code >= 56320 && code <= 57343 {
                        if high < 0 {
                            return TextValue::Error(make_sql_error_message(JSON_READ_INVALID_TEXT, "invalid input syntax for type json"));
                        };
                        code = 65536 + (high - 55296) * 1024 + code - 56320;
                        high = -1;
                    };
                    if high >= 0 {
                        return TextValue::Error(make_sql_error_message(JSON_READ_INVALID_TEXT, "invalid input syntax for type json"));
                    };
                    if code == 0 {
                        return TextValue::Error(make_sql_error_message(JSON_READ_ZERO, "unsupported Unicode escape sequence"));
                    };
                    if code > 127 && utf8 == false {
                        return text_unresolved(resolution_context(unresolved_flavor));
                    };
                    output.push(char::from_u32(code as u32).unwrap_or(' '));
                };
            } else {
                if high >= 0 {
                    return TextValue::Error(make_sql_error_message(JSON_READ_INVALID_TEXT, "invalid input syntax for type json"));
                };
                let mut decoded = escape;
                if escape == 'b' {
                    decoded = '\u{0008}';
                } else if escape == 'f' {
                    decoded = '\u{000c}';
                } else if escape == 'n' {
                    decoded = '\n';
                } else if escape == 'r' {
                    decoded = '\r';
                } else if escape == 't' {
                    decoded = '\t';
                } else if escape != '"' && escape != '\\' && escape != '/' {
                    return TextValue::Error(make_sql_error_message(JSON_READ_INVALID_TEXT, "invalid input syntax for type json"));
                };
                output.push(decoded);
            };
        } else {
            if high >= 0 {
                return TextValue::Error(make_sql_error_message(JSON_READ_INVALID_TEXT, "invalid input syntax for type json"));
            };
            output.push(character);
        };
    }
    TextValue::Error(make_sql_error_message(JSON_READ_INVALID_TEXT, "invalid input syntax for type json"))
}

fn json_read_slice(source: &JsonSyntaxSource, start: usize, end: usize) -> TextValue {
    let mut output = String::new();
    let mut position = start;
    while position < end {
        output.push(source.characters[position]);
        position += 1;
    }
    TextValue::Value(output)
}

fn json_read_array_count(source: &JsonSyntaxSource) -> i64 {
    let mut depth: usize = 0;
    let mut position: usize = 0;
    let mut count: i64 = 0i64;
    let mut expecting = true;
    while position < source.characters.len() {
        let token = json_read_next_token(source, position);
        if token.kind == JSON_READ_END {
            return count;
        };
        if depth == 1 {
            if token.kind == JSON_READ_COMMA {
                expecting = true;
            } else if expecting
                && (token.kind == JSON_READ_QUOTE
                    || token.kind == JSON_READ_ATOM
                    || token.kind == JSON_READ_ARRAY_OPEN
                    || token.kind == JSON_READ_OBJECT_OPEN)
            {
                count = count + 1i64;
                expecting = false;
            };
        };
        if token.kind == JSON_READ_OBJECT_OPEN || token.kind == JSON_READ_ARRAY_OPEN {
            depth += 1;
        } else if token.kind == JSON_READ_OBJECT_CLOSE || token.kind == JSON_READ_ARRAY_CLOSE {
            depth = depth - 1;
        };
        position = token.end;
    }
    count
}

fn json_read_select(value: &str, key: &str, index: i32, object: bool, as_text: bool, utf8: bool) -> TextValue {
    let unresolved_flavor: i32 = 0;
    let source = JsonSyntaxSource {
        characters: value.chars().collect(),
    };
    let root = json_read_next_token(&source, 0);
    let root_object = root.kind == JSON_READ_OBJECT_OPEN;
    let root_array = root.kind == JSON_READ_ARRAY_OPEN;
    let mut wanted = index as i64;
    if wanted < 0i64 && root_array {
        wanted = json_read_array_count(&source) + wanted;
    };
    let mut depth: usize = 0;
    let mut position: usize = 0;
    let mut state: i32 = 0;
    if root_array {
        state = 2;
    };
    let mut matched = false;
    let mut element: i64 = 0i64;
    let mut capture = false;
    let mut capture_depth: usize = 0;
    let mut capture_start: usize = 0;
    let mut result = TextValue::Null;
    while position < source.characters.len() {
        let token = json_read_next_token(&source, position);
        if token.kind == JSON_READ_END {
            return result;
        };
        let mut decoded = TextValue::Null;
        if token.kind == JSON_READ_QUOTE {
            decoded = json_read_decode_string_context(&source, token, utf8);
            if let TextValue::Error(error) = decoded {
                return TextValue::Error(error);
            };
            let mut condition_flavor_238_12: i32 = unresolved_flavor; if let TextValue::Unknown = decoded { if condition_flavor_238_12 < 1 { condition_flavor_238_12 = 1; }; }; if let TextValue::Unimplemented = decoded { condition_flavor_238_12 = 2; }; if (decoded == TextValue::Unknown || decoded == TextValue::Unimplemented) || decoded == TextValue::NonNull {
                return text_unresolved(condition_flavor_238_12);
            };
        };
        if depth == 1 {
            if root_object && state == 0 && token.kind == JSON_READ_QUOTE {
                let decoded_name = decoded.clone();
                if let TextValue::Value(name) = decoded_name {
                    matched = name.as_str() == key;
                };
                state = 1;
            } else if token.kind == JSON_READ_COLON && root_object {
                state = 2;
            } else if token.kind == JSON_READ_COMMA {
                state = 0;
                if root_array {
                    state = 2;
                };
            } else if state == 2
                && (token.kind == JSON_READ_QUOTE
                    || token.kind == JSON_READ_ATOM
                    || token.kind == JSON_READ_ARRAY_OPEN
                    || token.kind == JSON_READ_OBJECT_OPEN)
            {
                let selected = (object && root_object && matched)
                    || (object == false && root_array && element == wanted);
                element = element + 1i64;
                state = 3;
                if selected {
                    if token.kind == JSON_READ_ARRAY_OPEN || token.kind == JSON_READ_OBJECT_OPEN {
                        capture = true;
                        capture_depth = depth;
                        capture_start = token.start;
                    } else if as_text && token.kind == JSON_READ_QUOTE {
                        result = decoded.clone();
                    } else if as_text
                        && token.kind == JSON_READ_ATOM
                        && source.characters[token.start] == 'n'
                    {
                        result = TextValue::Null;
                    } else {
                        result = json_read_slice(&source, token.start, token.end);
                    };
                };
            };
        };
        if token.kind == JSON_READ_OBJECT_OPEN || token.kind == JSON_READ_ARRAY_OPEN {
            depth += 1;
        } else if token.kind == JSON_READ_OBJECT_CLOSE || token.kind == JSON_READ_ARRAY_CLOSE {
            depth = depth - 1;
            if capture && depth == capture_depth {
                result = json_read_slice(&source, capture_start, token.end);
                capture = false;
            };
        };
        position = token.end;
    }
    result
}

pub fn json_read_field(input: JsonValue, key: TextValue, as_text: bool) -> TextValue {
    json_read_field_context(input,key,as_text,false)
}

pub fn json_read_field_context(input: JsonValue, key: TextValue, as_text: bool, utf8: bool) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let JsonValue::Unknown = input { unresolved_flavor = 1; };
    if let JsonValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unknown = key { unresolved_flavor = 1; };
    if let TextValue::NonNull = key { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let JsonValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Unimplemented = key { unresolved_flavor = 2; };
    if let JsonValue::Error(error) = input {
        return TextValue::Error(error);
    };
    if let TextValue::Error(error) = key {
        return TextValue::Error(error);
    };
    let mut condition_flavor_314_4: i32 = unresolved_flavor; if let JsonValue::Unknown = input { if condition_flavor_314_4 < 1 { condition_flavor_314_4 = 1; }; }; if let JsonValue::Unknown = input {
        return text_unresolved(condition_flavor_314_4);
    }; let mut condition_flavor_316_7: i32 = unresolved_flavor; if let JsonValue::Unimplemented = input { condition_flavor_316_7 = 2; }; if let JsonValue::Unimplemented = input {
        return text_unresolved(condition_flavor_316_7);
    };
    let mut condition_flavor_319_4: i32 = unresolved_flavor; if let TextValue::Unknown = key { if condition_flavor_319_4 < 1 { condition_flavor_319_4 = 1; }; }; if let TextValue::Unimplemented = key { condition_flavor_319_4 = 2; }; if (key == TextValue::Unknown || key == TextValue::Unimplemented) || key == TextValue::NonNull {
        return text_unresolved(condition_flavor_319_4);
    };
    if let JsonValue::Null = input {
        return TextValue::Null;
    };
    if let TextValue::Null = key {
        return TextValue::Null;
    };
    if let JsonValue::Value(value) = input {
        if let TextValue::Value(name) = key {
            return json_read_select(value.source.as_str(), name.as_str(), 0, true, as_text,utf8);
        };
    };
    text_unresolved(unresolved_flavor)
}

pub fn json_read_element(input: JsonValue, index: Int4Value, as_text: bool) -> TextValue {
    json_read_element_context(input,index,as_text,false)
}

pub fn json_read_element_context(input: JsonValue, index: Int4Value, as_text: bool, utf8: bool) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let JsonValue::Unknown = input { unresolved_flavor = 1; };
    if let JsonValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let Int4Value::Unknown = index { unresolved_flavor = 1; };
    if let JsonValue::Unimplemented = input { unresolved_flavor = 2; };
    if let Int4Value::Unimplemented = index { unresolved_flavor = 2; };
    if let JsonValue::Error(error) = input {
        return TextValue::Error(error);
    };
    if let Int4Value::Error(error) = index {
        return TextValue::Error(error);
    };
    let mut condition_flavor_352_4: i32 = unresolved_flavor; if let JsonValue::Unknown = input { if condition_flavor_352_4 < 1 { condition_flavor_352_4 = 1; }; }; if let JsonValue::Unknown = input {
        return text_unresolved(condition_flavor_352_4);
    }; let mut condition_flavor_354_7: i32 = unresolved_flavor; if let JsonValue::Unimplemented = input { condition_flavor_354_7 = 2; }; if let JsonValue::Unimplemented = input {
        return text_unresolved(condition_flavor_354_7);
    };
    let mut condition_flavor_357_4: i32 = unresolved_flavor; if let Int4Value::Unknown = index { if condition_flavor_357_4 < 1 { condition_flavor_357_4 = 1; }; }; if let Int4Value::Unimplemented = index { condition_flavor_357_4 = 2; }; if index == Int4Value::Unknown || index == Int4Value::Unimplemented {
        return text_unresolved(condition_flavor_357_4);
    };
    if let JsonValue::Null = input {
        return TextValue::Null;
    };
    if let Int4Value::Null = index {
        return TextValue::Null;
    };
    if let JsonValue::Value(value) = input {
        if let Int4Value::Value(number) = index {
            return json_read_select(value.source.as_str(), "", number, false, as_text,utf8);
        };
    };
    text_unresolved(unresolved_flavor)
}

pub fn json_read_length(input: JsonValue) -> Int4Value {
    let mut unresolved_flavor: i32 = 0;
    if let JsonValue::Unknown = input { unresolved_flavor = 1; };
    if let JsonValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let JsonValue::Unimplemented = input { unresolved_flavor = 2; };
    if let JsonValue::Error(error) = input {
        return Int4Value::Error(error);
    };
    if let JsonValue::Null = input {
        return Int4Value::Null;
    };
    if let JsonValue::Value(value) = input {
        if value.kind == 6 {
            return Int4Value::Error(make_sql_error_message(
                JSON_READ_NON_ARRAY,
                "cannot get array length of a non-array",
            ));
        };
        if value.kind != 5 {
            return Int4Value::Error(make_sql_error_message(
                JSON_READ_NON_ARRAY,
                "cannot get array length of a scalar",
            ));
        };
        let source = JsonSyntaxSource {
            characters: value.source.chars().collect(),
        };
        let count = json_read_array_count(&source);
        return make_int4_value(count as i32);
    };
    int4_unresolved(unresolved_flavor)
}

pub fn json_read_input_scalar(input: JsonValue, quoted: bool, utf8: bool) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let JsonValue::Unknown = input { unresolved_flavor = 1; };
    if let JsonValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let JsonValue::Unimplemented = input { unresolved_flavor = 2; };
    if let JsonValue::Error(error) = input {
        return TextValue::Error(error);
    };
    if let JsonValue::Null = input {
        return TextValue::Null;
    };
    if let JsonValue::Value(value) = input {
        if value.kind == 0 {
            return TextValue::Null;
        };
        if value.kind == 4 {
            let source = JsonSyntaxSource { characters: value.source.chars().collect() };
            let token = json_read_next_token(&source, 0);
            let decoded = json_read_decode_string_context(&source, token, utf8);
            if quoted {
                if let TextValue::Value(text) = decoded {
                    let result = json_quote_string(text.as_str());
                    return TextValue::Value(result);
                };
            };
            return decoded;
        };
        return TextValue::Value(value.source);
    };
    text_unresolved(unresolved_flavor)
}

pub fn json_read_object_ready(input: JsonValue, utf8: bool) -> CheckOutcome {
    let mut unresolved_flavor: i32 = 0;
    if let JsonValue::Unknown = input { unresolved_flavor = 1; };
    if let JsonValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let JsonValue::Unimplemented = input { unresolved_flavor = 2; };
    if let JsonValue::Value(value) = input {
        let kind = value.kind;
        let source = JsonValue::Value(value);
        let mut checked = TextValue::Null;
        if kind == 4 {
            checked = json_read_input_scalar(source, false, utf8);
        } else if kind == 6 {
            let key = make_text_value("");
            checked = json_read_field_context(source, key, false, utf8);
        };
        if let TextValue::Error(error) = checked {
            return CheckOutcome::Error(error);
        };
        let mut condition_flavor_445_8: i32 = unresolved_flavor; if let TextValue::Unknown = checked { if condition_flavor_445_8 < 1 { condition_flavor_445_8 = 1; }; }; if let TextValue::Unimplemented = checked { condition_flavor_445_8 = 2; }; if (checked == TextValue::Unknown || checked == TextValue::Unimplemented) || checked == TextValue::NonNull {
            return check_unresolved(condition_flavor_445_8);
        };
        if kind == 6 {
            return CheckOutcome::True;
        };
        if kind == 5 {
            return CheckOutcome::Error(make_sql_error_message(
                JSON_READ_NON_ARRAY,
                "cannot call populate_composite on an array",
            ));
        };
        return CheckOutcome::Error(make_sql_error_message(
            JSON_READ_NON_ARRAY,
            "cannot call populate_composite on a scalar",
        ));
    };
    if let JsonValue::Error(error) = input {
        return CheckOutcome::Error(error);
    };
    check_unresolved(unresolved_flavor)
}

pub fn json_kind_text(kind: i32) -> TextValue {
    let unresolved_flavor: i32 = 0;
    if kind == 0 {
        return make_text_value("null");
    };
    if kind == 1 || kind == 2 {
        return make_text_value("boolean");
    };
    if kind == 3 {
        return make_text_value("number");
    };
    if kind == 4 {
        return make_text_value("string");
    };
    if kind == 5 {
        return make_text_value("array");
    };
    if kind == 6 {
        return make_text_value("object");
    };
    text_unresolved(unresolved_flavor)
}
