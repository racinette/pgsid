const JSON_POPULATE_ARRAY_LIMIT: u32 = 8584704;

#[derive(Clone)]
pub struct JsonPopulateArrayPayload {
    pub text: ArrayTextPayload,
    pub values: Vec<JsonbInput>,
    pub hard_index: i32,
    pub hard_ndims: i32,
}

#[derive(Clone)]
pub enum JsonPopulateArrayPlan {
    Value(JsonPopulateArrayPayload),
}

#[derive(Clone)]
struct JsonPopulateArrayFrame {
    input: JsonbInput,
    position: i32,
    count: i32,
}

fn json_populate_array_length(input: JsonbInput) -> i32 {
    let mut count = Int4Value::Unknown;
    let raw = input.clone();
    if let JsonbInput::Json(value) = raw {
        count = json_read_length(JsonValue::Value(value));
    };
    if let JsonbInput::Jsonb(value) = input {
        count = sql__pg_catalog__jsonb_array_length__1gng(JsonbValue::Value(value));
    };
    if let Int4Value::Value(value) = count {
        return value;
    };
    -1
}

fn json_populate_array_element(input: JsonbInput, position: i32, utf8: bool) -> JsonbInput {
    let mut unresolved_flavor: i32 = 0;
    if let JsonbInput::Unknown = input { unresolved_flavor = 1; };
    if let JsonbInput::Unimplemented = input { unresolved_flavor = 2; };
    let index = make_int4_value(position);
    let raw = input.clone();
    if let JsonbInput::Json(value) = raw {
        let selected = json_read_element_context(JsonValue::Value(value), index.clone(), false, utf8);
        if let TextValue::Error(error) = selected {
            return JsonbInput::Error(error);
        };
        if let TextValue::Value(text) = selected {
            let value = make_json_value(text.as_str());
            return jsonb_input_from_json(value);
        };
    };
    if let JsonbInput::Jsonb(value) = input {
        let selected = sql__pg_catalog__jsonb_array_element__08oi(JsonbValue::Value(value), index);
        if let JsonbValue::Value(payload) = selected {
            return JsonbInput::Jsonb(jsonb_detach_subtree(payload));
        };
        return jsonb_input_from_jsonb(selected);
    };
    let mut local_flavor_60_4: i32 = unresolved_flavor; if let Int4Value::Unknown = index { if local_flavor_60_4 < 1 { local_flavor_60_4 = 1; }; }; if let Int4Value::Unimplemented = index { local_flavor_60_4 = 2; }; jsonb_input_unresolved(local_flavor_60_4)
}

fn json_populate_array_text_event(input: TextValue) -> ArrayTextEvent {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Value(text) = input {
        return ArrayTextEvent::Text(text);
    };
    if let TextValue::Null = input {
        return ArrayTextEvent::Null;
    };
    if let TextValue::Error(error) = input {
        return ArrayTextEvent::Error(error);
    };
    array_text_event_unresolved(unresolved_flavor)
}

#[doc(hidden)]
pub fn prepare_json_populate_array(
    input: JsonbInput,
    text: TextValue,
    box_delimiter: bool,
    nulls: i32,
    quoted: bool,
    container: i32,
    utf8: bool,
) -> JsonPopulateArrayPayload {
    let mut values: Vec<JsonbInput> = Vec::new();
    if json_populate_kind(input.clone()) != 5 {
        return JsonPopulateArrayPayload {
            text: prepare_array_text(text, box_delimiter, nulls),
            values: values,
            hard_index: -1,
            hard_ndims: 0,
        };
    };
    let count = json_populate_array_length(input.clone());
    let mut frames: Vec<JsonPopulateArrayFrame> = Vec::new();
    frames.push(JsonPopulateArrayFrame {
        input: input,
        position: 0,
        count: count,
    });
    let mut depth: usize = 1;
    let mut dimensions: Vec<ArrayDimension> = Vec::new();
    let mut ndims: usize = 0;
    let mut events: Vec<ArrayTextEvent> = Vec::new();
    let mut failed = false;
    while depth > 0 && failed == false {
        let top = depth - 1;
        let frame = frames[top].clone();
        if ndims == 0 {
            let first = json_populate_array_element(frame.input.clone(), 0, utf8);
            if frame.count == 0 || json_populate_kind(first) != 5 {
                ndims = depth;
                while dimensions.len() < ndims {
                    dimensions.push(ArrayDimension {
                        lower: 1,
                        length: -1,
                    });
                }
            };
        };
        if frame.position >= frame.count {
            if top == 0 || dimensions[top].length == -1 {
                dimensions[top] = ArrayDimension {
                    lower: 1,
                    length: frame.count,
                };
            } else if dimensions[top].length != frame.count {
                events.push(ArrayTextEvent::Error(make_sql_error_message(
                    JSON_POPULATE_ARRAY_ERROR,
                    "malformed JSON array",
                )));
                values.push(JsonbInput::Error(make_sql_error_message(JSON_POPULATE_ARRAY_ERROR, "malformed JSON array")));
                failed = true;
            };
            depth = depth - 1;
        } else {
            let value = json_populate_array_element(frame.input.clone(), frame.position, utf8);
            frames[top] = JsonPopulateArrayFrame {
                input: frame.input,
                position: frame.position + 1,
                count: frame.count,
            };
            if ndims > 0 && depth >= ndims {
                let scalar = json_populate_scalar_text(value.clone(), quoted, container, utf8);
                values.push(value);
                events.push(json_populate_array_text_event(scalar));
            } else if json_populate_kind(value.clone()) != 5 {
                events.push(ArrayTextEvent::Error(make_sql_error_message(
                    JSON_POPULATE_ARRAY_ERROR,
                    "expected JSON array",
                )));
                values.push(JsonbInput::Error(make_sql_error_message(JSON_POPULATE_ARRAY_ERROR, "expected JSON array")));
                failed = true;
            } else {
                let count = json_populate_array_length(value.clone());
                let child = JsonPopulateArrayFrame {
                    input: value,
                    position: 0,
                    count: count,
                };
                if depth == frames.len() {
                    frames.push(child);
                } else {
                    frames[depth] = child;
                };
                depth += 1;
            };
        };
    }
    let mut hard_index: i32 = -1;
    let mut hard_ndims: i32 = 0;
    if failed == false && ndims > 6 {
        hard_index = events.len() as i32;
        hard_ndims = ndims as i32;
        let dim_error = sql_error_with_two_i64(
            JSON_POPULATE_ARRAY_LIMIT,
            "number of array dimensions (",
            (ndims as i32) as i64,
            ") exceeds the maximum allowed (",
            6i64,
            ")",
        );
        events.push(ArrayTextEvent::Error(dim_error.clone()));
        values.push(JsonbInput::Error(dim_error));
    };
    let mut output: Vec<ArrayDimension> = Vec::new();
    let mut position: usize = 0;
    let mut empty = false;
    while position < dimensions.len() {
        if dimensions[position].length == 0 {
            empty = true;
        };
        position += 1;
    }
    position = 0;
    while empty == false && position < dimensions.len() {
        output.push(ArrayDimension {
            lower: 1,
            length: dimensions[position].length,
        });
        position += 1;
    }
    JsonPopulateArrayPayload {
        text: ArrayTextPayload {
            state: 1,
            dimensions: output,
            events: events,
        },
        values: values,
        hard_index: hard_index,
        hard_ndims: hard_ndims,
    }
}

