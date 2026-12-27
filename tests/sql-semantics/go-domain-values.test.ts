import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildProject } from '../../src/project-runtime.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import {
  directDomains,
  domainAnswer,
  domainCases,
  domainFixture,
  domainNames as names,
  untranslatedDomains,
  type DomainName,
} from '../support/domain-cases.js'
import { writeGoModule } from '../support/go-module.js'

// The constructors of a project's domains, held against what the server makes of the same text given for a
// parameter of the domain, and the queries that take and give their values.

const serverUrl = process.env['PGSID_TEST_SERVER_URL']
const encodings = ['UTF8', 'LATIN1', 'SQL_ASCII'] as const
type Encoding = (typeof encodings)[number]
const database = (encoding: Encoding) =>
  `pgsid_enc_probe_domains_go_${process.pid}_${encoding.toLowerCase()}`
const urlOf = (encoding?: Encoding): string => {
  const url = new URL(serverUrl!)
  if (encoding) url.pathname = `/${database(encoding)}`
  return url.href
}

const column = (name: string): string => name.replace('.', '_')
// In the domain's schema, since Go has no two packages that import each other.
const tableOf = (name: string): string => `${name.split('.')[0]!}.t_${column(name)}`
const pascal = (name: string): string =>
  name.replace(/(?:^|_)([a-z0-9])/gu, (_, letter: string) => letter.toUpperCase())
