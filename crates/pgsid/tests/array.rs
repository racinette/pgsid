//! Arrays: what makes one, what it holds, how two compare, and how one is read from the server's
//! bytes and sent.

use std::collections::{HashMap, HashSet};
use std::panic::{catch_unwind, AssertUnwindSafe};

use bytes::BytesMut;
use pgsid::array::DimensionError;
use pgsid::element::{EnumLabel, TextKind};
use pgsid::{
    ArrayDimension, ArrayNulls, Box as PgBox, CarriesSettings, Collation, DefaultCollation, IdentifierInput, Jsonb, LongBits,
    MaxIdentifierBytes, Numeric, Oid, PgArray, Point, Range, ServerEncoding, Settings, Tsvector, Uuid, Xml, XmlOption,
};
use postgres_types::{FromSql, Kind, ToSql, Type};

fn settings() -> Settings {
    Settings {
        server_encoding: Some(ServerEncoding::Utf8),
        array_nulls: Some(ArrayNulls::new(true)),
        xml_option: Some(XmlOption::Content),
        identifier_input: Some(IdentifierInput { binary_prefix: true, bare_hex_prefix: false, long_bits: LongBits::Bits64 }),
        max_identifier_bytes: Some(MaxIdentifierBytes::new(63).unwrap()),
        ..Settings::default()
    }
}
fn ordering() -> Settings {
    Settings { default_collation: Some(DefaultCollation::C), ..settings() }
}
fn ints(list: Vec<Option<i32>>) -> PgArray<i32, 1> {
    PgArray::new(list).unwrap()
}
fn numerics(text: &str) -> PgArray<Numeric, 1> {
    PgArray::parse(&settings(), text).unwrap()
}
fn texts(list: &[&str]) -> PgArray<String, 1> {
    let list = list.iter().map(|text| Some((*text).to_owned())).collect();
    PgArray::text_with_collation(&settings(), list, &Collation::C).unwrap()
}
enum Array1Or2<T> {
    D1(PgArray<T, 1>),
    D2(PgArray<T, 2>),
}
pgsid::array_union!(Array1Or2, D1 = 1, D2 = 2);

// A domain over text whose own collation is C, and an enum.
#[derive(Clone, Debug, PartialEq)]
struct Tag(String);
impl pgsid::element::Declared for Tag {
    type Base = String;
    fn base(&self) -> std::borrow::Cow<'_, String> {
        std::borrow::Cow::Borrowed(&self.0)
    }
    fn from_base(_: &Settings, base: String, _: &'static str) -> Result<Self, pgsid::SqlError> {
        Ok(Self(base))
    }
    fn null_refused(_: &Settings) -> Option<pgsid::SqlError> {
        Some(pgsid::SqlError::new("23502".to_owned(), "domain tag does not allow null values".to_owned()))
    }
    fn text() -> Option<(TextKind, Collation)> {
        Some((TextKind::Varchar, Collation::C))
    }
}
#[derive(Clone, Copy, Debug, PartialEq)]
enum Mood {
    Sad,
    Happy,
}
impl pgsid::element::Declared for Mood {
    type Base = EnumLabel;
    fn base(&self) -> std::borrow::Cow<'_, EnumLabel> {
        std::borrow::Cow::Owned(match self {
            Self::Sad => EnumLabel::new(0, "sad"),
            Self::Happy => EnumLabel::new(1, "happy"),
        })
    }
    fn from_base(_: &Settings, base: EnumLabel, _: &'static str) -> Result<Self, pgsid::SqlError> {
        match base.label() {
            "sad" => Ok(Self::Sad),
            "happy" => Ok(Self::Happy),
            _ => Err(base.refused("mood")),
        }
    }
}

// The message of the panic of a call.
fn panicked<T>(call: impl FnOnce() -> T) -> String {
    let caught = catch_unwind(AssertUnwindSafe(call)).err().expect("the call did not panic");
    caught.downcast_ref::<String>().cloned().or_else(|| caught.downcast_ref::<&str>().map(|text| (*text).to_owned())).unwrap()
}
// An array's bytes as the server sends them: dimensions by length and lower bound, then elements.
fn sent(element: &Type, dimensions: &[(i32, i32)], elements: &[Option<&[u8]>]) -> Vec<u8> {
    let mut raw = Vec::new();
    for word in [dimensions.len() as i32, i32::from(elements.contains(&None)), element.oid() as i32] {
        raw.extend(word.to_be_bytes());
    }
    for (length, lower) in dimensions {
        raw.extend(length.to_be_bytes());
        raw.extend(lower.to_be_bytes());
    }
    for element in elements {
        raw.extend(element.map_or(-1, |bytes| bytes.len() as i32).to_be_bytes());
        raw.extend(element.unwrap_or_default());
    }
    raw
}
fn written(value: &impl ToSql, ty: &Type) -> Vec<u8> {
    let mut out = BytesMut::new();
    value.to_sql(ty, &mut out).unwrap();
    out.to_vec()
}

