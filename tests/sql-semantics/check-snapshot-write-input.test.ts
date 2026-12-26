import { expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { buildProject } from '../support/declared-settings.js'
import { writeGoEvaluatorFor } from '../support/go-evaluator.js'
import { goCheckResultHelpers } from '../support/go-check-results.js'
import { writeGoModule } from '../support/go-module.js'

it.each(['pg_snapshot', 'txid_snapshot'] as const)(
  'preserves raw %s query parameters and validates SQL-coerced Go snapshot wrappers',
  async (type) => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-snapshot-write-'))
    try {
      await mkdir(join(root, 'queries'))
      await writeFile(
        join(root, 'schema.sql'),
        `CREATE DOMAIN snapshot_edge AS ${type};CREATE DOMAIN nested_snapshot_edge AS snapshot_edge;
      CREATE TABLE snapshot_writes(position ${type},domain_position nested_snapshot_edge,expected bytea,
      CONSTRAINT position_wire CHECK(${type}_send(position)=expected),CONSTRAINT domain_wire CHECK(${type}_send(domain_position)=expected),
      CONSTRAINT position_present CHECK(position IS NOT NULL));
      CREATE TABLE snapshot_text_writes(source_text text,expected_text text,CONSTRAINT canonical_text CHECK(source_text::${type}::text COLLATE "C"=expected_text COLLATE "C"));\n`,
      )
      await writeFile(
        join(root, 'queries/snapshots.sql'),
        '-- name: InsertSnapshot :exec\nINSERT INTO snapshot_writes(position,domain_position,expected) VALUES (@position,@domain_position,@expected);\n-- name: InsertSnapshotText :exec\nINSERT INTO snapshot_text_writes(source_text,expected_text) VALUES (@source_text,@expected_text);\n',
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
      const built = await buildProject({ baseDirectory: root })
      expect(built.state.diagnostics).toEqual([])
      await writeFile(
        join(root, 'generated/queries/snapshots/snapshot_input_test.go'),
        `package snapshots
import (
 "reflect"
 "context"
 "encoding/hex"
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
type recordingSnapshotDB struct {pgsid.DBTX;arguments []any;calls int;failure error}
func (db *recordingSnapshotDB) Exec(ctx context.Context,sql string,arguments ...any)(pgconn.CommandTag,error){db.calls++;db.arguments=arguments;return pgconn.NewCommandTag("INSERT 0 1"),db.failure}
func TestRawParametersReachDatabase(t *testing.T){
 db:=&recordingSnapshotDB{};queries:=New(db)
 position:=values.MustParse${type === 'pg_snapshot' ? 'PgSnapshot' : 'TxidSnapshot'}("1:9:3,5");domainPosition:=schema.NewNestedSnapshotEdge(position);wire,err:=hex.DecodeString("000000020000000000000001000000000000000900000000000000030000000000000005");if err!=nil{t.Fatal(err)}
 given:=func() InsertSnapshotParams { return InsertSnapshotParams{Position:position,DomainPosition:values.NullFromPtr(&domainPosition),Expected:values.NullFromPtr(&wire)} }
 if err:=queries.InsertSnapshot(context.Background(),given());err!=nil{t.Fatal(err)}
 if db.calls!=1 || len(db.arguments)!=3 || !same(db.arguments[0], given().Position) || !same(db.arguments[1], given().DomainPosition) || !same(db.arguments[2], given().Expected){t.Fatal("raw snapshot parameters changed")}
 db.failure=errors.New("database snapshot input rejection")
 if err:=queries.InsertSnapshot(context.Background(),given());!errors.Is(err,db.failure) || db.calls!=2{t.Fatal("database error not preserved",err)}
 // A value that a CHECK decides against is not sent.
 wire=[]byte{0}
 if err:=queries.InsertSnapshot(context.Background(),given());err==nil || errors.Is(err,db.failure) || db.calls!=2{t.Fatal("wrong bytes reached the database",err)}
}
func TestRawTextEncodingDefersToDatabase(t *testing.T){
 db:=&recordingSnapshotDB{};queries:=New(db);source:="1:9:";expected:="1:9:"
 given:=func() InsertSnapshotTextParams { return InsertSnapshotTextParams{SourceText:values.NullFromPtr(&source),ExpectedText:values.NullFromPtr(&expected)} }
 if err:=queries.InsertSnapshotText(context.Background(),given());err!=nil || db.calls!=1{t.Fatal("valid text cast failed",err)}
 expected="wrong"
 if err:=queries.InsertSnapshotText(context.Background(),given());err==nil || db.calls!=1{t.Fatal("known bad canonical text reached database",err)}
 expected="1:9:";db.failure=&pgconn.PgError{Code:"22021",Message:"invalid input encoding"}
 for _,invalid:=range []string{string([]byte{0}),string([]byte{255})}{
  source=invalid;before:=db.calls
  if err:=queries.InsertSnapshotText(context.Background(),given());!errors.Is(err,db.failure) || db.calls!=before+1{t.Fatal("raw text encoding error was replaced locally",err)}
  if !same(db.arguments[0], given().SourceText) || !same(db.arguments[1], given().ExpectedText){t.Fatal("raw text parameters changed")}
 }
}
func TestPublicSnapshotInputs(t *testing.T){
 wire,err:=hex.DecodeString("000000020000000000000001000000000000000900000000000000030000000000000005");if err!=nil{t.Fatal(err)}
 position:=values.MustParse${type === 'pg_snapshot' ? 'PgSnapshot' : 'TxidSnapshot'}("1:9:3,5");domainPosition:=schema.NewNestedSnapshotEdge(values.MustParse${type === 'pg_snapshot' ? 'PgSnapshot' : 'TxidSnapshot'}("1:9:3,3,5"))
 input:=pgsidcheck.PublicSnapshotWritesCheckInput{Position:values.KnownCheckValue(position),DomainPosition:values.KnownCheckValue(domainPosition),Expected:values.KnownCheckValue(wire)}
 if err:=pgsidcheck.ValidatePublicSnapshotWritesChecks(input);err!=nil{t.Fatal(err)}
 wrong:=[]byte{0};input.Expected=values.KnownCheckValue(wrong)
 if err:=pgsidcheck.ValidatePublicSnapshotWritesChecks(input);err==nil{t.Fatal("wrong snapshot bytes accepted")}
 input.Expected=values.KnownCheckValue(wire)
 for _,bad:=range []string{"1:9:5,3","1:9:9","9:1:","invalid"}{
  if _,err:=values.Parse${type === 'pg_snapshot' ? 'PgSnapshot' : 'TxidSnapshot'}(bad);err==nil{t.Fatal("snapshot input rejected by the server was accepted",bad)}
 }
 input.Position=values.KnownCheckValue(values.${type === 'pg_snapshot' ? 'PgSnapshot' : 'TxidSnapshot'}{})
 if err:=pgsidcheck.ValidatePublicSnapshotWritesChecks(input);err==nil{t.Fatal("the zero value, which is no snapshot, was accepted")}
 input.Position=values.NullCheckValue[values.${type === 'pg_snapshot' ? 'PgSnapshot' : 'TxidSnapshot'}]()
 if err:=pgsidcheck.ValidatePublicSnapshotWritesChecks(input);err==nil{t.Fatal("NULL snapshot passed required presence")}
 input.Position=values.CheckValueOf[values.${type === 'pg_snapshot' ? 'PgSnapshot' : 'TxidSnapshot'}](nil)
 if err:=pgsidcheck.ValidatePublicSnapshotWritesChecks(input);err==nil{t.Fatal("nil snapshot passed required presence")}
}
`,
      )
      await writeFile(
        join(root, 'generated/queries/internal/pgsidcheck/check_results_test.go'),
        goCheckResultHelpers('pgsidcheck'),
      )
      await writeFile(
        join(root, 'generated/queries/internal/pgsidcheck/snapshot_payload_test.go'),
        `package pgsidcheck
import (
 "encoding/hex"
 "testing"
 checkruntime "github.com/racinette/pgsid/go/checkruntime"
)
func TestCoercedSnapshotInputs(t *testing.T){
 wire,err:=hex.DecodeString("000000020000000000000001000000000000000900000000000000030000000000000005");if err!=nil{t.Fatal(err)}
 words:=[]checkruntime.SnapshotXid{{Bits:3},{Bits:5}}
 value:=checkruntime.MakeSnapshotValue(checkruntime.SnapshotPayload{Xmin:1,Xmax:9,Xip:words})
 words[0].Bits=7
 input:=publicSnapshotWritesCheckInput{Position:checkKnownValue(value),DomainPosition:checkKnownValue(value),Expected:checkKnownValue(wire)}
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicSnapshotWritesChecks(input) }});err!=nil{t.Fatal(err)}
 wrong:=[]byte{0};input.Expected=checkKnownValue(wrong)
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicSnapshotWritesChecks(input) }});err==nil{t.Fatal("wrong snapshot bytes accepted")}
 input.Expected=checkKnownValue(wire)
 for _,bad:=range []checkruntime.SnapshotValue{
  {},{Kind:checkruntime.SnapshotValueValue},
  {Kind:checkruntime.SnapshotValueValue,Value:checkruntime.SnapshotPayload{Xmin:1,Xmax:9,Xip:[]checkruntime.SnapshotXid{{Bits:5},{Bits:3}}}},
 }{
  input.Position=checkKnownValue(bad)
  for _,check:=range func() []checkEvaluation {r, e := evaluatePublicSnapshotWritesChecks(input); if e != nil {return nil}; return r}(){if (check.Constraint()=="position_wire" || check.Constraint()=="position_present") && resultDecided(check){t.Fatal("invalid snapshot became definite",check)}}
 }
 input.Position=checkNullValue[checkruntime.SnapshotValue]()
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicSnapshotWritesChecks(input) }});err==nil{t.Fatal("NULL snapshot passed required presence")}
 input.Position=checkKnownValue(checkruntime.SnapshotValue{Kind:checkruntime.SnapshotValueError,Error:checkruntime.MakeSqlError(${parseInt('22003', 36)})})
 for _,check:=range func() []checkEvaluation {r, e := evaluatePublicSnapshotWritesChecks(input); if e != nil {panic(e)}; return r}(){if check.Constraint()=="position_wire" && (!resultDecided(check) || resultCode(check)!="22003"){t.Fatal("snapshot error lost",check)}}
 binaryWire,err:=hex.DecodeString("00000001000000000000000100000000000000090000000000000009");if err!=nil{t.Fatal(err)}
 binaryValue:=checkruntime.MakeSnapshotValue(checkruntime.SnapshotPayload{Xmin:1,Xmax:9,Xip:[]checkruntime.SnapshotXid{{Bits:9}}})
 input.Position=checkKnownValue(binaryValue);input.DomainPosition=checkKnownValue(binaryValue);input.Expected=checkKnownValue(binaryWire)
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicSnapshotWritesChecks(input) }});err!=nil{t.Fatal("SQL-coerced binary endpoint snapshot rejected",err)}
}
`,
      )
      await writeGoEvaluatorFor(
        built,
        join(root, 'generated/queries/internal/pgsidcheck/snapshot_payload_test.go'),
      )
      await promisify(execFile)('go', ['test', '-mod=mod', '-p', '1', './...'], {
        cwd: root,
      }).catch((e: { stdout: string; stderr: string }) => {
        throw new Error(e.stdout + e.stderr, { cause: e })
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
  300000,
)
