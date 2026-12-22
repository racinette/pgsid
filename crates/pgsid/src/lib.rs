//! Values of the PostgreSQL types that no Rust standard type holds whole.

include!("values.rs");
include!("evaluator-values.rs");

/// The settings of a context as the evaluator takes them, for generated code.
#[doc(hidden)]
pub mod setting_arguments;

/// The CHECK evaluator, for generated code.
#[doc(hidden)]
pub mod evaluator {
    pub use pgsid_check_evaluator::{checkruntime, pg_catalog};
}
