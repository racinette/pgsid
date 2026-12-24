mod aclitem;
#[doc(hidden)]
pub mod array;
mod bits;
mod check;
mod client;
mod clock;
mod collation;
mod connection;
mod date;
#[doc(hidden)]
pub mod element;
mod error;
mod expression;
mod geometry;
mod held;
mod identifiers;
mod internal_char;
mod interval;
mod json;
mod json_numbers;
mod jsonpath;
mod macaddr;
mod money;
mod network;
mod oid_aliases;
mod positions;
#[doc(hidden)]
pub mod range;
mod refcursor;
#[doc(hidden)]
pub mod server_encoding;
mod settings;
mod snapshots;
mod temporal;
mod text_form;
mod text_search;
mod timestamp;
mod unanswered;
mod uuid;
/// Each type's public value from its evaluator value, for generated code.
#[doc(hidden)]
pub mod unwrap;
mod vectors;
mod version;
/// Each type's evaluator value from its public value, for generated code.
#[doc(hidden)]
pub mod wrap;
mod xml;

pub use aclitem::Aclitem;
pub use array::{ArrayDimension, DimensionError, PgArray};
pub use bits::{Bit, Varbit};
pub use check::{domain_checks_decided, validate_checks, validate_domain_checks, validate_routed_checks, CheckError, CheckEvaluation, CheckFailure, CheckValue, DomainRejection, SqlError};
pub use client::{AsClient, Client, Resolved, ToStatement, Transact, TypeCache};
pub use clock::{Time, TimeFields, Timetz, TimetzFields};
pub use collation::Collation;
pub use connection::{ConnectError, SettingContradiction, SettingGap};
pub use date::Date;
pub use element::{Element, EqualElement, OrderedElement, ParsedElement, PlainElement, TextElement};
pub use error::{filled_when, given_parameter, read_domain_parameter, refuse_domain_null, ParameterReading, QueryError};
pub use expression::ExpressionError;
pub use geometry::{Box, Circle, Line, Lseg, Path, Point, Polygon};
pub use identifiers::{Cid, Oid, Xid, Xid8};
pub use internal_char::Char;
pub use interval::{Interval, IntervalFields, IntervalParts};
#[doc(hidden)]
pub use json::Document;
pub use json::{Json, JsonError, Jsonb};
pub use jsonpath::Jsonpath;
pub use macaddr::{Macaddr, Macaddr8};
pub use money::Money;
pub use network::{Cidr, Inet};
#[doc(hidden)]
pub use oid_aliases::OidAlias;
pub use oid_aliases::{Regclass, Regcollation, Regconfig, Regdictionary, Regnamespace, Regoper, Regoperator, Regproc, Regprocedure, Regrole, Regtype};
pub use positions::{PgLsn, Tid};
pub use range::builtin as range_types;
pub use range::{
    CheckedRangeType, DateMultirange, DateRange, Int4Multirange, Int4Range, Int8Multirange, Int8Range, Multirange, NumMultirange, NumRange,
    PlainRangeType, Range, RangeType, TsMultirange, TsRange, TstzMultirange, TstzRange, UncheckedMultirange, UncheckedRange,
    UncheckedRangeType,
};
pub use refcursor::Refcursor;
pub use server_encoding::CarriesSettings;
pub use settings::{ArrayNulls, ByteaOutput, ClientEncoding, DateStyle, DateStyleFormat, DateStyleOrder, DefaultCollation, DefaultCtype, ExtraFloatDigits, IdentifierInput, IntervalStyle, LongBits, MathLibrary, MaxIdentifierBytes, MoneyFractionDigits, MoneyLocale, NativeByteOrder, NumericLocale, QuoteAllIdentifiers, RegexCharacterProfile, ServerEncoding, SettingError, Settings, TimeLocale, TimeZone, TimeZoneAbbreviations, Trigonometry, XmlBinary, XmlOption, XpathPowerOfTenBits, XpathRecursionLimit};
pub use snapshots::{PgSnapshot, TxidSnapshot};
pub use std::ops::Bound;
#[doc(hidden)]
pub use text_form::text_type;
pub use text_search::{TsWeight, Tsquery, TsqueryNode, TsqueryOperand, Tsvector, TsvectorLexeme, TsvectorPosition};
pub use timestamp::{Timestamp, TimestampFields, Timestamptz};
#[doc(hidden)]
pub use unanswered::unanswered;
pub use uuid::Uuid;
pub use vectors::{Int2vector, Oidvector};
pub use version::{version_is, VERSION};
pub use xml::Xml;

