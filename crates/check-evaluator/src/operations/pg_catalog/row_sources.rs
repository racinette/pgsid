// The rows set-returning functions produce, one at a time, as the executor fetches them: the
// first row, or NULL for none, and from each row the next.

const SERIES_INVALID_PARAMETER: u32 = 3452619;

// generate_series_step_int4: a step of zero fails on the first fetch, a NULL argument yields no
// rows, as a strict function, and a series ends after a value whose step would overflow.
pub fn series_int4_start(start: Int4Value, finish: Int4Value, step: Int4Value) -> Int4Value {
    let mut unresolved_flavor: i32 = 0;
    if let Int4Value::Unknown = start { unresolved_flavor = 1; };
    if let Int4Value::Unknown = finish { unresolved_flavor = 1; };
    if let Int4Value::Unknown = step { unresolved_flavor = 1; };
    if let Int4Value::Unimplemented = start { unresolved_flavor = 2; };
    if let Int4Value::Unimplemented = finish { unresolved_flavor = 2; };
    if let Int4Value::Unimplemented = step { unresolved_flavor = 2; };
    if let Int4Value::Error(error) = start {
        return Int4Value::Error(error);
    };
    if let Int4Value::Error(error) = finish {
        return Int4Value::Error(error);
    };
    if let Int4Value::Error(error) = step {
        return Int4Value::Error(error);
    };
    if start == Int4Value::Null || finish == Int4Value::Null || step == Int4Value::Null {
        return Int4Value::Null;
    };
    if let Int4Value::Value(first) = start {
        if let Int4Value::Value(last) = finish {
            if let Int4Value::Value(increment) = step {
                if increment == 0 {
                    return Int4Value::Error(make_sql_error_message(SERIES_INVALID_PARAMETER, "step size cannot equal zero"));
                };
                if (increment > 0 && first <= last) || (increment < 0 && first >= last) {
                    return Int4Value::Value(first);
                };
                return Int4Value::Null;
            };
        };
    };
    int4_unresolved(unresolved_flavor)
}

pub fn series_int4_next(current: Int4Value, finish: Int4Value, step: Int4Value) -> Int4Value {
    if let Int4Value::Value(value) = current {
        if let Int4Value::Value(last) = finish {
            if let Int4Value::Value(increment) = step {
                let wide = (value as i64) + (increment as i64);
                if wide > 2147483647i64 || wide < -2147483648i64 {
                    return Int4Value::Null;
                };
                let next = wide as i32;
                if (increment > 0 && next <= last) || (increment < 0 && next >= last) {
                    return Int4Value::Value(next);
                };
            };
        };
    };
    Int4Value::Null
}

// generate_series_step_int8, by the same rules.
pub fn series_int8_start(start: Int8Value, finish: Int8Value, step: Int8Value) -> Int8Value {
    let mut unresolved_flavor: i32 = 0;
    if let Int8Value::Unknown = start { unresolved_flavor = 1; };
    if let Int8Value::Unknown = finish { unresolved_flavor = 1; };
    if let Int8Value::Unknown = step { unresolved_flavor = 1; };
    if let Int8Value::Unimplemented = start { unresolved_flavor = 2; };
    if let Int8Value::Unimplemented = finish { unresolved_flavor = 2; };
    if let Int8Value::Unimplemented = step { unresolved_flavor = 2; };
    if let Int8Value::Error(error) = start {
        return Int8Value::Error(error);
    };
    if let Int8Value::Error(error) = finish {
        return Int8Value::Error(error);
    };
    if let Int8Value::Error(error) = step {
        return Int8Value::Error(error);
    };
    if start == Int8Value::Null || finish == Int8Value::Null || step == Int8Value::Null {
        return Int8Value::Null;
    };
    if let Int8Value::Value(first) = start {
        if let Int8Value::Value(last) = finish {
            if let Int8Value::Value(increment) = step {
                if increment == 0i64 {
                    return Int8Value::Error(make_sql_error_message(SERIES_INVALID_PARAMETER, "step size cannot equal zero"));
                };
                if (increment > 0i64 && first <= last) || (increment < 0i64 && first >= last) {
                    return Int8Value::Value(first);
                };
                return Int8Value::Null;
            };
        };
    };
    int8_unresolved(unresolved_flavor)
}

