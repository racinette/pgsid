import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildProject } from '../../src/project-runtime.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import {
  compositeAnswers,
  compositeFixture,
  compositeTexts,
  orderedComposites,
} from '../support/composite-cases.js'
import { writeRustCrate } from '../support/rust-crate.js'

// Composites of a project's types and the row types of its relations, held against the server's: what each
// refuses and stores, how it orders two, and what a query gives back of one it sent.

const serverUrl = process.env['PGSID_TEST_SERVER_URL']
const encodings = ['UTF8', 'LATIN1', 'SQL_ASCII'] as const
type Encoding = (typeof encodings)[number]
const database = (encoding: Encoding) =>
  `pgsid_enc_probe_rust_composites_${process.pid}_${encoding.toLowerCase()}`
const urlOf = (encoding?: Encoding): string => {
  const url = new URL(serverUrl!)
  if (encoding) url.pathname = `/${database(encoding)}`
  return url.href
}

const names = Object.keys(compositeTexts)
const plain = (type: string): string => type.slice(4)
const rustType = (type: string): string =>
  type === 'app.tbl' ? 'row_types::Tbl' : `${plain(type)[0]!.toUpperCase()}${plain(type).slice(1)}`
const numbered = (count: number, item: (index: number) => string): string[] =>
  Array.from({ length: count }, (_, index) => item(index))
const wide = numbered(200, (index) => `f${index} ${index % 2 ? 'int4' : 'varchar(3)'}`).join(', ')
const schema = `${compositeFixture}CREATE TYPE app.words AS (
  "new" int4, "parse" int4, "new_value" int4, "clone" int4, "eq" int4, "to_string" int4, "type" int4,
  "self" int4, "held" int4, "settings" text, "key" int4, "cmp" int4, "is_identical" int4, "fmt" int4
);
CREATE DOMAIN app.inner_text AS varchar(3) CHECK (VALUE <> 'no');
CREATE DOMAIN app.outer_text AS app.inner_text NOT NULL;
CREATE DOMAIN app.home AS app.address CHECK ((VALUE).street <> 'no');
CREATE TYPE app.deep AS (t app.outer_text, h app.home, l app.m[]);
CREATE TYPE app.address_range AS RANGE (subtype = app.address);
CREATE TYPE app.grants AS (n int4, a aclitem);
CREATE TYPE app.named AS (n name[]);
CREATE TYPE app.wide AS (${wide});
CREATE TYPE app.amt_fields AS ("into_fields" int4, "into_fields_value" int4);
CREATE TABLE app.geo_fields (id int4);
CREATE TYPE app.empty AS ();
CREATE TABLE app.wide_table (${wide});
CREATE TABLE app.held (
  id integer PRIMARY KEY, ${names.map((name) => `${plain(name)} ${name}`).join(', ')},
  addresses app.address[], places app.place[], amts app.amt_range, rows app.tbl[], deep app.deep,
  wide app.wide, words app.words
);
CREATE TABLE app.checked (
  addr app.address CHECK ((addr).street <> 'bad'),
  m app.m CHECK ((m).n < 1.01),
  c app.c CHECK ((c).a > 0),
  place app.place CHECK (((place).addr).city IS DISTINCT FROM 'no' AND (place).tags[1] <> 'x'),
  amts app.amt_range CHECK (amts @> ROW(1, 1)::app.amt),
  words app.words CHECK ((words).new > (words).parse AND (words).type > 0 AND (words).settings <> 'no'),
  label app.label CHECK ((label).street < 'b')
);
`
const columns = [
  ...names.map(plain),
  'addresses',
  'places',
  'amts',
  'rows',
  'deep',
  'wide',
  'words',
]
const queries = `-- name: InsertHeld :exec
INSERT INTO app.held (id, ${columns.join(', ')}) VALUES (@id, ${columns.map((name) => `@${name}`).join(', ')});
-- name: GetHeld :one
SELECT ${columns.join(', ')} FROM app.held WHERE id = @id;
-- name: WholeRow :one
SELECT t FROM app.tbl t WHERE a = @a;
-- name: Differ :one
SELECT @a::app.address IS DISTINCT FROM @b::app.address AS differs, @a::app.address AS a, @b::app.address AS b;
`

