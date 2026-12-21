fn bit_integer_encode(input: i64, requested: i32) -> BitPayload {
    let mut width: i32 = requested;
    if width <= 0 || width > BIT_MAX_LENGTH {
        width = 1;
    }
    let length = width;
    let mut output = bytea_empty();
    let mut pending: i32 = 0;
    let mut held: i32 = 0;
    // Past the integer's own 64 bits every bit is its sign, so a long width is mostly one run of
    // it, written a byte at a time.
    if width > 64 {
        let mut sign: i32 = 0;
        if input < 0i64 {
            sign = 1;
        }
        let mut fill = width - 64;
        while fill >= 8 {
            output.push((sign * 255) as u8);
            fill = fill - 8;
        }
        while fill > 0 {
            pending = pending * 2 + sign;
            held = held + 1;
            fill = fill - 1;
        }
        width = 64;
    }
    // The integer's low bits, lowest first.
    let mut remaining: i64 = input;
    let mut reversed = bytea_empty();
    let mut count: i32 = 0;
    while count < width {
        let odd = remaining % 2i64 != 0i64;
        if odd {
            reversed.push(1 as u8);
        } else {
            reversed.push(0 as u8);
        }
        let negative = remaining < 0i64;
        remaining = remaining / 2i64;
        if negative && odd {
            remaining = remaining - 1i64;
        }
        count = count + 1;
    }
    let mut index: usize = reversed.len();
    while index > 0 {
        index = index - 1;
        pending = pending * 2 + reversed[index] as i32;
        held = held + 1;
        if held == 8 {
            output.push(pending as u8);
            pending = 0;
            held = 0;
        }
    }
    if held > 0 {
        output.push((pending * bit_power(8 - held)) as u8);
    }
    BitPayload {
        bytes: output,
        length: length,
    }
}

fn bit_integer_decode(input: &BitPayload, signed_width: i32) -> i64 {
    let mut result: i64 = 0i64;
    let mut index: i32 = 0;
    if input.length == signed_width {
        if bit_payload_bit(input, 0) {
            result = -1i64;
        }
        index = 1;
    }
    while index < input.length {
        result = result * 2i64;
        if bit_payload_bit(input, index) {
            result = result + 1i64;
        }
        index = index + 1;
    }
    result
}

