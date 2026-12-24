import { expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { buildProject } from '../support/declared-settings.js'
import { writeGoModule } from '../support/go-module.js'

it('preserves raw JSONPath parameters and validates explicit text casts before writes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-jsonpath-write-'))
  try {
    await mkdir(join(root, 'queries'))
    await writeFile(
      join(root, 'schema.sql'),
      `CREATE TABLE path_writes(path jsonpath,expected text,
      CONSTRAINT source CHECK(path::text COLLATE "C" IS NOT DISTINCT FROM expected COLLATE "C"),
      CONSTRAINT present CHECK(path IS NOT NULL));
      CREATE TABLE path_text_writes(source text,expected text,bypass boolean,
      CONSTRAINT canonical CHECK(CASE WHEN bypass THEN true ELSE source::jsonpath::text COLLATE "C" IS NOT DISTINCT FROM expected COLLATE "C" END));`,
    )
    await writeFile(
      join(root, 'queries/paths.sql'),
      '-- name: InsertPath :exec\nINSERT INTO path_writes(path,expected) VALUES(@path,@expected);\n-- name: InsertPathText :exec\nINSERT INTO path_text_writes(source,expected,bypass) VALUES(@source,@expected,@bypass);\n',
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
    const built = await buildProject({
      baseDirectory: root,
      settings: { defaultCollation: 'C', serverEncoding: 'UTF8' },
    })
    expect(built.state.diagnostics).toEqual([])
    await writeFile(
      join(root, 'generated/queries/paths/jsonpath_input_test.go'),
      `package paths
import (
 "reflect"
 "context"
 "errors"
 "testing"
 pgsidpgx "example.com/pgsid-fixture/generated/queries/pgsid/pgx"
 pgsidcheck "example.com/pgsid-fixture/generated/queries/internal/pgsidcheck"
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
func checksOf[T any](r T, e error) T {if e != nil {panic(e)};return r}
func checksOrNil[T any](r []T, e error) []T {if e != nil {return nil};return r}
type recordingPathDB struct { pgsidpgx.DBTX; arguments []any; calls int; failure error }
func(db *recordingPathDB)Exec(ctx context.Context,sql string,arguments ...any)(pgconn.CommandTag,error){db.calls++;db.arguments=arguments;return pgconn.NewCommandTag("INSERT 0 1"),db.failure}
func TestRawPathAssignment(t *testing.T){
 db:=&recordingPathDB{};queries:=New(db);settings:=values.Settings{ServerEncoding:values.Null[values.ServerEncoding]{V:values.ServerEncodingUTF8,Valid:true}};raw:=values.MustParseJSONPath(settings,"$.a");expected:="$.\\"a\\""
 given:=func() InsertPathParams { return InsertPathParams{Path:raw,Expected:values.NullFromPtr(&expected)} }
 if err:=queries.InsertPath(context.Background(),given());err!=nil||db.calls!=1{t.Fatal(err)}
 if len(db.arguments)!=2||!same(db.arguments[0], given().Path)||!same(db.arguments[1], given().Expected){t.Fatal("raw path parameters changed")}
 db.failure=&pgconn.PgError{Code:"22P02",Message:"refused by the database"}
 if err:=queries.InsertPath(context.Background(),given());!errors.Is(err,db.failure)||db.calls!=2{t.Fatal("database error lost",err)}
 // A path that a CHECK decides against is not sent.
 expected="$.a"
 if err:=queries.InsertPath(context.Background(),given());err==nil||errors.Is(err,db.failure)||db.calls!=2{t.Fatal("wrong text reached the database",err)}
}
func TestExplicitPathTextCast(t *testing.T){
 db:=&recordingPathDB{};queries:=New(db);source:="lax $";expected:="$";bypass:=false
 given:=func() InsertPathTextParams { return InsertPathTextParams{Source:values.NullFromPtr(&source),Expected:values.NullFromPtr(&expected),Bypass:values.NullFromPtr(&bypass)} }
 if err:=queries.InsertPathText(context.Background(),given());err!=nil||db.calls!=1{t.Fatal(err)}
 for _,c:=range []struct{source,state string}{{"(","42601"},{"1e131072","22003"}}{
  source=c.source;input:=pgsidcheck.PublicPathTextWritesCheckInput{Source:values.KnownCheckValue(source),Expected:values.KnownCheckValue(expected),Bypass:values.KnownCheckValue(bypass)}
  result:=checksOf(pgsidcheck.EvaluatePublicPathTextWritesChecks(input))[0]
  _,failure:=result.Result();sql,_:=failure.(interface{SQLState() string})
  if sql==nil||sql.SQLState()!=c.state{t.Fatal("path cast error lost",c,result)}
  before:=db.calls;if err:=queries.InsertPathText(context.Background(),given());err==nil||db.calls!=before{t.Fatal("invalid cast reached database",err)}
  bypass=true;if err:=queries.InsertPathText(context.Background(),given());err!=nil||db.calls!=before+1{t.Fatal("skipped cast failed",err)};bypass=false
 }
}
`,
    )
    await promisify(execFile)('go', ['test', '-mod=mod', '-p', '1', './...'], { cwd: root }).catch(
      (failure: { stdout: string; stderr: string }) => {
        throw new Error(failure.stdout + failure.stderr, { cause: failure })
      },
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 180_000)
