//! Ranges and multiranges: what makes one, what it holds, how two compare, and how one is read from the
//! server's bytes and sent.

use std::collections::HashSet;
use std::panic::{catch_unwind, AssertUnwindSafe};

use bytes::BytesMut;
use pgsid::element::TextKind;
use pgsid::{
    Bound, CarriesSettings, CheckedRangeType, Collation, Date, DateRange, DefaultCollation, Int4Multirange, Int4Range,
    Int8Range, Jsonb, MaxIdentifierBytes, Multirange, NumMultirange, NumRange, Numeric, PgArray, Range, RangeType,
    Regclass, ServerEncoding, Settings, SqlError, UncheckedMultirange, UncheckedRange, UncheckedRangeType,
};
use postgres_types::{FromSql, Kind, ToSql, Type};

// Range types of a project: over text of the collation C, of the default one and of one only the server
// orders by, over name, over bpchar, over jsonb, over regclass and over int4.
macro_rules! declared {
    ($($name:ident $sql:literal over $bound:ty as $trait:ident $(, $kind:ident $collation:expr)?;)*) => {
        $(enum $name {}
        impl RangeType for $name {
            type Bound = $bound;
            const RANGE: (&'static str, &'static str) = ("public", $sql);
            const MULTIRANGE: (&'static str, &'static str) = ("public", concat!($sql, "_multi"));
            $(fn text() -> Option<(TextKind, Collation)> {
                Some((TextKind::$kind, $collation))
            })?
        }
        impl $trait for $name {})*
    };
}
declared! {
    InC "in_c" over String as CheckedRangeType, Text Collation::C;
    InDefault "in_default" over String as CheckedRangeType, Text Collation::DEFAULT;
    InEnUs "in_en_us" over String as UncheckedRangeType, Text Collation::named("en_US", true);
    Names "names" over String as CheckedRangeType, Name Collation::C;
    Padded "padded" over String as CheckedRangeType, Bpchar Collation::C;
    Lists "lists" over PgArray<String, 1> as CheckedRangeType, Text Collation::C;
    Documents "documents" over Jsonb as UncheckedRangeType;
    Relations "relations" over Regclass as UncheckedRangeType;
    Int4r2 "int4r2" over i32 as CheckedRangeType;
}

fn settings() -> Settings {
    Settings {
        server_encoding: Some(ServerEncoding::Utf8),
        max_identifier_bytes: Some(MaxIdentifierBytes::new(8).unwrap()),
        ..Settings::default()
    }
}
fn int4(text: &str) -> Int4Range {
    text.parse().unwrap()
}
fn num(text: &str) -> NumRange {
    text.parse().unwrap()
}
fn in_c(text: &str) -> Result<Range<String, InC>, SqlError> {
    Range::parse_with_settings(&settings(), text)
}
fn included<T>(value: T) -> Bound<T> {
    Bound::Included(value)
}
fn excluded<T>(value: T) -> Bound<T> {
    Bound::Excluded(value)
}
fn refused<T>(result: Result<T, SqlError>) -> (String, String) {
    let error = result.err().expect("the value was not refused");
    (error.code().to_owned(), error.message().to_owned())
}
// The message of the panic of a call.
fn panicked<T>(call: impl FnOnce() -> T) -> String {
    let caught = catch_unwind(AssertUnwindSafe(call)).err().expect("the call did not panic");
    caught.downcast_ref::<String>().cloned().or_else(|| caught.downcast_ref::<&str>().map(|text| (*text).to_owned())).unwrap()
}
fn written(value: &impl ToSql, ty: &Type) -> Vec<u8> {
    let mut out = BytesMut::new();
    value.to_sql(ty, &mut out).unwrap();
    out.to_vec()
}
// A range's bytes as the server sends them: its flags, then the length and the bytes of each present bound.
fn sent(flags: u8, bounds: &[&[u8]]) -> Vec<u8> {
    let mut raw = vec![flags];
    for bound in bounds {
        raw.extend((bound.len() as i32).to_be_bytes());
        raw.extend(*bound);
    }
    raw
}
fn several(ranges: &[Vec<u8>]) -> Vec<u8> {
    let mut raw = (ranges.len() as i32).to_be_bytes().to_vec();
    for range in ranges {
        raw.extend((range.len() as i32).to_be_bytes());
        raw.extend(range);
    }
    raw
}
fn declared(name: &str, kind: Kind) -> Type {
    Type::new(name.to_owned(), 90_000, kind, "public".to_owned())
}

