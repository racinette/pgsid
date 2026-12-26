use std::cmp::Ordering;
use std::collections::HashSet;
use std::panic::{catch_unwind, AssertUnwindSafe};

use bytes::BytesMut;
use pgsid::evaluator::checkruntime::{AclitemValue, JsonpathValue, OidValue};
use pgsid::*;
use postgres_types::{Format, FromSql, Kind, ToSql, Type};

fn encoded(encoding: ServerEncoding) -> Settings {
    Settings { server_encoding: Some(encoding), ..Default::default() }
}
// A server of UTF8 whose database's default collation is C.
fn utf8() -> Settings {
    Settings { default_collation: Some(DefaultCollation::C), ..encoded(ServerEncoding::Utf8) }
}
fn refused<T: std::fmt::Debug>(made: Result<T, SqlError>) -> String {
    let error = made.unwrap_err();
    format!("{} {}", error.code(), error.message())
}
fn panicked<T>(call: impl FnOnce() -> T) -> String {
    let cause = catch_unwind(AssertUnwindSafe(call)).err().expect("the call did not panic");
    cause.downcast_ref::<String>().cloned().unwrap_or_else(|| cause.downcast_ref::<&str>().unwrap().to_string())
}
fn sent(value: &impl ToSql, ty: &Type) -> Vec<u8> {
    assert!(matches!(value.encode_format(ty), Format::Binary));
    let mut out = BytesMut::new();
    value.to_sql(ty, &mut out).unwrap();
    out.to_vec()
}
fn unsent(value: &impl ToSql, ty: &Type) -> String {
    value.to_sql(ty, &mut BytesMut::new()).err().unwrap().to_string()
}
// The bytes a value read of them is sent as.
fn returned<T: ToSql + for<'a> FromSql<'a>>(ty: &Type, bytes: &[u8]) -> (T, Vec<u8>) {
    let value = T::from_sql(ty, bytes).unwrap();
    let back = sent(&value, ty);
    (value, back)
}

#[test]
fn a_position_in_the_log() {
    let lsn = PgLsn::parse("16/B374D848").unwrap();
    assert_eq!((lsn.to_u64(), lsn.to_string().as_str()), (0x16_B374_D848, "16/B374D848"));
    assert_eq!(PgLsn::from(u64::MAX).to_string(), "FFFFFFFF/FFFFFFFF");
    assert_eq!("0/00000001".parse::<PgLsn>().unwrap().to_string(), "0/1");
    for text in ["100000000/0", "16B374D848", " 0/0", "0/0 "] {
        assert_eq!(refused(PgLsn::parse(text)), format!("22P02 invalid input syntax for type pg_lsn: \"{text}\""));
    }
    assert!(PgLsn::from_u64(u64::MAX) > PgLsn::from_u64(i64::MAX as u64));
    let (read, back) = returned::<PgLsn>(&Type::PG_LSN, &u64::MAX.to_be_bytes());
    assert_eq!((read.to_u64(), back), (u64::MAX, u64::MAX.to_be_bytes().to_vec()));
    assert_eq!(serde_json::to_string(&lsn).unwrap(), "\"16/B374D848\"");
}

