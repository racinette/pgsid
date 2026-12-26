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
import { must } from '../../packages/runtime/src/pg/must.js'
import type * as runtimePg from '../../packages/runtime/src/pg/index.js'
import type * as runtimeQueryable from '../../packages/runtime/src/queryable.js'
import type * as runtimeSettings from '../../packages/runtime/src/settings.js'
import type * as runtimeCodec from '../../packages/runtime/src/xml-codec.js'
import { buildProject } from '../../src/project-runtime.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { domainMade } from '../support/typescript-domains.js'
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
import { arrayOf, arraysOf } from '../support/typescript-arrays.js'
import { compositeOf } from '../support/typescript-composites.js'

// xml values in the three targets against the server: what a text makes, values exchanged with a
// server of the encoding UTF8 and one of LATIN1, and what a session of each xmloption takes. Each
// case describes a value as one text, which TypeScript, Go and Rust write alike.
const schema = `CREATE DOMAIN page AS xml CONSTRAINT whole_page CHECK (VALUE IS DOCUMENT);
CREATE DOMAIN leaf AS xml CONSTRAINT some_leaf CHECK (VALUE::text <> 'none');
CREATE TYPE boxed AS (x xml);
CREATE TABLE held (
  n integer PRIMARY KEY, body xml, page page, box boxed, many xml[],
  CONSTRAINT no_note CHECK (body::text <> '<note/>')
);
CREATE TABLE direct (
  n integer PRIMARY KEY, body xml, page leaf, box boxed, many xml[], boxes boxed[], pages leaf[],
  CONSTRAINT some_body CHECK (body::text <> 'none'),
  CONSTRAINT some_box CHECK ((box).x::text <> 'none'),
  CONSTRAINT some_boxes CHECK (cardinality(boxes) <> 9),
  CONSTRAINT some_many CHECK (cardinality(many) <> 9),
  CONSTRAINT some_pages CHECK (cardinality(pages) <> 9)
);
`
const boxed = (x: unknown) => compositeOf('public.boxed', ['x'], { x })
const columns = ['body', 'page', 'box', 'many'] as const
const queries = `-- name: InsertHeld :exec
INSERT INTO held (n, ${columns.join(', ')}) VALUES (@n, ${columns.map((name) => `@${name}`).join(', ')});
-- name: GetHeld :one
SELECT n, ${columns.join(', ')} FROM held WHERE n = @n;
-- name: CountHeld :one
SELECT count(*) AS held FROM held WHERE n = @n AND @body::xml IS NOT NULL AND @many::xml[] IS NOT NULL;
-- name: InsertDirect :exec
INSERT INTO direct VALUES (@n, @body, @page, @box, @many, @boxes, @pages);
-- name: EchoXml :one
SELECT @body::xml AS body;
`

type Encoding = 'UTF8' | 'SQL_ASCII' | 'LATIN1' | null
type Case = readonly [kind: 'document' | 'content', encoding: Encoding, text: string]
const standalone = '<?xml version="1.0" standalone="yes"?><a/>'
// The server takes a text as the client's characters, whatever encoding its declaration names.
const latin = '<?xml version="1.0" encoding="LATIN1"?><a>é</a>'
const declared = '<?xml version="1.0"?><a/>'
const naming = (encoding: string, text: string) =>
  `<?xml version="1.0" encoding="${encoding}"?><a>${text}</a>`
// Texts the binary format carries, and ones it does not: the server reads the bytes in the encoding
// the declaration names, which some names are none of, and some texts are not written in.
const binaryTexts = [
  '<a/>',
  '<a>é</a>',
  ...['LATIN1', 'iso-8859-1', 'ISO_8859_1', 'Latin-1', 'UTF-8', 'utf8', 'unicode'].map((name) =>
    naming(name, 'é'),
  ),
  naming('SQL_ASCII', 'e'),
]
// Ones a server of UTF8 alone converts; another refuses them, having no conversion to its encoding.
const convertedTexts = ['KOI8-R', 'windows-1252', 'Shift_JIS', 'EUC-JP', 'GB18030'].map((name) =>
  naming(name, 'e'),
)
const textOnlyTexts = [
  ...['bogus', 'UTF-16', 'US-ASCII', 'MULE_INTERNAL'].map((name) => naming(name, 'e')),
  ...['KOI8-R', 'SQL_ASCII'].map((name) => naming(name, 'é')),
]
// Names every libxml2 knows, and names it has from iconv, from a table a build may leave out, or not at
// all, which it refused until version 2.12.
const knownNames = [
  'UTF-8',
  'utf8',
  'UTF-16',
  'utf16',
  'UTF-16LE',
  'utf-16be',
  'ISO-8859-1',
].concat(['iso-8859-1', 'ISO-Latin-1', 'ASCII', 'US-ASCII', 'us-ascii'])
const libraryNames = [
  'LATIN1',
  'ISO8859-1',
  'ISO_8859_1',
  'ISO-8859-15',
  'LATIN9',
  'KOI8-R',
].concat([
  'windows-1252',
  'WIN1252',
  'EUC-JP',
  'EUC_JP',
  'SHIFT_JIS',
  'UCS-2',
  'SQL_ASCII',
  'HTML',
  'bogus',
])
const libraryText = naming('EUC_JP', 'e')
const doctyped = (encoding: string) =>
  naming(encoding, 'e').replace('<a>', '<!-- c --><!DOCTYPE a><a>')
const library =
  "is unanswered: The server's XML library decides whether it takes the text: it may refuse the encoding the declaration names, or a byte order mark."
// Documents after a byte order mark, which libxml2 refused until version 2.10. Content takes a mark as
// text, and so nothing after it that only begins a document.
const markedText = '\ufeff<a/>'
const markedContent = [markedText, '\ufeff<a>é</a>', '\ufeff<!-- c --><a/>', '\ufeff <a/>']
const markedDocuments = [
  ...markedContent,
  '\ufeff<!DOCTYPE a><a/>',
  ...[declared, standalone, ...['UTF-8', 'LATIN1', 'bogus'].map((name) => naming(name, 'é'))].map(
    (text) => `\ufeff${text}`,
  ),
]
// None of these is a document of any library.
const markedParts = ['\ufeff', '\ufeffabc', '\ufeff<a/><b/>', ' \ufeff<a/>', '\ufeff\ufeff<a/>']
const allTexts = [...binaryTexts, ...textOnlyTexts, ...convertedTexts]
const goTexts = (given: readonly string[]) => given.map((text) => JSON.stringify(text)).join(', ')
const texts = [
  ...allTexts,
  ...[...knownNames, ...libraryNames].flatMap((name) => [
    naming(name, '日é'),
    doctyped(name),
    naming(name, 'e').replace('</a>', ''),
    `${naming(name, 'e')}<b/>`,
  ]),
  '<a/>',
  ...markedDocuments,
  ...markedParts,
  '\ufeff<a>',
  '<a/>\ufeff',
  '<a/><b/>',
  'abc',
  'plain text',
  '  <a/>',
  '<!-- c --><a/>',
  '<a/><!-- c -->',
  'a &amp; b <x/> c',
  '',
  '<!DOCTYPE a><a/>',
  '<a>',
  '<a>&</a>',
  '<a>\u0001</a>',
  'a\0b',
  '<?xml version="1.0" foo?><a/>',
  ' <a  x = "1" ></a> ',
  declared,
  '<?xml version="1.0" encoding="LATIN1"?><a/>',
  '<?xml version="1.0" encoding="UTF-8"?>\n<a/>',
  standalone,
  '<?xml version="1.0" standalone="no"?><a/>',
  '<?xml version="1.1"?><a/>',
  '<?xml version="1.0"?>plain',
  '\n<a/>',
  '<a>é 日本</a>',
]
// What is written and read back: as Go and Rust write strings.
const roundTexts = ['<a/>', '<a/><b/>', 'plain text', '', standalone, declared, ' <a>é</a> ', latin]
const rounds = roundTexts.map((text) => JSON.stringify(text)).join(', ')
const cases: readonly Case[] = (['document', 'content'] as const).flatMap((kind) => [
  ...texts.map((text): Case => [kind, 'UTF8', text]),
  ...([null, 'SQL_ASCII', 'LATIN1'] as const).flatMap((encoding) =>
    ['<a>é</a>', '<a>€</a>', '<a/>'].map((text): Case => [kind, encoding, text]),
  ),
])

