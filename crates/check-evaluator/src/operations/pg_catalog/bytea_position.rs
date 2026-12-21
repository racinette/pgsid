pub fn sql__pg_catalog__position__9w14(input: ByteaValue, pattern: ByteaValue) -> Int4Value {
    let mut unresolved_flavor: i32 = 0;
    if let ByteaValue::Unknown = input { unresolved_flavor = 1; };
    if let ByteaValue::Unspecified(_width) = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let ByteaValue::Unknown = pattern { unresolved_flavor = 1; };
    if let ByteaValue::Unspecified(_width) = pattern { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let ByteaValue::Unimplemented = input { unresolved_flavor = 2; };
    if let ByteaValue::Unimplemented = pattern { unresolved_flavor = 2; };
    if let ByteaValue::Error(error) = input {
        return Int4Value::Error(error);
    }
    if let ByteaValue::Error(error) = pattern {
        return Int4Value::Error(error);
    }
    let mut condition_flavor_13_4: i32 = unresolved_flavor; if let ByteaValue::Unknown = input { if condition_flavor_13_4 < 1 { condition_flavor_13_4 = 1; }; }; if let ByteaValue::Unimplemented = input { condition_flavor_13_4 = 2; }; if let ByteaValue::Unknown = pattern { if condition_flavor_13_4 < 1 { condition_flavor_13_4 = 1; }; }; if let ByteaValue::Unimplemented = pattern { condition_flavor_13_4 = 2; }; if (input == ByteaValue::Unknown || input == ByteaValue::Unimplemented) || (pattern == ByteaValue::Unknown || pattern == ByteaValue::Unimplemented) {
        return int4_unresolved(condition_flavor_13_4);
    }
    if input == ByteaValue::Null || pattern == ByteaValue::Null {
        return Int4Value::Null;
    }
    if let ByteaValue::Value(value) = input {
        if let ByteaValue::Value(needle) = pattern {
            let length = bytea_payload_length(&value);
            let pattern_length = bytea_payload_length(&needle);
            if pattern_length == 0 {
                return Int4Value::Value(1);
            }
            if pattern_length > length {
                return Int4Value::Value(0);
            }
            let bytes = value;
            let pattern_bytes = needle;
            let last = bytes.len() - pattern_bytes.len();
            let mut start: usize = 0;
            let mut position: i32 = 1;
            while start <= last {
                let mut index: usize = 0;
                let mut matches = true;
                while index < pattern_bytes.len() && matches {
                    if (bytes[start + index] as i32) != (pattern_bytes[index] as i32) {
                        matches = false;
                    }
                    index += 1;
                }
                if matches {
                    return Int4Value::Value(position);
                }
                start += 1;
                position = position + 1;
            }
            return Int4Value::Value(0);
        }
    }
    int4_unresolved(unresolved_flavor)
}
