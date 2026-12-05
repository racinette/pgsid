pub fn interval_input_agreement(left: IntervalValue, right: IntervalValue) -> IntervalValue {
    let mut unresolved_flavor: i32 = 0;
    if let IntervalValue::Unknown = left { unresolved_flavor = 1; };
    if let IntervalValue::Unknown = right { unresolved_flavor = 1; };
    if let IntervalValue::Unimplemented = left { unresolved_flavor = 2; };
    if let IntervalValue::Unimplemented = right { unresolved_flavor = 2; };
    if left == right {
        return left;
    };
    // Readings that differ between interval styles wait on the session's IntervalStyle.
    interval_unresolved(resolution_context(unresolved_flavor))
}
