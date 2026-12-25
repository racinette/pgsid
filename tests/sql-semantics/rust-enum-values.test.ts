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
  addedLabels,
  enumAnswers,
  enumFixture,
  enumLabels,
  enumNames,
  enumOrder,
  enumTexts,
} from '../support/enum-cases.js'
import { writeRustCrate } from '../support/rust-crate.js'

// The enums of a project's types, held against the server's: what each reads and refuses, how it orders two,
// what a query gives back of one it sent, and what becomes of a label the code was not generated with.

const serverUrl = process.env['PGSID_TEST_SERVER_URL']
const encodings = ['UTF8', 'LATIN1', 'SQL_ASCII'] as const
type Encoding = (typeof encodings)[number]
const database = (encoding: Encoding) =>
  `pgsid_enc_probe_enums_rust_${process.pid}_${encoding.toLowerCase()}`
const urlOf = (encoding?: Encoding): string => {
  const url = new URL(serverUrl!)
  if (encoding) url.pathname = `/${database(encoding)}`
  return url.href
}

const rustType = (name: string): string => {
  const plain = name.replace('app.', '')
  return `${name.startsWith('app.') ? 'app' : 'public'}::${plain[0]!.toUpperCase()}${plain.slice(1)}`
}
const schema = `${enumFixture}CREATE TYPE app.clash AS ENUM ('a', 'a!', 'a2', 'A', 'self', 'Self', '?');
CREATE TABLE app.held (
  id integer PRIMARY KEY, level app.level, odd app.odd, one app.one, none app.none, other level,
  levels app.level[], span app.level_range, spans app.level_multirange, least app.least, pair app.pair
);
CREATE TABLE app.checked (
  lvl app.level CHECK (lvl >= 'mid'), cap app.level, CONSTRAINT capped CHECK (lvl <= cap)
);
`
const columns = ['level', 'odd', 'one', 'none', 'other', 'levels', 'span', 'spans', 'least', 'pair']
const queries = `-- name: InsertHeld :exec
INSERT INTO app.held (id, ${columns.join(', ')}) VALUES (@id, ${columns.map((name) => `@${name}`).join(', ')});
-- name: GetHeld :one
SELECT ${columns.join(', ')} FROM app.held WHERE id = @id;
`

