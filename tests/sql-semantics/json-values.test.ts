import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import pg from 'pg'
import type * as runtimeIndex from '../../packages/runtime/src/index.js'
import type * as runtimeCodec from '../../packages/runtime/src/json-codec.js'
import type * as runtimePg from '../../packages/runtime/src/pg/index.js'
import { must } from '../../packages/runtime/src/pg/must.js'
import type * as runtimeQueryable from '../../packages/runtime/src/queryable.js'
import type * as runtimeSettings from '../../packages/runtime/src/settings.js'
import { buildProject } from '../../src/project-runtime.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { connected } from '../support/connected.js'
import { writeGoModule } from '../support/go-module.js'
import { servePglite } from '../support/pglite-server.js'
import { rustDecoded, writeRustCrate } from '../support/rust-crate.js'
import { strictestDiagnostics } from '../support/strictest-typescript.js'
import {
  buildTypescriptRuntime,
  placeTypescriptRuntime,
  typescriptRuntimeModule,
} from '../support/typescript-runtime.js'
import { arraysOf } from '../support/typescript-arrays.js'
import { compositeOf } from '../support/typescript-composites.js'

// json and jsonb values in the three targets against the server: what a text makes, which documents
// are equal, and values exchanged alone and in each container with servers of the encodings UTF8 and
// LATIN1. Each case describes a value as one text, which TypeScript, Go and Rust write alike.
const schema = `CREATE DOMAIN tagged AS jsonb CONSTRAINT no_tag_none CHECK (VALUE ->> 'tag' <> 'none');
CREATE TYPE boxed AS (x jsonb, y json);
CREATE TABLE held (
  n integer PRIMARY KEY, j json, b jsonb, d tagged, box boxed, js json[], bs jsonb[], boxes boxed[], ds tagged[],
  CONSTRAINT no_none CHECK (b ->> 'tag' <> 'none'),
  CONSTRAINT no_raw CHECK (j::text <> ' "raw"'),
  CONSTRAINT few CHECK (cardinality(bs) <> 9),
  CONSTRAINT few_json CHECK (cardinality(js) <> 9),
  CONSTRAINT box_full CHECK (((box).x ->> 'tag') <> 'none')
);
CREATE TABLE event (n integer PRIMARY KEY, payload jsonb NOT NULL);
`
const columns = ['j', 'b', 'd', 'box', 'js', 'bs', 'boxes', 'ds'] as const
const queries = `-- name: InsertHeld :exec
INSERT INTO held (n, ${columns.join(', ')}) VALUES (@n, ${columns.map((name) => `@${name}`).join(', ')});
-- name: GetHeld :one
SELECT n, ${columns.join(', ')} FROM held WHERE n = @n;
-- name: AddEvent :exec
INSERT INTO event (n, payload) VALUES (@n, @payload);
-- name: GetEvent :one
SELECT payload FROM event WHERE n = @n;
-- name: EchoJson :one
SELECT @j::json AS j, @b::jsonb AS b;
`

type Encoding = 'UTF8' | 'SQL_ASCII' | 'LATIN1' | null
type Kind = 'json' | 'jsonb'
type Case = readonly [kind: Kind, encoding: Encoding, text: string]
const nested = (depth: number) => '['.repeat(depth) + ']'.repeat(depth)
const long = '12345678901234567890.123456789012345678901234567890'
const messy = ' { "b" : 1.00, "a":[1 ,2], "b": 2 } '
const texts = [
  messy,
  '{"b":1,"aa":2,"c":3}',
  '1.0',
  '1.00',
  '-0',
  '1e2',
  '1E-3',
  '-1.50e+2',
  long,
  'null',
  ' null ',
  'true',
  '[]',
  '{}',
  '[[],{},"",0]',
  '"\\u0000"',
  '"\\ud83d"',
  '"\\ud83d\\ude0a"',
  '"\\u00e9"',
  '"é日😊"',
  '"\u2028\u007f"',
  '{"é":1,"ab":2}',
  '"a\\/b\\"\\\\\\n\\t\\b\\f\\r"',
  '{"a":1,}',
  '[1,]',
  '',
  '  ',
  'NaN',
  '01',
  '1.',
  '.5',
  '+1',
  "'a'",
  '"a\nb"',
  '"\\x"',
  '"\\u12"',
  '{"a" 1}',
  '{a:1}',
  '[1] 2',
  'tru',
  '\ufeff1',
  '\u00a01',
  '"open',
  'a\0b',
  nested(500),
]
// What the server's stack, encoding or key order decides, each left unanswered.
const undecided: readonly Case[] = [
  ...(['json', 'jsonb'] as const).flatMap((kind): Case[] => [
    [kind, null, '"é"'],
    [kind, 'UTF8', nested(501)],
  ]),
  ['jsonb', 'LATIN1', '"\\u00e9"'],
  ['jsonb', 'LATIN1', '{"é":1,"ab":2}'],
]
const cases: readonly Case[] = [
  ...(['json', 'jsonb'] as const).flatMap((kind) =>
    texts.map((text): Case => [kind, 'UTF8', text]),
  ),
  ...(['json', 'jsonb'] as const).flatMap((kind) =>
    (['LATIN1', 'SQL_ASCII'] as const).flatMap((encoding): Case[] => [
      [kind, encoding, '"é"'],
      [kind, encoding, '"\\u0041"'],
    ]),
  ),
  ['json', 'LATIN1', '"€"'],
  ['jsonb', 'LATIN1', '"€"'],
  ...undecided,
]

