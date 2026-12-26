import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import pg from 'pg'
import type { Money } from '../../packages/runtime/src/money.js'
import { must } from '../../packages/runtime/src/pg/must.js'
import type * as runtimePg from '../../packages/runtime/src/pg/index.js'
import type * as runtimeQueryable from '../../packages/runtime/src/queryable.js'
import { buildProject } from '../../src/project-runtime.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { connected } from '../support/connected.js'
import { goAlike } from '../support/go-arrays.js'
import { writeGoModule } from '../support/go-module.js'
import { servePglite } from '../support/pglite-server.js'
import { rustDecoded, writeRustCrate } from '../support/rust-crate.js'
import { strictestDiagnostics } from '../support/strictest-typescript.js'
import { buildTypescriptRuntime, typescriptRuntimeModule } from '../support/typescript-runtime.js'
import { arrayOf } from '../support/typescript-arrays.js'
import { rangeOf } from '../support/typescript-ranges.js'
import { compositeOf } from '../support/typescript-composites.js'

// Money amounts in generated code against two servers: one whose monetary locale is C, whose text
// the evaluator reads, and one with a locale it does not implement, where the text of an amount is
// not known. The second is the server of the tests, where there is one.
const priceOf = (fields: object) => compositeOf('public.priced', ['label', 'price'], fields)
const schema = `CREATE TYPE priced AS (label text, price money);
CREATE TYPE money_span AS RANGE (subtype = money);
CREATE DOMAIN cost AS money CONSTRAINT not_negative CHECK (VALUE >= '0'::money);
CREATE TABLE held (
  n integer PRIMARY KEY, amount money, floor_amount money, amounts money[], price priced, cost cost,
  span money_span, described money,
  CONSTRAINT above_floor CHECK (amount >= floor_amount),
  CONSTRAINT not_a_cent CHECK (described::text <> '$0.01')
);
`
const columns = 'n, amount, floor_amount, amounts, price, cost, span, described'
const queries = `-- name: InsertHeld :exec
INSERT INTO held (${columns}) VALUES (${columns.replaceAll(/\w+/gu, '@$&')});
-- name: GetHeld :one
SELECT ${columns} FROM held WHERE n = @n;
-- name: EchoMoney :one
SELECT @v::money AS v, @v::money::numeric AS decimal;
-- name: GetAmount :one
SELECT amount FROM held WHERE n = @n;
-- name: GetAmounts :one
SELECT array_agg(amount) AS amounts FROM held WHERE n = @n;
-- name: GetPrice :one
SELECT price FROM held WHERE n = @n;
-- name: InsertAmount :exec
INSERT INTO held (n, amount) VALUES (@n, @amount);
-- name: GetDecimal :one
SELECT amount::numeric AS amount FROM held WHERE n = @n;
-- name: InsertDecimal :exec
INSERT INTO held (n, amount) VALUES (@n, @amount::numeric::money);
`
const exchanging = [
  'EchoMoney',
  'GetAmount',
  'GetAmounts',
  'GetHeld',
  'GetPrice',
  'InsertAmount',
  'InsertHeld',
]
const smallest = -9223372036854775808n
const largest = 9223372036854775807n
// Counts of units, with the server's decimal and its text in the C locale.
const amounts: readonly (readonly [units: bigint, decimal: string, text: string])[] = [
  [0n, '0.00', '$0.00'],
  [1n, '0.01', '$0.01'],
  [-1n, '-0.01', '-$0.01'],
  [100n, '1.00', '$1.00'],
  [123450n, '1234.50', '$1,234.50'],
  [-123450n, '-1234.50', '-$1,234.50'],
  [9007199254740993n, '90071992547409.93', '$90,071,992,547,409.93'],
  [largest, '92233720368547758.07', '$92,233,720,368,547,758.07'],
  [smallest, '-92233720368547758.08', '-$92,233,720,368,547,758.08'],
]
// Rows the CHECKs judge: an amount, its floor, a cost and a described amount.
const judged: readonly (readonly (bigint | null)[])[] = [
  [5n, 5n, 0n, 2n],
  [4n, 5n, 0n, 2n],
  [null, 5n, null, null],
  [smallest, largest, 1n, 1n],
  [5n, 5n, -1n, 2n],
  [5n, 5n, 0n, 1n],
]

const goLiteral = (units: bigint | null): string =>
  units === null ? 'none' : `some(pgsid.NewMoney(${units}))`
