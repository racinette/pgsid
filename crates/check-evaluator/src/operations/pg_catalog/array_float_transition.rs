fn float_transition_test(input: Float8Value, operation: i32) -> CheckOutcome {
    let mut unresolved_flavor: i32 = 0;
    if let Float8Value::Unknown = input { unresolved_flavor = 1; };
    if let Float8Value::UnspecifiedNan = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let Float8Value::Unimplemented = input { unresolved_flavor = 2; };
    let value = float8_semantic(input);
    if let Float8Value::Value(bits) = value {
        let number = float8_number(bits);
        let infinity = 1.0f64 / 0.0f64;
        if operation == 0 {
            return check_from_bool(make_bool_value(number > 0.0f64));
        };
        if operation == 1 {
            return check_from_bool(make_bool_value(number == 0.0f64));
        };
        if operation == 2 {
            return check_from_bool(make_bool_value(number.abs() == infinity));
        };
        return check_from_bool(make_bool_value(
            number != number || number.abs() == infinity,
        ));
    };
    let mut local_flavor_22_4: i32 = unresolved_flavor; if let Float8Value::Unknown = value { if local_flavor_22_4 < 1 { local_flavor_22_4 = 1; }; }; if let Float8Value::Unimplemented = value { local_flavor_22_4 = 2; }; check_unresolved(local_flavor_22_4)
}

fn float_transition_nan(input: Float8Value, condition: CheckOutcome) -> Float8Value {
    let mut unresolved_flavor: i32 = 0;
    if let Float8Value::Unknown = input { unresolved_flavor = 1; };
    if let Float8Value::UnspecifiedNan = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let CheckOutcome::Unknown = condition { unresolved_flavor = 1; };
    if let Float8Value::Unimplemented = input { unresolved_flavor = 2; };
    if let CheckOutcome::Unimplemented = condition { unresolved_flavor = 2; };
    if condition == CheckOutcome::True {
        return Float8Value::UnspecifiedNan;
    };
    if condition == CheckOutcome::False {
        return input;
    };
    let value = float8_semantic(input);
    if let Float8Value::Value(bits) = value {
        let number = float8_number(bits);
        if number != number {
            return Float8Value::UnspecifiedNan;
        };
    };
    let mut local_flavor_44_4: i32 = unresolved_flavor; if let Float8Value::Unknown = value { if local_flavor_44_4 < 1 { local_flavor_44_4 = 1; }; }; if let Float8Value::Unimplemented = value { local_flavor_44_4 = 2; }; float8_unresolved(local_flavor_44_4)
}

fn float_transition_output(
    n: Float8Value,
    sx: Float8Value,
    sxx: Float8Value,
    sy: Float8Value,
    syy: Float8Value,
    sxy: Float8Value,
    regression: bool,
) -> ArrayValue {
    let mut elements: Vec<ArrayElement> = Vec::new();
    elements.push(array_element_from_float8(n));
    elements.push(array_element_from_float8(sx));
    elements.push(array_element_from_float8(sxx));
    let mut width = 3;
    if regression {
        width = 6;
        elements.push(array_element_from_float8(sy));
        elements.push(array_element_from_float8(syy));
        elements.push(array_element_from_float8(sxy));
    };
    let mut dimensions: Vec<ArrayDimension> = Vec::new();
    dimensions.push(ArrayDimension {
        lower: 1,
        length: width,
    });
    make_array_value(ArrayPayload {
        element_type: "pg_catalog.float8".to_owned(),
        element_kind: 20,
        dimensions: dimensions,
        elements: elements,
        null_bitmap: BoolValue::Value(false),
    })
}

fn float_transition_overflow(
    infinite: CheckOutcome,
    old: Float8Value,
    incoming: Float8Value,
) -> CheckOutcome {
    let finite_old = not_finish(float_transition_test(old, 2));
    let finite_new = not_finish(float_transition_test(incoming, 2));
    and_finish(infinite, and_finish(finite_old, finite_new))
}

