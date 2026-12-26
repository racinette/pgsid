import { afterEach, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { buildProject } from '../support/declared-settings.js'
import { writeGoEvaluatorFor } from '../support/go-evaluator.js'
import { goCheckResultHelpers } from '../support/go-check-results.js'
import { writeGoModule } from '../support/go-module.js'

const run = promisify(execFile)
const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('raw line query parameters and portable CHECK inputs', () => {
  it('compiles line writes, preserves database validation and retains checks on explicit line payloads', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-line-write-input-'))
    roots.push(root)
    await mkdir(join(root, 'queries'))
    await writeFile(
      join(root, 'schema.sql'),
      'CREATE DOMAIN imported_axis AS line; CREATE DOMAIN nested_axis AS imported_axis; CREATE TABLE line_writes(position line,domain_position nested_axis,expected bytea,CONSTRAINT position_wire CHECK(line_send(position)=expected),CONSTRAINT domain_position_wire CHECK(line_send(domain_position)=expected));\n',
    )
    await writeFile(
      join(root, 'queries/lines.sql'),
      '-- name: InsertPosition :exec\nINSERT INTO line_writes(position,domain_position,expected) VALUES (@position,@domain_position,@expected);\n',
    )
    await writeFile(
      join(root, 'pgsid.yaml'),
      `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    go:
      schema: { outDir: generated/schema }
      queries:
        out:
          queries: generated/queries
`,
    )
    await writeGoModule(root, 'example.com/pgsid-fixture')
    await writeFile(
      join(root, 'go.sum'),
      await readFile('tests/fixtures/codegen/project/go.sum', 'utf8'),
    )
    const built = await buildProject({ baseDirectory: root })
    expect(built.state.diagnostics).toEqual([])
    await writeFile(
      join(root, 'generated/queries/lines/line_input_test.go'),
      `package lines
import (
 "reflect"
 "context"
 "errors"
 "testing"
 pgsidpgx "example.com/pgsid-fixture/generated/queries/pgsid/pgx"
 pgsidcheck "example.com/pgsid-fixture/generated/queries/internal/pgsidcheck"
 schema "example.com/pgsid-fixture/generated/schema/public"
 values "github.com/racinette/pgsid/go"
 "github.com/jackc/pgx/v5/pgconn"
)

// Whether an argument sent is the parameter given, which a nullable one is sent through the helpers.
func same(sent any, param any) bool {
	if nullable, ok := param.(interface {
		SQLValue() any
		SQLValid() bool
		SQLUnderlying() any
	}); ok {
		return reflect.DeepEqual(sent, pgsidpgx.Value(nullable)) || reflect.DeepEqual(sent, pgsidpgx.JSONValue(nullable))
	}
	return reflect.DeepEqual(sent, param)
}
type recordingLineDB struct {
 pgsidpgx.DBTX
 arguments []any
 calls int
 failure error
}
func (db *recordingLineDB) Exec(ctx context.Context, sql string, arguments ...any) (pgconn.CommandTag,error) {
 db.calls++
 db.arguments=arguments
 return pgconn.NewCommandTag("INSERT 0 1"),db.failure
}
func TestRawParametersReachDatabase(t *testing.T) {
 db:=&recordingLineDB{}
 queries:=New(db)
 position:=values.MustNewLine(1,-1,0)
 domainPosition:=schema.NewNestedAxis(position)
 wire:=[]byte{0x3f,0xf0,0,0,0,0,0,0,0xbf,0xf0,0,0,0,0,0,0,0,0,0,0,0,0,0,0}
 params:=InsertPositionParams{Position:values.NullFromPtr(&position),DomainPosition:values.NullFromPtr(&domainPosition),Expected:values.NullFromPtr(&wire)}
 if err:=queries.InsertPosition(context.Background(),params);err!=nil {t.Fatal(err)}
 if db.calls!=1 || len(db.arguments)!=3 || !same(db.arguments[0], params.Position) || !same(db.arguments[1], params.DomainPosition) || !same(db.arguments[2], params.Expected) {t.Fatal("raw parameters changed before database execution")}
 db.failure=errors.New("database CHECK rejection")
 if err:=queries.InsertPosition(context.Background(),params);!errors.Is(err,db.failure) {t.Fatal("database rejection was not preserved",err)}
}
func TestPublicValuesStillValidate(t *testing.T) {
 wire:=[]byte{0x3f,0xf0,0,0,0,0,0,0,0xbf,0xf0,0,0,0,0,0,0,0,0,0,0,0,0,0,0}
 position:=values.MustNewLine(1,-1,0)
 domainPosition:=schema.NewNestedAxis(position)
 input:=pgsidcheck.PublicLineWritesCheckInput{Position:values.KnownCheckValue(position),DomainPosition:values.KnownCheckValue(domainPosition),Expected:values.KnownCheckValue(wire)}
 if err:=pgsidcheck.ValidatePublicLineWritesChecks(input);err!=nil {t.Fatal(err)}
 wrong:=[]byte{0}
 input.Expected=values.KnownCheckValue(wrong)
 if err:=pgsidcheck.ValidatePublicLineWritesChecks(input);err==nil {t.Fatal("public line CHECK did not reject wrong wire bytes")}
 degenerate:=values.Line{}
 input.Expected=values.KnownCheckValue(wire)
 input.Position=values.KnownCheckValue(degenerate)
 if err:=pgsidcheck.ValidatePublicLineWritesChecks(input);err==nil {t.Fatal("line with zero A and B was accepted")}
}
`,
    )
    await writeFile(
      join(root, 'generated/queries/internal/pgsidcheck/check_results_test.go'),
      goCheckResultHelpers('pgsidcheck'),
    )
    await writeFile(
      join(root, 'generated/queries/internal/pgsidcheck/line_payload_test.go'),
      `package pgsidcheck
import (
 "testing"
 checkruntime "github.com/racinette/pgsid/go/checkruntime"
)
func checksOf[T any](r T, e error) T {if e != nil {panic(e)};return r}
func checksOrNil[T any](r []T, e error) []T {if e != nil {return nil};return r}
func TestStoredPayloadStillValidates(t *testing.T) {
 wire:=[]byte{0x3f,0xf0,0,0,0,0,0,0,0xbf,0xf0,0,0,0,0,0,0,0,0,0,0,0,0,0,0}
 input:=publicLineWritesCheckInput{
  Position:checkKnownValue(checkruntime.MakeLineBits(0x3ff0000000000000,-4616189618054758400,0)),
  DomainPosition:checkKnownValue(checkruntime.MakeLineBits(0x3ff0000000000000,-4616189618054758400,0)),
  Expected:checkKnownValue(wire),
 }
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicLineWritesChecks(input) }});err!=nil {t.Fatal(err)}
 wrong:=[]byte{0}
 input.Expected=checkKnownValue(wrong)
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicLineWritesChecks(input) }});err==nil {t.Fatal("portable line CHECK did not reject wrong wire bytes")}
 input.Expected=checkKnownValue(wire)
 input.Position.value.Value.WireKnown=false
 wireChecks:=0
 for _,check:=range checksOrNil(evaluatePublicLineWritesChecks(input)) {
  if check.Constraint()=="position_wire" {wireChecks++;if resultDecided(check) {t.Fatal("unavailable line wire precision was treated as known")}}
 }
 if wireChecks!=1 {t.Fatal("missing line wire constraint")}
 wireChecks=0
 input.Position.value.Value.WireKnown=true
 input.Position.value.Value.A=0
 input.Position.value.Value.B=0
 for _,check:=range checksOrNil(evaluatePublicLineWritesChecks(input)) {
  if check.Constraint()=="position_wire" {wireChecks++;if resultDecided(check) {t.Fatal("invalid line coefficient pair was treated as a known payload")}}
 }
 if wireChecks!=1 {t.Fatal("missing line wire constraint")}
}
`,
    )
    await writeGoEvaluatorFor(
      built,
      join(root, 'generated/queries/internal/pgsidcheck/line_payload_test.go'),
    )
    await run('go', ['test', '-mod=mod', '-p', '1', './...'], { cwd: root }).catch(
      (error: { stdout: string; stderr: string }) => {
        throw new Error(error.stdout + error.stderr, { cause: error })
      },
    )
  }, 300_000)
})
