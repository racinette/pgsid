import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { must } from '../../packages/runtime/src/pg/must.js'
import { buildProject } from '../../src/project-runtime.js'
import { servePglite } from '../support/pglite-server.js'
import { writeGoModule } from '../support/go-module.js'
import { rustDecoded, writeRustCrate } from '../support/rust-crate.js'
import { strictestDiagnostics } from '../support/strictest-typescript.js'
import { buildTypescriptRuntime, typescriptRuntimeModule } from '../support/typescript-runtime.js'
import { goAlike } from '../support/go-arrays.js'
import { arraysOf, listsOf } from '../support/typescript-arrays.js'
import { connected } from '../support/connected.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'

// A type whose every value is made from its text alone, whatever the session's settings: `name` is
// the SQL type and the TypeScript constructor that reads a text, unless `parse` names that, and
// `type` the name of its Go and Rust types.
export type TextValueType = {
  readonly name: string
  // The type as a query names it, where its name alone means it with a length.
  readonly sql?: string
  readonly module: string
  readonly type: string
  readonly parse?: string
  readonly texts: readonly string[]
  // The texts of values equal texts share a key by: the server's text of the value cast to it.
  readonly keyedAs?: string
}
export type TextValueFamily = {
  readonly name: string
  readonly types: readonly TextValueType[]
  // Creates the table `held`, whose first column is `n int PRIMARY KEY` and whose others are nullable.
  readonly schema: string
  // The other columns, and a value of each in the languages, for a row that is written and read.
  readonly columns: Readonly<
    Record<
      string,
      {
        typescript: (pg: TextValueModule) => unknown
        go: string
        rust: string
        // The type of the domain a column has, as Go and Rust name it.
        domain?: string
      }
    >
  >
  // Values one column at a time that the server, and the generated code before it, judges.
  readonly judged: readonly (readonly [column: string, type: string, text: string])[]
  // A row's lines in a TypeScript program no compiler takes, each with why.
  readonly mistaken: readonly (readonly [reason: string, line: string])[]
  // Whether Go compares two values by its own operator.
  readonly comparable: boolean
  // Set where the server gives the types no equality and no order that is the values' own: values
  // are then identical exactly where the server writes both by one text.
  readonly identical?: true
  // What takes each payload to the evaluator in the generated TypeScript, and what its adapter
  // would read a text with.
  readonly adapters: Readonly<Record<string, string>>
}
type Value = {
  toString(): string
  key(): string
  toJSON(): string
  equals(other: unknown): boolean
  isIdentical(other: unknown): boolean
  compare(other: unknown): number
}
type Made = { ok: true; value: Value } | { ok: false; error: { code: string; message: string } }
export type TextValueModule = Record<string, (text: string) => Made>

type Expected = { text: string; canonical: string; key: string }
type Refused = { text: string; code: string; message: string }
type Oracle = {
  type: TextValueType
  accepted: Expected[]
  refused: Refused[]
  // One sign for each pair of accepted texts, row by row: that of their order, or whether they are
  // identical.
  order: string
}
type Failure = { code?: string; constraint?: string; message?: string }
type Result = { ok: true; value?: unknown } | { ok: false; error: Failure }

const sqlName = (type: TextValueType): string => type.sql ?? type.name
// Whether the value sent is the one the server reads the text as.
const sameValue = (family: TextValueFamily, type: TextValueType): string => {
  const values = [`$1::${sqlName(type)}`, `$2::text::${sqlName(type)}`]
  return values.map((value) => (family.identical ? `(${value})::text` : value)).join(' = ')
}
const pascal = (name: string) =>
  name.replace(/(?:^|_)([a-z])/gu, (_, letter: string) => letter.toUpperCase())
const quoted = (text: string) => JSON.stringify(text)
// Rust reads no escape JSON writes a control character by.
const rustQuoted = (text: string) =>
  `"${[...text].map((letter) => (/[\w .:/-]/u.test(letter) ? letter : `\\u{${letter.codePointAt(0)!.toString(16)}}`)).join('')}"`

