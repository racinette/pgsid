import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../support/declared-settings.js'
import { goElements } from '../support/go-arrays.js'
import { writeGoModule } from '../support/go-module.js'
import { goSentRanges } from '../support/go-ranges.js'

const run = promisify(execFile)

const schema = `CREATE TYPE mood AS ENUM ('calm', 'tense');
CREATE TYPE moodrange AS RANGE (subtype = mood);
CREATE DOMAIN positive AS integer CHECK (VALUE > 0);
CREATE TYPE pair AS (left_side integer, right_side positive, label varchar(3));
CREATE TABLE containers (
  span int4range,
  stamps tstzrange,
  moods moodrange,
  many int4multirange,
  items integer[],
  grid integer[],
  positives positive[],
  pairs pair[],
  one pair,
  short varchar(3),
  labels varchar(3)[],
  bypass boolean,
  CONSTRAINT span_lower CHECK (lower(span) > 0),
  CONSTRAINT stamps_bounded CHECK (NOT upper_inf(stamps)),
  CONSTRAINT moods_calm CHECK (lower(moods) = 'calm'),
  CONSTRAINT many_five CHECK (many @> 5),
  CONSTRAINT items_short CHECK (cardinality(items) < 5),
  CONSTRAINT grid_small CHECK (cardinality(grid) < 5),
  CONSTRAINT positives_present CHECK (positives IS NOT NULL),
  CONSTRAINT pairs_first CHECK (pairs[1] IS NULL OR (pairs[1]).left_side > 0),
  CONSTRAINT one_right CHECK ((one).right_side > 1),
  CONSTRAINT short_abc CHECK (CASE WHEN bypass THEN true ELSE short = 'abc' END),
  CONSTRAINT labels_abc CHECK (CASE WHEN bypass THEN true ELSE labels[1] = 'abc' END)
);
`

// What the server does with each value the Go test supplies, written as the text the server reads
// a parameter as (a record's literal, not an explicit cast), so the Go results are compared with
// PostgreSQL's own.
const valid = {
  span: "'[1,10)'",
  stamps: "'[2020-01-01 00:00:00+00,2021-01-01 00:00:00+00)'",
  moods: "'[calm,tense]'",
  many: "'{[1,10)}'",
  items: "'{1,2}'",
  grid: "'{{1,2},{3,4}}'",
  positives: "'{1,2}'",
  pairs: `'{"(1,2,abc)"}'`,
  one: "'(1,2,ab)'",
  short: "'abc'",
  labels: "'{abc}'",
  bypass: 'false',
}
const insert = (values: Partial<Record<keyof typeof valid, string>>) => {
  const row = { ...valid, ...values }
  return `INSERT INTO containers (${Object.keys(row).join(',')}) VALUES (${Object.values(row).join(',')})`
}
// Each case's server outcome: null for an accepted row, else the SQLSTATE.
const cases: [string, Partial<Record<keyof typeof valid, string>>, string | null][] = [
  ['valid', {}, null],
  ['canonical span', { span: "'(0,5]'" }, null],
  ['reversed span', { span: "'[5,1)'" }, '22000'],
  ['unbounded stamps', { stamps: "'[2020-01-01 00:00:00+00,)'" }, '23514'],
  ['domain element', { positives: "'{1,-1}'" }, '23514'],
  ['domain field', { pairs: `'{"(1,-1,)"}'` }, '23514'],
  ['long label', { one: "'(1,2,abcd)'" }, '22001'],
  ['long short past CASE', { short: "'abcd'", bypass: 'true' }, '22001'],
  ['trailing spaces', { short: "'abc   '" }, null],
  // An array's modifier applies to each element as an assignment applies it: a value too long is
  // refused, not cut.
  ['long label element past CASE', { labels: "'{abc,abcd}'", bypass: 'true' }, '22001'],
  ['trailing spaces element', { labels: `'{"abc   "}'` }, null],
  ['short label element', { labels: "'{ab}'" }, '23514'],
  ['NULL items', { items: 'NULL' }, null],
  ['empty multirange', { many: "'{}'" }, '23514'],
  ['ragged grid', { grid: "'{{1,2},{3}}'" }, '22P02'],
  ['one-dimensional grid', { grid: "'{1,2,3}'" }, null],
]

