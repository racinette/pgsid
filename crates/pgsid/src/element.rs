//! What a container does with the values in it, by their type: an array reads, prints and compares each
//! element through these, a range each bound and a composite each field.

use std::borrow::Cow;
use std::cmp::Ordering;

use postgres_types::{Kind, Type};

use super::array::BoxError;
use super::check::{refusal, CheckEvaluation, CheckFailure, CheckValue};
use super::composite::FieldType;
use super::evaluator::{checkruntime as runtime, pg_catalog as operations};
use super::held::checked_text;
use super::server_encoding::CarriesSettings;
use super::settings::XmlOption;
use super::{setting_arguments, text_arguments, text_values, unanswered, unwrap, wrap};
use super::{
    Aclitem, Bit, Box as PgBox, Char, Cid, Cidr, Circle, Collation, Date, Inet, Int2vector, Interval, Json, Jsonb, Jsonpath,
    Line, Lseg, Macaddr, Macaddr8, Money, Numeric, Oid, Oidvector, Path, PgLsn, PgSnapshot, Point, Polygon,
    Refcursor, Regclass, Regcollation, Regconfig, Regdictionary, Regnamespace, Regoper, Regoperator, Regproc, Regprocedure,
    Regrole, Regtype, Settings, SqlError, Tid, Time, Timestamp, Timestamptz, Timetz, Tsquery, Tsvector, TxidSnapshot, Uuid,
    ServerEncoding, Varbit, Xid, Xid8, Xml,
};

/// The text types, whose values are all strings.
#[doc(hidden)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TextKind {
    Text,
    Varchar,
    Bpchar,
    Name,
}
impl TextKind {
    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Text => "text[]",
            Self::Varchar => "varchar[]",
            Self::Bpchar => "bpchar[]",
            Self::Name => "name[]",
        }
    }
    pub(crate) fn default_collation(self) -> Collation {
        match self {
            Self::Name => Collation::C,
            _ => Collation::DEFAULT,
        }
    }
}
// The text type an element type is, or is a domain over.
pub(crate) fn kind_of(ty: &Type) -> TextKind {
    match ty.kind() {
        Kind::Domain(base) => kind_of(base),
        _ => match *ty {
            Type::VARCHAR => TextKind::Varchar,
            Type::BPCHAR => TextKind::Bpchar,
            Type::NAME => TextKind::Name,
            _ => TextKind::Text,
        },
    }
}
// A name cut to the server's limit on an identifier's bytes, where it is longer.
#[track_caller]
pub(crate) fn name_cut(settings: &Settings, value: &str) -> Option<String> {
    let cut = text_values::identifier(settings, value);
    (cut != value).then_some(cut)
}

/// How two elements of text are compared: the function of the server that compares them, whether the
/// spaces that end them count for nothing, and the collation.
#[doc(hidden)]
#[derive(Clone, Copy)]
pub struct Compared<'a> {
    pub(crate) function: &'a str,
    pub(crate) padded: bool,
    pub(crate) collation: &'a Collation,
}

