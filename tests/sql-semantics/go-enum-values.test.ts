import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildProject } from '../../src/project-runtime.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import {
  addedLabels,
  enumAnswers,
  enumFixture,
  enumLabels,
  enumNames,
  enumOrder,
  enumTexts,
} from '../support/enum-cases.js'
import { writeGoModule } from '../support/go-module.js'

// The enums of a project's types, held against the server's: what each reads and refuses, how it orders two,
// what a query gives back of one it sent, and what becomes of a label the code was not generated with.

const serverUrl = process.env['PGSID_TEST_SERVER_URL']
const encodings = ['UTF8', 'LATIN1', 'SQL_ASCII'] as const
type Encoding = (typeof encodings)[number]
const database = (encoding: Encoding) =>
  `pgsid_enc_probe_enums_go_${process.pid}_${encoding.toLowerCase()}`
const urlOf = (encoding?: Encoding): string => {
  const url = new URL(serverUrl!)
  if (encoding) url.pathname = `/${database(encoding)}`
  return url.href
}

const goType = (name: string): string => {
  const plain = name.replace('app.', '')
  return `${plain[0]!.toUpperCase()}${plain.slice(1)}`
}
const goPackage = (name: string): string => (name.startsWith('app.') ? 'app' : 'public')
// The types beside the shared ones have names that others make: a label's, a reader's and a variable's.
const schema = `${enumFixture}CREATE TYPE app.level_low AS ENUM ('a');
CREATE TYPE app.parse_level AS (n int4);
CREATE TYPE app.must AS ENUM ('parse_mood', 'x');
CREATE TABLE app.level_mid (id int4);
CREATE TABLE app.held (
  id integer PRIMARY KEY, level app.level, odd app.odd, one app.one, none app.none, other level,
  levels app.level[], span app.level_range, spans app.level_multirange, least app.least, pair app.pair
);
CREATE TABLE app.checked (
  lvl app.level CHECK (lvl >= 'mid'), cap app.level, CONSTRAINT capped CHECK (lvl <= cap)
);
`
const columns = ['level', 'odd', 'one', 'none', 'other', 'levels', 'span', 'spans', 'least', 'pair']
const queries = `-- name: InsertHeld :exec
INSERT INTO app.held (id, ${columns.join(', ')}) VALUES (@id, ${columns.map((name) => `@${name}`).join(', ')});
-- name: GetHeld :one
SELECT ${columns.join(', ')} FROM app.held WHERE id = @id;
-- name: InsertLevel :exec
INSERT INTO app.held (id, level) VALUES (@id, @level);
`

