//! What the composite types and row types of a project do, told their fields by each: a generated type is a
//! struct of its fields with a constructor and an accessor of each, and is the rest through these.

use std::any::Any;
use std::cmp::Ordering;

use bytes::{BufMut, BytesMut};
use postgres_types::{FromSql, IsNull, Kind, ToSql, Type};

use super::array::{quoted, BoxError};
use super::check::refusal;
use super::element::{
    identical_fields, part, Compared, Element, EqualElement, OrderedElement, ParsedElement, TextKind,
};
use super::evaluator::checkruntime::{self as runtime, ArrayElement, CompositeValue, Int4Value, TextValue};
use super::evaluator::pg_catalog as operations;
use super::held::Form;
use super::server_encoding::same;
use super::{unanswered, wrap, Collation, ServerEncoding, Settings, SqlError};

/// What a composite type declares of one of its fields.
#[doc(hidden)]
pub struct FieldType {
    name: &'static str,
    text: Option<(TextKind, Collation)>,
    array: bool,
    modifier: i32,
}
impl FieldType {
    pub const fn new(name: &'static str) -> Self {
        Self { name, text: None, array: false, modifier: -1 }
    }
    /// A field of a text type, or of a domain over one, with the field's collation.
    pub const fn text(name: &'static str, kind: TextKind, collation: Collation) -> Self {
        Self { name, text: Some((kind, collation)), array: false, modifier: -1 }
    }
    /// A field of arrays of a text type, with the field's collation.
    pub const fn texts(name: &'static str, kind: TextKind, collation: Collation) -> Self {
        Self { name, text: Some((kind, collation)), array: true, modifier: -1 }
    }
    /// The field under a type modifier.
    #[must_use]
    pub const fn modified(mut self, modifier: i32) -> Self {
        self.modifier = modifier;
        self
    }
    /// The text type of the field's values, or of the elements of its arrays, with the field's collation.
    pub(crate) fn collated(&self) -> Option<&(TextKind, Collation)> {
        self.text.as_ref()
    }
    pub(crate) fn modifier(&self) -> i32 {
        self.modifier
    }
    fn strings(&self) -> Option<&(TextKind, Collation)> {
        self.collated().filter(|_| !self.array)
    }
}

/// What a composite holds beside its fields: where one is text, the encoding and what is known of the
/// database's default collation, once for all of them.
#[doc(hidden)]
#[derive(Clone)]
pub struct Held {
    encoding: Option<ServerEncoding>,
    collation: Option<Collation>,
    form: Form<CompositeValue>,
}
impl Held {
    #[allow(clippy::new_without_default)]
    pub const fn new() -> Self {
        Self { encoding: None, collation: None, form: Form::new() }
    }
    /// The evaluator's form of the composite, which `make` gives with whether it is kept.
    pub fn form(
        &self,
        maker: (&'static str, &'static str),
        settings: Option<&Settings>,
        make: impl FnOnce() -> (CompositeValue, bool),
    ) -> CompositeValue {
        self.form.get(maker, settings, make)
    }
    fn carry(&mut self, settings: &Settings) {
        self.encoding = self.encoding.or(settings.server_encoding);
        self.collation = Some(self.collation.take().unwrap_or(Collation::DEFAULT).within(settings));
    }
}