async function oracleOf(db: PGlite, type: TextValueType, identical: boolean): Promise<Oracle> {
  const accepted: Expected[] = []
  const refused: Refused[] = []
  for (const text of type.texts)
    try {
      const { rows } = await db.query<{ canonical: string; key: string }>(
        `SELECT format('%s', v) AS canonical, format('%s', v::${type.keyedAs ?? sqlName(type)}) AS key
          FROM (SELECT $1::${sqlName(type)} AS v) AS made`,
        [text],
      )
      accepted.push({ text, ...rows[0]! })
    } catch (error) {
      const { code, message } = error as { code: string; message: string }
      refused.push({ text, code, message })
    }
  if (identical)
    return {
      type,
      accepted,
      refused,
      order: accepted
        .flatMap((a) => accepted.map((b) => (a.canonical === b.canonical ? '=' : '!')))
        .join(''),
    }
  const { rows } = await db.query<{ signs: string }>(
    `SELECT string_agg(CASE WHEN a.v = b.v THEN '=' WHEN a.v < b.v THEN '<' ELSE '>' END, ''
        ORDER BY a.i, b.i) AS signs
      FROM unnest($1::${sqlName(type)}[]) WITH ORDINALITY AS a(v, i),
        unnest($1::${sqlName(type)}[]) WITH ORDINALITY AS b(v, i)`,
    [accepted.map(({ text }) => text)],
  )
  return { type, accepted, refused, order: rows[0]!.signs }
}

