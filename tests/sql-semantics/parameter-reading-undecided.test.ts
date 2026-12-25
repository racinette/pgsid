import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import type { CheckExecutionContext } from '../../src/codegen/shared/check-rust-evaluator.js'
import { buildProject } from '../support/declared-settings.js'
import { servePglite } from '../support/pglite-server.js'
import { writeGoModule } from '../support/go-module.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'
import { listedArraysOf } from '../support/typescript-arrays.js'
import { goArrays, goComposites, goReceived } from '../support/go-arrays.js'
import { compositesOf } from '../support/typescript-composites.js'

// The server reads every parameter, in order, before the statement runs, and checks nothing of the
// row before every one is read. Where the generated code cannot decide how the server reads a
// parameter (text the session's encodings decide, a domain check only the database decides, a
// domain's value within a container, a domain whose checks are not run), the
// server may fail that parameter, so no later check may reject the statement: it is sent and the
// server answers. A parameter's type is the one the statement's description names, whatever name a
// search path prints for it, as a domain named like one in another schema is.
const schema = `CREATE SCHEMA app;
CREATE DOMAIN tag AS text CONSTRAINT tag_short CHECK (length(VALUE) < 10);
CREATE DOMAIN app.tag AS text CONSTRAINT app_tag_tiny CHECK (length(VALUE) < 3);
CREATE DOMAIN word AS text CONSTRAINT word_not_one CHECK (VALUE <> '1');
CREATE DOMAIN dyn AS text CONSTRAINT dyn_not_user CHECK (VALUE <> current_user);
CREATE DOMAIN present AS text NOT NULL;
CREATE DOMAIN twofold AS text CONSTRAINT a_not_user CHECK (VALUE <> current_user)
  CONSTRAINT b_short CHECK (length(VALUE) < 3);
CREATE DOMAIN num AS oid CONSTRAINT num_large CHECK (VALUE > 10);
CREATE TYPE worded AS (w word, n integer);
CREATE TYPE bounded_word AS (v varchar(5), w word);
CREATE TYPE dyn_bounded AS (d dyn, v varchar(5));
CREATE TABLE notes (
  a tag,
  b text CONSTRAINT b_not_x CHECK (b <> 'x'),
  c text,
  d dyn,
  e twofold,
  words word[],
  wd worded,
  bw bounded_word,
  dyns dyn[],
  db dyn_bounded,
  dbs dyn_bounded[],
  n num,
  at app.tag
);
CREATE TABLE presents (p present, ps present[], a tag);
`
const queries = `-- name: InsertBA :exec
INSERT INTO notes (b, a) VALUES (@b, @a);

-- name: InsertCA :exec
INSERT INTO notes (c, a) VALUES (@c, @a);

-- name: InsertDA :exec
INSERT INTO notes (d, a) VALUES (@d, @a);

-- name: InsertE :exec
INSERT INTO notes (e) VALUES (@e);

-- name: InsertPA :exec
INSERT INTO presents (p, a) VALUES (@p, @a);

-- name: InsertWordsA :exec
INSERT INTO notes (words, a) VALUES (@words, @a);

-- name: InsertWords :exec
INSERT INTO notes (words) VALUES (@words);

-- name: InsertWdA :exec
INSERT INTO notes (wd, a) VALUES (@wd, @a);

-- name: InsertBwA :exec
INSERT INTO notes (bw, a) VALUES (@bw, @a);

-- name: InsertPs :exec
INSERT INTO presents (ps) VALUES (@ps);

-- name: InsertDynsA :exec
INSERT INTO notes (dyns, a) VALUES (@dyns, @a);

-- name: InsertDbA :exec
INSERT INTO notes (db, a) VALUES (@db, @a);

-- name: InsertDbsA :exec
INSERT INTO notes (dbs, a) VALUES (@dbs, @a);

-- name: InsertNA :exec
INSERT INTO notes (n, a) VALUES (@n, @a);

-- name: InsertA :exec
INSERT INTO notes (a) VALUES (@a);

-- name: InsertAt :exec
INSERT INTO notes (at) VALUES (@at);
`
const statements: Record<string, string> = {
  insertBA: 'INSERT INTO notes (b, a) VALUES ($1, $2)',
  insertCA: 'INSERT INTO notes (c, a) VALUES ($1, $2)',
  insertDA: 'INSERT INTO notes (d, a) VALUES ($1, $2)',
  insertE: 'INSERT INTO notes (e) VALUES ($1)',
  insertPA: 'INSERT INTO presents (p, a) VALUES ($1, $2)',
  insertWordsA: 'INSERT INTO notes (words, a) VALUES ($1, $2)',
  insertWords: 'INSERT INTO notes (words) VALUES ($1)',
  insertWdA: 'INSERT INTO notes (wd, a) VALUES ($1, $2)',
  insertBwA: 'INSERT INTO notes (bw, a) VALUES ($1, $2)',
  insertPs: 'INSERT INTO presents (ps) VALUES ($1)',
  insertDynsA: 'INSERT INTO notes (dyns, a) VALUES ($1, $2)',
  insertDbA: 'INSERT INTO notes (db, a) VALUES ($1, $2)',
  insertDbsA: 'INSERT INTO notes (dbs, a) VALUES ($1, $2)',
  insertNA: 'INSERT INTO notes (n, a) VALUES ($1, $2)',
  insertA: 'INSERT INTO notes (a) VALUES ($1)',
  insertAt: 'INSERT INTO notes (at) VALUES ($1)',
}
const named: Record<string, readonly string[]> = {
  insertBA: ['b', 'a'],
  insertCA: ['c', 'a'],
  insertDA: ['d', 'a'],
  insertE: ['e'],
  insertPA: ['p', 'a'],
  insertWordsA: ['words', 'a'],
  insertWords: ['words'],
  insertWdA: ['wd', 'a'],
  insertBwA: ['bw', 'a'],
  insertPs: ['ps'],
  insertDynsA: ['dyns', 'a'],
  insertDbA: ['db', 'a'],
  insertDbsA: ['dbs', 'a'],
  insertNA: ['n', 'a'],
  insertA: ['a'],
  insertAt: ['at'],
}