#[test]
fn makes_an_array_of_nested_vectors() {
    let array = ints(vec![Some(1), None, Some(3)]);
    assert_eq!(array.dimensions(), [ArrayDimension::new(1, 3)]);
    assert_eq!(array.to_string(), "{1,NULL,3}");
    assert_eq!(array.to_list(), [Some(1), None, Some(3)]);
    assert_eq!((array.at([1]), array.at([2]), array.at([4])), (Some(&1), None, None));
    for empty in [PgArray::<i32, 2>::new(vec![]).unwrap(), PgArray::<i32, 2>::new(vec![vec![], vec![]]).unwrap()] {
        assert_eq!((empty.dimension_count(), empty.to_string().as_str()), (0, "{}"));
        assert_eq!((empty.dimensions().len(), empty.to_list().len(), empty.at([1, 1])), (0, 0, None));
    }
    let two = PgArray::<i32, 2>::new(vec![vec![Some(1), Some(2)], vec![Some(3), Some(4)]]).unwrap();
    assert_eq!((two.dimension_count(), two.to_string().as_str(), two.at([2, 1])), (2, "{{1,2},{3,4}}", Some(&3)));
    assert_eq!(two.to_list(), [[Some(1), Some(2)], [Some(3), Some(4)]]);
    let six = PgArray::<bool, 6>::new(vec![vec![vec![vec![vec![vec![Some(true)]]]]]]).unwrap();
    assert_eq!(six.to_string(), "{{{{{{t}}}}}}");
    assert_eq!(six.at([1; 6]), Some(&true));
    assert_eq!(PgArray::try_from(vec![1i64, 2]).unwrap().to_string(), "{1,2}");
}

#[test]
fn makes_an_array_of_dimensions() {
    let shifted = PgArray::<i32, 1>::of(vec![ArrayDimension::new(0, 3)], vec![Some(1), None, Some(3)]).unwrap();
    assert_eq!(shifted.to_string(), "[0:2]={1,NULL,3}");
    assert_eq!((shifted.at([0]), shifted.at([3])), (Some(&1), None));
    let last = PgArray::<i32, 1>::of(vec![ArrayDimension::new(2147483646, 1)], vec![Some(1)]).unwrap();
    assert_eq!(last.to_string(), "[2147483646:2147483646]={1}");
    let two = PgArray::<i32, 2>::of(vec![ArrayDimension::new(-2, 2), ArrayDimension::new(5, 2)], (1..5).map(Some).collect());
    assert_eq!(two.unwrap().to_string(), "[-2:-1][5:6]={{1,2},{3,4}}");
    assert_eq!(PgArray::<i32, 1>::of(vec![ArrayDimension::new(4, 0)], vec![]).unwrap().dimension_count(), 0);
}

#[test]
fn refuses_what_is_no_array() {
    let ragged = PgArray::<i32, 2>::new(vec![vec![Some(1), Some(2)], vec![Some(3)]]).unwrap_err();
    assert_eq!(
        (ragged.code(), ragged.message()),
        ("2202E", "multidimensional arrays must have array expressions with matching dimensions")
    );
    let of = |lower, length, count| {
        let refused = PgArray::<i32, 1>::of(vec![ArrayDimension::new(lower, length)], vec![Some(1); count]).unwrap_err();
        format!("{} {}", refused.code(), refused.message())
    };
    assert_eq!(of(2147483647, 1, 1), "54000 array lower bound is too large: 2147483647");
    assert_eq!(of(1, 134217728, 1), "54000 array size exceeds the maximum allowed (134217727)");
    assert_eq!(of(1, -1, 0), "54000 array size exceeds the maximum allowed (134217727)");
    assert_eq!(of(1, 4, 3), "22023 the number of array elements is not the product of the lengths of its dimensions");
    let count = PgArray::<i32, 2>::of(vec![ArrayDimension::new(1, 1)], vec![Some(1)]).unwrap_err();
    assert_eq!((count.code(), count.message()), ("22023", "an array declared to have 2 dimensions cannot have 1"));
}

