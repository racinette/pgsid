//! PostgreSQL's arrays: dimensions, each with a lower bound, over elements that may be NULL.

use std::cmp::Ordering;
use std::error::Error;
use std::fmt;
use std::hash::{Hash, Hasher};
use std::sync::OnceLock;

use bytes::{Buf, BufMut, BytesMut};
use postgres_protocol::types as protocol;
use postgres_types::{to_sql_checked, FromSql, IsNull, Kind, ToSql, Type};

use super::check::refusal;
use super::composite::FieldType;
use super::element::{
    kind_of, Compared, Element, EqualElement, OrderedElement, ParsedElement, PlainElement, PrintedElement,
    TextElement, TextKind,
};
use super::evaluator::checkruntime::{self as runtime, ArrayElement, ArrayValue, BoolValue, Int4Value, TextValue};
use super::held::{carried_part, checked_text, CarriedText, Form, Received};
use super::server_encoding::{same, CarriesSettings};
use super::text_arguments::derived_collation;
use super::{unanswered, Collation, Settings, SqlError};

// What a project's own arrays name of the crates this one is built on.
#[doc(hidden)]
pub use {bytes, postgres_types, serde};
#[doc(hidden)]
pub type BoxError = Box<dyn Error + Sync + Send>;

/// A dimension of an array: the subscript of its first element, and how many elements it has.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct ArrayDimension {
    lower: i32,
    length: i32,
}

impl ArrayDimension {
    pub const fn new(lower: i32, length: i32) -> Self {
        Self { lower, length }
    }
    /// The subscript of its first element, 1 unless the array says otherwise.
    pub const fn lower(&self) -> i32 {
        self.lower
    }
    pub const fn length(&self) -> i32 {
        self.length
    }
}

/// An array whose dimension count is not one the column declares. The count is declared by the
/// column's CHECK or note, one when it has none.
#[derive(Debug)]
pub struct DimensionError {
    pub found: usize,
    pub declared: &'static [usize],
}
impl fmt::Display for DimensionError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            formatter,
            "array has {} dimensions, but its column is declared to have {:?}",
            self.found, self.declared
        )
    }
}
impl Error for DimensionError {}

/// How many dimensions an array has, as a type.
#[doc(hidden)]
pub struct Depth<const D: usize>;

/// The vectors of an array's elements, nested as deep as it has dimensions.
pub trait Nesting: sealed::Sealed {
    type List<T>;
    #[doc(hidden)]
    fn nest<T>(lengths: &[usize], items: &mut std::vec::IntoIter<Option<T>>) -> Self::List<T>;
    // Whether the lists of one depth are alike in length, with the lengths and the elements.
    #[doc(hidden)]
    fn flatten<T>(list: Self::List<T>, level: usize, lengths: &mut Vec<usize>, items: &mut Vec<Option<T>>) -> bool;
}
mod sealed {
    pub trait Sealed {}
}

fn alike(length: usize, level: usize, lengths: &mut Vec<usize>) -> bool {
    match lengths.get(level) {
        Some(first) => *first == length,
        None => {
            lengths.push(length);
            true
        }
    }
}

impl sealed::Sealed for Depth<1> {}
impl Nesting for Depth<1> {
    type List<T> = Vec<Option<T>>;
    fn nest<T>(lengths: &[usize], items: &mut std::vec::IntoIter<Option<T>>) -> Vec<Option<T>> {
        items.by_ref().take(lengths.first().copied().unwrap_or(0)).collect()
    }
    fn flatten<T>(list: Vec<Option<T>>, level: usize, lengths: &mut Vec<usize>, items: &mut Vec<Option<T>>) -> bool {
        let same = alike(list.len(), level, lengths);
        items.extend(list);
        same
    }
}
macro_rules! deeper {
    ($($depth:literal over $inner:literal)*) => {
        $(impl sealed::Sealed for Depth<$depth> {}
        impl Nesting for Depth<$depth> {
            type List<T> = Vec<<Depth<$inner> as Nesting>::List<T>>;
            fn nest<T>(lengths: &[usize], items: &mut std::vec::IntoIter<Option<T>>) -> Self::List<T> {
                (0..lengths.first().copied().unwrap_or(0)).map(|_| Depth::<$inner>::nest(&lengths[1..], items)).collect()
            }
            fn flatten<T>(list: Self::List<T>, level: usize, lengths: &mut Vec<usize>, items: &mut Vec<Option<T>>) -> bool {
                alike(list.len(), level, lengths)
                    && list.into_iter().all(|inner| Depth::<$inner>::flatten(inner, level + 1, lengths, items))
            }
        })*
    };
}
deeper!(2 over 1 3 over 2 4 over 3 5 over 4 6 over 5);

// An array's dimensions, none where it is empty, and its elements with the last dimension varying
// fastest.
#[derive(Clone)]
struct Parts<T> {
    dimensions: Vec<ArrayDimension>,
    elements: Vec<Option<T>>,
}

/// An array of any number of dimensions, for generated code.
#[doc(hidden)]
#[derive(Clone)]
pub struct Held<T> {
    received: Option<Received<Option<T>>>,
    count: usize,
    parts: OnceLock<Parts<T>>,
    text: Option<CarriedText>,
    // The settings the elements carry a part of, where the client gave them.
    carried: Option<Box<Settings>>,
    form: Form<ArrayValue>,
}

/// An array type, of one dimension count or of several, for generated code.
#[doc(hidden)]
pub trait AnyArray {
    type Item: Element;
    fn held(&self) -> &Held<Self::Item>;
}
impl<A: AnyArray> AnyArray for &A {
    type Item = A::Item;
    fn held(&self) -> &Held<A::Item> {
        (**self).held()
    }
}

