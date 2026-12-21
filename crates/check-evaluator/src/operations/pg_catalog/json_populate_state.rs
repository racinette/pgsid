#[derive(Clone)]
pub struct JsonPopulateState {
    pub input: JsonbInput,
    pub base: CompositeValue,
    pub output: CompositeValue,
    pub status: CheckOutcome,
    pub hard: CheckOutcome,
    pub position: i32,
    pub count: i32,
    pub active: bool,
    pub convert: bool,
    pub current: JsonbInput,
    pub utf8: bool,
}

#[derive(Clone)]
pub enum JsonPopulatePlan {
    Value(JsonPopulateState),
}

#[doc(hidden)]
pub fn make_json_populate_plan(input: JsonPopulateState) -> JsonPopulatePlan {
    JsonPopulatePlan::Value(input)
}

#[doc(hidden)]
pub fn prepare_json_populate(
    base: CompositeValue,
    input: JsonbInput,
    type_name: &str,
    count: i32,
    utf8: bool,
) -> JsonPopulateState {
    let expected = usize::try_from(count).unwrap_or(0);
    let mut status = CheckOutcome::True;
    let mut hard = CheckOutcome::True;
    let mut active = true;
    let mut output = make_composite_fields(type_name);
    let base_error = base.clone();
    if let CompositeValue::Error(error) = base_error {
        status = CheckOutcome::Error(error);
    };
    if status == CheckOutcome::True {
        let input_error = input.clone();
        if let JsonbInput::Error(error) = input_error {
            status = CheckOutcome::Error(error);
        };
    };
    if let CheckOutcome::Error(_) = status {
        hard = status.clone();
    };
    if status == CheckOutcome::True {
        if let CompositeValue::Unknown = base {
            status = CheckOutcome::Unknown;
        }; if let JsonbInput::Unknown = input {
            status = CheckOutcome::Unknown;
        };
        if let CompositeValue::Unimplemented = base {
            status = CheckOutcome::Unimplemented;
        }; if let JsonbInput::Unimplemented = input {
            status = CheckOutcome::Unimplemented;
        };
    };
    if status == CheckOutcome::True {
        if let JsonbInput::Null = input {
            output = base.clone();
            active = false;
        };
        if active {
            status = CheckOutcome::Unimplemented;
            let raw_source = input.clone();
            if let JsonbInput::Json(value) = raw_source {
                status = json_read_object_ready(JsonValue::Value(value), utf8);
            };
            let mut binary = false;
            let mut partial = false;
            if let JsonbInput::Jsonb(_) = input {
                binary = true;
            };
            // A shape knows every key, so only unshaped partial values hide which fields
            // the input supplies.
            let partial_source = input.clone();
            if let JsonbInput::JsonbNonNull(facts) = partial_source {
                binary = true;
                if jsonb_has_shape(&facts) == false {
                    partial = true;
                };
            };
            if binary {
                let kind = json_populate_kind(input.clone());
                if kind >= 0 {
                    if kind == 5 {
                        status = CheckOutcome::Error(make_sql_error_message(JSON_POPULATE_OBJECT_ERROR, "cannot call populate_composite on an array"));
                    } else if kind != 6 {
                        status = CheckOutcome::Error(make_sql_error_message(JSON_POPULATE_OBJECT_ERROR, "cannot call populate_composite on a scalar"));
                    } else if partial == false || count == 0 {
                        // Unknown keys may leave base fields untouched and skip input callbacks.
                        status = CheckOutcome::True;
                    } else {
                        // The partial value's own deferral hides which fields it supplies.
                        status = CheckOutcome::Unknown;
                    };
                } else if partial {
                    status = CheckOutcome::Unknown;
                };
            };
        };
    };
    if status == CheckOutcome::True && active {
        let source = base.clone();
        if let CompositeValue::Value(value) = source {
            // A base unlike the captured layout, or an uncaptured one, leaves the fields to the
            // catalog.
            if value.type_name.as_str() != type_name || value.fields.len() != expected || count < 0
            {
                status = CheckOutcome::Unknown;
            };
        };
    };
    JsonPopulateState {
        input: input,
        base: base,
        output: output,
        status: status,
        hard: hard,
        position: 0,
        count: count,
        active: active,
        convert: false,
        current: JsonbInput::Unknown,
        utf8: utf8,
    }
}

