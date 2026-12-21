fn bytea_trim(
    input: ByteaValue,
    pattern: ByteaValue,
    trim_left: bool,
    trim_right: bool,
) -> ByteaValue {
    let mut unresolved_flavor: i32 = 0;
    if let ByteaValue::Unknown = input { unresolved_flavor = 1; };
    if let ByteaValue::Unspecified(_width) = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let ByteaValue::Unknown = pattern { unresolved_flavor = 1; };
    if let ByteaValue::Unspecified(_width) = pattern { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let ByteaValue::Unimplemented = input { unresolved_flavor = 2; };
    if let ByteaValue::Unimplemented = pattern { unresolved_flavor = 2; };
    if let ByteaValue::Error(error) = input {
        return ByteaValue::Error(error);
    }
    if let ByteaValue::Error(error) = pattern {
        return ByteaValue::Error(error);
    }
    let mut condition_flavor_18_4: i32 = unresolved_flavor; if let ByteaValue::Unknown = input { if condition_flavor_18_4 < 1 { condition_flavor_18_4 = 1; }; }; if let ByteaValue::Unimplemented = input { condition_flavor_18_4 = 2; }; if let ByteaValue::Unknown = pattern { if condition_flavor_18_4 < 1 { condition_flavor_18_4 = 1; }; }; if let ByteaValue::Unimplemented = pattern { condition_flavor_18_4 = 2; }; if (input == ByteaValue::Unknown || input == ByteaValue::Unimplemented) || (pattern == ByteaValue::Unknown || pattern == ByteaValue::Unimplemented) {
        return bytea_unresolved(condition_flavor_18_4);
    }
    if input == ByteaValue::Null || pattern == ByteaValue::Null {
        return ByteaValue::Null;
    }
    if let ByteaValue::Value(value) = input {
        if let ByteaValue::Value(set) = pattern {
            let bytes = value;
            let pattern_bytes = set;
            let mut first: usize = 0;
            let mut last = bytes.len();
            while trim_left && first < last {
                let mut index: usize = 0;
                let mut matches = false;
                while index < pattern_bytes.len() && matches == false {
                    if (bytes[first] as i32) == (pattern_bytes[index] as i32) {
                        matches = true;
                    }
                    index += 1;
                }
                if matches == false {
                    break;
                }
                first += 1;
            }
            while trim_right && first < last {
                let mut index: usize = 0;
                let mut matches = false;
                while index < pattern_bytes.len() && matches == false {
                    if (bytes[last - 1] as i32) == (pattern_bytes[index] as i32) {
                        matches = true;
                    }
                    index += 1;
                }
                if matches == false {
                    break;
                }
                last = last - 1;
            }
            let mut output = bytea_empty();
            let mut index = first;
            while index < last {
                output.push(bytes[index]);
                index += 1;
            }
            return ByteaValue::Value(output);
        }
    }
    bytea_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__btrim__riux(input: ByteaValue, pattern: ByteaValue) -> ByteaValue {
    bytea_trim(input, pattern, true, true)
}

pub fn sql__pg_catalog__ltrim__p5mp(input: ByteaValue, pattern: ByteaValue) -> ByteaValue {
    bytea_trim(input, pattern, true, false)
}

pub fn sql__pg_catalog__rtrim__33rv(input: ByteaValue, pattern: ByteaValue) -> ByteaValue {
    bytea_trim(input, pattern, false, true)
}
