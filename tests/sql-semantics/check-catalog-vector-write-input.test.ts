import { expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { buildProject } from '../../src/project-runtime.js'

it('sends vector and vector-domain text parameters unchanged after reading them as the server does in generated Go writes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-vector-write-'))
  try {
    await mkdir(join(root, 'queries'))
    await writeFile(
      join(root, 'schema.sql'),
      `CREATE DOMAIN export_positions AS int2vector;
CREATE TABLE vector_writes(positions int2vector NOT NULL,type_ids oidvector NOT NULL,domain_positions export_positions NOT NULL,expected text COLLATE "C" NOT NULL,
CONSTRAINT position_text CHECK(positions::text=expected),CONSTRAINT type_text CHECK(type_ids::text=expected),CONSTRAINT domain_text CHECK(domain_positions::text=expected));`,
    )
    await writeFile(
      join(root, 'queries/vectors.sql'),
      '-- name: InsertVectors :exec\nINSERT INTO vector_writes(positions,type_ids,domain_positions,expected) VALUES (@positions,@type_ids,@domain_positions,@expected);\n',
    )
    await writeFile(
      join(root, 'pgsid.yaml'),
      `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    go:
      mappings:
        pgType:
          pg_catalog.int2vector: string
          pg_catalog.oidvector: string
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
      join(root, 'generated/queries/vectors/vector_write_test.go'),
      `package vectors
import("context";"errors";"testing";pgsid "example.com/pgsid-fixture/generated/queries/pgsid/pgx";schema "example.com/pgsid-fixture/generated/schema/public";"github.com/jackc/pgx/v5/pgconn")
type recordingVectorDB struct {pgsid.DBTX;arguments []any;calls int;failure error}
func(db *recordingVectorDB)Exec(ctx context.Context,sql string,arguments ...any)(pgconn.CommandTag,error){db.arguments=arguments;db.calls++;return pgconn.NewCommandTag("INSERT 0 1"),db.failure}
func sqlState(err error)string{var coded interface{SQLState() string};if errors.As(err,&coded){return coded.SQLState()};return ""}
func TestRawVectorParameters(t *testing.T){
 db:=&recordingVectorDB{};queries:=New(db)
 params:=InsertVectorsParams{Positions:"1 2",TypeIds:"1 2",DomainPositions:schema.ExportPositions("1 2"),Expected:"1 2"}
 if err:=queries.InsertVectors(context.Background(),params);err!=nil{t.Fatal(err)}
 if db.calls!=1||len(db.arguments)!=4||db.arguments[0]!=params.Positions||db.arguments[1]!=params.TypeIds||db.arguments[2]!=params.DomainPositions||db.arguments[3]!=params.Expected{t.Fatal("raw vector parameters changed",db.arguments)}
 db.failure=errors.New("database vector input rejection")
 if err:=queries.InsertVectors(context.Background(),params);!errors.Is(err,db.failure){t.Fatal("database rejection lost",err)}
}
func TestVectorTextReadBeforeSending(t *testing.T){
 valid:=InsertVectorsParams{Positions:"1 2",TypeIds:"1 2",DomainPositions:schema.ExportPositions("1 2"),Expected:"1 2"}
 for _,c:=range []struct{name,state string;params InsertVectorsParams}{
  {"positions","22P02",InsertVectorsParams{Positions:"bad-vector-text",TypeIds:valid.TypeIds,DomainPositions:valid.DomainPositions,Expected:valid.Expected}},
  {"type_ids","22P02",InsertVectorsParams{Positions:valid.Positions,TypeIds:"not-an-oid",DomainPositions:valid.DomainPositions,Expected:valid.Expected}},
  {"domain_positions","22P02",InsertVectorsParams{Positions:valid.Positions,TypeIds:valid.TypeIds,DomainPositions:schema.ExportPositions("bad-domain-vector"),Expected:valid.Expected}},
  {"expected","23514",InsertVectorsParams{Positions:valid.Positions,TypeIds:valid.TypeIds,DomainPositions:valid.DomainPositions,Expected:"different"}},
 }{
  db:=&recordingVectorDB{};queries:=New(db)
  err:=queries.InsertVectors(context.Background(),c.params)
  if sqlState(err)!=c.state{t.Fatal(c.name,"vector text not read as the server reads it",err)}
  if db.calls!=0{t.Fatal(c.name,"rejected vector text was sent",db.arguments)}
 }
}
`,
    )
    await promisify(execFile)('go', ['test', '-mod=mod', '-p', '1', './...'], {
      cwd: root,
      env: process.env,
    }).catch((e: { stdout: string; stderr: string }) => {
      throw Error(e.stdout + e.stderr)
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 300_000)
