import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildProject } from '../../src/project-runtime.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import {
  expectedSets,
  literalAnswer,
  literalSetExpressions,
  literalSetFixture,
  literalSetQueries,
  literalTexts,
  numbered,
  numberSets,
} from '../support/literal-set-cases.js'
import { writeRustCrate } from '../support/rust-crate.js'

// The types of a project's lists of values, held against what the server makes of the same texts, and the queries that
// take and give their values.

const serverUrl = process.env['PGSID_TEST_SERVER_URL']
const database = `pgsid_enc_probe_literals_rust_${process.pid}`
const urlOf = (name?: string): string => {
  const url = new URL(serverUrl!)
  if (name) url.pathname = `/${name}`
  return url.href
}
const pascal = (name: string): string =>
  name.replace(/(?:^|_)([a-z0-9])/gu, (_, letter: string) => letter.toUpperCase())

// The variants whose names are not those of the values with a capital.
const named = new Map([
  ['', 'Unnamed'],
  ['a-b', 'AB'],
  ['-1', 'N1'],
  ['1st', 'N1st'],
  ['self', 'Self_'],
  ['with space', 'WithSpace'],
  ['__proto__', 'Proto'],
  ['é', 'Unnamed'],
  ['x  ', 'X'],
  ['-', 'Unnamed'],
  ['+', 'Unnamed'],
])
const sets = Object.entries(expectedSets).flatMap(([name, members]) =>
  members ? [{ name, type: `app::${pascal(name)}`, members }] : [],
)
const numbers = new Set(Object.keys(numberSets))
const variant = (domain: string, value: string): string =>
  numbers.has(domain) ? `N${value.replace('-', 'Minus')}` : (named.get(value) ?? pascal(value))
const constants = sets.flatMap(({ name, type, members }) =>
  members
    .filter((member) => !member.startsWith('~'))
    .map((member) => {
      const number = numbered.get(`${name} ${member}`) ?? ''
      return { name, type, member, path: `${type}::${variant(name, member)}${number}` }
    }),
)

