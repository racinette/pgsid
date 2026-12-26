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
describe('raw tuple-pointer query parameters and portable CHECK inputs', () => {
  it.each(['tid'] as const)(
    'preserves raw %s query parameters and validates explicit SQL-coerced wrappers',
    async (type) => {
      const root = await mkdtemp(join(tmpdir(), 'pgsid-oid-write-input-'))
      roots.push(root)
      await mkdir(join(root, 'queries'))
      await writeFile(
        join(root, 'schema.sql'),
        `CREATE DOMAIN imported_edge AS ${type}; CREATE DOMAIN nested_edge AS imported_edge; CREATE TABLE heap_pointer_writes(position ${type},domain_position nested_edge,expected bytea,CONSTRAINT position_wire CHECK(tidsend(position)=expected),CONSTRAINT domain_position_wire CHECK(tidsend(domain_position)=expected),CONSTRAINT latest_pointer CHECK(currtid2('heap_pointer_writes',position)=domain_position));\n`,
      )
      await writeFile(
        join(root, 'queries/locations.sql'),
        '-- name: InsertPosition :exec\nINSERT INTO heap_pointer_writes(position,domain_position,expected) VALUES (@position,@domain_position,@expected);\n',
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
        join(root, 'generated/queries/locations/oid_input_test.go'),
        `package locations
import (
 "reflect"
 "context"
 "errors"
 "testing"
 pgsidcheck "example.com/pgsid-fixture/generated/queries/internal/pgsidcheck"
 pgsid "example.com/pgsid-fixture/generated/queries/pgsid/pgx"
 values "github.com/racinette/pgsid/go"
 schema "example.com/pgsid-fixture/generated/schema/public"
 "github.com/jackc/pgx/v5/pgconn"
)

// Whether an argument sent is the parameter given, which a nullable one is sent through the helpers.
func same(sent any, param any) bool {
	if nullable, ok := param.(interface {
		SQLValue() any
		SQLValid() bool
		SQLUnderlying() any
	}); ok {
		return reflect.DeepEqual(sent, pgsid.Value(nullable)) || reflect.DeepEqual(sent, pgsid.JSONValue(nullable))
	}
	return reflect.DeepEqual(sent, param)
}
type recordingHeapPointerDB struct {
 pgsid.DBTX
 arguments []any
 calls int
 failure error
}
func (db *recordingHeapPointerDB) Exec(ctx context.Context, sql string, arguments ...any) (pgconn.CommandTag,error) {
 db.calls++
 db.arguments=arguments
 return pgconn.NewCommandTag("INSERT 0 1"),db.failure
}
func TestRawParametersReachDatabase(t *testing.T) {
 db:=&recordingHeapPointerDB{}
 queries:=New(db)
 position:=values.NewTID(4294967295,65535)
 var domainPosition=schema.NewNestedEdge(values.NewTID(4294967295,65535))
 wire:=[]byte{255,255,255,255,255,255}
 params:=InsertPositionParams{Position:values.NullFromPtr(&position),DomainPosition:values.NullFromPtr(&domainPosition),Expected:values.NullFromPtr(&wire)}
 if err:=queries.InsertPosition(context.Background(),params);err!=nil {t.Fatal(err)}
 if db.calls!=1 || len(db.arguments)!=3 || !same(db.arguments[0], params.Position) || !same(db.arguments[1], params.DomainPosition) || !same(db.arguments[2], params.Expected) {t.Fatal("raw parameters changed before database execution")}
 db.failure=errors.New("database CHECK rejection")
 if err:=queries.InsertPosition(context.Background(),params);!errors.Is(err,db.failure) {t.Fatal("database rejection was not preserved",err)}
}
func checksOf[C any](checks []C, err error) []C {
 if err!=nil {return nil}
 return checks
}
func mustChecks[C any](checks []C, err error) []C {
 if err!=nil {panic(err)}
 return checks
}
func TestPublicValuesStillValidate(t *testing.T) {
 wire:=[]byte{255,255,255,255,255,255}
 library:=values.Settings{IdentifierInput:values.Null[values.IdentifierInput]{V:values.IdentifierInput{LongBits:64},Valid:true}}
 position:=values.NewTID(4294967295,65535)
 domainPosition:=schema.NewNestedEdge(values.MustParseTID(library,"( 4294967295, 65535)"))
 input:=pgsidcheck.PublicHeapPointerWritesCheckInput{Position:values.KnownCheckValue(position),DomainPosition:values.KnownCheckValue(domainPosition),Expected:values.KnownCheckValue(wire)}
 if err:=pgsidcheck.ValidatePublicHeapPointerWritesChecks(input);err!=nil {t.Fatal(err)}
 wrong:=[]byte{0}
 input.Expected=values.KnownCheckValue(wrong)
 if err:=pgsidcheck.ValidatePublicHeapPointerWritesChecks(input);err==nil {t.Fatal("public tuple-pointer CHECK did not reject wrong wire bytes")}
 for _,check:=range checksOf(pgsidcheck.EvaluatePublicHeapPointerWritesChecks(input)) {
  if _,failure:=check.Result(); check.Constraint()=="latest_pointer" {if _,sql:=failure.(interface{ SQLState() string }); failure==nil||sql {t.Fatal("heap lookup became definite without relation state")}}
 }
 changed:=values.NewTID(0,126)
 input.Expected=values.KnownCheckValue(wire)
 input.Position=values.KnownCheckValue(changed)
 // The heap lookup is undecided and skipped, so the definite wire check violation is reported.
 if err:=pgsidcheck.ValidatePublicHeapPointerWritesChecks(input);err==nil {t.Fatal("wire check after undecided heap lookup did not reject wrong wire bytes")}
 wireChecks:=0
 for _,check:=range mustChecks(pgsidcheck.EvaluatePublicHeapPointerWritesChecks(input)) {
  if check.Constraint()=="position_wire" {wireChecks++;if value,failure:=check.Result(); failure!=nil||!value.Valid||value.V {t.Fatal("changed tuple pointer kept the old wire bytes")}}
 }
 if wireChecks!=1 {t.Fatal("missing tuple-pointer wire constraint")}
 if _,err:=values.ParseTID(library,"(4294967296,1)");err==nil {t.Fatal("out-of-range tuple pointer was accepted")}
}
`,
      )
      await writeFile(
        join(root, 'generated/queries/internal/pgsidcheck/check_results_test.go'),
        goCheckResultHelpers('pgsidcheck'),
      )
      await writeFile(
        join(root, 'generated/queries/internal/pgsidcheck/heap_pointer_payload_test.go'),
        `package pgsidcheck
import (
 "testing"
 checkruntime "github.com/racinette/pgsid/go/checkruntime"
)
func TestStoredPayloadStillValidates(t *testing.T) {
 wire:=[]byte{255,255,255,255,255,255}
 input:=publicHeapPointerWritesCheckInput{
  Position:checkKnownValue(checkruntime.MakeTidValue(281474976710655)),
  DomainPosition:checkKnownValue(checkruntime.MakeTidValue(281474976710655)),
  Expected:checkKnownValue(wire),
 }
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicHeapPointerWritesChecks(input) }});err!=nil {t.Fatal(err)}
 wrong:=[]byte{0}
 input.Expected=checkKnownValue(wrong)
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicHeapPointerWritesChecks(input) }});err==nil {t.Fatal("portable tuple-pointer CHECK did not reject wrong wire bytes")}
 input.Expected=checkKnownValue(wire)
 input.Position.value=checkruntime.TidValue{}
 wireChecks:=0
 for _,check:=range func() []checkEvaluation {r, e := evaluatePublicHeapPointerWritesChecks(input); if e != nil {return nil}; return r}() {
  if check.Constraint()=="position_wire" {wireChecks++;if resultDecided(check) {t.Fatal("zero tuple-pointer wrapper did not remain unknown")}}
 }
 if wireChecks!=1 {t.Fatal("missing oid wire constraint")}
 
 for _,check:=range func() []checkEvaluation {r, e := evaluatePublicHeapPointerWritesChecks(input); if e != nil {return nil}; return r}() {
  if check.Constraint()=="latest_pointer" && resultDecided(check) {t.Fatal("heap lookup became definite without relation state")}
 }
 if checkruntime.MakeTidParts(4294967295,65535)!=checkruntime.MakeTidValue(281474976710655) {t.Fatal("tuple pointer fields lost bits")}
 for _,invalid:=range []checkruntime.TidValue{
  checkruntime.MakeTidParts(-1,1),checkruntime.MakeTidParts(4294967296,1),checkruntime.MakeTidParts(1,-1),checkruntime.MakeTidParts(1,65536),
 } {if invalid.Kind!=checkruntime.TidValueUnimplemented {t.Fatal("invalid tuple fields became definite",invalid)}}
 for _,invalid:=range []int64{-1,281474976710656} {
  input.Position.value=checkruntime.TidValue{Kind:checkruntime.TidValueValue,Value:invalid}
  for _,check:=range func() []checkEvaluation {r, e := evaluatePublicHeapPointerWritesChecks(input); if e != nil {return nil}; return r}() {
   if check.Constraint()=="position_wire" && resultDecided(check) {t.Fatal("invalid packed tuple pointer became definite",invalid)}
  }
 }
 input.Position.value=checkruntime.MakeTidValue(126)
 for _,check:=range func() []checkEvaluation {r, e := evaluatePublicHeapPointerWritesChecks(input); if e != nil {panic(e)}; return r}() {
  if check.Constraint()=="position_wire" && (resultKind(check)!="value" || !resultValid(check) || resultTrue(check)) {t.Fatal("changed tuple pointer did not reject wrong wire bytes")}
 }



}
`,
      )
      await writeGoEvaluatorFor(
        built,
        join(root, 'generated/queries/internal/pgsidcheck/heap_pointer_payload_test.go'),
      )
      await run('go', ['test', '-mod=mod', '-p', '1', './...'], { cwd: root }).catch(
        (error: { stdout: string; stderr: string }) => {
          throw new Error(error.stdout + error.stderr, { cause: error })
        },
      )
    },
    300000,
  )
})
