pub fn prepare_array_quantifier(
    scalar: BoolValue,
    input: ArrayValue,
    strict: bool,
) -> ArrayComparisonPayload {
    if let BoolValue::Error(error) = scalar {
        return array_comparison_error(error, 0);
    };
    if let ArrayValue::Error(error) = input {
        return array_comparison_error(error, 0);
    };
    if let ArrayValue::Null = input {
        return array_comparison_state(0, 0);
    };
    if let ArrayValue::Value(value) = input {
        let limit = value.elements.len();
        if limit > 0 && strict && scalar == BoolValue::Value(true) {
            return array_comparison_state(0, 0);
        };
        let right: Vec<ArrayElement> = Vec::new();
        return ArrayComparisonPayload {
            left: value.elements,
            right: right,
            limit: limit,
            state: 1,
            error: OptionalSqlError::None,
            tail: 0,
            value: 0,
            flavor: 2,
        };
    };
    if let ArrayValue::Unknown = input {
        return array_comparison_unresolved(1, 0);
    };
    array_comparison_state(-1, 0)
}

#[doc(hidden)]
pub fn array_quantifier_initial(input: &ArrayComparisonPayload, any: bool) -> CheckOutcome {
    let unresolved_flavor: i32 = 0;
    if input.state == -2 {
        let pending_error = input.error.clone();
        if let OptionalSqlError::Error(error) = pending_error {
            return CheckOutcome::Error(error);
        };
        return check_unresolved(array_comparison_flavor(input, unresolved_flavor));
    };
    if input.state == -1 {
        return check_unresolved(array_comparison_flavor(input, unresolved_flavor));
    };
    if input.state == 0 {
        return CheckOutcome::Null;
    };
    if any {
        return CheckOutcome::False;
    };
    CheckOutcome::True
}

#[doc(hidden)]
pub fn array_quantifier_continues(
    input: &ArrayComparisonPayload,
    index: Int4Value,
    result: CheckOutcome,
    any: bool,
    safe: bool,
) -> bool {
    if let CheckOutcome::Error(_) = result {
        return false;
    };
    if (result == CheckOutcome::Unknown || result == CheckOutcome::Unimplemented) && safe == false {
        return false;
    };
    if any && result == CheckOutcome::True {
        return false;
    };
    if any == false && result == CheckOutcome::False {
        return false;
    };
    if let Int4Value::Value(offset) = index {
        return input.state == 1 && offset >= 0 && (offset as i64) < ((input.limit as i32) as i64);
    };
    false
}

pub fn array_quantifier_cell(nullness: BoolValue, strict: bool) -> BoolValue {
    if let BoolValue::Error(error) = nullness {
        return BoolValue::Error(error);
    };
    if strict && nullness == BoolValue::Value(true) {
        return BoolValue::Null;
    };
    BoolValue::Value(true)
}

pub fn array_quantifier_needs_call(input: BoolValue) -> bool {
    input == BoolValue::Value(true)
}

pub fn array_quantifier_step(left: CheckOutcome, right: BoolValue, any: bool) -> CheckOutcome {
    let value = check_from_bool(right);
    if any {
        return or_finish(left, value);
    };
    and_finish(left, value)
}

pub fn array_quantifier_finish(input: CheckOutcome, validity: CheckOutcome) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let CheckOutcome::Unknown = input { unresolved_flavor = 1; };
    if let CheckOutcome::Unknown = validity { unresolved_flavor = 1; };
    if let CheckOutcome::Unimplemented = input { unresolved_flavor = 2; };
    if let CheckOutcome::Unimplemented = validity { unresolved_flavor = 2; };
    if let CheckOutcome::Error(error) = validity {
        return BoolValue::Error(error);
    };
    let mut condition_flavor_107_4: i32 = unresolved_flavor; if let CheckOutcome::Unknown = validity { if condition_flavor_107_4 < 1 { condition_flavor_107_4 = 1; }; }; if let CheckOutcome::Unimplemented = validity { condition_flavor_107_4 = 2; }; if validity == CheckOutcome::Unknown || validity == CheckOutcome::Unimplemented {
        return bool_unresolved(condition_flavor_107_4);
    };
    bool_from_check(input)
}