/// A type an array has elements of. Every type pgsid has a value of is one, those it generates for a
/// project among them.
pub trait Element: Sized {
    /// What separates two elements in the text of an array of the type.
    #[doc(hidden)]
    const DELIMITER: char = ',';
    /// Whether an element carries a part of the settings of its server.
    #[doc(hidden)]
    const CARRIES: bool = false;
    /// The canonical text of an element, which no setting of a session changes, and the bytes of one that has
    /// none.
    #[doc(hidden)]
    fn element_text(&self) -> String;
    #[doc(hidden)]
    fn is_identical_element(&self, other: &Self) -> bool;
    /// The server's error refusing a NULL element, where the type is a domain that has one.
    #[doc(hidden)]
    #[track_caller]
    fn null_refusal(_: &Settings) -> Option<SqlError> {
        None
    }
    #[doc(hidden)]
    fn carry(&mut self, _: &Settings) {}
    /// The text type the type is, or is a domain over, and the collation its values have where none is
    /// given.
    #[doc(hidden)]
    fn own_text() -> Option<(TextKind, Collation)> {
        None
    }
    /// Gives a value of text a shorter string, as a name the server cuts has.
    #[doc(hidden)]
    fn cut(&mut self, _: String) {}
    /// Makes of a value what the server makes of one it reads for a field of a composite: text its encoding
    /// holds, a name cut, and the value under the field's type modifier.
    #[doc(hidden)]
    #[track_caller]
    fn hold(&mut self, field: &FieldType, settings: &Settings) -> Result<(), SqlError> {
        let kind = field.collated().map_or(TextKind::Text, |(kind, _)| *kind);
        if Self::own_text().is_some() {
            checked_text(kind.name(), settings, kind, self)?;
        }
        if field.modifier() < 0 {
            return Ok(());
        }
        self.modify(kind, field.modifier(), settings)
    }
    /// Applies a type modifier, as the server does to a parameter of a type that has one.
    #[doc(hidden)]
    #[track_caller]
    fn modify(&mut self, _: TextKind, _: i32, _: &Settings) -> Result<(), SqlError> {
        Ok(())
    }
    /// Gives an array of text the collation of the field that holds it.
    #[doc(hidden)]
    fn under_collation(&mut self, _: &Collation) {}
    /// An error where the type on the server holds a composite of other fields than the generated type's.
    #[doc(hidden)]
    fn readable(_: &Type) -> Result<(), BoxError> {
        Ok(())
    }
    /// Whether the server may send a value the type does not hold, such as a label an enum was given since
    /// its code was generated. A container of the type then reads its values as it arrives.
    #[doc(hidden)]
    fn may_refuse() -> bool {
        false
    }
}
/// An element type whose values have a text here, so that what holds them is printed and serialized: each but
/// one that pgsid knows nothing of.
///
/// ```compile_fail
/// fn printed(trees: pgsid::PgArray<pgsid::PgNodeTree, 1>) -> String { trees.to_string() }
/// ```
pub trait PrintedElement: Element {}
/// An element type whose arrays are made without settings: each but text.
pub trait PlainElement: Element {}
/// An element type of text, whose arrays carry its elements' encoding and collation.
pub trait TextElement: Element {
    /// The text type a domain is over, and its collation: none for a string, which is of any.
    #[doc(hidden)]
    fn declared_text() -> Option<(TextKind, Collation)>;
    #[doc(hidden)]
    fn string(&self) -> Cow<'_, str>;
}
/// An element type with PostgreSQL's equality.
pub trait EqualElement: Element {
    #[doc(hidden)]
    fn equals_element(&self, other: &Self, under: Option<Compared<'_>>) -> bool;
    /// A string two elements share exactly when they are equal.
    #[doc(hidden)]
    fn element_key(&self, under: Option<Compared<'_>>) -> String;
}
/// An element type with PostgreSQL's order.
pub trait OrderedElement: EqualElement {
    #[doc(hidden)]
    fn compare_element(&self, other: &Self, under: Option<Compared<'_>>) -> Ordering;
}
/// An element type whose text is read here as the server reads it.
pub trait ParsedElement: PrintedElement {
    #[doc(hidden)]
    fn parse_element(settings: &Settings, text: &str) -> Result<Self, SqlError>;
    /// Reads text as the base type of `domain`, whose constraints have those of any domain beneath it.
    #[doc(hidden)]
    fn parse_beneath(settings: &Settings, text: &str, _: &'static str) -> Result<Self, SqlError> {
        Self::parse_element(settings, text)
    }
}

// The value the evaluator read of an element's text, or its refusal. A text it leaves undecided panics,
// naming the settings its reading turns on that are absent.
macro_rules! read {
    ($name:literal, $kind:ident, $settings:expr, $turns_on:expr, $read:expr, $of:expr) => {
        match $read {
            runtime::$kind::Value(payload) => Ok($of(payload)),
            runtime::$kind::Error(error) => Err(refusal(error)),
            _ => unanswered(
                $name,
                "How the server reads the text of an element is not known.",
                &setting_arguments::absent($settings, $turns_on),
                None,
            ),
        }
    };
}

fn decided<T>(value: Option<T>) -> T {
    value.expect("the evaluator decides a comparison of two values")
}
fn order(value: runtime::Int4Value) -> Ordering {
    decided(match value {
        runtime::Int4Value::Value(order) => Some(order.cmp(&0)),
        _ => None,
    })
}
fn written(value: runtime::TextValue) -> String {
    match value {
        runtime::TextValue::Value(text) => text,
        _ => unreachable!("a value has a text"),
    }
}

macro_rules! elements {
    ($($type:ty { $($item:item)* })*) => {
        $(impl PlainElement for $type {}
        impl PrintedElement for $type {}
        impl Element for $type {
            $($item)*
        })*
    };
}
// Types whose equal values are the same, printed as they are written.
macro_rules! printed {
    ($($type:ty)*) => {
        elements! {
            $($type {
                fn element_text(&self) -> String {
                    self.to_string()
                }
                fn is_identical_element(&self, other: &Self) -> bool {
                    self == other
                }
            })*
        }
    };
}
macro_rules! identical {
    ($($type:ty)*) => {
        elements! {
            $($type {
                fn element_text(&self) -> String {
                    self.to_string()
                }
                fn is_identical_element(&self, other: &Self) -> bool {
                    self.is_identical(other)
                }
            })*
        }
    };
}
macro_rules! carrying {
    ($($type:ty)*) => {
        elements! {
            $($type {
                const CARRIES: bool = true;
                fn element_text(&self) -> String {
                    self.to_string()
                }
                fn is_identical_element(&self, other: &Self) -> bool {
                    self.is_identical(other)
                }
                fn carry(&mut self, settings: &Settings) {
                    self.carry_settings(settings);
                }
            })*
        }
    };
}
printed! {
    i16 i32 i64 Oid Xid Cid Xid8 Date Uuid Inet Cidr Macaddr Macaddr8 Money Char PgLsn Tid Int2vector
    Oidvector
}
identical! {
    Point Line Lseg Path Polygon Circle PgSnapshot TxidSnapshot Refcursor Regproc Regprocedure Regoper
    Regoperator Regclass Regtype Regconfig Regdictionary Regnamespace Regrole Regcollation
}
carrying! { Tsquery Xml Jsonpath Aclitem }
// Types a type modifier rounds, pads or refuses a value of.
macro_rules! modified {
    ($($type:ty: $same:path, $kind:ident $wrap:ident $coerce:ident($($argument:expr)?);)*) => {
        elements! {
            $($type {
                fn element_text(&self) -> String {
                    self.to_string()
                }
                fn is_identical_element(&self, other: &Self) -> bool {
                    $same(self, other)
                }
                fn modify(&mut self, _: TextKind, modifier: i32, _: &Settings) -> Result<(), SqlError> {
                    match operations::$coerce(wrap::$wrap(self), runtime::Int4Value::Value(modifier) $(, $argument)?) {
                        runtime::$kind::Value(payload) => *self = unwrap::$wrap(payload),
                        runtime::$kind::Error(error) => return Err(refusal(error)),
                        _ => unanswered(stringify!($wrap), "What the type modifier makes of the value is not known.", &[], None),
                    }
                    Ok(())
                }
            })*
        }
    };
}
modified! {
    Numeric: Numeric::is_identical, NumericValue numeric sql__pg_catalog__numeric__879l();
    Bit: PartialEq::eq, BitValue bit sql__pg_catalog__bit__eqck(runtime::BoolValue::Value(false));
    Varbit: PartialEq::eq, BitValue varbit sql__pg_catalog__varbit__7ap7(runtime::BoolValue::Value(false));
    Time: PartialEq::eq, TimeValue time sql__pg_catalog__time__bg2r();
    Timetz: PartialEq::eq, TimetzValue timetz sql__pg_catalog__timetz__7slr();
    Timestamp: PartialEq::eq, TimestampValue timestamp sql__pg_catalog__timestamp__akly();
    Timestamptz: PartialEq::eq, TimestamptzValue timestamptz sql__pg_catalog__timestamptz__uwsx();
    Interval: Interval::is_identical, IntervalValue interval sql__pg_catalog__interval__drcl();
}

elements! {
    bool {
        fn element_text(&self) -> String {
            if *self { "t" } else { "f" }.to_owned()
        }
        fn is_identical_element(&self, other: &Self) -> bool {
            self == other
        }
    }
    Vec<u8> {
        fn element_text(&self) -> String {
            let mut text = "\\x".to_owned();
            for byte in self {
                text.push_str(&format!("{byte:02x}"));
            }
            text
        }
        fn is_identical_element(&self, other: &Self) -> bool {
            self == other
        }
    }
    f32 {
        fn element_text(&self) -> String {
            written(operations::float4_output_context(wrap::float4(self), 1, true))
        }
        fn is_identical_element(&self, other: &Self) -> bool {
            self.to_bits() == other.to_bits() || self.is_nan() && other.is_nan()
        }
    }
    f64 {
        fn element_text(&self) -> String {
            written(operations::float8_output_context(wrap::float8(self), 1, true))
        }
        fn is_identical_element(&self, other: &Self) -> bool {
            self.to_bits() == other.to_bits() || self.is_nan() && other.is_nan()
        }
    }
    PgBox {
        const DELIMITER: char = ';';
        fn element_text(&self) -> String {
            self.to_string()
        }
        fn is_identical_element(&self, other: &Self) -> bool {
            self.is_identical(other)
        }
    }
    Tsvector {
        const CARRIES: bool = true;
        fn element_text(&self) -> String {
            self.to_string()
        }
        fn is_identical_element(&self, other: &Self) -> bool {
            self == other
        }
        fn carry(&mut self, settings: &Settings) {
            self.carry_settings(settings);
        }
    }
}
macro_rules! documents {
    ($($type:ident)*) => {
        $(impl<T> PlainElement for $type<T> {}
        impl<T> PrintedElement for $type<T> {}
        impl<T> Element for $type<T> {
            const CARRIES: bool = true;
            fn element_text(&self) -> String {
                self.to_string()
            }
            fn is_identical_element(&self, other: &Self) -> bool {
                self.is_identical(other)
            }
            fn carry(&mut self, settings: &Settings) {
                self.carry_settings(settings);
            }
        })*
    };
}
documents! { Json Jsonb }

impl PrintedElement for String {}
impl Element for String {
    fn element_text(&self) -> String {
        self.clone()
    }
    fn is_identical_element(&self, other: &Self) -> bool {
        self == other
    }
    fn own_text() -> Option<(TextKind, Collation)> {
        Some((TextKind::Text, Collation::DEFAULT))
    }
    fn cut(&mut self, string: String) {
        *self = string;
    }
    // The server counts characters of its encoding, which under SQL_ASCII are bytes. Those a modifier cuts are
    // spaces, so what is left of the bytes is the text of them.
    fn modify(&mut self, kind: TextKind, modifier: i32, settings: &Settings) -> Result<(), SqlError> {
        let (name, coerce): (_, fn(_, _, _) -> _) = match kind {
            TextKind::Varchar => ("varchar", operations::sql__pg_catalog__varchar__2rhn),
            TextKind::Bpchar => ("bpchar", operations::sql__pg_catalog__bpchar__2uas),
            TextKind::Text | TextKind::Name => return Ok(()),
        };
        let bytes = !self.is_ascii()
            && match settings.server_encoding {
                None => unanswered(name, "The server's encoding is not known.", &["serverEncoding"], None),
                Some(encoding) => encoding == ServerEncoding::SqlAscii,
            };
        let given = if bytes { self.bytes().map(char::from).collect() } else { std::mem::take(self) };
        match coerce(wrap::text(&given), runtime::Int4Value::Value(modifier), runtime::BoolValue::Value(false)) {
            runtime::TextValue::Value(made) if bytes => {
                let made = made.chars().map(|byte| byte as u8).collect();
                *self = String::from_utf8(made).expect("spaces alone are cut or added");
            }
            runtime::TextValue::Value(made) => *self = made,
            runtime::TextValue::Error(error) => return Err(refusal(error)),
            _ => unanswered(name, "What the type modifier makes of the value is not known.", &[], None),
        }
        Ok(())
    }
}
impl TextElement for String {
    fn declared_text() -> Option<(TextKind, Collation)> {
        None
    }
    fn string(&self) -> Cow<'_, str> {
        Cow::Borrowed(self)
    }
}

// The operators of the types whose values have them as Rust has.
macro_rules! equal {
    ($($type:ty: $key:ident;)*) => {
        $(impl EqualElement for $type {
            fn equals_element(&self, other: &Self, _: Option<Compared<'_>>) -> bool {
                self == other
            }
            fn element_key(&self, _: Option<Compared<'_>>) -> String {
                self.$key()
            }
        })*
    };
}
macro_rules! ordered {
    ($($type:ty: $key:ident;)*) => {
        equal! { $($type: $key;)* }
        $(impl OrderedElement for $type {
            fn compare_element(&self, other: &Self, _: Option<Compared<'_>>) -> Ordering {
                self.cmp(other)
            }
        })*
    };
}
equal! { Xid: to_string; Cid: to_string; Oid: to_string; Xid8: to_string; }
ordered! {
    bool: element_text; i16: to_string; i32: to_string; i64: to_string; Numeric: key; Date: key; Time: key; Timetz: key;
    Timestamp: key; Timestamptz: key; Interval: key; Inet: key; Cidr: key; Macaddr: key; Macaddr8: key;
    Bit: key; Varbit: key; Money: key; Char: to_string; PgLsn: to_string; Tid: to_string; Int2vector: to_string;
    Oidvector: to_string; Tsvector: key;
}
impl OrderedElement for Oid {
    fn compare_element(&self, other: &Self, _: Option<Compared<'_>>) -> Ordering {
        self.to_u32().cmp(&other.to_u32())
    }
}
impl OrderedElement for Xid8 {
    fn compare_element(&self, other: &Self, _: Option<Compared<'_>>) -> Ordering {
        self.to_u64().cmp(&other.to_u64())
    }
}
impl<T> EqualElement for Jsonb<T> {
    fn equals_element(&self, other: &Self, _: Option<Compared<'_>>) -> bool {
        self == other
    }
    fn element_key(&self, _: Option<Compared<'_>>) -> String {
        self.key()
    }
}
// The types the evaluator compares by a function of the server.
macro_rules! compared {
    ($($type:ty: $wrap:ident $compare:ident($($argument:expr),*), |$value:ident| $key:expr;)*) => {
        $(impl EqualElement for $type {
            fn equals_element(&self, other: &Self, under: Option<Compared<'_>>) -> bool {
                self.compare_element(other, under).is_eq()
            }
            fn element_key(&self, _: Option<Compared<'_>>) -> String {
                let $value = self;
                $key
            }
        }
        impl OrderedElement for $type {
            fn compare_element(&self, other: &Self, _: Option<Compared<'_>>) -> Ordering {
                order(operations::$compare(wrap::$wrap(self), wrap::$wrap(other), $($argument),*))
            }
        })*
    };
}
compared! {
    Vec<u8>: bytea sql__pg_catalog__byteacmp__2x4q(false, true), |value| value.element_text();
    Uuid: uuid sql__pg_catalog__uuid_cmp__6t9k(true), |value| value.to_string();
    // The two zeros are equal.
    f32: float4 sql__pg_catalog__btfloat4cmp__yfof(), |value| if *value == 0.0 { 0.0f32 } else { *value }.element_text();
    f64: float8 sql__pg_catalog__btfloat8cmp__adn1(), |value| if *value == 0.0 { 0.0f64 } else { *value }.element_text();
}

fn padded(under: Option<Compared<'_>>) -> bool {
    under.is_some_and(|under| under.padded)
}
/// A string whose array is `bpchar[]` is compared without the spaces that end it.
impl EqualElement for String {
    fn equals_element(&self, other: &Self, under: Option<Compared<'_>>) -> bool {
        if !padded(under) {
            return self == other;
        }
        let equal = operations::sql__pg_catalog__bpchareq__npys(wrap::text(self), wrap::text(other));
        decided(match equal {
            runtime::BoolValue::Value(equal) => Some(equal),
            _ => None,
        })
    }
    fn element_key(&self, under: Option<Compared<'_>>) -> String {
        if !padded(under) {
            return self.clone();
        }
        written(operations::sql__pg_catalog__text__vc4r(wrap::text(self)))
    }
}
/// The order there is, which is the collation `C`'s, compares characters by their code points.
impl OrderedElement for String {
    fn compare_element(&self, other: &Self, under: Option<Compared<'_>>) -> Ordering {
        if let Some(under) = under {
            text_arguments::order(under.function, under.collation);
        }
        let compare = if padded(under) {
            operations::sql__pg_catalog__bpcharcmp__b8vl
        } else {
            operations::sql__pg_catalog__bttextcmp__puxw
        };
        order(compare(wrap::text(self), wrap::text(other), false, true))
    }
}

macro_rules! parsed {
    ($(|$settings:ident, $text:ident| $($type:ty)*: $parse:expr;)*) => {
        $($(impl ParsedElement for $type {
            fn parse_element($settings: &Settings, $text: &str) -> Result<Self, SqlError> {
                $parse
            }
        })*)*
    };
}
parsed! {
    |_settings, text| Numeric Date Time Timetz Timestamp Timestamptz Interval Uuid Inet Cidr Macaddr Macaddr8 Bit Varbit Point
        Line Lseg PgBox Path Polygon Circle PgLsn PgSnapshot TxidSnapshot Int2vector: Self::parse(text);
    |settings, text| Char Tid Oidvector Tsvector Tsquery Jsonpath: Self::parse(settings, text);
    |settings, text| Aclitem: Ok(Self::from_text(settings, text));
    |settings, text| Xml: match settings.xml_option {
        Some(XmlOption::Content) => Self::content(settings, text),
        Some(XmlOption::Document) => Self::document(settings, text),
        None => unanswered("xml", "Whether the text is content or a document is not known.", &["xmlOption"], None),
    };
    |_settings, text| Refcursor: Ok(Self::new(text));
    |settings, text| bool: read!("bool", BoolValue, settings, &[], operations::scalar_boolean_from_text(wrap::text(text)), unwrap::boolean);
    |settings, text| i16: read!("int2", Int8Value, settings, &[], operations::scalar_integer_from_text(wrap::text(text), 16), |value| value as i16);
    |settings, text| i32: read!("int4", Int8Value, settings, &[], operations::scalar_integer_from_text(wrap::text(text), 32), |value| value as i32);
    |settings, text| i64: read!("int8", Int8Value, settings, &[], operations::scalar_integer_from_text(wrap::text(text), 64), unwrap::int8);
    |settings, text| f32: match operations::float4_from_text(wrap::text(text)) {
        runtime::Float4Value::UnspecifiedNan => Ok(f32::NAN),
        read => read!("float4", Float4Value, settings, &[], read, unwrap::float4),
    };
    |settings, text| f64: match operations::float8_from_text(wrap::text(text)) {
        runtime::Float8Value::UnspecifiedNan => Ok(f64::NAN),
        read => read!("float8", Float8Value, settings, &[], read, unwrap::float8),
    };
    |settings, text| Vec<u8>: read!("bytea", ByteaValue, settings, &[], operations::bytea_from_text(wrap::text(text)), unwrap::bytea);
    |settings, text| Oid: read!(
        "oid", OidValue, settings, &["identifierInput"],
        operations::oid_from_text(wrap::text(text), setting_arguments::identifier_input(settings)), unwrap::oid
    );
    |settings, text| Xid: read!(
        "xid", XidValue, settings, &["identifierInput"],
        operations::xid_from_text(wrap::text(text), setting_arguments::identifier_input(settings)), unwrap::xid
    );
    |settings, text| Cid: read!(
        "cid", CidValue, settings, &["identifierInput"],
        operations::cid_from_text(wrap::text(text), setting_arguments::identifier_input(settings)), unwrap::cid
    );
    |settings, text| Xid8: read!(
        "xid8", Xid8Value, settings, &["identifierInput"],
        operations::xid8_from_text(wrap::text(text), setting_arguments::identifier_input(settings)), unwrap::xid8
    );
    |settings, text| Money: read!(
        "money", MoneyValue, settings, &["moneyLocale"],
        operations::money_from_text_context(wrap::text(text), setting_arguments::money_locale_c(settings)), Money::new
    );
    // Digits are an OID and any other text a name, which the server alone resolves.
    |settings, text| Regproc Regprocedure Regoper Regoperator Regclass Regtype Regconfig Regdictionary Regnamespace Regrole
        Regcollation: {
        let _ = settings;
        serde::Deserialize::deserialize(serde::de::value::StrDeserializer::<serde::de::value::Error>::new(text))
            .map_err(|_| unreachable!("a text is an OID or a name"))
    };
}
impl<T> ParsedElement for Json<T> {
    fn parse_element(settings: &Settings, text: &str) -> Result<Self, SqlError> {
        Self::parse(settings, text)
    }
}
impl<T> ParsedElement for Jsonb<T> {
    fn parse_element(settings: &Settings, text: &str) -> Result<Self, SqlError> {
        Self::parse(settings, text)
    }
}
impl ParsedElement for String {
    fn parse_element(settings: &Settings, text: &str) -> Result<Self, SqlError> {
        super::server_encoding::of_settings("text", settings, text)?;
        Ok(text.to_owned())
    }
}

/// What a domain answers for a NULL: that it takes one, that it refuses one as NOT NULL, which the server
/// tests first, or what its checks give.
#[doc(hidden)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DomainNull {
    Accepted,
    Refused,
    Evaluated,
}

/// What a project's enum or domain is an element through, for generated code: a domain through its
/// base type, and an enum through its label.
#[doc(hidden)]
pub trait Declared: Sized {
    type Base: Element + Clone;
    fn base(&self) -> Cow<'_, Self::Base>;
    /// The value of what the text of an element was read as. Text that is no value of an enum, or none the
    /// constraints of a domain of a few literals admit, is refused as text read as `domain` is.
    fn from_base(settings: &Settings, base: Self::Base, domain: &'static str) -> Result<Self, SqlError>;
    /// A domain's name as its refusals have it.
    fn domain_name(_: &Settings) -> &'static str {
        ""
    }
    /// What a domain answers for a NULL.
    const NULL: DomainNull = DomainNull::Accepted;
    /// Whether the server may fail as it plans a domain's checks, which it does before it reads a value.
    const PLANNED: bool = false;
    /// Whether a domain's values are those of a list, each of which its constraints take.
    const LISTED: bool = false;
    /// The results of a domain's constraints and of those of every domain it is over, in the order the server
    /// meets them.
    fn constraints(_: &Settings, _: CheckValue<&Self>) -> Vec<CheckEvaluation> {
        Vec::new()
    }
    /// The refusal of a value by those constraints. Panics where one that is undecided here comes first.
    #[track_caller]
    fn refused(&self, settings: &Settings) -> Option<SqlError> {
        if Self::LISTED {
            return None;
        }
        domain_refusal::<Self>(settings, CheckValue::Value(self))
    }
    #[track_caller]
    fn null_refused(settings: &Settings) -> Option<SqlError> {
        match Self::NULL {
            DomainNull::Accepted => None,
            DomainNull::Refused => Some(SqlError::new(
                "23502".to_owned(),
                format!("domain {} does not allow null values", Self::domain_name(settings)),
            )),
            DomainNull::Evaluated => domain_refusal::<Self>(settings, CheckValue::Null),
        }
    }
    fn carry_declared(&mut self, _: &Settings) {}
    /// Cuts the string of a domain over name. An enum's literal is one a name holds whole.
    fn cut_declared(&mut self, _: String) {}
    /// The text type a domain is over, and its collation.
    fn text() -> Option<(TextKind, Collation)> {
        None
    }
    /// The type modifier of a domain's base type, and which text type that is or is an array of.
    fn modifier() -> Option<(TextKind, i32)> {
        None
    }
    /// The array of text a domain is over.
    fn texts(&mut self) -> Option<&mut Self::Base> {
        None
    }
}
impl<D: Declared> Element for D {
    const DELIMITER: char = D::Base::DELIMITER;
    const CARRIES: bool = D::Base::CARRIES;
    fn element_text(&self) -> String {
        self.base().element_text()
    }
    fn is_identical_element(&self, other: &Self) -> bool {
        self.base().is_identical_element(&other.base())
    }
    fn null_refusal(settings: &Settings) -> Option<SqlError> {
        D::null_refused(settings)
    }
    fn carry(&mut self, settings: &Settings) {
        self.carry_declared(settings);
    }
    fn own_text() -> Option<(TextKind, Collation)> {
        D::text()
    }
    fn cut(&mut self, string: String) {
        self.cut_declared(string);
    }
    fn hold(&mut self, field: &FieldType, settings: &Settings) -> Result<(), SqlError> {
        if let Some(array) = self.texts() {
            return array.hold(field, settings);
        }
        match D::text() {
            Some((kind, _)) => checked_text(kind.name(), settings, kind, self),
            None => Ok(()),
        }
    }
    fn under_collation(&mut self, collation: &Collation) {
        if let Some(array) = self.texts() {
            array.under_collation(collation);
        }
    }
    fn readable(ty: &Type) -> Result<(), BoxError> {
        D::Base::readable(super::domain_base(ty))
    }
    fn may_refuse() -> bool {
        D::LISTED || D::Base::may_refuse()
    }
}
impl<D: Declared<Base: PlainElement>> PlainElement for D {}
impl<D: Declared<Base: PrintedElement>> PrintedElement for D {}
impl<D: Declared<Base: TextElement>> TextElement for D {
    fn declared_text() -> Option<(TextKind, Collation)> {
        D::text()
    }
    fn string(&self) -> Cow<'_, str> {
        match self.base() {
            Cow::Borrowed(base) => base.string(),
            Cow::Owned(base) => Cow::Owned(base.string().into_owned()),
        }
    }
}
impl<D: Declared<Base: EqualElement>> EqualElement for D {
    fn equals_element(&self, other: &Self, under: Option<Compared<'_>>) -> bool {
        self.base().equals_element(&other.base(), under)
    }
    fn element_key(&self, under: Option<Compared<'_>>) -> String {
        self.base().element_key(under)
    }
}
impl<D: Declared<Base: OrderedElement>> OrderedElement for D {
    fn compare_element(&self, other: &Self, under: Option<Compared<'_>>) -> Ordering {
        self.base().compare_element(&other.base(), under)
    }
}
impl<D: Declared<Base: ParsedElement>> ParsedElement for D {
    fn parse_element(settings: &Settings, text: &str) -> Result<Self, SqlError> {
        let value = Self::parse_beneath(settings, text, D::domain_name(settings))
            .map_err(|error| planning_failure::<D>(settings).unwrap_or(error))?;
        value.refused(settings).map_or(Ok(value), Err)
    }
    fn parse_beneath(settings: &Settings, text: &str, domain: &'static str) -> Result<Self, SqlError> {
        let mut base = D::Base::parse_beneath(settings, text, domain)?;
        if let Some((kind, modifier)) = D::modifier() {
            base.modify(kind, modifier, settings)?;
        }
        if let Some((TextKind::Name, _)) = D::text() {
            checked_text(TextKind::Name.name(), settings, TextKind::Name, &mut base)?;
        }
        D::from_base(settings, base, domain)
    }
}

