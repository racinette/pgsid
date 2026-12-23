// 1 for infinity, -1 for -infinity and 0 for a finite interval.
pub fn interval_special(value: IntervalPayload) -> i32 {
    if value.months == 2147483647
        && value.days == 2147483647
        && value.time == 9223372036854775807i64
    {
        return 1;
    }
    if value.months == (-2147483647 - 1)
        && value.days == (-2147483647 - 1)
        && value.time == (-9223372036854775808i64)
    {
        return -1;
    }
    0
}
fn clock_order(left: i64, right: i64) -> i32 {
    if left < right {
        return -1;
    }
    if left > right {
        return 1;
    }
    0
}
// What a finite interval compares by: its length in whole days, a month being thirty and a day
// twenty-four hours, and the microseconds of a day beyond them.
#[derive(Clone, Copy)]
pub struct IntervalSpan {
    pub days: i64,
    pub microseconds: i64,
}
pub fn interval_length(value: IntervalPayload) -> IntervalSpan {
    let mut days =
        (value.months as i64) * 30i64 + (value.days as i64) + value.time / 86400000000i64;
    let mut microseconds = value.time % 86400000000i64;
    if microseconds < 0i64 {
        days = days - 1i64;
        microseconds = microseconds + 86400000000i64;
    };
    IntervalSpan {
        days: days,
        microseconds: microseconds,
    }
}
fn interval_order(left: IntervalPayload, right: IntervalPayload) -> i32 {
    let a_special = interval_special(left);
    let b_special = interval_special(right);
    if a_special != 0 || b_special != 0 {
        return clock_order(a_special as i64, b_special as i64);
    }
    let a = interval_length(left);
    let b = interval_length(right);
    let days = clock_order(a.days, b.days);
    if days != 0 {
        return days;
    }
    clock_order(a.microseconds, b.microseconds)
}
// time + zone * USECS_PER_SEC as the server computes it, wrapping past the int64 range: a value
// read across the elements of an array can be any bits.
fn timetz_utc(value: TimetzPayload) -> i64 {
    let offset = (value.zone as i64) * 1000000i64;
    if offset > 0i64 && value.time > 9223372036854775807i64 - offset {
        return value.time - (9223372036854775807i64 - offset) - 1i64 + -9223372036854775808i64;
    };
    if offset < 0i64 && value.time < -9223372036854775808i64 - offset {
        return value.time - (-9223372036854775808i64 - offset) + 1i64 + 9223372036854775807i64;
    };
    value.time + offset
}

fn timetz_order(left: TimetzPayload, right: TimetzPayload) -> i32 {
    let a = timetz_utc(left);
    let b = timetz_utc(right);
    let utc = clock_order(a, b);
    if utc != 0 {
        return utc;
    }
    clock_order(left.zone as i64, right.zone as i64)
}