const main = `mod db;
mod queries {
    pub mod held;
}

use std::collections::{BTreeSet, HashSet};
use std::fmt::{Debug, Display};
use std::hash::Hash;
use std::str::FromStr;

use db::{app, public};
use pgsid::{Bound, Client, OrderedElement, ParsedElement, PgArray, Settings};
use postgres_types::{FromSqlOwned, ToSql};
use queries::held as q;
use serde::{de::DeserializeOwned, Deserialize, Serialize};

type Db = Client<tokio_postgres::Client>;

#[derive(Deserialize)]
struct Refused {
    code: String,
    message: String,
}
#[derive(Deserialize)]
struct Case {
    name: String,
    labels: Vec<String>,
    texts: Vec<String>,
    answers: Vec<Option<Refused>>,
    order: Vec<Vec<i32>>,
}

async fn connect(database: &str) -> Db {
    let url = std::env::var(format!("PGSID_ENUMS_{}", database.to_uppercase())).unwrap();
    let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls).await.unwrap();
    tokio::spawn(connection);
    Client::connect(client, Settings { array_nulls: Some(pgsid::ArrayNulls::new(true)), ..Settings::default() }).await.unwrap()
}

async fn agrees<E>(client: &Db, case: &Case)
where
    E: Copy + Debug + Display + Ord + Hash + FromStr<Err = pgsid::SqlError> + Serialize + DeserializeOwned,
    E: OrderedElement + ParsedElement + ToSql + FromSqlOwned + Send + Sync,
{
    for (text, answer) in case.texts.iter().zip(&case.answers) {
        let shown = format!("{} {text:?}", case.name);
        let json = serde_json::to_string(text).unwrap();
        match (text.parse::<E>(), answer) {
            (Ok(value), None) => {
                assert_eq!(value.to_string(), *text, "{shown}");
                assert_eq!(serde_json::to_string(&value).unwrap(), json, "{shown}");
                assert_eq!(serde_json::from_str::<E>(&json).unwrap(), value, "{shown}");
            }
            (Err(error), Some(refused)) => {
                assert_eq!((error.code(), error.message()), (refused.code.as_str(), refused.message.as_str()), "{shown}");
                assert!(serde_json::from_str::<E>(&json).unwrap_err().to_string().contains(&refused.message), "{shown}");
            }
            (read, _) => panic!("{shown}: {read:?}"),
        }
    }
    let values: Vec<E> = case.labels.iter().map(|label| label.parse().unwrap()).collect();
    assert_eq!(case.order.len(), values.len());
    for (left, orders) in values.iter().zip(&case.order) {
        for (right, order) in values.iter().zip(orders) {
            let shown = format!("{} {left} {right}", case.name);
            assert_eq!(left.cmp(right) as i32, *order, "{shown}");
            assert_eq!(left.compare_element(right, None) as i32, *order, "{shown}");
            assert_eq!(left == right, *order == 0, "{shown}");
            assert_eq!(left.element_key(None) == right.element_key(None), *order == 0, "{shown}");
        }
        let select = format!("SELECT $1::{0} AS value, $1::{0}::text AS text", case.name);
        let row = client.query_one(&select, &[left]).await.unwrap();
        assert_eq!(row.get::<_, E>("value"), *left);
        assert_eq!(row.get::<_, String>("text"), left.to_string());
    }
    assert_eq!(values.iter().copied().collect::<BTreeSet<E>>().into_iter().collect::<Vec<E>>(), values);
    assert_eq!(values.iter().copied().collect::<HashSet<E>>().len(), values.len());
}

// Whatever a label is, its variant's name is one of Rust's, and no two are one.
fn names_each_label() {
    use app::{Clash, Level, Odd};
    let labels = [Clash::A, Clash::A3, Clash::A2, Clash::A4, Clash::Self_, Clash::Self2, Clash::Unnamed].map(|value| value.key());
    assert_eq!(labels, ["a", "a!", "a2", "A", "self", "Self", "?"]);
    let odd = [Odd::Unnamed, Odd::ToString, Odd::WithSpace, Odd::Self_, Odd::N1st, Odd::Null, Odd::Case];
    assert_eq!(odd.map(|value| value.key()), ["", "toString", "with space", "self", "1st", "NULL", "case"]);
    assert_eq!((app::One::Unnamed.key(), format!("{:?}|{:<5}|{:.1}", Level::High, Level::Low, Level::Mid).as_str()), ("", "High|low  |m"));
    assert_eq!(app::Mood::Low.key(), Level::Low.key());
}

fn row(client: &Db, id: i32, level: Option<app::Level>, odd: Option<app::Odd>) -> q::InsertHeldParams {
    use app::Level::{High, Low, Mid};
    let settings = client.settings();
    let span = |lower, upper| app::LevelRange::new(lower, upper).unwrap();
    q::InsertHeldParams {
        id,
        level,
        odd,
        one: Some(app::One::Unnamed),
        none: None,
        other: Some(public::Level::Other),
        levels: Some(PgArray::new(vec![Some(High), None, Some(Low)]).unwrap()),
        span: Some(span(Bound::Included(Low), Bound::Excluded(High))),
        spans: Some(app::LevelMultirange::new(vec![
            span(Bound::Included(High), Bound::Unbounded),
            span(Bound::Included(Low), Bound::Excluded(Mid)),
        ])),
        least: Some(app::Least::parse_element(settings, "high").unwrap()),
        pair: Some(app::Pair::new(app::PairFields { one: level, many: Some(PgArray::new(vec![Some(Mid)]).unwrap()) })),
    }
}

async fn gives_back_what_it_sent(client: &Db, case: &Case) {
    let levels = [None, Some(app::Level::Low), Some(app::Level::Mid), Some(app::Level::High)];
    let odds = [None].into_iter().chain(case.labels.iter().map(|label| Some(label.parse::<app::Odd>().unwrap())));
    for (id, odd) in odds.enumerate() {
        let sent = row(client, id as i32, levels[id % 4], odd);
        q::insert_held(client, &sent).await.unwrap();
        let back = q::get_held(client, &q::GetHeldParams { id: Some(id as i32) }).await.unwrap().unwrap();
        assert_eq!((back.level, back.odd, back.one, back.none, back.other), (sent.level, sent.odd, sent.one, None, sent.other));
        assert_eq!((back.levels, back.span, back.spans, back.pair), (sent.levels, sent.span, sent.spans, sent.pair));
        assert_eq!(back.least.unwrap().key(), "high");
    }
    // A range's bounds are ordered as the type orders them.
    let refused = app::LevelRange::new(Bound::Included(app::Level::High), Bound::Excluded(app::Level::Low)).unwrap_err();
    assert_eq!(refused.code(), "22000");
}

fn checks_the_label_it_holds() {
    use app::Level::{High, Low, Mid};
    let decided = |lvl, cap| {
        let row = app::Checked { lvl: Some(lvl), cap: Some(cap) };
        let mut found: Vec<bool> =
            app::CheckedCheckInput::from(&row).evaluate().into_iter().map(|check| check.result.unwrap().unwrap()).collect();
        found.sort();
        found
    };
    assert_eq!(decided(Mid, Mid), [true, true]);
    assert_eq!(decided(High, Mid), [false, true]);
    assert_eq!(decided(Low, High), [false, true]);
    assert_eq!(decided(Low, Low), [false, true]);
}

// The error is one of the read, wherever the label stands, never a panic on what was read.
async fn reads_no_label_it_does_not_know(old: &Db) {
    old.batch_execute("DELETE FROM app.held").await.unwrap();
    old.batch_execute(${JSON.stringify(addedLabels)}).await.unwrap();
    let fresh = connect("utf8").await;
    let stored = [
        ("level", "'top'"),
        ("levels", "ARRAY['low', NULL, 'top']::app.level[]"),
        ("span", "app.level_range('low', 'top')"),
        ("spans", "app.level_multirange(app.level_range('low', 'lowmid'), app.level_range('high', 'top'))"),
        ("least", "'top'"),
        ("pair", "ROW('low', ARRAY['top']::app.level[])::app.pair"),
    ];
    for (id, (name, sql)) in stored.iter().enumerate() {
        let id = id as i32 + 1000;
        old.batch_execute(&format!("INSERT INTO app.held (id, {name}) VALUES ({id}, {sql})")).await.unwrap();
        for client in [old, &fresh] {
            let error = q::get_held(client, &q::GetHeldParams { id: Some(id) }).await.err().unwrap_or_else(|| panic!("{name} was read"));
            let mut shown = String::new();
            let mut source: Option<&dyn std::error::Error> = Some(&error);
            while let Some(error) = source {
                shown += &format!("{error}: ");
                source = error.source();
            }
            let label = if *name == "spans" { "lowmid" } else { "top" };
            let given = format!("{label:?} is not among the labels app.level had when this code was generated, which must be generated again");
            assert!(shown.contains(&given), "{name}: {shown}");
        }
    }
    // The labels it does know are read and sent as before.
    for (id, client) in [(2000, old), (2001, &fresh)] {
        let sent = row(client, id, Some(app::Level::High), None);
        q::insert_held(client, &sent).await.unwrap();
        let back = q::get_held(client, &q::GetHeldParams { id: Some(id) }).await.unwrap().unwrap();
        assert_eq!((back.level, back.levels, back.span, back.pair), (sent.level, sent.levels, sent.span, sent.pair));
    }
}

#[tokio::main]
async fn main() {
    names_each_label();
    for database in ["utf8", "latin1", "sql_ascii"] {
        let client = connect(database).await;
        let cases: Vec<Case> = serde_json::from_str(&std::fs::read_to_string(format!("{database}.json")).unwrap()).unwrap();
        for case in &cases {
            match case.name.as_str() {
${enumNames.map((name) => `                "${name}" => agrees::<${rustType(name)}>(&client, case).await,`).join('\n')}
                name => panic!("no type is given for {name}"),
            }
        }
        let odd = cases.iter().find(|case| case.name == "app.odd").unwrap();
        gives_back_what_it_sent(&client, odd).await;
        checks_the_label_it_holds();
    }
    reads_no_label_it_does_not_know(&connect("utf8").await).await;
    println!("enums hold");
}
`

