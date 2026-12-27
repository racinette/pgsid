//! The base types nothing is known of here beside their names, which are those of extensions and a few of the
//! server's own: one implementation for every such type, of which generated code makes each type's own.

use std::fmt;

use bytes::BytesMut;
use postgres_types::{IsNull, Kind, Type};

/// What a value of such a type holds: the bytes the server sent for it, which are sent back as they are.
#[doc(hidden)]
#[derive(Clone, PartialEq, Eq)]
pub struct Held(Box<[u8]>);

impl Held {
    pub fn received(raw: &[u8]) -> Self {
        Self(raw.into())
    }
    pub fn bytes(&self) -> &[u8] {
        &self.0
    }
    pub fn send(&self, out: &mut BytesMut) -> IsNull {
        out.extend_from_slice(&self.0);
        IsNull::No
    }
}
/// The bytes, as a bytea is written.
impl fmt::Debug for Held {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("\\x")?;
        self.0.iter().try_for_each(|byte| write!(formatter, "{byte:02x}"))
    }
}

/// Whether a type is the one of a schema and a name.
#[doc(hidden)]
pub fn accepts(ty: &Type, schema: &str, name: &str) -> bool {
    (ty.schema(), ty.name()) == (schema, name) && matches!(ty.kind(), Kind::Simple)
}

/// What the type of a base type nothing is known of is beside the struct that holds a value, for generated
/// code: `external_type!(Ltree, "public", "ltree", ',')`, where the character separates two values in the text
/// of an array.
#[doc(hidden)]
#[macro_export]
macro_rules! external_type {
    ($type:ident, $schema:literal, $name:literal, $delimiter:literal) => {
        impl $type {
            /// The bytes the server sent for the value, which is the type's own binary form.
            pub fn as_bytes(&self) -> &[u8] {
                self.0.bytes()
            }
            /// Whether the server sent the same bytes for both. It is not the type's own equality, which may hold of
            /// two values of other bytes: only the server has that.
            pub fn is_identical(&self, other: &Self) -> bool {
                self.0 == other.0
            }
        }
        impl<'a> $crate::array::postgres_types::FromSql<'a> for $type {
            fn from_sql(
                _: &$crate::array::postgres_types::Type,
                raw: &'a [u8],
            ) -> ::core::result::Result<Self, $crate::array::BoxError> {
                ::core::result::Result::Ok(Self($crate::external::Held::received(raw)))
            }
            fn accepts(ty: &$crate::array::postgres_types::Type) -> bool {
                $crate::external::accepts(ty, $schema, $name)
            }
        }
        impl $crate::array::postgres_types::ToSql for $type {
            fn to_sql(
                &self,
                _: &$crate::array::postgres_types::Type,
                out: &mut $crate::array::bytes::BytesMut,
            ) -> ::core::result::Result<$crate::array::postgres_types::IsNull, $crate::array::BoxError> {
                ::core::result::Result::Ok(self.0.send(out))
            }
            fn accepts(ty: &$crate::array::postgres_types::Type) -> bool {
                $crate::external::accepts(ty, $schema, $name)
            }
            fn to_sql_checked(
                &self,
                ty: &$crate::array::postgres_types::Type,
                out: &mut $crate::array::bytes::BytesMut,
            ) -> ::core::result::Result<$crate::array::postgres_types::IsNull, $crate::array::BoxError> {
                $crate::array::write_checked(self, ty, out)
            }
        }
        impl $crate::PlainElement for $type {}
        impl $crate::Element for $type {
            const DELIMITER: char = $delimiter;
            fn element_text(&self) -> ::std::string::String {
                ::std::format!("{:?}", self.0)
            }
            fn is_identical_element(&self, other: &Self) -> bool {
                self.is_identical(other)
            }
        }
    };
}

macro_rules! builtin {
    ($($(#[$doc:meta])* $type:ident $name:literal)*) => {
        $($(#[$doc])*
        ///
        /// Nothing is known of the type here: a value is one the server sent, and none is made of a text.
        #[derive(Clone, Debug)]
        pub struct $type(Held);
        external_type!($type, "pg_catalog", $name, ',');)*
    };
}
builtin! {
    /// A PostgreSQL pg_node_tree, the server's own form of an expression.
    ///
    /// Whether two are equal is for the server to say, so there is no equality here:
    ///
    /// ```compile_fail
    /// fn equal(left: pgsid::PgNodeTree, right: pgsid::PgNodeTree) -> bool { left == right }
    /// ```
    PgNodeTree "pg_node_tree"
    /// A PostgreSQL pg_ndistinct, statistics of columns taken together.
    PgNdistinct "pg_ndistinct"
    /// A PostgreSQL pg_dependencies, statistics of columns taken together.
    PgDependencies "pg_dependencies"
    /// A PostgreSQL pg_mcv_list, statistics of columns taken together.
    PgMcvList "pg_mcv_list"
    /// A PostgreSQL pg_brin_bloom_summary, what an index holds of a range of pages.
    PgBrinBloomSummary "pg_brin_bloom_summary"
    /// A PostgreSQL pg_brin_minmax_multi_summary, what an index holds of a range of pages.
    PgBrinMinmaxMultiSummary "pg_brin_minmax_multi_summary"
    /// A PostgreSQL gtsvector, the key of an index over text search vectors, of which the server sends none in
    /// its binary form.
    Gtsvector "gtsvector"
}