pub fn series_int8_next(current: Int8Value, finish: Int8Value, step: Int8Value) -> Int8Value {
    if let Int8Value::Value(value) = current {
        if let Int8Value::Value(last) = finish {
            if let Int8Value::Value(increment) = step {
                // pg_add_s64_overflow: the sum leaves the range when both operands lean the
                // same way past what the other leaves room for.
                if increment > 0i64 && value > 9223372036854775807i64 - increment {
                    return Int8Value::Null;
                };
                if increment < 0i64 && value < -9223372036854775807i64 - 1i64 - increment {
                    return Int8Value::Null;
                };
                let next = value + increment;
                if (increment > 0i64 && next <= last) || (increment < 0i64 && next >= last) {
                    return Int8Value::Value(next);
                };
            };
        };
    };
    Int8Value::Null
}

// How many elements array_unnest yields: every element in storage order, NULLs included, and
// none for a NULL array, as a strict function.
pub fn array_flat_count(input: ArrayValue) -> Int4Value {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayValue::Unknown = input { unresolved_flavor = 1; };
    if let ArrayValue::Unimplemented = input { unresolved_flavor = 2; };
    if let ArrayValue::Error(error) = input {
        return Int4Value::Error(error);
    };
    if let ArrayValue::Null = input {
        return Int4Value::Null;
    };
    if let ArrayValue::Value(value) = input {
        let count = value.elements.len() as i32;
        return Int4Value::Value(count);
    };
    int4_unresolved(unresolved_flavor)
}

// Whether a scan fetches another row: the consumer still wants one and the source has it.
pub fn row_series_int4_more(running: CheckOutcome, current: Int4Value) -> bool {
    if running != CheckOutcome::True {
        return false;
    };
    if let Int4Value::Value(_) = current {
        return true;
    };
    false
}

pub fn row_series_int8_more(running: CheckOutcome, current: Int8Value) -> bool {
    if running != CheckOutcome::True {
        return false;
    };
    if let Int8Value::Value(_) = current {
        return true;
    };
    false
}

pub fn row_index_more(running: CheckOutcome, index: Int4Value, count: Int4Value) -> bool {
    if running != CheckOutcome::True {
        return false;
    };
    if let Int4Value::Value(position) = index {
        if let Int4Value::Value(total) = count {
            return position < total;
        };
    };
    false
}

const LIMIT_INVALID_OFFSET: u32 = 3452613;
const LIMIT_INVALID_COUNT: u32 = 3452612;

// recompute_limits: a NULL offset is none, and a negative one fails.
pub fn limit_offset_value(offset: Int8Value) -> Int8Value {
    if offset == Int8Value::Null {
        return Int8Value::Value(0i64);
    };
    if let Int8Value::Value(rows) = offset {
        if rows < 0i64 {
            return Int8Value::Error(make_sql_error_message(LIMIT_INVALID_OFFSET, "OFFSET must not be negative"));
        };
    };
    offset
}

// A NULL count is no limit, and a negative one fails.
pub fn limit_count_value(count: Int8Value) -> Int8Value {
    if let Int8Value::Value(rows) = count {
        if rows < 0i64 {
            return Int8Value::Error(make_sql_error_message(LIMIT_INVALID_COUNT, "LIMIT must not be negative"));
        };
    };
    count
}

// Whether the scan below a limit has fetched every row the limit passes on: a count of zero
// fetches none, and the scan stops once the rows past the offset reach the count.
pub fn limit_reached(position: Int8Value, offset: Int8Value, count: Int8Value) -> bool {
    if let Int8Value::Value(rows) = count {
        if rows == 0i64 {
            return true;
        };
        if let Int8Value::Value(fetched) = position {
            if let Int8Value::Value(skipped) = offset {
                return fetched - skipped >= rows;
            };
        };
    };
    false
}

// The count of rows fetched once another is.
pub fn limit_position_next(position: Int8Value) -> Int8Value {
    if let Int8Value::Value(fetched) = position {
        return Int8Value::Value(fetched + 1i64);
    };
    position
}

// Whether the row just fetched lies past the offset.
pub fn limit_passes(position: Int8Value, offset: Int8Value) -> bool {
    if let Int8Value::Value(fetched) = position {
        if let Int8Value::Value(skipped) = offset {
            return fetched > skipped;
        };
    };
    false
}
