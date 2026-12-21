//! The panic of a value that cannot be computed here.

/// Panics for a value PostgreSQL has an answer, or an error, for that this crate cannot give. The
/// message names the SQL function or expression, the reason, and what the answer waits on, if
/// anything: settings by their names, and a collation by its name with the part of it.
#[doc(hidden)]
#[track_caller]
pub fn unanswered(function: &str, reason: &str, settings: &[&str], collation: Option<(&str, &str)>) -> ! {
    let mut waits: Vec<String> = settings.iter().map(|setting| (*setting).to_owned()).collect();
    if let Some((name, part)) = collation {
        waits.push(format!("the {part} of collation \"{name}\""));
    }
    if waits.is_empty() {
        panic!("pgsid: {function} is unanswered: {reason}")
    }
    panic!("pgsid: {function} is unanswered: {reason} (waits on {})", waits.join(", "))
}
