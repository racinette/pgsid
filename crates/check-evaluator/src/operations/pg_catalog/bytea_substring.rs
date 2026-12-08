const BYTEA_SUBSTRING_ERROR: u32 = 3452581;

fn bytea_substring(
    input: ByteaValue,
    position: Int4Value,
    length: Int4Value,
    has_length: bool,
) -> ByteaValue {
    let mut unresolved_flavor: i32 = 0;
    if let ByteaValue::Unknown = input { unresolved_flavor = 1; };
    if let ByteaValue::Unspecified(_width) = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let Int4Value::Unknown = position { unresolved_flavor = 1; };
    if let Int4Value::Unknown = length { unresolved_flavor = 1; };
    if let ByteaValue::Unimplemented = input { unresolved_flavor = 2; };
    if let Int4Value::Unimplemented = position { unresolved_flavor = 2; };
    if let Int4Value::Unimplemented = length { unresolved_flavor = 2; };
    if let ByteaValue::Error(error) = input {
        return ByteaValue::Error(error);
    }
    if let Int4Value::Error(error) = position {
        return ByteaValue::Error(error);
    }
    if let Int4Value::Error(error) = length {
        return ByteaValue::Error(error);
    }
    let mut condition_flavor_25_4: i32 = unresolved_flavor; if let ByteaValue::Unknown = input { if condition_flavor_25_4 < 1 { condition_flavor_25_4 = 1; }; }; if let ByteaValue::Unimplemented = input { condition_flavor_25_4 = 2; }; if let Int4Value::Unknown = position { if condition_flavor_25_4 < 1 { condition_flavor_25_4 = 1; }; }; if let Int4Value::Unimplemented = position { condition_flavor_25_4 = 2; }; if let Int4Value::Unknown = length { if condition_flavor_25_4 < 1 { condition_flavor_25_4 = 1; }; }; if let Int4Value::Unimplemented = length { condition_flavor_25_4 = 2; }; if (input == ByteaValue::Unknown || input == ByteaValue::Unimplemented)
        || (position == Int4Value::Unknown || position == Int4Value::Unimplemented)
        || (length == Int4Value::Unknown || length == Int4Value::Unimplemented)
    {
        return bytea_unresolved(condition_flavor_25_4);
    }
    if input == ByteaValue::Null || position == Int4Value::Null || length == Int4Value::Null {
        return ByteaValue::Null;
    }
    if let ByteaValue::Value(value) = input {
        if let Int4Value::Value(start) = position {
            if let Int4Value::Value(count) = length {
                if has_length && count < 0 {
                    return ByteaValue::Error(make_sql_error_message(
                        BYTEA_SUBSTRING_ERROR,
                        "negative substring length not allowed",
                    ));
                }
                let byte_length = bytea_payload_length(value.as_str());
                let mut first = start;
                if first < 1 {
                    first = 1;
                }
                let mut end = byte_length + 1;
                if has_length && start <= 2147483647 - count {
                    end = start + count;
                    if end > byte_length + 1 {
                        end = byte_length + 1;
                    }
                }
                let mut output = String::new();
                if first > byte_length || end <= first {
                    return ByteaValue::Value(output);
                }
                let chars: Vec<char> = value.chars().collect();
                let mut index: usize = 0;
                let mut current: i32 = 1;
                while index < chars.len() && current < end {
                    if current >= first {
                        output.push(chars[index]);
                        output.push(chars[index + 1]);
                    }
                    index = index + 2;
                    current = current + 1;
                }
                return ByteaValue::Value(output);
            }
        }
    }
    bytea_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__substring__2f07(input: ByteaValue, position: Int4Value) -> ByteaValue {
    bytea_substring(input, position, Int4Value::Value(0), false)
}

pub fn sql__pg_catalog__substring__b44k(
    input: ByteaValue,
    position: Int4Value,
    length: Int4Value,
) -> ByteaValue {
    bytea_substring(input, position, length, true)
}

pub fn sql__pg_catalog__substr__xbdy(input: ByteaValue, position: Int4Value) -> ByteaValue {
    bytea_substring(input, position, Int4Value::Value(0), false)
}

pub fn sql__pg_catalog__substr__jkup(
    input: ByteaValue,
    position: Int4Value,
    length: Int4Value,
) -> ByteaValue {
    bytea_substring(input, position, length, true)
}
