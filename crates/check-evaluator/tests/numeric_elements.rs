use pgsid_check_evaluator::{
    append_composite_type_field, append_composite_type_node, append_range_bound_profile,
    array_element_from_numeric, array_element_to_numeric, composite_from_coerced_plan,
    empty_composite_type_plan, empty_range_bound_context, make_coerced_range_value,
    make_numeric_value, numeric_var_valid, range_unknown_support, ArrayElement, CompositePayload,
    CompositeTypePlan, CompositeValue, NumericValue, NumericVar, RangePayload, RangeValue,
};

const NUMERIC: &str = "pg_catalog.\"numeric\"";

fn var(sign: i32, weight: i32, dscale: i32, digits: &[usize]) -> NumericVar {
    NumericVar {
        sign,
        weight,
        dscale,
        digits: digits.to_vec(),
    }
}

// Payloads PostgreSQL never stores, each a single departure from a stored one.
fn malformed() -> Vec<NumericVar> {
    vec![
        var(0, 0, 0, &[1]),
        var(1, 0, 0, &[10000]),
        var(1, 1, 0, &[0, 1]),
        var(1, 0, 4, &[1, 0]),
        var(1, 0, -1, &[1]),
        var(1, 0, 16384, &[1]),
        var(1, 32768, 0, &[1]),
        var(1, -32769, 0, &[1]),
        var(-1, 0, 0, &[]),
        var(1, 1, 0, &[]),
        var(3, 0, 0, &[1]),
        var(2, 0, 1, &[]),
    ]
}

// Stored payloads at the limits of the format, and the special values.
fn stored() -> Vec<NumericVar> {
    vec![
        var(1, 32767, 0, &[1]),
        var(-1, -32768, 16383, &[9999]),
        var(1, 0, 5, &[]),
        var(3, 0, 0, &[]),
        var(2, 0, 0, &[]),
        var(4, 0, 0, &[]),
    ]
}

fn parts(value: &NumericVar) -> (i32, i32, i32, Vec<usize>) {
    (value.sign, value.weight, value.dscale, value.digits.clone())
}

fn range(lower: NumericVar) -> RangeValue {
    make_coerced_range_value(RangePayload {
        type_name: "pg_catalog.numrange".to_owned(),
        element_type: NUMERIC.to_owned(),
        element_kind: 10,
        enum_labels: String::new(),
        enum_count: -1,
        bound_profile: empty_range_bound_context(),
        support: range_unknown_support(),
        empty: false,
        lower_inclusive: true,
        upper_inclusive: false,
        bounds: vec![ArrayElement::Numeric(lower), ArrayElement::Null],
    })
}

fn plan() -> CompositeTypePlan {
    let profile = append_range_bound_profile(
        empty_range_bound_context(),
        NUMERIC,
        10,
        0,
        false,
        "",
        0,
        "",
        -1,
    );
    let row = append_composite_type_node(
        empty_composite_type_plan(),
        "public.priced",
        44,
        "",
        0,
        empty_range_bound_context(),
    );
    append_composite_type_field(
        append_composite_type_node(row, NUMERIC, 10, "", 0, profile),
        0,
        1,
    )
}

fn composite(field: NumericVar) -> CompositeValue {
    composite_from_coerced_plan(
        CompositeValue::Value(CompositePayload {
            type_name: "public.priced".to_owned(),
            fields: vec![ArrayElement::Numeric(field)],
        }),
        plan(),
    )
}

#[test]
fn every_text_numeric_input_reads_is_a_stored_payload() {
    for text in [
        "0",
        "-0",
        "0.000",
        "1",
        "-1",
        "10000",
        "100000000",
        "0.0001",
        "0.00001",
        "1.2300",
        "12345678901234567890.0012300",
        "1e131071",
        "1e-16383",
        "NaN",
        "Infinity",
        "-Infinity",
    ] {
        match make_numeric_value(text) {
            NumericValue::Value(value) => assert!(numeric_var_valid(&value), "{text}"),
            _ => panic!("{text} was not read"),
        }
    }
}

#[test]
fn an_element_holds_the_payload_of_its_numeric_value() {
    for text in ["0.00", "-12345678901234567890.0012300", "NaN"] {
        let NumericValue::Value(original) = make_numeric_value(text) else {
            panic!("{text} was not read");
        };
        let element = array_element_from_numeric(NumericValue::Value(original.clone()));
        let ArrayElement::Numeric(held) = element.clone() else {
            panic!("{text} did not become a numeric element");
        };
        assert_eq!(parts(&held), parts(&original));
        let NumericValue::Value(restored) = array_element_to_numeric(element) else {
            panic!("{text} did not come back");
        };
        assert_eq!(parts(&restored), parts(&original));
    }
}

#[test]
fn only_stored_payloads_are_valid() {
    for value in malformed() {
        assert!(!numeric_var_valid(&value), "{:?}", parts(&value));
    }
    for value in stored() {
        assert!(numeric_var_valid(&value), "{:?}", parts(&value));
    }
}

#[test]
fn a_range_refuses_a_malformed_numeric_bound() {
    for value in malformed() {
        let shown = parts(&value);
        assert!(
            matches!(range(value), RangeValue::Unimplemented),
            "{shown:?}"
        );
    }
    for value in stored() {
        let shown = parts(&value);
        assert!(matches!(range(value), RangeValue::Value(_)), "{shown:?}");
    }
}

#[test]
fn a_composite_refuses_a_malformed_numeric_field() {
    for value in malformed() {
        let shown = parts(&value);
        assert!(
            matches!(composite(value), CompositeValue::Unimplemented),
            "{shown:?}"
        );
    }
    for value in stored() {
        let shown = parts(&value);
        let CompositeValue::Value(payload) = composite(value) else {
            panic!("{shown:?} was refused");
        };
        let ArrayElement::Numeric(field) = &payload.fields[0] else {
            panic!("{shown:?} did not stay numeric");
        };
        assert_eq!(parts(field), shown);
    }
}
