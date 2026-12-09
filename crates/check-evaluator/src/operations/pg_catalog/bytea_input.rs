pub fn bytea_from_text(input: TextValue) -> ByteaValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Error(error) = input { return ByteaValue::Error(error); }
    let mut condition_flavor_6_4: i32 = unresolved_flavor; if let TextValue::Unknown = input { if condition_flavor_6_4 < 1 { condition_flavor_6_4 = 1; }; }; if let TextValue::Unimplemented = input { condition_flavor_6_4 = 2; }; if (input == TextValue::Unknown || input == TextValue::Unimplemented) || input == TextValue::NonNull { return bytea_unresolved(condition_flavor_6_4); }
    if input == TextValue::Null { return ByteaValue::Null; }
    if let TextValue::Value(value) = input {
        let chars: Vec<char> = value.chars().collect();
        if chars.len() >= 2 && chars[0] == '\\' && chars[1] == 'x' {
            let length = (bytea_codec_utf8_length(value.as_str()) - 2i64) / 2i64;
            if bytea_codec_length_fits(length) == false {
                return ByteaValue::Error(sql_error_palloc(BYTEA_ALLOCATION_ERROR, length + 4i64));
            }
            let mut payload = String::new();
            let mut index: usize = 2;
            while index < chars.len() {
                payload.push(chars[index]);
                index += 1;
            }
            return bytea_hex_decode(payload.as_str());
        }
        let estimate = bytea_escape_decoded_length(value.as_str());
        if let Int8Value::Error(error) = estimate { return ByteaValue::Error(error); }
        if let Int8Value::Value(length) = estimate {
            if bytea_codec_length_fits(length) == false {
                return ByteaValue::Error(sql_error_palloc(BYTEA_ALLOCATION_ERROR, length + 4i64));
            }
        }
        return bytea_escape_decode(value.as_str());
    }
    bytea_unresolved(unresolved_flavor)
}
