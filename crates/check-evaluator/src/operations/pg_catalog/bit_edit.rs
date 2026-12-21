const BIT_ARRAY_SUBSCRIPT_ERROR: u32 = 3452630;
const BIT_PROGRAM_LIMIT_EXCEEDED: u32 = 8584704;

fn bit_concat_length(left: i32, right: i32) -> Int4Value {
    if left > BIT_MAX_LENGTH - right {
        return Int4Value::Error(make_sql_error_message(
            BIT_PROGRAM_LIMIT_EXCEEDED,
            "bit string length exceeds the maximum allowed (2147483640)",
        ));
    }
    Int4Value::Value(left + right)
}

pub fn sql__pg_catalog__bitcat__t5mn(left: BitValue, right: BitValue) -> BitValue {
    let mut unresolved_flavor: i32 = 0;
    if let BitValue::Unknown = left { unresolved_flavor = 1; };
    if let BitValue::Unknown = right { unresolved_flavor = 1; };
    if let BitValue::Unimplemented = left { unresolved_flavor = 2; };
    if let BitValue::Unimplemented = right { unresolved_flavor = 2; };
    if let BitValue::Error(error) = left {
        return BitValue::Error(error);
    }
    if let BitValue::Error(error) = right {
        return BitValue::Error(error);
    }
    let mut condition_flavor_23_4: i32 = unresolved_flavor; if let BitValue::Unknown = left { if condition_flavor_23_4 < 1 { condition_flavor_23_4 = 1; }; }; if let BitValue::Unimplemented = left { condition_flavor_23_4 = 2; }; if let BitValue::Unknown = right { if condition_flavor_23_4 < 1 { condition_flavor_23_4 = 1; }; }; if let BitValue::Unimplemented = right { condition_flavor_23_4 = 2; }; if (left == BitValue::Unknown || left == BitValue::Unimplemented) || (right == BitValue::Unknown || right == BitValue::Unimplemented) {
        return bit_unresolved(condition_flavor_23_4);
    }
    if left == BitValue::Null || right == BitValue::Null {
        return BitValue::Null;
    }
    if let BitValue::Value(a) = left {
        if let BitValue::Value(b) = right {
            let length = bit_concat_length(a.length, b.length);
            if let Int4Value::Error(error) = length {
                return BitValue::Error(error);
            }
            return BitValue::Value(bit_payload_concat(&a, &b));
        }
    }
    bit_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__get_bit__ygqy(input: BitValue, position: Int4Value) -> Int4Value {
    let mut unresolved_flavor: i32 = 0;
    if let BitValue::Unknown = input { unresolved_flavor = 1; };
    if let Int4Value::Unknown = position { unresolved_flavor = 1; };
    if let BitValue::Unimplemented = input { unresolved_flavor = 2; };
    if let Int4Value::Unimplemented = position { unresolved_flavor = 2; };
    if let BitValue::Error(error) = input {
        return Int4Value::Error(error);
    }
    if let Int4Value::Error(error) = position {
        return Int4Value::Error(error);
    }
    let mut condition_flavor_57_4: i32 = unresolved_flavor; if let BitValue::Unknown = input { if condition_flavor_57_4 < 1 { condition_flavor_57_4 = 1; }; }; if let BitValue::Unimplemented = input { condition_flavor_57_4 = 2; }; if let Int4Value::Unknown = position { if condition_flavor_57_4 < 1 { condition_flavor_57_4 = 1; }; }; if let Int4Value::Unimplemented = position { condition_flavor_57_4 = 2; }; if (input == BitValue::Unknown || input == BitValue::Unimplemented) || (position == Int4Value::Unknown || position == Int4Value::Unimplemented) {
        return int4_unresolved(condition_flavor_57_4);
    }
    if input == BitValue::Null || position == Int4Value::Null {
        return Int4Value::Null;
    }
    if let BitValue::Value(value) = input {
        if let Int4Value::Value(offset) = position {
            let upper = (value.length as i64) - 1i64;
            if offset < 0 {
                return Int4Value::Error(sql_error_with_two_i64(
                    BIT_ARRAY_SUBSCRIPT_ERROR,
                    "bit index ",
                    offset as i64,
                    " out of valid range (0..",
                    upper,
                    ")",
                ));
            }
            if offset < value.length {
                if bit_payload_bit(&value, offset) {
                    return Int4Value::Value(1);
                }
                return Int4Value::Value(0);
            }
            return Int4Value::Error(sql_error_with_two_i64(
                BIT_ARRAY_SUBSCRIPT_ERROR,
                "bit index ",
                offset as i64,
                " out of valid range (0..",
                upper,
                ")",
            ));
        }
    }
    int4_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__set_bit__2mfa(
    input: BitValue,
    position: Int4Value,
    replacement: Int4Value,
) -> BitValue {
    let mut unresolved_flavor: i32 = 0;
    if let BitValue::Unknown = input { unresolved_flavor = 1; };
    if let Int4Value::Unknown = position { unresolved_flavor = 1; };
    if let Int4Value::Unknown = replacement { unresolved_flavor = 1; };
    if let BitValue::Unimplemented = input { unresolved_flavor = 2; };
    if let Int4Value::Unimplemented = position { unresolved_flavor = 2; };
    if let Int4Value::Unimplemented = replacement { unresolved_flavor = 2; };
    if let BitValue::Error(error) = input {
        return BitValue::Error(error);
    }
    if let Int4Value::Error(error) = position {
        return BitValue::Error(error);
    }
    if let Int4Value::Error(error) = replacement {
        return BitValue::Error(error);
    }
    let mut condition_flavor_108_4: i32 = unresolved_flavor; if let BitValue::Unknown = input { if condition_flavor_108_4 < 1 { condition_flavor_108_4 = 1; }; }; if let BitValue::Unimplemented = input { condition_flavor_108_4 = 2; }; if let Int4Value::Unknown = position { if condition_flavor_108_4 < 1 { condition_flavor_108_4 = 1; }; }; if let Int4Value::Unimplemented = position { condition_flavor_108_4 = 2; }; if let Int4Value::Unknown = replacement { if condition_flavor_108_4 < 1 { condition_flavor_108_4 = 1; }; }; if let Int4Value::Unimplemented = replacement { condition_flavor_108_4 = 2; }; if (input == BitValue::Unknown || input == BitValue::Unimplemented)
        || (position == Int4Value::Unknown || position == Int4Value::Unimplemented)
        || (replacement == Int4Value::Unknown || replacement == Int4Value::Unimplemented)
    {
        return bit_unresolved(condition_flavor_108_4);
    }
    if input == BitValue::Null || position == Int4Value::Null || replacement == Int4Value::Null {
        return BitValue::Null;
    }
    if let BitValue::Value(value) = input {
        if let Int4Value::Value(offset) = position {
            if let Int4Value::Value(bit) = replacement {
                let length = value.length;
                if offset < 0 || offset >= length {
                    return BitValue::Error(sql_error_with_two_i64(
                        BIT_ARRAY_SUBSCRIPT_ERROR,
                        "bit index ",
                        offset as i64,
                        " out of valid range (0..",
                        (length - 1) as i64,
                        ")",
                    ));
                }
                if bit != 0 && bit != 1 {
                    return BitValue::Error(make_sql_error_message(
                        SQLSTATE_INVALID_PARAMETER_VALUE,
                        "new bit must be 0 or 1",
                    ));
                }
                let target = usize::try_from(offset / 8).unwrap_or(0);
                let place = bit_power(7 - offset % 8);
                let mut output = bytea_empty();
                let mut index: usize = 0;
                while index < value.bytes.len() {
                    let mut byte = value.bytes[index] as i32;
                    if index == target {
                        let set = byte / place % 2 == 1;
                        if set && bit == 0 {
                            byte = byte - place;
                        }
                        if set == false && bit == 1 {
                            byte = byte + place;
                        }
                    }
                    output.push(byte as u8);
                    index += 1;
                }
                return BitValue::Value(BitPayload {
                    bytes: output,
                    length: length,
                });
            }
        }
    }
    bit_unresolved(unresolved_flavor)
}
