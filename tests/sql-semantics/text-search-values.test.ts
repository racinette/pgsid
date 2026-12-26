import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import pg from 'pg'
import type * as runtimeIndex from '../../packages/runtime/src/index.js'
import type * as runtimeCodec from '../../packages/runtime/src/text-search-codec.js'
import { must } from '../../packages/runtime/src/pg/must.js'
import type * as runtimePg from '../../packages/runtime/src/pg/index.js'
import type * as runtimeQueryable from '../../packages/runtime/src/queryable.js'
import type * as runtimeSettings from '../../packages/runtime/src/settings.js'
import type { TsqueryNode } from '../../packages/runtime/src/tsquery.js'
import { buildProject } from '../../src/project-runtime.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { domainMade } from '../support/typescript-domains.js'
import { connected } from '../support/connected.js'
import { writeGoModule } from '../support/go-module.js'
import { servePglite } from '../support/pglite-server.js'
import { rustDecoded, writeRustCrate } from '../support/rust-crate.js'
import { strictestDiagnostics } from '../support/strictest-typescript.js'
import { buildTypescriptRuntime, typescriptRuntimeModule } from '../support/typescript-runtime.js'
import { arrayOf } from '../support/typescript-arrays.js'

// tsvector and tsquery values in the three targets against the server: what a text makes, how
// vectors compare, and values exchanged with a server of the encoding UTF8 and one of LATIN1. Each
// case describes a value as one text, which TypeScript, Go and Rust write alike.
const schema = `CREATE DOMAIN doc AS tsvector CONSTRAINT short_doc CHECK (length(VALUE) < 3);
CREATE TYPE searchable AS (v tsvector, q tsquery);
CREATE TABLE held (
  n integer PRIMARY KEY, words tsvector, search tsquery, doc doc, both_of searchable,
  many tsvector[], queries tsquery[],
  CONSTRAINT few_words CHECK (length(words) < 3),
  CONSTRAINT small_search CHECK (numnode(search) < 4)
);
CREATE TABLE trees (
  n integer PRIMARY KEY, search tsquery, queries tsquery[],
  CONSTRAINT other_tree CHECK (search <> 'a & (b & c)'::tsquery)
);
`
const columns = ['words', 'search', 'doc', 'both_of', 'many', 'queries'] as const
const queries = `-- name: InsertHeld :exec
INSERT INTO held (n, ${columns.join(', ')}) VALUES (@n, ${columns.map((name) => `@${name}`).join(', ')});
-- name: GetHeld :one
SELECT n, ${columns.join(', ')} FROM held WHERE n = @n;
-- name: InsertTree :exec
INSERT INTO trees (n, search, queries) VALUES (@n, @search, @queries);
`
const repeated = (count: number, item: (index: number) => string): string =>
  Array.from({ length: count }, (_, index) => item(index)).join(' ')

// Trees of every operator over every other, on either side, each written with all its parentheses.
const grouped = ((): string[] => {
  let state = 20261
  const below = (count: number) => {
    state = (state * 48271) % 2147483647
    return state % count
  }
  const written = (depth: number): string => {
    const kind = depth === 0 ? 0 : below(6)
    if (kind === 0) return ['a', 'b:*A', "'it''s'", 'c:BD'][below(4)]!
    if (kind === 1) return `!(${written(depth - 1)})`
    const operator = kind === 2 ? '|' : kind < 5 ? '&' : `<${below(4)}>`
    return `(${written(depth - 1)}) ${operator} (${written(depth - 1)})`
  }
  const operators = ['&', '|', '<->', '<2>']
  return [
    ...operators.flatMap((outer) =>
      operators.flatMap((inner) => [
        `a ${outer} (b ${inner} c)`,
        `(a ${inner} b) ${outer} c`,
        `!(a ${outer} (b ${inner} !c))`,
      ]),
    ),
    ...Array.from({ length: 150 }, () => written(5)),
  ].filter((text) => text !== 'a & (b & c)')
})()

type Encoding = 'UTF8' | 'SQL_ASCII' | 'LATIN1' | null
type Case = readonly [kind: 'tsvector' | 'tsquery', encoding: Encoding, text: string]
const vectorTexts = [
  'b a a:3 a:1A c:2B,5',
  'a:1A a:1B a:2',
  'a:1D',
  'a:1',
  'a:1A',
  'a:1B',
  'a:2',
  'a:16384',
  'a:99999',
  'a:0',
  'a:x',
  repeated(300, (index) => `a:${index + 1}`),
  'x'.repeat(2046),
  'x'.repeat(2047),
  "'a b':1 'it''s' c\\:d",
  '',
  'The Fat   Rats',
  'a',
  'b',
  'ab',
  'é:1 a:2A 日本',
  "'a",
]
const queryTexts = [
  'fat & (rat | cat)',
  'Fat:AB & !cat:*',
  ' a  &b|c ',
  'a &',
  'a b',
  'a <16385> b',
  '',
  'a <-> b',
  'a <1> b',
  'a <3> !b',
  'a & b',
  'b & a',
  'a:A',
  'a:B',
  'a:*',
  'a',
  'a & (b & c)',
  '(a & b) & c',
  'é:*C | 日本',
]
// Texts beyond ASCII, a text the server cannot hold, and none, under each encoding.
const encodingTexts = ['é', '€', 'a\0b', 'a'] as const
const cases: readonly Case[] = [
  ...vectorTexts.map((text): Case => ['tsvector', 'UTF8', text]),
  ...queryTexts.map((text): Case => ['tsquery', 'UTF8', text]),
  ...([null, 'SQL_ASCII', 'LATIN1', 'UTF8'] as const).flatMap((encoding) =>
    encodingTexts.flatMap((text): Case[] => [
      ['tsvector', encoding, text],
      ['tsquery', encoding, text],
    ]),
  ),
]
const unanswered = (kind: string, encoding: Encoding) =>
  `pgsid: ${kind} is unanswered: ${encoding === null ? "The server's encoding is not known." : `Text beyond ASCII is not evaluated under the server encoding ${encoding}.`} (waits on serverEncoding)`