/// The type a domain is declared over, which its newtype reads and writes; any other type itself.
pub fn domain_base(ty: &postgres_types::Type) -> &postgres_types::Type {
    match ty.kind() {
        postgres_types::Kind::Domain(base) => base,
        _ => ty,
    }
}

/// Each field of a binary composite value, with its raw slice, or `None` for NULL.
pub type CompositeFields<'t, 'a> = Vec<(&'t postgres_types::Field, Option<&'a [u8]>)>;

/// Reads the header and each raw field slice of a PostgreSQL binary composite value.
pub fn composite_fields<'t, 'a>(
    ty: &'t postgres_types::Type,
    raw: &'a [u8],
) -> Result<CompositeFields<'t, 'a>, std::boxed::Box<dyn std::error::Error + Sync + Send>> {
    let fields = match ty.kind() {
        postgres_types::Kind::Composite(fields) => fields,
        _ => return Err(format!("expected composite type, got {ty}").into()),
    };
    if raw.len() < 4 {
        return Err("invalid composite buffer: truncated field count".into());
    }
    let count = i32::from_be_bytes([raw[0], raw[1], raw[2], raw[3]]);
    if count < 0 || count as usize != fields.len() {
        return Err(
            format!("invalid composite field count: expected {}, got {count}", fields.len()).into(),
        );
    }
    let mut rest = &raw[4..];
    let mut out = Vec::with_capacity(fields.len());
    for field in fields {
        if rest.len() < 8 {
            return Err("invalid composite buffer: truncated field header".into());
        }
        let oid = u32::from_be_bytes([rest[0], rest[1], rest[2], rest[3]]);
        if oid != field.type_().oid() {
            return Err(format!(
                "unexpected composite field OID: expected {}, got {oid}",
                field.type_().oid()
            )
            .into());
        }
        let len = i32::from_be_bytes([rest[4], rest[5], rest[6], rest[7]]);
        rest = &rest[8..];
        if len < 0 {
            if len != -1 {
                return Err(format!("invalid composite field length: {len}").into());
            }
            out.push((field, None));
        } else {
            let size = len as usize;
            if rest.len() < size {
                return Err("invalid composite buffer: truncated field value".into());
            }
            out.push((field, Some(&rest[..size])));
            rest = &rest[size..];
        }
    }
    if !rest.is_empty() {
        return Err("invalid composite buffer: trailing bytes".into());
    }
    Ok(out)
}

/// Writes a single field of a PostgreSQL binary composite value.
pub fn write_composite_field<T: postgres_types::ToSql>(
    value: &T,
    ty: &postgres_types::Type,
    out: &mut bytes::BytesMut,
) -> Result<(), std::boxed::Box<dyn std::error::Error + Sync + Send>> {
    out.extend_from_slice(&ty.oid().to_be_bytes());
    let len_pos = out.len();
    out.extend_from_slice(&[0u8; 4]);
    let is_null = value.to_sql(ty, out)?;
    let len: i32 = match is_null {
        postgres_types::IsNull::Yes => -1,
        postgres_types::IsNull::No => i32::try_from(out.len() - len_pos - 4)?,
    };
    out[len_pos..len_pos + 4].copy_from_slice(&len.to_be_bytes());
    Ok(())
}