fn time_value_order(left: TimeValue, right: TimeValue) -> Int4Value {
    let mut unresolved_flavor: i32 = 0;
    if let TimeValue::Unknown = left { unresolved_flavor = 1; };
    if let TimeValue::Unknown = right { unresolved_flavor = 1; };
    if let TimeValue::Unimplemented = left { unresolved_flavor = 2; };
    if let TimeValue::Unimplemented = right { unresolved_flavor = 2; };
    if let TimeValue::Error(error) = left {
        return Int4Value::Error(error);
    }
    if let TimeValue::Error(error) = right {
        return Int4Value::Error(error);
    }
    let mut condition_flavor_72_4: i32 = unresolved_flavor; if let TimeValue::Unknown = left { if condition_flavor_72_4 < 1 { condition_flavor_72_4 = 1; }; }; if let TimeValue::Unimplemented = left { condition_flavor_72_4 = 2; }; if let TimeValue::Unknown = right { if condition_flavor_72_4 < 1 { condition_flavor_72_4 = 1; }; }; if let TimeValue::Unimplemented = right { condition_flavor_72_4 = 2; }; if (left == TimeValue::Unknown || left == TimeValue::Unimplemented) || (right == TimeValue::Unknown || right == TimeValue::Unimplemented) {
        return int4_unresolved(condition_flavor_72_4);
    }
    if left == TimeValue::Null || right == TimeValue::Null {
        return Int4Value::Null;
    }
    if let TimeValue::Value(a) = left {
        if let TimeValue::Value(b) = right {
            return make_int4_value(clock_order(a, b));
        };
    };
    int4_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__time_cmp__rxkq(left: TimeValue, right: TimeValue) -> Int4Value {
    time_value_order(left, right)
}

pub fn sql__pg_catalog__time_eq__6vbi(left: TimeValue, right: TimeValue) -> BoolValue {
    value_order_finish(time_value_order(left, right), 0)
}

pub fn sql__pg_catalog__time_ge__dsjr(left: TimeValue, right: TimeValue) -> BoolValue {
    value_order_finish(time_value_order(left, right), 5)
}

pub fn sql__pg_catalog__time_gt__sf2e(left: TimeValue, right: TimeValue) -> BoolValue {
    value_order_finish(time_value_order(left, right), 4)
}

pub fn sql__pg_catalog__time_larger__98xe(left: TimeValue, right: TimeValue) -> TimeValue {
    let mut unresolved_flavor: i32 = 0;
    if let TimeValue::Unknown = left { unresolved_flavor = 1; };
    if let TimeValue::Unknown = right { unresolved_flavor = 1; };
    if let TimeValue::Unimplemented = left { unresolved_flavor = 2; };
    if let TimeValue::Unimplemented = right { unresolved_flavor = 2; };
    let order = time_value_order(left.clone(), right.clone());
    if let Int4Value::Error(error) = order {
        return TimeValue::Error(error);
    }
    let mut condition_flavor_112_4: i32 = unresolved_flavor; if let Int4Value::Unknown = order { if condition_flavor_112_4 < 1 { condition_flavor_112_4 = 1; }; }; if let Int4Value::Unimplemented = order { condition_flavor_112_4 = 2; }; if order == Int4Value::Unknown || order == Int4Value::Unimplemented {
        return time_unresolved(condition_flavor_112_4);
    }
    if order == Int4Value::Null {
        return TimeValue::Null;
    }
    if let Int4Value::Value(value) = order {
        if value > 0 {
            return left;
        }
        return right;
    };
    time_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__time_le__fpuk(left: TimeValue, right: TimeValue) -> BoolValue {
    value_order_finish(time_value_order(left, right), 3)
}

pub fn sql__pg_catalog__time_lt__bga9(left: TimeValue, right: TimeValue) -> BoolValue {
    value_order_finish(time_value_order(left, right), 2)
}

pub fn sql__pg_catalog__time_ne__1le4(left: TimeValue, right: TimeValue) -> BoolValue {
    value_order_finish(time_value_order(left, right), 1)
}

pub fn sql__pg_catalog__time_smaller__a0k2(left: TimeValue, right: TimeValue) -> TimeValue {
    let mut unresolved_flavor: i32 = 0;
    if let TimeValue::Unknown = left { unresolved_flavor = 1; };
    if let TimeValue::Unknown = right { unresolved_flavor = 1; };
    if let TimeValue::Unimplemented = left { unresolved_flavor = 2; };
    if let TimeValue::Unimplemented = right { unresolved_flavor = 2; };
    let order = time_value_order(left.clone(), right.clone());
    if let Int4Value::Error(error) = order {
        return TimeValue::Error(error);
    }
    let mut condition_flavor_149_4: i32 = unresolved_flavor; if let Int4Value::Unknown = order { if condition_flavor_149_4 < 1 { condition_flavor_149_4 = 1; }; }; if let Int4Value::Unimplemented = order { condition_flavor_149_4 = 2; }; if order == Int4Value::Unknown || order == Int4Value::Unimplemented {
        return time_unresolved(condition_flavor_149_4);
    }
    if order == Int4Value::Null {
        return TimeValue::Null;
    }
    if let Int4Value::Value(value) = order {
        if value < 0 {
            return left;
        }
        return right;
    };
    time_unresolved(unresolved_flavor)
}

fn timetz_value_order(left: TimetzValue, right: TimetzValue) -> Int4Value {
    let mut unresolved_flavor: i32 = 0;
    if let TimetzValue::Unknown = left { unresolved_flavor = 1; };
    if let TimetzValue::Unknown = right { unresolved_flavor = 1; };
    if let TimetzValue::Unimplemented = left { unresolved_flavor = 2; };
    if let TimetzValue::Unimplemented = right { unresolved_flavor = 2; };
    if let TimetzValue::Error(error) = left {
        return Int4Value::Error(error);
    }
    if let TimetzValue::Error(error) = right {
        return Int4Value::Error(error);
    }
    let mut condition_flavor_176_4: i32 = unresolved_flavor; if let TimetzValue::Unknown = left { if condition_flavor_176_4 < 1 { condition_flavor_176_4 = 1; }; }; if let TimetzValue::Unimplemented = left { condition_flavor_176_4 = 2; }; if let TimetzValue::Unknown = right { if condition_flavor_176_4 < 1 { condition_flavor_176_4 = 1; }; }; if let TimetzValue::Unimplemented = right { condition_flavor_176_4 = 2; }; if (left == TimetzValue::Unknown || left == TimetzValue::Unimplemented) || (right == TimetzValue::Unknown || right == TimetzValue::Unimplemented) {
        return int4_unresolved(condition_flavor_176_4);
    }
    if left == TimetzValue::Null || right == TimetzValue::Null {
        return Int4Value::Null;
    }
    if let TimetzValue::Value(a) = left {
        if let TimetzValue::Value(b) = right {
            return make_int4_value(timetz_order(a, b));
        };
    };
    int4_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__timetz_cmp__wy50(left: TimetzValue, right: TimetzValue) -> Int4Value {
    timetz_value_order(left, right)
}

pub fn sql__pg_catalog__timetz_eq__h04s(left: TimetzValue, right: TimetzValue) -> BoolValue {
    value_order_finish(timetz_value_order(left, right), 0)
}

pub fn sql__pg_catalog__timetz_ge__wb7v(left: TimetzValue, right: TimetzValue) -> BoolValue {
    value_order_finish(timetz_value_order(left, right), 5)
}

pub fn sql__pg_catalog__timetz_gt__4zis(left: TimetzValue, right: TimetzValue) -> BoolValue {
    value_order_finish(timetz_value_order(left, right), 4)
}

pub fn sql__pg_catalog__timetz_larger__yvok(left: TimetzValue, right: TimetzValue) -> TimetzValue {
    let mut unresolved_flavor: i32 = 0;
    if let TimetzValue::Unknown = left { unresolved_flavor = 1; };
    if let TimetzValue::Unknown = right { unresolved_flavor = 1; };
    if let TimetzValue::Unimplemented = left { unresolved_flavor = 2; };
    if let TimetzValue::Unimplemented = right { unresolved_flavor = 2; };
    let order = timetz_value_order(left.clone(), right.clone());
    if let Int4Value::Error(error) = order {
        return TimetzValue::Error(error);
    }
    let mut condition_flavor_216_4: i32 = unresolved_flavor; if let Int4Value::Unknown = order { if condition_flavor_216_4 < 1 { condition_flavor_216_4 = 1; }; }; if let Int4Value::Unimplemented = order { condition_flavor_216_4 = 2; }; if order == Int4Value::Unknown || order == Int4Value::Unimplemented {
        return timetz_unresolved(condition_flavor_216_4);
    }
    if order == Int4Value::Null {
        return TimetzValue::Null;
    }
    if let Int4Value::Value(value) = order {
        if value > 0 {
            return left;
        }
        return right;
    };
    timetz_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__timetz_le__a2hu(left: TimetzValue, right: TimetzValue) -> BoolValue {
    value_order_finish(timetz_value_order(left, right), 3)
}

pub fn sql__pg_catalog__timetz_lt__skyw(left: TimetzValue, right: TimetzValue) -> BoolValue {
    value_order_finish(timetz_value_order(left, right), 2)
}

pub fn sql__pg_catalog__timetz_ne__07by(left: TimetzValue, right: TimetzValue) -> BoolValue {
    value_order_finish(timetz_value_order(left, right), 1)
}

pub fn sql__pg_catalog__timetz_smaller__5wru(left: TimetzValue, right: TimetzValue) -> TimetzValue {
    let mut unresolved_flavor: i32 = 0;
    if let TimetzValue::Unknown = left { unresolved_flavor = 1; };
    if let TimetzValue::Unknown = right { unresolved_flavor = 1; };
    if let TimetzValue::Unimplemented = left { unresolved_flavor = 2; };
    if let TimetzValue::Unimplemented = right { unresolved_flavor = 2; };
    let order = timetz_value_order(left.clone(), right.clone());
    if let Int4Value::Error(error) = order {
        return TimetzValue::Error(error);
    }
    let mut condition_flavor_253_4: i32 = unresolved_flavor; if let Int4Value::Unknown = order { if condition_flavor_253_4 < 1 { condition_flavor_253_4 = 1; }; }; if let Int4Value::Unimplemented = order { condition_flavor_253_4 = 2; }; if order == Int4Value::Unknown || order == Int4Value::Unimplemented {
        return timetz_unresolved(condition_flavor_253_4);
    }
    if order == Int4Value::Null {
        return TimetzValue::Null;
    }
    if let Int4Value::Value(value) = order {
        if value < 0 {
            return left;
        }
        return right;
    };
    timetz_unresolved(unresolved_flavor)
}

fn interval_value_order(left: IntervalValue, right: IntervalValue) -> Int4Value {
    let mut unresolved_flavor: i32 = 0;
    if let IntervalValue::Unknown = left { unresolved_flavor = 1; };
    if let IntervalValue::Unknown = right { unresolved_flavor = 1; };
    if let IntervalValue::Unimplemented = left { unresolved_flavor = 2; };
    if let IntervalValue::Unimplemented = right { unresolved_flavor = 2; };
    if let IntervalValue::Error(error) = left {
        return Int4Value::Error(error);
    }
    if let IntervalValue::Error(error) = right {
        return Int4Value::Error(error);
    }
    let mut condition_flavor_280_4: i32 = unresolved_flavor; if let IntervalValue::Unknown = left { if condition_flavor_280_4 < 1 { condition_flavor_280_4 = 1; }; }; if let IntervalValue::Unimplemented = left { condition_flavor_280_4 = 2; }; if let IntervalValue::Unknown = right { if condition_flavor_280_4 < 1 { condition_flavor_280_4 = 1; }; }; if let IntervalValue::Unimplemented = right { condition_flavor_280_4 = 2; }; if (left == IntervalValue::Unknown || left == IntervalValue::Unimplemented) || (right == IntervalValue::Unknown || right == IntervalValue::Unimplemented) {
        return int4_unresolved(condition_flavor_280_4);
    }
    if left == IntervalValue::Null || right == IntervalValue::Null {
        return Int4Value::Null;
    }
    if let IntervalValue::Value(a) = left {
        if let IntervalValue::Value(b) = right {
            return make_int4_value(interval_order(a, b));
        };
    };
    int4_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__interval_cmp__swxt(left: IntervalValue, right: IntervalValue) -> Int4Value {
    interval_value_order(left, right)
}

pub fn sql__pg_catalog__interval_eq__3wnh(left: IntervalValue, right: IntervalValue) -> BoolValue {
    value_order_finish(interval_value_order(left, right), 0)
}

pub fn sql__pg_catalog__interval_ge__j2eu(left: IntervalValue, right: IntervalValue) -> BoolValue {
    value_order_finish(interval_value_order(left, right), 5)
}

pub fn sql__pg_catalog__interval_gt__qbkh(left: IntervalValue, right: IntervalValue) -> BoolValue {
    value_order_finish(interval_value_order(left, right), 4)
}

pub fn sql__pg_catalog__interval_larger__vd9t(
    left: IntervalValue,
    right: IntervalValue,
) -> IntervalValue {
    let mut unresolved_flavor: i32 = 0;
    if let IntervalValue::Unknown = left { unresolved_flavor = 1; };
    if let IntervalValue::Unknown = right { unresolved_flavor = 1; };
    if let IntervalValue::Unimplemented = left { unresolved_flavor = 2; };
    if let IntervalValue::Unimplemented = right { unresolved_flavor = 2; };
    let order = interval_value_order(left.clone(), right.clone());
    if let Int4Value::Error(error) = order {
        return IntervalValue::Error(error);
    }
    let mut condition_flavor_323_4: i32 = unresolved_flavor; if let Int4Value::Unknown = order { if condition_flavor_323_4 < 1 { condition_flavor_323_4 = 1; }; }; if let Int4Value::Unimplemented = order { condition_flavor_323_4 = 2; }; if order == Int4Value::Unknown || order == Int4Value::Unimplemented {
        return interval_unresolved(condition_flavor_323_4);
    }
    if order == Int4Value::Null {
        return IntervalValue::Null;
    }
    if let Int4Value::Value(value) = order {
        if value > 0 {
            return left;
        }
        return right;
    };
    interval_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__interval_le__ep4r(left: IntervalValue, right: IntervalValue) -> BoolValue {
    value_order_finish(interval_value_order(left, right), 3)
}

pub fn sql__pg_catalog__interval_lt__myly(left: IntervalValue, right: IntervalValue) -> BoolValue {
    value_order_finish(interval_value_order(left, right), 2)
}

pub fn sql__pg_catalog__interval_ne__a38a(left: IntervalValue, right: IntervalValue) -> BoolValue {
    value_order_finish(interval_value_order(left, right), 1)
}

pub fn sql__pg_catalog__interval_smaller__ns56(
    left: IntervalValue,
    right: IntervalValue,
) -> IntervalValue {
    let mut unresolved_flavor: i32 = 0;
    if let IntervalValue::Unknown = left { unresolved_flavor = 1; };
    if let IntervalValue::Unknown = right { unresolved_flavor = 1; };
    if let IntervalValue::Unimplemented = left { unresolved_flavor = 2; };
    if let IntervalValue::Unimplemented = right { unresolved_flavor = 2; };
    let order = interval_value_order(left.clone(), right.clone());
    if let Int4Value::Error(error) = order {
        return IntervalValue::Error(error);
    }
    let mut condition_flavor_363_4: i32 = unresolved_flavor; if let Int4Value::Unknown = order { if condition_flavor_363_4 < 1 { condition_flavor_363_4 = 1; }; }; if let Int4Value::Unimplemented = order { condition_flavor_363_4 = 2; }; if order == Int4Value::Unknown || order == Int4Value::Unimplemented {
        return interval_unresolved(condition_flavor_363_4);
    }
    if order == Int4Value::Null {
        return IntervalValue::Null;
    }
    if let Int4Value::Value(value) = order {
        if value < 0 {
            return left;
        }
        return right;
    };
    interval_unresolved(unresolved_flavor)
}