const goTest =
  `package public

import (
	"encoding/binary"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"example.com/pgsidtest"
	pgsid "github.com/racinette/pgsid/go"
)

func nulls[T any](values []T) []pgsid.Null[T] {
	out := make([]pgsid.Null[T], len(values))
	for index, value := range values {
		out[index] = pgsid.Null[T]{V: value, Valid: true}
	}
	return out
}

${goElements}
${goSentRanges}

func ptr[T any](value T) *T { return &value }
// Each check's failure by its constraint, nil where the check has a value.
func failures(t *testing.T, input PublicContainersCheckInput) map[string]pgsid.CheckFailure {
	t.Helper()
	evaluations, err := EvaluatePublicContainersChecks(input)
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]pgsid.CheckFailure{}
	for _, evaluation := range evaluations {
		_, out[evaluation.Constraint()] = evaluation.Result()
	}
	return out
}
func valid() PublicContainersCheckInput {
	start := pgsid.MustTimestamptzFromTime(time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC))
	end := pgsid.MustTimestamptzFromTime(time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC))
	return PublicContainersCheckInput{
		Span:      pgsid.KnownCheckValue(pgsid.MustParseInt4Range("[1,10)")),
		Stamps:    pgsid.KnownCheckValue(pgsid.MustNewTstzRange(pgsid.Inclusive(start), pgsid.Exclusive(end))),
		Moods:     pgsid.KnownCheckValue(MustNewMoodrange(pgsid.Inclusive(MoodCalm), pgsid.Inclusive(MoodTense))),
		Many:      pgsid.KnownCheckValue(pgsid.MustParseInt4Multirange("{[1,10)}")),
		Items:     pgsid.KnownCheckValue(elements([]int32{1, 2})),
		Grid:      pgsid.KnownCheckValue[pgsid.Array1Or2[int32]](pgsid.MustNewArray2([][]pgsid.Null[int32]{nulls([]int32{1, 2}), nulls([]int32{3, 4})})),
		Positives: pgsid.KnownCheckValue(elements([]Positive{MustNewPositive(1), MustNewPositive(2)})),
		Pairs:     pgsid.KnownCheckValue(elements([]Pair{MustNewPair(elementSettings(), PairFields{LeftSide: pgsid.NullFromPtr(ptr[int32](1)), RightSide: pgsid.NullFromPtr(ptr(MustNewPositive(2))), Label: pgsid.NullFromPtr(ptr("abc"))})})),
		One:       pgsid.KnownCheckValue(MustNewPair(elementSettings(), PairFields{LeftSide: pgsid.NullFromPtr(ptr[int32](1)), RightSide: pgsid.NullFromPtr(ptr(MustNewPositive(2))), Label: pgsid.NullFromPtr(ptr("ab"))})),
		Short:     pgsid.KnownCheckValue("abc"),
		Labels:    pgsid.KnownCheckValue(elements([]string{"abc"})),
		Bypass:    pgsid.KnownCheckValue(false),
	}
}
// The server's outcome for a case: accepted when every check holds, else the first check's error or
// violation, which is what the test compares with PostgreSQL's.
func outcome(t *testing.T, input PublicContainersCheckInput) string {
	t.Helper()
	evaluations, err := EvaluatePublicContainersChecks(input)
	if err != nil {
		t.Fatal(err)
	}
	code := ""
	for _, evaluation := range evaluations {
		_, failure := evaluation.Result()
		switch failure := failure.(type) {
		case nil:
		case *pgsid.SQLError:
			if code == "" {
				code = failure.SQLState()
			}
		default:
			return "undecided " + evaluation.Constraint()
		}
	}
	if code != "" {
		return code
	}
	for _, evaluation := range evaluations {
		if value, _ := evaluation.Result(); value.Valid && !value.V {
			return "23514"
		}
	}
	return ""
}
func TestServerOutcomes(t *testing.T) {
	start := pgsid.MustTimestamptzFromTime(time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC))
	cases := map[string]func(*PublicContainersCheckInput){
		"valid": func(*PublicContainersCheckInput) {},
		"canonical span": func(input *PublicContainersCheckInput) {
			input.Span = pgsid.KnownCheckValue(sentRange[pgsid.Int4Range](pgtype.Int4rangeOID, upperIncluded, boundBytes(pgtype.Int4OID, int32(0)), boundBytes(pgtype.Int4OID, int32(5))))
		},
		"reversed span": func(input *PublicContainersCheckInput) {
			input.Span = pgsid.KnownCheckValue(sentRange[pgsid.Int4Range](pgtype.Int4rangeOID, lowerIncluded, boundBytes(pgtype.Int4OID, int32(5)), boundBytes(pgtype.Int4OID, int32(1))))
		},
		"unbounded stamps": func(input *PublicContainersCheckInput) {
			input.Stamps = pgsid.KnownCheckValue(pgsid.MustNewTstzRange(pgsid.Inclusive(start), pgsid.Unbounded[pgsid.Timestamptz]()))
		},
		"domain element": func(input *PublicContainersCheckInput) { input.Positives = pgsid.KnownCheckValue(elements([]Positive{MustNewPositive(1), pgsidtest.SentInteger[Positive](-1)})) },
		"domain field": func(input *PublicContainersCheckInput) {
			input.Pairs = pgsid.KnownCheckValue(elements([]Pair{MustNewPair(elementSettings(), PairFields{LeftSide: pgsid.NullFromPtr(ptr[int32](1)), RightSide: pgsid.NullFromPtr(ptr(pgsidtest.SentInteger[Positive](-1)))})}))
		},
		"long short past CASE": func(input *PublicContainersCheckInput) {
			input.Short = pgsid.KnownCheckValue("abcd")
			input.Bypass = pgsid.KnownCheckValue(true)
		},
		"trailing spaces": func(input *PublicContainersCheckInput) { input.Short = pgsid.KnownCheckValue("abc   ") },
		"long label element past CASE": func(input *PublicContainersCheckInput) {
			input.Labels = pgsid.KnownCheckValue(elements([]string{"abc", "abcd"}))
			input.Bypass = pgsid.KnownCheckValue(true)
		},
		"trailing spaces element": func(input *PublicContainersCheckInput) { input.Labels = pgsid.KnownCheckValue(elements([]string{"abc   "})) },
		"short label element":     func(input *PublicContainersCheckInput) { input.Labels = pgsid.KnownCheckValue(elements([]string{"ab"})) },
		"NULL items":      func(input *PublicContainersCheckInput) { input.Items = pgsid.NullCheckValue[pgsid.Array1[int32]]() },
		"empty multirange": func(input *PublicContainersCheckInput) {
			input.Many = pgsid.KnownCheckValue(pgsid.Int4Multirange{})
		},
		"one-dimensional grid": func(input *PublicContainersCheckInput) {
			input.Grid = pgsid.KnownCheckValue[pgsid.Array1Or2[int32]](elements([]int32{1, 2, 3}))
		},
	}
	expected := map[string]string{EXPECTED}
	// A nested list that is no rectangle makes no array, with the server's error where it is made.
	_, err := pgsid.NewArray2([][]pgsid.Null[int32]{nulls([]int32{1, 2}), nulls([]int32{3})})
	var ragged *pgsid.SQLError
	if !errors.As(err, &ragged) || ragged.SQLState() != "2202E" {
		t.Errorf("a ragged list: %v", err)
	}
	if _, err := pgsid.ParseArray2[int32](pgsid.Settings{}, "{{1,2},{3}}"); !errors.As(err, &ragged) || ragged.SQLState() != expected["ragged grid"] {
		t.Errorf("a ragged text: %v", err)
	}
	// Nor does a label too long for its field make a composite.
	if _, err := NewPair(elementSettings(), PairFields{LeftSide: pgsid.NullFromPtr(ptr[int32](1)), RightSide: pgsid.NullFromPtr(ptr(MustNewPositive(2))), Label: pgsid.NullFromPtr(ptr("abcd"))}); !errors.As(err, &ragged) || ragged.SQLState() != expected["long label"] {
		t.Errorf("a long label: %v", err)
	}
	for name, apply := range cases {
		input := valid()
		apply(&input)
		want := expected[name]
		if strings.HasPrefix(name, "domain ") {
			// The part's constructor refuses it as the server does, and one past it is not checked again.
			if _, err := NewPositive(-1); !errors.As(err, &ragged) || ragged.SQLState() != want {
				t.Errorf("%s: made with %v, the server %q", name, err, want)
			}
			want = ""
		}
		if got := outcome(t, input); got != want {
			t.Errorf("%s: got %q, the server %q", name, got, expected[name])
		}
	}
}
// The converter refuses an array of a number of dimensions the column does not declare: the number is
// part of the public type, so only a value of another type has it.
func TestDeclaredDimensions(t *testing.T) {
	flat, grid := elements([]int32{1}), pgsid.MustNewArray2([][]pgsid.Null[int32]{nulls([]int32{1})})
	settings := pgsid.Settings{}
	for name, item := range map[string]struct {
		read  func(any) bool
		value any
		want  bool
	}{
		"one dimension of one":        {func(value any) bool { _, _, ok := ITEMS(settings, value); return ok }, flat, true},
		"two dimensions of one":       {func(value any) bool { _, _, ok := ITEMS(settings, value); return ok }, grid, false},
		"no dimension of one":         {func(value any) bool { _, _, ok := ITEMS(settings, value); return ok }, pgsid.Array2[int32]{}, true},
		"two dimensions of one or two": {func(value any) bool { _, _, ok := GRID(settings, value); return ok }, grid, true},
		"three dimensions of one or two": {func(value any) bool { _, _, ok := GRID(settings, value); return ok }, pgsid.MustNewArray3([][][]pgsid.Null[int32]{{nulls([]int32{1})}}), false},
	} {
		if got := item.read(item.value); got != item.want {
			t.Errorf("%s: %v", name, got)
		}
	}
}
// A label the enum was given since is no part of a range that is read, and one the server's encoding decides
// leaves every check reading the value undecided rather than decided around that part; an unset input leaves
// only the checks that reach it undecided. Both are the database's to decide.
func TestUndecidedParts(t *testing.T) {
	types := pgtype.NewMap()
	pgsid.RegisterCodecs(types)
	mood := &pgtype.Type{Name: "public.mood", OID: 90001, Codec: pgtype.TextCodec{}}
	types.RegisterType(mood)
	types.RegisterType(&pgtype.Type{Name: "public.moodrange", OID: 90002, Codec: pgsid.RangeCodec(types, "public", "moodrange", mood)})
	var unlisted Moodrange
	if err := types.Scan(90002, pgtype.BinaryFormatCode, rangeBytes(lowerIncluded|upperIncluded, []byte("calm"), []byte("unknown")), &unlisted); err == nil || !strings.Contains(err.Error(), ` +
  '\`' +
  `"unknown" is not among the labels public.mood had when this code was generated` +
  '\`' +
  `) {
		t.Errorf("unknown label part: %v", err)
	}
	input := valid()
	input.Labels = pgsid.KnownCheckValue(elements([]string{"abc", "é"}))
	var database *pgsid.UndecidedDatabase
	if failure := failures(t, input)["labels_abc"]; !errors.As(failure, &database) {
		t.Errorf("text the encoding decides: %v", failure)
	}
	input = valid()
	input.Span = pgsid.CheckValue[pgsid.Int4Range]{}
	unset := failures(t, input)
	if !errors.As(unset["span_lower"], &database) || database.Reason() != "The check reads the omitted input span." || unset["items_short"] != nil {
		t.Errorf("unset span: %v", unset)
	}
}
`

