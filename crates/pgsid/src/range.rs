//! PostgreSQL's ranges and multiranges, each range type of PostgreSQL a type of its own.

use std::cmp::Ordering;
use std::fmt;
use std::hash::{Hash, Hasher};
use std::marker::PhantomData;
use std::ops::Bound;
use std::str::FromStr;
use std::sync::OnceLock;

use bytes::{Buf, BufMut, BytesMut};
use postgres_protocol::types::{self as protocol, RangeBound};
use postgres_types::{to_sql_checked, FromSql, IsNull, Kind, ToSql, Type};

use super::array::{quoted, BoxError};
use super::check::refusal;
use super::element::{
    name_cut, part, Compared, Element, EqualElement, OrderedElement, ParsedElement, PlainElement, PrintedElement, TextKind,
};
use super::evaluator::{checkruntime as runtime, pg_catalog as operations};
use super::held::{carried_part, checked_text, CarriedText, Form, Received};
use super::server_encoding::{same, CarriesSettings};
use super::{wrap, Collation, Date, Numeric, ServerEncoding, Settings, SqlError, Timestamp, Timestamptz};

/// A range type's name: its schema's and its own.
#[doc(hidden)]
pub type TypeName = (&'static str, &'static str);

/// What tells a range type apart from every other, over the same subtype too: a type with no values, such
/// as [`range_types::Int4Range`](crate::range_types::Int4Range), or one generated for a range type of a
/// project.
pub trait RangeType: 'static {
    /// The value of a bound.
    type Bound: Element;
    #[doc(hidden)]
    const RANGE: TypeName;
    #[doc(hidden)]
    const MULTIRANGE: TypeName;
    /// The collation that orders the bounds, where the subtype has one, and the text type the bounds are, or
    /// are arrays of.
    #[doc(hidden)]
    fn text() -> Option<(TextKind, Collation)> {
        None
    }
}
/// A range type whose bounds are ordered here as the server orders them, and brought to the form it stores.
pub trait CheckedRangeType: RangeType<Bound: OrderedElement> {
    /// The value after a bound's, for a type whose canonical function writes a range by `[` and `)`; none
    /// where it leaves the bound as it is.
    #[doc(hidden)]
    fn next(_: &Self::Bound) -> Result<Option<Self::Bound>, SqlError> {
        Ok(None)
    }
}
/// A range type whose bounds only the server orders.
pub trait UncheckedRangeType: RangeType {}
/// A range type whose text no setting changes the reading of.
pub trait PlainRangeType: RangeType {}

fn printed((schema, name): TypeName) -> String {
    if schema == "pg_catalog" {
        name.to_owned()
    } else {
        format!("{schema}.{name}")
    }
}

type Bounds<B> = (Bound<B>, Bound<B>);

struct Held<B> {
    name: TypeName,
    received: Option<Received<B>>,
    bounds: OnceLock<Bounds<B>>,
    text: Option<CarriedText>,
    // The settings the bounds carry a part of, where the client gave them.
    carried: Option<Box<Settings>>,
    form: Form<runtime::RangeValue>,
}
impl<B: Clone> Clone for Held<B> {
    fn clone(&self) -> Self {
        Self {
            name: self.name,
            received: self.received.clone(),
            bounds: self.bounds.clone(),
            text: self.text.clone(),
            carried: self.carried.clone(),
            form: self.form.clone(),
        }
    }
}

/// A range of any type, for generated code. The empty one holds nothing.
#[doc(hidden)]
#[derive(Clone)]
pub struct HeldRange<B>(Option<Box<Held<B>>>);

/// A range type's value, checked or not, for generated code.
#[doc(hidden)]
pub trait AnyRange: CarriesSettings {
    type Bound: Element;
    fn held(&self) -> &HeldRange<Self::Bound>;
}
/// A multirange type's value, checked or not, for generated code.
#[doc(hidden)]
pub trait AnyMultirange {
    type Range: AnyRange;
    fn held(&self) -> &HeldMultirange<Self::Range>;
}

fn value<B>(bound: &Bound<B>) -> Option<&B> {
    match bound {
        Bound::Included(value) | Bound::Excluded(value) => Some(value),
        Bound::Unbounded => None,
    }
}
fn value_mut<B>(bound: &mut Bound<B>) -> Option<&mut B> {
    match bound {
        Bound::Included(value) | Bound::Excluded(value) => Some(value),
        Bound::Unbounded => None,
    }
}
// Whether two bounds are both absent, or inclusive alike with values that are the same.
fn alike<B>(left: &Bound<B>, right: &Bound<B>, same: impl Fn(&B, &B) -> bool) -> bool {
    match (left, right) {
        (Bound::Included(left), Bound::Included(right)) | (Bound::Excluded(left), Bound::Excluded(right)) => {
            same(left, right)
        }
        (Bound::Unbounded, Bound::Unbounded) => true,
        _ => false,
    }
}

impl<B: Element> HeldRange<B> {
    fn made(name: TypeName, bounds: Bounds<B>, text: Option<CarriedText>) -> Self {
        Self(Some(Box::new(Held {
            name,
            received: None,
            bounds: OnceLock::from(bounds),
            text,
            carried: None,
            form: Form::new(),
        })))
    }

    // Keeps what the server sent, of which no more is read than whether it is the empty range, but for bounds
    // the subtype may not hold.
    fn received(name: TypeName, text: Option<(TextKind, Collation)>, received: Received<B>) -> Result<Self, BoxError> {
        if received.bytes == [1] {
            return Ok(Self(None));
        }
        let bounds = if B::may_refuse() { OnceLock::from(read_bounds(&received)?) } else { OnceLock::new() };
        Ok(Self(Some(Box::new(Held {
            name,
            received: Some(received),
            bounds,
            text: text.map(|(kind, collation)| CarriedText { kind, encoding: None, collation: Some(collation) }),
            carried: None,
            form: Form::new(),
        }))))
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_none()
    }
    /// The bounds; none for the empty range.
    #[track_caller]
    pub fn bounds(&self) -> Option<&(Bound<B>, Bound<B>)> {
        let held = self.0.as_deref()?;
        Some(held.bounds.get_or_init(|| {
            let received = held.received.as_ref().expect("a range is made or received");
            let mut bounds = read_bounds(received)
                .unwrap_or_else(|error| panic!("pgsid: the server sent a malformed {}: {error}", printed(held.name)));
            if let Some(settings) = &held.carried {
                carry(&mut bounds, settings);
            }
            bounds
        }))
    }
    fn into_bounds(self) -> Option<Bounds<B>> {
        self.bounds();
        self.0?.bounds.into_inner()
    }

