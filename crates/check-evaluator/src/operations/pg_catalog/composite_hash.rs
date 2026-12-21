const RECORD_HASH_UNDEFINED: u32 = 6822435;

fn record_hash_state(state: i32) -> ArrayComparisonPayload {
    let left: Vec<ArrayElement> = Vec::new();
    let right: Vec<ArrayElement> = Vec::new();
    ArrayComparisonPayload {
        left: left,
        right: right,
        limit: 0,
        state: state,
        error: OptionalSqlError::None,
        tail: 0,
        value: 0,
        flavor: 2,
    }
}

fn record_hash_error(error: SqlError) -> ArrayComparisonPayload {
    let left: Vec<ArrayElement> = Vec::new();
    let right: Vec<ArrayElement> = Vec::new();
    ArrayComparisonPayload {
        left: left,
        right: right,
        limit: 0,
        state: -2,
        error: OptionalSqlError::Error(error),
        tail: 0,
        value: 0,
        flavor: 2,
    }
}

#[doc(hidden)]
pub fn prepare_record_hash(
    input: CompositeValue,
    seed: Int8Value,
    type_name: &str,
    count: i32,
) -> ArrayComparisonPayload {
    let checked = composite_from_coerced_value(input);
    if let CompositeValue::Error(error) = checked {
        return record_hash_error(error);
    };
    if let Int8Value::Error(error) = seed {
        return record_hash_error(error);
    };
    if let CompositeValue::Null = checked {
        return record_hash_state(0);
    };
    if let Int8Value::Null = seed {
        return record_hash_state(0);
    };
    if let Int8Value::Value(_value) = seed {
        if let CompositeValue::Value(value) = checked {
            let expected = usize::try_from(count).unwrap_or(value.fields.len() + 1);
            if value.type_name.as_str() == type_name && value.fields.len() == expected {
                let right: Vec<ArrayElement> = Vec::new();
                return ArrayComparisonPayload {
                    left: value.fields,
                    right: right,
                    limit: expected,
                    state: 1,
                    error: OptionalSqlError::None,
                    tail: 0,
                    value: 0,
                    flavor: 2,
                };
            };
        };
    };
    record_hash_state(-1)
}

#[doc(hidden)]
pub fn record_hash_ready(input: &ArrayComparisonPayload) -> bool {
    input.state == 1
}

#[doc(hidden)]
pub fn prepare_record_array_hash(
    input: ArrayValue,
    seed: Int8Value,
    availability: i32,
    extended: bool,
    type_name: &str,
) -> ArrayComparisonPayload {
    let result = prepare_array_hash(input, seed, true);
    if result.state == 1 && availability != 1 {
        if availability == 0 {
            if extended {
                return record_hash_error(
                    sql_error_with_text(
                        RECORD_HASH_UNDEFINED,
                        "could not identify an extended hash function for type ",
                        type_name,
                        "",
                    ),
                );
            };
            return record_hash_error(
                sql_error_with_text(
                    RECORD_HASH_UNDEFINED,
                    "could not identify a hash function for type ",
                    type_name,
                    "",
                ),
            );
        };
        return record_hash_state(-1);
    };
    result
}

#[doc(hidden)]
pub fn record_hash_initial64(input: &ArrayComparisonPayload) -> Int8Value {
    let unresolved_flavor: i32 = 0;
    let initial = array_comparison_initial(input);
    if let Int4Value::Error(error) = initial {
        return Int8Value::Error(error);
    };
    if let Int4Value::Null = initial {
        return Int8Value::Null;
    };
    if let Int4Value::Value(value) = initial {
        return Int8Value::Value(value as i64);
    };
    let mut local_flavor_87_4: i32 = unresolved_flavor; if let Int4Value::Unknown = initial { if local_flavor_87_4 < 1 { local_flavor_87_4 = 1; }; }; if let Int4Value::Unimplemented = initial { local_flavor_87_4 = 2; }; int8_unresolved(local_flavor_87_4)
}

fn record_hash_cell(
    input: ArrayElement,
    availability: i32,
    extended: bool,
    type_name: &str,
) -> Int4Value {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayElement::Unknown = input { unresolved_flavor = 1; };
    if let ArrayElement::Unimplemented = input { unresolved_flavor = 2; };
    if let ArrayElement::Error(error) = input {
        return Int4Value::Error(error);
    };
    if availability == 0 {
        if extended {
            return Int4Value::Error(sql_error_with_text(
                RECORD_HASH_UNDEFINED,
                "could not identify an extended hash function for type ",
                type_name,
                "",
            ));
        };
        return Int4Value::Error(sql_error_with_text(
            RECORD_HASH_UNDEFINED,
            "could not identify a hash function for type ",
            type_name,
            "",
        ));
    };
    if availability != 1 {
        return int4_unresolved(unresolved_flavor);
    };
    array_hash_cell32(array_element_bitmap(input))
}

#[doc(hidden)]
pub fn record_hash_cell32(
    input: ArrayElement,
    availability: i32,
    type_name: &str,
) -> Int4Value {
    record_hash_cell(input, availability, false, type_name)
}

#[doc(hidden)]
pub fn record_hash_cell64(
    input: ArrayElement,
    availability: i32,
    type_name: &str,
) -> Int8Value {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayElement::Unknown = input { unresolved_flavor = 1; };
    if let ArrayElement::Unimplemented = input { unresolved_flavor = 2; };
    let value = record_hash_cell(input, availability, true, type_name);
    if let Int4Value::Error(error) = value {
        return Int8Value::Error(error);
    };
    if let Int4Value::Value(payload) = value {
        return Int8Value::Value(payload as i64);
    };
    let mut local_flavor_117_4: i32 = unresolved_flavor; if let Int4Value::Unknown = value { if local_flavor_117_4 < 1 { local_flavor_117_4 = 1; }; }; if let Int4Value::Unimplemented = value { local_flavor_117_4 = 2; }; int8_unresolved(local_flavor_117_4)
}

pub fn sql__pg_catalog__hash_record__5xrm(input: Int4Value) -> Int4Value {
    input
}
pub fn sql__pg_catalog__hash_record_extended__nz67(input: Int8Value) -> Int8Value {
    input
}