let root: string
let pg: PGlite

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-go-check-containers-'))
  pg = await PGlite.create()
  await pg.exec(schema)
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(
    join(root, 'queries/containers.sql'),
    `-- name: InsertContainer :exec\n${insert(Object.fromEntries(Object.keys(valid).map((name) => [name, `@${name}`])))};\n`,
  )
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    go:
      mappings:
        column:
          public.containers.grid: { dimensions: [1, 2] }
      schema: { outDir: generated/schema }
      queries:
        out:
          queries: generated/queries
`,
  )
  await writeGoModule(root, 'example.com/pgsid-containers')
}, 120_000)

afterAll(async () => {
  await pg?.close()
  if (root) await rm(root, { recursive: true, force: true })
})

it('reads public Go containers as the server reads them, part by part', async () => {
  const expected: Record<string, string> = {}
  for (const [name, values, state] of cases) {
    const error = await pg.query(insert(values)).then(
      () => null,
      (error: { code?: string }) => error.code ?? 'unknown',
    )
    expect(error, name).toBe(state)
    expected[name] = state ?? ''
  }
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  // The converters of the two integer arrays, by the numbers of dimensions each column declares.
  const checks = await readFile(join(root, 'generated/schema/public/checks.go'), 'utf8')
  const converter = (counts: string): string =>
    new RegExp(
      `^func (\\w+)\\([^\\n]*\\n\\treturn checkPublicArray\\(value, \\[\\]int\\{${counts}\\}, "pg_catalog.int4"`,
      'mu',
    ).exec(checks)![1]!
  await writeFile(
    join(root, 'generated/schema/public/containers_test.go'),
    goTest
      .replace(
        'EXPECTED',
        Object.entries(expected)
          .map(([name, state]) => `${JSON.stringify(name)}: ${JSON.stringify(state)}`)
          .join(', '),
      )
      .replaceAll('ITEMS(', `${converter('1')}(`)
      .replaceAll('GRID(', `${converter('1, 2')}(`),
  )
  await run('go', ['vet', './...'], { cwd: root }).catch(
    (error: { stdout: string; stderr: string }) => {
      throw new Error(error.stdout + error.stderr, { cause: error })
    },
  )
  await run('go', ['test', '-count=1', './generated/schema/public/'], { cwd: root }).catch(
    (error: { stdout: string; stderr: string }) => {
      throw new Error(error.stdout + error.stderr, { cause: error })
    },
  )
}, 600_000)