const goSource = `package held

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"reflect"
	"strings"
	"testing"

	pgsidpgx "example.com/pgsid-text-search/generated/go/queries/pgsid/pgx"
	public "example.com/pgsid-text-search/generated/go/schema/public"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"example.com/pgsidtest"
	pgsid "github.com/racinette/pgsid/go"
)

func some[T any](value T) pgsid.Null[T] { return pgsid.Null[T]{V: value, Valid: true} }

func recovering(call func() string) (text string) {
	defer func() {
		if failure := recover(); failure != nil {
			text = fmt.Sprint(failure)
		}
	}()
	return call()
}

func parts(value pgsid.Tsvector) string {
	var read []string
	for _, lexeme := range value.Lexemes() {
		var positions []string
		for _, at := range lexeme.Positions() {
			positions = append(positions, fmt.Sprintf("%d%s", at.Position(), at.Weight()))
		}
		read = append(read, lexeme.Text()+"@"+strings.Join(positions, ","))
	}
	return strings.Join(read, " ")
}

func tree(node pgsid.TsqueryNode) string {
	switch node.Kind() {
	case pgsid.TsqueryTerm:
		weights := ""
		for _, weight := range node.Weights() {
			weights += weight.String()
		}
		if node.Prefix() {
			weights += "*"
		}
		return "term(" + node.Text() + "," + weights + ")"
	case pgsid.TsqueryNot:
		return "not(" + tree(node.Operand()) + ")"
	case pgsid.TsqueryPhrase:
		return fmt.Sprintf("phrase%d(%s,%s)", node.Distance(), tree(node.Left()), tree(node.Right()))
	}
	return node.Kind().String() + "(" + tree(node.Left()) + "," + tree(node.Right()) + ")"
}

func treeOf(value pgsid.Tsquery) string {
	if root, ok := value.Root(); ok {
		return tree(root)
	}
	return "empty"
}

func under(encoding string) pgsid.Settings {
	switch encoding {
	case "UTF8":
		return pgsid.Settings{ServerEncoding: some(pgsid.ServerEncodingUTF8)}
	case "LATIN1":
		return pgsid.Settings{ServerEncoding: some(pgsid.ServerEncodingLATIN1)}
	case "SQL_ASCII":
		return pgsid.Settings{ServerEncoding: some(pgsid.ServerEncodingSQLASCII)}
	}
	return pgsid.Settings{}
}

func refused(err error) string {
	failure := err.(*pgsid.SQLError)
	return failure.SQLState() + " " + failure.Message()
}

func described(kind string, settings pgsid.Settings, text string) string {
	return recovering(func() string {
		if kind == "tsvector" {
			value, err := pgsid.ParseTsvector(settings, text)
			if err != nil {
				return refused(err)
			}
			return fmt.Sprintf("%s|%s|%d %s", value, value.Key(), value.Len(), parts(value))
		}
		value, err := pgsid.ParseTsquery(settings, text)
		if err != nil {
			return refused(err)
		}
		return value.String() + "|" + treeOf(value)
	})
}

func TestTextMakes(t *testing.T) {
	data, err := os.ReadFile("cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var given struct {
		Cases    [][]string
		Compared []struct{ A, B string; Order int }
		Identical []struct{ A, B string; Same bool }
		Trees     []string
	}
	if err := json.Unmarshal(data, &given); err != nil {
		t.Fatal(err)
	}
	for _, c := range given.Cases {
		if got := described(c[0], under(c[1]), c[2]); got != c[3] {
			t.Errorf("%q under %q makes %q, want %q", c[2], c[1], got, c[3])
		}
	}
	utf8 := under("UTF8")
	for _, c := range given.Compared {
		a, b := pgsid.MustParseTsvector(utf8, c.A), pgsid.MustParseTsvector(utf8, c.B)
		if a.Compare(b) != c.Order || a.Equal(b) != (c.Order == 0) || (a.Key() == b.Key()) != (c.Order == 0) {
			t.Errorf("%s and %s compare as %d", a, b, a.Compare(b))
		}
	}
	for _, c := range given.Identical {
		if pgsid.MustParseTsquery(utf8, c.A).IsIdentical(pgsid.MustParseTsquery(utf8, c.B)) != c.Same {
			t.Errorf("%s and %s", c.A, c.B)
		}
	}
}

func trees(t *testing.T, ctx context.Context, q *Queries, first int32) {
	data, err := os.ReadFile("cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var given struct{ Trees []string }
	if err := json.Unmarshal(data, &given); err != nil {
		t.Fatal(err)
	}
	made := under(os.Getenv("PGSID_ENCODING"))
	for index, text := range append(given.Trees, "a & (b & c)") {
		value := some(pgsid.MustParseTsquery(made, text))
		want := "stored"
		if index == len(given.Trees) {
			want = "local other_tree"
		}
		if got := outcome(q.InsertTree(ctx, InsertTreeParams{N: first + int32(index), Search: value, Queries: some(pgsid.MustNewArray1([]pgsid.Null[pgsid.Tsquery]{value}))})); got != want {
			t.Errorf("%s: %s, want %s", text, got, want)
		}
	}
}

func outcome(err error) string {
	var server *pgconn.PgError
	var violation interface { SQLState() string; Constraint() string }
	switch {
	case err == nil:
		return "stored"
	case errors.As(err, &server):
		return "server " + server.ConstraintName
	case errors.As(err, &violation):
		return "local " + violation.Constraint()
	}
	return err.Error()
}

func exchange(t *testing.T, ctx context.Context, db pgsid.DBTX, first int32) {
	encoding := os.Getenv("PGSID_ENCODING")
	connection, err := pgsid.Connect(ctx, db, pgsid.Settings{})
	if err != nil {
		t.Fatal(err)
	}
	q := New(connection)
	row, err := q.GetHeld(ctx, GetHeldParams{N: some(int32(1))})
	if err != nil {
		t.Fatal(err)
	}
	wait := "pgsid: %s is unanswered: Text beyond ASCII is not evaluated under the server encoding LATIN1. (waits on serverEncoding)"
	vector, query := "2 a@2A é@1D", "and(term(é,),term(b,))"
	if encoding != "UTF8" {
		vector, query = fmt.Sprintf(wait, "tsvector"), fmt.Sprintf(wait, "tsquery")
	}
	for _, value := range []pgsid.Tsvector{row.Words.V, row.Doc.V.Base(), row.BothOf.V.V().V, row.Many.V.List()[1].V} {
		if value.String() != "'a':2A 'é':1" {
			t.Errorf("read as %s", value)
		}
		if got := recovering(func() string { return fmt.Sprintf("%d %s", value.Len(), parts(value)) }); got != vector {
			t.Errorf("the lexemes are %s", got)
		}
	}
	for _, value := range []pgsid.Tsquery{row.Search.V, row.BothOf.V.Q().V, row.Queries.V.List()[0].V} {
		if value.String() != "'é' & 'b'" {
			t.Errorf("read as %s", value)
		}
		if got := recovering(func() string { return treeOf(value) }); got != query {
			t.Errorf("the tree is %s", got)
		}
	}
	params := InsertHeldParams{N: first, Words: row.Words, Search: row.Search, Doc: row.Doc, BothOf: row.BothOf, Many: row.Many, Queries: row.Queries}
	if err := q.InsertHeld(ctx, params); err != nil {
		t.Fatal(err)
	}
	trees(t, ctx, q, 1000*first)
	utf8 := under("UTF8")
	long := pgsid.MustParseTsquery(utf8, "a & b & c")
	var refused *pgsid.SQLError
	clientUTF8 := under(encoding)
	clientUTF8.ClientEncoding = some(pgsid.ClientEncodingUTF8)
	if _, err := public.NewDoc(clientUTF8, pgsid.MustParseTsvector(under(encoding), "a b c")); !errors.As(err, &refused) || pgsidtest.Violated(refused) != "short_doc" {
		t.Errorf("a long document is refused with %v", err)
	}
	for index, c := range []struct { params InsertHeldParams; want string }{
		{InsertHeldParams{}, "stored"},
		{InsertHeldParams{Words: some(pgsid.MustParseTsvector(under(encoding), "a b c"))}, "local few_words"},
		{InsertHeldParams{Search: some(pgsid.MustParseTsquery(under(encoding), "a & b & c"))}, "local small_search"},
		{InsertHeldParams{Queries: some(pgsid.MustNewArray1([]pgsid.Null[pgsid.Tsquery]{some(long), {}}))}, "stored"},
		{InsertHeldParams{Words: some(pgsid.MustParseTsvector(utf8, "é b c"))}, map[bool]string{true: "local few_words", false: "server few_words"}[encoding == "UTF8"]},
	} {
		c.params.N = first + 1 + int32(index)
		if got := outcome(q.InsertHeld(ctx, c.params)); got != c.want {
			t.Errorf("row %d: %s, want %s", index, got, c.want)
		}
	}
}

func TestExchange(t *testing.T) {
	ctx := context.Background()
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
	exchange(t, ctx, conn, 100)
	// The codecs of a pool's connections learn the encoding from the query that reads through them.
	config, err := pgxpool.ParseConfig(os.Getenv("PGSID_GO_TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	if os.Getenv("PGSID_ENCODING") == "UTF8" {
		// PGlite has one session, whose prepared statements a second connection would find taken.
		return
	}
	config.AfterConnect = pgsidpgx.RegisterTypes
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	exchange(t, ctx, pool, 200)
	var words pgsid.Tsvector
	var search pgsid.Tsquery
	if err := conn.QueryRow(ctx, "SELECT $1::tsvector, $2::tsquery", pgx.QueryExecModeSimpleProtocol, pgsid.MustParseTsvector(under("UTF8"), "b:2A a"), pgsid.MustParseTsquery(under("UTF8"), "a | b")).Scan(&words, &search); err != nil || words.String() != "'a' 'b':2A" || search.String() != "'a' | 'b'" {
		t.Errorf("by the simple protocol %s, %s, %v", words, search, err)
	}
	if reflect.TypeOf(words).Comparable() || reflect.TypeOf(search).Comparable() {
		t.Error("the values are comparable")
	}
}
`

