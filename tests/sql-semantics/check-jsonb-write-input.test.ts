import { expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { buildProject } from '../support/declared-settings.js'
import { writeGoEvaluatorFor } from '../support/go-evaluator.js'
import { goCheckResultHelpers } from '../support/go-check-results.js'
import { PGlite } from '@electric-sql/pglite'
import { writeGoModule } from '../support/go-module.js'

it('validates SQL-coerced Go JSONB graphs and checks JSONB query parameters before forwarding unchanged', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-jsonb-write-'))
  try {
    const oracle = await PGlite.create()
    try {
      expect((await oracle.query('SHOW server_encoding')).rows).toEqual([
        { server_encoding: 'UTF8' },
      ])
      await oracle.exec('CREATE TABLE text_cast_witness(source_text text,expected_source text)')
      await oracle.query('INSERT INTO text_cast_witness VALUES($1,$2),($1,$3)', [
        '"\\u00e9"',
        '{"a": 2}',
        '"é"',
      ])
      expect(
        (
          await oracle.query<{ matches: boolean }>(
            'SELECT source_text::jsonb::text COLLATE "C"=expected_source COLLATE "C" AS matches FROM text_cast_witness',
          )
        ).rows,
      ).toEqual([{ matches: false }, { matches: true }])
    } finally {
      await oracle.close()
    }
    await mkdir(join(root, 'queries'))
    await writeFile(
      join(root, 'schema.sql'),
      `CREATE DOMAIN stored_document AS jsonb;CREATE DOMAIN retained_document AS stored_document;
  CREATE TABLE jsonb_writes(document jsonb,domain_document retained_document,expected_kind text COLLATE "C",expected_source text COLLATE "C",
  CONSTRAINT shape CHECK(jsonb_typeof(document) COLLATE "C"=expected_kind),
  CONSTRAINT domain_shape CHECK(jsonb_typeof(domain_document) COLLATE "C"=expected_kind),
  CONSTRAINT source CHECK(document::text COLLATE "C"=expected_source),
  CONSTRAINT present CHECK(document IS NOT NULL));
  CREATE TABLE jsonb_text_writes(source_text text,expected_source text,bypass boolean,
  CONSTRAINT canonical CHECK(CASE WHEN bypass THEN true ELSE source_text::retained_document::text COLLATE "C"=expected_source COLLATE "C" END));
  CREATE TABLE jsonb_field_writes(document retained_document,field_name text,expected_text text,expected_exists boolean,bypass boolean,
  CONSTRAINT field_text CHECK(CASE WHEN bypass THEN true ELSE (document->>field_name) COLLATE "C" IS NOT DISTINCT FROM expected_text COLLATE "C" END),
  CONSTRAINT key_exists CHECK(CASE WHEN bypass THEN true ELSE (document ? field_name) IS NOT DISTINCT FROM expected_exists END));
  CREATE TABLE jsonb_relation_writes(lhs retained_document,rhs jsonb,expected_equal boolean,expected_contains boolean,expected_order integer,bypass boolean,
  CONSTRAINT same_value CHECK(CASE WHEN bypass THEN true ELSE (lhs=rhs) IS NOT DISTINCT FROM expected_equal END),
  CONSTRAINT includes_value CHECK(CASE WHEN bypass THEN true ELSE (lhs @> rhs) IS NOT DISTINCT FROM expected_contains END),
  CONSTRAINT compared_value CHECK(CASE WHEN bypass THEN true ELSE jsonb_cmp(lhs,rhs) IS NOT DISTINCT FROM expected_order END));
  CREATE TABLE jsonb_scalar_writes(numeric_document retained_document,boolean_document jsonb,expected_count integer,expected_flag boolean,expected_numeric text,bypass boolean,
  CONSTRAINT rounded_count CHECK(CASE WHEN bypass THEN true ELSE numeric_document::int4 IS NOT DISTINCT FROM expected_count END),
  CONSTRAINT flag_value CHECK(CASE WHEN bypass THEN true ELSE boolean_document::bool IS NOT DISTINCT FROM expected_flag END),
  CONSTRAINT limited_numeric CHECK(CASE WHEN bypass THEN true ELSE encode(numeric_send(numeric_document::numeric(6,2)),'hex') COLLATE "C" IS NOT DISTINCT FROM expected_numeric COLLATE "C" END));
  CREATE TABLE jsonb_edit_writes(lhs retained_document,rhs jsonb,key_name text,element_index integer,expected_concat jsonb,expected_key jsonb,expected_index jsonb,bypass boolean,
  CONSTRAINT merged_document CHECK(CASE WHEN bypass THEN true ELSE (lhs||rhs) IS NOT DISTINCT FROM expected_concat END),
  CONSTRAINT without_key CHECK(CASE WHEN bypass THEN true ELSE (lhs-key_name) IS NOT DISTINCT FROM expected_key END),
  CONSTRAINT without_index CHECK(CASE WHEN bypass THEN true ELSE (lhs-element_index) IS NOT DISTINCT FROM expected_index END));
  CREATE TYPE conversion_label AS ENUM('plain');
  CREATE FUNCTION conversion_label_json(conversion_label) RETURNS json LANGUAGE SQL IMMUTABLE STRICT AS $$ SELECT '"custom"'::json $$;
  CREATE CAST(conversion_label AS json) WITH FUNCTION conversion_label_json(conversion_label);
  CREATE TABLE jsonb_conversion_boundaries(label conversion_label,expected jsonb,bypass boolean,
  CONSTRAINT custom_conversion CHECK(CASE WHEN bypass THEN true ELSE to_jsonb(label) IS NOT DISTINCT FROM expected END));
  CREATE TABLE jsonb_conversion_writes(source_text text,source_number numeric,source_flag boolean,source_integer bigint,source_json json,source_stored jsonb,expected_text jsonb,expected_number jsonb,expected_flag jsonb,expected_integer jsonb,expected_json jsonb,expected_stored jsonb,bypass boolean,
  CONSTRAINT converted_text CHECK(CASE WHEN bypass THEN true ELSE to_jsonb(source_text) IS NOT DISTINCT FROM expected_text END),
  CONSTRAINT converted_number CHECK(CASE WHEN bypass THEN true ELSE to_jsonb(source_number) IS NOT DISTINCT FROM expected_number END),
  CONSTRAINT converted_flag CHECK(CASE WHEN bypass THEN true ELSE to_jsonb(source_flag) IS NOT DISTINCT FROM expected_flag END),
  CONSTRAINT converted_integer CHECK(CASE WHEN bypass THEN true ELSE to_jsonb(source_integer) IS NOT DISTINCT FROM expected_integer END),
  CONSTRAINT converted_json CHECK(CASE WHEN bypass THEN true ELSE to_jsonb(source_json) IS NOT DISTINCT FROM expected_json END),
  CONSTRAINT converted_stored CHECK(CASE WHEN bypass THEN true ELSE to_jsonb(source_stored) IS NOT DISTINCT FROM expected_stored END));
  CREATE TABLE jsonb_format_writes(document retained_document,strip_arrays boolean,expected_default jsonb,expected_strip jsonb,expected_pretty text,bypass boolean,
  CONSTRAINT default_stripped CHECK(CASE WHEN bypass THEN true ELSE jsonb_strip_nulls(document) IS NOT DISTINCT FROM expected_default END),
  CONSTRAINT flag_stripped CHECK(CASE WHEN bypass THEN true ELSE jsonb_strip_nulls(document,strip_arrays) IS NOT DISTINCT FROM expected_strip END),
  CONSTRAINT pretty_layout CHECK(CASE WHEN bypass THEN true ELSE jsonb_pretty(jsonb_strip_nulls(document,strip_arrays)) COLLATE "C" IS NOT DISTINCT FROM expected_pretty COLLATE "C" END));
  CREATE SCHEMA isolated;CREATE TABLE isolated.jsonb_presence(document jsonb CONSTRAINT required CHECK(document IS NOT NULL));`,
    )
    await writeFile(
      join(root, 'queries/documents.sql'),
      '-- name: InsertDocument :exec\nINSERT INTO jsonb_writes(document,domain_document,expected_kind,expected_source) VALUES(@document,@domain_document,@expected_kind,@expected_source);\n-- name: InsertDocumentText :exec\nINSERT INTO jsonb_text_writes(source_text,expected_source,bypass) VALUES(@source_text,@expected_source,@bypass);\n-- name: InsertDocumentField :exec\nINSERT INTO jsonb_field_writes(document,field_name,expected_text,expected_exists,bypass) VALUES(@document,@field_name,@expected_text,@expected_exists,@bypass);\n-- name: InsertDocumentRelation :exec\nINSERT INTO jsonb_relation_writes(lhs,rhs,expected_equal,expected_contains,expected_order,bypass) VALUES(@lhs,@rhs,@expected_equal,@expected_contains,@expected_order,@bypass);\n-- name: InsertDocumentScalar :exec\nINSERT INTO jsonb_scalar_writes(numeric_document,boolean_document,expected_count,expected_flag,expected_numeric,bypass) VALUES(@numeric_document,@boolean_document,@expected_count,@expected_flag,@expected_numeric,@bypass);\n-- name: InsertDocumentEdit :exec\nINSERT INTO jsonb_edit_writes(lhs,rhs,key_name,element_index,expected_concat,expected_key,expected_index,bypass) VALUES(@lhs,@rhs,@key_name,@element_index,@expected_concat,@expected_key,@expected_index,@bypass);\n-- name: InsertDocumentFormat :exec\nINSERT INTO jsonb_format_writes(document,strip_arrays,expected_default,expected_strip,expected_pretty,bypass) VALUES(@document,@strip_arrays,@expected_default,@expected_strip,@expected_pretty,@bypass);\n-- name: InsertDocumentConversion :exec\nINSERT INTO jsonb_conversion_writes(source_text,source_flag,source_integer,source_json,source_stored,expected_text,expected_flag,expected_integer,expected_json,expected_stored,bypass) VALUES(@source_text,@source_flag,@source_integer,@source_json,@source_stored,@expected_text,@expected_flag,@expected_integer,@expected_json,@expected_stored,@bypass);\n',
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
      settings: {
        defaultCollation: 'C',
        clientEncoding: 'UTF8',
        serverEncoding: 'UTF8',
        mathLibrary: 'musl',
      },
    })
    expect(built.state.diagnostics).toEqual([])
    await writeFile(
      join(root, 'generated/queries/documents/check_results_test.go'),
      goCheckResultHelpers('documents'),
    )
    await writeFile(
      join(root, 'generated/queries/documents/jsonb_input_test.go'),
      `package documents
import (
 "context"
 "encoding/json"
 "errors"
 "reflect"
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
func documentText(t *testing.T,text string) values.JSONB[any]{document,err:=values.ParseJSONB[any](values.Settings{ServerEncoding:values.Null[values.ServerEncoding]{V:values.ServerEncodingUTF8,Valid:true}},text);if err!=nil{t.Fatal(err)};return document}
func jsonDocument(t *testing.T,text string) values.JSON[any]{document,err:=values.ParseJSON[any](values.Settings{ServerEncoding:values.Null[values.ServerEncoding]{V:values.ServerEncodingUTF8,Valid:true}},text);if err!=nil{t.Fatal(err)};return document}
func jsonbDocument(t *testing.T,text string) values.JSONB[any]{return documentText(t,text)}
func numericText(text string) values.Numeric{value,err:=values.ParseNumeric(text);if err!=nil{panic(err)};return value}
type recordingJSONBDB struct {pgsidpgx.DBTX;arguments []any;calls int;failure error}
func(db *recordingJSONBDB)Exec(ctx context.Context,sql string,arguments ...any)(pgconn.CommandTag,error){db.calls++;db.arguments=arguments;return pgconn.NewCommandTag("INSERT 0 1"),db.failure}
func TestRawJSONBReachesDatabase(t *testing.T){
 db:=&recordingJSONBDB{};queries:=New(db)
 raw:=documentText(t,${JSON.stringify('{"a":9007199254740993,"a":2}')});domain:=schema.NewRetainedDocument(raw);kind:="object";source:="deliberately wrong"
 given:=func() InsertDocumentParams { return InsertDocumentParams{Document:raw,DomainDocument:values.NullFromPtr(&domain),ExpectedKind:values.NullFromPtr(&kind),ExpectedSource:values.NullFromPtr(&source)} }
 if err:=queries.InsertDocument(context.Background(),given());err==nil||db.calls!=0{t.Fatal("violating JSONB query reached database",err)}
 source=${JSON.stringify('{"a": 2}')}
 if err:=queries.InsertDocument(context.Background(),given());err!=nil||db.calls!=1{t.Fatal(err)}
 if len(db.arguments)!=4||!same(db.arguments[0], given().Document)||!same(db.arguments[1], given().DomainDocument)||!same(db.arguments[2], given().ExpectedKind)||!same(db.arguments[3], given().ExpectedSource){t.Fatal("raw JSONB parameters changed")}
 db.failure=&pgconn.PgError{Code:"22P02",Message:"invalid JSONB input"}
 if err:=queries.InsertDocument(context.Background(),given());!errors.Is(err,db.failure)||db.calls!=2{t.Fatal("database conversion error lost",err)}
}
func TestCoercedJSONBValues(t *testing.T){
 kind:="object";source:=${JSON.stringify('{"a": 9007199254740993.00}')};value:=jsonbDocument(t,source)
 input:=pgsidcheck.PublicJsonbWritesCheckInput{Document:values.KnownCheckValue(value),DomainDocument:values.KnownCheckValue(schema.NewRetainedDocument(value)),ExpectedKind:values.KnownCheckValue(kind),ExpectedSource:values.KnownCheckValue(source)}
 if err:=pgsidcheck.ValidatePublicJsonbWritesChecks(input);err!=nil{t.Fatal(err)}
 kind="array";input.ExpectedKind=values.KnownCheckValue(kind);if err:=pgsidcheck.ValidatePublicJsonbWritesChecks(input);err==nil{t.Fatal("wrong JSONB kind accepted")};kind="object";input.ExpectedKind=values.KnownCheckValue(kind)
 input.Document=values.NullCheckValue[values.JSONB[any]]();if err:=pgsidcheck.ValidatePublicJsonbWritesChecks(input);err==nil{t.Fatal("SQL NULL passed presence")}
 input.Document=values.KnownCheckValue(jsonbDocument(t,"null"));kind="null";source="null";input.ExpectedKind=values.KnownCheckValue(kind);input.ExpectedSource=values.KnownCheckValue(source)
 for _,check:=range checksOf(pgsidcheck.EvaluatePublicJsonbWritesChecks(input)){if check.Constraint()!="domain_shape"&&(!resultDecided(check)||!resultValid(check)||!resultTrue(check)){t.Fatal("JSON null became SQL NULL",check)}}
}
func TestJSONBTextCasts(t *testing.T){
 db:=&recordingJSONBDB{};queries:=New(db);source:=${JSON.stringify('{"a":1,"a":2}')};expected:=${JSON.stringify('{"a": 2}')};bypass:=false
 given:=func() InsertDocumentTextParams { return InsertDocumentTextParams{SourceText:values.NullFromPtr(&source),ExpectedSource:values.NullFromPtr(&expected),Bypass:values.NullFromPtr(&bypass)} }
 if err:=queries.InsertDocumentText(context.Background(),given());err!=nil||db.calls!=1{t.Fatal(err)}
 for _,c:=range []struct{source,state string}{{"[1,]","22P02"},{"1e131072","22003"},{${JSON.stringify('"\\u0000"')},"22P05"}}{
  source=c.source
  input:=pgsidcheck.PublicJsonbTextWritesCheckInput{SourceText:values.KnownCheckValue(source),ExpectedSource:values.KnownCheckValue(expected),Bypass:values.KnownCheckValue(bypass)}
  result:=checksOf(pgsidcheck.EvaluatePublicJsonbTextWritesChecks(input))[0]
  if !resultDecided(result)||resultCode(result)!=c.state{t.Fatal("JSONB input error lost",c,result)}
  before:=db.calls;if err:=queries.InsertDocumentText(context.Background(),given());err==nil||db.calls!=before{t.Fatal("invalid JSONB text reached database",err)}
  bypass=true;if err:=queries.InsertDocumentText(context.Background(),given());err!=nil||db.calls!=before+1{t.Fatal("skipped JSONB cast failed",err)};bypass=false
 }
 source=${JSON.stringify('"\\u00e9"')};before:=db.calls
 if err:=queries.InsertDocumentText(context.Background(),given());err==nil||db.calls!=before{t.Fatal("UTF8 cast mismatch reached database",err)}
 expected=${JSON.stringify('"é"')}
 if err:=queries.InsertDocumentText(context.Background(),given());err!=nil||db.calls!=before+1{t.Fatal("matching UTF8 cast failed locally",err)}
 // With UTF8 declared for both encodings, text UTF8 cannot hold is refused as the server refuses
 // it, unsent.
 var refused *values.SQLError
 for _,c:=range []struct{text,message string}{{string([]byte{0}),${JSON.stringify('invalid byte sequence for encoding "UTF8": 0x00')}},{string([]byte{255}),${JSON.stringify('invalid byte sequence for encoding "UTF8": 0xff')}}}{source=c.text;before:=db.calls;if err:=queries.InsertDocumentText(context.Background(),given());!errors.As(err,&refused)||refused.SQLState()!="22021"||refused.Message()!=c.message||db.calls!=before{t.Fatal("invalid encoding reached database",err)}}
}
func TestJSONBFieldWrites(t *testing.T){
 key:="a";expected:="2";exists:=true;bypass:=false;value:=jsonbDocument(t,${JSON.stringify('{"a":1,"a":2}')})
 input:=pgsidcheck.PublicJsonbFieldWritesCheckInput{Document:values.KnownCheckValue(schema.NewRetainedDocument(value)),FieldName:values.KnownCheckValue(key),ExpectedText:values.KnownCheckValue(expected),ExpectedExists:values.KnownCheckValue(exists),Bypass:values.KnownCheckValue(bypass)}
 if err:=pgsidcheck.ValidatePublicJsonbFieldWritesChecks(input);err!=nil{t.Fatal(err)}
 expected="wrong";input.ExpectedText=values.KnownCheckValue(expected);if err:=pgsidcheck.ValidatePublicJsonbFieldWritesChecks(input);err==nil{t.Fatal("wrong JSONB field accepted")}
 bypass=true;input.Bypass=values.KnownCheckValue(bypass);if err:=pgsidcheck.ValidatePublicJsonbFieldWritesChecks(input);err!=nil{t.Fatal("skipped JSONB read failed",err)}
 db:=&recordingJSONBDB{};queries:=New(db);bypass=false;raw:=documentText(t,${JSON.stringify('{"a":1,"a":2}')});domain:=schema.NewRetainedDocument(raw)
 given:=func() InsertDocumentFieldParams { return InsertDocumentFieldParams{Document:values.NullFromPtr(&domain),FieldName:values.NullFromPtr(&key),ExpectedText:values.NullFromPtr(&expected),ExpectedExists:values.NullFromPtr(&exists),Bypass:values.NullFromPtr(&bypass)} }
 if err:=queries.InsertDocumentField(context.Background(),given());err==nil||db.calls!=0{t.Fatal("violating JSONB extraction reached database",err)}
 expected="2"
 if err:=queries.InsertDocumentField(context.Background(),given());err!=nil||db.calls!=1{t.Fatal("valid JSONB extraction input failed",err)}
 if len(db.arguments)!=5||!same(db.arguments[0], given().Document)||!same(db.arguments[1], given().FieldName)||!same(db.arguments[2], given().ExpectedText)||!same(db.arguments[3], given().ExpectedExists)||!same(db.arguments[4], given().Bypass){t.Fatal("raw JSONB read parameters changed")}
}
func TestJSONBCustomConversionBoundary(t *testing.T){
 bypass:=false;label:=schema.ConversionLabelPlain
 input:=pgsidcheck.PublicJsonbConversionBoundariesCheckInput{Label:values.KnownCheckValue(label),Expected:values.KnownCheckValue(jsonbDocument(t,${JSON.stringify('"custom"')})),Bypass:values.KnownCheckValue(bypass)}
 for _,check:=range checksOrNil(pgsidcheck.EvaluatePublicJsonbConversionBoundariesChecks(input)){if resultDecided(check){t.Fatal("custom conversion guessed",check)}}
 input.Label=values.NullCheckValue[schema.ConversionLabel]();input.Expected=values.NullCheckValue[values.JSONB[any]]()
 for _,check:=range checksOf(pgsidcheck.EvaluatePublicJsonbConversionBoundariesChecks(input)){if !resultDecided(check)||!resultValid(check)||!resultTrue(check){t.Fatal("custom conversion SQL NULL lost",check)}}
 input.Label=values.KnownCheckValue(label)
 bypass=true;input.Bypass=values.KnownCheckValue(bypass);if err:=pgsidcheck.ValidatePublicJsonbConversionBoundariesChecks(input);err!=nil{t.Fatal("skipped custom conversion failed",err)}
}
func TestJSONBConversionWrites(t *testing.T){
 text:="[1,null]";flag:=true;integer:=int64(9223372036854775807);bypass:=false;number:=numericText("9007199254740993.12300")
 sourceJson:=jsonDocument(t,${JSON.stringify('{"a":1,"a":2}')});sourceStored:=jsonbDocument(t,${JSON.stringify('{"aa":1,"é":2}')});targetText:=jsonbDocument(t,${JSON.stringify('"[1,null]"')});targetNumber:=jsonbDocument(t,"9007199254740993.12300")
 targetFlag:=jsonbDocument(t,"true");targetInteger:=jsonbDocument(t,"9223372036854775807");targetJson:=jsonbDocument(t,${JSON.stringify('{"a":2}')});targetStored:=jsonbDocument(t,${JSON.stringify('{"aa":1,"é":2}')})
 input:=pgsidcheck.PublicJsonbConversionWritesCheckInput{SourceText:values.KnownCheckValue(text),SourceNumber:values.KnownCheckValue(number),SourceFlag:values.KnownCheckValue(flag),SourceInteger:values.KnownCheckValue(integer),SourceJson:values.KnownCheckValue(sourceJson),SourceStored:values.KnownCheckValue(sourceStored),ExpectedText:values.KnownCheckValue(targetText),ExpectedNumber:values.KnownCheckValue(targetNumber),ExpectedFlag:values.KnownCheckValue(targetFlag),ExpectedInteger:values.KnownCheckValue(targetInteger),ExpectedJson:values.KnownCheckValue(targetJson),ExpectedStored:values.KnownCheckValue(targetStored),Bypass:values.KnownCheckValue(bypass)}
 // The input's fields, each a value or NULL, and the values they point to.
 saved:=input;held:=[]any{&text,number,&flag,&integer,sourceJson,sourceStored,targetText,targetNumber,targetFlag,targetInteger,targetJson,targetStored,values.NullFromPtr(&bypass)}
 before,_:=json.Marshal(held)
 if err:=pgsidcheck.ValidatePublicJsonbConversionWritesChecks(input);err!=nil{t.Fatal(err)}
 after,_:=json.Marshal(held);if !reflect.DeepEqual(input,saved)||string(before)!=string(after){t.Fatal("conversion mutated input")}
 input.ExpectedText=values.KnownCheckValue(jsonbDocument(t,"false"))
 if err:=pgsidcheck.ValidatePublicJsonbConversionWritesChecks(input);err==nil{t.Fatal("string category lost")}
 input.SourceText=values.NullCheckValue[string]();input.ExpectedText=values.NullCheckValue[values.JSONB[any]]()
 if err:=pgsidcheck.ValidatePublicJsonbConversionWritesChecks(input);err!=nil{t.Fatal("SQL NULL lost",err)}
 input.SourceNumber=values.KnownCheckValue(numericText("NaN"));input.ExpectedNumber=values.KnownCheckValue(jsonbDocument(t,${JSON.stringify('"NaN"')}))
 if err:=pgsidcheck.ValidatePublicJsonbConversionWritesChecks(input);err!=nil{t.Fatal("NaN category lost",err)}
 input.SourceJson=values.KnownCheckValue(jsonDocument(t,${JSON.stringify('"\\u0000"')}))
 for _,check:=range checksOf(pgsidcheck.EvaluatePublicJsonbConversionWritesChecks(input)){if check.Constraint()=="converted_json"&&(!resultDecided(check)||resultCode(check)!="22P05"){t.Fatal("JSON decoding error lost",check)}}
 bypass=true;input.Bypass=values.KnownCheckValue(bypass);if err:=pgsidcheck.ValidatePublicJsonbConversionWritesChecks(input);err!=nil{t.Fatal("skipped conversion failed",err)}
 db:=&recordingJSONBDB{};queries:=New(db);bypass=false
 raw:=documentText(t,${JSON.stringify('{"a":1}')});rawJson:=jsonDocument(t,${JSON.stringify('{"a":1}')});expectedText:=documentText(t,${JSON.stringify('"[1,null]"')});expectedFlag:=documentText(t,"true");expectedInteger:=documentText(t,"9223372036854775807")
 given:=func() InsertDocumentConversionParams { return InsertDocumentConversionParams{SourceText:values.NullFromPtr(&text),SourceFlag:values.NullFromPtr(&flag),SourceInteger:values.NullFromPtr(&integer),SourceJson:values.NullFromPtr(&rawJson),SourceStored:values.NullFromPtr(&raw),ExpectedText:values.NullFromPtr(&expectedText),ExpectedFlag:values.NullFromPtr(&expectedFlag),ExpectedInteger:values.NullFromPtr(&expectedInteger),ExpectedJson:values.NullFromPtr(&raw),ExpectedStored:values.NullFromPtr(&raw),Bypass:values.NullFromPtr(&bypass)} }
 if err:=queries.InsertDocumentConversion(context.Background(),given());err!=nil||db.calls!=1{t.Fatal("raw conversion rejected locally",err)}
 if len(db.arguments)!=11||!same(db.arguments[0], given().SourceText)||!same(db.arguments[1], given().SourceFlag)||!same(db.arguments[2], given().SourceInteger)||!same(db.arguments[3], given().SourceJson)||!same(db.arguments[4], given().SourceStored)||!same(db.arguments[5], given().ExpectedText)||!same(db.arguments[6], given().ExpectedFlag)||!same(db.arguments[7], given().ExpectedInteger)||!same(db.arguments[8], given().ExpectedJson)||!same(db.arguments[9], given().ExpectedStored)||!same(db.arguments[10], given().Bypass){t.Fatal("raw conversion parameters changed")}
}
func TestJSONBFormatWrites(t *testing.T){
 arrays:=true;bypass:=false;pretty:=${JSON.stringify(['{', '    "b": [', '        1', '    ]', '}'].join('\n'))}
 value:=jsonbDocument(t,${JSON.stringify('{"a":null,"b":[null,1]}')})
 input:=pgsidcheck.PublicJsonbFormatWritesCheckInput{Document:values.KnownCheckValue(schema.NewRetainedDocument(value)),StripArrays:values.KnownCheckValue(arrays),ExpectedDefault:values.KnownCheckValue(jsonbDocument(t,${JSON.stringify('{"b":[null,1]}')})),ExpectedStrip:values.KnownCheckValue(jsonbDocument(t,${JSON.stringify('{"b":[1]}')})),ExpectedPretty:values.KnownCheckValue(pretty),Bypass:values.KnownCheckValue(bypass)}
 before,_:=json.Marshal(value)
 if err:=pgsidcheck.ValidatePublicJsonbFormatWritesChecks(input);err!=nil{t.Fatal(err)}
 after,_:=json.Marshal(value);if string(before)!=string(after){t.Fatal("null stripping changed input")}
 pretty="wrong";input.ExpectedPretty=values.KnownCheckValue(pretty);if err:=pgsidcheck.ValidatePublicJsonbFormatWritesChecks(input);err==nil{t.Fatal("wrong pretty layout accepted")}
 input.StripArrays=values.NullCheckValue[bool]();input.ExpectedStrip=values.NullCheckValue[values.JSONB[any]]();input.ExpectedPretty=values.NullCheckValue[string]()
 if err:=pgsidcheck.ValidatePublicJsonbFormatWritesChecks(input);err!=nil{t.Fatal("SQL NULL flag lost",err)}
 bypass=true;input.Bypass=values.KnownCheckValue(bypass);if err:=pgsidcheck.ValidatePublicJsonbFormatWritesChecks(input);err!=nil{t.Fatal("skipped format failed",err)};bypass=false
 db:=&recordingJSONBDB{};queries:=New(db);raw:=documentText(t,${JSON.stringify('{"a":null,"b":[null,1]}')});domain:=schema.NewRetainedDocument(raw)
 given:=func() InsertDocumentFormatParams { return InsertDocumentFormatParams{Document:values.NullFromPtr(&domain),StripArrays:values.NullFromPtr(&arrays),ExpectedDefault:values.NullFromPtr(&raw),ExpectedStrip:values.NullFromPtr(&raw),ExpectedPretty:values.NullFromPtr(&pretty),Bypass:values.NullFromPtr(&bypass)} }
 if err:=queries.InsertDocumentFormat(context.Background(),given());err==nil||db.calls!=0{t.Fatal("violating format reached database",err)}
 expectedDefault:=documentText(t,${JSON.stringify('{"b":[null,1]}')});expectedStrip:=documentText(t,${JSON.stringify('{"b":[1]}')});pretty=${JSON.stringify(['{', '    "b": [', '        1', '    ]', '}'].join('\n'))}
 given=func() InsertDocumentFormatParams { return InsertDocumentFormatParams{Document:values.NullFromPtr(&domain),StripArrays:values.NullFromPtr(&arrays),ExpectedDefault:values.NullFromPtr(&expectedDefault),ExpectedStrip:values.NullFromPtr(&expectedStrip),ExpectedPretty:values.NullFromPtr(&pretty),Bypass:values.NullFromPtr(&bypass)} }
 if err:=queries.InsertDocumentFormat(context.Background(),given());err!=nil||db.calls!=1{t.Fatal("valid format rejected locally",err)}
 if len(db.arguments)!=6||!same(db.arguments[0], given().Document)||!same(db.arguments[1], given().StripArrays)||!same(db.arguments[2], given().ExpectedDefault)||!same(db.arguments[3], given().ExpectedStrip)||!same(db.arguments[4], given().ExpectedPretty)||!same(db.arguments[5], given().Bypass){t.Fatal("raw format parameters changed")}
}
func TestJSONBEditWrites(t *testing.T){
 key:="a";index:=int32(-1);bypass:=false
 left:=jsonbDocument(t,${JSON.stringify('["a",1,"a",["a"],{"a":1}]')});right:=jsonbDocument(t,"[null]")
 input:=pgsidcheck.PublicJsonbEditWritesCheckInput{Lhs:values.KnownCheckValue(schema.NewRetainedDocument(left)),Rhs:values.KnownCheckValue(right),KeyName:values.KnownCheckValue(key),ElementIndex:values.KnownCheckValue(index),ExpectedConcat:values.KnownCheckValue(jsonbDocument(t,${JSON.stringify('["a",1,"a",["a"],{"a":1},null]')})),ExpectedKey:values.KnownCheckValue(jsonbDocument(t,${JSON.stringify('[1,["a"],{"a":1}]')})),ExpectedIndex:values.KnownCheckValue(jsonbDocument(t,${JSON.stringify('["a",1,"a",["a"]]')})),Bypass:values.KnownCheckValue(bypass)}
 before,_:=json.Marshal([]values.JSONB[any]{left,right})
 if err:=pgsidcheck.ValidatePublicJsonbEditWritesChecks(input);err!=nil{t.Fatal(err)}
 after,_:=json.Marshal([]values.JSONB[any]{left,right});if string(before)!=string(after){t.Fatal("JSONB input ownership lost")}
 input.ExpectedConcat=values.KnownCheckValue(jsonbDocument(t,"[]"));if err:=pgsidcheck.ValidatePublicJsonbEditWritesChecks(input);err==nil{t.Fatal("wrong edited value accepted")}
 bypass=true;input.Bypass=values.KnownCheckValue(bypass);if err:=pgsidcheck.ValidatePublicJsonbEditWritesChecks(input);err!=nil{t.Fatal("skipped edits failed",err)};bypass=false
 db:=&recordingJSONBDB{};queries:=New(db);raw:=documentText(t,"[1,2]");domain:=schema.NewRetainedDocument(raw)
 given:=func() InsertDocumentEditParams { return InsertDocumentEditParams{Lhs:values.NullFromPtr(&domain),Rhs:values.NullFromPtr(&raw),KeyName:values.NullFromPtr(&key),ElementIndex:values.NullFromPtr(&index),ExpectedConcat:values.NullFromPtr(&raw),ExpectedKey:values.NullFromPtr(&raw),ExpectedIndex:values.NullFromPtr(&raw),Bypass:values.NullFromPtr(&bypass)} }
 if err:=queries.InsertDocumentEdit(context.Background(),given());err==nil||db.calls!=0{t.Fatal("violating edits reached database",err)}
 expectedConcat:=documentText(t,"[1,2,1,2]");expectedIndex:=documentText(t,"[1]")
 given=func() InsertDocumentEditParams { return InsertDocumentEditParams{Lhs:values.NullFromPtr(&domain),Rhs:values.NullFromPtr(&raw),KeyName:values.NullFromPtr(&key),ElementIndex:values.NullFromPtr(&index),ExpectedConcat:values.NullFromPtr(&expectedConcat),ExpectedKey:values.NullFromPtr(&raw),ExpectedIndex:values.NullFromPtr(&expectedIndex),Bypass:values.NullFromPtr(&bypass)} }
 if err:=queries.InsertDocumentEdit(context.Background(),given());err!=nil||db.calls!=1{t.Fatal("valid edits rejected locally",err)}
 if len(db.arguments)!=8||!same(db.arguments[0], given().Lhs)||!same(db.arguments[1], given().Rhs)||!same(db.arguments[2], given().KeyName)||!same(db.arguments[3], given().ElementIndex)||!same(db.arguments[4], given().ExpectedConcat)||!same(db.arguments[5], given().ExpectedKey)||!same(db.arguments[6], given().ExpectedIndex)||!same(db.arguments[7], given().Bypass){t.Fatal("raw edit parameters changed")}
}
func TestJSONBScalarWrites(t *testing.T){
 count:=int32(2);flag:=true;wire:="000200000000000200011388";bypass:=false
 input:=pgsidcheck.PublicJsonbScalarWritesCheckInput{NumericDocument:values.KnownCheckValue(schema.NewRetainedDocument(jsonbDocument(t,"1.5"))),BooleanDocument:values.KnownCheckValue(jsonbDocument(t,"true")),ExpectedCount:values.KnownCheckValue(count),ExpectedFlag:values.KnownCheckValue(flag),ExpectedNumeric:values.KnownCheckValue(wire),Bypass:values.KnownCheckValue(bypass)}
 if err:=pgsidcheck.ValidatePublicJsonbScalarWritesChecks(input);err!=nil{t.Fatal(err)}
 count=1;input.ExpectedCount=values.KnownCheckValue(count);if err:=pgsidcheck.ValidatePublicJsonbScalarWritesChecks(input);err==nil{t.Fatal("wrong rounded count accepted")};count=2;input.ExpectedCount=values.KnownCheckValue(count)
 input.NumericDocument=values.KnownCheckValue(schema.NewRetainedDocument(jsonbDocument(t,${JSON.stringify('"1"')})));input.BooleanDocument=values.KnownCheckValue(jsonbDocument(t,"1"))
 for _,check:=range checksOf(pgsidcheck.EvaluatePublicJsonbScalarWritesChecks(input)){if !resultDecided(check)||resultCode(check)!="22023"{t.Fatal("wrong scalar kind lost",check)}}
 input.NumericDocument=values.KnownCheckValue(schema.NewRetainedDocument(jsonbDocument(t,"2147483647.5")))
 for _,check:=range checksOf(pgsidcheck.EvaluatePublicJsonbScalarWritesChecks(input)){if check.Constraint()=="rounded_count"&&(!resultDecided(check)||resultCode(check)!="22003"){t.Fatal("rounding overflow lost",check)}}
 bypass=true;input.Bypass=values.KnownCheckValue(bypass);if err:=pgsidcheck.ValidatePublicJsonbScalarWritesChecks(input);err!=nil{t.Fatal("skipped casts failed",err)};bypass=false;input.Bypass=values.KnownCheckValue(bypass)
 input.NumericDocument=values.KnownCheckValue(schema.NewRetainedDocument(jsonbDocument(t,"null")));input.BooleanDocument=values.KnownCheckValue(jsonbDocument(t,"null"));input.ExpectedCount=values.NullCheckValue[int32]();input.ExpectedFlag=values.NullCheckValue[bool]();input.ExpectedNumeric=values.NullCheckValue[string]()
 if err:=pgsidcheck.ValidatePublicJsonbScalarWritesChecks(input);err!=nil{t.Fatal("JSON null cast was not SQL NULL",err)}
 db:=&recordingJSONBDB{};queries:=New(db);raw:=documentText(t,"1.5");domain:=schema.NewRetainedDocument(raw);boolean:=documentText(t,"true")
 given:=func() InsertDocumentScalarParams { return InsertDocumentScalarParams{NumericDocument:values.NullFromPtr(&domain),BooleanDocument:values.NullFromPtr(&boolean),ExpectedCount:values.NullFromPtr(&count),ExpectedFlag:values.NullFromPtr(&flag),ExpectedNumeric:values.NullFromPtr(&wire),Bypass:values.NullFromPtr(&bypass)} }
 if err:=queries.InsertDocumentScalar(context.Background(),given());err!=nil||db.calls!=1{t.Fatal("raw scalar casts failed locally",err)}
 if len(db.arguments)!=6||!same(db.arguments[0], given().NumericDocument)||!same(db.arguments[1], given().BooleanDocument)||!same(db.arguments[2], given().ExpectedCount)||!same(db.arguments[3], given().ExpectedFlag)||!same(db.arguments[4], given().ExpectedNumeric)||!same(db.arguments[5], given().Bypass){t.Fatal("raw scalar parameters changed")}
}
func TestJSONBRelationWrites(t *testing.T){
 equal:=true;contains:=true;order:=int32(0);bypass:=false;value:=jsonbDocument(t,${JSON.stringify('{"a":1}')})
 input:=pgsidcheck.PublicJsonbRelationWritesCheckInput{Lhs:values.KnownCheckValue(schema.NewRetainedDocument(value)),Rhs:values.KnownCheckValue(value),ExpectedEqual:values.KnownCheckValue(equal),ExpectedContains:values.KnownCheckValue(contains),ExpectedOrder:values.KnownCheckValue(order),Bypass:values.KnownCheckValue(bypass)}
 if err:=pgsidcheck.ValidatePublicJsonbRelationWritesChecks(input);err!=nil{t.Fatal(err)}
 equal=false;input.ExpectedEqual=values.KnownCheckValue(equal);if err:=pgsidcheck.ValidatePublicJsonbRelationWritesChecks(input);err==nil{t.Fatal("wrong JSONB equality accepted")}
 equal=true;order=1;input.ExpectedEqual=values.KnownCheckValue(equal);input.ExpectedOrder=values.KnownCheckValue(order);if err:=pgsidcheck.ValidatePublicJsonbRelationWritesChecks(input);err==nil{t.Fatal("wrong JSONB comparator accepted")};order=0;input.ExpectedOrder=values.KnownCheckValue(order)
 for _,c:=range []struct{a,b string;order int32}{{"[]","null",-1},{"[null]","[[]]",-1},{${JSON.stringify('"é"')},${JSON.stringify('"z"')},73},{${JSON.stringify('{"aa":1,"é":9}')},${JSON.stringify('{"aa":2,"é":0}')},-1}}{
  input.Lhs=values.KnownCheckValue(schema.NewRetainedDocument(jsonbDocument(t,c.a)));input.Rhs=values.KnownCheckValue(jsonbDocument(t,c.b));order=c.order;input.ExpectedOrder=values.KnownCheckValue(order)
  for _,check:=range checksOf(pgsidcheck.EvaluatePublicJsonbRelationWritesChecks(input)){if check.Constraint()=="compared_value"&&(!resultDecided(check)||!resultValid(check)||!resultTrue(check)){t.Fatal("C UTF8 JSONB comparison failed",c,check)}}
 }

 bypass=true;input.Bypass=values.KnownCheckValue(bypass);if err:=pgsidcheck.ValidatePublicJsonbRelationWritesChecks(input);err!=nil{t.Fatal("skipped JSONB relation failed",err)}
 db:=&recordingJSONBDB{};queries:=New(db);bypass=false;raw:=documentText(t,${JSON.stringify('{"a":1}')});domain:=schema.NewRetainedDocument(raw)
 given:=func() InsertDocumentRelationParams { return InsertDocumentRelationParams{Lhs:values.NullFromPtr(&domain),Rhs:values.NullFromPtr(&raw),ExpectedEqual:values.NullFromPtr(&equal),ExpectedContains:values.NullFromPtr(&contains),ExpectedOrder:values.NullFromPtr(&order),Bypass:values.NullFromPtr(&bypass)} }
 if err:=queries.InsertDocumentRelation(context.Background(),given());err==nil||db.calls!=0{t.Fatal("violating JSONB relation reached database",err)}
 order=0
 if err:=queries.InsertDocumentRelation(context.Background(),given());err!=nil||db.calls!=1{t.Fatal("valid JSONB relation failed locally",err)}
 if len(db.arguments)!=6||!same(db.arguments[0], given().Lhs)||!same(db.arguments[1], given().Rhs)||!same(db.arguments[2], given().ExpectedEqual)||!same(db.arguments[3], given().ExpectedContains)||!same(db.arguments[4], given().ExpectedOrder)||!same(db.arguments[5], given().Bypass){t.Fatal("raw JSONB relation parameters changed")}
}
`,
    )
    await writeFile(
      join(root, 'generated/queries/internal/pgsidcheck/check_results_test.go'),
      goCheckResultHelpers('pgsidcheck'),
    )
    await writeFile(
      join(root, 'generated/queries/internal/pgsidcheck/jsonb_payload_test.go'),
      `package pgsidcheck
import (
 "encoding/json"
 "testing"
 checkruntime "github.com/racinette/pgsid/go/checkruntime"
 schema "example.com/pgsid-fixture/generated/schema/public"
)
func checksOf[T any](r T, e error) T {if e != nil {panic(e)};return r}
func checksOrNil[T any](r []T, e error) []T {if e != nil {return nil};return r}
func (o checkOptional[T]) MarshalJSON() ([]byte, error) {return json.Marshal(struct{V T;Set,Null bool}{o.value,o.set,o.null})}
func TestCoercedJSONBValues(t *testing.T){
 kind:="object";source:=${JSON.stringify('{"a": 9007199254740993.00}')};value:=checkruntime.MakeJsonbValue(source)
 input:=publicJsonbWritesCheckInput{Document:checkKnownValue(value),DomainDocument:checkKnownValue(value),ExpectedKind:checkKnownValue(kind),ExpectedSource:checkKnownValue(source)}
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicJsonbWritesChecks(input) }});err!=nil{t.Fatal(err)}
 kind="array";input.ExpectedKind=checkKnownValue(kind);if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicJsonbWritesChecks(input) }});err==nil{t.Fatal("wrong JSONB kind accepted")};kind="object";input.ExpectedKind=checkKnownValue(kind)
 input.Document=checkNullValue[checkruntime.JsonbValue]();if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicJsonbWritesChecks(input) }});err==nil{t.Fatal("SQL NULL passed presence")}
 input.Document=checkKnownValue(checkruntime.JsonbValue{Kind:checkruntime.JsonbValueError,Error:checkruntime.MakeSqlError(${parseInt('22003', 36)})})
 for _,check:=range checksOf(evaluatePublicJsonbWritesChecks(input)){if check.Constraint()!="domain_shape"&&(!resultDecided(check)||resultCode(check)!="22003"){t.Fatal("JSONB error lost",check)}}
 for _,mutate:=range []func(*checkruntime.JsonbPayload){
  func(p *checkruntime.JsonbPayload){p.Root=0},func(p *checkruntime.JsonbPayload){p.Root=999},func(p *checkruntime.JsonbPayload){p.Root=-1},
  func(p *checkruntime.JsonbPayload){p.Nodes[1].Kind=7},func(p *checkruntime.JsonbPayload){p.Nodes[1].Child=1},func(p *checkruntime.JsonbPayload){p.Nodes[1].Child=999},
  func(p *checkruntime.JsonbPayload){p.Nodes[2].Next=2},func(p *checkruntime.JsonbPayload){p.Nodes[2].Next=999},func(p *checkruntime.JsonbPayload){p.Nodes[2].Child=1},
  func(p *checkruntime.JsonbPayload){p.Nodes[2].TextEnd=999},func(p *checkruntime.JsonbPayload){p.Nodes[2].TextStart=p.Nodes[2].TextEnd+1},
  func(p *checkruntime.JsonbPayload){p.Nodes[2].KeyStart=-1},func(p *checkruntime.JsonbPayload){p.Characters[p.Nodes[2].KeyStart]=0},
  func(p *checkruntime.JsonbPayload){p.Characters[p.Nodes[2].TextStart]=0},func(p *checkruntime.JsonbPayload){p.Characters[0]=0xd800},
 }{
  bad:=checkruntime.MakeJsonbValue(${JSON.stringify('{"a":"x"}')});mutate(&bad.Value);input.Document=checkKnownValue(bad)
  for _,check:=range checksOrNil(evaluatePublicJsonbWritesChecks(input)){if check.Constraint()!="domain_shape"&&resultDecided(check){t.Fatal("invalid JSONB graph became definite",check)}}
 }
 for _,text:=range []string{"NaN","1e999999",${JSON.stringify('{"a":1}')} ,"null","1,2"}{
  bad:=checkruntime.MakeJsonbValue("1");bad.Value.Characters=[]rune(text);bad.Value.Nodes[1].TextStart=0;bad.Value.Nodes[1].TextEnd=len([]rune(text));input.Document=checkKnownValue(bad)
  for _,check:=range checksOrNil(evaluatePublicJsonbWritesChecks(input)){if check.Constraint()!="domain_shape"&&resultDecided(check){t.Fatal("invalid JSONB number became definite",text,check)}}
 }
 input.Document=checkKnownValue(checkruntime.MakeJsonbValue("null"));kind="null";source="null";input.ExpectedKind=checkKnownValue(kind);input.ExpectedSource=checkKnownValue(source)
 for _,check:=range checksOf(evaluatePublicJsonbWritesChecks(input)){if check.Constraint()!="domain_shape"&&(!resultDecided(check)||!resultValid(check)||!resultTrue(check)){t.Fatal("JSON null became SQL NULL",check)}}
}
func TestJSONBFieldWrites(t *testing.T){
 key:="a";expected:="2";exists:=true;bypass:=false;value:=checkruntime.MakeJsonbValue(${JSON.stringify('{"a":1,"a":2}')})
 input:=publicJsonbFieldWritesCheckInput{Document:checkKnownValue(value),FieldName:checkKnownValue(key),ExpectedText:checkKnownValue(expected),ExpectedExists:checkKnownValue(exists),Bypass:checkKnownValue(bypass)}
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicJsonbFieldWritesChecks(input) }});err!=nil{t.Fatal(err)}
 expected="wrong";input.ExpectedText=checkKnownValue(expected);if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicJsonbFieldWritesChecks(input) }});err==nil{t.Fatal("wrong JSONB field accepted")}
 input.Document=checkKnownValue(checkruntime.JsonbValue{Kind:checkruntime.JsonbValueError,Error:checkruntime.MakeSqlError(${parseInt('22003', 36)})})
 for _,check:=range checksOf(evaluatePublicJsonbFieldWritesChecks(input)){if !resultDecided(check)||resultCode(check)!="22003"{t.Fatal("JSONB error lost",check)}}
 bypass=true;input.Bypass=checkKnownValue(bypass);if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicJsonbFieldWritesChecks(input) }});err!=nil{t.Fatal("skipped JSONB read failed",err)}
}
func TestJSONBCustomConversionBoundary(t *testing.T){
 bypass:=false;label:=schema.ConversionLabelPlain
 input:=publicJsonbConversionBoundariesCheckInput{Label:checkKnownValue(label),Expected:checkKnownValue(checkruntime.MakeJsonbValue(${JSON.stringify('"custom"')})),Bypass:checkKnownValue(bypass)}
 for _,check:=range checksOrNil(evaluatePublicJsonbConversionBoundariesChecks(input)){if resultDecided(check){t.Fatal("custom conversion guessed",check)}}
 input.Label=checkNullValue[schema.ConversionLabel]();input.Expected=checkKnownValue(checkruntime.JsonbNull())
 for _,check:=range checksOf(evaluatePublicJsonbConversionBoundariesChecks(input)){if !resultDecided(check)||!resultValid(check)||!resultTrue(check){t.Fatal("custom conversion SQL NULL lost",check)}}
 input.Label=checkKnownValue(label)
 bypass=true;input.Bypass=checkKnownValue(bypass);if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicJsonbConversionBoundariesChecks(input) }});err!=nil{t.Fatal("skipped custom conversion failed",err)}
}
func TestJSONBConversionWrites(t *testing.T){
 text:="[1,null]";flag:=true;integer:=int64(9223372036854775807);bypass:=false
 input:=publicJsonbConversionWritesCheckInput{SourceText:checkKnownValue(text),SourceNumber:checkKnownValue(checkruntime.MakeNumericValue("9007199254740993.12300")),SourceFlag:checkKnownValue(flag),SourceInteger:checkKnownValue(integer),SourceJson:checkKnownValue(checkruntime.MakeJsonValue(${JSON.stringify('{"a":1,"a":2}')})),SourceStored:checkKnownValue(checkruntime.MakeJsonbValue(${JSON.stringify('{"aa":1,"é":2}')})),ExpectedText:checkKnownValue(checkruntime.MakeJsonbValue(${JSON.stringify('"[1,null]"')})),ExpectedNumber:checkKnownValue(checkruntime.MakeJsonbValue("9007199254740993.12300")),ExpectedFlag:checkKnownValue(checkruntime.MakeJsonbValue("true")),ExpectedInteger:checkKnownValue(checkruntime.MakeJsonbValue("9223372036854775807")),ExpectedJson:checkKnownValue(checkruntime.MakeJsonbValue(${JSON.stringify('{"a":2}')})),ExpectedStored:checkKnownValue(checkruntime.MakeJsonbValue(${JSON.stringify('{"aa":1,"é":2}')})),Bypass:checkKnownValue(bypass)}
 before,_:=json.Marshal(input)
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicJsonbConversionWritesChecks(input) }});err!=nil{t.Fatal(err)}
 after,_:=json.Marshal(input);if string(before)!=string(after){t.Fatal("conversion mutated input")}
 input.ExpectedText=checkKnownValue(checkruntime.MakeJsonbValue("false"))
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicJsonbConversionWritesChecks(input) }});err==nil{t.Fatal("string category lost")}
 input.SourceText=checkNullValue[string]();input.ExpectedText=checkKnownValue(checkruntime.JsonbNull())
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicJsonbConversionWritesChecks(input) }});err!=nil{t.Fatal("SQL NULL lost",err)}
 input.SourceNumber=checkKnownValue(checkruntime.MakeNumericValue("NaN"));input.ExpectedNumber=checkKnownValue(checkruntime.MakeJsonbValue(${JSON.stringify('"NaN"')}))
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicJsonbConversionWritesChecks(input) }});err!=nil{t.Fatal("NaN category lost",err)}
 input.SourceJson=checkKnownValue(checkruntime.MakeJsonValue(${JSON.stringify('"\\u0000"')}))
 for _,check:=range checksOf(evaluatePublicJsonbConversionWritesChecks(input)){if check.Constraint()=="converted_json"&&(!resultDecided(check)||resultCode(check)!="22P05"){t.Fatal("JSON decoding error lost",check)}}
 input.SourceNumber=checkKnownValue(checkruntime.NumericValue{Kind:checkruntime.NumericValueError,Error:checkruntime.MakeSqlError(${parseInt('22003', 36)})})
 for _,check:=range checksOf(evaluatePublicJsonbConversionWritesChecks(input)){if check.Constraint()=="converted_number"&&(!resultDecided(check)||resultCode(check)!="22003"){t.Fatal("conversion error lost",check)}}
 bypass=true;input.Bypass=checkKnownValue(bypass);if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicJsonbConversionWritesChecks(input) }});err!=nil{t.Fatal("skipped conversion failed",err)}
}
func TestJSONBFormatWrites(t *testing.T){
 arrays:=true;bypass:=false;pretty:=${JSON.stringify(['{', '    "b": [', '        1', '    ]', '}'].join('\n'))}
 value:=checkruntime.MakeJsonbValue(${JSON.stringify('{"a":null,"b":[null,1]}')})
 input:=publicJsonbFormatWritesCheckInput{Document:checkKnownValue(value),StripArrays:checkKnownValue(arrays),ExpectedDefault:checkKnownValue(checkruntime.MakeJsonbValue(${JSON.stringify('{"b":[null,1]}')})),ExpectedStrip:checkKnownValue(checkruntime.MakeJsonbValue(${JSON.stringify('{"b":[1]}')})),ExpectedPretty:checkKnownValue(pretty),Bypass:checkKnownValue(bypass)}
 before,_:=json.Marshal(value)
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicJsonbFormatWritesChecks(input) }});err!=nil{t.Fatal(err)}
 after,_:=json.Marshal(value);if string(before)!=string(after){t.Fatal("null stripping changed input")}
 pretty="wrong";input.ExpectedPretty=checkKnownValue(pretty);if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicJsonbFormatWritesChecks(input) }});err==nil{t.Fatal("wrong pretty layout accepted")}
 input.StripArrays=checkNullValue[bool]();input.ExpectedStrip=checkNullValue[checkruntime.JsonbValue]();input.ExpectedPretty=checkNullValue[string]()
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicJsonbFormatWritesChecks(input) }});err!=nil{t.Fatal("SQL NULL flag lost",err)}
 input.Document=checkKnownValue(checkruntime.JsonbValue{Kind:checkruntime.JsonbValueError,Error:checkruntime.MakeSqlError(${parseInt('22003', 36)})})
 for _,check:=range checksOf(evaluatePublicJsonbFormatWritesChecks(input)){if !resultDecided(check)||resultCode(check)!="22003"{t.Fatal("format error lost",check)}}
 bypass=true;input.Bypass=checkKnownValue(bypass);if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicJsonbFormatWritesChecks(input) }});err!=nil{t.Fatal("skipped format failed",err)};bypass=false
}
func TestJSONBEditWrites(t *testing.T){
 key:="a";index:=int32(-1);bypass:=false
 left:=checkruntime.MakeJsonbValue(${JSON.stringify('["a",1,"a",["a"],{"a":1}]')});right:=checkruntime.MakeJsonbValue("[null]")
 input:=publicJsonbEditWritesCheckInput{Lhs:checkKnownValue(left),Rhs:checkKnownValue(right),KeyName:checkKnownValue(key),ElementIndex:checkKnownValue(index),ExpectedConcat:checkKnownValue(checkruntime.MakeJsonbValue(${JSON.stringify('["a",1,"a",["a"],{"a":1},null]')})),ExpectedKey:checkKnownValue(checkruntime.MakeJsonbValue(${JSON.stringify('[1,["a"],{"a":1}]')})),ExpectedIndex:checkKnownValue(checkruntime.MakeJsonbValue(${JSON.stringify('["a",1,"a",["a"]]')})),Bypass:checkKnownValue(bypass)}
 before,_:=json.Marshal([]checkruntime.JsonbValue{left,right})
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicJsonbEditWritesChecks(input) }});err!=nil{t.Fatal(err)}
 after,_:=json.Marshal([]checkruntime.JsonbValue{left,right});if string(before)!=string(after){t.Fatal("JSONB input ownership lost")}
 input.ExpectedConcat=checkKnownValue(checkruntime.MakeJsonbValue("[]"));if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicJsonbEditWritesChecks(input) }});err==nil{t.Fatal("wrong edited value accepted")}
 input.Lhs=checkKnownValue(checkruntime.JsonbValue{Kind:checkruntime.JsonbValueError,Error:checkruntime.MakeSqlError(${parseInt('22003', 36)})});input.Rhs=checkKnownValue(checkruntime.JsonbValue{Kind:checkruntime.JsonbValueError,Error:checkruntime.MakeSqlError(${parseInt('22012', 36)})})
 for _,check:=range checksOf(evaluatePublicJsonbEditWritesChecks(input)){if !resultDecided(check)||resultCode(check)!="22003"{t.Fatal("edit error precedence lost",check)}}
 bypass=true;input.Bypass=checkKnownValue(bypass);if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicJsonbEditWritesChecks(input) }});err!=nil{t.Fatal("skipped edits failed",err)};bypass=false
}
func TestJSONBScalarWrites(t *testing.T){
 count:=int32(2);flag:=true;wire:="000200000000000200011388";bypass:=false
 input:=publicJsonbScalarWritesCheckInput{NumericDocument:checkKnownValue(checkruntime.MakeJsonbValue("1.5")),BooleanDocument:checkKnownValue(checkruntime.MakeJsonbValue("true")),ExpectedCount:checkKnownValue(count),ExpectedFlag:checkKnownValue(flag),ExpectedNumeric:checkKnownValue(wire),Bypass:checkKnownValue(bypass)}
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicJsonbScalarWritesChecks(input) }});err!=nil{t.Fatal(err)}
 count=1;input.ExpectedCount=checkKnownValue(count);if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicJsonbScalarWritesChecks(input) }});err==nil{t.Fatal("wrong rounded count accepted")};count=2;input.ExpectedCount=checkKnownValue(count)
 input.NumericDocument=checkKnownValue(checkruntime.MakeJsonbValue(${JSON.stringify('"1"')}));input.BooleanDocument=checkKnownValue(checkruntime.MakeJsonbValue("1"))
 for _,check:=range checksOf(evaluatePublicJsonbScalarWritesChecks(input)){if !resultDecided(check)||resultCode(check)!="22023"{t.Fatal("wrong scalar kind lost",check)}}
 input.NumericDocument=checkKnownValue(checkruntime.MakeJsonbValue("2147483647.5"))
 for _,check:=range checksOf(evaluatePublicJsonbScalarWritesChecks(input)){if check.Constraint()=="rounded_count"&&(!resultDecided(check)||resultCode(check)!="22003"){t.Fatal("rounding overflow lost",check)}}
 bypass=true;input.Bypass=checkKnownValue(bypass);if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicJsonbScalarWritesChecks(input) }});err!=nil{t.Fatal("skipped casts failed",err)};bypass=false;input.Bypass=checkKnownValue(bypass)
 input.NumericDocument=checkKnownValue(checkruntime.MakeJsonbValue("null"));input.BooleanDocument=checkKnownValue(checkruntime.MakeJsonbValue("null"));input.ExpectedCount=checkNullValue[int32]();input.ExpectedFlag=checkNullValue[bool]();input.ExpectedNumeric=checkNullValue[string]()
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicJsonbScalarWritesChecks(input) }});err!=nil{t.Fatal("JSON null cast was not SQL NULL",err)}
}
func TestJSONBRelationWrites(t *testing.T){
 equal:=true;contains:=true;order:=int32(0);bypass:=false;value:=checkruntime.MakeJsonbValue(${JSON.stringify('{"a":1}')})
 input:=publicJsonbRelationWritesCheckInput{Lhs:checkKnownValue(value),Rhs:checkKnownValue(value),ExpectedEqual:checkKnownValue(equal),ExpectedContains:checkKnownValue(contains),ExpectedOrder:checkKnownValue(order),Bypass:checkKnownValue(bypass)}
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicJsonbRelationWritesChecks(input) }});err!=nil{t.Fatal(err)}
 equal=false;input.ExpectedEqual=checkKnownValue(equal);if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicJsonbRelationWritesChecks(input) }});err==nil{t.Fatal("wrong JSONB equality accepted")}
 equal=true;order=1;input.ExpectedEqual=checkKnownValue(equal);input.ExpectedOrder=checkKnownValue(order);if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicJsonbRelationWritesChecks(input) }});err==nil{t.Fatal("wrong JSONB comparator accepted")};order=0;input.ExpectedOrder=checkKnownValue(order)
 for _,c:=range []struct{a,b string;order int32}{{"[]","null",-1},{"[null]","[[]]",-1},{${JSON.stringify('"é"')},${JSON.stringify('"z"')},73},{${JSON.stringify('{"aa":1,"é":9}')},${JSON.stringify('{"aa":2,"é":0}')},-1}}{
  input.Lhs=checkKnownValue(checkruntime.MakeJsonbValue(c.a));input.Rhs=checkKnownValue(checkruntime.MakeJsonbValue(c.b));order=c.order;input.ExpectedOrder=checkKnownValue(order)
  for _,check:=range checksOf(evaluatePublicJsonbRelationWritesChecks(input)){if check.Constraint()=="compared_value"&&(!resultDecided(check)||!resultValid(check)||!resultTrue(check)){t.Fatal("C UTF8 JSONB comparison failed",c,check)}}
 }

 input.Lhs=checkKnownValue(checkruntime.JsonbValue{Kind:checkruntime.JsonbValueError,Error:checkruntime.MakeSqlError(${parseInt('22003', 36)})})
 input.Rhs=checkKnownValue(checkruntime.JsonbValue{Kind:checkruntime.JsonbValueError,Error:checkruntime.MakeSqlError(${parseInt('22012', 36)})})
 for _,check:=range checksOf(evaluatePublicJsonbRelationWritesChecks(input)){if !resultDecided(check)||resultCode(check)!="22003"{t.Fatal("JSONB error precedence lost",check)}}
 bypass=true;input.Bypass=checkKnownValue(bypass);if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicJsonbRelationWritesChecks(input) }});err!=nil{t.Fatal("skipped JSONB relation failed",err)}
}
`,
    )
    await writeGoEvaluatorFor(
      built,
      join(root, 'generated/queries/internal/pgsidcheck/jsonb_payload_test.go'),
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
