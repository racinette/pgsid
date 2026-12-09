const COMPOSITE_TEXT_SYNTAX: u32 = 3484946;

fn composite_text_space(ch: char) -> bool {
    ch == ' ' || ch == '\t' || ch == '\n' || ch == '\r' || ch == '\u{000B}' || ch == '\u{000C}'
}

fn composite_text_syntax_error(characters: Vec<char>) -> SqlError {
    let raw = sql_error_chars_text(characters);
    sql_error_with_text(COMPOSITE_TEXT_SYNTAX, "malformed record literal: \"", raw.as_str(), "\"")
}

fn composite_text_read(input: CompositeTextPayload) -> CompositeTextPlan {
    let characters = input.characters;
    let mut position = input.position;
    if input.fields.len() > 0 {
        if position >= characters.len() {
            return CompositeTextPlan::Error(composite_text_syntax_error(characters));
        };
        if characters[position] != ',' {
            return CompositeTextPlan::Error(composite_text_syntax_error(characters));
        };
        position += 1;
    };
    let mut current = TextValue::Null;
    if position >= characters.len() {
        return CompositeTextPlan::Error(composite_text_syntax_error(characters));
    };
    if characters[position] != ',' && characters[position] != ')' {
        let mut text = String::new();
        let mut quoted = false;
        let mut done = false;
        while done == false {
            if position >= characters.len() {
                return CompositeTextPlan::Error(composite_text_syntax_error(characters));
            };
            let ch = characters[position];
            if quoted == false && (ch == ',' || ch == ')') {
                done = true;
            } else {
                position += 1;
                if ch == '\\' {
                    if position >= characters.len() {
                        return CompositeTextPlan::Error(composite_text_syntax_error(characters));
                    };
                    text.push(characters[position]);
                    position += 1;
                } else {
                    if ch == '"' {
                        if quoted && position < characters.len() && characters[position] == '"' {
                            text.push('"');
                            position += 1;
                        } else {
                            quoted = quoted == false;
                        };
                    } else {
                        text.push(ch);
                    };
                };
            };
        }
        current = TextValue::Value(text);
    };
    CompositeTextPlan::Value(CompositeTextPayload {
        characters: characters,
        position: position,
        expected: input.expected,
        fields: input.fields,
        current: current,
    })
}

pub fn prepare_composite_text(input: TextValue, expected: i32) -> CompositeTextPlan {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Error(error) = input {
        return CompositeTextPlan::Error(error);
    };
    if let TextValue::Null = input {
        return CompositeTextPlan::Null;
    };
    if expected < 0 {
        return composite_text_plan_unresolved(unresolved_flavor);
    };
    if let TextValue::Value(text) = input {
        let characters: Vec<char> = text.chars().collect();
        let mut position: usize = 0;
        while position < characters.len() {
            if characters[position] == '\0' {
                return composite_text_plan_unresolved(unresolved_flavor);
            };
            position += 1;
        }
        position = 0;
        while position < characters.len() && composite_text_space(characters[position]) {
            position += 1;
        }
        if position >= characters.len() {
            return CompositeTextPlan::Error(composite_text_syntax_error(characters));
        };
        if characters[position] != '(' {
            return CompositeTextPlan::Error(composite_text_syntax_error(characters));
        };
        position += 1;
        let fields: Vec<ArrayElement> = Vec::new();
        let count = usize::try_from(expected).unwrap_or(0);
        let payload = CompositeTextPayload {
            characters: characters,
            position: position,
            expected: count,
            fields: fields,
            current: TextValue::Unknown,
        };
        if expected > 0 {
            return composite_text_read(payload);
        };
        return CompositeTextPlan::Value(payload);
    };
    composite_text_plan_unresolved(unresolved_flavor)
}

pub fn composite_text_has_field(input: CompositeTextPlan) -> bool {
    if let CompositeTextPlan::Value(payload) = input {
        return payload.fields.len() < payload.expected;
    };
    false
}

pub fn composite_text_field(input: CompositeTextPlan) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let CompositeTextPlan::Unknown = input { unresolved_flavor = 1; };
    if let CompositeTextPlan::Unimplemented = input { unresolved_flavor = 2; };
    if let CompositeTextPlan::Value(payload) = input {
        return payload.current.clone();
    };
    text_unresolved(unresolved_flavor)
}

pub fn append_composite_text(
    input: CompositeTextPlan,
    field: ArrayElement,
    stored: bool,
) -> CompositeTextPlan {
    let mut unresolved_flavor: i32 = 0;
    if let CompositeTextPlan::Unknown = input { unresolved_flavor = 1; };
    if let ArrayElement::Unknown = field { unresolved_flavor = 1; };
    if let CompositeTextPlan::Unimplemented = input { unresolved_flavor = 2; };
    if let ArrayElement::Unimplemented = field { unresolved_flavor = 2; };
    if let CompositeTextPlan::Value(payload) = input {
        if payload.fields.len() >= payload.expected {
            return composite_text_plan_unresolved(unresolved_flavor);
        };
        if let ArrayElement::Error(error) = field {
            return CompositeTextPlan::Error(error);
        };
        if stored == false {
            let mut condition_flavor_152_12: i32 = unresolved_flavor; if let ArrayElement::Unknown = field { if condition_flavor_152_12 < 1 { condition_flavor_152_12 = 1; }; }; if let ArrayElement::Unknown = field {
                return composite_text_plan_unresolved(condition_flavor_152_12);
            }; let mut condition_flavor_154_15: i32 = unresolved_flavor; if let ArrayElement::Unimplemented = field { condition_flavor_154_15 = 2; }; if let ArrayElement::Unimplemented = field {
                return composite_text_plan_unresolved(condition_flavor_154_15);
            };
        };
        let mut fields = payload.fields;
        fields.push(field);
        let next = CompositeTextPayload {
            characters: payload.characters,
            position: payload.position,
            expected: payload.expected,
            fields: fields,
            current: TextValue::Unknown,
        };
        if next.fields.len() < next.expected {
            return composite_text_read(next);
        };
        return CompositeTextPlan::Value(next);
    };
    input
}

