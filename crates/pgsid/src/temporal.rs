//! What the codecs of the dates, the times and the intervals share.

use std::error::Error;

use postgres_types::{Kind, Type};

type BoxError = Box<dyn Error + Sync + Send>;

// A type the value is, or a domain over one.
pub(crate) fn accepts_base(ty: &Type, expected: &Type) -> bool {
    match ty.kind() {
        Kind::Domain(base) => accepts_base(base, expected),
        _ => ty == expected,
    }
}

pub(crate) fn exact(raw: &[u8], width: usize) -> Result<&[u8], BoxError> {
    if raw.len() != width {
        return Err(format!("invalid {width}-byte value of {} bytes", raw.len()).into());
    }
    Ok(raw)
}
