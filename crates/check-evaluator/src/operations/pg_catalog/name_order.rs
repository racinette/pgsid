// The server compares names with strncmp, whose result past its sign is the C library's.
pub fn sql__pg_catalog__btnamecmp__9x5j(left: TextValue, right: TextValue, memcmp_musl: bool, sign_only: bool) -> Int4Value {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = left { unresolved_flavor = 1; };
    if let TextValue::NonNull = left { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unknown = right { unresolved_flavor = 1; };
    if let TextValue::NonNull = right { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = left { unresolved_flavor = 2; };
    if let TextValue::Unimplemented = right { unresolved_flavor = 2; };
    if let TextValue::Error(error) = left {
        return Int4Value::Error(error);
    };
    if let TextValue::Error(error) = right {
        return Int4Value::Error(error);
    };
    let mut condition_flavor_13_4: i32 = unresolved_flavor; if let TextValue::Unknown = left { if condition_flavor_13_4 < 1 { condition_flavor_13_4 = 1; }; }; if let TextValue::Unimplemented = left { condition_flavor_13_4 = 2; }; if (left == TextValue::Unknown || left == TextValue::Unimplemented) || left == TextValue::NonNull {
        return int4_unresolved(condition_flavor_13_4);
    };
    let mut condition_flavor_16_4: i32 = unresolved_flavor; if let TextValue::Unknown = right { if condition_flavor_16_4 < 1 { condition_flavor_16_4 = 1; }; }; if let TextValue::Unimplemented = right { condition_flavor_16_4 = 2; }; if (right == TextValue::Unknown || right == TextValue::Unimplemented) || right == TextValue::NonNull {
        return int4_unresolved(condition_flavor_16_4);
    };
    if let TextValue::Null = left {
        return Int4Value::Null;
    };
    if let TextValue::Null = right {
        return Int4Value::Null;
    };
    if let TextValue::Value(a) = left {
        if let TextValue::Value(b) = right {
            let first_hex = text_binary_hex(a.as_str(), false);
            let second_hex = text_binary_hex(b.as_str(), false);
            let first: Vec<char> = first_hex.chars().collect();
            let second: Vec<char> = second_hex.chars().collect();
            let mut position: usize = 0;
            while position < first.len() || position < second.len() {
                let mut first_byte: i32 = 0;
                let mut second_byte: i32 = 0;
                if position < first.len() {
                    first_byte = hex_digit(first[position]) * 16 + hex_digit(first[position + 1]);
                };
                if position < second.len() {
                    second_byte =
                        hex_digit(second[position]) * 16 + hex_digit(second[position + 1]);
                };
                if first_byte != second_byte {
                    return memcmp_result(first_byte - second_byte, memcmp_musl || sign_only);
                };
                if first_byte == 0 {
                    return Int4Value::Value(0);
                };
                position += 2;
            }
            return Int4Value::Value(0);
        };
    };
    int4_unresolved(unresolved_flavor)
}
