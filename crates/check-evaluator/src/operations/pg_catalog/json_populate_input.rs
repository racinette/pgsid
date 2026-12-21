const JSON_POPULATE_OBJECT_ERROR: u32 = 3452619;
const JSON_POPULATE_ARRAY_ERROR: u32 = 3484946;

#[doc(hidden)]
pub fn json_populate_kind(input: JsonbInput) -> i32 {
    if let JsonbInput::JsonbNonNull(facts) = input {
        return facts.kind;
    };
    if let JsonbInput::Json(value) = input {
        return value.kind;
    };
    if let JsonbInput::Jsonb(value) = input {
        return value.nodes[value.root].kind;
    };
    if let JsonbInput::Null = input {
        return -2;
    };
    -1
}

#[doc(hidden)]
pub fn json_populate_record_object(input: JsonbInput) -> bool {
    json_populate_kind(input) == 6
}

#[doc(hidden)]
pub fn json_populate_text(input: JsonbInput, quoted: bool, utf8: bool) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let JsonbInput::Unknown = input { unresolved_flavor = 1; };
    if let JsonbInput::Unimplemented = input { unresolved_flavor = 2; };
    if let JsonbInput::Error(error) = input {
        return TextValue::Error(error);
    };
    if let JsonbInput::Null = input {
        return TextValue::Null;
    };
    if let JsonbInput::Json(value) = input {
        return json_read_input_scalar(JsonValue::Value(value), quoted, utf8);
    };
    if let JsonbInput::Jsonb(value) = input {
        let kind = value.nodes[value.root].kind;
        if kind == 0 {
            return TextValue::Null;
        };
        let scalar = JsonbValue::Value(value);
        if quoted {
            return jsonb_text_context(scalar, utf8);
        };
        return jsonb_extract_text(scalar, utf8);
    };
    // A partial input stands for contents that are Unknown.
    text_unresolved(resolution_context(unresolved_flavor))
}

#[doc(hidden)]
pub fn json_populate_jsonb(input: JsonbInput, utf8: bool) -> JsonbValue {
    if let JsonbInput::Jsonb(value) = input {
        if value.nodes[value.root].kind == 0 {
            return JsonbValue::Null;
        };
        return JsonbValue::Value(value);
    };
    let text = json_populate_text(input, true, utf8);
    jsonb_from_text_context(text, utf8)
}

#[doc(hidden)]
pub fn json_populate_scalar_text(
    input: JsonbInput,
    quoted: bool,
    container: i32,
    utf8: bool,
) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let JsonbInput::Unknown = input { unresolved_flavor = 1; };
    if let JsonbInput::Unimplemented = input { unresolved_flavor = 2; };
    let kind = json_populate_kind(input.clone());
    if kind >= 0 && kind != 0 && kind != 4 && container > 0 {
        if (container == 1 && kind != 5) || (container == 2 && kind != 6) {
            if container == 2 {
                if kind == 5 {
                    return TextValue::Error(make_sql_error_message(JSON_POPULATE_OBJECT_ERROR, "cannot call populate_composite on an array"));
                };
                return TextValue::Error(make_sql_error_message(JSON_POPULATE_OBJECT_ERROR, "cannot call populate_composite on a scalar"));
            };
            return TextValue::Error(make_sql_error_message(JSON_POPULATE_ARRAY_ERROR, "expected JSON array"));
        };
        return text_unresolved(unresolved_flavor);
    };
    json_populate_text(input, quoted, utf8)
}

#[doc(hidden)]
pub fn json_populate_hard_error(input: CheckOutcome, result: CheckOutcome) -> CheckOutcome {
    if let CheckOutcome::Error(_) = input {
        return input;
    };
    if let CheckOutcome::Error(_) = result {
        return result;
    };
    input
}

#[doc(hidden)]
pub fn json_populate_begin_hard() -> CheckOutcome {
    CheckOutcome::True
}

#[doc(hidden)]
pub fn json_populate_unavailable(input: JsonbInput, domain: bool) -> ArrayElement {
    let mut unresolved_flavor: i32 = 0;
    if let JsonbInput::Unknown = input { unresolved_flavor = 1; };
    if let JsonbInput::Unimplemented = input { unresolved_flavor = 2; };
    let kind = json_populate_kind(input.clone());
    if domain == false && (kind == 0 || kind == -2) {
        return ArrayElement::Null;
    };
    array_element_unresolved(unresolved_flavor)
}