    /// The evaluator's form of the range, which `make` gives of its bounds with whether it is kept.
    #[track_caller]
    pub fn form(
        &self,
        maker: (&'static str, &'static str),
        settings: Option<&Settings>,
        make: impl FnOnce(Option<&(Bound<B>, Bound<B>)>) -> (runtime::RangeValue, bool),
    ) -> runtime::RangeValue {
        match &self.0 {
            Some(held) => held.form.get(maker, settings, || make(self.bounds())),
            None => make(None).0,
        }
    }

    // PostgreSQL's range syntax over the text `bound` gives of each present bound.
    #[track_caller]
    fn text(&self, bound: impl Fn(&B) -> String) -> String {
        let Some((lower, upper)) = self.bounds() else { return "empty".to_owned() };
        let text = |side: &Bound<B>| value(side).map_or_else(String::new, &bound);
        let open = if matches!(lower, Bound::Included(_)) { '[' } else { '(' };
        let close = if matches!(upper, Bound::Included(_)) { ']' } else { ')' };
        format!("{open}{},{}{close}", text(lower), text(upper))
    }
    #[track_caller]
    fn alike(&self, other: &Self, same: impl Fn(&B, &B) -> bool) -> bool {
        match (self.bounds(), other.bounds()) {
            (Some(left), Some(right)) => alike(&left.0, &right.0, &same) && alike(&left.1, &right.1, &same),
            (left, right) => left.is_none() && right.is_none(),
        }
    }

    // Writes the range: the bytes the server sent, where they are of the same subtype.
    fn write(&self, subtype: &Type, out: &mut BytesMut) -> Result<(), BoxError>
    where
        B: ToSql,
    {
        let received = self.0.as_ref().and_then(|held| held.received.as_ref());
        if let Some(received) = received.filter(|received| received.item.oid() == subtype.oid()) {
            out.put_slice(&received.bytes);
            return Ok(());
        }
        let Some((lower, upper)) = self.bounds() else {
            protocol::empty_range_to_sql(out);
            return Ok(());
        };
        protocol::range_to_sql(|out| write_bound(subtype, lower, out), |out| write_bound(subtype, upper, out), out)
    }

    fn carry_settings(&mut self, settings: &Settings) {
        let Some(held) = self.0.as_deref_mut() else { return };
        if let Some(text) = &mut held.text {
            text.carry(settings);
        }
        if B::CARRIES {
            if let Some(bounds) = held.bounds.get_mut() {
                carry(bounds, settings);
            } else if held.carried.is_none() {
                held.carried = Some(carried_part(settings));
            }
        }
    }
}

fn carry<B: Element>((lower, upper): &mut Bounds<B>, settings: &Settings) {
    [lower, upper].into_iter().filter_map(value_mut).for_each(|value| value.carry(settings));
}

fn read_bounds<B>(Received { item, bytes, read }: &Received<B>) -> Result<Bounds<B>, BoxError> {
    let bound = |bound: RangeBound<Option<&[u8]>>| {
        Ok::<_, BoxError>(match bound {
            RangeBound::Inclusive(value) => Bound::Included(read(item, value)?),
            RangeBound::Exclusive(value) => Bound::Excluded(read(item, value)?),
            RangeBound::Unbounded => Bound::Unbounded,
        })
    };
    match protocol::range_from_sql(bytes)? {
        protocol::Range::Nonempty(lower, upper) => Ok((bound(lower)?, bound(upper)?)),
        protocol::Range::Empty => Err("it is empty and has bounds".into()),
    }
}
fn write_bound<B: ToSql>(
    subtype: &Type,
    bound: &Bound<B>,
    out: &mut BytesMut,
) -> Result<RangeBound<postgres_protocol::IsNull>, BoxError> {
    let null = |value: IsNull| match value {
        IsNull::Yes => postgres_protocol::IsNull::Yes,
        IsNull::No => postgres_protocol::IsNull::No,
    };
    Ok(match bound {
        Bound::Included(value) => RangeBound::Inclusive(null(value.to_sql(subtype, out)?)),
        Bound::Excluded(value) => RangeBound::Exclusive(null(value.to_sql(subtype, out)?)),
        Bound::Unbounded => RangeBound::Unbounded,
    })
}

// How the bounds of ranges compared together are compared, which are of one encoding: under their type's
// collation, with what any of them knows of it.
#[track_caller]
fn compared_under<'a, B: 'a>(
    function: &'a str,
    ranges: impl IntoIterator<Item = &'a HeldRange<B>>,
) -> Option<Compared<'a>> {
    let mut encoding: Option<ServerEncoding> = None;
    let mut found: Option<(&CarriedText, &Collation)> = None;
    for text in ranges.into_iter().filter_map(|range| range.0.as_ref()?.text.as_ref()) {
        same(function, encoding, text.encoding);
        encoding = encoding.or(text.encoding);
        if let Some(collation) = &text.collation {
            if found.is_none_or(|(_, known)| !known.ordered()) {
                found = Some((text, collation));
            }
        }
    }
    found.map(|(text, collation)| Compared { function, padded: text.kind == TextKind::Bpchar, collation })
}

impl<B: EqualElement> HeldRange<B> {
    #[track_caller]
    fn equals(&self, other: &Self, under: Option<Compared<'_>>) -> bool {
        self.alike(other, |left, right| left.equals_element(right, under))
    }
    #[track_caller]
    fn key(&self) -> String {
        let under = compared_under("range_eq", [self]);
        self.text(|value| quoted(&value.element_key(under)))
    }
}