pub fn sql__pg_catalog__bit__m5gi(input: Int4Value, width: Int4Value) -> BitValue {
    let mut unresolved_flavor: i32 = 0;
    if let Int4Value::Unknown = input { unresolved_flavor = 1; };
    if let Int4Value::Unknown = width { unresolved_flavor = 1; };
    if let Int4Value::Unimplemented = input { unresolved_flavor = 2; };
    if let Int4Value::Unimplemented = width { unresolved_flavor = 2; };
    if let Int4Value::Error(error) = input {
        return BitValue::Error(error);
    }
    if let Int4Value::Error(error) = width {
        return BitValue::Error(error);
    }
    let mut condition_flavor_65_4: i32 = unresolved_flavor; if let Int4Value::Unknown = input { if condition_flavor_65_4 < 1 { condition_flavor_65_4 = 1; }; }; if let Int4Value::Unimplemented = input { condition_flavor_65_4 = 2; }; if let Int4Value::Unknown = width { if condition_flavor_65_4 < 1 { condition_flavor_65_4 = 1; }; }; if let Int4Value::Unimplemented = width { condition_flavor_65_4 = 2; }; if (input == Int4Value::Unknown || input == Int4Value::Unimplemented) || (width == Int4Value::Unknown || width == Int4Value::Unimplemented) {
        return bit_unresolved(condition_flavor_65_4);
    }
    if input == Int4Value::Null || width == Int4Value::Null {
        return BitValue::Null;
    }
    if let Int4Value::Value(value) = input {
        if let Int4Value::Value(length) = width {
            let widened: i64 = value as i64;
            return BitValue::Value(bit_integer_encode(widened, length));
        }
    }
    bit_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__bit__1ahy(input: Int8Value, width: Int4Value) -> BitValue {
    let mut unresolved_flavor: i32 = 0;
    if let Int8Value::Unknown = input { unresolved_flavor = 1; };
    if let Int4Value::Unknown = width { unresolved_flavor = 1; };
    if let Int8Value::Unimplemented = input { unresolved_flavor = 2; };
    if let Int4Value::Unimplemented = width { unresolved_flavor = 2; };
    if let Int8Value::Error(error) = input {
        return BitValue::Error(error);
    }
    if let Int4Value::Error(error) = width {
        return BitValue::Error(error);
    }
    let mut condition_flavor_92_4: i32 = unresolved_flavor; if let Int8Value::Unknown = input { if condition_flavor_92_4 < 1 { condition_flavor_92_4 = 1; }; }; if let Int8Value::Unimplemented = input { condition_flavor_92_4 = 2; }; if let Int4Value::Unknown = width { if condition_flavor_92_4 < 1 { condition_flavor_92_4 = 1; }; }; if let Int4Value::Unimplemented = width { condition_flavor_92_4 = 2; }; if (input == Int8Value::Unknown || input == Int8Value::Unimplemented) || (width == Int4Value::Unknown || width == Int4Value::Unimplemented) {
        return bit_unresolved(condition_flavor_92_4);
    }
    if input == Int8Value::Null || width == Int4Value::Null {
        return BitValue::Null;
    }
    if let Int8Value::Value(value) = input {
        if let Int4Value::Value(length) = width {
            return BitValue::Value(bit_integer_encode(value, length));
        }
    }
    bit_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__int4__lp2l(input: BitValue) -> Int4Value {
    let mut unresolved_flavor: i32 = 0;
    if let BitValue::Unknown = input { unresolved_flavor = 1; };
    if let BitValue::Unimplemented = input { unresolved_flavor = 2; };
    if let BitValue::Error(error) = input {
        return Int4Value::Error(error);
    }
    let mut condition_flavor_113_4: i32 = unresolved_flavor; if let BitValue::Unknown = input { if condition_flavor_113_4 < 1 { condition_flavor_113_4 = 1; }; }; if let BitValue::Unimplemented = input { condition_flavor_113_4 = 2; }; if input == BitValue::Unknown || input == BitValue::Unimplemented {
        return int4_unresolved(condition_flavor_113_4);
    }
    if input == BitValue::Null {
        return Int4Value::Null;
    }
    if let BitValue::Value(value) = input {
        if value.length > 32 {
            return Int4Value::Error(make_sql_error_message(
                SQLSTATE_NUMERIC_VALUE_OUT_OF_RANGE,
                "integer out of range",
            ));
        }
        let result: i64 = bit_integer_decode(&value, 32);
        return Int4Value::Value(result as i32);
    }
    int4_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__int8__09r6(input: BitValue) -> Int8Value {
    let mut unresolved_flavor: i32 = 0;
    if let BitValue::Unknown = input { unresolved_flavor = 1; };
    if let BitValue::Unimplemented = input { unresolved_flavor = 2; };
    if let BitValue::Error(error) = input {
        return Int8Value::Error(error);
    }
    let mut condition_flavor_136_4: i32 = unresolved_flavor; if let BitValue::Unknown = input { if condition_flavor_136_4 < 1 { condition_flavor_136_4 = 1; }; }; if let BitValue::Unimplemented = input { condition_flavor_136_4 = 2; }; if input == BitValue::Unknown || input == BitValue::Unimplemented {
        return int8_unresolved(condition_flavor_136_4);
    }
    if input == BitValue::Null {
        return Int8Value::Null;
    }
    if let BitValue::Value(value) = input {
        if value.length > 64 {
            return Int8Value::Error(make_sql_error_message(
                SQLSTATE_NUMERIC_VALUE_OUT_OF_RANGE,
                "bigint out of range",
            ));
        }
        return Int8Value::Value(bit_integer_decode(&value, 64));
    }
    int8_unresolved(unresolved_flavor)
}
