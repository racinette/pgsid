//! The crate's version, which generated code states the version it was generated for against.

/// The version of this crate, which is the version of the generator whose code it runs.
pub const VERSION: &str = "0.1.0";

/// Whether this crate has the given version. Generated code asserts it in a constant, so that it
/// compiles against no other version.
pub const fn version_is(expected: &str) -> bool {
    let (own, expected) = (VERSION.as_bytes(), expected.as_bytes());
    if own.len() != expected.len() {
        return false;
    }
    let mut index = 0;
    while index < own.len() {
        if own[index] != expected[index] {
            return false;
        }
        index += 1;
    }
    true
}