/// The value a domain's type holds, of the type the domain is over.
#[doc(hidden)]
pub fn beneath<D: std::ops::Deref<Target: Sized>>(value: &D) -> &D::Target {
    value
}

// A part of a composite or a bound of a range as either is printed, in quotes where one of `special` or
// a space is in it.
pub(crate) fn part(text: String, special: &[char]) -> String {
    let needed = text.is_empty()
        || text.contains(|character: char| {
            matches!(character, '"' | '\\' | '(' | ')' | ',' | ' ' | '\t' | '\n' | '\r' | '\x0b' | '\x0c')
                || special.contains(&character)
        });
    if !needed {
        return text;
    }
    format!("\"{}\"", text.replace('\\', "\\\\").replace('"', "\"\""))
}

pub(crate) fn identical_fields<T: Element>(left: &Option<T>, right: &Option<T>) -> bool {
    match (left, right) {
        (Some(left), Some(right)) => left.is_identical_element(right),
        _ => left.is_none() && right.is_none(),
    }
}

// The error a domain's constraints refuse a value with. Panics where one that is undecided here comes first.
#[track_caller]
fn domain_refusal<D: Declared>(settings: &Settings, value: CheckValue<&D>) -> Option<SqlError> {
    refusal_among(D::domain_name(settings), D::constraints(settings, value))
}