#[doc(hidden)]
pub fn json_populate_array_text(input: &JsonPopulateArrayPayload) -> ArrayTextPayload {
    input.text.clone()
}

#[doc(hidden)]
pub fn json_populate_array_hard(
    input: &JsonPopulateArrayPayload,
    index: Int4Value,
) -> CheckOutcome {
    if let Int4Value::Value(position) = index {
        if input.hard_index >= 0 && position > input.hard_index {
            return CheckOutcome::Error(sql_error_with_two_i64(
                JSON_POPULATE_ARRAY_LIMIT,
                "number of array dimensions (",
                input.hard_ndims as i64,
                ") exceeds the maximum allowed (",
                6i64,
                ")",
            ));
        };
    };
    CheckOutcome::True
}

#[doc(hidden)]
pub fn json_populate_array_current(
    input: &JsonPopulateArrayPayload,
    index: Int4Value,
) -> JsonbInput {
    let mut unresolved_flavor: i32 = 0;
    if let Int4Value::Unknown = index { unresolved_flavor = 1; };
    if let Int4Value::Unimplemented = index { unresolved_flavor = 2; };
    if let Int4Value::Value(position) = index {
        if position >= 0 && position < input.values.len() as i32 {
            return input.values[usize::try_from(position).unwrap_or(0)].clone();
        };
    };
    jsonb_input_unresolved(unresolved_flavor)
}

#[doc(hidden)]
pub fn json_populate_array_has_event(
    text: &ArrayTextPayload,
    index: Int4Value,
    input: &ArrayOutputPayload,
) -> bool {
    input.state == 1 && array_text_has_event(text, index)
}

#[doc(hidden)]
pub fn json_populate_array_jsonb(
    input: JsonbInput,
    text: TextValue,
    utf8: bool,
) -> JsonbValue {
    if let JsonbInput::Unknown = input {
        return jsonb_from_text_context(text, utf8);
    }; if let JsonbInput::Unimplemented = input {
        return jsonb_from_text_context(text, utf8);
    };
    json_populate_jsonb(input, utf8)
}

#[doc(hidden)]
pub fn finish_json_populate_array(
    input: ArrayTextPayload,
    converted: ArrayArguments,
) -> ArrayValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayArguments::Unknown = converted { unresolved_flavor = 1; };
    if let ArrayArguments::Unimplemented = converted { unresolved_flavor = 2; };
    let mut condition_flavor_267_4: i32 = unresolved_flavor; if let ArrayArguments::Unknown = converted { if condition_flavor_267_4 < 1 { condition_flavor_267_4 = 1; }; }; if let ArrayArguments::Unknown = converted {
        return array_unresolved(condition_flavor_267_4);
    }; let mut condition_flavor_269_7: i32 = unresolved_flavor; if let ArrayArguments::Unimplemented = converted { condition_flavor_269_7 = 2; }; if let ArrayArguments::Unimplemented = converted {
        return array_unresolved(condition_flavor_269_7);
    };
    finish_domain_array_input(input, converted)
}

#[doc(hidden)]
pub fn json_populate_array_modifier(
    input: ArrayElement,
    identity: &str,
    modifier: i32,
) -> ArrayElement {
    if modifier < 0 {
        return input;
    };
    if identity == "pg_catalog.\"varchar\"" {
        return array_element_from_text(sql__pg_catalog__varchar__2rhn(
            array_element_to_text(input),
            make_int4_value(modifier),
            make_bool_value(false),
        ));
    };
    if identity == "pg_catalog.bpchar" {
        return array_element_from_text(sql__pg_catalog__bpchar__2uas(
            array_element_to_text(input),
            make_int4_value(modifier),
            make_bool_value(false),
        ));
    };
    array_element_typmod(input, identity, modifier)
}