const goSource = `package held

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"

	pgsidpgx "example.com/pgsid-xml/generated/go/queries/pgsid/pgx"
	public "example.com/pgsid-xml/generated/go/schema/public"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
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

func shown(value pgsid.XML) string { return fmt.Sprintf("%t|%s", value.IsDocument(), value) }

func described(kind string, settings pgsid.Settings, text string) (answer string) {
	defer func() {
		if failure := recover(); failure != nil {
			answer = fmt.Sprint(failure)
		}
	}()
	parse := pgsid.ParseXMLContent
	if kind == "document" {
		parse = pgsid.ParseXMLDocument
	}
	value, err := parse(settings, text)
	var refused *pgsid.SQLError
	if errors.As(err, &refused) {
		return refused.SQLState() + " " + refused.Message()
	}
	return shown(value)
}

func TestTextMakes(t *testing.T) {
	data, err := os.ReadFile("cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var given [][]string
	if err := json.Unmarshal(data, &given); err != nil {
		t.Fatal(err)
	}
	for _, c := range given {
		if got := described(c[0], under(c[1]), c[2]); got != c[3] {
			t.Errorf("%s %q under %q makes %q, want %q", c[0], c[2], c[1], got, c[3])
		}
	}
}

// What each check of a row answers under each option, as TypeScript has it.
func TestTheOptionDecidesContent(t *testing.T) {
	data, err := os.ReadFile("decisions.json")
	if err != nil {
		t.Fatal(err)
	}
	var given [][]string
	if err := json.Unmarshal(data, &given); err != nil {
		t.Fatal(err)
	}
	for _, c := range given {
		settings := under("UTF8")
		settings.ClientEncoding = some(pgsid.ClientEncodingUTF8)
		if c[0] != "" {
			settings.XMLOption = some(pgsid.MustParseXMLOption(c[0]))
		}
		value := pgsid.MustParseXMLContent(settings, c[1])
		held := pgsid.Null[pgsid.XML]{V: value, Valid: true}
		// A session of content takes any text of a value.
		content := settings
		content.XMLOption = some(pgsid.MustParseXMLOption("content"))
		page, box := public.MustNewLeaf(content, value), public.NewBoxed(public.BoxedFields{X: held})
		results, err := public.EvaluatePublicDirectChecks(settings, public.PublicDirectCheckInput{
			Body: pgsid.KnownCheckValue(value), Page: pgsid.KnownCheckValue(page), Box: pgsid.KnownCheckValue(box),
			Many: pgsid.KnownCheckValue(pgsid.MustNewArray1([]pgsid.Null[pgsid.XML]{{}, held})), Boxes: pgsid.KnownCheckValue(pgsid.MustNewArray1([]pgsid.Null[public.Boxed]{some(box)})),
			Pages: pgsid.KnownCheckValue(pgsid.MustNewArray1([]pgsid.Null[public.Leaf]{some(page)})),
		})
		if err != nil {
			t.Fatal(err)
		}
		var lines []string
		for _, result := range results {
			decided, failure := result.Result()
			var database *pgsid.UndecidedDatabase
			var refused interface{ SQLState() string }
			line := fmt.Sprintf("%t", decided.V)
			if errors.As(failure, &database) {
				line = fmt.Sprintf("%s %s", strings.Join(database.Waits(), ","), database.Reason())
			} else if errors.As(failure, &refused) {
				line = "error " + refused.SQLState()
			} else if failure != nil {
				line = failure.Error()
			}
			lines = append(lines, result.Constraint()+" "+line)
		}
		if got := strings.Join(lines, "\\n"); got != c[2] {
			t.Errorf("%q under %q:\\n%s\\nwant\\n%s", c[1], c[0], got, c[2])
		}
	}
}

func outcome(err error) string {
	var server *pgconn.PgError
	var read *pgsid.ParameterReadingError
	var violation interface { SQLState() string; Constraint() string }
	switch {
	case err == nil:
		return "stored"
	case errors.As(err, &server):
		return "server " + server.Code
	case errors.As(err, &read):
		return "local " + read.Parameter() + " " + read.Error()
	case errors.As(err, &violation):
		return "local " + violation.Constraint()
	}
	return err.Error()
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
	utf8 := under("UTF8")
	made := under(os.Getenv("PGSID_ENCODING"))
	made.ClientEncoding = some(pgsid.ClientEncodingUTF8)
	document := func(text string) pgsid.XML { return pgsid.MustParseXMLDocument(made, text) }
	content := func(text string) pgsid.XML { return pgsid.MustParseXMLContent(made, text) }
	row, err := q.GetHeld(ctx, GetHeldParams{N: some(int32(1))})
	if err != nil {
		t.Fatal(err)
	}
	for _, value := range []pgsid.XML{row.Body.V, row.Page.V.Base(), row.Box.V.X().V, row.Many.V.List()[1].V} {
		if shown(value) != "true|<a>é</a>" || !value.IsIdentical(pgsid.MustParseXMLContent(utf8, "<a>é</a>")) {
			t.Errorf("read as %s", shown(value))
		}
	}
	if err := q.InsertHeld(ctx, InsertHeldParams{N: 100, Body: row.Body, Page: row.Page, Box: row.Box, Many: row.Many}); err != nil {
		t.Fatal(err)
	}
	var many []pgsid.Null[pgsid.XML]
	for index, text := range []string{${rounds}} {
		many = append(many, some(content(text)))
		n := int32(110 + index)
		if err := q.InsertHeld(ctx, InsertHeldParams{N: n, Body: some(content(text)), Many: some(pgsid.MustNewArray1(many))}); err != nil {
			t.Fatal(err)
		}
		back, err := q.GetHeld(ctx, GetHeldParams{N: some(n)})
		if err != nil || back.Body.V.String() != content(text).String() || back.Many.V.List()[index].V.String() != content(text).String() {
			t.Errorf("%q comes back as %s: %v", text, back.Body.V, err)
		}
		if back.Body.V.IsIdentical(content(text)) != (back.Body.V.String() == text) {
			t.Errorf("%q and what comes back are told apart wrongly", text)
		}
	}
	// Whether it is a document is for the server's library to say.
	const libraryText = ${JSON.stringify(libraryText)}
	library, marked := content(libraryText), content("<a/>")
	if os.Getenv("PGSID_ENCODING") == "UTF8" {
		marked = content("\\ufeff<a/>")
	}
	answer := func(variable, refusal string) string {
		if os.Getenv(variable) == "" {
			return refusal
		}
		return "stored"
	}
	taken := func(refusal string) string { return answer("PGSID_TAKES", refusal) }
	takesMark := func(refusal string) string { return answer("PGSID_TAKES_MARK", refusal) }
	var refused *pgsid.SQLError
	underContent := made
	underContent.XMLOption = some(pgsid.MustParseXMLOption("content"))
	if _, err := public.NewPage(underContent, content("a<b/>")); !errors.As(err, &refused) || pgsidtest.Violated(refused) != "whole_page" {
		t.Errorf("a page that is no document is refused with %v", err)
	}
	for index, c := range []struct { params InsertHeldParams; want string }{
		{InsertHeldParams{}, "stored"},
		{InsertHeldParams{Body: some(document("<note/>"))}, "local no_note"},
		{InsertHeldParams{Body: some(content("<a/><b/>"))}, "stored"},
		{InsertHeldParams{Page: some(pgsidtest.SentText[public.Page](libraryText))}, taken("server 23514")},
		{InsertHeldParams{Page: some(pgsidtest.SentText[public.Page](marked.String()))}, takesMark("server 23514")},
	} {
		c.params.N = int32(150 + index)
		if got := outcome(q.InsertHeld(ctx, c.params)); got != c.want {
			t.Errorf("row %d: %s, want %s", index, got, c.want)
		}
	}
	var body *pgsid.XML
	if err := conn.QueryRow(ctx, "SELECT $1::xml", content("a<b/>")).Scan(&body); err != nil || body.String() != "a<b/>" {
		t.Errorf("by a pointer %v, %v", body, err)
	}
	if err := conn.QueryRow(ctx, "SELECT NULL::xml").Scan(&body); err != nil || body != nil {
		t.Errorf("a NULL by a pointer %v, %v", body, err)
	}
	var text string
	if err := conn.QueryRow(ctx, "SELECT $1::xml", "a<b/>").Scan(&text); err != nil || text != "a<b/>" {
		t.Errorf("as a string %v, %v", text, err)
	}

	// A session of content takes any text of a value, and a UTF8 server any character of one.
	taking := utf8
	taking.ClientEncoding, taking.XMLOption = underContent.ClientEncoding, underContent.XMLOption
	direct := func(n int, text string) InsertDirectParams {
		value := some(content(text))
		page, box := some(public.MustNewLeaf(taking, value.V)), some(public.NewBoxed(public.BoxedFields{X: value}))
		return InsertDirectParams{N: int32(n), Body: value, Page: page, Box: box, Many: some(pgsid.MustNewArray1([]pgsid.Null[pgsid.XML]{{}, value})), Boxes: some(pgsid.MustNewArray1([]pgsid.Null[public.Boxed]{box})), Pages: some(pgsid.MustNewArray1([]pgsid.Null[public.Leaf]{page}))}
	}
	binaryTexts, textOnly := []string{${goTexts(binaryTexts)}}, []string{${goTexts(textOnlyTexts)}}
	for index, text := range []string{${goTexts(allTexts)}} {
		if err := q.InsertDirect(ctx, direct(200+index, text)); err != nil {
			t.Errorf("%q in its containers: %v", text, err)
		}
	}
	names := []string{"n", "body", "page", "box", "many", "boxes", "pages"}
	copied := func(columns []string, values ...any) error {
		_, err := conn.CopyFrom(ctx, pgx.Identifier{"direct"}, columns, pgx.CopyFromRows([][]any{values}))
		return err
	}
	if os.Getenv("PGSID_ENCODING") == "UTF8" {
		binaryTexts = append(binaryTexts, ${goTexts(convertedTexts)})
	}
	if os.Getenv("PGSID_WHOLE_SERVER") == "" {
		binaryTexts, textOnly = nil, nil
	}
	for index, text := range binaryTexts {
		p := direct(300+index, text)
		if err := copied(names, p.N, p.Body, p.Page, p.Box, p.Many, p.Boxes, p.Pages); err != nil {
			t.Errorf("%q copied: %v", text, err)
		}
		if err := copied(names[:2], 350+index, text); err != nil {
			t.Errorf("%q copied as a string: %v", text, err)
		}
	}
	for index, text := range textOnly {
		p := direct(300+index, text)
		for column, value := range []any{p.Body, p.Page, p.Box, p.Many, p.Boxes, p.Pages, text, []byte(text)} {
			name := "body"
			if column < 6 {
				name = names[column+1]
			}
			if err := copied([]string{"n", name}, 390, value); err == nil || !strings.Contains(err.Error(), "cannot be sent in the binary format") {
				t.Errorf("%q copied to %s: %v", text, name, err)
			}
		}
	}

	if _, err := conn.Exec(ctx, "SET xmloption = document"); err != nil {
		t.Fatal(err)
	}
	defer conn.Exec(ctx, "SET xmloption = content")
	if connection, err = pgsid.Connect(ctx, conn, pgsid.Settings{}); err != nil {
		t.Fatal(err)
	}
	q = New(connection)
	parts, whole := content("<a/><b/>"), document("<a/>")
	const server = "server 2200M"
	local := func(parameter string) string { return "local " + parameter + " invalid XML document (SQLSTATE 2200M)" }
	for index, c := range []struct { params InsertHeldParams; want string }{
		{InsertHeldParams{Body: some(parts)}, local("body")},
		{InsertHeldParams{Page: some(pgsidtest.SentText[public.Page](parts.String()))}, server},
		{InsertHeldParams{Box: some(public.NewBoxed(public.BoxedFields{X: some(parts)}))}, server},
		{InsertHeldParams{Body: some(library)}, taken(server)},
		{InsertHeldParams{Page: some(pgsidtest.SentText[public.Page](libraryText))}, taken(server)},
		{InsertHeldParams{Many: some(pgsid.MustNewArray1([]pgsid.Null[pgsid.XML]{{}, some(whole), some(parts)}))}, server},
		{InsertHeldParams{Body: some(whole), Page: some(public.MustNewPage(made, whole)), Box: some(public.NewBoxed(public.BoxedFields{X: some(whole)})), Many: some(pgsid.MustNewArray1([]pgsid.Null[pgsid.XML]{{}, some(whole)}))}, "stored"},
	} {
		c.params.N = int32(170 + index)
		if got := outcome(q.InsertHeld(ctx, c.params)); got != c.want {
			t.Errorf("a session of documents, row %d: %s, want %s", index, got, c.want)
		}
	}
	_, err = q.CountHeld(ctx, CountHeldParams{N: some(int32(1)), Body: some(whole), Many: some(pgsid.MustNewArray1([]pgsid.Null[pgsid.XML]{some(parts)}))})
	if got := outcome(err); got != server {
		t.Errorf("a query without checks: %s", got)
	}
}
`

