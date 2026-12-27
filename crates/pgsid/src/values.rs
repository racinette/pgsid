mod aclitem;
#[doc(hidden)]
pub mod array;
mod bits;
mod check;
mod client;
mod clock;
mod collation;
#[doc(hidden)]
pub mod composite;
mod connection;
mod date;
#[doc(hidden)]
pub mod domain;
#[doc(hidden)]
pub mod element;
#[doc(hidden)]
pub mod enumeration;
mod error;
mod expression;
#[doc(hidden)]
pub mod external;
mod geometry;
mod held;
mod identifiers;
mod internal_char;
mod interval;
mod json;
mod json_numbers;
mod jsonpath;
#[doc(hidden)]
pub mod literal_set;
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
pub use check::{domain_checks_decided, validate_checks, validate_domain_checks, validate_routed_checks, CheckError, CheckEvaluation, CheckFailure, CheckValue, SqlError};
pub use client::{AsClient, Client, Resolved, ToStatement, Transact, TypeCache};
pub use clock::{Time, TimeFields, Timetz, TimetzFields};
pub use collation::Collation;
pub use composite::{Composite, EqualComposite};
pub use connection::{ConnectError, SettingContradiction, SettingGap};
pub use date::Date;
pub use element::{Element, EqualElement, OrderedElement, ParsedElement, PlainElement, PrintedElement, TextElement};
pub use error::{filled_when, given_parameter, read_domain_parameter, refuse_domain_null, ParameterReading, QueryError};
pub use expression::ExpressionError;
pub use external::{
    Gtsvector, PgBrinBloomSummary, PgBrinMinmaxMultiSummary, PgDependencies, PgMcvList,
    PgNdistinct, PgNodeTree,
};
pub use geometry::{Box, Circle, Line, Lseg, Path, Point, Polygon};
pub use identifiers::{Cid, Oid, Xid, Xid8};
pub use internal_char::Char;
pub use interval::{Interval, IntervalFields, IntervalParts};
#[doc(hidden)]
pub use json::Document;
pub use json::{Json, JsonError, Jsonb};
pub use jsonpath::Jsonpath;
pub use literal_set::FromServer;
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
pub use settings::{ArrayNulls, ByteaOutput, ClientEncoding, DateStyle, DateStyleFormat, DateStyleOrder, DefaultCollation, DefaultCtype, ExtraFloatDigits, IdentifierInput, IntervalStyle, LongBits, MathLibrary, MaxIdentifierBytes, MoneyFractionDigits, MoneyLocale, NativeByteOrder, NumericLocale, QuoteAllIdentifiers, RegexCharacterProfile, ServerEncoding, ServerVersion, SettingError, Settings, TimeLocale, TimeZone, TimeZoneAbbreviations, Trigonometry, XmlBinary, XmlOption, XpathPowerOfTenBits, XpathRecursionLimit};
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

/// The type a domain is declared over, which its type reads and writes; any other type itself.
pub fn domain_base(ty: &postgres_types::Type) -> &postgres_types::Type {
    match ty.kind() {
        postgres_types::Kind::Domain(base) => base,
        _ => ty,
    }
}
