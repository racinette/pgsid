import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import type { CatalogSnapshot } from '../../src/catalog/types.js'
import { renderGoSchemaArtifactsUnder } from '../support/declared-settings.js'
import type { CheckExecutionContext } from '../../src/codegen/shared/check-rust-evaluator.js'
import { checkTypescriptArtifacts } from '../../src/codegen/shared/check-rust-transpile.js'
import { renderTypescriptSchemaCheckArtifacts } from '../support/declared-settings.js'
import { parseConfigString } from '../../src/config/loader.js'
import { buildProject } from '../support/declared-settings.js'
import { goElements } from '../support/go-arrays.js'
import { writeGoModule } from '../support/go-module.js'
import { rustDecoded, writeRustCrate } from '../support/rust-crate.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { evaluated, evaluating } from './check-evaluations.js'
import { publicSystemConstructors } from './public-value-constructors.js'
import { arrayOf, arraysOf } from '../support/typescript-arrays.js'

const run = promisify(execFile)

// A domain whose CHECK the evaluator does not compute, a text search configuration's parse, leaves
// an element of it unread, so a check reading the array is not supported. A label the captured catalog does not list
// may have been added since, and an omitted column is the database's to fill: both are the
// database's to decide. An empty polygon is a value its Go type holds and no input reads.
const schema = `CREATE TYPE mood AS ENUM ('calm', 'glad');
CREATE DOMAIN code AS varchar(3) CONSTRAINT code_words CHECK (length(to_tsvector('simple', VALUE)) >= 0);
CREATE TABLE kinds (
  codes code[],
  moods mood[],
  n integer,
  CONSTRAINT codes_present CHECK (cardinality(codes) > 0),
  CONSTRAINT moods_present CHECK (cardinality(moods) > 0),
  CONSTRAINT n_positive CHECK (n > 0)
);
CREATE TABLE notes (x refcursor, CONSTRAINT x_present CHECK (x IS NOT NULL));
CREATE TABLE shapes (area polygon, CONSTRAINT area_present CHECK (area IS NOT NULL));
CREATE TYPE keyspan AS RANGE (subtype = bytea);
CREATE TABLE spans (span keyspan, CONSTRAINT span_present CHECK (span IS NOT NULL));
CREATE DOMAIN wide AS keyspan CONSTRAINT wide_present CHECK (VALUE IS NOT NULL);
CREATE TABLE wides (held wide);
CREATE TABLE grants (
  grantee oid,
  grantor oid,
  listing text,
  keying text,
  CONSTRAINT listed CHECK (array_to_json(ARRAY[makeaclitem(grantee, grantor, 'SELECT', false)])::text = listing),
  CONSTRAINT keyed CHECK (jsonb_build_object('entry', makeaclitem(grantee, grantor, 'SELECT', false))::text = keying)
);
CREATE DOMAIN small AS integer CONSTRAINT small_bound CHECK (VALUE < 10);
CREATE DOMAIN tiny AS small CONSTRAINT tiny_bound CHECK (VALUE < 5);
CREATE TABLE sized (
  a tiny,
  b small,
  c integer,
  CONSTRAINT c_positive CHECK (c > 0),
  CONSTRAINT b_above_a CHECK (b > a)
);
CREATE DOMAIN tag AS varchar(3) CONSTRAINT tag_long CHECK (length(VALUE) > 1) CONSTRAINT tag_some CHECK (VALUE <> '');
CREATE TABLE measured (
  a tiny,
  label tag,
  marks small[],
  b small,
  c integer NOT NULL,
  CONSTRAINT b_above_a CHECK (b > a),
  CONSTRAINT c_positive CHECK (c > 0),
  CONSTRAINT label_known CHECK (label <> 'xyz'),
  CONSTRAINT marks_present CHECK (cardinality(marks) > 0)
);
CREATE TABLE thirds (
  n integer,
  CONSTRAINT planned_third CHECK (n IS NULL OR (xpath('1 div 3', '<r/>'::xml))[1]::text = '0.333'),
  CONSTRAINT row_third CHECK ((xpath('1 div ' || n, '<r/>'::xml))[1]::text = '0.333')
);
`

const unsupported = { ok: false, error: expect.objectContaining({ kind: 'unsupported' }) }
const database = { ok: false, error: expect.objectContaining({ kind: 'database' }) }
const passed = { ok: true, value: true }
// The reasons and waits each target gives for the same causes: an omitted input, and a number's
// XPath text, which follows the session's extra_float_digits the project does not declare.
const omitted = { kind: 'database', waits: [], message: 'The check reads the omitted input n.' }
// An ACL entry's text names roles from the catalog, so checks reading one stay undecided with every
// OID input given: explained by what the expression reaches where that is named, else generically.
const grantReasons = {
  listed: 'ACL text and JSON conversion can also depend on the deployment role catalog.',
  keyed: 'The check depends on the database or the session.',
  omitted: 'The check reads the omitted input grantor.',
}
const thirdDigits = {
  kind: 'database',
  waits: ['extraFloatDigits'],
  message: 'XPath numeric XML output needs extraFloatDigits matching the PostgreSQL session.',
}