// The ranks of the ends of each list's ranges, by the places of their bounds' values among all of them.
#[track_caller]
fn ranked<const N: usize, B: OrderedElement>(
    under: Option<Compared<'_>>,
    lists: [&[&HeldRange<B>]; N],
) -> [operations::RangeEndsList; N] {
    let values: Vec<&B> = lists
        .iter()
        .flat_map(|list| list.iter())
        .filter_map(|range| range.bounds())
        .flat_map(|(lower, upper)| [value(lower), value(upper)])
        .flatten()
        .collect();
    let mut order: Vec<usize> = (0..values.len()).collect();
    order.sort_by(|left, right| values[*left].compare_element(values[*right], under));
    let mut places = vec![0; values.len()];
    let mut place = 0;
    for pair in order.windows(2) {
        if values[pair[0]].compare_element(values[pair[1]], under).is_ne() {
            place += 1;
        }
        places[pair[1]] = place;
    }
    // The values were taken in the order the ends are asked for.
    let mut places = places.into_iter();
    let mut place = || places.next().expect("a present bound has a place");
    lists.map(|list| operations::RangeEndsList {
        ranges: list
            .iter()
            .map(|range| match range.bounds() {
                None => operations::RangeEnds { lower: operations::range_empty_rank(), upper: operations::range_empty_rank() },
                Some((lower, upper)) => operations::RangeEnds {
                    lower: match lower {
                        Bound::Unbounded => operations::range_unbounded_lower_rank(),
                        bound => operations::range_lower_rank(place(), matches!(bound, Bound::Included(_))),
                    },
                    upper: match upper {
                        Bound::Unbounded => operations::range_unbounded_upper_rank(),
                        bound => operations::range_upper_rank(place(), matches!(bound, Bound::Included(_))),
                    },
                },
            })
            .collect(),
    })
}
#[track_caller]
fn compared<B: OrderedElement>(function: &str, left: &[&HeldRange<B>], right: &[&HeldRange<B>]) -> Ordering {
    let under = compared_under(function, left.iter().chain(right).copied());
    let [left, right] = ranked(under, [left, right]);
    operations::multirange_ranks_order(&left, &right).cmp(&0)
}

// The range of two bounds in the form the server stores it, or the server's error refusing them.
#[track_caller]
fn checked<M: CheckedRangeType>(
    mut lower: Bound<M::Bound>,
    mut upper: Bound<M::Bound>,
    text: Option<CarriedText>,
) -> Result<HeldRange<M::Bound>, SqlError> {
    let name = printed(M::RANGE);
    let holds_nothing = |lower: &Bound<M::Bound>, upper: &Bound<M::Bound>| {
        let (Some(low), Some(high)) = (value(lower), value(upper)) else { return Ok(false) };
        let under = text.as_ref().and_then(|text| {
            let collation = text.collation.as_ref()?;
            Some(Compared { function: &name, padded: text.kind == TextKind::Bpchar, collation })
        });
        let order = low.compare_element(high, under) as i32;
        let included = |bound: &Bound<M::Bound>| matches!(bound, Bound::Included(_));
        match operations::range_bounds_empty(order, included(lower), included(upper)) {
            runtime::BoolValue::Value(empty) => Ok(empty),
            runtime::BoolValue::Error(error) => Err(refusal(error)),
            _ => unreachable!("two bounds in their order are decided"),
        }
    };
    if holds_nothing(&lower, &upper)? {
        return Ok(HeldRange(None));
    }
    if let Bound::Excluded(value) = &lower {
        if let Some(next) = M::next(value)? {
            lower = Bound::Included(next);
        }
    }
    if let Bound::Included(value) = &upper {
        if let Some(next) = M::next(value)? {
            upper = Bound::Excluded(next);
        }
    }
    if holds_nothing(&lower, &upper)? {
        return Ok(HeldRange(None));
    }
    Ok(HeldRange::made(M::RANGE, (lower, upper), text))
}
// The range of two bounds as they are given.
fn unchecked<M: UncheckedRangeType>(
    lower: Bound<M::Bound>,
    upper: Bound<M::Bound>,
    text: Option<CarriedText>,
) -> Result<HeldRange<M::Bound>, SqlError> {
    Ok(HeldRange::made(M::RANGE, (lower, upper), text))
}

#[track_caller]
fn carried_text<M: RangeType>(settings: &Settings) -> Option<CarriedText> {
    M::text().map(|(kind, collation)| CarriedText::of_settings(&printed(M::RANGE), settings, kind, &collation))
}

// What the text of a range has: none where it is `empty`, and otherwise its bounds, each read by the subtype.
#[track_caller]
fn parsed_bounds<M: RangeType<Bound: ParsedElement>>(
    settings: &Settings,
    text: &str,
) -> Result<Option<Bounds<M::Bound>>, SqlError> {
    let plan = operations::prepare_range_text(wrap::text(text));
    match operations::range_text_state(plan.clone()) {
        runtime::BoolValue::Value(true) => return Ok(None),
        runtime::BoolValue::Value(false) => {}
        runtime::BoolValue::Error(error) => return Err(refusal(error)),
        _ => unreachable!("a present text is read as a range or refused"),
    }
    let runtime::TextValue::Value(flags) = operations::range_text_flags(plan.clone()) else {
        unreachable!("a range that is not empty has flags")
    };
    let runtime::Int4Value::Value(flags) = operations::range_bound_flags(&flags) else {
        unreachable!("the flags of a text that is read are such as [)")
    };
    let bound = |upper: bool| {
        let runtime::TextValue::Value(text) = operations::range_text_bound(plan.clone(), upper) else {
            return Ok(Bound::Unbounded);
        };
        // A name is cut before a domain over it checks it.
        let name = matches!((M::text(), M::Bound::own_text()), (Some((TextKind::Name, _)), Some(_)));
        let cut = name.then(|| name_cut(settings, &text)).flatten();
        let value = M::Bound::parse_element(settings, cut.as_ref().unwrap_or(&text))?;
        Ok(if flags & if upper { 2 } else { 1 } != 0 { Bound::Included(value) } else { Bound::Excluded(value) })
    };
    Ok(Some((bound(false)?, bound(true)?)))
}

/// A multirange of any type, for generated code.
#[doc(hidden)]
pub struct HeldMultirange<R> {
    name: TypeName,
    received: Option<Received<R>>,
    ranges: OnceLock<Vec<R>>,
    // The settings the ranges carry a part of, where the client gave them.
    carried: Option<Box<Settings>>,
    form: Form<runtime::MultirangeValue>,
}
impl<R: Clone> Clone for HeldMultirange<R> {
    fn clone(&self) -> Self {
        Self {
            name: self.name,
            received: self.received.clone(),
            ranges: self.ranges.clone(),
            carried: self.carried.clone(),
            form: self.form.clone(),
        }
    }
}
impl<R: AnyRange> HeldMultirange<R> {
    fn made(name: TypeName, ranges: Vec<R>) -> Self {
        Self { name, received: None, ranges: OnceLock::from(ranges), carried: None, form: Form::new() }
    }
    fn received(name: TypeName, received: Received<R>) -> Result<Self, BoxError> {
        let ranges = if R::Bound::may_refuse() { OnceLock::from(read_ranges(&received)?) } else { OnceLock::new() };
        Ok(Self { name, received: Some(received), ranges, carried: None, form: Form::new() })
    }