const goSource = (expected: readonly string[]): string => `package held

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"math"
	"os"
	"reflect"
	"strings"
	"testing"

	pgsidpgx "example.com/pgsid-money/generated/go/queries/pgsid/pgx"
	public "example.com/pgsid-money/generated/go/schema/public"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"example.com/pgsidtest"
	pgsid "github.com/racinette/pgsid/go"
)

func some[T any](value T) pgsid.Null[T] { return pgsid.Null[T]{V: value, Valid: true} }

var none pgsid.Null[pgsid.Money]

func outcome(err error) string {
	var server *pgconn.PgError
	var violation interface { SQLState() string; Constraint() string }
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

${goAlike}
func TestMoney(t *testing.T) {
	ctx := context.Background()
	known := os.Getenv("PGSID_MONEY_LOCALE") == "C"
	conn, err := pgx.Connect(ctx, os.Getenv("PGSID_GO_TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(ctx)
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
	if connection.Settings().MoneyLocale.Valid != known {
		t.Fatalf("the locale is %v", connection.Settings().MoneyLocale)
	}
	q := New(connection)
	for _, c := range []struct{ units int64; decimal, text string }{${amounts.map(([units, decimal, text]) => `{${units}, "${decimal}", "${text}"}`).join(', ')}} {
		value := pgsid.NewMoney(c.units)
		back, err := q.EchoMoney(ctx, EchoMoneyParams{V: some(value)})
		if err != nil || back.V != some(value) || back.Decimal.V.String() != c.decimal {
			t.Errorf("%s read back as %v, %v", value, back, err)
		}
		var wire []byte
		if err := conn.QueryRow(ctx, "SELECT cash_send($1)", value).Scan(&wire); err != nil || !bytes.Equal(wire, binary.BigEndian.AppendUint64(nil, uint64(c.units))) {
			t.Errorf("%s sent as %x, %v", value, wire, err)
		}
		// The simple protocol exchanges the text, which the C locale alone tells.
		var read pgsid.Money
		var decimal pgsid.Numeric
		err = conn.QueryRow(ctx, "SELECT $1::money, $1::money::numeric", pgx.QueryExecModeSimpleProtocol, value).Scan(&read, &decimal)
		if known && (err != nil || read != value || decimal.String() != c.decimal) {
			t.Errorf("%s read as %s by the simple protocol, %v", value, read, err)
		}
		if !known && (err == nil || !strings.Contains(err.Error(), "moneyLocale")) {
			t.Errorf("%s sent by the simple protocol: %v", value, err)
		}
		if err := conn.QueryRow(ctx, "SELECT '1'::money", pgx.QueryExecModeSimpleProtocol).Scan(&read); known != (err == nil) || !known && !strings.Contains(err.Error(), "moneyLocale") {
			t.Errorf("read by the simple protocol: %v", err)
		}
	}
	least, most := pgsid.NewMoney(math.MinInt64), pgsid.NewMoney(math.MaxInt64)
	price := public.MustNewPriced(pgsid.Settings{ServerEncoding: some(pgsid.ServerEncodingUTF8)}, public.PricedFields{Label: some("two"), Price: some(least)})
	for _, row := range []InsertHeldParams{
		{
			N: 101, Amount: some(most), FloorAmount: some(least), Amounts: some(pgsid.MustNewArray1([]pgsid.Null[pgsid.Money]{some(least), none, some(most)})),
			Price: some(price), Cost: some(public.MustNewCost(most)), Described: some(least),
			Span: some(public.MustNewMoneySpan(pgsid.Inclusive(least), pgsid.Exclusive(most))),
		},
		{N: 102},
	} {
		if err := q.InsertHeld(ctx, row); err != nil {
			t.Fatal(err)
		}
		back, err := q.GetHeld(ctx, GetHeldParams{N: some(row.N)})
		if err != nil {
			t.Fatal(err)
		}
		got, want := reflect.ValueOf(back), reflect.ValueOf(row)
		for index := range want.NumField() {
			name := want.Type().Field(index).Name
			if !alike(got.FieldByName(name).Interface(), want.Field(index).Interface()) {
				t.Errorf("%d: %s read back as %v", row.N, name, got.FieldByName(name))
			}
		}
	}
	for index, c := range []struct{ params InsertHeldParams; cost pgsid.Null[pgsid.Money]; expected string }{${judged
    .map(
      ([amount, floor, cost, described], index) =>
        `{InsertHeldParams{Amount: ${goLiteral(amount!)}, FloorAmount: ${goLiteral(floor!)}, Described: ${goLiteral(described!)}}, ${goLiteral(cost!)}, "${expected[index]}"}`,
    )
    .join(',\n\t\t')}} {
		c.params.N = int32(200 + index)
		var refused error
		if c.cost.Valid {
			c.params.Cost.V, refused = public.NewCost(c.cost.V)
			c.params.Cost.Valid = true
		}
		if refused == nil {
			refused = q.InsertHeld(ctx, c.params)
		}
		if got := outcome(refused); got != c.expected {
			t.Errorf("row %d: the generated code gives %q, the server %q", index, got, c.expected)
		}
	}
}
`
const rustLiteral = (units: bigint | null): string =>
  units === null ? 'None' : `Some(Money::new(${units}))`
