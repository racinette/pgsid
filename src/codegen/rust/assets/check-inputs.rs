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

/// Whether a value is NULL, unknown where the value is omitted.
pub fn nullness<T>(value: &super::super::CheckValue<T>) -> BoolValue {
    match value {
        super::super::CheckValue::Omitted => BoolValue::Unknown,
        super::super::CheckValue::Null => make_bool_value(true),
        super::super::CheckValue::Value(_) => make_bool_value(false),
    }
}

/// A part of a domain type that the domain's NOT NULL constraint or one of its CHECKs rejects, which
/// the server reports naming the domain the part is read as, qualified and quoted as its message
/// prints it, and the CHECK. `owner` is the domain the constraint is read for, qualified: the
/// part's own domain for NOT NULL, and the one declaring the CHECK.
#[derive(Clone, Copy)]
pub enum Rejection {
    Null { domain: &'static str, owner: &'static str },
    Check { domain: &'static str, owner: &'static str, constraint: &'static str },
}

fn rejection_error(rejection: Rejection) -> super::super::SqlError {
    match rejection {
        Rejection::Null { domain, .. } => super::super::SqlError::new(
            state_code(&make_sql_error(NOT_NULL_VIOLATION)),
            format!("domain {domain} does not allow null values"),
        ),
        Rejection::Check { domain, constraint, .. } => super::super::SqlError::new(
            state_code(&make_sql_error(CHECK_VIOLATION)),
            format!("value for domain {domain} violates check constraint \"{constraint}\""),
        ),
    }
}

/// How a given value's reading fails every check that reads it, before any check runs: with the
/// error the server's input raises or a domain's rejection of one of its parts, undecided as only
/// the database decides it, or as the server encoding decides its text, or with a value the
/// evaluator does not read.
#[derive(Clone)]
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

/// The failure of the domain constraint a fault is, as the server reports it, naming the domain;
/// none for another fault.
fn rejection_failure(fault: &Fault) -> Option<super::super::CheckError> {
    match *fault {
        Fault::Rejected(rejection @ Rejection::Null { owner, .. }) => {
            Some(super::super::CheckError::NotNull { owner, column: None, error: rejection_error(rejection) })
        }
        Fault::Rejected(Rejection::Check { domain, owner, constraint }) => {
            Some(super::super::CheckError::DomainViolation { domain, owner, constraint })
        }
        _ => None,
    }
}

fn state_code(error: &SqlError) -> String {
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
    reads.iter().find_map(|read| read.fault.clone().map(|fault| Decision::Reading(read.input, fault)))
}

// How a value's reading fails, as reported.
fn reading_result(input: &'static str, fault: Fault) -> Result<Option<bool>, super::super::CheckFailure> {
    Err(match fault {
        Fault::Error(error) => {
            super::super::CheckFailure::Sql(super::super::SqlError::new(state_code(&error), read_message(error)))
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
                state_code(&make_sql_error(UNTRANSLATABLE_CHARACTER)),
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

/// A check's result where its evaluation says why it is undecided and what it waits on.
pub fn decide_diagnosed(reads: &[Read], hint: &str, evaluate: impl FnOnce() -> CheckEvaluationResult) -> Decision {
    read_fault(reads).unwrap_or_else(|| {
        let result = evaluate();
        let reason = match check_requirement_message(result.reason) {
            TextValue::Value(reason) => Some(reason.trim_end().to_owned()),
            _ => None,
        };
        let waits = check_requirement_waits(result.reason)
            .into_iter()
            .filter_map(|wait| match wait {
                TextValue::Value(name) => Some(name),
                _ => None,
            })
            .collect();
        outcome(result.outcome, reads, hint, reason, waits)
    })
}

/// A check's planning-time result: the first input whose reading fails it (for a table check),
/// else its closed planning evaluation (omitted inputs are never blamed for planning unknowns).
pub fn decide_plan(reads: &[Read], hint: &str, evaluate: impl FnOnce() -> CheckOutcome) -> Decision {
    read_fault(reads).unwrap_or_else(|| outcome(evaluate(), &[], hint, None, Vec::new()))
}

/// A check's planning-time result where its evaluation says why it is undecided and what it waits on.
pub fn decide_plan_diagnosed(
    reads: &[Read],
    hint: &str,
    evaluate: impl FnOnce() -> CheckEvaluationResult,
) -> Decision {
    read_fault(reads).unwrap_or_else(|| {
        let result = evaluate();
        let reason = match check_requirement_message(result.reason) {
            TextValue::Value(reason) => Some(reason.trim_end().to_owned()),
            _ => None,
        };
        let waits = check_requirement_waits(result.reason)
            .into_iter()
            .filter_map(|wait| match wait {
                TextValue::Value(name) => Some(name),
                _ => None,
            })
            .collect();
        outcome(result.outcome, &[], hint, reason, waits)
    })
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

pub fn planned_evaluation(
    owner: &'static str,
    constraint: &'static str,
    decision: Decision,
) -> Decided {
    Decided { owner, constraint, decision, column: None, planned: true }
}

pub fn mark_planned(mut decided: Decided) -> Decided {
    decided.planned = true;
    decided
}

pub fn decided_passed(decided: &Decided) -> bool {
    matches!(decided.decision, Decision::True | Decision::Null)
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
    let (mut read, mut rejected) = (None, None);
    let result = match decided.decision {
        Decision::True => Ok(Some(true)),
        Decision::False => Ok(Some(false)),
        Decision::Null => Ok(None),
        Decision::Error(error) => Err(super::super::CheckFailure::Sql(super::super::SqlError::new(
            state_code(&error),
            sql_error_message(error).message,
        ))),
        Decision::Reading(input, fault) => {
            read = Some(input);
            rejected = rejection_failure(&fault);
            reading_result(input, fault)
        }
        Decision::NullRefused(message) => Err(super::super::CheckFailure::Sql(super::super::SqlError::new(
            state_code(&make_sql_error(NOT_NULL_VIOLATION)),
            message.to_owned(),
        ))),
        Decision::Database { waits, reason } => Err(super::super::CheckFailure::Database { waits, reason }),
        Decision::Unsupported(reason) => Err(super::super::CheckFailure::Unsupported { reason }),
    };
    super::super::CheckEvaluation {
        owner: decided.owner,
        constraint: decided.constraint,
        result,
        read,
        column: decided.column,
        rejected,
    }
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

/// How computing a level's expression keys fails the row, before any bound is compared: with the
/// error it raises. One whose computation is undecided here leaves undecided the tests of the
/// bounds, which compute the keys first.
pub fn key_failure(keys: Decided) -> Option<Routed> {
    let keys = report(keys);
    match keys.result {
        Err(super::super::CheckFailure::Sql(error)) if keys.read.is_none() => Some(Routed::KeyFailed { owner: keys.owner, error }),
        _ => None,
    }
}

/// A level of tuple routing whose tests leave the partition undecided: the first test undecided
/// here, the routes the row may land in by their place among the level's, its otherwise last, and
/// whether a test's evaluation fails, which leaves them not to be compared.
pub struct Undecided {
    test: super::super::CheckEvaluation,
    candidates: Vec<usize>,
    failed: bool,
}

/// The partition a level of tuple routing picks from its partitions' tests of their bounds: the
/// first whose test is true; none where every test is false or NULL, so the level's DEFAULT
/// partition, if any, takes the row; or, where a test is undecided here, every partition whose
/// test is not false up to the first that is true, or the otherwise where none is.
pub fn route_level(tests: Vec<super::super::CheckEvaluation>) -> Result<Option<usize>, Undecided> {
    let otherwise = tests.len();
    let mut undecided: Option<super::super::CheckEvaluation> = None;
    let mut candidates = Vec::new();
    let mut failed = false;
    for (index, test) in tests.into_iter().enumerate() {
        match &test.result {
            Ok(Some(true)) => {
                return match undecided {
                    None => Ok(Some(index)),
                    Some(first) => {
                        candidates.push(index);
                        Err(Undecided { test: first, candidates, failed })
                    }
                };
            }
            Ok(_) => {}
            Err(failure) => {
                failed |= matches!(failure, super::super::CheckFailure::Sql(_));
                candidates.push(index);
                if undecided.is_none() {
                    undecided = Some(test);
                }
            }
        }
    }
    match undecided {
        None => Ok(None),
        Some(test) => {
            candidates.push(otherwise);
            Err(Undecided { test, candidates, failed })
        }
    }
}

// What a partition gives a row, comparable with another's: the first check that rejects it, the
// owner aside for a check every partition shares; no partition taking it; the error computing a
// level's keys raises; or none.
#[derive(PartialEq)]
enum Outcome {
    Pass,
    Check(Option<&'static str>, &'static str, Result<Option<bool>, super::super::CheckFailure>),
    Partition(&'static str, &'static str),
    Key(&'static str, super::super::SqlError),
}

// None where a check undecided here comes first.
fn routed_outcome(routed: &Routed, shared: &[&'static str]) -> Option<Outcome> {
    let evaluations = match routed {
        Routed::Rejected { owner, message } => return Some(Outcome::Partition(*owner, *message)),
        Routed::KeyFailed { owner, error } => return Some(Outcome::Key(*owner, error.clone())),
        Routed::Checks(_, evaluations) => evaluations,
    };
    for evaluation in evaluations {
        match &evaluation.result {
            Ok(Some(false)) | Err(super::super::CheckFailure::Sql(_)) => {
                let owner = if shared.contains(&evaluation.constraint) { None } else { Some(evaluation.owner) };
                return Some(Outcome::Check(owner, evaluation.constraint, evaluation.result.clone()));
            }
            Err(_) => return None,
            Ok(_) => {}
        }
    }
    Some(Outcome::Pass)
}

/// Where a row whose partition `level` leaves undecided is checked: as every partition it may
/// land in, from `routes`, the level's in order with its otherwise last, checks it, where they
/// give the same, naming no relation, and naming `owner` for a check of `shared`, which every
/// partition below shares; else by the undecided test, which leaves the rest undecided. `shared`
/// is None where the outcomes may not be compared.
pub fn routed_undecided(
    level: Undecided,
    owner: &'static str,
    shared: Option<Vec<&'static str>>,
    routes: Vec<Routed>,
) -> Routed {
    let Undecided { mut test, candidates, failed } = level;
    if let (Err(super::super::CheckFailure::Sql(_)), None) = (&test.result, test.read) {
        test.result = Err(super::super::CheckFailure::Database {
            waits: Vec::new(),
            reason: "Which partition takes the row is undecided here.".to_owned(),
        });
    }
    let mut reached: Vec<Routed> =
        routes.into_iter().enumerate().filter(|(index, _)| candidates.contains(index)).map(|(_, routed)| routed).collect();
    // The readings of the values come before the routing, so a reading that fails or is undecided in
    // any partition the row may land in decides the row wherever it lands.
    let mut reads: Vec<super::super::CheckEvaluation> = reached
        .iter()
        .flat_map(|routed| match routed {
            Routed::Checks(_, evaluations) => {
                evaluations.iter().filter(|evaluation| evaluation.read.is_some() && evaluation.result.is_err()).cloned().collect()
            }
            Routed::Rejected { .. } | Routed::KeyFailed { .. } => Vec::new(),
        })
        .collect();
    let shared = match shared {
        Some(shared) if !failed && reads.is_empty() => shared,
        _ => {
            reads.push(test);
            return Routed::Checks(None, reads);
        }
    };
    let outcomes: Vec<Option<Outcome>> = reached.iter().map(|routed| routed_outcome(routed, &shared)).collect();
    if reached.is_empty() || outcomes.iter().any(|outcome| outcome.is_none() || *outcome != outcomes[0]) {
        return Routed::Checks(None, vec![test]);
    }
    match reached.remove(0) {
        Routed::Checks(_, evaluations) => Routed::Checks(
            None,
            evaluations
                .into_iter()
                .map(|mut evaluation| {
                    if shared.contains(&evaluation.constraint) {
                        evaluation.owner = owner;
                    }
                    evaluation
                })
                .collect(),
        ),
        rejected => rejected,
    }
}

/// Where a row written through a partitioned table is checked, its values read first: wherever it
/// lands, the server has read every value before it routes the row, so a value whose reading fails
/// or is undecided in any check or test of the tree, `reads`, where the row's own results do not
/// read it so, is met with them, and a row no partition takes, or whose key fails to compute, meets
/// those readings instead.
pub fn routed_read(routed: Routed, reads: Vec<super::super::CheckEvaluation>) -> Routed {
    let failing = |evaluation: &super::super::CheckEvaluation| evaluation.read.is_some() && evaluation.result.is_err();
    let seen: Vec<&'static str> = match &routed {
        Routed::Checks(_, evaluations) => evaluations.iter().filter(|item| failing(item)).filter_map(|item| item.read).collect(),
        Routed::Rejected { .. } | Routed::KeyFailed { .. } => Vec::new(),
    };
    let unread: Vec<super::super::CheckEvaluation> =
        reads.into_iter().filter(|item| failing(item) && !item.read.is_some_and(|read| seen.contains(&read))).collect();
    match routed {
        Routed::Checks(relation, evaluations) => Routed::Checks(relation, unread.into_iter().chain(evaluations).collect()),
        rejected if unread.is_empty() => rejected,
        Routed::Rejected { .. } | Routed::KeyFailed { .. } => Routed::Checks(None, unread),
    }
}

/// A query's parameter read by its type's input, as the server reads every parameter before it runs
/// the statement, `fault` telling how reading a given value fails: a domain constraint a part of it
/// is read under refuses it, which is that constraint's failure; the input raises another error,
/// which is the parameter's; or the reading is undecided here, `false`. A NULL is read.
pub fn parameter_reading<T>(
    parameter: &'static str,
    value: &super::super::CheckValue<T>,
    fault: impl FnOnce() -> Option<Fault>,
) -> Result<bool, super::super::QueryError> {
    let fault = match value {
        super::super::CheckValue::Value(_) => fault(),
        _ => None,
    };
    match fault {
        None => Ok(true),
        Some(fault) => match rejection_failure(&fault) {
            Some(rejected) => Err(super::super::QueryError::Check(rejected)),
            None => match reading_result(parameter, fault) {
                Err(super::super::CheckFailure::Sql(error)) => Err(super::super::QueryError::Parameter { parameter, error }),
                _ => Ok(false),
            },
        },
    }
}

/// Reads an unread column's supplied non-null value: returns a CheckEvaluation carrying any
/// reading fault at the column's position, or None when omitted, NULL, or valid.
pub fn unread_read<T>(
    value: &super::super::CheckValue<T>,
    owner: &'static str,
    input: &'static str,
    fault: impl FnOnce() -> Option<Fault>,
) -> Option<super::super::CheckEvaluation> {
    match value {
        super::super::CheckValue::Value(_) => fault().map(|fault| super::super::CheckEvaluation {
            owner,
            constraint: "",
            rejected: rejection_failure(&fault),
            result: reading_result(input, fault),
            read: Some(input),
            column: None,
        }),
        _ => None,
    }
}

/// Prepends unread column reading faults ahead of a row's own checks or partition rejection.
pub fn unread_merge(unread: Vec<super::super::CheckEvaluation>, routed: Routed) -> Routed {
    if unread.is_empty() {
        return routed;
    }
    match routed {
        Routed::Checks(relation, evaluations) => {
            Routed::Checks(relation, unread.into_iter().chain(evaluations).collect())
        }
        Routed::Rejected { .. } | Routed::KeyFailed { .. } => Routed::Checks(None, unread),
    }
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
    row_failure(columns, domains, row).map(|_| ())
}

/// As `validate_row` for a row a statement writes, and whether the row is decided: not where a
/// result undecided here comes before any that rejects it, nor where a check is false in a relation
/// tuple routing leaves undecided here, which the server's message names. The checks of a domain
/// column an UPDATE keeps are left out, as the server does not read its value again.
pub fn validate_written(
    columns: &[&'static str],
    domains: Vec<(&'static str, &'static str, Vec<super::super::CheckEvaluation>)>,
    kept: &[&str],
    row: Routed,
) -> Result<bool, super::super::CheckError> {
    let domains = domains.into_iter().filter(|(column, _, _)| !kept.contains(column)).collect();
    match row_failure(columns, domains, row) {
        Err(super::super::CheckError::Violation { relation: None, .. }) => Ok(false),
        other => other,
    }
}

/// Whether a NOT NULL constraint finds a value the row leaves to the database filled: where the
/// statement writing it says so, or else where the database always fills it.
pub fn filled(stated: Option<&[&str]>, column: &str, always: bool) -> bool {
    stated.map_or(always, |stated| stated.contains(&column))
}

/// A table check's result where an UPDATE keeps every column it reads, `inputs`: the stored row
/// satisfies the validated check, which reads nothing else.
pub fn kept_evaluation(
    kept: &[&str],
    inputs: &[&str],
    owner: &'static str,
    constraint: &'static str,
    evaluate: impl FnOnce() -> Decided,
) -> Decided {
    if !inputs.is_empty() && inputs.iter().all(|input| kept.contains(input)) {
        evaluation(owner, constraint, Decision::True)
    } else {
        evaluate()
    }
}

// The first of a row's results that rejects it, in the order the server meets them; `false` where
// one undecided here comes first, and `true` where every result passes.
fn row_failure(
    columns: &[&'static str],
    domains: Vec<(&'static str, &'static str, Vec<super::super::CheckEvaluation>)>,
    row: Routed,
) -> Result<bool, super::super::CheckError> {
    let (relation, met) = row_met(columns, domains, row)?;
    for (evaluation, domain) in met {
        let super::super::CheckEvaluation { owner, constraint, result, column, rejected, .. } = evaluation;
        if let (Err(super::super::CheckFailure::Sql(_)), Some(rejected)) = (&result, rejected) {
            return Err(rejected);
        }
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
            Err(_) => return Ok(false),
            Ok(_) => {}
        }
    }
    Ok(true)
}

/// The checks a routed row meets, none where it is rejected first.
pub fn routed_evaluations(routed: Routed) -> Vec<super::super::CheckEvaluation> {
    match routed {
        Routed::Checks(_, evaluations) => evaluations,
        Routed::Rejected { .. } | Routed::KeyFailed { .. } => Vec::new(),
    }
}

/// The error the server would raise for a routed row.
pub fn validate_routed(routed: Routed) -> Result<(), super::super::CheckError> {
    match routed {
        Routed::Checks(relation, evaluations) => super::super::validate_routed_checks(relation, evaluations),
        Routed::Rejected { owner, message } => Err(super::super::CheckError::Partition { owner, message }),
        Routed::KeyFailed { owner, error } => Err(super::super::CheckError::PartitionKey { owner, error }),
    }
}

const CHARACTER_NOT_IN_REPERTOIRE: u32 = 3452617;
const UNTRANSLATABLE_CHARACTER: u32 = 3484949;

/// The server's message for the error a given value's reading raises. Rust text is valid UTF-8, so
/// the one byte the server's validation of the text refuses is a NUL, which its message names.
fn read_message(error: SqlError) -> String {
    if error.state == CHARACTER_NOT_IN_REPERTOIRE && error.message.is_empty() {
        return "invalid byte sequence for encoding \"UTF8\": 0x00".to_owned();
    }
    sql_error_message(error).message
}

/// The server converts text from the session's UTF8 client encoding before any input function
/// reads it, and refuses a NUL byte there. Characters beyond ASCII ahead of it convert to the server
/// encoding, which may refuse one it lacks unless it is UTF8 too: the text is then undecided.
fn nul_refusal(value: &str, server_utf8: bool) -> Option<TextValue> {
    let converted = match value.find('\0') {
        Some(nul) => &value[..nul],
        None => value,
    };
    if !server_utf8 && !converted.is_ascii() {
        return Some(TextValue::Unknown);
    }
    value.find('\0').map(|_| TextValue::Error(make_sql_error(CHARACTER_NOT_IN_REPERTOIRE)))
}

/// A given text's reading: undecided only where the server encoding decides its conversion.
pub fn text_fault(value: &TextValue) -> Option<Fault> {
    match value {
        TextValue::Error(error) => Some(Fault::Error(error.clone())),
        TextValue::Unknown => Some(Fault::Encoding),
        TextValue::Unimplemented => Some(Fault::Unsupported),
        _ => None,
    }
}
pub fn text(value: &str, server_utf8: bool) -> TextValue {
    nul_refusal(value, server_utf8).unwrap_or_else(|| make_text_value(value))
}
pub fn text_value(value: &str, server_utf8: bool) -> TextValue {
    nul_refusal(value, server_utf8).unwrap_or_else(|| make_text_value(value))
}
pub fn name_text(value: &str, server_utf8: bool) -> TextValue {
    nul_refusal(value, server_utf8).unwrap_or_else(|| make_name_text_value(value))
}
pub fn refcursor_text(value: &str, server_utf8: bool) -> TextValue {
    nul_refusal(value, server_utf8).unwrap_or_else(|| make_refcursor_text_value(value))
}

/// Text conversion under a declared non-UTF8 server encoding: mode 2 is SQL_ASCII, mode 3 is
/// LATIN1. NUL bytes fail with 22021; under LATIN1 characters past U+00FF fail with 22P05; valid
/// non-ASCII text is accepted by conversion and left unsupported by the evaluator.
fn encoded_refusal(value: &str, mode: u8) -> Option<TextValue> {
    if mode == 2 {
        if value.contains('\0') {
            return Some(TextValue::Error(make_sql_error(CHARACTER_NOT_IN_REPERTOIRE)));
        }
        return (!value.is_ascii()).then_some(TextValue::Unimplemented);
    }
    let mut non_ascii = false;
    for character in value.chars() {
        if character == '\0' {
            return Some(TextValue::Error(make_sql_error(CHARACTER_NOT_IN_REPERTOIRE)));
        }
        if (character as u32) > 0xff {
            return Some(TextValue::Error(make_sql_error(UNTRANSLATABLE_CHARACTER)));
        }
        if (character as u32) >= 0x80 {
            non_ascii = true;
        }
    }
    non_ascii.then_some(TextValue::Unimplemented)
}

pub fn text_encoded(value: &str, mode: u8) -> TextValue {
    encoded_refusal(value, mode).unwrap_or_else(|| make_text_value(value))
}
pub fn text_value_encoded(value: &str, mode: u8) -> TextValue {
    encoded_refusal(value, mode).unwrap_or_else(|| make_text_value(value))
}
pub fn name_text_encoded(value: &str, mode: u8) -> TextValue {
    encoded_refusal(value, mode).unwrap_or_else(|| make_name_text_value(value))
}
pub fn refcursor_text_encoded(value: &str, mode: u8) -> TextValue {
    encoded_refusal(value, mode).unwrap_or_else(|| make_refcursor_text_value(value))
}

/// Under LATIN1, the first untranslatable character (> U+00FF) ahead of any NUL byte, carrying the
/// character so reading_result formats the exact UTF-8 hex byte sequence.
pub fn latin1_fault(value: &str) -> Option<Fault> {
    for character in value.chars() {
        if character == '\0' {
            return None;
        }
        if (character as u32) > 0xff {
            return Some(Fault::Untranslatable(character));
        }
    }
    None
}
pub fn latin1_text_fault<T>(
    value: &super::super::CheckValue<T>,
    check: impl FnOnce(&T) -> Option<Fault>,
    fallback: Option<Fault>,
) -> Option<Fault> {
    match value {
        super::super::CheckValue::Value(v) => check(v).or(fallback),
        _ => fallback,
    }
}
pub fn latin1_part<T>(text: &str, part: Result<T, Fault>) -> Result<T, Fault> {
    match latin1_fault(text) {
        Some(fault) => Err(fault),
        None => part,
    }
}

pub fn int2(value: &i16) -> Int2Value {
    make_int2_value(i32::from(*value))
}
pub fn int4(value: &i32) -> Int4Value {
    make_int4_value(*value)
}
pub fn int8(value: &i64) -> Int8Value {
    make_int8_value(*value)
}
pub fn boolean(value: &bool) -> BoolValue {
    make_bool_value(*value)
}
/// Floats keep their exact bits.
pub fn float4(value: &f32) -> Float4Value {
    make_float4_bits(value.to_bits() as i32)
}
pub fn float8(value: &f64) -> Float8Value {
    make_float8_bits(value.to_bits() as i64)
}

/// A numeric holds numeric output, which numeric input reads back unchanged.
pub fn numeric(value: &super::super::Numeric) -> NumericValue {
    make_numeric_value(&value.to_string())
}

/// Bytes as the hexadecimal digits the evaluator reads.
pub fn bytea(value: &[u8]) -> ByteaValue {
    make_bytea_value(&value.iter().map(|byte| format!("{byte:02x}")).collect::<String>())
}

pub fn uuid(value: &super::super::Uuid) -> UuidValue {
    make_uuid_value(&value.to_string())
}

// Days from 2000-01-01, which the server counts dates from, and the range it accepts.
const DATE_OUT_OF_RANGE: u32 = 3452552;

pub fn date(value: &super::super::Date) -> DateValue {
    match value {
        super::super::Date::Infinity => make_stored_date_value(i32::MAX),
        super::super::Date::NegInfinity => make_stored_date_value(i32::MIN),
        super::super::Date::Finite(day) => {
            let days = (*day - chrono::NaiveDate::from_ymd_opt(2000, 1, 1).unwrap()).num_days();
            if days < -2451545 || days > 2145031948 {
                DateValue::Error(make_sql_error(DATE_OUT_OF_RANGE))
            } else {
                make_stored_date_value(days as i32)
            }
        }
    }
}

// Microseconds from 2000-01-01 00:00, or none where the server's input refuses the instant: from
// 4714-11-24 00:00 BC up to, not including, 294277-01-01.
fn instant(value: chrono::NaiveDateTime) -> Option<i64> {
    let epoch = chrono::NaiveDate::from_ymd_opt(2000, 1, 1).unwrap().and_hms_opt(0, 0, 0).unwrap();
    let micros = (value - epoch).num_microseconds()?;
    (micros >= -211813488000000000 && micros < 9223371331200000000).then_some(micros)
}

pub fn timestamp(value: &super::super::Timestamp) -> TimestampValue {
    match value {
        super::super::Timestamp::Infinity => make_stored_timestamp_value(i64::MAX),
        super::super::Timestamp::NegInfinity => make_stored_timestamp_value(i64::MIN),
        super::super::Timestamp::Finite(time) => instant(*time)
            .map_or(TimestampValue::Error(make_sql_error(DATE_OUT_OF_RANGE)), make_stored_timestamp_value),
    }
}

pub fn timestamptz(value: &super::super::Timestamptz) -> TimestamptzValue {
    match value {
        super::super::Timestamptz::Infinity => make_stored_timestamptz_value(i64::MAX),
        super::super::Timestamptz::NegInfinity => make_stored_timestamptz_value(i64::MIN),
        super::super::Timestamptz::Finite(time) => instant(time.naive_utc())
            .map_or(TimestamptzValue::Error(make_sql_error(DATE_OUT_OF_RANGE)), make_stored_timestamptz_value),
    }
}

/// The server keeps an infinite interval as every field at its extreme.
pub fn interval(value: &super::super::Interval) -> IntervalValue {
    match value {
        super::super::Interval::Infinity => make_interval_value(i32::MAX, i32::MAX, i64::MAX),
        super::super::Interval::NegInfinity => make_interval_value(i32::MIN, i32::MIN, i64::MIN),
        super::super::Interval::Finite { months, days, microseconds } => make_interval_value(*months, *days, *microseconds),
    }
}

pub fn time(value: &super::super::Time) -> TimeValue {
    make_time_value(value.microseconds())
}

/// The server keeps a time zone as seconds west of UTC, the negated offset.
pub fn timetz(value: &super::super::Timetz) -> TimetzValue {
    make_timetz_value(value.time().microseconds(), -value.offset_seconds())
}

fn bits(value: f64) -> i64 {
    value.to_bits() as i64
}
// float8_lt: NaN sorts above every number and equals itself.
fn float8_lt(left: f64, right: f64) -> bool {
    !left.is_nan() && (right.is_nan() || left < right)
}

pub fn point(value: &super::super::Point) -> PointValue {
    make_point_bits(bits(value.x), bits(value.y))
}

const INVALID_TEXT_REPRESENTATION: u32 = 3484946;

/// line_in refuses coefficients A and B both within 1e-6 of zero.
pub fn line(value: &super::super::Line) -> LineValue {
    if value.a.abs() <= 1e-6 && value.b.abs() <= 1e-6 {
        return LineValue::Error(make_sql_error(INVALID_TEXT_REPRESENTATION));
    }
    make_line_bits(bits(value.a), bits(value.b), bits(value.c))
}

pub fn lseg(value: &super::super::Lseg) -> LsegValue {
    make_lseg_bits(bits(value.start.x), bits(value.start.y), bits(value.end.x), bits(value.end.y))
}

/// box_in orders the corners, so either order is the same box.
pub fn pg_box(value: &super::super::PgBox) -> BoxValue {
    let (mut high, mut low) = (value.high, value.low);
    if float8_lt(high.x, low.x) {
        std::mem::swap(&mut high.x, &mut low.x);
    }
    if float8_lt(high.y, low.y) {
        std::mem::swap(&mut high.y, &mut low.y);
    }
    make_box_bits(bits(high.x), bits(high.y), bits(low.x), bits(low.y))
}

fn points(points: &[super::super::Point]) -> Vec<PointPayload> {
    points.iter().map(|point| PointPayload { x: bits(point.x), y: bits(point.y), wire_known: true }).collect()
}

/// path_in and poly_in refuse a shape without points.
pub fn path(value: &super::super::Path) -> PathValue {
    if value.points.is_empty() {
        return PathValue::Error(make_sql_error(INVALID_TEXT_REPRESENTATION));
    }
    make_path_value(PathPayload { closed: value.closed, points: points(&value.points) })
}

/// poly_in keeps the bounding box of the points in order.
pub fn polygon(value: &super::super::Polygon) -> PolygonValue {
    let Some(first) = value.points.first() else {
        return PolygonValue::Error(make_sql_error(INVALID_TEXT_REPRESENTATION));
    };
    let (mut low, mut high) = (*first, *first);
    for point in &value.points[1..] {
        if float8_lt(point.x, low.x) {
            low.x = point.x;
        }
        if float8_lt(high.x, point.x) {
            high.x = point.x;
        }
        if float8_lt(point.y, low.y) {
            low.y = point.y;
        }
        if float8_lt(high.y, point.y) {
            high.y = point.y;
        }
    }
    let bounds = make_box_bits(bits(high.x), bits(high.y), bits(low.x), bits(low.y));
    make_polygon_value(PolygonPayload { points: points(&value.points), bounds })
}

/// circle_in refuses a negative radius.
pub fn circle(value: &super::super::Circle) -> CircleValue {
    if value.radius < 0.0 {
        return CircleValue::Error(make_sql_error(INVALID_TEXT_REPRESENTATION));
    }
    make_circle_bits(bits(value.center.x), bits(value.center.y), bits(value.radius))
}

pub fn xid(value: &super::super::Xid) -> XidValue {
    make_xid_value(i64::from(value.0))
}
pub fn cid(value: &super::super::Cid) -> CidValue {
    make_cid_value(i64::from(value.0))
}
/// The evaluator keeps the unsigned identifier's bits as a signed integer.
pub fn xid8(value: &super::super::Xid8) -> Xid8Value {
    make_xid8_bits(value.0 as i64)
}
pub fn pg_lsn(value: &super::super::PgLsn) -> PgLsnValue {
    make_pg_lsn_bits(value.0 as i64)
}
pub fn tid(value: &super::super::Tid) -> TidValue {
    make_tid_parts(i64::from(value.block), i32::from(value.offset))
}
pub fn oid(value: &u32) -> OidValue {
    make_oid_value(i64::from(*value))
}
pub fn oid_alias(value: &super::super::OidAlias) -> OidValue {
    make_oid_value(i64::from(value.0))
}
/// A money amount is the count of the currency's smallest unit the server stores.
pub fn money(value: &super::super::Money) -> MoneyValue {
    make_money_value(value.0)
}
pub fn internal_char(value: &super::super::Char) -> InternalCharValue {
    make_internal_char_value(i32::from(value.0))
}
pub fn enumeration(ordinal: i32) -> EnumValue {
    make_enum_value(ordinal)
}

/// The server reads a container's parts in order: the first part its input refuses fails the whole
/// value, and an undecided part leaves it undecided as that part is, since that part may be the one
/// refused. A converter gives a part's value, or how reading the part fails the value it is in.
pub struct Parts {
    fault: Option<Fault>,
}
pub fn parts() -> Parts {
    Parts { fault: None }
}
fn fail(parts: &mut Parts, fault: Fault) {
    if parts.fault.is_none() {
        parts.fault = Some(fault);
    }
}
pub fn part(parts: &mut Parts, element: Result<ArrayElement, Fault>) -> ArrayElement {
    let fault = match &element {
        Ok(ArrayElement::Error(error)) => Some(Fault::Error(error.clone())),
        Ok(ArrayElement::Unknown) => Some(Fault::Database),
        Ok(ArrayElement::Unimplemented) => Some(Fault::Unsupported),
        Ok(_) => None,
        Err(fault) => Some(fault.clone()),
    };
    if let Some(fault) = fault {
        fail(parts, fault);
    }
    element.unwrap_or(ArrayElement::Unknown)
}
/// A container's value, or how a part failed it.
pub fn parts_read<V>(parts: &Parts, value: impl FnOnce() -> V) -> Result<V, Fault> {
    parts.fault.clone().map_or_else(|| Ok(value()), Err)
}

/// A part that may be NULL, through its converter where it is not.
pub fn cell<T>(value: Option<&T>, convert: impl FnOnce(&T) -> Result<ArrayElement, Fault>) -> Result<ArrayElement, Fault> {
    value.map_or(Ok(ArrayElement::Null), convert)
}

/// How reading a given value fails each check that reads it: the fault its converter gives, else
/// the error, unknown or unsupported value the evaluator's own constructors give.
pub fn container_fault<V>(read: &Result<V, Fault>, value: impl FnOnce(&V) -> Option<Fault>) -> Option<Fault> {
    match read {
        Ok(read) => value(read),
        Err(fault) => Some(fault.clone()),
    }
}

/// An array of nested vectors, read as array input reads it: sub-arrays must match, and an array
/// without elements has no dimensions.
pub fn array<T, N: super::super::dims::Nested<Option<T>>>(
    value: &N,
    element_type: &str,
    kind: i32,
    convert: impl Fn(Option<&T>) -> Result<ArrayElement, Fault>,
) -> Result<ArrayValue, Fault> {
    let mut parts = parts();
    let mut lengths = Vec::new();
    if value.lengths(&mut lengths, 0).is_err() {
        fail(&mut parts, Fault::Error(make_sql_error(INVALID_TEXT_REPRESENTATION)));
    }
    let mut cells = Vec::new();
    value.values(&mut cells);
    let mut arguments = make_array_arguments(element_type, kind);
    if !cells.is_empty() {
        for length in &lengths {
            arguments = append_array_dimension(arguments, 1, *length as i32);
        }
    }
    for item in cells {
        arguments = append_array_argument(arguments, part(&mut parts, convert(item.as_ref())));
    }
    parts_read(&parts, || finish_array_arguments(arguments))
}

/// A range's bounds go through the subtype's input, then the evaluator's range constructor orders
/// and canonicalizes them as range input does.
pub fn range<T>(
    value: &super::super::Range<T>,
    bound: impl Fn(Option<&T>) -> Result<ArrayElement, Fault>,
    empty: impl FnOnce() -> RangeValue,
    construct: impl FnOnce(ArrayElement, ArrayElement, TextValue) -> RangeValue,
) -> Result<RangeValue, Fault> {
    let (lower, upper) = match value {
        super::super::Range::Empty => return Ok(empty()),
        super::super::Range::Bounds { lower, upper } => (lower, upper),
    };
    let mut parts = parts();
    let mut read = |end: &std::ops::Bound<T>| match end {
        std::ops::Bound::Unbounded => ArrayElement::Null,
        std::ops::Bound::Included(value) | std::ops::Bound::Excluded(value) => part(&mut parts, bound(Some(value))),
    };
    let (lower_element, upper_element) = (read(lower), read(upper));
    let flags = format!(
        "{}{}",
        if matches!(lower, std::ops::Bound::Included(_)) { "[" } else { "(" },
        if matches!(upper, std::ops::Bound::Included(_)) { "]" } else { ")" },
    );
    parts_read(&parts, || construct(lower_element, upper_element, make_text_value(&flags)))
}

/// The evaluator's multirange constructor sorts, drops empty ranges and merges as multirange input
/// does.
pub fn multirange<T>(
    value: &super::super::Multirange<T>,
    range_type: &str,
    span: impl Fn(&super::super::Range<T>) -> Result<RangeValue, Fault>,
    construct: impl FnOnce(ArrayValue) -> MultirangeValue,
) -> Result<MultirangeValue, Fault> {
    let mut members = make_array_arguments(range_type, 42);
    let mut parts = parts();
    for item in value.0.iter() {
        members = append_array_argument(members, part(&mut parts, span(item).map(array_element_from_range)));
    }
    parts_read(&parts, || construct(finish_array_constructor(members)))
}

const NOT_NULL_VIOLATION: u32 = 3505682;
const CHECK_VIOLATION: u32 = 3505720;

/// A part of a domain type, read through the domain's input. The server plans the domain's CHECKs
/// on its first read of a value of the domain, so the first `planned` checks, which may fail there,
/// come before the base type's input; the domain's NOT NULL and its other CHECKs follow it, base
/// domains first. A rejection names `domain`, the domain the part is read as.
pub fn domain_cell(
    base: Result<ArrayElement, Fault>,
    domain: &'static str,
    owner: &'static str,
    null: bool,
    not_null: bool,
    decided: Vec<Decided>,
    planned: usize,
) -> Result<ArrayElement, Fault> {
    let plan_count = if planned == usize::MAX {
        decided.iter().take_while(|item| item.planned).count()
    } else {
        planned
    };
    first_rejection(domain, owner, &decided[..plan_count])?;
    let base = base?;
    if matches!(base, ArrayElement::Error(_) | ArrayElement::Unknown | ArrayElement::Unimplemented) {
        return Ok(base);
    }
    if null && not_null {
        return Err(Fault::Rejected(Rejection::Null { domain, owner }));
    }
    first_rejection(domain, owner, &decided[plan_count..])?;
    Ok(base)
}

/// The first of the checks that rejects the value or leaves it undecided, if any.
fn first_rejection(domain: &'static str, owner: &'static str, decided: &[Decided]) -> Result<(), Fault> {
    for item in decided {
        match &item.decision {
            Decision::True | Decision::Null => {}
            Decision::False => {
                return Err(Fault::Rejected(Rejection::Check { domain, owner: item.owner, constraint: item.constraint }))
            }
            Decision::Error(error) => return Err(Fault::Error(error.clone())),
            Decision::Reading(_, fault) => return Err(fault.clone()),
            Decision::NullRefused(_) => return Err(Fault::Rejected(Rejection::Null { domain, owner })),
            Decision::Database { .. } => return Err(Fault::Database),
            Decision::Unsupported(_) => return Err(Fault::Unsupported),
        }
    }
    Ok(())
}