#[test]
fn makes_a_range_in_the_form_the_server_stores() {
    let made = |lower, upper| Int4Range::new(lower, upper).unwrap().to_string();
    assert_eq!(made(included(1), excluded(5)), "[1,5)");
    assert_eq!(made(excluded(0), included(5)), "[1,6)");
    assert_eq!(made(Bound::Unbounded, included(5)), "(,6)");
    assert_eq!(made(included(1), Bound::Unbounded), "[1,)");
    assert_eq!(made(Bound::Unbounded, Bound::Unbounded), "(,)");
    assert_eq!(made(excluded(3), excluded(4)), "empty");
    assert_eq!(made(included(3), excluded(3)), "empty");
    let range = Int4Range::new(excluded(1), included(5)).unwrap();
    assert_eq!((range.lower(), range.upper()), (included(&2), excluded(&6)));
    assert!(!range.is_empty() && Int4Range::EMPTY.is_empty());
    assert_eq!(Int4Range::EMPTY.lower(), Bound::Unbounded);

    // The type is what has a canonical function, and not its subtype.
    assert_eq!(Range::<i32, Int4r2>::new(excluded(3), excluded(4)).unwrap().to_string(), "(3,4)");
    let days = |text: &str| DateRange::parse(text).unwrap().to_string();
    assert_eq!(days("[2026-01-01,2026-01-31]"), "[2026-01-01,2026-02-01)");
    assert_eq!(days("[2026-01-01,infinity]"), "[2026-01-01,infinity]");
    assert_eq!(num("[1.0,5.00]").to_string(), "[1.0,5.00]");
}

#[test]
fn refuses_what_is_no_range() {
    let above = ("22000".to_owned(), "range lower bound must be less than or equal to range upper bound".to_owned());
    assert_eq!(refused(Int4Range::new(included(5), included(1))), above);
    assert_eq!(refused(NumRange::parse("[2,1]")), above);
    let past = refused(Int4Range::new(included(1), included(i32::MAX)));
    assert_eq!(past, ("22003".to_owned(), "integer out of range".to_owned()));
    let past = refused(Int8Range::new(excluded(i64::MAX), Bound::Unbounded));
    assert_eq!(past, ("22003".to_owned(), "bigint out of range".to_owned()));
    let last = Date::new(5_874_897, 12, 31).unwrap();
    let past = refused(DateRange::new(Bound::Unbounded, included(last)));
    assert_eq!(past, ("22008".to_owned(), "date out of range".to_owned()));
    let malformed = refused(Int4Range::parse("[1,5"));
    assert_eq!(malformed, ("22P02".to_owned(), "malformed range literal: \"[1,5\"".to_owned()));
    let bound = refused(Int4Range::parse("[1,x)"));
    assert_eq!(bound, ("22P02".to_owned(), "invalid input syntax for type integer: \"x\"".to_owned()));
    let malformed = refused(Int4Multirange::parse("{[1,2)"));
    assert_eq!(malformed, ("22P02".to_owned(), "malformed multirange literal: \"{[1,2)\"".to_owned()));
    assert_eq!(refused(Int4Multirange::parse("{[5,1)}")), above);
}

#[test]
fn sorts_and_joins_the_ranges_of_a_multirange() {
    let read = |text: &str| Int4Multirange::parse(text).unwrap().to_string();
    assert_eq!(read("{[5,7),[1,3),[2,4)}"), "{[1,4),[5,7)}");
    assert_eq!(read("{empty,[1,2)}"), "{[1,2)}");
    assert_eq!(read("{}"), "{}");
    let read = |text: &str| NumMultirange::parse(text).unwrap().to_string();
    assert_eq!(read("{[1,3),(3,5)}"), "{[1,3),(3,5)}");
    assert_eq!(read("{[1,3],(3,5)}"), "{[1,5)}");
    assert_eq!(read("{[1.0,2.0],[1.00,2.00]}"), "{[1.00,2.00]}");

    let made = Int4Multirange::new(vec![int4("[5,7)"), Int4Range::EMPTY, int4("[1,3)")]);
    assert_eq!(made.ranges(), [int4("[1,3)"), int4("[5,7)")]);
    assert!(!made.is_empty() && Int4Multirange::new(vec![Int4Range::EMPTY]).is_empty());
}