pub fn finish_composite_text(input: CompositeTextPlan, type_name: &str) -> CompositeValue {
    let mut unresolved_flavor: i32 = 0;
    if let CompositeTextPlan::Unknown = input { unresolved_flavor = 1; };
    if let CompositeTextPlan::Unimplemented = input { unresolved_flavor = 2; };
    if let CompositeTextPlan::Error(error) = input {
        return CompositeValue::Error(error);
    };
    if let CompositeTextPlan::Null = input {
        return CompositeValue::Null;
    };
    if let CompositeTextPlan::Value(payload) = input {
        if payload.fields.len() != payload.expected {
            return composite_unresolved(unresolved_flavor);
        };
        let characters = payload.characters;
        let mut position = payload.position;
        if position >= characters.len() {
            return CompositeValue::Error(composite_text_syntax_error(characters));
        };
        if characters[position] != ')' {
            return CompositeValue::Error(composite_text_syntax_error(characters));
        };
        position += 1;
        while position < characters.len() && composite_text_space(characters[position]) {
            position += 1;
        }
        if position != characters.len() {
            return CompositeValue::Error(composite_text_syntax_error(characters));
        };
        return make_composite_value(CompositePayload {
            type_name: type_name.to_owned(),
            fields: payload.fields,
        });
    };
    composite_unresolved(unresolved_flavor)
}

pub fn prepare_composite_output(input: CompositeValue, type_name: &str, fields: i32) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let CompositeValue::Unknown = input { unresolved_flavor = 1; };
    if let CompositeValue::Unimplemented = input { unresolved_flavor = 2; };
    if let CompositeValue::Error(error) = input {
        return TextValue::Error(error.clone());
    };
    if let CompositeValue::Null = input {
        return TextValue::Null;
    };
    if let CompositeValue::Value(payload) = input {
        if payload.type_name.as_str() == type_name
            && fields >= 0
            && payload.fields.len() <= 2147483647
            && payload.fields.len() as i32 == fields
        {
            return make_text_value("(");
        };
    };
    text_unresolved(unresolved_flavor)
}

pub fn composite_output_has_field(input: TextValue) -> bool {
    if input == TextValue::NonNull { return true; };
    if let TextValue::Value(_) = input {
        return true;
    };
    false
}

pub fn composite_output_matches(input: CompositeValue, type_name: &str, fields: i32) -> bool {
    let prepared = prepare_composite_output(input, type_name, fields);
    composite_output_has_field(prepared)
}

pub fn append_composite_output(input: TextValue, field: TextValue, first: bool) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unknown = field { unresolved_flavor = 1; };
    if let TextValue::NonNull = field { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Unimplemented = field { unresolved_flavor = 2; };
    if input == TextValue::NonNull {
        if let TextValue::Error(error) = field { return TextValue::Error(error); };
        let mut condition_flavor_255_8: i32 = unresolved_flavor; if let TextValue::Unknown = field { if condition_flavor_255_8 < 1 { condition_flavor_255_8 = 1; }; }; if let TextValue::Unimplemented = field { condition_flavor_255_8 = 2; }; if field == TextValue::Unknown || field == TextValue::Unimplemented { return text_unresolved(condition_flavor_255_8); };
        if let TextValue::Value(text) = field {
            let characters: Vec<char> = text.chars().collect();
            let mut position: usize = 0;
            while position < characters.len() {
                if characters[position] == '\0' { return text_unresolved(unresolved_flavor); };
                position += 1;
            }
        };
        return TextValue::NonNull;
    };
    if let TextValue::Value(source) = input {
        if let TextValue::Error(error) = field {
            return TextValue::Error(error);
        };
        if field == TextValue::NonNull { return TextValue::NonNull; };
        let mut condition_flavor_271_8: i32 = unresolved_flavor; if let TextValue::Unknown = field { if condition_flavor_271_8 < 1 { condition_flavor_271_8 = 1; }; }; if let TextValue::Unimplemented = field { condition_flavor_271_8 = 2; }; if field == TextValue::Unknown || field == TextValue::Unimplemented { return text_unresolved(condition_flavor_271_8); };
        let mut result = source;
        if first == false {
            result.push(',');
        };
        if let TextValue::Value(text) = field {
            let characters: Vec<char> = text.chars().collect();
            let mut quoted = characters.len() == 0;
            let mut position: usize = 0;
            while position < characters.len() {
                let ch = characters[position];
                if ch == '\0' {
                    return text_unresolved(unresolved_flavor);
                };
                if ch == '"'
                    || ch == '\\'
                    || ch == '('
                    || ch == ')'
                    || ch == ','
                    || composite_text_space(ch)
                {
                    quoted = true;
                };
                position += 1;
            }
            if quoted {
                result.push('"');
            };
            position = 0;
            while position < characters.len() {
                let ch = characters[position];
                if ch == '"' || ch == '\\' {
                    result.push(ch);
                };
                result.push(ch);
                position += 1;
            }
            if quoted {
                result.push('"');
            };
        };
        return TextValue::Value(result);
    };
    input
}

pub fn finish_composite_output(input: TextValue) -> TextValue {
    if let TextValue::Value(text) = input {
        let mut result = text;
        result.push(')');
        return TextValue::Value(result);
    };
    input
}
