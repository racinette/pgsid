fn jsonb_ordered_value(input: JsonbValue) -> JsonbValue {
    if let JsonbValue::Value(value) = input {
        let original = value.clone();
        let mut nodes = value.nodes;
        let mut index: usize = 1;
        while index < nodes.len() {
            let node = original.nodes[index];
            if node.kind == 6 {
                let children = jsonb_order_children(&original, node);
                let mut first: usize = 0;
                let mut position: usize = 0;
                while position < children.len() {
                    if position == 0 {
                        first = children[position];
                    };
                    let mut next: usize = 0;
                    if position + 1 < children.len() {
                        next = children[position + 1];
                    };
                    let child = children[position];
                    nodes[child] = jsonb_edit_link(nodes[child], next);
                    position += 1;
                }
                nodes[index] = jsonb_format_child(nodes[index], first);
            };
            index += 1;
        }
        return JsonbValue::Value(JsonbPayload {
            characters: value.characters,
            nodes: nodes,
            root: value.root,
        });
    };
    input
}

pub fn jsonb_text_context(input: JsonbValue, utf8: bool) -> TextValue {
    if utf8 {
        return jsonb_to_ordered_text(jsonb_ordered_value(input));
    };
    jsonb_to_text(input)
}

fn jsonb_pretty_context(input: JsonbValue, utf8: bool) -> TextValue {
    if utf8 {
        return jsonb_to_ordered_pretty_text(jsonb_ordered_value(input));
    };
    jsonb_to_pretty_text(input)
}