/// The server's refusal of a value that a constraint of a domain does not hold for.
pub(crate) fn violation(domain: &str, constraint: &str) -> SqlError {
    SqlError::new(
        "23514".to_owned(),
        format!("value for domain {domain} violates check constraint \"{constraint}\""),
    )
}

/// The first refusal among the results of a domain's constraints. Panics where one that is undecided comes first.
#[track_caller]
pub(crate) fn refusal_among(domain: &str, evaluations: Vec<CheckEvaluation>) -> Option<SqlError> {
    for CheckEvaluation { owner, constraint, result, column, .. } in evaluations {
        let undecided = |reason: &str, waits: &[&str]| {
            let what = match column {
                Some(_) => owner.to_owned(),
                None => format!("the check \"{constraint}\" of {owner}"),
            };
            unanswered(&what, reason, waits, None)
        };
        match result {
            Ok(Some(false)) => {
                return Some(violation(domain, constraint));
            }
            Err(CheckFailure::Sql(error)) => return Some(error),
            Err(CheckFailure::Database { waits, reason }) => {
                undecided(&reason, &waits.iter().map(String::as_str).collect::<Vec<_>>())
            }
            Err(CheckFailure::Unsupported { reason }) => undecided(&reason, &[]),
            Ok(_) => {}
        }
    }
    None
}

// The error the server raises planning a domain's checks, which it does before it reads a text that is no
// value of the type beneath the domain.
pub(crate) fn planning_failure<D: Declared>(settings: &Settings) -> Option<SqlError> {
    if !D::PLANNED {
        return None;
    }
    D::constraints(settings, CheckValue::Omitted).into_iter().find_map(|evaluation| match evaluation.result {
        Err(CheckFailure::Sql(error)) => Some(error),
        _ => None,
    })
}