let pg: PGlite
let catalog: CatalogSnapshot
const roots: string[] = []

beforeAll(async () => {
  pg = await PGlite.create()
  await pg.exec(schema)
  catalog = await snapshotCatalog(pg)
}, 120_000)

afterAll(async () => {
  await pg?.close()
  for (const root of roots) await rm(root, { recursive: true, force: true })
})

const temporary = async (prefix: string): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

// The generated TypeScript checks, compiled and loaded, under the session settings given.
const typescriptChecks = async (context: CheckExecutionContext = {}, usage?: string) => {
  const root = await temporary('pgsid-undecided-kinds-ts-')
  const typescript = renderTypescriptSchemaCheckArtifacts(catalog.tables, catalog.domains, [], {
    enums: catalog.enums,
    executionContext: context,
  })
  await symlink(resolve('node_modules'), join(root, 'node_modules'), 'dir')
  await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
  await writeFile(join(root, 'checks.ts'), typescript.checks)
  if (usage) await writeFile(join(root, 'usage.ts'), usage)
  for (const artifact of checkTypescriptArtifacts(typescript.rustFiles!)) {
    const target = join(root, 'checks-rust', artifact.path)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, artifact.content)
  }
  await run('node_modules/.bin/tsc', [
    '--strict',
    '--skipLibCheck',
    '--target',
    'es2022',
    '--module',
    'nodenext',
    '--moduleResolution',
    'nodenext',
    '--outDir',
    join(root, 'js'),
    join(root, 'checks.ts'),
    ...(usage ? [join(root, 'usage.ts')] : []),
  ]).catch((error: { stdout?: string; stderr?: string }) => {
    throw new Error(`${error.stdout}${error.stderr}`)
  })
  return await import(pathToFileURL(join(root, 'js/checks.js')).href)
}

it('tells an unsupported read from one the database decides in TypeScript', async () => {
  const generated = evaluating(await typescriptChecks())
  const evaluate = (row: object) =>
    Object.fromEntries(
      (
        generated.evaluatePublicKindsChecks(arraysOf(row)) as {
          constraint: string
          result: unknown
        }[]
      ).map((item) => [item.constraint, item.result]),
    )
  expect(evaluate({ codes: ['ab'], moods: ['calm'], n: 1 })).toEqual({
    codes_present: unsupported,
    moods_present: passed,
    n_positive: passed,
  })
  expect(evaluate({ codes: null })).toEqual({
    codes_present: { ok: true, value: null },
    moods_present: database,
    n_positive: database,
  })
  // A text forced past the enum's type is no value of it, in an array as alone.
  expect(() => evaluate({ codes: null, moods: ['calm', 'sad'] })).toThrow(TypeError)
}, 240_000)

// The TypeScript reasons and waits are Rust's for the same causes, and a check's failure type
// has both states, with the runtime's SQL error, while an expression's has neither.
it('says why a check is undecided and what it waits on as Rust does, in TypeScript', async () => {
  const generated = evaluating(
    await typescriptChecks(
      { serverEncoding: 'UTF8' },
      `import type { CheckFailure } from './checks.js'
import { SqlError, type ExpressionError } from '@pgsid/runtime/queryable'
const failures: CheckFailure[] = [
  new SqlError('22012', 'division by zero'),
  { kind: 'database', message: 'The value depends on the database or the session.', waits: ['extraFloatDigits'] },
  { kind: 'unsupported', message: 'The evaluator does not implement the behaviour the value needs.' },
]
declare const failure: CheckFailure
// @ts-expect-error a check's failure may be a state no expression function returns
export const converted: ExpressionError = failure
void failures
`,
    ),
  )
  const results = (name: string, row: object) =>
    Object.fromEntries(
      (generated[name](row) as { constraint: string; result: unknown }[]).map((item) => [
        item.constraint,
        item.result,
      ]),
    )
  expect(results('evaluatePublicKindsChecks', { moods: arrayOf(['calm']) }).n_positive).toEqual({
    ok: false,
    error: omitted,
  })
  expect(results('evaluatePublicThirdsChecks', { n: 3 })).toEqual({
    planned_third: { ok: false, error: thirdDigits },
    row_third: { ok: false, error: thirdDigits },
  })
  const database = (message: string) => ({
    ok: false,
    error: { kind: 'database', waits: [], message },
  })
  const labels = { listing: '["=r/4294967295"]', keying: '{"entry": "=r/4294967295"}' }
  expect(
    results('evaluatePublicGrantsChecks', { grantee: 0, grantor: 4294967295, ...labels }),
  ).toEqual({ listed: database(grantReasons.listed), keyed: database(grantReasons.keyed) })
  expect(results('evaluatePublicGrantsChecks', { grantee: 0, ...labels })).toEqual({
    listed: database(grantReasons.omitted),
    keyed: database(grantReasons.omitted),
  })
}, 240_000)

