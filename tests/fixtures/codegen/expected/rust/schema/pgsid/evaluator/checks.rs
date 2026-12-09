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

/// A value the evaluator reads: omitted and NULL as given, a value through `read`.
pub fn read<T, V>(value: &super::super::CheckValue<T>, omitted: V, null: V, read: impl FnOnce(&T) -> V) -> V {
    match value {
        super::super::CheckValue::Omitted => omitted,
        super::super::CheckValue::Null => null,
        super::super::CheckValue::Value(value) => read(value),
    }
}

/// A part of a domain type that the domain's NOT NULL constraint or one of its CHECKs rejects, which
/// the server reports naming the domain the part is read as, qualified and quoted as its message
/// prints it, and the CHECK.
#[derive(Clone, Copy)]
pub enum Rejection {
    Null { domain: &'static str },
    Check { domain: &'static str, constraint: &'static str },
}

fn rejection_error(rejection: Rejection) -> super::super::SqlError {
    match rejection {
        Rejection::Null { domain } => super::super::SqlError::new(
            state_code(make_sql_error(NOT_NULL_VIOLATION)),
            format!("domain {domain} does not allow null values"),
        ),
        Rejection::Check { domain, constraint } => super::super::SqlError::new(
            state_code(make_sql_error(CHECK_VIOLATION)),
            format!("value for domain {domain} violates check constraint \"{constraint}\""),
        ),
    }
}

/// How a given value's reading fails every check that reads it, before any check runs: with the
/// error the server's input raises or a domain's rejection of one of its parts, undecided as only
/// the database decides it, or as the server encoding decides its text, or with a value the
/// evaluator does not read.
#[derive(Clone, Copy)]
pub enum Fault {
    Error(SqlError),
    Untranslatable(char),
    Rejected(Rejection),
    Database,
    Encoding,
    Unsupported,
}

/// How a check reads one input: by name, whether it was omitted, and how its reading fails the
/// check before the check runs, if it does.
pub struct Read {
    input: &'static str,
    omitted: bool,
    fault: Option<Fault>,
}

/// A given value's reading. An omitted value fails nothing before a check reaches it.
pub fn supplied<T>(value: &super::super::CheckValue<T>, input: &'static str, fault: Option<Fault>) -> Read {
    match value {
        super::super::CheckValue::Omitted => Read { input, omitted: true, fault: None },
        _ => Read { input, omitted: false, fault },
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

const UNSUPPORTED: &str = "An evaluated expression is not supported by the evaluator.";

const DATABASE: &str = "The check depends on the database or the session.";

/// A check's result before it is reported: decided, or undecided as only the database decides it,
/// with the declarable settings it waits on, or because the evaluator does not support what the
/// check reaches, each saying why.
pub enum Decision {
    True,
    False,
    Null,
    Error(SqlError),
    /// How a given value's reading fails every check that reads it, before any check runs.
    Reading(&'static str, Fault),
    /// A NOT NULL constraint's refusal of a NULL, with the server's message.
    NullRefused(&'static str),
    Database { waits: Vec<String>, reason: String },
    Unsupported(String),
}

// Why an evaluation the database decides is undecided, where the evaluation does not say: the
// inputs the check reads that were omitted, if any, else what its expression reaches that the
// database may decide.
fn database_reason(reads: &[Read], hint: &str) -> String {
    let mut omitted: Vec<&str> = Vec::new();
    for read in reads {
        if read.omitted && !omitted.contains(&read.input) {
            omitted.push(read.input);
        }
    }
    match omitted.len() {
        0 if hint.is_empty() => DATABASE.to_owned(),
        0 => hint.to_owned(),
        1 => format!("The check reads the omitted input {}.", omitted[0]),
        _ => format!("The check reads the omitted inputs {}.", omitted.join(", ")),
    }
}

fn outcome(value: CheckOutcome, reads: &[Read], hint: &str, reason: Option<String>, waits: Vec<String>) -> Decision {
    match value {
        CheckOutcome::True => Decision::True,
        CheckOutcome::False => Decision::False,
        CheckOutcome::Null => Decision::Null,
        CheckOutcome::Error(error) => Decision::Error(error),
        CheckOutcome::Unknown => Decision::Database { waits, reason: reason.unwrap_or_else(|| database_reason(reads, hint)) },
        CheckOutcome::Unimplemented => Decision::Unsupported(reason.unwrap_or_else(|| UNSUPPORTED.to_owned())),
    }
}

fn read_fault(reads: &[Read]) -> Option<Decision> {
    reads.iter().find_map(|read| read.fault.map(|fault| Decision::Reading(read.input, fault)))
}

// How a value's reading fails, as reported.
fn reading_result(input: &'static str, fault: Fault) -> Result<Option<bool>, super::super::CheckFailure> {
    Err(match fault {
        Fault::Error(error) => {
            super::super::CheckFailure::Sql(super::super::SqlError::new(state_code(error), read_message(error)))
        }
        Fault::Untranslatable(character) => {
            let mut bytes = [0u8; 4];
            let hex: String = character
                .encode_utf8(&mut bytes)
                .as_bytes()
                .iter()
                .map(|byte| format!("0x{byte:02x}"))
                .collect::<Vec<_>>()
                .join(" ");
            super::super::CheckFailure::Sql(super::super::SqlError::new(
                state_code(make_sql_error(UNTRANSLATABLE_CHARACTER)),
                format!(
                    "character with byte sequence {hex} in encoding \"UTF8\" has no equivalent in encoding \"LATIN1\""
                ),
            ))
        }
        Fault::Rejected(rejection) => super::super::CheckFailure::Sql(rejection_error(rejection)),
        Fault::Database => super::super::CheckFailure::Database {
            waits: Vec::new(),
            reason: format!("How the server reads the value given for {input} depends on the database or the session."),
        },
        Fault::Encoding => super::super::CheckFailure::Database {
            waits: vec!["sql.codegen.checks.serverEncoding".to_owned()],
            reason: format!(
                "How the server converts the text given for {input} depends on the server encoding, which is not declared UTF8."
            ),
        },
        Fault::Unsupported => super::super::CheckFailure::Unsupported {
            reason: format!("The evaluator does not read the value given for {input}."),
        },
    })
}

/// A check's result: the first input whose reading fails it, else its evaluation.
pub fn decide(reads: &[Read], hint: &str, evaluate: impl FnOnce() -> CheckOutcome) -> Decision {
    read_fault(reads).unwrap_or_else(|| outcome(evaluate(), reads, hint, None, Vec::new()))
}

/// A check's result named by the table or domain that owns it, before it is reported, or a NOT NULL
/// constraint's on the column it holds.
pub struct Decided {
    owner: &'static str,
    constraint: &'static str,
    decision: Decision,
    column: Option<&'static str>,
    planned: bool,
}

pub fn evaluation(owner: &'static str, constraint: &'static str, decision: Decision) -> Decided {
    Decided { owner, constraint, decision, column: None, planned: false }
}

/// A NOT NULL constraint's result for a column's value: NULL, which the server refuses with
/// `message`, or not. A value omitted is the database's, which `filled` says is never NULL; else
/// whether it is NULL is undecided here.
pub fn not_null<T>(
    owner: &'static str,
    constraint: &'static str,
    column: &'static str,
    message: &'static str,
    value: &super::super::CheckValue<T>,
    filled: bool,
) -> Decided {
    let decision = match value {
        super::super::CheckValue::Null => Decision::NullRefused(message),
        super::super::CheckValue::Omitted if !filled => Decision::Database {
            waits: Vec::new(),
            reason: format!("The value of {column} is left to the database, which may hold NULL."),
        },
        _ => Decision::True,
    };
    Decided { owner, constraint, decision, column: Some(column), planned: false }
}

// Whether a result is a value's reading, and one undecided here.
fn reading_of(decided: &Decided) -> Option<bool> {
    match decided.decision {
        Decision::Reading(_, Fault::Error(_) | Fault::Untranslatable(_) | Fault::Rejected(_)) => Some(false),
        Decision::Reading(..) => Some(true),
        _ => None,
    }
}

/// A domain's results in the order its input meets them: the first `planned` checks, which the
/// server plans first and may fail there, then the value's readings, those undecided here first,
/// as every check reads the same value; then the rest.
pub fn domain_order(planned: usize, decided: Vec<Decided>) -> Vec<Decided> {
    let mut planning = Vec::new();
    let mut undecided = Vec::new();
    let mut failed = Vec::new();
    let mut rest = Vec::new();
    for (index, item) in decided.into_iter().enumerate() {
        match reading_of(&item) {
            Some(true) => undecided.push(item),
            Some(false) => failed.push(item),
            None if item.planned || (planned != usize::MAX && index < planned) => planning.push(item),
            None => rest.push(item),
        }
    }
    planning.into_iter().chain(undecided).chain(failed).chain(rest).collect()
}

fn report(decided: Decided) -> super::super::CheckEvaluation {
    let mut read = None;
    let result = match decided.decision {
        Decision::True => Ok(Some(true)),
        Decision::False => Ok(Some(false)),
        Decision::Null => Ok(None),
        Decision::Error(error) => Err(super::super::CheckFailure::Sql(super::super::SqlError::new(
            state_code(error),
            sql_error_message(error).message.to_owned(),
        ))),
        Decision::Reading(input, fault) => {
            read = Some(input);
            reading_result(input, fault)
        }
        Decision::NullRefused(message) => Err(super::super::CheckFailure::Sql(super::super::SqlError::new(
            state_code(make_sql_error(NOT_NULL_VIOLATION)),
            message.to_owned(),
        ))),
        Decision::Database { waits, reason } => Err(super::super::CheckFailure::Database { waits, reason }),
        Decision::Unsupported(reason) => Err(super::super::CheckFailure::Unsupported { reason }),
    };
    super::super::CheckEvaluation { owner: decided.owner, constraint: decided.constraint, result, read, column: decided.column }
}

/// The checks' results as they are reported.
pub fn reported(decided: Vec<Decided>) -> Vec<super::super::CheckEvaluation> {
    decided.into_iter().map(report).collect()
}

/// The results of the checks alone, NOT NULL constraints' aside.
pub fn checks_alone(evaluations: Vec<super::super::CheckEvaluation>) -> Vec<super::super::CheckEvaluation> {
    evaluations.into_iter().filter(|evaluation| evaluation.column.is_none()).collect()
}

/// Where a row written through a partitioned table is checked: in the relation tuple routing
/// sends it to, by the checks of that relation, or in one left undecided here, naming none; or
/// rejected before any check with the server's message; or failed before any check by the error
/// computing the expression keys of the partitioned table `owner` raises.
pub enum Routed {
    Checks(Option<&'static str>, Vec<super::super::CheckEvaluation>),
    Rejected { owner: &'static str, message: &'static str },
    KeyFailed { owner: &'static str, error: super::super::SqlError },
}

// A row's results in the order the server meets them, each with the domain a value it checks is
// read as, and the relation the row's own are checked in; or the rejection of a row no partition
// takes. The server reads every value of a row before the row meets its relation's constraints, in
// the order of the columns given, a domain column's checked against its domain as it is read; so a
// result that is the reading of a value stands in that value's place, those undecided here first,
// as every check reads the same value. A row no partition takes, or whose partition key's
// computation fails, is rejected once its values are read.
type Met = (super::super::CheckEvaluation, Option<&'static str>);

fn row_met(
    columns: &[&'static str],
    domains: Vec<(&'static str, &'static str, Vec<super::super::CheckEvaluation>)>,
    row: Routed,
) -> Result<(Option<&'static str>, Vec<Met>), super::super::CheckError> {
    let (relation, own, rejected) = match row {
        Routed::Checks(relation, evaluations) => (relation, evaluations, None),
        Routed::Rejected { owner, message } => (None, Vec::new(), Some(super::super::CheckError::Partition { owner, message })),
        Routed::KeyFailed { owner, error } => (None, Vec::new(), Some(super::super::CheckError::PartitionKey { owner, error })),
    };
    let reading = |evaluation: &super::super::CheckEvaluation, column: &str, domain: bool| {
        evaluation.result.is_err() && evaluation.read.is_some_and(|read| domain || read == column)
    };
    let undecided = |evaluation: &super::super::CheckEvaluation| {
        !matches!(evaluation.result, Err(super::super::CheckFailure::Sql(_)))
    };
    let mut met: Vec<Met> = Vec::new();
    for column in columns {
        let stage = domains.iter().find(|(name, _, _)| name == column);
        let readings: Vec<Met> = stage
            .iter()
            .flat_map(|(_, domain, evaluations)| {
                evaluations.iter().filter(|item| reading(item, column, true)).map(|item| (item.clone(), Some(*domain)))
            })
            .chain(own.iter().filter(|item| reading(item, column, false)).map(|item| (item.clone(), None)))
            .collect();
        met.extend(readings.iter().filter(|(item, _)| undecided(item)).cloned());
        met.extend(readings.iter().filter(|(item, _)| !undecided(item)).cloned());
        if let Some((_, domain, evaluations)) = stage {
            met.extend(evaluations.iter().filter(|item| !reading(item, column, true)).map(|item| (item.clone(), Some(*domain))));
        }
    }
    if let Some(rejection) = rejected {
        return if met.iter().any(|(item, _)| !matches!(item.result, Ok(Some(true)) | Ok(None))) {
            Ok((relation, met))
        } else {
            Err(rejection)
        };
    }
    met.extend(
        own.into_iter()
            .filter(|item| !(item.result.is_err() && item.read.is_some_and(|read| columns.contains(&read))))
            .map(|item| (item, None)),
    );
    Ok((relation, met))
}

/// A row's results in the order the server meets them, none where no partition takes it.
pub fn row_evaluations(
    columns: &[&'static str],
    domains: Vec<(&'static str, &'static str, Vec<super::super::CheckEvaluation>)>,
    row: Routed,
) -> Vec<super::super::CheckEvaluation> {
    row_met(columns, domains, row).map(|(_, met)| met.into_iter().map(|(item, _)| item).collect()).unwrap_or_default()
}

/// The error the server would raise for a row: the first of its results that rejects it, in the
/// order the server meets them; none where one undecided here comes first.
pub fn validate_row(
    columns: &[&'static str],
    domains: Vec<(&'static str, &'static str, Vec<super::super::CheckEvaluation>)>,
    row: Routed,
) -> Result<(), super::super::CheckError> {
    let (relation, met) = row_met(columns, domains, row)?;
    for (evaluation, domain) in met {
        let super::super::CheckEvaluation { owner, constraint, result, column, .. } = evaluation;
        match result {
            Ok(Some(false)) => {
                return Err(match domain {
                    Some(domain) => super::super::CheckError::DomainViolation { domain, owner, constraint },
                    None => super::super::CheckError::Violation { relation, owner, constraint },
                })
            }
            Err(super::super::CheckFailure::Sql(error)) => {
                return Err(match column {
                    Some(column) => {
                        super::super::CheckError::NotNull { owner, column: domain.map_or(Some(column), |_| None), error }
                    }
                    None => super::super::CheckError::Evaluation { owner, constraint, error },
                })
            }
            Err(_) => return Ok(()),
            Ok(_) => {}
        }
    }
    Ok(())
}

const CHARACTER_NOT_IN_REPERTOIRE: u32 = 3452617;

const UNTRANSLATABLE_CHARACTER: u32 = 3484949;

/// The server's message for the error a given value's reading raises. Rust text is valid UTF-8, so
/// the one byte the server's validation of the text refuses is a NUL, which its message names.
fn read_message(error: SqlError) -> String {
    if error.state == CHARACTER_NOT_IN_REPERTOIRE {
        return "invalid byte sequence for encoding \"UTF8\": 0x00".to_owned();
    }
    sql_error_message(error).message.to_owned()
}

pub fn int8(value: &i64) -> Int8Value {
    make_int8_value(*value)
}

const NOT_NULL_VIOLATION: u32 = 3505682;

const CHECK_VIOLATION: u32 = 3505720;