#[test]
fn reads_an_array_of_text() {
    let read = |text: &str| PgArray::<i32, 1>::parse(&settings(), text);
    assert_eq!(read(" { 1 , null, 3 } ").unwrap().to_string(), "{1,NULL,3}");
    assert_eq!(read("[0:1]={1,2}").unwrap().dimensions(), [ArrayDimension::new(0, 2)]);
    for (text, code) in [("{1", "22P02"), ("{a}", "22P02"), ("{2147483648}", "22003"), ("{{1}}", "22023")] {
        assert_eq!(read(text).unwrap_err().code(), code, "{text}");
    }
    assert_eq!(PgArray::<i32, 2>::parse(&settings(), "{{1},{2,3}}").unwrap_err().code(), "22P02");
    assert_eq!(PgArray::<i32, 2>::parse(&settings(), "{{},{}}").unwrap().dimension_count(), 0);
    // The word NULL without quotes is what the setting makes of it.
    let off = Settings { array_nulls: Some(ArrayNulls::new(false)), ..settings() };
    assert_eq!(PgArray::<String, 1>::parse(&settings(), "{1,NULL}").unwrap().to_list(), [Some("1".to_owned()), None]);
    assert_eq!(PgArray::<String, 1>::parse(&off, "{1,NULL}").unwrap().to_string(), "{1,\"NULL\"}");
    assert_eq!(PgArray::<i32, 1>::parse(&off, "{NULL}").unwrap_err().code(), "22P02");
    let absent = Settings { array_nulls: None, ..settings() };
    assert_eq!(PgArray::<i32, 1>::parse(&absent, "{1}").unwrap().to_string(), "{1}");
    assert!(panicked(|| PgArray::<i32, 1>::parse(&absent, "{NULL}")).contains("waits on arrayNulls"));
    // An element's reader names the setting it needs.
    let message = panicked(|| PgArray::<Oid, 1>::parse(&Settings::default(), "{0b1}"));
    assert!(message.contains("identifierInput"), "{message}");
}

