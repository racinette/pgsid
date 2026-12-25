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
  domainAnswer,
  domainCases,
  domainFixture,
  domainNames,
  type DomainName,
} from '../support/domain-cases.js'
import { writeRustCrate } from '../support/rust-crate.js'

// The constructors of a project's domains, held against what the server makes of the same text given for a
// parameter of the domain, and the queries that take and give their values.

const serverUrl = process.env['PGSID_TEST_SERVER_URL']
const encodings = ['UTF8', 'LATIN1', 'SQL_ASCII'] as const
type Encoding = (typeof encodings)[number]
const database = (encoding: Encoding) =>
  `pgsid_enc_probe_domains_rust_${process.pid}_${encoding.toLowerCase()}`
const urlOf = (encoding?: Encoding): string => {
  const url = new URL(serverUrl!)
  if (encoding) url.pathname = `/${database(encoding)}`
  return url.href
}

// Rust has no type for one that is not known to it, nor so for a domain over one.
const names = domainNames.filter((name) => !name.startsWith('app.external'))
const fixture = domainFixture.replaceAll(/^CREATE (?:TYPE|FUNCTION|DOMAIN) .*app\.ext\b.*\n/gmu, '')
const column = (name: string): string => name.replace('.', '_')
const pascal = (name: string): string =>
  name.replace(/(?:^|_)([a-z0-9])/gu, (_, letter: string) => letter.toUpperCase())
const rustType = (name: string): string => {
  const [schema, own] = name.split('.') as [string, string]
  return `${schema}::${pascal(own)}`
}
// Those declared NOT NULL themselves, whose parameters take no NULL.
const required: ReadonlySet<string> = new Set(['app.lead_email', 'app.given', 'app.present_last'])
const bottoms: Readonly<Record<string, string>> = {
  text: 'String',
  varchar: 'String',
  bpchar: 'String',
  name: 'String',
  numeric: 'pgsid::Numeric',
  int4: 'i32',
  int8: 'i64',
  float4: 'f32',
  oid: 'pgsid::Oid',
  timestamptz: 'pgsid::Timestamptz',
  jsonb: 'pgsid::Jsonb',
  int4range: 'pgsid::Int4Range',
  'int4[]': 'PgArray<i32, 1>',
  'varchar[]': 'PgArray<String, 1>',
  'app.level': 'app::Level',
  'app.pair': 'app::Pair',
}
// Every built-in type that has values, each beneath a domain of its own.
const builtins =
  `bool int2 int4 int8 float4 float8 numeric money text varchar bpchar name "char" bytea uuid oid xid cid
xid8 tid pg_lsn pg_snapshot txid_snapshot int2vector oidvector date time timetz timestamp timestamptz interval point line
lseg box path polygon circle inet cidr macaddr macaddr8 bit varbit xml json jsonb jsonpath tsvector tsquery aclitem
refcursor regproc regprocedure regoper regoperator regclass regtype regconfig regdictionary regnamespace regrole
regcollation int4range int8range numrange daterange tsrange tstzrange int4multirange int8multirange nummultirange
datemultirange tsmultirange tstzmultirange int4[] text[] point[] numrange[]`.split(/\s+/u)
const every = builtins.map((type) => ({
  type,
  name: `of_${type.replaceAll('"', '').replace('[]', '_list')}`,
}))

const schema = `${fixture}${names
  .map((name) => `CREATE TABLE app.t_${column(name)} (id int4 PRIMARY KEY, v ${name});\n`)
  .join('')}CREATE TABLE app.lists (id int4 PRIMARY KEY, list app.email[], emails app.emails);
CREATE TYPE app.contact AS (id int4, e app.email);
CREATE TABLE app.contacts (c app.contact);
CREATE TABLE app.guarded (e app.email, a app.asked, CONSTRAINT e_short CHECK (length(e) < 20), CONSTRAINT a_not_ok CHECK (a <> 'ok'));
CREATE TABLE app.strict (e app.email NOT NULL, g app.given, CONSTRAINT e_or_g CHECK (length(e) < 20 OR g = 'x'));
CREATE DOMAIN app.still_given AS app.lead_email;
CREATE TABLE app.again (v app.still_given);
CREATE DOMAIN app.names AS name[];
CREATE DOMAIN app.slugs AS text[] COLLATE "C";
CREATE DOMAIN app.more_slugs AS app.slugs CHECK (cardinality(VALUE) < 4);
CREATE DOMAIN app.lengths AS app.span CHECK (upper(VALUE) < 100);
CREATE TABLE app.plain (a int4 NOT NULL, b varchar(3));
CREATE DOMAIN app.whole_row AS app.plain CHECK ((VALUE).a > 0);
CREATE DOMAIN app.closed AS text CHECK (VALUE IN ('open', 'closed'));
CREATE DOMAIN app.really_closed AS app.closed CHECK (VALUE <> 'open');
CREATE TYPE app.shadows AS ("into_base" int4, "evaluate_checks" int4, "len" int4);
CREATE DOMAIN app.shadowed AS app.shadows CHECK ((VALUE).len > 0);
CREATE SCHEMA every;
${every
  .map(
    ({ type, name }) => `CREATE DOMAIN every.${name} AS ${type};
CREATE DOMAIN every.more_${name} AS every.${name} NOT NULL;\n`,
  )
  .join('')}CREATE TYPE every.all_of_them AS (${every
  .flatMap(({ name }) => [`${name} every.${name}`, `more_${name} every.more_${name}`])
  .join(', ')});
CREATE TABLE every.lists (${every.map(({ name }) => `${name} every.${name}[]`).join(', ')});
`
const queries = `${names
  .map(
    (name) => `-- name: Echo${pascal(column(name))} :one