const rustSource = (expected: readonly string[]): string => `#![allow(unused_imports)]
mod db;

use db::pgsid::*;
use db::public::*;

const COLUMNS: &str = "${columns}";

${rustDecoded}
fn bare(n: i32) -> Held {
    Held { n, amount: None, floor_amount: None, amounts: None, price: None, cost: None, span: None, described: None }
}

async fn insert(client: &tokio_postgres::Client, row: &Held) -> String {
    let result = client
        .execute(
            &format!("INSERT INTO held ({COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)"),
            &[&row.n, &row.amount, &row.floor_amount, &row.amounts, &row.price, &row.cost, &row.span, &row.described],
        )
        .await;
    match result {
        Ok(_) => "stored".to_owned(),
        Err(error) => {
            let error = error.as_db_error().unwrap();
            format!("{} {}", error.code().code(), error.constraint().unwrap_or(""))
        }
    }
}

#[tokio::main]
async fn main() {
    let url = std::env::var("PGSID_RUST_TEST_DATABASE_URL").unwrap();
    let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls).await.unwrap();
    tokio::spawn(async move { connection.await.unwrap() });
    for (units, decimal) in [${amounts.map(([units, decimal]) => `(${units}i64, "${decimal}")`).join(', ')}] {
        let value = Money::new(units);
        let row = client.query_one("SELECT $1::money, $1::money::numeric::text, cash_send($1)", &[&value]).await.unwrap();
        assert_eq!((row.get::<_, Money>(0), row.get::<_, &str>(1), row.get::<_, &[u8]>(2)), (value, decimal, &units.to_be_bytes()[..]));
    }
    let known = pgsid::Client::connect(&client, Default::default()).await.unwrap();
    let (least, most) = (Money::new(i64::MIN), Money::new(i64::MAX));
    let mut full = bare(501);
    full.amount = Some(most);
    full.floor_amount = Some(least);
    full.amounts = Some(::pgsid::PgArray::new(vec![Some(least), None, Some(most)]).unwrap());
    full.price = Some(Priced::new(&::pgsid::Settings { server_encoding: Some(::pgsid::ServerEncoding::Utf8), ..Default::default() }, PricedFields { label: Some("two".to_owned()), price: Some(least) }).unwrap());
    full.cost = Some(Cost::new(most).unwrap());
    full.described = Some(least);
    for row in [full, bare(502)] {
        assert_eq!(insert(&client, &row).await, "stored");
        let back = client.query_one(&format!("SELECT {COLUMNS} FROM held WHERE n = $1"), &[&row.n]).await.unwrap();
        assert_eq!(Held::from_row(&known, &back).unwrap(), row);
    }
    let settings = pgsid::Settings::default();
    for (index, (amount, floor_amount, cost, described, expected)) in [${judged
      .map(
        ([amount, floor, cost, described], index) =>
          `(${rustLiteral(amount!)}, ${rustLiteral(floor!)}, ${cost === null ? 'None' : `Some(unchecked(postgres_types::Type::MONEY, Money::new(${cost})))`}, ${rustLiteral(described!)}, "${expected[index]}")`,
      )
      .join(', ')}].into_iter().enumerate() {
        let row = Held { amount, floor_amount, cost, described, ..bare(600 + index as i32) };
        assert_eq!(insert(&client, &row).await, expected);
        // With no setting given, a row is refused as the server refuses it but by the text.
        let evaluated = validate_checks("held", HeldCheckInput::from(&row).evaluate(&settings)).err();
        let named = expected.strip_prefix("23514 ").filter(|name| *name != "not_a_cent");
        let constraint = match &evaluated {
            Some(CheckError::Violation { constraint, .. } | CheckError::DomainViolation { constraint, .. }) => Some(*constraint),
            _ => None,
        };
        assert_eq!((constraint, evaluated.is_some()), (named, named.is_some()), "{row:?}");
    }
    println!("ok");
}
`

