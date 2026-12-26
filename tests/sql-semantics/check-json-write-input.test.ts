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

it('validates JSON query parameters before sending and validates SQL-coerced Go wrappers without trusting cached type metadata', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-json-write-'))
  try {
    await mkdir(join(root, 'queries'))
    await writeFile(
      join(root, 'schema.sql'),
      `CREATE DOMAIN document_value AS json;CREATE DOMAIN nested_document AS document_value;
      CREATE TABLE json_writes(document json,domain_document nested_document,expected_kind text COLLATE "C",expected_source text COLLATE "C",
      CONSTRAINT shape CHECK(json_typeof(document) COLLATE "C"=expected_kind),
      CONSTRAINT domain_shape CHECK(json_typeof(domain_document) COLLATE "C"=expected_kind),
      CONSTRAINT source CHECK(document::text COLLATE "C"=expected_source),
      CONSTRAINT present CHECK(document IS NOT NULL));
      CREATE TABLE json_text_writes(source_text text,expected_text text,bypass boolean,
      CONSTRAINT canonical CHECK(CASE WHEN bypass THEN true ELSE source_text::nested_document::text COLLATE "C"=expected_text COLLATE "C" END));
      CREATE TABLE json_field_writes(document nested_document,field_name text,expected_text text,bypass boolean,
      CONSTRAINT field_value CHECK(CASE WHEN bypass THEN true ELSE (document->>field_name) COLLATE "C" IS NOT DISTINCT FROM expected_text COLLATE "C" END));\n`,
    )
    await writeFile(
      join(root, 'queries/documents.sql'),
      '-- name: InsertDocument :exec\nINSERT INTO json_writes(document,domain_document,expected_kind,expected_source) VALUES (@document,@domain_document,@expected_kind,@expected_source);\n-- name: InsertDocumentText :exec\nINSERT INTO json_text_writes(source_text,expected_text,bypass) VALUES (@source_text,@expected_text,@bypass);\n-- name: InsertDocumentField :exec\nINSERT INTO json_field_writes(document,field_name,expected_text,bypass) VALUES (@document,@field_name,@expected_text,@bypass);\n',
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
      join(root, 'generated/queries/documents/json_input_test.go'),
      `package documents
import (
 "reflect"
 "context"
 "errors"
 "testing"
 pgsidpgx "example.com/pgsid-fixture/generated/queries/pgsid/pgx"
 pgsidcheck "example.com/pgsid-fixture/generated/queries/internal/pgsidcheck"
 schema "example.com/pgsid-fixture/generated/schema/public"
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
func documentText(t *testing.T,text string) values.JSON[any]{document,err:=values.ParseJSON[any](values.Settings{ServerEncoding:values.Null[values.ServerEncoding]{V:values.ServerEncodingUTF8,Valid:true}},text);if err!=nil{t.Fatal(err)};return document}
type recordingJSONDB struct {pgsidpgx.DBTX;arguments []any;calls int;failure error}
func(db *recordingJSONDB)Exec(ctx context.Context,sql string,arguments ...any)(pgconn.CommandTag,error){db.calls++;db.arguments=arguments;return pgconn.NewCommandTag("INSERT 0 1"),db.failure}
func TestRawJSONReachesDatabase(t *testing.T){
 db:=&recordingJSONDB{};queries:=New(db)
 document:=documentText(t,"{\\"a\\":9007199254740993,\\"a\\":2}");domainDocument:=schema.NewNestedDocument(document);kind:="object";source:=document.String()
 given:=func() InsertDocumentParams { return InsertDocumentParams{Document:document,DomainDocument:values.NullFromPtr(&domainDocument),ExpectedKind:values.NullFromPtr(&kind),ExpectedSource:values.NullFromPtr(&source)} }
 if err:=queries.InsertDocument(context.Background(),given());err!=nil{t.Fatal(err)}
 if db.calls!=1 || len(db.arguments)!=4 || !same(db.arguments[0], given().Document) || !same(db.arguments[1], given().DomainDocument) || !same(db.arguments[2], given().ExpectedKind) || !same(db.arguments[3], given().ExpectedSource){t.Fatal("raw JSON parameters changed")}
 invalid:=given();invalid.Document=documentText(t,"[1]")
 if err:=queries.InsertDocument(context.Background(),invalid);err==nil || db.calls!=1{t.Fatal("violating JSON query reached database",err)}
 db.failure=errors.New("database JSON input rejection")
 if err:=queries.InsertDocument(context.Background(),given());!errors.Is(err,db.failure) || db.calls!=2{t.Fatal("database JSON error lost",err)}
}
func TestPublicJSONInputs(t *testing.T){
 source:="{\\"a\\":9007199254740993,\\"a\\":2}";kind:="object";document:=documentText(t,source);domainDocument:=schema.NewNestedDocument(document)
 input:=pgsidcheck.PublicJsonWritesCheckInput{Document:values.KnownCheckValue(document),DomainDocument:values.KnownCheckValue(domainDocument),ExpectedKind:values.KnownCheckValue(kind),ExpectedSource:values.KnownCheckValue(source)}
 if err:=pgsidcheck.ValidatePublicJsonWritesChecks(input);err!=nil{t.Fatal(err)}
 kind="array";input.ExpectedKind=values.KnownCheckValue(kind)
 if err:=pgsidcheck.ValidatePublicJsonWritesChecks(input);err==nil{t.Fatal("wrong JSON shape accepted")}
 kind="object";input.ExpectedKind=values.KnownCheckValue(kind)
 input.Document=values.NullCheckValue[values.JSON[any]]()
 if err:=pgsidcheck.ValidatePublicJsonWritesChecks(input);err==nil{t.Fatal("SQL NULL passed required presence")}
 input.Document=values.CheckValueOf[values.JSON[any]](nil)
 if err:=pgsidcheck.ValidatePublicJsonWritesChecks(input);err==nil{t.Fatal("nil document passed required presence")}
 var null values.JSON[any];domainNull:=schema.NewNestedDocument(null);kind="null";source="null";input.ExpectedKind=values.KnownCheckValue(kind);input.ExpectedSource=values.KnownCheckValue(source)
 input.Document=values.KnownCheckValue(null);input.DomainDocument=values.KnownCheckValue(domainNull)
 if err:=pgsidcheck.ValidatePublicJsonWritesChecks(input);err!=nil{t.Fatal("JSON null document was treated as SQL NULL",err)}
}
func TestJSONTextCastsBeforeWrites(t *testing.T){
 db:=&recordingJSONDB{};queries:=New(db);source:="[1, 2]";expected:=source;bypass:=false
 given:=func() InsertDocumentTextParams { return InsertDocumentTextParams{SourceText:values.NullFromPtr(&source),ExpectedText:values.NullFromPtr(&expected),Bypass:values.NullFromPtr(&bypass)} }
 if err:=queries.InsertDocumentText(context.Background(),given());err!=nil || db.calls!=1{t.Fatal("valid JSON text failed",err)}
 if !same(db.arguments[0], given().SourceText) || !same(db.arguments[1], given().ExpectedText) || !same(db.arguments[2], given().Bypass){t.Fatal("raw text parameters changed")}
 expected="[]"
 if err:=queries.InsertDocumentText(context.Background(),given());err==nil || db.calls!=1{t.Fatal("wrong JSON source reached database",err)}
 source="[1,]";expected=source
 if err:=queries.InsertDocumentText(context.Background(),given());err==nil || db.calls!=1{t.Fatal("JSON syntax error reached database",err)}
 bypass=true
 if err:=queries.InsertDocumentText(context.Background(),given());err!=nil || db.calls!=2{t.Fatal("skipped JSON cast failed",err)}
 bypass=false;db.failure=&pgconn.PgError{Code:"22021",Message:"invalid input encoding"}
 for _,invalid:=range []string{string([]byte{0}),string([]byte{255})}{source=invalid;before:=db.calls;if err:=queries.InsertDocumentText(context.Background(),given());!errors.Is(err,db.failure)||db.calls!=before+1{t.Fatal("raw encoding error replaced locally",err)}}
}
func TestJSONFieldValues(t *testing.T){
 key:="a";expected:="last";bypass:=false;source:=${JSON.stringify('{"a":"first","a":"last"}')}
 document:=documentText(t,source)
 input:=pgsidcheck.PublicJsonFieldWritesCheckInput{Document:values.KnownCheckValue(schema.NewNestedDocument(document)),FieldName:values.KnownCheckValue(key),ExpectedText:values.KnownCheckValue(expected),Bypass:values.KnownCheckValue(bypass)}
 if err:=pgsidcheck.ValidatePublicJsonFieldWritesChecks(input);err!=nil{t.Fatal(err)}
 expected="wrong";input.ExpectedText=values.KnownCheckValue(expected)
 if err:=pgsidcheck.ValidatePublicJsonFieldWritesChecks(input);err==nil{t.Fatal("wrong JSON field accepted")}
 for _,c:=range []struct{source,state string}{
  {${JSON.stringify('{"a":1,"bad":"\\u0000"}')},"22P05"},
  {${JSON.stringify('{"a":1,"bad":"\\ud800"}')},"22P02"},
  {${JSON.stringify('{"a":1,"bad":"\\u00e9"}')},""},
 }{
  document=documentText(t,c.source);input.Document=values.KnownCheckValue(schema.NewNestedDocument(document))
  _,failure:=checksOf(pgsidcheck.EvaluatePublicJsonFieldWritesChecks(input))[0].Result()
  sql,isSQL:=failure.(interface{ SQLState() string })
  if c.state=="" {if failure==nil||isSQL{t.Fatal("missing encoding context became definite",failure)}} else if !isSQL||sql.SQLState()!=c.state{t.Fatal("JSON decoding error lost",failure)}
 }
 bypass=true;input.Bypass=values.KnownCheckValue(bypass)
 if err:=pgsidcheck.ValidatePublicJsonFieldWritesChecks(input);err!=nil{t.Fatal("skipped JSON extraction failed",err)}
 db:=&recordingJSONDB{};queries:=New(db);raw:=schema.NewNestedDocument(documentText(t,source));bypass=false
 given:=func() InsertDocumentFieldParams { return InsertDocumentFieldParams{Document:values.NullFromPtr(&raw),FieldName:values.NullFromPtr(&key),ExpectedText:values.NullFromPtr(&expected),Bypass:values.NullFromPtr(&bypass)} }
 if err:=queries.InsertDocumentField(context.Background(),given());err==nil||db.calls!=0{t.Fatal("violating JSON field reached database",err)}
 expected="last"
 if err:=queries.InsertDocumentField(context.Background(),given());err!=nil||db.calls!=1{t.Fatal("valid JSON field input failed",err)}
 if !same(db.arguments[0], given().Document)||!same(db.arguments[1], given().FieldName)||!same(db.arguments[2], given().ExpectedText)||!same(db.arguments[3], given().Bypass){t.Fatal("raw JSON extraction parameters changed")}
}
`,
    )
    await writeFile(
      join(root, 'generated/queries/internal/pgsidcheck/check_results_test.go'),
      goCheckResultHelpers('pgsidcheck'),
    )
    await writeFile(
      join(root, 'generated/queries/internal/pgsidcheck/json_payload_test.go'),
      `package pgsidcheck
import (
 "testing"
 checkruntime "github.com/racinette/pgsid/go/checkruntime"
)
func checksOf[T any](r T, e error) T {if e != nil {panic(e)};return r}
func checksOrNil[T any](r []T, e error) []T {if e != nil {return nil};return r}
func TestCoercedJSONInputs(t *testing.T){
 source:="{\\"a\\":9007199254740993,\\"a\\":2}";kind:="object";value:=checkruntime.MakeJsonValue(source)
 input:=publicJsonWritesCheckInput{Document:checkKnownValue(value),DomainDocument:checkKnownValue(value),ExpectedKind:checkKnownValue(kind),ExpectedSource:checkKnownValue(source)}
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicJsonWritesChecks(input) }});err!=nil{t.Fatal(err)}
 kind="array";input.ExpectedKind=checkKnownValue(kind)
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicJsonWritesChecks(input) }});err==nil{t.Fatal("wrong JSON shape accepted")}
 kind="object";input.ExpectedKind=checkKnownValue(kind);value.Value.Kind=3;value.Value.Depth=10000;input.Document=checkKnownValue(value)
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicJsonWritesChecks(input) }});err!=nil{t.Fatal("cached metadata was trusted",err)}
 for _,bad:=range []checkruntime.JsonValue{{},{Kind:checkruntime.JsonValueValue},{Kind:checkruntime.JsonValueValue,Value:checkruntime.JsonPayload{Source:"[1,]"}},{Kind:checkruntime.JsonValueValue,Value:checkruntime.JsonPayload{Source:string([]byte{255})}},{Kind:checkruntime.JsonValueValue,Value:checkruntime.JsonPayload{Source:string([]byte{0})}}}{
  input.Document=checkKnownValue(bad)
  for _,check:=range checksOrNil(evaluatePublicJsonWritesChecks(input)){if check.Constraint()!="domain_shape" && resultDecided(check){t.Fatal("invalid JSON became definite",check)}}
 }
 input.Document=checkNullValue[checkruntime.JsonValue]()
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicJsonWritesChecks(input) }});err==nil{t.Fatal("SQL NULL passed required presence")}
 input.Document=checkKnownValue(checkruntime.JsonValue{Kind:checkruntime.JsonValueError,Error:checkruntime.MakeSqlError(${parseInt('22003', 36)})})
 for _,check:=range checksOf(evaluatePublicJsonWritesChecks(input)){if check.Constraint()!="domain_shape" && resultCode(check)!="22003"{t.Fatal("JSON error lost",check)}}
}
`,
    )
    await writeGoEvaluatorFor(
      built,
      join(root, 'generated/queries/internal/pgsidcheck/json_payload_test.go'),
    )
    await promisify(execFile)('go', ['test', '-mod=mod', '-p', '1', './...'], { cwd: root }).catch(
      (e: { stdout: string; stderr: string }) => {
        throw new Error(e.stdout + e.stderr, { cause: e })
      },
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 240000)
