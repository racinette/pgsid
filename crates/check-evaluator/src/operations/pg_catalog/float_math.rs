const FLOAT_SQRT_ARGUMENT: u32 = 3452595;

pub fn sql__pg_catalog__dsqrt__5pmk(input: Float8Value) -> Float8Value {
    if let Float8Value::Value(bits) = input {
        let number = float8_number(bits);
        if number != number { return Float8Value::UnspecifiedNan; };
        if number < 0.0f64 {
            return Float8Value::Error(make_sql_error_message(FLOAT_SQRT_ARGUMENT, "cannot take square root of a negative number"));
        };
        let result = number.sqrt();
        let infinity = 1.0f64 / 0.0f64;
        if result.abs() == infinity && number.abs() != infinity {
            return Float8Value::Error(make_sql_error_message(FLOAT_CORE_RANGE, "value out of range: overflow"));
        };
        if result == 0.0f64 && number != 0.0f64 {
            return Float8Value::Error(make_sql_error_message(FLOAT_CORE_RANGE, "value out of range: underflow"));
        };
        return make_float8_value(result);
    };
    input
}

pub fn sql__pg_catalog__sqrt__l707(input: Float8Value) -> Float8Value {
    sql__pg_catalog__dsqrt__5pmk(input)
}
