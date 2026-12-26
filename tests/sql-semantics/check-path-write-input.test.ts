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

describe('raw path query parameters and portable CHECK inputs', () => {
  it('compiles path writes, preserves database validation and retains checks on explicit path payloads', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-path-write-input-'))
    roots.push(root)
    await mkdir(join(root, 'queries'))
    await writeFile(
      join(root, 'schema.sql'),
      'CREATE DOMAIN imported_edge AS path; CREATE DOMAIN nested_edge AS imported_edge; CREATE TABLE path_writes(position path,domain_position nested_edge,expected bytea,CONSTRAINT position_wire CHECK(path_send(position)=expected),CONSTRAINT domain_position_wire CHECK(path_send(domain_position)=expected));\n',
    )
    await writeFile(
      join(root, 'queries/paths.sql'),
      '-- name: InsertPosition :exec\nINSERT INTO path_writes(position,domain_position,expected) VALUES (@position,@domain_position,@expected);\n',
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
      join(root, 'generated/queries/paths/path_input_test.go'),
      `package paths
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
type recordingPathDB struct {
 pgsidpgx.DBTX
 arguments []any
 calls int
 failure error
}
func (db *recordingPathDB) Exec(ctx context.Context, sql string, arguments ...any) (pgconn.CommandTag,error) {
 db.calls++
 db.arguments=arguments
 return pgconn.NewCommandTag("INSERT 0 1"),db.failure
}
func TestRawParametersReachDatabase(t *testing.T) {
 db:=&recordingPathDB{}
 queries:=New(db)
 position:=values.MustNewPath([]values.Point{{},values.NewPoint(3,4)},false)
 domainPosition:=schema.NewNestedEdge(position)
 wire:=[]byte{0,0,0,0,2,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0x40,0x08,0,0,0,0,0,0,0x40,0x10,0,0,0,0,0,0}
 params:=InsertPositionParams{Position:values.NullFromPtr(&position),DomainPosition:values.NullFromPtr(&domainPosition),Expected:values.NullFromPtr(&wire)}
 if err:=queries.InsertPosition(context.Background(),params);err!=nil {t.Fatal(err)}
 if db.calls!=1 || len(db.arguments)!=3 || !same(db.arguments[0], params.Position) || !same(db.arguments[1], params.DomainPosition) || !same(db.arguments[2], params.Expected) {t.Fatal("raw parameters changed before database execution")}
 db.failure=errors.New("database CHECK rejection")
 if err:=queries.InsertPosition(context.Background(),params);!errors.Is(err,db.failure) {t.Fatal("database rejection was not preserved",err)}
}
func TestPublicValuesStillValidate(t *testing.T) {
 wire:=[]byte{0,0,0,0,2,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0x40,0x08,0,0,0,0,0,0,0x40,0x10,0,0,0,0,0,0}
 position:=values.MustNewPath([]values.Point{{},values.NewPoint(3,4)},false)
 domainPosition:=schema.NewNestedEdge(position)
 input:=pgsidcheck.PublicPathWritesCheckInput{Position:values.KnownCheckValue(position),DomainPosition:values.KnownCheckValue(domainPosition),Expected:values.KnownCheckValue(wire)}
 if err:=pgsidcheck.ValidatePublicPathWritesChecks(input);err!=nil {t.Fatal(err)}
 wrong:=[]byte{0}
 input.Expected=values.KnownCheckValue(wrong)
 if err:=pgsidcheck.ValidatePublicPathWritesChecks(input);err==nil {t.Fatal("public path CHECK did not reject wrong wire bytes")}
 moved:=values.MustNewPath([]values.Point{values.NewPoint(1,0),values.NewPoint(3,4)},false)
 input.Expected=values.KnownCheckValue(wire)
 input.Position=values.KnownCheckValue(moved)
 if err:=pgsidcheck.ValidatePublicPathWritesChecks(input);err==nil {t.Fatal("changed path coordinate kept the old wire bytes")}
}
`,
    )
    await writeFile(
      join(root, 'generated/queries/internal/pgsidcheck/check_results_test.go'),
      goCheckResultHelpers('pgsidcheck'),
    )
    await writeFile(
      join(root, 'generated/queries/internal/pgsidcheck/path_payload_test.go'),
      `package pgsidcheck
import (
 "testing"
 checkruntime "github.com/racinette/pgsid/go/checkruntime"
)
func checksOf[T any](r T, e error) T {if e != nil {panic(e)};return r}
func checksOrNil[T any](r []T, e error) []T {if e != nil {return nil};return r}
func TestStoredPayloadStillValidates(t *testing.T) {
 wire:=[]byte{0,0,0,0,2,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0x40,0x08,0,0,0,0,0,0,0x40,0x10,0,0,0,0,0,0}
 input:=publicPathWritesCheckInput{
  Position:checkKnownValue(checkruntime.MakePathValue(checkruntime.PathPayload{Closed:false,Points:[]checkruntime.PointPayload{{X:0,Y:0,WireKnown:true},{X:0x4008000000000000,Y:0x4010000000000000,WireKnown:true}}})),
  DomainPosition:checkKnownValue(checkruntime.MakePathValue(checkruntime.PathPayload{Closed:false,Points:[]checkruntime.PointPayload{{X:0,Y:0,WireKnown:true},{X:0x4008000000000000,Y:0x4010000000000000,WireKnown:true}}})),
  Expected:checkKnownValue(wire),
 }
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicPathWritesChecks(input) }});err!=nil {t.Fatal(err)}
 wrong:=[]byte{0}
 input.Expected=checkKnownValue(wrong)
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicPathWritesChecks(input) }});err==nil {t.Fatal("portable path CHECK did not reject wrong wire bytes")}
 input.Expected=checkKnownValue(wire)
 input.Position.value.Value.Points[0].WireKnown=false
 wireChecks:=0
 for _,check:=range checksOrNil(evaluatePublicPathWritesChecks(input)) {
  if check.Constraint()=="position_wire" {wireChecks++;if resultDecided(check) {t.Fatal("unavailable path wire precision was treated as known")}}
 }
 if wireChecks!=1 {t.Fatal("missing path wire constraint")}
 input.Position.value.Value.Points[0].WireKnown=true
 input.Position.value.Value.Points[0].X=0x3ff0000000000000
 wireChecks=0
 for _,check:=range checksOf(evaluatePublicPathWritesChecks(input)) {
  if check.Constraint()=="position_wire" {wireChecks++;if resultKind(check)!="value" || !resultValid(check) || resultTrue(check) {t.Fatal("changed path coordinate did not produce its definite wire comparison")}}
 }
 if wireChecks!=1 {t.Fatal("missing path wire constraint")}


}
`,
    )
    await writeGoEvaluatorFor(
      built,
      join(root, 'generated/queries/internal/pgsidcheck/path_payload_test.go'),
    )
    await run('go', ['test', '-mod=mod', '-p', '1', './...'], { cwd: root }).catch(
      (error: { stdout: string; stderr: string }) => {
        throw new Error(error.stdout + error.stderr, { cause: error })
      },
    )
  }, 300_000)
})