#[test]
fn a_place_of_a_row() {
    let tid = Tid::new(u32::MAX, u16::MAX);
    assert_eq!((tid.block(), tid.offset(), tid.to_string().as_str()), (u32::MAX, u16::MAX, "(4294967295,65535)"));
    let glibc = |long_bits| Settings {
        identifier_input: Some(IdentifierInput { binary_prefix: true, bare_hex_prefix: false, long_bits }),
        ..Default::default()
    };
    let bits64 = glibc(LongBits::Bits64);
    for text in ["(12,3)", " (12,3)", "( 12,3)", "(12, 3)", "(12,3) "] {
        assert_eq!(Tid::parse(&Settings::default(), text).unwrap(), Tid::new(12, 3), "{text}");
    }
    assert_eq!(Tid::parse(&bits64, "(-1,1)").unwrap(), Tid::new(u32::MAX, 1));
    assert_eq!(Tid::parse(&bits64, "(-2147483648,1)").unwrap(), Tid::new(2147483648, 1));
    for text in ["(-2147483649,1)", "(4294967296,1)", "(1,65536)", "(1,-1)", "(12 ,3)"] {
        assert_eq!(refused(Tid::parse(&bits64, text)), format!("22P02 invalid input syntax for type tid: \"{text}\""));
    }
    assert!(panicked(|| Tid::parse(&Settings::default(), "(-2147483649,1)")).contains("identifierInput"));
    assert!(panicked(|| Tid::parse(&bits64, "(,1)")).ends_with("0 or is refused."));
    assert!(Tid::new(2, 0) > Tid::new(1, 65535));
    let bytes = [0, 0, 0, 12, 0, 3];
    assert_eq!(returned::<Tid>(&Type::TID, &bytes), (Tid::new(12, 3), bytes.to_vec()));
}

#[test]
fn a_byte() {
    let texts: Vec<String> = [97, 0, 200].map(|byte| Char::new(byte).to_string()).into();
    assert_eq!(texts, ["a", "", "\\310"]);
    let parsed = |settings: &Settings, text| Char::parse(settings, text).unwrap().byte();
    assert_eq!(["abc", "", "\\303", "\\0"].map(|text| parsed(&utf8(), text)), [97, 0, 195, 92]);
    assert_eq!(parsed(&utf8(), "é"), 195);
    assert_eq!(parsed(&encoded(ServerEncoding::Latin1), "é"), 233);
    assert_eq!(parsed(&encoded(ServerEncoding::SqlAscii), "é"), 195);
    assert!(panicked(|| Char::parse(&Settings::default(), "a")).contains("serverEncoding"));
    assert!(Char::new(200) > Char::new(97));
    assert_eq!(returned::<Char>(&Type::CHAR, &[200]), (Char::new(200), vec![200]));
}

#[test]
fn a_snapshot() {
    let snapshot = PgSnapshot::parse("10:20:10,14,14,15").unwrap();
    assert_eq!(snapshot.to_string(), "10:20:10,14,15");
    assert_eq!((snapshot.xmin(), snapshot.xmax()), (Xid8::new(10), Xid8::new(20)));
    assert_eq!(snapshot.running(), [10, 14, 15].map(Xid8::new));
    for text in ["0:20:", "20:10:", "10:20:9", "10:20:20", "10:20:14,12"] {
        let message = format!("22P02 invalid input syntax for type pg_snapshot: \"{text}\"");
        assert_eq!(refused(PgSnapshot::parse(text)), message);
        assert_eq!(refused(TxidSnapshot::parse(text)), message);
    }
    let last = "18446744073709551615:18446744073709551615:";
    assert_eq!(TxidSnapshot::parse(last).unwrap().xmin(), -1);
    assert_eq!(PgSnapshot::parse(last).unwrap().xmin(), Xid8::new(u64::MAX));
    let message = |ids: &[u64]| {
        let mut bytes = (ids.len() as i32).to_be_bytes().to_vec();
        [10, 20].iter().chain(ids).for_each(|id| bytes.extend(id.to_be_bytes()));
        bytes
    };
    let (read, back) = returned::<PgSnapshot>(&Type::PG_SNAPSHOT, &message(&[10, 14, 15]));
    assert!(read.is_identical(&snapshot));
    assert_eq!(back, message(&[10, 14, 15]));
    assert!(PgSnapshot::from_sql(&Type::PG_SNAPSHOT, &message(&[14, 12])).is_err());
    assert!(!<PgSnapshot as FromSql>::accepts(&Type::TXID_SNAPSHOT));
}

