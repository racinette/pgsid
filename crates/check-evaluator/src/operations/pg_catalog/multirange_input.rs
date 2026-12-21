fn multirange_text_payload(
    characters: Vec<char>,
    position: usize,
    member: String,
    started: bool,
    ranges: Vec<RangeValue>,
    state: i32,
    error: OptionalSqlError,
) -> MultirangeTextPayload {
    MultirangeTextPayload {
        characters,
        position,
        member,
        started,
        ranges,
        state,
        error,
    }
}

fn multirange_text_failure(input: MultirangeTextPayload, error: SqlError) -> MultirangeTextPayload {
    multirange_text_payload(
        input.characters,
        input.position,
        input.member,
        input.started,
        input.ranges,
        -2,
        OptionalSqlError::Error(error),
    )
}

fn multirange_text_advance(input: MultirangeTextPayload) -> MultirangeTextPayload {
    if input.state != 1 {
        return input;
    };
    let characters = input.characters;
    let mut position = input.position;
    let ranges = input.ranges;
    while position < characters.len() && range_input_space(characters[position]) {
        position += 1;
    }
    if input.started && position < characters.len() && characters[position] == ',' {
        position += 1;
        while position < characters.len() && range_input_space(characters[position]) {
            position += 1;
        }
    } else if position < characters.len() && characters[position] == '}' {
        position += 1;
        while position < characters.len() && range_input_space(characters[position]) {
            position += 1;
        }
        if position != characters.len() {
            let raw = sql_error_chars_text(characters);
            let empty_chars: Vec<char> = Vec::new();
            return multirange_text_payload(
                empty_chars,
                position,
                String::new(),
                input.started,
                ranges,
                -2,
                OptionalSqlError::Error(sql_error_with_text(
                    RANGE_INPUT_SYNTAX,
                    "malformed multirange literal: \"",
                    raw.as_str(),
                    "\"",
                )),
            );
        };
        return multirange_text_payload(
            characters,
            position,
            String::new(),
            input.started,
            ranges,
            2,
            OptionalSqlError::None,
        );
    } else if input.started {
        let raw = sql_error_chars_text(characters);
        let empty_chars: Vec<char> = Vec::new();
        return multirange_text_payload(
            empty_chars,
            position,
            String::new(),
            true,
            ranges,
            -2,
            OptionalSqlError::Error(sql_error_with_text(
                RANGE_INPUT_SYNTAX,
                "malformed multirange literal: \"",
                raw.as_str(),
                "\"",
            )),
        );
    };
    let mut member = String::new();
    let mut state: i32 = 0;
    if position < characters.len() && (characters[position] == '[' || characters[position] == '(') {
        state = 1;
        member.push(characters[position]);
        position += 1;
        while position < characters.len() && state != 5 {
            let ch = characters[position];
            member.push(ch);
            if range_input_space(ch) == false {
                if state == 1 {
                    if ch == ')' || ch == ']' {
                        state = 5;
                    } else if ch == '"' {
                        state = 3;
                    } else if ch == '\\' {
                        state = 2;
                    };
                } else if state == 2 {
                    state = 1;
                } else if state == 3 {
                    if ch == '"' {
                        if position + 1 < characters.len() && characters[position + 1] == '"' {
                            member.push('"');
                            position += 1;
                        } else {
                            state = 1;
                        };
                    } else if ch == '\\' {
                        state = 4;
                    };
                } else if state == 4 {
                    state = 3;
                };
            };
            position += 1;
        }
    } else if position + 4 < characters.len() {
        let empty = (characters[position] == 'e' || characters[position] == 'E')
            && (characters[position + 1] == 'm' || characters[position + 1] == 'M')
            && (characters[position + 2] == 'p' || characters[position + 2] == 'P')
            && (characters[position + 3] == 't' || characters[position + 3] == 'T')
            && (characters[position + 4] == 'y' || characters[position + 4] == 'Y');
        if empty {
            member = "empty".to_owned();
            position += 5;
            state = 5;
        };
    };
    if state == 5 {
        return multirange_text_payload(
            characters,
            position,
            member,
            true,
            ranges,
            1,
            OptionalSqlError::None,
        );
    };
    let raw = sql_error_chars_text(characters);
    let empty_chars: Vec<char> = Vec::new();
    multirange_text_payload(
        empty_chars,
        position,
        member,
        true,
        ranges,
        -2,
        OptionalSqlError::Error(sql_error_with_text(
            RANGE_INPUT_SYNTAX,
            "malformed multirange literal: \"",
            raw.as_str(),
            "\"",
        )),
    )
}