const goBinary = process.env['PGSID_GO_BINARY'] ?? 'go'
const goAvailable = spawnSync(goBinary, ['version']).status === 0
const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const cargoAvailable = spawnSync(cargo, ['--version']).status === 0
const serverUrl = process.env['PGSID_TEST_SERVER_URL']
const run = promisify(execFile)

type Result =
  { ok: true; value: unknown } | { ok: false; error: Error & { code: string; constraint?: string } }
let root: string
let db: PGlite
let served: Awaited<ReturnType<typeof servePglite>>
let query: Record<string, (db: unknown, params: object) => Promise<Result>>
let made: typeof runtimePg
let drivers: typeof runtimeQueryable
const money = (units: bigint): Money => must(made.money(units))

beforeAll(async () => {
  buildTypescriptRuntime()
  root = await mkdtemp(join(tmpdir(), 'pgsid-money-'))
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
  await writeGoModule(root, 'example.com/pgsid-money')
  await writeRustCrate(root, 'pgsid-money')
  await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
  const built = await buildProject({ baseDirectory: root })
  // Each query that exchanges money as text is told of, and nothing else is.
  expect(built.state.diagnostics.map(({ diagnostic }) => diagnostic)).toEqual(
    exchanging.map(() => expect.objectContaining({ code: 'money-locale', severity: 'info' })),
  )
  query = {}
  for (const name of [...exchanging, 'GetDecimal', 'InsertDecimal'])
    Object.assign(query, await import(join(root, `generated/ts/runtime/held/${name}.ts`)))
  made = (await import(typescriptRuntimeModule('pg/index'))) as typeof made
  drivers = (await import(typescriptRuntimeModule('queryable'))) as typeof drivers
  db = await PGlite.create()
  served = await servePglite(db)
}, 300_000)
afterAll(async () => {
  await served?.close()
  await db?.close()
  await rm(root, { recursive: true, force: true })
})

it('makes an amount of a count of units, which is no other value', async () => {
  for (const [units] of amounts) {
    const value = money(units)
    const digits = String(units)
    expect([value.units, String(value), value.key(), value.toJSON()]).toEqual([
      units,
      digits,
      digits,
      digits,
    ])
  }
  expect(JSON.stringify({ price: money(123450n) })).toBe('{"price":"123450"}')
  for (const units of [largest + 1n, smallest - 1n]) {
    expect(made.money(units)).toMatchObject({
      ok: false,
      error: { code: '22003', message: 'money out of range' },
    })
    expect(() => must(made.money(units))).toThrow('money out of range')
  }
  for (const units of [1, '1', null]) expect(() => made.money(units as never)).toThrow(TypeError)
  const [a, b] = [money(1n), money(2n)] as unknown as [number, number]
  expect(() => a + b).toThrow(TypeError)
  expect(() => a < b).toThrow(TypeError)
  await writeFile(
    join(root, 'usage.ts'),
    `import * as pg from '@pgsid/runtime/pg'
import type { InsertAmountParams } from './generated/ts/types/held/InsertAmount.js'
export const right: InsertAmountParams = { n: pg.must(pg.int4(1)), amount: pg.must(pg.money(1n)) }
// @ts-expect-error an amount is no text
export const text: string = pg.must(pg.money(1n))
// @ts-expect-error an amount is no number of units
export const units: bigint = pg.must(pg.money(1n))
// @ts-expect-error a text is no amount
export const fromText: pg.Money = '$1.00'
// @ts-expect-error a number of units is no amount
export const fromUnits: pg.Money = 100n
`,
  )
  expect(strictestDiagnostics([join(root, 'usage.ts')])).toEqual([])
})

it('compares and keys amounts as the server does', async () => {
  const digits = amounts.map(([units]) => String(units))
  const { rows } = await db.query<{ a: string; b: string; same: boolean; order: number }>(
    `WITH made AS (SELECT u, (u::numeric / 100)::money AS v FROM unnest($1::text[]) AS u)
      SELECT a.u AS a, b.u AS b, a.v = b.v AS same, cash_cmp(a.v, b.v) AS order FROM made a, made b`,
    [digits],
  )
  expect(rows).toHaveLength(digits.length ** 2)
  for (const { a, b, same, order } of rows) {
    const [left, right] = [money(BigInt(a)), money(BigInt(b))]
    expect(
      [left.equals(right), Math.sign(left.compare(right)), left.key() === right.key()],
      `${a} and ${b}`,
    ).toEqual([same, order, same])
  }
})

