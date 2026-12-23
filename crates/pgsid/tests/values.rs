use pgsid::evaluator::{checkruntime, pg_catalog};
use pgsid::{Numeric, Tsvector};

#[test]
fn numeric_computes_through_the_evaluator_crate() {
    let left = Numeric::parse("1.10").unwrap();
    let right = Numeric::parse("2.205").unwrap();
    assert_eq!(left.add(&right).unwrap().to_string(), "3.305");
    assert!(left < right);
    let error = left.div(&Numeric::from(0)).unwrap_err();
    assert_eq!(error.code(), "22012");
    assert_eq!(Numeric::parse("x").unwrap_err().code(), "22P02");
    assert!(Numeric::parse("NaN").unwrap().is_nan());
}

#[test]
fn the_evaluator_modules_are_the_evaluator_crates() {
    let sum = pg_catalog::sql__pg_catalog__numeric_add__o3d7(
        checkruntime::make_numeric_value("1"),
        checkruntime::make_numeric_value("2"),
    );
    let same = pgsid_check_evaluator::pg_catalog::sql__pg_catalog__numeric_add__o3d7(
        pgsid_check_evaluator::checkruntime::make_numeric_value("1"),
        pgsid_check_evaluator::checkruntime::make_numeric_value("2"),
    );
    match (sum, same) {
        (checkruntime::NumericValue::Value(sum), checkruntime::NumericValue::Value(same)) => {
            assert_eq!(checkruntime::numeric_text(&sum), "3");
            assert_eq!(checkruntime::numeric_text(&same), "3");
        }
        _ => panic!("numeric addition has no value"),
    }
}

#[test]
fn text_values_hold_their_text() {
    assert_eq!(Tsvector("'a':1".to_owned()).to_string(), "'a':1");
}