    fn is_empty(&self) -> bool {
        match (&self.received, self.ranges.get()) {
            (Some(received), None) if received.bytes.len() >= 4 => received.bytes[..4] == [0; 4],
            _ => self.ranges().is_empty(),
        }
    }
    #[track_caller]
    pub fn ranges(&self) -> &[R] {
        self.ranges.get_or_init(|| {
            let received = self.received.as_ref().expect("a multirange is made or received");
            let mut ranges = read_ranges(received)
                .unwrap_or_else(|error| panic!("pgsid: the server sent a malformed {}: {error}", printed(self.name)));
            if let Some(settings) = &self.carried {
                ranges.iter_mut().for_each(|range| range.carry_settings(settings));
            }
            ranges
        })
    }
    fn held(&self) -> Vec<&HeldRange<R::Bound>> {
        self.ranges().iter().map(AnyRange::held).collect()
    }

    /// The evaluator's form of the multirange, which `make` gives of its ranges with whether it is kept.
    #[track_caller]
    pub fn form(
        &self,
        maker: (&'static str, &'static str),
        settings: Option<&Settings>,
        make: impl FnOnce(&[R]) -> (runtime::MultirangeValue, bool),
    ) -> runtime::MultirangeValue {
        self.form.get(maker, settings, || make(self.ranges()))
    }

    fn write(&self, subtype: &Type, out: &mut BytesMut) -> Result<(), BoxError>
    where
        R::Bound: ToSql,
    {
        if let Some(received) = self.received.as_ref().filter(|received| received.item.oid() == subtype.oid()) {
            out.put_slice(&received.bytes);
            return Ok(());
        }
        let ranges = self.ranges();
        out.put_i32(i32::try_from(ranges.len())?);
        for range in ranges {
            let start = out.len();
            out.put_i32(0);
            range.held().write(subtype, out)?;
            let length = i32::try_from(out.len() - start - 4)?;
            out[start..start + 4].copy_from_slice(&length.to_be_bytes());
        }
        Ok(())
    }

    fn carry_settings(&mut self, settings: &Settings) {
        if let Some(ranges) = self.ranges.get_mut() {
            ranges.iter_mut().for_each(|range| range.carry_settings(settings));
        } else if self.carried.is_none() {
            self.carried = Some(carried_part(settings));
        }
    }
}

// The binary format is the number of ranges, then each one's length and bytes.
fn read_ranges<R>(Received { item, bytes, read }: &Received<R>) -> Result<Vec<R>, BoxError> {
    let mut raw = bytes.as_slice();
    if raw.len() < 4 {
        return Err("its header is cut short".into());
    }
    let count = usize::try_from(raw.get_i32())
        .ok()
        .filter(|count| *count <= raw.len() / 4)
        .ok_or("it has fewer ranges than it says")?;
    let mut ranges = Vec::with_capacity(count);
    for _ in 0..count {
        if raw.len() < 4 {
            return Err("its ranges are cut short".into());
        }
        let length = usize::try_from(raw.get_i32()).map_err(|_| "a range is absent")?;
        let (range, rest) = raw.split_at_checked(length).ok_or("a range is cut short")?;
        ranges.push(read(item, Some(range))?);
        raw = rest;
    }
    if !raw.is_empty() {
        return Err("bytes follow its ranges".into());
    }
    Ok(ranges)
}

// The ranges a multirange's text has, each read as its type's own text.
#[track_caller]
fn parsed_ranges<R>(text: &str, read: impl Fn(&str) -> Result<R, SqlError>) -> Result<Vec<R>, SqlError> {
    let mut ranges = Vec::new();
    let mut plan = operations::prepare_multirange_text(wrap::text(text));
    // The reader is told that a range was read, and asks nothing of it.
    let present = runtime::range_from_profiled_bounds(
        "pg_catalog.int4range",
        "pg_catalog.int4",
        2,
        true,
        false,
        false,
        runtime::ArrayElement::Null,
        runtime::ArrayElement::Null,
        runtime::make_range_support(0, 0),
    );
    while operations::multirange_text_has_member(&plan) {
        let runtime::TextValue::Value(range) = operations::multirange_text_member(&plan) else {
            unreachable!("a member of a multirange's text is a text")
        };
        ranges.push(read(&range)?);
        plan = operations::append_multirange_text(plan, present.clone());
    }
    if let runtime::OptionalSqlError::Error(error) = plan.error {
        return Err(refusal(error));
    }
    Ok(ranges)
}

// The subtype of the range or multirange type named, or of a domain over it. A multirange type a schema
// declares has its subtype once its client's types resolve it.
fn subtype(ty: &Type, name: TypeName) -> Option<&Type> {
    match ty.kind() {
        Kind::Domain(base) => subtype(base, name),
        Kind::Range(subtype) | Kind::Multirange(subtype) => ((ty.schema(), ty.name()) == name).then_some(subtype),
        _ => None,
    }
}