const rustSource = `mod db;
mod queries {
    pub mod held;
}

use db::pgsid::{CheckError, CheckFailure, CheckValue, QueryError, Xml};
use db::public::{Boxed, BoxedFields, DirectCheckInput, Leaf, Page};
use pgsid::{ServerEncoding, Settings};
use queries::held as q;

${rustDecoded}
fn under_content() -> Settings {
    Settings { xml_option: "content".parse().ok(), ..under("UTF8") }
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
fn shown(value: &Xml) -> String {
    format!("{}|{value}", value.is_document())
}
fn described(kind: &str, settings: &Settings, text: &str) -> String {
    let made = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| match kind {
        "document" => Xml::document(settings, text).map(|value| shown(&value)),
        _ => Xml::content(settings, text).map(|value| shown(&value)),
    }));
    match made {
        Ok(Ok(answer)) => answer,
        Ok(Err(error)) => format!("{} {}", error.code(), error.message()),
        Err(failure) => failure.downcast_ref::<String>().cloned().unwrap(),
    }
}
fn outcome<T>(result: Result<T, QueryError>) -> String {
    match result {
        Ok(_) => "stored".to_owned(),
        Err(QueryError::Database(error)) => format!("server {}", error.code().map_or("", |code| code.code())),
        Err(QueryError::Check(CheckError::Violation { constraint, .. } | CheckError::DomainViolation { constraint, .. })) => {
            format!("local {constraint}")
        }
        Err(QueryError::Parameter { parameter, error }) => {
            format!("local {parameter} {} {}", error.code(), error.message())
        }
        Err(error) => format!("{error:?}"),
    }
}

#[tokio::main]
async fn main() {
    std::panic::set_hook(Box::new(|_| {}));
    let mut failures = Vec::new();
    let given: Vec<[String; 4]> = serde_json::from_str(include_str!("../cases.json")).unwrap();
    for [kind, encoding, text, want] in given {
        let got = described(&kind, &under(&encoding), &text);
        if got != want {
            failures.push(format!("{kind} {text:?} under {encoding:?} makes {got:?}, want {want:?}"));
        }
    }
    let given: Vec<[String; 3]> = serde_json::from_str(include_str!("../decisions.json")).unwrap();
    for [option, text, want] in given {
        let settings = Settings { xml_option: option.parse().ok(), ..under("UTF8") };
        let value = Xml::content(&settings, &text).unwrap();
        // A session of content takes any text of a value.
        let page = Leaf::new(&under_content(), value.clone()).unwrap();
        let boxed = Boxed::new(BoxedFields { x: Some(value.clone()) });
        let input = DirectCheckInput {
            n: CheckValue::Omitted,
            body: CheckValue::Value(value.clone()),
            page: CheckValue::Value(page.clone()),
            r#box: CheckValue::Value(boxed.clone()),
            many: CheckValue::Value(::pgsid::PgArray::new(vec![None, Some(value)]).unwrap()),
            boxes: CheckValue::Value(::pgsid::PgArray::new(vec![Some(boxed)]).unwrap()),
            pages: CheckValue::Value(::pgsid::PgArray::new(vec![Some(page)]).unwrap()),
        };
        let lines: Vec<String> = input
            .evaluate(&settings)
            .into_iter()
            .map(|evaluation| {
                let line = match evaluation.result {
                    Ok(value) => value.unwrap().to_string(),
                    Err(CheckFailure::Database { waits, reason }) => format!("{} {reason}", waits.join(",")),
                    Err(CheckFailure::Sql(error)) => format!("error {}", error.code()),
                    Err(CheckFailure::Unsupported { reason }) => reason,
                };
                format!("{} {line}", evaluation.constraint)
            })
            .collect();
        if lines.join("\\n") != want {
            failures.push(format!("{text:?} under {option:?}:\\n{}\\nwant\\n{want}", lines.join("\\n")));
        }
    }
    let url = std::env::var("PGSID_RUST_TEST_DATABASE_URL").unwrap();
    let made = under(&std::env::var("PGSID_ENCODING").unwrap());
    let document = |text: &str| Xml::document(&made, text).unwrap();
    let content = |text: &str| Xml::content(&made, text).unwrap();
    let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls).await.unwrap();
    tokio::spawn(connection);
    client.batch_execute("SET xmloption = content").await.unwrap();
    let client = db::pgsid::Client::connect(client, Settings::default()).await.unwrap();
    let row = q::get_held(&client, &q::GetHeldParams { n: Some(1) }).await.unwrap().unwrap();
    for value in [
        row.body.clone().unwrap(),
        row.page.clone().unwrap().into_base(),
        row.r#box.as_ref().unwrap().x().cloned().unwrap(),
        row.many.clone().unwrap().to_list()[1].clone().unwrap(),
    ] {
        if shown(&value) != "true|<a>é</a>" || !value.is_identical(&Xml::content(&under("UTF8"), "<a>é</a>").unwrap()) {
            failures.push(format!("read as {}", shown(&value)));
        }
    }
    let none = q::InsertHeldParams { n: 0, body: None, page: None, r#box: None, many: None };
    let kept = q::InsertHeldParams {
        n: 200,
        body: row.body.clone(),
        page: row.page.clone(),
        r#box: row.r#box.clone(),
        many: row.many.clone(),
    };
    q::insert_held(&client, &kept).await.unwrap();
    let mut many = Vec::new();
    for (index, text) in [${rounds}].into_iter().enumerate() {
        many.push(Some(content(text)));
        let n = 210 + index as i32;
        let params = q::InsertHeldParams { n, body: Some(content(text)), many: Some(::pgsid::PgArray::new(many.clone()).unwrap()), ..none.clone() };
        q::insert_held(&client, &params).await.unwrap();
        let back = q::get_held(&client, &q::GetHeldParams { n: Some(n) }).await.unwrap().unwrap();
        let [body, held] = [back.body.unwrap(), back.many.unwrap().to_list()[index].clone().unwrap()];
        let printed = content(text).to_string();
        if body.to_string() != printed || held.to_string() != printed {
            failures.push(format!("{text:?} comes back as {body} and {held}"));
        }
        if body.is_identical(&content(text)) != (printed == text) {
            failures.push(format!("{text:?} and what comes back are told apart wrongly"));
        }
    }
    let direct = |n: i32, text: &str| {
        let body = Some(content(text));
        let (page, r#box) = (body.clone().map(|body| Leaf::new(&under_content(), body).unwrap()), Some(Boxed::new(BoxedFields { x: body.clone() })));
        q::InsertDirectParams {
            n,
            body: body.clone(),
            page: page.clone(),
            r#box: r#box.clone(),
            many: Some(::pgsid::PgArray::new(vec![None, body]).unwrap()),
            boxes: Some(::pgsid::PgArray::new(vec![r#box]).unwrap()),
            pages: Some(::pgsid::PgArray::new(vec![page]).unwrap()),
        }
    };
    let (mut binary_texts, mut text_only) = (vec![${goTexts(binaryTexts)}], vec![${goTexts(textOnlyTexts)}]);
    if made.server_encoding == Some(ServerEncoding::Utf8) {
        binary_texts.extend([${goTexts(convertedTexts)}]);
    }
    if std::env::var("PGSID_WHOLE_SERVER").unwrap().is_empty() {
        (binary_texts, text_only) = (vec![], vec![]);
    }
    let (plain, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls).await.unwrap();
    tokio::spawn(connection);
    let refused = |error: String| error.contains("cannot be sent in the binary format");
    for (index, text) in binary_texts.into_iter().enumerate() {
        let index = index as i32;
        q::insert_direct(&client, &direct(400 + index, text)).await.unwrap();
        let p = direct(450 + index, text);
        let sent = plain
            .execute(
                "INSERT INTO direct VALUES ($1, $2, $3, $4, $5, $6, $7)",
                &[&p.n, &p.body, &p.page, &p.r#box, &p.many, &p.boxes, &p.pages],
            )
            .await;
        if let Err(error) = sent {
            failures.push(format!("{text:?} without generated code: {error:?}"));
        }
    }
    for (index, text) in text_only.into_iter().enumerate() {
        // Alone, or under a domain, a value is sent as text, and by a cast from text in any container.
        let p = direct(480 + index as i32, text);
        let texts = vec![None, Some(text)];
        let sent = client
            .execute(
                "INSERT INTO direct VALUES ($1, $2, $3, ROW($2)::boxed, $4::text[]::xml[], ARRAY[ROW($2)::boxed], ARRAY[$3::leaf])",
                &[&p.n, &p.body, &p.page, &texts],
            )
            .await;
        if let Err(error) = sent {
            failures.push(format!("{text:?} as text: {error:?}"));
        }
        let alone = [
            ("body", &p.body as &(dyn tokio_postgres::types::ToSql + Sync)),
            ("page", &p.page),
            ("box", &p.r#box),
            ("many", &p.many),
            ("boxes", &p.boxes),
            ("pages", &p.pages),
        ];
        for (at, (name, value)) in alone.into_iter().enumerate() {
            let insert = format!("INSERT INTO direct (n, {name}) VALUES (499, $1)");
            let mut answers = vec![plain.execute(&insert, &[value]).await.map(|_| ()).map_err(|error| format!("{error:?}"))];
            if at > 1 {
                answers.push(client.execute(&insert, &[value]).await.map(|_| ()).map_err(|error| format!("{error:?}")));
            }
            for answer in answers {
                if !answer.clone().is_err_and(refused) {
                    failures.push(format!("{text:?} in {name}: {answer:?}"));
                }
            }
        }
    }
    let (parts, whole) = (content("<a/><b/>"), document("<a/>"));
    // Whether it is a document is for the server's library to say.
    let library_text = ${JSON.stringify(libraryText)};
    let library = content(library_text);
    let marked = content(if std::env::var("PGSID_ENCODING").unwrap() == "UTF8" { "\\u{feff}<a/>" } else { "<a/>" });
    let answer = |variable: &str, refusal: &'static str| if std::env::var(variable).unwrap().is_empty() { refusal } else { "stored" };
    let taken = |refusal: &'static str| answer("PGSID_TAKES", refusal);
    let takes_mark = |refusal: &'static str| answer("PGSID_TAKES_MARK", refusal);
    for (index, (params, want)) in [
        (none.clone(), "stored"),
        (q::InsertHeldParams { body: Some(document("<note/>")), ..none.clone() }, "local no_note"),
        (q::InsertHeldParams { page: Some(unchecked(postgres_types::Type::XML, content("a<b/>").to_string())), ..none.clone() }, "server 23514"),
        (q::InsertHeldParams { body: Some(parts.clone()), ..none.clone() }, "stored"),
        (q::InsertHeldParams { page: Some(unchecked(postgres_types::Type::XML, library_text)), ..none.clone() }, taken("server 23514")),
        (q::InsertHeldParams { page: Some(unchecked(postgres_types::Type::XML, marked.to_string())), ..none.clone() }, takes_mark("server 23514")),
    ]
    .into_iter()
    .enumerate()
    {
        let params = q::InsertHeldParams { n: 250 + index as i32, ..params };
        let got = outcome(q::insert_held(&client, &params).await);
        if got != want {
            failures.push(format!("row {index}: {got}, want {want}"));
        }
    }

    let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls).await.unwrap();
    tokio::spawn(connection);
    client.batch_execute("SET xmloption = document").await.unwrap();
    let client = db::pgsid::Client::connect(client, Settings::default()).await.unwrap();
    let server = || "server 2200M".to_owned();
    let local = |parameter: &str| format!("local {parameter} 2200M invalid XML document");
    // The constructor refuses what the server does; a value read is not parsed again to send it.
    let documents = Settings { xml_option: "document".parse().ok(), ..made.clone() };
    for (settings, value, want) in [
        (&under_content(), content("a<b/>"), "23514"),
        (&documents, parts.clone(), "2200M"),
    ] {
        let got = Page::new(settings, value).map_err(|error| error.code().to_owned()).err();
        if got.as_deref() != Some(want) {
            failures.push(format!("a page is made with {got:?}, want {want}"));
        }
    }
    for (index, (params, want)) in [
        (q::InsertHeldParams { body: Some(parts.clone()), ..none.clone() }, local("body")),
        (q::InsertHeldParams { page: Some(unchecked(postgres_types::Type::XML, parts.to_string())), ..none.clone() }, server()),
        (q::InsertHeldParams { r#box: Some(Boxed::new(BoxedFields { x: Some(parts.clone()) })), ..none.clone() }, server()),
        (q::InsertHeldParams { body: Some(library.clone()), ..none.clone() }, taken("server 2200M").to_owned()),
        (q::InsertHeldParams { page: Some(unchecked(postgres_types::Type::XML, library_text)), ..none.clone() }, taken("server 2200M").to_owned()),
        (q::InsertHeldParams { page: Some(unchecked(postgres_types::Type::XML, marked.to_string())), ..none.clone() }, takes_mark("server 2200M").to_owned()),
        (
            q::InsertHeldParams { many: Some(::pgsid::PgArray::new(vec![None, Some(whole.clone()), Some(parts.clone())]).unwrap()), ..none.clone() },
            server(),
        ),
        (
            q::InsertHeldParams {
                body: Some(whole.clone()),
                page: Some(unchecked(postgres_types::Type::XML, whole.to_string())),
                r#box: Some(Boxed::new(BoxedFields { x: Some(whole.clone()) })),
                many: Some(::pgsid::PgArray::new(vec![None, Some(whole.clone())]).unwrap()),
                ..none.clone()
            },
            "stored".to_owned(),
        ),
    ]
    .into_iter()
    .enumerate()
    {
        let params = q::InsertHeldParams { n: 270 + index as i32, ..params };
        let got = outcome(q::insert_held(&client, &params).await);
        if got != want {
            failures.push(format!("a session of documents, row {index}: {got}, want {want}"));
        }
    }
    let count = q::CountHeldParams { n: Some(1), body: Some(whole), many: Some(::pgsid::PgArray::new(vec![Some(parts)]).unwrap()) };
    let got = outcome(q::count_held(&client, &count).await);
    if got != server() {
        failures.push(format!("a query without checks: {got}"));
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
let decisions: [option: string, text: string, answers: string][]
let query: Record<
  string,
  (db: unknown, params: object) => Promise<runtimeQueryable.Result<unknown, Error>>
>

const under = (encoding: Encoding) =>
  encoding === null ? {} : { serverEncoding: must(settings.serverEncoding(encoding)) }
const document = (text: string) => must(made.xmlDocument(under('UTF8'), text))
const content = (text: string) => must(made.xmlContent(under('UTF8'), text))
const shown = (value: runtimePg.Xml) => `${made.xmlIsDocument(value)}|${value}`
const described = ([kind, encoding, text]: Case): string => {
  const make = kind === 'document' ? made.xmlDocument : made.xmlContent
  try {
    const result = make(under(encoding), text)
    return result.ok ? shown(result.value) : `${result.error.code} ${result.error.message}`
  } catch (error) {
    if (error instanceof index.UnansweredError) return error.message
    throw error
  }
}

beforeAll(async () => {
  buildTypescriptRuntime()
  root = await mkdtemp(join(tmpdir(), 'pgsid-xml-'))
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
  await writeGoModule(root, 'example.com/pgsid-xml')
  await writeRustCrate(root, 'pgsid-xml')
  await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  query = {}
  for (const name of ['InsertHeld', 'GetHeld', 'CountHeld', 'InsertDirect'])
    Object.assign(query, await import(join(root, `generated/ts/runtime/held/${name}.ts`)))
  made = (await import(typescriptRuntimeModule('pg/index'))) as typeof made
  codec = (await import(typescriptRuntimeModule('xml-codec'))) as typeof codec
  drivers = (await import(typescriptRuntimeModule('queryable'))) as typeof drivers
  index = (await import(typescriptRuntimeModule('index'))) as typeof index
  settings = (await import(typescriptRuntimeModule('settings'))) as typeof settings
  db = await PGlite.create()
  served = await servePglite(db)
  // What a text makes, for the other targets to answer the same.
  const given = JSON.stringify(
    cases.map((item) => [item[0], item[1] ?? '', item[2], described(item)]),
  )
  await writeFile(join(root, 'cases.json'), given)
  const checks = await import(join(root, 'generated/ts/schema/public/checks.ts'))
  decisions = (['', 'content', 'document'] as const).flatMap((option) =>
    ['<a/>', '<a/><b/>', libraryText, markedText].map((text): (typeof decisions)[number] => {
      const under_ = {
        ...under('UTF8'),
        clientEncoding: must(settings.clientEncoding('UTF8')),
        ...(option ? { xmlOption: must(settings.xmlOption(option)) } : {}),
      }
      const body = content(text)
      const row = arraysOf({
        ...{ body, page: body, box: boxed(body), many: [null, body] },
        ...{ boxes: [boxed(body)], pages: [body] },
      })
      const evaluated = checks.evaluatePublicDirectChecks(under_, row) as {
        value: {
          constraint: string
          result:
            | { ok: true; value: boolean | null }
            | { ok: false; error: { code?: string; waits?: string[]; message: string } }
        }[]
      }
      const lines = evaluated.value.map(({ constraint, result }) => {
        if (result.ok) return `${constraint} ${result.value}`
        const { code, waits, message } = result.error
        return `${constraint} ${code ? `error ${code}` : `${waits?.join(',')} ${message}`}`
      })
      return [option, text, lines.join('\n')]
    }),
  )
  await writeFile(join(root, 'decisions.json'), JSON.stringify(decisions))
  await writeFile(join(root, 'generated/go/queries/held/decisions.json'), JSON.stringify(decisions))
  await writeFile(join(root, 'generated/go/queries/held/cases.json'), given)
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
    if (encoding === null) {
      expect(answer).toBe(
        "pgsid: xml is unanswered: The server's encoding is not known. (waits on serverEncoding)",
      )
      continue
    }
    if (text.includes('€') && encoding === 'LATIN1') {
      expect(answer).toMatch(/^22P05 character with byte sequence 0xe2 0x82 0xac in encoding/u)
      continue
    }
    if (answer.includes('is unanswered')) {
      const name = /encoding="([^"]*)"/u.exec(text)?.[1] ?? ''
      if (!markedDocuments.includes(text)) expect([...knownNames, ''], text).not.toContain(name)
      const parses = kind === 'document' || text.includes('<!DOCTYPE')
      expect(answer).toBe(`pgsid: ${parses ? 'xml' : 'IS DOCUMENT'} ${library}`)
      continue
    }
    if (text.includes('\0')) {
      expect(answer).toBe('22021 invalid byte sequence for encoding "UTF8": 0x00')
      continue
    }
    const server = await db
      .query<{ read: string; document: boolean }>(
        `SELECT '|' || xml_out(v)::text AS read, v IS DOCUMENT AS document FROM (SELECT XMLPARSE(${kind} $1::text) AS v) AS made`,
        [text],
      )
      .then(
        ({ rows }) => `${rows[0]!.document}${rows[0]!.read}`,
        (error: { code: string; message: string }) => `${error.code} ${error.message}`,
      )
    expect(answer, `${kind} ${text} under ${encoding}`).toBe(server)
  }
})

it('leaves to the XML library alone what it decides', async () => {
  const answered = (text: string) => {
    const answer = described(['document', 'UTF8', text])
    return answer === `pgsid: xml ${library}` ? 'the library' : answer
  }
  for (const name of knownNames) {
    expect(answered(naming(name, 'e'))).toBe('true|<a>e</a>')
    expect(answered(doctyped(name))).toMatch(/^true/u)
  }
  for (const name of libraryNames) {
    expect(answered(naming(name, 'e'))).toBe('the library')
    expect(answered(doctyped(name))).toBe('the library')
    // What no library takes is refused.
    expect(answered(`${naming(name, 'e')}<b/>`)).toBe('2200M invalid XML document')
    // Content without a DOCTYPE is none of the library's, whose declaration the server reads.
    const text = naming(name, 'e')
    expect(codec.encodeXml(content(text), 'body')).toBe(text)
    expect(() => made.xmlIsDocument(content(text))).toThrow(`IS DOCUMENT ${library}`)
    expect(described(['content', 'UTF8', doctyped(name)])).toBe(`pgsid: xml ${library}`)
  }
  for (const text of markedDocuments) {
    expect(answered(text)).toBe('the library')
    if (markedContent.includes(text)) {
      expect(codec.encodeXml(content(text), 'body')).toBe(text)
      expect(() => made.xmlIsDocument(content(text))).toThrow(`IS DOCUMENT ${library}`)
    } else expect(described(['content', 'UTF8', text])).toBe('2200N invalid XML content')
  }
  for (const text of markedParts) {
    expect(answered(text)).toBe('2200M invalid XML document')
    expect(made.xmlIsDocument(content(text))).toBe(false)
  }
  // A value the server sent has no encoding in its declaration, and is answered.
  const { rows } = await db.query<{ sent: string }>(
    'SELECT XMLPARSE(CONTENT $1::text)::xml AS sent',
    [libraryText],
  )
  const read = codec.decodeXml(rows[0]!.sent, under('UTF8'))!
  expect([made.xmlIsDocument(read), codec.encodeXml(read, 'body')]).toEqual([true, rows[0]!.sent])
  // PGlite's client drops a mark that begins a value.
  const marked = await db.query<{ sent: string }>(
    `SELECT '|' || XMLPARSE(CONTENT $1::text)::text AS sent`,
    [markedText],
  )
  const kept = codec.decodeXml(marked.rows[0]!.sent.slice(1), under('UTF8'))
  expect(codec.encodeXml(kept, 'body')).toBe(markedText)
})

it.skipIf(serverUrl === undefined)(
  'answers for the names a server of an older library takes',
  async () => {
    const client = new pg.Client({ connectionString: serverUrl })
    await client.connect()
    try {
      const taken = async (text: string) =>
        (
          await client.query<{ taken: boolean }>(
            'SELECT xml_is_well_formed_document($1) AS taken',
            [text],
          )
        ).rows[0]!.taken
      for (const name of knownNames) expect(await taken(naming(name, 'e')), name).toBe(true)
      // PostgreSQL parses the text it converted: the declaration of content and of XPath's is not read.
      const { rows } = await client.query(
        `SELECT xml_is_well_formed_content($1) AS content, xpath_exists('/a', XMLPARSE(CONTENT $1)) AS path`,
        [libraryText],
      )
      expect(rows).toEqual([{ content: true, path: true }])
      // Whichever way its library decides a mark, the rest is answered as this server has it.
      for (const text of [...markedDocuments, ...markedParts]) {
        const { rows } = await client.query<{ content: boolean }>(
          'SELECT xml_is_well_formed_content($1) AS content',
          [text],
        )
        expect(rows[0]!.content, text).toBe([...markedContent, ...markedParts].includes(text))
        if (markedParts.includes(text)) expect(await taken(text), text).toBe(false)
      }
      const path = await client.query(
        `SELECT xpath('/a', XMLPARSE(CONTENT $1))::text AS found, XMLSERIALIZE(CONTENT XMLPARSE(CONTENT $1) AS text) AS kept,
          xmlelement(NAME b, XMLPARSE(CONTENT $1))::text AS inside`,
        [markedText],
      )
      expect(path.rows).toEqual([
        { found: '{<a/>}', kept: markedText, inside: `<b>${markedText}</b>` },
      ])
    } finally {
      await client.end()
    }
  },
)

it('keeps the text it is made of, and compares it', () => {
  for (const text of [' <a  x = "1" ></a> ', declared, standalone, '<a/>'])
    expect(codec.encodeXml(document(text), 'body')).toBe(text)
  expect(document('<a/>').isIdentical(content('<a/>'))).toBe(true)
  expect(content('<a/>').isIdentical(content('<a></a>'))).toBe(false)
  expect(document(declared).isIdentical(document('<a/>'))).toBe(false)
  expect(String(document(declared))).toBe(String(document('<a/>')))
  expect(() => must(made.xmlDocument(under('UTF8'), 'abc'))).toThrow('invalid XML document')
  expect(JSON.stringify({ body: document(declared) })).toBe('{"body":"<a/>"}')
})

it('keeps what the server sent, and parses none of it to send or check it', () => {
  // A text no server sends shows that nothing reads it.
  const text = '<a <b'
  const value = codec.decodeXml(text, under('UTF8'))!
  expect([String(value), codec.encodeXml(value, 'body')]).toEqual([text, text])
  expect(codec.sentXml(value, 'content')).toEqual({ kind: 'Value', value: text })
  expect(codec.receivedXml(value, 'body')).toEqual({ kind: 'Value', value: text })
  // Where the settings do not have the session's xmloption, the server decides.
  const parts = content('<a/><b/>')
  expect(codec.sentXml(parts, undefined)).toBe('option')
  for (const text of [libraryText, markedText]) {
    for (const option of [undefined, 'document'] as const)
      expect(codec.sentXml(content(text), option)).toBe('library')
    expect(codec.sentXml(content(text), 'content')).toMatchObject({ kind: 'Value' })
  }
  expect(codec.sentXml(parts, 'content')).toMatchObject({ kind: 'Value' })
  expect(codec.sentXml(parts, 'document')).toMatchObject({ kind: 'Error' })
  expect(codec.sentXml(content('<a/>'), undefined)).toMatchObject({ kind: 'Value' })
  // One read without the encoding of its server is passed along, and answers all the same.
  const unknown = codec.decodeXml('<a>é</a>')!
  expect([codec.encodeXml(unknown, 'body'), made.xmlIsDocument(unknown)]).toEqual([
    '<a>é</a>',
    true,
  ])
})

it('leaves a check of content to the server where the option is not known', () => {
  const answers = Object.fromEntries(
    decisions.map(([option, text, lines]) => [`${option} ${text}`, lines.split('\n').sort()]),
  )
  // Each check with the input whose reading it waits on; a domain's own is its value.
  const checks = [
    ['some_body', 'body'],
    ['some_leaf', 'value'],
    ...['box', 'many', 'boxes', 'pages'].map((name) => [`some_${name}`, name]),
  ].map(([name, input]) => [name!, input!] as const)
  checks.sort(([a], [b]) => (a < b ? -1 : 1))
  const all = (answer: string) => checks.map(([name]) => `${name} ${answer}`)
  // A document answers alike under every option.
  for (const option of ['', 'content', 'document'])
    expect(answers[`${option} <a/>`]).toEqual(all('true'))
  expect(answers[' <a/><b/>']).toEqual(
    checks.map(
      ([name, input]) =>
        `${name} xmlOption Whether the server takes the value given for ${input}, which is no xml document, depends on the xmloption of the session, which is not known.`,
    ),
  )
  for (const text of [libraryText, markedText]) {
    expect(answers[`content ${text}`]).toEqual(all('true'))
    for (const option of ['', 'document'])
      expect(answers[`${option} ${text}`]).toEqual(
        checks.map(
          ([name, input]) =>
            `${name}  Whether the server takes the value given for ${input} as an xml document depends on the XML library of the server, which may refuse the encoding the declaration names, or a byte order mark.`,
        ),
      )
  }
  expect(answers['content <a/><b/>']).toEqual(all('true'))
  expect(answers['document <a/><b/>']).toEqual(all('error 2200M'))
})

it('bundles neither the parser nor the printer with a query that reads xml and sends it', async () => {
  placeTypescriptRuntime(root)
  await writeFile(
    join(root, 'program.ts'),
    `export { echoXml } from './generated/ts/runtime/held/EchoXml.js'\n`,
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
  expect(carried).toEqual(expect.arrayContaining(['xml.js', 'xml-codec.js']))
  expect(carried.filter((path) => /^(?:xml-text\.js|evaluator\/pg_catalog\/)/u.test(path))).toEqual(
    [],
  )
}, 120_000)

it('types the values apart from text, and without an equality', async () => {
  await writeFile(
    join(root, 'usage.ts'),
    `import * as pg from '@pgsid/runtime/pg'