const rustSource = `mod db;
mod queries {
    pub mod held;
}

use db::pgsid::{CheckError, QueryError, TsqueryNode, Tsquery, Tsvector};
use db::public::{Doc, Searchable, SearchableFields};
use pgsid::{ServerEncoding, Settings};
use queries::held as q;

${rustDecoded}
fn answered(call: impl FnOnce() -> String) -> String {
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(call)) {
        Ok(text) => text,
        Err(failure) => failure.downcast_ref::<String>().cloned().unwrap(),
    }
}
fn parts(value: &Tsvector) -> String {
    let lexemes: Vec<String> = value
        .lexemes()
        .iter()
        .map(|lexeme| {
            let positions: Vec<String> =
                lexeme.positions().iter().map(|at| format!("{}{}", at.position(), at.weight())).collect();
            format!("{}@{}", lexeme.text(), positions.join(","))
        })
        .collect();
    format!("{} {}", value.len(), lexemes.join(" "))
}
fn tree(node: TsqueryNode) -> String {
    match node {
        TsqueryNode::Term { text, weights, prefix } => format!(
            "term({text},{}{})",
            weights.iter().map(ToString::to_string).collect::<String>(),
            if prefix { "*" } else { "" }
        ),
        TsqueryNode::Not(operand) => format!("not({})", tree(operand.node())),
        TsqueryNode::And(left, right) => format!("and({},{})", tree(left.node()), tree(right.node())),
        TsqueryNode::Or(left, right) => format!("or({},{})", tree(left.node()), tree(right.node())),
        TsqueryNode::Phrase { left, right, distance } => {
            format!("phrase{distance}({},{})", tree(left.node()), tree(right.node()))
        }
    }
}
fn tree_of(value: &Tsquery) -> String {
    value.root().map_or("empty".to_owned(), tree)
}
fn under(encoding: &str) -> Settings {
    let server_encoding = match encoding {
        "UTF8" => Some(ServerEncoding::Utf8),
        "LATIN1" => Some(ServerEncoding::Latin1),
        "SQL_ASCII" => Some(ServerEncoding::SqlAscii),
        _ => None,
    };
    Settings { server_encoding, ..Default::default() }
}
fn described(kind: &str, settings: &Settings, text: &str) -> String {
    let refused = |error: pgsid::SqlError| format!("{} {}", error.code(), error.message());
    answered(|| match kind {
        "tsvector" => Tsvector::parse(settings, text)
            .map_or_else(refused, |value| format!("{value}|{}|{}", value.key(), parts(&value))),
        _ => Tsquery::parse(settings, text).map_or_else(refused, |value| format!("{value}|{}", tree_of(&value))),
    })
}

fn outcome(result: Result<u64, QueryError>) -> String {
    match result {
        Ok(_) => "stored".to_owned(),
        Err(QueryError::Database(error)) => {
            format!("server {}", error.as_db_error().and_then(|error| error.constraint()).unwrap_or(""))
        }
        Err(QueryError::Check(CheckError::Violation { constraint, .. } | CheckError::DomainViolation { constraint, .. })) => {
            format!("local {constraint}")
        }
        Err(error) => format!("{error:?}"),
    }
}

#[tokio::main]
async fn main() {
    std::panic::set_hook(Box::new(|_| {}));
    let mut failures = Vec::new();
    let given: serde_json::Value = serde_json::from_str(include_str!("../cases.json")).unwrap();
    let text = |value: &serde_json::Value| value.as_str().unwrap().to_owned();
    for case in given["cases"].as_array().unwrap() {
        let [kind, encoding, given, want] = [0, 1, 2, 3].map(|index| text(&case[index]));
        let got = described(&kind, &under(&encoding), &given);
        if got != want {
            failures.push(format!("{given:?} under {encoding:?} makes {got:?}, want {want:?}"));
        }
    }
    let utf8 = under("UTF8");
    for case in given["compared"].as_array().unwrap() {
        let [a, b] = ["a", "b"].map(|name| Tsvector::parse(&utf8, &text(&case[name])).unwrap());
        let order = a.cmp(&b);
        if order as i64 != case["order"].as_i64().unwrap() || (a == b) != order.is_eq() || (a.key() == b.key()) != order.is_eq() {
            failures.push(format!("{a} and {b} compare as {order:?}"));
        }
    }
    for case in given["identical"].as_array().unwrap() {
        let [a, b] = ["a", "b"].map(|name| Tsquery::parse(&utf8, &text(&case[name])).unwrap());
        if a.is_identical(&b) != case["same"].as_bool().unwrap() {
            failures.push(format!("{a} and {b}"));
        }
    }

    let url = std::env::var("PGSID_RUST_TEST_DATABASE_URL").unwrap();
    let encoding = std::env::var("PGSID_ENCODING").unwrap();
    let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls).await.unwrap();
    tokio::spawn(connection);
    let client = db::pgsid::Client::connect(client, Settings::default()).await.unwrap();
    let row = q::get_held(&client, &q::GetHeldParams { n: Some(1) }).await.unwrap().unwrap();
    let wait = |name: &str| {
        format!("pgsid: {name} is unanswered: Text beyond ASCII is not evaluated under the server encoding LATIN1. (waits on serverEncoding)")
    };
    let (vector, query) = match encoding.as_str() {
        "UTF8" => ("2 a@2A é@1D".to_owned(), "and(term(é,),term(b,))".to_owned()),
        _ => (wait("tsvector"), wait("tsquery")),
    };
    let both = row.both_of.clone().unwrap();
    let vectors = [
        row.words.clone().unwrap(),
        row.doc.clone().unwrap().into_base(),
        both.v().cloned().unwrap(),
        row.many.clone().unwrap().to_list()[1].clone().unwrap(),
    ];
    for value in &vectors {
        let got = (value.to_string(), answered(|| parts(value)));
        if got != ("'a':2A 'é':1".to_owned(), vector.clone()) {
            failures.push(format!("a vector reads as {got:?}"));
        }
    }
    for value in [row.search.clone().unwrap(), both.q().cloned().unwrap(), row.queries.clone().unwrap().to_list()[0].clone().unwrap()] {
        let got = (value.to_string(), answered(|| tree_of(&value)));
        if got != ("'é' & 'b'".to_owned(), query.clone()) {
            failures.push(format!("a query reads as {got:?}"));
        }
    }
    let none = q::InsertHeldParams { n: 0, words: None, search: None, doc: None, both_of: None, many: None, queries: None };
    let made = under(&encoding);
    let long = Tsquery::parse(&made, "a & b & c").unwrap();
    let words = Tsvector::parse(&made, "a b c").unwrap();
    assert_eq!(Doc::new(&made, words.clone()).unwrap_err().code(), "23514");
    let sent = [
        (
            q::InsertHeldParams {
                words: row.words.clone(),
                search: row.search.clone(),
                doc: row.doc.clone(),
                both_of: Some(Searchable::new(SearchableFields { v: both.v().cloned(), q: both.q().cloned() })),
                many: row.many.clone(),
                queries: row.queries.clone(),
                ..none.clone()
            },
            "stored",
        ),
        (none.clone(), "stored"),
        (q::InsertHeldParams { words: Some(words.clone()), ..none.clone() }, "local few_words"),
        (q::InsertHeldParams { search: Some(long.clone()), ..none.clone() }, "local small_search"),
        (q::InsertHeldParams { doc: Some(unchecked(postgres_types::Type::TS_VECTOR, words)), ..none.clone() }, "server short_doc"),
        (q::InsertHeldParams { queries: Some(::pgsid::PgArray::new(vec![Some(long), None]).unwrap()), ..none.clone() }, "stored"),
        (
            q::InsertHeldParams { words: Some(Tsvector::parse(&utf8, "é b c").unwrap()), ..none.clone() },
            if encoding == "UTF8" { "local few_words" } else { "server few_words" },
        ),
    ];
    for (index, (params, want)) in sent.into_iter().enumerate() {
        let params = q::InsertHeldParams { n: 300 + index as i32, ..params };
        let got = outcome(q::insert_held(&client, &params).await.map(|_| 0));
        if got != want {
            failures.push(format!("row {index}: {got}, want {want}"));
        }
    }
    let trees = given["trees"].as_array().unwrap();
    for (index, tree) in trees.iter().map(text).chain(["a & (b & c)".to_owned()]).enumerate() {
        let search = Some(Tsquery::parse(&made, &tree).unwrap());
        let params = q::InsertTreeParams { n: 300_000 + index as i32, search: search.clone(), queries: Some(::pgsid::PgArray::new(vec![search]).unwrap()) };
        let got = outcome(q::insert_tree(&client, &params).await.map(|_| 0));
        let want = if index == trees.len() { "local other_tree" } else { "stored" };
        if got != want {
            failures.push(format!("{tree}: {got}, want {want}"));
        }
    }
    if !failures.is_empty() {
        eprintln!("{}", failures.join("\\n"));
        std::process::exit(1);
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
const failing = (error: { stdout?: string; stderr?: string }): never => {
  throw new Error(`The program failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
}
const goEnvironment = {
  ...process.env,
  GOCACHE: join(sharedTempDirectory, 'pgsid-codegen-go-cache'),
  GOTOOLCHAIN: 'local',
}
const cargoEnvironment = {
  ...process.env,
  CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target'),
}