#[test]
fn a_cursor_and_the_vectors() {
    assert_eq!(Refcursor::new("c1").name(), "c1");
    assert_eq!(returned::<Refcursor>(&Type::REFCURSOR, b"c1").1, b"c1");
    let vector = Int2vector::new(vec![1, 2, 3]);
    assert_eq!((vector.len(), vector.to_string().as_str(), vector.to_list()), (3, "1 2 3", vec![1, 2, 3]));
    assert_eq!("  1   2 ".parse::<Int2vector>().unwrap().to_string(), "1 2");
    assert_eq!(refused(Int2vector::parse("32768")), "22003 value \"32768\" is out of range for type smallint");
    assert_eq!(refused(Int2vector::parse("1,2")), "22P02 invalid input syntax for type smallint: \"1,2\"");
    let oids = |numbers: &[u32]| Oidvector::new(numbers.iter().map(|number| Oid::new(*number)).collect());
    assert_eq!(Oidvector::parse(&utf8(), "-1").unwrap(), oids(&[u32::MAX]));
    assert!(panicked(|| Oidvector::parse(&utf8(), "0b1 2")).contains("identifierInput"));
    assert_eq!(oids(&[2]).cmp(&oids(&[1, 5])), Ordering::Less);
    assert_eq!(Int2vector::new(vec![2]).cmp(&Int2vector::new(vec![1, 5])), Ordering::Greater);
    assert_ne!(oids(&[1, 2]), oids(&[2, 1]));
    assert_eq!(HashSet::from([oids(&[1]), oids(&[1]), oids(&[2])]).len(), 2);
    assert_eq!(serde_json::to_string(&oids(&[1, 2])).unwrap(), "[1,2]");
    let bytes = b"\0\0\0\x01\0\0\0\0\0\0\0\x15\0\0\0\x02\0\0\0\0\0\0\0\x02\0\x01\0\0\0\x02\0\x02";
    assert_eq!(returned::<Int2vector>(&Type::INT2_VECTOR, bytes), (Int2vector::new(vec![1, 2]), bytes.to_vec()));
    // The server sends an empty vector in binary and refuses it.
    let empty = Int2vector::from_sql(&Type::INT2_VECTOR, b"\0\0\0\x01\0\0\0\0\0\0\0\x15\0\0\0\0\0\0\0\0").unwrap();
    assert!(empty.is_empty() && matches!(empty.encode_format(&Type::INT2_VECTOR), Format::Text));
    assert!(unsent(&empty, &Type::INT2_VECTOR).contains("no binary form"));
    let mut text = BytesMut::new();
    oids(&[]).to_sql(&text_type(Type::OID_VECTOR), &mut text).unwrap();
    assert!(text.is_empty());
}

#[test]
fn an_alias_holds_an_oid_or_a_name() {
    let table = Regclass::from_oid(Oid::new(1259));
    let named = Regclass::from_name("pg_class");
    assert_eq!((table.oid(), table.name(), table.to_string().as_str()), (Some(Oid::new(1259)), None, "1259"));
    assert_eq!((named.oid(), named.name(), named.to_string().as_str()), (None, Some("pg_class"), "pg_class"));
    assert!(!table.is_identical(&named) && table.is_identical(&Regclass::from_oid(Oid::new(1259))));
    let bytes = [0, 0, 4, 0xeb];
    let (read, back) = returned::<Regclass>(&Type::REGCLASS, &bytes);
    assert!(read.is_identical(&table));
    assert_eq!(back, bytes);
    // A name is written for the type marked for text alone, itself or under a domain, never as the bytes
    // of an identifier.
    let four = Regclass::from_name("abcd");
    assert!(matches!(four.encode_format(&Type::REGCLASS), Format::Text));
    assert!(unsent(&four, &Type::REGCLASS).contains("a regclass that holds a name has no binary form"));
    assert!(vec![four.clone()].to_sql(&Type::REGCLASS_ARRAY, &mut BytesMut::new()).is_err());
    let domain = Type::new("place".to_owned(), 70000, Kind::Domain(Type::REGCLASS), "public".to_owned());
    for ty in [Type::REGCLASS, domain] {
        let mut out = BytesMut::new();
        let text = text_type(ty);
        assert!(<Regclass as ToSql>::accepts(&text));
        four.to_sql(&text, &mut out).unwrap();
        assert_eq!(&out[..], b"abcd");
    }
    assert!(!<Regclass as ToSql>::accepts(&Type::REGTYPE));
    let read = |value: &dyn Fn(&Settings) -> OidValue| value(&utf8());
    assert!(matches!(read(&|settings| wrap::sent_oid_alias(settings, &table)), OidValue::Value(1259)));
    assert!(matches!(read(&|settings| wrap::sent_oid_alias(settings, &named)), OidValue::Unknown));
    let malformed = Regclass::from_name("a..b");
    assert!(matches!(read(&|settings| wrap::sent_oid_alias(settings, &malformed)), OidValue::Error(_)));
}

