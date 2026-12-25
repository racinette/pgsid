import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildProject } from '../../src/project-runtime.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { multirangeTexts, rangeAnswers, rangeFixture, rangeTexts } from '../support/range-cases.js'
import { writeRustCrate } from '../support/rust-crate.js'

// Ranges and multiranges of PostgreSQL's types and of a project's own, held against the server's: what each
// refuses and stores, how it orders two, and what a query gives back of one it sent.

const serverUrl = process.env['PGSID_TEST_SERVER_URL']
const encodings = ['UTF8', 'LATIN1', 'SQL_ASCII'] as const
// The last database has the server's own default collation, which no order is implemented of.
const databases = [...encodings, 'linguistic'] as const
type Database = (typeof databases)[number]
const database = (name: Database) =>
  `pgsid_enc_probe_rust_ranges_${process.pid}_${name.toLowerCase()}`
const urlOf = (name?: Database): string => {
  const url = new URL(serverUrl!)
  if (name) url.pathname = `/${database(name)}`
  return url.href
}

const columns = {
  small: 'int4range',
  exact: 'numrange',
  days: 'daterange',
  local: 'tsrange',
  instant: 'tstzrange',
  floats: 'floatrange',
  bare: 'int4r2',
  words: 'textrange_c',
  smalls: 'int4multirange',
  instants: 'tstzmultirange',
  wordsets: 'textmultirange_c',
} as const
const names = Object.keys(columns) as (keyof typeof columns)[]
const schema = `${rangeFixture}
CREATE TYPE mood AS ENUM ('sad', 'happy');
CREATE TYPE moodrange AS RANGE (subtype = mood);
CREATE DOMAIN tag AS text COLLATE "C" CHECK (VALUE <> 'no');
CREATE TYPE tagrange AS RANGE (subtype = tag);
CREATE TYPE listrange AS RANGE (subtype = text[], collation = "C");
CREATE TYPE documentrange AS RANGE (subtype = jsonb);
CREATE SCHEMA other;
CREATE TYPE other.within AS RANGE (subtype = moodrange, multirange_type_name = withins);
CREATE DOMAIN open_days AS daterange CHECK (NOT isempty(VALUE));
CREATE TYPE span AS (days daterange, moods moodmultirange);
CREATE TABLE held (
  id integer PRIMARY KEY, ${names.map((name) => `${name} ${columns[name]}`).join(', ')}
);
CREATE TABLE ordered (words textrange_d CHECK (words @> 'b'::text));
CREATE TABLE loose (id integer PRIMARY KEY, words textrange_u, wordsets textmultirange_u);
CREATE TABLE kinds (
  id integer PRIMARY KEY,
  moods moodrange[] CHECK (moods[1] @> 'sad'::mood),
  tags tagrange CHECK (tags @> 'b'::tag),
  lists listrange,
  documents documentrange CHECK (NOT isempty(documents)),
  within other.within,
  withins withins,
  days open_days,
  span span
);
`
const queries = `-- name: InsertHeld :exec
INSERT INTO held (id, ${names.join(', ')}) VALUES (@id, ${names.map((name) => `@${name}`).join(', ')});
-- name: GetHeld :one
SELECT ${names.join(', ')} FROM held WHERE id = @id;
-- name: Same :one
SELECT count(DISTINCT (${names.join(', ')})::text) AS n FROM held WHERE id IN (@id, @other);
-- name: InsertLoose :exec
INSERT INTO loose (id, words, wordsets) VALUES (@id, @words, @wordsets);
-- name: GetLoose :one
SELECT words, wordsets FROM loose WHERE id = @id;
-- name: InsertKinds :exec
INSERT INTO kinds (id, moods, tags, lists, documents, within, withins, days, span)
VALUES (@id, @moods, @tags, @lists, @documents, @within, @withins, @days, @span);
-- name: GetKinds :one
SELECT moods, tags, lists, documents, within, withins, days, span FROM kinds WHERE id = @id;
`