// Documents of which many are equal and written apart: a seeded walk, the same on every run.
const documents = (() => {
  let seed = 20250918
  const pick = <T>(from: readonly T[]): T => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
    return from[(seed >>> 8) % from.length]!
  }
  const scalars = ['0', '-0', '0.0', '1', '1.0', '1.00', '10', '1e1', '100', '1e2', '100.0', '0.1']
    .concat(['1e-1', '0.10', '-1', '-1.0', '"1"', '""', '"a"', '"\\u0061"', '"é"', '"\\u00e9"'])
    .concat(['null', 'true', 'false', '"null"', '"1.0"', '"[1]"'])
  const keys = ['"a"', '"\\u0061"', '"b"', '"ab"', '"é"', '""']
  const build = (depth: number): string => {
    const kind = depth === 0 ? 0 : pick([0, 1, 1, 2, 2])
    if (kind === 0) return pick(scalars)
    const items = Array.from({ length: pick([0, 1, 1, 2]) }, () => build(depth - 1))
    return kind === 1
      ? `[${items.join(', ')}]`
      : `{${items.map((v) => `${pick(keys)}:${v}`).join(',')}}`
  }
  const small = Array.from({ length: 260 }, () => build(2))
  return [
    ...new Set([
      ...scalars,
      ...scalars.map((s) => `[${s}]`),
      ...scalars.map((s) => `{"k":${s}}`),
      ...small,
    ]),
  ]
})()

const quoted = (given: readonly string[]) => given.map((text) => JSON.stringify(text)).join(', ')
// What is written and read back, as Go and Rust write strings. None turns on the server's encoding.
const roundTexts = [
  '{"b": 1, "aa": [2, null]}',
  messy,
  'null',
  ' null ',
  long,
  '"é \\"q\\""',
  '[]',
  ' {"k" : "v"}',
]

const goSource = `package held

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"reflect"
	"testing"

	pgsidpgx "example.com/pgsid-json/generated/go/queries/pgsid/pgx"
	public "example.com/pgsid-json/generated/go/schema/public"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"example.com/pgsidtest"
	pgsid "github.com/racinette/pgsid/go"
)

func some[T any](value T) pgsid.Null[T] { return pgsid.Null[T]{V: value, Valid: true} }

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

func described(kind, encoding, text string) (answer string) {
	defer func() {
		if failure := recover(); failure != nil {
			answer = fmt.Sprint(failure)
		}
	}()
	var value fmt.Stringer
	var err error
	if kind == "json" {
		value, err = pgsid.ParseJSON[any](under(encoding), text)
	} else {
		value, err = pgsid.ParseJSONB[any](under(encoding), text)
	}
	var refused *pgsid.SQLError
	if errors.As(err, &refused) {
		return refused.SQLState() + " " + refused.Message()
	}
	return "|" + value.String()
}

func given(t *testing.T, name string) (rows [][]string) {
	data, err := os.ReadFile(name)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(data, &rows); err != nil {
		t.Fatal(err)
	}
	return rows
}

func TestTextMakes(t *testing.T) {
	for _, c := range given(t, "cases.json") {
		if got := described(c[0], c[1], c[2]); got != c[3] {
			t.Errorf("%s %q under %q makes %q, want %q", c[0], c[2], c[1], got, c[3])
		}
	}
}

func TestKeysAndEquality(t *testing.T) {
	rows := given(t, "keys.json")
	values := make([]pgsid.JSONB[any], len(rows))
	for index, row := range rows {
		values[index] = pgsid.MustParseJSONB[any](under("UTF8"), row[0])
		if got := values[index].Key(); got != row[1] {
			t.Errorf("the key of %s is %q, want %q", row[0], got, row[1])
		}
	}
	for left, value := range values {
		for right, other := range values {
			if want := rows[left][1] == rows[right][1]; value.Equal(other) != want {
				t.Errorf("%s equals %s: %t", value, other, !want)
			}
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
	connection, err := pgsid.Connect(ctx, conn, pgsid.Settings{})
	if err != nil {
		t.Fatal(err)
	}
	q := New(connection)
	made := under(os.Getenv("PGSID_ENCODING"))
	made.ClientEncoding = some(pgsid.ClientEncodingUTF8)
	texts := []string{${quoted(roundTexts)}}
	row := func(n int, text string) InsertHeldParams {
		j, b := some(pgsid.MustParseJSON[any](made, text)), some(pgsid.MustParseJSONB[any](made, text))
		// Whether a text beyond ASCII has the tag is decided for a UTF8 server alone.
		tagged := pgsidtest.Sent[public.Tagged](pgtype.JSONBOID, b.V.String())
		if made.ServerEncoding.V == pgsid.ServerEncodingUTF8 {
			tagged = public.MustNewTagged(made, b.V)
		}
		d, box := some(tagged), some(public.NewBoxed(public.BoxedFields{X: b, Y: j}))
		return InsertHeldParams{
			N: int32(n), J: j, B: b, D: d, Box: box, Js: some(pgsid.MustNewArray1([]pgsid.Null[pgsid.JSON[any]]{{}, j})), Bs: some(pgsid.MustNewArray1([]pgsid.Null[pgsid.JSONB[any]]{{}, b})),
			Boxes: some(pgsid.MustNewArray1([]pgsid.Null[public.Boxed]{box})), Ds: some(pgsid.MustNewArray1([]pgsid.Null[public.Tagged]{{}, d})),
		}
	}
	whole := os.Getenv("PGSID_WHOLE_SERVER") != ""
	names := []string{"n", ${quoted(columns)}}
	for index, text := range texts {
		p := row(100+index, text)
		if err := q.InsertHeld(ctx, p); err != nil {
			t.Fatalf("%q: %v", text, err)
		}
		back, err := q.GetHeld(ctx, GetHeldParams{N: some(p.N)})
		if err != nil {
			t.Fatal(err)
		}
		for _, value := range []pgsid.JSON[any]{back.J.V, back.Box.V.Y().V, back.Js.V.List()[1].V, back.Boxes.V.List()[0].V.Y().V} {
			if !value.IsIdentical(p.J.V) {
				t.Errorf("json %q comes back as %q", text, value)
			}
		}
		for _, value := range []pgsid.JSONB[any]{back.B.V, back.D.V.Base(), back.Box.V.X().V, back.Bs.V.List()[1].V, back.Boxes.V.List()[0].V.X().V, back.Ds.V.List()[1].V.Base()} {
			if !value.IsIdentical(p.B.V) || !value.Equal(p.B.V) || value.Key() != p.B.V.Key() {
				t.Errorf("jsonb %q comes back as %q", text, value)
			}
		}
		var want any
		if err := json.Unmarshal([]byte(text), &want); err != nil {
			t.Fatal(err)
		}
		if got, err := back.B.V.Value(); err != nil || !reflect.DeepEqual(got, want) {
			t.Errorf("%q decodes into %v: %v", text, got, err)
		}
		// What was read is sent on as it came.
		if err := q.InsertHeld(ctx, InsertHeldParams{N: int32(120 + index), J: back.J, B: back.B, D: back.D, Box: back.Box, Js: back.Js, Bs: back.Bs, Boxes: back.Boxes, Ds: back.Ds}); err != nil {
			t.Fatal(err)
		}
		if whole {
			p = row(140+index, text)
			if _, err := conn.CopyFrom(ctx, pgx.Identifier{"held"}, names, pgx.CopyFromRows([][]any{{p.N, p.J, p.B, p.D, p.Box, p.Js, p.Bs, p.Boxes, p.Ds}})); err != nil {
				t.Errorf("%q copied: %v", text, err)
			}
		}
	}
	none, err := q.EchoJson(ctx, EchoJsonParams{})
	if err != nil || none.J.Valid || none.B.Valid {
		t.Errorf("NULL comes back as %v: %v", none, err)
	}
	zero, err := q.EchoJson(ctx, EchoJsonParams{J: some(pgsid.JSON[any]{}), B: some(pgsid.JSONB[any]{})})
	if err != nil || zero.J.V.String() != "null" || zero.B.V.String() != "null" {
		t.Errorf("a zero value comes back as %v: %v", zero, err)
	}
	tagged := some(pgsid.MustParseJSONB[any](made, "{\\"tag\\":\\"none\\"}"))
	var refused *pgsid.SQLError
	if _, err := public.NewTagged(made, tagged.V); !errors.As(err, &refused) || pgsidtest.Violated(refused) != "no_tag_none" {
		t.Errorf("no_tag_none: %v", err)
	}
	for want, params := range map[string]InsertHeldParams{
		"no_none":     {N: 190, B: tagged},
		"box_full":    {N: 190, Box: some(public.NewBoxed(public.BoxedFields{X: tagged}))},
		"no_raw":      {N: 190, J: some(pgsid.MustParseJSON[any](made, " \\"raw\\""))},
	} {
		var violation interface{ SQLState() string; Constraint() string }
		if err := q.InsertHeld(ctx, params); !errors.As(err, &violation) || violation.Constraint() != want {
			t.Errorf("%s: %v", want, err)
		}
	}
}
`

