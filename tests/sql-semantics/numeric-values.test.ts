import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { must } from '../../packages/runtime/src/pg/must.js'
import type { Result as MadeResult } from '../../packages/runtime/src/queryable.js'
import { buildProject } from '../support/declared-settings.js'
import { servePglite } from '../support/pglite-server.js'
import { writeGoModule } from '../support/go-module.js'
import { goSentRanges } from '../support/go-ranges.js'
import { strictestDiagnostics } from '../support/strictest-typescript.js'
import { rustDecoded, writeRustCrate } from '../support/rust-crate.js'
import { buildTypescriptRuntime, typescriptRuntimeModule } from '../support/typescript-runtime.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { arrayOf, isContainer, listsOf } from '../support/typescript-arrays.js'
import { multirangeOf, rangeOf } from '../support/typescript-ranges.js'
import { compositeOf } from '../support/typescript-composites.js'

// The numeric of each target in generated code against the server: numeric columns with a type
// modifier and without one, a nullable one, an array of numerics with a NULL element, a domain over
// numeric, a record with a numeric field, a range and a multirange of numerics are written and read
// back, among them the values the server rounds to a column's scale; and the CHECKs over them decide
// as the server does, reading the numeric's payload as it is.
const item = (fields: object) => compositeOf('public.item', ['amount', 'label'], fields)
const schema = `CREATE DOMAIN price AS numeric(12,2) CONSTRAINT price_positive CHECK (VALUE >= 0);
CREATE TYPE item AS (amount numeric, label text);
CREATE TABLE sales (
  n int PRIMARY KEY,
  exact numeric NOT NULL,
  maybe numeric,
  scaled numeric(5,2),
  list numeric[],
  cost price,
  entry item,
  span numrange,
  spans nummultirange,
  CONSTRAINT sales_scaled CHECK (scaled < 100),
  CONSTRAINT sales_ordered CHECK (maybe <> exact),
  CONSTRAINT sales_first CHECK (list[1] < 1000),
  CONSTRAINT sales_entry CHECK ((entry).amount < 1000),
  CONSTRAINT sales_span CHECK (upper(span) < 1000)
);
`
const queries = `-- name: InsertSale :one
INSERT INTO sales (n, exact, maybe, scaled, list, cost, entry, span, spans)
VALUES (@n, @exact, @maybe, @scaled, @list, @cost, @entry, @span, @spans)
RETURNING n, exact, maybe, scaled, list, cost, entry, span, spans;
`

// The largest numeric's text has 131072 characters.
const largest = `1${'0'.repeat(131071)}`