SELECT @v::${name} AS v;
-- name: Put${pascal(column(name))} :one
INSERT INTO app.t_${column(name)} (id, v) VALUES (1, @v)
  ON CONFLICT (id) DO UPDATE SET v = excluded.v RETURNING v;
`,
  )
  .join('')}-- name: PutList :one
INSERT INTO app.lists (id, list) VALUES (1, @v)
  ON CONFLICT (id) DO UPDATE SET list = excluded.list RETURNING list AS v;
-- name: PutEmails :one
INSERT INTO app.lists (id, emails) VALUES (2, @v)
  ON CONFLICT (id) DO UPDATE SET emails = excluded.emails RETURNING emails AS v;
-- name: PutContact :exec
INSERT INTO app.contacts (c) VALUES (@v);
-- name: PutAgain :exec
INSERT INTO app.again (v) VALUES (@v);
-- name: PutText :exec
INSERT INTO app.t_app_email (id, v) VALUES (3, @v::text);
-- name: CastEmail :one
SELECT @v::text::app.email AS v;
-- name: CastAsked :one
SELECT @v::text::app.asked AS v;
-- name: CastList :one
SELECT @v::text[]::app.email[] AS v;
-- name: CastContact :one
SELECT ROW(1, @v::text::app.email)::app.contact AS v;
-- name: PutGuarded :one
INSERT INTO app.guarded (e, a) VALUES (@e::text::app.email, @a::text::app.asked) RETURNING e AS v;
-- name: PutStrict :exec
INSERT INTO app.strict (e, g) VALUES (@e, @g);
-- name: OfEmail :many
SELECT id, v FROM app.t_app_email WHERE v = @v;
-- name: GetEmails :one
SELECT emails FROM app.lists WHERE id = @id;
`
const expressions = `-- name: LengthOfEmail
SELECT length(@v::app.email) AS v;
-- name: LengthOfAsked
SELECT length(@v::app.asked) AS v;
`

/** The parameters of a generated constructor; none where there is no constructor. */
type Form = 'none' | 'value' | 'value, may refuse' | 'settings and value, may refuse'

