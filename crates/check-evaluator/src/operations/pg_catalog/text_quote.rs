const TEXT_QUOTE_ALLOCATION_ERROR: u32 = 56966976;

fn quote_literal_capacity(bytes: i64, sql_text: bool) -> bool {
    let mut maximum: i64 = 536870909i64;
    if sql_text {
        maximum = 536870908i64;
    };
    bytes <= maximum
}

pub(crate) fn quote_literal_output(input: TextValue, sql_text: bool) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Error(error) = input {
        return TextValue::Error(error);
    }
    let mut condition_flavor_18_4: i32 = unresolved_flavor; if let TextValue::Unknown = input { if condition_flavor_18_4 < 1 { condition_flavor_18_4 = 1; }; }; if let TextValue::Unimplemented = input { condition_flavor_18_4 = 2; }; if (input == TextValue::Unknown || input == TextValue::Unimplemented) || input == TextValue::NonNull {
        return text_unresolved(condition_flavor_18_4);
    }
    if input == TextValue::Null {
        return TextValue::Null;
    }
    if let TextValue::Value(text) = input {
        let bytes = text_build_octets(text.as_str());
        if quote_literal_capacity(bytes, sql_text) == false {
            let mut size = bytes * 2i64 + 4i64;
            if sql_text {
                size = bytes * 2i64 + 7i64;
            };
            return TextValue::Error(sql_error_palloc(TEXT_QUOTE_ALLOCATION_ERROR, size));
        }
        let characters: Vec<char> = text.chars().collect();
        let mut escaped = false;
        let mut index: usize = 0;
        while index < characters.len() {
            if characters[index] == '\\' {
                escaped = true;
            }
            index += 1;
        }
        let mut output = String::new();
        if escaped {
            output.push('E');
        }
        output.push('\'');
        index = 0;
        while index < characters.len() {
            let character = characters[index];
            if character == '\'' || character == '\\' {
                output.push(character);
            }
            output.push(character);
            index += 1;
        }
        output.push('\'');
        return TextValue::Value(output);
    }
    text_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__quote_literal__d0rq(input: TextValue) -> TextValue {
    quote_literal_output(input, true)
}
