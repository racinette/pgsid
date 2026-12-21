//! CHECK constraints evaluated in Rust, as the server would evaluate them on a row it is sent.

use std::error::Error;
use std::fmt;

/// A value a CHECK evaluation reads: omitted, which leaves undecided each check that reaches it,
/// SQL NULL, or a value.
#[derive(Debug, Clone, PartialEq, Default)]
pub enum CheckValue<T> {
    #[default]
    Omitted,
    Null,
    Value(T),
}

impl<T> CheckValue<T> {
    pub fn as_ref(&self) -> CheckValue<&T> {
        match self {
            Self::Omitted => CheckValue::Omitted,
            Self::Null => CheckValue::Null,
            Self::Value(value) => CheckValue::Value(value),
        }
    }
    pub fn map<U>(self, map: impl FnOnce(T) -> U) -> CheckValue<U> {
        match self {
            Self::Omitted => CheckValue::Omitted,
            Self::Null => CheckValue::Null,
            Self::Value(value) => CheckValue::Value(map(value)),
        }
    }
}

/// A value that may be SQL NULL, as a row holds it.
impl<T> From<Option<T>> for CheckValue<T> {
    fn from(value: Option<T>) -> Self {
        value.map_or(Self::Null, Self::Value)
    }
}

/// An error the server raises: its SQLSTATE and message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SqlError {
    code: String,
    message: String,
}

impl SqlError {
    /// An error of the SQLSTATE and message given, which generated code raises.
    #[doc(hidden)]
    pub fn new(code: String, message: String) -> Self {
        Self { code, message }
    }
    /// The five-character SQLSTATE.
    pub fn code(&self) -> &str {
        &self.code
    }
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for SqlError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{} (SQLSTATE {})", self.message, self.code)
    }
}
impl Error for SqlError {}

/// The error the evaluator refused a value with, as the server reports it.
pub(crate) fn refusal(error: crate::evaluator::checkruntime::SqlError) -> SqlError {
    let mut state = error.state;
    let mut code = [0u8; 5];
    for digit in code.iter_mut().rev() {
        *digit = std::char::from_digit(state % 36, 36).unwrap().to_ascii_uppercase() as u8;
        state /= 36;
    }
    SqlError {
        code: String::from_utf8_lossy(&code).into_owned(),
        message: crate::evaluator::checkruntime::sql_error_message(error).message,
    }
}

/// A domain's constraint refusing a part of a value, such as an array's element or a record's
/// field, as the server reads the part as that domain: `domain` as the server's message names it,
/// `owner` the domain declaring the constraint, qualified.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DomainRejection {
    /// A CHECK false for the part.
    Check { domain: &'static str, owner: &'static str, constraint: &'static str },
    /// NULL in a part whose domain, or one beneath it, is NOT NULL.
    NotNull { domain: &'static str, owner: &'static str },
}

impl DomainRejection {
    /// The error the server raises: its SQLSTATE and message.
    pub fn sql_error(&self) -> SqlError {
        match self {
            Self::Check { domain, constraint, .. } => SqlError::new(
                "23514".to_owned(),
                format!("value for domain {domain} violates check constraint \"{constraint}\""),
            ),
            Self::NotNull { domain, .. } => {
                SqlError::new("23502".to_owned(), format!("domain {domain} does not allow null values"))
            }
        }
    }
    /// The rejection as a value's or row's validation reports it.
    pub fn check_error(&self) -> CheckError {
        match *self {
            Self::Check { domain, owner, constraint } => CheckError::DomainViolation { domain, owner, constraint },
            Self::NotNull { owner, .. } => CheckError::NotNull { owner, column: None, error: self.sql_error() },
        }
    }
}

/// Why a CHECK has no value here: the error the server raises evaluating it, or reading a value it
/// reads, where a domain's constraint refuses a part of that value; undecided because only the
/// database decides it, saying why and naming the declarable settings it waits on, if any; or
/// undecided because the evaluator does not support what the check reaches, saying what.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CheckFailure {
    Sql(SqlError),
    Rejected(DomainRejection),
    Database { waits: Vec<String>, reason: String },
    Unsupported { reason: String },
}

impl fmt::Display for CheckFailure {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Sql(error) => error.fmt(formatter),
            Self::Rejected(rejection) => rejection.sql_error().fmt(formatter),
            Self::Database { waits, reason } if waits.is_empty() => write!(formatter, "pgsid: {reason}"),
            Self::Database { waits, reason } => write!(formatter, "pgsid: {reason} (waits on {})", waits.join(", ")),
            Self::Unsupported { reason } => write!(formatter, "pgsid: {reason}"),
        }
    }
}
impl Error for CheckFailure {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::Sql(error) => Some(error),
            _ => None,
        }
    }
}

/// One CHECK constraint's result, named by the table or domain that owns it: true, false or NULL
/// as the server evaluates it, or why it has no value here. A row passes a check that is true or
/// NULL. `read` names the input whose reading gave the result instead: the server reads every
/// value before any check runs, and reading this one fails, or is undecided here. `column` names
/// the column a NOT NULL constraint holds, whose result is true where the value is not NULL and
/// the server's refusal where it is; for a domain's NOT NULL constraint, its value.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CheckEvaluation {
    pub owner: &'static str,
    pub constraint: &'static str,
    pub result: Result<Option<bool>, CheckFailure>,
    pub read: Option<&'static str>,
    pub column: Option<&'static str>,
}