const goTest = `package sales

import (
	"context"
	"encoding/binary"
	"errors"
	"os"
	"strings"
	"testing"

	"example.com/pgsidtest"
	pgsid "github.com/racinette/pgsid/go"
	pgsidpgx "example.com/pgsid-numeric-values/generated/go/queries/pgsid/pgx"
	public "example.com/pgsid-numeric-values/generated/go/schema/public"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
)

func connect(t *testing.T, ctx context.Context) *pgx.Conn {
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
	return conn
}

func some[T any](value T) pgsid.Null[T] { return pgsid.Null[T]{V: value, Valid: true} }
func number(text string) pgsid.Numeric   { return pgsid.MustParseNumeric(text) }
func span(lower, upper string) pgsid.NumRange {
	return pgsid.MustNewNumRange(pgsid.Inclusive(number(lower)), pgsid.Exclusive(number(upper)))
}
${goSentRanges}
func bound(from pgsid.Bound[pgsid.Numeric]) string {
	value, _ := from.Value()
	return value.String()
}

func TestRoundTrip(t *testing.T) {
	ctx := context.Background()
	conn := connect(t, ctx)
	q := New(conn)
	largest := "1" + strings.Repeat("0", 131071)
	row, err := q.InsertSale(ctx, InsertSaleParams{
		N: 101, Exact: number("-10000.50"), Maybe: some(number(largest)), Scaled: some(number("1.005")),
		List: some(pgsid.MustNewArray1([]pgsid.Null[pgsid.Numeric]{some(number("0.00")), {}, some(number("NaN"))})), Cost: some(public.MustNewPrice(number("3"))),
		Entry: some(public.MustNewItem(pgsid.Settings{ServerEncoding: some(pgsid.ServerEncodingUTF8)}, public.ItemFields{Amount: some(number("1.50")), Label: some("x")})), Span: some(span("-1.50", "2.0")),
		Spans: some(pgsid.NewNumMultirange([]pgsid.NumRange{span("1.0", "2"), span("3.00", "Infinity")})),
	})
	if err != nil {
		t.Fatal(err)
	}
	// A nullable numeric column is a pgsid.Null of the numeric.
	var maybe pgsid.Null[pgsid.Numeric] = row.Maybe
	got := []string{
		row.Exact.String(), row.Scaled.V.String(), row.List.V.List()[0].V.String(), row.List.V.List()[2].V.String(), row.Cost.V.String(), row.Entry.V.Amount().V.String(),
		bound(row.Span.V.Lower()), bound(row.Span.V.Upper()), bound(row.Spans.V.Ranges()[1].Lower()), bound(row.Spans.V.Ranges()[1].Upper()),
	}
	want := []string{"-10000.50", "1.01", "0.00", "NaN", "3.00", "1.50", "-1.50", "2.0", "3.00", "Infinity"}
	if strings.Join(got, " ") != strings.Join(want, " ") || maybe.V.String() != largest || row.List.V.List()[1].Valid {
		t.Errorf("read back %v", got)
	}
	// The column rounds to its scale: an equal value comes back at another one.
	row, err = q.InsertSale(ctx, InsertSaleParams{N: 102, Exact: number("0"), Scaled: some(number("1.5"))})
	if err != nil {
		t.Fatal(err)
	}
	if sent := number("1.5"); row.Scaled.V.String() != "1.50" || !row.Scaled.V.Equal(sent) || row.Scaled.V.IsIdentical(sent) || row.Maybe.Valid || row.List.Valid || row.Span.Valid {
		t.Errorf("1.5 read back as %v", row)
	}
}

func TestChecks(t *testing.T) {
	ctx := context.Background()
	conn := connect(t, ctx)
	q := New(conn)
	server := func(n int32, column, value string) string {
		_, err := conn.Exec(ctx, "INSERT INTO sales (n, exact, "+column+") VALUES ($1, 1, "+value+")", pgx.QueryExecModeSimpleProtocol, n)
		var refused *pgconn.PgError
		if errors.As(err, &refused) {
			return refused.Code + " " + refused.ConstraintName
		}
		if err != nil {
			t.Fatal(err)
		}
		return "stored"
	}
	local := func(params InsertSaleParams) string {
		_, err := q.InsertSale(ctx, params)
		var violation *pgsid.CheckViolation
		var stored *pgconn.PgError
		var refused *pgsid.SQLError
		switch {
		case errors.As(err, &violation):
			return violation.SQLState() + " " + violation.Constraint()
		// The server decides a check over a column whose modifier it applies.
		case errors.As(err, &stored):
			return stored.Code + " " + stored.ConstraintName
		case errors.As(err, &refused):
			return refused.SQLState() + " "
		case err != nil:
			t.Fatal(err)
		}
		return "stored"
	}
	list := func(text string) pgsid.Null[pgsid.Array1[pgsid.Numeric]] {
		return some(pgsid.MustNewArray1([]pgsid.Null[pgsid.Numeric]{some(number(text))}))
	}
	for index, c := range []struct {
		params InsertSaleParams
		column string
		value  string
	}{
		{InsertSaleParams{Scaled: some(number("99.994"))}, "scaled", "99.994"},
		{InsertSaleParams{Scaled: some(number("99.995"))}, "scaled", "99.995"},
		{InsertSaleParams{Scaled: some(number("1234.5"))}, "scaled", "1234.5"},
		{InsertSaleParams{Scaled: some(number("NaN"))}, "scaled", "'NaN'"},
		{InsertSaleParams{Maybe: some(number("1.00"))}, "maybe", "1.00"},
		{InsertSaleParams{List: list("999.99")}, "list", "'{999.99}'"},
		{InsertSaleParams{List: list("1e3")}, "list", "'{1000}'"},
		{InsertSaleParams{}, "cost", "-0.004"},
		{InsertSaleParams{}, "cost", "-0.005"},
		{InsertSaleParams{Entry: some(public.MustNewItem(pgsid.Settings{ServerEncoding: some(pgsid.ServerEncodingUTF8)}, public.ItemFields{Amount: some(number("1000"))}))}, "entry", "ROW(1000, NULL)"},
		{InsertSaleParams{Span: some(span("1", "1000"))}, "span", "'[1,1000)'"},
		{InsertSaleParams{Span: some(sentRange[pgsid.NumRange](pgtype.NumrangeOID, lowerIncluded, boundBytes(pgtype.NumericOID, number("2")), boundBytes(pgtype.NumericOID, number("1"))))}, "span", "'[2,1)'"},
	} {
		want := server(int32(301+index), c.column, c.value)
		c.params.N, c.params.Exact = int32(201+index), number("1")
		if c.column == "cost" {
			cost, err := public.NewPrice(number(c.value))
			var refused *pgsid.SQLError
			if errors.As(err, &refused) {
				if got := refused.SQLState() + " " + pgsidtest.Violated(refused); got != want {
					t.Errorf("cost %s: the constructor gives %q, the server %q", c.value, got, want)
				}
				continue
			}
			c.params.Cost = some(cost)
		}
		if got := local(c.params); got != want {
			t.Errorf("%s %s: the generated query gives %q, the server %q", c.column, c.value, got, want)
		}
	}
	evaluations, err := public.EvaluatePublicSalesChecks(public.PublicSalesCheckInput{Exact: pgsid.KnownCheckValue(number("1.5")), Maybe: pgsid.KnownCheckValue(number("1.50"))})
	if err != nil {
		t.Fatal(err)
	}
	for _, evaluation := range evaluations {
		if value, failure := evaluation.Result(); evaluation.Constraint() == "sales_ordered" && (failure != nil || !value.Valid || value.V) {
			t.Errorf("sales_ordered evaluated as %v, %v", value, failure)
		}
	}
}
`