// Text another type's input reads is validated as any text sent is, so a NUL byte is the server's
// refusal where the session's encodings are declared, and the database's to decide where not.
it('refuses a NUL in text another type reads as the server does in TypeScript', async () => {
  await expect(
    pg.query('INSERT INTO notes (x) VALUES ($1)', ['a' + String.fromCharCode(0) + 'b']),
  ).rejects.toMatchObject({ code: '22021' })
  const { refcursor } = await publicSystemConstructors()
  const row = { x: refcursor('a' + String.fromCharCode(0) + 'b') }
  const declared = evaluating(
    await typescriptChecks({ clientEncoding: 'UTF8', serverEncoding: 'UTF8' }),
  )
  expect(
    (declared.evaluatePublicNotesChecks(row) as { result: unknown }[]).map((item) => item.result),
  ).toEqual([{ ok: false, error: expect.objectContaining({ kind: 'sql', code: '22021' }) }])
  const undeclared = evaluating(await typescriptChecks())
  expect(
    (undeclared.evaluatePublicNotesChecks(row) as { result: unknown }[]).map((item) => item.result),
  ).toEqual([database])
}, 240_000)

// A polygon without points is a value Go's type holds, and none of TypeScript's: its constructor
// refuses one.
it('takes no value a constructor would refuse, in TypeScript', async () => {
  const generated = await typescriptChecks()
  expect(() => generated.evaluatePublicShapesChecks({ area: { points: [] } })).toThrow(TypeError)
  expect(() => generated.validatePublicShapesChecks({ area: { points: [] } })).toThrow(TypeError)
  expect(generated.evaluatePublicShapesChecks({})).toMatchObject({ ok: true })
}, 240_000)