it('decides a CHECK over amounts with no text of one between', async () => {
  const typescript = await readFile(
    join(root, 'generated/ts/schema/pgsid/check-runtime.ts'),
    'utf8',
  )
  const adapter = /export function checkRustMoney\([^]*?\n\}/u.exec(typescript)![0]
  expect(adapter).toContain('.wrapMoney(value)')
  expect(adapter).not.toMatch(/FromText|String/u)
  const go = await readFile(join(root, 'generated/go/schema/public/checks.go'), 'utf8')
  expect(go).toContain('pgsid.WrapMoney(value)')
  const rust = await readFile(join(root, 'src/db/public.rs'), 'utf8')
  expect(rust).toContain('::pgsid::wrap::money')
  const { evaluatePublicHeldChecks } = (await import(
    join(root, 'generated/ts/schema/public/checks.ts')
  )) as {
    evaluatePublicHeldChecks(
      settings: object,
      row: object,
    ): { ok: true; value: { constraint: string; result: unknown }[] }
  }
  const evaluated = (amount: bigint, floor: bigint) =>
    evaluatePublicHeldChecks(
      {},
      { amount: money(amount), floor_amount: money(floor), described: money(1n) },
    ).value.map(({ constraint, result }) => [constraint, result])
  for (const [amount, floor] of [
    [1n, 1n],
    [1n, 2n],
  ] as const) {
    const results = Object.fromEntries(evaluated(amount, floor))
    expect(results['above_floor']).toEqual({ ok: true, value: amount >= floor })
    // The text of an amount is left to the server where the locale is not known.
    expect(results['not_a_cent']).toMatchObject({ ok: false, error: { kind: 'database' } })
  }
})