#[doc(hidden)]
pub fn json_populate_select(input: JsonPopulateState, name: &str) -> JsonPopulateState {
    if input.status != CheckOutcome::True || input.active == false {
        return input;
    };
    let mut current = JsonbInput::Unknown;
    let mut status = input.status;
    let key = make_text_value(name);
    let raw_source = input.input.clone();
    if let JsonbInput::Json(value) = raw_source {
        let selected =
            json_read_field_context(JsonValue::Value(value), key.clone(), false, input.utf8);
        if let TextValue::Null = selected {
            current = JsonbInput::Null;
        };
        let selected_error = selected.clone();
        if let TextValue::Error(error) = selected_error {
            status = CheckOutcome::Error(error);
        };
        if let TextValue::Value(text) = selected {
            let value = make_json_value(text.as_str());
            current = jsonb_input_from_json(value);
        };
    };
    let shaped_source = input.input.clone();
    if let JsonbInput::JsonbNonNull(facts) = shaped_source {
        if jsonb_has_shape(&facts) {
            let selected =
                sql__pg_catalog__jsonb_object_field__4uf3(JsonbValue::NonNull(facts), key.clone());
            current = jsonb_input_from_jsonb(selected);
        };
    };
    let binary_source = input.input.clone();
    if let JsonbInput::Jsonb(value) = binary_source {
        let selected = sql__pg_catalog__jsonb_object_field__4uf3(JsonbValue::Value(value), key);
        current = jsonb_input_from_jsonb(selected);
    };
    let mut found = true;
    if let JsonbInput::Null = current {
        found = false;
    };
    let mut convert = true;
    let mut output = input.output;
    let mut position = input.position;
    if found == false {
        let base = input.base.clone();
        if let CompositeValue::Value(_) = base {
            let index = make_int4_value(position);
            let field = composite_field_at(input.base.clone(), index);
            output = append_composite_field(output, field);
            position = position + 1;
            convert = false;
        };
    };
    JsonPopulateState {
        input: input.input,
        base: input.base,
        output: output,
        status: status,
        hard: input.hard,
        position: position,
        count: input.count,
        active: input.active,
        convert: convert,
        current: current,
        utf8: input.utf8,
    }
}

#[doc(hidden)]
pub fn json_populate_should_convert(input: &JsonPopulateState) -> bool {
    input.status == CheckOutcome::True && input.active && input.convert
}

#[doc(hidden)]
pub fn json_populate_current(input: &JsonPopulateState) -> JsonbInput {
    input.current.clone()
}

#[doc(hidden)]
pub fn json_populate_base_current(input: &JsonPopulateState) -> CompositeValue {
    let index = make_int4_value(input.position);
    let field = composite_field_at(input.base.clone(), index);
    array_element_to_composite(field)
}

#[doc(hidden)]
pub fn json_populate_nested_hard(input: &JsonPopulateState) -> CheckOutcome {
    input.hard.clone()
}

#[doc(hidden)]
pub fn json_populate_domain_ready(input: &JsonPopulateState) -> bool {
    input.active && input.status == CheckOutcome::True && input.position == input.count
}

#[doc(hidden)]
pub fn json_populate_domain_value(input: &JsonPopulateState) -> CompositeValue {
    input.output.clone()
}

#[doc(hidden)]
pub fn json_populate_accept_domain(
    input: JsonPopulateState,
    output: CompositeValue,
    hard: CheckOutcome,
) -> JsonPopulateState {
    if json_populate_domain_ready(&input) == false {
        return input;
    };
    let mut status = input.status;
    let output_error = output.clone();
    if let CompositeValue::Error(error) = output_error {
        status = CheckOutcome::Error(error);
    };
    if let CompositeValue::Unknown = output {
        if status != CheckOutcome::Unimplemented {
            status = CheckOutcome::Unknown;
        };
    }; if let CompositeValue::Unimplemented = output {
        status = CheckOutcome::Unimplemented;
    };
    JsonPopulateState {
        input: input.input,
        base: input.base,
        output: output,
        status: status,
        hard: json_populate_hard_error(input.hard, hard),
        position: input.position,
        count: input.count,
        active: input.active,
        convert: input.convert,
        current: input.current,
        utf8: input.utf8,
    }
}

