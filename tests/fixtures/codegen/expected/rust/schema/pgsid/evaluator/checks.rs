use super::checkruntime::*;
use super::pg_catalog::*;
pub fn evaluate_check_public_domain_default_event_id_from_public_event_id_event_id_check_h7azw(input_value: Int8Value) -> CheckOutcome {
    let expression_validity_start_0 = make_bool_value(true);
    let mut expression_validity_1: CheckOutcome = check_from_bool(expression_validity_start_0);
    let array_value_nullness_2 = int8_is_null(input_value);
    let array_value_validity_3 = array_value_validity(array_value_nullness_2, true);
    expression_validity_1 = array_validity_finish(expression_validity_1, array_value_validity_3);
    let value_4 = make_int4_value(0);
    let strict_call_start_6 = make_bool_value(false);
    let mut strict_call_null_5: CheckOutcome = check_from_bool(strict_call_start_6);
    let strict_argument_null_7 = int8_is_null(input_value);
    let strict_argument_state_8 = check_from_bool(strict_argument_null_7);
    strict_call_null_5 = or_finish(strict_call_null_5, strict_argument_state_8);
    let strict_argument_null_9 = int4_is_null(value_4);
    let strict_argument_state_10 = check_from_bool(strict_argument_null_9);
    strict_call_null_5 = or_finish(strict_call_null_5, strict_argument_state_10);
    let mut strict_call_14: BoolValue = bool_null();
    if case_guard_takes(strict_call_null_5) == false {
        let value_11 = sql__pg_catalog__int84gt__p7f5(input_value, value_4);
        let array_value_nullness_12 = bool_is_null(value_11);
        let array_value_validity_13 = array_value_validity(array_value_nullness_12, true);
        expression_validity_1 = array_validity_finish(expression_validity_1, array_value_validity_13);
        strict_call_14 = value_11;
    };
    let array_value_nullness_15 = bool_is_null(strict_call_14);
    let array_value_validity_16 = array_value_validity(array_value_nullness_15, true);
    expression_validity_1 = array_validity_finish(expression_validity_1, array_value_validity_16);
    let scalar_result_17 = check_from_bool(strict_call_14);
    let mut validated_expression_18: CheckOutcome = scalar_result_17;
    if case_guard_stops(expression_validity_1) {
        validated_expression_18 = array_validity_result(expression_validity_1, validated_expression_18);
    };
    validated_expression_18
}

pub fn evaluate_check_public_domain_event_id_event_id_check_hcydw(input_value: Int8Value) -> CheckOutcome {
    let expression_validity_start_0 = make_bool_value(true);
    let mut expression_validity_1: CheckOutcome = check_from_bool(expression_validity_start_0);
    let array_value_nullness_2 = int8_is_null(input_value);
    let array_value_validity_3 = array_value_validity(array_value_nullness_2, true);
    expression_validity_1 = array_validity_finish(expression_validity_1, array_value_validity_3);
    let value_4 = make_int4_value(0);
    let strict_call_start_6 = make_bool_value(false);
    let mut strict_call_null_5: CheckOutcome = check_from_bool(strict_call_start_6);
    let strict_argument_null_7 = int8_is_null(input_value);
    let strict_argument_state_8 = check_from_bool(strict_argument_null_7);
    strict_call_null_5 = or_finish(strict_call_null_5, strict_argument_state_8);
    let strict_argument_null_9 = int4_is_null(value_4);
    let strict_argument_state_10 = check_from_bool(strict_argument_null_9);
    strict_call_null_5 = or_finish(strict_call_null_5, strict_argument_state_10);
    let mut strict_call_14: BoolValue = bool_null();
    if case_guard_takes(strict_call_null_5) == false {
        let value_11 = sql__pg_catalog__int84gt__p7f5(input_value, value_4);
        let array_value_nullness_12 = bool_is_null(value_11);
        let array_value_validity_13 = array_value_validity(array_value_nullness_12, true);
        expression_validity_1 = array_validity_finish(expression_validity_1, array_value_validity_13);
        strict_call_14 = value_11;
    };
    let array_value_nullness_15 = bool_is_null(strict_call_14);
    let array_value_validity_16 = array_value_validity(array_value_nullness_15, true);
    expression_validity_1 = array_validity_finish(expression_validity_1, array_value_validity_16);
    let scalar_result_17 = check_from_bool(strict_call_14);
    let mut validated_expression_18: CheckOutcome = scalar_result_17;
    if case_guard_stops(expression_validity_1) {
        validated_expression_18 = array_validity_result(expression_validity_1, validated_expression_18);
    };
    validated_expression_18
}

