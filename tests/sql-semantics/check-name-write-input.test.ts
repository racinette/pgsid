import { expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { buildProject } from '../support/declared-settings.js'
import { writeGoModule } from '../support/go-module.js'
it('preserves raw name parameters for database coercion and validates explicitly SQL-coerced public inputs in Go', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-name-write-'))
  try {
    await mkdir(join(root, 'queries'))
    await writeFile(
      join(root, 'schema.sql'),
      'CREATE DOMAIN name_edge AS name COLLATE "C";CREATE DOMAIN nested_name_edge AS name_edge;CREATE TABLE name_writes(position name COLLATE "C",domain_position nested_name_edge,expected bytea,CONSTRAINT position_wire CHECK(namesend(position)=expected),CONSTRAINT domain_position_wire CHECK(namesend(domain_position)=expected));\n',
    )
    await writeFile(
      join(root, 'queries/names.sql'),
      '-- name: InsertName :exec\nINSERT INTO name_writes(position,domain_position,expected) VALUES (@position,@domain_position,@expected);\n',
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
      join(root, 'generated/queries/names/name_input_test.go'),
      `package names
import (
 "reflect"
 "context"
 "errors"
 "strings"
 "testing"
 pgsidpgx "example.com/pgsid-fixture/generated/queries/pgsid/pgx"
 pgsidcheck "example.com/pgsid-fixture/generated/queries/internal/pgsidcheck"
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
		return reflect.DeepEqual(sent, pgsidpgx.Value(nullable)) || reflect.DeepEqual(sent, pgsidpgx.JSONValue(nullable))
	}
	return reflect.DeepEqual(sent, param)
}
var utf8=values.Settings{ServerEncoding:values.Null[values.ServerEncoding]{V:values.ServerEncodingUTF8,Valid:true},MaxIdentifierBytes:values.Null[values.MaxIdentifierBytes]{V:63,Valid:true}}
func checksOf[T any](r T, e error) T {if e != nil {panic(e)};return r}
func checksOrNil[T any](r []T, e error) []T {if e != nil {return nil};return r}
func checkResultDecided(check interface{ Result() (values.Null[bool], values.CheckFailure) }) bool {
 _,failure:=check.Result()
 if failure==nil {return true}
 _,sql:=failure.(interface{ SQLState() string })
 return sql
}
type recordingNameDB struct { pgsidpgx.DBTX; arguments []any; calls int; failure error }
func (db *recordingNameDB) Exec(ctx context.Context, sql string, arguments ...any) (pgconn.CommandTag,error) {
 db.calls++;db.arguments=arguments;return pgconn.NewCommandTag("INSERT 0 1"),db.failure
}
func TestRawParametersReachDatabase(t *testing.T) {
 db:=&recordingNameDB{};queries:=New(db)
 position:=strings.Repeat("a",256);domainPosition:=schema.MustNewNestedNameEdge(utf8,position);wire:=[]byte("x")
 params:=InsertNameParams{Position:values.NullFromPtr(&position),DomainPosition:values.NullFromPtr(&domainPosition),Expected:values.NullFromPtr(&wire)}
 if err:=queries.InsertName(context.Background(),params);err!=nil {t.Fatal(err)}
 if db.calls!=1 || len(db.arguments)!=3 || !same(db.arguments[0], params.Position) || !same(db.arguments[1], params.DomainPosition) || !same(db.arguments[2], params.Expected) {t.Fatal("raw name parameters changed")}
 db.failure=errors.New("database name CHECK rejection")
 if err:=queries.InsertName(context.Background(),params);!errors.Is(err,db.failure) {t.Fatal("database rejection lost",err)}
}
func TestCoercedNameInputs(t *testing.T) {
 position:="ascii_name";domainPosition:=schema.MustNewNestedNameEdge(utf8,position);wire:=[]byte(position)
 input:=pgsidcheck.PublicNameWritesCheckInput{Position:values.KnownCheckValue(position),DomainPosition:values.KnownCheckValue(domainPosition),Expected:values.KnownCheckValue(wire)}
 if err:=pgsidcheck.ValidatePublicNameWritesChecks(input);err!=nil {t.Fatal(err)}
 wrong:=[]byte("wrong");input.Expected=values.KnownCheckValue(wrong)
 if err:=pgsidcheck.ValidatePublicNameWritesChecks(input);err==nil {t.Fatal("wrong name bytes accepted")}
 input.Expected=values.KnownCheckValue(wire)
 position="é😀";input.Position=values.KnownCheckValue(position)
 for _,check:=range checksOrNil(pgsidcheck.EvaluatePublicNameWritesChecks(input)) {if check.Constraint()=="position_wire" && checkResultDecided(check) {t.Fatal("session-dependent name wire became definite")}}
 for _,invalid:=range []string{string([]byte{0}),string([]byte{255})} {
  input.Position=values.KnownCheckValue(invalid)
  for _,check:=range checksOrNil(pgsidcheck.EvaluatePublicNameWritesChecks(input)) {if check.Constraint()=="position_wire" && checkResultDecided(check) {t.Fatal("invalid name encoding became definite")}}
 }
 input.Position=values.CheckValue[string]{}
 for _,check:=range checksOrNil(pgsidcheck.EvaluatePublicNameWritesChecks(input)) {if check.Constraint()=="position_wire" && checkResultDecided(check) {t.Fatal("missing name input became definite")}}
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