const nul = String.fromCharCode(0)
const long = 'far too long text'
const tagShort = '23514 value for domain tag violates check constraint "tag_short" [tag_short]'
const bShort = '23514 value for domain twofold violates check constraint "b_short" [b_short]'
const nulRefused = '22021 invalid byte sequence for encoding "UTF8": 0x00 []'
const tooLong = '22001 value too long for type character varying(5) []'
const wordNotOne =
  '23514 value for domain word violates check constraint "word_not_one" [word_not_one]'

// Each call, its parameters in order as the generated query takes them and as the server is sent
// them, what the server answers, whether the generated query sends it, and what it reports locally
// when skipping an earlier undecided parameter/check to report a later definite failure.
const composites = compositesOf({
  'public.worded': ['w', 'n'],
  'public.dyn_bounded': ['d', 'v'],
  'public.bounded_word': ['v', 'w'],
})
type Case = {
  query: string
  params: readonly unknown[]
  sentParams?: readonly unknown[]
  server: string
  local?: string
  sends: boolean
}
// Under a declared UTF8 client encoding, with the server's not declared.
const clientUtf8Cases: Case[] = [
  // Text beyond ASCII ahead of a NUL is undecided under undeclared server encoding and skipped,
  // so a later definite domain failure rejects unsent; without one, the statement is sent.
  {
    query: 'insertCA',
    params: ['é' + nul, long],
    server: nulRefused,
    local: tagShort,
    sends: false,
  },
  { query: 'insertCA', params: ['é' + nul, 'ok'], server: nulRefused, sends: true },
  // A domain check only the database decides is skipped when a later parameter definitely fails,
  // and sent when nothing else fails.
  {
    query: 'insertDA',
    params: ['postgres', long],
    server: '23514 value for domain dyn violates check constraint "dyn_not_user" [dyn_not_user]',
    local: tagShort,
    sends: false,
  },
  {
    query: 'insertDA',
    params: ['postgres', 'ok'],
    server: '23514 value for domain dyn violates check constraint "dyn_not_user" [dyn_not_user]',
    sends: true,
  },
  { query: 'insertDA', params: ['ok', long], server: tagShort, sends: false },
  // A domain's check only the database decides, before one that is false, is skipped.
  {
    query: 'insertE',
    params: ['postgres'],
    server: '23514 value for domain twofold violates check constraint "a_not_user" [a_not_user]',
    local: bShort,
    sends: false,
  },
  {
    query: 'insertE',
    params: ['abcd'],
    server: bShort,
    sends: false,
  },
  // A domain's value within an array or a composite is read through its domain's checks.
  {
    query: 'insertWordsA',
    params: [['ok', '1'], long],
    sentParams: ['{ok,1}', long],
    server: wordNotOne,
    sends: false,
  },
  {
    query: 'insertWordsA',
    params: [['1', 'x' + nul], long],
    sentParams: ['{1,"x' + nul + '"}', long],
    server: nulRefused,
    sends: false,
  },
  {
    query: 'insertWordsA',
    params: [['ok'], long],
    sentParams: ['{ok}', long],
    server: tagShort,
    sends: false,
  },
  {
    query: 'insertWords',
    params: [['1']],
    sentParams: ['{1}'],
    server: wordNotOne,
    sends: false,
  },
  {
    query: 'insertWords',
    params: [['ok']],
    sentParams: ['{ok}'],
    server: 'stored',
    sends: true,
  },
  {
    query: 'insertWdA',
    params: [{ w: '1', n: 1 }, long],
    sentParams: ['(1,1)', long],
    server: wordNotOne,
    sends: false,
  },
  // An int4 field is made by its constructor, which refuses what the server refuses; one forced
  // past it is sent unread, so a later definite failure rejects unsent, and else the server refuses.
  {
    query: 'insertWdA',
    params: [{ w: 'ok', n: 2147483648 }, long],
    sentParams: ['(ok,2147483648)', long],
    server: '22003 value "2147483648" is out of range for type integer []',
    local: tagShort,
    sends: false,
  },
  {
    query: 'insertWdA',
    params: [{ w: 'ok', n: 2147483648 }, 'ok'],
    sentParams: ['(ok,2147483648)', 'ok'],
    server: '22003 value "2147483648" is out of range for type integer []',
    sends: true,
  },
  {
    query: 'insertBwA',
    params: [{ v: '123456', w: '1' }, long],
    sentParams: ['(123456,1)', long],
    server: '22001 value too long for type character varying(5) []',
    sends: false,
  },
  {
    query: 'insertBwA',
    params: [{ v: '12345', w: '1' }, long],
    sentParams: ['(12345,1)', long],
    server: wordNotOne,
    sends: false,
  },
  {
    query: 'insertPs',
    params: [['ok', null]],
    sentParams: ['{ok,NULL}'],
    server: '23502 domain present does not allow null values []',
    sends: false,
  },
  {
    query: 'insertDynsA',
    params: [['postgres'], long],
    sentParams: ['{postgres}', long],
    server: '23514 value for domain dyn violates check constraint "dyn_not_user" [dyn_not_user]',
    local: tagShort,
    sends: false,
  },
  {
    query: 'insertDynsA',
    params: [['postgres'], 'ok'],
    sentParams: ['{postgres}', 'ok'],
    server: '23514 value for domain dyn violates check constraint "dyn_not_user" [dyn_not_user]',
    sends: true,
  },
  {
    query: 'insertDynsA',
    params: [[], long],
    sentParams: ['{}', long],
    server: tagShort,
    sends: false,
  },
  // A field or an element only the database decides is skipped too, before one it certainly refuses.
  {
    query: 'insertDbA',
    params: [{ d: 'postgres', v: '123456' }, 'ok'],
    sentParams: ['(postgres,123456)', 'ok'],
    server: '23514 value for domain dyn violates check constraint "dyn_not_user" [dyn_not_user]',
    local: tooLong,
    sends: false,
  },
  {
    query: 'insertDbsA',
    params: [
      [
        { d: 'postgres', v: 'ok' },
        { d: null, v: '123456' },
      ],
      'ok',
    ],
    sentParams: ['{"(postgres,ok)","(,123456)"}', 'ok'],
    server: '23514 value for domain dyn violates check constraint "dyn_not_user" [dyn_not_user]',
    local: tooLong,
    sends: false,
  },
  {
    query: 'insertNA',
    params: [1, long],
    server: '23514 value for domain num violates check constraint "num_large" [num_large]',
    sends: false,
  },
  // Decided readings still reject the statement unsent, a domain's NOT NULL refusing NULL among them.
  {
    query: 'insertPA',
    params: [null, long],
    server: '23502 domain present does not allow null values []',
    sends: false,
  },
  { query: 'insertCA', params: ['ok', long], server: tagShort, sends: false },
  { query: 'insertCA', params: [nul, long], server: nulRefused, sends: false },
  // The domain a parameter is, though another schema's domain has its name.
  { query: 'insertA', params: [long], server: tagShort, sends: false },
  {
    query: 'insertAt',
    params: ['abcd'],
    server:
      '23514 value for domain app.tag violates check constraint "app_tag_tiny" [app_tag_tiny]',
    sends: false,
  },
  { query: 'insertA', params: ['ok'], server: 'stored', sends: true },
]
// With no encoding declared: a NUL reading is undecided and skipped when a later parameter
// definitely fails, and sent when nothing else fails.
const undeclaredCases: Case[] = [
  { query: 'insertCA', params: [nul, long], server: nulRefused, local: tagShort, sends: false },
  { query: 'insertCA', params: [nul, 'ok'], server: nulRefused, sends: true },
  {
    query: 'insertBA',
    params: ['x' + nul, long],
    server: nulRefused,
    local: tagShort,
    sends: false,
  },
  {
    query: 'insertWordsA',
    params: [['x' + nul], long],
    sentParams: ['{"x' + nul + '"}', long],
    server: nulRefused,
    local: tagShort,
    sends: false,
  },
  { query: 'insertCA', params: ['ok', long], server: tagShort, sends: false },
]

