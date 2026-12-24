//! What a value takes from the settings and keeps: the server's encoding, and a jsonb the database's
//! default collation too, as an array of text has once for its elements. It comes from the settings a constructor is given, and from the client's where
//! a row is read.

use std::ops::Bound;

use crate::evaluator::checkruntime::TextConversion;
use crate::wrap::conversion;
use crate::{unanswered, Collation, Multirange, Range, ServerEncoding, Settings, SqlError};

/// A value read from a row that carries the encoding of its server, such as a
/// [`Tsvector`](crate::Tsvector), or holds values that do. A [`Jsonb`](crate::Jsonb) carries the
/// database's default collation as well. A row alone does not tell either, so
/// [`Client::carried`](crate::Client::carried) gives them.
pub trait CarriesSettings {
    /// Gives what the settings have to each value that has none.
    fn carry_settings(&mut self, settings: &Settings);
    /// Gives an array of text the collation of the column it was read from, before the settings.
    fn carry_collation(&mut self, _collation: Collation) {}
}
impl<T: CarriesSettings> CarriesSettings for Option<T> {
    fn carry_collation(&mut self, collation: Collation) {
        if let Some(value) = self {
            value.carry_collation(collation);
        }
    }
    fn carry_settings(&mut self, settings: &Settings) {
        if let Some(value) = self {
            value.carry_settings(settings);
        }
    }
}
impl<T: CarriesSettings> CarriesSettings for Vec<T> {
    fn carry_settings(&mut self, settings: &Settings) {
        for item in self {
            item.carry_settings(settings);
        }
    }
}
impl<T: CarriesSettings> CarriesSettings for Bound<T> {
    fn carry_settings(&mut self, settings: &Settings) {
        if let Bound::Included(value) | Bound::Excluded(value) = self {
            value.carry_settings(settings);
        }
    }
}
impl<T: CarriesSettings> CarriesSettings for Range<T> {
    fn carry_settings(&mut self, settings: &Settings) {
        if let Range::Bounds { lower, upper } = self {
            lower.carry_settings(settings);
            upper.carry_settings(settings);
        }
    }
}
impl<T: CarriesSettings> CarriesSettings for Multirange<T> {
    fn carry_settings(&mut self, settings: &Settings) {
        self.0.carry_settings(settings);
    }
}

/// A value read from a server, with what it carries of the settings of that server.
pub fn carried<T: CarriesSettings>(settings: &Settings, mut value: T) -> T {
    value.carry_settings(settings);
    value
}
/// The same of a column of text arrays, with the collation of the column.
pub fn carried_under<T: CarriesSettings>(settings: &Settings, collation: Collation, mut value: T) -> T {
    value.carry_collation(collation);
    value.carry_settings(settings);
    value
}
/// Gives a value the server's encoding where it has none.
pub(crate) fn carry(held: &mut Option<ServerEncoding>, settings: &Settings) {
    *held = held.or(settings.server_encoding);
}

/// The encoding a constructor of the type gives its value, of a string the server can hold, which is
/// refused with the server's error where it cannot. Panics where the settings lack the encoding.
#[track_caller]
pub(crate) fn of_settings(name: &str, settings: &Settings, value: &str) -> Result<ServerEncoding, SqlError> {
    let Some(encoding) = settings.server_encoding else { undecided(name, None) };
    match conversion(value, Some(encoding)) {
        TextConversion::Refused(error) => Err(crate::check::refusal(error)),
        _ => Ok(encoding),
    }
}

/// Whether the evaluator reads text beyond ASCII as a server of the encoding holds it.
pub(crate) fn utf8(encoding: Option<ServerEncoding>) -> bool {
    encoding == Some(ServerEncoding::Utf8)
}

/// The panic of an operation that turns on how the server holds a value's text.
#[track_caller]
pub(crate) fn undecided(name: &str, encoding: Option<ServerEncoding>) -> ! {
    let reason = match encoding {
        None => "The server's encoding is not known.".to_owned(),
        Some(encoding) => format!("Text beyond ASCII is not evaluated under the server encoding {encoding}."),
    };
    unanswered(name, &reason, &["serverEncoding"], None)
}

/// The panic of an operation on values of two servers, which hold one text differently. A value whose
/// encoding is not known passes with any other.
#[track_caller]
pub(crate) fn same(name: &str, left: Option<ServerEncoding>, right: Option<ServerEncoding>) {
    if let (Some(left), Some(right)) = (left, right) {
        if left != right {
            unanswered(name, &format!("Its operands are of two server encodings, {left} and {right}."), &[], None)
        }
    }
}