fn float_array_accumulate(
    input: ArrayValue,
    y: Float8Value,
    x: Float8Value,
    regression: bool,
    state_message: &'static str,
) -> ArrayValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayValue::Unknown = input { unresolved_flavor = 1; };
    if let Float8Value::Unknown = y { unresolved_flavor = 1; };
    if let Float8Value::UnspecifiedNan = y { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let Float8Value::Unknown = x { unresolved_flavor = 1; };
    if let Float8Value::UnspecifiedNan = x { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let ArrayValue::Unimplemented = input { unresolved_flavor = 2; };
    if let Float8Value::Unimplemented = y { unresolved_flavor = 2; };
    if let Float8Value::Unimplemented = x { unresolved_flavor = 2; };
    if let ArrayValue::Error(error) = input {
        return ArrayValue::Error(error);
    };
    if let Float8Value::Error(error) = y {
        return ArrayValue::Error(error);
    };
    if let Float8Value::Error(error) = x {
        return ArrayValue::Error(error);
    };
    if let ArrayValue::Null = input {
        return ArrayValue::Null;
    };
    if x == Float8Value::Null || y == Float8Value::Null {
        return ArrayValue::Null;
    };
    let mut condition_flavor_119_4: i32 = unresolved_flavor; if let Float8Value::Unknown = x { if condition_flavor_119_4 < 1 { condition_flavor_119_4 = 1; }; }; if let Float8Value::Unimplemented = x { condition_flavor_119_4 = 2; }; if let Float8Value::Unknown = y { if condition_flavor_119_4 < 1 { condition_flavor_119_4 = 1; }; }; if let Float8Value::Unimplemented = y { condition_flavor_119_4 = 2; }; if (x == Float8Value::Unknown || x == Float8Value::Unimplemented) || (y == Float8Value::Unknown || y == Float8Value::Unimplemented) {
        return array_unresolved(condition_flavor_119_4);
    };
    if let ArrayValue::Value(value) = input {
        let mut width: usize = 3;
        if regression {
            width = 6;
        };
        let validity = float_array_state_valid(&value, width, state_message);
        if let BoolValue::Error(error) = validity {
            return ArrayValue::Error(error);
        };
        if validity != BoolValue::Value(true) {
            let mut validity_flavor: i32 = unresolved_flavor;
            if let BoolValue::Unknown = validity { if validity_flavor < 1 { validity_flavor = 1; }; };
            if let BoolValue::Unimplemented = validity { validity_flavor = 2; };
            return array_unresolved(validity_flavor);
        };
        let old_n = float_state_field(&value, 0);
        let positive = float_transition_test(old_n.clone(), 0);
        let mut condition_flavor_136_8: i32 = unresolved_flavor; if let CheckOutcome::Unknown = positive { if condition_flavor_136_8 < 1 { condition_flavor_136_8 = 1; }; }; if let CheckOutcome::Unimplemented = positive { condition_flavor_136_8 = 2; }; if positive == CheckOutcome::Unknown || positive == CheckOutcome::Unimplemented {
            return array_unresolved(condition_flavor_136_8);
        };
        let old_sx = float_state_field(&value, 1);
        let n = float_state_arithmetic(old_n.clone(), make_float8_value(1.0f64), 0);
        let sx = float_state_arithmetic(old_sx.clone(), x.clone(), 0);
        let mut sxx = float_state_field(&value, 2);
        let mut old_sy = make_float8_value(0.0f64);
        let mut sy = old_sy.clone();
        let mut syy = old_sy.clone();
        let mut sxy = old_sy.clone();
        if regression {
            old_sy = float_state_field(&value, 3);
            sy = float_state_arithmetic(old_sy.clone(), y.clone(), 0);
            syy = float_state_field(&value, 4);
            sxy = float_state_field(&value, 5);
        };
        if positive == CheckOutcome::True {
            let tx = float_state_arithmetic(float_state_arithmetic(x.clone(), n.clone(), 2), sx.clone(), 1);
            let denominator = float_state_arithmetic(n.clone(), old_n.clone(), 2);
            let square = float_state_arithmetic(tx.clone(), tx.clone(), 2);
            let mut correction = float_state_arithmetic(square.clone(), denominator.clone(), 3);
            let mut scale = make_float8_value(0.0f64);
            if regression {
                scale = float_state_arithmetic(make_float8_value(1.0f64), denominator.clone(), 3);
                correction = float_state_arithmetic(square.clone(), scale.clone(), 2);
            };
            sxx = float_state_arithmetic(sxx, correction.clone(), 0);
            let x_infinite = or_finish(float_transition_test(sx.clone(), 2), float_transition_test(sxx.clone(), 2));
            let mut overflow = float_transition_overflow(x_infinite.clone(), old_sx.clone(), x.clone());
            if regression {
                let ty = float_state_arithmetic(float_state_arithmetic(y.clone(), n.clone(), 2), sy.clone(), 1);
                let y_square = float_state_arithmetic(ty.clone(), ty.clone(), 2);
                syy = float_state_arithmetic(syy, float_state_arithmetic(y_square, scale.clone(), 2), 0);
                let product = float_state_arithmetic(tx.clone(), ty, 2);
                sxy = float_state_arithmetic(sxy, float_state_arithmetic(product, scale.clone(), 2), 0);
                let y_infinite =
                    or_finish(float_transition_test(sy.clone(), 2), float_transition_test(syy.clone(), 2));
                overflow = or_finish(overflow, float_transition_overflow(y_infinite, old_sy.clone(), y.clone()));
                let xy_overflow =
                    float_transition_overflow(float_transition_test(sxy.clone(), 2), old_sx.clone(), x);
                overflow = or_finish(overflow, float_transition_overflow(xy_overflow, old_sy.clone(), y));
                syy = float_transition_nan(syy.clone(), float_transition_test(syy, 2));
                sxy = float_transition_nan(sxy.clone(), float_transition_test(sxy, 2));
                sxx = float_transition_nan(sxx.clone(), float_transition_test(sxx, 2));
            } else {
                sxx = float_transition_nan(sxx, x_infinite.clone());
            };
            if overflow == CheckOutcome::True {
                return ArrayValue::Error(make_sql_error_message(FLOAT_CORE_RANGE, "value out of range: overflow"));
            };
            if overflow != CheckOutcome::False {
                let mut local_flavor_188_16: i32 = unresolved_flavor; if let CheckOutcome::Unknown = x_infinite { if local_flavor_188_16 < 1 { local_flavor_188_16 = 1; }; }; if let CheckOutcome::Unimplemented = x_infinite { local_flavor_188_16 = 2; }; if let Float8Value::Unknown = scale { if local_flavor_188_16 < 1 { local_flavor_188_16 = 1; }; }; if let Float8Value::Unimplemented = scale { local_flavor_188_16 = 2; }; if let Float8Value::Unknown = correction { if local_flavor_188_16 < 1 { local_flavor_188_16 = 1; }; }; if let Float8Value::Unimplemented = correction { local_flavor_188_16 = 2; }; if let Float8Value::Unknown = square { if local_flavor_188_16 < 1 { local_flavor_188_16 = 1; }; }; if let Float8Value::Unimplemented = square { local_flavor_188_16 = 2; }; if let Float8Value::Unknown = denominator { if local_flavor_188_16 < 1 { local_flavor_188_16 = 1; }; }; if let Float8Value::Unimplemented = denominator { local_flavor_188_16 = 2; }; if let Float8Value::Unknown = tx { if local_flavor_188_16 < 1 { local_flavor_188_16 = 1; }; }; if let Float8Value::Unimplemented = tx { local_flavor_188_16 = 2; }; if let Float8Value::Unknown = old_sy { if local_flavor_188_16 < 1 { local_flavor_188_16 = 1; }; }; if let Float8Value::Unimplemented = old_sy { local_flavor_188_16 = 2; }; if let Float8Value::Unknown = sxx { if local_flavor_188_16 < 1 { local_flavor_188_16 = 1; }; }; if let Float8Value::Unimplemented = sxx { local_flavor_188_16 = 2; }; if let Float8Value::Unknown = sx { if local_flavor_188_16 < 1 { local_flavor_188_16 = 1; }; }; if let Float8Value::Unimplemented = sx { local_flavor_188_16 = 2; }; if let Float8Value::Unknown = n { if local_flavor_188_16 < 1 { local_flavor_188_16 = 1; }; }; if let Float8Value::Unimplemented = n { local_flavor_188_16 = 2; }; if let Float8Value::Unknown = old_sx { if local_flavor_188_16 < 1 { local_flavor_188_16 = 1; }; }; if let Float8Value::Unimplemented = old_sx { local_flavor_188_16 = 2; }; if let Float8Value::Unknown = old_n { if local_flavor_188_16 < 1 { local_flavor_188_16 = 1; }; }; if let Float8Value::Unimplemented = old_n { local_flavor_188_16 = 2; }; if let BoolValue::Unknown = validity { if local_flavor_188_16 < 1 { local_flavor_188_16 = 1; }; }; if let BoolValue::Unimplemented = validity { local_flavor_188_16 = 2; }; return array_unresolved(local_flavor_188_16);
            };
        } else {
            let special_x = float_transition_test(x, 3);
            sxx = float_transition_nan(sxx, special_x.clone());
            if regression {
                let special_y = float_transition_test(y, 3);
                syy = float_transition_nan(syy, special_y.clone());
                sxy = float_transition_nan(sxy, or_finish(special_x, special_y));
            };
        };
        return float_transition_output(n, sx, sxx, sy, syy, sxy, regression);
    };
    array_unresolved(unresolved_flavor)
}

fn float_transition_copy(input: &ArrayPayload, regression: bool) -> ArrayValue {
    let mut sy = make_float8_value(0.0f64);
    let mut syy = sy.clone();
    let mut sxy = sy.clone();
    if regression {
        sy = float_state_field(input, 3);
        syy = float_state_field(input, 4);
        sxy = float_state_field(input, 5);
    };
    float_transition_output(
        float_state_field(input, 0),
        float_state_field(input, 1),
        float_state_field(input, 2),
        sy,
        syy,
        sxy,
        regression,
    )
}

fn float_combine_variance(
    first: Float8Value,
    second: Float8Value,
    counts: Float8Value,
    tx: Float8Value,
    ty: Float8Value,
    n: Float8Value,
) -> Float8Value {
    let mut unresolved_flavor: i32 = 0;
    if let Float8Value::Unknown = first { unresolved_flavor = 1; };
    if let Float8Value::UnspecifiedNan = first { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let Float8Value::Unknown = second { unresolved_flavor = 1; };
    if let Float8Value::UnspecifiedNan = second { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let Float8Value::Unknown = counts { unresolved_flavor = 1; };
    if let Float8Value::UnspecifiedNan = counts { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let Float8Value::Unknown = tx { unresolved_flavor = 1; };
    if let Float8Value::UnspecifiedNan = tx { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let Float8Value::Unknown = ty { unresolved_flavor = 1; };
    if let Float8Value::UnspecifiedNan = ty { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let Float8Value::Unknown = n { unresolved_flavor = 1; };
    if let Float8Value::UnspecifiedNan = n { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let Float8Value::Unimplemented = first { unresolved_flavor = 2; };
    if let Float8Value::Unimplemented = second { unresolved_flavor = 2; };
    if let Float8Value::Unimplemented = counts { unresolved_flavor = 2; };
    if let Float8Value::Unimplemented = tx { unresolved_flavor = 2; };
    if let Float8Value::Unimplemented = ty { unresolved_flavor = 2; };
    if let Float8Value::Unimplemented = n { unresolved_flavor = 2; };
    let product = float_state_arithmetic(float_state_arithmetic(counts, tx, 2), ty, 2);
    let correction = float_state_arithmetic(product.clone(), n, 3);
    let sum = float_state_arithmetic(first.clone(), second.clone(), 0);
    let result = float_state_arithmetic(sum.clone(), correction.clone(), 0);
    let overflow = float_transition_overflow(float_transition_test(result.clone(), 2), first, second);
    if overflow == CheckOutcome::True {
        return Float8Value::Error(make_sql_error_message(FLOAT_CORE_RANGE, "value out of range: overflow"));
    };
    if overflow != CheckOutcome::False {
        let mut local_flavor_254_8: i32 = unresolved_flavor; if let Float8Value::Unknown = result { if local_flavor_254_8 < 1 { local_flavor_254_8 = 1; }; }; if let Float8Value::Unimplemented = result { local_flavor_254_8 = 2; }; if let Float8Value::Unknown = sum { if local_flavor_254_8 < 1 { local_flavor_254_8 = 1; }; }; if let Float8Value::Unimplemented = sum { local_flavor_254_8 = 2; }; if let Float8Value::Unknown = correction { if local_flavor_254_8 < 1 { local_flavor_254_8 = 1; }; }; if let Float8Value::Unimplemented = correction { local_flavor_254_8 = 2; }; if let Float8Value::Unknown = product { if local_flavor_254_8 < 1 { local_flavor_254_8 = 1; }; }; if let Float8Value::Unimplemented = product { local_flavor_254_8 = 2; }; return float8_unresolved(local_flavor_254_8);
    };
    result
}

fn float_array_combine(
    left: ArrayValue,
    right: ArrayValue,
    regression: bool,
    state_message: &'static str,
) -> ArrayValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayValue::Unknown = left { unresolved_flavor = 1; };
    if let ArrayValue::Unknown = right { unresolved_flavor = 1; };
    if let ArrayValue::Unimplemented = left { unresolved_flavor = 2; };
    if let ArrayValue::Unimplemented = right { unresolved_flavor = 2; };
    if let ArrayValue::Error(error) = left {
        return ArrayValue::Error(error);
    };
    if let ArrayValue::Error(error) = right {
        return ArrayValue::Error(error);
    };
    if let ArrayValue::Null = left {
        return ArrayValue::Null;
    };
    if let ArrayValue::Null = right {
        return ArrayValue::Null;
    };
    if let ArrayValue::Value(first) = left {
        if let ArrayValue::Value(second) = right {
            let mut width: usize = 3;
            if regression {
                width = 6;
            };
            let first_valid = float_array_state_valid(&first, width, state_message);
            let second_valid = float_array_state_valid(&second, width, state_message);
            if let BoolValue::Error(error) = first_valid {
                return ArrayValue::Error(error);
            };
            if let BoolValue::Error(error) = second_valid {
                return ArrayValue::Error(error);
            };
            if first_valid != BoolValue::Value(true) || second_valid != BoolValue::Value(true) {
                let mut validity_flavor: i32 = unresolved_flavor;
                if let BoolValue::Unknown = first_valid { if validity_flavor < 1 { validity_flavor = 1; }; };
                if let BoolValue::Unknown = second_valid { if validity_flavor < 1 { validity_flavor = 1; }; };
                if let BoolValue::Unimplemented = first_valid { validity_flavor = 2; };
                if let BoolValue::Unimplemented = second_valid { validity_flavor = 2; };
                return array_unresolved(validity_flavor);
            };
            let n1 = float_state_field(&first, 0);
            let n2 = float_state_field(&second, 0);
            let first_empty = float_transition_test(n1.clone(), 1);
            if first_empty == CheckOutcome::True {
                return float_transition_copy(&second, regression);
            };
            if first_empty != CheckOutcome::False {
                let mut local_flavor_301_16: i32 = unresolved_flavor; if let Float8Value::Unknown = n2 { if local_flavor_301_16 < 1 { local_flavor_301_16 = 1; }; }; if let Float8Value::Unimplemented = n2 { local_flavor_301_16 = 2; }; if let Float8Value::Unknown = n1 { if local_flavor_301_16 < 1 { local_flavor_301_16 = 1; }; }; if let Float8Value::Unimplemented = n1 { local_flavor_301_16 = 2; }; if let BoolValue::Unknown = second_valid { if local_flavor_301_16 < 1 { local_flavor_301_16 = 1; }; }; if let BoolValue::Unimplemented = second_valid { local_flavor_301_16 = 2; }; if let BoolValue::Unknown = first_valid { if local_flavor_301_16 < 1 { local_flavor_301_16 = 1; }; }; if let BoolValue::Unimplemented = first_valid { local_flavor_301_16 = 2; }; return array_unresolved(local_flavor_301_16);
            };
            let second_empty = float_transition_test(n2.clone(), 1);
            if second_empty == CheckOutcome::True {
                return float_transition_copy(&first, regression);
            };
            if second_empty != CheckOutcome::False {
                let mut local_flavor_308_16: i32 = unresolved_flavor; if let CheckOutcome::Unknown = first_empty { if local_flavor_308_16 < 1 { local_flavor_308_16 = 1; }; }; if let CheckOutcome::Unimplemented = first_empty { local_flavor_308_16 = 2; }; if let Float8Value::Unknown = n2 { if local_flavor_308_16 < 1 { local_flavor_308_16 = 1; }; }; if let Float8Value::Unimplemented = n2 { local_flavor_308_16 = 2; }; if let Float8Value::Unknown = n1 { if local_flavor_308_16 < 1 { local_flavor_308_16 = 1; }; }; if let Float8Value::Unimplemented = n1 { local_flavor_308_16 = 2; }; if let BoolValue::Unknown = second_valid { if local_flavor_308_16 < 1 { local_flavor_308_16 = 1; }; }; if let BoolValue::Unimplemented = second_valid { local_flavor_308_16 = 2; }; if let BoolValue::Unknown = first_valid { if local_flavor_308_16 < 1 { local_flavor_308_16 = 1; }; }; if let BoolValue::Unimplemented = first_valid { local_flavor_308_16 = 2; }; return array_unresolved(local_flavor_308_16);
            };
            let n = float_state_arithmetic(n1.clone(), n2.clone(), 0);
            let counts = float_state_arithmetic(n1.clone(), n2.clone(), 2);
            let mut results: Vec<Float8Value> = Vec::new();
            let mut tx = make_float8_value(0.0f64);
            let mut ty = tx.clone();
            let mut index: usize = 1;
            while index < width {
                let a = float_state_field(&first, index);
                let b = float_state_field(&second, index);
                let mut result = Float8Value::Unknown;
                if index == 1 || index == 3 {
                    result = sql__pg_catalog__float8pl__g3ou(a.clone(), b.clone());
                    let difference = float_state_arithmetic(
                        float_state_arithmetic(a, n1.clone(), 3),
                        float_state_arithmetic(b, n2.clone(), 3),
                        1,
                    );
                    if index == 1 {
                        tx = difference;
                    } else {
                        ty = difference;
                    };
                } else {
                    let mut x = tx.clone();
                    let mut y = tx.clone();
                    if index == 4 {
                        x = ty.clone();
                        y = ty.clone();
                    };
                    if index == 5 {
                        y = ty.clone();
                    };
                    result = float_combine_variance(a, b, counts.clone(), x, y, n.clone());
                };
                if let Float8Value::Error(error) = result {
                    return ArrayValue::Error(error);
                };
                let mut condition_flavor_347_16: i32 = unresolved_flavor; if let Float8Value::Unknown = result { if condition_flavor_347_16 < 1 { condition_flavor_347_16 = 1; }; }; if let Float8Value::Unimplemented = result { condition_flavor_347_16 = 2; }; if result == Float8Value::Unknown || result == Float8Value::Unimplemented {
                    return array_unresolved(condition_flavor_347_16);
                };
                results.push(result);
                index += 1;
            }
            let mut sy = make_float8_value(0.0f64);
            let mut syy = sy.clone();
            let mut sxy = sy.clone();
            if regression {
                sy = results[2].clone();
                syy = results[3].clone();
                sxy = results[4].clone();
            };
            return float_transition_output(n, results[0].clone(), results[1].clone(), sy, syy, sxy, regression);
        };
    };
    array_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__float4_accum__nnxi(input: ArrayValue, amount: Float4Value) -> ArrayValue {
    float_array_accumulate(
        input,
        make_float8_value(0.0f64),
        float4_widen(amount),
        false,
        "float4_accum: expected 3-element float8 array",
    )
}

pub fn sql__pg_catalog__float8_accum__ma58(input: ArrayValue, amount: Float8Value) -> ArrayValue {
    float_array_accumulate(
        input,
        make_float8_value(0.0f64),
        amount,
        false,
        "float8_accum: expected 3-element float8 array",
    )
}

pub fn sql__pg_catalog__float8_regr_accum__iufl(
    input: ArrayValue,
    y: Float8Value,
    x: Float8Value,
) -> ArrayValue {
    float_array_accumulate(input, y, x, true, "float8_regr_accum: expected 6-element float8 array")
}

pub fn sql__pg_catalog__float8_combine__5got(left: ArrayValue, right: ArrayValue) -> ArrayValue {
    float_array_combine(left, right, false, "float8_combine: expected 3-element float8 array")
}

pub fn sql__pg_catalog__float8_regr_combine__nbvr(
    left: ArrayValue,
    right: ArrayValue,
) -> ArrayValue {
    float_array_combine(left, right, true, "float8_regr_combine: expected 6-element float8 array")
}
