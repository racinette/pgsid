import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import pg from 'pg'
import type { Connection } from '../../packages/runtime/src/connection.js'
import type * as runtimePg from '../../packages/runtime/src/pg/index.js'
import { must } from '../../packages/runtime/src/pg/must.js'
import type * as runtimeQueryable from '../../packages/runtime/src/queryable.js'
import { buildProject } from '../../src/project-runtime.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { connected } from '../support/connected.js'
import { writeGoModule } from '../support/go-module.js'
import { servePglite } from '../support/pglite-server.js'
import { writeRustCrate } from '../support/rust-crate.js'
import { buildTypescriptRuntime, typescriptRuntimeModule } from '../support/typescript-runtime.js'

// Values of the server's own types against the server: what a text makes, how two compare, and values
// of every one of them exchanged in columns, domains, records and arrays by the three targets.

const aliases = [
  ['regclass', 'pg_class'],
  ['regcollation', '"C"'],
  ['regconfig', 'simple'],
  ['regdictionary', 'simple'],
  ['regnamespace', 'pg_catalog'],
  ['regoper', '||/'],
  ['regoperator', '+(integer,integer)'],
  ['regproc', 'now'],
  ['regprocedure', 'abs(integer)'],
  ['regrole', 'pg_monitor'],
  ['regtype', '"char"'],
] as const

// Each type with a value and a second one of its boundaries.
const held = [
  ['pg_lsn', '16/B374D848', 'FFFFFFFF/FFFFFFFF'],
  ['tid', '(12,3)', '(4294967295,65535)'],
  ['pg_snapshot', '10:20:10,14,15', '18446744073709551615:18446744073709551615:'],
  ['txid_snapshot', '10:20:10,14', '9223372036854775807:9223372036854775807:'],
  ['"char"', 'a', '\\310'],
  ['jsonpath', '$.a[*] ? (@.b like_regex "^a" flag "i")', 'strict $."é"'],
  ['refcursor', 'c1', 'a "cursor" {é}, \\'],
  ['int2vector', '1 -2 32767', '-32768'],
  ['oidvector', '4294967295 0', '7'],
  // An OID that no object has is printed as its digits.
  ...aliases.map(([type, name]) => [type, name, '999999'] as const),
] as const

const nameOf = (type: string): string => type.replaceAll('"', '')
const literal = (text: string): string => `'${text.replaceAll("'", "''")}'`
const columnList = ['one', 'many', 'lists', 'position', 'route', 'keys', 'relation'] as const
const columns = columnList.join(', ')
const schema = `CREATE DOMAIN log_position AS pg_lsn CONSTRAINT real_position CHECK (VALUE <> '0/0');
CREATE DOMAIN route AS jsonpath;
CREATE DOMAIN keys AS int2vector;
CREATE DOMAIN relation AS regclass;
CREATE TYPE every AS (${held.map(([type]) => `"a_${nameOf(type)}" ${type}`).join(', ')},
  at log_position, by route, over keys, of relation);
CREATE TYPE lists AS (${held.map(([type]) => `"a_${nameOf(type)}" ${type}[]`).join(', ')});
CREATE TABLE held (
  n integer PRIMARY KEY,
  one every,
  many every[],
  lists lists,
  position log_position NOT NULL,
  route route,
  keys keys,
  relation relation,
  CONSTRAINT listed_table CHECK ((lists).a_regclass[2] <> 5::oid AND (one).a_regtype <> 5::oid),
  CONSTRAINT listed_keys CHECK ((lists).a_int2vector[2]::text <> '5' AND (one).a_oidvector::text <> '5'),
  CONSTRAINT listed_place CHECK ((lists).a_tid[2] <> '(0,0)' AND (one).a_pg_lsn <> '0/0'),
  CONSTRAINT listed_path CHECK ((lists).a_jsonpath[2]::text <> '$' AND (one).a_refcursor::text <> '')
);
CREATE TABLE granted (n integer PRIMARY KEY, item aclitem, items aclitem[]);
`
const queries = `-- name: InsertHeld :exec
INSERT INTO held (n, ${columns}) VALUES (@n, ${columnList.map((name) => `@${name}`).join(', ')});
-- name: GetHeld :one
SELECT n, ${columns} FROM held WHERE n = @n;
-- name: InsertGranted :exec
INSERT INTO granted (n, item, items) VALUES (@n, @item, @items);
-- name: GetGranted :one
SELECT n, item, items FROM granted WHERE n = @n;
-- name: TableOf :one
SELECT (@relation::regclass)::oid AS oid;
`
// The rows every target reads and writes back: the first of the values, the second of the boundaries,
// whose aliases hold OIDs, and the third of NULLs.
const recordOf = (at: 1 | 2): string =>
  `ROW(${held.map((row) => `${literal(row[at])}::${row[0]}`).join(', ')}, '0/1', '$', '5', ${at === 1 ? "'pg_type'" : '999999'})::every`