const rustMain = `mod db;

use db::pgsid::*;
use db::public::*;
use pgsid::{CheckValue, Numeric};

const COLUMNS: &str = "n, exact, maybe, scaled, list, cost, entry, span, spans";

${rustDecoded}
fn number(text: &str) -> Numeric {
    Numeric::parse(text).unwrap()
}
fn empty(n: i32) -> Sales {
    Sales { n, exact: number("1"), maybe: None, scaled: None, list: None, cost: None, entry: None, span: None, spans: None }
}
async fn insert(client: &tokio_postgres::Client, row: &Sales) -> Result<Sales, tokio_postgres::Error> {
    let sql = format!("INSERT INTO sales ({COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING {COLUMNS}");
    let stored = client
        .query_one(&sql, &[&row.n, &row.exact, &row.maybe, &row.scaled, &row.list, &row.cost, &row.entry, &row.span, &row.spans])
        .await?;
    let known = pgsid::Client::connect(client, Default::default()).await.unwrap();
    Ok(Sales::from_row(&known, &stored).unwrap())
}

#[tokio::main]
async fn main() {
    let url = std::env::var("PGSID_RUST_TEST_DATABASE_URL").unwrap();
    let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls).await.unwrap();
    tokio::spawn(async move { connection.await.unwrap() });
    let mut failures = 0;
    // Written and returned by the server, which holds the ranges' texts of the values sent.
    let largest = format!("1{}", "0".repeat(131071));
    let ranges = client.query_one("SELECT '[-1.50,2.0)'::numrange, '{[1.0,2),[3.00,Infinity)}'::nummultirange", &[]).await.unwrap();
    let row = Sales {
        exact: number("-10000.50"),
        maybe: Some(number(&largest)),
        scaled: Some(number("1.005")),
        list: Some(::pgsid::PgArray::new(vec![Some(number("0.00")), None, Some(number("NaN"))]).unwrap()),
        cost: Some(Price::new(number("3")).unwrap()),
        entry: Some(Item::new(&::pgsid::Settings { server_encoding: Some(::pgsid::ServerEncoding::Utf8), ..Default::default() }, ItemFields { amount: Some(number("1.50")), label: Some("x".to_owned()) }).unwrap()),
        span: Some(ranges.get(0)),
        spans: Some(ranges.get(1)),
        ..empty(401)
    };
    let back = insert(&client, &row).await.unwrap();
    // A nullable numeric column is an Option of the numeric.
    let maybe: Option<Numeric> = back.maybe.clone();
    let list = back.list.clone().unwrap().to_list();
    let texts = [
        back.exact.to_string(),
        back.scaled.clone().unwrap().to_string(),
        list[0].clone().unwrap().to_string(),
        list[2].clone().unwrap().to_string(),
        back.cost.clone().unwrap().to_string(),
        back.entry.clone().unwrap().amount().unwrap().to_string(),
    ];
    if texts != ["-10000.50", "1.01", "0.00", "NaN", "3.00", "1.50"] || maybe.unwrap().to_string() != largest || list[1].is_some() || back.span != row.span || back.spans != row.spans {
        eprintln!("read back {texts:?}");
        failures += 1;
    }
    let printed: String = client.query_one("SELECT span::text || spans::text FROM sales WHERE n = 401", &[]).await.unwrap().get(0);
    if printed != "[-1.50,2.0){[1.0,2),[3.00,Infinity)}" {
        eprintln!("the ranges are stored as {printed}");
        failures += 1;
    }
    // The column rounds to its scale: an equal value comes back at another one.
    let sent = number("1.5");
    let scaled = insert(&client, &Sales { scaled: Some(sent.clone()), ..empty(402) }).await.unwrap().scaled.unwrap();
    if scaled.to_string() != "1.50" || scaled != sent || scaled.is_identical(&sent) {
        eprintln!("1.5 read back as {scaled}");
        failures += 1;
    }
    let span = |text: &str| {
        let sql = format!("SELECT '{text}'::numrange");
        let client = &client;
        async move { client.query_one(&sql, &[]).await.unwrap().get(0) }
    };
    let cases = [
        Sales { scaled: Some(number("99.994")), ..empty(501) },
        Sales { scaled: Some(number("99.995")), ..empty(502) },
        Sales { scaled: Some(number("1234.5")), ..empty(503) },
        Sales { scaled: Some(number("NaN")), ..empty(504) },
        Sales { maybe: Some(number("1.00")), ..empty(505) },
        Sales { list: Some(::pgsid::PgArray::new(vec![Some(number("999.99"))]).unwrap()), ..empty(506) },
        Sales { list: Some(::pgsid::PgArray::new(vec![Some(number("1e3"))]).unwrap()), ..empty(507) },
        Sales { cost: Some(Price::new(number("-0.004")).unwrap()), ..empty(508) },
        Sales { cost: Some(unchecked(postgres_types::Type::NUMERIC, number("-0.005"))), ..empty(509) },
        Sales { entry: Some(Item::new(&::pgsid::Settings { server_encoding: Some(::pgsid::ServerEncoding::Utf8), ..Default::default() }, ItemFields { amount: Some(number("1000")), label: None }).unwrap()), ..empty(510) },
        Sales { span: Some(span("[1,1000)").await), ..empty(511) },
    ];
    for row in cases {
        let evaluations = SalesCheckInput::from(&row).evaluate();
        let local = validate_checks("sales", evaluations.clone()).err().map_or("stored".to_owned(), |error| error.sqlstate().to_owned());
        let stored = match insert(&client, &row).await {
            Ok(_) => "stored".to_owned(),
            Err(error) => error.code().unwrap_or_else(|| panic!("{error}")).code().to_owned(),
        };
        if local != stored {
            eprintln!("{}: evaluated {local} from {evaluations:?}, the server answered {stored}", row.n);
            failures += 1;
        }
    }
    let direct = SalesCheckInput { exact: CheckValue::Value(number("1.5")), maybe: CheckValue::Value(number("1.50")), ..Default::default() }.evaluate();
    if validate_checks("sales", direct.clone()).map_err(|error| error.sqlstate().to_owned()) != Err("23514".to_owned()) {
        eprintln!("equal numerics evaluated as {direct:?}");
        failures += 1;
    }
    if failures > 0 {
        std::process::exit(1);
    }
    println!("ok");
}
`