// The type of the program a case's name is.
const rustTypes: Readonly<Record<string, string>> = {
  int4range: 'Int4Range',
  int8range: 'Int8Range',
  numrange: 'NumRange',
  daterange: 'DateRange',
  tsrange: 'TsRange',
  tstzrange: 'TstzRange',
  floatrange: 'Floatrange',
  int4r2: 'Int4r2',
  textrange_c: 'TextrangeC',
  textrange_d: 'TextrangeD',
  int4multirange: 'Int4Multirange',
  nummultirange: 'NumMultirange',
  int4multirange2: 'Int4r2Multirange',
  textmultirange_c: 'TextmultirangeC',
}

const main = `mod db;
mod queries {
    pub mod held;
}

use std::cmp::Ordering;
use std::fmt::Display;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::panic::{catch_unwind, AssertUnwindSafe};

use db::other::Within;
use db::public::{
    Documentrange, Floatrange, Int4r2, Int4r2Multirange, KindsCheckInput, Listrange, Loose, Mood, Moodmultirange, Moodrange, OpenDays, Ordered, OrderedCheckInput,
    Span, SpanFields, Tag, Tagrange, TextmultirangeC, TextmultirangeU, TextrangeC, TextrangeD, TextrangeU, Withins,
};
use pgsid::{
    Bound, CarriesSettings, CheckFailure, Client, Collation, DateRange, EqualElement, Int4Multirange, Int4Range, Int8Range, NumMultirange,
    NumRange, OrderedElement, ParsedElement, PgArray, Range, Settings, SqlError, TsRange, TstzMultirange, TstzRange,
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
    server: String,
    texts: Vec<String>,
    stored: Vec<Answer>,
    order: Vec<Vec<i32>>,
}

async fn connect(database: &str) -> Db {
    let url = std::env::var(format!("PGSID_RANGES_{}", database.to_uppercase())).unwrap();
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
    *caught.downcast::<String>().unwrap()
}
fn parsed<T: ParsedElement>(settings: &Settings, text: &str) -> T {
    T::parse_element(settings, text).unwrap_or_else(|error| panic!("{text}: {error}"))
}

async fn compared<R>(client: &Db, case: &Case)
where
    R: CarriesSettings + ParsedElement + OrderedElement + EqualElement + Ord + Hash + Clone + Display + Send + Sync + ToSql + FromSqlOwned,
{
    let mut values: Vec<(R, R)> = Vec::new();
    for (text, answer) in case.texts.iter().zip(&case.stored) {
        let shown = format!("{} {text}", case.name);
        let read = R::parse_element(client.settings(), text);
        if let Some(refused) = &answer.refused {
            let error = read.err().unwrap_or_else(|| panic!("{shown} is not refused"));
            assert_eq!((error.code(), error.message()), (refused.as_str(), answer.message.as_deref().unwrap()), "{shown}");
            continue;
        }
        let value = read.unwrap_or_else(|error| panic!("{shown}: {error}"));
        // The server stores of the value what it stores of the text given, and gives the value back.
        let select = format!("SELECT $1::{0} AS value, $1::{0}::text AS text, $2::text::{0} AS given", case.server);
        let row = client.query_one(&select, &[&value, &text]).await.unwrap();
        assert_eq!(row.get::<_, String>("text"), answer.text.clone().unwrap(), "{shown}");
        for column in ["value", "given"] {
            let back: R = client.read_column(&row, column).await.unwrap();
            assert!(back.is_identical_element(&value), "{shown}: {back}");
            assert_eq!(back.to_string(), value.to_string());
        }
        assert_eq!(serde_json::to_value(value.to_string()).unwrap(), value.to_string());
        let back: R = client.read_column(&row, "value").await.unwrap();
        values.push((value, client.carried(back)));
    }
    assert!(values.len() > 2, "{}", case.name);
    for (left, orders) in values.iter().zip(&case.order) {
        for (right, order) in values.iter().zip(orders) {
            // One read from a row compares as one made here does.
            for (left, right) in [(&left.0, &right.0), (&left.0, &right.1), (&left.1, &right.1)] {
                let shown = format!("{} {left} {right}", case.name);
                assert_eq!(left.cmp(right) as i32, *order, "{shown}");
                assert_eq!(left == right, *order == 0, "{shown}");
                assert_eq!(left.element_key(None) == right.element_key(None), *order == 0, "{shown}");
                assert!(*order != 0 || hashed(left) == hashed(right), "{shown}");
            }
        }
    }
}

async fn orders_what_the_server_does(database: &str) {
    let client = connect(database).await;
    client.batch_execute("SET TimeZone = 'UTC'").await.unwrap();
    let cases = std::fs::read_to_string(format!("{database}.json")).unwrap();
    for case in serde_json::from_str::<Vec<Case>>(&cases).unwrap() {
        match case.name.as_str() {
${Object.entries(rustTypes)
  .map(([name, type]) => `            "${name}" => compared::<${type}>(&client, &case).await,`)
  .join('\n')}
            name => panic!("no type is given for {name}"),
        }
    }
}

// Rows of texts of each type, sent, read back, and sent again as they were read.
async fn gives_back_what_it_sent(client: &Db) {
    let settings = client.settings();
    let cases = std::fs::read_to_string("utf8.json").unwrap();
    let cases: Vec<Case> = serde_json::from_str(&cases).unwrap();
    fn at<T: ParsedElement>(cases: &[Case], settings: &Settings, name: &str, row: usize) -> Option<T> {
        let case = cases.iter().find(|case| case.name == name).unwrap();
        let mut taken = case.texts.iter().zip(&case.stored).filter(|(_, answer)| answer.refused.is_none());
        taken.nth(row).map(|(text, _)| parsed(settings, text))
    }
    for row in 0..14 {
        let id = row as i32;
        let instants = parsed::<TstzMultirange>(settings, "{[2026-01-01T00:00:00Z,infinity)}");
        let sent = q::InsertHeldParams {
            id,
${names
  .map((name) =>
    name === 'instants'
      ? '            instants: Some(instants),'
      : `            ${name}: at(&cases, settings, "${columns[name]}", row),`,
  )
  .join('\n')}
        };
        q::insert_held(client, &sent).await.unwrap();
        // Whatever zone the session writes its moments in, they are the same ones.
        for zone in ["UTC", "Asia/Kolkata"] {
            client.batch_execute(&format!("SET TimeZone = '{zone}'")).await.unwrap();
            let back = q::get_held(client, &q::GetHeldParams { id: Some(id) }).await.unwrap().unwrap();
${names
  .map(
    (name) => `            match (&sent.${name}, &back.${name}) {
                (Some(sent), Some(back)) => assert!(sent.is_identical(back), "{id} ${name}: {sent} {back}"),
                (sent, back) => assert!(sent.is_none() && back.is_none()),
            }`,
  )
  .join('\n')}
            let again = q::InsertHeldParams { id: 1000 + id, ${names.map((name) => `${name}: back.${name}`).join(', ')} };
            q::insert_held(client, &again).await.unwrap();
            let same = q::same(client, &q::SameParams { id: Some(id), other: Some(1000 + id) }).await.unwrap().unwrap();
            assert_eq!(same.n, 1);
            client.execute("DELETE FROM held WHERE id = $1", &[&(1000 + id)]).await.unwrap();
        }
    }
}

async fn leaves_an_unchecked_type_to_the_server(client: &Db) {
    let settings = client.settings();
    let make = |lower: &str, upper: &str| {
        TextrangeU::with_settings(settings, Bound::Excluded(lower.to_owned()), Bound::Excluded(upper.to_owned()))
    };
    let (reversed, nothing) = (make("b", "a"), make("a", "a"));
    assert_eq!((nothing.to_string().as_str(), nothing.is_empty()), ("(a,a)", false));
    let refused = q::insert_loose(client, &q::InsertLooseParams { id: 1, words: Some(reversed), wordsets: None }).await.unwrap_err();
    let pgsid::QueryError::Database(refused) = refused else { panic!("{refused}") };
    assert_eq!(refused.code().map(|code| code.code()), Some("22000"));
    let open = TextrangeU::with_settings(settings, Bound::Included("é".to_owned()), Bound::Unbounded);
    let wordsets = TextmultirangeU::new(vec![open, make("a", "b"), nothing.clone()]);
    q::insert_loose(client, &q::InsertLooseParams { id: 1, words: Some(nothing), wordsets: Some(wordsets) }).await.unwrap();
    let back = q::get_loose(client, &q::GetLooseParams { id: Some(1) }).await.unwrap().unwrap();
    assert!(back.words.unwrap().is_empty());
    assert_eq!(back.wordsets.unwrap().to_string(), "{(a,b),[é,)}");
    let row = client.query_one("SELECT * FROM loose", &[]).await.unwrap();
    assert!(Loose::from_row(client, &row).await.unwrap().words.unwrap().is_empty());
}

// Ranges over an enum, a domain, an array, a document and a range, in arrays, domains and composites.
async fn holds_every_subtype(client: &Db) {
    let settings = client.settings();
    let text = |text: &str| Some(PgArray::<String, 1>::text(settings, vec![Some(text.to_owned())]).unwrap());
    let moods = Moodrange::new(Bound::Included(Mood::Sad), Bound::Included(Mood::Happy)).unwrap();
    let tags = Tagrange::with_settings(settings, Bound::Included(Tag::new(settings, "a".to_owned()).unwrap()), Bound::Excluded(Tag::new(settings, "c".to_owned()).unwrap())).unwrap();
    // The bounds are arrays of the default collation, ordered under the range type's.
    let lists = Listrange::with_settings(settings, Bound::Included(text("B").unwrap()), Bound::Excluded(text("a").unwrap())).unwrap();
    let within = Within::new(Bound::Excluded(Moodrange::EMPTY), Bound::Included(moods.clone())).unwrap();
    let days: DateRange = "[2026-01-01,2026-01-31]".parse().unwrap();
    let sent = q::InsertKindsParams {
        id: 1,
        moods: Some(PgArray::new(vec![Some(moods.clone()), Some(Moodrange::EMPTY), None]).unwrap()),
        tags: Some(tags),
        lists: Some(lists.clone()),
        documents: Some(Documentrange::parse_with_settings(settings, r#"["{""é"": 1}",)"#).unwrap()),
        within: Some(within.clone()),
        withins: Some(Withins::new(vec![within.clone()])),
        days: Some(OpenDays::new(days.clone()).unwrap()),
        span: Some(Span::new(SpanFields { days: Some(days.clone()), moods: Some(Moodmultirange::new(vec![moods.clone()])) })),
    };
    q::insert_kinds(client, &sent).await.unwrap();
    let back = q::get_kinds(client, &q::GetKindsParams { id: Some(1) }).await.unwrap().unwrap();
    assert_eq!(back.moods, sent.moods);
    assert_eq!(back.moods.as_ref().unwrap().to_string(), "{\\"[sad,happy]\\",empty,NULL}");
    assert_eq!(back.tags, sent.tags);
    assert_eq!((back.lists.as_ref(), lists.to_string().as_str()), (Some(&lists), "[{B},{a})"));
    let (Some(document), Some(given)) = (&back.documents, &sent.documents) else { panic!("a document is absent") };
    let (Bound::Included(document), Bound::Included(given)) = (document.lower(), given.lower()) else { panic!("a bound is absent") };
    assert_eq!(document, given);
    assert_eq!((back.within, back.withins, back.days), (sent.within, sent.withins, sent.days));
    assert_eq!(back.span, sent.span);

    // What a domain or an enum refuses of a bound's text, as the server words it.
    let refusal = |error: SqlError| (error.code().to_owned(), error.message().to_owned());
    for (name, text, refused) in [
        ("tagrange", "[no,)", Tagrange::parse_with_settings(settings, "[no,)").map(|_| ()).unwrap_err()),
        ("moodrange", "[glad,)", Moodrange::parse("[glad,)").map(|_| ()).unwrap_err()),
        ("listrange", "[{b},{a}]", Listrange::parse_with_settings(settings, "[{b},{a}]").map(|_| ()).unwrap_err()),
    ] {
        let error = client.query_one(&format!("SELECT $1::text::{name}::text"), &[&text]).await.unwrap_err();
        let error = error.as_db_error().unwrap();
        assert_eq!(refusal(refused), (error.code().code().to_owned(), error.message().to_owned()), "{name}");
    }

    // Two reads of a check of one range, decided alike.
    let row = client.query_one("SELECT * FROM kinds", &[]).await.unwrap();
    let kinds = KindsCheckInput::from(&db::public::Kinds::from_row(client, &row).await.unwrap());
    for _ in 0..2 {
        let results = kinds.evaluate(settings);
        assert!(results.iter().filter(|check| check.result == Ok(Some(true))).count() >= 2, "{results:?}");
        assert!(results.iter().all(|check| check.result != Ok(Some(false))), "{results:?}");
    }
}

async fn orders_none_only_the_server_does() {
    let client = connect("linguistic").await;
    let settings = client.settings();
    assert!(settings.default_collation.is_none());
    let read = client.query_one("SELECT textrange_d('a', 'B') AS one, textrange_d('a', 'C') AS other", &[]).await.unwrap();
    let mut read = [read.get::<_, TextrangeD>("one"), read.get("other")];
    let [one, other] = &mut read;
    assert_eq!(one.to_string(), "[a,B)");
    for range in [&mut *one, &mut *other] {
        range.carry_settings(settings);
    }
    assert!(one == &one.clone() && one != other);
    assert!(panicked(|| one.cmp(&other)).contains("(waits on defaultCollation)"));
    // Its bounds are in the wrong order by code points and in the right one there.
    assert_eq!(
        panicked(|| TextrangeD::parse_with_settings(settings, "[a,B)")),
        "pgsid: public.textrange_d is unanswered: The order of the database's default collation is not known. (waits on defaultCollation)"
    );

    // A check that orders its bounds is the server's to decide, and is decided where the collation is known.
    let known = Settings { default_collation: Some(pgsid::DefaultCollation::C), ..settings.clone() };
    let decided = |under: &Settings, words: TextrangeD| OrderedCheckInput::from(&Ordered { words: Some(words) }).evaluate(under).remove(0).result;
    for _ in 0..2 {
        assert!(matches!(decided(settings, one.clone()), Err(CheckFailure::Database { .. })));
        assert_eq!(decided(&known, TextrangeD::parse_with_settings(&known, "[a,c)").unwrap()), Ok(Some(true)));
        assert_eq!(decided(&known, TextrangeD::parse_with_settings(&known, "[c,d)").unwrap()), Ok(Some(false)));
    }
}

#[tokio::main]
async fn main() {
    for database in ["utf8", "latin1", "sql_ascii"] {
        orders_what_the_server_does(database).await;
    }
    let client = connect("utf8").await;
    gives_back_what_it_sent(&client).await;
    leaves_an_unchecked_type_to_the_server(&client).await;
    holds_every_subtype(&client).await;
    orders_none_only_the_server_does().await;
    let order: Ordering = Int4r2::EMPTY.cmp(&"[1,5]".parse().unwrap());
    assert!(order.is_lt() && Collation::C.order.is_some());
    // The alias of a type names the crate's own over its subtype and its marker.
    let _: Range<i32, db::public::range_types::Int4r2> = Int4r2::EMPTY;
    println!("ranges hold");
}
`

