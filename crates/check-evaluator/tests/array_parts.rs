use pgsid_check_evaluator::{
    array_dimensions_valid, array_nesting_refusal, array_parts_refusal, sql_error_message,
    ArrayDimension, BoolValue,
};

fn refused(dimensions: &[(i32, i32)], cells: i32) -> Option<(String, String)> {
    let dimensions = dimensions
        .iter()
        .map(|&(lower, length)| ArrayDimension { lower, length })
        .collect();
    text(array_parts_refusal(dimensions, cells))
}

fn text(value: BoolValue) -> Option<(String, String)> {
    let BoolValue::Error(error) = value else {
        return None;
    };
    let mut state = error.state;
    let mut code = [b'0'; 5];
    for place in code.iter_mut().rev() {
        *place = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"[(state % 36) as usize];
        state /= 36;
    }
    Some((
        String::from_utf8(code.to_vec()).unwrap(),
        sql_error_message(error).message,
    ))
}

#[test]
fn parts_are_refused_as_the_server_refuses_them() {
    let size = Some((
        "54000".into(),
        "array size exceeds the maximum allowed (134217727)".into(),
    ));
    let lower = |bound: i32| {
        Some((
            "54000".into(),
            format!("array lower bound is too large: {bound}"),
        ))
    };
    assert_eq!(refused(&[], 0), None);
    assert_eq!(refused(&[(0, 3)], 3), None);
    assert_eq!(refused(&[(1, 0)], 0), None);
    assert_eq!(refused(&[(2147483646, 1)], 1), None);
    assert_eq!(refused(&[(2147483647, 1)], 1), lower(2147483647));
    assert_eq!(refused(&[(2147483646, 2)], 2), lower(2147483646));
    assert_eq!(refused(&[(1, -1)], 0), size);
    assert_eq!(refused(&[(1, 134217728)], 0), size);
    // The size is refused before the bounds are.
    assert_eq!(refused(&[(2147483647, 65536), (1, 65536)], 0), size);
}

#[test]
fn a_count_no_server_meets_is_an_invalid_parameter() {
    let (code, message) = refused(&[(1, 2), (1, 2)], 3).unwrap();
    assert_eq!(code, "22023");
    assert_eq!(
        message,
        "the number of array elements is not the product of the lengths of its dimensions"
    );
}

#[test]
fn a_ragged_nesting_is_refused_as_array_expressions_are() {
    assert_eq!(text(array_nesting_refusal()).unwrap().0, "2202E");
}

#[test]
fn a_stored_array_may_end_at_the_last_subscript() {
    let one = |lower| vec![ArrayDimension { lower, length: 1 }];
    // The server takes no such array from a client, but array_prepend makes one.
    assert!(array_dimensions_valid(one(2147483647), 1));
    let two = vec![ArrayDimension {
        lower: 2147483647,
        length: 2,
    }];
    assert!(!array_dimensions_valid(two, 2));
}