/// A PostgreSQL range over a subtype whose value is `B`, in the form the server stores it: an `int4range`
/// made to include 1 and 5 is `[1,6)`. `M` tells its range type, so ranges of two types over one subtype
/// are two types, each used by its alias, such as [`Int4Range`]:
///
/// ```
/// use pgsid::{Bound, Int4Range};
/// let range = Int4Range::new(Bound::Included(1), Bound::Included(5)).unwrap();
/// assert_eq!(range.to_string(), "[1,6)");
/// ```
/// ```compile_fail
/// use pgsid::{range::{CheckedRangeType, RangeType}, Bound, Int4Range, Range};
/// struct Other;
/// impl RangeType for Other {
///     type Bound = i32;
///     const RANGE: (&'static str, &'static str) = ("public", "other");
///     const MULTIRANGE: (&'static str, &'static str) = ("public", "othermultirange");
/// }
/// impl CheckedRangeType for Other {}
/// let other = Range::<i32, Other>::new(Bound::Included(1), Bound::Unbounded).unwrap();
/// let mixed: Int4Range = other;
/// ```
///
/// One the server sent is kept as it came, and its bounds are read when first needed: every method but
/// `is_empty` panics where the server sent a malformed one.
///
/// It is equal and ordered as PostgreSQL has it, and hashed so that equal ranges hash alike. Ranges of text
/// panic where they are of two server encodings, and are ordered under their type's collation: the
/// comparison panics where the order of that is not known.
pub struct Range<B, M> {
    held: HeldRange<B>,
    range_type: PhantomData<fn() -> M>,
}
/// A PostgreSQL multirange: ranges of one type, sorted, of which none is empty or touches another.
/// [`Int4Multirange`] is that of [`Int4Range`]. One the server sent is kept as it came, as a range is.
pub struct Multirange<B, M> {
    held: HeldMultirange<Range<B, M>>,
}
/// A range whose bounds only the server can order or bring to the form it stores. One made here holds its
/// bounds as they were given, and the server checks it when it is sent: `(a,a)` is not `is_empty` although
/// the server stores the empty range for it. It has no operators:
///
/// ```compile_fail
/// fn equal<M: pgsid::RangeType<Bound = pgsid::Jsonb>>(
///     left: pgsid::UncheckedRange<pgsid::Jsonb, M>,
///     right: pgsid::UncheckedRange<pgsid::Jsonb, M>,
/// ) -> bool {
///     left == right
/// }
/// ```
pub struct UncheckedRange<B, M> {
    held: HeldRange<B>,
    range_type: PhantomData<fn() -> M>,
}
/// A multirange of such ranges. One made here holds them as they were given, in the order given.
pub struct UncheckedMultirange<B, M> {
    held: HeldMultirange<UncheckedRange<B, M>>,
}

