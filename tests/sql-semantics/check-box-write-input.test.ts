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

describe('raw box query parameters and portable CHECK inputs', () => {
  it('compiles box writes, preserves database validation and retains checks on explicit box payloads', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-box-write-input-'))
    roots.push(root)
    await mkdir(join(root, 'queries'))
    await writeFile(
      join(root, 'schema.sql'),
      'CREATE DOMAIN imported_edge AS box; CREATE DOMAIN nested_edge AS imported_edge; CREATE TABLE box_writes(position box,domain_position nested_edge,expected bytea,CONSTRAINT position_wire CHECK(box_send(position)=expected),CONSTRAINT domain_position_wire CHECK(box_send(domain_position)=expected));\n',
    )
    await writeFile(
      join(root, 'queries/boxs.sql'),
      '-- name: InsertPosition :exec\nINSERT INTO box_writes(position,domain_position,expected) VALUES (@position,@domain_position,@expected);\n',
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
      join(root, 'generated/queries/boxs/box_input_test.go'),
      `package boxs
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
type recordingBoxDB struct {
 pgsidpgx.DBTX
 arguments []any
 calls int
 failure error
}
func (db *recordingBoxDB) Exec(ctx context.Context, sql string, arguments ...any) (pgconn.CommandTag,error) {
 db.calls++
 db.arguments=arguments
 return pgconn.NewCommandTag("INSERT 0 1"),db.failure
}
func TestRawParametersReachDatabase(t *testing.T) {
 db:=&recordingBoxDB{}
 queries:=New(db)
 position:=values.NewBox(values.NewPoint(3,4),values.Point{})
 domainPosition:=schema.NewNestedEdge(position)
 wire:=[]byte{0x40,0x08,0,0,0,0,0,0,0x40,0x10,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0}
 params:=InsertPositionParams{Position:values.NullFromPtr(&position),DomainPosition:values.NullFromPtr(&domainPosition),Expected:values.NullFromPtr(&wire)}
 if err:=queries.InsertPosition(context.Background(),params);err!=nil {t.Fatal(err)}
 if db.calls!=1 || len(db.arguments)!=3 || !same(db.arguments[0], params.Position) || !same(db.arguments[1], params.DomainPosition) || !same(db.arguments[2], params.Expected) {t.Fatal("raw parameters changed before database execution")}
 db.failure=errors.New("database CHECK rejection")
 if err:=queries.InsertPosition(context.Background(),params);!errors.Is(err,db.failure) {t.Fatal("database rejection was not preserved",err)}
}
func TestPublicValuesStillValidate(t *testing.T) {
 wire:=[]byte{0x40,0x08,0,0,0,0,0,0,0x40,0x10,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0}
 position:=values.NewBox(values.NewPoint(3,4),values.Point{})
 domainPosition:=schema.NewNestedEdge(position)
 input:=pgsidcheck.PublicBoxWritesCheckInput{Position:values.KnownCheckValue(position),DomainPosition:values.KnownCheckValue(domainPosition),Expected:values.KnownCheckValue(wire)}
 if err:=pgsidcheck.ValidatePublicBoxWritesChecks(input);err!=nil {t.Fatal(err)}
 wrong:=[]byte{0}
 input.Expected=values.KnownCheckValue(wrong)
 if err:=pgsidcheck.ValidatePublicBoxWritesChecks(input);err==nil {t.Fatal("public box CHECK did not reject wrong wire bytes")}
 swapped:=values.NewBox(values.Point{},values.NewPoint(3,4))
 input.Expected=values.KnownCheckValue(wire)
 input.Position=values.KnownCheckValue(swapped)
 if err:=pgsidcheck.ValidatePublicBoxWritesChecks(input);err!=nil {t.Fatal("box with swapped corners lost its canonical wire form",err)}
}
`,
    )
    await writeFile(
      join(root, 'generated/queries/internal/pgsidcheck/check_results_test.go'),
      goCheckResultHelpers('pgsidcheck'),
    )
    await writeFile(
      join(root, 'generated/queries/internal/pgsidcheck/box_payload_test.go'),
      `package pgsidcheck
import (
 "testing"
 checkruntime "github.com/racinette/pgsid/go/checkruntime"
)
func TestStoredPayloadStillValidates(t *testing.T) {
 wire:=[]byte{0x40,0x08,0,0,0,0,0,0,0x40,0x10,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0}
 input:=publicBoxWritesCheckInput{
  Position:checkKnownValue(checkruntime.MakeBoxBits(0x4008000000000000,0x4010000000000000,0,0)),
  DomainPosition:checkKnownValue(checkruntime.MakeBoxBits(0x4008000000000000,0x4010000000000000,0,0)),
  Expected:checkKnownValue(wire),
 }
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicBoxWritesChecks(input) }});err!=nil {t.Fatal(err)}
 wrong:=[]byte{0}
 input.Expected=checkKnownValue(wrong)
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicBoxWritesChecks(input) }});err==nil {t.Fatal("portable box CHECK did not reject wrong wire bytes")}
 input.Expected=checkKnownValue(wire)
 input.Position.value.Value.WireKnown=false
 wireChecks:=0
 for _,check:=range func() []checkEvaluation {r, e := evaluatePublicBoxWritesChecks(input); if e != nil {return nil}; return r}() {
  if check.Constraint()=="position_wire" {wireChecks++;if resultDecided(check) {t.Fatal("unavailable box wire precision was treated as known")}}
 }
 if wireChecks!=1 {t.Fatal("missing box wire constraint")}
 input.Position.value.Value.WireKnown=true
 input.Position.value.Value.HighX=0
 input.Position.value.Value.LowX=0x4008000000000000
 wireChecks=0
 for _,check:=range func() []checkEvaluation {r, e := evaluatePublicBoxWritesChecks(input); if e != nil {panic(e)}; return r}() {
  if check.Constraint()=="position_wire" {wireChecks++;if resultKind(check)!="value" || !resultValid(check) || resultTrue(check) {t.Fatal("stored noncanonical box did not produce its definite wire comparison")}}
 }
 if wireChecks!=1 {t.Fatal("missing box wire constraint")}


}
`,
    )
    await writeGoEvaluatorFor(
      built,
      join(root, 'generated/queries/internal/pgsidcheck/box_payload_test.go'),
    )
    await run('go', ['test', '-mod=mod', '-p', '1', './...'], { cwd: root }).catch(
      (error: { stdout: string; stderr: string }) => {
        throw new Error(error.stdout + error.stderr, { cause: error })
      },
    )
  }, 300_000)
})
