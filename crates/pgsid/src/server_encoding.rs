//! The server's encoding as a value whose type carries it has it: from the settings where a
//! constructor makes it, and from the client where a row is read.

use std::ops::Bound;

use crate::evaluator::checkruntime::TextConversion;
use crate::wrap::conversion;
use crate::{unanswered, Multirange, Range, ServerEncoding, Settings, SqlError, D2, D3, D4, D5, D6};

/// A value read from a row that carries the encoding of its server, such as a
/// [`Tsvector`](crate::Tsvector), or holds values that do. A row alone does not tell the encoding, so
/// [`Client::encoded`](crate::Client::encoded) gives it.
pub trait HoldsEncoding {
    /// Gives the encoding to each value that has none.
    fn set_encoding(&mut self, encoding: ServerEncoding);
}
impl<T: HoldsEncoding> HoldsEncoding for Option<T> {
    fn set_encoding(&mut self, encoding: ServerEncoding) {
        if let Some(value) = self {
            value.set_encoding(encoding);
        }
    }
}
impl<T: HoldsEncoding> HoldsEncoding for Vec<T> {
    fn set_encoding(&mut self, encoding: ServerEncoding) {
        for item in self {
            item.set_encoding(encoding);
        }
    }
}
impl<T: HoldsEncoding> HoldsEncoding for Bound<T> {
    fn set_encoding(&mut self, encoding: ServerEncoding) {
        if let Bound::Included(value) | Bound::Excluded(value) = self {
            value.set_encoding(encoding);
        }
    }
}
impl<T: HoldsEncoding> HoldsEncoding for Range<T> {
    fn set_encoding(&mut self, encoding: ServerEncoding) {
        if let Range::Bounds { lower, upper } = self {
            lower.set_encoding(encoding);
            upper.set_encoding(encoding);
        }
    }
}
macro_rules! containers {
    ($($type:ident)*) => {
        $(impl<T: HoldsEncoding> HoldsEncoding for $type<T> {
            fn set_encoding(&mut self, encoding: ServerEncoding) {
                self.0.set_encoding(encoding);
            }
        })*
    };
}
containers!(Multirange D2 D3 D4 D5 D6);

/// A value read from a server, with the encoding of that server where it is known.
pub fn encoded<T: HoldsEncoding>(encoding: Option<ServerEncoding>, mut value: T) -> T {
    if let Some(encoding) = encoding {
        value.set_encoding(encoding);
    }
    value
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