// What the compiler refuses of a program, by the code of its error.
const mistakes: Readonly<Record<string, readonly [string, string]>> = {
  "a label's text": ['E0308', 'let _: Level = "low";'],
  'a label of another enum': ['E0308', 'let _: Level = Mood::Low;'],
  'a label of an enum of one name in another schema': [
    'E0308',
    'let _: Level = db::public::Level::Low;',
  ],
  'no label': ['E0599', 'let _ = Level::Nope;'],
  'a label of an enum without one': ['E0599', 'let _ = None::Low;'],
  'a label left out': ['E0004', 'match Level::Low { Level::Low | Level::Mid => {} }'],
  'the order of two enums': ['E0308', 'let _ = Level::Low < Mood::Low;'],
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

describe.skipIf(!serverUrl || !cargoAvailable)('enums in Rust', () => {
  let root: string
  const run = (...args: string[]): Promise<{ stdout: string; stderr: string; failed: boolean }> =>
    promisify(execFile)(cargo, args, {
      cwd: root,
      env: {
        ...process.env,
        CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target'),
        ...Object.fromEntries(
          encodings.map((name) => [`PGSID_ENUMS_${name.toUpperCase()}`, urlOf(name)]),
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
    root = await mkdtemp(join(tmpdir(), 'pgsid-rust-enums-'))
    for (const encoding of encodings) {
      await over((client) =>
        client.query(
          `CREATE DATABASE ${database(encoding)} ENCODING '${encoding}' LOCALE 'C' TEMPLATE template0`,
        ),
      )
      await over((client) => client.query(schema), encoding)
    }
    await writeRustCrate(root, 'pgsid-rust-enums')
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

  it('reads, orders, sends, checks and refuses what the server does', async () => {
    for (const encoding of encodings) {
      const cases = await over(async (client) => {
        const found = []
        for (const name of enumNames)
          found.push({
            name,
            labels: enumLabels[name],
            texts: enumTexts(name),
            answers: (await enumAnswers(client, name)).map((answer) =>
              answer === 'read' ? null : answer,
            ),
            order: await enumOrder(client, name),
          })
        return found
      }, encoding)
      await writeFile(join(root, `${encoding.toLowerCase()}.json`), JSON.stringify(cases))
    }
    const result = await run('run', '--offline', '--quiet')
    if (result.failed) throw new Error(`Rust run failed:\n${result.stdout}\n${result.stderr}`)
    expect(result.stdout).toContain('enums hold')
    expect(result.stderr).not.toContain('warning')
    if (spawnSync(cargo, ['clippy', '--version'], { encoding: 'utf8' }).status === 0)
      expect(await run('clippy', '--offline', '--quiet')).toMatchObject({
        stderr: '',
        failed: false,
      })
  }, 1_000_000)

  it('lets the compiler refuse what is no label of a type', async () => {
    await mkdir(join(root, 'examples'))
    const program = (body: string) => `#![allow(unused)]
#[path = "../src/db/mod.rs"]
mod db;
use db::app::{Level, Mood, None};
fn used() {
    ${body}
}
fn main() {}
`
    const written = Object.values(mistakes).map(([, body], index) => [`mistake${index}`, body])
    for (const [name, body] of [...written, ['right', 'let _ = Level::Low < Level::High;']])
      await writeFile(join(root, 'examples', `${name}.rs`), program(body!))
    const right = await run('check', '--offline', '--quiet', '--example', 'right')
    expect(right).toMatchObject({ stderr: '', failed: false })
    for (const [index, [title, [code]]] of Object.entries(mistakes).entries()) {
      const { stderr } = await run('check', '--offline', '--quiet', '--example', `mistake${index}`)
      expect([title, ...new Set(stderr.match(/(?<=^error\[)E\d+/gmu))]).toEqual([title, code])
    }
  }, 600_000)
})