const listsOf = (at: 1 | 2): string =>
  `ROW(${held.map((row) => `ARRAY[NULL, ${literal(row[at])}]::${row[0]}[]`).join(', ')})::lists`
const rows = `INSERT INTO held VALUES
  (1, ${recordOf(1)}, ARRAY[NULL, ${recordOf(1)}], ${listsOf(1)}, '16/B374D848', '$.a ? (@ > 1)', '1 2', 'pg_class'),
  (2, ${recordOf(2)}, ARRAY[${recordOf(2)}, ${recordOf(2)}], ${listsOf(2)}, 'FFFFFFFF/FFFFFFFF', 'strict $', '-1', 999999),
  (3, NULL, NULL, NULL, '0/1', NULL, NULL, NULL);
INSERT INTO granted VALUES (1, '=r/postgres', '{postgres=r*w/postgres,NULL,=X/postgres}');
`

const goSource = `package held

import (
	"context"
	"errors"
	"os"
	"strings"
	"testing"

	"example.com/pgsidtest"
	pgsid "github.com/racinette/pgsid/go"
	pgsidpgx "example.com/pgsid-system-values/generated/go/queries/pgsid/pgx"
	public "example.com/pgsid-system-values/generated/go/schema/public"
	"github.com/jackc/pgx/v5"
)

func some[T any](value T) pgsid.Null[T] { return pgsid.Null[T]{V: value, Valid: true} }

func TestHeld(t *testing.T) {
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, os.Getenv("PGSID_GO_TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(ctx)
	if err := pgsidpgx.RegisterTypes(ctx, conn); err != nil {
		t.Fatal(err)
	}
	connection, err := pgsid.Connect(ctx, conn, pgsid.Settings{})
	if err != nil {
		t.Fatal(err)
	}
	q := New(connection)
	same := func(written, read int32) {
		t.Helper()
		var same bool
		if err := conn.QueryRow(ctx, "SELECT (SELECT ROW(${columns})::text FROM held WHERE n = $1) = (SELECT ROW(${columns})::text FROM held WHERE n = $2)", written, read).Scan(&same); err != nil || !same {
			t.Errorf("row %d is not row %d: %v", written, read, err)
		}
	}
	insert := func(n int32, row GetHeldRow) error {
		return q.InsertHeld(ctx, InsertHeldParams{N: n, One: row.One, Many: row.Many, Lists: row.Lists, Position: row.Position, Route: row.Route, Keys: row.Keys, Relation: row.Relation})
	}
	copied := func(n int32, row GetHeldRow) error {
		_, err := conn.CopyFrom(ctx, pgx.Identifier{"held"}, strings.Split("n, ${columns}", ", "), pgx.CopyFromRows([][]any{{n, row.One, row.Many, row.Lists, row.Position, row.Route, row.Keys, row.Relation}}))
		return err
	}
	read := [4]GetHeldRow{}
	for n := int32(1); n <= 3; n++ {
		row, err := q.GetHeld(ctx, GetHeldParams{N: some(n)})
		if err != nil {
			t.Fatal(n, err)
		}
		if err := insert(10+n, row); err != nil {
			t.Fatal(n, err)
		}
		same(10+n, n)
		read[n] = row
	}
	for n := int32(2); n <= 3; n++ {
		if err := copied(20+n, read[n]); err != nil {
			t.Fatal(n, err)
		}
		same(20+n, n)
	}

	// COPY sends a value's binary form, which an alias by name, an empty vector and an aclitem lack.
	refused := func(what string, err error) {
		t.Helper()
		if err == nil || !strings.Contains(err.Error(), what) || !strings.Contains(err.Error(), "binary") {
			t.Errorf("%s copied: %v", what, err)
		}
	}
	refused("regclass", copied(31, GetHeldRow{Position: read[1].Position, Relation: some(public.NewRelation(pgsid.RegclassFromName("pg_class")))}))
	refused("int2vector", copied(32, GetHeldRow{Position: read[1].Position, Keys: some(public.NewKeys(pgsid.Int2vector{}))}))
	empty := GetHeldRow{Position: read[1].Position, Keys: some(public.NewKeys(pgsid.Int2vector{}))}
	if err := insert(33, empty); err != nil {
		t.Error(err)
	}
	granted, err := q.GetGranted(ctx, GetGrantedParams{N: some(int32(1))})
	if err != nil {
		t.Fatal(err)
	}
	if err := q.InsertGranted(ctx, InsertGrantedParams{N: 11, Item: granted.Item, Items: granted.Items}); err != nil {
		t.Error(err)
	}
	var kept bool
	if err := conn.QueryRow(ctx, "SELECT a.item::text = b.item::text AND a.items::text = b.items::text FROM granted a, granted b WHERE a.n = 1 AND b.n = 11").Scan(&kept); err != nil || !kept {
		t.Errorf("the privileges are not kept: %v", err)
	}
	for column, value := range map[string]any{"item": granted.Item, "items": granted.Items} {
		_, err := conn.CopyFrom(ctx, pgx.Identifier{"granted"}, []string{"n", column}, pgx.CopyFromRows([][]any{{31, value}}))
		refused("aclitem", err)
	}

	if name, ok := read[1].Relation.V.Base().Name(); !ok || name != "pg_class" {
		t.Errorf("read %v", read[1].Relation)
	}
	if oid, ok := read[2].Relation.V.Base().OID(); !ok || oid != pgsid.NewOID(999999) {
		t.Errorf("read %v", read[2].Relation)
	}
	if err := insert(34, GetHeldRow{Position: read[1].Position, Relation: some(public.NewRelation(pgsid.RegclassFromName("no_such_table")))}); err == nil || !strings.Contains(err.Error(), "relation \\"no_such_table\\" does not exist") {
		t.Errorf("a name of no table: %v", err)
	}
	var rejected *pgsid.SQLError
	if _, err := public.NewLogPosition(pgsid.LSN{}); !errors.As(err, &rejected) || pgsidtest.Violated(rejected) != "real_position" {
		t.Errorf("the position 0/0 is made with %v", err)
	}
	if err := insert(35, GetHeldRow{Position: pgsidtest.Sent[public.LogPosition](3220, "0/0")}); err == nil || !strings.Contains(err.Error(), "real_position") {
		t.Errorf("the position 0/0: %v", err)
	}
}
`