const goTest = `package held

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"

	"example.com/enums/generated/db/app"
	"example.com/enums/generated/db/public"
	support "example.com/enums/generated/queries/pgsid/pgx"
	"github.com/jackc/pgx/v5"
	pgsid "github.com/racinette/pgsid/go"
)

type cases struct {
	Name    string
	Labels  []string
	Texts   []string
	Answers []*struct{ Code, Message string }
	Order   [][]int
}

func connect(t *testing.T, database string) (*pgx.Conn, *Queries) {
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, os.Getenv("PGSID_ENUMS_"+strings.ToUpper(database)))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close(ctx) })
	if _, err := conn.Exec(ctx, "SET client_encoding = 'UTF8'"); err != nil {
		t.Fatal(err)
	}
	if err := support.RegisterTypes(ctx, conn); err != nil {
		t.Fatal(err)
	}
	return conn, New(must(pgsid.Connect(ctx, conn, pgsid.Settings{ArrayNulls: given(pgsid.ArrayNulls(true))})))
}
func given[T any](value T) pgsid.Null[T] { return pgsid.Null[T]{V: value, Valid: true} }
func must[T any](value T, err error) T {
	if err != nil {
		panic(err)
	}
	return value
}
func same[T any](t *testing.T, got, wants T) {
	t.Helper()
	if fmt.Sprintf("%#v", got) != fmt.Sprintf("%#v", wants) {
		t.Errorf("%#v is not %#v", got, wants)
	}
}

type enum[E any] interface {
	comparable
	fmt.Stringer
	IsValid() bool
	Equal(E) bool
	Compare(E) int
	Key() string
}

func agrees[E enum[E]](t *testing.T, conn *pgx.Conn, given cases, parse func(string) (E, error)) {
	for index, text := range given.Texts {
		value, err := parse(text)
		quoted := must(json.Marshal(text))
		var decoded E
		unread := json.Unmarshal(quoted, &decoded)
		answer := given.Answers[index]
		if answer == nil {
			if err != nil || unread != nil || value.String() != text || decoded != value || !value.IsValid() || string(must(json.Marshal(value))) != string(quoted) {
				t.Errorf("%s %q: %v %v %v", given.Name, text, value, err, unread)
			}
			continue
		}
		var failure, failed *pgsid.SQLError
		if !errors.As(err, &failure) || failure.SQLState() != answer.Code || failure.Message() != answer.Message || !errors.As(unread, &failed) {
			t.Errorf("%s %q: %v %v is not %v", given.Name, text, err, unread, answer)
		}
		if value.IsValid() || decoded.IsValid() {
			t.Errorf("%s %q made a label", given.Name, text)
		}
	}
	var zero E
	same(t, zero.String(), "")
	if _, err := json.Marshal(zero); err == nil {
		t.Errorf("%s: the zero value was written", given.Name)
	}
	if _, err := conn.Exec(context.Background(), "SELECT $1::"+given.Name, zero); err == nil || !strings.Contains(err.Error(), "the zero value of ") {
		t.Errorf("%s: %v", given.Name, err)
	}
	same(t, len(given.Order), len(given.Labels))
	places := map[E]int{}
	for i, label := range given.Labels {
		left := must(parse(label))
		places[left] = i
		same(t, []bool{zero == left, zero.Equal(left)}, []bool{false, false})
		same(t, []int{zero.Compare(left), left.Compare(zero)}, []int{-1, 1})
		for j, other := range given.Labels {
			right := must(parse(other))
			order := given.Order[i][j]
			if left.Compare(right) != order || left.Equal(right) != (order == 0) || (left == right) != (order == 0) || (left.Key() == right.Key()) != (order == 0) {
				t.Errorf("%s: %q and %q", given.Name, label, other)
			}
		}
		for _, mode := range []pgx.QueryExecMode{pgx.QueryExecModeCacheStatement, pgx.QueryExecModeSimpleProtocol} {
			var back E
			var text string
			if err := conn.QueryRow(context.Background(), fmt.Sprintf("SELECT $1::%s, $1::%s::text", given.Name, given.Name), mode, left).Scan(&back, &text); err != nil || back != left || text != label {
				t.Errorf("%s %q: %v %q %v", given.Name, label, back, text, err)
			}
		}
	}
	same(t, len(places), len(given.Labels))
}

func span(lower, upper pgsid.Bound[app.Level]) app.LevelRange { return must(app.NewLevelRange(lower, upper)) }
func row(id int32, level pgsid.Null[app.Level], odd pgsid.Null[app.Odd]) InsertHeldParams {
	return InsertHeldParams{
		Id: id, Level: level, Odd: odd, One: given(app.OneUnnamed), Other: given(public.LevelOther),
		Levels: given(must(pgsid.NewArray1([]pgsid.Null[app.Level]{given(app.LevelHigh), {}, given(app.LevelLow_)}))),
		Span:   given(span(pgsid.Inclusive(app.LevelLow_), pgsid.Exclusive(app.LevelHigh))),
		Spans: given(app.NewLevelMultirange([]app.LevelRange{
			span(pgsid.Inclusive(app.LevelHigh), pgsid.Unbounded[app.Level]()),
			span(pgsid.Inclusive(app.LevelLow_), pgsid.Exclusive(app.LevelMid_)),
		})),
		Least: given(must(app.NewLeast(pgsid.Settings{ClientEncoding: given(pgsid.ClientEncodingUTF8)}, app.LevelHigh))),
		Pair:  given(must(app.NewPair(app.PairFields{One: level, Many: given(pgsid.MustNewArray1([]pgsid.Null[app.Level]{given(app.LevelMid_)}))}))),
	}
}
func shown(values ...any) string { return fmt.Sprint(values...) }

func TestEnums(t *testing.T) {
	ctx := context.Background()
	for _, database := range []string{"utf8", "latin1", "sql_ascii"} {
		conn, queries := connect(t, database)
		var all []cases
		if err := json.Unmarshal(must(os.ReadFile("../../../"+database+".json")), &all); err != nil {
			t.Fatal(err)
		}
		for _, given := range all {
			switch given.Name {
${enumNames.map((name) => `			case "${name}":\n				agrees(t, conn, given, ${goPackage(name)}.Parse${goType(name)}${name === 'app.level' ? '_' : ''})`).join('\n')}
			default:
				t.Fatal("no type is given for " + given.Name)
			}
		}
		odd := all[slices.IndexFunc(all, func(item cases) bool { return item.Name == "app.odd" })]
		levels := []pgsid.Null[app.Level]{{}, given(app.LevelLow_), given(app.LevelMid_), given(app.LevelHigh)}
		for id := range int32(len(odd.Labels) + 1) {
			label := pgsid.Null[app.Odd]{}
			if id > 0 {
				label = given(app.MustParseOdd(odd.Labels[id-1]))
			}
			sent := row(id, levels[id%4], label)
			if err := queries.InsertHeld(ctx, sent); err != nil {
				t.Fatal(err)
			}
			back := must(queries.GetHeld(ctx, GetHeldParams{Id: given(id)}))
			same(t, shown(back.Level, back.Odd, back.One, back.None, back.Other), shown(sent.Level, sent.Odd, sent.One, pgsid.Null[app.None]{}, sent.Other))
			same(t, shown(back.Levels, back.Span, back.Spans, back.Least, app.PairString(back.Pair.V)), shown(sent.Levels, sent.Span, sent.Spans, sent.Least, app.PairString(sent.Pair.V)))
		}
		// What is no label is refused before anything is sent.
		if err := queries.InsertLevel(ctx, InsertLevelParams{Id: 999, Level: given(app.Level{})}); err == nil || !strings.Contains(err.Error(), "the zero value of app.level is none of its labels") {
			t.Error(err)
		}
		var count int
		if err := conn.QueryRow(ctx, "SELECT count(*) FROM app.held WHERE id = 999").Scan(&count); err != nil || count != 0 {
			t.Error(count, err)
		}
	}
}

func TestContainersOfTheZeroValue(t *testing.T) {
	const zero = "pgsid: the zero value of app.level is none of its labels"
	_, array := pgsid.NewArray1([]pgsid.Null[app.Level]{given(app.LevelLow_), given(app.Level{})})
	_, bounds := app.NewLevelRange(pgsid.Inclusive(app.Level{}), pgsid.Unbounded[app.Level]())
	_, pair := app.NewPair(app.PairFields{One: given(app.Level{})})
	same(t, []string{shown(array), shown(bounds), shown(pair)}, []string{zero, zero, zero})
	_, disordered := app.NewLevelRange(pgsid.Inclusive(app.LevelHigh), pgsid.Exclusive(app.LevelLow_))
	var failure *pgsid.SQLError
	if !errors.As(disordered, &failure) || failure.SQLState() != "22000" {
		t.Error(disordered)
	}
}

func TestChecks(t *testing.T) {
	conn, _ := connect(t, "utf8")
	settings := must(pgsid.Connect(context.Background(), conn, pgsid.Settings{})).Settings()
	decided := func(lvl, cap app.Level) string {
		found := []string{}
		for _, check := range must(app.EvaluateAppCheckedChecks(settings, app.AppCheckedCheckInput{Lvl: pgsid.KnownCheckValue(lvl), Cap: pgsid.KnownCheckValue(cap)})) {
			value, failure := check.Result()
			if _, database := failure.(*pgsid.UndecidedDatabase); database {
				found = append(found, "database")
			} else {
				found = append(found, shown(value.V, failure))
			}
		}
		slices.Sort(found)
		return strings.Join(found, ", ")
	}
	const yes, no = "true <nil>", "false <nil>"
	same(t, decided(app.LevelMid_, app.LevelMid_), yes+", "+yes)
	same(t, decided(app.LevelHigh, app.LevelMid_), no+", "+yes)
	same(t, decided(app.LevelLow_, app.LevelHigh), no+", "+yes)
	// A value that is no label is read as none.
	same(t, decided(app.Level{}, app.LevelLow_), "database, database")
	same(t, decided(app.LevelLow_, app.Level{}), "database, "+no)
}

func TestLabelsAddedLater(t *testing.T) {
	ctx := context.Background()
	old, _ := connect(t, "utf8")
	if _, err := old.Exec(ctx, "DELETE FROM app.held"); err != nil {
		t.Fatal(err)
	}
	if _, err := old.Exec(ctx, ${JSON.stringify(addedLabels)}); err != nil {
		t.Fatal(err)
	}
	fresh, _ := connect(t, "utf8")
	stored := [][2]string{
		{"level", "'top'"},
		{"levels", "ARRAY['low', NULL, 'top']::app.level[]"},
		{"span", "app.level_range('low', 'top')"},
		{"spans", "app.level_multirange(app.level_range('low', 'lowmid'), app.level_range('high', 'top'))"},
		{"least", "'top'"},
		{"pair", "ROW('low', ARRAY['top']::app.level[])::app.pair"},
	}
	for index, column := range stored {
		id := int32(1000 + index)
		if _, err := old.Exec(ctx, fmt.Sprintf("INSERT INTO app.held (id, %s) VALUES (%d, %s)", column[0], id, column[1])); err != nil {
			t.Fatal(err)
		}
		label := "top"
		if column[0] == "spans" {
			label = "lowmid"
		}
		wants := fmt.Sprintf("%q is not among the labels app.level had when this code was generated, which must be generated again", label)
		for _, conn := range []*pgx.Conn{old, fresh} {
			for _, mode := range []pgx.QueryExecMode{pgx.QueryExecModeCacheStatement, pgx.QueryExecModeSimpleProtocol} {
				var row GetHeldRow
				targets := map[string]any{"level": &row.Level, "levels": &row.Levels, "span": &row.Span, "spans": &row.Spans, "least": &row.Least, "pair": &row.Pair}
				err := conn.QueryRow(ctx, fmt.Sprintf("SELECT %s FROM app.held WHERE id = %d", column[0], id), mode).Scan(targets[column[0]])
				if err == nil || !strings.Contains(err.Error(), wants) {
					t.Errorf("%s: %v", column[0], err)
				}
			}
		}
		queries := New(must(pgsid.Connect(ctx, fresh, pgsid.Settings{ArrayNulls: given(pgsid.ArrayNulls(true))})))
		if _, err := queries.GetHeld(ctx, GetHeldParams{Id: given(id)}); err == nil || !strings.Contains(err.Error(), wants) {
			t.Errorf("%s: %v", column[0], err)
		}
		// The labels it does know are read and sent as before.
		sent := row(2000+int32(index), given(app.LevelHigh), pgsid.Null[app.Odd]{})
		if err := queries.InsertHeld(ctx, sent); err != nil {
			t.Fatal(err)
		}
		back := must(queries.GetHeld(ctx, GetHeldParams{Id: given(sent.Id)}))
		same(t, shown(back.Level, back.Levels, back.Span, back.Spans), shown(sent.Level, sent.Levels, sent.Span, sent.Spans))
	}
}

func TestLabelsAreValues(t *testing.T) {
	name := func(level app.Level) string {
		switch level {
		case app.LevelLow_:
			return "first"
		case app.LevelMid_, app.LevelHigh:
			return "rest"
		}
		return "none"
	}
	same(t, []string{name(app.LevelLow_), name(app.LevelHigh), name(app.Level{})}, []string{"first", "rest", "none"})
	same(t, map[app.Level]int{app.LevelHigh: 3}[app.MustParseLevel("high")], 3)
	levels := []app.Level{app.LevelHigh, app.LevelLow_, app.LevelMid_}
	slices.SortFunc(levels, app.Level.Compare)
	same(t, fmt.Sprint(levels), "[low mid high]")
	var one app.One
	same(t, []bool{one == app.OneUnnamed, one.IsValid(), app.OneUnnamed.IsValid()}, []bool{false, false, true})
}
`