const goBinary = process.env['PGSID_GO_BINARY'] ?? 'go'
const goAvailable = spawnSync(goBinary, ['version'], { encoding: 'utf8' }).status === 0
const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const cargoAvailable = spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status === 0

let root: string
let db: PGlite
let server: Awaited<ReturnType<typeof servePglite>>

beforeAll(async () => {
  buildTypescriptRuntime()
  root = await mkdtemp(join(tmpdir(), 'pgsid-numeric-values-'))
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/sales.sql'), queries)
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
  await writeGoModule(root, 'example.com/pgsid-numeric-values')
  await writeRustCrate(root, 'pgsid-numeric-values')
  const built = await buildProject({ baseDirectory: root, settings: { arrayNulls: true } })
  expect(built.state.diagnostics).toEqual([])
  db = await PGlite.create()
  await db.exec(schema)
  server = await servePglite(db)
}, 300_000)

afterAll(async () => {
  await server?.close()
  await db?.close()
  await rm(root, { recursive: true, force: true })
})

type SqlError = { code?: string; constraint?: string; message: string }
type Result = { ok: true; value?: unknown } | { ok: false; error: SqlError }
type Module = Record<string, (...args: unknown[]) => Promise<Result>>
type Numeric = {
  toString(): string
  equals(other: Numeric): boolean
  isIdentical(other: Numeric): boolean
}