// How generated CHECK inputs reach the evaluator: each public value becomes the evaluator's value of
// its type as the server would read the parameter, and each result a public one. Pruned with the
// evaluator to what the generated code calls.

/// A value the evaluator reads: unknown and NULL as given, a value through `read`.
pub fn read<T, V>(value: &super::super::CheckValue<T>, unknown: V, null: V, read: impl FnOnce(&T) -> V) -> V {
    match value {
        super::super::CheckValue::Unknown => unknown,
        super::super::CheckValue::Null => null,
        super::super::CheckValue::Value(value) => read(value),
    }
}

/// How a given value's reading fails every check that reads it, before any check runs: with the
/// error the server's input raises, undecided as only the database decides it, or with a value the
/// evaluator does not read.
#[derive(Clone, Copy)]
pub enum Fault {
    Error(SqlError),
    Database,
    Unsupported,
}

/// A given value's fault. An unknown value fails nothing before a check reaches it.
pub fn supplied<T>(value: &super::super::CheckValue<T>, fault: Option<Fault>) -> Option<Fault> {
    match value {
        super::super::CheckValue::Unknown => None,
        _ => fault,
    }
}

fn state_code(error: SqlError) -> String {
    let mut code = String::new();
    let mut state = error.state;
    for _ in 0..5 {
        code.insert(0, std::char::from_digit(state % 36, 36).unwrap().to_ascii_uppercase());
        state /= 36;
    }
    code
}

const DATABASE: &str = "A required input is unavailable, or a value depends on the database or the session.";

const UNSUPPORTED: &str = "An input's value or an evaluated expression is not supported by the evaluator.";

/// A check's result before it is reported: decided, or undecided as only the database decides it,
/// with the declarable settings it waits on, or because the evaluator does not support what the
/// check reaches, each with its reason.
pub enum Decision {
    True,
    False,
    Null,
    Error(SqlError),
    Database { reason: String, waits: Vec<String> },
    Unsupported(String),
}

fn outcome(value: CheckOutcome, reason: Option<String>, waits: Vec<String>) -> Decision {
    match value {
        CheckOutcome::True => Decision::True,
        CheckOutcome::False => Decision::False,
        CheckOutcome::Null => Decision::Null,
        CheckOutcome::Error(error) => Decision::Error(error),
        CheckOutcome::Unknown => Decision::Database { reason: reason.unwrap_or_else(|| DATABASE.to_owned()), waits },
        CheckOutcome::Unimplemented => Decision::Unsupported(reason.unwrap_or_else(|| UNSUPPORTED.to_owned())),
    }
}

fn read_fault(faults: &[Option<Fault>]) -> Option<Decision> {
    faults.iter().flatten().next().map(|fault| match fault {
        Fault::Error(error) => Decision::Error(*error),
        Fault::Database => Decision::Database { reason: DATABASE.to_owned(), waits: Vec::new() },
        Fault::Unsupported => Decision::Unsupported(UNSUPPORTED.to_owned()),
    })
}

/// A check's result: the first input whose reading fails it, else its evaluation.
pub fn decide(faults: &[Option<Fault>], evaluate: impl FnOnce() -> CheckOutcome) -> Decision {
    read_fault(faults).unwrap_or_else(|| outcome(evaluate(), None, Vec::new()))
}

/// A check's result named by the table or domain that owns it, before it is reported.
pub struct Decided {
    owner: &'static str,
    constraint: &'static str,
    decision: Decision,
}

pub fn evaluation(owner: &'static str, constraint: &'static str, decision: Decision) -> Decided {
    Decided { owner, constraint, decision }
}

fn report(decided: Decided) -> super::super::CheckEvaluation {
    let result = match decided.decision {
        Decision::True => super::super::CheckResult::True,
        Decision::False => super::super::CheckResult::False,
        Decision::Null => super::super::CheckResult::Null,
        Decision::Error(error) => super::super::CheckResult::Error {
            state: state_code(error),
            message: sql_error_message(error).message.to_owned(),
        },
        Decision::Database { reason, .. } | Decision::Unsupported(reason) => super::super::CheckResult::Undecided { reason },
    };
    super::super::CheckEvaluation { owner: decided.owner, constraint: decided.constraint, result }
}

/// The checks' results as they are reported.
pub fn reported(decided: Vec<Decided>) -> Vec<super::super::CheckEvaluation> {
    decided.into_iter().map(report).collect()
}

pub fn int8(value: &i64) -> Int8Value {
    make_int8_value(*value)
}