const goSource = (family: TextValueFamily, oracles: readonly Oracle[]): string => {
  const module = `example.com/pgsid-${family.name}`
  const columns = Object.entries(family.columns)
  const { identical } = family
  return `package held

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"reflect"
	"testing"

	pgsidpgx "${module}/generated/go/queries/pgsid/pgx"
	public "${module}/generated/go/schema/public"
	"example.com/pgsidtest"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	pgsid "github.com/racinette/pgsid/go"
)

var _ public.Held

func some[T any](value T) pgsid.Null[T] { return pgsid.Null[T]{V: value, Valid: true} }

func connect(t *testing.T, ctx context.Context) (*pgx.Conn, *Queries) {
	conn, err := pgx.Connect(ctx, os.Getenv("PGSID_GO_TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close(ctx) })
	// Every connection reaches the one server session, which keeps the statements prepared before.
	if _, err := conn.Exec(ctx, "DEALLOCATE ALL"); err != nil {
		t.Fatal(err)
	}
	if err := pgsidpgx.RegisterTypes(ctx, conn); err != nil {
		t.Fatal(err)
	}
	connection, err := pgsid.Connect(ctx, conn, pgsid.Settings{})
	if err != nil {
		t.Fatal(err)
	}
	return conn, New(connection)
}

${goAlike}
func TestRoundTrip(t *testing.T) {
	ctx := context.Background()
	_, q := connect(t, ctx)
	rows := []InsertHeldParams{
		{N: 101, ${columns.map(([name, { go }]) => `${pascal(name)}: some(${go})`).join(', ')}},
		{N: 102},
	}
	for _, row := range rows {
		if err := q.InsertHeld(ctx, row); err != nil {
			t.Fatal(row.N, err)
		}
		back, err := q.GetHeld(ctx, GetHeldParams{N: some(row.N)})
		if err != nil {
			t.Fatal(row.N, err)
		}
		got, want := reflect.ValueOf(back), reflect.ValueOf(row)
		for index := range want.NumField() {
			name := want.Type().Field(index).Name
			if !alike(got.FieldByName(name).Interface(), want.Field(index).Interface()) {
				t.Errorf("%d: %s read back as %v", row.N, name, got.FieldByName(name))
			}
		}
	}
}

func refusal(err error) string {
	var refused *pgsid.SQLError
	if errors.As(err, &refused) {
		return refused.SQLState() + " " + refused.Message()
	}
	return "accepted"
}

${oracles
  .map(
    ({ type, accepted, refused, order }) => `func Test${type.type}Values(t *testing.T) {
	ctx := context.Background()
	conn, q := connect(t, ctx)
	var held []pgsid.${type.type}
	for _, c := range [][3]string{${accepted.map((row) => `{${quoted(row.text)}, ${quoted(row.canonical)}, ${quoted(row.key)}}`).join(', ')}} {
		value, err := pgsid.Parse${type.type}(c[0])
		if err != nil {
			t.Fatalf("%s: %v", c[0], err)
		}
		held = append(held, value)
		${identical ? 'if value.String() != c[1] {\n\t\t\tt.Errorf("%s is %s, not %s", c[0], value, c[1])' : 'if value.String() != c[1] || value.Key() != c[2] {\n\t\t\tt.Errorf("%s is %s with the key %s, not %s with %s", c[0], value, value.Key(), c[1], c[2])'}
		}
		var decoded pgsid.${type.type}
		encoded, err := json.Marshal(value)
		if err != nil || json.Unmarshal(encoded, &decoded) != nil || !decoded.${identical ? 'IsIdentical' : 'Equal'}(value) {
			t.Errorf("%s is %s in JSON, read as %v, %v", c[0], encoded, decoded, err)
		}
		// The two formats, each sent and read.
		back, err := q.Echo${type.type}(ctx, Echo${type.type}Params{V: some(value)})
		if err != nil || !back.V.Valid || back.V.V.String() != c[1] {
			t.Errorf("%s read back as %v, %v", c[0], back.V, err)
		}
		var read pgsid.${type.type}
		var same bool
		if err := conn.QueryRow(ctx, ${quoted(`SELECT $1::${sqlName(type)}, ${sameValue(family, type)}`)}, pgx.QueryExecModeSimpleProtocol, value, c[0]).Scan(&read, &same); err != nil || !same || read.String() != c[1] {
			t.Errorf("%s read as %v by the simple protocol, %v", c[0], read, err)
		}
	}
	for _, c := range [][2]string{${refused.map((row) => `{${quoted(row.text)}, ${quoted(`${row.code} ${row.message}`)}}`).join(', ')}} {
		if _, err := pgsid.Parse${type.type}(c[0]); refusal(err) != c[1] {
			t.Errorf("%q: %s, the server %s", c[0], refusal(err), c[1])
		}
	}
	order := ""
	for _, a := range held {
		for _, b := range held {
${
  identical
    ? '\t\t\tsign := map[bool]string{true: "=", false: "!"}[a.IsIdentical(b)]\n'
    : `			sign := map[int]string{-1: "<", 0: "=", 1: ">"}[a.Compare(b)]
			if a.Equal(b) != (sign == "=") {
				t.Errorf("%s and %s: equality and order differ", a, b)
			}
`
}			order += sign
		}
	}
	if order != ${quoted(order)} {
		t.Errorf("order %s, the server %s", order, ${quoted(order)})
	}
}
`,
  )
  .join('\n')}
func outcome(err error) string {
	var server *pgconn.PgError
	var violation *pgsid.CheckViolation
	switch {
	case err == nil:
		return "stored"
	case errors.As(err, &server):
		return server.Code + " " + server.ConstraintName
	case errors.As(err, &violation):
		return violation.SQLState() + " " + violation.Constraint()
	}
	var refused *pgsid.SQLError
	if errors.As(err, &refused) {
		return refused.SQLState() + " " + pgsidtest.Violated(refused)
	}
	return "unsent " + err.Error()
}

func TestJudged(t *testing.T) {
	ctx := context.Background()
	conn, q := connect(t, ctx)
${family.judged
  .map(
    ([column, type, text], index) => `	{
		value := pgsid.MustParse${type}(${quoted(text)})
		_, err := conn.Exec(ctx, "INSERT INTO held (n, ${column}) VALUES (${300 + index}, '${text}')")
		${family.columns[column]!.domain ? `made, refused := public.New${family.columns[column]!.domain}(value)` : 'made, refused := value, error(nil)'}
		if refused == nil {
			refused = q.InsertHeld(ctx, InsertHeldParams{N: ${200 + index}, ${pascal(column)}: some(made)})
		}
		if got, want := outcome(refused), outcome(err); got != want {
			t.Errorf("${column} ${text}: the generated code gives %q, the server %q", got, want)
		}
	}
`,
  )
  .join('')}}
`
}

// A judged value as Rust gives it; a value of a domain is one a server sent, since its constructor refuses some.
const judgedRust = (family: TextValueFamily, column: string, type: string, text: string) => {
  const value = `pgsid::${type}::parse(${rustQuoted(text)}).unwrap()`
  return family.columns[column]!.domain
    ? `unchecked(postgres_types::Type::${type.toUpperCase()}, ${value})`
    : value
}

