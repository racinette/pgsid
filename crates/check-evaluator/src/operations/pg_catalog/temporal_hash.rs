fn temporal_hash_time_input(input: TimeValue) -> Int8Value {
    let mut unresolved_flavor: i32 = 0;
    if let TimeValue::Unknown = input { unresolved_flavor = 1; };
    if let TimeValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TimeValue::Error(error) = input {
        return Int8Value::Error(error);
    };
    if input == TimeValue::Null {
        return Int8Value::Null;
    };
    if let TimeValue::Value(value) = input {
        return make_int8_value(value);
    };
    int8_unresolved(unresolved_flavor)
}
fn temporal_hash_interval_input(input: IntervalValue) -> Int8Value {
    let mut unresolved_flavor: i32 = 0;
    if let IntervalValue::Unknown = input { unresolved_flavor = 1; };
    if let IntervalValue::Unimplemented = input { unresolved_flavor = 2; };
    if let IntervalValue::Error(error) = input {
        return Int8Value::Error(error);
    };
    if input == IntervalValue::Null {
        return Int8Value::Null;
    };
    if let IntervalValue::Value(span) = input {
        let mut days = (span.months as i64) * 30i64 + (span.days as i64);
        let mut factor = 86400000000i64;
        let mut result = span.time;
        while factor > 0i64 {
            if factor % 2i64 != 0i64 {
                result = clock_wrapped_add(result, days);
            };
            days = clock_wrapped_add(days, days);
            factor = factor / 2i64;
        };
        return make_int8_value(result);
    };
    int8_unresolved(unresolved_flavor)
}
fn temporal_hash_timetz(input: TimetzValue, seed: Int8Value) -> Int8Value {
    let mut unresolved_flavor: i32 = 0;
    if let TimetzValue::Unknown = input { unresolved_flavor = 1; };
    if let Int8Value::Unknown = seed { unresolved_flavor = 1; };
    if let TimetzValue::Unimplemented = input { unresolved_flavor = 2; };
    if let Int8Value::Unimplemented = seed { unresolved_flavor = 2; };
    if let TimetzValue::Error(error) = input {
        return Int8Value::Error(error);
    };
    if let Int8Value::Error(error) = seed {
        return Int8Value::Error(error);
    };
    let mut condition_flavor_53_4: i32 = unresolved_flavor; if let TimetzValue::Unknown = input { if condition_flavor_53_4 < 1 { condition_flavor_53_4 = 1; }; }; if let TimetzValue::Unimplemented = input { condition_flavor_53_4 = 2; }; if let Int8Value::Unknown = seed { if condition_flavor_53_4 < 1 { condition_flavor_53_4 = 1; }; }; if let Int8Value::Unimplemented = seed { condition_flavor_53_4 = 2; }; if (input == TimetzValue::Unknown || input == TimetzValue::Unimplemented) || (seed == Int8Value::Unknown || seed == Int8Value::Unimplemented) {
        return int8_unresolved(condition_flavor_53_4);
    };
    if input == TimetzValue::Null || seed == Int8Value::Null {
        return Int8Value::Null;
    };
    if let TimetzValue::Value(clock) = input {
        let time_hash = sql__pg_catalog__hashint8extended__frvh(make_int8_value(clock.time), seed.clone());
        let zone_hash = sql__pg_catalog__hashint4extended__xf6v(make_int4_value(clock.zone), seed);
        return sql__pg_catalog__int8xor__4v56(time_hash, zone_hash);
    };
    int8_unresolved(unresolved_flavor)
}
fn temporal_hash_narrow(input: Int8Value) -> Int4Value {
    let mut unresolved_flavor: i32 = 0;
    if let Int8Value::Unknown = input { unresolved_flavor = 1; };
    if let Int8Value::Unimplemented = input { unresolved_flavor = 2; };
    if let Int8Value::Error(error) = input {
        return Int4Value::Error(error);
    };
    if input == Int8Value::Null {
        return Int4Value::Null;
    };
    if let Int8Value::Value(value) = input {
        return make_int4_value(value as i32);
    };
    int4_unresolved(unresolved_flavor)
}
pub fn sql__pg_catalog__time_hash__yc41(input: TimeValue) -> Int4Value {
    sql__pg_catalog__hashint8__3wid(temporal_hash_time_input(input))
}
pub fn sql__pg_catalog__time_hash_extended__jsyf(input: TimeValue, seed: Int8Value) -> Int8Value {
    sql__pg_catalog__hashint8extended__frvh(temporal_hash_time_input(input), seed)
}
pub fn sql__pg_catalog__timetz_hash__e9xu(input: TimetzValue) -> Int4Value {
    temporal_hash_narrow(temporal_hash_timetz(input, make_int8_value(0i64)))
}
pub fn sql__pg_catalog__timetz_hash_extended__8tni(
    input: TimetzValue,
    seed: Int8Value,
) -> Int8Value {
    temporal_hash_timetz(input, seed)
}
pub fn sql__pg_catalog__interval_hash__1uw4(input: IntervalValue) -> Int4Value {
    sql__pg_catalog__hashint8__3wid(temporal_hash_interval_input(input))
}
pub fn sql__pg_catalog__interval_hash_extended__4x7k(
    input: IntervalValue,
    seed: Int8Value,
) -> Int8Value {
    sql__pg_catalog__hashint8extended__frvh(temporal_hash_interval_input(input), seed)
}
pub fn sql__pg_catalog__interval_pl_time__cdi6(
    amount: IntervalValue,
    input: TimeValue,
) -> TimeValue {
    if let IntervalValue::Error(error) = amount {
        return TimeValue::Error(error);
    };
    if let TimeValue::Error(error) = input {
        return TimeValue::Error(error);
    };
    // The SQL body is one strict operator on the arguments, so a NULL decides beside an unknown.
    if let IntervalValue::Null = amount {
        return TimeValue::Null;
    };
    if let TimeValue::Null = input {
        return TimeValue::Null;
    };
    sql__pg_catalog__time_pl_interval__osxy(input, amount)
}
pub fn sql__pg_catalog__interval_pl_timetz__0g00(
    amount: IntervalValue,
    input: TimetzValue,
) -> TimetzValue {
    if let IntervalValue::Error(error) = amount {
        return TimetzValue::Error(error);
    };
    if let TimetzValue::Error(error) = input {
        return TimetzValue::Error(error);
    };
    // The SQL body is one strict operator on the arguments, so a NULL decides beside an unknown.
    if let IntervalValue::Null = amount {
        return TimetzValue::Null;
    };
    if let TimetzValue::Null = input {
        return TimetzValue::Null;
    };
    sql__pg_catalog__timetz_pl_interval__wmqy(input, amount)
}