const main = (forms: ReadonlyMap<string, Form>) => `mod db;
mod queries {
    pub mod held;
}
mod expressions {
    pub mod held;
}

use std::borrow::Borrow;
use std::collections::HashMap;
use std::panic::{catch_unwind, AssertUnwindSafe};

use db::{app, every, other};
use pgsid::{
    CheckError, Client, CheckValue, DefaultCollation, MaxIdentifierBytes, Numeric, OrderedElement, ParsedElement, PgArray, QueryError,
    ServerEncoding, Settings, SqlError, Timestamptz,
};
use queries::held as q;
use serde::Deserialize;

type Db = Client<tokio_postgres::Client>;

#[derive(Deserialize)]
struct Answer {
    text: Option<String>,
    code: Option<String>,
    message: Option<String>,
}
impl Answer {
    // The text the server gives, or its refusal.
    fn given(&self) -> Result<Option<String>, (String, String)> {
        match (&self.code, &self.message) {
            (Some(code), Some(message)) => Err((code.clone(), message.clone())),
            _ => Ok(self.text.clone()),
        }
    }
}
#[derive(Deserialize)]
struct Case {
    texts: Vec<String>,
    answers: Vec<Answer>,
    null: Answer,
}

async fn connect(database: &str) -> Db {
    let url = std::env::var(format!("PGSID_DOMAINS_{}", database.to_uppercase())).unwrap();
    let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls).await.unwrap();
    tokio::spawn(connection);
    client.batch_execute("SET TimeZone = 'Europe/Rome'").await.unwrap();
    Client::connect(client, Settings { array_nulls: Some(pgsid::ArrayNulls::new(true)), ..Settings::default() }).await.unwrap()
}
fn panicked<T>(call: impl FnOnce() -> T) -> Result<T, String> {
    catch_unwind(AssertUnwindSafe(call)).map_err(|caught| match caught.downcast::<String>() {
        Ok(message) => *message,
        Err(caught) => (*caught.downcast::<&str>().unwrap()).to_owned(),
    })
}
fn unanswered<T: std::fmt::Debug>(call: impl FnOnce() -> T) -> String {
    panicked(call).expect_err("the call did not panic")
}
fn parts(error: &SqlError) -> (String, String) {
    (error.code().to_owned(), error.message().to_owned())
}
fn refused<T: std::fmt::Debug>(made: Result<T, SqlError>) -> (String, String) {
    parts(&made.unwrap_err())
}
fn violated(domain: &str, constraint: &str) -> (String, String) {
    ("23514".to_owned(), format!("value for domain {domain} violates check constraint \\"{constraint}\\""))
}
// What refused a statement, the server or a check made before it was sent.
fn failure(error: &QueryError) -> (&'static str, (String, String)) {
    match error {
        QueryError::Database(error) => {
            let error = error.as_db_error().unwrap_or_else(|| panic!("{error:?}"));
            ("sent", (error.code().code().to_owned(), error.message().to_owned()))
        }
        QueryError::Check(CheckError::Evaluation { error, .. }) => ("unsent", parts(error)),
        QueryError::Check(error) => ("unsent", (error.sqlstate().to_owned(), error.to_string())),
        error => panic!("{error:?}"),
    }
}
fn of<T: ParsedElement>(settings: &Settings, text: &str) -> T {
    T::parse_element(settings, text).unwrap()
}
fn cases(database: &str) -> HashMap<String, Case> {
    serde_json::from_str(&std::fs::read_to_string(format!("{database}.json")).unwrap()).unwrap()
}

// Each text through the constructor and, where that gives a value, through a query, against the server's answer.
macro_rules! constructed {
    ($client:ident, $cases:ident, $undecided:ident, $($name:literal $type:ty, $below:literal $bottom:ty, $echo:ident $echoed:ident, $put:ident $given:ident, |$settings:ident, $value:ident| $make:expr, |$owned:ident| $param:expr;)*) => {
        $({
            let case = &$cases[$name];
            for (text, answer) in case.texts.iter().zip(&case.answers) {
                let shown = format!("{} {text}", $name);
                let $settings = $client.settings();
                // A name's own reader cuts it, which the constructor is to do.
                let $value: $bottom = of($settings, text);
                let made: Result<$type, SqlError> = match panicked(|| $make) {
                    Ok(made) => made,
                    Err(message) => {
                        $undecided.push(format!("{shown} | {message}"));
                        continue;
                    }
                };
                let value = match made {
                    Ok(value) => value,
                    Err(error) => {
                        assert_eq!(Err(parts(&error)), answer.given(), "{shown}");
                        continue;
                    }
                };
                let sent = q::$echo($client, &q::$echoed { v: { let $owned = value.clone(); $param } }).await.unwrap().unwrap();
                // The server describes a result of the domain as the type beneath it.
                let echoes: [(&str, &(dyn postgres_types::ToSql + Sync)); 2] = [($name, &value), ($below, &sent.v)];
                for (of, value) in echoes {
                    let row = $client.query_one(&format!("SELECT concat($1::{of})"), &[value]).await.unwrap();
                    assert_eq!(Ok(row.get::<_, Option<String>>(0)), answer.given(), "{shown}");
                }
                q::$put($client, &q::$given { v: { let $owned = value.clone(); $param } }).await.unwrap();
                // The text is refused or read as its value is, unless the encoding leaves it undecided.
                let read = <$type as ParsedElement>::parse_element($settings, text).unwrap();
                assert_eq!(read.to_string(), value.to_string(), "{shown}");
            }
        })*
    };
}
async fn answers_as_the_server_does(client: &Db, cases: &HashMap<String, Case>) -> Vec<String> {
    let mut undecided = Vec::new();
    constructed! { client, cases, undecided,
${names
  .flatMap((name) => {
    const own = rustType(name)
    const query = `${column(name)}`
    const form = forms.get(own)
    if (form === 'none') return []
    const make = {
      value: `Ok(<${own}>::new(value))`,
      'value, may refuse': `<${own}>::new(value)`,
      'settings and value, may refuse': `<${own}>::new(settings, value)`,
      none: '',
    }[form ?? 'none']
    return `        "${name}" ${own}, "${domainCases[name].bottom}" ${bottoms[domainCases[name].bottom]}, echo_${query} Echo${pascal(query)}Params, put_${query} Put${pascal(query)}Params, |${form?.startsWith('settings') ? '' : '_'}settings, value| ${make}, |owned| ${required.has(name) ? 'owned' : 'Some(owned)'};`
  })
  .join('\n')}
    }
    undecided
}

async fn answers_a_null_as_the_server_does(client: &Db, cases: &HashMap<String, Case>) {
    let mut reached = Vec::new();
${names
  .filter((name) => !required.has(name))
  .map((name) => {
    const query = column(name)
    return `    {
        let answer = cases["${name}"].null.given();
        let echoed = q::echo_${query}(client, &q::Echo${pascal(query)}Params { v: None }).await;
        assert_eq!(echoed.map(|_| None).map_err(|error| failure(&error).1), answer, "${name}");
        let put = q::put_${query}(client, &q::Put${pascal(query)}Params { v: None }).await.map(|_| None).map_err(|error| failure(&error));
        if matches!(put, Err(("sent", _))) {
            reached.push("${name}");
        }
        assert_eq!(put.map_err(|error| error.1), answer, "${name}");
    }`
  })
  .join('\n')}
    // The server is left the NULL its NOT NULL alone refuses where the statement may update a row instead, or where no
    // check is evaluated for the statement.
    assert_eq!(reached, REACHED);
}

// A value of a domain that its checks refuse, which no constructor gives: a value of the type beneath, read as one.
async fn unmade<T: postgres_types::FromSqlOwned>(client: &Db, value: &str) -> T {
    client.query_one(&format!("SELECT {value}"), &[]).await.unwrap().get(0)
}

async fn checks_no_value_again(client: &Db) {
    let settings = client.settings();
    let bad: app::Email = unmade(client, "'nope'::text").await;
    let list = || Some(PgArray::<app::Email, 1>::text(settings, vec![Some(bad.clone())]).unwrap());
    let refusal = ("sent", violated("app.email", "base_ck"));
    let v = || Some(bad.clone());
    let answers = [
        q::echo_app_email(client, &q::EchoAppEmailParams { v: v() }).await.map(drop),
        q::put_app_email(client, &q::PutAppEmailParams { v: v() }).await.map(drop),
        q::put_list(client, &q::PutListParams { v: list() }).await.map(drop),
        q::put_emails(client, &q::PutEmailsParams { v: Some(app::Emails::new(settings, list().unwrap()).unwrap()) }).await.map(drop),
        q::put_strict(client, &q::PutStrictParams { e: bad.clone(), g: app::Given::new("x".to_owned()) }).await.map(drop),
        q::put_contact(client, &q::PutContactParams { v: Some(app::Contact::new(settings, app::ContactFields { id: None, e: v() }).unwrap()) }).await.map(drop),
        // A value that is not of the domain has its column's domain for the server to ask.
        q::put_text(client, &q::PutTextParams { v: Some("nope".to_owned()) }).await.map(drop),
    ];
    for (at, answer) in answers.iter().enumerate() {
        assert_eq!(failure(answer.as_ref().unwrap_err()), refusal, "{at}");
    }
    // The row's own checks are evaluated over it, and a NULL is asked of its domain.
    let long = app::Email::new(settings, format!("{}@", "x".repeat(30))).unwrap();
    let given = |text: &str| app::Given::new(text.to_owned());
    let answer = q::put_strict(client, &q::PutStrictParams { e: long, g: given("y") }).await.unwrap_err();
    let row = ("23514".to_owned(), "new row for relation \\"strict\\" violates check constraint \\"e_or_g\\"".to_owned());
    assert_eq!(failure(&answer), ("unsent", row));
    let answer = q::put_again(client, &q::PutAgainParams { v: None }).await.unwrap_err();
    assert_eq!(failure(&answer), ("unsent", ("23502".to_owned(), "domain app.still_given does not allow null values".to_owned())));
    // What is asked of a value or a row by name lists the domain's checks all the same.
    let input = app::StrictCheckInput { e: CheckValue::Value(bad.clone()), g: CheckValue::Value(given("x")) };
    let listed: Vec<_> = input.evaluate(settings).into_iter().filter(|check| check.column.is_none()).map(|check| (check.constraint, check.result)).collect();
    assert_eq!(listed, [("base_ck", Ok(Some(false))), ("e_or_g", Ok(Some(true)))]);
    assert_eq!(bad.validate_checks(settings).unwrap_err().sqlstate(), "23514");
    assert_eq!(bad.evaluate_checks(settings).len(), 1);
}

async fn leaves_a_value_cast_to_the_domain_to_the_server(client: &Db) {
    let settings = client.settings();
    let text = |text: &str| Some(text.to_owned());
    let list = |texts: &[&str]| Some(PgArray::<String, 1>::text(settings, texts.iter().map(|item| text(item)).collect()).unwrap());
    let by_server = |constraint: &str| ("sent", violated("app.email", constraint));
    let email = async |v: &str| q::cast_email(client, &q::CastEmailParams { v: text(v) }).await.map(|row| row.unwrap().v.unwrap());
    assert_eq!(email("a@x").await.unwrap(), "a@x");
    assert_eq!(failure(&email("nope").await.unwrap_err()), by_server("base_ck"));
    let asked = async |v: &str| q::cast_asked(client, &q::CastAskedParams { v: text(v) }).await.map(|row| row.unwrap().v.unwrap());
    assert_eq!(asked("ok").await.unwrap(), "ok");
    assert_eq!(failure(&asked("bad").await.unwrap_err()).1, violated("app.asked", "a_ck"));
    assert_eq!(failure(&asked("no").await.unwrap_err()).1, violated("app.asked", "b_ck"));
    let listed = async |v: &[&str]| q::cast_list(client, &q::CastListParams { v: list(v) }).await.map(|row| row.unwrap().v.unwrap().to_string());
    assert_eq!(listed(&["a@x", "b@x"]).await.unwrap(), "{a@x,b@x}");
    assert_eq!(failure(&listed(&["a@x", "nope"]).await.unwrap_err()), by_server("base_ck"));
    let contact = async |v: &str| q::cast_contact(client, &q::CastContactParams { v: text(v) }).await.map(|row| row.unwrap().v);
    let made = app::Contact::new(settings, app::ContactFields { id: Some(1), e: Some(of(settings, "a@x")) }).unwrap();
    assert_eq!(contact("a@x").await.unwrap(), made);
    assert_eq!(failure(&contact("nope").await.unwrap_err()), by_server("base_ck"));
    let guarded = async |e: &str, a: &str| {
        let sent = q::put_guarded(client, &q::PutGuardedParams { e: text(e), a: text(a) }).await;
        sent.map(|row| row.unwrap().v.unwrap()).map_err(|error| failure(&error).1)
    };
    let long = format!("{}@", "x".repeat(30));
    assert_eq!(guarded("a@x", "fine").await.unwrap(), "a@x");
    assert_eq!(guarded("nope", "fine").await.unwrap_err(), violated("app.email", "base_ck"));
    assert_eq!(guarded("a@x", "bad").await.unwrap_err(), violated("app.asked", "a_ck"));
    assert_eq!(guarded(&long, "fine").await.unwrap_err().1, "new row for relation \\"guarded\\" violates check constraint \\"e_short\\"");
    // The server answers for the domain before the table's checks, of which this row fails one.
    assert_eq!(guarded(&long, "bad").await.unwrap_err(), violated("app.asked", "a_ck"));
    // An explicit cast cuts what the constructor refuses, as a parameter of the domain is.
    let cut: app::Code = unmade(client, "'abcd'::text::app.code").await;
    assert_eq!((cut.as_str(), refused(app::Code::new(settings, "abcd".to_owned())).0.as_str()), ("abc", "22001"));
}

async fn keeps_a_value_in_a_container(client: &Db) {
    let settings = client.settings();
    let email = |text: &str| Some(app::Email::new(settings, text.to_owned()).unwrap());
    let list = PgArray::<app::Email, 1>::text(settings, vec![email("b@x"), None, email("a@x")]).unwrap();
    let back = q::put_list(client, &q::PutListParams { v: Some(list.clone()) }).await.unwrap().unwrap().v.unwrap();
    assert_eq!((back.to_string().as_str(), back.is_identical(&list)), ("{b@x,NULL,a@x}", true));
    let few = app::Emails::new(settings, PgArray::<app::Email, 1>::text(settings, vec![email("b@x")]).unwrap()).unwrap();
    let back = q::put_emails(client, &q::PutEmailsParams { v: Some(few.clone()) }).await.unwrap().unwrap().v.unwrap();
    assert_eq!((back.to_string().as_str(), back.is_identical(&few), back.to_list().len()), ("{b@x}", true, 1));
    // A column of the domain gives a value of it, on which no check is evaluated.
    let written = "INSERT INTO app.lists (id, emails) VALUES (3, '{c@x}'); INSERT INTO app.t_app_email VALUES (4, 'c@x')";
    client.batch_execute(written).await.unwrap();
    let read: app::Emails = q::get_emails(client, &q::GetEmailsParams { id: Some(3) }).await.unwrap().unwrap().emails.unwrap();
    assert_eq!(read.to_string(), "{c@x}");
    let read = q::of_email(client, &q::OfEmailParams { v: Some("c@x".to_owned()) }).await.unwrap();
    assert_eq!(read.iter().map(|row| (row.id, row.v.as_str())).collect::<Vec<_>>(), [(4, "c@x")]);
    assert_eq!(refused(app::Emails::new(settings, list)), violated("app.emails", "emails_check"));
    // Text is read through the whole constructor, of an element and of a field too.
    assert_eq!(refused(PgArray::<app::Email, 1>::parse(settings, "{a@x,nope}")), violated("app.email", "base_ck"));
    assert_eq!(refused(app::Contact::parse(settings, "(1,nope)")), violated("app.email", "base_ck"));
    assert_eq!(refused(PgArray::<app::PresentLast, 1>::text(settings, vec![None])).0, "23502");
    // An array says no text type of its own, so the domain cuts its names.
    let long = PgArray::<String, 1>::text(settings, vec![Some("é".repeat(40))]).unwrap();
    assert_eq!(app::Names::new(settings, long).unwrap().to_string(), format!("{{{}}}", "é".repeat(31)));
}

fn compares_as_the_type_beneath(settings: &Settings) {
    let amt = |text: &str| app::Amt::new(text.parse().unwrap()).unwrap();
    assert!(amt("1.0") == amt("1.00") && amt("1") < amt("2") && !amt("1.0").is_identical(&amt("2")));
    assert_eq!(amt("1.0").key(), amt("1.00").key());
    // A value reaches what the type beneath has, and is compared with one of it there.
    let email = app::Email::new(settings, "a@corp.example".to_owned()).unwrap();
    let text = "a@corp.example".to_owned();
    assert!(*email == "a@corp.example" && *email == text && email.as_str() == "a@corp.example");
    assert_eq!((email.len(), email.split('@').next(), &email[..2]), (14, Some("a"), "a@"));
    let takes_text = |text: &str| text.len();
    assert_eq!(takes_text(&email), 14);
    let work = app::WorkEmail::new(settings, email.clone().into_base()).unwrap();
    assert!(*work == email && work.starts_with('a') && work.clone().into_base() == email);
    assert_eq!(app::LeadEmail::new(settings, "lead@corp.example".to_owned()).unwrap().into_base().into_base().into_base(), "lead@corp.example");
    // A map keyed by the domain is asked for a string, as its hash and its order are the string's.
    let ages = HashMap::from([(work.clone(), 1)]);
    let ordered = std::collections::BTreeMap::from([(work.clone(), 1)]);
    assert_eq!((ages.get("a@corp.example"), ordered.get("a@corp.example"), ages.get("b")), (Some(&1), Some(&1), None));
    let lent: &str = work.borrow();
    assert_eq!((lent, work.to_string().as_str(), serde_json::to_value(&work).unwrap()), ("a@corp.example", "a@corp.example", "a@corp.example".into()));
    // An order under a collation is the containers', which have the one the domain declares.
    let unknown = &Settings { default_collation: None, default_ctype: None, ..settings.clone() };
    let slugs = |text: &str| PgArray::<app::Slug, 1>::text(unknown, vec![Some(app::Slug::new(settings, text.to_owned()).unwrap())]).unwrap();
    assert!(slugs("b") < slugs("é"));
    let words = |text: &str| PgArray::<String, 1>::text(unknown, vec![Some(text.to_owned())]).unwrap();
    assert!(unanswered(|| words("a") < words("B")).contains("defaultCollation"));
    assert!(app::Slugs::new(words("a")) > app::Slugs::new(words("B")));
    assert!(app::MoreSlugs::new(settings, words("a")).unwrap() > app::MoreSlugs::new(settings, words("B")).unwrap());
    let usernames = |text: &str| PgArray::<app::Username, 1>::text(unknown, vec![Some(app::Username::new(text.to_owned()))]).unwrap();
    assert!(unanswered(|| usernames("a") < usernames("B")).contains("defaultCollation"));
    assert!(app::Slug::new(settings, "b".to_owned()).unwrap().compare_element(&app::Slug::new(settings, "c".to_owned()).unwrap(), None).is_lt());
    // An enum, a composite, a range and a domain of a few literals, each beneath a domain.
    let hi = |level| app::Hi::new(level).unwrap();
    assert!(hi(app::Level::Mid) < hi(app::Level::High) && *hi(app::Level::Mid) == app::Level::Mid);
    assert_eq!(refused(app::Hi::new(app::Level::Low)), violated("app.hi", "hi_check"));
    let place = app::Place::new(settings, app::Pair::new(settings, app::PairFields { a: Some(1), b: None }).unwrap()).unwrap();
    assert_eq!((place.a(), place.b()), (Some(&1), None));
    let row = |a| app::WholeRow::new(settings, app::row_types::Plain::new(settings, app::row_types::PlainFields { a, b: None }).unwrap());
    assert_eq!((row(Some(1)).unwrap().a(), refused(row(Some(0)))), (Some(&1), violated("app.whole_row", "whole_row_check")));
    let span: app::Lengths = of(settings, "[1,5)");
    assert_eq!((span.to_string().as_str(), span.is_empty()), ("[1,5)", false));
    assert_eq!(refused(app::Lengths::new("[1,200)".parse().unwrap())), violated("app.lengths", "lengths_check"));
    let closed = app::ReallyClosed::new(settings, app::Closed::Closed).unwrap();
    let copied = closed;
    assert_eq!((copied.value(), copied == closed), ("closed", true));
    assert_eq!(refused(app::ReallyClosed::new(settings, app::Closed::Open)), violated("app.really_closed", "really_closed_check"));
    // A function of the domain's type is before one of the type beneath, which is reached through the value.
    let shadowed = app::Shadowed::new(app::Shadows::new(app::ShadowsFields { into_base: Some(1), evaluate_checks: Some(2), len: Some(3) })).unwrap();
    assert_eq!(((*shadowed).into_base(), (*shadowed).evaluate_checks(), shadowed.len()), (Some(&1), Some(&2), Some(&3)));
    assert_eq!(shadowed.evaluate_checks(settings).len(), 1);
    assert_eq!(shadowed.into_base().len(), Some(&3));
}

fn tells_by_the_order_of_the_server(settings: &Settings) {
    let none = &Settings::default();
    let at = |text: &str| text.parse::<Timestamptz>().unwrap();
    // The hour of a time needs the session's zone, and a refusal the server meets before it is its answer.
    for text in ["2020-01-01T10:10:00Z", "1990-01-01T10:10:00Z", "2040-01-01T10:10:00Z"] {
        let message = unanswered(|| app::EarlyLast::new(none, at(text)));
        assert!(message.contains("the check \\"a_ck\\" of app.early_last is unanswered") && message.contains("timeZone"), "{message}");
    }
    assert_eq!(refused(app::Finite::new(none, at("infinity"))), violated("app.finite", "a_ck"));
    assert!(unanswered(|| app::Finite::new(none, at("2020-01-01T10:10:00Z"))).contains("the check \\"b_ck\\" of app.finite"));
    // Nor is a modifier always decided.
    assert!(unanswered(|| app::Code::new(none, "ééé".to_owned())).contains("waits on serverEncoding"));
    assert!(unanswered(|| app::SubCode::new(none, "ééé".to_owned())).contains("waits on serverEncoding"));
    assert_eq!(app::Code::new(none, "abc  ".to_owned()).unwrap().as_str(), "abc");
    assert!(unanswered(|| app::PlainLabel::new(none, "a".to_owned())).contains("waits on serverEncoding"));
    let encoded = &Settings { server_encoding: Some(ServerEncoding::Utf8), ..Settings::default() };
    assert!(unanswered(|| app::PlainLabel::new(encoded, "a".repeat(80))).contains("waits on maxIdentifierBytes"));
    // A text read as a value of the domain passes the same.
    assert!(unanswered(|| app::EarlyLast::parse_element(none, "2040-01-01T10:10:00Z")).contains("a_ck"));
    for read in [
        unanswered(|| app::Asked::parse_element(settings, "no").map(drop)),
        unanswered(|| app::OnlyAsked::parse_element(settings, "no").map(drop)),
    ] {
        assert!(read.contains("the check \\"") && read.contains("is unanswered"), "{read}");
    }
    // The server fails planning a check before it reads the value, so whatever that is.
    let division = ("22012".to_owned(), "division by zero".to_owned());
    assert_eq!(refused(app::Planned::new(settings, "too long".to_owned())), division);
    assert_eq!(refused(app::PlannedCount::parse_element(settings, "no number")), division);
    // The name in a message is the server's to quote, which a constructor without settings does not know.
    let quoting = &Settings { quote_all_identifiers: Some(pgsid::QuoteAllIdentifiers::new(true)), ..settings.clone() };
    assert_eq!(refused(app::Email::new(quoting, "nope".to_owned())), violated("\\"app\\".\\"email\\"", "base_ck"));
    assert_eq!(refused(app::Positive::new(0)), violated("app.positive", "positive_check"));
    // A setting that a check does not turn on is not asked for.
    let bare = &Settings { server_encoding: Some(ServerEncoding::Utf8), default_collation: Some(DefaultCollation::C), max_identifier_bytes: Some(MaxIdentifierBytes::new(63).unwrap()), ..Settings::default() };
    assert_eq!(app::Label::new(bare, "é".repeat(40)).unwrap().as_str(), "é".repeat(31));
}

fn has_the_traits_of_the_type_beneath() {
    fn copied<T: Copy>() {}
    fn whole<T: Eq + std::hash::Hash + Ord>() {}
    fn shown<T: std::fmt::Display + serde::Serialize>() {}
    copied::<app::Positive>();
    copied::<app::Hi>();
    copied::<app::EarlyFirst>();
    copied::<every::MoreOfBox>();
    whole::<every::MoreOfNumeric>();
    whole::<every::OfInt4List>();
    whole::<every::OfTstzmultirange>();
    whole::<app::Place>();
    shown::<app::Doc>();
    shown::<every::OfXml>();
    let ratio = every::MoreOfFloat8::new(0.5);
    assert!(ratio < every::MoreOfFloat8::new(1.5) && **ratio + 1.0 == 1.5 && ratio.sqrt() > 0.0);
    assert!(every::OfOid::new(pgsid::Oid::new(1)) == every::OfOid::new(pgsid::Oid::new(1)));
    assert_eq!(every::OfBytea::new(vec![1, 2]).len(), 2);
    let near = other::Near::new(&Settings { server_encoding: Some(ServerEncoding::Utf8), ..Settings::default() }, "far@corp.example".to_owned());
    assert_eq!(refused(near), violated("other.near", "near_check"));
    let numeric: Numeric = every::OfNumeric::new("1.50".parse().unwrap()).into_base();
    assert_eq!(numeric.to_string(), "1.50");
}

async fn checks_the_parameter_of_an_expression(client: &Db) {
    let settings = client.settings();
    let length = |v| expressions::held::length_of_email(settings, &expressions::held::LengthOfEmailParams { v: Some(v) });
    assert_eq!(length(app::Email::new(settings, "a@b.c".to_owned()).unwrap()).unwrap(), Some(5));
    match length(unmade(client, "'nope'::text").await) {
        Err(pgsid::ExpressionError::Sql(error)) => assert_eq!(parts(&error), violated("app.email", "base_ck")),
        answer => panic!("{answer:?}"),
    }
    // One of its checks is the server's to decide, so nothing is answered, whatever the others tell.
    for v in ["'ab'::text", "'no'::text"] {
        let params = expressions::held::LengthOfAskedParams { v: Some(unmade(client, v).await) };
        assert!(unanswered(|| expressions::held::length_of_asked(settings, &params)).contains("unanswered"));
    }
}

const REACHED: [&str; 1] = ["app.given_again"];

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
    for database in ["utf8", "latin1", "sql_ascii"] {
        let undecided = answers_as_the_server_does(&connect(database).await, &cases(database)).await;
        println!("{}", serde_json::to_string(&undecided).unwrap());
    }
    let client = &connect("utf8").await;
    answers_a_null_as_the_server_does(client, &cases("utf8")).await;
    checks_no_value_again(client).await;
    leaves_a_value_cast_to_the_domain_to_the_server(client).await;
    keeps_a_value_in_a_container(client).await;
    compares_as_the_type_beneath(client.settings());
    tells_by_the_order_of_the_server(client.settings());
    has_the_traits_of_the_type_beneath();
    checks_the_parameter_of_an_expression(client).await;
    println!("domains hold");
}
`