const main = (settings: ReadonlySet<string>) => `mod db;
mod queries {
    pub mod held;
}
mod expressions {
    pub mod held;
}

use std::collections::{BTreeSet, HashMap};
use std::panic::{catch_unwind, AssertUnwindSafe};

use db::app;
use pgsid::{Bound, Client, Composite, DefaultCollation, PgArray, QueryError, Settings, SqlError};
use queries::held as q;
use serde::Deserialize;

type Db = Client<tokio_postgres::Client>;

#[derive(Deserialize)]
struct Answer {
    text: Option<String>,
    code: Option<String>,
    message: Option<String>,
}

fn panicked<T>(call: impl FnOnce() -> T) -> Result<T, String> {
    catch_unwind(AssertUnwindSafe(call)).map_err(|caught| match caught.downcast::<String>() {
        Ok(message) => *message,
        Err(caught) => (*caught.downcast::<&str>().unwrap()).to_owned(),
    })
}
fn parts(error: &SqlError) -> (String, String) {
    (error.code().to_owned(), error.message().to_owned())
}
fn failure(error: &QueryError) -> (&'static str, String) {
    match error {
        QueryError::Database(error) => ("sent", error.as_db_error().map_or_else(|| format!("{error:?}"), |error| error.message().to_owned())),
        error => ("unsent", error.to_string()),
    }
}

// Each text through the reader of a list, against the server's answer.
macro_rules! read_alike {
    ($cases:ident, $undecided:ident, $($name:literal $read:expr;)*) => {
        $(for (text, answer) in &$cases[$name] {
            match panicked(|| $read(text)) {
                Err(_) => $undecided.push(format!("{} {text}", $name)),
                Ok(made) => match (&answer.code, &answer.message) {
                    (Some(code), Some(message)) => {
                        assert_eq!(made.map(|value| value.to_string()).map_err(|error| parts(&error)), Err((code.clone(), message.clone())), "{} {text}", $name);
                    }
                    (Some(code), None) => assert_eq!(made.unwrap_err().code(), code, "{} {text}", $name),
                    _ => assert_eq!(made.map(|value| Some(value.to_string())), Ok(answer.text.clone()), "{} {text}", $name),
                },
            }
        })*
    };
}
fn reads_as_the_server_does(settings: &Settings) {
    let cases: HashMap<String, Vec<(String, Answer)>> = serde_json::from_str(&std::fs::read_to_string("cases.json").unwrap()).unwrap();
    let mut undecided = Vec::new();
    read_alike! { cases, undecided,
${sets
  .filter(({ name }) => name !== 'asked')
  .map(
    ({ name, type }) =>
      `        "${name}" ${settings.has(name) ? `|text: &str| ${type}::parse(settings, text)` : `${type}::parse`};`,
  )
  .join('\n')}
        "users.status" app::UsersStatus::parse;
        "users.priority" app::UsersPriority::parse;
        "users.rank" app::UsersRank::parse;
        "users.code" app::UsersCode::parse;
    }
    // A comparison under a collation the catalog does not decide.
    assert_eq!(undecided, ["folded_open a", "folded_open A"]);
}

// A number is read as its text is.
macro_rules! numbers_alike {
    ($integer:ty: $($from:expr, $parse:expr;)*) => {
        $(for number in [<$integer>::MIN, -5, -1, 0, 1, 2, 3, 9, 10, 22, 30, <$integer>::MAX] {
            assert_eq!($from(number), $parse(&number.to_string()));
        })*
    };
}
fn takes_a_number(settings: &Settings) {
    numbers_alike! { i32:
        app::Priority::try_from, app::Priority::parse;
        app::Few::try_from, app::Few::parse;
        app::ToldInt::try_from, app::ToldInt::parse;
        app::UsersPriority::try_from, app::UsersPriority::parse;
        |value: i32| app::Brief::try_from((settings, value)), |text: &str| app::Brief::parse(settings, text);
    }
    numbers_alike! { i16: app::Small::try_from, app::Small::parse; }
    numbers_alike! { i64: app::Big::try_from, app::Big::parse; app::UsersRank::try_from, app::UsersRank::parse; }
    assert_eq!(app::Priority::try_from(1), Ok(app::Priority::N1));
    let brief: Result<app::Brief, SqlError> = (settings, 3).try_into();
    assert_eq!(brief, Ok(app::Brief::N3));
}

fn has_a_constant_of_each_value() {
${constants
  .map(
    ({ name, path, member }) =>
      `    assert_eq!((${path}.value().to_string(), ${path}.to_string().as_str()), (${JSON.stringify(member)}.to_owned(), ${JSON.stringify(member)}), "${name}");`,
  )
  .join('\n')}
}

fn words(value: app::Status) -> &'static str {
    match value {
        app::Status::Active => "a",
        app::Status::Banned => "b",
    }
}
fn numbers(value: app::Priority) -> &'static str {
    match value {
        app::Priority::NMinus1 => "less",
        app::Priority::N0 => "zero",
        app::Priority::N1 => "one",
    }
}
// A value without a constant is told apart all the same.
fn later(value: app::Later) -> &'static str {
    match value {
        app::Later::A => "a",
        app::Later::B(_) => "b",
    }
}
fn column(value: app::UsersStatus) -> &'static str {
    match value {
        app::UsersStatus::Active => "a",
        app::UsersStatus::Banned => "b",
    }
}

fn behaves_as_a_value(settings: &Settings) {
    assert_eq!((words(app::Status::Banned), numbers(app::Priority::NMinus1), column(app::UsersStatus::Active)), ("b", "less", "a"));
    // The order is that of the type beneath, whatever that of the list.
    assert!(app::Big::NMinus1 < app::Big::N9 && app::Big::N9 < app::Big::N10 && app::Hi::Mid < app::Hi::High);
    assert_eq!((app::Status::Active.key(), app::Hi::Mid.key(), app::Priority::NMinus1.value()), ("active", "mid", -1));
    assert_eq!((app::Hi::Mid.value(), app::Hi::Mid.into_base()), (app::Level::Mid, app::Level::Mid));
    assert_eq!(app::SubStatus::Active.into_base(), app::Status::Active);
    assert_eq!(app::Highest::High.into_base().into_base(), app::Level::High);
    assert_eq!((app::Few::N2.into_base(), app::Priority::N1.into_base()), (app::BelowTen::new(2).unwrap(), 1));
    assert_eq!(app::Status::Active.into_base(), "active");
    assert_eq!([app::MarksSign::Unnamed.key(), app::MarksSign::Unnamed2.key()], ["-", "+"]);
    let kept: BTreeSet<_> = [app::Priority::N1, app::Priority::NMinus1, app::Priority::N1].into();
    assert_eq!(kept.into_iter().map(|value| value.value()).collect::<Vec<_>>(), [-1, 1]);
    let ages = HashMap::from([(app::Status::Active, 1)]);
    assert_eq!(ages.get(&app::Status::Active), Some(&1));
    // As text and as JSON, a value is the one beneath.
    assert_eq!("active".parse::<app::Status>().unwrap(), app::Status::Active);
    assert_eq!(serde_json::to_string(&(app::Status::Active, app::Priority::NMinus1, app::Hi::Mid)).unwrap(), r#"["active",-1,"mid"]"#);
    assert_eq!(serde_json::from_str::<(app::Status, app::Priority, app::Hi)>(r#"["active",-1,"mid"]"#).unwrap(), (app::Status::Active, app::Priority::NMinus1, app::Hi::Mid));
    let refused = serde_json::from_str::<app::Hi>(r#""low""#).unwrap_err().to_string();
    assert!(refused.starts_with("value for domain app.hi violates check constraint \\"hi_check\\""), "{refused}");
    let refused = serde_json::from_str::<app::UsersStatus>(r#""gone""#).unwrap_err().to_string();
    assert!(refused.contains("is not a value the CHECKs of app.users.status admit"), "{refused}");
    assert_eq!(app::UsersPriority::parse("7").unwrap_err().message(), "7 is not a value the CHECKs of app.users.priority admit");
    // In a container a text is read through the domain's checks, which names the one that refuses it.
    let list = PgArray::<app::Priority, 1>::parse(settings, "{1,NULL,-1}").unwrap();
    assert_eq!(list, PgArray::new(vec![Some(app::Priority::N1), None, Some(app::Priority::NMinus1)]).unwrap());
    assert!(list > PgArray::new(vec![Some(app::Priority::N0)]).unwrap());
    assert_eq!(parts(&PgArray::<app::Short, 1>::parse(settings, "{active}").unwrap_err()).1, "value for domain app.short violates check constraint \\"b_ck\\"");
    assert_eq!(parts(&PgArray::<app::Short, 1>::parse(settings, "{nope}").unwrap_err()).1, "value for domain app.short violates check constraint \\"a_ck\\"");
    assert_eq!(parts(&PgArray::<app::SetStatus, 1>::parse(settings, "{NULL}").unwrap_err()).0, "23502");
    let texts = |values: Vec<app::Status>| PgArray::<app::Status, 1>::text(settings, values.into_iter().map(Some).collect()).unwrap();
    assert!(texts(vec![app::Status::Active]) < texts(vec![app::Status::Banned]));
    assert_eq!(texts(vec![app::Status::Active]).to_string(), "{active}");
    // Its checks, asked by name.
    assert_eq!(app::Status::Active.evaluate_checks(settings).len(), 1);
    assert!(app::Status::Active.validate_checks(settings).is_ok());
    let row = app::UsersCheckInput { status: pgsid::CheckValue::Value(app::UsersStatus::Active), ..Default::default() };
    assert!(row.evaluate(settings).iter().any(|check| check.constraint == "users_status_check" && check.result == Ok(Some(true))));
}

async fn sends_and_reads(client: &Db) {
    let settings = client.settings();
    let user = q::PutUserParams {
        id: 1,
        status: Some(app::UsersStatus::Active),
        priority: Some(app::UsersPriority::NMinus1),
        rank: Some(app::UsersRank::N9007199254740993),
        code: Some(app::UsersCode::Unnamed),
        role: Some(app::Status::Banned),
        weight: Some(app::Priority::N1),
    };
    let put = q::put_user(client, &user).await.unwrap().unwrap();
    assert_eq!((put.status, put.priority, put.rank, put.code, put.role, put.weight), (user.status, user.priority, user.rank, user.code, user.role, user.weight));
    // A row of the table and a query that passes its columns through give the columns' types.
    let row = client.query_one("SELECT * FROM app.users", &[]).await.unwrap();
    let held = app::Users::from_row(&row).unwrap();
    let read = q::get_users(client).await.unwrap().remove(0);
    assert_eq!((held.status, held.priority, held.role), (read.status, read.priority, read.role));
    let shown = q::shown(client).await.unwrap().remove(0);
    assert_eq!((shown.status, shown.role, shown.joined), (user.status, user.role, None::<app::UsersStatus>));
    // A CHECK ties another column to the value.
    client.batch_execute("INSERT INTO app.parcels VALUES (1, 'active', NULL), (2, 'banned', 'x'); INSERT INTO app.crates VALUES (1, 1, 'x'), (2, -1, NULL); INSERT INTO app.boxes VALUES (1, 'x', 'x'), (2, 'y', NULL)").await.unwrap();
    let parcels: Vec<_> = q::parcels(client).await.unwrap().into_iter().map(|row| row.parcels).collect();
    assert_eq!(parcels, [q::ParcelsParcels::Active { state: app::Status::Active }, q::ParcelsParcels::Banned { at: "x".to_owned() }]);
    let crates: Vec<_> = q::crates(client).await.unwrap().into_iter().map(|row| row.crates).collect();
    assert_eq!(crates, [q::CratesCrates::Mark1 { at: "x".to_owned() }, q::CratesCrates::Other { mark: app::Priority::NMinus1 }]);
    let boxes: Vec<_> = q::boxes(client).await.unwrap().into_iter().map(|row| row.boxes).collect();
    assert_eq!(boxes, [q::BoxesBoxes::X { at: "x".to_owned() }, q::BoxesBoxes::Y]);
    let error = q::put_parcel(client, &q::PutParcelParams { id: 3, state: app::Status::Active, at: Some("x".to_owned()) }).await.unwrap_err();
    assert_eq!(failure(&error).0, "unsent");
    // A value compared is any text.
    assert_eq!(q::of_status(client, &q::OfStatusParams { status: Some("active".to_owned()) }).await.unwrap().len(), 1);
    assert!(q::of_status(client, &q::OfStatusParams { status: Some("nope".to_owned()) }).await.unwrap().is_empty());

    let order = q::put_order(client, &q::PutOrderParams { id: 1, status: app::OrdersStatus::Active }).await.unwrap().unwrap();
    assert_eq!(order.status, app::OrdersStatus::Active);
    let active: app::OrdersStatus = q::active_orders(client).await.unwrap()[0].status;
    let both: app::OrdersStatus = q::both_statuses(client).await.unwrap()[1].status;
    // The union of two lists is of neither column.
    client.batch_execute("INSERT INTO app.archive VALUES (1, 'gone')").await.unwrap();
    let all = q::all_statuses(client).await.unwrap();
    assert_eq!((active, both, all.iter().map(|row| row.status).collect::<Vec<_>>()), (order.status, order.status, vec![q::AllStatusesStatus::Active, q::AllStatusesStatus::Gone]));
    // A parameter written to two columns has the type beneath, and is judged by the checks of both.
    q::put_both(client, &q::PutBothParams { id: 7, status: "gone".to_owned() }).await.unwrap();
    let error = q::put_both(client, &q::PutBothParams { id: 8, status: "active".to_owned() }).await.unwrap_err();
    assert_eq!(failure(&error), ("sent", "new row for relation \\"archive\\" violates check constraint \\"archive_was_check\\"".to_owned()));

    let list = PgArray::<app::Priority, 1>::new(vec![Some(app::Priority::N1), None]).unwrap();
    let pair = app::Pair::new(settings, app::PairFields { state: Some(app::Status::Active), many: Some(list.clone()) }).unwrap();
    let span = app::Span::new(Bound::Included(app::Priority::N0), Bound::Included(app::Priority::N1)).unwrap();
    let sent = q::RolesParams { many: Some(list.clone()), span: Some(span.clone()), pair: Some(pair.clone()) };
    let back = q::roles(client, &sent).await.unwrap().unwrap();
    assert_eq!((back.many.as_ref(), back.span, back.pair.unwrap().is_identical(&pair)), (Some(&list), Some(span), true));
    let role = q::typed_role(client, &q::TypedRoleParams { role: Some(app::Status::Active) }).await.unwrap().unwrap();
    assert_eq!(role.role, "active");
    let up = q::cast_sub(client, &q::CastSubParams { v: Some(app::SubStatus::Active) }).await.unwrap().unwrap();
    assert_eq!((up.v, up.up), (Some(app::SubStatus::Active), Some(app::Status::Active)));
    let empty = q::EmptyParams { v: Some(app::Empty::Unnamed), hi: Some(app::Hi::Mid), later: Some(app::Later::A), big: Some(app::Big::N9007199254740993) };
    let row = q::empty(client, &empty).await.unwrap().unwrap();
    assert_eq!((row.v, row.hi, row.later, row.big), (empty.v, empty.hi, empty.later, empty.big));
    // A stored value may be one that a check added later refuses, which has no constant.
    let stored: app::Later = client.query_one("SELECT 'b'::text", &[]).await.unwrap().get(0);
    assert_eq!((later(stored), stored.value()), ("b", "b"));
    let sent = q::EmptyParams { later: Some(stored), ..empty };
    assert_eq!(failure(&q::empty(client, &sent).await.unwrap_err()), ("sent", "value for domain app.later violates check constraint \\"z_ck\\"".to_owned()));
    // Values the CHECKs have come to admit since.
    let error = client.query_one("SELECT 'new'::text", &[]).await.unwrap().try_get::<_, app::Status>(0).unwrap_err();
    let cause = std::error::Error::source(&error).unwrap().to_string();
    assert_eq!(cause, "\\"new\\" is not a value the CHECKs of app.status admitted when this code was generated, which must be generated again");
}

async fn takes_a_parameter_of_an_expression(client: &Db) {
    let settings = client.settings();
    use expressions::held as e;
    assert_eq!(e::is_active(settings, &e::IsActiveParams { v: Some(app::Status::Active) }).unwrap(), Some(true));
    assert_eq!(e::next_priority(settings, &e::NextPriorityParams { v: Some(app::Priority::NMinus1) }).unwrap(), Some(0));
    let chosen = e::chosen_role(settings, &e::ChosenRoleParams { on: Some(true), v: Some(app::Status::Banned) }).unwrap();
    assert_eq!(chosen.as_deref(), Some("banned"));
}

#[tokio::main]
async fn main() {
    std::panic::set_hook(Box::new(|_| {}));
    let result = futures_util::FutureExt::catch_unwind(AssertUnwindSafe(holds())).await;
    if let Err(caught) = result {
        let message = caught.downcast_ref::<String>().cloned().or_else(|| caught.downcast_ref::<&str>().map(|text| (*text).to_owned()));
        println!("failed: {}", message.unwrap_or_default());
        std::process::exit(1);
    }
}
async fn holds() {
    let url = std::env::var("PGSID_LITERALS").unwrap();
    let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls).await.unwrap();
    tokio::spawn(connection);
    let client = &Client::connect(client, Settings { default_collation: Some(DefaultCollation::new("C").unwrap()), ..Settings::default() }).await.unwrap();
    reads_as_the_server_does(client.settings());
    takes_a_number(client.settings());
    has_a_constant_of_each_value();
    behaves_as_a_value(client.settings());
    sends_and_reads(client).await;
    takes_a_parameter_of_an_expression(client).await;
    println!("sets hold");
}
`