/// A PostgreSQL array, declared to have `D` dimensions: a value has that many, or none where it is
/// empty. `None` is an element that is NULL.
///
/// [`PgArray::new`] makes one of vectors nested as deep as it has dimensions, [`PgArray::of`] of
/// dimensions and a flat vector, and [`PgArray::parse`] of text. An array of text is made of its settings
/// too, by [`PgArray::text`] and the constructors named for the other text types. One the server sent is
/// kept as it came, and its elements are read when first needed: every method panics where the server
/// sent a malformed one.
///
/// It is equal and ordered as PostgreSQL has it, and hashed so that equal arrays hash alike, where its
/// element type has the operators:
///
/// ```compile_fail
/// fn equal(left: pgsid::PgArray<pgsid::Point, 1>, right: pgsid::PgArray<pgsid::Point, 1>) -> bool { left == right }
/// ```
pub struct PgArray<T, const D: usize> {
    held: Held<T>,
}
impl<T: Clone, const D: usize> Clone for PgArray<T, D> {
    fn clone(&self) -> Self {
        Self { held: self.held.clone() }
    }
}
impl<T: Element, const D: usize> AnyArray for PgArray<T, D> {
    type Item = T;
    fn held(&self) -> &Held<T> {
        &self.held
    }
}

fn unrefused(value: BoolValue) -> Result<(), SqlError> {
    match value {
        BoolValue::Error(error) => Err(refusal(error)),
        _ => Ok(()),
    }
}

impl<T: Element> Held<T> {
    fn made(parts: Parts<T>, text: Option<CarriedText>) -> Self {
        Self {
            received: None,
            count: parts.dimensions.len(),
            parts: OnceLock::from(parts),
            text,
            carried: None,
            form: Form::new(),
        }
    }

    // The array of dimensions and as many elements, a NULL among them refused where the element type
    // refuses it.
    #[track_caller]
    fn build(
        settings: &Settings,
        dimensions: Vec<ArrayDimension>,
        elements: Vec<Option<T>>,
        text: Option<CarriedText>,
    ) -> Result<Self, SqlError> {
        let cells = i32::try_from(elements.len()).unwrap_or(i32::MAX);
        unrefused(runtime::array_parts_refusal(evaluated(&dimensions), cells))?;
        if elements.iter().any(Option::is_none) {
            if let Some(error) = T::null_refusal(settings) {
                return Err(error);
            }
        }
        let dimensions = if elements.is_empty() { Vec::new() } else { dimensions };
        Ok(Self::made(Parts { dimensions, elements }, text))
    }

    #[track_caller]
    fn parts(&self) -> &Parts<T> {
        self.parts.get_or_init(|| {
            let received = self.received.as_ref().expect("an array is made or received");
            let mut parts = read_parts(received).unwrap_or_else(|error| {
                panic!("pgsid: the server sent a malformed {}[]: {error}", received.item.name())
            });
            if let Some(settings) = &self.carried {
                parts.elements.iter_mut().flatten().for_each(|item| item.carry(settings));
            }
            parts
        })
    }

    // Changes each element that is not NULL, after which the array is no longer the one the server sent.
    #[track_caller]
    fn change(&mut self, mut change: impl FnMut(&mut T) -> Result<(), SqlError>) -> Result<(), SqlError> {
        self.parts();
        let parts = self.parts.get_mut().expect("the parts are made");
        parts.elements.iter_mut().flatten().try_for_each(&mut change)?;
        self.received = None;
        self.form = Form::new();
        Ok(())
    }

    /// Each dimension's lower bound and length.
    #[track_caller]
    pub fn dimensions(&self) -> &[ArrayDimension] {
        &self.parts().dimensions
    }
    /// The elements in order, the last dimension varying fastest.
    #[track_caller]
    pub fn elements(&self) -> &[Option<T>] {
        &self.parts().elements
    }

    /// The evaluator's form of the array, which `make` gives with whether it is kept. A kept one is given
    /// again to the same maker under the same settings, where the maker reads any.
    pub fn form(
        &self,
        maker: (&'static str, &'static str),
        settings: Option<&Settings>,
        make: impl FnOnce() -> (ArrayValue, bool),
    ) -> ArrayValue {
        self.form.get(maker, settings, make)
    }

    /// PostgreSQL's array syntax over the text of each present element, which `item` gives as it is
    /// written.
    #[track_caller]
    fn text(&self, item: impl Fn(&T) -> String) -> String {
        let Parts { dimensions, elements } = self.parts();
        if dimensions.is_empty() {
            return "{}".to_owned();
        }
        let mut out = String::new();
        if dimensions.iter().any(|dimension| dimension.lower != 1) {
            for ArrayDimension { lower, length } in dimensions {
                out.push_str(&format!("[{lower}:{}]", lower + length - 1));
            }
            out.push('=');
        }
        // The braces that open before an element, and close after it, are those of the dimensions it is
        // the first of, and the last.
        for (index, element) in elements.iter().enumerate() {
            let edges = |place: usize| {
                let mut size = 1;
                dimensions
                    .iter()
                    .rev()
                    .take_while(|dimension| {
                        size *= dimension.length as usize;
                        place % size == 0
                    })
                    .count()
            };
            if index > 0 {
                out.push(T::DELIMITER);
            }
            out.push_str(&"{".repeat(edges(index)));
            match element {
                Some(value) => out.push_str(&item(value)),
                None => out.push_str("NULL"),
            }
            out.push_str(&"}".repeat(edges(index + 1)));
        }
        out
    }

    /// Whether the dimensions are the same and each element is the other's, not merely equal to it.
    #[track_caller]
    pub fn is_identical(&self, other: &Self) -> bool {
        let (left, right) = (self.parts(), other.parts());
        left.dimensions == right.dimensions
            && left.elements.iter().zip(&right.elements).all(|pair| match pair {
                (Some(left), Some(right)) => left.is_identical_element(right),
                (left, right) => left.is_none() && right.is_none(),
            })
    }

