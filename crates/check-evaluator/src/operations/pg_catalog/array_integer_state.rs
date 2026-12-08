const INTEGER_ARRAY_STATE_ERROR: u32 = 56966976;

fn integer_array_state_valid(input: &ArrayPayload) -> BoolValue {
    let unresolved_flavor: i32 = 0;
    if input.element_kind != 3 || input.element_type.as_str() != "pg_catalog.int8" {
        return bool_unresolved(unresolved_flavor);
    };
    if input.null_bitmap == BoolValue::Value(true)
        || input.dimensions.len() + input.elements.len() != 3
    {
        return BoolValue::Error(make_sql_error_message(INTEGER_ARRAY_STATE_ERROR, "expected 2-element int8 array"));
    };
    if input.null_bitmap == BoolValue::Value(false) {
        return BoolValue::Value(true);
    };
    let mut bitmap_flavor: i32 = unresolved_flavor;
    if input.null_bitmap == BoolValue::Unknown && bitmap_flavor < 1 { bitmap_flavor = 1; };
    if input.null_bitmap == BoolValue::Unimplemented { bitmap_flavor = 2; };
    bool_unresolved(bitmap_flavor)
}

fn integer_state_adjust(input: Int8Value, delta: i64) -> Int8Value {
    if let Int8Value::Value(value) = input {
        let maximum = 9223372036854775807i64;
        let minimum = -9223372036854775808i64;
        if delta >= 0i64 {
            let threshold = maximum - delta;
            if value > threshold {
                return make_int8_value(minimum + (value - threshold) - 1i64);
            };
        } else {
            let threshold = minimum - delta;
            if value < threshold {
                return make_int8_value(maximum + (value - threshold) + 1i64);
            };
        };
        return make_int8_value(value + delta);
    };
    input
}

fn integer_state_transition(input: ArrayValue, amount: Int8Value, inverse: bool) -> ArrayValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayValue::Unknown = input { unresolved_flavor = 1; };
    if let Int8Value::Unknown = amount { unresolved_flavor = 1; };
    if let ArrayValue::Unimplemented = input { unresolved_flavor = 2; };
    if let Int8Value::Unimplemented = amount { unresolved_flavor = 2; };
    if let ArrayValue::Error(error) = input {
        return ArrayValue::Error(error);
    };
    if let Int8Value::Error(error) = amount {
        return ArrayValue::Error(error);
    };
    if let ArrayValue::Null = input {
        return ArrayValue::Null;
    };
    if amount == Int8Value::Null {
        return ArrayValue::Null;
    };
    if let ArrayValue::Value(value) = input {
        if let Int8Value::Value(increment) = amount {
            let validity = integer_array_state_valid(&value);
            if let BoolValue::Error(error) = validity {
                return ArrayValue::Error(error);
            };
            if validity != BoolValue::Value(true) || value.elements.len() != 2 {
                return array_unresolved(unresolved_flavor);
            };
            let mut step = 1i64;
            let mut delta = increment;
            if inverse {
                step = -1i64;
                delta = 0i64 - increment;
            };
            let count =
                integer_state_adjust(array_element_to_int8(value.elements[0].clone()), step);
            let sum = integer_state_adjust(array_element_to_int8(value.elements[1].clone()), delta);
            let mut elements: Vec<ArrayElement> = Vec::new();
            elements.push(array_element_from_int8(count));
            elements.push(array_element_from_int8(sum));
            return make_array_value(ArrayPayload {
                element_type: value.element_type,
                element_kind: value.element_kind,
                dimensions: value.dimensions,
                elements: elements,
                null_bitmap: BoolValue::Value(false),
            });
        };
    };
    array_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__int2_avg_accum__7nj2(input: ArrayValue, amount: Int2Value) -> ArrayValue {
    integer_state_transition(input, int2_to_int8(amount), false)
}

pub fn sql__pg_catalog__int4_avg_accum__tsby(input: ArrayValue, amount: Int4Value) -> ArrayValue {
    integer_state_transition(input, sql__pg_catalog__int8__mzac(amount), false)
}

pub fn sql__pg_catalog__int2_avg_accum_inv__vtyq(
    input: ArrayValue,
    amount: Int2Value,
) -> ArrayValue {
    integer_state_transition(input, int2_to_int8(amount), true)
}

pub fn sql__pg_catalog__int4_avg_accum_inv__dt0r(
    input: ArrayValue,
    amount: Int4Value,
) -> ArrayValue {
    integer_state_transition(input, sql__pg_catalog__int8__mzac(amount), true)
}

fn integer_state_sum(input: ArrayValue) -> Int8Value {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayValue::Unknown = input { unresolved_flavor = 1; };
    if let ArrayValue::Unimplemented = input { unresolved_flavor = 2; };
    if let ArrayValue::Error(error) = input {
        return Int8Value::Error(error);
    };
    if let ArrayValue::Null = input {
        return Int8Value::Null;
    };
    if let ArrayValue::Value(value) = input {
        let validity = integer_array_state_valid(&value);
        if let BoolValue::Error(error) = validity {
            return Int8Value::Error(error);
        };
        if validity != BoolValue::Value(true) {
            let mut validity_flavor: i32 = unresolved_flavor;
            if validity == BoolValue::Unknown && validity_flavor < 1 { validity_flavor = 1; };
            if validity == BoolValue::Unimplemented { validity_flavor = 2; };
            return int8_unresolved(validity_flavor);
        };
        let count = array_element_to_int8(value.elements[0].clone());
        if count == Int8Value::Value(0i64) {
            return Int8Value::Null;
        };
        if let Int8Value::Value(_) = count {
            if value.elements.len() == 2 {
                return array_element_to_int8(value.elements[1].clone());
            };
        };
        let mut count_flavor: i32 = unresolved_flavor;
        if count == Int8Value::Unknown && count_flavor < 1 { count_flavor = 1; };
        if count == Int8Value::Unimplemented { count_flavor = 2; };
        return int8_unresolved(count_flavor);
    };
    int8_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__int2int4_sum__8u9i(input: ArrayValue) -> Int8Value {
    integer_state_sum(input)
}

pub fn sql__pg_catalog__int8_avg__pgr2(input: ArrayValue) -> NumericValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayValue::Unknown = input { unresolved_flavor = 1; };
    if let ArrayValue::Unimplemented = input { unresolved_flavor = 2; };
    let sum = integer_state_sum(input.clone());
    if let Int8Value::Error(error) = sum {
        return NumericValue::Error(error);
    };
    if sum == Int8Value::Null {
        return NumericValue::Null;
    };
    let mut condition_flavor_158_4: i32 = unresolved_flavor; if let Int8Value::Unknown = sum { if condition_flavor_158_4 < 1 { condition_flavor_158_4 = 1; }; }; if let Int8Value::Unimplemented = sum { condition_flavor_158_4 = 2; }; if sum == Int8Value::Unknown || sum == Int8Value::Unimplemented {
        return numeric_unresolved(condition_flavor_158_4);
    };
    if let ArrayValue::Value(value) = input {
        let count = array_element_to_int8(value.elements[0].clone());
        let numerator = sql__pg_catalog__numeric__11bc(sum);
        let denominator = sql__pg_catalog__numeric__11bc(count);
        return sql__pg_catalog__numeric_div__pnzm(numerator, denominator);
    };
    numeric_unresolved(unresolved_flavor)
}