// What the compiler refuses of a program, by the code of its error.
const mistakes: Readonly<Record<string, readonly [string, string]>> = {
  'a text for a value of the domain': ['E0308', 'let _: app::Email = String::new();'],
  'a value of the type beneath': [
    'E0308',
    'let _ = takes(app::Email::new(settings, String::new()).unwrap());',
  ],
  'a value of one of the same name': [
    'E0308',
    'let _: app::Email = other::Email::new(settings, String::new()).unwrap();',
  ],
  'the private field': ['E0603', 'let _ = app::Email(String::new());'],
  'a field that is read': ['E0616', 'let _ = app::Email::new(settings, String::new()).unwrap().0;'],
  'a change of the value': [
    'E0596',
    "let mut email = app::Email::new(settings, String::new()).unwrap(); email.push('x');",
  ],
  'a text without the settings': ['E0061', 'let _ = app::Email::new(String::new());'],
  'a constructor of a domain left to the server': [
    'E0599',
    'let _ = app::Asked::new(settings, String::new());',
  ],
  'a comparison of a type without one': [
    'E0369',
    'let a = every::OfPoint::new(pgsid::Point::new(0.0, 0.0)); let _ = a == a;',
  ],
  'an order of a type without one': [
    'E0369',
    'let a = every::OfOid::new(pgsid::Oid::new(1)); let _ = a < a;',
  ],
  'an element that no constructor made': [
    'E0308',
    'let _ = pgsid::PgArray::<app::Email, 1>::text(settings, vec![Some(String::new())]);',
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

describe.skipIf(!serverUrl || !cargoAvailable)('domains in Rust', () => {
  let root: string
  let reported: readonly object[]
  const forms = new Map<string, Form>()
  const run = (...args: string[]): Promise<{ stdout: string; stderr: string; failed: boolean }> =>
    promisify(execFile)(cargo, args, {
      cwd: root,
      env: {
        ...process.env,
        CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target'),
        ...Object.fromEntries(
          encodings.map((name) => [`PGSID_DOMAINS_${name.toUpperCase()}`, urlOf(name)]),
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
    root = await mkdtemp(join(tmpdir(), 'pgsid-rust-domains-'))
    for (const encoding of encodings) {
      await over((client) =>
        client.query(
          `CREATE DATABASE ${database(encoding)} ENCODING '${encoding}' LOCALE 'C' TEMPLATE template0`,
        ),
      )
      await over((client) => client.query(schema), encoding)
    }
    await writeRustCrate(root, 'pgsid-rust-domains')
    await mkdir(join(root, 'queries'))
    await mkdir(join(root, 'expressions'))
    await writeFile(join(root, 'schema.sql'), schema)
    await writeFile(join(root, 'queries/held.sql'), queries)
    await writeFile(join(root, 'expressions/held.sql'), expressions)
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
    const built = await buildProject({ baseDirectory: root })
    reported = built.state.diagnostics.map(({ diagnostic }) => diagnostic)
    for (const module of ['app', 'other']) {
      const source = await readFile(join(root, `src/db/${module}.rs`), 'utf8')
      for (const [, name, body] of source.matchAll(
        /^\/\/\/ The domain [^\n]*\n(?:#[^\n]*\n)*pub struct (\w+)\(.*?^impl \1 \{\n(.*?)^\}/gmsu,
      )) {
        const given = /pub fn new\((settings: [^,]*, )?value: [^)]*\) -> (.*) \{/u.exec(body!)
        forms.set(
          `${module}::${name!}`,
          !given
            ? 'none'
            : given[2] === 'Self'
              ? 'value'
              : given[1]
                ? 'settings and value, may refuse'
                : 'value, may refuse',
        )
      }
    }
    await writeFile(join(root, 'src', 'main.rs'), main(forms))
  }, 300_000)
  afterAll(async () => {
    for (const encoding of encodings)
      await over((client) =>
        client.query(`DROP DATABASE IF EXISTS ${database(encoding)} WITH (FORCE)`),
      )
    if (root) await rm(root, { recursive: true, force: true })
  })

  it('has a constructor for each domain but one with a check left out, which it reports', () => {
    const having = (form: Form) => names.filter((name) => forms.get(rustType(name)) === form)
    expect(having('none')).toEqual(['app.asked', 'app.only_asked'])
    expect(having('value')).toEqual([
      'app.username',
      'app.given',
      'app.given_again',
      'app.count',
      'app.weight',
      'app.ref',
    ])
    expect(having('value, may refuse')).toEqual([
      'app.amt',
      'app.exact',
      'app.positive',
      'app.ordered',
      'app.d1',
      'app.d2',
      'app.big',
      'app.hi',
      'app.few',
      'app.span',
      'app.milli',
      'app.planned_count',
      'app.ratio',
    ])
    expect(names.filter((name) => !forms.has(rustType(name)))).toEqual([])
    const left = (name: string, check: string) => ({
      code: 'unchecked-domain',
      severity: 'info',
      queryId: '<schema>',
      message: `Domain app.${name} has no constructor, since its check "${check}" is left to the server: only the database or the session decides it. A query can make its value by a cast, such as $1::text::app.${name}`,
    })
    expect(reported).toEqual([left('asked', 'a_ck'), left('only_asked', 'only_asked_check')])
  })

  it('makes, refuses, sends and compares as the server does', async () => {
    for (const encoding of encodings) {
      const cases = await over(async (client) => {
        await client.query("SET TimeZone = 'Europe/Rome'")
        const found: Partial<Record<DomainName, unknown>> = {}
        for (const name of names) {
          const { texts } = domainCases[name]
          const answers = []
          for (const text of texts) answers.push(await domainAnswer(client, name, text))
          found[name] = { texts, answers, null: await domainAnswer(client, name, null) }
        }
        return found
      }, encoding)
      await writeFile(join(root, `${encoding.toLowerCase()}.json`), JSON.stringify(cases))
    }
    const result = await run('run', '--offline', '--quiet')
    if (result.failed) throw new Error(`Rust run failed:\n${result.stdout}\n${result.stderr}`)
    const [utf8, ...others] = result.stdout.split('\n').slice(0, 3)
    // Nothing but a text whose encoding the checks do not read is undecided under a session's settings.
    expect(JSON.parse(utf8!)).toEqual([])
    for (const other of others) {
      const undecided = JSON.parse(other) as string[]
      expect(undecided).toContain(
        `app.short é | pgsid: the check "a_ck" of app.short is unanswered: The evaluator does not read the value given for value.`,
      )
      for (const item of undecided)
        expect(item).toMatch(/^[^|]*é[^|]* \| pgsid: .* is unanswered: /u)
    }
    expect(result.stdout).toContain('domains hold')
    expect(result.stderr).toBe('')
    if (spawnSync(cargo, ['clippy', '--version'], { encoding: 'utf8' }).status === 0)
      expect(await run('clippy', '--offline', '--quiet')).toMatchObject({
        stderr: '',
        failed: false,
      })
  }, 1_000_000)

  it('lets the compiler refuse what no value of a domain is', async () => {
    await mkdir(join(root, 'examples'))
    const program = (body: string) => `#![allow(unused)]
#[path = "../src/db/mod.rs"]
mod db;
use db::{app, every, other};
use pgsid::Settings;
fn takes(_: app::WorkEmail) {}
fn used(settings: &Settings) {
    ${body}
}
fn main() {}
`
    const written = Object.values(mistakes).map(([, body], index) => [`mistake${index}`, body])
    const right = 'let _ = takes(app::WorkEmail::new(settings, String::new()).unwrap());'
    for (const [name, body] of [...written, ['right', right]])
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