// A row's values by their text, which a numeric holds no field of its own to compare by.
const texts = (value: unknown): unknown =>
  value === null || typeof value !== 'object'
    ? value
    : Array.isArray(value)
      ? value.map(texts)
      : isContainer(value)
        ? texts(listsOf(value))
        : value.constructor === Object
          ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, texts(item)]))
          : `${value.constructor.name} ${String(value)}`

it('writes, reads and checks numerics in TypeScript as the server does', async () => {
  const { numeric } = (await import(typescriptRuntimeModule('pg/numeric'))) as {
    numeric(value: string): MadeResult<Numeric, unknown>
  }
  const { fromPglite } = (await import(typescriptRuntimeModule('queryable'))) as {
    fromPglite(db: PGlite): unknown
  }
  const queryable = fromPglite(db)
  const { insertSale } = (await import(
    join(root, 'generated/ts/runtime/sales/InsertSale.ts')
  )) as Module
  const number = (text: string) => must(numeric(text))
  const span = (lower: string, upper: string) =>
    rangeOf({
      empty: false,
      lower: { value: number(lower), inclusive: true },
      upper: { value: number(upper), inclusive: false },
    })
  const empty = {
    exact: number('1'),
    maybe: null,
    scaled: null,
    list: null,
    cost: null,
    entry: null,
    span: null,
    spans: null,
  }
  const row = {
    n: 1,
    exact: number('-10000.50'),
    maybe: number('1e131071'),
    scaled: number('1.005'),
    list: arrayOf([number('0.00'), null, number('NaN')]),
    cost: number('3'),
    entry: item({ amount: number('1.50'), label: 'x' }),
    span: span('-1.50', '2.0'),
    spans: multirangeOf([span('1.0', '2'), span('3.00', 'Infinity')]),
  }
  const back = await insertSale!(queryable, row)
  expect(back.ok).toBe(true)
  expect(texts((back as { value: unknown }).value)).toEqual(
    texts({ ...row, scaled: number('1.01'), cost: number('3.00') }),
  )
  expect(String((back as { value: { maybe: Numeric } }).value.maybe)).toBe(largest)
  // The column rounds to its scale: an equal value comes back at another one.
  const sent = number('1.5')
  const rounded = (await insertSale!(queryable, { ...empty, n: 2, scaled: sent })) as {
    value: { scaled: Numeric }
  }
  expect(String(rounded.value.scaled)).toBe('1.50')
  expect(rounded.value.scaled.equals(sent)).toBe(true)
  expect(rounded.value.scaled.isIdentical(sent)).toBe(false)
  // A nullable numeric column is the numeric or null, and an array's element too.
  const types = await readFile(join(root, 'generated/ts/types/sales/InsertSale.ts'), 'utf8')
  expect(types).toContain('"maybe": _PgsidPg.Numeric | null;')
  expect(types).toContain('"list": _PgsidPg.PgArray<_PgsidPg.Numeric, 1> | null;')

  const cases: [column: string, value: unknown, sql: string][] = [
    ['scaled', number('99.994'), '99.994'],
    ['scaled', number('99.995'), '99.995'],
    ['scaled', number('1234.5'), '1234.5'],
    ['scaled', number('NaN'), "'NaN'"],
    ['maybe', number('1.00'), '1.00'],
    ['list', arrayOf([number('999.99')]), "'{999.99}'"],
    ['list', arrayOf([number('1e3')]), "'{1000}'"],
    ['cost', number('-0.004'), '-0.004'],
    ['cost', number('-0.005'), '-0.005'],
    ['entry', item({ amount: number('1000'), label: null }), 'ROW(1000, NULL)'],
    ['span', span('1', '1000'), "'[1,1000)'"],
    ['span', span('2', '1'), "'[2,1)'"],
  ]
  for (const [index, [column, value, sql]] of cases.entries()) {
    const expected = await db
      .query(`INSERT INTO sales (n, exact, ${column}) VALUES (${31 + index}, 1, ${sql})`)
      .then(
        () => 'stored',
        (error: SqlError) => `${error.code} ${error.constraint ?? ''}`,
      )
    const result = await insertSale!(queryable, { ...empty, n: 11 + index, [column]: value })
    expect(
      result.ok ? 'stored' : `${result.error.code} ${result.error.constraint ?? ''}`,
      `${column} ${sql}`,
    ).toBe(expected)
  }
  const checks = (await import(join(root, 'generated/ts/schema/public/checks.ts'))) as Record<
    string,
    (row: object) => unknown
  >
  expect(
    checks['validatePublicSalesChecks']!({ exact: number('1.5'), maybe: number('1.50') }),
  ).toMatchObject({ ok: false, error: { kind: 'violation', constraint: 'sales_ordered' } })
  expect(checks['validatePublicPriceDomainChecks']!({ value: number('-1') })).toMatchObject({
    ok: false,
    error: { kind: 'violation', constraint: 'price_positive' },
  })
  // A string or a number is no numeric the checks read.
  for (const wrong of ['1.5', 1.5])
    expect(() => checks['evaluatePublicSalesChecks']!({ exact: wrong })).toThrow(TypeError)
  // Text the server sent that is no numeric is a fault where a check first reads it.
  const { decodeNumeric } = (await import(typescriptRuntimeModule('numeric-codec'))) as {
    decodeNumeric(text: string): Numeric
  }
  expect(() =>
    checks['evaluatePublicSalesChecks']!({ exact: decodeNumeric('12x.5'), maybe: number('1') }),
  ).toThrow(/numeric/u)
}, 300_000)