// The arrays read with one of another type's value in place of the one read.
const listsWith = (changed: string, value: string): string =>
  `Lists::new(ListsFields { ${held
    .map(([type]) =>
      type === changed
        ? `a_${nameOf(type)}: Some(::pgsid::PgArray::new(vec![Some(${value})]).unwrap())`
        : `a_${nameOf(type)}: lists.a_${nameOf(type)}().cloned()`,
    )
    .join(', ')} })`
const rustMain = `mod db;

use db::public::*;
use pgsid::{Int2vector, Oid, Regclass};

const COLUMNS: &str = "${columns}";

async fn insert(client: &db::pgsid::Client<tokio_postgres::Client>, n: i32, row: &Held) -> Result<u64, tokio_postgres::Error> {
    client
        .execute(
            &format!("INSERT INTO held (n, {COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)"),
            &[&n, &row.one, &row.many, &row.lists, &row.position, &row.route, &row.keys, &row.relation],
        )
        .await
}

#[tokio::main]
async fn main() {
    let url = std::env::var("PGSID_RUST_TEST_DATABASE_URL").unwrap();
    let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls).await.unwrap();
    tokio::spawn(async move { connection.await.unwrap() });
    let client = db::pgsid::Client::connect(client, pgsid::Settings::default()).await.unwrap();
    let mut read = Vec::new();
    for n in 1..=3 {
        let row = Held::from_row(&client, &client.query_one(&format!("SELECT n, {COLUMNS} FROM held WHERE n = $1"), &[&n]).await.unwrap()).unwrap();
        insert(&client, 40 + n, &row).await.unwrap();
        let same: bool = client
            .query_one(&format!("SELECT (SELECT ROW({COLUMNS})::text FROM held WHERE n = $1) = (SELECT ROW({COLUMNS})::text FROM held WHERE n = $2)"), &[&n, &(40 + n)])
            .await
            .unwrap()
            .get(0);
        assert!(same, "row {n} is not kept");
        read.push(row);
    }
    // Each check of the values in a record and its arrays is decided.
    for row in &read[..2] {
        let evaluations = HeldCheckInput::from(row).evaluate(client.settings());
        assert!(evaluations.iter().all(|evaluation| matches!(evaluation.result, Ok(Some(true)))), "{evaluations:?}");
        assert!(evaluations.len() >= 4);
    }
    let one = read[0].one.as_ref().unwrap();
    assert_eq!(one.a_regclass().unwrap().oid(), Some(Oid::new(1259)));
    assert!(one.a_regclass().unwrap().name().is_none());
    assert_eq!(one.a_pg_lsn().unwrap().to_string(), "16/B374D848");

    // A value the binary format does not carry is sent as text alone or in a domain, and fails inside a
    // record's arrays before anything is sent.
    let mut named = read[2].clone();
    named.relation = Some(Relation::new(Regclass::from_name("pg_class")));
    named.keys = Some(Keys::new(Int2vector::new(vec![])));
    insert(&client, 51, &named).await.unwrap();
    let kept: bool = client.query_one("SELECT relation = 'pg_class'::regclass AND keys::text = '' FROM held WHERE n = 51", &[]).await.unwrap().get(0);
    assert!(kept);
    let lists = read[1].lists.clone().unwrap();
    for (name, lists) in [
        ("regclass", ${listsWith('regclass', 'Regclass::from_name("pg_class")')}),
        ("int2vector", ${listsWith('int2vector', 'Int2vector::new(vec![])')}),
    ] {
        let error = insert(&client, 52, &Held { lists: Some(lists), ..read[2].clone() }).await.unwrap_err();
        let error = format!("{error:?}");
        assert!(error.contains(name) && error.contains("binary"), "{error}");
    }
    let missing = Held { relation: Some(Relation::new(Regclass::from_name("no_such_table"))), ..read[2].clone() };
    let error = insert(&client, 53, &missing).await.unwrap_err();
    assert_eq!(error.as_db_error().unwrap().message(), "relation \\"no_such_table\\" does not exist");
    println!("ok");
}
`

