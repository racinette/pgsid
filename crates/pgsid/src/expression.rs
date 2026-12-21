//! The errors of generated expression functions.

use std::error::Error;
use std::fmt;

use super::check::{CheckFailure, SqlError};

/// An expression function's failure: the error PostgreSQL would raise computing it, such as
/// division by zero; a value only the database can compute, saying why and naming the declarable
/// settings it waits on, if any; a value the evaluator does not support, saying what; or a
/// parameter or value its Rust type cannot carry, failing as the driver would fail it.
#[derive(Debug)]
pub enum ExpressionError {
    Sql(SqlError),
    Database { waits: Vec<String>, reason: String },
    Unsupported { reason: String },
    Conversion(Box<dyn Error + Sync + Send>),
}

impl fmt::Display for ExpressionError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Sql(error) => error.fmt(formatter),
            Self::Database { waits, reason } if waits.is_empty() => write!(formatter, "pgsid: {reason}"),
            Self::Database { waits, reason } => write!(formatter, "pgsid: {reason} (waits on {})", waits.join(", ")),
            Self::Unsupported { reason } => write!(formatter, "pgsid: {reason}"),
            Self::Conversion(error) => error.fmt(formatter),
        }
    }
}
impl Error for ExpressionError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::Sql(error) => Some(error),
            Self::Conversion(error) => Some(error.as_ref()),
            _ => None,
        }
    }
}

/// A CHECK's failure is an expression's failure of the same kind.
impl From<CheckFailure> for ExpressionError {
    fn from(failure: CheckFailure) -> Self {
        match failure {
            CheckFailure::Sql(error) => Self::Sql(error),
            CheckFailure::Rejected(rejection) => Self::Sql(rejection.sql_error()),
            CheckFailure::Database { waits, reason } => Self::Database { waits, reason },
            CheckFailure::Unsupported { reason } => Self::Unsupported { reason },
        }
    }
}
