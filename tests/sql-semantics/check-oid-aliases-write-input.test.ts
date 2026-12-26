import { afterEach, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { oidAliasTypes } from '../../src/sql-semantics/expressions.js'
import { buildProject } from '../support/declared-settings.js'
import { writeGoEvaluatorFor } from '../support/go-evaluator.js'
import { goCheckResultHelpers } from '../support/go-check-results.js'
import { writeGoModule } from '../support/go-module.js'

const run = promisify(execFile)
const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('raw catalog alias parameters and portable CHECK inputs', () => {
  it('preserves named database parameters and validates every alias through nested domains', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-alias-write-input-'))
    roots.push(root)
    await mkdir(join(root, 'queries'))
    const names = oidAliasTypes.map((type) => type.slice('pg_catalog.'.length))
    const fields = names.flatMap((name) => ['position_' + name, 'domain_position_' + name])
    const schema =
      names
        .map(
          (name) =>
            `CREATE DOMAIN imported_edge_${name} AS ${name}; CREATE DOMAIN nested_edge_${name} AS imported_edge_${name};`,
        )
        .join('\n') +
      `
      CREATE TABLE alias_target(id integer);
      CREATE TABLE alias_writes(${names
        .flatMap((name) => [
          `position_${name} ${name}`,
          `domain_position_${name} nested_edge_${name}`,
        ])
        .join(',')},expected bytea,${names
        .flatMap((name) => [
          `CONSTRAINT position_${name}_wire CHECK(${name}send(position_${name})=expected)`,
          `CONSTRAINT domain_position_${name}_wire CHECK(${name}send(domain_position_${name})=expected)`,
        ])
        .join(',')});`
    await writeFile(join(root, 'schema.sql'), schema)
    await writeFile(
      join(root, 'queries/aliases.sql'),
      `-- name: InsertAliases :exec\nINSERT INTO alias_writes(${[...fields, 'expected'].join(',')}) VALUES (${[...fields, 'expected'].map((name) => '@' + name).join(',')});\n`,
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
    // A name of the alias's grammar, that an object may have.
    const goName = (name: string) =>
      JSON.stringify(
        name === 'regoperator'
          ? '===(integer,integer)'
          : name === 'regprocedure'
            ? 'alias_target(integer)'
            : 'alias_target',
      )
    const capital = (name: string) => name[0]!.toUpperCase() + name.slice(1)
    await writeFile(
      join(root, 'generated/queries/aliases/check_results_test.go'),
      goCheckResultHelpers('aliases'),
    )
    await writeFile(
      join(root, 'generated/queries/aliases/alias_input_test.go'),
      `package aliases
import (
 "context"
 "errors"
 "reflect"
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
func checksOf[T any](r T, e error) T {if e != nil {panic(e)};return r}
func checksOrNil[T any](r []T, e error) []T {if e != nil {return nil};return r}
type recordingAliasDB struct {pgsidpgx.DBTX;arguments []any;calls int;failure error}
func (db *recordingAliasDB) Exec(ctx context.Context, sql string, arguments ...any) (pgconn.CommandTag,error) {
 db.calls++;db.arguments=arguments;return pgconn.NewCommandTag("INSERT 0 1"),db.failure
}
func TestRawNamesReachDatabase(t *testing.T) {
 db:=&recordingAliasDB{};queries:=New(db);wire:=[]byte{0,0,0,125}
 ${names.map((name) => `position${capital(name)}:=values.${capital(name)}FromName(${goName(name)});domainPosition${capital(name)}:=schema.NewNestedEdge${capital(name)}(position${capital(name)})`).join('\n')}
 params:=InsertAliasesParams{
 ${names.map((name) => `Position${capital(name)}:values.NullFromPtr(&position${capital(name)}),DomainPosition${capital(name)}:values.NullFromPtr(&domainPosition${capital(name)}),`).join('\n')}
 Expected:values.NullFromPtr(&wire),
 }
 if err:=queries.InsertAliases(context.Background(),params);err!=nil {t.Fatal(err)}
 expected:=[]any{${names.flatMap((name) => [`params.Position${capital(name)}`, `params.DomainPosition${capital(name)}`]).join(',')},params.Expected}
 if db.calls!=1 || len(db.arguments)!=len(expected) {t.Fatal("missing raw parameters")}
 for index,value:=range expected {if !same(db.arguments[index], value) {t.Fatal("raw parameter changed",index)}}
 db.failure=errors.New("database CHECK rejection")
 if err:=queries.InsertAliases(context.Background(),params);!errors.Is(err,db.failure) {t.Fatal("database rejection lost",err)}
}
func TestPublicAliases(t *testing.T) {
 wire:=[]byte{0,0,0,125}
 numeric:=values.NewOID(125)
 ${names.map((name) => `domainPosition${capital(name)}:=schema.NewNestedEdge${capital(name)}(values.${capital(name)}FromOID(numeric))`).join('\n')}
 input:=pgsidcheck.PublicAliasWritesCheckInput{
 ${names.map((name) => `Position${capital(name)}:values.KnownCheckValue(values.${capital(name)}FromOID(numeric)),DomainPosition${capital(name)}:values.KnownCheckValue(domainPosition${capital(name)}),`).join('\n')}
 Expected:values.KnownCheckValue(wire),
 }
 if err:=pgsidcheck.ValidatePublicAliasWritesChecks(input);err!=nil {t.Fatal(err)}
 wrong:=[]byte{0};input.Expected=values.KnownCheckValue(wrong)
 if err:=pgsidcheck.ValidatePublicAliasWritesChecks(input);err==nil {t.Fatal("wrong bytes accepted")}
 input.Expected=values.KnownCheckValue(wire)
 ${names
   .map(
     (name) => `
 {named:=values.${capital(name)}FromName(${goName(name)})
 input.Position${capital(name)}=values.KnownCheckValue(named)
 for _,check:=range checksOf(pgsidcheck.EvaluatePublicAliasWritesChecks(input)) {
 if check.Constraint()=="position_${name}_wire" && resultDecided(check) {t.Fatal("alias name was resolved without the catalog","${name}")}
 }
 input.Position${capital(name)}=values.KnownCheckValue(values.${capital(name)}FromOID(numeric))}
 `,
   )
   .join('\n')}
}
`,
    )
    await writeFile(
      join(root, 'generated/queries/internal/pgsidcheck/check_results_test.go'),
      goCheckResultHelpers('pgsidcheck'),
    )
    await writeFile(
      join(root, 'generated/queries/internal/pgsidcheck/alias_payload_test.go'),
      `package pgsidcheck
import (
 "testing"
 checkruntime "github.com/racinette/pgsid/go/checkruntime"
)
func checksOf[T any](r T, e error) T {if e != nil {panic(e)};return r}
func checksOrNil[T any](r []T, e error) []T {if e != nil {return nil};return r}
func TestPortableAliases(t *testing.T) {
 wire:=[]byte{0,0,0,125}
 input:=publicAliasWritesCheckInput{
 ${names.map((name) => `Position${capital(name)}:checkKnownValue(checkruntime.MakeOidValue(125)),DomainPosition${capital(name)}:checkKnownValue(checkruntime.MakeOidValue(125)),`).join('\n')}
 Expected:checkKnownValue(wire),
 }
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicAliasWritesChecks(input) }});err!=nil {t.Fatal(err)}
 wrong:=[]byte{0};input.Expected=checkKnownValue(wrong)
 if err:=checkFirstFailure(checkStage{evaluate: func() ([]checkEvaluation, error) { return evaluatePublicAliasWritesChecks(input) }});err==nil {t.Fatal("wrong bytes accepted")}
 input.Expected=checkKnownValue(wire)
 ${names
   .map(
     (name) => `
 for _,invalid:=range []checkruntime.OidValue{{},{Kind:checkruntime.OidValueValue,Value:-1},{Kind:checkruntime.OidValueValue,Value:4294967296}} {
 input.Position${capital(name)}.value=invalid
 for _,check:=range checksOrNil(evaluatePublicAliasWritesChecks(input)) {
 if check.Constraint()=="position_${name}_wire" && resultDecided(check) {t.Fatal("invalid alias became definite","${name}",invalid)}
 }
 }
 input.Position${capital(name)}.value=checkruntime.MakeOidValue(125)
 `,
   )
   .join('\n')}
}
`,
    )
    await writeGoEvaluatorFor(
      built,
      join(root, 'generated/queries/internal/pgsidcheck/alias_payload_test.go'),
    )
    await run('go', ['test', '-mod=mod', '-p', '1', './...'], { cwd: root }).catch(
      (error: { stdout: string; stderr: string }) => {
        throw new Error(error.stdout + error.stderr, { cause: error })
      },
    )
  }, 300_000)
})
