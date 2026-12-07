use pgsid_check_evaluator::{make_numeric_value, NumericValue};

// A numeric value's sign, weight, display scale and base-NBASE digits, or None for a value that
// holds none.
fn parts(value: &NumericValue) -> Option<(i32, i32, i32, Vec<usize>)> {
    match value {
        NumericValue::Value(var) => Some((var.sign, var.weight, var.dscale, var.digits.clone())),
        _ => None,
    }
}

#[test]
fn numeric_value_outlives_the_source_string() {
    let value = {
        let source = String::from("1.2300");
        make_numeric_value(source.as_str())
    };
    assert_eq!(parts(&value), Some((1, 0, 4, vec![1, 2300])));
}

#[test]
fn editing_a_cloned_payload_preserves_the_original() {
    let original = make_numeric_value("1.2300");
    if let NumericValue::Value(mut payload) = original.clone() {
        payload.digits.push(5);
        assert_eq!(payload.digits, vec![1, 2300, 5]);
    } else {
        panic!("expected a numeric value");
    }
    assert_eq!(parts(&original), Some((1, 0, 4, vec![1, 2300])));
}
