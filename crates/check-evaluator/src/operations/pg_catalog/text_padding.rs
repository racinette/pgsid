const TEXT_BUILD_LIMIT_ERROR: u32 = 8584704;

fn text_build_octets(value: &str) -> i64 {
    let characters: Vec<char> = value.chars().collect();
    let mut size: i64 = 0i64;
    let mut index: usize = 0;
    while index < characters.len() {
        let code = characters[index] as i32;
        let mut width: i64 = 1i64;
        if code >= 128 {
            width = 2i64;
        }
        if code >= 2048 {
            width = 3i64;
        }
        if code >= 65536 {
            width = 4i64;
        }
        size = size + width;
        index += 1;
    }
    size
}

fn text_padding(input: TextValue, length: Int4Value, fill: TextValue, right: bool) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let Int4Value::Unknown = length { unresolved_flavor = 1; };
    if let TextValue::Unknown = fill { unresolved_flavor = 1; };
    if let TextValue::NonNull = fill { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let Int4Value::Unimplemented = length { unresolved_flavor = 2; };
    if let TextValue::Unimplemented = fill { unresolved_flavor = 2; };
    if let TextValue::Error(error) = input {
        return TextValue::Error(error);
    }
    if let Int4Value::Error(error) = length {
        return TextValue::Error(error);
    }
    if let TextValue::Error(error) = fill {
        return TextValue::Error(error);
    }
    let mut condition_flavor_42_4: i32 = unresolved_flavor; if let TextValue::Unknown = input { if condition_flavor_42_4 < 1 { condition_flavor_42_4 = 1; }; }; if let TextValue::Unimplemented = input { condition_flavor_42_4 = 2; }; if let Int4Value::Unknown = length { if condition_flavor_42_4 < 1 { condition_flavor_42_4 = 1; }; }; if let Int4Value::Unimplemented = length { condition_flavor_42_4 = 2; }; if let TextValue::Unknown = fill { if condition_flavor_42_4 < 1 { condition_flavor_42_4 = 1; }; }; if let TextValue::Unimplemented = fill { condition_flavor_42_4 = 2; }; if ((input == TextValue::Unknown || input == TextValue::Unimplemented) || input == TextValue::NonNull) || (length == Int4Value::Unknown || length == Int4Value::Unimplemented) || ((fill == TextValue::Unknown || fill == TextValue::Unimplemented) || fill == TextValue::NonNull) {
        return text_unresolved(condition_flavor_42_4);
    }
    if input == TextValue::Null || length == Int4Value::Null || fill == TextValue::Null {
        return TextValue::Null;
    }
    if let TextValue::Value(text) = input {
        if let Int4Value::Value(requested) = length {
            if let TextValue::Value(padding) = fill {
                let characters: Vec<char> = text.chars().collect();
                let members: Vec<char> = padding.chars().collect();
                let mut count = requested;
                if count < 0 {
                    count = 0;
                }
                let mut end: usize = 0;
                let mut kept: i32 = 0;
                while end < characters.len() && kept < count {
                    end += 1;
                    kept = kept + 1;
                }
                if members.len() == 0 {
                    count = kept;
                }
                if count >= 268435455 {
                    return TextValue::Error(make_sql_error_message(TEXT_BUILD_LIMIT_ERROR, "requested length too large"));
                }
                let padding_count = count - kept;
                let mut output = String::new();
                let mut index: usize = 0;
                if right {
                    while index < end {
                        output.push(characters[index]);
                        index += 1;
                    }
                }
                // The fill's whole turns are appended as one run, so that a long padding is
                // built in a few appends; its last turn is cut short.
                let mut turn: i32 = 0;
                index = 0;
                while index < members.len() {
                    turn = turn + 1;
                    index += 1;
                }
                if turn > 0 {
                    output.push_str(text_repeated(padding.as_str(), padding_count / turn).as_str());
                    let mut rest = padding_count % turn;
                    index = 0;
                    while rest > 0 {
                        output.push(members[index]);
                        index += 1;
                        rest = rest - 1;
                    }
                }
                if right == false {
                    index = 0;
                    while index < end {
                        output.push(characters[index]);
                        index += 1;
                    }
                }
                return TextValue::Value(output);
            }
        }
    }
    text_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__lpad__ezhf(
    input: TextValue,
    length: Int4Value,
    fill: TextValue,
) -> TextValue {
    text_padding(input, length, fill, false)
}

pub fn sql__pg_catalog__lpad__lqi7(input: TextValue, length: Int4Value) -> TextValue {
    if let TextValue::Error(error) = input {
        return TextValue::Error(error);
    }
    if let Int4Value::Error(error) = length {
        return TextValue::Error(error);
    }
    // The SQL body is one strict call on the arguments, so a NULL decides beside an unknown.
    if input == TextValue::Null || length == Int4Value::Null {
        return TextValue::Null;
    }
    text_padding(input, length, TextValue::Value(" ".to_owned()), false)
}

pub fn sql__pg_catalog__rpad__bw5z(
    input: TextValue,
    length: Int4Value,
    fill: TextValue,
) -> TextValue {
    text_padding(input, length, fill, true)
}

pub fn sql__pg_catalog__rpad__53f6(input: TextValue, length: Int4Value) -> TextValue {
    if let TextValue::Error(error) = input {
        return TextValue::Error(error);
    }
    if let Int4Value::Error(error) = length {
        return TextValue::Error(error);
    }
    // The SQL body is one strict call on the arguments, so a NULL decides beside an unknown.
    if input == TextValue::Null || length == Int4Value::Null {
        return TextValue::Null;
    }
    text_padding(input, length, TextValue::Value(" ".to_owned()), true)
}

pub fn sql__pg_catalog__repeat__f0fb(input: TextValue, length: Int4Value) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let Int4Value::Unknown = length { unresolved_flavor = 1; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let Int4Value::Unimplemented = length { unresolved_flavor = 2; };
    if let TextValue::Error(error) = input {
        return TextValue::Error(error);
    }
    if let Int4Value::Error(error) = length {
        return TextValue::Error(error);
    }
    let mut condition_flavor_157_4: i32 = unresolved_flavor; if let TextValue::Unknown = input { if condition_flavor_157_4 < 1 { condition_flavor_157_4 = 1; }; }; if let TextValue::Unimplemented = input { condition_flavor_157_4 = 2; }; if let Int4Value::Unknown = length { if condition_flavor_157_4 < 1 { condition_flavor_157_4 = 1; }; }; if let Int4Value::Unimplemented = length { condition_flavor_157_4 = 2; }; if ((input == TextValue::Unknown || input == TextValue::Unimplemented) || input == TextValue::NonNull) || (length == Int4Value::Unknown || length == Int4Value::Unimplemented) {
        return text_unresolved(condition_flavor_157_4);
    }
    if input == TextValue::Null || length == Int4Value::Null {
        return TextValue::Null;
    }
    if let TextValue::Value(text) = input {
        if let Int4Value::Value(requested) = length {
            if requested <= 0 {
                return TextValue::Value(String::new());
            }
            let size = text_build_octets(text.as_str());
            if size == 0i64 {
                return TextValue::Value(String::new());
            }
            if size * requested as i64 > 1073741819i64 {
                return TextValue::Error(make_sql_error_message(TEXT_BUILD_LIMIT_ERROR, "requested length too large"));
            }
            return TextValue::Value(text_repeated(text.as_str(), requested));
        }
    }
    text_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__translate__txpt(
    input: TextValue,
    from: TextValue,
    to: TextValue,
) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unknown = from { unresolved_flavor = 1; };
    if let TextValue::NonNull = from { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unknown = to { unresolved_flavor = 1; };
    if let TextValue::NonNull = to { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Unimplemented = from { unresolved_flavor = 2; };
    if let TextValue::Unimplemented = to { unresolved_flavor = 2; };
    if let TextValue::Error(error) = input {
        return TextValue::Error(error);
    }
    if let TextValue::Error(error) = from {
        return TextValue::Error(error);
    }
    if let TextValue::Error(error) = to {
        return TextValue::Error(error);
    }
    let mut condition_flavor_215_4: i32 = unresolved_flavor; if let TextValue::Unknown = input { if condition_flavor_215_4 < 1 { condition_flavor_215_4 = 1; }; }; if let TextValue::Unimplemented = input { condition_flavor_215_4 = 2; }; if let TextValue::Unknown = from { if condition_flavor_215_4 < 1 { condition_flavor_215_4 = 1; }; }; if let TextValue::Unimplemented = from { condition_flavor_215_4 = 2; }; if let TextValue::Unknown = to { if condition_flavor_215_4 < 1 { condition_flavor_215_4 = 1; }; }; if let TextValue::Unimplemented = to { condition_flavor_215_4 = 2; }; if ((input == TextValue::Unknown || input == TextValue::Unimplemented) || input == TextValue::NonNull) || ((from == TextValue::Unknown || from == TextValue::Unimplemented) || from == TextValue::NonNull) || ((to == TextValue::Unknown || to == TextValue::Unimplemented) || to == TextValue::NonNull) {
        return text_unresolved(condition_flavor_215_4);
    }
    if input == TextValue::Null || from == TextValue::Null || to == TextValue::Null {
        return TextValue::Null;
    }
    if let TextValue::Value(text) = input {
        if let TextValue::Value(source) = from {
            if let TextValue::Value(target) = to {
                if text_build_octets(text.as_str()) > 268435454i64 {
                    return TextValue::Error(make_sql_error_message(TEXT_BUILD_LIMIT_ERROR, "requested length too large"));
                }
                let characters: Vec<char> = text.chars().collect();
                let before: Vec<char> = source.chars().collect();
                let after: Vec<char> = target.chars().collect();
                let mut output = String::new();
                let mut index: usize = 0;
                while index < characters.len() {
                    let mut member: usize = 0;
                    while member < before.len() && before[member] != characters[index] {
                        member += 1;
                    }
                    if member < before.len() {
                        if member < after.len() {
                            output.push(after[member]);
                        }
                    } else {
                        output.push(characters[index]);
                    };
                    index += 1;
                }
                return TextValue::Value(output);
            }
        }
    }
    text_unresolved(unresolved_flavor)
}