    /// Writes the array: the bytes the server sent, where they are of the same element type.
    pub fn write(&self, ty: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError>
    where
        T: ToSql,
    {
        let element = element(ty).ok_or("not an array type")?;
        if let Some(received) = &self.received {
            if received.item.oid() == element.oid() {
                out.put_slice(&received.bytes);
                return Ok(IsNull::No);
            }
        }
        let Parts { dimensions, elements } = self.parts();
        protocol::array_to_sql(
            dimensions.iter().map(|dimension| protocol::ArrayDimension { len: dimension.length, lower_bound: dimension.lower }),
            element.oid(),
            elements,
            |value, out| match value.to_sql(element, out)? {
                IsNull::No => Ok(postgres_protocol::IsNull::No),
                IsNull::Yes => Ok(postgres_protocol::IsNull::Yes),
            },
            out,
        )?;
        Ok(IsNull::No)
    }

    // The collation, where the elements are text, that two arrays are compared under: the one `given`, as
    // the bounds of ranges are, or the arrays' own.
    #[track_caller]
    fn compared_under<'a>(&'a self, other: &'a Self, function: &'a str, given: Option<Compared<'a>>) -> Option<Compared<'a>> {
        let (Some(left), Some(right)) = (&self.text, &other.text) else { return given };
        same(function, left.encoding, right.encoding);
        let (function, collation) = match (given, &left.collation, &right.collation) {
            (Some(given), ..) => (given.function, given.collation),
            (None, Some(first), Some(second)) => (
                function,
                derived_collation(function, "string comparison", [first, second]).expect("two collations have one"),
            ),
            _ => unanswered(function, "The collation of an array the server sent is not known.", &[], None),
        };
        if !collation.deterministic {
            let reason = format!(
                "The collation \"{}\" is not deterministic, so its equality is not that of the characters.",
                collation.name
            );
            unanswered(function, &reason, &[], None)
        }
        Some(Compared { function, padded: left.kind == TextKind::Bpchar, collation })
    }
}

impl<T: EqualElement> Held<T> {
    // Two arrays compared by the evaluator, which asks for the order of the elements as it needs it.
    #[track_caller]
    fn compared(&self, other: &Self, function: &str, equality: bool, element: impl Fn(&T, &T) -> i32) -> Ordering {
        let (left, right) = (self.elements(), other.elements());
        let plan = runtime::prepare_array_comparison(self.outline(), other.outline(), equality, true);
        let mut order = runtime::array_comparison_initial(&plan);
        for index in 0.. {
            if !runtime::array_comparison_continues(&plan, Int4Value::Value(index), order.clone()) {
                break;
            }
            let item = |right| runtime::array_comparison_element_at(&plan, Int4Value::Value(index), right);
            order = runtime::array_comparison_pair(item(false), item(true), equality);
            if let (true, Some(left), Some(right)) =
                (runtime::array_pair_requires_scalar(order.clone()), &left[index as usize], &right[index as usize])
            {
                order = Int4Value::Value(element(left, right));
            }
        }
        match runtime::finish_array_comparison(&plan, order) {
            Int4Value::Value(order) => order.cmp(&0),
            Int4Value::Error(error) => panic!("pgsid: {function}: {}", refusal(error)),
            _ => unanswered(function, "The evaluator leaves the comparison undecided.", &[], None),
        }
    }

    // The array as its comparison walks it: which elements are NULL. The elements compare themselves.
    fn outline(&self) -> ArrayValue {
        let kind = self.text.as_ref().map_or("", |text| if text.kind == TextKind::Bpchar { "bpchar" } else { "text" });
        ArrayValue::Value(runtime::ArrayPayload {
            null_bitmap: BoolValue::Unknown,
            element_type: kind.to_owned(),
            element_kind: 0,
            dimensions: evaluated(self.dimensions()),
            elements: self
                .elements()
                .iter()
                .map(|element| if element.is_some() { ArrayElement::Int4(0) } else { ArrayElement::Null })
                .collect(),
        })
    }

    /// A string two arrays share exactly when they are equal.
    #[track_caller]
    pub fn key(&self) -> String {
        self.key_under(None)
    }
    #[track_caller]
    #[doc(hidden)]
    pub fn key_under(&self, given: Option<Compared<'_>>) -> String {
        let under = self.compared_under(self, "array_eq", given);
        self.text(|value| quoted(&value.element_key(under)))
    }
    #[track_caller]
    #[doc(hidden)]
    pub fn equals(&self, other: &Self, given: Option<Compared<'_>>) -> bool {
        let under = self.compared_under(other, "array_eq", given);
        self.compared(other, "array_eq", true, |left, right| i32::from(!left.equals_element(right, under))).is_eq()
    }
}
impl<T: OrderedElement> Held<T> {
    #[track_caller]
    #[doc(hidden)]
    pub fn order(&self, other: &Self, given: Option<Compared<'_>>) -> Ordering {
        let under = self.compared_under(other, "btarraycmp", given);
        self.compared(other, "btarraycmp", false, |left, right| left.compare_element(right, under) as i32)
    }
}

/// The server's `=`: of the same dimensions, lower bounds included, with equal elements, two NULL ones
/// among them. Panics for arrays of text of two server encodings, or of two collations that conflict.
impl<T: EqualElement> PartialEq for Held<T> {
    #[track_caller]
    fn eq(&self, other: &Self) -> bool {
        self.equals(other, None)
    }
}
impl<T: EqualElement> Eq for Held<T> {}
impl<T: EqualElement> Hash for Held<T> {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.key().hash(state);
    }
}
impl<T: OrderedElement> PartialOrd for Held<T> {
    #[track_caller]
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}
impl<T: OrderedElement> Ord for Held<T> {
    #[track_caller]
    fn cmp(&self, other: &Self) -> Ordering {
        self.order(other, None)
    }
}

fn evaluated(dimensions: &[ArrayDimension]) -> Vec<runtime::ArrayDimension> {
    dimensions.iter().map(|&ArrayDimension { lower, length }| runtime::ArrayDimension { lower, length }).collect()
}

pub(crate) fn quoted(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    out.push('"');
    for character in text.chars() {
        if matches!(character, '"' | '\\') {
            out.push('\\');
        }
        out.push(character);
    }
    out.push('"');
    out
}

impl<T: Element> Held<T> {
    /// The array syntax the server prints, over each element's own text, which no setting of a session
    /// changes.
    pub fn printed(&self) -> String {
        self.text(|value| {
            let text = value.element_text();
            let special = |character: char| {
                character == T::DELIMITER
                    || matches!(character, '"' | '\\' | '{' | '}' | ' ' | '\t' | '\n' | '\r' | '\x0b' | '\x0c')
            };
            if text.is_empty() || text.eq_ignore_ascii_case("null") || text.contains(special) {
                quoted(&text)
            } else {
                text
            }
        })
    }
}

/// The element type of an array type, or of a domain over one.
fn element(ty: &Type) -> Option<&Type> {
    match ty.kind() {
        Kind::Array(element) => Some(element),
        Kind::Domain(base) => element(base),
        _ => None,
    }
}

/// Whether a type is an array of a type the elements accept, or a domain over one.
#[doc(hidden)]
pub fn accepts(ty: &Type, element_accepts: fn(&Type) -> bool) -> bool {
    element(ty).is_some_and(element_accepts)
}

