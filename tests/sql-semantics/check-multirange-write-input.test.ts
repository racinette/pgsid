import { expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { buildProject } from '../support/declared-settings.js'
import { writeGoModule } from '../support/go-module.js'

it('preserves raw multirange query arguments and database rejection while exposing typed SQL-coerced CHECK inputs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-multirange-write-'))
  try {
    await mkdir(join(root, 'queries'))
    await writeFile(
      join(root, 'schema.sql'),
      `CREATE DOMAIN retained_span AS int4multirange;CREATE DOMAIN nested_span AS retained_span;
   CREATE TABLE multirange_writes(span int4multirange,domain_span nested_span,expected boolean,
    CONSTRAINT span_shape CHECK(isempty(span)=expected),CONSTRAINT domain_shape CHECK(isempty(domain_span)=expected));\n`,
    )
    await writeFile(
      join(root, 'queries/windows.sql'),
      '-- name: InsertWindow :exec\nINSERT INTO multirange_writes(span,domain_span,expected) VALUES(@span,@domain_span,@expected);\n',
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
      join(root, 'generated/queries/windows/range_test.go'),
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
type rangeDB struct{pgsidpgx.DBTX;args []any;calls int;failure error}
func(db *rangeDB)Exec(ctx context.Context,sql string,args ...any)(pgconn.CommandTag,error){db.calls++;db.args=args;return pgconn.NewCommandTag("INSERT 0 1"),db.failure}
func TestMultirangeWrites(t *testing.T){
 db:=&rangeDB{};queries:=New(db);span:=values.Multirange[int32]{values.RangeOf(values.Inclusive[int32](1),values.Exclusive[int32](10))};var domain schema.NestedSpan=span;expected:=false
 params:=InsertWindowParams{Span:values.NullFromPtr(&span),DomainSpan:values.NullFromPtr(&domain),Expected:values.NullFromPtr(&expected)}
 if err:=queries.InsertWindow(context.Background(),params);err!=nil{t.Fatal(err)}
 if db.calls!=1||len(db.args)!=3||!same(db.args[0], params.Span)||!same(db.args[1], params.DomainSpan)||!same(db.args[2], params.Expected){t.Fatal("raw parameters changed")}
 db.failure=errors.New("database range input failure");if err:=queries.InsertWindow(context.Background(),params);!errors.Is(err,db.failure){t.Fatal("database error lost",err)}
 input:=pgsidcheck.PublicMultirangeWritesCheckInput{Span:values.KnownCheckValue(span),DomainSpan:values.KnownCheckValue(domain),Expected:values.KnownCheckValue(expected)}
 if err:=pgsidcheck.ValidatePublicMultirangeWritesChecks(input);err!=nil{t.Fatal("typed range",err)}
 expected=true;input.Expected=values.KnownCheckValue(expected);if err:=pgsidcheck.ValidatePublicMultirangeWritesChecks(input);err==nil{t.Fatal("wrong range shape was accepted")}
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
}, 180000)
