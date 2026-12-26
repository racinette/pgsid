import { expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { buildProject } from '../support/declared-settings.js'
import { writeGoModule } from '../support/go-module.js'

it('preserves raw custom range and multirange query arguments and exposes SQL-coerced CHECK inputs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-custom-range-write-'))
  try {
    await mkdir(join(root, 'queries'))
    await writeFile(
      join(root, 'schema.sql'),
      `
CREATE TYPE write_span AS RANGE(subtype=int4);
CREATE DOMAIN saved_write AS write_span;
CREATE TABLE custom_writes(v write_span,w saved_write,m write_span_multirange,expected bool,
 CONSTRAINT scalar CHECK(isempty(v)=expected),CONSTRAINT domain_shape CHECK(isempty(w)=expected),CONSTRAINT multi CHECK(isempty(m)=expected));`,
    )
    await writeFile(
      join(root, 'queries/windows.sql'),
      '-- name: InsertWindow :exec\nINSERT INTO custom_writes(v,w,m,expected) VALUES(@v,@w,@m,@expected);\n',
    )
    await writeFile(
      join(root, 'pgsid.yaml'),
      `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: {plpgsql: false}
  codegen:
    go:
      schema: {outDir: generated/schema}
      queries:
        out:
          queries: generated/queries
`,
    )
    await writeGoModule(root, 'example.com/pgsid-fixture')
    const built = await buildProject({ baseDirectory: root })
    expect(built.state.diagnostics).toEqual([])
    await writeFile(
      join(root, 'generated/queries/windows/custom_test.go'),
      `package windows
import("reflect";"context";"errors";"testing";pgsidpgx "example.com/pgsid-fixture/generated/queries/pgsid/pgx";pgsidcheck "example.com/pgsid-fixture/generated/queries/internal/pgsidcheck";schema "example.com/pgsid-fixture/generated/schema/public";values "github.com/racinette/pgsid/go";"github.com/jackc/pgx/v5/pgconn")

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
type customDB struct{pgsidpgx.DBTX;args []any;calls int;failure error}
func(db *customDB)Exec(ctx context.Context,sql string,args ...any)(pgconn.CommandTag,error){db.calls++;db.args=args;return pgconn.NewCommandTag("INSERT 0 1"),db.failure}
func TestCustomWrites(t *testing.T){
 db:=&customDB{};queries:=New(db);v:=schema.MustNewWriteSpan(values.Inclusive[int32](1),values.Exclusive[int32](10));w:=schema.NewSavedWrite(v);m:=schema.NewWriteSpanMultirange([]schema.WriteSpan{v});expected:=false
 params:=InsertWindowParams{V:values.NullFromPtr(&v),W:values.NullFromPtr(&w),M:values.NullFromPtr(&m),Expected:values.NullFromPtr(&expected)}
 if err:=queries.InsertWindow(context.Background(),params);err!=nil{t.Fatal(err)}
 if db.calls!=1||len(db.args)!=4||!same(db.args[0], params.V)||!same(db.args[1], params.W)||!same(db.args[2], params.M)||!same(db.args[3], params.Expected){t.Fatal("raw parameters changed")}
 db.failure=errors.New("database custom range conversion failure");if err:=queries.InsertWindow(context.Background(),params);!errors.Is(err,db.failure){t.Fatal("database error lost",err)}
 input:=pgsidcheck.PublicCustomWritesCheckInput{V:values.KnownCheckValue(v),W:values.KnownCheckValue(w),M:values.KnownCheckValue(m),Expected:values.KnownCheckValue(expected)}
 if err:=pgsidcheck.ValidatePublicCustomWritesChecks(input);err!=nil{t.Fatal("SQL-coerced custom values",err)}
 expected=true;input.Expected=values.KnownCheckValue(expected);if err:=pgsidcheck.ValidatePublicCustomWritesChecks(input);err==nil{t.Fatal("wrong shape accepted")}
}
`,
    )
    await promisify(execFile)('go', ['test', '-mod=mod', '-p', '1', './...'], { cwd: root }).catch(
      (error: { stdout: string; stderr: string }) => {
        throw new Error(error.stdout + error.stderr, { cause: error })
      },
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 240_000)