#[test]
fn compares_as_the_server_does() {
    assert_eq!(int4("[1,5]"), int4("[1,6)"));
    assert_eq!(num("[1.0,5.00)"), num("[1,5)"));
    assert!(!num("[1.0,5.00)").is_identical(&num("[1,5)")));
    assert_ne!(num("(1,5]"), num("[1,5]"));
    assert_eq!(num("[1.0,5.00)").key(), "[\"1\",\"5\")");
    assert_eq!(num("(,5]").key(), "(,\"5\"]");
    assert_eq!(NumRange::EMPTY.key(), "empty");
    let ordered = ["empty", "(,5)", "(,)", "[1,2)", "[1,2]", "[1,)", "(1,2)"].map(num);
    assert!(ordered.windows(2).all(|pair| pair[0] < pair[1]));
    assert_eq!(HashSet::from([num("[1.0,2)"), num("[1.00,2)"), num("[1,2]")]).len(), 2);

    let several = |text: &str| NumMultirange::parse(text).unwrap();
    assert_eq!(several("{[1.0,2)}"), several("{[1,2.0)}"));
    assert_eq!(several("{[1.0,2),[3,4]}").key(), "{[\"1\",\"2\"),[\"3\",\"4\"]}");
    assert!(several("{}") < several("{[1,2)}") && several("{[1,2)}") < several("{[1,2),[3,4)}"));
    assert!(several("{[1,2),[3,4)}") < several("{[1,3)}"));
}