import { settings as known } from '@pgsid/runtime'
import type { InsertHeldParams } from './generated/ts/types/held/InsertHeld.js'
const settings = { serverEncoding: pg.must(known.serverEncoding('UTF8')) }
const body = pg.must(pg.xmlContent(settings, 'a<b/>'))
export const right: Pick<InsertHeldParams, 'body' | 'many'> = { body, many: pg.must(pg.array(pg.xmlType, [body, null])) }
export const none = pg.nullXml
export const whole: boolean = pg.xmlIsDocument(body)
// @ts-expect-error the value itself holds nothing that parses
body.isDocument
// @ts-expect-error a text is no xml value
export const text: pg.Xml = '<a/>'
// @ts-expect-error the settings are required
pg.xmlDocument('<a/>')
// @ts-expect-error xml has no equality
body.equals(body)
// @ts-expect-error xml has no order
body.compare(body)
// @ts-expect-error xml has no key
body.key()
`,
  )
  expect(strictestDiagnostics([join(root, 'usage.ts')])).toEqual([])
})

it.skipIf(!goAvailable)(
  'has no == in Go, nor a parse of text alone',
  async () => {
    const file = join(root, 'generated/go/queries/held/bad_test.go')
    for (const [line, message] of [
      ['_ = pgsid.XML{} == pgsid.XML{}', 'cannot be compared'],
      ['pgsid.ParseXMLDocument("<a/>")', 'not enough arguments in call'],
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
  // PGlite, which stands in for a server of UTF8 where none is given, hangs after a COPY or a parameter that fails.
  const lite = serverUrl === undefined
  const carried = encoding === 'UTF8' ? [...binaryTexts, ...convertedTexts] : binaryTexts
  const database = `pgsid_enc_probe_xml_${randomBytes(4).toString('hex')}`
  let client: pg.Client
  let url: string
  // Whether the server's XML library knows an encoding that not every one does.
  let taken: boolean
  // Whether it takes a byte order mark, which a server of UTF8 alone holds.
  let marks: boolean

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
    expect((await client.query('SHOW server_encoding')).rows).toEqual([
      { server_encoding: encoding },
    ])
    await client.query(schema)
    const { rows } = await client.query<{ taken: boolean }>(
      'SELECT xml_is_well_formed_document($1) AS taken',
      [libraryText],
    )
    taken = rows[0]!.taken
    marks =
      encoding === 'UTF8' &&
      (
        await client.query<{ taken: boolean }>('SELECT xml_is_well_formed_document($1) AS taken', [
          markedText,
        ])
      ).rows[0]!.taken
    await client.query(
      `INSERT INTO held VALUES (1, $1::xml, $1::xml::page, ROW($1::xml)::boxed, ARRAY[NULL, $1::xml])`,
      ['<a>é</a>'],
    )
  }, 120_000)
  afterAll(async () => {
    await client?.end()
    if (lite) return
    const administrator = new pg.Client({ connectionString: serverUrl })
    await administrator.connect()
    await administrator.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`)
    await administrator.end()
  })
  const same = async (first: number) => {
    const { rows } = await client.query(
      `SELECT ${columns.map((name) => `h.${name}::text = f.${name}::text`).join(' AND ')} AS same
        FROM held h, held f WHERE h.n = $1 AND f.n = 1`,
      [first],
    )
    expect(rows).toEqual([{ same: true }])
  }
  // The server holds each text as it was written, alone and in an array.
  const stored = async (first: number) => {
    const { rows } = await client.query<{ body: string; many: string[] }>(
      'SELECT body::text, many::text[] FROM held WHERE n >= $1 AND n < $1 + 10 ORDER BY n',
      [first],
    )
    expect(rows).toEqual(
      roundTexts.map((body, at) => ({ body, many: roundTexts.slice(0, at + 1) })),
    )
  }

  // Every place of a row that holds the row's text, byte for byte.
  const direct = async (first: number, given: readonly string[], from = 1, to = 6) => {
    const { rows } = await client.query<{ held: string[] }>(
      `SELECT (ARRAY[body::text, page::text, (box).x::text, many[2]::text, (boxes[1]).x::text,
          pages[1]::text])[${from}:${to}] AS held
        FROM direct WHERE n >= $1 AND n < $1 + $2::integer ORDER BY n`,
      [first, given.length],
    )
    expect(rows.map(({ held }) => held)).toEqual(
      given.map((text) => Array.from({ length: to - from + 1 }, () => text)),
    )
  }

  it('exchanges values in TypeScript, alone and in each container', async () => {
    let sent = 0
    const session = async () => {
      const connection = await connected(drivers.fromPg(client))
      return new Proxy(connection, {
        get: (target, name) => {
          const value = Reflect.get(target, name, target) as unknown
          if (typeof value !== 'function') return value
          return (...parameters: unknown[]) => {
            sent++
            return Reflect.apply(value, target, parameters) as unknown
          }
        },
      })
    }
    const ok = <T>(result: runtimeQueryable.Result<T, Error>): T => {
      if (!result.ok) throw result.error
      return result.value
    }
    type Row = {
      body: runtimePg.Xml
      page: runtimePg.Xml
      box: { x: runtimePg.Xml }
      many: runtimePg.PgArray<runtimePg.Xml, 1>
    }
    let connection = await session()
    const row = ok(await query['getHeld']!(connection, { n: 1 })) as Row
    for (const value of [row.body, row.page, row.box.x, row.many.at(2)!]) {
      expect(shown(value)).toBe('true|<a>é</a>')
      expect(value.isIdentical(content('<a>é</a>'))).toBe(true)
    }
    ok(await query['insertHeld']!(connection, { ...row, n: 10 }))
    await same(10)
    const empty = Object.fromEntries(columns.map((name) => [name, null]))
    for (const [at, text] of roundTexts.entries()) {
      const many = arrayOf(roundTexts.slice(0, at + 1).map(content))
      ok(
        await query['insertHeld']!(connection, { n: 20 + at, ...empty, body: content(text), many }),
      )
      const back = ok(await query['getHeld']!(connection, { n: 20 + at })) as Row
      expect([String(back.body), String(back.many.at(at + 1))]).toEqual([
        String(content(text)),
        String(content(text)),
      ])
      expect(back.body.isIdentical(content(text))).toBe(![declared, latin].includes(text))
    }
    await stored(20)
    for (const [at, text] of allTexts.entries()) {
      const [body, box] = [content(text), boxed(content(text))]
      const row = arraysOf({
        ...{ body, page: body, box },
        ...{ many: [null, body], boxes: [box], pages: [body] },
      })
      ok(await query['insertDirect']!(connection, { n: 100 + at, ...row }))
    }
    await direct(100, allTexts)
    const [parts, whole] = [content('<a/><b/>'), document('<a/>')]
    const outcomes = async (first: number, given: readonly [object, number, unknown][]) => {
      for (const [at, [change, calls, failure]] of given.entries()) {
        sent = 0
        const result = await query['insertHeld']!(connection, {
          n: first + at,
          ...empty,
          ...change,
        })
        const error = result.ok ? null : (result.error as Error & Record<string, unknown>)
        expect([
          sent,
          error &&
            (error['constraint'] ?? [
              (result as { parameter?: string }).parameter,
              error['code'],
              error.message,
            ]),
        ]).toEqual([calls, failure])
      }
    }
    const marked = (failure: unknown): [object, number, unknown][] =>
      encoding === 'UTF8' ? [[{ page: content(markedText) }, 1, marks ? null : failure]] : []
    // A value of the domain is one its constructor made, which refuses what is no document. One forced past it is
    // the server's to refuse, where the row's own check is evaluated before it is sent.
    const types = (await import(join(root, 'generated/ts/schema/public/types.ts'))) as object
    const paged = (text: string) => domainMade(types, 'page', content(text), connection.settings)
    expect(paged('a<b/>')).toMatchObject({ ok: false, error: { constraint: 'whole_page' } })
    expect(paged('<a/>')).toMatchObject({ ok: true })
    await outcomes(40, [
      [{}, 1, null],
      [{ body: document('<note/>') }, 0, 'no_note'],
      [{ page: content('a<b/>') }, 1, 'whole_page'],
      [{ body: parts }, 1, null],
      [{ page: content(libraryText) }, 1, taken ? null : 'whole_page'],
      ...marked('whole_page'),
    ])
    await client.query('SET xmloption = document')
    try {
      connection = await session()
      const refusal = (parameter?: string) => [parameter, '2200M', 'invalid XML document']
      await outcomes(50, [
        [{ body: parts }, 0, refusal('body')],
        // A value of the domain is read by the server alone.
        [{ page: parts }, 1, refusal()],
        [{ box: boxed(parts) }, 1, refusal()],
        [{ body: content(libraryText) }, 1, taken ? null : refusal()],
        [{ page: content(libraryText) }, 1, taken ? null : refusal()],
        ...marked(refusal()),
        [{ many: arrayOf([null, whole, parts]) }, 1, refusal()],
        [{ body: whole, page: whole, box: boxed(whole), many: arrayOf([null, whole]) }, 1, null],
      ])
      sent = 0
      expect(
        await query['countHeld']!(connection, { n: 1, body: whole, many: arrayOf([parts]) }),
      ).toMatchObject({ ok: false, error: { code: '2200M' } })
      expect(sent).toBe(1)
    } finally {
      await client.query('SET xmloption = content')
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
          PGSID_WHOLE_SERVER: lite ? '' : 'yes',
          PGSID_TAKES: taken ? 'yes' : '',
          PGSID_TAKES_MARK: marks || encoding !== 'UTF8' ? 'yes' : '',
        },
        timeout: 240_000,
      }).catch(failing)
      await same(100)
      await stored(110)
      await direct(200, allTexts)
      if (lite) return
      await direct(300, carried)
      await direct(350, carried, 1, 1)
    },
    300_000,
  )

  it.skipIf(!cargoAvailable)(
    'makes and exchanges values in Rust',
    async () => {
      await writeFile(join(root, 'src/main.rs'), rustSource)
      const result = await run(cargo, ['run', '--offline', '--quiet'], {
        cwd: root,
        env: {
          ...cargoEnvironment,
          PGSID_RUST_TEST_DATABASE_URL: url,
          PGSID_ENCODING: encoding,
          PGSID_WHOLE_SERVER: lite ? '' : 'yes',
          PGSID_TAKES: taken ? 'yes' : '',
          PGSID_TAKES_MARK: marks || encoding !== 'UTF8' ? 'yes' : '',
        },
        timeout: 900_000,
        maxBuffer: 64 * 1024 * 1024,
      }).catch(failing)
      expect(result.stdout).toContain('ok')
      await same(200)
      await stored(210)
      if (lite) return
      await direct(400, carried)
      await direct(450, carried)
      await direct(480, textOnlyTexts)
    },
    1_000_000,
  )
})

it.skipIf(!cargoAvailable)(
  'has no == in Rust, nor a parse of text alone',
  async () => {
    for (const [line, message] of [
      ['fn bad(a: pgsid::Xml) -> bool { a == a }', 'cannot be applied to type'],
      ['fn bad() { let _ = pgsid::Xml::document("<a/>"); }', 'takes 2 arguments'],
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