#[test]
fn a_path() {
    let made = |text| Jsonpath::parse(&utf8(), text);
    let printed = |text| made(text).unwrap().to_string();
    assert_eq!(printed("$.a[*] ? (@ > 1)"), "$.\"a\"[*]?(@ > 1)");
    assert_eq!((printed("lax $.a").as_str(), printed("strict $.a").as_str()), ("$.\"a\"", "strict $.\"a\""));
    assert_eq!(refused(made("$.a[")), "42601 syntax error at end of jsonpath input");
    assert_eq!(refused(made("")), "22P02 invalid input syntax for type jsonpath: \"\"");
    assert_eq!(refused(made("  ")), "22P02 invalid input syntax for type jsonpath: \"  \"");
    let hexadecimal = "42601 invalid hexadecimal character sequence at or near";
    assert_eq!(refused(made("\"a\\xZ\"")), format!("{hexadecimal} \"\\x\" of jsonpath input"));
    assert_eq!(refused(made("\"\\x1")), format!("{hexadecimal} \"\\x1\" of jsonpath input"));
    assert_eq!(made("$.a ? (@ like_regex \"(\")").unwrap_err().code(), "2201B");
    let latin = encoded(ServerEncoding::Latin1);
    assert_eq!(Jsonpath::parse(&latin, "$.\"é\"").unwrap().to_string(), "$.\"é\"");
    assert!(Jsonpath::parse(&latin, "$.a ? (@ like_regex \"^a\")").is_ok());
    // Whether a character is a space that expanded syntax skips is the locale's to say.
    assert!(panicked(|| made("$.a ? (@ like_regex \"(?x)a|\u{2003}*\")")).contains("locale decides"));
    assert!(panicked(|| Jsonpath::parse(&latin, "$.\"é\\u4e00\"")).contains("serverEncoding"));
    assert!(panicked(|| Jsonpath::parse(&Settings::default(), "$")).contains("serverEncoding"));
    // The version byte goes before the text wherever a value is sent, and the text of a read value is kept.
    let pattern = b"\x01$.\"a\"?(@ like_regex \"^a\")";
    let (read, back) = returned::<Jsonpath>(&Type::JSONPATH, pattern);
    assert_eq!(back, pattern);
    assert!(read.is_identical(&made("$.a ? (@ like_regex \"^a\")").unwrap()));
    let mut list = BytesMut::new();
    vec![made("$").unwrap()].to_sql(&Type::JSONPATH_ARRAY, &mut list).unwrap();
    assert!(list.ends_with(b"\0\0\0\x02\x01$"));
    let malformed = Jsonpath::from_sql(&Type::JSONPATH, b"\x01$.a[").unwrap();
    assert_eq!(malformed.to_string(), "$.a[");
    assert!(panicked(|| wrap::jsonpath(&malformed)).contains("invalid jsonpath"));
    let read = |settings: &Settings| {
        server_encoding::carried(settings, Jsonpath::from_sql(&Type::JSONPATH, "\x01$.\"é\"".as_bytes()).unwrap())
    };
    assert!(panicked(|| wrap::jsonpath(&read(&latin))).contains("LATIN1"));
    assert!(matches!(wrap::jsonpath(&read(&utf8())), JsonpathValue::Value(_)));
    assert!(matches!(wrap::sent_jsonpath(&Settings::default(), &read(&Settings::default())), JsonpathValue::Unknown));
}

