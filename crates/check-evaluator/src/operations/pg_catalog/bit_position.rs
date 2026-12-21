pub fn sql__pg_catalog__position__93b9(input: BitValue, pattern: BitValue) -> Int4Value {
    let mut unresolved_flavor: i32 = 0;
    if let BitValue::Unknown = input { unresolved_flavor = 1; };
    if let BitValue::Unknown = pattern { unresolved_flavor = 1; };
    if let BitValue::Unimplemented = input { unresolved_flavor = 2; };
    if let BitValue::Unimplemented = pattern { unresolved_flavor = 2; };
    if let BitValue::Error(error) = input {
        return Int4Value::Error(error);
    }
    if let BitValue::Error(error) = pattern {
        return Int4Value::Error(error);
    }
    let mut condition_flavor_13_4: i32 = unresolved_flavor; if let BitValue::Unknown = input { if condition_flavor_13_4 < 1 { condition_flavor_13_4 = 1; }; }; if let BitValue::Unimplemented = input { condition_flavor_13_4 = 2; }; if let BitValue::Unknown = pattern { if condition_flavor_13_4 < 1 { condition_flavor_13_4 = 1; }; }; if let BitValue::Unimplemented = pattern { condition_flavor_13_4 = 2; }; if (input == BitValue::Unknown || input == BitValue::Unimplemented) || (pattern == BitValue::Unknown || pattern == BitValue::Unimplemented) {
        return int4_unresolved(condition_flavor_13_4);
    }
    if input == BitValue::Null || pattern == BitValue::Null {
        return Int4Value::Null;
    }
    if let BitValue::Value(value) = input {
        if let BitValue::Value(needle) = pattern {
            let length = value.length;
            let pattern_length = needle.length;
            if length == 0 || pattern_length > length {
                return Int4Value::Value(0);
            }
            if pattern_length == 0 {
                return Int4Value::Value(1);
            }
            let last = length - pattern_length;
            let mut start: i32 = 0;
            while start <= last {
                let mut index: i32 = 0;
                let mut matches = true;
                while index < pattern_length && matches {
                    if bit_payload_bit(&value, start + index) != bit_payload_bit(&needle, index) {
                        matches = false;
                    }
                    index = index + 1;
                }
                if matches {
                    return Int4Value::Value(start + 1);
                }
                start = start + 1;
            }
            return Int4Value::Value(0);
        }
    }
    int4_unresolved(unresolved_flavor)
}