#[test]
fn orders_text_under_the_type_s_collation() {
    assert_eq!(in_c("[B,a]").unwrap().to_string(), "[B,a]");
    assert_eq!(refused(in_c("[b,a]")).0, "22000");
    assert_eq!(in_c(r#"["a, b","c \" d"]"#).unwrap().to_string(), r#"["a, b","c "" d"]"#);
    assert_eq!(in_c(r#"["",a)"#).unwrap().to_string(), r#"["",a)"#);
    let made = Range::<String, InC>::with_settings(&settings(), included("B".to_owned()), excluded("a".to_owned())).unwrap();
    assert_eq!(made, in_c("[B,a)").unwrap());

    // The bounds of a range over bpchar are compared without the spaces that end them.
    let padded = |text: &str| Range::<String, Padded>::parse_with_settings(&settings(), text).unwrap();
    assert_eq!(padded("[\"a \",b]"), padded("[a,\"b  \"]"));
    assert!(padded("(a,\"a \")").is_empty());

    // Under the default collation, whose order the settings may have.
    type Default = Range<String, InDefault>;
    assert_eq!(
        panicked(|| Default::parse_with_settings(&settings(), "[a,b]")),
        "pgsid: public.in_default is unanswered: The order of the database's default collation is not known. (waits on defaultCollation)"
    );
    assert_eq!(Default::parse_with_settings(&settings(), "[a,)").unwrap().to_string(), "[a,)");
    let ordering = Settings { default_collation: Some(DefaultCollation::C), ..settings() };
    let ordered = Default::parse_with_settings(&ordering, "[a,b]").unwrap();
    let unknown = Default::parse_with_settings(&settings(), "[b,)").unwrap();
    assert!(ordered < unknown && ordered != unknown);
    let unknown = [unknown.clone(), Default::parse_with_settings(&settings(), "[c,)").unwrap()];
    assert_eq!(
        panicked(|| Multirange::new(unknown.to_vec())),
        "pgsid: public.in_default_multi is unanswered: The order of the database's default collation is not known. (waits on defaultCollation)"
    );
    assert!(panicked(|| unknown[0] < unknown[1]).starts_with("pgsid: range_cmp is unanswered"));
}

#[test]
fn orders_arrays_of_text_under_the_range_type_s_collation() {
    type List = Range<PgArray<String, 1>, Lists>;
    let list = |text: &str| included(PgArray::text(&settings(), vec![Some(text.to_owned())]).unwrap());
    // The arrays have the default collation, whose order is not known, and the range type has C.
    let range = List::with_settings(&settings(), list("B"), list("a")).unwrap();
    assert_eq!(range.to_string(), "[{B},{a}]");
    assert_eq!(refused(List::with_settings(&settings(), list("a"), list("B"))).0, "22000");
    assert_eq!(range, List::parse_with_settings(&settings_of_arrays(), "[{B},{a}]").unwrap());
    assert_eq!(range.key(), r#"["{\"B\"}","{\"a\"}"]"#);
    assert!(panicked(|| List::new(list("a"), Bound::Unbounded)).ends_with("(waits on serverEncoding)"));

    // One the server sent orders its bounds without the collation of a column.
    let array = written(&PgArray::<String, 1>::text(&settings(), vec![Some("a".to_owned())]).unwrap(), &Type::TEXT_ARRAY);
    let ty = declared("lists", Kind::Range(Type::TEXT_ARRAY));
    let read = List::from_sql(&ty, &sent(2 | 16, &[&array])).unwrap();
    assert!(range < read && read == read.clone());
}

#[test]
fn holds_text_the_encoding_does() {
    let latin = Settings { server_encoding: Some(ServerEncoding::Latin1), ..settings() };
    let of = |settings: &Settings, text: &str| {
        Range::<String, InC>::with_settings(settings, included(text.to_owned()), Bound::Unbounded)
    };
    assert_eq!(refused(of(&latin, "\u{20ac}")).0, "22P05");
    assert_eq!(
        panicked(|| of(&latin, "a").unwrap() == of(&settings(), "a").unwrap()),
        "pgsid: range_eq is unanswered: Its operands are of two server encodings, LATIN1 and UTF8."
    );
    assert_eq!(
        panicked(|| of(&Settings::default(), "a")),
        "pgsid: public.in_c is unanswered: The server's encoding is not known. (waits on serverEncoding)"
    );
    // A name is cut as the server cuts it, before it is compared.
    let names = Range::<String, Names>::with_settings(&settings(), excluded("abcdefgh1".to_owned()), included("abcdefgh2".to_owned()));
    assert!(names.unwrap().is_empty());
    let names = Range::<String, Names>::parse_with_settings(&settings(), "[abcdefgh1,b)").unwrap();
    assert_eq!(names.lower(), included(&"abcdefgh".to_owned()));
}

#[test]
fn leaves_an_unchecked_range_to_the_server() {
    type Unchecked = UncheckedRange<String, InEnUs>;
    let given = Unchecked::with_settings(&settings(), excluded("b".to_owned()), excluded("a".to_owned()));
    assert_eq!(given.to_string(), "(b,a)");
    assert!(!given.is_empty() && Unchecked::EMPTY.is_empty());
    assert!(given.is_identical(&Unchecked::parse_with_settings(&settings(), "(b,a)").unwrap()));
    assert_eq!(refused(Unchecked::parse_with_settings(&settings(), "(b,a")).0, "22P02");
    let several = UncheckedMultirange::new(vec![given.clone(), Unchecked::EMPTY, given]);
    assert_eq!(several.to_string(), "{(b,a),empty,(b,a)}");
    let read = UncheckedMultirange::<String, InEnUs>::parse_with_settings(&settings(), "{(b,a),empty,(b,a)}").unwrap();
    assert!(several.is_identical(&read));

    let documents = UncheckedRange::<Jsonb, Documents>::parse_with_settings(&settings(), r#"["{""a"": 1}",)"#).unwrap();
    assert_eq!(documents.to_string(), r#"["{""a"": 1}",)"#);
}

// An alias held by its name has no binary form, wherever it is.
#[test]
fn names_the_type_of_a_bound_with_no_binary_form() {
    let relation = UncheckedRange::<_, Relations>::new(included(Regclass::from_name("grids")), Bound::Unbounded);
    let ty = declared("relations", Kind::Range(Type::REGCLASS));
    let error = relation.to_sql_checked(&ty, &mut BytesMut::new()).err().unwrap().to_string();
    let several = UncheckedMultirange::new(vec![relation]);
    let of_several = declared("relations_multi", Kind::Multirange(Type::REGCLASS));
    assert_eq!(several.to_sql_checked(&of_several, &mut BytesMut::new()).err().unwrap().to_string(), error);
    assert!(error.contains("regclass"), "{error}");
}

#[test]
fn sends_the_range_it_read() {
    // Flags the server gives and bounds another writer would not: an inclusive upper bound of an int4range.
    let raw = sent(2 | 4, &[&1i32.to_be_bytes(), &5i32.to_be_bytes()]);
    let range = Int4Range::from_sql(&Type::INT4_RANGE, &raw).unwrap();
    assert_eq!(range.to_string(), "[1,5]");
    assert_eq!(written(&range, &Type::INT4_RANGE), raw);
    assert_eq!(written(&range.clone(), &Type::INT4_RANGE), raw);
    assert_eq!(written(&int4("[1,5)"), &Type::INT4_RANGE), sent(2, &[&1i32.to_be_bytes(), &5i32.to_be_bytes()]));
    assert_eq!(written(&int4("(,5)"), &Type::INT4_RANGE), sent(8, &[&5i32.to_be_bytes()]));
    assert_eq!(written(&Int4Range::EMPTY, &Type::INT4_RANGE), [1]);
    assert!(Int4Range::from_sql(&Type::INT4_RANGE, &[1]).unwrap().is_empty());

    let ranges = several(&[raw.clone(), sent(2 | 16, &[&9i32.to_be_bytes()])]);
    let multirange = Int4Multirange::from_sql(&Type::INT4MULTI_RANGE, &ranges).unwrap();
    assert!(!multirange.is_empty());
    assert_eq!(multirange.to_string(), "{[1,5],[9,)}");
    assert_eq!(written(&multirange, &Type::INT4MULTI_RANGE), ranges);
    // A range of it is what the server sent too.
    assert_eq!(written(&multirange.ranges()[0], &Type::INT4_RANGE), raw);
    let made = Int4Multirange::new(vec![int4("[1,2)")]);
    let one = sent(2, &[&1i32.to_be_bytes(), &2i32.to_be_bytes()]);
    assert_eq!(written(&made, &Type::INT4MULTI_RANGE), several(&[one]));
    assert!(Int4Multirange::from_sql(&Type::INT4MULTI_RANGE, &[0; 4]).unwrap().is_empty());
}

#[test]
fn reads_a_malformed_range_when_it_is_needed() {
    let short = sent(2, &[&1i32.to_be_bytes(), &[0, 0]]);
    let range = Int4Range::from_sql(&Type::INT4_RANGE, &short).unwrap();
    assert!(!range.is_empty());
    assert_eq!(written(&range, &Type::INT4_RANGE), short);
    assert!(panicked(|| range.upper().cloned()).starts_with("pgsid: the server sent a malformed int4range: "));
    let multirange = Int4Multirange::from_sql(&Type::INT4MULTI_RANGE, &several(&[short])).unwrap();
    assert!(panicked(|| multirange.to_string()).starts_with("pgsid: the server sent a malformed int4range: "));
    let mut cut = several(&[sent(2 | 16, &[&9i32.to_be_bytes()])]);
    cut.pop();
    let multirange = Int4Multirange::from_sql(&Type::INT4MULTI_RANGE, &cut).unwrap();
    assert_eq!(
        panicked(|| multirange.ranges().len()),
        "pgsid: the server sent a malformed int4multirange: a range is cut short"
    );
}

#[test]
fn is_of_its_own_type_alone() {
    let own = declared("int4r2", Kind::Range(Type::INT4));
    assert!(<Range<i32, Int4r2> as FromSql>::accepts(&own) && !<Int4Range as FromSql>::accepts(&own));
    assert!(!<Range<i32, Int4r2> as ToSql>::accepts(&Type::INT4_RANGE));
    assert!(<Int4Range as ToSql>::accepts(&declared("days", Kind::Domain(Type::INT4_RANGE))));
    assert!(!<Int4Range as FromSql>::accepts(&Type::INT8_RANGE));
    assert!(!<Int4Multirange as FromSql>::accepts(&Type::INT4_RANGE));
    let several = declared("int4r2_multi", Kind::Multirange(Type::INT4));
    assert!(<Multirange<i32, Int4r2> as FromSql>::accepts(&several) && !<Int4Multirange as FromSql>::accepts(&several));
}

#[test]
fn carries_what_the_client_gives() {
    let ty = declared("in_default", Kind::Range(Type::TEXT));
    let read = |text: &str| Range::<String, InDefault>::from_sql(&ty, &sent(2 | 16, &[text.as_bytes()])).unwrap();
    let (mut left, right) = (read("a"), read("b"));
    assert!(left != right);
    assert!(panicked(|| left < right).contains("(waits on defaultCollation)"));
    left.carry_settings(&Settings { default_collation: Some(DefaultCollation::C), ..settings() });
    assert!(left < right);

    let several_type = declared("in_default_multi", Kind::Multirange(Type::TEXT));
    let raw = several(&[sent(2 | 16, &[b"a"])]);
    let mut multirange = Multirange::<String, InDefault>::from_sql(&several_type, &raw).unwrap();
    multirange.carry_settings(&Settings { default_collation: Some(DefaultCollation::C), ..settings() });
    assert!(multirange < Multirange::new(vec![right]));

    // The bounds of a range over jsonb carry it themselves, whether they are read already or not.
    let ty = declared("documents", Kind::Range(Type::JSONB));
    let raw = sent(2 | 16, &["\u{1}{\"\u{e9}\": 1}".as_bytes()]);
    for needed in [false, true] {
        let mut range = UncheckedRange::<Jsonb, Documents>::from_sql(&ty, &raw).unwrap();
        if needed {
            range.lower();
        }
        range.carry_settings(&settings());
        let Bound::Included(document) = range.lower() else { panic!("the bound is absent") };
        assert_eq!(document.key(), Jsonb::<serde_json::Value>::parse(&settings(), "{\"\u{e9}\": 1}").unwrap().key());
        assert_eq!(written(&range, &ty), raw);
    }
}

#[test]
fn is_an_element_of_an_array() {
    let read = |text: &str| PgArray::<NumRange, 1>::parse(&settings_of_arrays(), text).unwrap();
    let array = read(r#"{"[1.0,2)",NULL,empty}"#);
    assert_eq!(array.to_string(), r#"{"[1.0,2)",NULL,empty}"#);
    assert_eq!(array, read(r#"{"[1,2.0)",NULL,"(3,3)"}"#));
    assert!(array < read(r#"{"[1,2]"}"#));
    assert_eq!(array.key(), r#"{"[\"1\",\"2\")",NULL,"empty"}"#);
    let several = PgArray::<Int4Multirange, 1>::parse(&settings_of_arrays(), r#"{"{[1,2),[2,3)}"}"#).unwrap();
    assert_eq!(several, PgArray::new(vec![Some(Int4Multirange::parse("{[1,3)}").unwrap())]).unwrap());
    assert_eq!(serde_json::to_string(&several).unwrap(), r#""{\"{[1,3)}\"}""#);
}
fn settings_of_arrays() -> Settings {
    Settings { array_nulls: Some(pgsid::ArrayNulls::new(true)), ..settings() }
}

#[test]
fn prints_its_type_to_debug() {
    assert_eq!(format!("{:?}", int4("[1,5]")), "Range([1,6))");
    assert_eq!(format!("{:?}", Int4Multirange::new(vec![int4("[1,5]")])), "Multirange({[1,6)})");
    let bound: Numeric = "1.50".parse().unwrap();
    assert_eq!(serde_json::to_string(&NumRange::new(included(bound), Bound::Unbounded).unwrap()).unwrap(), "\"[1.50,)\"");
}