const rustSource = (family: TextValueFamily, oracles: readonly Oracle[]): string => {
  const names = Object.keys(family.columns)
  const { identical } = family
  const differs = identical
    ? (left: string, right: string) => `!${left}.is_identical(&${right})`
    : (left: string, right: string) => `${left} != ${right}`
  return `#![allow(unused_imports, unused_parens)]
mod db;

use db::pgsid::*;
use db::public::*;
use std::cmp::Ordering;
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};

const COLUMNS: &str = "${['n', ...names].join(', ')}";

${rustDecoded}
fn code(result: &Result<u64, tokio_postgres::Error>) -> Option<String> {
    result.as_ref().err().map(|error| error.code().unwrap_or_else(|| panic!("{error}")).code().to_owned())
}

fn bare(n: i32) -> Held {
    Held { n, ${names.map((name) => `${name}: None`).join(', ')} }
}

async fn insert(client: &tokio_postgres::Client, row: &Held) -> Result<u64, tokio_postgres::Error> {
    client
        .execute(
            &format!("INSERT INTO held ({COLUMNS}) VALUES (${['n', ...names].map((_, index) => `$${index + 1}`).join(', ')})"),
            &[${['n', ...names].map((name) => `&row.${name}`).join(', ')}],
        )
        .await
}

fn evaluated(row: &Held) -> Option<String> {
    validate_checks("held", HeldCheckInput::from(row).evaluate(&pgsid::Settings::default())).err().map(|error| error.sqlstate().to_owned())
}

fn hash<T: Hash>(value: &T) -> u64 {
    let mut hasher = DefaultHasher::new();
    value.hash(&mut hasher);
    hasher.finish()
}

#[tokio::main]
async fn main() {
    let url = std::env::var("PGSID_RUST_TEST_DATABASE_URL").unwrap();
    let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls).await.unwrap();
    tokio::spawn(async move { connection.await.unwrap() });
    let mut failures = 0;
    let full = Held {
        n: 501,
${Object.entries(family.columns)
  .map(([name, { rust }]) => `        ${name}: Some(${rust}),\n`)
  .join('')}    };
    for row in [full, bare(502)] {
        insert(&client, &row).await.unwrap();
        let back = client.query_one(&format!("SELECT {COLUMNS} FROM held WHERE n = $1"), &[&row.n]).await.unwrap();
        let back = Held::from_row(&back).unwrap();
        if ${identical ? 'format!("{back:?}") != format!("{row:?}")' : 'back != row'} {
            eprintln!("{row:?} read back as {back:?}");
            failures += 1;
        }
    }
${oracles
  .map(
    ({ type, accepted, refused, order }) => `    {
        let mut held = Vec::new();
        for (text, canonical, key) in [${accepted.map((row) => `(${rustQuoted(row.text)}, ${rustQuoted(row.canonical)}, ${rustQuoted(row.key)})`).join(', ')}] {
            let value = pgsid::${type.type}::parse(text).unwrap();
            let row = client.query_one(${quoted(`SELECT $1::${sqlName(type)}, ${sameValue(family, type)}`)}, &[&value, &text]).await.unwrap();
            let json = serde_json::to_string(&value).unwrap();
            let shown = value.to_string();
            let keyed = ${identical ? 'key.to_owned()' : 'value.key()'};
            if (shown.as_str(), keyed.as_str()) != (canonical, key)
                || ${differs(`row.get::<_, pgsid::${type.type}>(0)`, 'value')}
                || !row.get::<_, bool>(1)
                || json != format!("\\"{canonical}\\"")
                || ${differs(`serde_json::from_str::<pgsid::${type.type}>(&json).unwrap()`, 'value')}
            {
                eprintln!("${type.name} {text} is {value} with the key {keyed}, {json} in JSON, and sent as {row:?}");
                failures += 1;
            }
            held.push(value);
        }
        for (text, code, message) in [${refused.map((row) => `(${rustQuoted(row.text)}, ${rustQuoted(row.code)}, ${rustQuoted(row.message)})`).join(', ')}] {
            let read = pgsid::${type.type}::parse(text);
            if !read.as_ref().is_err_and(|error| (error.code(), error.message()) == (code, message)) {
                eprintln!("${type.name} {text:?}: {read:?}, the server {code} {message}");
                failures += 1;
            }
        }
        let mut order = String::new();
        for a in &held {
            for b in &held {
${
  identical
    ? "                order.push(if a.is_identical(b) { '=' } else { '!' });\n"
    : `                let sign = a.cmp(b);
                if (a == b) != sign.is_eq() || a == b && hash(a) != hash(b) {
                    eprintln!("${type.name} {a} and {b}: equality, order and hash differ");
                    failures += 1;
                }
                order.push(match sign { Ordering::Less => '<', Ordering::Equal => '=', Ordering::Greater => '>' });
`
}            }
        }
        if order != ${quoted(order)} {
            eprintln!("${type.name} order {order}");
            failures += 1;
        }
    }
`,
  )
  .join('')}${family.judged
    .map(
      ([column, type, text], index) => `    {
        let mut row = bare(${600 + index});
        row.${column} = Some(${judgedRust(family, column, type, text)});
        let (local, stored) = (evaluated(&row), insert(&client, &row).await);
        if local != code(&stored) {
            eprintln!("${column} ${text.replace(/[{}]/gu, '$&$&')}: evaluated {local:?}, the server answered {stored:?}");
            failures += 1;
        }
    }
`,
    )
    .join('')}    if failures > 0 {
        std::process::exit(1);
    }
    println!("ok");
}
`
}