it('types a numeric apart from text, numbers and the absent value', async () => {
  await writeFile(
    join(root, 'usage.ts'),
    `import * as pg from '@pgsid/runtime/pg'
import { numeric, type Numeric, type NumericResult } from '@pgsid/runtime/pg/numeric'
import type { InsertSaleParams } from './generated/ts/types/sales/InsertSale.js'
export function usage(price: pg.Numeric, scale: pg.Int4) {
  const made: Numeric = pg.must(numeric('1.50'))
  const sum: NumericResult = price.add(made)
  const exact: InsertSaleParams['exact'] = made
  const absent: InsertSaleParams['maybe'] = null
  // A scale is the number an int4 column holds, or any number.
  const rounded = [price.round(scale), price.round(2), price.trunc()]
  // @ts-expect-error a typed value is no scale
  price.round(pg.must(pg.int4(2)))
  // @ts-expect-error the constructor takes no null
  numeric(null)
  // @ts-expect-error the constructor takes no number, whose digits are not the ones written
  numeric(1.5)
  // @ts-expect-error a numeric is sent as a numeric value, not its text
  const text: InsertSaleParams['exact'] = '1.50'
  // @ts-expect-error the class has no public constructor
  new pg.Numeric()
  // @ts-expect-error the payload is private
  void price.payload
  return [sum, exact, absent, rounded, text]
}
`,
  )
  await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
  expect(strictestDiagnostics([join(root, 'usage.ts')])).toEqual([])
}, 300_000)

