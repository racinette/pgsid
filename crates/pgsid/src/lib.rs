//! Values of the PostgreSQL types that no Rust standard type holds whole.

include!("values.rs");
include!("evaluator-values.rs");

mod character_libraries;

/// Settings as the evaluator takes them, for generated code.
#[doc(hidden)]
pub mod setting_arguments;

/// What a function reads of its text arguments beside their strings, for generated code.
#[doc(hidden)]
pub mod text_arguments;

/// The CHECK evaluator, for generated code.
#[doc(hidden)]
pub mod evaluator {
    pub use pgsid_check_evaluator::{checkruntime, pg_catalog};
}
