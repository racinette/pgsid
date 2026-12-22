import { afterEach, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { writeGoEvaluatorFor } from '../support/go-evaluator.js'
import { buildProject } from '../support/declared-settings.js'
import { writeGoModule } from '../support/go-module.js'

const run = promisify(execFile)
const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('raw point query parameters and portable CHECK inputs', () => {
  it('compiles point writes, preserves database validation and retains checks on explicit point payloads', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-point-write-input-'))
    roots.push(root)
    await mkdir(join(root, 'queries'))
    await writeFile(
      join(root, 'schema.sql'),
      'CREATE TABLE point_writes(position point,expected bytea,CONSTRAINT position_wire CHECK(point_send(position)=expected));\n',
    )
    await writeFile(
      join(root, 'queries/points.sql'),
      '-- name: InsertPosition :exec\nINSERT INTO point_writes(position,expected) VALUES (@position,@expected);\n',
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
      join(root, 'generated/queries/points/point_input_test.go'),
      `package points
import (
 "reflect"
 "context"
 "errors"
 "testing"
 pgsidcheck "example.com/pgsid-fixture/generated/queries/internal/pgsidcheck"
 pgsid "example.com/pgsid-fixture/generated/queries/pgsid/pgx"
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
		return reflect.DeepEqual(sent, pgsid.Value(nullable)) || reflect.DeepEqual(sent, pgsid.JSONValue(nullable))
	}
	return reflect.DeepEqual(sent, param)
}
type recordingPointDB struct {
 pgsid.DBTX
 arguments []any
 calls int
 failure error
}
func (db *recordingPointDB) Exec(ctx context.Context, sql string, arguments ...any) (pgconn.CommandTag,error) {
 db.calls++
 db.arguments=arguments
 return pgconn.NewCommandTag("INSERT 0 1"),db.failure
}
func TestRawParametersReachDatabase(t *testing.T) {
 db:=&recordingPointDB{}
 queries:=New(db)
 position:=values.Point{X:1,Y:2}
 wire:=[]byte{0x3f,0xf0,0,0,0,0,0,0,0x40,0,0,0,0,0,0,0}
 params:=InsertPositionParams{Position:values.NullFromPtr(&position),Expected:values.NullFromPtr(&wire)}
 if err:=queries.InsertPosition(context.Background(),params);err!=nil {t.Fatal(err)}
 if db.calls!=1 || len(db.arguments)!=2 || !same(db.arguments[0], params.Position) || !same(db.arguments[1], params.Expected) {t.Fatal("raw parameters changed before database execution")}
 db.failure=errors.New("database CHECK rejection")
 if err:=queries.InsertPosition(context.Background(),params);!errors.Is(err,db.failure) {t.Fatal("database rejection was not preserved",err)}
}
func TestPublicValuesStillValidate(t *testing.T) {
 wire:=[]byte{0x3f,0xf0,0,0,0,0,0,0,0x40,0,0,0,0,0,0,0}
 position:=values.Point{X:1,Y:2}
 input:=pgsidcheck.PublicPointWritesCheckInput{Position:values.KnownCheckValue(position),Expected:values.KnownCheckValue(wire)}
 if err:=pgsidcheck.ValidatePublicPointWritesChecks(input);err!=nil {t.Fatal(err)}
 wrong:=[]byte{0}
 input.Expected=values.KnownCheckValue(wrong)
 if err:=pgsidcheck.ValidatePublicPointWritesChecks(input);err==nil {t.Fatal("public point CHECK did not reject wrong wire bytes")}
}
`,
    )
    await writeFile(
      join(root, 'generated/queries/internal/pgsidcheck/point_payload_test.go'),
      `package pgsidcheck
import (
 "testing"
 checkruntime "github.com/racinette/pgsid/go/checkruntime"
)
func TestStoredPayloadStillValidates(t *testing.T) {
 wire:=[]byte{0x3f,0xf0,0,0,0,0,0,0,0x40,0,0,0,0,0,0,0}
 input:=publicPointWritesCheckInput{
  Position:checkKnownValue(checkruntime.MakePointBits(0x3ff0000000000000,0x4000000000000000)),
  Expected:checkKnownValue(wire),
 }
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicPointWritesChecks(input) }});err!=nil {t.Fatal(err)}
 wrong:=[]byte{0}
 input.Expected=checkKnownValue(wrong)
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicPointWritesChecks(input) }});err==nil {t.Fatal("portable point CHECK did not reject wrong wire bytes")}
}
`,
    )
    await writeGoEvaluatorFor(
      built,
      join(root, 'generated/queries/internal/pgsidcheck/point_payload_test.go'),
    )
    await run('go', ['test', '-mod=mod', '-p', '1', './...'], { cwd: root }).catch(
      (error: { stdout: string; stderr: string }) => {
        throw new Error(error.stdout + error.stderr, { cause: error })
      },
    )
  }, 300_000)
})