it('reads the payload of a numeric in a CHECK, in each target, with no text between', async () => {
  // The adapter of each target wraps the value it is given; none formats it or parses it.
  const typescript = await readFile(
    join(root, 'generated/ts/schema/pgsid/check-runtime.ts'),
    'utf8',
  )
  const adapter = /export function checkRustNumeric[^]*?\n\}/u.exec(typescript)![0]
  expect(adapter).toContain('_checkRustNumeric.wrapNumeric(value)')
  expect(typescript).not.toMatch(/akeNumericValue|umericText|NumericFromText/u)
  const go = await readFile(join(root, 'generated/go/schema/public/checks.go'), 'utf8')
  expect(go).toContain(
    'func checkPublicNumeric(value pgsid.Numeric) checkruntime.NumericValue {\n\treturn pgsid.WrapNumeric(value)\n}',
  )
  expect(go).not.toContain('checkruntime.NumericText')
  const rust = await readFile(join(root, 'src/db/public.rs'), 'utf8')
  expect(rust).toContain('::pgsid::wrap::numeric(')
  const rustChecks = await readFile(join(root, 'src/db/pgsid/checks.rs'), 'utf8')
  for (const source of [rust, rustChecks])
    expect(source).not.toMatch(/make_numeric_value|numeric_text/u)
})

it.skipIf(!goAvailable)(
  'writes, reads and checks numerics in Go as the server does',
  async () => {
    await writeFile(join(root, 'generated/go/queries/sales/numeric_test.go'), goTest)
    const result = await promisify(execFile)(
      goBinary,
      ['test', '-count=1', '-mod=readonly', './generated/...'],
      {
        cwd: root,
        env: {
          ...process.env,
          GOCACHE: join(sharedTempDirectory, 'pgsid-codegen-go-cache'),
          GOTOOLCHAIN: 'local',
          PGSID_GO_TEST_DATABASE_URL: `postgres://postgres@127.0.0.1:${server.port}/postgres?sslmode=disable`,
        },
        timeout: 240_000,
      },
    ).catch((error: { stdout?: string; stderr?: string }) => {
      throw new Error(`Go tests failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
    })
    expect(result.stdout).toContain('ok')
  },
  300_000,
)

it.skipIf(!cargoAvailable)(
  'writes, reads and checks numerics in Rust as the server does',
  async () => {
    await writeFile(join(root, 'src', 'main.rs'), rustMain)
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