#[test]
fn an_aclitem_is_its_text() {
    let item = Aclitem::from_text(&utf8(), "postgres=r/postgres");
    assert_eq!(item.to_string(), "postgres=r/postgres");
    assert!(matches!(item.encode_format(&Type::ACLITEM), Format::Text));
    assert!(matches!(wrap::aclitem(&item), AclitemValue::Unknown));
    let malformed = Aclitem::from_text(&utf8(), "not an aclitem");
    assert!(matches!(wrap::aclitem(&malformed), AclitemValue::Error(error) if error.message == "unrecognized key word: \"not\""));
    // A name of forty characters is eighty bytes under UTF8 and forty under LATIN1.
    let long = format!("{}=r/postgres", "é".repeat(40));
    let read = |encoding| {
        let max_identifier_bytes = Some(MaxIdentifierBytes::new(63).unwrap());
        wrap::aclitem(&Aclitem::from_text(&Settings { max_identifier_bytes, ..encoded(encoding) }, &long))
    };
    assert!(matches!(read(ServerEncoding::Utf8), AclitemValue::Error(error) if error.message == "identifier too long"));
    assert!(matches!(read(ServerEncoding::Latin1), AclitemValue::Unknown));
}

#[test]
fn every_value_is_json_of_its_text() {
    let texts = [
        serde_json::to_string(&Tid::new(1, 2)),
        serde_json::to_string(&Char::new(97)),
        serde_json::to_string(&TxidSnapshot::parse("1:2:").unwrap()),
        serde_json::to_string(&Refcursor::new("c")),
        serde_json::to_string(&Regtype::from_name("integer")),
        serde_json::to_string(&Jsonpath::parse(&utf8(), "$").unwrap()),
        serde_json::to_string(&Aclitem::from_text(&utf8(), "=r/a")),
    ];
    let expected = ["\"(1,2)\"", "\"a\"", "\"1:2:\"", "\"c\"", "\"integer\"", "\"$\"", "\"=r/a\""];
    assert_eq!(texts.map(Result::unwrap), expected);
}

#[test]
fn a_value_is_read_from_its_json() {
    fn kept<T: serde::Serialize + for<'a> serde::Deserialize<'a>>(json: &str) {
        let value: T = serde_json::from_str(json).unwrap();
        assert_eq!(serde_json::to_string(&value).unwrap(), json);
    }
    fn read<T: for<'a> serde::Deserialize<'a>>(json: &str) -> bool {
        serde_json::from_str::<T>(json).is_ok()
    }
    kept::<PgLsn>("\"16/B374D848\"");
    kept::<Tid>("\"(4294967295,3)\"");
    kept::<Char>("\"\\\\310\"");
    kept::<PgSnapshot>("\"10:20:14\"");
    kept::<TxidSnapshot>("\"10:20:14\"");
    kept::<Refcursor>("\"a cursor\"");
    kept::<Int2vector>("[1,-2]");
    kept::<Oidvector>("[4294967295]");
    kept::<Regclass>("\"1259\"");
    kept::<Regclass>("\"pg_class\"");
    assert_eq!(serde_json::from_str::<Regclass>("\"1259\"").unwrap().oid(), Some(Oid::new(1259)));
    assert_eq!(serde_json::from_str::<Regoper>("\"-\"").unwrap().name(), Some("-"));
    assert!(!read::<PgLsn>("\"x\"") && !read::<Tid>("\"(,1)\"") && !read::<Char>("\"ab\"") && !read::<Int2vector>("[32768]"));
}