// Cursor states -1 and -3 hold an unresolved text or member that is Unknown or Unimplemented.
#[doc(hidden)]
pub fn prepare_multirange_text(input: TextValue) -> MultirangeTextPayload {
    let characters: Vec<char> = Vec::new();
    let ranges: Vec<RangeValue> = Vec::new();
    let mut unresolved_state: i32 = -1;
    if let TextValue::Unimplemented = input { unresolved_state = -3; };
    let initial = multirange_text_payload(
        characters,
        0,
        String::new(),
        false,
        ranges,
        unresolved_state,
        OptionalSqlError::None,
    );
    if let TextValue::Error(error) = input {
        return multirange_text_failure(initial, error);
    };
    if let TextValue::Null = input {
        return multirange_text_payload(
            initial.characters,
            0,
            initial.member,
            false,
            initial.ranges,
            0,
            initial.error,
        );
    };
    if let TextValue::Value(text) = input {
        let characters: Vec<char> = text.chars().collect();
        let mut position: usize = 0;
        while position < characters.len() && range_input_space(characters[position]) {
            position += 1;
        }
        if position < characters.len() && characters[position] == '{' {
            return multirange_text_advance(multirange_text_payload(
                characters,
                position + 1,
                String::new(),
                false,
                initial.ranges,
                1,
                initial.error,
            ));
        };
        return multirange_text_failure(
            initial,
            sql_error_with_text(
                RANGE_INPUT_SYNTAX,
                "malformed multirange literal: \"",
                text.as_str(),
                "\"",
            ),
        );
    };
    initial
}

#[doc(hidden)]
pub fn multirange_text_has_member(input: &MultirangeTextPayload) -> bool {
    input.state == 1
}

#[doc(hidden)]
pub fn multirange_text_member(input: &MultirangeTextPayload) -> TextValue {
    if input.state == 1 {
        return TextValue::Value(input.member.clone());
    };
    TextValue::Null
}

#[doc(hidden)]
pub fn append_multirange_text(
    input: MultirangeTextPayload,
    member: RangeValue,
) -> MultirangeTextPayload {
    if input.state != 1 {
        return input;
    };
    if let RangeValue::Error(error) = member {
        return multirange_text_failure(input, error);
    };
    let mut member_state: i32 = -1;
    if let RangeValue::Unimplemented = member { member_state = -3; };
    if let RangeValue::Value(payload) = member {
        let mut ranges = input.ranges;
        if payload.empty == false {
            ranges.push(RangeValue::Value(payload));
        };
        return multirange_text_advance(multirange_text_payload(
            input.characters,
            input.position,
            String::new(),
            true,
            ranges,
            1,
            input.error,
        ));
    };
    multirange_text_payload(
        input.characters,
        input.position,
        input.member,
        input.started,
        input.ranges,
        member_state,
        input.error,
    )
}

#[doc(hidden)]
pub fn finish_multirange_text(
    input: MultirangeTextPayload,
    type_name: &str,
    range_type: &str,
    element_type: &str,
    element_kind: i32,
    support: RangeSupport,
) -> MultirangeValue {
    let mut unresolved_flavor: i32 = 0;
    if input.state == -1 { unresolved_flavor = 1; };
    if input.state == -3 { unresolved_flavor = 2; };
    if input.state == -2 {
        let pending_error = input.error;
        if let OptionalSqlError::Error(error) = pending_error {
            return MultirangeValue::Error(error);
        };
        return multirange_unresolved(unresolved_flavor);
    };
    if input.state == 0 {
        return MultirangeValue::Null;
    };
    if input.state != 2 {
        return multirange_unresolved(unresolved_flavor);
    };
    let typed = multirange_from_profiled_ranges(
        type_name,
        range_type,
        element_type,
        element_kind,
        input.ranges,
        support,
    );
    if let MultirangeValue::Value(payload) = typed {
        return multirange_construct_normalize(payload);
    };
    typed
}

#[doc(hidden)]
pub fn finish_multirange_stored_text(
    input: MultirangeTextPayload,
    type_name: &str,
    range_type: &str,
    element_type: &str,
    element_kind: i32,
    support: RangeSupport,
) -> MultirangeValue {
    let unresolved_flavor: i32 = 0;
    if input.state == 0 {
        return MultirangeValue::Null;
    };
    if input.state != 2 {
        return multirange_unresolved(unresolved_flavor);
    };
    multirange_from_profiled_ranges(
        type_name,
        range_type,
        element_type,
        element_kind,
        input.ranges,
        support,
    )
}

pub fn multirange_from_text_with_support(
    input: TextValue,
    type_name: &str,
    range_type: &str,
    element_type: &str,
    element_kind: i32,
    support: RangeSupport,
) -> MultirangeValue {
    multirange_from_text_defined(input, type_name, range_type, element_type, element_kind, support, "", -1)
}

pub fn multirange_from_text_defined(
    input: TextValue,
    type_name: &str,
    range_type: &str,
    element_type: &str,
    element_kind: i32,
    support: RangeSupport,
    enum_labels: &str,
    enum_count: i32,
) -> MultirangeValue {
    let mut cursor = prepare_multirange_text(input);
    while multirange_text_has_member(&cursor) {
        let text = multirange_text_member(&cursor);
        let member =
            range_from_text_defined(text, range_type, element_type, element_kind, support, enum_labels, enum_count);
        cursor = append_multirange_text(cursor, member);
    }
    finish_multirange_text(
        cursor,
        type_name,
        range_type,
        element_type,
        element_kind,
        support,
    )
}

pub fn multirange_from_text(
    input: TextValue,
    type_name: &str,
    range_type: &str,
    element_type: &str,
    element_kind: i32,
) -> MultirangeValue {
    let support = range_builtin_support(range_type, element_type, element_kind);
    multirange_from_text_with_support(
        input,
        type_name,
        range_type,
        element_type,
        element_kind,
        support,
    )
}
