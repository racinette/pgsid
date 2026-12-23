import { expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { buildProject } from '../support/declared-settings.js'
import { writeGoModule } from '../support/go-module.js'

it('preserves raw XML parameters and validates explicit text casts before writes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-xml-write-'))
  try {
    await mkdir(join(root, 'queries'))
    await writeFile(
      join(root, 'schema.sql'),
      `CREATE TABLE xml_writes(xml xml,expected text,
      CONSTRAINT source CHECK(xml::text COLLATE "C" IS NOT DISTINCT FROM expected COLLATE "C"),
      CONSTRAINT present CHECK(xml IS NOT NULL));
      CREATE TABLE xml_text_writes(source text,expected text,bypass boolean,
      CONSTRAINT canonical CHECK(CASE WHEN bypass THEN true ELSE source::xml::text COLLATE "C" IS NOT DISTINCT FROM expected COLLATE "C" END));`,
    )
    await writeFile(
      join(root, 'queries/xmls.sql'),
      '-- name: InsertXml :exec\nINSERT INTO xml_writes(xml,expected) VALUES(@xml,@expected);\n-- name: InsertXmlText :exec\nINSERT INTO xml_text_writes(source,expected,bypass) VALUES(@source,@expected,@bypass);\n',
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
      settings: { defaultCollation: 'C', serverEncoding: 'UTF8', xmlOption: 'content' },
    })
    expect(built.state.diagnostics).toEqual([])
    await writeFile(
      join(root, 'generated/queries/xmls/xml_input_test.go'),
      `package xmls
import (
 "reflect"
 "context"
 "errors"
 "testing"
 pgsidcheck "example.com/pgsid-fixture/generated/queries/internal/pgsidcheck"
 pgsidpgx "example.com/pgsid-fixture/generated/queries/pgsid/pgx"
 pgsid "github.com/racinette/pgsid/go"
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
type recordingXmlDB struct { pgsidpgx.DBTX; arguments []any; calls int; failure error }
func(db *recordingXmlDB)Exec(ctx context.Context,sql string,arguments ...any)(pgconn.CommandTag,error){db.calls++;db.arguments=arguments;return pgconn.NewCommandTag("INSERT 0 1"),db.failure}
var utf8=pgsid.Settings{ServerEncoding:pgsid.Null[pgsid.ServerEncoding]{V:pgsid.ServerEncodingUTF8,Valid:true}}
func TestRawXmlAssignment(t *testing.T){
 db:=&recordingXmlDB{};queries:=New(db);raw:=pgsid.MustParseXMLContent(utf8,"<r/>");expected:="deliberately wrong"
 var violated interface{ SQLState() string }
 given:=func() InsertXmlParams { return InsertXmlParams{Xml:raw,Expected:pgsid.NullFromPtr(&expected)} }
 if err:=queries.InsertXml(context.Background(),given());!errors.As(err,&violated)||violated.SQLState()!="23514"||db.calls!=0{t.Fatal("violation reached database",err)}
 expected="<r/>";if err:=queries.InsertXml(context.Background(),given());err!=nil||db.calls!=1{t.Fatal(err)}
 if len(db.arguments)!=2||!same(db.arguments[0], given().Xml)||!same(db.arguments[1], given().Expected){t.Fatal("raw xml parameters changed")}
 db.failure=&pgconn.PgError{Code:"2200N",Message:"invalid xml"};raw=pgsid.UnwrapXML("<r>");expected="<r>"
 if err:=queries.InsertXml(context.Background(),given());!errors.Is(err,db.failure)||db.calls!=2{t.Fatal("database conversion error lost",err)}
}
func TestExplicitXmlTextCast(t *testing.T){
 db:=&recordingXmlDB{};queries:=New(db);source:="<r/>";expected:="<r/>";bypass:=false
 given:=func() InsertXmlTextParams { return InsertXmlTextParams{Source:pgsid.NullFromPtr(&source),Expected:pgsid.NullFromPtr(&expected),Bypass:pgsid.NullFromPtr(&bypass)} }
 if err:=queries.InsertXmlText(context.Background(),given());err!=nil||db.calls!=1{t.Fatal(err)}
 for _,c:=range []struct{source,state string}{{"<r>","2200N"},{"<!--bad--->","2200N"}}{
  source=c.source;input:=pgsidcheck.PublicXmlTextWritesCheckInput{Source:pgsid.KnownCheckValue(source),Expected:pgsid.KnownCheckValue(expected),Bypass:pgsid.KnownCheckValue(bypass)}
  results,e:=pgsidcheck.EvaluatePublicXmlTextWritesChecks(input);if e!=nil{panic(e)}
  _,failure:=results[0].Result()
  if sql,ok:=failure.(interface{ SQLState() string });!ok||sql.SQLState()!=c.state{t.Fatal("xml cast error lost",c,failure)}
  before:=db.calls;if err:=queries.InsertXmlText(context.Background(),given());err==nil||db.calls!=before{t.Fatal("invalid cast reached database",err)}
  bypass=true;if err:=queries.InsertXmlText(context.Background(),given());err!=nil||db.calls!=before+1{t.Fatal("skipped cast failed",err)};bypass=false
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