describe.each([
  { locale: 'C', skipped: false },
  { locale: 'en_US.utf8', skipped: serverUrl === undefined },
])('a session with lc_monetary $locale', ({ locale, skipped }) => {
  if (skipped) return it.skip('needs a server', () => {})
  const known = locale === 'C'
  const database = `pgsid_enc_probe_money_${randomBytes(4).toString('hex')}`
  let client: pg.Client
  let url: string
  const expected: string[] = []

  beforeAll(async () => {
    url = `postgres://postgres@127.0.0.1:${served.port}/postgres?sslmode=disable`
    if (!known) {
      const administrator = new pg.Client({ connectionString: serverUrl })
      await administrator.connect()
      await administrator.query(`CREATE DATABASE ${database}`)
      await administrator.end()
      const at = new URL(serverUrl!)
      at.pathname = `/${database}`
      at.searchParams.set('sslmode', 'disable')
      url = at.href
    }
    client = new pg.Client({ connectionString: url })
    await client.connect()
    expect((await client.query('SHOW lc_monetary')).rows).toEqual([{ lc_monetary: locale }])
    await client.query(schema)
    const amount = (units: bigint | null) =>
      units === null ? 'NULL' : `(${units}::numeric / 100)::money`
    for (const [index, values] of judged.entries())
      expected.push(
        await client
          .query(
            `INSERT INTO held (n, amount, floor_amount, cost, described) VALUES (${10 + index}, ${values.map(amount).join(', ')})`,
          )
          .then(
            () => 'stored',
            (error: { code: string; constraint: string }) => `${error.code} ${error.constraint}`,
          ),
      )
    expect(new Set(expected)).toEqual(
      new Set(['stored', '23514 above_floor', '23514 not_negative', '23514 not_a_cent']),
    )
  }, 120_000)
  afterAll(async () => {
    await client?.end()
    if (known) return
    const administrator = new pg.Client({ connectionString: serverUrl })
    await administrator.connect()
    await administrator.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`)
    await administrator.end()
  })

  it.runIf(known)('exchanges amounts in TypeScript, alone and in each container', async () => {
    const connection = await connected(drivers.fromPg(client))
    for (const [units, decimal, text] of amounts) {
      const result = await query['echoMoney']!(connection, { v: money(units) })
      if (!result.ok) throw result.error
      const { v, decimal: numeric } = result.value as { v: Money; decimal: object }
      expect([v.constructor.name, v.units, String(numeric)]).toEqual(['Money', units, decimal])
      expect((await client.query('SELECT $1::text::money::text AS text', [text])).rows).toEqual([
        { text },
      ])
    }
    const row = {
      n: 301,
      amount: money(largest),
      floor_amount: money(smallest),
      amounts: arrayOf([money(smallest), null, money(largest)]),
      price: priceOf({ label: 'two', price: money(smallest) }),
      cost: money(largest),
      span: rangeOf({
        empty: false,
        lower: { value: money(smallest), inclusive: true },
        upper: { value: money(largest), inclusive: false },
      }),
      described: money(smallest),
    }
    const unset = Object.fromEntries(Object.keys(row).map((name) => [name, null]))
    for (const sent of [row, { ...unset, n: 302 }]) {
      expect(await query['insertHeld']!(connection, sent)).toEqual({ ok: true, value: undefined })
      const read = await query['getHeld']!(connection, { n: sent.n })
      if (!read.ok) throw read.error
      expect(JSON.stringify(read.value)).toBe(JSON.stringify(sent))
    }
    for (const [index, [amount, floor, cost, described]] of judged.entries()) {
      const held = [amount, floor, cost, described].map((units) =>
        units == null ? null : money(units),
      )
      const result = await query['insertHeld']!(connection, {
        ...unset,
        n: 310 + index,
        amount: held[0],
        floor_amount: held[1],
        cost: held[2],
        described: held[3],
      })
      expect(result.ok ? 'stored' : `${result.error.code} ${result.error.constraint}`).toBe(
        expected[index],
      )
    }
  })

  it.runIf(!known)('exchanges no text of an amount in TypeScript, and its decimal', async () => {
    const connection = await connected(drivers.fromPg(client))
    expect(connection.gaps.map(({ setting }) => setting)).toContain('moneyLocale')
    const unread = {
      ok: false,
      error: expect.objectContaining({
        kind: 'conversion',
        message: expect.stringContaining('moneyLocale') as string,
      }) as Error,
    }
    await client.query("INSERT INTO held (n, amount, price) VALUES (401, 1234.5, ('two', 2))")
    for (const name of ['getAmount', 'getAmounts', 'getPrice'])
      expect(await query[name]!(connection, { n: 401 }), name).toEqual(unread)
    let sent = 0
    const counted = new Proxy(connection, {
      get: (target, name) => {
        const value = Reflect.get(target, name, target) as unknown
        if (typeof value !== 'function') return value
        return (...parameters: unknown[]) => {
          sent++
          return Reflect.apply(value, target, parameters) as unknown
        }
      },
    })
    expect(await query['insertAmount']!(counted, { n: 402, amount: money(1n) })).toEqual(unread)
    expect(sent).toBe(0)
    const decimal = must(made.numeric('-0.01'))
    expect(await query['insertDecimal']!(counted, { n: 402, amount: decimal })).toMatchObject({
      ok: true,
    })
    expect(sent).toBeGreaterThan(0)
    const read = await query['getDecimal']!(connection, { n: 402 })
    if (!read.ok) throw read.error
    expect(String((read.value as { amount: object }).amount)).toBe('-0.01')
  })

  it.skipIf(!goAvailable)(
    'exchanges amounts in Go',
    async () => {
      await writeFile(join(root, 'generated/go/queries/held/held_test.go'), goSource(expected))
      await run(goBinary, ['test', '-count=1', '-mod=readonly', './generated/...'], {
        cwd: root,
        env: {
          ...process.env,
          GOCACHE: join(sharedTempDirectory, 'pgsid-codegen-go-cache'),
          GOTOOLCHAIN: 'local',
          PGSID_GO_TEST_DATABASE_URL: url,
          PGSID_MONEY_LOCALE: locale,
        },
        timeout: 240_000,
      }).catch((error: { stdout?: string; stderr?: string }) => {
        throw new Error(`Go tests failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
      })
    },
    300_000,
  )

  it.skipIf(!cargoAvailable)(
    'exchanges amounts in Rust',
    async () => {
      await writeFile(join(root, 'src/main.rs'), rustSource(expected))
      const result = await run(cargo, ['run', '--offline', '--quiet'], {
        cwd: root,
        env: {
          ...process.env,
          CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target'),
          PGSID_RUST_TEST_DATABASE_URL: url,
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
})
