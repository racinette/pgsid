#[doc(hidden)]
pub fn bit_from_text_modifier(
    input: TextValue,
    width: i32,
    varying: bool,
    utf8: bool,
) -> BitValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Value(value) = input {
        let characters: Vec<char> = value.chars().collect();
        let mut index: usize = 0;
        while index < characters.len() {
            let character = characters[index] as i32;
            if character > 127 && utf8 == false {
                return bit_unresolved(resolution_context(unresolved_flavor));
            };
            index += 1;
        }
        let mut length = text_build_octets(value.as_str());
        let mut hexadecimal = false;
        if characters.len() > 0 {
            let first = characters[0];
            if first == 'b' || first == 'B' || first == 'x' || first == 'X' {
                length = length - 1i64;
            };
            if first == 'x' || first == 'X' {
                hexadecimal = true;
            };
        };
        if hexadecimal {
            let maximum = BIT_MAX_LENGTH as i64;
            if length > maximum / 4i64 {
                return BitValue::Error(make_sql_error_message(
                    BIT_PROGRAM_LIMIT_EXCEEDED,
                    "bit string length exceeds the maximum allowed (2147483640)",
                ));
            };
            length = length * 4i64;
        };
        let requested = width as i64;
        if width > 0 {
            if varying && length > requested {
                return BitValue::Error(sql_error_with_i64(
                    BIT_STRING_RIGHT_TRUNCATION,
                    "bit string too long for type bit varying(",
                    requested,
                    ")",
                ));
            };
            if varying == false && length != requested {
                return BitValue::Error(sql_error_with_two_i64(
                    BIT_STRING_LENGTH_MISMATCH,
                    "bit string length ",
                    length,
                    " does not match type bit(",
                    requested,
                    ")",
                ));
            };
        };
        return bit_from_text(TextValue::Value(value));
    };
    bit_from_text(input)
}
