import { expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { buildProject } from '../../src/project-runtime.js'
import { writeGoEvaluatorFor } from '../support/go-evaluator.js'
import { goCheckResultHelpers } from '../support/go-check-results.js'
import { PGlite } from '@electric-sql/pglite'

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
      `schema: schema.sql
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    checks: { defaultCollation: C, clientEncoding: UTF8, serverEncoding: UTF8, mathLibrary: musl }
    go:
      driver: pgx
      schema: { outDir: generated/schema }
      queries:
        out:
          queries: generated/queries
`,
    )
    for (const file of ['go.mod', 'go.sum'])
      await writeFile(
        join(root, file),
        await readFile('tests/fixtures/codegen/project/' + file, 'utf8'),
      )
    const built = await buildProject({ baseDirectory: root })
    expect(built.state.diagnostics).toEqual([])
    await writeFile(
      join(root, 'generated/queries/documents/check_evaluation_test.go'),
      'package documents\nimport pgsid "example.com/pgsid-fixture/generated/queries/pgsid/pgx"\ntype CheckEvaluation = pgsid.CheckEvaluation\n',
    )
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
 pgsid "example.com/pgsid-fixture/generated/queries/pgsid/pgx"
 schema "example.com/pgsid-fixture/generated/schema/public"
 values "example.com/pgsid-fixture/generated/pgsid"
 "github.com/jackc/pgx/v5/pgconn"
)
func documentText(t *testing.T,text string) values.JSON[any]{document,err:=values.JSONText[any](text);if err!=nil{t.Fatal(err)};return document}
func jsonbDocument(t *testing.T,text string) *values.JSON[any]{document:=documentText(t,text);return &document}
func numericText(text string) *values.Numeric{value,err:=values.NumericOf(text);if err!=nil{panic(err)};return &value}
type recordingJSONBDB struct {pgsid.DBTX;arguments []any;calls int;failure error}
func(db *recordingJSONBDB)Exec(ctx context.Context,sql string,arguments ...any)(pgconn.CommandTag,error){db.calls++;db.arguments=arguments;return pgconn.NewCommandTag("INSERT 0 1"),db.failure}
func TestRawJSONBReachesDatabase(t *testing.T){
 db:=&recordingJSONBDB{};queries:=New(db)
 raw:=documentText(t,${JSON.stringify('{"a":9007199254740993,"a":2}')});domain:=schema.RetainedDocument(raw);kind:="object";source:="deliberately wrong"
 params:=InsertDocumentParams{Document:raw,DomainDocument:&domain,ExpectedKind:&kind,ExpectedSource:&source}
 if err:=queries.InsertDocument(context.Background(),params);err==nil||db.calls!=0{t.Fatal("violating JSONB query reached database",err)}
 source=${JSON.stringify('{"a": 2}')}
 if err:=queries.InsertDocument(context.Background(),params);err!=nil||db.calls!=1{t.Fatal(err)}
 if len(db.arguments)!=4||db.arguments[0]!=params.Document||db.arguments[1]!=params.DomainDocument||db.arguments[2]!=params.ExpectedKind||db.arguments[3]!=params.ExpectedSource{t.Fatal("raw JSONB parameters changed")}
 db.failure=&pgconn.PgError{Code:"22P02",Message:"invalid JSONB input"}
 if err:=queries.InsertDocument(context.Background(),params);!errors.Is(err,db.failure)||db.calls!=2{t.Fatal("database conversion error lost",err)}
}
func TestCoercedJSONBValues(t *testing.T){
 kind:="object";source:=${JSON.stringify('{"a": 9007199254740993.00}')};value:=jsonbDocument(t,source)
 input:=pgsid.PublicJsonbWritesCheckInput{Document:pgsid.KnownCheckValue(value),DomainDocument:pgsid.KnownCheckValue(value),ExpectedKind:pgsid.KnownCheckValue(&kind),ExpectedSource:pgsid.KnownCheckValue(&source)}
 if err:=pgsid.ValidatePublicJsonbWritesChecks(input);err!=nil{t.Fatal(err)}
 kind="array";if err:=pgsid.ValidatePublicJsonbWritesChecks(input);err==nil{t.Fatal("wrong JSONB kind accepted")};kind="object"
 input.Document=pgsid.NullCheckValue[*values.JSON[any]]();if err:=pgsid.ValidatePublicJsonbWritesChecks(input);err==nil{t.Fatal("SQL NULL passed presence")}
 input.Document=pgsid.KnownCheckValue(jsonbDocument(t,"null"));kind="null";source="null"
 for _,check:=range func() []pgsid.CheckEvaluation {r, e := pgsid.EvaluatePublicJsonbWritesChecks(input); if e != nil {panic(e)}; return r}(){if check.Constraint()!="domain_shape"&&(!resultDecided(check)||!resultValid(check)||!resultTrue(check)){t.Fatal("JSON null became SQL NULL",check)}}
}
func TestJSONBTextCasts(t *testing.T){
 db:=&recordingJSONBDB{};queries:=New(db);source:=${JSON.stringify('{"a":1,"a":2}')};expected:=${JSON.stringify('{"a": 2}')};bypass:=false
 params:=InsertDocumentTextParams{SourceText:&source,ExpectedSource:&expected,Bypass:&bypass}
 if err:=queries.InsertDocumentText(context.Background(),params);err!=nil||db.calls!=1{t.Fatal(err)}
 for _,c:=range []struct{source,state string}{{"[1,]","22P02"},{"1e131072","22003"},{${JSON.stringify('"\\u0000"')},"22P05"}}{
  source=c.source
  input:=pgsid.PublicJsonbTextWritesCheckInput{SourceText:pgsid.KnownCheckValue(&source),ExpectedSource:pgsid.KnownCheckValue(&expected),Bypass:pgsid.KnownCheckValue(&bypass)}
  result:=func() []pgsid.CheckEvaluation {r, e := pgsid.EvaluatePublicJsonbTextWritesChecks(input); if e != nil {panic(e)}; return r}()[0]
  if !resultDecided(result)||resultCode(result)!=c.state{t.Fatal("JSONB input error lost",c,result)}
  before:=db.calls;if err:=queries.InsertDocumentText(context.Background(),params);err==nil||db.calls!=before{t.Fatal("invalid JSONB text reached database",err)}
  bypass=true;if err:=queries.InsertDocumentText(context.Background(),params);err!=nil||db.calls!=before+1{t.Fatal("skipped JSONB cast failed",err)};bypass=false
 }
 source=${JSON.stringify('"\\u00e9"')};before:=db.calls
 if err:=queries.InsertDocumentText(context.Background(),params);err==nil||db.calls!=before{t.Fatal("UTF8 cast mismatch reached database",err)}
 expected=${JSON.stringify('"é"')}
 if err:=queries.InsertDocumentText(context.Background(),params);err!=nil||db.calls!=before+1{t.Fatal("matching UTF8 cast failed locally",err)}
 // With UTF8 declared for both encodings, text UTF8 cannot hold is refused as the server refuses
 // it, unsent.
 var refused *values.SQLError
 for _,c:=range []struct{text,message string}{{string([]byte{0}),${JSON.stringify('invalid byte sequence for encoding "UTF8": 0x00')}},{string([]byte{255}),${JSON.stringify('invalid byte sequence for encoding "UTF8": 0xff')}}}{source=c.text;before:=db.calls;if err:=queries.InsertDocumentText(context.Background(),params);!errors.As(err,&refused)||refused.SQLState()!="22021"||refused.Message()!=c.message||db.calls!=before{t.Fatal("invalid encoding reached database",err)}}
}
func TestJSONBFieldWrites(t *testing.T){
 key:="a";expected:="2";exists:=true;bypass:=false;value:=jsonbDocument(t,${JSON.stringify('{"a":1,"a":2}')})
 input:=pgsid.PublicJsonbFieldWritesCheckInput{Document:pgsid.KnownCheckValue(value),FieldName:pgsid.KnownCheckValue(&key),ExpectedText:pgsid.KnownCheckValue(&expected),ExpectedExists:pgsid.KnownCheckValue(&exists),Bypass:pgsid.KnownCheckValue(&bypass)}
 if err:=pgsid.ValidatePublicJsonbFieldWritesChecks(input);err!=nil{t.Fatal(err)}
 expected="wrong";if err:=pgsid.ValidatePublicJsonbFieldWritesChecks(input);err==nil{t.Fatal("wrong JSONB field accepted")}
 bypass=true;if err:=pgsid.ValidatePublicJsonbFieldWritesChecks(input);err!=nil{t.Fatal("skipped JSONB read failed",err)}
 db:=&recordingJSONBDB{};queries:=New(db);bypass=false;raw:=documentText(t,${JSON.stringify('{"a":1,"a":2}')});domain:=schema.RetainedDocument(raw)
 params:=InsertDocumentFieldParams{Document:&domain,FieldName:&key,ExpectedText:&expected,ExpectedExists:&exists,Bypass:&bypass}
 if err:=queries.InsertDocumentField(context.Background(),params);err==nil||db.calls!=0{t.Fatal("violating JSONB extraction reached database",err)}
 expected="2"
 if err:=queries.InsertDocumentField(context.Background(),params);err!=nil||db.calls!=1{t.Fatal("valid JSONB extraction input failed",err)}
 if len(db.arguments)!=5||db.arguments[0]!=params.Document||db.arguments[1]!=params.FieldName||db.arguments[2]!=params.ExpectedText||db.arguments[3]!=params.ExpectedExists||db.arguments[4]!=params.Bypass{t.Fatal("raw JSONB read parameters changed")}
}
func TestJSONBCustomConversionBoundary(t *testing.T){
 bypass:=false;label:=schema.ConversionLabel("plain")
 input:=pgsid.PublicJsonbConversionBoundariesCheckInput{Label:pgsid.KnownCheckValue(&label),Expected:pgsid.KnownCheckValue(jsonbDocument(t,${JSON.stringify('"custom"')})),Bypass:pgsid.KnownCheckValue(&bypass)}
 for _,check:=range func() []pgsid.CheckEvaluation {r, e := pgsid.EvaluatePublicJsonbConversionBoundariesChecks(input); if e != nil {return nil}; return r}(){if resultDecided(check){t.Fatal("custom conversion guessed",check)}}
 input.Label=pgsid.NullCheckValue[*schema.ConversionLabel]();input.Expected=pgsid.NullCheckValue[*values.JSON[any]]()
 for _,check:=range func() []pgsid.CheckEvaluation {r, e := pgsid.EvaluatePublicJsonbConversionBoundariesChecks(input); if e != nil {panic(e)}; return r}(){if !resultDecided(check)||!resultValid(check)||!resultTrue(check){t.Fatal("custom conversion SQL NULL lost",check)}}
 input.Label=pgsid.KnownCheckValue(&label)
 bypass=true;if err:=pgsid.ValidatePublicJsonbConversionBoundariesChecks(input);err!=nil{t.Fatal("skipped custom conversion failed",err)}
}
func TestJSONBConversionWrites(t *testing.T){
 text:="[1,null]";flag:=true;integer:=int64(9223372036854775807);bypass:=false;number:=numericText("9007199254740993.12300")
 sourceJson:=jsonbDocument(t,${JSON.stringify('{"a":1,"a":2}')});sourceStored:=jsonbDocument(t,${JSON.stringify('{"aa":1,"é":2}')});targetText:=jsonbDocument(t,${JSON.stringify('"[1,null]"')});targetNumber:=jsonbDocument(t,"9007199254740993.12300")
 targetFlag:=jsonbDocument(t,"true");targetInteger:=jsonbDocument(t,"9223372036854775807");targetJson:=jsonbDocument(t,${JSON.stringify('{"a":2}')});targetStored:=jsonbDocument(t,${JSON.stringify('{"aa":1,"é":2}')})
 input:=pgsid.PublicJsonbConversionWritesCheckInput{SourceText:pgsid.KnownCheckValue(&text),SourceNumber:pgsid.KnownCheckValue(number),SourceFlag:pgsid.KnownCheckValue(&flag),SourceInteger:pgsid.KnownCheckValue(&integer),SourceJson:pgsid.KnownCheckValue(sourceJson),SourceStored:pgsid.KnownCheckValue(sourceStored),ExpectedText:pgsid.KnownCheckValue(targetText),ExpectedNumber:pgsid.KnownCheckValue(targetNumber),ExpectedFlag:pgsid.KnownCheckValue(targetFlag),ExpectedInteger:pgsid.KnownCheckValue(targetInteger),ExpectedJson:pgsid.KnownCheckValue(targetJson),ExpectedStored:pgsid.KnownCheckValue(targetStored),Bypass:pgsid.KnownCheckValue(&bypass)}
 // The input's fields, each a value or NULL, and the values they point to.
 saved:=input;held:=[]any{&text,number,&flag,&integer,sourceJson,sourceStored,targetText,targetNumber,targetFlag,targetInteger,targetJson,targetStored,&bypass}
 before,_:=json.Marshal(held)
 if err:=pgsid.ValidatePublicJsonbConversionWritesChecks(input);err!=nil{t.Fatal(err)}
 after,_:=json.Marshal(held);if !reflect.DeepEqual(input,saved)||string(before)!=string(after){t.Fatal("conversion mutated input")}
 input.ExpectedText=pgsid.KnownCheckValue(jsonbDocument(t,"false"))
 if err:=pgsid.ValidatePublicJsonbConversionWritesChecks(input);err==nil{t.Fatal("string category lost")}
 input.SourceText=pgsid.NullCheckValue[*string]();input.ExpectedText=pgsid.NullCheckValue[*values.JSON[any]]()
 if err:=pgsid.ValidatePublicJsonbConversionWritesChecks(input);err!=nil{t.Fatal("SQL NULL lost",err)}
 input.SourceNumber=pgsid.KnownCheckValue(numericText("NaN"));input.ExpectedNumber=pgsid.KnownCheckValue(jsonbDocument(t,${JSON.stringify('"NaN"')}))
 if err:=pgsid.ValidatePublicJsonbConversionWritesChecks(input);err!=nil{t.Fatal("NaN category lost",err)}
 input.SourceJson=pgsid.KnownCheckValue(jsonbDocument(t,${JSON.stringify('"\\u0000"')}))
 for _,check:=range func() []pgsid.CheckEvaluation {r, e := pgsid.EvaluatePublicJsonbConversionWritesChecks(input); if e != nil {panic(e)}; return r}(){if check.Constraint()=="converted_json"&&(!resultDecided(check)||resultCode(check)!="22P05"){t.Fatal("JSON decoding error lost",check)}}
 bypass=true;if err:=pgsid.ValidatePublicJsonbConversionWritesChecks(input);err!=nil{t.Fatal("skipped conversion failed",err)}
 db:=&recordingJSONBDB{};queries:=New(db);bypass=false
 raw:=documentText(t,${JSON.stringify('{"a":1}')});expectedText:=documentText(t,${JSON.stringify('"[1,null]"')});expectedFlag:=documentText(t,"true");expectedInteger:=documentText(t,"9223372036854775807")
 params:=InsertDocumentConversionParams{SourceText:&text,SourceFlag:&flag,SourceInteger:&integer,SourceJson:&raw,SourceStored:&raw,ExpectedText:&expectedText,ExpectedFlag:&expectedFlag,ExpectedInteger:&expectedInteger,ExpectedJson:&raw,ExpectedStored:&raw,Bypass:&bypass}
 if err:=queries.InsertDocumentConversion(context.Background(),params);err!=nil||db.calls!=1{t.Fatal("raw conversion rejected locally",err)}
 if len(db.arguments)!=11||db.arguments[0]!=params.SourceText||db.arguments[1]!=params.SourceFlag||db.arguments[2]!=params.SourceInteger||db.arguments[3]!=params.SourceJson||db.arguments[4]!=params.SourceStored||db.arguments[5]!=params.ExpectedText||db.arguments[6]!=params.ExpectedFlag||db.arguments[7]!=params.ExpectedInteger||db.arguments[8]!=params.ExpectedJson||db.arguments[9]!=params.ExpectedStored||db.arguments[10]!=params.Bypass{t.Fatal("raw conversion parameters changed")}
}
func TestJSONBFormatWrites(t *testing.T){
 arrays:=true;bypass:=false;pretty:=${JSON.stringify(['{', '    "b": [', '        1', '    ]', '}'].join('\n'))}
 value:=jsonbDocument(t,${JSON.stringify('{"a":null,"b":[null,1]}')})
 input:=pgsid.PublicJsonbFormatWritesCheckInput{Document:pgsid.KnownCheckValue(value),StripArrays:pgsid.KnownCheckValue(&arrays),ExpectedDefault:pgsid.KnownCheckValue(jsonbDocument(t,${JSON.stringify('{"b":[null,1]}')})),ExpectedStrip:pgsid.KnownCheckValue(jsonbDocument(t,${JSON.stringify('{"b":[1]}')})),ExpectedPretty:pgsid.KnownCheckValue(&pretty),Bypass:pgsid.KnownCheckValue(&bypass)}
 before,_:=json.Marshal(value)
 if err:=pgsid.ValidatePublicJsonbFormatWritesChecks(input);err!=nil{t.Fatal(err)}
 after,_:=json.Marshal(value);if string(before)!=string(after){t.Fatal("null stripping changed input")}
 pretty="wrong";if err:=pgsid.ValidatePublicJsonbFormatWritesChecks(input);err==nil{t.Fatal("wrong pretty layout accepted")}
 input.StripArrays=pgsid.NullCheckValue[*bool]();input.ExpectedStrip=pgsid.NullCheckValue[*values.JSON[any]]();input.ExpectedPretty=pgsid.NullCheckValue[*string]()
 if err:=pgsid.ValidatePublicJsonbFormatWritesChecks(input);err!=nil{t.Fatal("SQL NULL flag lost",err)}
 bypass=true;if err:=pgsid.ValidatePublicJsonbFormatWritesChecks(input);err!=nil{t.Fatal("skipped format failed",err)};bypass=false
 db:=&recordingJSONBDB{};queries:=New(db);raw:=documentText(t,${JSON.stringify('{"a":null,"b":[null,1]}')});domain:=schema.RetainedDocument(raw)
 params:=InsertDocumentFormatParams{Document:&domain,StripArrays:&arrays,ExpectedDefault:&raw,ExpectedStrip:&raw,ExpectedPretty:&pretty,Bypass:&bypass}
 if err:=queries.InsertDocumentFormat(context.Background(),params);err==nil||db.calls!=0{t.Fatal("violating format reached database",err)}
 expectedDefault:=documentText(t,${JSON.stringify('{"b":[null,1]}')});expectedStrip:=documentText(t,${JSON.stringify('{"b":[1]}')});pretty=${JSON.stringify(['{', '    "b": [', '        1', '    ]', '}'].join('\n'))}
 params=InsertDocumentFormatParams{Document:&domain,StripArrays:&arrays,ExpectedDefault:&expectedDefault,ExpectedStrip:&expectedStrip,ExpectedPretty:&pretty,Bypass:&bypass}
 if err:=queries.InsertDocumentFormat(context.Background(),params);err!=nil||db.calls!=1{t.Fatal("valid format rejected locally",err)}
 if len(db.arguments)!=6||db.arguments[0]!=params.Document||db.arguments[1]!=params.StripArrays||db.arguments[2]!=params.ExpectedDefault||db.arguments[3]!=params.ExpectedStrip||db.arguments[4]!=params.ExpectedPretty||db.arguments[5]!=params.Bypass{t.Fatal("raw format parameters changed")}
}
func TestJSONBEditWrites(t *testing.T){
 key:="a";index:=int32(-1);bypass:=false
 left:=jsonbDocument(t,${JSON.stringify('["a",1,"a",["a"],{"a":1}]')});right:=jsonbDocument(t,"[null]")
 input:=pgsid.PublicJsonbEditWritesCheckInput{Lhs:pgsid.KnownCheckValue(left),Rhs:pgsid.KnownCheckValue(right),KeyName:pgsid.KnownCheckValue(&key),ElementIndex:pgsid.KnownCheckValue(&index),ExpectedConcat:pgsid.KnownCheckValue(jsonbDocument(t,${JSON.stringify('["a",1,"a",["a"],{"a":1},null]')})),ExpectedKey:pgsid.KnownCheckValue(jsonbDocument(t,${JSON.stringify('[1,["a"],{"a":1}]')})),ExpectedIndex:pgsid.KnownCheckValue(jsonbDocument(t,${JSON.stringify('["a",1,"a",["a"]]')})),Bypass:pgsid.KnownCheckValue(&bypass)}
 before,_:=json.Marshal([]*values.JSON[any]{left,right})
 if err:=pgsid.ValidatePublicJsonbEditWritesChecks(input);err!=nil{t.Fatal(err)}
 after,_:=json.Marshal([]*values.JSON[any]{left,right});if string(before)!=string(after){t.Fatal("JSONB input ownership lost")}
 input.ExpectedConcat=pgsid.KnownCheckValue(jsonbDocument(t,"[]"));if err:=pgsid.ValidatePublicJsonbEditWritesChecks(input);err==nil{t.Fatal("wrong edited value accepted")}
 bypass=true;if err:=pgsid.ValidatePublicJsonbEditWritesChecks(input);err!=nil{t.Fatal("skipped edits failed",err)};bypass=false
 db:=&recordingJSONBDB{};queries:=New(db);raw:=documentText(t,"[1,2]");domain:=schema.RetainedDocument(raw)
 params:=InsertDocumentEditParams{Lhs:&domain,Rhs:&raw,KeyName:&key,ElementIndex:&index,ExpectedConcat:&raw,ExpectedKey:&raw,ExpectedIndex:&raw,Bypass:&bypass}
 if err:=queries.InsertDocumentEdit(context.Background(),params);err==nil||db.calls!=0{t.Fatal("violating edits reached database",err)}
 expectedConcat:=documentText(t,"[1,2,1,2]");expectedIndex:=documentText(t,"[1]")
 params=InsertDocumentEditParams{Lhs:&domain,Rhs:&raw,KeyName:&key,ElementIndex:&index,ExpectedConcat:&expectedConcat,ExpectedKey:&raw,ExpectedIndex:&expectedIndex,Bypass:&bypass}
 if err:=queries.InsertDocumentEdit(context.Background(),params);err!=nil||db.calls!=1{t.Fatal("valid edits rejected locally",err)}
 if len(db.arguments)!=8||db.arguments[0]!=params.Lhs||db.arguments[1]!=params.Rhs||db.arguments[2]!=params.KeyName||db.arguments[3]!=params.ElementIndex||db.arguments[4]!=params.ExpectedConcat||db.arguments[5]!=params.ExpectedKey||db.arguments[6]!=params.ExpectedIndex||db.arguments[7]!=params.Bypass{t.Fatal("raw edit parameters changed")}
}
func TestJSONBScalarWrites(t *testing.T){
 count:=int32(2);flag:=true;wire:="000200000000000200011388";bypass:=false
 input:=pgsid.PublicJsonbScalarWritesCheckInput{NumericDocument:pgsid.KnownCheckValue(jsonbDocument(t,"1.5")),BooleanDocument:pgsid.KnownCheckValue(jsonbDocument(t,"true")),ExpectedCount:pgsid.KnownCheckValue(&count),ExpectedFlag:pgsid.KnownCheckValue(&flag),ExpectedNumeric:pgsid.KnownCheckValue(&wire),Bypass:pgsid.KnownCheckValue(&bypass)}
 if err:=pgsid.ValidatePublicJsonbScalarWritesChecks(input);err!=nil{t.Fatal(err)}
 count=1;if err:=pgsid.ValidatePublicJsonbScalarWritesChecks(input);err==nil{t.Fatal("wrong rounded count accepted")};count=2
 input.NumericDocument=pgsid.KnownCheckValue(jsonbDocument(t,${JSON.stringify('"1"')}));input.BooleanDocument=pgsid.KnownCheckValue(jsonbDocument(t,"1"))
 for _,check:=range func() []pgsid.CheckEvaluation {r, e := pgsid.EvaluatePublicJsonbScalarWritesChecks(input); if e != nil {panic(e)}; return r}(){if !resultDecided(check)||resultCode(check)!="22023"{t.Fatal("wrong scalar kind lost",check)}}
 input.NumericDocument=pgsid.KnownCheckValue(jsonbDocument(t,"2147483647.5"))
 for _,check:=range func() []pgsid.CheckEvaluation {r, e := pgsid.EvaluatePublicJsonbScalarWritesChecks(input); if e != nil {panic(e)}; return r}(){if check.Constraint()=="rounded_count"&&(!resultDecided(check)||resultCode(check)!="22003"){t.Fatal("rounding overflow lost",check)}}
 bypass=true;if err:=pgsid.ValidatePublicJsonbScalarWritesChecks(input);err!=nil{t.Fatal("skipped casts failed",err)};bypass=false
 input.NumericDocument=pgsid.KnownCheckValue(jsonbDocument(t,"null"));input.BooleanDocument=pgsid.KnownCheckValue(jsonbDocument(t,"null"));input.ExpectedCount=pgsid.NullCheckValue[*int32]();input.ExpectedFlag=pgsid.NullCheckValue[*bool]();input.ExpectedNumeric=pgsid.NullCheckValue[*string]()
 if err:=pgsid.ValidatePublicJsonbScalarWritesChecks(input);err!=nil{t.Fatal("JSON null cast was not SQL NULL",err)}
 db:=&recordingJSONBDB{};queries:=New(db);raw:=documentText(t,"1.5");domain:=schema.RetainedDocument(raw);boolean:=documentText(t,"true")
 params:=InsertDocumentScalarParams{NumericDocument:&domain,BooleanDocument:&boolean,ExpectedCount:&count,ExpectedFlag:&flag,ExpectedNumeric:&wire,Bypass:&bypass}
 if err:=queries.InsertDocumentScalar(context.Background(),params);err!=nil||db.calls!=1{t.Fatal("raw scalar casts failed locally",err)}
 if len(db.arguments)!=6||db.arguments[0]!=params.NumericDocument||db.arguments[1]!=params.BooleanDocument||db.arguments[2]!=params.ExpectedCount||db.arguments[3]!=params.ExpectedFlag||db.arguments[4]!=params.ExpectedNumeric||db.arguments[5]!=params.Bypass{t.Fatal("raw scalar parameters changed")}
}
func TestJSONBRelationWrites(t *testing.T){
 equal:=true;contains:=true;order:=int32(0);bypass:=false;value:=jsonbDocument(t,${JSON.stringify('{"a":1}')})
 input:=pgsid.PublicJsonbRelationWritesCheckInput{Lhs:pgsid.KnownCheckValue(value),Rhs:pgsid.KnownCheckValue(value),ExpectedEqual:pgsid.KnownCheckValue(&equal),ExpectedContains:pgsid.KnownCheckValue(&contains),ExpectedOrder:pgsid.KnownCheckValue(&order),Bypass:pgsid.KnownCheckValue(&bypass)}
 if err:=pgsid.ValidatePublicJsonbRelationWritesChecks(input);err!=nil{t.Fatal(err)}
 equal=false;if err:=pgsid.ValidatePublicJsonbRelationWritesChecks(input);err==nil{t.Fatal("wrong JSONB equality accepted")}
 equal=true;order=1;if err:=pgsid.ValidatePublicJsonbRelationWritesChecks(input);err==nil{t.Fatal("wrong JSONB comparator accepted")};order=0
 for _,c:=range []struct{a,b string;order int32}{{"[]","null",-1},{"[null]","[[]]",-1},{${JSON.stringify('"é"')},${JSON.stringify('"z"')},73},{${JSON.stringify('{"aa":1,"é":9}')},${JSON.stringify('{"aa":2,"é":0}')},-1}}{
  input.Lhs=pgsid.KnownCheckValue(jsonbDocument(t,c.a));input.Rhs=pgsid.KnownCheckValue(jsonbDocument(t,c.b));order=c.order
  for _,check:=range func() []pgsid.CheckEvaluation {r, e := pgsid.EvaluatePublicJsonbRelationWritesChecks(input); if e != nil {panic(e)}; return r}(){if check.Constraint()=="compared_value"&&(!resultDecided(check)||!resultValid(check)||!resultTrue(check)){t.Fatal("C UTF8 JSONB comparison failed",c,check)}}
 }

 bypass=true;if err:=pgsid.ValidatePublicJsonbRelationWritesChecks(input);err!=nil{t.Fatal("skipped JSONB relation failed",err)}
 db:=&recordingJSONBDB{};queries:=New(db);bypass=false;raw:=documentText(t,${JSON.stringify('{"a":1}')});domain:=schema.RetainedDocument(raw)
 params:=InsertDocumentRelationParams{Lhs:&domain,Rhs:&raw,ExpectedEqual:&equal,ExpectedContains:&contains,ExpectedOrder:&order,Bypass:&bypass}
 if err:=queries.InsertDocumentRelation(context.Background(),params);err==nil||db.calls!=0{t.Fatal("violating JSONB relation reached database",err)}
 order=0
 if err:=queries.InsertDocumentRelation(context.Background(),params);err!=nil||db.calls!=1{t.Fatal("valid JSONB relation failed locally",err)}
 if len(db.arguments)!=6||db.arguments[0]!=params.Lhs||db.arguments[1]!=params.Rhs||db.arguments[2]!=params.ExpectedEqual||db.arguments[3]!=params.ExpectedContains||db.arguments[4]!=params.ExpectedOrder||db.arguments[5]!=params.Bypass{t.Fatal("raw JSONB relation parameters changed")}
}
`,
    )
    await writeFile(
      join(root, 'generated/queries/pgsid/pgx/check_results_test.go'),
      goCheckResultHelpers('pgsidpgx'),
    )
    await writeFile(
      join(root, 'generated/queries/pgsid/pgx/jsonb_payload_test.go'),
      `package pgsidpgx