/// The error the server would raise for a row: a check that is false, for the row or for a value
/// read as a domain, or one whose evaluation fails; or a row written through a partitioned table
/// that no partition takes, or whose partition key's computation fails.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CheckError {
    /// A check false for a row of `relation`, named as the server's message names it, unqualified,
    /// or none where the relation is not decided here, as for a row written through a partitioned
    /// table whose key is not given; `owner` is the table the check is declared on, qualified.
    Violation { relation: Option<&'static str>, owner: &'static str, constraint: &'static str },
    /// A check false for a value read as `domain`, named as the server's message names it,
    /// qualified and quoted where a part needs it. The check is `owner`'s: that domain's, or a
    /// domain it is based on.
    DomainViolation { domain: &'static str, owner: &'static str, constraint: &'static str },
    Evaluation { owner: &'static str, constraint: &'static str, error: SqlError },
    /// A NULL a NOT NULL constraint refuses, which the server reports before any check of the row:
    /// in `column` of the relation `owner`, qualified, or in a value read as the domain `owner`,
    /// with no column; `error` is the server's.
    NotNull { owner: &'static str, column: Option<&'static str>, error: SqlError },
    /// A row written through a partitioned table that no partition takes, or that the bound of a
    /// partition written to refuses, which the server rejects before any check with `message`;
    /// `owner` is the table it names, qualified.
    Partition { owner: &'static str, message: &'static str },
    /// A row written through a partitioned table whose expression key raises `error` as tuple
    /// routing computes it, which fails the row before any check; `owner` is the table whose key
    /// it is, qualified.
    PartitionKey { owner: &'static str, error: SqlError },
}

impl CheckError {
    pub fn sqlstate(&self) -> &str {
        match self {
            Self::Violation { .. } | Self::DomainViolation { .. } | Self::Partition { .. } => "23514",
            Self::Evaluation { error, .. } | Self::NotNull { error, .. } | Self::PartitionKey { error, .. } => error.code(),
        }
    }
}

impl fmt::Display for CheckError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Violation { relation: Some(relation), constraint, .. } => {
                write!(formatter, "new row for relation \"{relation}\" violates check constraint \"{constraint}\"")
            }
            Self::Violation { relation: None, constraint, .. } => {
                write!(formatter, "new row violates check constraint \"{constraint}\"")
            }
            Self::Partition { message, .. } => formatter.write_str(message),
            Self::DomainViolation { domain, constraint, .. } => {
                write!(formatter, "value for domain {domain} violates check constraint \"{constraint}\"")
            }
            Self::Evaluation { constraint, error, .. } => {
                write!(formatter, "check constraint \"{constraint}\" fails to evaluate: {error}")
            }
            Self::NotNull { error, .. } | Self::PartitionKey { error, .. } => formatter.write_str(error.message()),
        }
    }
}
impl Error for CheckError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::Evaluation { error, .. } | Self::NotNull { error, .. } | Self::PartitionKey { error, .. } => Some(error),
            Self::Violation { .. } | Self::DomainViolation { .. } | Self::Partition { .. } => None,
        }
    }
}

// The first check that is false, as `violation` reports it, or whose evaluation fails, or the NOT
// NULL constraint refusing a NULL, as `null` names its column; checks undecided here are skipped so
// any definite failure is still reported.
fn first_failure(
    evaluations: impl IntoIterator<Item = CheckEvaluation>,
    violation: impl Fn(&'static str, &'static str) -> CheckError,
    null: impl Fn(&'static str) -> Option<&'static str>,
) -> Result<bool, CheckError> {
    for evaluation in evaluations {
        match evaluation.result {
            Ok(Some(false)) => return Err(violation(evaluation.owner, evaluation.constraint)),
            Err(CheckFailure::Sql(error)) => {
                return Err(match evaluation.column {
                    Some(column) => CheckError::NotNull { owner: evaluation.owner, column: null(column), error },
                    None => CheckError::Evaluation { owner: evaluation.owner, constraint: evaluation.constraint, error },
                })
            }
            Err(CheckFailure::Rejected(rejection)) => return Err(rejection.check_error()),
            Err(_) | Ok(_) => {}
        }
    }
    Ok(true)
}

/// The first check a row of `relation` fails, in order; `relation` is the name its message prints.
/// Checks undecided here are skipped so any definite failure is still reported.
pub fn validate_checks(
    relation: &'static str,
    evaluations: impl IntoIterator<Item = CheckEvaluation>,
) -> Result<(), CheckError> {
    validate_routed_checks(Some(relation), evaluations)
}

/// The first check a row fails in `relation`, where tuple routing decides it, as the server would
/// reject the row; none where routing leaves it undecided.
pub fn validate_routed_checks(
    relation: Option<&'static str>,
    evaluations: impl IntoIterator<Item = CheckEvaluation>,
) -> Result<(), CheckError> {
    first_failure(evaluations, |owner, constraint| CheckError::Violation { relation, owner, constraint }, Some).map(|_| ())
}

/// The first check a value read as `domain` fails, in order, as the server would reject the value;
/// `domain` is the name its message prints.
pub fn validate_domain_checks(
    domain: &'static str,
    evaluations: impl IntoIterator<Item = CheckEvaluation>,
) -> Result<(), CheckError> {
    domain_checks_decided(domain, evaluations).map(|_| ())
}

/// As `validate_domain_checks`, and whether the value's checks are decided: `false` where a check
/// undecided here comes before any rejects, which leaves what the server checks after the value
/// to the server as well.
pub fn domain_checks_decided(
    domain: &'static str,
    evaluations: impl IntoIterator<Item = CheckEvaluation>,
) -> Result<bool, CheckError> {
    first_failure(evaluations, |owner, constraint| CheckError::DomainViolation { domain, owner, constraint }, |_| None)
}
