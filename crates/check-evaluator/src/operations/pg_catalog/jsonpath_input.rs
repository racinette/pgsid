fn jsonpath_regex_literal(pattern: &str, flags: i32, c_collation: bool) -> BoolValue {
    let unresolved_flavor: i32 = 0;
    let quoted = flags >= 16;
    if quoted == false && c_collation == false {
        return bool_unresolved(resolution_context(unresolved_flavor));
    };
    let result = compile(pattern, jsonpath_regex_options(flags));
    if let CompileOutcome::InvalidPattern = result {
        return BoolValue::Error(make_sql_error(SQLSTATE_INVALID_REGEX));
    };
    if let CompileOutcome::Compiled(_) = result {
        return BoolValue::Value(true);
    };
    bool_unresolved(unresolved_flavor)
}

pub fn jsonpath_from_text(input: TextValue, c_collation: bool, utf8: bool) -> JsonpathValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Error(error) = input {
        return JsonpathValue::Error(error);
    };
    if let TextValue::Null = input {
        return JsonpathValue::Null;
    };
    if let TextValue::Value(value) = input {
        let tree = jsonpath_parse(value.as_str());
        if utf8 == false {
            let mut position: usize = 0;
            while position < tree.source.len() {
                if tree.source[position] as i32 > 127 {
                    return jsonpath_unresolved(resolution_context(unresolved_flavor));
                };
                position += 1;
            }
            position = 0;
            while position < tree.text.len() {
                if tree.text[position] as i32 > 127 {
                    return jsonpath_unresolved(resolution_context(unresolved_flavor));
                };
                position += 1;
            }
        };
        let mut index: usize = 0;
        while index < tree.validation.len() {
            let node = tree.nodes[tree.validation[index]];
            let mut literal = String::new();
            let mut position = node.text_start;
            while position < node.text_end {
                if node.kind == JSONPATH_NODE_NUMBER {
                    literal.push(tree.source[position]);
                } else {
                    literal.push(tree.text[position]);
                };
                position += 1;
            }
            if node.kind == JSONPATH_NODE_NUMBER {
                let result = jsonpath_numeric_literal(literal.as_str());
                if let TextValue::Error(error) = result {
                    return JsonpathValue::Error(error);
                };
                let mut condition_flavor_63_16: i32 = unresolved_flavor; if let TextValue::Unknown = result { if condition_flavor_63_16 < 1 { condition_flavor_63_16 = 1; }; }; if let TextValue::Unimplemented = result { condition_flavor_63_16 = 2; }; if (result == TextValue::Unknown || result == TextValue::Unimplemented) || result == TextValue::NonNull {
                    return jsonpath_unresolved(condition_flavor_63_16);
                };
            } else {
                let result = jsonpath_regex_literal(literal.as_str(), node.flags, c_collation);
                if let BoolValue::Error(error) = result {
                    return JsonpathValue::Error(error);
                };
                let mut condition_flavor_71_16: i32 = unresolved_flavor; if let BoolValue::Unknown = result { if condition_flavor_71_16 < 1 { condition_flavor_71_16 = 1; }; }; if let BoolValue::Unimplemented = result { condition_flavor_71_16 = 2; }; if result == BoolValue::Unknown || result == BoolValue::Unimplemented {
                    return jsonpath_unresolved(condition_flavor_71_16);
                };
            };
            index += 1;
        }
        return jsonpath_value_from_tree(tree);
    };
    jsonpath_unresolved(unresolved_flavor)
}

pub fn jsonpath_from_text_utf8(input: TextValue, c_collation: bool) -> JsonpathValue {
    jsonpath_from_text(input, c_collation, true)
}

pub fn jsonpath_validate_utf8(input: TextValue, c_collation: bool) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    let result = jsonpath_from_text_utf8(input, c_collation);
    if let JsonpathValue::Error(error) = result {
        return BoolValue::Error(error);
    };
    if let JsonpathValue::Null = result {
        return BoolValue::Null;
    };
    if let JsonpathValue::Value(_) = result {
        return BoolValue::Value(true);
    };
    if let JsonpathValue::Unknown = result { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let JsonpathValue::Unimplemented = result { unresolved_flavor = 2; };
    bool_unresolved(unresolved_flavor)
}

