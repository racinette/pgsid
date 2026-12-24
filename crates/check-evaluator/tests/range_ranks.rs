use pgsid_check_evaluator::pg_catalog::{
    multirange_rank_members, multirange_ranks_order, RangeEnds, RangeEndsList, range_bound_flags, range_bounds_empty,
    range_empty_rank, range_lower_rank, range_next_bound, range_rank_order,
    range_unbounded_lower_rank, range_unbounded_upper_rank, range_upper_rank,
};
use pgsid_check_evaluator::{setting_range_comparison, ArrayElement, BoolValue, Int4Value};

// A range over small integers without a canonical function, whose bounds' values are their places.
fn ranks(text: &str) -> (i32, i32) {
    if text == "empty" {
        return (range_empty_rank(), range_empty_rank());
    }
    let (lower, upper) = text[1..text.len() - 1].split_once(',').unwrap();
    let lower = lower.parse().map_or(range_unbounded_lower_rank(), |place| {
        range_lower_rank(place, text.starts_with('['))
    });
    let upper = upper.parse().map_or(range_unbounded_upper_rank(), |place| {
        range_upper_rank(place, text.ends_with(']'))
    });
    (lower, upper)
}

fn ends(ranges: &[&str]) -> RangeEndsList {
    let ends = |text: &&str| {
        let (lower, upper) = ranks(text);
        RangeEnds { lower, upper }
    };
    RangeEndsList {
        ranges: ranges.iter().map(ends).collect(),
    }
}

fn members(ranges: &[&str]) -> Vec<(usize, usize)> {
    multirange_rank_members(&ends(ranges))
        .ranges
        .iter()
        .map(|member| (member.lower, member.upper))
        .collect()
}

#[test]
fn ranges_order_by_their_lower_and_then_their_upper_ends() {
    // In the server's order.
    let ordered = [
        "empty", "(,1)", "(,1]", "(,)", "[1,1]", "[1,2)", "[1,2]", "[1,)", "(1,2)", "(1,2]", "[2,3)",
    ];
    for (i, left) in ordered.iter().enumerate() {
        for (j, right) in ordered.iter().enumerate() {
            let ((a, b), (c, d)) = (ranks(left), ranks(right));
            assert_eq!(
                range_rank_order(a, b, c, d),
                i.cmp(&j) as i32,
                "{left} {right}"
            );
        }
    }
}

#[test]
fn a_multirange_joins_what_touches_and_drops_what_is_empty() {
    // Each expectation is the server's `nummultirange`, by which ranges its bounds are from.
    assert_eq!(members(&["[1,3)", "(3,5)"]), [(0, 0), (1, 1)]);
    assert_eq!(members(&["[1,3]", "(3,5)"]), [(0, 1)]);
    assert_eq!(members(&["[1,3)", "[3,5)"]), [(0, 1)]);
    assert_eq!(members(&["[5,7)", "[1,3)", "[2,4)"]), [(1, 2), (0, 0)]);
    assert_eq!(members(&["empty", "[1,2)"]), [(1, 1)]);
    assert_eq!(members(&["[1,)", "(,0)", "[4,5)"]), [(1, 1), (0, 0)]);
    assert_eq!(members(&["(,)", "[4,5)"]), [(0, 0)]);
    assert_eq!(members(&["empty"]), []);
    assert_eq!(members(&[]), []);
}

#[test]
fn of_equal_bounds_the_later_ranges_stands() {
    // `{[1.0,2.0],[1.00,2.00]}` is `{[1.00,2.00]}`, and `{[1.0,2.0),[2.00,3)}` is `{[1.0,3)}`.
    assert_eq!(members(&["[1,2]", "[1,2]"]), [(1, 1)]);
    assert_eq!(members(&["[1,2]", "[1,2)"]), [(0, 0)]);
    assert_eq!(members(&["[1,2]", "(1,2]"]), [(0, 1)]);
}

#[test]
fn many_ranges_are_sorted() {
    let texts: Vec<String> = (0..500)
        .map(|index| format!("[{},{})", index * 7919 % 500 * 2, index * 7919 % 500 * 2 + 1))
        .collect();
    let given: Vec<&str> = texts.iter().map(String::as_str).collect();
    let made = members(&given);
    assert_eq!(made.len(), 500);
    for (place, (lower, upper)) in made.iter().enumerate() {
        assert_eq!(lower, upper);
        assert_eq!(given[*lower], format!("[{},{})", place * 2, place * 2 + 1));
    }
}

#[test]
fn multiranges_order_range_by_range_and_then_by_their_number() {
    let order = |left: &[&str], right: &[&str]| multirange_ranks_order(&ends(left), &ends(right));
    assert_eq!(order(&[], &[]), 0);
    assert_eq!(order(&[], &["[1,2)"]), -1);
    assert_eq!(order(&["[1,2)", "[3,4)"], &["[1,2)"]), 1);
    assert_eq!(order(&["[1,2)", "[3,4)"], &["[1,3)"]), -1);
}

#[test]
fn a_bound_and_its_flags() {
    let error = |state: u32| u32::from_str_radix("22000", 36).unwrap() == state;
    assert!(matches!(range_bound_flags("[]"), Int4Value::Value(3)));
    assert!(matches!(range_bound_flags("(}"), Int4Value::Error(_)));
    assert!(matches!(range_bounds_empty(0, true, true), BoolValue::Value(false)));
    assert!(matches!(range_bounds_empty(0, true, false), BoolValue::Value(true)));
    assert!(matches!(range_bounds_empty(-1, false, false), BoolValue::Value(false)));
    assert!(matches!(range_bounds_empty(1, true, true), BoolValue::Error(e) if error(e.state)));
    let next = |bound| range_next_bound(bound);
    assert!(matches!(next(ArrayElement::Int4(5)), ArrayElement::Int4(6)));
    assert!(matches!(next(ArrayElement::Int4(i32::MAX)), ArrayElement::Error(_)));
    assert!(matches!(next(ArrayElement::Int8(i64::MAX)), ArrayElement::Error(_)));
    assert!(matches!(next(ArrayElement::Date(i32::MAX)), ArrayElement::Null));
    assert!(matches!(next(ArrayElement::Date(i32::MIN)), ArrayElement::Null));
    assert!(matches!(next(ArrayElement::Date(2145031948)), ArrayElement::Error(_)));
}

#[test]
fn text_under_c_orders_under_every_encoding() {
    for utf8 in [false, true] {
        assert_eq!(setting_range_comparison(1009, true, utf8), 8);
        assert_eq!(setting_range_comparison(1009, false, utf8), 0);
        assert_eq!(setting_range_comparison(1109, true, utf8), 108);
        assert_eq!(setting_range_comparison(1209, true, utf8), 208);
        assert_eq!(setting_range_comparison(1209, false, utf8), 200);
    }
    assert_eq!(setting_range_comparison(1012, true, false), 0);
}