// What a range and its multirange have whether or not their bounds are ordered here.
macro_rules! containers {
    ($range:ident $multirange:ident: $of:ident, $make:ident) => {
        impl<B, M> $range<B, M> {
            /// The empty range, which has no bounds.
            pub const EMPTY: Self = Self::of(HeldRange(None));
            const fn of(held: HeldRange<B>) -> Self {
                Self { held, range_type: PhantomData }
            }
            /// Whether this is the empty range.
            pub fn is_empty(&self) -> bool {
                self.held.0.is_none()
            }
        }
        impl<B: Element, M> $range<B, M> {
            /// The lower bound; unbounded where the range is empty too.
            #[track_caller]
            pub fn lower(&self) -> Bound<&B> {
                self.held.bounds().map_or(Bound::Unbounded, |(lower, _)| lower.as_ref())
            }
            /// The upper bound; unbounded where the range is empty too.
            #[track_caller]
            pub fn upper(&self) -> Bound<&B> {
                self.held.bounds().map_or(Bound::Unbounded, |(_, upper)| upper.as_ref())
            }
            /// Whether the bounds are inclusive alike and each is the other range's, not merely equal to it:
            /// `[1.0,2)` and `[1.00,2)` are equal and not identical.
            #[track_caller]
            pub fn is_identical(&self, other: &Self) -> bool {
                self.held.alike(&other.held, B::is_identical_element)
            }
        }
        impl<B: ParsedElement, M: $of<Bound = B>> $range<B, M> {
            /// Reads PostgreSQL's range syntax, `[1,5)`, `(,5]` or `empty`, as the server reads a parameter,
            /// each bound by the subtype's own reader: a date in ISO 8601 alone. What the server refuses is
            /// refused with its error. Panics where a setting the reader needs is absent, among them the
            /// encoding, for a range of text.
            #[track_caller]
            pub fn parse_with_settings(settings: &Settings, text: &str) -> Result<Self, SqlError> {
                match parsed_bounds::<M>(settings, text)? {
                    Some((lower, upper)) => $make::<M>(lower, upper, carried_text::<M>(settings)).map(Self::of),
                    None => Ok(Self::EMPTY),
                }
            }
        }
        impl<B: ParsedElement, M: $of<Bound = B> + PlainRangeType> $range<B, M> {
            /// As `parse_with_settings`, of a type whose text no setting changes the reading of.
            #[track_caller]
            pub fn parse(text: &str) -> Result<Self, SqlError> {
                Self::parse_with_settings(&Settings::default(), text)
            }
        }
        impl<B: ParsedElement, M: $of<Bound = B> + PlainRangeType> FromStr for $range<B, M> {
            type Err = SqlError;
            fn from_str(text: &str) -> Result<Self, SqlError> {
                Self::parse(text)
            }
        }
        impl<B: Clone, M> Clone for $range<B, M> {
            fn clone(&self) -> Self {
                Self::of(self.held.clone())
            }
        }
        impl<B: Element, M> AnyRange for $range<B, M> {
            type Bound = B;
            fn held(&self) -> &HeldRange<B> {
                &self.held
            }
        }
        /// PostgreSQL's range syntax over each bound's own text: `[1,5)`, `(,5]` or `empty`. No setting of a
        /// session changes it.
        impl<B: PrintedElement, M> fmt::Display for $range<B, M> {
            fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str(&self.element_text())
            }
        }
        impl<B: Element, M> fmt::Debug for $range<B, M> {
            fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                write!(formatter, concat!(stringify!($range), "({})"), self.element_text())
            }
        }
        /// The text, as a string.
        impl<B: PrintedElement, M> serde::Serialize for $range<B, M> {
            fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serializer.collect_str(self)
            }
        }
        impl<B: Element, M> CarriesSettings for $range<B, M> {
            fn carry_settings(&mut self, settings: &Settings) {
                self.held.carry_settings(settings);
            }
        }
        impl<'a, B: Element + for<'x> FromSql<'x>, M: RangeType<Bound = B>> FromSql<'a> for $range<B, M> {
            fn from_sql(ty: &Type, raw: &'a [u8]) -> Result<Self, BoxError> {
                let item = subtype(ty, M::RANGE).ok_or("not the range type")?;
                B::readable(item)?;
                let received = Received { item: item.clone(), bytes: raw.to_vec(), read: |ty, raw| B::from_sql_nullable(ty, raw) };
                Ok(Self::of(HeldRange::received(M::RANGE, M::text(), received)?))
            }
            fn accepts(ty: &Type) -> bool {
                subtype(ty, M::RANGE).is_some_and(<B as FromSql>::accepts)
            }
        }
        impl<B: Element + ToSql, M: RangeType<Bound = B>> ToSql for $range<B, M> {
            fn to_sql(&self, ty: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
                self.held.write(subtype(ty, M::RANGE).ok_or("not the range type")?, out)?;
                Ok(IsNull::No)
            }
            fn accepts(ty: &Type) -> bool {
                subtype(ty, M::RANGE).is_some_and(<B as ToSql>::accepts)
            }
            to_sql_checked!();
        }
        impl<B: Element, M> PlainElement for $range<B, M> {}
        impl<B: PrintedElement, M> PrintedElement for $range<B, M> {}
        impl<B: Element, M> Element for $range<B, M> {
            const CARRIES: bool = true;
            fn element_text(&self) -> String {
                self.held.text(|value| part(value.element_text(), &['[', ']']))
            }
            fn is_identical_element(&self, other: &Self) -> bool {
                self.is_identical(other)
            }
            fn carry(&mut self, settings: &Settings) {
                self.carry_settings(settings);
            }
            fn readable(ty: &Type) -> Result<(), BoxError> {
                match ty.kind() {
                    Kind::Range(subtype) | Kind::Multirange(subtype) => B::readable(subtype),
                    _ => Ok(()),
                }
            }
            fn may_refuse() -> bool {
                B::may_refuse()
            }
        }
        impl<B: ParsedElement, M: $of<Bound = B>> ParsedElement for $range<B, M> {
            fn parse_element(settings: &Settings, text: &str) -> Result<Self, SqlError> {
                Self::parse_with_settings(settings, text)
            }
        }

        impl<B: Element, M> $multirange<B, M> {
            /// The ranges, in their order.
            #[track_caller]
            pub fn ranges(&self) -> &[$range<B, M>] {
                self.held.ranges()
            }
            /// Whether there are no ranges.
            #[track_caller]
            pub fn is_empty(&self) -> bool {
                self.held.is_empty()
            }
            /// Whether each range is identical to the other multirange's.
            #[track_caller]
            pub fn is_identical(&self, other: &Self) -> bool {
                let (left, right) = (self.ranges(), other.ranges());
                left.len() == right.len() && left.iter().zip(right).all(|(left, right)| left.is_identical(right))
            }
        }
        impl<B: ParsedElement, M: $of<Bound = B>> $multirange<B, M> {
            /// Reads PostgreSQL's multirange syntax, `{[1,3),[5,7)}`, each range as its own type is read.
            #[track_caller]
            pub fn parse_with_settings(settings: &Settings, text: &str) -> Result<Self, SqlError> {
                parsed_ranges(text, |range| $range::parse_with_settings(settings, range)).map(Self::new)
            }
        }
        impl<B: ParsedElement, M: $of<Bound = B> + PlainRangeType> $multirange<B, M> {
            /// As `parse_with_settings`, of a type whose text no setting changes the reading of.
            #[track_caller]
            pub fn parse(text: &str) -> Result<Self, SqlError> {
                Self::parse_with_settings(&Settings::default(), text)
            }
        }
        impl<B: ParsedElement, M: $of<Bound = B> + PlainRangeType> FromStr for $multirange<B, M> {
            type Err = SqlError;
            fn from_str(text: &str) -> Result<Self, SqlError> {
                Self::parse(text)
            }
        }
        impl<B: Clone, M> Clone for $multirange<B, M> {
            fn clone(&self) -> Self {
                Self { held: self.held.clone() }
            }
        }
        impl<B: Element, M> AnyMultirange for $multirange<B, M> {
            type Range = $range<B, M>;
            fn held(&self) -> &HeldMultirange<$range<B, M>> {
                &self.held
            }
        }
        /// PostgreSQL's multirange syntax, `{[1,3),[5,7)}`, which no setting of a session changes.
        impl<B: PrintedElement, M> fmt::Display for $multirange<B, M> {
            fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str(&self.element_text())
            }
        }
        impl<B: Element, M> fmt::Debug for $multirange<B, M> {
            fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                write!(formatter, concat!(stringify!($multirange), "({})"), self.element_text())
            }
        }
        /// The text, as a string.
        impl<B: PrintedElement, M> serde::Serialize for $multirange<B, M> {
            fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serializer.collect_str(self)
            }
        }
        impl<B: Element, M> CarriesSettings for $multirange<B, M> {
            fn carry_settings(&mut self, settings: &Settings) {
                self.held.carry_settings(settings);
            }
        }
        impl<'a, B: Element + for<'x> FromSql<'x>, M: RangeType<Bound = B>> FromSql<'a> for $multirange<B, M> {
            fn from_sql(ty: &Type, raw: &'a [u8]) -> Result<Self, BoxError> {
                let item = subtype(ty, M::MULTIRANGE).ok_or("not the multirange type")?;
                B::readable(item)?;
                let received = Received {
                    item: item.clone(),
                    bytes: raw.to_vec(),
                    read: |item, raw| {
                        let bytes = raw.ok_or("a range is absent")?.to_vec();
                        let received = Received { item: item.clone(), bytes, read: |ty, raw| B::from_sql_nullable(ty, raw) };
                        Ok($range::of(HeldRange::received(M::RANGE, M::text(), received)?))
                    },
                };
                Ok(Self { held: HeldMultirange::received(M::MULTIRANGE, received)? })
            }
            fn accepts(ty: &Type) -> bool {
                subtype(ty, M::MULTIRANGE).is_some_and(<B as FromSql>::accepts)
            }
        }
        impl<B: Element + ToSql, M: RangeType<Bound = B>> ToSql for $multirange<B, M> {
            fn to_sql(&self, ty: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
                self.held.write(subtype(ty, M::MULTIRANGE).ok_or("not the multirange type")?, out)?;
                Ok(IsNull::No)
            }
            fn accepts(ty: &Type) -> bool {
                subtype(ty, M::MULTIRANGE).is_some_and(<B as ToSql>::accepts)
            }
            to_sql_checked!();
        }
        impl<B: Element, M> PlainElement for $multirange<B, M> {}
        impl<B: PrintedElement, M> PrintedElement for $multirange<B, M> {}
        impl<B: Element, M> Element for $multirange<B, M> {
            const CARRIES: bool = true;
            fn element_text(&self) -> String {
                let ranges: Vec<String> = self.ranges().iter().map(Element::element_text).collect();
                format!("{{{}}}", ranges.join(","))
            }
            fn is_identical_element(&self, other: &Self) -> bool {
                self.is_identical(other)
            }
            fn carry(&mut self, settings: &Settings) {
                self.carry_settings(settings);
            }
            fn readable(ty: &Type) -> Result<(), BoxError> {
                match ty.kind() {
                    Kind::Range(subtype) | Kind::Multirange(subtype) => B::readable(subtype),
                    _ => Ok(()),
                }
            }
            fn may_refuse() -> bool {
                B::may_refuse()
            }
        }
        impl<B: ParsedElement, M: $of<Bound = B>> ParsedElement for $multirange<B, M> {
            fn parse_element(settings: &Settings, text: &str) -> Result<Self, SqlError> {
                Self::parse_with_settings(settings, text)
            }
        }
    };
}
containers! { Range Multirange: CheckedRangeType, checked }
containers! { UncheckedRange UncheckedMultirange: UncheckedRangeType, unchecked }

