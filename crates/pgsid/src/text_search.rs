//! PostgreSQL's text search types. A value read from a row keeps the bytes the server sent, and its
//! lexemes are read from them once something first needs them.

use std::cmp::Ordering;
use std::error::Error;
use std::fmt;
use std::hash::{Hash, Hasher};
use std::sync::OnceLock;

use bytes::{BufMut, BytesMut};
use postgres_types::{to_sql_checked, FromSql, IsNull, ToSql, Type};

use super::evaluator::{checkruntime as runtime, pg_catalog as operations};
use super::server_encoding::{carry, of_settings, same, undecided, utf8, CarriesSettings};
use super::temporal::accepts_base;
use super::{unanswered, ServerEncoding, Settings, SqlError};

type BoxError = Box<dyn Error + Sync + Send>;

// A value as it is held: the bytes the server sent, the payload, or both once the payload is read.
#[derive(Clone)]
struct Held<Payload> {
    encoding: Option<ServerEncoding>,
    sent: Option<Vec<u8>>,
    payload: OnceLock<Payload>,
}

macro_rules! carries_settings {
    ($($type:ident)*) => {
        $(impl CarriesSettings for $type {
            fn carry_settings(&mut self, settings: &Settings) {
                carry(&mut self.held.encoding, settings);
            }
        })*
    };
}
carries_settings!(Tsvector Tsquery);

// What the evaluator made of the bytes the server sent.
enum Read<Payload> {
    Value(Payload),
    Undecided,
    Malformed,
}

impl<Payload: Clone> Held<Payload> {
    fn sent(raw: &[u8]) -> Self {
        Self { encoding: None, sent: Some(raw.to_vec()), payload: OnceLock::new() }
    }
    fn made(encoding: Option<ServerEncoding>, payload: Payload) -> Self {
        Self { encoding, sent: None, payload: OnceLock::from(payload) }
    }
    // The payload, which `read` makes at the first call of the bytes and whether the server's
    // encoding is UTF8.
    #[track_caller]
    fn payload(&self, name: &str, read: impl FnOnce(runtime::ByteaValue, bool) -> Read<Payload>) -> &Payload {
        self.decided(name, read).unwrap_or_else(|| undecided(name, self.encoding))
    }
    // The payload, or none where the server's encoding decides it and is not UTF8.
    #[track_caller]
    fn decided(&self, name: &str, read: impl FnOnce(runtime::ByteaValue, bool) -> Read<Payload>) -> Option<&Payload> {
        if let (None, Some(bytes)) = (self.payload.get(), &self.sent) {
            match read(runtime::ByteaValue::Value(bytes.clone()), utf8(self.encoding)) {
                Read::Value(payload) => drop(self.payload.set(payload)),
                Read::Undecided => return None,
                Read::Malformed => malformed(name),
            }
        }
        Some(self.known())
    }
    fn known(&self) -> &Payload {
        self.payload.get().expect("a value without its bytes has its payload")
    }
    // The text of the bytes, which needs no payload, or of the payload where there are no bytes.
    #[track_caller]
    fn text(
        &self,
        name: &str,
        of_bytes: impl FnOnce(runtime::ByteaValue) -> runtime::TextValue,
        of_payload: impl FnOnce(Payload) -> runtime::TextValue,
    ) -> String {
        let text = match &self.sent {
            Some(bytes) => of_bytes(runtime::ByteaValue::Value(bytes.clone())),
            None => of_payload(self.known().clone()),
        };
        match text {
            runtime::TextValue::Value(text) => text,
            _ => malformed(name),
        }
    }
    fn send(
        &self,
        out: &mut BytesMut,
        of_payload: impl FnOnce(Payload) -> runtime::ByteaValue,
    ) -> Result<IsNull, BoxError> {
        match &self.sent {
            Some(bytes) => out.put_slice(bytes),
            None => match of_payload(self.known().clone()) {
                runtime::ByteaValue::Value(bytes) => out.put_slice(&bytes),
                _ => return Err("the text search value has no binary form".into()),
            },
        }
        Ok(IsNull::No)
    }
}

fn read_vector(bytes: runtime::ByteaValue, utf8: bool) -> Read<runtime::TsvectorPayload> {
    match operations::sql__pg_catalog__tsvectorrecv__c6pt(bytes, true, utf8, true) {
        runtime::TsvectorValue::Value(payload) => Read::Value(payload),
        runtime::TsvectorValue::Unknown => Read::Undecided,
        _ => Read::Malformed,
    }
}
fn read_query(bytes: runtime::ByteaValue, utf8: bool) -> Read<runtime::TsqueryPayload> {
    match operations::sql__pg_catalog__tsqueryrecv__ryrp(bytes, true, utf8, true) {
        runtime::TsqueryValue::Value(payload) => Read::Value(payload),
        runtime::TsqueryValue::Unknown => Read::Undecided,
        _ => Read::Malformed,
    }
}