const goBinary = process.env['PGSID_GO_BINARY'] ?? 'go'
const goAvailable = spawnSync(goBinary, ['version'], { encoding: 'utf8' }).status === 0
const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const cargoAvailable = spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status === 0

// The values of a family in generated code against the server, in the three targets: each text is
// read as the server reads it, or refused with its SQLSTATE and message; a value prints, compares
// and keys as the server says; it is written and read back alone and in every container; and the
// CHECKs over it decide as the server does, reading its payload with no text between.
export function textValueSuite(family: TextValueFamily): void {
  let root: string
  let db: PGlite
  let server: Awaited<ReturnType<typeof servePglite>>
  let oracles: Oracle[]
  const columns = Object.keys(family.columns)
  const queries = [
    `-- name: InsertHeld :exec\nINSERT INTO held (n, ${columns.join(', ')}) VALUES (@n, ${columns.map((name) => `@${name}`).join(', ')});`,
    `-- name: GetHeld :one\nSELECT n, ${columns.join(', ')} FROM held WHERE n = @n;`,
    ...family.types.map(
      (type) => `-- name: Echo${type.type} :one\nSELECT @v::${sqlName(type)} AS v;`,
    ),
  ].join('\n')

  beforeAll(async () => {
    buildTypescriptRuntime()
    root = await mkdtemp(join(tmpdir(), `pgsid-${family.name}-`))
    await mkdir(join(root, 'queries'))
    await writeFile(join(root, 'schema.sql'), family.schema)
    await writeFile(join(root, 'queries/held.sql'), `${queries}\n`)
    await writeFile(
      join(root, 'pgsid.yaml'),
      `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
      schema: { outDir: generated/ts/schema }
      queries:
        out:
          queries:
            types: generated/ts/types
            runtime: generated/ts/runtime
    go:
      schema: { outDir: generated/go/schema }
      queries:
        out:
          queries: generated/go/queries
    rust:
      schema: { outDir: src/db }
`,
    )
    await writeGoModule(root, `example.com/pgsid-${family.name}`)
    await writeRustCrate(root, `pgsid-${family.name}`)
    await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
    const built = await buildProject({ baseDirectory: root })
    expect(built.state.diagnostics).toEqual([])
    db = await PGlite.create()
    await db.exec(family.schema)
    oracles = []
    for (const type of family.types)
      oracles.push(await oracleOf(db, type, family.identical === true))
    server = await servePglite(db)
  }, 300_000)

  afterAll(async () => {
    await server?.close()
    await db?.close()
    await rm(root, { recursive: true, force: true })
  })

  const loaded = async () => {
    const pg: TextValueModule = {}
    for (const { module } of family.types)
      Object.assign(pg, await import(typescriptRuntimeModule(module)))
    const { fromPglite } = (await import(typescriptRuntimeModule('queryable'))) as {
      fromPglite(db: PGlite): unknown
    }
    const query: Record<string, (...args: unknown[]) => Promise<Result>> = {}
    for (const name of ['InsertHeld', 'GetHeld', ...family.types.map(({ type }) => `Echo${type}`)])
      Object.assign(query, await import(join(root, `generated/ts/runtime/held/${name}.ts`)))
    return { pg, query, queryable: await connected(fromPglite(db)) }
  }
  const unset = Object.fromEntries(columns.map((column) => [column, null]))
  // A row's values by their class and text, which an opaque value holds no field of its own to
  // compare by.
  const shown = (value: unknown): unknown =>
    value === null || typeof value !== 'object'
      ? value
      : Array.isArray(value)
        ? value.map(shown)
        : value.constructor === Object
          ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shown(item)]))
          : `${value.constructor.name} ${String(value)}`

  it('makes, writes, reads and checks the values in TypeScript as the server does', async () => {
    const { pg, query, queryable } = await loaded()
    const full = arraysOf(
      Object.fromEntries(
        Object.entries(family.columns).map(([name, { typescript }]) => [name, typescript(pg)]),
      ),
    )
    for (const row of [
      { n: 1, ...full },
      { n: 2, ...unset },
    ]) {
      expect(await query['insertHeld']!(queryable, row)).toEqual({ ok: true, value: undefined })
      const read = await query['getHeld']!(queryable, { n: row.n })
      if (!read.ok) throw read.error
      expect(shown(listsOf(read.value))).toEqual(shown(listsOf(row)))
    }
    for (const { type, accepted, refused, order } of oracles) {
      const make = pg[type.parse ?? type.name]!
      const held: Value[] = []
      for (const { text, canonical, key } of accepted) {
        const made = make(text)
        if (!made.ok) throw new Error(`${type.name} ${text}: ${made.error.message}`)
        const { value } = made
        held.push(value)
        expect([String(value), family.identical ? key : value.key(), value.toJSON()], text).toEqual(
          [canonical, key, canonical],
        )
        expect(shown(await query[`echo${type.type}`]!(queryable, { v: value })), text).toEqual({
          ok: true,
          value: { v: `${type.type} ${canonical}` },
        })
      }
      for (const { text, code, message } of refused)
        expect(make(text), `${type.name} ${text}`).toMatchObject({
          ok: false,
          error: { code, message },
        })
      const signs = held.flatMap((a) =>
        held.map((b) => {
          if (family.identical) return a.isIdentical(b) ? '=' : '!'
          const sign = a.compare(b)
          expect(a.equals(b)).toBe(sign === 0)
          return sign < 0 ? '<' : sign > 0 ? '>' : '='
        }),
      )
      expect(signs.join(''), type.name).toBe(order)
    }
    const seen = new Set<string>()
    for (const [index, [column, type, text]] of family.judged.entries()) {
      const stored = await db
        .query(`INSERT INTO held (n, ${column}) VALUES (${50 + index}, '${text}')`)
        .then(
          () => 'stored',
          (error: Failure) => `${error.code} ${error.constraint ?? ''}`,
        )
      seen.add(stored)
      const named = family.types.find((item) => item.type === type)!
      const result = await query['insertHeld']!(queryable, {
        n: 30 + index,
        ...unset,
        [column]: must(pg[named.parse ?? named.name]!(text)),
      })
      expect(
        // The generated error of a check names it, where the server's error names none.
        result.ok
          ? 'stored'
          : `${result.error.code} ${(result.error.code === '23514' && result.error.constraint) || ''}`,
        `${column} ${text}`,
      ).toBe(stored)
    }
    expect(seen.size).toBeGreaterThan(2)
  }, 300_000)

  it('reads the payloads in a CHECK with no text between', async () => {
    const typescript = await readFile(
      join(root, 'generated/ts/schema/pgsid/check-runtime.ts'),
      'utf8',
    )
    const go = await readFile(join(root, 'generated/go/schema/public/checks.go'), 'utf8')
    const rust =
      (await readFile(join(root, 'src/db/public.rs'), 'utf8')) +
      (await readFile(join(root, 'src/db/pgsid/checks.rs'), 'utf8'))
    for (const [adapter, wrap] of Object.entries(family.adapters)) {
      const source = new RegExp(`export function ${adapter}\\([^]*?\\n\\}`, 'u').exec(typescript)
      expect(source?.[0], adapter).toContain(wrap)
      expect(source![0]).not.toMatch(/FromText|FromLiteral|make\w+Value|toString|String\(/u)
    }
    for (const { type } of family.types) {
      const source = new RegExp(`func checkPublic${type}\\([^]*?\\n\\}`, 'u').exec(go)
      // A type with a value the server refuses is received, which refuses it.
      expect(source?.[0], type).toMatch(
        new RegExp(`pgsid\\.(?:Wrap|Receive)${type}\\(value\\)`, 'u'),
      )
      expect(source![0]).not.toMatch(/FromText|FromLiteral|String\(\)|Parse/u)
      // `box` is a word of Rust's own.
      expect(rust).toContain(`::pgsid::wrap::${type === 'Box' ? 'pg_box' : type.toLowerCase()}`)
    }
  }, 120_000)

  it('takes the values alone where a program is compiled in TypeScript', async () => {
    await writeFile(
      join(root, 'usage.ts'),
      `import * as pg from '@pgsid/runtime/pg'
import type { InsertHeldParams } from './generated/ts/types/held/InsertHeld.js'
declare const row: InsertHeldParams
export const right: InsertHeldParams = { ...row }
export const read = [${family.types.map(({ name, parse, texts }) => `pg.must(pg.${parse ?? name}(${quoted(texts[0]!)}))`).join(', ')}]
${family.mistaken.map(([reason, line]) => `// @ts-expect-error ${reason}\n${line}`).join('\n')}
`,
    )
    expect(strictestDiagnostics([join(root, 'usage.ts')])).toEqual([])
  }, 120_000)

  const goEnvironment = {
    ...process.env,
    GOCACHE: join(sharedTempDirectory, 'pgsid-codegen-go-cache'),
    GOTOOLCHAIN: 'local',
  }
  it.skipIf(!goAvailable)(
    'makes, writes, reads and checks the values in Go as the server does',
    async () => {
      await writeFile(
        join(root, 'generated/go/queries/held/held_test.go'),
        goSource(family, oracles),
      )
      const result = await promisify(execFile)(
        goBinary,
        ['test', '-count=1', '-mod=readonly', './generated/...'],
        {
          cwd: root,
          env: {
            ...goEnvironment,
            PGSID_GO_TEST_DATABASE_URL: `postgres://postgres@127.0.0.1:${server.port}/postgres?sslmode=disable`,
          },
          timeout: 240_000,
        },
      ).catch((error: { stdout?: string; stderr?: string }) => {
        throw new Error(`Go tests failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
      })
      expect(result.stdout).toContain('ok')
      await mkdir(join(root, 'compared'))
      await writeFile(
        join(root, 'compared/compared.go'),
        `package compared\n\nimport pgsid "github.com/racinette/pgsid/go"\n\n${family.types.map(({ type }) => `var same${type} = pgsid.${type}{} == pgsid.${type}{}`).join('\n')}\n`,
      )
      const built = await promisify(execFile)(goBinary, ['build', '-mod=readonly', './compared'], {
        cwd: root,
        env: goEnvironment,
      }).then(
        () => 'built',
        (error: { stderr: string }) => error.stderr,
      )
      if (family.comparable) expect(built).toBe('built')
      else
        for (const { type } of family.types)
          expect(built).toMatch(new RegExp(`invalid operation: pgsid\\.${type}`, 'u'))
    },
    300_000,
  )

  it.skipIf(!cargoAvailable)(
    'makes, writes, reads and checks the values in Rust as the server does',
    async () => {
      await writeFile(join(root, 'src', 'main.rs'), rustSource(family, oracles))
      const result = await promisify(execFile)(cargo, ['run', '--offline', '--quiet'], {
        cwd: root,
        env: {
          ...process.env,
          CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target'),
          PGSID_RUST_TEST_DATABASE_URL: `postgres://postgres@127.0.0.1:${server.port}/postgres?sslmode=disable`,
        },
        timeout: 900_000,
        maxBuffer: 64 * 1024 * 1024,
      }).catch((error: { stdout?: string; stderr?: string }) => {
        throw new Error(`Rust run failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
      })
      expect(result.stdout).toContain('ok')
    },
    1_000_000,
  )
}