impl<B: PlainElement + OrderedElement, M: CheckedRangeType<Bound = B>> Range<B, M> {
    /// The range of its bounds, in the form the server stores it. A lower bound above the upper one is
    /// refused with the server's code `22000`, and one of an integer or a date with no value after it, where
    /// the server would write that, with `22003` or `22008`. Bounds with nothing between them make the empty
    /// range.
    #[track_caller]
    pub fn new(lower: Bound<B>, upper: Bound<B>) -> Result<Self, SqlError> {
        Self::with_settings(&Settings::default(), lower, upper)
    }
}
impl<B: OrderedElement, M: CheckedRangeType<Bound = B>> Range<B, M> {
    /// The range of its bounds, for a type over text or arrays of it, whose ranges carry the encoding and the
    /// type's collation. It is refused as [`Range::new`] refuses one, and where the server's encoding does not
    /// hold a bound. The settings must have that encoding, and where the type has the database's default
    /// collation, its order: a range of two bounds panics without it.
    #[track_caller]
    pub fn with_settings(settings: &Settings, mut lower: Bound<B>, mut upper: Bound<B>) -> Result<Self, SqlError> {
        let text = carried_text::<M>(settings);
        if let (Some(CarriedText { kind, .. }), Some(_)) = (&text, B::own_text()) {
            for value in [&mut lower, &mut upper].into_iter().filter_map(value_mut) {
                checked_text(&printed(M::RANGE), settings, *kind, value)?;
            }
        }
        checked::<M>(lower, upper, text).map(Self::of)
    }
}
impl<B: PlainElement, M: UncheckedRangeType<Bound = B>> UncheckedRange<B, M> {
    /// The range of its bounds as they are given.
    #[track_caller]
    pub fn new(lower: Bound<B>, upper: Bound<B>) -> Self {
        Self::with_settings(&Settings::default(), lower, upper)
    }
}
impl<B: Element, M: UncheckedRangeType<Bound = B>> UncheckedRange<B, M> {
    /// The range of its bounds as they are given, for a type over text or arrays of it; a name is cut as the
    /// server cuts it. Panics where the settings lack the server's encoding, which such a range carries.
    #[track_caller]
    pub fn with_settings(settings: &Settings, mut lower: Bound<B>, mut upper: Bound<B>) -> Self {
        let text = carried_text::<M>(settings);
        if let (Some(CarriedText { kind: TextKind::Name, .. }), Some(_)) = (&text, B::own_text()) {
            for value in [&mut lower, &mut upper].into_iter().filter_map(value_mut) {
                if let Some(cut) = name_cut(settings, &value.element_text()) {
                    value.cut(cut);
                }
            }
        }
        Self::of(HeldRange::made(M::RANGE, (lower, upper), text))
    }
}

impl<B: OrderedElement, M: CheckedRangeType<Bound = B>> Multirange<B, M> {
    /// The multirange of ranges in any order, sorted, without the empty ones, and with each that overlaps or
    /// touches another joined to it. Panics for two ranges of text whose collation's order is not known.
    #[track_caller]
    pub fn new(ranges: Vec<Range<B, M>>) -> Self {
        let mut present: Vec<Range<B, M>> = ranges.into_iter().filter(|range| !range.is_empty()).collect();
        if present.len() < 2 {
            return Self { held: HeldMultirange::made(M::MULTIRANGE, present) };
        }
        let name = printed(M::MULTIRANGE);
        let members = {
            let held: Vec<&HeldRange<B>> = present.iter().map(|range| &range.held).collect();
            let under = compared_under(&name, held.iter().copied());
            let [ends] = ranked(under, [&held]);
            operations::multirange_rank_members(&ends)
        };
        let mut place = |place: usize| std::mem::replace(&mut present[place], Range::EMPTY).held;
        let ranges = members
            .ranges
            .into_iter()
            .map(|operations::MultirangeMember { lower, upper }| {
                let first = place(lower);
                if lower == upper {
                    return Range::of(first);
                }
                let text = first.0.as_ref().and_then(|held| held.text.clone());
                let bounds = first.into_bounds().zip(place(upper).into_bounds());
                let ((from, _), (_, to)) = bounds.expect("a range of a multirange has bounds");
                Range::of(HeldRange::made(M::RANGE, (from, to), text))
            })
            .collect();
        Self { held: HeldMultirange::made(M::MULTIRANGE, ranges) }
    }
}
impl<B: Element, M: UncheckedRangeType<Bound = B>> UncheckedMultirange<B, M> {
    /// The multirange of ranges as they are given.
    pub fn new(ranges: Vec<UncheckedRange<B, M>>) -> Self {
        Self { held: HeldMultirange::made(M::MULTIRANGE, ranges) }
    }
}