// Whether a payload is the one the server of the settings holds. A payload beyond ASCII is that of a
// UTF8 server.
fn held_in(settings: &Settings, ascii: impl FnOnce() -> bool) -> bool {
    settings.server_encoding.is_none() || utf8(settings.server_encoding) || ascii()
}

#[track_caller]
fn malformed(name: &str) -> ! {
    panic!("pgsid: the server sent an invalid {name}")
}

// Why the evaluator left a text undecided: the server's encoding where it decides the text under UTF8,
// else a number past 32 bits.
#[track_caller]
fn undecided_text(name: &str, encoding: ServerEncoding, decided_under_utf8: bool) -> ! {
    if decided_under_utf8 {
        undecided(name, Some(encoding))
    }
    unanswered(name, "The server's C library decides how a position past 32 bits is read.", &[], None)
}

/// A weight of a position in a [`Tsvector`], or of a term of a [`Tsquery`]. `D` is the one a position
/// has where none is written.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TsWeight {
    A,
    B,
    C,
    D,
}

impl fmt::Display for TsWeight {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Debug::fmt(self, formatter)
    }
}

/// A PostgreSQL tsvector: its distinct lexemes in the server's order, each with the positions it has
/// in the document. [`Tsvector::parse`] makes one of text in the type's own syntax, which normalises
/// no word: `to_tsvector` does, with a configuration only the server has.
///
/// Equality and order are the server's: the order puts a vector that takes less storage first, so it
/// is not alphabetical. The two panic where they need the server's encoding, as [`Tsvector::lexemes`]
/// does.
///
/// Its parts are private:
///
/// ```compile_fail
/// fn text(value: pgsid::Tsvector) -> String { value.0 }
/// ```
#[derive(Clone)]
pub struct Tsvector {
    held: Held<runtime::TsvectorPayload>,
    lexemes: OnceLock<Vec<TsvectorLexeme>>,
}

/// A lexeme of a [`Tsvector`] and its positions.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct TsvectorLexeme {
    text: String,
    positions: Vec<TsvectorPosition>,
}

/// A position of a lexeme in the document, with its weight.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct TsvectorPosition {
    position: u16,
    weight: TsWeight,
}

impl TsvectorLexeme {
    pub fn text(&self) -> &str {
        &self.text
    }
    /// The positions, ascending; none where the lexeme has none.
    pub fn positions(&self) -> &[TsvectorPosition] {
        &self.positions
    }
}

impl TsvectorPosition {
    /// The position, up to 16383, which stands for every later one.
    pub const fn position(self) -> u16 {
        self.position
    }
    pub const fn weight(self) -> TsWeight {
        self.weight
    }
}

impl Tsvector {
    /// The vector of a text, read as `tsvector` input reads it: lexemes separated by spaces, in quotes
    /// where they need them, each with its positions after a colon, such as `'fat cat':1,2A rat:3`.
    ///
    /// What the server refuses is refused with its error. Panics where the settings do not have the
    /// server's encoding, and where a lexeme beyond ASCII is read under one other than `UTF8`.
    #[track_caller]
    pub fn parse(settings: &Settings, value: &str) -> Result<Self, SqlError> {
        let encoding = of_settings("tsvector", settings, value)?;
        let read = |encoding| operations::tsvector_from_text_context(runtime::make_text_value(value), utf8(encoding));
        match read(Some(encoding)) {
            runtime::TsvectorValue::Value(payload) => Ok(Self { held: Held::made(Some(encoding), payload), lexemes: OnceLock::new() }),
            runtime::TsvectorValue::Error(error) => Err(crate::check::refusal(error)),
            _ => undecided_text(
                "tsvector",
                encoding,
                matches!(read(Some(ServerEncoding::Utf8)), runtime::TsvectorValue::Value(_) | runtime::TsvectorValue::Error(_)),
            ),
        }
    }

    /// The lexemes in the server's order: a shorter one before a longer one it begins, and otherwise
    /// by their characters. Panics as [`Tsvector::parse`] does where the value was read from a row and
    /// holds a lexeme beyond ASCII.
    #[track_caller]
    pub fn lexemes(&self) -> &[TsvectorLexeme] {
        let payload = self.payload();
        self.lexemes.get_or_init(|| {
            let positions = |positions: &[runtime::TsvectorPosition]| {
                let weights = [TsWeight::D, TsWeight::C, TsWeight::B, TsWeight::A];
                positions
                    .iter()
                    .map(|item| TsvectorPosition { position: item.position as u16, weight: weights[item.weight as usize] })
                    .collect()
            };
            let lexemes = payload.lexemes.iter();
            lexemes.map(|item| TsvectorLexeme { text: item.text.clone(), positions: positions(&item.positions) }).collect()
        })
    }

