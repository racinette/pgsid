extern crate check_spike;

use check_spike::{
    evaluate_check, int4_null, int4_unknown, make_int4_value, make_sql_error, make_text_value,
    text_null, text_unknown, CheckOutcome, Int4Value, TextValue,
};

#[test]
fn generated_check_distinguishes_null_unknown_and_errors() {
    let open = make_text_value("open");
    let cases = [
        (
            make_int4_value(-1),
            make_text_value("abc"),
            make_text_value("("),
            open.clone(),
            CheckOutcome::False,
        ),
        (
            make_int4_value(1),
            make_text_value("abc"),
            make_text_value("a"),
            open.clone(),
            CheckOutcome::True,
        ),
        (
            make_int4_value(1),
            make_text_value("abc"),
            make_text_value("z"),
            open.clone(),
            CheckOutcome::False,
        ),
        (
            make_int4_value(1),
            make_text_value("abc"),
            make_text_value("("),
            open.clone(),
            CheckOutcome::Error(make_sql_error(3452591)),
        ),
        (
            int4_unknown(),
            make_text_value("abc"),
            make_text_value("z"),
            open.clone(),
            CheckOutcome::False,
        ),
        (
            int4_unknown(),
            make_text_value("abc"),
            make_text_value("a"),
            open.clone(),
            CheckOutcome::Unknown,
        ),
        (
            int4_null(),
            make_text_value("abc"),
            make_text_value("a"),
            open.clone(),
            CheckOutcome::Null,
        ),
        (
            make_int4_value(1),
            text_unknown(),
            make_text_value("a"),
            open.clone(),
            CheckOutcome::Unknown,
        ),
        (
            make_int4_value(1),
            text_null(),
            make_text_value("a"),
            open.clone(),
            CheckOutcome::Null,
        ),
        (
            make_int4_value(1),
            make_text_value("abc"),
            text_unknown(),
            open.clone(),
            CheckOutcome::Unknown,
        ),
        (
            make_int4_value(1),
            make_text_value("abc"),
            make_text_value("a"),
            make_text_value("housed"),
            CheckOutcome::False,
        ),
        (
            make_int4_value(1),
            make_text_value("abc"),
            make_text_value("a"),
            make_text_value(""),
            CheckOutcome::True,
        ),
        (
            make_int4_value(1),
            make_text_value("abc"),
            make_text_value("a"),
            text_null(),
            CheckOutcome::Null,
        ),
        (
            make_int4_value(1),
            make_text_value("abc"),
            make_text_value("a"),
            text_unknown(),
            CheckOutcome::Unknown,
        ),
    ];
    for (amount, email, pattern, status, expected) in cases {
        assert!(evaluate_check(amount, email, pattern, status) == expected);
    }
    let owned = String::from("abc");
    assert!(
        evaluate_check(
            make_int4_value(1),
            make_text_value(&owned),
            make_text_value("a"),
            open.clone()
        ) == CheckOutcome::True
    );
    let error = make_sql_error(3452591);
    assert!(
        evaluate_check(
            Int4Value::Error(error.clone()),
            make_text_value("abc"),
            make_text_value("a"),
            open.clone()
        ) == CheckOutcome::Error(error.clone())
    );
    assert!(
        evaluate_check(
            make_int4_value(-1),
            TextValue::Error(error.clone()),
            make_text_value("a"),
            open.clone()
        ) == CheckOutcome::False
    );
    assert!(
        evaluate_check(
            make_int4_value(1),
            make_text_value("abc"),
            make_text_value("a"),
            TextValue::Error(error.clone())
        ) == CheckOutcome::Error(error.clone())
    );
    assert!(
        evaluate_check(
            make_int4_value(-1),
            make_text_value("abc"),
            make_text_value("("),
            TextValue::Error(error.clone())
        ) == CheckOutcome::False
    );
}