#[test]
fn prints_each_element_as_its_own_text() {
    let read = settings();
    macro_rules! same {
        ($($type:ty, $text:literal;)*) => {
            $(assert_eq!(PgArray::<$type, 1>::parse(&read, $text).unwrap().to_string(), $text);)*
        };
    }
    same! {
        bool, "{t,f}";
        f32, "{1.5,NaN,-0,1e+20,Infinity}";
        f64, "{0.1,1e-07,-Infinity}";
        Vec<u8>, "{\"\\\\x00ff\",\"\\\\x\"}";
        Numeric, "{1.50,NaN}";
        PgBox, "{(1,1),(0,0);(2,2),(0,0)}";
        Point, "{\"(1,2)\"}";
        pgsid::Path, "{\"[(1,2),(3,4)]\"}";
        pgsid::Date, "{2024-02-29,infinity}";
        pgsid::Timestamptz, "{2026-01-01T00:00:00.000000Z}";
        pgsid::Interval, "{P1DT2H}";
        Uuid, "{a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11}";
        pgsid::Inet, "{10.0.0.1/8}";
        pgsid::Bit, "{101}";
        pgsid::Char, "{a,\"\"}";
        pgsid::Regclass, "{pg_class,1259}";
        pgsid::Refcursor, "{\"a b\"}";
        pgsid::Int2vector, "{\"1 2\",\"\"}";
        Xml, "{<a/>}";
        Jsonb, "{\"{\\\"a\\\": 1}\"}";
        Tsvector, "{\"'a':1 'b'\"}";
    }
    let array = texts(&["NULL", "a,b", "", "a b", "{", "q\"\\", "null", "é"]);
    assert_eq!(array.to_string(), r#"{"NULL","a,b","","a b","{","q\"\\","null",é}"#);
    let ranges = PgArray::<Range<i32>, 1>::new(vec![
        Some(Range::Bounds { lower: std::ops::Bound::Included(1), upper: std::ops::Bound::Unbounded }),
        Some(Range::Empty),
    ]);
    assert_eq!(ranges.unwrap().to_string(), "{\"[1,)\",empty}");
    assert_eq!(serde_json::to_string(&ints(vec![Some(1)])).unwrap(), "\"{1}\"");
    assert_eq!(format!("{:?}", ints(vec![Some(1)])), "PgArray({1})");
}

#[test]
fn compares_as_the_server_does() {
    let shifted = PgArray::<i32, 1>::of(vec![ArrayDimension::new(0, 2)], vec![Some(1), Some(2)]).unwrap();
    let plain = ints(vec![Some(1), Some(2)]);
    assert_eq!(numerics("{1.0}"), numerics("{1.00}"));
    assert_eq!(numerics("{1.0}").key(), numerics("{1.00}").key());
    assert!(!numerics("{1.0}").is_identical(&numerics("{1.00}")));
    assert_ne!(shifted, plain);
    assert_ne!(shifted.key(), plain.key());
    assert!(shifted < plain);
    assert_eq!(ints(vec![None]), ints(vec![None]));
    assert!(plain < ints(vec![Some(1), Some(2), Some(3)]));
    assert!(ints(vec![None]) > ints(vec![Some(1)]));
    assert_eq!((plain.key(), ints(vec![None]).key()), (r#"{"1","2"}"#.to_owned(), "{NULL}".to_owned()));
    let floats = |list: &[f64]| PgArray::try_from(list.to_vec()).unwrap();
    assert_eq!(floats(&[f64::NAN, 0.0]), floats(&[f64::NAN, -0.0]));
    assert_eq!(floats(&[0.0]).key(), floats(&[-0.0]).key());
    assert!(!floats(&[0.0]).is_identical(&floats(&[-0.0])));
    assert!(floats(&[f64::NAN]) > floats(&[f64::INFINITY]));
    assert!(PgArray::<Uuid, 1>::parse(&settings(), "{a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11}").unwrap()
        > PgArray::<Uuid, 1>::parse(&settings(), "{00eebc99-9c0b-4ef8-bb6d-6bb9bd380a11}").unwrap());
    let set: HashSet<_> = [numerics("{1.0,2}"), numerics("{1,2.0}"), numerics("{1}")].into();
    assert_eq!(set.len(), 2);
    let points = |text: &str| PgArray::<Point, 1>::parse(&settings(), text).unwrap();
    assert!(points("{\"(1,2)\",NULL}").is_identical(&points("{\"(1,2)\",NULL}")));
    assert!(!points("{\"(1,2)\"}").is_identical(&points("{NULL}")));
}

#[test]
fn compares_text_under_the_collation_it_carries() {
    let (wide, narrow) = (texts(&["\u{10000}"]), texts(&["\u{FFFF}"]));
    assert!(wide > narrow);
    assert!(texts(&["é"]) > texts(&["e"]));
    assert_ne!(texts(&["é"]).key(), texts(&["e"]).key());
    let counted: HashMap<_, _> = [(texts(&["a"]), 1), (texts(&["a"]), 2)].into();
    assert_eq!(counted.len(), 1);
    // The default collation's order comes from the settings.
    let made = |settings: &Settings, value: &str| PgArray::<String, 1>::text(settings, vec![Some(value.to_owned())]).unwrap();
    assert!(made(&ordering(), "a") < made(&ordering(), "b"));
    assert_eq!(made(&settings(), "a"), made(&settings(), "a"));
    assert!(panicked(|| made(&settings(), "a") < made(&settings(), "b")).contains("waits on defaultCollation"));
    // Another gives way to the default, and two others conflict.
    assert_eq!(made(&settings(), "a"), texts(&["a"]));
    let french = Collation::named("fr_FR.utf8", true);
    let other = PgArray::<String, 1>::text_with_collation(&settings(), vec![Some("a".to_owned())], &french).unwrap();
    assert_eq!(other, other.clone());
    assert!(panicked(|| other == texts(&["a"])).contains("42P22"));
    assert!(panicked(|| other < other.clone()).contains("fr_FR.utf8"));
    let loose = Collation::named("loose", false);
    let loose = PgArray::<String, 1>::text_with_collation(&settings(), vec![Some("a".to_owned())], &loose).unwrap();
    assert!(panicked(|| loose == loose.clone()).contains("not deterministic"));
    let latin = made(&Settings { server_encoding: Some(ServerEncoding::Latin1), ..settings() }, "a");
    assert!(panicked(|| latin == made(&settings(), "a")).contains("two server encodings"));
    // The spaces that end a bpchar count for nothing.
    let padded = |value: &str| PgArray::<String, 1>::bpchar(&ordering(), vec![Some(value.to_owned())]).unwrap();
    assert_eq!(padded("a "), padded("a"));
    assert_eq!((padded("a ").key(), padded("a ").to_string()), (r#"{"a"}"#.to_owned(), r#"{"a "}"#.to_owned()));
    assert!(made(&ordering(), "a ") > made(&ordering(), "a"));
}

#[test]
fn makes_text_the_encoding_holds() {
    let one = |value: &str| vec![Some(value.to_owned())];
    let latin = Settings { server_encoding: Some(ServerEncoding::Latin1), ..settings() };
    assert_eq!(PgArray::<String, 1>::text(&latin, one("€")).unwrap_err().code(), "22P05");
    assert_eq!(PgArray::<String, 1>::varchar(&settings(), one("a\0")).unwrap_err().code(), "22021");
    assert!(panicked(|| PgArray::<String, 1>::text(&Settings::default(), one("a"))).contains("waits on serverEncoding"));
    let long = PgArray::<String, 1>::name(&settings(), one(&"a".repeat(70))).unwrap();
    assert_eq!(long.at([1]).unwrap().len(), 63);
    let of = PgArray::<String, 1>::text_of(&settings(), vec![ArrayDimension::new(3, 1)], one("a")).unwrap();
    assert_eq!(of.to_string(), "[3:3]={a}");
}

#[test]
fn sends_the_array_it_read() {
    let raw = sent(&Type::INT4, &[(2, -2), (2, 5)], &[1, 2, 3, 4].map(i32::to_be_bytes).each_ref().map(|item| Some(&item[..])));
    let array = PgArray::<i32, 2>::from_sql(&Type::INT4_ARRAY, &raw).unwrap();
    assert_eq!(array.dimension_count(), 2);
    assert_eq!(written(&array, &Type::INT4_ARRAY), raw);
    assert_eq!(array.to_string(), "[-2:-1][5:6]={{1,2},{3,4}}");
    // One made of the same parts is written alike.
    let made = PgArray::<i32, 2>::of(array.dimensions().to_vec(), (1..5).map(Some).collect()).unwrap();
    assert_eq!(written(&made, &Type::INT4_ARRAY), raw);
    let null = ints(vec![None, Some(7)]);
    assert_eq!(written(&null, &Type::INT4_ARRAY), sent(&Type::INT4, &[(2, 1)], &[None, Some(&7i32.to_be_bytes())]));
    let empty = PgArray::<i32, 2>::from_sql(&Type::INT4_ARRAY, &sent(&Type::INT4, &[], &[])).unwrap();
    assert_eq!((empty.dimension_count(), empty.to_list().len()), (0, 0));
    // Another element type has its elements written anew.
    let text = sent(&Type::TEXT, &[(1, 1)], &[Some(b"a")]);
    let text = PgArray::<String, 1>::from_sql(&Type::TEXT_ARRAY, &text).unwrap();
    assert_eq!(written(&text, &Type::VARCHAR_ARRAY), sent(&Type::VARCHAR, &[(1, 1)], &[Some(b"a")]));
    let count = PgArray::<i32, 1>::from_sql(&Type::INT4_ARRAY, &raw).unwrap_err();
    let count = count.downcast_ref::<DimensionError>().unwrap();
    assert_eq!((count.found, count.declared), (2, &[1][..]));
}

#[test]
fn reads_a_malformed_array_when_it_is_needed() {
    let mut raw = sent(&Type::INT4, &[(1, 1)], &[Some(&1i32.to_be_bytes())]);
    raw[20..24].copy_from_slice(&9i32.to_be_bytes());
    let array = PgArray::<i32, 1>::from_sql(&Type::INT4_ARRAY, &raw).unwrap();
    assert_eq!(written(&array, &Type::INT4_ARRAY), raw);
    assert_eq!(panicked(|| array.to_list()), "pgsid: the server sent a malformed int4[]: an element is cut short");
    assert!(panicked(|| array == array.clone()).contains("malformed int4[]"));
    // A length that no bytes stand behind allocates nothing.
    let huge = sent(&Type::INT4, &[(i32::MAX, 1), (i32::MAX, 1)], &[]);
    let huge = PgArray::<i32, 2>::from_sql(&Type::INT4_ARRAY, &huge).unwrap();
    assert!(panicked(|| huge.dimensions().len()).contains("fewer elements"));
}

#[test]
fn carries_what_the_client_and_the_column_give() {
    let raw = sent(&Type::TEXT, &[(1, 1)], &[Some(b"a")]);
    let read = || PgArray::<String, 1>::from_sql(&Type::TEXT_ARRAY, &raw).unwrap();
    assert!(panicked(|| read() == read()).contains("collation of an array the server sent is not known"));
    let mut whole = read();
    whole.carry_collation(Collation::DEFAULT);
    whole.carry_settings(&ordering());
    assert_eq!(whole, texts(&["a"]));
    assert!(whole <= whole.clone());
    // The elements of an array read later have what the client gave the array.
    let raw = sent(&Type::JSONB, &[(1, 1)], &[Some(b"\x01{\"a\": 1}")]);
    let mut documents = PgArray::<Jsonb, 1>::from_sql(&Type::JSONB_ARRAY, &raw).unwrap();
    documents.carry_settings(&settings());
    let other = Jsonb::parse(&Settings { server_encoding: Some(ServerEncoding::Latin1), ..settings() }, "{\"a\": 1}").unwrap();
    assert!(panicked(|| documents.at([1]).unwrap() == &other).contains("two server encodings"));
    // A domain over bpchar is compared as a bpchar is.
    let domain = Type::new("padded".into(), 90000, Kind::Domain(Type::BPCHAR), "public".into());
    let array = Type::new("_padded".into(), 90001, Kind::Array(domain.clone()), "public".into());
    let read = |bytes: &[u8]| {
        let mut read = PgArray::<String, 1>::from_sql(&array, &sent(&domain, &[(1, 1)], &[Some(bytes)])).unwrap();
        read.carry_collation(Collation::C);
        read
    };
    assert_eq!(read(b"a "), read(b"a"));
}

#[test]
fn holds_a_project_s_own_types() {
    let moods = |text: &str| PgArray::<Mood, 1>::parse(&settings(), text);
    assert!(moods("{happy}").unwrap() > moods("{sad,happy}").unwrap());
    assert_eq!(moods("{sad,NULL}").unwrap(), PgArray::new(vec![Some(Mood::Sad), None]).unwrap());
    let refused = moods("{glad}").unwrap_err();
    assert_eq!((refused.code(), refused.message()), ("22P02", "invalid input value for enum mood: \"glad\""));
    let tags = |list| PgArray::<Tag, 1>::text(&settings(), list);
    assert_eq!(tags(vec![None]).unwrap_err().code(), "23502");
    assert_eq!(PgArray::<Tag, 1>::parse(&settings(), "{NULL}").unwrap_err().message(), "domain tag does not allow null values");
    // Its own collation is one with an order here, which the settings do not have the default's of.
    assert!(tags(vec![Some(Tag("a".to_owned()))]).unwrap() < tags(vec![Some(Tag("b".to_owned()))]).unwrap());
}

#[test]
fn holds_one_of_several_dimension_counts() {
    let raw = |dimensions: &[(i32, i32)]| {
        let cells = [Some(&[0, 0, 0, 1][..])];
        sent(&Type::INT4, dimensions, if dimensions.is_empty() { &[] } else { &cells })
    };
    let read = |dimensions: &[(i32, i32)]| Array1Or2::<i32>::from_sql(&Type::INT4_ARRAY, &raw(dimensions));
    assert!(matches!(read(&[]).unwrap(), Array1Or2::D1(array) if array.dimension_count() == 0));
    assert!(matches!(read(&[(1, 1), (1, 1)]).unwrap(), Array1Or2::D2(_)));
    let error = read(&[(1, 1); 3]).unwrap_err();
    assert_eq!(error.to_string(), "array has 3 dimensions, but the column's dimensions mapping declares [1, 2]");
    assert_ne!(read(&[(1, 1)]).unwrap(), read(&[(1, 1), (1, 1)]).unwrap());
    assert!(read(&[(1, 1)]).unwrap() < read(&[(1, 1), (1, 1)]).unwrap());
    let empty = Array1Or2::D2(PgArray::<i32, 2>::new(vec![]).unwrap());
    assert_eq!(empty, read(&[]).unwrap());
    assert_eq!(written(&read(&[(1, 4)]).unwrap(), &Type::INT4_ARRAY), raw(&[(1, 4)]));
}