pub fn json_input_from_numeric(input: NumericValue) -> JsonbInput {
    let mut unresolved_flavor: i32 = 0;
    if let NumericValue::Unknown = input { unresolved_flavor = 1; };
    if let NumericValue::Unimplemented = input { unresolved_flavor = 2; };
    let mut numeric_unimplemented_input_1 = false; if let NumericValue::Unimplemented = input { numeric_unimplemented_input_1 = true; };
    if numeric_unimplemented_input_1 {
        return JsonbInput::Unimplemented;
    };
    let mut numeric_unknown_input_2 = false; if let NumericValue::Unknown = input { numeric_unknown_input_2 = true; };
    if numeric_unknown_input_2 {
        return JsonbInput::ScalarUnknown("1001000".to_owned());
    };
    let output = array_numeric_output(input);
    if let TextValue::Error(error) = output {
        return JsonbInput::Error(error);
    };
    if output == TextValue::Null {
        return JsonbInput::Null;
    };
    if let TextValue::Value(value) = output {
        return JsonbInput::Number(value);
    };
    jsonb_input_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__to_json__25lg(input: JsonbInput, utf8: bool) -> JsonValue {
    let mut unresolved_flavor: i32 = 0;
    if let JsonbInput::Unknown = input { unresolved_flavor = 1; };
    if let JsonbInput::Unimplemented = input { unresolved_flavor = 2; };
    if let JsonbInput::JsonbNonNull(_maximum) = input {
        return JsonValue::NonNull;
    };
    if let JsonbInput::JsonNonNull = input {
        return JsonValue::NonNull;
    };
    if let JsonbInput::Error(error) = input {
        return JsonValue::Error(error);
    };
    if let JsonbInput::ConvertedError(error) = input {
        return JsonValue::Error(error);
    };
    if let JsonbInput::Null = input {
        return JsonValue::Null;
    };
    if let JsonbInput::Boolean(value) = input {
        if value {
            return make_json_value("true");
        };
        return make_json_value("false");
    };
    if let JsonbInput::Number(value) = input {
        if value == "NaN" || value == "Infinity" || value == "-Infinity" {
            let quoted = json_quote_string(value.as_str());
            return make_json_value(quoted.as_str());
        };
        return make_json_value(value.as_str());
    };
    if let JsonbInput::Text(value) = input {
        let quoted = json_quote_string(value.as_str());
        return make_json_value(quoted.as_str());
    };
    if let JsonbInput::Json(value) = input {
        return JsonValue::Value(value);
    };
    if let JsonbInput::Jsonb(value) = input {
        let output = jsonb_text_context(JsonbValue::Value(value), utf8);
        return json_from_coerced_text(output);
    };
    json_unresolved(unresolved_flavor)
}

#[derive(Clone, Copy)]
struct JsonOutputArrayFrame {
    dimension: usize,
    count: i32,
}

#[doc(hidden)]
pub fn json_array_input_value(
    input: JsonbArrayInputPayload,
    pretty: BoolValue,
    utf8: bool,
) -> JsonValue {
    let mut unresolved_flavor: i32 = 0;
    if let BoolValue::Unknown = pretty { unresolved_flavor = 1; };
    if input.state == -3 { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let BoolValue::Unimplemented = pretty { unresolved_flavor = 2; };
    if input.state == -2 {
        let pending_error = input.error;
        if let OptionalSqlError::Error(error) = pending_error {
            return JsonValue::Error(error);
        };
        return json_unresolved(unresolved_flavor);
    };
    if let BoolValue::Error(error) = pretty {
        return JsonValue::Error(error);
    };
    if input.state == 0 || pretty == BoolValue::Null {
        return JsonValue::Null;
    };
    let mut condition_flavor_140_4: i32 = unresolved_flavor; if let BoolValue::Unknown = pretty { if condition_flavor_140_4 < 1 { condition_flavor_140_4 = 1; }; }; if let BoolValue::Unimplemented = pretty { condition_flavor_140_4 = 2; }; if input.state != 1 || (pretty == BoolValue::Unknown || pretty == BoolValue::Unimplemented) {
        return json_unresolved(condition_flavor_140_4);
    };
    if input.values.len() != input.elements.len() {
        return json_unresolved(unresolved_flavor);
    };
    if input.values.len() == 0 {
        return make_json_value("[]");
    };
    let mut spaced = false;
    if let BoolValue::Value(value) = pretty {
        spaced = value;
    };
    let mut complete = true;
    let mut output = "[".to_owned();
    let mut frames: Vec<JsonOutputArrayFrame> = Vec::new();
    frames.push(JsonOutputArrayFrame {
        dimension: 0,
        count: 0,
    });
    let mut depth: usize = 1;
    let mut position: usize = 0;
    while depth > 0 {
        let frame = frames[depth - 1];
        if frame.count == input.dimensions[frame.dimension].length {
            output.push(']');
            depth = depth - 1;
        } else {
            if frame.count > 0 {
                if spaced && frame.dimension == 0 {
                    output.push_str(",\n ");
                } else {
                    output.push(',');
                };
            };
            frames[depth - 1] = JsonOutputArrayFrame {
                dimension: frame.dimension,
                count: frame.count + 1,
            };
            if frame.dimension + 1 < input.dimensions.len() {
                output.push('[');
                let next = JsonOutputArrayFrame {
                    dimension: frame.dimension + 1,
                    count: 0,
                };
                if depth == frames.len() {
                    frames.push(next);
                } else {
                    frames[depth] = next;
                };
                depth += 1;
            } else {
                let value = input.values[position].clone();
                let mut converted = JsonValue::NonNull;
                let mut scalar_unknown = false;
                if let JsonbInput::ScalarUnknown(_) = value {
                    scalar_unknown = true;
                };
                if scalar_unknown {
                    complete = false;
                };
                if scalar_unknown == false {
                    converted = sql__pg_catalog__to_json__25lg(value, utf8);
                };
                if let JsonValue::NonNull = converted {
                    complete = false;
                };
                if let JsonValue::Error(error) = converted {
                    return JsonValue::Error(error);
                };
                let mut condition_flavor_210_16: i32 = unresolved_flavor; if let JsonValue::Unknown = converted { if condition_flavor_210_16 < 1 { condition_flavor_210_16 = 1; }; }; if let JsonValue::Unknown = converted {
                    return json_unresolved(condition_flavor_210_16);
                }; let mut condition_flavor_212_19: i32 = unresolved_flavor; if let JsonValue::Unimplemented = converted { condition_flavor_212_19 = 2; }; if let JsonValue::Unimplemented = converted {
                    return json_unresolved(condition_flavor_212_19);
                };
                if let JsonValue::Null = converted {
                    output.push_str("null");
                };
                if let JsonValue::Value(value) = converted {
                    output.push_str(value.source.as_str());
                };
                position += 1;
            };
        };
    }
    if complete == false {
        return JsonValue::NonNull;
    };
    make_json_value(output.as_str())
}

#[doc(hidden)]
pub fn json_array_input_plan(input: JsonbArrayInputPayload) -> JsonbArrayInputPlan {
    JsonbArrayInputPlan::Value(input)
}

pub fn sql__pg_catalog__array_to_json__sjq7(input: JsonbArrayInputPlan, utf8: bool) -> JsonValue {
    let unresolved_flavor: i32 = 0;
    if let JsonbArrayInputPlan::Value(value) = input {
        return json_array_input_value(value, make_bool_value(false), utf8);
    };
    json_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__array_to_json__fydb(
    input: JsonbArrayInputPlan,
    pretty: BoolValue,
    utf8: bool,
) -> JsonValue {
    let mut unresolved_flavor: i32 = 0;
    if let BoolValue::Unknown = pretty { unresolved_flavor = 1; };
    if let BoolValue::Unimplemented = pretty { unresolved_flavor = 2; };
    if let JsonbArrayInputPlan::Value(value) = input {
        return json_array_input_value(value, pretty, utf8);
    };
    json_unresolved(unresolved_flavor)
}

pub fn jsonb_to_json_context(input: JsonbValue, utf8: bool) -> JsonValue {
    if let JsonbValue::NonNull(_maximum) = input {
        return JsonValue::NonNull;
    };
    json_from_coerced_text(jsonb_text_context(input, utf8))
}