#[doc(hidden)]
pub fn json_populate_accept(
    input: JsonPopulateState,
    field: ArrayElement,
    hard: CheckOutcome,
) -> JsonPopulateState {
    if json_populate_should_convert(&input) == false {
        return input;
    };
    let mut status = input.status;
    let mut output = input.output;
    let mut position = input.position;
    let field_error = field.clone();
    if let ArrayElement::Error(error) = field_error {
        status = CheckOutcome::Error(error);
    };
    if status == CheckOutcome::True {
        if let ArrayElement::Unknown = field {
            status = CheckOutcome::Unknown;
        }; if let ArrayElement::Unimplemented = field {
            status = CheckOutcome::Unimplemented;
        };
    };
    if status == CheckOutcome::True {
        output = append_composite_field(output, field);
        position = position + 1;
    };
    JsonPopulateState {
        input: input.input,
        base: input.base,
        output: output,
        status: status,
        hard: json_populate_hard_error(input.hard, hard),
        position: position,
        count: input.count,
        active: input.active,
        convert: false,
        current: input.current,
        utf8: input.utf8,
    }
}

#[doc(hidden)]
pub fn finish_json_populate(input: JsonPopulateState) -> CompositeValue {
    let mut unresolved_flavor: i32 = 0;
    if input.status == CheckOutcome::Unknown { unresolved_flavor = 1; };
    if input.status == CheckOutcome::Unimplemented { unresolved_flavor = 2; };
    let hard = input.hard;
    if let CheckOutcome::Error(error) = hard {
        return CompositeValue::Error(error);
    };
    let status = input.status.clone();
    if let CheckOutcome::Error(error) = status {
        return CompositeValue::Error(error);
    };
    if input.status != CheckOutcome::True {
        return composite_unresolved(unresolved_flavor);
    };
    if input.active && input.position != input.count {
        return composite_unresolved(unresolved_flavor);
    };
    input.output
}

#[doc(hidden)]
pub fn json_populate_guard(
    input: JsonPopulateState,
    flag: BoolValue,
    safe: bool,
) -> JsonPopulateState {
    let initial = input.hard.clone();
    if let CheckOutcome::Error(_) = initial {
        return input;
    };
    let mut status = input.status;
    let mut hard = input.hard;
    if safe == false && flag == BoolValue::Unknown && status != CheckOutcome::Unimplemented {
        status = CheckOutcome::Unknown;
    };
    if safe == false && flag == BoolValue::Unimplemented {
        status = CheckOutcome::Unimplemented;
    };
    if let BoolValue::Error(error) = flag {
        status = CheckOutcome::Error(error);
        hard = status.clone();
    };
    JsonPopulateState {
        input: input.input,
        base: input.base,
        output: input.output,
        status: status,
        hard: hard,
        position: input.position,
        count: input.count,
        active: input.active,
        convert: input.convert,
        current: input.current,
        utf8: input.utf8,
    }
}

pub fn sql__pg_catalog__json_populate_record__qo9b(input: JsonPopulatePlan) -> CompositeValue {
    let unresolved_flavor: i32 = 0;
    if let JsonPopulatePlan::Value(value) = input {
        return finish_json_populate(value);
    };
    composite_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__jsonb_populate_record__f6m5(input: JsonPopulatePlan) -> CompositeValue {
    let unresolved_flavor: i32 = 0;
    if let JsonPopulatePlan::Value(value) = input {
        return finish_json_populate(value);
    };
    composite_unresolved(unresolved_flavor)
}

fn finish_json_populate_valid(input: JsonPopulateState) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if input.status == CheckOutcome::Unknown { unresolved_flavor = 1; };
    if input.status == CheckOutcome::Unimplemented { unresolved_flavor = 2; };
    let hard = input.hard;
    if let CheckOutcome::Error(error) = hard {
        return BoolValue::Error(error);
    };
    let status = input.status.clone();
    if let CheckOutcome::Error(_) = status {
        return make_bool_value(false);
    };
    if input.status != CheckOutcome::True {
        return bool_unresolved(unresolved_flavor);
    };
    if input.active && input.position != input.count {
        return bool_unresolved(unresolved_flavor);
    };
    if input.active == false {
        let output = input.output;
        if let CompositeValue::Null = output {
            return BoolValue::Null;
        };
    };
    make_bool_value(true)
}

pub fn sql__pg_catalog__jsonb_populate_record_valid__rd7k(input: JsonPopulatePlan) -> BoolValue {
    let unresolved_flavor: i32 = 0;
    if let JsonPopulatePlan::Value(value) = input {
        return finish_json_populate_valid(value);
    };
    bool_unresolved(unresolved_flavor)
}