it('tells an unsupported read from one the database decides in Go', async () => {
  const root = await temporary('pgsid-undecided-kinds-go-')
  // The second schema declares the server encoding the Rust and TypeScript reasons are given under.
  for (const [directory, settings] of [
    ['schema', {}],
    ['utf8/schema', { serverEncoding: 'UTF8' }],
  ] as const) {
    const go = renderGoSchemaArtifactsUnder(settings)(
      catalog,
      parseConfigString(
        'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    go:\n      schema: { outDir: schema }\n',
      ),
      {},
      join(root, directory),
      `kinds/${directory}`,
    )
    expect(go.diagnostics).toEqual([unmade])
    for (const artifact of go.artifacts) {
      await mkdir(dirname(artifact.path), { recursive: true })
      await writeFile(artifact.path, artifact.content)
    }
  }
  await writeGoModule(root, 'kinds')
  await writeFile(
    join(root, 'schema/public/kinds_test.go'),
    `package public

import (
	"errors"
	"fmt"
	"testing"

	"example.com/pgsidtest"
	pgsid "github.com/racinette/pgsid/go"
)

${goElements}
// Each check's result as certain, unsupported or the database's, told by the failure's own type.
func kinds(t *testing.T, input PublicKindsCheckInput) map[string]string {
	results, err := EvaluatePublicKindsChecks(input)
	if err != nil {
		t.Fatal(err)
	}
	kinds := map[string]string{}
	for _, result := range results {
		_, failure := result.Result()
		switch failure.(type) {
		case nil, *pgsid.SQLError:
			kinds[result.Constraint()] = "certain"
		case *pgsid.Unsupported:
			kinds[result.Constraint()] = "unsupported"
		case *pgsid.UndecidedDatabase:
			kinds[result.Constraint()] = "database"
		default:
			t.Fatalf("%s: a failure of no known kind: %T", result.Constraint(), failure)
		}
	}
	return kinds
}

func TestKinds(t *testing.T) {
	one := int32(1)
	given := kinds(t, PublicKindsCheckInput{Codes: pgsid.KnownCheckValue(elements([]Code{pgsidtest.SentText[Code]("ab")})), Moods: pgsid.KnownCheckValue(elements([]Mood{MoodCalm})), N: pgsid.KnownCheckValue(one)})
	// An element of a domain is read as a value of the type beneath.
	if given["codes_present"] != "certain" || given["moods_present"] != "certain" || given["n_positive"] != "certain" {
		t.Errorf("given: %v", given)
	}
	omitted := kinds(t, PublicKindsCheckInput{Moods: pgsid.KnownCheckValue(elements([]Mood{MoodCalm}))})
	if omitted["moods_present"] != "certain" || omitted["n_positive"] != "database" {
		t.Errorf("omitted column: %v", omitted)
	}
	// The zero value of an enum is no label and makes no array, and what is no label is not read.
	if _, err := pgsid.NewArray1([]pgsid.Null[Mood]{{Valid: true}}); fmt.Sprint(err) != "pgsid: the zero value of public.mood is none of its labels" {
		t.Errorf("zero value: %v", err)
	}
	var refused *pgsid.SQLError
	if _, err := ParseMood("sad"); !errors.As(err, &refused) || refused.SQLState() != "22P02" || refused.Message() != \`invalid input value for enum mood: "sad"\` {
		t.Errorf("unlisted label: %v", err)
	}
}

// A decided check's failure is an untyped nil, so it compares equal to nil as an error too.
func TestDecidedFailureIsNil(t *testing.T) {
	one := int32(1)
	results, err := EvaluatePublicKindsChecks(PublicKindsCheckInput{N: pgsid.KnownCheckValue(one)})
	if err != nil {
		t.Fatal(err)
	}
	for _, result := range results {
		if result.Constraint() != "n_positive" {
			continue
		}
		value, failure := result.Result()
		var asError error = failure
		if failure != nil || asError != nil || !value.Valid || !value.V {
			t.Fatalf("n_positive: %+v %#v", value, failure)
		}
		return
	}
	t.Fatal("no n_positive check")
}

// The zero value of an input is an omitted one.
func TestZeroInputIsOmitted(t *testing.T) {
	results, err := EvaluatePublicKindsChecks(PublicKindsCheckInput{N: pgsid.CheckValue[int32]{}})
	if err != nil {
		t.Fatal(err)
	}
	for _, result := range results {
		var database *pgsid.UndecidedDatabase
		if _, failure := result.Result(); result.Constraint() == "n_positive" && (!errors.As(failure, &database) || database.Reason() != "The check reads the omitted input n.") {
			t.Fatalf("n_positive: %v", failure)
		}
	}
}

// A value its Go type allows but the server cannot read fails the whole evaluation with a
// conversion error whose cause names the input, while an empty polygon (which pgx sends and
// PostgreSQL rejects with 22P03) reports that SQL error on the check.
func TestMalformedInput(t *testing.T) {
	span := MustNewKeyspan(pgsid.Inclusive[[]byte](nil), pgsid.Unbounded[[]byte]())
	results, err := EvaluatePublicSpansChecks(PublicSpansCheckInput{Span: pgsid.KnownCheckValue(span)})
	var conversion *pgsid.ConversionError
	var input *pgsid.CheckInputError
	if results != nil || !errors.As(err, &conversion) || !errors.As(err, &input) || input.Input != "span" {
		t.Fatalf("bound of nothing: %v %#v", results, err)
	}
	if err.Error() != "CHECK input span holds a malformed value" || errors.Unwrap(conversion) != error(input) {
		t.Fatalf("bound of nothing: %q", err.Error())
	}
	if _, err := EvaluatePublicSpansChecks(PublicSpansCheckInput{}); err != nil {
		t.Fatalf("an omitted range: %v", err)
	}
	// A domain makes no value of it.
	if _, err := NewWide(pgsid.Settings{}, span); !errors.As(err, &conversion) || !errors.As(err, &input) || input.Input != "value" {
		t.Fatalf("domain bound of nothing: %v", err)
	}
	polygonResults, err := EvaluatePublicShapesChecks(PublicShapesCheckInput{Area: pgsid.KnownCheckValue(pgsid.Polygon{})})
	if err != nil || len(polygonResults) != 1 {
		t.Fatalf("empty polygon: %v %#v", polygonResults, err)
	}
	var sqlErr *pgsid.SQLError
	if _, failure := polygonResults[0].Result(); !errors.As(failure, &sqlErr) || sqlErr.SQLState() != "22P03" {
		t.Fatalf("empty polygon result: %#v", failure)
	}
	if _, err := EvaluatePublicShapesChecks(PublicShapesCheckInput{}); err != nil {
		t.Fatalf("an omitted polygon: %v", err)
	}
}
`,
  )
  // The reasons and waits are the ones TypeScript and Rust give for the same causes.
  await writeFile(
    join(root, 'utf8/schema/public/reasons_test.go'),
    `package public

import (
	"errors"
	"reflect"
	"testing"

	pgsid "github.com/racinette/pgsid/go"
)

${goElements}
func reasons(t *testing.T, evaluate func() ([]pgsid.CheckEvaluation, error)) map[string][2]any {
	t.Helper()
	results, err := evaluate()
	if err != nil {
		t.Fatal(err)
	}
	out := map[string][2]any{}
	for _, result := range results {
		var database *pgsid.UndecidedDatabase
		if _, failure := result.Result(); errors.As(failure, &database) {
			out[result.Constraint()] = [2]any{database.Reason(), database.Waits()}
		}
	}
	return out
}

func TestReasons(t *testing.T) {
	calm := pgsid.KnownCheckValue(elements([]Mood{MoodCalm}))
	omitted := func() ([]pgsid.CheckEvaluation, error) { return EvaluatePublicKindsChecks(PublicKindsCheckInput{Moods: calm}) }
	if got := reasons(t, omitted)["n_positive"]; got[0] != ${JSON.stringify(omitted.message)} || len(got[1].([]string)) != 0 {
		t.Errorf("omitted n: %v", got)
	}
	three := int32(3)
	got := reasons(t, func() ([]pgsid.CheckEvaluation, error) { return EvaluatePublicThirdsChecks(PublicThirdsCheckInput{N: pgsid.KnownCheckValue(three)}) })
	want := [2]any{${JSON.stringify(thirdDigits.message)}, []string{${thirdDigits.waits.map((wait) => JSON.stringify(wait)).join(', ')}}}
	for _, name := range []string{"planned_third", "row_third"} {
		if !reflect.DeepEqual(got[name], want) {
			t.Errorf("%s: %v", name, got[name])
		}
	}
}

func TestGrantReasons(t *testing.T) {
	grantee, grantor := pgsid.NewOID(0), pgsid.NewOID(4294967295)
	listing, keying := ${JSON.stringify(JSON.stringify(['=r/4294967295']))}, ${JSON.stringify(JSON.stringify({ entry: '=r/4294967295' }))}
	input := PublicGrantsCheckInput{Grantee: pgsid.KnownCheckValue(grantee), Grantor: pgsid.KnownCheckValue(grantor), Listing: pgsid.KnownCheckValue(listing), Keying: pgsid.KnownCheckValue(keying)}
	given := reasons(t, func() ([]pgsid.CheckEvaluation, error) { return EvaluatePublicGrantsChecks(input) })
	want := map[string][2]any{"listed": {${JSON.stringify(grantReasons.listed)}, []string(nil)}, "keyed": {${JSON.stringify(grantReasons.keyed)}, []string(nil)}}
	if !reflect.DeepEqual(given, want) {
		t.Errorf("given: %v", given)
	}
	input.Grantor = pgsid.CheckValue[pgsid.OID]{}
	omitted := reasons(t, func() ([]pgsid.CheckEvaluation, error) { return EvaluatePublicGrantsChecks(input) })
	want = map[string][2]any{"listed": {${JSON.stringify(grantReasons.omitted)}, []string(nil)}, "keyed": {${JSON.stringify(grantReasons.omitted)}, []string(nil)}}
	if !reflect.DeepEqual(omitted, want) {
		t.Errorf("omitted grantor: %v", omitted)
	}
}
`,
  )
  await run('go', ['test', '-p', '1', './...'], { cwd: root }).catch(
    (error: { stdout?: string; stderr?: string }) => {
      throw new Error(`${error.stdout}${error.stderr}`)
    },
  )
}, 240_000)