const rustSource = `mod db;
mod queries {
    pub mod held;
}

use db::pgsid::{CheckError, Json, Jsonb, QueryError};
use db::public::{Boxed, BoxedFields, Tagged};
use pgsid::{ServerEncoding, Settings};
use queries::held as q;

${rustDecoded}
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
    let made = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| match kind {
        "json" => Json::<serde_json::Value>::parse(settings, text).map(|value| format!("|{value}")),
        _ => Jsonb::<serde_json::Value>::parse(settings, text).map(|value| format!("|{value}")),
    }));
    match made {
        Ok(Ok(answer)) => answer,
        Ok(Err(error)) => format!("{} {}", error.code(), error.message()),
        Err(failure) => failure.downcast_ref::<String>().cloned().unwrap(),
    }
}

#[tokio::main]
async fn main() {
    std::panic::set_hook(Box::new(|info| {
        if info.payload().downcast_ref::<String>().is_none_or(|text| !text.starts_with("pgsid: ")) {
            eprintln!("{info}");
        }
    }));
    let mut failures = Vec::new();
    let given: Vec<[String; 4]> = serde_json::from_str(include_str!("../cases.json")).unwrap();
    for [kind, encoding, text, want] in given {
        let got = described(&kind, &under(&encoding), &text);
        if got != want {
            failures.push(format!("{kind} {text:?} under {encoding:?} makes {got:?}, want {want:?}"));
        }
    }
    let given: Vec<[String; 2]> = serde_json::from_str(include_str!("../keys.json")).unwrap();
    let values: Vec<Jsonb> = given.iter().map(|[text, _]| Jsonb::parse(&under("UTF8"), text).unwrap()).collect();
    for (value, [text, key]) in values.iter().zip(&given) {
        if value.key() != *key {
            failures.push(format!("the key of {text} is {}, want {key}", value.key()));
        }
        for (other, [_, other_key]) in values.iter().zip(&given) {
            if (value == other) != (key == other_key) {
                failures.push(format!("{value} equals {other}: {}", value == other));
            }
        }
    }
    let url = std::env::var("PGSID_RUST_TEST_DATABASE_URL").unwrap();
    let made = under(&std::env::var("PGSID_ENCODING").unwrap());
    let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls).await.unwrap();
    tokio::spawn(connection);
    let client = db::pgsid::Client::connect(client, Settings::default()).await.unwrap();
    let none = q::InsertHeldParams { n: 290, j: None, b: None, d: None, r#box: None, js: None, bs: None, boxes: None, ds: None };
    // Whether a text beyond ASCII has the tag is decided for a UTF8 server alone.
    let domain = |value: Jsonb| match made.server_encoding {
        Some(ServerEncoding::Utf8) => Tagged::new(&made, value).unwrap(),
        _ => unchecked(postgres_types::Type::JSONB, value),
    };
    for (index, text) in [${quoted(roundTexts)}].into_iter().enumerate() {
        let j: Option<Json> = Some(Json::parse(&made, text).unwrap());
        let b: Option<Jsonb> = Some(Jsonb::parse(&made, text).unwrap());
        let (d, r#box) = (b.clone().map(domain), Some(Boxed::new(BoxedFields { x: b.clone(), y: j.clone() })));
        let params = q::InsertHeldParams {
            n: 200 + index as i32,
            j: j.clone(),
            b: b.clone(),
            d: d.clone(),
            r#box: r#box.clone(),
            js: Some(::pgsid::PgArray::new(vec![None, j.clone()]).unwrap()),
            bs: Some(::pgsid::PgArray::new(vec![None, b.clone()]).unwrap()),
            boxes: Some(::pgsid::PgArray::new(vec![r#box]).unwrap()),
            ds: Some(::pgsid::PgArray::new(vec![None, d]).unwrap()),
        };
        q::insert_held(&client, &params).await.unwrap();
        let back = q::get_held(&client, &q::GetHeldParams { n: Some(params.n) }).await.unwrap().unwrap();
        let (j, b) = (j.unwrap(), b.unwrap());
        let boxed = back.boxes.clone().unwrap().to_list()[0].clone().unwrap();
        for value in [&back.j, &back.r#box.clone().unwrap().y().cloned(), &back.js.clone().unwrap().to_list()[1], &boxed.y().cloned()] {
            if !value.as_ref().unwrap().is_identical(&j) {
                failures.push(format!("json {text:?} comes back as {value:?}"));
            }
        }
        for value in [
            &back.b,
            &back.d.clone().map(Tagged::into_base),
            &back.r#box.clone().unwrap().x().cloned(),
            &back.bs.clone().unwrap().to_list()[1],
            &boxed.x().cloned(),
            &back.ds.clone().unwrap().to_list()[1].clone().map(Tagged::into_base),
        ] {
            let value = value.as_ref().unwrap();
            if !value.is_identical(&b) || *value != b || value.key() != b.key() {
                failures.push(format!("jsonb {text:?} comes back as {value:?}"));
            }
        }
        if back.b.as_ref().unwrap().value().unwrap() != serde_json::from_str::<serde_json::Value>(text).unwrap() {
            failures.push(format!("{text:?} decodes into another document"));
        }
        // What was read is sent on as it came.
        let kept = q::InsertHeldParams {
            n: 220 + index as i32,
            j: back.j,
            b: back.b,
            d: back.d,
            r#box: back.r#box,
            js: back.js,
            bs: back.bs,
            boxes: back.boxes,
            ds: back.ds,
        };
        q::insert_held(&client, &kept).await.unwrap();
    }
    let tagged: Option<Jsonb> = Some(Jsonb::parse(&made, "{\\"tag\\":\\"none\\"}").unwrap());
    let refused = Tagged::new(&made, tagged.clone().unwrap()).unwrap_err();
    assert_eq!((refused.code(), refused.message()), ("23514", "value for domain tagged violates check constraint \\"no_tag_none\\""));
    for (want, params) in [
        ("no_none", q::InsertHeldParams { b: tagged.clone(), ..none.clone() }),
        ("no_tag_none", q::InsertHeldParams { d: tagged.clone().map(|tagged| unchecked(postgres_types::Type::JSONB, tagged)), ..none.clone() }),
        ("box_full", q::InsertHeldParams { r#box: Some(Boxed::new(BoxedFields { x: tagged, y: None })), ..none.clone() }),
        ("no_raw", q::InsertHeldParams { j: Some(Json::parse(&made, " \\"raw\\"").unwrap()), ..none.clone() }),
    ] {
        match q::insert_held(&client, &params).await {
            Err(QueryError::Check(CheckError::Violation { constraint, .. } | CheckError::DomainViolation { constraint, .. })) if constraint == want => {}
            // The server refuses a value of a domain that its constructor did not make.
            Err(QueryError::Database(error)) if want == "no_tag_none" && error.as_db_error().and_then(|error| error.constraint()) == Some(want) => {}
            other => failures.push(format!("{want}: {other:?}")),
        }
    }
    let echoed = q::echo_json(&client, &q::EchoJsonParams { j: None, b: None }).await.unwrap().unwrap();
    if echoed.j.is_some() || echoed.b.is_some() {
        failures.push("NULL comes back as a document".to_owned());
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

type Payload = { kind: 'click' | 'view'; count: number }
type Answer = runtimeQueryable.Result<unknown, Error>
type Validator = {
  is: (value: unknown) => boolean
  validate: (value: unknown) => { valid: boolean; issues: unknown[] }
}
let root: string
let db: PGlite
let served: Awaited<ReturnType<typeof servePglite>>
let made: typeof runtimePg
let codec: typeof runtimeCodec
let drivers: typeof runtimeQueryable
let index: typeof runtimeIndex
let settings: typeof runtimeSettings
let query: Record<string, (db: unknown, params: object) => Promise<Answer>>
let event: {
  jsonSchemaValidators: { Event: { '': Validator } }
  validateEvent: (value: unknown) => runtimeQueryable.Result<Payload, Error & { issues: unknown[] }>
  isEvent: (value: unknown) => boolean
}
let constructors: {
  eventJson: (
    settings: runtimeSettings.Settings,
    value: Payload,
  ) => runtimeQueryable.Result<runtimePg.Json<Payload>, Error>
  eventJsonb: (
    settings: runtimeSettings.Settings,
    value: Payload,
  ) => runtimeQueryable.Result<runtimePg.Jsonb<Payload>, Error>
}

const under = (encoding: Encoding) =>
  encoding === null ? {} : { serverEncoding: must(settings.serverEncoding(encoding)) }
const json = (text: string, encoding: Encoding = 'UTF8') =>
  must(made.parseJson(under(encoding), text))
const jsonb = (text: string, encoding: Encoding = 'UTF8') =>
  must(made.parseJsonb(under(encoding), text))
const described = ([kind, encoding, text]: Case): string => {
  try {
    const result = (kind === 'json' ? made.parseJson : made.parseJsonb)(under(encoding), text)
    return result.ok ? `|${result.value}` : `${result.error.code} ${result.error.message}`
  } catch (error) {
    if (error instanceof index.UnansweredError) return error.message
    throw error
  }
}

beforeAll(async () => {
  buildTypescriptRuntime()
  root = await mkdtemp(join(tmpdir(), 'pgsid-json-'))
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/held.sql'), queries)
  await writeFile(
    join(root, 'event.json'),
    JSON.stringify({
      type: 'object',
      required: ['kind', 'count'],
      additionalProperties: false,
      properties: { kind: { enum: ['click', 'view'] }, count: { type: 'integer', minimum: 0 } },
    }),
  )
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
types: { jsonSchemas: { Event: { file: event.json } } }
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
      schema: { outDir: generated/ts/schema }
      jsonSchemas: { types: generated/ts/types/jsonschemas, runtime: generated/ts/runtime/jsonschemas }
      mappings: { column: { public.event.payload: { jsonSchema: Event } } }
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
  await writeGoModule(root, 'example.com/pgsid-json')
  await writeRustCrate(root, 'pgsid-json')
  await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  query = {}
  for (const name of ['InsertHeld', 'GetHeld', 'AddEvent', 'GetEvent', 'EchoJson'])
    Object.assign(query, await import(join(root, `generated/ts/runtime/held/${name}.ts`)))
  const schemas = join(root, 'generated/ts/runtime/jsonschemas')
  event = (await import(join(schemas, 'index.ts'))) as typeof event
  constructors = (await import(join(schemas, 'jsonvalues/index.ts'))) as typeof constructors
  made = (await import(typescriptRuntimeModule('pg/index'))) as typeof made
  codec = (await import(typescriptRuntimeModule('json-codec'))) as typeof codec
  drivers = (await import(typescriptRuntimeModule('queryable'))) as typeof drivers
  index = (await import(typescriptRuntimeModule('index'))) as typeof index
  settings = (await import(typescriptRuntimeModule('settings'))) as typeof settings
  db = await PGlite.create()
  served = await servePglite(db)
  // What a text makes, and each document's key, for the other targets to answer the same.
  const given = {
    cases: cases.map((item) => [item[0], item[1] ?? '', item[2], described(item)]),
    keys: documents.map((text) => [text, made.jsonbKey(jsonb(text))]),
  }
  for (const [name, rows] of Object.entries(given))
    for (const at of [root, join(root, 'generated/go/queries/held')])
      await writeFile(join(at, `${name}.json`), JSON.stringify(rows))
}, 300_000)
afterAll(async () => {
  await served?.close()
  await db?.close()
  await rm(root, { recursive: true, force: true })
})

it('makes of a text what the server makes of it', async () => {
  for (const item of cases) {
    const [kind, encoding, text] = item
    const answer = described(item)
    if (undecided.includes(item)) {
      expect(answer, text.slice(0, 40)).toMatch(new RegExp(`^pgsid: ${kind} is unanswered: `, 'u'))
      if (encoding !== 'UTF8') expect(answer).toContain('(waits on serverEncoding)')
      continue
    }
    if (text.includes('€')) {
      expect(answer).toMatch(/^22P05 character with byte sequence 0xe2 0x82 0xac in encoding/u)
      continue
    }
    if (text.includes('\0')) {
      expect(answer).toBe('22021 invalid byte sequence for encoding "UTF8": 0x00')
      continue
    }
    const server = await db
      .query<{ read: string }>(`SELECT '|' || ($1::text::${kind})::text AS read`, [text])
      .then(
        ({ rows }) => rows[0]!.read,
        (error: { code: string; message: string }) => `${error.code} ${error.message}`,
      )
    expect(answer, `${kind} ${text} under ${encoding}`).toBe(server)
  }
})

it('is equal, and has one key, exactly where the server says so', async () => {
  const { rows } = await db.query<{ a: string; same: string[] }>(
    `WITH given AS (SELECT text, text::jsonb AS v FROM unnest($1::text[]) AS text)
      SELECT a.text AS a, array_agg(b.text) AS same FROM given a JOIN given b ON a.v = b.v GROUP BY a.text`,
    [documents],
  )
  const server = new Map(rows.map(({ a, same }) => [a, new Set(same)]))
  const values = documents.map((text) => ({
    text,
    value: jsonb(text),
    key: made.jsonbKey(jsonb(text)),
  }))
  let equal = 0
  for (const left of values)
    for (const right of values) {
      const same = server.get(left.text)!.has(right.text)
      if (same && left !== right) equal++
      if (made.jsonbEquals(left.value, right.value) !== same || (left.key === right.key) !== same)
        expect.fail(`${left.text} and ${right.text}: the server says ${same}`)
    }
  expect(equal).toBeGreaterThan(100)
})

it('writes a JavaScript value as the server keeps it, or refuses it', () => {
  const utf8 = under('UTF8')
  expect(String(must(made.jsonb(utf8, { b: 1, aa: 2, c: 3 })))).toBe('{"b": 1, "c": 3, "aa": 2}')
  expect(String(must(made.jsonb(utf8, { a: undefined, b: 1 } as object)))).toBe('{"b": 1}')
  const code = (result: runtimeQueryable.Result<unknown, runtimeQueryable.SqlError>) =>
    result.ok ? String(result.value) : result.error.code
  expect(code(made.json(utf8, '\0'))).toBe('"\\u0000"')
  expect(code(made.jsonb(utf8, '\0'))).toBe('22P05')
  const cycle: unknown[] = []
  cycle.push(cycle)
  for (const value of [NaN, [Infinity], undefined, [undefined], () => 1, 1n, cycle])
    for (const make of [made.json, made.jsonb]) expect(code(make(utf8, value))).toBe('22023')
  for (const make of [made.json, made.jsonb]) {
    expect(code(make(under('LATIN1'), '€'))).toBe('22P05')
    expect(code(make(under('LATIN1'), 'é'))).toBe('"é"')
    expect(code(make(utf8, '\u2028'))).toBe('"\u2028"')
  }
  const keys = { é: 1, ab: 2 }
  expect(() => made.jsonb(under('LATIN1'), keys)).toThrow('serverEncoding')
  expect(code(made.jsonb(under('SQL_ASCII'), keys))).toBe('{"ab": 2, "é": 1}')
})

it('keeps what the server sent, and parses none of it to print or send it', () => {
  // A text no server sends shows that nothing reads it.
  const text = '{"a":'
  for (const [name, value, sent] of [
    ['json', codec.decodeJson(text, under('UTF8'))!, codec.encodeJson],
    ['jsonb', codec.decodeJsonb(text, under('UTF8'))!, codec.encodeJsonb],
  ] as const) {
    expect([String(value), sent(value, 'b')], name).toEqual([text, text])
    expect(value.value()).toMatchObject({ ok: false })
  }
  const broken = codec.decodeJsonb(text, under('UTF8'))!
  expect(made.jsonbEquals(broken, codec.decodeJsonb(text, under('UTF8'))!)).toBe(true)
  expect(() => made.jsonbEquals(broken, jsonb('1'))).toThrow('jsonb')
  expect(() => made.jsonbKey(broken)).toThrow('jsonb')
  // An é under LATIN1 is no key, and compares.
  const latin = codec.decodeJsonb('"é"', under('LATIN1'))!
  expect(made.jsonbKey(latin)).toBe(made.jsonbKey(jsonb('"é"')))
  expect(made.jsonbEquals(latin, codec.decodeJsonb('"é"', under('LATIN1'))!)).toBe(true)
  // The order of its keys is not read back into a value the server sent.
  const keyed = codec.decodeJsonb('{"é": 1, "ab": 2}', under('LATIN1'))!
  expect(made.jsonbKey(keyed)).toBe(made.jsonbKey(jsonb('{"é":1,"ab":2}')))
})

it('checks a document against its JSON Schema once, however often it is sent', async () => {
  const connection = await connected(drivers.fromPglite(db))
  await db.exec('DROP SCHEMA public CASCADE; CREATE SCHEMA public')
  await db.exec(schema)
  const validator = event.jsonSchemaValidators.Event['']
  const [is, validate] = [validator.is, validator.validate]
  let [guards, reports] = [0, 0]
  validator.is = (value) => (guards++, is(value))
  validator.validate = (value) => (reports++, validate(value))
  const counted = () => {
    const seen = [guards, reports]
    ;[guards, reports] = [0, 0]
    return seen
  }
  let n = 0
  const add = async (payload: unknown) => await query['addEvent']!(connection, { n: ++n, payload })
  try {
    const utf8 = under('UTF8')
    const click: Payload = { kind: 'click', count: 1 }
    const checked = must(constructors.eventJsonb(utf8, click))
    for (let time = 0; time < 3; time++) expect((await add(checked)).ok).toBe(true)
    expect(counted()).toEqual([1, 0])
    expect(String(must(constructors.eventJson(utf8, click)))).toBe('{"kind":"click","count":1}')
    expect(counted()).toEqual([1, 0])
    // One made without the schema is checked by the first query that binds it to a column of it.
    const plain = must(made.jsonb(utf8, click))
    expect(counted()).toEqual([0, 0])
    for (let time = 0; time < 3; time++) expect((await add(plain)).ok).toBe(true)
    expect(counted()).toEqual([1, 0])
    // A refusal is reported by the validator that lists what is wrong, and nothing is sent.
    const wrong = must(made.jsonb(utf8, { kind: 'nope', count: -1 }))
    const before = await db.query('SELECT count(*) FROM event')
    expect(await add(wrong)).toMatchObject({ ok: false, error: { name: 'QueryValidationError' } })
    expect(counted()).toEqual([1, 1])
    expect((await db.query('SELECT count(*) FROM event')).rows).toEqual(before.rows)
    // A row is read whatever it holds; its document is checked when it is asked for, and once.
    await db.query(
      `INSERT INTO event VALUES (100, '{"kind":"nope","count":1}'), (101, '{"kind":"view","count":2}')`,
    )
    const read = async (at: number) => {
      const answer = await query['getEvent']!(connection, { n: at })
      return (must(answer) as { payload: runtimePg.Jsonb<Payload> }).payload
    }
    const [refused, taken] = [await read(100), await read(101)]
    expect(counted()).toEqual([0, 0])
    expect(refused.value()).toMatchObject({ ok: false, error: { name: 'QueryValidationError' } })
    expect(refused.value().ok).toBe(false)
    expect(counted()).toEqual([1, 1])
    for (let time = 0; time < 2; time++)
      expect(taken.value()).toEqual({ ok: true, value: { kind: 'view', count: 2 } })
    expect((await add(taken)).ok).toBe(true)
    expect(counted()).toEqual([1, 0])
    // One read and sent on without a look at it is checked before it is sent.
    const unread = await read(101)
    expect((await add(unread)).ok).toBe(true)
    expect(unread.value().ok).toBe(true)
    expect(counted()).toEqual([1, 0])
    expect(event.validateEvent({ kind: 'click', count: 1, x: 1 })).toMatchObject({
      ok: false,
      error: { issues: [{ keyword: 'additionalProperties' }] },
    })
    expect(event.validateEvent(click)).toEqual({ ok: true, value: click })
    expect(event.isEvent({ kind: 'click', count: -1 })).toBe(false)
  } finally {
    Object.assign(validator, { is, validate })
  }
})

it('bundles neither the parser nor the tree with a query that reads documents and sends them', async () => {
  placeTypescriptRuntime(root)
  await writeFile(
    join(root, 'program.ts'),
    ['EchoJson', 'AddEvent', 'GetEvent']
      .map((name) => `export * from './generated/ts/runtime/held/${name}.js'\n`)
      .join(''),
  )
  await run(
    process.execPath,
    [
      fileURLToPath(new URL('../../node_modules/tsup/dist/cli-default.js', import.meta.url)),
      ...['program.ts', '--format', 'esm', '--target', 'es2022', '--metafile'],
      ...['--no-splitting', '--no-config', '--out-dir', 'bundled'],
    ],
    { cwd: root },
  ).catch(failing)
  const { outputs } = JSON.parse(
    await readFile(join(root, 'bundled/metafile-esm.json'), 'utf8'),
  ) as { outputs: Record<string, { inputs: Record<string, { bytesInOutput: number }> }> }
  const carried = Object.values(outputs)
    .flatMap(({ inputs }) => Object.entries(inputs))
    .filter(([, { bytesInOutput }]) => bytesInOutput > 0)
    .flatMap(([path]) => path.split('packages/runtime/dist/')[1] ?? [])
  expect(carried).toEqual(expect.arrayContaining(['json.js', 'json-codec.js']))
  expect(
    carried.filter((path) => /^(?:json-text\.js|evaluator\/pg_catalog\/)/u.test(path)),
  ).toEqual([])
}, 120_000)

it('types json and jsonb apart from each other and from text, with an equality for jsonb alone', async () => {
  await writeFile(
    join(root, 'usage.ts'),
    `import * as pg from '@pgsid/runtime/pg'