// What the compiler refuses of a program, by the words of its error.
const mistakes: Readonly<Record<string, readonly [string, string]>> = {
  "a label's text": ['cannot use "low"', 'var _ app.Level = "low"'],
  'a text converted': ['cannot convert "low"', '_ = app.Level("low")'],
  'a label of another enum': ['cannot use app.MoodLow', 'var _ app.Level = app.MoodLow'],
  'a label of an enum of one name in another schema': [
    'cannot use public.LevelLow',
    'var _ app.Level = public.LevelLow',
  ],
  'the order of two labels': [
    'operator < not defined',
    '_ = app.LevelHigh < app.LevelMid_; _ = public.LevelLow',
  ],
  'the order of labels of two enums': [
    'cannot use app.MoodLow',
    '_ = app.LevelHigh.Compare(app.MoodLow)',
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
const project = async (root: string, types: string, statements: string): Promise<void> => {
  await writeGoModule(root, 'example.com/enums')
  await mkdir(join(root, 'queries'), { recursive: true })
  await writeFile(join(root, 'schema.sql'), types)
  await writeFile(join(root, 'queries/held.sql'), statements)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    go:
      schema: { outDir: generated/db }
      queries:
        out:
          queries: generated/queries
`,
  )
}

it('refuses two labels of one Go name', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-go-enum-names-'))
  try {
    await project(
      root,
      "CREATE TYPE level AS ENUM ('low', 'Low');",
      '-- name: One :one\nSELECT 1 AS one;\n',
    )
    const { state } = await buildProject({ baseDirectory: root })
    expect(state.diagnostics.map(({ diagnostic }) => diagnostic)).toMatchObject([
      {
        code: 'generated-name-collision',
        message: 'enum public.level value names "low" and "Low" both generate LevelLow',
      },
    ])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 120_000)

describe.skipIf(!serverUrl || !goAvailable)('enums in Go', () => {
  let root: string
  const run = (...args: string[]): Promise<{ stdout: string; stderr: string; failed: boolean }> =>
    promisify(execFile)(goBinary, args, {
      cwd: root,
      env: {
        ...process.env,
        GOCACHE: join(sharedTempDirectory, 'pgsid-codegen-go-cache'),
        GOTOOLCHAIN: 'local',
        ...Object.fromEntries(
          encodings.map((name) => [`PGSID_ENUMS_${name.toUpperCase()}`, urlOf(name)]),
        ),
      },
      timeout: 540_000,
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
    root = await mkdtemp(join(tmpdir(), 'pgsid-go-enums-'))
    for (const encoding of encodings) {
      await over((client) =>
        client.query(
          `CREATE DATABASE ${database(encoding)} ENCODING '${encoding}' LOCALE 'C' TEMPLATE template0`,
        ),
      )
      await over((client) => client.query(schema), encoding)
    }
    await project(root, schema, queries)
    const built = await buildProject({ baseDirectory: root })
    expect(built.state.diagnostics.map(({ diagnostic }) => diagnostic)).toEqual([])
  }, 300_000)
  afterAll(async () => {
    for (const encoding of encodings)
      await over((client) =>
        client.query(`DROP DATABASE IF EXISTS ${database(encoding)} WITH (FORCE)`),
      )
    if (root) await rm(root, { recursive: true, force: true })
  })

  it('reads, orders, sends, checks and refuses what the server does', async () => {
    for (const encoding of encodings) {
      const cases = await over(async (client) => {
        const found = []
        for (const name of enumNames)
          found.push({
            name,
            labels: enumLabels[name],
            texts: enumTexts(name),
            answers: (await enumAnswers(client, name)).map((answer) =>
              answer === 'read' ? null : answer,
            ),
            order: await enumOrder(client, name),
          })
        return found
      }, encoding)
      await writeFile(join(root, `${encoding.toLowerCase()}.json`), JSON.stringify(cases))
    }
    await writeFile(join(root, 'generated/queries/held/enums_test.go'), goTest)
    const result = await run('test', '-race', '-count=1', './generated/...')
    if (result.failed) throw new Error(`Go tests failed:\n${result.stdout}\n${result.stderr}`)
    expect(result.stdout).toMatch(/^ok\s+example\.com\/enums\/generated\/queries\/held/mu)
  }, 600_000)

  it('lets the compiler refuse what is no label of a type', async () => {
    const program = async (name: string, body: string) => {
      await mkdir(join(root, name), { recursive: true })
      await writeFile(
        join(root, name, 'main.go'),
        `package main

import (
	"example.com/enums/generated/db/app"
	"example.com/enums/generated/db/public"
)

func main() {
	var level app.Level
	var other public.Level
	_, _ = level, other
	${body}
}
`,
      )
      return run('build', '-o', '/dev/null', `./${name}`)
    }
    expect(await program('right', '_ = level == app.LevelHigh')).toMatchObject({
      stderr: '',
      failed: false,
    })
    for (const [index, [title, [words, body]]] of Object.entries(mistakes).entries()) {
      const { stderr } = await program(`mistake${index}`, body)
      expect([title, stderr]).toEqual([title, expect.stringContaining(words)])
    }
  }, 600_000)
})
