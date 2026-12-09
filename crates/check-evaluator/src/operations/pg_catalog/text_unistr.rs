const UNISTR_SYNTAX_ERROR: u32 = 6819553;
const UNISTR_INVALID_CODE_POINT: u32 = 3452619;

pub fn sql__pg_catalog__unistr__n58m(input: TextValue) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Error(error) = input {
        return TextValue::Error(error);
    }
    let mut condition_flavor_11_4: i32 = unresolved_flavor; if let TextValue::Unknown = input { if condition_flavor_11_4 < 1 { condition_flavor_11_4 = 1; }; }; if let TextValue::Unimplemented = input { condition_flavor_11_4 = 2; }; if (input == TextValue::Unknown || input == TextValue::Unimplemented) || input == TextValue::NonNull {
        return text_unresolved(condition_flavor_11_4);
    }
    if input == TextValue::Null {
        return TextValue::Null;
    }
    if let TextValue::Value(value) = input {
        let characters: Vec<char> = value.chars().collect();
        let mut output = String::new();
        let mut index: usize = 0;
        let mut first_surrogate: i32 = 0;
        while index < characters.len() {
            let character = characters[index];
            if character != '\\' {
                if first_surrogate != 0 {
                    return TextValue::Error(make_sql_error_message(UNISTR_SYNTAX_ERROR, "invalid Unicode surrogate pair"));
                }
                output.push(character);
                index += 1;
            } else if index + 1 < characters.len() && characters[index + 1] == '\\' {
                if first_surrogate != 0 {
                    return TextValue::Error(make_sql_error_message(UNISTR_SYNTAX_ERROR, "invalid Unicode surrogate pair"));
                }
                output.push('\\');
                index += 2;
            } else {
                let mut offset: usize = 1;
                let mut width: usize = 4;
                if index + 1 < characters.len() {
                    let prefix = characters[index + 1];
                    if prefix == 'u' {
                        offset = 2;
                    } else if prefix == '+' {
                        offset = 2;
                        width = 6;
                    } else if prefix == 'U' {
                        offset = 2;
                        width = 8;
                    };
                }
                if index + offset + width > characters.len() {
                    return TextValue::Error(make_sql_error_message(UNISTR_SYNTAX_ERROR, "invalid Unicode escape"));
                }
                let mut decoded: i64 = 0i64;
                let mut position: usize = 0;
                while position < width {
                    let digit = hex_digit(characters[index + offset + position]);
                    if digit > 15 {
                        return TextValue::Error(make_sql_error_message(UNISTR_SYNTAX_ERROR, "invalid Unicode escape"));
                    }
                    let widened_digit: i64 = digit as i64;
                    decoded = decoded * 16i64 + widened_digit;
                    position += 1;
                }
                if decoded == 0i64 || decoded > 1114111i64 {
                    let mut hex_digits: Vec<char> = Vec::new();
                    let mut remaining = decoded;
                    while remaining > 0i64 || hex_digits.len() < 4 {
                        let nibble = (remaining % 16i64) as i32;
                        let mut hex_char = char::from_u32((48 + nibble) as u32).unwrap_or('0');
                        if nibble >= 10 {
                            hex_char = char::from_u32((55 + nibble) as u32).unwrap_or('A');
                        };
                        hex_digits.push(hex_char);
                        remaining = remaining / 16i64;
                    }
                    let mut hex_text = String::new();
                    let mut hex_index = hex_digits.len();
                    while hex_index > 0 {
                        hex_index = hex_index - 1;
                        hex_text.push(hex_digits[hex_index]);
                    }
                    return TextValue::Error(sql_error_with_text(
                        UNISTR_INVALID_CODE_POINT,
                        "invalid Unicode code point: ",
                        hex_text.as_str(),
                        "",
                    ));
                }
                let mut code: i32 = decoded as i32;
                if first_surrogate != 0 {
                    if code < 56320 || code > 57343 {
                        return TextValue::Error(make_sql_error_message(UNISTR_SYNTAX_ERROR, "invalid Unicode surrogate pair"));
                    }
                    code = 65536 + (first_surrogate - 55296) * 1024 + code - 56320;
                    first_surrogate = 0;
                } else if code >= 56320 && code <= 57343 {
                    return TextValue::Error(make_sql_error_message(UNISTR_SYNTAX_ERROR, "invalid Unicode surrogate pair"));
                }
                if code >= 55296 && code <= 56319 {
                    first_surrogate = code;
                } else {
                    let scalar = char::from_u32(code as u32).unwrap_or(' ');
                    output.push(scalar);
                }
                index = index + offset + width;
            };
        }
        if first_surrogate != 0 {
            return TextValue::Error(make_sql_error_message(UNISTR_SYNTAX_ERROR, "invalid Unicode surrogate pair"));
        }
        return TextValue::Value(output);
    }
    text_unresolved(unresolved_flavor)
}