import { settings as known } from '@pgsid/runtime'
import type { InsertHeldParams } from './generated/ts/types/held/InsertHeld.js'
import type { AddEventParams } from './generated/ts/types/held/AddEvent.js'
const settings = { serverEncoding: pg.must(known.serverEncoding('UTF8')) }
const j = pg.must(pg.parseJson(settings, '1'))
const b = pg.must(pg.parseJsonb(settings, '1'))
export const right: Pick<InsertHeldParams, 'j' | 'b' | 'js' | 'bs'> = { j, b, js: pg.must(pg.array(pg.jsonType, [j, null])), bs: pg.must(pg.array(pg.jsonbType, [b])) }
export const none = [pg.nullJson, pg.nullJsonb]
export const same: boolean = pg.jsonbEquals(b, b) && b.isIdentical(b) && j.isIdentical(j)
export const key: string = pg.jsonbKey(b)
export const payload: AddEventParams['payload'] = pg.must(pg.jsonb(settings, { kind: 'click' as const, count: 1 }))
// @ts-expect-error a json is no jsonb
export const wrong: pg.Jsonb = j
// @ts-expect-error a jsonb is no json
export const wrongToo: pg.Json = b
// @ts-expect-error a text is no document
export const text: pg.Json = '1'
// @ts-expect-error the settings are required
pg.parseJson('1')
// @ts-expect-error settings of another kind alone are none
pg.jsonb({ timeZone: 'UTC' }, 1)
// @ts-expect-error json has no equality
pg.jsonbEquals(j, j)
// @ts-expect-error json has no key
pg.jsonbKey(j)
// @ts-expect-error jsonb has no order
b.compare(b)
// @ts-expect-error the equality is a function of its own
b.equals(b)
// @ts-expect-error a document of another shape is none of the schema's
export const shape: AddEventParams['payload'] = pg.must(pg.jsonb(settings, { kind: 'nope' as const }))
`,
  )
  expect(strictestDiagnostics([join(root, 'usage.ts')])).toEqual([])
})

it.skipIf(!goAvailable)(
  'has no == in Go, no parse of text alone, and no equality of json',
  async () => {
    const file = join(root, 'generated/go/queries/held/bad_test.go')
    for (const [line, message] of [
      ['_ = pgsid.JSON[any]{} == pgsid.JSON[any]{}', 'cannot be compared'],
      ['_ = pgsid.JSONB[any]{} == pgsid.JSONB[any]{}', 'cannot be compared'],
      ['pgsid.ParseJSONB[any]("1")', 'not enough arguments in call'],
      ['pgsid.JSON[any]{}.Equal(pgsid.JSON[any]{})', 'undefined'],
      ['var _ pgsid.JSONB[any] = pgsid.JSON[any]{}', 'cannot use'],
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
  // PGlite stands in for a server of UTF8 where none is given, and hangs after a COPY.
  const lite = serverUrl === undefined
  const database = `pgsid_enc_probe_json_${randomBytes(4).toString('hex')}`
  let client: pg.Client
  let url: string

  beforeAll(async () => {
    url = `postgres://postgres@127.0.0.1:${served.port}/postgres?sslmode=disable`
    if (!lite) {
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
    await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public')
    await client.query(schema)
  }, 120_000)
  afterAll(async () => {
    await client?.end()
    if (lite) return
    const administrator = new pg.Client({ connectionString: serverUrl })
    await administrator.connect()
    await administrator.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`)
    await administrator.end()
  })
  // The server holds each text in every place of its row, byte for byte.
  const stored = async (first: number) => {
    const { rows } = await client.query<{ json: string[]; jsonb: string[] }>(
      `SELECT ARRAY[j::text, (box).y::text, js[2]::text, (boxes[1]).y::text] AS json,
          ARRAY[b::text, d::text, (box).x::text, bs[2]::text, (boxes[1]).x::text, ds[2]::text] AS jsonb
        FROM held WHERE n >= $1 AND n < $1 + 20 ORDER BY n`,
      [first],
    )
    expect(rows).toEqual(
      roundTexts.map((text) => ({
        json: Array.from({ length: 4 }, () => text),
        jsonb: Array.from({ length: 6 }, () => String(jsonb(text))),
      })),
    )
  }

  it('exchanges values in TypeScript, alone and in each container', async () => {
    const connection = await connected(drivers.fromPg(client))
    type Row = {
      j: runtimePg.Json
      b: runtimePg.Jsonb
      d: runtimePg.Jsonb
      box: { x: runtimePg.Jsonb; y: runtimePg.Json }
      js: runtimePg.PgArray<runtimePg.Json, 1>
      bs: runtimePg.PgArray<runtimePg.Jsonb, 1>
      boxes: runtimePg.PgArray<{ x: runtimePg.Jsonb; y: runtimePg.Json }, 1>
      ds: runtimePg.PgArray<runtimePg.Jsonb, 1>
    }
    for (const [at, text] of roundTexts.entries()) {
      const [j, b] = [json(text, encoding), jsonb(text, encoding)]
      const box = compositeOf('public.boxed', ['x', 'y'], { x: b, y: j })
      const row = arraysOf({
        ...{ j, b, d: b, box },
        ...{ js: [null, j], bs: [null, b], boxes: [box], ds: [null, b] },
      })
      must(await query['insertHeld']!(connection, { n: 10 + at, ...row }))
      const back = must(await query['getHeld']!(connection, { n: 10 + at })) as Row
      for (const value of [back.j, back.box.y, back.js.at(2)!, back.boxes.at(1)!.y])
        expect(value.isIdentical(j), text).toBe(true)
      for (const value of [
        back.b,
        back.d,
        back.box.x,
        back.bs.at(2)!,
        back.boxes.at(1)!.x,
        back.ds.at(2)!,
      ]) {
        expect(value.isIdentical(b), text).toBe(true)
        expect(made.jsonbEquals(value, b)).toBe(true)
      }
      expect(back.b.value()).toEqual({ ok: true, value: JSON.parse(text) })
      must(await query['insertHeld']!(connection, { ...back, n: 30 + at }))
    }
    await stored(10)
    await stored(30)
    expect(must(await query['echoJson']!(connection, { j: null, b: null }))).toEqual({
      j: null,
      b: null,
    })
    const none = { n: 90, ...Object.fromEntries(columns.map((name) => [name, null])) }
    const tagged = jsonb('{"tag":"none"}', encoding)
    for (const [constraint, change] of [
      ['no_none', { b: tagged }],
      ['no_tag_none', { d: tagged }],
      ['box_full', { box: compositeOf('public.boxed', ['x', 'y'], { x: tagged, y: null }) }],
      ['no_raw', { j: json(' "raw"', encoding) }],
    ] as const)
      expect(await query['insertHeld']!(connection, { ...none, ...change })).toMatchObject({
        ok: false,
        error: { constraint },
      })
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
          PGSID_WHOLE_SERVER: lite ? '' : 'yes',
        },
        timeout: 240_000,
      }).catch(failing)
      await stored(100)
      await stored(120)
      if (!lite) await stored(140)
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
        maxBuffer: 1 << 28,
      }).catch(failing)
      expect(result!.stdout.trim()).toBe('ok')
      await stored(200)
      await stored(220)
    },
    600_000,
  )
})