    /// How many lexemes the vector has.
    #[track_caller]
    pub fn len(&self) -> usize {
        self.payload().lexemes.len()
    }

    #[track_caller]
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// A text two vectors share exactly when they are equal: the server's text.
    #[track_caller]
    pub fn key(&self) -> String {
        self.payload();
        self.to_string()
    }

    #[track_caller]
    pub(crate) fn payload(&self) -> &runtime::TsvectorPayload {
        self.held.payload("tsvector", read_vector)
    }
    // The payload as a server whose encoding the settings give holds the value, or none where the
    // evaluator does not hold its text in the encoding of that server or of the value's own.
    #[track_caller]
    pub(crate) fn payload_in(&self, settings: &Settings) -> Option<&runtime::TsvectorPayload> {
        let payload = self.held.decided("tsvector", read_vector)?;
        held_in(settings, || payload.lexemes.iter().all(|lexeme| lexeme.text.is_ascii())).then_some(payload)
    }
    // The value of a payload the evaluator made, which holds text beyond ASCII only of a UTF8 server.
    pub(crate) fn of_payload(payload: runtime::TsvectorPayload) -> Self {
        Self { held: Held::made(None, payload), lexemes: OnceLock::new() }
    }
    #[track_caller]
    fn value(&self) -> runtime::TsvectorValue {
        runtime::TsvectorValue::Value(self.payload().clone())
    }
}

/// The server's text, which needs no encoding: `'cat':3 'fat':2,4A`.
impl fmt::Display for Tsvector {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let text = self.held.text("tsvector", operations::tsvector_sent_to_text, |payload| {
            operations::tsvector_to_text(runtime::TsvectorValue::Value(payload))
        });
        formatter.write_str(&text)
    }
}

impl fmt::Debug for Tsvector {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "Tsvector({self})")
    }
}

impl PartialEq for Tsvector {
    #[track_caller]
    fn eq(&self, other: &Self) -> bool {
        self.cmp(other).is_eq()
    }
}
impl Eq for Tsvector {}
impl PartialOrd for Tsvector {
    #[track_caller]
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}
impl Ord for Tsvector {
    #[track_caller]
    fn cmp(&self, other: &Self) -> Ordering {
        same("tsvector_cmp", self.held.encoding, other.held.encoding);
        match operations::tsvector_order(self.value(), other.value()) {
            runtime::Int4Value::Value(order) => order.cmp(&0),
            _ => unreachable!("two vectors have an order"),
        }
    }
}
impl Hash for Tsvector {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.key().hash(state);
    }
}

/// A PostgreSQL tsquery: a tree of terms, joined by the operators of its text. [`Tsquery::parse`]
/// makes one of text in the type's own syntax, which normalises no word: `to_tsquery` does, with a
/// configuration only the server has.
///
/// There is no `==`: the server's calls two queries equal that differ in a term's weights or prefix
/// mark. [`Tsquery::is_identical`] tells them apart.
///
/// ```compile_fail
/// fn equal(left: pgsid::Tsquery, right: pgsid::Tsquery) -> bool { left == right }
/// ```
#[derive(Clone)]
pub struct Tsquery {
    held: Held<runtime::TsqueryPayload>,
}

/// A node of a [`Tsquery`]'s tree: a term, or an operator with its operands.
#[derive(Debug, Clone)]
pub enum TsqueryNode<'a> {
    /// A lexeme, matched at any weight where `weights` is empty, and by its beginning where `prefix`
    /// is set.
    Term { text: &'a str, weights: Vec<TsWeight>, prefix: bool },
    /// `!`
    Not(TsqueryOperand<'a>),
    /// `&`
    And(TsqueryOperand<'a>, TsqueryOperand<'a>),
    /// `|`
    Or(TsqueryOperand<'a>, TsqueryOperand<'a>),
    /// `<->`, which is a distance of 1, or `<N>`.
    Phrase { left: TsqueryOperand<'a>, right: TsqueryOperand<'a>, distance: i16 },
}

/// An operand of an operator of a [`Tsquery`], whose node [`TsqueryOperand::node`] gives.
#[derive(Clone, Copy)]
pub struct TsqueryOperand<'a> {
    tree: &'a runtime::TsqueryPayload,
    index: usize,
}

impl<'a> TsqueryOperand<'a> {
    pub fn node(self) -> TsqueryNode<'a> {
        let node = &self.tree.nodes[self.index];
        let operand = |index| Self { tree: self.tree, index };
        let (left, right) = (operand(node.left), operand(node.right));
        match node.kind {
            0 => {
                let weights = [(8, TsWeight::A), (4, TsWeight::B), (2, TsWeight::C), (1, TsWeight::D)];
                TsqueryNode::Term {
                    text: &node.text,
                    weights: weights.into_iter().filter(|(bit, _)| node.weight & bit != 0).map(|(_, weight)| weight).collect(),
                    prefix: node.prefix,
                }
            }
            1 => TsqueryNode::Not(left),
            2 => TsqueryNode::And(left, right),
            3 => TsqueryNode::Or(left, right),
            _ => TsqueryNode::Phrase { left, right, distance: node.distance as i16 },
        }
    }
}