// Each value through the generated query and through pgx alone, which shows what the server does
// with it; the generated query sends it where the case says so, and then gives the server's answer.
const goTest = (cases: string) => `package notes

import (
	"context"
	"encoding/binary"
	"errors"
	"os"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	pgsid "github.com/racinette/pgsid/go"
	pgsidpgx "example.com/pgsid-parameter-undecided/generated/go/queries/pgsid/pgx"
	public "example.com/pgsid-parameter-undecided/generated/go/schema/public"
	app "example.com/pgsid-parameter-undecided/generated/go/schema/app"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

${goArrays}
${goReceived}
${goComposites}

type counting struct {
	pgsidpgx.DBTX
	sent int
}

func (c *counting) Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error) {
	c.sent++
	return c.DBTX.Exec(ctx, sql, args...)
}

func describe(err error) string {
	var server *pgconn.PgError
	var evaluation *pgsid.CheckEvaluationFailure
	var violation *pgsid.CheckViolation
	var refused *pgsid.SQLError
	switch {
	case err == nil:
		return "stored"
	case errors.As(err, &server):
		return server.Code + " " + server.Message + " [" + server.ConstraintName + "]"
	case errors.As(err, &evaluation):
		return evaluation.SQLState() + " " + evaluation.Error() + " [" + evaluation.Constraint() + "]"
	case errors.As(err, &violation):
		return violation.SQLState() + " " + violation.Error() + " [" + violation.Constraint() + "]"
	case errors.As(err, &refused):
		return refused.SQLState() + " " + refused.Message() + " []"
	}
	return "unsent " + err.Error()
}

func text(value string) *string { return &value }
func tag(value string) *public.Tag { item := public.Tag(value); return &item }
func dyn(value string) *public.Dyn { item := public.Dyn(value); return &item }
func twofold(value string) *public.Twofold { item := public.Twofold(value); return &item }
func num(value uint32) *public.Num { item := public.Num(pgsid.NewOID(value)); return &item }
func word(value string) *public.Word { item := public.Word(value); return &item }
func apptag(value string) *app.Tag { item := app.Tag(value); return &item }

var _ = text
var _ = dyn
var _ = twofold
var _ = num
var _ = word
var _ = apptag

func TestParameterReading(t *testing.T) {
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, os.Getenv("PGSID_GO_TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close(ctx) })
	if _, err := conn.Exec(ctx, "DEALLOCATE ALL"); err != nil {
		t.Fatal(err)
	}
	if err := pgsidpgx.RegisterTypes(ctx, conn); err != nil {
		t.Fatal(err)
	}
	long := "${long}"
	one := int32(1)
	var _ = one
	bounded := func(d, v string) public.DynBounded {
		return composite[public.DynBounded](conn.TypeMap(), "dyn_bounded", "dyn", d, "varchar", v)
	}
	var _ = bounded
	for _, c := range []struct {
		name      string
		sql       string
		args      []any
		generated func(q *Queries) error
		sends     bool
		local     string
	}{
${cases}
	} {
		_, err := conn.Exec(ctx, c.sql, c.args...)
		server := describe(err)
		want := server
		if c.local != "" {
			want = c.local
		}
		db := &counting{DBTX: conn}
		got := describe(c.generated(New(db)))
		if got != want {
			t.Errorf("%s: the generated query gives %q, want %q (server %q)", c.name, got, want, server)
		}
		if c.sends != (db.sent == 1) || db.sent > 1 {
			t.Errorf("%s: sent %d", c.name, db.sent)
		}
		t.Logf("%s: %s", c.name, got)
	}
}
`
const goClientUtf8Cases = `		{"text the server encoding decides", "INSERT INTO notes (c, a) VALUES ($1, $2)", []any{text("é\\x00"), tag(long)},
			func(q *Queries) error { return q.InsertCA(ctx, InsertCAParams{C: pgsid.NullFromPtr(text("é\\x00")), A: pgsid.NullFromPtr(tag(long))}) }, false, ${JSON.stringify(tagShort)}},
		{"text the server encoding decides, passing second", "INSERT INTO notes (c, a) VALUES ($1, $2)", []any{text("é\\x00"), tag("ok")},
			func(q *Queries) error { return q.InsertCA(ctx, InsertCAParams{C: pgsid.NullFromPtr(text("é\\x00")), A: pgsid.NullFromPtr(tag("ok"))}) }, true, ""},
		{"a check the database decides", "INSERT INTO notes (d, a) VALUES ($1, $2)", []any{dyn("postgres"), tag(long)},
			func(q *Queries) error { return q.InsertDA(ctx, InsertDAParams{D: pgsid.NullFromPtr(dyn("postgres")), A: pgsid.NullFromPtr(tag(long))}) }, false, ${JSON.stringify(tagShort)}},
		{"a check the database decides, passing second", "INSERT INTO notes (d, a) VALUES ($1, $2)", []any{dyn("postgres"), tag("ok")},
			func(q *Queries) error { return q.InsertDA(ctx, InsertDAParams{D: pgsid.NullFromPtr(dyn("postgres")), A: pgsid.NullFromPtr(tag("ok"))}) }, true, ""},
		{"a check the database decides before a false one", "INSERT INTO notes (e) VALUES ($1)", []any{twofold("postgres")},
			func(q *Queries) error { return q.InsertE(ctx, InsertEParams{E: pgsid.NullFromPtr(twofold("postgres"))}) }, false, ${JSON.stringify(bShort)}},
		{"its domain's element", "INSERT INTO notes (dyns, a) VALUES ($1, $2)", []any{[]public.Dyn{"postgres"}, tag(long)},
			func(q *Queries) error { return q.InsertDynsA(ctx, InsertDynsAParams{Dyns: array([]public.Dyn{"postgres"}), A: pgsid.NullFromPtr(tag(long))}) }, false, ${JSON.stringify(tagShort)}},
		{"its domain's element, passing second", "INSERT INTO notes (dyns, a) VALUES ($1, $2)", []any{[]public.Dyn{"postgres"}, tag("ok")},
			func(q *Queries) error { return q.InsertDynsA(ctx, InsertDynsAParams{Dyns: array([]public.Dyn{"postgres"}), A: pgsid.NullFromPtr(tag("ok"))}) }, true, ""},
		{"a field the database decides before a refused one", "INSERT INTO notes (db, a) VALUES ($1, $2)", []any{bounded("postgres", "123456"), tag("ok")},
			func(q *Queries) error { return q.InsertDbA(ctx, InsertDbAParams{A: pgsid.NullFromPtr(tag("ok")), Db: pgsid.Null[public.DynBounded]{V: bounded("postgres", "123456"), Valid: true}}) }, false, ${JSON.stringify(tooLong)}},
		{"an element the database decides before a refused one", "INSERT INTO notes (dbs, a) VALUES ($1, $2)", []any{[]public.DynBounded{bounded("postgres", "ok"), bounded("other", "123456")}, tag("ok")},
			func(q *Queries) error { return q.InsertDbsA(ctx, InsertDbsAParams{A: pgsid.NullFromPtr(tag("ok")), Dbs: array([]public.DynBounded{bounded("postgres", "ok"), bounded("other", "123456")})}) }, false, ${JSON.stringify(tooLong)}},
		{"checks not run", "INSERT INTO notes (n, a) VALUES ($1, $2)", []any{num(1), tag(long)},
			func(q *Queries) error { return q.InsertNA(ctx, InsertNAParams{N: pgsid.NullFromPtr(num(1)), A: pgsid.NullFromPtr(tag(long))}) }, false, ${JSON.stringify(tagShort)}},
		{"a domain element", "INSERT INTO notes (words, a) VALUES ($1, $2)", []any{[]public.Word{"ok", "1"}, tag(long)},
			func(q *Queries) error { return q.InsertWordsA(ctx, InsertWordsAParams{Words: array([]public.Word{"ok", "1"}), A: pgsid.NullFromPtr(tag(long))}) }, false, ""},
		{"a domain element before refused bytes", "INSERT INTO notes (words, a) VALUES ($1, $2)", []any{[]public.Word{"1", "x\\x00"}, tag(long)},
			func(q *Queries) error { return q.InsertWordsA(ctx, InsertWordsAParams{Words: received([]public.Word{"1", "x\\x00"}), A: pgsid.NullFromPtr(tag(long))}) }, false, ""},
		{"refused bytes before a domain element", "INSERT INTO notes (words, a) VALUES ($1, $2)", []any{[]public.Word{"x\\x00", "1"}, tag(long)},
			func(q *Queries) error { return q.InsertWordsA(ctx, InsertWordsAParams{Words: received([]public.Word{"x\\x00", "1"}), A: pgsid.NullFromPtr(tag(long))}) }, false, ""},
		{"passing domain elements", "INSERT INTO notes (words, a) VALUES ($1, $2)", []any{[]public.Word{"ok"}, pgsid.NullFromPtr(tag(long))},
			func(q *Queries) error { return q.InsertWordsA(ctx, InsertWordsAParams{Words: array([]public.Word{"ok"}), A: pgsid.NullFromPtr(tag(long))}) }, false, ""},
		{"a domain field", "INSERT INTO notes (wd, a) VALUES ($1, $2)", []any{public.MustNewWorded(elementSettings(), pgsid.NullFromPtr(word("1")), pgsid.NullFromPtr(&one)), pgsid.NullFromPtr(tag(long))},
			func(q *Queries) error { return q.InsertWdA(ctx, InsertWdAParams{Wd: pgsid.Null[public.Worded]{V: public.MustNewWorded(elementSettings(), pgsid.NullFromPtr(word("1")), pgsid.NullFromPtr(&one)), Valid: true}, A: pgsid.NullFromPtr(tag(long))}) }, false, ""},
		{"decided", "INSERT INTO notes (c, a) VALUES ($1, $2)", []any{text("ok"), tag(long)},
			func(q *Queries) error { return q.InsertCA(ctx, InsertCAParams{C: pgsid.NullFromPtr(text("ok")), A: pgsid.NullFromPtr(tag(long))}) }, false, ""},
		{"a domain named like another", "INSERT INTO notes (a) VALUES ($1)", []any{tag(long)},
			func(q *Queries) error { return q.InsertA(ctx, InsertAParams{A: pgsid.NullFromPtr(tag(long))}) }, false, ""},
		{"the other", "INSERT INTO notes (at) VALUES ($1)", []any{apptag("abcd")},
			func(q *Queries) error { return q.InsertAt(ctx, InsertAtParams{At: pgsid.NullFromPtr(apptag("abcd"))}) }, false, ""},
		{"stored", "INSERT INTO notes (a) VALUES ($1)", []any{tag("ok")},
			func(q *Queries) error { return q.InsertA(ctx, InsertAParams{A: pgsid.NullFromPtr(tag("ok"))}) }, true, ""},`