/// A field's value, whatever its type.
#[doc(hidden)]
pub trait Value: Any {
    fn any(&self) -> &dyn Any;
    fn is_null(&self) -> bool;
    fn text(&self) -> Option<String>;
    fn is_identical(&self, other: &dyn Any) -> bool;
    /// Makes of the value what the server makes of one it reads for the field, or gives its refusal.
    fn hold(&mut self, field: &FieldType, settings: &Settings) -> Result<(), SqlError>;
    fn carry(&mut self, field: &FieldType, settings: &Settings);
    fn accepts(&self, ty: &Type) -> bool;
    fn may_refuse(&self) -> bool;
    fn receive(&mut self, ty: &Type, raw: Option<&[u8]>) -> Result<(), BoxError>;
    fn send(&self, ty: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError>;
}
// The other value of a pair, which is of the same field and so of the same type.
fn paired<T: 'static>(other: &dyn Any) -> &T {
    other.downcast_ref().expect("two values of a field are of one type")
}
impl<T: Element + ToSql + for<'x> FromSql<'x> + 'static> Value for Option<T> {
    fn any(&self) -> &dyn Any {
        self
    }
    fn is_null(&self) -> bool {
        self.is_none()
    }
    fn text(&self) -> Option<String> {
        self.as_ref().map(Element::element_text)
    }
    fn is_identical(&self, other: &dyn Any) -> bool {
        identical_fields(self, paired(other))
    }
    fn hold(&mut self, field: &FieldType, settings: &Settings) -> Result<(), SqlError> {
        match self {
            Some(value) => value.hold(field, settings),
            None => T::null_refusal(settings).map_or(Ok(()), Err),
        }
    }
    fn carry(&mut self, field: &FieldType, settings: &Settings) {
        let Some(value) = self else { return };
        if let Some((_, collation)) = field.collated() {
            value.under_collation(collation);
        }
        value.carry(settings);
    }
    fn accepts(&self, ty: &Type) -> bool {
        <T as FromSql>::accepts(ty)
    }
    fn may_refuse(&self) -> bool {
        T::may_refuse()
    }
    fn receive(&mut self, ty: &Type, raw: Option<&[u8]>) -> Result<(), BoxError> {
        *self = raw.map(|raw| T::from_sql(ty, raw)).transpose()?;
        Ok(())
    }
    fn send(&self, ty: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
        self.to_sql(ty, out)
    }
}
#[doc(hidden)]
pub trait EqualValue: Value {
    fn equals(&self, other: &dyn Any, under: Option<Compared<'_>>) -> bool;
    fn key(&self, under: Option<Compared<'_>>) -> Option<String>;
}
impl<T: EqualElement> EqualValue for Option<T>
where
    Option<T>: Value,
{
    fn equals(&self, other: &dyn Any, under: Option<Compared<'_>>) -> bool {
        self.as_ref().zip(paired::<Self>(other).as_ref()).is_some_and(|(left, right)| left.equals_element(right, under))
    }
    fn key(&self, under: Option<Compared<'_>>) -> Option<String> {
        self.as_ref().map(|value| value.element_key(under))
    }
}
#[doc(hidden)]
pub trait OrderedValue: Value {
    fn compare(&self, other: &dyn Any, under: Option<Compared<'_>>) -> Option<Ordering>;
}
impl<T: OrderedElement> OrderedValue for Option<T>
where
    Option<T>: Value,
{
    fn compare(&self, other: &dyn Any, under: Option<Compared<'_>>) -> Option<Ordering> {
        Some(self.as_ref()?.compare_element(paired::<Self>(other).as_ref()?, under))
    }
}
#[doc(hidden)]
pub trait ParsedValue: Value {
    fn parse(&mut self, settings: &Settings, text: &str) -> Result<(), SqlError>;
}
impl<T: ParsedElement> ParsedValue for Option<T>
where
    Option<T>: Value,
{
    fn parse(&mut self, settings: &Settings, text: &str) -> Result<(), SqlError> {
        *self = Some(T::parse_element(settings, text)?);
        Ok(())
    }
}

/// A composite type, or the row type of a relation, that pgsid generates for a project. A value is made by
/// its type's constructor or read from the server, and its fields do not change.
///
/// The operations of a value are of traits, so that a field of any name has an accessor: where a field has
/// the name of one, `Composite::is_identical(&value, &other)` still names it.
pub trait Composite: Sized + 'static {
    /// Whether each field is the other value's, not merely equal to it, two that are NULL among them.
    fn is_identical(&self, other: &Self) -> bool {
        self.values().into_iter().zip(other.values()).all(|(left, right)| left.is_identical(right.any()))
    }

    /// The type's name as its refusals have it.
    #[doc(hidden)]
    const NAME: (&'static str, &'static str);
    /// The fields, in the type's order, which every list of values here is in.
    #[doc(hidden)]
    fn fields() -> Vec<FieldType>;
    /// A value each of whose fields is NULL.
    #[doc(hidden)]
    fn none() -> Self;
    #[doc(hidden)]
    fn held(&self) -> &Held;
    #[doc(hidden)]
    fn held_mut(&mut self) -> &mut Held;
    #[doc(hidden)]
    fn values(&self) -> Vec<&dyn Value>;
    #[doc(hidden)]
    fn values_mut(&mut self) -> Vec<&mut dyn Value>;
}
/// A composite type each of whose fields has PostgreSQL's equality.
pub trait EqualComposite: Composite {
    /// A string two values share exactly when they are equal, the same in each language pgsid has values
    /// for.
    #[track_caller]
    fn key(&self) -> String {
        let keys: Vec<String> = Self::fields()
            .iter()
            .zip(self.equal_values())
            .map(|(field, value)| {
                let under = (!value.is_null()).then(|| compared_under(field, "record_eq", self, self)).flatten();
                value.key(under).map_or_else(String::new, |key| quoted(&key))
            })
            .collect();
        format!("({})", keys.join(","))
    }

    #[doc(hidden)]
    fn equal_values(&self) -> Vec<&dyn EqualValue>;
}
/// One each of whose fields has PostgreSQL's order.
#[doc(hidden)]
pub trait OrderedComposite: EqualComposite {
    fn ordered_values(&self) -> Vec<&dyn OrderedValue>;
}
/// One each of whose fields' text is read here.
#[doc(hidden)]
pub trait ParsedComposite: Composite {
    fn parsed_values(&mut self) -> Vec<&mut dyn ParsedValue>;
}

fn name<C: Composite>() -> String {
    format!("{}.{}", C::NAME.0, C::NAME.1)
}

// What a value of text carries, for a type that has a field of it.
#[track_caller]
fn carried<C: Composite>(settings: &Settings) -> Held {
    let mut held = Held::new();
    if C::fields().iter().any(|field| field.strings().is_some()) {
        if settings.server_encoding.is_none() {
            unanswered(&name::<C>(), "The server's encoding is not known.", &["serverEncoding"], None)
        }
        held.carry(settings);
    }
    held
}

/// The value of fields given, each held as the server holds one it reads for the field, in order. What the
/// server refuses is refused with its error.
#[doc(hidden)]
#[track_caller]
pub fn checked<C: Composite>(settings: &Settings, mut value: C) -> Result<C, SqlError> {
    *value.held_mut() = carried::<C>(settings);
    for (field, item) in C::fields().iter().zip(value.values_mut()) {
        item.hold(field, settings)?;
    }
    Ok(value)
}
/// The same of a type that refuses no value of its fields' types and reads no setting.
#[doc(hidden)]
#[track_caller]
pub fn made<C: Composite>(value: C) -> C {
    checked(&Settings::default(), value).unwrap_or_else(|error| panic!("pgsid: a field of {} is refused: {error}", name::<C>()))
}

/// Reads PostgreSQL's record syntax.
#[doc(hidden)]
#[track_caller]
pub fn parsed<C: ParsedComposite>(settings: &Settings, text: &str) -> Result<C, SqlError> {
    let mut made = C::none();
    *made.held_mut() = carried::<C>(settings);
    let mut plan = operations::prepare_composite_text(wrap::text(text), C::fields().len() as i32);
    for (field, value) in C::fields().iter().zip(made.parsed_values()) {
        if !operations::composite_text_has_field(plan.clone()) {
            break;
        }
        if let TextValue::Value(item) = operations::composite_text_field(plan.clone()) {
            value.parse(settings, &item)?;
        }
        value.hold(field, settings)?;
        // The reader is told that a field was read, and asks nothing of it.
        plan = operations::append_composite_text(plan, ArrayElement::Null, true);
    }
    match operations::finish_composite_text(plan, C::NAME.1) {
        CompositeValue::Value(_) => Ok(made),
        CompositeValue::Error(error) => Err(refusal(error)),
        _ => unanswered("record_in", "The evaluator leaves the text of a composite undecided.", &[], None),
    }
}

/// PostgreSQL's record syntax over each field's own text, which no setting of a session changes.
#[doc(hidden)]
pub fn text<C: Composite>(value: &C) -> String {
    let fields: Vec<String> =
        value.values().into_iter().map(|field| field.text().map_or_else(String::new, |text| part(text, &[]))).collect();
    format!("({})", fields.join(","))
}

// The collation a field of text is compared under, with whether the spaces that end a value count.
#[track_caller]
fn compared_under<'a, C: Composite>(field: &'a FieldType, function: &'a str, left: &'a C, right: &'a C) -> Option<Compared<'a>> {
    let (kind, own) = field.strings()?;
    let collation = if own.is_default {
        left.held().collation.as_ref().or(right.held().collation.as_ref()).unwrap_or(own)
    } else {
        own
    };
    if !collation.deterministic {
        let reason =
            format!("The collation \"{}\" is not deterministic, so its equality is not that of the characters.", collation.name);
        unanswered(function, &reason, &[], None)
    }
    Some(Compared { function, padded: *kind == TextKind::Bpchar, collation })
}

// The order of the first two fields that differ, where the evaluator has the rules of one that is NULL.
#[track_caller]
fn compared<C: Composite, V: Value + ?Sized>(
    (left, right): (&C, &C),
    values: (Vec<&V>, Vec<&V>),
    function: &str,
    equality: bool,
    compare: impl Fn(&V, &V, Option<Compared<'_>>) -> i32,
) -> Ordering {
    same(function, left.held().encoding, right.held().encoding);
    let present = |value: &V| if value.is_null() { ArrayElement::Null } else { ArrayElement::Int4(0) };
    for ((field, one), other) in C::fields().iter().zip(values.0).zip(values.1) {
        let pair = runtime::array_comparison_pair(present(one), present(other), equality);
        let order = if runtime::array_pair_requires_scalar(pair.clone()) {
            compare(one, other, compared_under(field, function, left, right))
        } else {
            match pair {
                Int4Value::Value(order) => order,
                _ => unanswered(function, "The evaluator leaves the order of NULL undecided.", &[], None),
            }
        };
        if order != 0 {
            return order.cmp(&0);
        }
    }
    Ordering::Equal
}
/// The server's `=` of two values of a type: two fields that are NULL are equal.
#[doc(hidden)]
#[track_caller]
pub fn equal<C: EqualComposite>(left: &C, right: &C) -> bool {
    let values = (left.equal_values(), right.equal_values());
    compared((left, right), values, "record_eq", true, |one, other, under| i32::from(!one.equals(other.any(), under))).is_eq()
}
/// The server's order of two values of a type: by the first field that differs, a NULL one after any other.
#[doc(hidden)]
#[track_caller]
pub fn order<C: OrderedComposite>(left: &C, right: &C) -> Ordering {
    let values = (left.ordered_values(), right.ordered_values());
    compared((left, right), values, "btrecordcmp", false, |one, other, under| {
        one.compare(other.any(), under).expect("two fields that are present have an order") as i32
    })
}

/// Gives a value read from a row what the settings have for its fields.
#[doc(hidden)]
pub fn carry<C: Composite>(value: &mut C, settings: &Settings) {
    if C::fields().iter().any(|field| field.strings().is_some()) {
        value.held_mut().carry(settings);
    }
    for (field, item) in C::fields().iter().zip(value.values_mut()) {
        item.carry(field, settings);
    }
}

/// Whether a type is the composite type, or a domain over it, whatever fields it has.
#[doc(hidden)]
pub fn accepts<C: Composite>(ty: &Type) -> bool {
    (ty.schema(), ty.name()) == C::NAME && matches!(ty.kind(), Kind::Composite(_))
}
/// The type's fields on the server, an error where they are not those the type was generated with.
#[doc(hidden)]
pub fn readable<C: Composite>(ty: &Type) -> Result<&[postgres_types::Field], BoxError> {
    let Kind::Composite(fields) = ty.kind() else { return Err(format!("expected {}, got {ty}", name::<C>()).into()) };
    let generated = C::fields();
    if fields.len() == generated.len() && fields.iter().zip(&generated).all(|(field, own)| field.name() == own.name) {
        return Ok(fields);
    }
    let names = |names: Vec<&str>| names.join(", ");
    Err(format!(
        "{} has the fields ({}) on the server and ({}) in the code generated for it",
        name::<C>(),
        names(fields.iter().map(postgres_types::Field::name).collect()),
        names(generated.iter().map(|field| field.name).collect()),
    )
    .into())
}
/// Whether a field's type is one whose values the server may send others of.
#[doc(hidden)]
pub fn may_refuse<C: Composite>() -> bool {
    C::none().values().iter().any(|value| value.may_refuse())
}
fn accepted<C: Composite>(value: &dyn Value, field: &postgres_types::Field) -> Result<(), BoxError> {
    if value.accepts(field.type_()) {
        return Ok(());
    }
    Err(format!("the field {} of {} is of the type {}, which its generated type does not hold", field.name(), name::<C>(), field.type_()).into())
}

/// Reads the binary format: the number of fields, then each one's type, length and bytes, -1 for NULL.
#[doc(hidden)]
pub fn receive<C: Composite>(ty: &Type, raw: &[u8]) -> Result<C, BoxError> {
    fn word<'a>(raw: &mut &'a [u8]) -> Result<[u8; 4], BoxError> {
        let (word, rest): (&'a [u8; 4], _) = raw.split_first_chunk().ok_or("a composite's value is cut short")?;
        *raw = rest;
        Ok(*word)
    }
    let fields = readable::<C>(ty)?;
    let mut rest = raw;
    let count = i32::from_be_bytes(word(&mut rest)?);
    if usize::try_from(count).ok() != Some(fields.len()) {
        return Err(format!("the server sent {} of {count} fields, and the generated type has {}", name::<C>(), fields.len()).into());
    }
    let mut made = C::none();
    for (field, value) in fields.iter().zip(made.values_mut()) {
        let oid = u32::from_be_bytes(word(&mut rest)?);
        if oid != field.type_().oid() {
            let expected = field.type_().oid();
            return Err(format!("the field {} of {} is of the type {oid}, and not {expected}", field.name(), name::<C>()).into());
        }
        accepted::<C>(value, field)?;
        let bytes = match i32::from_be_bytes(word(&mut rest)?) {
            -1 => None,
            length => {
                let (bytes, after) = usize::try_from(length)
                    .ok()
                    .and_then(|length| rest.split_at_checked(length))
                    .ok_or("a composite's value is cut short")?;
                rest = after;
                Some(bytes)
            }
        };
        value.receive(field.type_(), bytes)?;
    }
    if !rest.is_empty() {
        return Err("bytes follow a composite's fields".into());
    }
    Ok(made)
}

/// Writes the binary format, which has the exact fields of the type on the server.
#[doc(hidden)]
pub fn send<C: Composite>(value: &C, ty: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
    let fields = readable::<C>(ty)?;
    out.put_i32(i32::try_from(fields.len())?);
    for (field, item) in fields.iter().zip(value.values()) {
        accepted::<C>(item, field)?;
        out.put_u32(field.type_().oid());
        let start = out.len();
        out.put_i32(-1);
        if let IsNull::No = item.send(field.type_(), out)? {
            let length = i32::try_from(out.len() - start - 4)?;
            out[start..start + 4].copy_from_slice(&length.to_be_bytes());
        }
    }
    Ok(IsNull::No)
}

/// What a struct of a composite type's fields is beside a constructor and its accessors, for generated code:
/// `composite_type!(Address, "app", "address", held, ordered, settled, [(street, FieldType::new("street"))])`,
/// where `held` is the struct's part that is no field. Its operators are `ordered`, `equal` or `none`, and
/// its text is read under no setting where it is `settled`, or `settings`; it has none where it is `opaque`, since
/// a field's type has none.
#[doc(hidden)]
#[macro_export]
macro_rules! composite_type {
    ($type:ident, $schema:literal, $name:literal, $held:ident, $operators:ident, $reading:ident, [$(($field:ident, $declared:expr)),*]) => {
        impl $crate::Composite for $type {
            const NAME: (&'static str, &'static str) = ($schema, $name);
            fn fields() -> ::std::vec::Vec<$crate::composite::FieldType> {
                ::std::vec![$($declared),*]
            }
            fn none() -> Self {
                Self { $held: $crate::composite::Held::new(), $($field: ::core::option::Option::None),* }
            }
            fn held(&self) -> &$crate::composite::Held {
                &self.$held
            }
            fn held_mut(&mut self) -> &mut $crate::composite::Held {
                &mut self.$held
            }
            fn values(&self) -> ::std::vec::Vec<&dyn $crate::composite::Value> {
                ::std::vec![$(&self.$field),*]
            }
            fn values_mut(&mut self) -> ::std::vec::Vec<&mut dyn $crate::composite::Value> {
                ::std::vec![$(&mut self.$field),*]
            }
        }
        impl ::core::fmt::Debug for $type {
            fn fmt(&self, formatter: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
                formatter.write_fmt(::core::format_args!(::core::concat!(::core::stringify!($type), "{}"), $crate::composite::text(self)))
            }
        }
        impl $crate::CarriesSettings for $type {
            fn carry_settings(&mut self, settings: &$crate::Settings) {
                $crate::composite::carry(self, settings);
            }
        }
        impl<'a> $crate::array::postgres_types::FromSql<'a> for $type {
            fn from_sql(
                ty: &$crate::array::postgres_types::Type,
                raw: &'a [u8],
            ) -> ::core::result::Result<Self, $crate::array::BoxError> {
                $crate::composite::receive(ty, raw)
            }
            fn accepts(ty: &$crate::array::postgres_types::Type) -> bool {
                $crate::composite::accepts::<Self>(ty)
            }
        }
        impl $crate::array::postgres_types::ToSql for $type {
            fn to_sql(
                &self,
                ty: &$crate::array::postgres_types::Type,
                out: &mut $crate::array::bytes::BytesMut,
            ) -> ::core::result::Result<$crate::array::postgres_types::IsNull, $crate::array::BoxError> {
                $crate::composite::send(self, ty, out)
            }
            fn accepts(ty: &$crate::array::postgres_types::Type) -> bool {
                $crate::composite::accepts::<Self>(ty)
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
            const CARRIES: bool = true;
            fn element_text(&self) -> ::std::string::String {
                $crate::composite::text(self)
            }
            fn is_identical_element(&self, other: &Self) -> bool {
                $crate::Composite::is_identical(self, other)
            }
            fn carry(&mut self, settings: &$crate::Settings) {
                $crate::composite::carry(self, settings);
            }
            fn readable(ty: &$crate::array::postgres_types::Type) -> ::core::result::Result<(), $crate::array::BoxError> {
                $crate::composite::readable::<Self>(ty)
                    .map(|_| ())
            }
            fn may_refuse() -> bool {
                $crate::composite::may_refuse::<Self>()
            }
        }
        $crate::composite_type! { @$reading $type [$($field),*] }
        $crate::composite_type! { @$operators $type [$($field),*] }
    };
    (@opaque $type:ident [$($field:ident),*]) => {};
    (@written $type:ident [$($field:ident),*]) => {
        impl $crate::composite::ParsedComposite for $type {
            fn parsed_values(&mut self) -> ::std::vec::Vec<&mut dyn $crate::composite::ParsedValue> {
                ::std::vec![$(&mut self.$field),*]
            }
        }
        /// PostgreSQL's record syntax over each field's own text, nothing for NULL. No setting of a session
        /// changes it.
        impl ::core::fmt::Display for $type {
            fn fmt(&self, formatter: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
                formatter.write_str(&$crate::composite::text(self))
            }
        }
        /// The text, as a string.
        impl $crate::array::serde::Serialize for $type {
            fn serialize<S: $crate::array::serde::Serializer>(&self, serializer: S) -> ::core::result::Result<S::Ok, S::Error> {
                serializer.collect_str(self)
            }
        }
        impl $crate::PrintedElement for $type {}
        impl $crate::ParsedElement for $type {
            #[track_caller]
            fn parse_element(settings: &$crate::Settings, text: &str) -> ::core::result::Result<Self, $crate::SqlError> {
                $crate::composite::parsed(settings, text)
            }
        }
    };
    (@settings $type:ident [$($field:ident),*]) => {
        $crate::composite_type! { @written $type [$($field),*] }
        impl $type {
            /// Reads PostgreSQL's record syntax, `(a,)`, as the server reads a parameter, each field by its
            /// type's own reader: a date in ISO 8601 alone. What the server refuses is refused with its
            /// error. Panics where a setting the reader needs is absent.
            #[track_caller]
            pub fn parse(settings: &$crate::Settings, text: &str) -> ::core::result::Result<Self, $crate::SqlError> {
                $crate::composite::parsed(settings, text)
            }
        }
    };
    (@settled $type:ident [$($field:ident),*]) => {
        $crate::composite_type! { @written $type [$($field),*] }
        impl $type {
            /// Reads PostgreSQL's record syntax, `(1,)`, as the server reads a parameter, each field by its
            /// type's own reader: a date in ISO 8601 alone. What the server refuses is refused with its
            /// error.
            #[track_caller]
            pub fn parse(text: &str) -> ::core::result::Result<Self, $crate::SqlError> {
                $crate::composite::parsed(&<$crate::Settings as ::core::default::Default>::default(), text)
            }
        }
        impl ::core::str::FromStr for $type {
            type Err = $crate::SqlError;
            fn from_str(text: &str) -> ::core::result::Result<Self, $crate::SqlError> {
                Self::parse(text)
            }
        }
    };
    (@none $type:ident [$($field:ident),*]) => {};
    (@equal $type:ident [$($field:ident),*]) => {
        impl $crate::EqualComposite for $type {
            fn equal_values(&self) -> ::std::vec::Vec<&dyn $crate::composite::EqualValue> {
                ::std::vec![$(&self.$field),*]
            }
        }
        /// The server's `=`: each field equal to the other's, two that are NULL among them.
        impl ::core::cmp::PartialEq for $type {
            #[track_caller]
            fn eq(&self, other: &Self) -> bool {
                $crate::composite::equal(self, other)
            }
        }
        impl ::core::cmp::Eq for $type {}
        impl ::core::hash::Hash for $type {
            fn hash<H: ::core::hash::Hasher>(&self, state: &mut H) {
                ::core::hash::Hash::hash(&$crate::EqualComposite::key(self), state);
            }
        }
        impl $crate::EqualElement for $type {
            fn equals_element(&self, other: &Self, _: ::core::option::Option<$crate::element::Compared<'_>>) -> bool {
                $crate::composite::equal(self, other)
            }
            fn element_key(&self, _: ::core::option::Option<$crate::element::Compared<'_>>) -> ::std::string::String {
                $crate::EqualComposite::key(self)
            }
        }
    };
    (@ordered $type:ident [$($field:ident),*]) => {
        $crate::composite_type! { @equal $type [$($field),*] }
        impl $crate::composite::OrderedComposite for $type {
            fn ordered_values(&self) -> ::std::vec::Vec<&dyn $crate::composite::OrderedValue> {
                ::std::vec![$(&self.$field),*]
            }
        }
        /// The server's order: by the first field that differs, a NULL one after any other.
        impl ::core::cmp::Ord for $type {
            #[track_caller]
            fn cmp(&self, other: &Self) -> ::core::cmp::Ordering {
                $crate::composite::order(self, other)
            }
        }
        impl ::core::cmp::PartialOrd for $type {
            #[track_caller]
            fn partial_cmp(&self, other: &Self) -> ::core::option::Option<::core::cmp::Ordering> {
                ::core::option::Option::Some($crate::composite::order(self, other))
            }
        }
        impl $crate::OrderedElement for $type {
            fn compare_element(&self, other: &Self, _: ::core::option::Option<$crate::element::Compared<'_>>) -> ::core::cmp::Ordering {
                $crate::composite::order(self, other)
            }
        }
    };
}