const main = `mod db;
mod queries {
    pub mod held;
}

use std::fmt::{Debug, Display};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::panic::{catch_unwind, AssertUnwindSafe};

use db::app::*;
use pgsid::{
    Bound, CarriesSettings, CheckFailure, Client, Composite, DefaultCollation, EqualComposite, Numeric, ParsedElement, PgArray, Point,
    ServerEncoding, Settings, SqlError,
};
use postgres_types::{FromSqlOwned, ToSql};
use queries::held as q;
use serde::Deserialize;

type Db = Client<tokio_postgres::Client>;

#[derive(Deserialize)]
struct Answer {
    text: Option<String>,
    refused: Option<String>,
    message: Option<String>,
}
#[derive(Deserialize)]
struct Case {
    name: String,
    texts: Vec<String>,
    stored: Vec<Answer>,
    order: Vec<Vec<i32>>,
}

async fn connect(database: &str) -> Db {
    let url = std::env::var(format!("PGSID_COMPOSITES_{}", database.to_uppercase())).unwrap();
    let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls).await.unwrap();
    tokio::spawn(connection);
    Client::connect(client, Settings { array_nulls: Some(pgsid::ArrayNulls::new(true)), ..Settings::default() }).await.unwrap()
}
fn hashed(value: &impl Hash) -> u64 {
    let mut hasher = DefaultHasher::new();
    value.hash(&mut hasher);
    hasher.finish()
}
fn panicked<T>(call: impl FnOnce() -> T) -> String {
    let caught = catch_unwind(AssertUnwindSafe(call)).err().expect("the call did not panic");
    match caught.downcast::<String>() {
        Ok(message) => *message,
        Err(caught) => (*caught.downcast::<&str>().unwrap()).to_owned(),
    }
}
fn refused<T: Debug>(made: Result<T, SqlError>) -> (String, String) {
    let error = made.unwrap_err();
    (error.code().to_owned(), error.message().to_owned())
}
fn n(text: &str) -> Option<Numeric> {
    Some(text.parse().unwrap())
}
fn text(text: &str) -> Option<String> {
    Some(text.to_owned())
}
// The server prints no declaration of a document that is held with one.
fn declared(text: &str) -> bool {
    text.contains("<?xml")
}

async fn stored<C>(client: &Db, case: &Case) -> Vec<(C, C)>
where
    C: Composite + CarriesSettings + ParsedElement + Clone + Display + Send + Sync + ToSql + FromSqlOwned,
{
    let mut values: Vec<(C, C)> = Vec::new();
    for (text, answer) in case.texts.iter().zip(&case.stored) {
        let shown = format!("{} {text}", case.name);
        let read = C::parse_element(client.settings(), text);
        if let Some(refused) = &answer.refused {
            let error = read.err().unwrap_or_else(|| panic!("{shown} is not refused"));
            assert_eq!((error.code(), error.message()), (refused.as_str(), answer.message.as_deref().unwrap()), "{shown}");
            continue;
        }
        let value = read.unwrap_or_else(|error| panic!("{shown}: {error}"));
        // The server stores of the value what it stores of the text given, and gives the value back.
        let select = format!("SELECT $1::{0} AS value, $1::{0}::text AS text, $2::text::{0} AS given", case.name);
        let row = client.query_one(&select, &[&value, &text]).await.unwrap();
        assert_eq!(row.get::<_, String>("text"), answer.text.clone().unwrap(), "{shown}");
        for column in ["value", "given"] {
            let back: C = client.read_column(&row, column).await.unwrap();
            assert_eq!(Composite::is_identical(&back, &value), !declared(text), "{shown}: {back}");
            assert!(declared(text) || back.to_string() == value.to_string(), "{shown}: {back}");
        }
        let again = C::parse_element(client.settings(), &value.to_string()).unwrap();
        assert_eq!(Composite::is_identical(&again, &value), !declared(text), "{shown}");
        let back: C = client.read_column(&row, "value").await.unwrap();
        values.push((value, client.carried(back)));
    }
    assert!(!values.is_empty(), "{}", case.name);
    values
}
async fn compared<C>(client: &Db, case: &Case)
where
    C: EqualComposite + CarriesSettings + ParsedElement + Ord + Hash + Clone + Display + Send + Sync + ToSql + FromSqlOwned,
{
    let values = stored::<C>(client, case).await;
    assert_eq!(values.len(), case.order.len());
    for (left, orders) in values.iter().zip(&case.order) {
        for (right, order) in values.iter().zip(orders) {
            // One read from a row compares as one made here does.
            for (left, right) in [(&left.0, &right.0), (&left.0, &right.1), (&left.1, &right.1)] {
                let shown = format!("{} {left} {right}", case.name);
                assert_eq!(left.cmp(right) as i32, *order, "{shown}");
                assert_eq!(left == right, *order == 0, "{shown}");
                assert_eq!(EqualComposite::key(left) == EqualComposite::key(right), *order == 0, "{shown}");
                assert!(*order != 0 || hashed(left) == hashed(right), "{shown}");
            }
        }
    }
}

fn cases(database: &str) -> Vec<Case> {
    serde_json::from_str(&std::fs::read_to_string(format!("{database}.json")).unwrap()).unwrap()
}
async fn orders_what_the_server_does(database: &str) {
    let client = connect(database).await;
    client.batch_execute("SET TimeZone = 'UTC'").await.unwrap();
    for case in cases(database) {
        match case.name.as_str() {
${names
  .map(
    (name) =>
      `            "${name}" => ${orderedComposites.includes(name) ? `compared::<${rustType(name)}>(&client, &case).await` : `drop(stored::<${rustType(name)}>(&client, &case).await)`},`,
  )
  .join('\n')}
            name => panic!("no type is given for {name}"),
        }
    }
}

fn under(encoding: ServerEncoding) -> Settings {
    Settings { server_encoding: Some(encoding), default_collation: Some(DefaultCollation::C), ..Settings::default() }
}

fn makes_a_value_the_server_would_hold() {
    let utf8 = &under(ServerEncoding::Utf8);
    let address = Address::new(utf8, AddressFields { street: text("1 Main St"), city: None }).unwrap();
    assert_eq!((address.street().map(String::as_str), address.city()), (Some("1 Main St"), None));
    assert_eq!((address.to_string().as_str(), format!("{address:?}").as_str()), ("(\\"1 Main St\\",)", "Address(\\"1 Main St\\",)"));
    assert_eq!(serde_json::to_value(&address).unwrap(), address.to_string());
    assert!(panicked(|| Address::new(&Settings::default(), AddressFields { street: text("a"), city: None })).contains("waits on serverEncoding"));

    // A modifier refuses, rounds and cuts, in arrays too.
    let long = ("22001".to_owned(), "value too long for type character varying(3)".to_owned());
    assert_eq!(refused(M::new(utf8, MFields { s: text("abcd"), n: None })), long);
    assert_eq!(refused(M::new(utf8, MFields { s: None, n: n("1000") })), ("22003".to_owned(), "numeric field overflow".to_owned()));
    let m = M::new(utf8, MFields { s: text("abc  "), n: n("1.005") }).unwrap();
    assert_eq!((m.s().unwrap().as_str(), m.n().unwrap().to_string().as_str()), ("abc", "1.01"));
    let words = |word: &str| Some(PgArray::<String, 1>::text(utf8, vec![text(word)]).unwrap());
    let numbers = Some(PgArray::<Numeric, 1>::new(vec![n("1.005"), None]).unwrap());
    let mods = |v, numbers, b: Option<&str>, c| {
        Mods::new(utf8, ModsFields { v, n: numbers, t: None, tz: None, ti: None, tt: None, b: b.map(|bits| bits.parse().unwrap()), vb: None, i: None, h: None, c })
    };
    let held = mods(words("ab"), numbers, Some("101"), text("a")).unwrap();
    assert_eq!(held.n().unwrap().to_string(), "{1.01,NULL}");
    assert_eq!(held.c().unwrap(), "a  ");
    assert_eq!(refused(mods(words("abcd"), None, None, None)), long);
    assert_eq!(refused(mods(None, None, Some("10"), None)).0, "22026");

    // NOT NULL and CHECK of a field's domain, by the domain's own name, base domains first.
    let dck = |text: &str| Some(Dck::parse_element(utf8, text).unwrap());
    assert_eq!(refused(C::new(utf8, CFields { a: None, b: dck("2") })), ("23502".to_owned(), "domain app.dnn does not allow null values".to_owned()));
    assert_eq!(refused(C::new(utf8, CFields { a: Some(Dnn::new(1)), b: None })).0, "23514");
    // The domain's own modifier rounds the value before its CHECK sees it.
    assert_eq!(refused(Dck::parse_element(utf8, "1.004")).0, "23514");
    assert_eq!(refused(Deep::new(utf8, DeepFields { t: None, h: None, l: None })), ("23502".to_owned(), "domain app.outer_text does not allow null values".to_owned()));

    // Its fields come back as it holds them, and make the value again.
    let fields = m.into_fields();
    assert_eq!((fields.s.as_deref(), fields.n.as_ref().map(ToString::to_string).as_deref()), (Some("abc"), Some("1.01")));
    let changed = M::new(utf8, MFields { s: text("x"), ..fields.clone() }).unwrap();
    assert_eq!((changed.to_string(), M::new(utf8, fields).unwrap().to_string()), ("(x,1.01)".to_owned(), "(abc,1.01)".to_owned()));

    // A row type has the relation's modifiers and none of its constraints.
    assert_eq!(row_types::Tbl::new(utf8, row_types::TblFields { a: None, s: None }).unwrap().to_string(), "(,)");
    assert_eq!(row_types::Tbl::new(utf8, row_types::TblFields { a: Some(-5), s: text("abc") }).unwrap().to_string(), "(-5,abc)");
    assert_eq!(refused(row_types::Tbl::new(utf8, row_types::TblFields { a: Some(1), s: text("abcd") })), long);

    // A width is of the server's characters, which are bytes in SQL_ASCII, and a text of its encoding.
    let latin1 = &under(ServerEncoding::Latin1);
    let ascii = &under(ServerEncoding::SqlAscii);
    assert_eq!(refused(Address::new(latin1, AddressFields { street: text("€"), city: None })).0, "22P05");
    assert_eq!(M::new(ascii, MFields { s: text("éa"), n: None }).unwrap().s().unwrap(), "éa");
    assert_eq!(refused(M::new(ascii, MFields { s: text("éé"), n: None })), long);

    // An array of text is no array of names until the field cuts its elements, by the settings.
    let long_name = "é".repeat(40);
    let limited = &Settings { max_identifier_bytes: Some(pgsid::MaxIdentifierBytes::new(63).unwrap()), ..under(ServerEncoding::Utf8) };
    let named = Named::new(limited, NamedFields { n: Some(PgArray::<String, 1>::text(utf8, vec![text(&long_name)]).unwrap()) }).unwrap();
    assert_eq!(named.to_string(), format!("({{{}}})", "é".repeat(31)));

    // Every field that may not be compared leaves its type identity alone.
    let geo = |x: f64| Geo::new(GeoFields_ { p: Some(Point::new(x, 0.0)), n: Some(1) });
    assert!(geo(0.0).is_identical(&geo(0.0)) && !geo(0.0).is_identical(&geo(-0.0)));
}

fn names_fields_as_the_type_does(settings: &Settings) {
    let of = |last| {
        Words::new(settings, WordsFields { new: Some(1), parse: Some(2), new_value: Some(3), clone: Some(4), eq: Some(5), to_string: Some(6), r#type: Some(7), self_value: Some(8), held: Some(9), settings: text("ten"), key: Some(11), cmp: Some(12), is_identical: Some(13), fmt: Some(last) })
        .unwrap()
    };
    let words = of(14);
    // An accessor has its field's name but where the type has a function of its own, whatever a trait has.
    let numbers = [
        words.new_value_(), words.parse_value(), words.new_value(), words.clone(), words.eq(), words.to_string(), words.r#type(),
        words.self_value(), words.held(), words.key(), words.cmp(), words.is_identical(), words.fmt(),
    ];
    assert_eq!(numbers.map(|number| *number.unwrap()), [1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14]);
    assert_eq!(words.settings().unwrap(), "ten");
    // The operations are the traits' own.
    let copy = Clone::clone(&words);
    assert!(copy == words && copy <= words && Composite::is_identical(&copy, &words) && copy != of(15) && copy < of(15));
    assert_eq!(format!("{words}"), "(1,2,3,4,5,6,7,8,9,ten,11,12,13,14)");
    assert_eq!(EqualComposite::key(&words), EqualComposite::key(&copy));
    assert_eq!(Words::parse(settings, &format!("{words}")).unwrap(), words);
    // A type of the database keeps the name that another's fields would have, and one without fields needs none.
    let taken = AmtFields::new(AmtFieldsFields { into_fields: Some(1), into_fields_value: Some(2) });
    assert_eq!((taken.into_fields_value_(), taken.into_fields_value()), (Some(&1), Some(&2)));
    assert_eq!(taken.into_fields().into_fields, Some(1));
    assert_eq!((GeoFields { id: Some(1) }.id, Empty::new().to_string().as_str()), (Some(1), "()"));
    let odd = "(1,2,3,4,5,6,7,8,9,10,11)".parse::<Odd>().unwrap();
    assert_eq!((odd.to_string(), odd.q_uo_te(), odd.n2(), odd.n1()), (Some(&3), Some(&6), Some(&7), Some(&8)));
}

fn compares_under_the_collations_its_fields_have() {
    let settings = &under(ServerEncoding::Utf8);
    let unknown = &Settings { server_encoding: Some(ServerEncoding::Utf8), ..Settings::default() };
    let of = |street: &str, settings: &Settings| Address::new(settings, AddressFields { street: text(street), city: None }).unwrap();
    assert!(of("a", unknown) != of("B", unknown));
    assert!(panicked(|| of("a", unknown) < of("B", unknown)).contains("(waits on defaultCollation)"));
    assert!(of("a", settings) > of("B", settings));
    // A field of a collation of its own needs no setting, nor does an array of text in one.
    let array = |word: &str| Some(PgArray::<String, 1>::text(unknown, vec![text(word)]).unwrap());
    let colls = |a: &str, b| Colls::new(unknown, CollsFields { a: text(a), b, c: None, d: None }).unwrap();
    assert!(colls("a", None) > colls("B", None));
    assert!(colls("a", array("a")) > colls("a", array("B")));
    let latin1 = Address::new(&under(ServerEncoding::Latin1), AddressFields { street: text("a"), city: None }).unwrap();
    assert!(panicked(|| latin1 == of("a", settings)).contains("encoding"));
}

async fn gives_back_what_it_sent(client: &Db) {
    let settings = client.settings();
    let cases = cases("utf8");
    fn taken<T: ParsedElement>(cases: &[Case], settings: &Settings, name: &str) -> Vec<T> {
        let case = cases.iter().find(|case| case.name == name).unwrap();
        let texts = case.texts.iter().zip(&case.stored).filter(|(text, answer)| answer.refused.is_none() && !declared(text));
        texts.map(|(text, _)| T::parse_element(settings, text).unwrap()).collect()
    }
    let addresses: Vec<Address> = taken(&cases, settings, "app.address");
    let elements = addresses.iter().cloned().map(Some).chain([None, Some(Address::new(settings, AddressFields { street: None, city: None }).unwrap())]).collect();
    let amt = |n: &str, f| Amt::new(AmtFields_ { n: Some(n.parse().unwrap()), f: Some(f) });
    let amts = AmtRange::new(Bound::Included(amt("1.0", 0.5)), Bound::Excluded(amt("2", -1.0))).unwrap();
    assert_eq!(amts.to_string(), "[\\"(1.0,0.5)\\",\\"(2,-1)\\")");
    // Its bounds are in the order of its composites.
    assert_eq!(refused(AmtRange::new(Bound::Included(amt("1", 1.0)), Bound::Included(amt("1.0", 0.5)))).0, "22000");
    let home = Home::parse_element(settings, "(a,b)").unwrap();
    let m = M::new(settings, MFields { s: text("abc"), n: n("1.005") }).unwrap();
    let deep = Deep::new(settings, DeepFields { t: Some(OuterText::parse_element(settings, "abc").unwrap()), h: Some(home), l: Some(PgArray::new(vec![Some(m), None]).unwrap()) }).unwrap();
    let wide = Wide::new(
        settings, WideFields { ${numbered(200, (index) => `f${index}: ${index % 2 ? `Some(${index})` : `text("${index}")`}`).join(', ')} },
    )
    .unwrap();
    assert_eq!((wide.f0().unwrap().as_str(), wide.f199()), ("0", Some(&199)));
    let words = Words::parse(settings, "(1,2,3,4,5,6,7,8,9,ten,11,12,13,14)").unwrap();
    for id in 0..${Math.max(...Object.values(compositeTexts).map((texts) => texts.length))} {
        let sent = q::InsertHeldParams {
            id,
${names
  .map(
    (name) =>
      `            ${plain(name)}: taken(&cases, settings, "${name}").into_iter().nth(id as usize),`,
  )
  .join('\n')}
            addresses: Some(PgArray::new(Vec::clone(&elements)).unwrap()),
            places: Some(PgArray::new(taken::<Place>(&cases, settings, "app.place").into_iter().map(Some).collect()).unwrap()),
            rows: Some(PgArray::new(vec![taken::<row_types::Tbl>(&cases, settings, "app.tbl").pop(), None]).unwrap()),
            amts: Some(Clone::clone(&amts)),
            deep: Some(deep.clone()),
            wide: Some(wide.clone()),
            words: Some(Clone::clone(&words)),
        };
        q::insert_held(client, &sent).await.unwrap();
        for (zone, dates, intervals) in [("UTC", "ISO, MDY", "postgres"), ("Asia/Kolkata", "ISO, DMY", "iso_8601")] {
            client.batch_execute(&format!("SET TimeZone = '{zone}'; SET DateStyle = '{dates}'; SET IntervalStyle = '{intervals}'")).await.unwrap();
            let back = q::get_held(client, &q::GetHeldParams { id: Some(id) }).await.unwrap().unwrap();
${[...names.map(plain), 'deep', 'wide', 'words']
  .map(
    (name) => `            match (&sent.${name}, &back.${name}) {
                (Some(sent), Some(back)) => assert!(Composite::is_identical(sent, back), "{id} ${name}: {sent} {back}"),
                (sent, back) => assert!(sent.is_none() && back.is_none(), "{id} ${name}"),
            }`,
  )
  .join('\n')}
${['addresses', 'places', 'rows', 'amts']
  .map(
    (name) =>
      `            assert!(sent.${name}.as_ref().unwrap().is_identical(back.${name}.as_ref().unwrap()), "{id} ${name}");`,
  )
  .join('\n')}
            // A NULL element and one whose fields are all NULL are two values.
            let last: Vec<Option<String>> =
                back.addresses.as_ref().unwrap().to_list()[addresses.len()..].iter().map(|item| item.as_ref().map(ToString::to_string)).collect();
            assert_eq!(last, [None, Some("(,)".to_owned())]);
            let again = q::InsertHeldParams { id: 1000 + id, ${columns.map((name) => `${name}: back.${name}`).join(', ')} };
            q::insert_held(client, &again).await.unwrap();
            let same = "SELECT count(DISTINCT (${columns.join(', ')})::text) FROM app.held WHERE id IN ($1, $2)";
            assert_eq!(client.query_one(same, &[&id, &(1000 + id)]).await.unwrap().get::<_, i64>(0), 1);
            client.execute("DELETE FROM app.held WHERE id = $1", &[&(1000 + id)]).await.unwrap();
        }
    }
    let nothing = Address::new(settings, AddressFields { street: None, city: None }).unwrap();
    let differ = q::differ(client, &q::DifferParams { a: None, b: Some(nothing.clone()) }).await.unwrap().unwrap();
    assert_eq!((differ.differs, differ.a, differ.b), (true, None, Some(nothing)));
    client.batch_execute("INSERT INTO app.tbl VALUES (7, 'abc')").await.unwrap();
    let whole = q::whole_row(client, &q::WholeRowParams { a: Some(7) }).await.unwrap().unwrap();
    assert_eq!(whole.t, Some(row_types::Tbl::new(settings, row_types::TblFields { a: Some(7), s: text("abc") }).unwrap()));

    // A type with no binary form is refused in a composite as it is alone.
    let grants = Grants::new(GrantsFields { n: Some(1), a: Some(pgsid::Aclitem::from_text(settings, "=r/postgres")) });
    let error = client.query_one("SELECT $1::app.grants::text", &[&grants]).await.unwrap_err();
    assert!(std::error::Error::source(&error).unwrap().to_string().contains("aclitem"), "{error:?}");
}

// Ranges over a composite of text are ordered as the composites are, under the settings those hold.
async fn orders_ranges(client: &Db) {
    let settings = client.settings();
    let of = |street: &str| Address::new(settings, AddressFields { street: text(street), city: None }).unwrap();
    let range = AddressRange::new(Bound::Included(of("B")), Bound::Excluded(of("a"))).unwrap();
    let select = "SELECT $1::app.address_range AS value, $1::app.address_range::text AS text, ARRAY[$1::app.address_range, 'empty'] AS list";
    let row = client.query_one(select, &[&range]).await.unwrap();
    assert_eq!(row.get::<_, String>("text"), range.to_string());
    let back: AddressRange = client.read_column(&row, "value").await.unwrap();
    assert!(back.is_identical(&range) && client.carried(back) == range);
    let list: PgArray<AddressRange, 1> = client.carried(client.read_column(&row, "list").await.unwrap());
    assert_eq!(list, PgArray::new(vec![Some(range.clone()), Some(AddressRange::EMPTY)]).unwrap());
    for [lower, upper] in [["a", "B"], ["b", "a"]] {
        let error = client.query_one(&format!("SELECT app.address_range(ROW('{lower}', NULL)::app.address, ROW('{upper}', NULL)::app.address)"), &[]).await.unwrap_err();
        let error = error.as_db_error().unwrap();
        let made = AddressRange::new(Bound::Included(of(lower)), Bound::Excluded(of(upper)));
        assert_eq!(refused(made), (error.code().code().to_owned(), error.message().to_owned()));
        assert_eq!(refused(AddressRange::parse_with_settings(settings, &format!(r#"["({lower},)","({upper},)")"#))).0, error.code().code());
    }
    let unknown = &Settings { default_collation: None, ..settings.clone() };
    let of = |street: &str| Address::new(unknown, AddressFields { street: text(street), city: None }).unwrap();
    assert!(panicked(|| AddressRange::new(Bound::Included(of("a")), Bound::Excluded(of("b")))).contains("waits on defaultCollation"));
}

// Reads no value of a type whose fields changed since its code was generated, and sends it none.
async fn refuses_a_changed_type(client: &Db) {
    let settings = client.settings();
    client.batch_execute("INSERT INTO app.held (id, gone) VALUES (5000, ROW(1, 2, NULL))").await.unwrap();
    let held = q::get_held(client, &q::GetHeldParams { id: Some(5000) }).await.unwrap().unwrap();
    assert_eq!(held.gone.unwrap().to_string(), "(1,2,)");
    for (change, stored, named) in [
        ("ALTER TYPE app.gone ADD ATTRIBUTE e text", "(1,2,,)", "a, c, d, e"),
        ("ALTER TYPE app.gone DROP ATTRIBUTE e, DROP ATTRIBUTE d", "(1,2)", "a, c"),
        ("ALTER TYPE app.gone ADD ATTRIBUTE z text", "(1,2,)", "a, c, z"),
    ] {
        client.batch_execute(change).await.unwrap();
        // A client that has read the type before, and one that has not. The bytes of a value name no field, so
        // the first cannot tell one from another of its type.
        let fresh = connect("utf8").await;
        for client in [client, &fresh].into_iter().skip(usize::from(named.ends_with('z'))) {
            let row = client.query_one("SELECT gone, gone::text AS text, ARRAY[gone] AS list FROM app.held WHERE id = 5000", &[]).await.unwrap();
            assert_eq!(row.get::<_, String>("text"), stored);
            let given = format!("app.gone has the fields ({named}) on the server and (a, c, d) in the code generated for it");
            let source = |error: tokio_postgres::Error| std::error::Error::source(&error).unwrap().to_string();
            let one = source(row.try_get::<_, Gone>("gone").unwrap_err());
            // An array keeps the bytes it came in, and one that cannot be read says so once it is.
            let list = match row.try_get::<_, PgArray<Gone, 1>>("list") {
                Ok(list) => panicked(|| list.to_string()),
                Err(error) => source(error),
            };
            for error in [one, list] {
                assert!(error == given || error.contains("the server sent app.gone of "), "{change}: {error}");
            }
        }
        let gone = Gone::new(settings, GoneFields { a: Some(1), c: Some(2), d: None }).unwrap();
        let error = fresh.query_one("SELECT $1::app.gone::text", &[&gone]).await.unwrap_err();
        assert!(std::error::Error::source(&error).unwrap().to_string().contains(&format!("({named}) on the server")), "{error:?}");
    }
}

fn checks_the_value_it_holds(settings: &Settings) {
    let address = |street: Option<&str>, city: Option<&str>| Some(Address::new(settings, AddressFields { street: street.map(str::to_owned), city: city.map(str::to_owned) }).unwrap());
    let tags = || Some(PgArray::<String, 1>::text(settings, vec![text("y")]).unwrap());
    let amt = |value: &str, f| Amt::new(AmtFields_ { n: n(value), f: Some(f) });
    let words = |new, last: &str| {
        Some(Words::new(settings, WordsFields { new: Some(new), parse: Some(2), new_value: None, clone: None, eq: None, to_string: None, r#type: Some(1), self_value: None, held: None, settings: text(last), key: None, cmp: None, is_identical: None, fmt: None }).unwrap())
    };
    let bad = Checked {
        addr: address(Some("bad"), None),
        m: Some(M::new(settings, MFields { s: None, n: n("1.005") }).unwrap()),
        c: Some(C::new(settings, CFields { a: Some(Dnn::new(0)), b: Some(Dck::parse_element(settings, "2").unwrap()) }).unwrap()),
        place: Some(Place::new(PlaceFields { id: None, addr: address(None, Some("no")), tags: tags() })),
        amts: Some(AmtRange::new(Bound::Included(amt("1", 2.0)), Bound::Unbounded).unwrap()),
        words: words(3, "no"),
        label: Some(Label::new(settings, LabelFields { street: text("c"), city: None }).unwrap()),
    };
    let good = Checked {
        addr: address(Some("good"), None),
        m: Some(M::new(settings, MFields { s: None, n: n("1.004") }).unwrap()),
        c: Some(C::new(settings, CFields { a: Some(Dnn::new(1)), b: Some(Dck::parse_element(settings, "2").unwrap()) }).unwrap()),
        place: Some(Place::new(PlaceFields { id: None, addr: None, tags: tags() })),
        amts: Some(AmtRange::new(Bound::Included(amt("1", 0.0)), Bound::Excluded(amt("1", 1.5))).unwrap()),
        words: words(3, "yes"),
        label: Some(Label::new(settings, LabelFields { street: text("a"), city: None }).unwrap()),
    };
    let decided = |row: &Checked, settings: &Settings| {
        let input = CheckedCheckInput::from(row);
        input.evaluate(settings).into_iter().map(|check| check.result).collect::<Vec<_>>()
    };
    for _ in 0..2 {
        assert_eq!(decided(&bad, settings), vec![Ok(Some(false)); 7]);
        assert_eq!(decided(&good, settings), vec![Ok(Some(true)); 7]);
        // One held under these settings is checked under others by theirs, which know no order here.
        let elsewhere = decided(&good, &Settings { server_encoding: settings.server_encoding, ..Settings::default() });
        let undecided: Vec<usize> = (0..7).filter(|at| elsewhere[*at] != Ok(Some(true))).collect();
        let [at] = undecided[..] else { panic!("{elsewhere:?}") };
        assert!(matches!(elsewhere[at], Err(CheckFailure::Database { .. })), "{elsewhere:?}");
    }
}

#[tokio::main]
async fn main() {
    for database in ["utf8", "latin1", "sql_ascii"] {
        orders_what_the_server_does(database).await;
    }
    makes_a_value_the_server_would_hold();
    compares_under_the_collations_its_fields_have();
    let client = connect("utf8").await;
    names_fields_as_the_type_does(client.settings());
    checks_the_value_it_holds(client.settings());
    gives_back_what_it_sent(&client).await;
    orders_ranges(&client).await;
    refuses_a_changed_type(&client).await;
    println!("composites hold");
}
`

