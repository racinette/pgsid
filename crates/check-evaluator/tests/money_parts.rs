use pgsid_check_evaluator::pg_catalog::*;
use pgsid_check_evaluator::{make_float8_value, Int4Value, Int8Value, MoneyValue};

fn made(digits: &str) -> Result<i64, String> {
    match money_from_digits(digits) {
        MoneyValue::Value(units) => Ok(units),
        MoneyValue::Error(error) => Err(error.message),
        _ => panic!("{digits} is undecided"),
    }
}

#[test]
fn a_count_is_an_amount_within_64_bits() {
    for units in [0, 1, -1, 123450, -123450, i64::MAX, i64::MIN] {
        assert_eq!(made(&units.to_string()), Ok(units));
    }
    for units in [
        "9223372036854775808",
        "-9223372036854775809",
        "92233720368547758070",
        "1000000000000000000000",
    ] {
        assert_eq!(made(units), Err("money out of range".to_owned()), "{units}");
    }
}

#[test]
fn arithmetic_past_the_range_names_money() {
    let most = MoneyValue::Value(i64::MAX);
    let refused =
        |value| matches!(value, MoneyValue::Error(error) if error.message == "money out of range");
    assert!(refused(sql__pg_catalog__cash_pl__foc4(
        most.clone(),
        MoneyValue::Value(1)
    )));
    assert!(refused(sql__pg_catalog__cash_mi__7yce(
        MoneyValue::Value(i64::MIN),
        MoneyValue::Value(1)
    )));
    assert!(refused(sql__pg_catalog__cash_mul_int4__pvtl(
        most.clone(),
        Int4Value::Value(2)
    )));
    assert!(refused(sql__pg_catalog__int8_mul_cash__bg8e(
        Int8Value::Value(3),
        most.clone()
    )));
    assert!(refused(sql__pg_catalog__cash_div_int8__sl5w(
        MoneyValue::Value(i64::MIN),
        Int8Value::Value(-1)
    )));
    assert!(refused(sql__pg_catalog__cash_mul_flt8__0u49(
        most,
        make_float8_value(2.0)
    )));
}