/// `ToSql::to_sql_checked`, for a macro that names nothing of the caller's.
#[doc(hidden)]
pub fn write_checked<T: ToSql>(value: &T, ty: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
    if !T::accepts(ty) {
        return Err(Box::new(postgres_types::WrongType::new::<T>(ty.clone())));
    }
    value.to_sql(ty, out)
}

/// The number of dimensions of an array the server sent, 0 for an empty one.
#[doc(hidden)]
pub fn dimension_count(raw: &[u8]) -> Result<usize, BoxError> {
    let (header, _) = raw.split_first_chunk().ok_or("invalid array")?;
    Ok(usize::try_from(i32::from_be_bytes(*header)).map_err(|_| "invalid array")?)
}

// The binary format is the dimension count, a NULL flag and the element type, each dimension's length
// and lower bound, then each element's length and bytes, -1 for NULL.
fn read_parts<T>(Received { item: element, bytes, read }: &Received<Option<T>>) -> Result<Parts<T>, BoxError> {
    let count = dimension_count(bytes)?;
    let mut raw = bytes.get(12..).ok_or("its header is cut short")?;
    if raw.len() / 8 < count {
        return Err("its dimensions are cut short".into());
    }
    let dimensions: Vec<ArrayDimension> = (0..count)
        .map(|_| {
            let (length, lower) = (raw.get_i32(), raw.get_i32());
            ArrayDimension { lower, length }
        })
        .collect();
    let total = dimensions
        .iter()
        .try_fold(usize::from(count > 0), |total, dimension| total.checked_mul(usize::try_from(dimension.length).ok()?))
        // Each element has a length of four bytes.
        .filter(|total| *total <= raw.len() / 4)
        .ok_or("it has fewer elements than its dimensions say")?;
    let mut elements = Vec::with_capacity(total);
    for _ in 0..total {
        if raw.len() < 4 {
            return Err("its elements are cut short".into());
        }
        let value = match raw.get_i32() {
            -1 => None,
            length => {
                let (value, rest) = usize::try_from(length)
                    .ok()
                    .and_then(|length| raw.split_at_checked(length))
                    .ok_or("an element is cut short")?;
                raw = rest;
                Some(value)
            }
        };
        elements.push(read(element, value)?);
    }
    if !raw.is_empty() {
        return Err("bytes follow its elements".into());
    }
    Ok(Parts { dimensions: if total == 0 { Vec::new() } else { dimensions }, elements })
}

impl<T: Element, const D: usize> PgArray<T, D> {
    const DECLARED: &'static [usize] = &[D];

    fn made(held: Held<T>) -> Self {
        Self { held }
    }

    // As many dimensions as the type declares, or none.
    fn declared(count: usize) -> Result<(), SqlError> {
        if count == 0 || count == D {
            return Ok(());
        }
        Err(SqlError::new(
            "22023".to_owned(),
            format!("an array declared to have {D} dimensions cannot have {count}"),
        ))
    }

    #[track_caller]
    fn nested(
        settings: &Settings,
        list: <Depth<D> as Nesting>::List<T>,
        text: impl FnOnce(&mut Vec<Option<T>>) -> Result<Option<CarriedText>, SqlError>,
    ) -> Result<Self, SqlError>
    where
        Depth<D>: Nesting,
    {
        let (mut lengths, mut elements) = (Vec::new(), Vec::new());
        if !Depth::<D>::flatten(list, 0, &mut lengths, &mut elements) {
            unrefused(runtime::array_nesting_refusal())?;
        }
        let dimensions = if elements.is_empty() {
            Vec::new()
        } else {
            lengths
                .into_iter()
                // A length past the bound is past the limit on an array's size too, which refuses it.
                .map(|length| ArrayDimension::new(1, i32::try_from(length).unwrap_or(i32::MAX)))
                .collect()
        };
        let text = text(&mut elements)?;
        Held::build(settings, dimensions, elements, text).map(Self::made)
    }

    /// Each dimension's lower bound and length; none for the empty array.
    #[track_caller]
    pub fn dimensions(&self) -> &[ArrayDimension] {
        self.held.dimensions()
    }
    /// The number of dimensions: `D`, or 0 for the empty array.
    pub fn dimension_count(&self) -> usize {
        self.held.count
    }
    /// The elements in vectors nested as deep as the array has dimensions, whose indexes start at 0.
    #[track_caller]
    pub fn to_list(&self) -> <Depth<D> as Nesting>::List<T>
    where
        Depth<D>: Nesting,
        T: Clone,
    {
        let Parts { dimensions, elements } = self.held.parts();
        let lengths: Vec<usize> = dimensions.iter().map(|dimension| dimension.length as usize).collect();
        Depth::<D>::nest(&lengths, &mut elements.clone().into_iter())
    }
    /// The element at PostgreSQL's subscripts, which start at each dimension's lower bound. A subscript
    /// outside the array gives `None`, as a NULL element does.
    #[track_caller]
    pub fn at(&self, subscripts: [i32; D]) -> Option<&T> {
        let Parts { dimensions, elements } = self.held.parts();
        if dimensions.is_empty() {
            return None;
        }
        let mut place = 0;
        for (subscript, dimension) in subscripts.into_iter().zip(dimensions) {
            let offset = i64::from(subscript) - i64::from(dimension.lower);
            if offset < 0 || offset >= i64::from(dimension.length) {
                return None;
            }
            place = place * dimension.length as usize + offset as usize;
        }
        elements[place].as_ref()
    }
    /// Whether the dimensions are the same and each element is the other array's, not merely equal to it:
    /// `{1.0}` and `{1.00}` are equal and not identical.
    #[track_caller]
    pub fn is_identical(&self, other: &Self) -> bool {
        self.held.is_identical(&other.held)
    }
    /// A string two arrays share exactly when they are equal, the same in each language pgsid has values
    /// for.
    #[track_caller]
    pub fn key(&self) -> String
    where
        T: EqualElement,
    {
        self.held.key()
    }