let root: string
let db: PGlite
let served: Awaited<ReturnType<typeof servePglite>>
let made: typeof runtimePg
let codec: typeof runtimeCodec
let drivers: typeof runtimeQueryable
let index: typeof runtimeIndex
let settings: typeof runtimeSettings
let query: Record<
  string,
  (db: unknown, params: object) => Promise<runtimeQueryable.Result<unknown, Error>>
>

const under = (encoding: Encoding) =>
  encoding === null ? {} : { serverEncoding: must(settings.serverEncoding(encoding)) }
const vector = (text: string) => must(made.parseTsvector(under('UTF8'), text))
const search = (text: string) => must(made.parseTsquery(under('UTF8'), text))
const parts = (value: runtimePg.Tsvector): string =>
  `${value.length} ${value
    .lexemes()
    .map(
      ({ text, positions }) =>
        `${text}@${positions.map(({ position, weight }) => `${position}${weight}`).join(',')}`,
    )
    .join(' ')}`
const tree = (node: TsqueryNode | null): string => {
  if (node === null) return 'empty'
  if (node.kind === 'term')
    return `term(${node.text},${node.weights.join('')}${node.prefix ? '*' : ''})`
  if (node.kind === 'not') return `not(${tree(node.operand)})`
  return `${node.kind}${node.kind === 'phrase' ? node.distance : ''}(${tree(node.left)},${tree(node.right)})`
}
// A TypeScript string holds a character the evaluator takes only paired, as every text here is.
const described = ([kind, encoding, text]: Case): string => {
  try {
    if (kind === 'tsvector') {
      const result = made.parseTsvector(under(encoding), text)
      if (!result.ok) return `${result.error.code} ${result.error.message}`
      return `${result.value}|${result.value.key()}|${parts(result.value)}`
    }
    const result = made.parseTsquery(under(encoding), text)
    if (!result.ok) return `${result.error.code} ${result.error.message}`
    return `${result.value}|${tree(result.value.root())}`
  } catch (error) {
    if (error instanceof index.UnansweredError) return error.message
    throw error
  }
}