impl<B: EqualElement, M: CheckedRangeType<Bound = B>> Range<B, M> {
    /// A string two ranges share exactly when they are equal, the same in each language pgsid has values for.
    #[track_caller]
    pub fn key(&self) -> String {
        self.held.key()
    }
}
/// The server's `=`: both empty, or with equal bounds, inclusive alike.
impl<B: EqualElement, M: CheckedRangeType<Bound = B>> PartialEq for Range<B, M> {
    #[track_caller]
    fn eq(&self, other: &Self) -> bool {
        self.held.equals(&other.held, compared_under("range_eq", [&self.held, &other.held]))
    }
}
impl<B: EqualElement, M: CheckedRangeType<Bound = B>> Eq for Range<B, M> {}
impl<B: EqualElement, M: CheckedRangeType<Bound = B>> Hash for Range<B, M> {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.key().hash(state);
    }
}
impl<B: OrderedElement, M: CheckedRangeType<Bound = B>> PartialOrd for Range<B, M> {
    #[track_caller]
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}
/// The server's order: the empty range first, then by the lower and the upper bounds.
impl<B: OrderedElement, M: CheckedRangeType<Bound = B>> Ord for Range<B, M> {
    #[track_caller]
    fn cmp(&self, other: &Self) -> Ordering {
        compared("range_cmp", &[&self.held], &[&other.held])
    }
}
impl<B: EqualElement, M: CheckedRangeType<Bound = B>> EqualElement for Range<B, M> {
    fn equals_element(&self, other: &Self, _: Option<Compared<'_>>) -> bool {
        self == other
    }
    fn element_key(&self, _: Option<Compared<'_>>) -> String {
        self.key()
    }
}
impl<B: OrderedElement, M: CheckedRangeType<Bound = B>> OrderedElement for Range<B, M> {
    fn compare_element(&self, other: &Self, _: Option<Compared<'_>>) -> Ordering {
        self.cmp(other)
    }
}

impl<B: EqualElement, M: CheckedRangeType<Bound = B>> Multirange<B, M> {
    /// A string two multiranges share exactly when they are equal.
    #[track_caller]
    pub fn key(&self) -> String {
        let ranges: Vec<String> = self.ranges().iter().map(Range::key).collect();
        format!("{{{}}}", ranges.join(","))
    }
}
/// The server's `=`: as many ranges, each equal to the other's.
impl<B: EqualElement, M: CheckedRangeType<Bound = B>> PartialEq for Multirange<B, M> {
    #[track_caller]
    fn eq(&self, other: &Self) -> bool {
        let (left, right) = (self.held.held(), other.held.held());
        let under = compared_under("multirange_eq", left.iter().chain(&right).copied());
        left.len() == right.len() && left.iter().zip(&right).all(|(left, right)| left.equals(right, under))
    }
}
impl<B: EqualElement, M: CheckedRangeType<Bound = B>> Eq for Multirange<B, M> {}
impl<B: EqualElement, M: CheckedRangeType<Bound = B>> Hash for Multirange<B, M> {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.key().hash(state);
    }
}
impl<B: OrderedElement, M: CheckedRangeType<Bound = B>> PartialOrd for Multirange<B, M> {
    #[track_caller]
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}
/// The server's order: range by range, then by how many there are.
impl<B: OrderedElement, M: CheckedRangeType<Bound = B>> Ord for Multirange<B, M> {
    #[track_caller]
    fn cmp(&self, other: &Self) -> Ordering {
        compared("multirange_cmp", &self.held.held(), &other.held.held())
    }
}
impl<B: EqualElement, M: CheckedRangeType<Bound = B>> EqualElement for Multirange<B, M> {
    fn equals_element(&self, other: &Self, _: Option<Compared<'_>>) -> bool {
        self == other
    }
    fn element_key(&self, _: Option<Compared<'_>>) -> String {
        self.key()
    }
}
impl<B: OrderedElement, M: CheckedRangeType<Bound = B>> OrderedElement for Multirange<B, M> {
    fn compare_element(&self, other: &Self, _: Option<Compared<'_>>) -> Ordering {
        self.cmp(other)
    }
}

// The value after a bound's of the types PostgreSQL has a canonical function for.
fn next_bound<B>(
    bound: runtime::ArrayElement,
    of: impl FnOnce(runtime::ArrayElement) -> Option<B>,
) -> Result<Option<B>, SqlError> {
    match operations::range_next_bound(bound) {
        runtime::ArrayElement::Error(error) => Err(refusal(error)),
        next => Ok(of(next)),
    }
}
macro_rules! builtin_types {
    ($($range:ident $multirange:ident over $bound:ty as $sql:literal $multi:literal { $($next:item)? })*) => {
        /// The markers of PostgreSQL's own range types, one for each.
        pub mod builtin {
            $(#[doc = concat!("The type `", $sql, "`.")]
            pub enum $range {})*
        }
        $(#[doc = concat!("A PostgreSQL `", $sql, "`.")]
        pub type $range = Range<$bound, builtin::$range>;
        #[doc = concat!("A PostgreSQL `", $multi, "`.")]
        pub type $multirange = Multirange<$bound, builtin::$range>;
        impl RangeType for builtin::$range {
            type Bound = $bound;
            const RANGE: TypeName = ("pg_catalog", $sql);
            const MULTIRANGE: TypeName = ("pg_catalog", $multi);
        }
        impl CheckedRangeType for builtin::$range {
            $($next)?
        }
        impl PlainRangeType for builtin::$range {})*
    };
}
builtin_types! {
    Int4Range Int4Multirange over i32 as "int4range" "int4multirange" {
        fn next(bound: &i32) -> Result<Option<i32>, SqlError> {
            next_bound(runtime::ArrayElement::Int4(*bound), |next| match next {
                runtime::ArrayElement::Int4(next) => Some(next),
                _ => None,
            })
        }
    }
    Int8Range Int8Multirange over i64 as "int8range" "int8multirange" {
        fn next(bound: &i64) -> Result<Option<i64>, SqlError> {
            next_bound(runtime::ArrayElement::Int8(*bound), |next| match next {
                runtime::ArrayElement::Int8(next) => Some(next),
                _ => None,
            })
        }
    }
    NumRange NumMultirange over Numeric as "numrange" "nummultirange" {}
    DateRange DateMultirange over Date as "daterange" "datemultirange" {
        fn next(bound: &Date) -> Result<Option<Date>, SqlError> {
            next_bound(runtime::ArrayElement::Date(bound.payload()), |next| match next {
                runtime::ArrayElement::Date(next) => Some(Date::of_payload(next)),
                _ => None,
            })
        }
    }
    TsRange TsMultirange over Timestamp as "tsrange" "tsmultirange" {}
    TstzRange TstzMultirange over Timestamptz as "tstzrange" "tstzmultirange" {}
}