const goUndeclaredCases = `		{"a NUL", "INSERT INTO notes (c, a) VALUES ($1, $2)", []any{text("\\x00"), tag(long)},
			func(q *Queries) error { return q.InsertCA(ctx, InsertCAParams{C: pgsid.NullFromPtr(text("\\x00")), A: pgsid.NullFromPtr(tag(long))}) }, false, ${JSON.stringify(tagShort)}},
		{"a NUL, passing second", "INSERT INTO notes (c, a) VALUES ($1, $2)", []any{text("\\x00"), tag("ok")},
			func(q *Queries) error { return q.InsertCA(ctx, InsertCAParams{C: pgsid.NullFromPtr(text("\\x00")), A: pgsid.NullFromPtr(tag("ok"))}) }, true, ""},
		{"bytes the client encoding decides", "INSERT INTO notes (c, a) VALUES ($1, $2)", []any{text("\\xff"), pgsid.NullFromPtr(tag(long))},
			func(q *Queries) error { return q.InsertCA(ctx, InsertCAParams{C: pgsid.NullFromPtr(text("\\xff")), A: pgsid.NullFromPtr(tag(long))}) }, false, ${JSON.stringify(tagShort)}},
		{"a checked NUL", "INSERT INTO notes (b, a) VALUES ($1, $2)", []any{text("x\\x00"), pgsid.NullFromPtr(tag(long))},
			func(q *Queries) error { return q.InsertBA(ctx, InsertBAParams{B: pgsid.NullFromPtr(text("x\\x00")), A: pgsid.NullFromPtr(tag(long))}) }, false, ${JSON.stringify(tagShort)}},
		{"an element's NUL", "INSERT INTO notes (words, a) VALUES ($1, $2)", []any{[]public.Word{"x\\x00"}, tag(long)},
			func(q *Queries) error { return q.InsertWordsA(ctx, InsertWordsAParams{Words: received([]public.Word{"x\\x00"}), A: pgsid.NullFromPtr(tag(long))}) }, false, ${JSON.stringify(tagShort)}},
		{"decided", "INSERT INTO notes (c, a) VALUES ($1, $2)", []any{text("ok"), tag(long)},
			func(q *Queries) error { return q.InsertCA(ctx, InsertCAParams{C: pgsid.NullFromPtr(text("ok")), A: pgsid.NullFromPtr(tag(long))}) }, false, ""},`