impl fmt::Debug for TsqueryOperand<'_> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.node().fmt(formatter)
    }
}

impl Tsquery {
    /// The query of a text, read as `tsquery` input reads it: terms joined by `&`, `|`, `!`, `<->` and
    /// `<N>`, each with its weights and prefix mark after a colon, such as `fat & (rat:AB | cat:*)`.
    /// The empty text is the empty query, which matches nothing.
    ///
    /// What the server refuses is refused with its error. Panics where the settings do not have the
    /// server's encoding, and where a term beyond ASCII is read under one other than `UTF8`.
    #[track_caller]
    pub fn parse(settings: &Settings, value: &str) -> Result<Self, SqlError> {
        let encoding = of_settings("tsquery", settings, value)?;
        match operations::tsquery_from_text_context(runtime::make_text_value(value), utf8(Some(encoding))) {
            runtime::TsqueryValue::Value(payload) => Ok(Self { held: Held::made(Some(encoding), payload) }),
            runtime::TsqueryValue::Error(error) => Err(crate::check::refusal(error)),
            _ => undecided("tsquery", Some(encoding)),
        }
    }

    /// The node the whole tree hangs from; none of the empty query. Panics as [`Tsquery::parse`] does
    /// where the value was read from a row and holds a term beyond ASCII.
    #[track_caller]
    pub fn root(&self) -> Option<TsqueryNode<'_>> {
        let tree = self.payload();
        (!tree.nodes.is_empty()).then(|| TsqueryOperand { tree, index: tree.root }.node())
    }

    /// Whether the trees are the same: the same operators over the same operands in the same order, at
    /// the same distances, and terms of the same text, weights and prefix mark. Two queries that print
    /// the same may differ: `a & (b & c)` and `(a & b) & c` do.
    #[track_caller]
    pub fn is_identical(&self, other: &Self) -> bool {
        runtime::tsquery_identical(self.payload(), other.payload())
    }

    #[track_caller]
    pub(crate) fn payload(&self) -> &runtime::TsqueryPayload {
        self.held.payload("tsquery", read_query)
    }
    // The payload, as a vector's `payload_in` has it.
    #[track_caller]
    pub(crate) fn payload_in(&self, settings: &Settings) -> Option<&runtime::TsqueryPayload> {
        let payload = self.held.decided("tsquery", read_query)?;
        held_in(settings, || payload.nodes.iter().all(|node| node.text.is_ascii())).then_some(payload)
    }
    pub(crate) fn of_payload(payload: runtime::TsqueryPayload) -> Self {
        Self { held: Held::made(None, payload) }
    }
}

/// The server's text, which needs no encoding: `'fat' & ( 'rat' | 'cat' )`.
impl fmt::Display for Tsquery {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let text = self.held.text("tsquery", operations::tsquery_sent_to_text, |payload| {
            operations::tsquery_to_text(runtime::TsqueryValue::Value(payload))
        });
        formatter.write_str(&text)
    }
}

impl fmt::Debug for Tsquery {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "Tsquery({self})")
    }
}

macro_rules! wire {
    ($type:ident, $sql:ident, $made:expr, $send:expr) => {
        impl<'a> FromSql<'a> for $type {
            fn from_sql(_: &Type, raw: &'a [u8]) -> Result<Self, BoxError> {
                let made: fn(Held<_>) -> Self = $made;
                Ok(made(Held::sent(raw)))
            }
            fn accepts(ty: &Type) -> bool {
                accepts_base(ty, &Type::$sql)
            }
        }
        impl ToSql for $type {
            fn to_sql(&self, _: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
                self.held.send(out, $send)
            }
            fn accepts(ty: &Type) -> bool {
                accepts_base(ty, &Type::$sql)
            }
            to_sql_checked!();
        }
        /// The value's text, as a string.
        impl serde::Serialize for $type {
            fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serializer.collect_str(self)
            }
        }
    };
}
wire!(Tsvector, TS_VECTOR, |held| Self { held, lexemes: OnceLock::new() }, |payload| {
    operations::sql__pg_catalog__tsvectorsend__37x7(runtime::TsvectorValue::Value(payload), true)
});
wire!(Tsquery, TSQUERY, |held| Self { held }, |payload| {
    operations::sql__pg_catalog__tsquerysend__0660(runtime::TsqueryValue::Value(payload), true)
});