const goBinary = process.env['PGSID_GO_BINARY'] ?? 'go'
const goAvailable = spawnSync(goBinary, ['version']).status === 0
const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const cargoAvailable = spawnSync(cargo, ['--version']).status === 0
const serverUrl = process.env['PGSID_TEST_SERVER_URL']
const run = promisify(execFile)
const failing = (error: { stdout?: string; stderr?: string }): never => {
  throw new Error(`${error.stdout}\n${error.stderr}`, { cause: error })
}

let root: string
let lite: PGlite | undefined
let served: Awaited<ReturnType<typeof servePglite>> | undefined
let client: pg.Client
let url: string
const database = `pgsid_enc_probe_system_${randomBytes(4).toString('hex')}`
let made: typeof runtimePg
let connection: Connection

const administered = async (sql: string): Promise<void> => {
  const administrator = new pg.Client({ connectionString: serverUrl })
  await administrator.connect()
  await administrator.query(sql)
  await administrator.end()
}

beforeAll(async () => {
  buildTypescriptRuntime()
  root = await mkdtemp(join(tmpdir(), 'pgsid-system-values-'))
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
    typescript:
      schema: { outDir: generated/ts/schema }
      queries:
        out:
          queries: { types: generated/ts/types, runtime: generated/ts/runtime }
    go:
      schema: { outDir: generated/go/schema }
      queries: { out: { queries: generated/go/queries } }
    rust:
      schema: { outDir: src/db }
`,
  )
  await writeGoModule(root, 'example.com/pgsid-system-values')
  await writeRustCrate(root, 'pgsid-system-values')
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  if (serverUrl === undefined) {
    lite = await PGlite.create()
    served = await servePglite(lite)
    url = `postgres://postgres@127.0.0.1:${served.port}/postgres?sslmode=disable`
  } else {
    await administered(`CREATE DATABASE ${database} ENCODING 'UTF8' LOCALE 'C' TEMPLATE template0`)
    const at = new URL(serverUrl)
    at.pathname = `/${database}`
    at.searchParams.set('sslmode', 'disable')
    url = at.href
  }
  client = new pg.Client({ connectionString: url })
  await client.connect()
  await client.query(schema)
  await client.query(rows)
  made = (await import(typescriptRuntimeModule('pg/index'))) as typeof runtimePg
  const { fromPg } = (await import(typescriptRuntimeModule('queryable'))) as typeof runtimeQueryable
  connection = await connected(fromPg(client))
}, 300_000)