fn jsonpath_regex_options(flags: i32) -> RegexOptions {
    let quoted = flags >= 16;
    let mut syntax = Syntax::Advanced;
    let mut newline = NewlineMode::Stop;
    if quoted {
        syntax = Syntax::Literal;
        newline = NewlineMode::Ordinary;
    } else {
        let dotall = (flags / 2) % 2 == 1;
        let multiline = (flags / 4) % 2 == 1;
        if dotall && multiline {
            newline = NewlineMode::Anchors;
        } else if dotall {
            newline = NewlineMode::Ordinary;
        } else if multiline {
            newline = NewlineMode::Sensitive;
        };
    };
    RegexOptions {
        syntax: syntax,
        case_sensitive: flags % 2 == 0,
        expanded: false,
        newline: newline,
    }
}

// jsonpath_recv: a version byte, which must be JSONPATH_VERSION, then the path's text in the
// client's encoding. It parses the path as jsonpath_in does, so it is kept where that is.
pub fn sql__pg_catalog__jsonpath_recv__kcwy(
    input: ByteaValue,
    c_collation: bool,
    client_utf8: bool,
    server_utf8: bool,
) -> JsonpathValue {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return JsonpathValue::Error(error);
    };
    if input == ByteaValue::Null {
        return JsonpathValue::Null;
    };
    if let ByteaValue::Value(data) = input {
        let message = receive_take(receive_buffer(data), 1);
        if message.failed {
            return JsonpathValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        let version = receive_unsigned(&message, 1);
        if version != 1i64 {
            return JsonpathValue::Error(sql_error_with_i64(
                RECEIVE_INTERNAL_ERROR,
                "unsupported jsonpath version number: ",
                version,
                "",
            ));
        };
        let mut rest = bytea_empty();
        let mut index: usize = message.cursor;
        while index < message.bytes.len() {
            rest.push(message.bytes[index]);
            index += 1;
        }
        let text = text_receive_context(ByteaValue::Value(rest), client_utf8, server_utf8);
        return jsonpath_from_text(text, c_collation, server_utf8);
    };
    jsonpath_unresolved(flavor)
}

// A jsonpath's text as a server of the encoding reads one a client sends in UTF8. LATIN1 orders and
// classifies the characters it has as UTF8 does. SQL_ASCII reads the bytes of a character beyond ASCII
// one by one, which only a regular expression tells apart. Each has escapes it refuses.
pub fn jsonpath_from_encoded_text(input: TextValue, c_collation: bool, encoding: i32) -> JsonpathValue {
    if encoding == TEXT_ENCODING_UTF8 { return jsonpath_from_text(input, c_collation, true); };
    let ascii = jsonpath_from_text(input.clone(), c_collation, false);
    if encoding == TEXT_ENCODING_UNKNOWN { return ascii; };
    let mut undecided = false;
    if let JsonpathValue::Unknown = ascii { undecided = true; };
    if undecided {
        if let TextValue::Value(text) = input {
            if jsonpath_text_encoded_alike(text.as_str(), encoding) {
                return jsonpath_from_text(make_text_value(text.as_str()), c_collation, true);
            };
        };
    };
    ascii
}

fn jsonpath_text_encoded_alike(text: &str, encoding: i32) -> bool {
    let characters: Vec<char> = text.chars().collect();
    let mut index: usize = 0;
    while index < characters.len() {
        if characters[index] == '\\' { return false; };
        index += 1;
    }
    if encoding == TEXT_ENCODING_LATIN1 { return true; };
    let tree = jsonpath_parse(text);
    index = 0;
    while index < tree.validation.len() {
        let node = tree.nodes[tree.validation[index]];
        if node.kind != JSONPATH_NODE_NUMBER && node.flags < 16 { return false; };
        index += 1;
    }
    true
}