const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const cargoAvailable = spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status === 0

const over = async <T>(work: (client: Client) => Promise<T>, name?: Database): Promise<T> => {
  const client = new Client({ connectionString: urlOf(name) })
  await client.connect()
  try {
    return await work(client)
  } finally {
    await client.end()
  }
}

describe.skipIf(!serverUrl || !cargoAvailable)('ranges in Rust', () => {
  let root: string
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'pgsid-rust-ranges-'))
    for (const name of databases) {
      const options =
        name === 'linguistic'
          ? `ENCODING 'UTF8' LOCALE 'en_US.utf8'`
          : `ENCODING '${name}' LOCALE 'C'`
      await over((client) =>
        client.query(`CREATE DATABASE ${database(name)} ${options} TEMPLATE template0`),
      )
      // The collation of one type is of a UTF8 database alone.
      const usable = name === 'UTF8' || name === 'linguistic'
      const types = rangeFixture.split('\n').filter((line) => !line.includes('en_US'))
      await over((client) => client.query(usable ? schema : types.join('\n')), name)
    }
  }, 300_000)
  afterAll(async () => {
    for (const name of databases)
      await over((client) => client.query(`DROP DATABASE IF EXISTS ${database(name)} WITH (FORCE)`))
    if (root) await rm(root, { recursive: true, force: true })
  })

  it('makes, orders, sends and reads what the server does', async () => {
    await writeRustCrate(root, 'pgsid-rust-ranges')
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
    // Each range type only the server orders is reported, with the reason.
    const unchecked = (type: string, reason: string) => ({
      code: 'unchecked-range-type',
      queryId: '<schema>',
      severity: 'info',
      message: `Range type ${type} is unchecked: ${reason}, so its values have no operators and are checked by the server alone`,
    })
    expect(built.state.diagnostics.map(({ diagnostic }) => diagnostic)).toEqual([
      unchecked('public.documentrange', 'the order of jsonb is not implemented'),
      unchecked('public.textrange_u', 'the order of the collation en_US is not implemented'),
    ])
    for (const encoding of encodings) {
      // What the server holds in each: a character past U+FFFF has no place in LATIN1.
      const words = ['[e,)', '[é,)', '[z,é]', '(é,z)', '[e,é)', '[,é)']
      if (encoding !== 'LATIN1') words.push('[\u{10000},)', '[\uffff,\u{10000}]', '[\u{10000},é]')
      const texts =
        encoding === 'UTF8'
          ? { ...rangeTexts, ...multirangeTexts, textrange_d: words }
          : { textrange_c: words, textrange_d: words }
      const cases = await over(async (client) => {
        await client.query("SET TimeZone = 'UTC'")
        const found = []
        for (const [name, given] of Object.entries(texts))
          found.push({
            name,
            server: name === 'int4multirange2' ? 'int4r2_multirange' : name,
            texts: given,
            ...(await rangeAnswers(client, name, given)),
          })
        return found
      }, encoding)
      await writeFile(join(root, `${encoding.toLowerCase()}.json`), JSON.stringify(cases))
    }
    await writeFile(join(root, 'src', 'main.rs'), main)
    const env = {
      ...process.env,
      CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target'),
      ...Object.fromEntries(
        databases.map((name) => [`PGSID_RANGES_${name.toUpperCase()}`, urlOf(name)]),
      ),
    }
    const run = (...args: string[]) =>
      promisify(execFile)(cargo, args, {
        cwd: root,
        env,
        timeout: 900_000,
        maxBuffer: 64 * 1024 * 1024,
      }).catch((error: { stdout?: string; stderr?: string }) => {
        throw new Error(`Rust run failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
      })
    const result = await run('run', '--offline', '--quiet')
    expect(result.stdout).toContain('ranges hold')
    expect(result.stderr).not.toContain('warning')
    if (spawnSync(cargo, ['clippy', '--version'], { encoding: 'utf8' }).status === 0)
      expect((await run('clippy', '--offline', '--quiet')).stderr).not.toContain('warning')
  }, 1_000_000)
})
