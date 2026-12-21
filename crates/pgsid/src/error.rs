//! The errors of generated queries, and the checks a query makes before it sends its statement.

use std::error::Error;
use std::fmt;

use super::check::{CheckError, CheckEvaluation, CheckFailure, SqlError};

/// A generated query's failure: the database's error, which includes a value that fails to read;
/// a value that fails to read from a column whose type its client rebuilt, a multirange type a
/// schema declares as a multirange of its subtype or a type built from one, named by its column's
/// position or name; a statement left unsent because
/// the server would refuse it, for a constraint a row it writes or a value it reads as a domain
/// fails, or for a parameter whose reading the server's input refuses, named by the query and with
/// the error the server raises; or a row that no member of one of the query's row groups describes.
#[derive(Debug)]
pub enum QueryError {
    Database(tokio_postgres::Error),
    Column { column: String, error: Box<dyn Error + Sync + Send> },
    Check(CheckError),
    Parameter { parameter: &'static str, error: SqlError },
    NoMember { query: &'static str, group: &'static str },
}

impl fmt::Display for QueryError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Database(error) => error.fmt(formatter),
            Self::Column { column, error } => write!(formatter, "error deserializing column {column}: {error}"),
            Self::Check(error) => error.fmt(formatter),
            Self::Parameter { error, .. } => error.fmt(formatter),
            Self::NoMember { query, group } => write!(formatter, "{query}: the row is no member of {group}"),
        }
    }
}
impl Error for QueryError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::Database(error) => Some(error),
            Self::Column { error, .. } => Some(error.as_ref()),
            Self::Check(error) => Some(error),
            Self::Parameter { error, .. } => Some(error),
            Self::NoMember { .. } => None,
        }
    }
}
impl From<tokio_postgres::Error> for QueryError {
    fn from(error: tokio_postgres::Error) -> Self {
        Self::Database(error)
    }
}

/// Checks of a statement's parameters and written rows, in order, before the statement runs.
/// Undecided steps are skipped so any definite failure is still caught before sending.
#[derive(Debug, Default)]
pub struct ParameterReading {
    _private: (),
}

impl ParameterReading {
    /// A step's outcome, `true` where decided and passing, `false` where undecided here, or the
    /// error that rejects the statement.
    pub fn check(&mut self, step: Result<bool, QueryError>) -> Result<(), QueryError> {
        step?;
        Ok(())
    }
}

/// A parameter read as the domain the server's message names `domain`, through the domain's results
/// in the order its input meets them: the first that rejects it, as the error the server raises
/// reading the parameter, its NOT NULL constraint's refusal or a check's violation or failure;
/// undecided checks are skipped.
pub fn read_domain_parameter(
    parameter: &'static str,
    domain: &'static str,
    evaluations: Vec<CheckEvaluation>,
) -> Result<bool, QueryError> {
    for CheckEvaluation { owner, constraint, result, read, column } in evaluations {
        match result {
            Ok(Some(false)) => return Err(QueryError::Check(CheckError::DomainViolation { domain, owner, constraint })),
            Err(CheckFailure::Rejected(rejection)) => return Err(QueryError::Check(rejection.check_error())),
            Err(CheckFailure::Sql(error)) => {
                return Err(match (read, column) {
                    (Some(_), _) => QueryError::Parameter { parameter, error },
                    (None, Some(_)) => QueryError::Check(CheckError::NotNull { owner, column: None, error }),
                    (None, None) => QueryError::Check(CheckError::Evaluation { owner, constraint, error }),
                })
            }
            Err(_) | Ok(_) => {}
        }
    }
    Ok(true)
}

/// A parameter of a domain that refuses NULL, `owner`, qualified, which the server refuses with
/// `message` as it reads it where it is NULL.
pub fn refuse_domain_null(null: bool, owner: &'static str, message: &'static str) -> Result<bool, QueryError> {
    if !null {
        return Ok(true);
    }
    let error = SqlError::new("23502".to_owned(), message.to_owned());
    Err(QueryError::Check(CheckError::NotNull { owner, column: None, error }))
}

/// A parameter whose type's input the evaluator does not read: the server's input may refuse a
/// value it is given, never NULL.
pub fn given_parameter(given: bool) -> Result<bool, QueryError> {
    Ok(!given)
}

/// The columns a statement leaves to the database that are never NULL, `filled`, with each of
/// `given` whose parameter holds a value.
pub fn filled_when(filled: &[&'static str], given: &[(&'static str, bool)]) -> Vec<&'static str> {
    filled.iter().copied().chain(given.iter().filter(|(_, set)| *set).map(|(column, _)| *column)).collect()
}