// What the compiler refuses of a program, by the code of its error.
const mistakes: Readonly<Record<string, readonly [string, string]>> = {
  'a text for a value of a domain': ['E0308', 'let _: app::Status = "active";'],
  'a value of another domain of one list': ['E0308', 'let _: app::Status = app::Standing::Active;'],
  'a value of a column for one of another': [
    'E0308',
    'let _: app::UsersStatus = app::OrdersStatus::Active;',
  ],
  'a value that is none of the list': ['E0599', 'let _ = app::Status::Nope;'],
  'a value of a column that is none of the list': ['E0599', 'let _ = app::UsersPriority::N7;'],
  'a match that leaves a value out': [
    'E0004',
    'let _ = |value: app::Status| match value { app::Status::Active => 1 };',
  ],
  'a match that leaves a value of a column out': [
    'E0004',
    'let _ = |value: app::UsersStatus| match value { app::UsersStatus::Active => 1 };',
  ],
  'a number for a list of texts': ['E0277', 'let _ = app::Status::try_from(1);'],
  'a value the server may refuse': ['E0308', 'let _: app::Later = app::Later::B;'],
  'the mark of a value from the server': ['E0423', 'let _ = app::Later::B(pgsid::FromServer(()));'],
  'a reader of a domain with a check left to the server': [
    'E0599',
    'let _ = app::Asked::parse("good");',
  ],
}

