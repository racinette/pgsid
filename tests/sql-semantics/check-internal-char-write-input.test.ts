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
describe('raw single-byte query parameters and portable CHECK inputs', () => {
  it.each(['"char"'] as const)(
    'preserves raw %s query parameters and validates explicit SQL-coerced wrappers',
    async (type) => {
      const root = await mkdtemp(join(tmpdir(), 'pgsid-oid-write-input-'))
      roots.push(root)
      await mkdir(join(root, 'queries'))
      await writeFile(
        join(root, 'schema.sql'),
        `CREATE DOMAIN imported_edge AS ${type}; CREATE DOMAIN nested_edge AS imported_edge; CREATE TABLE single_byte_writes(position ${type},domain_position nested_edge,expected bytea,CONSTRAINT position_wire CHECK(charsend(position)=expected),CONSTRAINT domain_position_wire CHECK(charsend(domain_position)=expected));\n`,
      )
      await writeFile(
        join(root, 'queries/locations.sql'),
        '-- name: InsertPosition :exec\nINSERT INTO single_byte_writes(position,domain_position,expected) VALUES (@position,@domain_position,@expected);\n',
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
 pgsidpgx "example.com/pgsid-fixture/generated/queries/pgsid/pgx"
 pgsidcheck "example.com/pgsid-fixture/generated/queries/internal/pgsidcheck"
 pgsid "github.com/racinette/pgsid/go"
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
		return reflect.DeepEqual(sent, pgsidpgx.Value(nullable)) || reflect.DeepEqual(sent, pgsidpgx.JSONValue(nullable))
	}
	return reflect.DeepEqual(sent, param)
}
type recordingByteDB struct {
 pgsidpgx.DBTX
 arguments []any
 calls int
 failure error
}
func (db *recordingByteDB) Exec(ctx context.Context, sql string, arguments ...any) (pgconn.CommandTag,error) {
 db.calls++
 db.arguments=arguments
 return pgconn.NewCommandTag("INSERT 0 1"),db.failure
}
func TestRawParametersReachDatabase(t *testing.T) {
 db:=&recordingByteDB{}
 queries:=New(db)
 position:=pgsid.NewChar('A')
 domainPosition:=schema.NewNestedEdge(position)
 wire:=[]byte{65}
 params:=InsertPositionParams{Position:pgsid.NullFromPtr(&position),DomainPosition:pgsid.NullFromPtr(&domainPosition),Expected:pgsid.NullFromPtr(&wire)}
 if err:=queries.InsertPosition(context.Background(),params);err!=nil {t.Fatal(err)}
 if db.calls!=1 || len(db.arguments)!=3 || !same(db.arguments[0], params.Position) || !same(db.arguments[1], params.DomainPosition) || !same(db.arguments[2], params.Expected) {t.Fatal("raw parameters changed before database execution")}
 db.failure=errors.New("database CHECK rejection")
 if err:=queries.InsertPosition(context.Background(),params);!errors.Is(err,db.failure) {t.Fatal("database rejection was not preserved",err)}
}
func TestPublicValuesStillValidate(t *testing.T) {
 wire:=[]byte{255}
 position:=pgsid.NewChar(255)
 utf8:=pgsid.Settings{ServerEncoding:pgsid.Null[pgsid.ServerEncoding]{V:pgsid.ServerEncodingUTF8,Valid:true}}
 domainPosition:=schema.NewNestedEdge(pgsid.MustParseChar(utf8,"\\\\377"))
 input:=pgsidcheck.PublicSingleByteWritesCheckInput{Position:pgsid.KnownCheckValue(position),DomainPosition:pgsid.KnownCheckValue(domainPosition),Expected:pgsid.KnownCheckValue(wire)}
 if err:=pgsidcheck.ValidatePublicSingleByteWritesChecks(input);err!=nil {t.Fatal(err)}
 wrong:=[]byte{0}
 input.Expected=pgsid.KnownCheckValue(wrong)
 if err:=pgsidcheck.ValidatePublicSingleByteWritesChecks(input);err==nil {t.Fatal("public single-byte CHECK did not reject wrong wire bytes")}
 changed:=pgsid.NewChar('~')
 input.Expected=pgsid.KnownCheckValue(wire)
 input.Position=pgsid.KnownCheckValue(changed)
 if err:=pgsidcheck.ValidatePublicSingleByteWritesChecks(input);err==nil {t.Fatal("changed single-byte value kept the old wire bytes")}
}
`,
      )
      await writeFile(
        join(root, 'generated/queries/internal/pgsidcheck/check_results_test.go'),
        goCheckResultHelpers('pgsidcheck'),
      )
      await writeFile(
        join(root, 'generated/queries/internal/pgsidcheck/internal_char_payload_test.go'),
        `package pgsidcheck
import (
 "testing"
 checkruntime "github.com/racinette/pgsid/go/checkruntime"
)
func TestStoredPayloadStillValidates(t *testing.T) {
 wire:=[]byte{255}
 input:=publicSingleByteWritesCheckInput{
  Position:checkKnownValue(checkruntime.MakeInternalCharValue(255)),
  DomainPosition:checkKnownValue(checkruntime.MakeInternalCharValue(255)),
  Expected:checkKnownValue(wire),
 }
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicSingleByteWritesChecks(input) }});err!=nil {t.Fatal(err)}
 wrong:=[]byte{0}
 input.Expected=checkKnownValue(wrong)
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicSingleByteWritesChecks(input) }});err==nil {t.Fatal("portable single-byte CHECK did not reject wrong wire bytes")}
 input.Expected=checkKnownValue(wire)
 input.Position.value=checkruntime.InternalCharValue{}
 wireChecks:=0
 for _,check:=range func() []checkEvaluation {r, e := evaluatePublicSingleByteWritesChecks(input); if e != nil {return nil}; return r}() {
  if check.Constraint()=="position_wire" {wireChecks++;if resultDecided(check) {t.Fatal("zero single-byte wrapper did not remain unknown")}}
 }
 if wireChecks!=1 {t.Fatal("missing byte wire constraint")}
 
 for _,invalid:=range []int{-1,256} {
  input.Position.value=checkruntime.InternalCharValue{Kind:checkruntime.InternalCharValueValue,Value:invalid}
  for _,check:=range func() []checkEvaluation {r, e := evaluatePublicSingleByteWritesChecks(input); if e != nil {return nil}; return r}() {
   if check.Constraint()=="position_wire" && resultDecided(check) {t.Fatal("invalid packed byte became definite",invalid)}
  }
 }
 input.Position.value=checkruntime.MakeInternalCharValue(126)
 for _,check:=range func() []checkEvaluation {r, e := evaluatePublicSingleByteWritesChecks(input); if e != nil {panic(e)}; return r}() {
  if check.Constraint()=="position_wire" && (resultKind(check)!="value" || !resultValid(check) || resultTrue(check)) {t.Fatal("changed byte did not reject wrong wire bytes")}
 }



}
`,
      )
      await writeGoEvaluatorFor(
        built,
        join(root, 'generated/queries/internal/pgsidcheck/internal_char_payload_test.go'),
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
