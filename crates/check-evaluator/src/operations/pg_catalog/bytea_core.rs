// `musl`: whether memcmp's magnitude is musl's; a caller that reads only the sign passes true.
fn bytea_compare(left: ByteaValue, right: ByteaValue, musl: bool) -> Int4Value {
    let mut unresolved_flavor: i32 = 0;
    if let ByteaValue::Unknown = left { unresolved_flavor = 1; };
    if let ByteaValue::Unspecified(_width) = left { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let ByteaValue::Unknown = right { unresolved_flavor = 1; };
    if let ByteaValue::Unspecified(_width) = right { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let ByteaValue::Unimplemented = left { unresolved_flavor = 2; };
    if let ByteaValue::Unimplemented = right { unresolved_flavor = 2; };
    if let ByteaValue::Error(error) = left {
        return Int4Value::Error(error);
    }
    if let ByteaValue::Error(error) = right {
        return Int4Value::Error(error);
    }
    let mut condition_flavor_13_4: i32 = unresolved_flavor; if let ByteaValue::Unknown = left { if condition_flavor_13_4 < 1 { condition_flavor_13_4 = 1; }; }; if let ByteaValue::Unimplemented = left { condition_flavor_13_4 = 2; }; if let ByteaValue::Unknown = right { if condition_flavor_13_4 < 1 { condition_flavor_13_4 = 1; }; }; if let ByteaValue::Unimplemented = right { condition_flavor_13_4 = 2; }; if (left == ByteaValue::Unknown || left == ByteaValue::Unimplemented) || (right == ByteaValue::Unknown || right == ByteaValue::Unimplemented) {
        return int4_unresolved(condition_flavor_13_4);
    }
    if left == ByteaValue::Null || right == ByteaValue::Null {
        return Int4Value::Null;
    }
    if let ByteaValue::Value(a) = left {
        if let ByteaValue::Value(b) = right {
            let first: Vec<char> = a.chars().collect();
            let second: Vec<char> = b.chars().collect();
            let mut index: usize = 0;
            while index < first.len() && index < second.len() {
                let high_a = hex_digit(first[index]);
                let low_a = hex_digit(first[index + 1]);
                let high_b = hex_digit(second[index]);
                let low_b = hex_digit(second[index + 1]);
                let a_byte = high_a * 16 + low_a;
                let b_byte = high_b * 16 + low_b;
                if a_byte != b_byte {
                    return memcmp_result(a_byte - b_byte, musl);
                }
                index = index + 2;
            }
            if first.len() < second.len() {
                return Int4Value::Value(-1);
            }
            if first.len() > second.len() {
                return Int4Value::Value(1);
            }
            return Int4Value::Value(0);
        }
    }
    int4_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__byteacmp__2x4q(
    left: ByteaValue,
    right: ByteaValue,
    memcmp_musl: bool,
    sign_only: bool,
) -> Int4Value {
    bytea_compare(left, right, memcmp_musl || sign_only)
}

pub fn sql__pg_catalog__bytealt__be6e(left: ByteaValue, right: ByteaValue) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let ByteaValue::Unknown = left { unresolved_flavor = 1; };
    if let ByteaValue::Unspecified(_width) = left { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let ByteaValue::Unknown = right { unresolved_flavor = 1; };
    if let ByteaValue::Unspecified(_width) = right { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let ByteaValue::Unimplemented = left { unresolved_flavor = 2; };
    if let ByteaValue::Unimplemented = right { unresolved_flavor = 2; };
    let result = bytea_compare(left, right, true);
    if let Int4Value::Error(error) = result {
        return BoolValue::Error(error);
    }
    let mut condition_flavor_62_4: i32 = unresolved_flavor; if let Int4Value::Unknown = result { if condition_flavor_62_4 < 1 { condition_flavor_62_4 = 1; }; }; if let Int4Value::Unimplemented = result { condition_flavor_62_4 = 2; }; if result == Int4Value::Unknown || result == Int4Value::Unimplemented {
        return bool_unresolved(condition_flavor_62_4);
    }
    if result == Int4Value::Null {
        return BoolValue::Null;
    }
    if let Int4Value::Value(order) = result {
        return BoolValue::Value(order < 0);
    }
    bool_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__byteale__vi7d(left: ByteaValue, right: ByteaValue) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let ByteaValue::Unknown = left { unresolved_flavor = 1; };
    if let ByteaValue::Unspecified(_width) = left { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let ByteaValue::Unknown = right { unresolved_flavor = 1; };
    if let ByteaValue::Unspecified(_width) = right { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let ByteaValue::Unimplemented = left { unresolved_flavor = 2; };
    if let ByteaValue::Unimplemented = right { unresolved_flavor = 2; };
    let result = bytea_compare(left, right, true);
    if let Int4Value::Error(error) = result {
        return BoolValue::Error(error);
    }
    let mut condition_flavor_84_4: i32 = unresolved_flavor; if let Int4Value::Unknown = result { if condition_flavor_84_4 < 1 { condition_flavor_84_4 = 1; }; }; if let Int4Value::Unimplemented = result { condition_flavor_84_4 = 2; }; if result == Int4Value::Unknown || result == Int4Value::Unimplemented {
        return bool_unresolved(condition_flavor_84_4);
    }
    if result == Int4Value::Null {
        return BoolValue::Null;
    }
    if let Int4Value::Value(order) = result {
        return BoolValue::Value(order <= 0);
    }
    bool_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__byteagt__221r(left: ByteaValue, right: ByteaValue) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let ByteaValue::Unknown = left { unresolved_flavor = 1; };
    if let ByteaValue::Unspecified(_width) = left { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let ByteaValue::Unknown = right { unresolved_flavor = 1; };
    if let ByteaValue::Unspecified(_width) = right { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let ByteaValue::Unimplemented = left { unresolved_flavor = 2; };
    if let ByteaValue::Unimplemented = right { unresolved_flavor = 2; };
    let result = bytea_compare(left, right, true);
    if let Int4Value::Error(error) = result {
        return BoolValue::Error(error);
    }
    let mut condition_flavor_106_4: i32 = unresolved_flavor; if let Int4Value::Unknown = result { if condition_flavor_106_4 < 1 { condition_flavor_106_4 = 1; }; }; if let Int4Value::Unimplemented = result { condition_flavor_106_4 = 2; }; if result == Int4Value::Unknown || result == Int4Value::Unimplemented {
        return bool_unresolved(condition_flavor_106_4);
    }
    if result == Int4Value::Null {
        return BoolValue::Null;
    }
    if let Int4Value::Value(order) = result {
        return BoolValue::Value(order > 0);
    }
    bool_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__byteage__paor(left: ByteaValue, right: ByteaValue) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let ByteaValue::Unknown = left { unresolved_flavor = 1; };
    if let ByteaValue::Unspecified(_width) = left { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let ByteaValue::Unknown = right { unresolved_flavor = 1; };
    if let ByteaValue::Unspecified(_width) = right { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let ByteaValue::Unimplemented = left { unresolved_flavor = 2; };
    if let ByteaValue::Unimplemented = right { unresolved_flavor = 2; };
    let result = bytea_compare(left, right, true);
    if let Int4Value::Error(error) = result {
        return BoolValue::Error(error);
    }
    let mut condition_flavor_128_4: i32 = unresolved_flavor; if let Int4Value::Unknown = result { if condition_flavor_128_4 < 1 { condition_flavor_128_4 = 1; }; }; if let Int4Value::Unimplemented = result { condition_flavor_128_4 = 2; }; if result == Int4Value::Unknown || result == Int4Value::Unimplemented {
        return bool_unresolved(condition_flavor_128_4);
    }
    if result == Int4Value::Null {
        return BoolValue::Null;
    }
    if let Int4Value::Value(order) = result {
        return BoolValue::Value(order >= 0);
    }
    bool_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__bytea_larger__iqg1(left: ByteaValue, right: ByteaValue) -> ByteaValue {
    let mut unresolved_flavor: i32 = 0;
    if let ByteaValue::Unknown = left { unresolved_flavor = 1; };
    if let ByteaValue::Unspecified(_width) = left { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let ByteaValue::Unknown = right { unresolved_flavor = 1; };
    if let ByteaValue::Unspecified(_width) = right { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let ByteaValue::Unimplemented = left { unresolved_flavor = 2; };
    if let ByteaValue::Unimplemented = right { unresolved_flavor = 2; };
    let result = bytea_compare(left.clone(), right.clone(), true);
    if let Int4Value::Error(error) = result {
        return ByteaValue::Error(error);
    }
    let mut condition_flavor_150_4: i32 = unresolved_flavor; if let Int4Value::Unknown = result { if condition_flavor_150_4 < 1 { condition_flavor_150_4 = 1; }; }; if let Int4Value::Unimplemented = result { condition_flavor_150_4 = 2; }; if result == Int4Value::Unknown || result == Int4Value::Unimplemented {
        return bytea_unresolved(condition_flavor_150_4);
    }
    if result == Int4Value::Null {
        return ByteaValue::Null;
    }
    if let Int4Value::Value(order) = result {
        if order > 0 {
            return left;
        }
        return right;
    }
    bytea_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__bytea_smaller__iook(left: ByteaValue, right: ByteaValue) -> ByteaValue {
    let mut unresolved_flavor: i32 = 0;
    if let ByteaValue::Unknown = left { unresolved_flavor = 1; };
    if let ByteaValue::Unspecified(_width) = left { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let ByteaValue::Unknown = right { unresolved_flavor = 1; };
    if let ByteaValue::Unspecified(_width) = right { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let ByteaValue::Unimplemented = left { unresolved_flavor = 2; };
    if let ByteaValue::Unimplemented = right { unresolved_flavor = 2; };
    let result = bytea_compare(left.clone(), right.clone(), true);
    if let Int4Value::Error(error) = result {
        return ByteaValue::Error(error);
    }
    let mut condition_flavor_175_4: i32 = unresolved_flavor; if let Int4Value::Unknown = result { if condition_flavor_175_4 < 1 { condition_flavor_175_4 = 1; }; }; if let Int4Value::Unimplemented = result { condition_flavor_175_4 = 2; }; if result == Int4Value::Unknown || result == Int4Value::Unimplemented {
        return bytea_unresolved(condition_flavor_175_4);
    }
    if result == Int4Value::Null {
        return ByteaValue::Null;
    }
    if let Int4Value::Value(order) = result {
        if order < 0 {
            return left;
        }
        return right;
    }
    bytea_unresolved(unresolved_flavor)
}

fn bytea_length(input: ByteaValue) -> Int4Value {
    let mut unresolved_flavor: i32 = 0;
    if let ByteaValue::Unknown = input { unresolved_flavor = 1; };
    if let ByteaValue::Unspecified(_width) = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let ByteaValue::Unimplemented = input { unresolved_flavor = 2; };
    if let ByteaValue::Error(error) = input {
        return Int4Value::Error(error);
    }
    let mut condition_flavor_197_4: i32 = unresolved_flavor; if let ByteaValue::Unknown = input { if condition_flavor_197_4 < 1 { condition_flavor_197_4 = 1; }; }; if let ByteaValue::Unimplemented = input { condition_flavor_197_4 = 2; }; if input == ByteaValue::Unknown || input == ByteaValue::Unimplemented {
        return int4_unresolved(condition_flavor_197_4);
    }
    if input == ByteaValue::Null {
        return Int4Value::Null;
    }
    if let ByteaValue::Unspecified(length) = input {
        return make_int4_value(length);
    };
    if let ByteaValue::Value(value) = input {
        let chars: Vec<char> = value.chars().collect();
        let mut index: usize = 0;
        let mut length: i32 = 0;
        while index < chars.len() {
            index = index + 2;
            length = length + 1;
        }
        return Int4Value::Value(length);
    }
    int4_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__length__j2mn(input: ByteaValue) -> Int4Value {
    bytea_length(input)
}

pub fn sql__pg_catalog__octet_length__eml7(input: ByteaValue) -> Int4Value {
    bytea_length(input)
}

pub fn sql__pg_catalog__bit_length__gryu(input: ByteaValue) -> Int4Value {
    let length = bytea_length(input);
    if let Int4Value::Value(value) = length {
        return sql__pg_catalog__int4mul__284v(Int4Value::Value(value), Int4Value::Value(8));
    }
    length
}

pub fn sql__pg_catalog__bit_count__u0pl(input: ByteaValue) -> Int8Value {
    let mut unresolved_flavor: i32 = 0;
    if let ByteaValue::Unknown = input { unresolved_flavor = 1; };
    if let ByteaValue::Unspecified(_width) = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let ByteaValue::Unimplemented = input { unresolved_flavor = 2; };
    if let ByteaValue::Error(error) = input {
        return Int8Value::Error(error);
    }
    let mut condition_flavor_242_4: i32 = unresolved_flavor; if let ByteaValue::Unknown = input { if condition_flavor_242_4 < 1 { condition_flavor_242_4 = 1; }; }; if let ByteaValue::Unimplemented = input { condition_flavor_242_4 = 2; }; if input == ByteaValue::Unknown || input == ByteaValue::Unimplemented {
        return int8_unresolved(condition_flavor_242_4);
    }
    if input == ByteaValue::Null {
        return Int8Value::Null;
    }
    if let ByteaValue::Value(value) = input {
        let chars: Vec<char> = value.chars().collect();
        let mut index: usize = 0;
        let mut count: i64 = 0i64;
        while index < chars.len() {
            let mut digit = hex_digit(chars[index]);
            while digit > 0 {
                if digit % 2 == 1 {
                    count = count + 1i64;
                }
                digit = digit / 2;
            }
            index = index + 1;
        }
        return Int8Value::Value(count);
    }
    int8_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__reverse__w0od(input: ByteaValue) -> ByteaValue {
    let mut unresolved_flavor: i32 = 0;
    if let ByteaValue::Unknown = input { unresolved_flavor = 1; };
    if let ByteaValue::Unspecified(_width) = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let ByteaValue::Unimplemented = input { unresolved_flavor = 2; };
    if let ByteaValue::Error(error) = input {
        return ByteaValue::Error(error);
    }
    if (input == ByteaValue::Unknown || input == ByteaValue::Unimplemented) || input == ByteaValue::Null {
        return input;
    }
    if let ByteaValue::Unspecified(_) = input {
        return input;
    }
    if let ByteaValue::Value(value) = input {
        let chars: Vec<char> = value.chars().collect();
        let mut index = chars.len();
        let mut output = String::new();
        while index > 0 {
            index = index - 2;
            output.push(chars[index]);
            output.push(chars[index + 1]);
        }
        return ByteaValue::Value(output);
    }
    bytea_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__byteasend__3q2t(input: ByteaValue) -> ByteaValue {
    input
}