// A check's result as each target's program shows it.
type ShownResult = {
  ok: boolean
  value?: boolean | null
  error?: { kind: string; code?: string; waits?: readonly string[]; message: string }
}
const shownResult = (result: ShownResult): string =>
  result.ok
    ? result.value === null
      ? 'None'
      : `Some(${result.value})`
    : result.error!.kind === 'sql'
      ? `error ${result.error!.code}`
      : result.error!.kind === 'database'
        ? `database ${JSON.stringify(result.error!.waits)} ${result.error!.message}`
        : `unsupported ${result.error!.message}`

const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const cargoAvailable = spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status === 0

// A domain's check of a call no target answers for leaves it without a constructor, which is reported.
const unmade = expect.objectContaining({
  code: 'unchecked-domain',
  severity: 'info',
  message: expect.stringContaining(
    'Domain public.code has no constructor, since its check "code_words"',
  ),
})
const unmadeCode = (target: 'go' | 'rust') =>
  expect.objectContaining({ target, diagnostic: unmade })

// Each check's result: its value, or undecided for the database, with what it waits on and why,
// or unsupported, with why.
const main = `mod db;

use db::pgsid::*;
use db::public::*;
${rustDecoded}
fn show(evaluations: Vec<CheckEvaluation>) {
    for evaluation in evaluations {
        let shown = match evaluation.result {
            Ok(value) => format!("{value:?}"),
            Err(CheckFailure::Sql(error)) => format!("error {}", error.code()),
            Err(CheckFailure::Database { waits, reason }) => format!("database {waits:?} {reason}"),
            Err(CheckFailure::Unsupported { reason }) => format!("unsupported {reason}"),
        };
        println!("{} {}", evaluation.constraint, shown);
    }
}

// Each check's owner beside its constraint and result, in the order evaluated.
fn show_owned(evaluations: Vec<CheckEvaluation>) {
    for evaluation in evaluations {
        let shown = match evaluation.result {
            Ok(value) => format!("{value:?}"),
            Err(CheckFailure::Sql(error)) => format!("error {}", error.code()),
            Err(CheckFailure::Database { waits, reason }) => format!("database {waits:?} {reason}"),
            Err(CheckFailure::Unsupported { reason }) => format!("unsupported {reason}"),
        };
        println!("{} {} {}", evaluation.owner, evaluation.constraint, shown);
    }
}

fn main() {
    show_owned(
        SizedCheckInput {
            a: CheckValue::Value(sent_integer(7)),
            b: CheckValue::Value(Small::new(3).unwrap()),
            c: CheckValue::Omitted,
        }
        .evaluate(),
    );
    show(
        KindsCheckInput {
            codes: CheckValue::Value(PgArray::text(&::pgsid::Settings { server_encoding: Some(::pgsid::ServerEncoding::Utf8), ..Default::default() }, vec![Some(sent_text::<Code>("ab"))]).unwrap()),
            moods: CheckValue::Value(PgArray::new(vec![Some(Mood::Calm)]).unwrap()),
            n: CheckValue::Omitted,
        }
        .evaluate(),
    );
    show(ThirdsCheckInput { n: CheckValue::Value(3) }.evaluate());
    for grantor in [CheckValue::Value(::pgsid::Oid::new(4294967295)), CheckValue::Omitted] {
        show(
            GrantsCheckInput {
                grantee: CheckValue::Value(::pgsid::Oid::new(0)),
                grantor,
                listing: CheckValue::Value(r#"["=r/4294967295"]"#.to_owned()),
                keying: CheckValue::Value(r#"{"entry": "=r/4294967295"}"#.to_owned()),
            }
            .evaluate(),
        );
    }
}
`

