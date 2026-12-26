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

describe('raw oid query parameters and portable CHECK inputs', () => {
  it.each(['xid', 'cid', 'xid8'] as const)(
    'preserves raw %s query parameters and validates explicit SQL-coerced wrappers',
    async (type) => {
      const root = await mkdtemp(join(tmpdir(), 'pgsid-oid-write-input-'))
      roots.push(root)
      await mkdir(join(root, 'queries'))
      await writeFile(
        join(root, 'schema.sql'),
        `CREATE DOMAIN imported_edge AS ${type}; CREATE DOMAIN nested_edge AS imported_edge; CREATE TABLE identifier_writes(position ${type},domain_position nested_edge,expected bytea,CONSTRAINT position_wire CHECK(${type}send(position)=expected),CONSTRAINT domain_position_wire CHECK(${type}send(domain_position)=expected));\n`,
      )
      await writeFile(
        join(root, 'queries/oids.sql'),
        '-- name: InsertPosition :exec\nINSERT INTO identifier_writes(position,domain_position,expected) VALUES (@position,@domain_position,@expected);\n',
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
        join(root, 'generated/queries/oids/oid_input_test.go'),
        `package oids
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
type recordingOidDB struct {
 pgsid.DBTX
 arguments []any
 calls int
 failure error
}
func (db *recordingOidDB) Exec(ctx context.Context, sql string, arguments ...any) (pgconn.CommandTag,error) {
 db.calls++
 db.arguments=arguments
 return pgconn.NewCommandTag("INSERT 0 1"),db.failure
}
func TestRawParametersReachDatabase(t *testing.T) {
 db:=&recordingOidDB{}
 queries:=New(db)
 position:=values.New${type.toUpperCase()}(${type === 'xid8' ? '18446744073709551615' : '4294967295'})
 domainPosition:=schema.NewNestedEdge(values.New${type.toUpperCase()}(${type === 'xid8' ? '18446744073709551615' : '4294967295'}))
 wire:=[]byte{${type === 'xid8' ? '255,255,255,255,255,255,255,255' : '255,255,255,255'}}
 params:=InsertPositionParams{Position:values.NullFromPtr(&position),DomainPosition:values.NullFromPtr(&domainPosition),Expected:values.NullFromPtr(&wire)}
 if err:=queries.InsertPosition(context.Background(),params);err!=nil {t.Fatal(err)}
 if db.calls!=1 || len(db.arguments)!=3 || !same(db.arguments[0], params.Position) || !same(db.arguments[1], params.DomainPosition) || !same(db.arguments[2], params.Expected) {t.Fatal("raw parameters changed before database execution")}
 db.failure=errors.New("database CHECK rejection")
 if err:=queries.InsertPosition(context.Background(),params);!errors.Is(err,db.failure) {t.Fatal("database rejection was not preserved",err)}
}
func TestPublicValuesStillValidate(t *testing.T) {
 wire:=[]byte{${type === 'xid8' ? '255,255,255,255,255,255,255,255' : '255,255,255,255'}}
 position:=values.New${type.toUpperCase()}(${type === 'xid8' ? '18446744073709551615' : '4294967295'})
 domainPosition:=schema.NewNestedEdge(values.New${type.toUpperCase()}(${type === 'xid8' ? '18446744073709551615' : '4294967295'}))
 input:=pgsidcheck.PublicIdentifierWritesCheckInput{Position:values.KnownCheckValue(position),DomainPosition:values.KnownCheckValue(domainPosition),Expected:values.KnownCheckValue(wire)}
 if err:=pgsidcheck.ValidatePublicIdentifierWritesChecks(input);err!=nil {t.Fatal(err)}
 wrong:=[]byte{0}
 input.Expected=values.KnownCheckValue(wrong)
 if err:=pgsidcheck.ValidatePublicIdentifierWritesChecks(input);err==nil {t.Fatal("public identifier CHECK did not reject wrong wire bytes")}
 changed:=values.New${type.toUpperCase()}(126)
 input.Expected=values.KnownCheckValue(wire)
 input.Position=values.KnownCheckValue(changed)
 if err:=pgsidcheck.ValidatePublicIdentifierWritesChecks(input);err==nil {t.Fatal("changed identifier kept the old wire bytes")}
}
`,
      )
      await writeFile(
        join(root, 'generated/queries/internal/pgsidcheck/check_results_test.go'),
        goCheckResultHelpers('pgsidcheck'),
      )
      await writeFile(
        join(root, 'generated/queries/internal/pgsidcheck/identifier_payload_test.go'),
        `package pgsidcheck
import (
 "testing"
 checkruntime "github.com/racinette/pgsid/go/checkruntime"
)
func TestStoredPayloadStillValidates(t *testing.T) {
 wire:=[]byte{${type === 'xid8' ? '255,255,255,255,255,255,255,255' : '255,255,255,255'}}
 input:=publicIdentifierWritesCheckInput{
  Position:checkKnownValue(checkruntime.${type === 'xid8' ? 'MakeXid8Bits(-1)' : type === 'xid' ? 'MakeXidValue(4294967295)' : 'MakeCidValue(4294967295)'}),
  DomainPosition:checkKnownValue(checkruntime.${type === 'xid8' ? 'MakeXid8Bits(-1)' : type === 'xid' ? 'MakeXidValue(4294967295)' : 'MakeCidValue(4294967295)'}),
  Expected:checkKnownValue(wire),
 }
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicIdentifierWritesChecks(input) }});err!=nil {t.Fatal(err)}
 wrong:=[]byte{0}
 input.Expected=checkKnownValue(wrong)
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicIdentifierWritesChecks(input) }});err==nil {t.Fatal("portable oid CHECK did not reject wrong wire bytes")}
 input.Expected=checkKnownValue(wire)
 input.Position.value=checkruntime.${type === 'xid8' ? 'Xid8' : type === 'xid' ? 'Xid' : 'Cid'}Value{}
 wireChecks:=0
 for _,check:=range func() []checkEvaluation {r, e := evaluatePublicIdentifierWritesChecks(input); if e != nil {return nil}; return r}() {
  if check.Constraint()=="position_wire" {wireChecks++;if resultDecided(check) {t.Fatal("zero oid wrapper did not remain unknown")}}
 }
 if wireChecks!=1 {t.Fatal("missing oid wire constraint")}
 ${
   type === 'xid8'
     ? ''
     : `for _,invalid:=range []int64{-1,4294967296} {
  input.Position.value=checkruntime.${type === 'xid' ? 'Xid' : 'Cid'}Value{Kind:checkruntime.${type === 'xid' ? 'Xid' : 'Cid'}ValueValue,Value:invalid}
  for _,check:=range func() []checkEvaluation {r, e := evaluatePublicIdentifierWritesChecks(input); if e != nil {return nil}; return r}() {
   if check.Constraint()=="position_wire" && resultDecided(check) {t.Fatal("invalid identifier carrier became definite",invalid)}
  }
 }`
 }
 input.Position.value=checkruntime.${type === 'xid8' ? 'MakeXid8Bits(126)' : type === 'xid' ? 'MakeXidValue(126)' : 'MakeCidValue(126)'}
 for _,check:=range func() []checkEvaluation {r, e := evaluatePublicIdentifierWritesChecks(input); if e != nil {panic(e)}; return r}() {
  if check.Constraint()=="position_wire" && (resultKind(check)!="value" || !resultValid(check) || resultTrue(check)) {t.Fatal("changed oid units did not reject wrong wire bytes")}
 }



}
`,
      )
      await writeGoEvaluatorFor(
        built,
        join(root, 'generated/queries/internal/pgsidcheck/identifier_payload_test.go'),
      )
      await run('go', ['test', '-mod=mod', '-p', '1', './...'], { cwd: root }).catch(
        (error: { stdout: string; stderr: string }) => {
          throw new Error(error.stdout + error.stderr, { cause: error })
        },
      )
    },
    300_000,
  )
})