// What the compiler refuses of a program, by the code of its error, or its words where it has none.
const mistakes: Readonly<Record<string, readonly [string, string]>> = {
  'a struct literal': [
    'cannot construct `app::Amt` with struct literal syntax due to private fields',
    'let _ = Amt { n: None, f: None };',
  ],
  'a struct literal over another value': [
    'E0451',
    'let _ = Amt { f: None, ..Amt::new(AmtFields_ { n: None, f: None }) };',
  ],
  'a changed field': [
    'E0616',
    'let mut amt = Amt::new(AmtFields_ { n: None, f: None }); amt.f = Some(1.0);',
  ],
  'another type of the same fields': [
    'E0308',
    'let label = Label::new(settings, LabelFields { street: None, city: None }).unwrap(); let _ = Place::new(PlaceFields { id: None, addr: Some(label), tags: None });',
  ],
  "a relation's row for its row type": [
    'E0308',
    'let _: Option<row_types::Tbl> = Some(Tbl { a: 1, s: None });',
  ],
  'equality of a type without one': [
    'E0369',
    'let geo = Geo::new(GeoFields_ { p: None, n: None }); let _ = geo == geo;',
  ],
  'a field left out': ['E0063', 'let _ = Amt::new(AmtFields_ { n: None });'],
  'fields without names': ['E0061', 'let _ = Amt::new(None, None);'],
  'the fields of another type': [
    'E0308',
    'let _ = Label::new(settings, AddressFields { street: None, city: None });',
  ],
  'text without the settings': [
    'E0061',
    'let _ = Address::new(AddressFields { street: None, city: None });',
  ],
}