it.skipIf(!cargoAvailable)(
  'tells an unsupported read from one the database decides in Rust, with what it waits on',
  async () => {
    const root = await temporary('pgsid-undecided-kinds-rust-')
    await writeRustCrate(root, 'pgsid-undecided-kinds')
    await writeFile(join(root, 'schema.sql'), schema)
    await writeFile(
      join(root, 'pgsid.yaml'),
      'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    rust:\n      schema: { outDir: src/db }\n',
    )
    const built = await buildProject({ baseDirectory: root, settings: { serverEncoding: 'UTF8' } })
    expect(built.state.diagnostics).toEqual([unmadeCode('rust')])
    await writeFile(join(root, 'src', 'main.rs'), main)
    const result = await run(cargo, ['run', '--offline', '--quiet'], {
      cwd: root,
      env: { ...process.env, CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target') },
      timeout: 900_000,
      maxBuffer: 64 * 1024 * 1024,
    }).catch((error: { stdout?: string; stderr?: string }) => {
      throw new Error(`Rust run failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
    })
    // A table's list of results is the same in TypeScript: its domain columns' checks first, in
    // column order, a base domain's before its derived domain's, then the table's own.
    const typescript = await typescriptChecks({ serverEncoding: 'UTF8' })
    const sized = (
      typescript.evaluatePublicSizedChecks({ a: 7, b: 3 }) as {
        ok: true
        value: { owner: string; constraint: string; result: ShownResult }[]
      }
    ).value.map(({ owner, constraint, result }) => `${owner} ${constraint} ${shownResult(result)}`)
    expect(sized).toEqual([
      'public.small small_bound Some(true)',
      'public.tiny tiny_bound Some(false)',
      'public.small small_bound Some(true)',
      'public.sized b_above_a Some(false)',
      'public.sized c_positive database [] The check reads the omitted input c.',
    ])
    // A number's XPath text follows the session's extra_float_digits, which the project does not
    // declare, whether the server computes it while planning or for the row.
    expect(result.stdout.trim().split('\n')).toEqual([
      ...sized,
      // An element of a domain is read as a value of the type beneath.
      'codes_present Some(true)',
      'moods_present Some(true)',
      `n_positive database [] ${omitted.message}`,
      `planned_third database ${JSON.stringify(thirdDigits.waits)} ${thirdDigits.message}`,
      `row_third database ${JSON.stringify(thirdDigits.waits)} ${thirdDigits.message}`,
      `keyed database [] ${grantReasons.keyed}`,
      `listed database [] ${grantReasons.listed}`,
      `keyed database [] ${grantReasons.omitted}`,
      `listed database [] ${grantReasons.omitted}`,
    ])
  },
  1_000_000,
)

// Rows of a table with two domain columns over one base domain, one of them through a domain
// between, a text domain, whose column a table's check reads too, and an array of a domain. Each
// is written in the three targets, with the list every one of them gives.
const measured = [
  {
    row: { a: 7, label: 'x', marks: [1], b: 3, c: 5 },
    listed: [
      'public.small small_bound Some(true)',
      'public.tiny tiny_bound Some(false)',
      'public.tag tag_long Some(false)',
      'public.tag tag_some Some(true)',
      'public.small small_bound Some(true)',
      'public.measured b_above_a Some(false)',
      'public.measured c_positive Some(true)',
      'public.measured label_known Some(true)',
      'public.measured marks_present Some(true)',
    ],
  },
  {
    row: { a: null, label: null, marks: null, b: 12, c: -1 },
    listed: [
      'public.small small_bound None',
      'public.tiny tiny_bound None',
      'public.tag tag_long None',
      'public.tag tag_some None',
      'public.small small_bound Some(false)',
      'public.measured b_above_a None',
      'public.measured c_positive Some(false)',
      'public.measured label_known None',
      'public.measured marks_present None',
    ],
  },
  // A text its type refuses, and an element its domain does: each check reading the column has the
  // server's error, at the column's place.
  {
    row: { a: 4, label: 'long', marks: [1, 12] },
    listed: [
      'public.small small_bound Some(true)',
      'public.tiny tiny_bound Some(true)',
      'public.tag tag_long error 22001',
      'public.tag tag_some error 22001',
      'public.measured label_known error 22001',
      'public.measured marks_present error 23514',
      'public.small small_bound database [] The check reads the omitted input value.',
      'public.measured b_above_a database [] The check reads the omitted input b.',
      'public.measured c_positive database [] The check reads the omitted input c.',
    ],
  },
  {
    row: { label: '', marks: [], b: 4, c: null },
    listed: [
      'public.small small_bound database [] The check reads the omitted input value.',
      'public.tiny tiny_bound database [] The check reads the omitted input value.',
      'public.tag tag_long Some(false)',
      'public.tag tag_some Some(false)',
      'public.small small_bound Some(true)',
      'public.measured b_above_a database [] The check reads the omitted input a.',
      'public.measured c_positive None',
      'public.measured label_known Some(true)',
      'public.measured marks_present Some(false)',
    ],
  },
] as const
type Measured = {
  readonly a?: number | null
  readonly label?: string | null
  readonly marks?: readonly number[] | null
  readonly b?: number | null
  readonly c?: number | null
}

const measuredRust = (rows: readonly Measured[]): string => {
  const given = <T>(value: T | null | undefined, made: (value: T) => string): string =>
    value === undefined
      ? 'CheckValue::Omitted'
      : value === null
        ? 'CheckValue::Null'
        : `CheckValue::Value(${made(value)})`
  const calls = rows.map(
    ({ a, label, marks, b, c }) => `    show(MeasuredCheckInput {
        a: ${given(a, (value) => `sent_integer(${value})`)},
        label: ${given(label, (value) => `sent_text(${JSON.stringify(value)})`)},
        marks: ${given(marks, (value) => `PgArray::new(vec![${value.map((mark) => `Some(sent_integer::<Small>(${mark}))`).join(', ')}]).unwrap()`)},
        b: ${given(b, (value) => `sent_integer(${value})`)},
        c: ${given(c, String)},
    }.evaluate());
    println!();`,
  )
  const shown = main.slice(main.indexOf('// Each check'), main.indexOf('fn main()'))
  const owned = shown.slice(shown.indexOf('fn show_owned')).replace('show_owned', 'show')
  return `mod db;

use db::pgsid::*;
use db::public::*;

${rustDecoded}
${owned}
fn main() {
${calls.join('\n')}
}
`
}

const measuredGo = (rows: readonly Measured[]): string => {
  // A value of the domain past its constructor, which refuses some of them.
  const sent = (domain: string) => (value: number) =>
    `pgsidtest.SentInteger[public.${domain}](${value})`
  const given = <T>(
    name: string,
    value: T | null | undefined,
    type: string,
    made: (value: T) => string,
  ): string[] =>
    value === undefined
      ? []
      : value === null
        ? [`${name}: pgsid.NullCheckValue[${type}]()`]
        : [`${name}: pgsid.KnownCheckValue[${type}](${made(value)})`]
  const inputs = rows.map(({ a, label, marks, b, c }) => {
    const fields = [
      ...given('A', a, 'public.Tiny', sent('Tiny')),
      ...given(
        'Label',
        label,
        'public.Tag',
        (value) => `pgsidtest.SentText[public.Tag](${JSON.stringify(value)})`,
      ),
      ...given(
        'Marks',
        marks,
        'pgsid.Array1[public.Small]',
        (value) =>
          `pgsid.MustNewArray1([]pgsid.Null[public.Small]{${value.map((mark) => `{V: ${sent('Small')(mark)}, Valid: true}`).join(', ')}})`,
      ),
      ...given('B', b, 'public.Small', sent('Small')),
      ...given('C', c, 'int32', String),
    ]
    return `public.PublicMeasuredCheckInput{${fields.join(', ')}}`
  })
  return `package main

import (
	"encoding/json"
	"fmt"

	"example.com/pgsidtest"
	pgsid "github.com/racinette/pgsid/go"
	"measured/schema/public"
)

func show(evaluations []pgsid.CheckEvaluation, err error) {
	if err != nil {
		panic(err)
	}
	for _, evaluation := range evaluations {
		value, failure := evaluation.Result()
		shown := "None"
		if value.Valid {
			shown = fmt.Sprintf("Some(%t)", value.V)
		}
		switch failure := failure.(type) {
		case *pgsid.SQLError:
			shown = "error " + failure.SQLState()
		case *pgsid.UndecidedDatabase:
			waits, _ := json.Marshal(append([]string{}, failure.Waits()...))
			shown = "database " + string(waits) + " " + failure.Reason()
		case *pgsid.Unsupported:
			shown = "unsupported " + failure.Reason()
		}
		fmt.Println(evaluation.Owner(), evaluation.Constraint(), shown)
	}
	fmt.Println()
}

func main() {
	rows := []public.PublicMeasuredCheckInput{
${inputs.map((input) => `		${input},`).join('\n')}
	}
	for _, row := range rows {
		show(public.EvaluatePublicMeasuredChecks(row))
	}
	for _, row := range rows {
		show(public.EvaluatePublicMeasuredConstraints(row))
	}
}
`
}

it.skipIf(!cargoAvailable)(
  "lists a table's checks after its domain columns', the same in every target",
  async () => {
    const root = await temporary('pgsid-measured-')
    await writeRustCrate(root, 'pgsid-measured')
    await writeGoModule(root, 'measured')
    await writeFile(join(root, 'schema.sql'), schema)
    await writeFile(
      join(root, 'pgsid.yaml'),
      'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    rust:\n      schema: { outDir: src/db }\n    go:\n      schema: { outDir: schema }\n',
    )
    const built = await buildProject({ baseDirectory: root, settings: { serverEncoding: 'UTF8' } })
    expect(built.state.diagnostics).toEqual([unmadeCode('go'), unmadeCode('rust')])
    const rows = measured.map(({ row }) => row)
    await writeFile(join(root, 'src', 'main.rs'), measuredRust(rows))
    await mkdir(join(root, 'show'))
    await writeFile(join(root, 'show/main.go'), measuredGo(rows))
    const lists = async (command: string, args: readonly string[], env = {}) =>
      (
        await run(command, args, {
          cwd: root,
          env: { ...process.env, ...env },
          timeout: 900_000,
          maxBuffer: 64 * 1024 * 1024,
        })
      ).stdout
        .split('\n\n')
        .slice(0, -1)
        .map((list) => list.split('\n'))
    const generated = await typescriptChecks({ serverEncoding: 'UTF8' })
    const typescript = (evaluate: string) =>
      rows.map((row) =>
        (
          evaluated(generated[evaluate](arraysOf(row))) as {
            owner: string
            constraint: string
            result: ShownResult
          }[]
        ).map(({ owner, constraint, result }) => `${owner} ${constraint} ${shownResult(result)}`),
      )
    const expected = measured.map(({ listed }) => listed)
    expect(typescript('evaluatePublicMeasuredChecks')).toEqual(expected)
    // With the NOT NULL constraints among them, whose results only these two targets list.
    const constraints = typescript('evaluatePublicMeasuredConstraints')
    expect(constraints.map((list) => list.filter((item) => item.includes('not_null')))).toEqual([
      ['public.measured measured_c_not_null Some(true)'],
      ['public.measured measured_c_not_null Some(true)'],
      [
        'public.measured measured_c_not_null database [] The value of c is left to the database, which may hold NULL.',
      ],
      ['public.measured measured_c_not_null error 23502'],
    ])
    // An element of a domain is one its constructor or the server made, which Go and Rust check no more.
    const made = (list: readonly string[]) => {
      const refused = 'public.measured marks_present error 23514'
      return list.some((item) => item === refused)
        ? [...list.filter((item) => item !== refused), 'public.measured marks_present Some(true)']
        : list
    }
    expect(await lists('go', ['run', './show'])).toEqual([...expected, ...constraints].map(made))
    expect(
      await lists(cargo, ['run', '--offline', '--quiet'], {
        CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target'),
      }),
    ).toEqual(expected.map(made))
  },
  1_000_000,
)