const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const cargoAvailable = spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status === 0

const over = async <T>(work: (client: Client) => Promise<T>, name?: string): Promise<T> => {
  const client = new Client({ connectionString: urlOf(name) })
  await client.connect()
  try {
    return await work(client)
  } finally {
    await client.end()
  }
}

describe.skipIf(!serverUrl || !cargoAvailable)('literal sets in Rust', () => {
  let root: string
  let source: string
  const run = (...args: string[]): Promise<{ stdout: string; stderr: string; failed: boolean }> =>
    promisify(execFile)(cargo, args, {
      cwd: root,
      env: {
        ...process.env,
        CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target'),
        PGSID_LITERALS: urlOf(database),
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
    root = await mkdtemp(join(tmpdir(), 'pgsid-rust-literals-'))
    await over((client) =>
      client.query(`CREATE DATABASE ${database} ENCODING 'UTF8' LOCALE 'C' TEMPLATE template0`),
    )
    await over((client) => client.query(literalSetFixture), database)
    await writeRustCrate(root, 'pgsid-rust-literals')
    await mkdir(join(root, 'queries'))
    await mkdir(join(root, 'expressions'))
    await writeFile(join(root, 'schema.sql'), literalSetFixture)
    await writeFile(join(root, 'queries/held.sql'), literalSetQueries)
    await writeFile(join(root, 'expressions/held.sql'), literalSetExpressions)
    await writeFile(
      join(root, 'pgsid.yaml'),
      `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  expressions: [expressions/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    rust:
      schema: { outDir: src/db }
      queries:
        out:
          queries: src/queries
      expressions:
        out:
          expressions: src/expressions
`,
    )
    await buildProject({ baseDirectory: root })
    source = await readFile(join(root, 'src/db/app.rs'), 'utf8')
  }, 300_000)
  afterAll(async () => {
    await over((client) => client.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`))
    if (root) await rm(root, { recursive: true, force: true })
  })

  it('reads, sends and tells apart the values as the server does', async () => {
    const parsers = new Map(
      [...source.matchAll(/^impl (\w+) \{\n(?:(?!^\}).*\n)*?.*pub fn parse\((settings)?/gmu)].map(
        ([, type, settings]) => [type!, settings !== undefined],
      ),
    )
    const domains = sets.filter(({ name }) => parsers.has(pascal(name)))
    expect(sets.filter((item) => !domains.includes(item)).map(({ name }) => name)).toEqual([
      'asked',
    ])
    const settings = new Set(
      domains.filter(({ name }) => parsers.get(pascal(name))).map(({ name }) => name),
    )
    // The checks of these read more of a text than what it equals, or may fail as the server plans them.
    expect([...settings]).toEqual(['code', 'wide', 'short', 'sorted', 'nobody', 'planned', 'brief'])
    const cases: Record<string, unknown> = {}
    await over(async (client) => {
      for (const { name } of domains) {
        const answers = []
        for (const text of literalTexts)
          answers.push([text, await literalAnswer(client, name, text)])
        cases[name] = answers
      }
      for (const column of ['status', 'priority', 'rank', 'code']) {
        const answers = []
        for (const text of literalTexts)
          answers.push([
            text,
            await client
              .query({
                text: `INSERT INTO app.users (id, ${column}) VALUES (9, $1)
                  ON CONFLICT (id) DO UPDATE SET ${column} = excluded.${column} RETURNING ${column}::text AS text`,
                values: [text],
              })
              .then(
                ({ rows }) => rows[0] as object,
                // A text longer than the column's length is none of its values, whichever refusal comes first.
                ({ code }: { code: string }) => ({ code: column === 'code' ? '23514' : code }),
              ),
          ])
        cases[`users.${column}`] = answers
      }
      await client.query('DELETE FROM app.users')
    }, database)
    await writeFile(join(root, 'cases.json'), JSON.stringify(cases))
    await writeFile(join(root, 'src', 'main.rs'), main(settings))
    const result = await run('run', '--offline', '--quiet')
    if (result.failed) throw new Error(`Rust run failed:\n${result.stdout}\n${result.stderr}`)
    expect(result).toEqual({ stdout: 'sets hold\n', stderr: '', failed: false })
    if (spawnSync(cargo, ['clippy', '--version'], { encoding: 'utf8' }).status === 0)
      expect(await run('clippy', '--offline', '--quiet')).toMatchObject({
        stderr: '',
        failed: false,
      })
  }, 1_000_000)

  it('lets the compiler refuse what no value of a list is', async () => {
    await mkdir(join(root, 'examples'))
    const program = (body: string) => `#![allow(unused)]
#[path = "../src/db/mod.rs"]
mod db;
use db::app;
fn used() {
    ${body}
}
fn main() {}
`
    const written = Object.values(mistakes).map(([, body], index) => [`mistake${index}`, body])
    for (const [name, body] of [...written, ['right', 'let _: app::Status = app::Status::Active;']])
      await writeFile(join(root, 'examples', `${name}.rs`), program(body!))
    expect(await run('check', '--offline', '--quiet', '--example', 'right')).toMatchObject({
      stderr: '',
      failed: false,
    })
    for (const [index, [title, [code]]] of Object.entries(mistakes).entries()) {
      const { stderr } = await run('check', '--offline', '--quiet', '--example', `mistake${index}`)
      expect([title, ...new Set(stderr.match(/(?<=^error\[)E\d+/gmu))]).toEqual([title, code])
    }
  }, 600_000)
})