const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const cargoAvailable = spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status === 0

const over = async <T>(work: (client: Client) => Promise<T>, name?: Encoding): Promise<T> => {
  const client = new Client({ connectionString: urlOf(name) })
  await client.connect()
  try {
    return await work(client)
  } finally {
    await client.end()
  }
}

describe.skipIf(!serverUrl || !cargoAvailable)('composites in Rust', () => {
  let root: string
  const run = (...args: string[]): Promise<{ stdout: string; stderr: string; failed: boolean }> =>
    promisify(execFile)(cargo, args, {
      cwd: root,
      env: {
        ...process.env,
        CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target'),
        ...Object.fromEntries(
          encodings.map((name) => [`PGSID_COMPOSITES_${name.toUpperCase()}`, urlOf(name)]),
        ),
      },
      timeout: 900_000,
      maxBuffer: 64 * 1024 * 1024,
    }).then(
      (output) => ({ ...output, failed: false }),
      (error: { stdout?: string; stderr?: string }) => ({
        stdout: error.stdout ?? '',
        stderr: error.stderr ?? '',
        failed: true,
      }),
    )
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'pgsid-rust-composites-'))
    for (const encoding of encodings) {
      await over((client) =>
        client.query(
          `CREATE DATABASE ${database(encoding)} ENCODING '${encoding}' LOCALE 'C' TEMPLATE template0`,
        ),
      )
      await over((client) => client.query(schema), encoding)
    }
    await writeRustCrate(root, 'pgsid-rust-composites')
    await mkdir(join(root, 'queries'))
    await writeFile(join(root, 'schema.sql'), schema)
    await writeFile(join(root, 'queries/held.sql'), queries)
    await writeFile(
      join(root, 'pgsid.yaml'),
      `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    rust:
      schema: { outDir: src/db }
      queries:
        out:
          queries: src/queries
`,
    )
    const built = await buildProject({ baseDirectory: root })
    expect(built.state.diagnostics.map(({ diagnostic }) => diagnostic)).toEqual([])
    await writeFile(join(root, 'src', 'main.rs'), main)
  }, 300_000)
  afterAll(async () => {
    for (const encoding of encodings)
      await over((client) =>
        client.query(`DROP DATABASE IF EXISTS ${database(encoding)} WITH (FORCE)`),
      )
    if (root) await rm(root, { recursive: true, force: true })
  })

  it('makes, orders, sends, checks and reads what the server does', async () => {
    for (const encoding of encodings) {
      const cases = await over(async (client) => {
        await client.query("SET TimeZone = 'UTC'")
        const found = []
        for (const [name, texts] of Object.entries(compositeTexts))
          found.push({ name, texts, ...(await compositeAnswers(client, name, texts)) })
        return found
      }, encoding)
      await writeFile(join(root, `${encoding.toLowerCase()}.json`), JSON.stringify(cases))
    }
    const result = await run('run', '--offline', '--quiet')
    if (result.failed) throw new Error(`Rust run failed:\n${result.stdout}\n${result.stderr}`)
    expect(result.stdout).toContain('composites hold')
    expect(result.stderr).not.toContain('warning')
    if (spawnSync(cargo, ['clippy', '--version'], { encoding: 'utf8' }).status === 0)
      expect(await run('clippy', '--offline', '--quiet')).toMatchObject({
        stderr: '',
        failed: false,
      })
  }, 1_000_000)

  it('lets the compiler refuse what no value of a type is', async () => {
    await mkdir(join(root, 'examples'))
    const program = (body: string) => `#![allow(unused)]
#[path = "../src/db/mod.rs"]
mod db;
use db::app::*;
use pgsid::Settings;
fn used(settings: &Settings) {
    ${body}
}
fn main() {}
`
    const written = Object.values(mistakes).map(([, body], index) => [`mistake${index}`, body])
    for (const [name, body] of [
      ...written,
      ['right', 'let _ = Amt::new(AmtFields_ { n: None, f: None });'],
    ])
      await writeFile(join(root, 'examples', `${name}.rs`), program(body!))
    const right = await run('check', '--offline', '--quiet', '--example', 'right')
    expect(right).toMatchObject({ stderr: '', failed: false })
    for (const [index, [title, [code]]] of Object.entries(mistakes).entries()) {
      const { stderr } = await run('check', '--offline', '--quiet', '--example', `mistake${index}`)
      expect([
        title,
        ...new Set(stderr.match(/(?<=^error\[)E\d+|(?<=^error: )cannot.*/gmu)),
      ]).toEqual([title, code])
    }
  }, 600_000)
})