beforeAll(async () => {
  buildTypescriptRuntime()
  root = await mkdtemp(join(tmpdir(), 'pgsid-text-search-'))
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
      queries:
        out:
          queries: src/queries
`,
  )
  await writeGoModule(root, 'example.com/pgsid-text-search')
  await writeRustCrate(root, 'pgsid-text-search')
  await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  query = {}
  for (const name of ['InsertHeld', 'GetHeld', 'InsertTree'])
    Object.assign(query, await import(join(root, `generated/ts/runtime/held/${name}.ts`)))
  made = (await import(typescriptRuntimeModule('pg/index'))) as typeof made
  codec = (await import(typescriptRuntimeModule('text-search-codec'))) as typeof codec
  drivers = (await import(typescriptRuntimeModule('queryable'))) as typeof drivers
  index = (await import(typescriptRuntimeModule('index'))) as typeof index
  settings = (await import(typescriptRuntimeModule('settings'))) as typeof settings
  db = await PGlite.create()
  served = await servePglite(db)
  // What a text makes and how vectors compare, for the other targets to answer the same.
  const { rows: compared } = await db.query(
    `SELECT a, b, sign(tsvector_cmp(a::tsvector, b::tsvector))::integer AS order
      FROM unnest($1::text[]) AS a, unnest($1::text[]) AS b`,
    [comparable],
  )
  const identical = identicalTexts.flatMap((a) =>
    identicalTexts.map((b) => ({ a, b, same: search(a).isIdentical(search(b)) })),
  )
  const given = JSON.stringify({
    cases: cases.map((item) => [item[0], item[1] ?? '', item[2], described(item)]),
    compared,
    identical,
    trees: grouped,
  })
  await writeFile(join(root, 'cases.json'), given)
  await writeFile(join(root, 'generated/go/queries/held/cases.json'), given)
}, 300_000)
afterAll(async () => {
  await served?.close()
  await db?.close()
  await rm(root, { recursive: true, force: true })
})
const comparable = ['', 'a', 'b', 'ab', 'a:1', 'a:1D', 'a:1A', 'a:1B', 'a:2', 'é:1', 'z:1', 'a b']
const identicalTexts = [
  ...['a <-> b', 'a <1> b', 'a <2> b', 'a & b', 'b & a', 'a:A', 'a:B', 'a:*', 'a'],
  ...['a & (b & c)', '(a & b) & c', '!a', ''],
]

it('makes of a text what the server makes of it', async () => {
  for (const item of cases) {
    const [kind, encoding, text] = item
    const answer = described(item)
    if (encoding === null || (encoding !== 'UTF8' && /[^\0-\x7f]/u.test(text))) {
      const refused = text === '€' && encoding === 'LATIN1'
      expect(answer, `${text} under ${encoding}`).toBe(
        refused
          ? '22P05 character with byte sequence 0xe2 0x82 0xac in encoding "UTF8" has no equivalent in encoding "LATIN1"'
          : unanswered(kind, encoding),
      )
      continue
    }
    const server = await db
      .query<{ text: string }>(`SELECT CAST($1::text AS ${kind})::text AS text`, [text])
      .then(
        ({ rows }) => rows[0]!.text,
        (error: { code: string; message: string }) => `${error.code} ${error.message}`,
      )
    if (text.includes('\0')) {
      expect(answer).toBe('22021 invalid byte sequence for encoding "UTF8": 0x00')
      continue
    }
    if (kind === 'tsvector' && !/^\d/u.test(server)) {
      const { rows } = await db.query<{ parts: string }>(
        `SELECT count(*) || ' ' || coalesce(string_agg(lexeme || '@' || coalesce((
            SELECT string_agg(p || w, ',' ORDER BY i) FROM unnest(positions, weights) WITH ORDINALITY AS u(p, w, i)
          ), ''), ' ' ORDER BY ordinality), '') AS parts
          FROM unnest($1::text::tsvector) WITH ORDINALITY`,
        [text],
      )
      expect(answer).toBe(`${server}|${server}|${rows[0]!.parts}`)
    } else
      expect(answer.split('|term(')[0]!.startsWith(server), `${answer} and ${server}`).toBe(true)
  }
})

it('gives the tree of a query', () => {
  for (const [text, expected] of [
    ['', 'empty'],
    ['Fat:AB & !cat:*', 'and(term(Fat,AB),not(term(cat,*)))'],
    [' a  &b|c ', 'or(and(term(a,),term(b,)),term(c,))'],
    ['a <3> !b', 'phrase3(term(a,),not(term(b,)))'],
    ['a & (b & c)', 'and(term(a,),and(term(b,),term(c,)))'],
    ['a:DCBA', 'term(a,ABCD)'],
  ] as const)
    expect(tree(search(text).root())).toBe(expected)
  // A tree is as deep as its operators are many, and is read all the same.
  const deep = search(Array.from({ length: 5000 }, () => 'a').join(' & ')).root()
  expect(deep?.kind).toBe('and')
})

it('compares vectors as the server does, and queries by their trees', async () => {
  const { rows } = await db.query<{ a: string; b: string; order: number }>(
    `SELECT a, b, sign(tsvector_cmp(a::tsvector, b::tsvector))::integer AS order
      FROM unnest($1::text[]) AS a, unnest($1::text[]) AS b`,
    [comparable],
  )
  expect(rows).toHaveLength(comparable.length ** 2)
  for (const { a, b, order } of rows) {
    const [left, right] = [vector(a), vector(b)]
    expect(
      [left.compare(right), left.equals(right), left.key() === right.key()],
      `${a} and ${b}`,
    ).toEqual([order, order === 0, order === 0])
  }
  for (const [a, b, same, printed] of [
    ['a <-> b', 'a <1> b', true, true],
    ['a & b', 'b & a', false, false],
    ['a:A', 'a:B', false, false],
    ['a:*', 'a', false, false],
    ['a & (b & c)', '(a & b) & c', false, true],
  ] as const) {
    expect(search(a).isIdentical(search(b)), `${a} and ${b}`).toBe(same)
    expect(String(search(a)) === String(search(b)), `${a} and ${b}`).toBe(printed)
  }
  const elsewhere = must(made.parseTsvector(under('LATIN1'), 'a'))
  for (const call of [() => vector('a').equals(elsewhere), () => vector('a').compare(elsewhere)])
    expect(call).toThrow('two server encodings, UTF8 and LATIN1')
  expect(search('a').isIdentical(must(made.parseTsquery(under('SQL_ASCII'), 'a')))).toBe(true)
})

it('keeps what the server sent, and reads none of it to send it back', () => {
  // A text no server sends shows that nothing reads it.
  const text = "no 'text search value"
  const words = codec.decodeTsvector(text, under('UTF8'))!
  const tree = codec.decodeTsquery(text, under('UTF8'))!
  expect([String(words), codec.encodeTsvector(words, 'words')]).toEqual([text, text])
  expect([String(tree), codec.encodeTsquery(tree, 'search')]).toEqual([text, text])
  for (const _ of [1, 2]) {
    expect(() => words.lexemes()).toThrow('The server sent text that is no tsvector')
    expect(() => tree.root()).toThrow('The server sent text that is no tsquery')
  }
  // A value read without the encoding of its server is passed along all the same.
  const unknown = codec.decodeTsvector("'a':2A 'é':1")!
  expect(codec.encodeTsvector(unknown, 'words')).toBe("'a':2A 'é':1")
  expect(() => unknown.lexemes()).toThrow(unanswered('tsvector', null))
  // The server holds a lexeme its input refuses, which a value of it gives.
  const long = `'${'x'.repeat(2047)}'`
  expect(codec.decodeTsvector(long, under('UTF8'))!.lexemes()[0]!.text).toHaveLength(2047)
  expect(JSON.stringify({ words: vector('b a:1'), search: search('a|b') })).toBe(
    `{"words":"'a':1 'b'","search":"'a' | 'b'"}`,
  )
})

it('types the values apart from text, and a query without an equality', async () => {
  await writeFile(
    join(root, 'usage.ts'),
    `import * as pg from '@pgsid/runtime/pg'
import { settings as known } from '@pgsid/runtime'
import type { InsertHeldParams } from './generated/ts/types/held/InsertHeld.js'
const settings = { serverEncoding: pg.must(known.serverEncoding('UTF8')) }
const words = pg.must(pg.parseTsvector(settings, 'a:1A'))
const search = pg.must(pg.parseTsquery(settings, 'a'))
export const right: Pick<InsertHeldParams, 'words' | 'search'> = { words, search }
export const weight: pg.TsWeight | undefined = words.lexemes()[0]?.positions[0]?.weight
export const root: pg.TsqueryNode | null = search.root()
export const nulls = [pg.nullTsvector, pg.nullTsquery]
// @ts-expect-error a text is no vector
export const text: pg.Tsvector = 'a'
// @ts-expect-error a vector is no query
export const other: pg.Tsquery = words
// @ts-expect-error the settings are required
pg.parseTsvector('a')
// @ts-expect-error a query has no equality
search.equals(search)
// @ts-expect-error a query has no order
search.compare(search)
// @ts-expect-error a query has no key
search.key()
`,
  )
  expect(strictestDiagnostics([join(root, 'usage.ts')])).toEqual([])
})

it.skipIf(!goAvailable)(
  'has no == in Go, nor a parse of text alone',
  async () => {
    const file = join(root, 'generated/go/queries/held/bad_test.go')
    for (const [line, message] of [
      ['_ = pgsid.Tsquery{} == pgsid.Tsquery{}', 'cannot be compared'],
      ['_ = pgsid.Tsvector{} == pgsid.Tsvector{}', 'cannot be compared'],
      ['pgsid.ParseTsvector("a")', 'not enough arguments in call'],
    ] as const) {
      await writeFile(
        file,
        `package held\n\nimport pgsid "github.com/racinette/pgsid/go"\n\nfunc bad() { ${line} }\n`,
      )
      const failed = await run(goBinary, ['vet', './generated/go/queries/held'], {
        cwd: root,
        env: goEnvironment,
      }).then(
        () => 'compiled',
        (error: { stderr: string }) => error.stderr,
      )
      await rm(file)
      expect(failed).toContain(message)
    }
  },
  300_000,
)

describe.each([
  { encoding: 'UTF8', skipped: false },
  { encoding: 'LATIN1', skipped: serverUrl === undefined },
] as const)('a server of the encoding $encoding', ({ encoding, skipped }) => {
  if (skipped) return it.skip('needs a server', () => {})
  const utf8 = encoding === 'UTF8'
  const database = `pgsid_enc_probe_ts_${randomBytes(4).toString('hex')}`
  let client: pg.Client
  let url: string

  beforeAll(async () => {
    url = `postgres://postgres@127.0.0.1:${served.port}/postgres?sslmode=disable`
    if (!utf8) {
      const administrator = new pg.Client({ connectionString: serverUrl })
      await administrator.connect()
      await administrator.query(
        `CREATE DATABASE ${database} ENCODING '${encoding}' LOCALE 'C' TEMPLATE template0`,
      )
      await administrator.end()
      const at = new URL(serverUrl!)
      at.pathname = `/${database}`
      at.searchParams.set('sslmode', 'disable')
      url = at.href
    }
    client = new pg.Client({ connectionString: url })
    await client.connect()
    expect((await client.query('SHOW server_encoding')).rows).toEqual([
      { server_encoding: encoding },
    ])
    await client.query(schema)
    await client.query(
      `INSERT INTO held VALUES (1, $1::tsvector, $2::tsquery, $1::tsvector, ROW($1::tsvector, $2::tsquery)::searchable,
        ARRAY[NULL, $1::tsvector], ARRAY[$2::tsquery])`,
      ["'é':1 'a':2A", "'é' & b"],
    )
  }, 120_000)
  afterAll(async () => {
    await client?.end()
    if (utf8) return
    const administrator = new pg.Client({ connectionString: serverUrl })
    await administrator.connect()
    await administrator.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`)
    await administrator.end()
  })
  // The rows sent back hold what the server holds for the first.
  const same = async (first: number) => {
    const { rows } = await client.query<{ same: boolean }>(
      `SELECT ${columns.map((name) => `h.${name}::text = f.${name}::text`).join(' AND ')} AS same
        FROM held h, held f WHERE h.n = $1 AND f.n = 1`,
      [first],
    )
    expect(rows).toEqual([{ same: true }])
  }

  // The rows hold the trees the texts give the server, which the value made of each was sent as.
  const sameTrees = async (first: number) => {
    const { rows } = await client.query<{ text: string; search: boolean; queries: boolean }>(
      `SELECT text, tsquerysend(search) = tsquerysend(text::tsquery) AS search,
          tsquerysend(queries[1]) = tsquerysend(text::tsquery) AS queries
        FROM unnest($2::text[]) WITH ORDINALITY AS given(text, at) LEFT JOIN trees ON n = $1 + at - 1`,
      [first, grouped],
    )
    expect(rows).toHaveLength(grouped.length)
    expect(rows.filter((row) => row.search !== true || row.queries !== true)).toEqual([])
  }

  it('sends the tree it checks, which the server judges alike', async () => {
    const connection = await connected(drivers.fromPg(client))
    const insert = (n: number, text: string) => {
      const value = must(made.parseTsquery(under(encoding), text))
      return query['insertTree']!(connection, { n, search: value, queries: arrayOf([value]) })
    }
    for (const [at, text] of grouped.entries())
      expect(await insert(1000 + at, text), text).toMatchObject({ ok: true })
    await sameTrees(1000)
    // The two print the same; one is what the CHECK refuses.
    expect(await insert(999, 'a & (b & c)')).toMatchObject({
      ok: false,
      error: { constraint: 'other_tree' },
    })
    const sent = codec.encodeTsquery(must(made.parseTsquery(under(encoding), 'a & (b & c)')), 'q')
    for (const [text, refused] of [
      [sent, true],
      ['(a & b) & c', false],
    ] as const) {
      const answer = await client.query('INSERT INTO trees VALUES (998, $1)', [text]).then(
        () => null,
        (error: { constraint?: string }) => error.constraint,
      )
      expect(answer).toBe(refused ? 'other_tree' : null)
    }
  })

  it('exchanges values in TypeScript, alone and in each container', async () => {
    const connection = await connected(drivers.fromPg(client))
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
    const read = await query['getHeld']!(connection, { n: 1 })
    if (!read.ok) throw read.error
    const row = read.value as {
      words: runtimePg.Tsvector
      search: runtimePg.Tsquery
      doc: runtimePg.Tsvector
      both_of: { v: runtimePg.Tsvector; q: runtimePg.Tsquery }
      many: runtimePg.PgArray<runtimePg.Tsvector, 1>
      queries: runtimePg.PgArray<runtimePg.Tsquery, 1>
    }
    for (const value of [row.words, row.doc, row.both_of.v, row.many.at(2)!]) {
      expect(String(value)).toBe("'a':2A 'é':1")
      if (utf8) expect(parts(value)).toBe('2 a@2A é@1D')
      else expect(() => value.lexemes()).toThrow(unanswered('tsvector', encoding))
    }
    for (const value of [row.search, row.both_of.q, row.queries.at(1)!]) {
      expect(String(value)).toBe("'é' & 'b'")
      if (utf8) expect(tree(value.root())).toBe('and(term(é,),term(b,))')
      else expect(() => value.root()).toThrow(unanswered('tsquery', encoding))
    }
    expect(await query['insertHeld']!(connection, { ...row, n: 10 })).toMatchObject({ ok: true })
    await same(10)
    const empty = Object.fromEntries(columns.map((name) => [name, null]))
    const long = must(made.parseTsvector(under(encoding), 'a b c'))
    // A value of the domain is one its constructor made, and one forced past it is the server's to refuse.
    const types = (await import(join(root, 'generated/ts/schema/public/types.ts'))) as object
    expect(domainMade(types, 'doc', long, under(encoding))).toMatchObject({
      ok: false,
      error: { constraint: 'short_doc' },
    })
    for (const [n, change, calls, constraint] of [
      [11, {}, 1, undefined],
      [12, { words: long }, 0, 'few_words'],
      [13, { doc: long }, 1, 'short_doc'],
      [14, { search: must(made.parseTsquery(under(encoding), 'a&b&c')) }, 0, 'small_search'],
      // Text beyond ASCII on a server the evaluator does not read it for is left to that server.
      [15, { words: vector('é b c') }, utf8 ? 0 : 1, 'few_words'],
      [16, { many: arrayOf([long, null]) }, 1, undefined],
    ] as const) {
      sent = 0
      const result = await query['insertHeld']!(counted, { n, ...empty, ...change })
      expect([
        sent,
        result.ok ? undefined : (result.error as { constraint?: string }).constraint,
      ]).toEqual([calls, constraint])
    }
  })

  it.skipIf(!goAvailable)(
    'makes and exchanges values in Go',
    async () => {
      await writeFile(join(root, 'generated/go/queries/held/held_test.go'), goSource)
      await run(goBinary, ['test', '-count=1', '-mod=readonly', './generated/...'], {
        cwd: root,
        env: {
          ...goEnvironment,
          PGSID_GO_TEST_DATABASE_URL: `${url}&client_encoding=UTF8`,
          PGSID_ENCODING: encoding,
        },
        timeout: 240_000,
      }).catch(failing)
      await same(100)
      await sameTrees(100_000)
      if (!utf8) await same(200)
    },
    300_000,
  )

  it.skipIf(!cargoAvailable)(
    'makes and exchanges values in Rust',
    async () => {
      await writeFile(join(root, 'src/main.rs'), rustSource)
      const result = await run(cargo, ['run', '--offline', '--quiet'], {
        cwd: root,
        env: { ...cargoEnvironment, PGSID_RUST_TEST_DATABASE_URL: url, PGSID_ENCODING: encoding },
        timeout: 900_000,
        maxBuffer: 64 * 1024 * 1024,
      }).catch(failing)
      expect(result.stdout).toContain('ok')
      await same(300)
      await sameTrees(300_000)
    },
    1_000_000,
  )
})

it.skipIf(!cargoAvailable)(
  'has no == of a query in Rust, nor a parse of text alone',
  async () => {
    for (const [line, message] of [
      ['fn bad(a: pgsid::Tsquery) -> bool { a == a }', 'cannot be applied to type'],
      ['fn bad() { let _ = pgsid::Tsvector::parse("a"); }', 'takes 2 arguments'],
    ] as const) {
      await writeFile(join(root, 'src/main.rs'), `${line}\nfn main() {}\n`)
      const failed = await run(cargo, ['check', '--offline', '--quiet'], {
        cwd: root,
        env: cargoEnvironment,
      }).then(
        () => 'compiled',
        (error: { stderr: string }) => error.stderr,
      )
      expect(failed).toContain(message)
    }
  },
  600_000,
)
