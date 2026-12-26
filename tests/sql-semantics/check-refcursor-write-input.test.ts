import { expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { buildProject } from '../support/declared-settings.js'
import { writeGoModule } from '../support/go-module.js'
it('preserves raw cursor parameters and validates portable wire constraints in Go', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-refcursor-write-'))
  try {
    await mkdir(join(root, 'queries'))
    await writeFile(
      join(root, 'schema.sql'),
      'CREATE DOMAIN cursor_edge AS refcursor;CREATE DOMAIN nested_cursor_edge AS cursor_edge;CREATE TABLE cursor_writes(position refcursor,domain_position nested_cursor_edge,expected bytea,CONSTRAINT position_wire CHECK(textsend(position::text)=expected),CONSTRAINT domain_position_wire CHECK(textsend(domain_position::text)=expected));\n',
    )
    await writeFile(
      join(root, 'queries/cursors.sql'),
      '-- name: InsertCursor :exec\nINSERT INTO cursor_writes(position,domain_position,expected) VALUES (@position,@domain_position,@expected);\n',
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
      join(root, 'generated/queries/cursors/cursor_input_test.go'),
      `package cursors
import (
 "reflect"
 "context"
 "errors"
 "strings"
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
type recordingCursorDB struct { pgsid.DBTX; arguments []any; calls int; failure error }
func (db *recordingCursorDB) Exec(ctx context.Context, sql string, arguments ...any) (pgconn.CommandTag,error) {
 db.calls++;db.arguments=arguments;return pgconn.NewCommandTag("INSERT 0 1"),db.failure
}
func TestRawParametersReachDatabase(t *testing.T) {
 db:=&recordingCursorDB{};queries:=New(db)
 position:=values.NewRefcursor(strings.Repeat("a",256));domainPosition:=schema.NewNestedCursorEdge(position);wire:=[]byte(position.Name())
 params:=InsertCursorParams{Position:values.NullFromPtr(&position),DomainPosition:values.NullFromPtr(&domainPosition),Expected:values.NullFromPtr(&wire)}
 if err:=queries.InsertCursor(context.Background(),params);err!=nil {t.Fatal(err)}
 if db.calls!=1 || len(db.arguments)!=3 || !same(db.arguments[0], params.Position) || !same(db.arguments[1], params.DomainPosition) || !same(db.arguments[2], params.Expected) {t.Fatal("raw cursor parameters changed")}
 wrong:=[]byte("wrong");params.Expected=values.NullFromPtr(&wrong)
 if err:=queries.InsertCursor(context.Background(),params);err==nil || db.calls!=1 {t.Fatal("portable wrong cursor wire reached database",err)}
 params.Expected=values.NullFromPtr(&wire);position=values.NewRefcursor(string([]byte{0}))
 db.failure=errors.New("database cursor encoding rejection")
 if err:=queries.InsertCursor(context.Background(),params);!errors.Is(err,db.failure) || db.calls!=2 {t.Fatal("database rejection lost",err)}
}
func checksOf[C any](checks []C, err error) []C {
 if err!=nil {return nil}
 return checks
}
func resultDecided(check interface{ Result() (values.Null[bool], values.CheckFailure) }) bool {
 _,failure:=check.Result();_,sql:=failure.(interface{SQLState() string})
 return failure==nil || sql
}
func TestCoercedCursorInputs(t *testing.T) {
 position:=values.NewRefcursor("ascii_name");domainPosition:=schema.NewNestedCursorEdge(position);wire:=[]byte(position.Name())
 input:=pgsidcheck.PublicCursorWritesCheckInput{Position:values.KnownCheckValue(position),DomainPosition:values.KnownCheckValue(domainPosition),Expected:values.KnownCheckValue(wire)}
 if err:=pgsidcheck.ValidatePublicCursorWritesChecks(input);err!=nil {t.Fatal(err)}
 wrong:=[]byte("wrong");input.Expected=values.KnownCheckValue(wrong)
 if err:=pgsidcheck.ValidatePublicCursorWritesChecks(input);err==nil {t.Fatal("wrong cursor bytes accepted")}
 input.Expected=values.KnownCheckValue(wire)
 position=values.NewRefcursor("é😀");input.Position=values.KnownCheckValue(position)
 for _,check:=range checksOf(pgsidcheck.EvaluatePublicCursorWritesChecks(input)) {if check.Constraint()=="position_wire" && resultDecided(check) {t.Fatal("session-dependent cursor wire became definite")}}
 for _,invalid:=range []string{string([]byte{0}),string([]byte{255})} {
  input.Position=values.KnownCheckValue(values.NewRefcursor(invalid))
  for _,check:=range checksOf(pgsidcheck.EvaluatePublicCursorWritesChecks(input)) {if check.Constraint()=="position_wire" && resultDecided(check) {t.Fatal("invalid cursor encoding became definite")}}
 }
 var omitted pgsidcheck.PublicCursorWritesCheckInput;input.Position=omitted.Position
 for _,check:=range checksOf(pgsidcheck.EvaluatePublicCursorWritesChecks(input)) {if check.Constraint()=="position_wire" && resultDecided(check) {t.Fatal("missing cursor input became definite")}}
}
`,
    )
    await promisify(execFile)('go', ['test', '-mod=mod', '-p', '1', './...'], { cwd: root }).catch(
      (e: { stdout: string; stderr: string }) => {
        throw new Error(e.stdout + e.stderr, { cause: e })
      },
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 300_000)
