// A timestamptz as whole microseconds since 1970-01-01 00:00:00 UTC, as a numeric: the count of a
// value after 294247-01-10 04:00:54.775807+00 leaves 64 bits.

const TIMESTAMPTZ_UNIX_OVERFLOW: u32 = 3452552;
const TIMESTAMPTZ_UNIX_FRACTION: u32 = 3452619;
// 2000-01-01, which the stored count is from.
const TIMESTAMPTZ_UNIX_EPOCH: i64 = 946684800000000i64;

pub fn timestamptz_unix_microseconds(count: i64) -> NumericVar {
    if count == 9223372036854775807i64 {
        return numeric_var_special(NUMERIC_SIGN_PINF);
    };
    if count == -9223372036854775808i64 {
        return numeric_var_special(NUMERIC_SIGN_NINF);
    };
    let stored = numeric_var_from_i64(count);
    let epoch = numeric_var_from_i64(TIMESTAMPTZ_UNIX_EPOCH);
    numeric_var_add(&stored, &epoch)
}

// The timestamptz of a count. NaN is refused as to_timestamp refuses it, and a count out of range
// as timestamptz_recv does; one with a fraction of a microsecond has no counterpart there.
pub fn timestamptz_from_unix_microseconds(count: NumericVar) -> TimestamptzValue {
    if count.sign == NUMERIC_SIGN_PINF {
        return TimestamptzValue::Value(9223372036854775807i64);
    };
    if count.sign == NUMERIC_SIGN_NINF {
        return TimestamptzValue::Value(-9223372036854775808i64);
    };
    if count.sign == NUMERIC_SIGN_NAN {
        return TimestamptzValue::Error(make_sql_error_message(
            TIMESTAMPTZ_UNIX_OVERFLOW,
            "timestamp cannot be NaN",
        ));
    };
    if numeric_is_integer(&count) == false {
        return TimestamptzValue::Error(make_sql_error_message(
            TIMESTAMPTZ_UNIX_FRACTION,
            "timestamp cannot have a fraction of a microsecond",
        ));
    };
    let epoch = numeric_var_from_i64(TIMESTAMPTZ_UNIX_EPOCH);
    let stored = numeric_integer_value(NumericValue::Value(numeric_var_sub(&count, &epoch)));
    if let Int8Value::Value(value) = stored {
        // The extremes of the stored count are the infinities, which no finite count is.
        if value > -9223372036854775808i64 && value < 9223372036854775807i64 {
            return make_timestamptz_value(value);
        };
    };
    TimestamptzValue::Error(make_sql_error_message(
        TIMESTAMPTZ_UNIX_OVERFLOW,
        "timestamp out of range",
    ))
}