    /// Reads PostgreSQL's array syntax, `{1,NULL,3}` or `[0:1]={1,2}`, as the server reads a parameter,
    /// each element by its type's own reader: a date in ISO 8601 alone. An array of text has the database's
    /// default collation, unless its element type is a domain with one of its own.
    ///
    /// What the server refuses is refused with its error, and text of another number of dimensions than `D`
    /// with the code `22023`. Panics where the text has the word `NULL` without quotes and the settings do
    /// not have `array_nulls`, which decides whether it is a NULL element, and where a setting an element's
    /// reader needs is absent.
    #[track_caller]
    pub fn parse(settings: &Settings, text: &str) -> Result<Self, SqlError>
    where
        T: ParsedElement,
    {
        let nulls = super::setting_arguments::array_nulls(settings);
        let plan = runtime::prepare_array_text(super::wrap::text(text), T::DELIMITER == ';', nulls);
        let undecided = || {
            unanswered(
                "array_in",
                "Whether NULL without quotes is a NULL element is not known.",
                if nulls < 0 { &["arrayNulls"] } else { &[] },
                None,
            )
        };
        let carried = T::own_text().map(|(kind, collation)| CarriedText::of_settings(kind.name(), settings, kind, &collation));
        let mut elements: Vec<Option<T>> = Vec::new();
        for index in 0.. {
            if !runtime::array_text_has_event(&plan, Int4Value::Value(index)) {
                break;
            }
            elements.push(match runtime::array_text_event_at(&plan, Int4Value::Value(index)) {
                TextValue::Null => match T::null_refusal(settings) {
                    Some(error) => return Err(error),
                    None => None,
                },
                TextValue::Value(item) => Some(T::parse_element(settings, &item)?),
                TextValue::Error(error) => return Err(refusal(error)),
                _ => undecided(),
            });
        }
        if plan.state != 1 {
            undecided();
        }
        let dimensions: Vec<ArrayDimension> = if elements.is_empty() {
            Vec::new()
        } else {
            plan.dimensions.iter().map(|dimension| ArrayDimension::new(dimension.lower, dimension.length)).collect()
        };
        Self::declared(dimensions.len())?;
        Ok(Self::made(Held::made(Parts { dimensions, elements }, carried)))
    }
}

impl<T: PlainElement, const D: usize> PgArray<T, D> {
    /// The array of vectors nested as deep as it has dimensions, each of whose lower bounds is 1.
    ///
    /// Vectors of one depth whose lengths differ are refused with the code `2202E`, an array past the
    /// server's limits with `54000`, and a NULL element of a domain that holds none with the domain's
    /// error. Vectors with no element give the empty array.
    #[track_caller]
    pub fn new(list: <Depth<D> as Nesting>::List<T>) -> Result<Self, SqlError>
    where
        Depth<D>: Nesting,
    {
        Self::with_settings(&Settings::default(), list)
    }
    /// As `new`, for elements of a domain whose checks of a NULL read a setting.
    #[track_caller]
    pub fn with_settings(settings: &Settings, list: <Depth<D> as Nesting>::List<T>) -> Result<Self, SqlError>
    where
        Depth<D>: Nesting,
    {
        Self::nested(settings, list, |_| Ok(None))
    }
    /// The array of its dimensions and its elements in a flat vector, in which the last dimension varies
    /// fastest. A number of elements that is not the product of the lengths, and a number of dimensions
    /// that is neither `D` nor none, are refused with the code `22023`, and the rest as `new` does.
    #[track_caller]
    pub fn of(dimensions: Vec<ArrayDimension>, elements: Vec<Option<T>>) -> Result<Self, SqlError> {
        Self::of_with_settings(&Settings::default(), dimensions, elements)
    }
    /// As `of`, for elements of a domain whose checks of a NULL read a setting.
    #[track_caller]
    pub fn of_with_settings(
        settings: &Settings,
        dimensions: Vec<ArrayDimension>,
        elements: Vec<Option<T>>,
    ) -> Result<Self, SqlError> {
        Self::declared(dimensions.len())?;
        Held::build(settings, dimensions, elements, None).map(Self::made)
    }
}

/// The array of a vector with no NULL.
impl<T: PlainElement> TryFrom<Vec<T>> for PgArray<T, 1> {
    type Error = SqlError;
    #[track_caller]
    fn try_from(list: Vec<T>) -> Result<Self, SqlError> {
        Self::new(list.into_iter().map(Some).collect())
    }
}

// The elements of an array of text made here.
#[track_caller]
fn checked_elements<T: TextElement>(
    settings: &Settings,
    kind: TextKind,
    collation: Option<&Collation>,
    elements: &mut [Option<T>],
) -> Result<Option<CarriedText>, SqlError> {
    let (kind, own) = T::declared_text().unwrap_or((kind, kind.default_collation()));
    let carried = CarriedText::of_settings(kind.name(), settings, kind, collation.unwrap_or(&own));
    for element in elements.iter_mut().flatten() {
        checked_text(kind.name(), settings, kind, element)?;
    }
    Ok(Some(carried))
}

macro_rules! text_constructors {
    ($($kind:ident $sql:literal: $new:ident $with:ident $of:ident $of_with:ident;)*) => {
        /// The arrays of text, which carry their elements' encoding and collation once: `text`, `varchar`,
        /// `bpchar` and `name` each have a constructor, whose array is compared as the server compares that
        /// type. An array of a domain over text takes any of them, and has its domain's own type and
        /// collation. A string the server's encoding does not hold is refused, and the settings must have that
        /// encoding: the call panics otherwise. What else is refused is refused as [`PgArray::new`] and
        /// [`PgArray::of`] do.
        impl<T: TextElement, const D: usize> PgArray<T, D> {
            $(#[doc = concat!("The array of `", $sql, "` of nested vectors, with the type's default collation, whose parts the settings give.")]
            #[track_caller]
            pub fn $new(settings: &Settings, list: <Depth<D> as Nesting>::List<T>) -> Result<Self, SqlError>
            where
                Depth<D>: Nesting,
            {
                Self::nested(settings, list, |elements| checked_elements(settings, TextKind::$kind, None, elements))
            }
            #[doc = concat!("The array of `", $sql, "` of nested vectors, with the collation given.")]
            #[track_caller]
            pub fn $with(
                settings: &Settings,
                list: <Depth<D> as Nesting>::List<T>,
                collation: &Collation,
            ) -> Result<Self, SqlError>
            where
                Depth<D>: Nesting,
            {
                Self::nested(settings, list, |elements| checked_elements(settings, TextKind::$kind, Some(collation), elements))
            }
            #[doc = concat!("The array of `", $sql, "` of its dimensions and its elements in a flat vector.")]
            #[track_caller]
            pub fn $of(
                settings: &Settings,
                dimensions: Vec<ArrayDimension>,
                mut elements: Vec<Option<T>>,
            ) -> Result<Self, SqlError> {
                Self::declared(dimensions.len())?;
                let text = checked_elements(settings, TextKind::$kind, None, &mut elements)?;
                Held::build(settings, dimensions, elements, text).map(Self::made)
            }
            #[doc = concat!("As the constructor of `", $sql, "` of dimensions, with the collation given.")]
            #[track_caller]
            pub fn $of_with(
                settings: &Settings,
                dimensions: Vec<ArrayDimension>,
                mut elements: Vec<Option<T>>,
                collation: &Collation,
            ) -> Result<Self, SqlError> {
                Self::declared(dimensions.len())?;
                let text = checked_elements(settings, TextKind::$kind, Some(collation), &mut elements)?;
                Held::build(settings, dimensions, elements, text).map(Self::made)
            })*
        }
    };
}
text_constructors! {
    Text "text": text text_with_collation text_of text_of_with_collation;
    Varchar "varchar": varchar varchar_with_collation varchar_of varchar_of_with_collation;
    Bpchar "bpchar": bpchar bpchar_with_collation bpchar_of bpchar_of_with_collation;
    Name "name": name name_with_collation name_of name_of_with_collation;
}