afterAll(async () => {
  await client?.end()
  await served?.close()
  await lite?.close()
  if (serverUrl !== undefined)
    await administered(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`)
  await rm(root, { recursive: true, force: true })
})

type Made =
  { ok: true; value: { toString(): string } } | { ok: false; error: runtimeQueryable.SqlError }
const givenOf = <Result extends Made>(result: Result): string =>
  result.ok ? String(result.value) : `${result.error.code} ${result.error.message}`
const serverGives = (type: string, text: string): Promise<string> =>
  client.query<{ text: string }>(`SELECT $1::text::${type}::text AS text`, [text]).then(
    ({ rows }) => rows[0]!.text,
    (error: { code: string; message: string }) => `${error.code} ${error.message}`,
  )

const constructed: readonly [type: string, texts: readonly string[]][] = [
  [
    'pg_lsn',
    ['16/B374D848', 'ffffffff/ffffffff', '0/00000001', '100000000/0', '16B374D848', ' 0/0', '0/0 '],
  ],
  [
    'tid',
    ['(12,3)', ' (12,3)', '( 12,3)', '(12, 3)', '(12,3) ', '(-1,1)', '(-2147483648,1)'].concat([
      '(-2147483649,1)',
      '(4294967296,1)',
      '(1,65536)',
      '(1,-1)',
      '(12 ,3)',
      '12,3',
    ]),
  ],
  ...['pg_snapshot', 'txid_snapshot'].map((type): [string, string[]] => [
    type,
    ['10:20:10,14,15', '10:20:', '9223372036854775807:9223372036854775807:', '12:16:14,14'].concat([
      '18446744073709551615:18446744073709551615:',
      '0:20:',
      '20:10:',
      '10:20:9',
      '10:20:20',
      '10:20:14,12',
      '',
    ]),
  ]),
  ['"char"', ['a', 'abc', '', '\\303', '\\0']],
  [
    'jsonpath',
    ['$.a[*] ? (@ > 1)', 'lax $.a', 'strict $.a', '$.a[', '', '$."é"'].concat([
      '$.a ? (@ like_regex "^a")',
      '$.a.datetime("HH24").type()',
    ]),
  ],
  ['int2vector', ['  1   2 ', '', '32768', '1,2', '-1']],
  ['oidvector', ['-1', '4294967295 0', '', '0b1 2', '0x10', '4294967296', 'a']],
]

describe('the constructors', () => {
  const make = (type: string, text: string): Made => {
    const { settings } = connection
    switch (type) {
      case 'pg_lsn':
        return made.pgLsn(text)
      case 'tid':
        return made.parseTid(settings, text)
      case 'pg_snapshot':
        return made.pgSnapshot(text)
      case 'txid_snapshot':
        return made.txidSnapshot(text)
      case '"char"':
        return made.parseChar(settings, text)
      case 'jsonpath':
        return made.jsonpath({ ...settings, defaultCollation: collationC }, text)
      case 'int2vector':
        return made.parseInt2vector(text)
      default:
        return made.parseOidvector(settings, text)
    }
  }
  let collationC: NonNullable<Connection['settings']['defaultCollation']>
  beforeAll(async () => {
    const { defaultCollation } = (await import(
      typescriptRuntimeModule('settings')
    )) as typeof import('../../packages/runtime/src/settings.js')
    collationC = made.must(defaultCollation('C'))
  })

  it.each(constructed)('make of a text of %s what the server makes of it', async (type, texts) => {
    for (const text of texts)
      expect([text, givenOf(make(type, text))]).toEqual([text, await serverGives(type, text)])
  })

  it('make values of their parts and give them back', () => {
    const lsn = must(made.pgLsn('16/B374D848'))
    expect(lsn.toBigInt()).toBe(0x16b374d848n)
    expect(String(must(made.pgLsnFromBigInt(2n ** 64n - 1n)))).toBe('FFFFFFFF/FFFFFFFF')
    for (const position of [-1n, 2n ** 64n])
      expect(givenOf(made.pgLsnFromBigInt(position))).toMatch(/^22023 /u)
    const tid = must(made.tid(4294967295, 65535))
    expect([tid.block, tid.offset, String(tid)]).toEqual([4294967295, 65535, '(4294967295,65535)'])
    for (const [block, offset] of [
      [4294967296, 1],
      [1, 65536],
      [-1, 1],
      [1.5, 1],
    ] as const)
      expect(givenOf(made.tid(block, offset))).toMatch(/^22P02 /u)
    expect([97, 0, 200].map((byte) => String(must(made.char(byte))))).toEqual(['a', '', '\\310'])
    for (const byte of [256, -1, 1.5])
      expect(givenOf(made.char(byte))).toBe('22003 "char" out of range')
    const snapshot = must(made.pgSnapshot('10:20:10,14,15'))
    expect([snapshot.xmin, snapshot.xmax, ...snapshot.running].map(String)).toEqual([
      '10',
      '20',
      '10',
      '14',
      '15',
    ])
    expect(must(made.int2vector([1, 2, 3])).toList()).toEqual([1, 2, 3])
    expect(String(must(made.int2vector([])))).toBe('')
    expect(String(must(made.oidvector([4294967295, 0])))).toBe('4294967295 0')
    for (const [result, native] of [
      [made.int2vector([32768]), made.int2(32768)],
      [made.int2vector([1.5]), made.int2(1.5)],
      [made.oidvector([4294967296]), made.oid(4294967296)],
    ] as const)
      expect(givenOf(result as Made)).toBe(givenOf(native as Made))
    const byOid = made.regclassFromOid(must(made.oid(1259)))
    const byName = made.regclassFromName('pg_class')
    expect([byOid.oid, byOid.name, String(byOid)]).toEqual([1259, null, '1259'])
    expect([byName.oid, byName.name, String(byName)]).toEqual([null, 'pg_class', 'pg_class'])
    expect(byOid.isIdentical(byName)).toBe(false)
    expect(byOid.isIdentical(made.regclassFromOid(must(made.oid(1259))))).toBe(true)
    // An alias of one type is not one of another.
    // @ts-expect-error a Regclass is no Regtype
    const other: runtimePg.Regtype = byOid
    expect(made.regtypeFromName('x').constructor).not.toBe(other.constructor)
  })

  it('leave unanswered what a setting they lack decides, naming it', () => {
    const { serverEncoding, identifierInput, ...unknown } = connection.settings
    expect(() => made.parseChar(unknown, 'a')).toThrow('serverEncoding')
    expect(() => made.jsonpath(unknown, '$."é"')).toThrow('serverEncoding')
    // A regular expression is made without a collation, but where a character type reads it.
    const encoded = { serverEncoding: serverEncoding! }
    expect(must(made.jsonpath(encoded, '$ like_regex "^a"')).toString()).toBe('($ like_regex "^a")')
    expect(() => made.jsonpath(encoded, '$ like_regex "(?x)a|\u2003*"')).toThrow('locale decides')
    expect(() => made.parseOidvector(unknown, '0b1 2')).toThrow('identifierInput')
    expect(() => made.parseTid(unknown, '(-2147483649,1)')).toThrow('identifierInput')
    expect(() => made.parseTid({ ...unknown, identifierInput: identifierInput! }, '(,1)')).toThrow()
  })
})

describe('comparison and keys', () => {
  it("are the server's on the types that have them", async () => {
    const compared: readonly [type: string, as: string, values: readonly Ordered[]][] = [
      [
        'pg_lsn',
        'pg_lsn',
        ['0/0', '0/1', '7FFFFFFF/FFFFFFFF', 'FFFFFFFF/FFFFFFFF'].map(
          (text) => must(made.pgLsn(text)) as unknown as Ordered,
        ),
      ],
      [
        'tid',
        'tid',
        [
          [1, 65535],
          [2, 0],
          [4294967295, 1],
        ].map(([block, offset]) => must(made.tid(block!, offset!)) as unknown as Ordered),
      ],
      ['"char"', '"char"', [0, 97, 200].map((byte) => must(made.char(byte)) as unknown as Ordered)],
      [
        'int2vector',
        'int2vector::int2[]',
        [[], [2], [1, 5], [1, 2], [-1]].map(
          (items) => must(made.int2vector(items)) as unknown as Ordered,
        ),
      ],
      [
        'oidvector',
        'oidvector',
        [[], [2], [1, 5], [2, 1], [4294967295]].map(
          (items) => must(made.oidvector(items)) as unknown as Ordered,
        ),
      ],
    ]
    for (const [type, as, items] of compared)
      for (const left of items)
        for (const right of items) {
          const { rows } = await client.query<{ order: number }>(
            `SELECT CASE WHEN a < b THEN -1 WHEN a = b THEN 0 ELSE 1 END AS "order"
              FROM (SELECT $1::text::${as} AS a, $2::text::${as} AS b) x`,
            [String(left), String(right)],
          )
          const order = rows[0]!.order
          expect([type, String(left), String(right), left.compare(right)]).toEqual([
            type,
            String(left),
            String(right),
            order,
          ])
          expect(left.equals(right)).toBe(order === 0)
          expect(left.key() === right.key()).toBe(order === 0)
        }
    expect(must(made.pgLsn('0/00000001')).key()).toBe('0/1')
  })

  it('are absent from the others, which tell identical values alone', () => {
    const { settings } = connection
    for (const value of [
      must(made.pgSnapshot('1:1:')),
      must(made.txidSnapshot('1:1:')),
      must(made.jsonpath(settings, '$')),
      made.refcursor('c'),
      made.regclassFromName('pg_class'),
      made.aclitem(settings, '=r/postgres'),
    ])
      expect(['equals', 'compare', 'key', 'isIdentical'].map((name) => name in value)).toEqual([
        false,
        false,
        false,
        true,
      ])
  })
})

interface Ordered {
  equals(other: unknown): boolean
  compare(other: unknown): number
  key(): string
}

describe('values in columns, domains, records and arrays', () => {
  it('are read and written back in TypeScript', async () => {
    type Row = Record<string, unknown> & {
      relation: runtimePg.Regclass
      one: Record<string, unknown>
    }
    type Result = { ok: true; value: Row } | { ok: false; error: { message: string } }
    const query: Record<string, (connection: Connection, params: object) => Promise<Result>> = {}
    for (const name of ['InsertHeld', 'GetHeld', 'InsertGranted', 'GetGranted', 'TableOf'])
      Object.assign(query, await import(join(root, `generated/ts/runtime/held/${name}.ts`)))
    const read: Row[] = []
    for (const n of [1, 2, 3]) {
      const row = await query['getHeld']!(connection, { n })
      if (!row.ok) throw row.error
      expect(await query['insertHeld']!(connection, { ...row.value, n: 60 + n })).toEqual({
        ok: true,
        value: undefined,
      })
      const { rows } = await client.query(
        `SELECT ROW(${columnList.map((name) => `a.${name}`).join(', ')})::text
            = ROW(${columnList.map((name) => `b.${name}`).join(', ')})::text AS same
          FROM held a, held b WHERE a.n = $1 AND b.n = $2`,
        [n, 60 + n],
      )
      expect(rows).toEqual([{ same: true }])
      read.push(row.value)
    }
    expect([read[0]!.relation.name, read[1]!.relation.oid]).toEqual(['pg_class', 999999])
    for (const [type, name] of aliases)
      expect((read[0]!.one[`a_${type}`] as runtimePg.Regclass).name).toBe(name)
    const granted = await query['getGranted']!(connection, { n: 1 })
    if (!granted.ok) throw granted.error
    expect(await query['insertGranted']!(connection, { ...granted.value, n: 61 })).toEqual({
      ok: true,
      value: undefined,
    })
    const { rows } = await client.query(
      'SELECT a.item::text = b.item::text AND a.items::text = b.items::text AS same FROM granted a, granted b WHERE a.n = 1 AND b.n = 61',
    )
    expect(rows).toEqual([{ same: true }])
    const missing = await query['tableOf']!(connection, {
      relation: made.regclassFromName('no_such_table'),
    })
    expect(missing.ok ? null : missing.error.message).toContain(
      'relation "no_such_table" does not exist',
    )
  })

  it.skipIf(!goAvailable || serverUrl === undefined)(
    'are read, written back and copied in Go',
    async () => {
      const directory = join(root, 'generated/go/queries/held')
      await writeFile(join(directory, 'held_values_test.go'), goSource)
      const result = await run(goBinary, ['test', '-mod=readonly', '-count=1', '.'], {
        cwd: directory,
        env: {
          ...process.env,
          GOCACHE: join(sharedTempDirectory, 'pgsid-codegen-go-cache'),
          GOTOOLCHAIN: 'local',
          PGSID_GO_TEST_DATABASE_URL: url,
        },
        timeout: 240_000,
      }).catch(failing)
      expect(result.stdout).toContain('ok')
    },
    300_000,
  )

  it.skipIf(!cargoAvailable || serverUrl === undefined)(
    'are read and written back in Rust, in the binary format',
    async () => {
      await writeFile(join(root, 'src/main.rs'), rustMain)
      const result = await run(cargo, ['run', '--offline', '--quiet'], {
        cwd: root,
        env: {
          ...process.env,
          CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target'),
          PGSID_RUST_TEST_DATABASE_URL: url,
        },
        timeout: 900_000,
        maxBuffer: 64 * 1024 * 1024,
      }).catch(failing)
      expect(result.stdout).toContain('ok')
    },
    1_000_000,
  )
})