import (
 "encoding/json"
 "testing"
 checkruntime "example.com/pgsid-fixture/generated/pgsid/checkrust/checkruntime"
 schema "example.com/pgsid-fixture/generated/schema/public"
)
func (o CheckOptional[T]) MarshalJSON() ([]byte, error) {return json.Marshal(struct{V T;Set,Null bool}{o.value,o.set,o.null})}
func TestCoercedJSONBValues(t *testing.T){
 kind:="object";source:=${JSON.stringify('{"a": 9007199254740993.00}')};value:=checkruntime.MakeJsonbValue(source)
 input:=publicJsonbWritesCheckInput{Document:KnownCheckValue(value),DomainDocument:KnownCheckValue(value),ExpectedKind:KnownCheckValue(&kind),ExpectedSource:KnownCheckValue(&source)}
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]CheckEvaluation, error) { return evaluatePublicJsonbWritesChecks(input) }});err!=nil{t.Fatal(err)}
 kind="array";if err:=checkFirstFailure(checkStage{evaluate: func() ([]CheckEvaluation, error) { return evaluatePublicJsonbWritesChecks(input) }});err==nil{t.Fatal("wrong JSONB kind accepted")};kind="object"
 input.Document=NullCheckValue[checkruntime.JsonbValue]();if err:=checkFirstFailure(checkStage{evaluate: func() ([]CheckEvaluation, error) { return evaluatePublicJsonbWritesChecks(input) }});err==nil{t.Fatal("SQL NULL passed presence")}
 input.Document=KnownCheckValue(checkruntime.JsonbValue{Kind:checkruntime.JsonbValueError,Error:checkruntime.MakeSqlError(${parseInt('22003', 36)})})
 for _,check:=range func() []CheckEvaluation {r, e := evaluatePublicJsonbWritesChecks(input); if e != nil {panic(e)}; return r}(){if check.Constraint()!="domain_shape"&&(!resultDecided(check)||resultCode(check)!="22003"){t.Fatal("JSONB error lost",check)}}
 for _,mutate:=range []func(*checkruntime.JsonbPayload){
  func(p *checkruntime.JsonbPayload){p.Root=0},func(p *checkruntime.JsonbPayload){p.Root=999},func(p *checkruntime.JsonbPayload){p.Root=-1},
  func(p *checkruntime.JsonbPayload){p.Nodes[1].Kind=7},func(p *checkruntime.JsonbPayload){p.Nodes[1].Child=1},func(p *checkruntime.JsonbPayload){p.Nodes[1].Child=999},
  func(p *checkruntime.JsonbPayload){p.Nodes[2].Next=2},func(p *checkruntime.JsonbPayload){p.Nodes[2].Next=999},func(p *checkruntime.JsonbPayload){p.Nodes[2].Child=1},
  func(p *checkruntime.JsonbPayload){p.Nodes[2].TextEnd=999},func(p *checkruntime.JsonbPayload){p.Nodes[2].TextStart=p.Nodes[2].TextEnd+1},
  func(p *checkruntime.JsonbPayload){p.Nodes[2].KeyStart=-1},func(p *checkruntime.JsonbPayload){p.Characters[p.Nodes[2].KeyStart]=0},
  func(p *checkruntime.JsonbPayload){p.Characters[p.Nodes[2].TextStart]=0},func(p *checkruntime.JsonbPayload){p.Characters[0]=0xd800},
 }{
  bad:=checkruntime.MakeJsonbValue(${JSON.stringify('{"a":"x"}')});mutate(&bad.Value);input.Document=KnownCheckValue(bad)
  for _,check:=range func() []CheckEvaluation {r, e := evaluatePublicJsonbWritesChecks(input); if e != nil {return nil}; return r}(){if check.Constraint()!="domain_shape"&&resultDecided(check){t.Fatal("invalid JSONB graph became definite",check)}}
 }
 for _,text:=range []string{"NaN","1e999999",${JSON.stringify('{"a":1}')} ,"null","1,2"}{
  bad:=checkruntime.MakeJsonbValue("1");bad.Value.Characters=[]rune(text);bad.Value.Nodes[1].TextStart=0;bad.Value.Nodes[1].TextEnd=len([]rune(text));input.Document=KnownCheckValue(bad)
  for _,check:=range func() []CheckEvaluation {r, e := evaluatePublicJsonbWritesChecks(input); if e != nil {return nil}; return r}(){if check.Constraint()!="domain_shape"&&resultDecided(check){t.Fatal("invalid JSONB number became definite",text,check)}}
 }
 input.Document=KnownCheckValue(checkruntime.MakeJsonbValue("null"));kind="null";source="null"
 for _,check:=range func() []CheckEvaluation {r, e := evaluatePublicJsonbWritesChecks(input); if e != nil {panic(e)}; return r}(){if check.Constraint()!="domain_shape"&&(!resultDecided(check)||!resultValid(check)||!resultTrue(check)){t.Fatal("JSON null became SQL NULL",check)}}
}
func TestJSONBFieldWrites(t *testing.T){
 key:="a";expected:="2";exists:=true;bypass:=false;value:=checkruntime.MakeJsonbValue(${JSON.stringify('{"a":1,"a":2}')})
 input:=publicJsonbFieldWritesCheckInput{Document:KnownCheckValue(value),FieldName:KnownCheckValue(&key),ExpectedText:KnownCheckValue(&expected),ExpectedExists:KnownCheckValue(&exists),Bypass:KnownCheckValue(&bypass)}
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]CheckEvaluation, error) { return evaluatePublicJsonbFieldWritesChecks(input) }});err!=nil{t.Fatal(err)}
 expected="wrong";if err:=checkFirstFailure(checkStage{evaluate: func() ([]CheckEvaluation, error) { return evaluatePublicJsonbFieldWritesChecks(input) }});err==nil{t.Fatal("wrong JSONB field accepted")}
 input.Document=KnownCheckValue(checkruntime.JsonbValue{Kind:checkruntime.JsonbValueError,Error:checkruntime.MakeSqlError(${parseInt('22003', 36)})})
 for _,check:=range func() []CheckEvaluation {r, e := evaluatePublicJsonbFieldWritesChecks(input); if e != nil {panic(e)}; return r}(){if !resultDecided(check)||resultCode(check)!="22003"{t.Fatal("JSONB error lost",check)}}
 bypass=true;if err:=checkFirstFailure(checkStage{evaluate: func() ([]CheckEvaluation, error) { return evaluatePublicJsonbFieldWritesChecks(input) }});err!=nil{t.Fatal("skipped JSONB read failed",err)}
}
func TestJSONBCustomConversionBoundary(t *testing.T){
 bypass:=false;label:=schema.ConversionLabel("plain")
 input:=publicJsonbConversionBoundariesCheckInput{Label:KnownCheckValue(&label),Expected:KnownCheckValue(checkruntime.MakeJsonbValue(${JSON.stringify('"custom"')})),Bypass:KnownCheckValue(&bypass)}
 for _,check:=range func() []CheckEvaluation {r, e := evaluatePublicJsonbConversionBoundariesChecks(input); if e != nil {return nil}; return r}(){if resultDecided(check){t.Fatal("custom conversion guessed",check)}}
 input.Label=NullCheckValue[*schema.ConversionLabel]();input.Expected=KnownCheckValue(checkruntime.JsonbNull())
 for _,check:=range func() []CheckEvaluation {r, e := evaluatePublicJsonbConversionBoundariesChecks(input); if e != nil {panic(e)}; return r}(){if !resultDecided(check)||!resultValid(check)||!resultTrue(check){t.Fatal("custom conversion SQL NULL lost",check)}}
 input.Label=KnownCheckValue(&label)
 bypass=true;if err:=checkFirstFailure(checkStage{evaluate: func() ([]CheckEvaluation, error) { return evaluatePublicJsonbConversionBoundariesChecks(input) }});err!=nil{t.Fatal("skipped custom conversion failed",err)}
}
func TestJSONBConversionWrites(t *testing.T){
 text:="[1,null]";flag:=true;integer:=int64(9223372036854775807);bypass:=false
 input:=publicJsonbConversionWritesCheckInput{SourceText:KnownCheckValue(&text),SourceNumber:KnownCheckValue(checkruntime.MakeNumericValue("9007199254740993.12300")),SourceFlag:KnownCheckValue(&flag),SourceInteger:KnownCheckValue(&integer),SourceJson:KnownCheckValue(checkruntime.MakeJsonValue(${JSON.stringify('{"a":1,"a":2}')})),SourceStored:KnownCheckValue(checkruntime.MakeJsonbValue(${JSON.stringify('{"aa":1,"é":2}')})),ExpectedText:KnownCheckValue(checkruntime.MakeJsonbValue(${JSON.stringify('"[1,null]"')})),ExpectedNumber:KnownCheckValue(checkruntime.MakeJsonbValue("9007199254740993.12300")),ExpectedFlag:KnownCheckValue(checkruntime.MakeJsonbValue("true")),ExpectedInteger:KnownCheckValue(checkruntime.MakeJsonbValue("9223372036854775807")),ExpectedJson:KnownCheckValue(checkruntime.MakeJsonbValue(${JSON.stringify('{"a":2}')})),ExpectedStored:KnownCheckValue(checkruntime.MakeJsonbValue(${JSON.stringify('{"aa":1,"é":2}')})),Bypass:KnownCheckValue(&bypass)}
 before,_:=json.Marshal(input)
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]CheckEvaluation, error) { return evaluatePublicJsonbConversionWritesChecks(input) }});err!=nil{t.Fatal(err)}
 after,_:=json.Marshal(input);if string(before)!=string(after){t.Fatal("conversion mutated input")}
 input.ExpectedText=KnownCheckValue(checkruntime.MakeJsonbValue("false"))
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]CheckEvaluation, error) { return evaluatePublicJsonbConversionWritesChecks(input) }});err==nil{t.Fatal("string category lost")}
 input.SourceText=NullCheckValue[*string]();input.ExpectedText=KnownCheckValue(checkruntime.JsonbNull())
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]CheckEvaluation, error) { return evaluatePublicJsonbConversionWritesChecks(input) }});err!=nil{t.Fatal("SQL NULL lost",err)}
 input.SourceNumber=KnownCheckValue(checkruntime.MakeNumericValue("NaN"));input.ExpectedNumber=KnownCheckValue(checkruntime.MakeJsonbValue(${JSON.stringify('"NaN"')}))
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]CheckEvaluation, error) { return evaluatePublicJsonbConversionWritesChecks(input) }});err!=nil{t.Fatal("NaN category lost",err)}
 input.SourceJson=KnownCheckValue(checkruntime.MakeJsonValue(${JSON.stringify('"\\u0000"')}))
 for _,check:=range func() []CheckEvaluation {r, e := evaluatePublicJsonbConversionWritesChecks(input); if e != nil {panic(e)}; return r}(){if check.Constraint()=="converted_json"&&(!resultDecided(check)||resultCode(check)!="22P05"){t.Fatal("JSON decoding error lost",check)}}
 input.SourceNumber=KnownCheckValue(checkruntime.NumericValue{Kind:checkruntime.NumericValueError,Error:checkruntime.MakeSqlError(${parseInt('22003', 36)})})
 for _,check:=range func() []CheckEvaluation {r, e := evaluatePublicJsonbConversionWritesChecks(input); if e != nil {panic(e)}; return r}(){if check.Constraint()=="converted_number"&&(!resultDecided(check)||resultCode(check)!="22003"){t.Fatal("conversion error lost",check)}}
 bypass=true;if err:=checkFirstFailure(checkStage{evaluate: func() ([]CheckEvaluation, error) { return evaluatePublicJsonbConversionWritesChecks(input) }});err!=nil{t.Fatal("skipped conversion failed",err)}
}
func TestJSONBFormatWrites(t *testing.T){
 arrays:=true;bypass:=false;pretty:=${JSON.stringify(['{', '    "b": [', '        1', '    ]', '}'].join('\n'))}
 value:=checkruntime.MakeJsonbValue(${JSON.stringify('{"a":null,"b":[null,1]}')})
 input:=publicJsonbFormatWritesCheckInput{Document:KnownCheckValue(value),StripArrays:KnownCheckValue(&arrays),ExpectedDefault:KnownCheckValue(checkruntime.MakeJsonbValue(${JSON.stringify('{"b":[null,1]}')})),ExpectedStrip:KnownCheckValue(checkruntime.MakeJsonbValue(${JSON.stringify('{"b":[1]}')})),ExpectedPretty:KnownCheckValue(&pretty),Bypass:KnownCheckValue(&bypass)}
 before,_:=json.Marshal(value)
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]CheckEvaluation, error) { return evaluatePublicJsonbFormatWritesChecks(input) }});err!=nil{t.Fatal(err)}
 after,_:=json.Marshal(value);if string(before)!=string(after){t.Fatal("null stripping changed input")}
 pretty="wrong";if err:=checkFirstFailure(checkStage{evaluate: func() ([]CheckEvaluation, error) { return evaluatePublicJsonbFormatWritesChecks(input) }});err==nil{t.Fatal("wrong pretty layout accepted")}
 input.StripArrays=NullCheckValue[*bool]();input.ExpectedStrip=NullCheckValue[checkruntime.JsonbValue]();input.ExpectedPretty=NullCheckValue[*string]()
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]CheckEvaluation, error) { return evaluatePublicJsonbFormatWritesChecks(input) }});err!=nil{t.Fatal("SQL NULL flag lost",err)}
 input.Document=KnownCheckValue(checkruntime.JsonbValue{Kind:checkruntime.JsonbValueError,Error:checkruntime.MakeSqlError(${parseInt('22003', 36)})})
 for _,check:=range func() []CheckEvaluation {r, e := evaluatePublicJsonbFormatWritesChecks(input); if e != nil {panic(e)}; return r}(){if !resultDecided(check)||resultCode(check)!="22003"{t.Fatal("format error lost",check)}}
 bypass=true;if err:=checkFirstFailure(checkStage{evaluate: func() ([]CheckEvaluation, error) { return evaluatePublicJsonbFormatWritesChecks(input) }});err!=nil{t.Fatal("skipped format failed",err)};bypass=false
}
func TestJSONBEditWrites(t *testing.T){
 key:="a";index:=int32(-1);bypass:=false
 left:=checkruntime.MakeJsonbValue(${JSON.stringify('["a",1,"a",["a"],{"a":1}]')});right:=checkruntime.MakeJsonbValue("[null]")
 input:=publicJsonbEditWritesCheckInput{Lhs:KnownCheckValue(left),Rhs:KnownCheckValue(right),KeyName:KnownCheckValue(&key),ElementIndex:KnownCheckValue(&index),ExpectedConcat:KnownCheckValue(checkruntime.MakeJsonbValue(${JSON.stringify('["a",1,"a",["a"],{"a":1},null]')})),ExpectedKey:KnownCheckValue(checkruntime.MakeJsonbValue(${JSON.stringify('[1,["a"],{"a":1}]')})),ExpectedIndex:KnownCheckValue(checkruntime.MakeJsonbValue(${JSON.stringify('["a",1,"a",["a"]]')})),Bypass:KnownCheckValue(&bypass)}
 before,_:=json.Marshal([]checkruntime.JsonbValue{left,right})
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]CheckEvaluation, error) { return evaluatePublicJsonbEditWritesChecks(input) }});err!=nil{t.Fatal(err)}
 after,_:=json.Marshal([]checkruntime.JsonbValue{left,right});if string(before)!=string(after){t.Fatal("JSONB input ownership lost")}
 input.ExpectedConcat=KnownCheckValue(checkruntime.MakeJsonbValue("[]"));if err:=checkFirstFailure(checkStage{evaluate: func() ([]CheckEvaluation, error) { return evaluatePublicJsonbEditWritesChecks(input) }});err==nil{t.Fatal("wrong edited value accepted")}
 input.Lhs=KnownCheckValue(checkruntime.JsonbValue{Kind:checkruntime.JsonbValueError,Error:checkruntime.MakeSqlError(${parseInt('22003', 36)})});input.Rhs=KnownCheckValue(checkruntime.JsonbValue{Kind:checkruntime.JsonbValueError,Error:checkruntime.MakeSqlError(${parseInt('22012', 36)})})
 for _,check:=range func() []CheckEvaluation {r, e := evaluatePublicJsonbEditWritesChecks(input); if e != nil {panic(e)}; return r}(){if !resultDecided(check)||resultCode(check)!="22003"{t.Fatal("edit error precedence lost",check)}}
 bypass=true;if err:=checkFirstFailure(checkStage{evaluate: func() ([]CheckEvaluation, error) { return evaluatePublicJsonbEditWritesChecks(input) }});err!=nil{t.Fatal("skipped edits failed",err)};bypass=false
}
func TestJSONBScalarWrites(t *testing.T){
 count:=int32(2);flag:=true;wire:="000200000000000200011388";bypass:=false
 input:=publicJsonbScalarWritesCheckInput{NumericDocument:KnownCheckValue(checkruntime.MakeJsonbValue("1.5")),BooleanDocument:KnownCheckValue(checkruntime.MakeJsonbValue("true")),ExpectedCount:KnownCheckValue(&count),ExpectedFlag:KnownCheckValue(&flag),ExpectedNumeric:KnownCheckValue(&wire),Bypass:KnownCheckValue(&bypass)}
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]CheckEvaluation, error) { return evaluatePublicJsonbScalarWritesChecks(input) }});err!=nil{t.Fatal(err)}
 count=1;if err:=checkFirstFailure(checkStage{evaluate: func() ([]CheckEvaluation, error) { return evaluatePublicJsonbScalarWritesChecks(input) }});err==nil{t.Fatal("wrong rounded count accepted")};count=2
 input.NumericDocument=KnownCheckValue(checkruntime.MakeJsonbValue(${JSON.stringify('"1"')}));input.BooleanDocument=KnownCheckValue(checkruntime.MakeJsonbValue("1"))
 for _,check:=range func() []CheckEvaluation {r, e := evaluatePublicJsonbScalarWritesChecks(input); if e != nil {panic(e)}; return r}(){if !resultDecided(check)||resultCode(check)!="22023"{t.Fatal("wrong scalar kind lost",check)}}
 input.NumericDocument=KnownCheckValue(checkruntime.MakeJsonbValue("2147483647.5"))
 for _,check:=range func() []CheckEvaluation {r, e := evaluatePublicJsonbScalarWritesChecks(input); if e != nil {panic(e)}; return r}(){if check.Constraint()=="rounded_count"&&(!resultDecided(check)||resultCode(check)!="22003"){t.Fatal("rounding overflow lost",check)}}
 bypass=true;if err:=checkFirstFailure(checkStage{evaluate: func() ([]CheckEvaluation, error) { return evaluatePublicJsonbScalarWritesChecks(input) }});err!=nil{t.Fatal("skipped casts failed",err)};bypass=false
 input.NumericDocument=KnownCheckValue(checkruntime.MakeJsonbValue("null"));input.BooleanDocument=KnownCheckValue(checkruntime.MakeJsonbValue("null"));input.ExpectedCount=NullCheckValue[*int32]();input.ExpectedFlag=NullCheckValue[*bool]();input.ExpectedNumeric=NullCheckValue[*string]()
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]CheckEvaluation, error) { return evaluatePublicJsonbScalarWritesChecks(input) }});err!=nil{t.Fatal("JSON null cast was not SQL NULL",err)}
}
func TestJSONBRelationWrites(t *testing.T){
 equal:=true;contains:=true;order:=int32(0);bypass:=false;value:=checkruntime.MakeJsonbValue(${JSON.stringify('{"a":1}')})
 input:=publicJsonbRelationWritesCheckInput{Lhs:KnownCheckValue(value),Rhs:KnownCheckValue(value),ExpectedEqual:KnownCheckValue(&equal),ExpectedContains:KnownCheckValue(&contains),ExpectedOrder:KnownCheckValue(&order),Bypass:KnownCheckValue(&bypass)}
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]CheckEvaluation, error) { return evaluatePublicJsonbRelationWritesChecks(input) }});err!=nil{t.Fatal(err)}
 equal=false;if err:=checkFirstFailure(checkStage{evaluate: func() ([]CheckEvaluation, error) { return evaluatePublicJsonbRelationWritesChecks(input) }});err==nil{t.Fatal("wrong JSONB equality accepted")}
 equal=true;order=1;if err:=checkFirstFailure(checkStage{evaluate: func() ([]CheckEvaluation, error) { return evaluatePublicJsonbRelationWritesChecks(input) }});err==nil{t.Fatal("wrong JSONB comparator accepted")};order=0
 for _,c:=range []struct{a,b string;order int32}{{"[]","null",-1},{"[null]","[[]]",-1},{${JSON.stringify('"é"')},${JSON.stringify('"z"')},73},{${JSON.stringify('{"aa":1,"é":9}')},${JSON.stringify('{"aa":2,"é":0}')},-1}}{
  input.Lhs=KnownCheckValue(checkruntime.MakeJsonbValue(c.a));input.Rhs=KnownCheckValue(checkruntime.MakeJsonbValue(c.b));order=c.order
  for _,check:=range func() []CheckEvaluation {r, e := evaluatePublicJsonbRelationWritesChecks(input); if e != nil {panic(e)}; return r}(){if check.Constraint()=="compared_value"&&(!resultDecided(check)||!resultValid(check)||!resultTrue(check)){t.Fatal("C UTF8 JSONB comparison failed",c,check)}}
 }

 input.Lhs=KnownCheckValue(checkruntime.JsonbValue{Kind:checkruntime.JsonbValueError,Error:checkruntime.MakeSqlError(${parseInt('22003', 36)})})
 input.Rhs=KnownCheckValue(checkruntime.JsonbValue{Kind:checkruntime.JsonbValueError,Error:checkruntime.MakeSqlError(${parseInt('22012', 36)})})
 for _,check:=range func() []CheckEvaluation {r, e := evaluatePublicJsonbRelationWritesChecks(input); if e != nil {panic(e)}; return r}(){if !resultDecided(check)||resultCode(check)!="22003"{t.Fatal("JSONB error precedence lost",check)}}
 bypass=true;if err:=checkFirstFailure(checkStage{evaluate: func() ([]CheckEvaluation, error) { return evaluatePublicJsonbRelationWritesChecks(input) }});err!=nil{t.Fatal("skipped JSONB relation failed",err)}
}
`,
    )
    await writeGoEvaluatorFor(
      built,
      join(root, 'generated/queries/pgsid/pgx/jsonb_payload_test.go'),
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