const goType = (name: string, prefix = ''): string => {
  const [schema, own] = name.split('.') as [string, string]
  return `${schema}.${prefix}${pascal(own)}`
}
// Those declared NOT NULL themselves, whose parameters take no NULL.
const required: ReadonlySet<string> = new Set(['app.lead_email', 'app.given', 'app.present_last'])
// What reads a text as a value of the type beneath.
const bottoms: Readonly<Record<string, string>> = {
  text: 'asText',
  varchar: 'asText',
  bpchar: 'asText',
  name: 'asText',
  'app.ext': 's.asExt',
  numeric: 'asNumeric',
  int4: 'asInteger[int32]',
  int8: 'asInteger[int64]',
  float4: 'asFloat4',
  oid: 'asOID',
  timestamptz: 'asTimestamptz',
  jsonb: 'pgsid.MustParseJSONB[any]',
  int4range: 'asInt4Range',
  'int4[]': 'asArray[int32]',
  'varchar[]': 'asArray[string]',
  'app.level': 'asLevel',
  'app.pair': 'app.MustParsePair',
}
// The Go type of a value of the type beneath, where it is not text.
const valueTypes: Readonly<Record<string, string>> = {
  numeric: 'pgsid.Numeric',
  int4: 'int32',
  int8: 'int64',
  float4: 'float32',
  oid: 'pgsid.OID',
  timestamptz: 'pgsid.Timestamptz',
  jsonb: 'pgsid.JSONB[any]',
  int4range: 'pgsid.Int4Range',
  'int4[]': 'pgsid.Array1[int32]',
  'varchar[]': 'pgsid.Array1[string]',
  'app.level': 'app.Level',
  'app.pair': 'app.Pair',
  'app.ext': 'app.Ext',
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

const schema = `${domainFixture}${names
  .map((name) => `CREATE TABLE ${tableOf(name)} (id int4 PRIMARY KEY, v ${name});\n`)
  .join('')}CREATE TABLE app.lists (id int4 PRIMARY KEY, list app.email[], emails app.emails);
CREATE TYPE app.contact AS (id int4, e app.email);
CREATE TABLE app.contacts (c app.contact);
CREATE TABLE app.guarded (e app.email, a app.asked, CONSTRAINT e_short CHECK (length(e) < 20), CONSTRAINT a_not_ok CHECK (a <> 'ok'));
CREATE TABLE app.strict (e app.email NOT NULL, g app.given, CONSTRAINT e_or_g CHECK (length(e) < 20 OR g = 'x'));
CREATE DOMAIN app.still_given AS app.lead_email;
CREATE TABLE app.again (v app.still_given);
CREATE DOMAIN app.names AS name[];
CREATE DOMAIN other.many AS app.email[] CHECK (cardinality(VALUE) < 2);
CREATE DOMAIN app.slugs AS text[] COLLATE "C";
CREATE DOMAIN app.more_slugs AS app.slugs CHECK (cardinality(VALUE) < 4);
CREATE DOMAIN app.lengths AS app.span CHECK (upper(VALUE) < 100);
CREATE TABLE app.plain (a int4 NOT NULL, b varchar(3));
CREATE DOMAIN app.whole_row AS app.plain CHECK ((VALUE).a > 0);
CREATE DOMAIN app.closed AS text CHECK (VALUE IN ('open', 'closed'));
CREATE DOMAIN app.really_closed AS app.closed CHECK (VALUE <> 'open');
CREATE TYPE app.shadows AS ("base" int4, "string" int4, "value" int4, "new" int4);
CREATE DOMAIN app.shadowed AS app.shadows CHECK ((VALUE).value > 0);
CREATE DOMAIN app.badge AS text CHECK (VALUE <> '');
CREATE TYPE app.new_badge AS ("fields" int4, badge app.badge);
CREATE TYPE app.must_new_badge AS ENUM ('fields');
CREATE DOMAIN app.new_badge_fields AS app.new_badge;
CREATE TYPE app.amt_span AS RANGE (subtype = app.amt);
CREATE TYPE app.email_span AS RANGE (subtype = app.email, collation = "C");
CREATE TABLE app.spans (id int4 PRIMARY KEY, amts app.amt_span, emails app.email_span);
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
INSERT INTO ${tableOf(name)} (id, v) VALUES (1, @v)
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
-- name: PutSpans :one
INSERT INTO app.spans (id, amts, emails) VALUES (@id, @amts, @emails) RETURNING amts, emails;
-- name: GetEmails :one
SELECT emails FROM app.lists WHERE id = @id;
`
const expressions = `-- name: LengthOfEmail
SELECT length(@v::app.email) AS v;
-- name: LengthOfAsked
SELECT length(@v::app.asked) AS v;
`

/** What a generated constructor takes and gives; none where there is no constructor. */
interface Form {
  readonly settings: boolean
  readonly refuses: boolean
  // Whether its values are a list, which are read of their texts.
  readonly listed?: boolean
}

const goTest = (forms: ReadonlyMap<string, Form>) => `package held

import (
	"context"
	"database/sql/driver"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"

	"example.com/domains/generated/db/app"
	"example.com/domains/generated/db/every"
	"example.com/domains/generated/db/other"
	expressions "example.com/domains/generated/expressions/held"
	support "example.com/domains/generated/queries/pgsid/pgx"
	"example.com/pgsidtest"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	pgsid "github.com/racinette/pgsid/go"
)

type answer struct{ Text, Code, Message *string }

// The text the server gives, "NULL" for none, or its refusal.
func (a answer) String() string {
	switch {
	case a.Code != nil:
		return *a.Code + " " + *a.Message
	case a.Text == nil:
		return "NULL"
	}
	return "= " + *a.Text
}

type domainCase struct {
	Texts   []string
	Answers []answer
	Null    answer
}

func some[T any](value T) pgsid.Null[T] { return pgsid.Null[T]{V: value, Valid: true} }
func must[T any](value T, err error) T {
	if err != nil {
		panic(err)
	}
	return value
}
func same(t *testing.T, got, want any) {
	t.Helper()
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %v, not %v", got, want)
	}
}
func panicked(call func()) (message string) {
	defer func() {
		if caught := recover(); caught != nil {
			message = fmt.Sprint(caught)
		}
	}()
	call()
	return ""
}
func unanswered(t *testing.T, words []string, call func()) {
	t.Helper()
	message := panicked(call)
	for _, word := range append(words, "unanswered") {
		if !strings.Contains(message, word) {
			t.Errorf("%q does not say %q", message, word)
		}
	}
}
func violated(domain, constraint string) string {
	return "23514 value for domain " + domain + " violates check constraint \\"" + constraint + "\\""
}

// What refused a value or a statement: the server, or what was asked before it was sent.
func failure(err error) (where, what string) {
	var server *pgconn.PgError
	var evaluation *pgsid.CheckEvaluationFailure
	var violation *pgsid.CheckViolation
	var null *pgsid.NotNullViolation
	var refused *pgsid.SQLError
	switch {
	case err == nil:
		return "", "taken"
	case errors.As(err, &server):
		return "sent", server.Code + " " + server.Message
	case errors.As(err, &refused):
		return "unsent", refused.SQLState() + " " + refused.Message()
	case errors.As(err, &evaluation):
		return "unsent", evaluation.SQLState() + " " + evaluation.Error()
	case errors.As(err, &null):
		return "unsent", null.SQLState() + " " + null.Error()
	case errors.As(err, &violation):
		return "unsent", violation.SQLState() + " " + violation.Error()
	}
	return "unsent", err.Error()
}
func refused[T any](_ T, err error) string {
	_, what := failure(err)
	return what
}

func asText(_ pgsid.Settings, text string) string                    { return text }
func asNumeric(_ pgsid.Settings, text string) pgsid.Numeric          { return pgsid.MustParseNumeric(text) }
func asOID(_ pgsid.Settings, text string) pgsid.OID                  { return pgsid.NewOID(uint32(must(strconv.ParseUint(text, 10, 32)))) }
func asFloat4(_ pgsid.Settings, text string) float32                 { return float32(must(strconv.ParseFloat(text, 32))) }
func asTimestamptz(_ pgsid.Settings, text string) pgsid.Timestamptz  { return pgsid.MustParseTimestamptz(text) }
func asInt4Range(_ pgsid.Settings, text string) pgsid.Int4Range      { return pgsid.MustParseInt4Range(text) }
func asLevel(_ pgsid.Settings, text string) app.Level                { return must(app.ParseLevel(text)) }
func asArray[T any](settings pgsid.Settings, text string) pgsid.Array1[T] { return must(pgsid.ParseArray1[T](settings, text)) }
func asInteger[T int32 | int64](_ pgsid.Settings, text string) T {
	return T(must(strconv.ParseInt(text, 10, 64)))
}

// The server alone makes a value of a type nothing is known of.
func (s *session) asExt(_ pgsid.Settings, text string) (value app.Ext) {
	if err := s.conn.QueryRow(s.ctx, "SELECT $1::text::app.ext", text).Scan(&value); err != nil {
		s.t.Fatal(err)
	}
	return value
}

type session struct {
	t        *testing.T
	ctx      context.Context
	conn     *pgx.Conn
	q        *Queries
	settings pgsid.Settings
	cases    map[string]domainCase
	// The texts whose constructor leaves the answer open, with why.
	undecided []string
}

func connect(t *testing.T, database string) *session {
	ctx := context.Background()
	conn := must(pgx.Connect(ctx, os.Getenv("PGSID_DOMAINS_"+strings.ToUpper(database))))
	t.Cleanup(func() { conn.Close(ctx) })
	must(conn.Exec(ctx, "SET TimeZone = 'Europe/Rome'"))
	if err := support.RegisterTypes(ctx, conn); err != nil {
		t.Fatal(err)
	}
	connection := must(pgsid.Connect(ctx, conn, pgsid.Settings{ArrayNulls: some(pgsid.ArrayNulls(true))}))
	s := &session{t: t, ctx: ctx, conn: conn, q: New(connection), settings: connection.Settings()}
	if err := json.Unmarshal(must(os.ReadFile("../../../"+database+".json")), &s.cases); err != nil {
		t.Fatal(err)
	}
	return s
}

// Each text through the constructor and, where that gives a value, through a query, against the server's answer.
func constructed[V any, D fmt.Stringer](s *session, name, below string, read func(pgsid.Settings, string) V, make func(V) (D, error), echo func(D) (any, error), put func(D) error) {
	given := s.cases[name]
	for index, text := range given.Texts {
		shown, wants := name+" "+text, given.Answers[index].String()
		var value D
		var err error
		// A name's own reader cuts it, which the constructor is to do.
		bottom := read(s.settings, text)
		if message := panicked(func() { value, err = make(bottom) }); message != "" {
			s.undecided = append(s.undecided, shown+" | "+message)
			continue
		}
		if err != nil {
			if _, what := failure(err); what != wants {
				s.t.Errorf("%s: refused with %s, not %s", shown, what, wants)
			}
			continue
		}
		sent, err := echo(value)
		if err != nil {
			s.t.Errorf("%s %s: %v, %v", s.settings.ServerEncoding.V, shown, err, value)
			continue
		}
		for _, each := range []any{value, sent} {
			var back answer
			if err := s.conn.QueryRow(s.ctx, "SELECT concat($1::"+name+")", each).Scan(&back.Text); err != nil || back.String() != wants {
				s.t.Errorf("%s: %s, %v, not %s", shown, back, err, wants)
			}
		}
		if err := put(value); err != nil {
			s.t.Errorf("%s: stored, %v", shown, err)
		}
		// Nothing here reads the text of a type the module does not know.
		if below == "app.ext" {
			continue
		}
		// The text is read, within an array, as its value is.
		quoted := "{\\"" + strings.NewReplacer("\\\\", "\\\\\\\\", "\\"", "\\\\\\"").Replace(text) + "\\"}"
		if list, err := pgsid.ParseArray1[D](s.settings, quoted); err != nil || list.List()[0].V.String() != value.String() {
			s.t.Errorf("%s: read as %v, %v, not %v", shown, list, err, value)
		}
	}
}

func (s *session) answersAsTheServerDoes() {
	ctx, q, settings := s.ctx, s.q, s.settings
	_ = settings
${names
  .flatMap((name) => {
    const form = forms.get(goType(name))
    if (!form) return []
    const query = pascal(column(name))
    const read = bottoms[domainCases[name].bottom]!
    const call = form.listed
      ? `${goType(name, 'Parse')}(value.String())`
      : `${goType(name, 'New')}(${form.settings ? 'settings, ' : ''}value)`
    const parameter = required.has(name) ? 'value' : 'some(value)'
    return `	constructed(s, "${name}", "${domainCases[name].bottom}", ${read},
		func(value ${valueTypes[domainCases[name].bottom] ?? 'string'}) (${goType(name)}, error) { return ${call}${form.refuses ? '' : ', nil'} },
		func(value ${goType(name)}) (any, error) { row, err := q.Echo${query}(ctx, Echo${query}Params{V: ${parameter}}); return row.V, err },
		func(value ${goType(name)}) error { _, err := q.Put${query}(ctx, Put${query}Params{V: ${parameter}}); return err })`
  })
  .join('\n')}
}

func TestAnswersAsTheServerDoes(t *testing.T) {
	undecided := map[string][]string{}
	for _, database := range []string{"utf8", "latin1", "sql_ascii"} {
		s := connect(t, database)
		s.answersAsTheServerDoes()
		undecided[database] = s.undecided
	}
	if err := os.WriteFile("../../../undecided.json", must(json.Marshal(undecided)), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestAnswersANullAsTheServerDoes(t *testing.T) {
	s := connect(t, "utf8")
	ctx, q := s.ctx, s.q
	var reached []string
	asked := func(name string, echo, put func() error) {
		wants := s.cases[name].Null.String()
		if wants == "NULL" {
			wants = "taken"
		}
		if _, what := failure(echo()); what != wants {
			t.Errorf("%s: a NULL is answered %s, not %s", name, what, wants)
		}
		where, what := failure(put())
		if what != wants {
			t.Errorf("%s: a NULL written is answered %s, not %s", name, what, wants)
		}
		if where == "sent" {
			reached = append(reached, name)
		}
	}
${names
  .filter((name) => !required.has(name))
  .map((name) => {
    const query = pascal(column(name))
    return `	asked("${name}", func() error { _, err := q.Echo${query}(ctx, Echo${query}Params{}); return err }, func() error { _, err := q.Put${query}(ctx, Put${query}Params{}); return err })`
  })
  .join('\n')}
	// The server is left the NULL that a NOT NULL alone refuses where the statement may update a row instead,
	// and one written to a column with a modifier of its own.
	same(t, reached, []string{"app.given_again", "app.planned"})
}

func TestChecksNoValueAgain(t *testing.T) {
	s := connect(t, "utf8")
	ctx, q, settings := s.ctx, s.q, s.settings
	bad := pgsidtest.SentText[app.Email]("nope")
	list := must(pgsid.NewArray1WithSettings(settings, []pgsid.Null[app.Email]{some(bad)}))
	contact := must(app.NewContact(settings, app.ContactFields{E: some(bad)}))
	emails := must(app.NewEmails(settings, list))
	span := must(app.NewEmailSpan(settings, pgsid.Inclusive(bad), pgsid.Unbounded[app.Email]()))
	for name, send := range map[string]func() error{
		"echo":     func() error { _, err := q.EchoAppEmail(ctx, EchoAppEmailParams{V: some(bad)}); return err },
		"put":      func() error { _, err := q.PutAppEmail(ctx, PutAppEmailParams{V: some(bad)}); return err },
		"list":     func() error { _, err := q.PutList(ctx, PutListParams{V: some(list)}); return err },
		"emails":   func() error { _, err := q.PutEmails(ctx, PutEmailsParams{V: some(emails)}); return err },
		"spans":    func() error { _, err := q.PutSpans(ctx, PutSpansParams{Id: 9, Emails: some(span)}); return err },
		"strict":   func() error { return q.PutStrict(ctx, PutStrictParams{E: bad, G: app.NewGiven("x")}) },
		"contact":  func() error { return q.PutContact(ctx, PutContactParams{V: some(contact)}) },
		// A value that is not of the domain has its column's domain for the server to ask.
		"text": func() error { return q.PutText(ctx, PutTextParams{V: some("nope")}) },
	} {
		if where, what := failure(send()); where != "sent" || what != violated("app.email", "base_ck") {
			t.Errorf("%s is refused %s with %s", name, where, what)
		}
	}
	// The row's own checks are evaluated over it, and a NULL is asked of its domain.
	long := must(app.NewEmail(settings, strings.Repeat("x", 30)+"@"))
	where, what := failure(q.PutStrict(ctx, PutStrictParams{E: long, G: app.NewGiven("y")}))
	same(t, where+": "+what, "unsent: 23514 new row for relation \\"strict\\" violates check constraint \\"e_or_g\\"")
	where, what = failure(q.PutAgain(ctx, PutAgainParams{}))
	same(t, where+": "+what, "unsent: 23502 domain app.still_given does not allow null values")
	// What is asked of a value or a row by name lists the domain's checks all the same.
	listed := func(evaluations []pgsid.CheckEvaluation, err error) (answers []string) {
		if err != nil {
			t.Fatal(err)
		}
		for _, each := range evaluations {
			value, failure := each.Result()
			answers = append(answers, fmt.Sprint(each.Constraint(), value.V, failure))
		}
		return answers
	}
	same(t, listed(app.EvaluateAppStrictChecks(settings, app.AppStrictCheckInput{E: pgsid.KnownCheckValue(bad), G: pgsid.KnownCheckValue(app.NewGiven("x"))})), []string{"base_ckfalse <nil>", "e_or_gtrue <nil>"})
	same(t, listed(app.EvaluateAppEmailDomainChecks(settings, app.AppEmailCheckInput{Value: pgsid.KnownCheckValue(bad)})), []string{"base_ckfalse <nil>"})
}

func TestLeavesAValueCastToTheDomainToTheServer(t *testing.T) {
	s := connect(t, "utf8")
	ctx, q, settings := s.ctx, s.q, s.settings
	texts := func(items ...string) pgsid.Null[pgsid.Array1[string]] {
		list := make([]pgsid.Null[string], len(items))
		for index, item := range items {
			list[index] = some(item)
		}
		return some(must(pgsid.NewTextArray1(settings, list)))
	}
	byServer := func(name string, err error, wants string) {
		t.Helper()
		if where, what := failure(err); where != "sent" || what != wants {
			t.Errorf("%s: %s with %s, not %s", name, where, what, wants)
		}
	}
	email := func(text string) (string, error) { row, err := q.CastEmail(ctx, CastEmailParams{V: some(text)}); return fmt.Sprint(row.V.V), err }
	same(t, must(email("a@x")), "a@x")
	_, err := email("nope")
	byServer("a value", err, violated("app.email", "base_ck"))
	asked := func(text string) (string, error) { row, err := q.CastAsked(ctx, CastAskedParams{V: some(text)}); return fmt.Sprint(row.V.V), err }
	same(t, must(asked("ok")), "ok")
	for text, constraint := range map[string]string{"bad": "a_ck", "no": "b_ck"} {
		_, err := asked(text)
		byServer(text, err, violated("app.asked", constraint))
	}
	list := func(items ...string) (string, error) { row, err := q.CastList(ctx, CastListParams{V: texts(items...)}); return row.V.V.String(), err }
	same(t, must(list("a@x", "b@x")), "{a@x,b@x}")
	_, err = list("a@x", "nope")
	byServer("an array", err, violated("app.email", "base_ck"))
	contact := func(text string) (app.Contact, error) { row, err := q.CastContact(ctx, CastContactParams{V: some(text)}); return row.V, err }
	made := must(app.NewContact(settings, app.ContactFields{Id: some(int32(1)), E: some(must(app.NewEmail(settings, "a@x")))}))
	same(t, app.ContactIsIdentical(must(contact("a@x")), made), true)
	_, err = contact("nope")
	byServer("a row's field", err, violated("app.email", "base_ck"))
	guarded := func(e, a string) string {
		row, err := q.PutGuarded(ctx, PutGuardedParams{E: some(e), A: some(a)})
		if err != nil {
			_, what := failure(err)
			return what
		}
		return fmt.Sprint(row.V.V)
	}
	long := strings.Repeat("x", 30) + "@"
	for given, wants := range map[[2]string]string{
		{"a@x", "fine"}:  "a@x",
		{"nope", "fine"}: violated("app.email", "base_ck"),
		{"a@x", "bad"}:   violated("app.asked", "a_ck"),
		{long, "fine"}:   "23514 new row for relation \\"guarded\\" violates check constraint \\"e_short\\"",
		// The server answers for the domain before the table's checks, of which this row fails one.
		{long, "bad"}: violated("app.asked", "a_ck"),
	} {
		same(t, guarded(given[0], given[1]), wants)
	}
	// A value the server made of one of its checks is taken as any other is.
	var fine app.Asked
	if err := s.conn.QueryRow(ctx, "SELECT 'fine'::text::app.asked").Scan(&fine); err != nil {
		t.Fatal(err)
	}
	same(t, must(q.PutAppAsked(ctx, PutAppAskedParams{V: some(fine)})).V.V, fine)
	// An explicit cast cuts what the constructor refuses, as a parameter of the domain is.
	var cut app.Code
	if err := s.conn.QueryRow(ctx, "SELECT 'abcd'::text::app.code").Scan(&cut); err != nil {
		t.Fatal(err)
	}
	same(t, cut.Base()+" "+refused(app.NewCode(settings, "abcd")), "abc 22001 value too long for type character varying(3)")
}

func TestKeepsAValueInAContainer(t *testing.T) {
	s := connect(t, "utf8")
	ctx, q, settings := s.ctx, s.q, s.settings
	email := func(text string) pgsid.Null[app.Email] { return some(must(app.NewEmail(settings, text))) }
	list := must(pgsid.NewArray1WithSettings(settings, []pgsid.Null[app.Email]{email("b@x"), {}, email("a@x")}))
	back := must(q.PutList(ctx, PutListParams{V: some(list)})).V.V
	same(t, fmt.Sprint(back, back.IsIdentical(list)), "{b@x,NULL,a@x} true")
	few := must(app.NewEmails(settings, must(pgsid.NewArray1WithSettings(settings, []pgsid.Null[app.Email]{email("b@x")}))))
	stored := must(q.PutEmails(ctx, PutEmailsParams{V: some(few)})).V.V
	same(t, fmt.Sprint(stored, stored.IsIdentical(few), len(stored.Base().List())), "{b@x} true 1")
	amts := must(app.NewAmtSpan(pgsid.Inclusive(must(app.NewAmt(pgsid.MustParseNumeric("1.005")))), pgsid.Exclusive(must(app.NewAmt(pgsid.MustParseNumeric("2"))))))
	emails := must(app.NewEmailSpan(settings, pgsid.Inclusive(email("B@").V), pgsid.Inclusive(email("a@").V)))
	spans := must(q.PutSpans(ctx, PutSpansParams{Id: 1, Amts: some(amts), Emails: some(emails)}))
	same(t, fmt.Sprint(spans.Amts.V, spans.Amts.V.Equal(amts), spans.Emails.V, spans.Emails.V.Equal(emails)), "[1.01,2.00) true [B@,a@] true")
	// A column of the domain gives a value of it, on which no check is evaluated.
	must(s.conn.Exec(ctx, "INSERT INTO app.lists (id, emails) VALUES (3, '{c@x}'); INSERT INTO app.t_app_email VALUES (4, 'c@x')"))
	var read app.Emails = must(q.GetEmails(ctx, GetEmailsParams{Id: some(int32(3))})).Emails.V
	same(t, read.String(), "{c@x}")
	of := must(q.OfEmail(ctx, OfEmailParams{V: some("c@x")}))
	same(t, []any{len(of), of[0].Id, of[0].V}, []any{1, int32(4), email("c@x").V})
	same(t, refused(app.NewEmails(settings, list)), violated("app.emails", "emails_check"))
	elsewhere := func(count int) pgsid.Array1[app.Email] {
		return must(pgsid.NewArray1WithSettings(settings, slices.Repeat([]pgsid.Null[app.Email]{some(must(app.NewEmail(settings, "a@x")))}, count)))
	}
	same(t, []string{refused(other.NewMany(settings, elsewhere(1))), refused(other.NewMany(settings, elsewhere(2)))}, []string{"taken", violated("other.many", "many_check")})
	// Text is read through the whole constructor, of an element and of a field too.
	same(t, refused(pgsid.ParseArray1[app.Email](settings, "{a@x,nope}")), violated("app.email", "base_ck"))
	same(t, refused(app.ParseContact(settings, "(1,nope)")), violated("app.email", "base_ck"))
	same(t, refused(app.ParseEmailSpan(settings, "[nope,)")), violated("app.email", "base_ck"))
	same(t, refused(pgsid.NewArray1WithSettings(settings, []pgsid.Null[app.PresentLast]{{}})), "23502 domain app.present_last does not allow null values")
	// An array says no text type of its own, so the domain cuts its names.
	long := must(pgsid.NewTextArray1(settings, []pgsid.Null[string]{some(strings.Repeat("é", 40))}))
	same(t, must(app.NewNames(settings, long)).String(), "{"+strings.Repeat("é", 31)+"}")
}

// The ways pgx has of sending a parameter, and COPY.
func TestSendsAValueInEveryMode(t *testing.T) {
	s := connect(t, "utf8")
	email := must(app.NewEmail(s.settings, "é@x"))
	list := must(pgsid.NewArray1WithSettings(s.settings, []pgsid.Null[app.Email]{some(email), {}}))
	emails := must(app.NewEmails(s.settings, list))
	contact := must(app.NewContact(s.settings, app.ContactFields{Id: some(int32(1)), E: some(email)}))
	amt, hi := must(app.NewAmt(pgsid.MustParseNumeric("1.5"))), app.HiMid
	doc := must(app.NewDoc(s.settings, pgsid.MustParseJSONB[any](s.settings, "{\\"id\\": 1}")))
	for _, mode := range []pgx.QueryExecMode{pgx.QueryExecModeCacheStatement, pgx.QueryExecModeCacheDescribe, pgx.QueryExecModeDescribeExec, pgx.QueryExecModeExec, pgx.QueryExecModeSimpleProtocol} {
		var values struct {
			email   app.Email
			none    pgsid.Null[app.Email]
			list    pgsid.Array1[app.Email]
			emails  app.Emails
			contact app.Contact
			amt     app.Amt
			hi      app.Hi
			doc     app.Doc
		}
		err := s.conn.QueryRow(s.ctx, "SELECT $1::app.email, NULL::app.email, $2::app.email[], $3::app.emails, $4::app.contact, $5::app.amt, $6::app.hi, $7::app.doc", mode, email, list, emails, contact, amt, hi, doc).
			Scan(&values.email, &values.none, &values.list, &values.emails, &values.contact, &values.amt, &values.hi, &values.doc)
		if err != nil {
			t.Errorf("%s: %v", mode, err)
			continue
		}
		same(t, []any{values.email, values.none.Valid, values.list.IsIdentical(list), values.emails.IsIdentical(emails), app.ContactIsIdentical(values.contact, contact), values.amt.String(), values.hi, values.doc.Equal(doc)},
			[]any{email, false, true, true, true, "1.50", hi, true})
	}
	rows := [][]any{{int32(20), email}, {int32(21), pgsid.Null[app.Email]{}}}
	if copied, err := s.conn.CopyFrom(s.ctx, pgx.Identifier{"app", "t_app_email"}, []string{"id", "v"}, pgx.CopyFromRows(rows)); err != nil || copied != 2 {
		t.Errorf("%d rows are copied: %v", copied, err)
	}
	if _, err := s.conn.CopyFrom(s.ctx, pgx.Identifier{"app", "lists"}, []string{"id", "list", "emails"}, pgx.CopyFromRows([][]any{{int32(20), list, emails}})); err != nil {
		t.Error(err)
	}
	var text string
	if err := s.conn.QueryRow(s.ctx, "SELECT (SELECT array_agg(v ORDER BY id) FROM app.t_app_email WHERE id > 19)::text || (SELECT list::text || emails::text FROM app.lists WHERE id = 20)").Scan(&text); err != nil || text != strings.Repeat("{é@x,NULL}", 3) {
		t.Errorf("copied as %s, %v", text, err)
	}
}

func TestComparesAsTheTypeBeneath(t *testing.T) {
	s := connect(t, "utf8")
	settings := s.settings
	amt := func(text string) app.Amt { return must(app.NewAmt(pgsid.MustParseNumeric(text))) }
	same(t, []any{amt("1.0").Equal(amt("1.00")), amt("1").Compare(amt("2")), amt("1.0").IsIdentical(amt("2")), amt("1.0").Key() == amt("1.00").Key()}, []any{true, -1, false, true})
	email := must(app.NewEmail(settings, "a@corp.example"))
	work := must(app.NewWorkEmail(settings, email.Base()))
	same(t, []any{work.Base() == email, work.Base().Base(), fmt.Sprint(work), fmt.Sprintf("%v", some(work).V)}, []any{true, "a@corp.example", "a@corp.example", "a@corp.example"})
	same(t, must(app.NewLeadEmail(settings, "lead@corp.example")).Base().Base().Base(), "lead@corp.example")
	// The operator and a map tell values apart where the type beneath lets them.
	ages := map[app.WorkEmail]int{work: 1}
	same(t, ages[must(app.NewWorkEmail(settings, "a@corp.example"))], 1)
	same(t, string(must(json.Marshal(map[string]any{"one": work, "none": pgsid.Null[app.WorkEmail]{}}))), "{\\"none\\":null,\\"one\\":\\"a@corp.example\\"}")
	same(t, string(must(json.Marshal(ages))), "{\\"a@corp.example\\":1}")
	// An order under a collation is the containers', which have the one the domain declares.
	unknown := settings
	unknown.DefaultCollation = pgsid.Null[pgsid.DefaultCollation]{}
	slugs := func(text string) pgsid.Array1[app.Slug] { return must(pgsid.NewArray1WithSettings(unknown, []pgsid.Null[app.Slug]{some(must(app.NewSlug(settings, text)))})) }
	same(t, must(slugs("b").Compare(slugs("é"))), -1)
	words := func(text string) pgsid.Array1[string] { return must(pgsid.NewTextArray1(unknown, []pgsid.Null[string]{some(text)})) }
	unanswered(t, []string{"defaultCollation"}, func() { words("a").Compare(words("B")) })
	same(t, must(newSlugs(words("a")).Compare(newSlugs(words("B")))), 1)
	same(t, must(must(app.NewMoreSlugs(settings, words("a"))).Compare(must(app.NewMoreSlugs(settings, words("B"))))), 1)
	usernames := func(text string) pgsid.Array1[app.Username] { return must(pgsid.NewArray1WithSettings(unknown, []pgsid.Null[app.Username]{some(app.NewUsername(text))})) }
	unanswered(t, []string{"defaultCollation"}, func() { usernames("a").Compare(usernames("B")) })
	// An enum, a composite, a row and a range, each beneath a domain.
	mid, high := app.HiMid, app.HiHigh
	same(t, []any{mid.Compare(high), mid.Base() == app.LevelMid, refused(app.ParseHi("low"))}, []any{-1, true, violated("app.hi", "hi_check")})
	place := must(app.NewPlace(settings, must(app.NewPair(settings, app.PairFields{A: some(int32(1))}))))
	same(t, []any{place.Base().A(), place.Base().B()}, []any{some(int32(1)), pgsid.Null[string]{}})
	row := func(a int32) (app.WholeRow, error) { return app.NewWholeRow(settings, must(app.NewPlainRowType(settings, app.PlainRowTypeFields{A: some(a)}))) }
	same(t, []any{must(row(1)).Base().A(), refused(row(0))}, []any{some(int32(1)), violated("app.whole_row", "whole_row_check")})
	span := must(app.NewLengths(settings, pgsid.MustParseInt4Range("[1,5)")))
	same(t, []any{span.String(), span.Base().Base().IsEmpty(), refused(app.NewLengths(settings, pgsid.MustParseInt4Range("[1,200)")))}, []any{"[1,5)", false, violated("app.lengths", "lengths_check")})
	closed := app.ReallyClosedClosed
	same(t, []any{closed.Base().Base(), refused(app.ParseReallyClosed("open")), refused(app.ParseReallyClosed("shut"))}, []any{"closed", violated("app.really_closed", "really_closed_check"), violated("app.really_closed", "closed_check")})
	// A field has the name of a method of the domain, which is reached through the value.
	shadowed := must(app.NewShadowed(settings, app.NewShadows(app.ShadowsFields{Base: some(int32(1)), String: some(int32(2)), Value: some(int32(3))})))
	same(t, []any{shadowed.Base().Base(), shadowed.Base().String(), shadowed.Base().Value(), shadowed.String()}, []any{some(int32(1)), some(int32(2)), some(int32(3)), "(1,2,3,)"})
	same(t, app.ContactFields{Id: some(int32(1))}, must(app.NewContact(settings, app.ContactFields{Id: some(int32(1))})).Fields())
}

func newSlugs(list pgsid.Array1[string]) app.Slugs { return app.NewSlugs(list) }

func TestTellsByTheOrderOfTheServer(t *testing.T) {
	settings, none := connect(t, "utf8").settings, pgsid.Settings{}
	at := pgsid.MustParseTimestamptz
	// The hour of a time needs the session's zone, and a refusal the server meets before it is its answer.
	for _, text := range []string{"2020-01-01T10:10:00Z", "1990-01-01T10:10:00Z", "2040-01-01T10:10:00Z"} {
		unanswered(t, []string{"the check \\"a_ck\\" of app.early_last is", "timeZone"}, func() { app.NewEarlyLast(none, at(text)) })
		unanswered(t, []string{"a_ck"}, func() { pgsid.ParseArray1[app.EarlyLast](none, "{"+text+"}") })
	}
	same(t, refused(app.NewFinite(none, at("infinity"))), violated("app.finite", "a_ck"))
	unanswered(t, []string{"the check \\"b_ck\\" of app.finite"}, func() { app.NewFinite(none, at("2020-01-01T10:10:00Z")) })
	// Nor is a modifier always decided.
	unanswered(t, []string{"waits on serverEncoding"}, func() { app.NewCode(none, "ééé") })
	unanswered(t, []string{"waits on serverEncoding"}, func() { app.NewSubCode(none, "ééé") })
	same(t, must(app.NewCode(none, "abc  ")).Base(), "abc")
	unanswered(t, []string{"waits on serverEncoding"}, func() { app.NewPlainLabel(none, "a") })
	encoded := pgsid.Settings{ServerEncoding: some(pgsid.ServerEncodingUTF8)}
	unanswered(t, []string{"waits on maxIdentifierBytes"}, func() { app.NewPlainLabel(encoded, strings.Repeat("a", 80)) })
	for _, read := range []func(){
		func() { pgsid.ParseArray1[app.Asked](settings, "{no}") },
		func() { pgsid.ParseArray1[app.OnlyAsked](settings, "{no}") },
	} {
		unanswered(t, []string{"the check \\""}, read)
	}
	// The server fails planning a check before it reads the value, so whatever that is.
	same(t, refused(app.NewPlanned(settings, "too long")), "22012 division by zero")
	same(t, refused(pgsid.ParseArray1[app.PlannedCount](settings, "{no number}")), "22012 division by zero")
	// The name in a message is the server's to quote, which a constructor without settings does not know.
	quoting := settings
	quoting.QuoteAllIdentifiers = some(pgsid.QuoteAllIdentifiers(true))
	same(t, refused(app.NewEmail(quoting, "nope")), violated("\\"app\\".\\"email\\"", "base_ck"))
	same(t, refused(app.NewPositive(0)), violated("app.positive", "positive_check"))
	// A setting that a check does not turn on is not asked for.
	bare := pgsid.Settings{ServerEncoding: encoded.ServerEncoding, ClientEncoding: some(pgsid.ClientEncodingUTF8), DefaultCollation: some(pgsid.DefaultCollationC), MaxIdentifierBytes: some(must(pgsid.NewMaxIdentifierBytes(63)))}
	same(t, must(app.NewLabel(bare, strings.Repeat("é", 40))).Base(), strings.Repeat("é", 31))
	same(t, refused(other.NewNear(encoded, "far@corp.example")), violated("other.near", "near_check"))
	same(t, panicked(func() { app.MustNewPositive(0) }), "value for domain app.positive violates check constraint \\"positive_check\\" (SQLSTATE 23514)")
}

// Every domain of a built-in type, and one over that domain.
var zeros = []any{
	${every.flatMap(({ name }) => [`every.${pascal(name)}{}`, `every.More${pascal(name)}{}`]).join(', ')},
	app.Email{}, app.LeadEmail{}, app.Hi{}, app.Place{}, app.Emails{}, app.WholeRow{}, app.Shadowed{}, app.Asked{}, app.External{},
}

func TestRefusesTheZeroValue(t *testing.T) {
	s := connect(t, "utf8")
	ctx, q, settings := s.ctx, s.q, s.settings
	says := func(what string, err error) {
		t.Helper()
		if err == nil || !strings.Contains(err.Error(), "the zero value of ") || !strings.Contains(err.Error(), " is no value of it") {
			t.Errorf("%s: %v", what, err)
		}
	}
	for _, zero := range zeros {
		name := reflect.TypeOf(zero).String()
		_, err := json.Marshal(zero)
		says(name+" as JSON", err)
		_, err = zero.(driver.Valuer).Value()
		says(name+" for a driver", err)
		if text, ok := zero.(interface{ MarshalText() ([]byte, error) }); ok {
			_, err = text.MarshalText()
			says(name+" as text", err)
		}
		// The parameter's type, under its name.
		own := name[strings.LastIndex(name, ".")+1:]
		if strings.HasPrefix(name, "every.") {
			own = every_names[own]
			for _, mode := range []pgx.QueryExecMode{pgx.QueryExecModeCacheStatement, pgx.QueryExecModeSimpleProtocol} {
				_, err = s.conn.Exec(ctx, "SELECT $1::"+own, mode, zero)
				says(name+" sent", err)
			}
		}
	}
	_, err := q.PutAppEmail(ctx, PutAppEmailParams{V: some(app.Email{})})
	says("a parameter", err)
	_, err = pgsid.NewArray1WithSettings(settings, []pgsid.Null[app.Email]{some(app.Email{})})
	says("an element", err)
	_, err = app.NewContact(settings, app.ContactFields{E: some(app.Email{})})
	says("a field", err)
	_, err = app.NewEmailSpan(settings, pgsid.Inclusive(app.Email{}), pgsid.Unbounded[app.Email]())
	says("a bound", err)
	_, err = s.conn.CopyFrom(ctx, pgx.Identifier{"app", "t_app_email"}, []string{"id", "v"}, pgx.CopyFromRows([][]any{{int32(30), app.Email{}}}))
	says("a value copied", err)
	// A CHECK leaves the row that has one to the server.
	for _, evaluation := range must(app.EvaluateAppStrictChecks(settings, app.AppStrictCheckInput{E: pgsid.KnownCheckValue(app.Email{}), G: pgsid.KnownCheckValue(app.NewGiven("y"))})) {
		if value, failure := evaluation.Result(); failure == nil {
			t.Errorf("%s is decided: %v", evaluation.Constraint(), value)
		}
	}
	same(t, app.Email{} == app.Email{}, true)
	same(t, app.Email{} == pgsidtest.SentText[app.Email](""), false)
}

var every_names = map[string]string{${every.flatMap(({ name }) => [`"${pascal(name)}": "every.${name}"`, `"More${pascal(name)}": "every.more_${name}"`]).join(', ')}}

// A domain has the methods of the type beneath that compare it and write it, and is compared by the operator
// where that is.
func TestHasTheMethodsOfTheTypeBeneath(t *testing.T) {
	for _, zero := range zeros {
		domain := reflect.TypeOf(zero)
		bottom := domain
		for {
			base, ok := bottom.MethodByName("Base")
			if !ok || !reflect.New(bottom).Elem().MethodByName("Domain_type").IsValid() {
				break
			}
			bottom = base.Type.Out(0)
		}
		if bottom.Kind() == reflect.Interface {
			continue
		}
		same(t, domain.String()+fmt.Sprint(domain.Comparable()), domain.String()+fmt.Sprint(bottom.Comparable()))
		for _, name := range []string{"Equal", "Compare", "Key", "IsIdentical", "MarshalText"} {
			_, has := domain.MethodByName(name)
			_, wants := bottom.MethodByName(name)
			// A key of a JSON object is a string or an integer, or writes itself; a composite tells its text.
			switch {
			case name == "MarshalText" && slices.Contains([]reflect.Kind{reflect.String, reflect.Int16, reflect.Int32, reflect.Int64}, bottom.Kind()):
				wants = true
			case strings.HasPrefix(bottom.String(), "app.") && bottom != reflect.TypeOf(app.Level{}):
				continue
			}
			if has != wants {
				t.Errorf("%s has %s: %v, and %s: %v", domain, name, has, bottom, wants)
			}
		}
		if _, reads := reflect.PointerTo(domain).MethodByName("UnmarshalJSON"); reads && domain != reflect.TypeOf(app.Hi{}) {
			t.Errorf("%s is read from JSON past its constructor", domain)
		}
	}
}

// A type of the package keeps its name, and what is named after a domain or a composite gives way to it.
func TestGivesWayToATypeOfTheName(t *testing.T) {
	settings := pgsid.Settings{ServerEncoding: some(pgsid.ServerEncodingUTF8)}
	badge := must(app.NewBadge_(settings, "gold"))
	same(t, app.MustNewBadge_(settings, "gold"), badge)
	same(t, app.MustParseMustNewBadge("fields").String(), "fields")
	var fields app.NewBadgeFields_ = app.NewBadgeFields_{Fields: some(int32(1)), Badge: some(badge)}
	held := must(app.NewNewBadge(settings, fields))
	same(t, held.Fields(), some(int32(1)))
	same(t, held.Fields_(), fields)
	same(t, must(app.NewNewBadgeFields(settings, held)).Base().String(), "(1,gold)")
}

func TestChecksTheParameterOfAnExpression(t *testing.T) {
	s := connect(t, "utf8")
	length := func(value app.Email) (pgsid.Null[int32], error) {
		return expressions.LengthOfEmail(s.settings, expressions.LengthOfEmailParams{V: some(value)})
	}
	same(t, must(length(must(app.NewEmail(s.settings, "a@b.c")))), some(int32(5)))
	same(t, refused(length(pgsidtest.SentText[app.Email]("nope"))), violated("app.email", "base_ck"))
	// One of its checks is the server's to decide, so nothing is answered, whatever the others tell.
	for _, text := range []string{"ab", "no"} {
		unanswered(t, nil, func() {
			expressions.LengthOfAsked(s.settings, expressions.LengthOfAskedParams{V: some(pgsidtest.SentText[app.Asked](text))})
		})
	}
}
`

// What the compiler refuses of a program, by words of its error.
const mistakes: Readonly<Record<string, readonly [string, string]>> = {
  'a text for a value of the domain': ['cannot use "a@b"', 'var _ app.Email = "a@b"'],
  'a value of the type beneath': ['cannot use', 'takes(app.MustNewEmail(settings, "a@b"))'],
  'a value of one of the same name': [
    'cannot use',
    'var _ app.Email = other.MustNewEmail(settings, "a@b")',
  ],
  'a text converted': ['cannot convert', '_ = app.Email("a@b")'],
  'a value of another domain converted': [
    'cannot convert',
    '_ = app.WorkEmail(app.MustNewEmail(settings, "a@b"))',
  ],
  'a field that is read': ['undefined', '_ = app.Email{}.held'],
  'a value given its field': [
    'cannot refer to unexported field held',
    '_ = app.Email{held: "a@b"}',
  ],
  'a text without the settings': ['not enough arguments', '_, _ = app.NewEmail("a@b")'],
  'a constructor of a domain left to the server': [
    'undefined: app.NewAsked',
    '_, _ = app.NewAsked(settings, "a@b")',
  ],
  'the operator of a type with a method for it': [
    'cannot be compared',
    '_ = every.OfNumeric{} == every.OfNumeric{}',
  ],
  'equality of a type without one': [
    'Equal undefined',
    '_ = every.OfPoint{}.Equal(every.OfPoint{})',
  ],
  'an element that no constructor made': [
    'cannot use',
    '_, _ = pgsid.NewTextArray1[app.Email](settings, []pgsid.Null[string]{})',
  ],
}

const goBinary = process.env['PGSID_GO_BINARY'] ?? 'go'
const goAvailable = spawnSync(goBinary, ['version'], { encoding: 'utf8' }).status === 0

const over = async <T>(work: (client: Client) => Promise<T>, name?: Encoding): Promise<T> => {
  const client = new Client({ connectionString: urlOf(name) })
  await client.connect()
  try {
    return await work(client)
  } finally {
    await client.end()
  }
}

describe.skipIf(!serverUrl || !goAvailable)('domains in Go', () => {
  let root: string
  let reported: readonly object[]
  const forms = new Map<string, Form>()
  const run = (...args: string[]): Promise<{ output: string; failed: boolean }> =>
    promisify(execFile)(goBinary, args, {
      cwd: root,
      env: {
        ...process.env,
        GOCACHE: join(sharedTempDirectory, 'pgsid-codegen-go-cache'),
        GOTOOLCHAIN: 'local',
        ...Object.fromEntries(
          encodings.map((name) => [
            `PGSID_DOMAINS_${name.toUpperCase()}`,
            // The driver leaves the client's encoding to the database's.
            `${urlOf(name)}?client_encoding=UTF8`,
          ]),
        ),
      },
      timeout: 540_000,
      maxBuffer: 64 * 1024 * 1024,
    }).then(
      ({ stdout, stderr }) => ({ output: stdout + stderr, failed: false }),
      (error: { stdout?: string; stderr?: string }) => ({
        output: (error.stdout ?? '') + (error.stderr ?? ''),
        failed: true,
      }),
    )
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'pgsid-go-domains-'))
    for (const encoding of encodings) {
      await over((client) =>
        client.query(
          `CREATE DATABASE ${database(encoding)} ENCODING '${encoding}' LOCALE 'C' TEMPLATE template0`,
        ),
      )
      await over((client) => client.query(schema), encoding)
    }
    await writeGoModule(root, 'example.com/domains')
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
    go:
      schema: { outDir: generated/db }
      queries:
        out:
          queries: generated/queries
      expressions:
        out:
          expressions: generated/expressions
`,
    )
    const built = await buildProject({ baseDirectory: root })
    reported = built.state.diagnostics.map(({ diagnostic }) => diagnostic)
    for (const module of ['app', 'other']) {
      const directory = join(root, 'generated/db', module)
      for (const file of (await readdir(directory)).filter((name) => name.endsWith('.go'))) {
        const source = await readFile(join(directory, file), 'utf8')
        for (const [, name, settings, result] of source.matchAll(
          /^func New(\w+)\((settings pgsid\.Settings, )?value [^\n]*?\) (\(\w+, error\)|\w+) \{\n\treturn pgsid\.(?:New|Direct)Domain/gmu,
        ))
          forms.set(`${module}.${name!}`, {
            settings: settings !== undefined,
            refuses: result!.startsWith('('),
          })
        for (const [, name] of source.matchAll(
          /^func Parse(\w+)\(text string\) [^\n]*\{\n\treturn pgsid\.ParseMember/gmu,
        ))
          forms.set(`${module}.${name!}`, { settings: false, refuses: true, listed: true })
      }
    }
    await writeFile(join(root, 'generated/queries/held/domains_test.go'), goTest(forms))
  }, 300_000)
  afterAll(async () => {
    for (const encoding of encodings)
      await over((client) =>
        client.query(`DROP DATABASE IF EXISTS ${database(encoding)} WITH (FORCE)`),
      )
    if (root) await rm(root, { recursive: true, force: true })
  })

  it('has a constructor for each domain but one with a check left out, which it reports', () => {
    const having = (test: (form: Form | undefined) => boolean) =>
      names.filter((name) => test(forms.get(goType(name))))
    expect(having((form) => !form)).toEqual(untranslatedDomains)
    expect(having((form) => form !== undefined && !form.refuses)).toEqual([
      ...directDomains.slice(0, 3),
      'app.count',
      'app.weight',
      'app.ref',
      ...directDomains.slice(3).filter((name) => name !== 'app.external'),
    ])
    expect(
      having((form) => form !== undefined && form.refuses && !form.settings && !form.listed),
    ).toEqual([
      'app.amt',
      'app.exact',
      'app.positive',
      'app.ordered',
      'app.d1',
      'app.d2',
      'app.big',
      'app.milli',
      'app.planned_count',
      'app.ratio',
      // Its base's zero value is none.
      'app.external',
    ])
    const left = (name: string, check: string, why: string, over: string) => ({
      code: 'unchecked-domain',
      severity: 'info',
      queryId: '<schema>',
      message: `Domain app.${name} has no constructor, since its check "${check}" is left to the server: ${why}. A query can make its value by a cast, such as $1::${over}::app.${name}`,
    })
    const asked = 'only the database or the session decides it'
    const unread = 'the evaluator does not support what it calls or reads'
    expect(reported).toEqual([
      left('asked', 'a_ck', asked, 'text'),
      left('external_checked', 'external_checked_check', unread, 'text::app.ext'),
      left('only_asked', 'only_asked_check', asked, 'text'),
      expect.objectContaining({
        code: 'external-type',
        message: expect.stringMatching(/^Type app\.ext .*\$1::text::app\.ext$/u),
      }),
    ])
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
    const result = await run('test', '-count=1', './generated/...')
    if (result.failed) throw new Error(`Go tests failed:\n${result.output}`)
    const { utf8, ...others } = JSON.parse(
      await readFile(join(root, 'undecided.json'), 'utf8'),
    ) as Record<string, readonly string[] | null>
    // Nothing but a text whose encoding the checks do not read is undecided under a session's settings.
    expect(utf8).toBeNull()
    for (const undecided of Object.values(others)) {
      expect(undecided).toContain(
        `app.short é | pgsid: the check "a_ck" of app.short is unanswered: The evaluator does not read the value given for value.`,
      )
      for (const item of undecided!)
        expect(item).toMatch(/^[^|]*é[^|]* \| pgsid: .* is unanswered: /u)
    }
    expect(await run('vet', './generated/...')).toEqual({ output: '', failed: false })
  }, 1_000_000)

  it('lets the compiler refuse what no value of a domain is', async () => {
    const program = (body: string) => `package main

import (
	"example.com/domains/generated/db/app"
	"example.com/domains/generated/db/every"
	"example.com/domains/generated/db/other"
	pgsid "github.com/racinette/pgsid/go"
)

var _ every.OfInt4
var _ other.Email
var settings pgsid.Settings

func takes(app.WorkEmail) {}

func main() {
	${body}
}
`
    const programs = [
      ...Object.values(mistakes).map(([, body], index) => [`mistake${index}`, body] as const),
      ['right', 'takes(app.MustNewWorkEmail(settings, "a@corp.example"))'] as const,
    ]
    for (const [name, body] of programs) {
      await mkdir(join(root, 'programs', name), { recursive: true })
      await writeFile(join(root, 'programs', name, 'main.go'), program(body))
    }
    expect(await run('vet', './programs/right')).toEqual({ output: '', failed: false })
    for (const [index, [title, [words]]] of Object.entries(mistakes).entries()) {
      const { output, failed } = await run('vet', `./programs/mistake${index}`)
      expect([title, failed, output.includes(words) ? words : output]).toEqual([title, true, words])
    }
  }, 600_000)
})