/// The server's `=`: of the same dimensions, lower bounds included, with equal elements, two NULL ones
/// among them. Arrays of text panic where they are of two server encodings, where their collations
/// conflict, and where a collation is not known, as that of an array a query computed is not.
impl<T: EqualElement, const D: usize> PartialEq for PgArray<T, D> {
    #[track_caller]
    fn eq(&self, other: &Self) -> bool {
        self.held == other.held
    }
}
impl<T: EqualElement, const D: usize> Eq for PgArray<T, D> {}
impl<T: EqualElement, const D: usize> Hash for PgArray<T, D> {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.held.hash(state);
    }
}
impl<T: OrderedElement, const D: usize> PartialOrd for PgArray<T, D> {
    #[track_caller]
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}
/// The server's order: element by element, a NULL one after every other, then by the number of elements,
/// the dimensions and their bounds. Arrays of text panic where their equality does, and where the order
/// of their collation is not implemented.
impl<T: OrderedElement, const D: usize> Ord for PgArray<T, D> {
    #[track_caller]
    fn cmp(&self, other: &Self) -> Ordering {
        self.held.cmp(&other.held)
    }
}

/// PostgreSQL's array syntax over each element's own text: `{1,NULL,3}`, or `[0:1]={1,2}` where a lower
/// bound is not 1. No setting of a session changes it.
impl<T: PrintedElement, const D: usize> fmt::Display for PgArray<T, D> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.held.printed())
    }
}
impl<T: Element, const D: usize> fmt::Debug for PgArray<T, D> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "PgArray({})", self.held.printed())
    }
}
/// The text, as a string.
impl<T: PrintedElement, const D: usize> serde::Serialize for PgArray<T, D> {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

impl<T: Element> Held<T> {
    /// Gives what the settings have to an array of text, or to each element that carries it.
    pub fn carry_settings(&mut self, settings: &Settings) {
        if let Some(text) = &mut self.text {
            text.carry(settings);
        } else if T::CARRIES {
            if let Some(parts) = self.parts.get_mut() {
                parts.elements.iter_mut().flatten().for_each(|item| item.carry(settings));
            } else if self.carried.is_none() {
                self.carried = Some(carried_part(settings));
            }
        }
    }
    /// Gives an array of text the collation of the column it was read from, where it has none. The
    /// settings, given after it, give the default collation its parts.
    pub fn carry_collation(&mut self, collation: Collation) {
        if let Some(text) = &mut self.text {
            text.collation.get_or_insert(collation);
        }
    }
}
impl<T: Element, const D: usize> CarriesSettings for PgArray<T, D> {
    fn carry_settings(&mut self, settings: &Settings) {
        self.held.carry_settings(settings);
    }
    fn carry_collation(&mut self, collation: Collation) {
        self.held.carry_collation(collation);
    }
}

// Keeps what the server sent, of which no more is read than the number of dimensions, but for elements the
// type may not hold.
impl<'a, T: Element + for<'x> FromSql<'x>, const D: usize> FromSql<'a> for PgArray<T, D> {
    fn from_sql(ty: &Type, raw: &'a [u8]) -> Result<Self, BoxError> {
        let element = element(ty).ok_or("not an array type")?;
        T::readable(element)?;
        let count = dimension_count(raw)?;
        if count != 0 && count != D {
            return Err(Box::new(DimensionError { found: count, declared: Self::DECLARED }));
        }
        let received = Received {
            item: element.clone(),
            bytes: raw.to_vec(),
            read: |ty, raw| Option::<T>::from_sql_nullable(ty, raw),
        };
        let parts = if T::may_refuse() { OnceLock::from(read_parts(&received)?) } else { OnceLock::new() };
        Ok(Self::made(Held {
            received: Some(received),
            count,
            parts,
            text: T::own_text().map(|_| CarriedText { kind: kind_of(element), encoding: None, collation: None }),
            carried: None,
            form: Form::new(),
        }))
    }
    fn accepts(ty: &Type) -> bool {
        accepts(ty, <T as FromSql>::accepts)
    }
}
impl<T: Element + ToSql, const D: usize> ToSql for PgArray<T, D> {
    fn to_sql(&self, ty: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
        self.held.write(ty, out)
    }
    fn accepts(ty: &Type) -> bool {
        accepts(ty, <T as ToSql>::accepts)
    }
    to_sql_checked!();
}

// An array is an element of an array of a domain over an array type.
impl<T: Element, const D: usize> Element for PgArray<T, D> {
    const DELIMITER: char = T::DELIMITER;
    const CARRIES: bool = true;
    fn element_text(&self) -> String {
        self.held.printed()
    }
    fn is_identical_element(&self, other: &Self) -> bool {
        self.is_identical(other)
    }
    fn carry(&mut self, settings: &Settings) {
        self.carry_settings(settings);
    }
    fn hold(&mut self, field: &FieldType, settings: &Settings) -> Result<(), SqlError> {
        let kind = field.collated().map_or(TextKind::Text, |(kind, _)| *kind);
        if let (Some(text), Some((_, collation))) = (&mut self.held.text, field.collated()) {
            let other = std::mem::replace(&mut text.kind, kind) != kind;
            self.under_collation(&collation.within(settings));
            if other && kind == TextKind::Name {
                self.held.change(|item| checked_text(kind.name(), settings, kind, item))?;
            }
        }
        if field.modifier() < 0 {
            return Ok(());
        }
        self.modify(kind, field.modifier(), settings)
    }
    fn modify(&mut self, kind: TextKind, modifier: i32, settings: &Settings) -> Result<(), SqlError> {
        self.held.change(|item| item.modify(kind, modifier, settings))
    }
    fn under_collation(&mut self, collation: &Collation) {
        if let Some(text) = &mut self.held.text {
            let own = text.collation.as_ref().is_some_and(|own| own.name == collation.name && own.is_default == collation.is_default);
            if !own {
                text.collation = Some(collation.clone());
            }
        }
    }
    fn readable(ty: &Type) -> Result<(), BoxError> {
        element(ty).map_or(Ok(()), T::readable)
    }
    fn may_refuse() -> bool {
        T::may_refuse()
    }
}
impl<T: Element, const D: usize> PlainElement for PgArray<T, D> {}
impl<T: PrintedElement, const D: usize> PrintedElement for PgArray<T, D> {}
impl<T: EqualElement, const D: usize> EqualElement for PgArray<T, D> {
    fn equals_element(&self, other: &Self, under: Option<Compared<'_>>) -> bool {
        self.held.equals(&other.held, under)
    }
    fn element_key(&self, under: Option<Compared<'_>>) -> String {
        self.held.key_under(under)
    }
}
impl<T: OrderedElement, const D: usize> OrderedElement for PgArray<T, D> {
    fn compare_element(&self, other: &Self, under: Option<Compared<'_>>) -> Ordering {
        self.held.order(&other.held, under)
    }
}
impl<T: ParsedElement, const D: usize> ParsedElement for PgArray<T, D> {
    fn parse_element(settings: &Settings, text: &str) -> Result<Self, SqlError> {
        Self::parse(settings, text)
    }
}

/// What an enum of arrays of several dimension counts does beside being one, for generated code:
/// `array_union!(Array1Or2, D1 = 1, D2 = 2)`, the counts ascending. An empty array is of the lowest.
#[doc(hidden)]
#[macro_export]
macro_rules! array_union {
    ($name:ident, $low:ident = $lowest:literal $(, $variant:ident = $count:literal)*) => {
        impl<T: $crate::Element> $name<T> {
            /// Each dimension's lower bound and length; none for the empty array.
            #[track_caller]
            pub fn dimensions(&self) -> &[$crate::ArrayDimension] {
                $crate::array::AnyArray::held(self).dimensions()
            }
            /// The number of dimensions, 0 for the empty array.
            pub fn dimension_count(&self) -> usize {
                match self {
                    Self::$low(array) => array.dimension_count(),
                    $(Self::$variant(array) => array.dimension_count(),)*
                }
            }
            /// Whether the dimensions are the same and each element is the other array's, not merely equal
            /// to it.
            #[track_caller]
            pub fn is_identical(&self, other: &Self) -> bool {
                $crate::array::AnyArray::held(self).is_identical($crate::array::AnyArray::held(other))
            }
            /// A string two arrays share exactly when they are equal.
            #[track_caller]
            pub fn key(&self) -> ::std::string::String
            where
                T: $crate::EqualElement,
            {
                $crate::array::AnyArray::held(self).key()
            }
        }
        impl<T: $crate::Element> $crate::array::AnyArray for $name<T> {
            type Item = T;
            fn held(&self) -> &$crate::array::Held<T> {
                match self {
                    Self::$low(array) => $crate::array::AnyArray::held(array),
                    $(Self::$variant(array) => $crate::array::AnyArray::held(array),)*
                }
            }
        }
        impl<T: ::core::clone::Clone> ::core::clone::Clone for $name<T> {
            fn clone(&self) -> Self {
                match self {
                    Self::$low(array) => Self::$low(::core::clone::Clone::clone(array)),
                    $(Self::$variant(array) => Self::$variant(::core::clone::Clone::clone(array)),)*
                }
            }
        }
        impl<T: $crate::EqualElement> ::core::cmp::PartialEq for $name<T> {
            #[track_caller]
            fn eq(&self, other: &Self) -> bool {
                $crate::array::AnyArray::held(self) == $crate::array::AnyArray::held(other)
            }
        }
        impl<T: $crate::EqualElement> ::core::cmp::Eq for $name<T> {}
        impl<T: $crate::EqualElement> ::core::hash::Hash for $name<T> {
            fn hash<H: ::core::hash::Hasher>(&self, state: &mut H) {
                ::core::hash::Hash::hash($crate::array::AnyArray::held(self), state);
            }
        }
        impl<T: $crate::OrderedElement> ::core::cmp::PartialOrd for $name<T> {
            #[track_caller]
            fn partial_cmp(&self, other: &Self) -> ::core::option::Option<::core::cmp::Ordering> {
                ::core::option::Option::Some(::core::cmp::Ord::cmp(self, other))
            }
        }
        impl<T: $crate::OrderedElement> ::core::cmp::Ord for $name<T> {
            #[track_caller]
            fn cmp(&self, other: &Self) -> ::core::cmp::Ordering {
                ::core::cmp::Ord::cmp($crate::array::AnyArray::held(self), $crate::array::AnyArray::held(other))
            }
        }
        impl<T: $crate::PrintedElement> ::core::fmt::Display for $name<T> {
            fn fmt(&self, formatter: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
                formatter.write_str(&$crate::array::AnyArray::held(self).printed())
            }
        }
        impl<T: $crate::Element> ::core::fmt::Debug for $name<T> {
            fn fmt(&self, formatter: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
                formatter.write_fmt(::core::format_args!("PgArray({})", $crate::array::AnyArray::held(self).printed()))
            }
        }
        /// The text, as a string.
        impl<T: $crate::PrintedElement> $crate::array::serde::Serialize for $name<T> {
            fn serialize<S: $crate::array::serde::Serializer>(
                &self,
                serializer: S,
            ) -> ::core::result::Result<S::Ok, S::Error> {
                serializer.collect_str(self)
            }
        }
        impl<T: $crate::Element> $crate::CarriesSettings for $name<T> {
            fn carry_settings(&mut self, settings: &$crate::Settings) {
                match self {
                    Self::$low(array) => $crate::CarriesSettings::carry_settings(array, settings),
                    $(Self::$variant(array) => $crate::CarriesSettings::carry_settings(array, settings),)*
                }
            }
            fn carry_collation(&mut self, collation: $crate::Collation) {
                match self {
                    Self::$low(array) => $crate::CarriesSettings::carry_collation(array, collation),
                    $(Self::$variant(array) => $crate::CarriesSettings::carry_collation(array, collation),)*
                }
            }
        }
        // It is an element as the type beneath a domain is.
        impl<T: $crate::Element> $crate::Element for $name<T> {
            const DELIMITER: char = <T as $crate::Element>::DELIMITER;
            const CARRIES: bool = true;
            fn element_text(&self) -> ::std::string::String {
                $crate::array::AnyArray::held(self).printed()
            }
            fn is_identical_element(&self, other: &Self) -> bool {
                self.is_identical(other)
            }
            fn carry(&mut self, settings: &$crate::Settings) {
                $crate::CarriesSettings::carry_settings(self, settings);
            }
            fn hold(
                &mut self,
                field: &$crate::composite::FieldType,
                settings: &$crate::Settings,
            ) -> ::core::result::Result<(), $crate::SqlError> {
                match self {
                    Self::$low(array) => $crate::Element::hold(array, field, settings),
                    $(Self::$variant(array) => $crate::Element::hold(array, field, settings),)*
                }
            }
            fn modify(
                &mut self,
                kind: $crate::element::TextKind,
                modifier: i32,
                settings: &$crate::Settings,
            ) -> ::core::result::Result<(), $crate::SqlError> {
                match self {
                    Self::$low(array) => $crate::Element::modify(array, kind, modifier, settings),
                    $(Self::$variant(array) => $crate::Element::modify(array, kind, modifier, settings),)*
                }
            }
            fn under_collation(&mut self, collation: &$crate::Collation) {
                match self {
                    Self::$low(array) => $crate::Element::under_collation(array, collation),
                    $(Self::$variant(array) => $crate::Element::under_collation(array, collation),)*
                }
            }
            fn readable(
                ty: &$crate::array::postgres_types::Type,
            ) -> ::core::result::Result<(), $crate::array::BoxError> {
                <$crate::PgArray<T, $lowest> as $crate::Element>::readable(ty)
            }
            fn may_refuse() -> bool {
                <T as $crate::Element>::may_refuse()
            }
        }
        impl<T: $crate::Element> $crate::PlainElement for $name<T> {}
        impl<T: $crate::PrintedElement> $crate::PrintedElement for $name<T> {}
        impl<T: $crate::EqualElement> $crate::EqualElement for $name<T> {
            fn equals_element(
                &self,
                other: &Self,
                under: ::core::option::Option<$crate::element::Compared<'_>>,
            ) -> bool {
                $crate::array::AnyArray::held(self).equals($crate::array::AnyArray::held(other), under)
            }
            fn element_key(
                &self,
                under: ::core::option::Option<$crate::element::Compared<'_>>,
            ) -> ::std::string::String {
                $crate::array::AnyArray::held(self).key_under(under)
            }
        }
        impl<T: $crate::OrderedElement> $crate::OrderedElement for $name<T> {
            fn compare_element(
                &self,
                other: &Self,
                under: ::core::option::Option<$crate::element::Compared<'_>>,
            ) -> ::core::cmp::Ordering {
                $crate::array::AnyArray::held(self).order($crate::array::AnyArray::held(other), under)
            }
        }
        impl<T: $crate::ParsedElement> $crate::ParsedElement for $name<T> {
            fn parse_element(
                settings: &$crate::Settings,
                text: &str,
            ) -> ::core::result::Result<Self, $crate::SqlError> {
                let read = $crate::PgArray::<T, $lowest>::parse(settings, text).map(Self::$low);
                $(let read = match read {
                    // It has another number of dimensions.
                    ::core::result::Result::Err(error) if error.code() == "22023" => {
                        $crate::PgArray::<T, $count>::parse(settings, text).map(Self::$variant)
                    }
                    read => read,
                };)*
                read
            }
        }
        impl<'a, T> $crate::array::postgres_types::FromSql<'a> for $name<T>
        where
            T: $crate::Element + for<'x> $crate::array::postgres_types::FromSql<'x>,
        {
            fn from_sql(
                ty: &$crate::array::postgres_types::Type,
                raw: &'a [u8],
            ) -> ::core::result::Result<Self, $crate::array::BoxError> {
                match $crate::array::dimension_count(raw)? {
                    0 | $lowest => $crate::array::postgres_types::FromSql::from_sql(ty, raw).map(Self::$low),
                    $($count => $crate::array::postgres_types::FromSql::from_sql(ty, raw).map(Self::$variant),)*
                    found => ::core::result::Result::Err(::std::boxed::Box::new($crate::DimensionError {
                        found,
                        declared: &[$lowest $(, $count)*],
                    })),
                }
            }
            fn accepts(ty: &$crate::array::postgres_types::Type) -> bool {
                $crate::array::accepts(ty, <T as $crate::array::postgres_types::FromSql>::accepts)
            }
        }
        impl<T: $crate::Element + $crate::array::postgres_types::ToSql> $crate::array::postgres_types::ToSql for $name<T> {
            fn to_sql(
                &self,
                ty: &$crate::array::postgres_types::Type,
                out: &mut $crate::array::bytes::BytesMut,
            ) -> ::core::result::Result<$crate::array::postgres_types::IsNull, $crate::array::BoxError> {
                $crate::array::AnyArray::held(self).write(ty, out)
            }
            fn accepts(ty: &$crate::array::postgres_types::Type) -> bool {
                $crate::array::accepts(ty, <T as $crate::array::postgres_types::ToSql>::accepts)
            }
            fn to_sql_checked(
                &self,
                ty: &$crate::array::postgres_types::Type,
                out: &mut $crate::array::bytes::BytesMut,
            ) -> ::core::result::Result<$crate::array::postgres_types::IsNull, $crate::array::BoxError> {
                $crate::array::write_checked(self, ty, out)
            }
        }
    };
}
