//! The errors of generated expression functions.

use std::error::Error;
use std::fmt;

/// What kept an expression function from computing its value.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Undecided {
    /// The value depends on the database or the session, such as the collation's order of texts.
    Database,
    /// The evaluator does not implement the behaviour the value needs.
    Unsupported,
}

/// An expression function's failure: the error PostgreSQL would raise computing it, such as
/// division by zero; a value only the database can compute; or a parameter or value its Rust
/// type cannot carry, failing as the driver would fail it.
#[derive(Debug)]
pub enum ExpressionError {
    Sql { code: String, message: String },
    Undecided(Undecided),
    Conversion(Box<dyn Error + Sync + Send>),
}

impl fmt::Display for ExpressionError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Sql { code, message } => write!(formatter, "{message} (SQLSTATE {code})"),
            Self::Undecided(Undecided::Database) => {
                formatter.write_str("pgsid: the value depends on the database or the session")
            }
            Self::Undecided(Undecided::Unsupported) => {
                formatter.write_str("pgsid: the evaluator does not implement this value")
            }
            Self::Conversion(error) => error.fmt(formatter),
        }
    }
}
impl Error for ExpressionError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::Conversion(error) => Some(error.as_ref()),
            _ => None,
        }
    }
}
