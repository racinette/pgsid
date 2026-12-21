const BIT_STRING_LENGTH_MISMATCH: u32 = 3452622;
const BIT_MAX_LENGTH: i32 = 2147483640;
const BIT_COMBINE_AND: i32 = 0;
const BIT_COMBINE_OR: i32 = 1;
const BIT_COMBINE_XOR: i32 = 2;

fn bit_combine_byte(left: i32, right: i32, operation: i32) -> i32 {
    let mut result: i32 = 0;
    let mut place: i32 = 128;
    while place > 0 {
        let left_set = left / place % 2 == 1;
        let right_set = right / place % 2 == 1;
        let mut set = left_set && right_set;
        if operation == BIT_COMBINE_OR {
            set = left_set || right_set;
        }
        if operation == BIT_COMBINE_XOR {
            set = left_set != right_set;
        }
        if set {
            result = result + place;
        }
        place = place / 2;
    }
    result
}

fn bit_combine(left: BitValue, right: BitValue, operation: i32) -> BitValue {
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
    let mut condition_flavor_19_4: i32 = unresolved_flavor; if let BitValue::Unknown = left { if condition_flavor_19_4 < 1 { condition_flavor_19_4 = 1; }; }; if let BitValue::Unimplemented = left { condition_flavor_19_4 = 2; }; if let BitValue::Unknown = right { if condition_flavor_19_4 < 1 { condition_flavor_19_4 = 1; }; }; if let BitValue::Unimplemented = right { condition_flavor_19_4 = 2; }; if (left == BitValue::Unknown || left == BitValue::Unimplemented) || (right == BitValue::Unknown || right == BitValue::Unimplemented) {
        return bit_unresolved(condition_flavor_19_4);
    }
    if left == BitValue::Null || right == BitValue::Null {
        return BitValue::Null;
    }
    if let BitValue::Value(a) = left {
        if let BitValue::Value(b) = right {
            if a.length != b.length {
                if operation == BIT_COMBINE_OR {
                    return BitValue::Error(make_sql_error_message(
                        BIT_STRING_LENGTH_MISMATCH,
                        "cannot OR bit strings of different sizes",
                    ));
                }
                if operation == BIT_COMBINE_XOR {
                    return BitValue::Error(make_sql_error_message(
                        BIT_STRING_LENGTH_MISMATCH,
                        "cannot XOR bit strings of different sizes",
                    ));
                }
                return BitValue::Error(make_sql_error_message(
                    BIT_STRING_LENGTH_MISMATCH,
                    "cannot AND bit strings of different sizes",
                ));
            }
            let mut output = bytea_empty();
            let mut index: usize = 0;
            while index < a.bytes.len() {
                let left_byte = a.bytes[index] as i32;
                let right_byte = b.bytes[index] as i32;
                output.push(bit_combine_byte(left_byte, right_byte, operation) as u8);
                index += 1;
            }
            return BitValue::Value(BitPayload {
                bytes: output,
                length: a.length,
            });
        }
    }
    bit_unresolved(unresolved_flavor)
}

fn bit_shift(input: BitValue, distance: Int4Value, leftwards: bool) -> BitValue {
    let mut unresolved_flavor: i32 = 0;
    if let BitValue::Unknown = input { unresolved_flavor = 1; };
    if let Int4Value::Unknown = distance { unresolved_flavor = 1; };
    if let BitValue::Unimplemented = input { unresolved_flavor = 2; };
    if let Int4Value::Unimplemented = distance { unresolved_flavor = 2; };
    if let BitValue::Error(error) = input {
        return BitValue::Error(error);
    }
    if let Int4Value::Error(error) = distance {
        return BitValue::Error(error);
    }
    let mut condition_flavor_69_4: i32 = unresolved_flavor; if let BitValue::Unknown = input { if condition_flavor_69_4 < 1 { condition_flavor_69_4 = 1; }; }; if let BitValue::Unimplemented = input { condition_flavor_69_4 = 2; }; if let Int4Value::Unknown = distance { if condition_flavor_69_4 < 1 { condition_flavor_69_4 = 1; }; }; if let Int4Value::Unimplemented = distance { condition_flavor_69_4 = 2; }; if (input == BitValue::Unknown || input == BitValue::Unimplemented) || (distance == Int4Value::Unknown || distance == Int4Value::Unimplemented) {
        return bit_unresolved(condition_flavor_69_4);
    }
    if input == BitValue::Null || distance == Int4Value::Null {
        return BitValue::Null;
    }
    if let BitValue::Value(value) = input {
        if let Int4Value::Value(amount) = distance {
            let mut magnitude: i32 = amount;
            let mut towards_left = leftwards;
            if magnitude < 0 {
                towards_left = leftwards == false;
                if magnitude < 0 - BIT_MAX_LENGTH {
                    magnitude = 0 - BIT_MAX_LENGTH;
                }
                magnitude = 0 - magnitude;
            }
            let mut offset = magnitude;
            if offset > value.length {
                offset = value.length;
            }
            let zeros = bit_payload_zeros(offset);
            if towards_left {
                let kept = bit_payload_slice(&value, offset, value.length - offset);
                return BitValue::Value(bit_payload_concat(&kept, &zeros));
            }
            let kept = bit_payload_slice(&value, 0, value.length - offset);
            return BitValue::Value(bit_payload_concat(&zeros, &kept));
        }
    }
    bit_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__bitand__mal6(left: BitValue, right: BitValue) -> BitValue {
    bit_combine(left, right, BIT_COMBINE_AND)
}

pub fn sql__pg_catalog__bitor__es93(left: BitValue, right: BitValue) -> BitValue {
    bit_combine(left, right, BIT_COMBINE_OR)
}

pub fn sql__pg_catalog__bitxor__al74(left: BitValue, right: BitValue) -> BitValue {
    bit_combine(left, right, BIT_COMBINE_XOR)
}

pub fn sql__pg_catalog__bitnot__xgta(input: BitValue) -> BitValue {
    if let BitValue::Value(value) = input {
        let mut output = bytea_empty();
        let spare = value.length % 8;
        let mut index: usize = 0;
        while index < value.bytes.len() {
            let mut byte = 255 - value.bytes[index] as i32;
            if spare != 0 && index + 1 == value.bytes.len() {
                let unused = bit_power(8 - spare);
                byte = byte / unused * unused;
            }
            output.push(byte as u8);
            index += 1;
        }
        return BitValue::Value(BitPayload {
            bytes: output,
            length: value.length,
        });
    }
    input
}

pub fn sql__pg_catalog__bitshiftleft__qf9d(input: BitValue, distance: Int4Value) -> BitValue {
    bit_shift(input, distance, true)
}

pub fn sql__pg_catalog__bitshiftright__hgyn(input: BitValue, distance: Int4Value) -> BitValue {
    bit_shift(input, distance, false)
}