const goBinary = process.env['PGSID_GO_BINARY'] ?? 'go'

let db: PGlite
let server: Awaited<ReturnType<typeof servePglite>>
const roots: string[] = []

beforeAll(async () => {
  db = await PGlite.create()
  await db.exec(schema)
  server = await servePglite(db)
}, 120_000)

afterAll(async () => {
  await server?.close()
  await db?.close()
  for (const root of roots) await rm(root, { recursive: true, force: true })
})

const run = async (settings: CheckExecutionContext, cases: readonly Case[], goCases: string) => {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-parameter-undecided-'))
  roots.push(root)
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/notes.sql'), queries)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
      queries:
        out:
          queries:
            types: generated/types
            runtime: generated/runtime
    go:
      schema: { outDir: generated/go/schema }
      queries:
        out:
          queries: generated/go/queries
`,
  )
  await writeGoModule(root, 'example.com/pgsid-parameter-undecided')
  const built = await buildProject({ baseDirectory: root, settings })
  expect(built.state.diagnostics).toEqual([])
  const runtime: Record<string, (...args: unknown[]) => Promise<unknown>> = {}
  for (const query of new Set(cases.map((item) => item.query)))
    Object.assign(
      runtime,
      await import(
        join(root, `generated/runtime/notes/${query[0]!.toUpperCase()}${query.slice(1)}.ts`)
      ),
    )
  const helpers = (await import(typescriptRuntimeModule('queryable'))) as {
    fromPglite(db: unknown): { queryText(...args: unknown[]): Promise<unknown> }
  }
  const queryable = helpers.fromPglite(db)
  let sent = 0
  const counting = {
    queryText: (...args: unknown[]) => {
      sent++
      return queryable.queryText(...args)
    },
  }
  const describe = (error: { code?: string; message: string; constraint?: string }): string =>
    `${error.code} ${error.message} [${error.constraint ?? ''}]`
  for (const { query, params, sentParams, server: expected, local, sends } of cases) {
    const answer = await db.query(statements[query]!, [...(sentParams ?? params)]).then(
      () => 'stored',
      (error: { code: string; message: string; constraint?: string }) => describe(error),
    )
    expect(answer, `${query} ${JSON.stringify(params)}`).toBe(expected)
    sent = 0
    const result = (await runtime[query]!(
      counting,
      listedArraysOf(
        Object.fromEntries(named[query]!.map((name, at) => [name, params[at]])),
        [],
        composites,
      ) as object,
    )) as
      { ok: true } | { ok: false; error: { code?: string; message: string; constraint?: string } }
    expect(
      [query, params, result.ok ? 'stored' : describe(result.error), sent],
      'the generated query',
    ).toEqual([query, params, local ?? expected, sends ? 1 : 0])
  }
  await writeFile(
    join(root, 'generated/go/queries/notes/parameter_reading_test.go'),
    goTest(goCases),
  )
  const result = await promisify(execFile)(
    goBinary,
    ['test', '-count=1', '-v', '-mod=readonly', './generated/go/queries/notes/'],
    {
      cwd: root,
      env: {
        ...process.env,
        GOTOOLCHAIN: 'local',
        PGSID_GO_TEST_DATABASE_URL: `postgres://postgres@127.0.0.1:${server.port}/postgres?sslmode=disable`,
      },
      timeout: 240_000,
    },
  ).catch((error: { stdout?: string; stderr?: string }) => {
    throw new Error(`Go tests failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
  })
  expect(result.stdout).toContain('ok')
}

it('sends a statement whose earlier parameter it cannot read, under a declared UTF8 client encoding, in TypeScript and Go', async () => {
  await run({ clientEncoding: 'UTF8', arrayNulls: true }, clientUtf8Cases, goClientUtf8Cases)
}, 300_000)

it('sends a statement whose earlier parameter holds a NUL under an undeclared client encoding, in TypeScript and Go', async () => {
  await run({ arrayNulls: true }, undeclaredCases, goUndeclaredCases)
}, 300_000)
