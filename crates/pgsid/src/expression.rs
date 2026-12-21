//! The errors of generated expression functions.

use std::error::Error;
use std::fmt;

use super::check::SqlError;

/// An expression function's failure: the error PostgreSQL would raise computing it, such as
/// division by zero; or a parameter or value its Rust type cannot carry, failing as the driver
/// would fail it. A value only the database can compute, or the evaluator does not support, is no
/// failure of this type: the function panics, naming the expression, the reason and the settings
/// the value waits on, if any.
#[derive(Debug)]
pub enum ExpressionError {
    Sql(SqlError),
    Conversion(Box<dyn Error + Sync + Send>),
}

impl fmt::Display for ExpressionError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Sql(error) => error.fmt(formatter),
            Self::Conversion(error) => error.fmt(formatter),
        }
    }
}
impl Error for ExpressionError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::Sql(error) => Some(error),
            Self::Conversion(error) => Some(error.as_ref()),
        }
    }
}
