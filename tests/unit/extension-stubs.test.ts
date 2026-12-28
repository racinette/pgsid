import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { lineColumn } from '../../src/diagnostic-location.js'
import { takeStubOptions } from '../../src/extensions/stub-options.js'
import {
  installExtensionStubs,
  readExtensionStub,
  type ExtensionStub,
} from '../../src/extensions/stub-file.js'
import { createFreshDatabase } from '../../src/postgres/fresh-database.js'
import { shippedExtensions } from '../../src/postgres/shipped-extensions.js'
import { buildProject, ProjectSchemaError, watchProject } from '../../src/project-runtime.js'
import { getStatements, parseSql } from '../../src/ast.js'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { writeGoModule } from '../support/go-module.js'
import { writeRuntimeDependency } from '../support/rust-crate.js'

// Extensions the embedded database does not have, declared by hand-written stubs: how the migrations that use them
// apply, and what the generated code says of them.

const fixtures = fileURLToPath(new URL('../fixtures/extension-stubs/', import.meta.url))
const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

const languages = `
  codegen:
    typescript: { schema: { outDir: ts/schema }, queries: { out: { queries: { types: ts/types } } } }
    go: { schema: { outDir: go/db }, queries: { out: { queries: go/queries } } }
    rust: { schema: { outDir: rust/src/db }, queries: { out: { queries: rust/src/queries } } }
`

const project = async (
  extensions: Readonly<Record<string, string>>,
  files: Readonly<Record<string, string>>,
  codegen = '',
): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-stubs-'))
  roots.push(root)
  await cp(fixtures, join(root, 'stubs'), { recursive: true })
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
stubs: ${JSON.stringify({ extensions })}
sql:
  paths: ${files['queries/q.sql'] === undefined ? '[]' : '[queries/*.sql]'}
  typecheck: { plpgsql: false }${codegen}
`,
  )
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), content)
  }
  return root
}
const vector = { vector: 'stubs/vector.sql' }
const timescaledb = { timescaledb: 'stubs/timescaledb.sql' }
const columnar = { columnar: 'stubs/columnar.sql' }

const failure = async (root: string): Promise<string> => {
  const error = await buildProject({ baseDirectory: root, write: false }).catch(
    (caught: unknown) => caught,
  )
  expect(error).toBeInstanceOf(ProjectSchemaError)
  const { path, content, diagnostics } = error as ProjectSchemaError
  const [{ message, range }] = diagnostics as [(typeof diagnostics)[number]]
  const { line, column } = lineColumn(content!, range!.start)
  return `${path}:${line}:${column}: ${message}`
}

const reports = async (root: string): Promise<string[]> => {
  const { state } = await buildProject({ baseDirectory: root, write: false })
  return state.diagnostics.flatMap((item) => {
    if (item.source !== 'schema') return []
    const { range, message, severity } = item.diagnostic
    const { line, column } = lineColumn(item.content!, range!.start)
    const text = item.content!.subarray(range!.start, range!.end).toString()
    return [`${severity} ${line}:${column} ${text} | ${message.split(',')[0]}`]
  })
}

describe('a migration that creates an extension with a stub', () => {
  const database = async (migration: string, files: Readonly<Record<string, string>>) => {
    const stubs: ExtensionStub[] = []
    for (const [name, file] of Object.entries(files))
      stubs.push(
        await readExtensionStub({
          name,
          path: file,
          content: await readFile(join(fixtures, file)),
        }),
      )
    const sql = Buffer.from(migration)
    const pg = await createFreshDatabase('plain', await shippedExtensions([sql], stubs))
    await installExtensionStubs(pg, stubs, [sql])
    await pg.exec(migration)
    return pg
  }

  it('has PostgreSQL do with it what it does with any extension', async () => {
    const pg = await database(
      `CREATE SCHEMA ext;
       CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA ext VERSION '0.5.0' CASCADE;
       CREATE EXTENSION IF NOT EXISTS vector;
       COMMENT ON EXTENSION vector IS 'vectors';
       ALTER EXTENSION vector UPDATE TO '0.7.4';
       CREATE TABLE ext.items (v ext.vector(3));`,
      { vector: 'vector.sql' },
    )
    try {
      const installed = async () =>
        (
          await pg.query(
            `SELECT extversion AS version, extnamespace::regnamespace::text AS schema,
               obj_description(oid, 'pg_extension') AS comment, to_regtype('public.vector') IS NOT NULL AS moved
             FROM pg_extension WHERE extname = 'vector'`,
          )
        ).rows
      expect(await installed()).toEqual([
        { version: '0.7.4', schema: 'ext', comment: 'vectors', moved: false },
      ])
      await pg.exec('ALTER EXTENSION vector UPDATE; ALTER EXTENSION vector SET SCHEMA public')
      expect(await installed()).toEqual([
        { version: '0.8.1', schema: 'public', comment: 'vectors', moved: true },
      ])
      await expect(pg.exec('DROP FUNCTION l2_distance(vector, vector)')).rejects.toThrow(
        'because extension vector requires it',
      )
      await pg.exec('DROP EXTENSION vector CASCADE')
      expect(await installed()).toEqual([])
      expect((await pg.query("SELECT * FROM pg_attribute WHERE attrelid = 'ext.items'::regclass AND attname = 'v'")).rows).toEqual([]) // prettier-ignore
    } finally {
      await pg.close()
    }
  }, 60_000)

  it('leaves no part of one behind when its transaction fails', async () => {
    const pg = await database('SELECT 1', { vector: 'vector.sql' })
    try {
      await pg.exec('BEGIN; CREATE EXTENSION vector; ROLLBACK')
      expect((await pg.query("SELECT to_regtype('vector') AS type")).rows).toEqual([{ type: null }])
    } finally {
      await pg.close()
    }
  }, 60_000)

  it('prefers the stub to the extension the embedded database has', async () => {
    const pg = await database('CREATE EXTENSION citext', { citext: 'columnar.sql' })
    try {
      expect(
        (await pg.query("SELECT to_regtype('citext') AS type, amname FROM pg_am WHERE amname = 'columnar'")).rows, // prettier-ignore
      ).toEqual([{ type: null, amname: 'columnar' }])
    } finally {
      await pg.close()
    }
  }, 60_000)

  it('creates what a stub requires, another stub or an extension the database has', async () => {
    const root = await project(
      { ...vector, search: './search.sql' },
      {
        'search.sql':
          'CREATE EXTENSION vector;\nCREATE EXTENSION citext;\nCREATE FUNCTION near(vector) RETURNS citext LANGUAGE sql AS $$ SELECT NULL::citext $$;\n',
        'schema.sql': 'CREATE EXTENSION search CASCADE;\nCREATE TABLE t (v vector, c citext);\n',
      },
    )
    expect(await reports(root)).toEqual([])
  }, 60_000)

  it('tells of a fault of the stub at its place in it', async () => {
    const root = await project(
      { odd: './odd.sql' },
      { 'schema.sql': 'SELECT 1;\nCREATE EXTENSION odd;\n' },
    )
    const written = async (stub: string): Promise<string> => {
      await writeFile(join(root, 'odd.sql'), stub)
      return failure(root)
    }
    expect(await written("-- é\nCREATE TABLE fine (a int);\nCREATE VIEW odd AS SELECT 'é', nope FROM fine;\n")).toBe('odd.sql:3:32: column "nope" does not exist') // prettier-ignore
    expect(await written(`-- ${'é'.repeat(200)}\nSELECT 1;\nSELECT nope;\nSELECT 2;\n`)).toBe('odd.sql:3:8: column "nope" does not exist') // prettier-ignore
    expect(await written('SELECT 1;\nCREATE TABEL t ();\n')).toBe(
      'odd.sql:2:8: syntax error at or near "TABEL"',
    )
    expect(await written('SELECT 1;\n\nDO $$ BEGIN PERFORM 1 / 0; END $$;\n')).toBe(
      'odd.sql:3:1: division by zero',
    )
    expect(await written("SET LOCAL pgsid.prefixes = 'a';")).toMatch(
      /^odd\.sql:1:1: A stub has no setting pgsid\.prefixes/u,
    )
    expect(await written("SET LOCAL pgsid.option_prefixes = 'a, toast';")).toMatch(
      /^odd\.sql:1:1: Prefix "toast"/u,
    )
    expect(await written('SELECT 1; /* one */ CREATE EXTENSION odd;')).toBe(
      'odd.sql:1:21: The stub of extension "odd" creates itself',
    )
    await rm(join(root, 'odd.sql'))
    await expect(buildProject({ baseDirectory: root })).rejects.toThrow(
      'There is no file odd.sql, the stub of extension "odd"; pgsid stub odd --from <url> writes',
    )
  }, 120_000)
})

describe('the options an extension adds', () => {
  const header =
    'CREATE EXTENSION vector;\nCREATE EXTENSION timescaledb;\nCREATE EXTENSION columnar;\n'
  const all = { ...vector, ...timescaledb, ...columnar }

  it('are left out where a stub has their method or declares their prefix, and told of', async () => {
    const root = await project(all, {
      'schema.sql': `${header}CREATE TABLE items (id int, embedding vector(3)) WITH (fillfactor = 70, tsdb.hypertable, toast.autovacuum_enabled = off);
/* é */ CREATE INDEX CONCURRENTLY near ON items USING hnsw (embedding vector_l2_ops (depth = 2)) WITH (m = 16, ef_construction = 64);
CREATE INDEX sketched ON items ((id::text) sketch_ops (size = 3)) WITH (fillfactor = 50, timescaledb.per_chunk);
CREATE TABLE stored (a int) USING columnar WITH (stripe = 10);
CREATE TABLE parts (a int) PARTITION BY RANGE (a) USING columnar;
CREATE TABLE part PARTITION OF parts FOR VALUES FROM (1) TO (2) WITH (stripe = 10);
ALTER TABLE stored SET (stripe = 20), ALTER COLUMN a SET (n_distinct = 5), RESET (stripe);
ALTER TABLE items SET (timescaledb.compress, timescaledb.compress_segmentby = 'id');
ALTER INDEX near SET (ef_search = 10);
CREATE MATERIALIZED VIEW hourly WITH (timescaledb.continuous) AS SELECT 1 AS n WITH NO DATA;
ALTER MATERIALIZED VIEW hourly SET (timescaledb.materialized_only = false);
CREATE SCHEMA inner_one CREATE TABLE held (a int) WITH (tsdb.hypertable);
`,
    })
    const known = 'and nothing here knows what it does.'
    expect(
      (await reports(root)).map((line) => line.replace(' is left out of the analysis', '')),
    ).toEqual([
      'info 4:73 tsdb.hypertable | Option tsdb.hypertable',
      'info 5:86 depth = 2 | Option depth',
      'info 5:104 m = 16 | Option m',
      'info 5:112 ef_construction = 64 | Option ef_construction',
      'info 6:56 size = 3 | Option size',
      'info 6:90 timescaledb.per_chunk | Option timescaledb.per_chunk',
      'info 7:50 stripe = 10 | Option stripe',
      'info 9:71 stripe = 10 | Option stripe',
      'info 10:25 stripe = 20 | Option stripe',
      'info 10:83 stripe | Option stripe',
      'info 11:24 timescaledb.compress | Option timescaledb.compress',
      "info 11:46 timescaledb.compress_segmentby = 'id' | Option timescaledb.compress_segmentby",
      'info 12:23 ef_search = 10 | Option ef_search',
      'info 13:39 timescaledb.continuous | Option timescaledb.continuous',
      'info 14:37 timescaledb.materialized_only = false | Option timescaledb.materialized_only',
      'info 15:57 tsdb.hypertable | Option tsdb.hypertable',
    ])
    const { state } = await buildProject({ baseDirectory: root, write: false })
    const messages = state.diagnostics.map(({ diagnostic }) => diagnostic.message)
    expect(messages.filter((message) => message.startsWith('Option'))).toHaveLength(16)
    expect(messages).toContain(
      `Option m is left out of the analysis, since its access method hnsw is of the stub of extension "vector" ${known}`,
    )
    expect(messages).toContain(
      `Option tsdb.hypertable is left out of the analysis, since the stub of extension "timescaledb" declares its prefix ${known} Where it changes columns, as an option that makes a hypertable sets NOT NULL, the generated code does not show it`,
    )
  }, 120_000)

  it('stay where no stub has them, so that the server refuses them', async () => {
    for (const [statement, refusal] of [
      ['CREATE TABLE t (a int) WITH (filfactor = 70)', '4:1: unrecognized parameter "filfactor"'],
      ['CREATE TABLE t (a int) WITH (stripe = 1)', '4:1: unrecognized parameter "stripe"'],
      ['CREATE TABLE t (a text); CREATE INDEX ON t (a) WITH (m = 16)', '4:26: unrecognized parameter "m"'], // prettier-ignore
      ['CREATE TABLE t (a int) WITH (tsdv.hypertable)', '4:1: unrecognized parameter namespace "tsdv"; if an extension with a stub adds it, the stub says so by SET LOCAL pgsid.option_prefixes = \'prefix\''], // prettier-ignore
      ['ALTER TABLE nope SET (tsdb.compress)', '4:1: relation "nope" does not exist'],
      ["DO $$ BEGIN CREATE TABLE t (a int) WITH (tsdb.hypertable); END $$", '4:1: unrecognized parameter namespace "tsdb"; an option that a stub declares is left out only of a statement the migration holds itself, not of one that a DO block or a function runs'], // prettier-ignore
    ] as const) {
      const root = await project(all, { 'schema.sql': `${header}${statement};\n` })
      expect(await failure(root)).toBe(`schema.sql:${refusal}`)
    }
    // The prefix is the extension's from where the migrations create it.
    const early = await project(timescaledb, {
      'schema.sql':
        'CREATE TABLE t (a int) WITH (tsdb.hypertable);\nCREATE EXTENSION timescaledb;\n',
    })
    expect(await failure(early)).toContain('unrecognized parameter namespace "tsdb"')
  }, 240_000)

  it('leave a statement of as many bytes, and none that would do nothing', async () => {
    const sql = Buffer.from(header)
    const stubs = await Promise.all(
      Object.entries(all).map(async ([name, path]) =>
        readExtensionStub({ name, path, content: await readFile(join(fixtures, basename(path))) }),
      ),
    )
    const pg = await createFreshDatabase('plain')
    try {
      await installExtensionStubs(pg, stubs, [sql])
      await pg.exec(`${header}CREATE TABLE "a set" (a int, v vector)`)
      const left = async (statement: string): Promise<string | null> => {
        const bytes = Buffer.from(statement)
        const [item] = getStatements(await parseSql(statement), bytes)
        const found = await takeStubOptions(pg, stubs, { stmt: item!.stmt, start: 0, bytes })
        if (found?.text) expect(Buffer.byteLength(found.text)).toBe(bytes.length)
        return found === null ? statement : (found.text?.replace(/ +/gu, ' ') ?? null)
      }
      expect(await left('ALTER TABLE "a set" SET (tsdb.a, tsdb.b = "(1")')).toBeNull()
      expect(await left('ALTER TABLE "a set" SET (tsdb.a), RESET (tsdb.b)')).toBeNull()
      expect(await left('ALTER TABLE "a set" SET (tsdb.a), ADD b text')).toBe(
        'ALTER TABLE "a set" ADD b text',
      )
      expect(await left('ALTER TABLE "a set" ADD b text, SET (tsdb.a)')).toBe(
        'ALTER TABLE "a set" ADD b text ',
      )
      expect(await left('ALTER TABLE "a set" ALTER COLUMN a SET (tsdb.a), ADD b int')).toBe(
        'ALTER TABLE "a set" ADD b int',
      )
      expect(
        await left('ALTER TABLE "a set" SET (fillfactor = 10, tsdb.a = \'x, y)\', tsdb.b)'),
      ).toBe('ALTER TABLE "a set" SET (fillfactor = 10 )')
      expect(await left('ALTER TABLE "a set" SET (tsdb.a, fillfactor = 10)')).toBe(
        'ALTER TABLE "a set" SET ( fillfactor = 10)',
      )
      expect(await left('CREATE TABLE t (a int) WITH (tsdb.a) TABLESPACE pg_default')).toBe(
        'CREATE TABLE t (a int) TABLESPACE pg_default',
      )
      expect(await left('CREATE TABLE t (a int, EXCLUDE USING hnsw (v WITH =) WITH (m = 1))')).toBe(
        'CREATE TABLE t (a int, EXCLUDE USING hnsw (v WITH =) )',
      )
      expect(await left('CREATE TABLE t (a int) WITH (fillfactor = 10)')).toBe(
        'CREATE TABLE t (a int) WITH (fillfactor = 10)',
      )
    } finally {
      await pg.close()
    }
  }, 60_000)
})

describe('generated code over a stub', () => {
  it('knows its types and the declarations of its functions, not what they do', async () => {
    const root = await project(
      vector,
      {
        'schema.sql': `CREATE EXTENSION vector;
CREATE TABLE items (id int PRIMARY KEY, embedding vector(3) NOT NULL, draft vector(3),
  CONSTRAINT sized CHECK (vector_dims(draft) = 4));
CREATE INDEX ON items USING hnsw (embedding vector_l2_ops) WITH (m = 16);
CREATE FUNCTION dims(vector) RETURNS int LANGUAGE sql AS 'SELECT vector_dims($1)';
`,
        'queries/q.sql': `-- name: Near :many
SELECT embedding, embedding <-> @q::text::vector AS distance, embedding <-> embedding AS known, embedding <-> draft AS far,
  vector_dims(embedding) AS dims, dims(embedding) AS inlined, vector_dims('[1]') = 3 AS decided
FROM items ORDER BY embedding <-> @q::text::vector LIMIT 5;
-- name: Settings :many
SELECT setting, level FROM vector_settings;
-- name: Total :one
SELECT sum(embedding) AS total, count(*) AS n FROM items;
`,
      },
      languages,
    )
    await writeGoModule(join(root, 'go'), 'example.com/stubs')
    await writeRuntimeDependency(join(root, 'rust'))
    await mkdir(join(root, 'node_modules/@pgsid'), { recursive: true })
    await cp(
      fileURLToPath(new URL('../../packages/runtime/package.json', import.meta.url)),
      join(root, 'node_modules/@pgsid/runtime/package.json'),
    )
    await writeFile(
      join(root, 'package.json'),
      '{"type":"module","dependencies":{"@pgsid/runtime":"*"}}',
    )
    const { state } = await buildProject({ baseDirectory: root })
    expect(state.diagnostics.map(({ diagnostic }) => diagnostic.code)).toEqual([
      ...Array.from({ length: 3 }, () => 'external-type'),
      'stub-option',
    ])
    const [typescript, settings, total] = await Promise.all(
      ['Near', 'Settings', 'Total'].map((name) =>
        readFile(join(root, `ts/types/q/${name}.ts`), 'utf8'),
      ),
    )
    const body = (text: string, name: string): string =>
      new RegExp(`${name} (?:= |struct )?\\{\\n([^}]*)\\}`, 'u').exec(text)![1]!
    // Not one is NULL by its body, and not one is told to have a value.
    expect(body(typescript!, 'NearRow')).toMatchInlineSnapshot(`
      "    "embedding": import("../../schema/public/types.js").Vector;
          "distance": number | null;
          "known": number | null;
          "far": number | null;
          "dims": _PgsidPg.Int4 | null;
          "inlined": _PgsidPg.Int4 | null;
          "decided": boolean | null;
      "
    `)
    expect(body(settings!, 'SettingsRow')).toMatchInlineSnapshot(`
      "    "setting": string | null;
          "level": _PgsidPg.Int4 | null;
      "
    `)
    expect(body(total!, 'TotalRow')).toMatchInlineSnapshot(`
      "    "total": import("../../schema/public/types.js").Vector | null;
          "n": _PgsidPg.Int8;
      "
    `)
    expect(body(await readFile(join(root, 'go/queries/q/near.go'), 'utf8'), 'NearRow')).toMatchInlineSnapshot(`
      "	Embedding public.Vector       \`db:"embedding"\`
      	Distance  pgsid.Null[float64] \`db:"distance"\`
      	Known     pgsid.Null[float64] \`db:"known"\`
      	Far       pgsid.Null[float64] \`db:"far"\`
      	Dims      pgsid.Null[int32]   \`db:"dims"\`
      	Inlined   pgsid.Null[int32]   \`db:"inlined"\`
      	Decided   pgsid.Null[bool]    \`db:"decided"\`
      "
    `) // prettier-ignore
    expect(body(await readFile(join(root, 'rust/src/queries/q.rs'), 'utf8'), 'NearRow')).toMatchInlineSnapshot(`
      "    pub embedding: crate::db::public::Vector,
          pub distance: ::core::option::Option<f64>,
          pub known: ::core::option::Option<f64>,
          pub far: ::core::option::Option<f64>,
          pub dims: ::core::option::Option<i32>,
          pub inlined: ::core::option::Option<i32>,
          pub decided: ::core::option::Option<bool>,
      "
    `) // prettier-ignore
  }, 120_000)

  it('takes what a body does to the schema', async () => {
    const root = await project(timescaledb, {
      'schema.sql': `CREATE EXTENSION timescaledb;
CREATE TABLE metrics (time timestamptz, device text, value float8) WITH (fillfactor = 80);
SELECT create_hypertable('metrics', 'time');
CREATE TABLE events (time timestamptz, body text);
SELECT * FROM create_hypertable('events', by_range('time'), if_not_exists => true);
CREATE TABLE declared (time timestamptz, body text) WITH (tsdb.hypertable, tsdb.partition_column = 'time');
ALTER TABLE metrics SET (timescaledb.compress, timescaledb.compress_segmentby = 'device');
SELECT add_compression_policy('metrics', INTERVAL '7 days');
CREATE MATERIALIZED VIEW hourly WITH (timescaledb.continuous) AS
  SELECT time_bucket('1 hour', time) AS bucket, device, avg(value) AS value FROM metrics GROUP BY 1, 2 WITH NO DATA;
CALL refresh_continuous_aggregate('hourly', NULL, NULL);
`,
      'queries/q.sql': `-- name: Times :many
SELECT m.time AS metric, e.time AS event, d.time AS declared FROM metrics m, events e, declared d;
-- name: Hours :many
SELECT bucket, value FROM hourly;
`,
    })
    const { state } = await buildProject({ baseDirectory: root, write: false })
    expect(
      Object.values(state.queryAnalysis.analyses).map(({ contract }) =>
        contract.outputs.map((output) => output.notNull),
      ),
    ).toEqual([
      [false, false],
      [true, true, false],
    ])
  }, 120_000)

  it('is written again when the stub changes', async () => {
    const root = await project(vector, {
      'schema.sql': 'CREATE EXTENSION vector;\nCREATE TABLE items (v vector, d float8);\n',
      'queries/q.sql': '-- name: Dims :many\nSELECT vector_dims(v) AS dims FROM items;\n',
    })
    const stub = join(root, 'stubs/vector.sql')
    const text = await readFile(stub, 'utf8')
    const errors: unknown[] = []
    const runtime = await watchProject({
      baseDirectory: root,
      write: false,
      debounceMs: 10,
      onError: (error) => errors.push(error),
    })
    const type = (): string | undefined =>
      Object.values(runtime.state.queryAnalysis.analyses)[0]?.description?.columnTypes?.[0]
    try {
      const before = type()
      await writeFile(
        stub,
        text.replace(
          "vector_dims(vector) RETURNS integer LANGUAGE sql IMMUTABLE STRICT AS 'SELECT 3'",
          "vector_dims(vector) RETURNS bigint LANGUAGE sql IMMUTABLE STRICT AS 'SELECT 3::int8'",
        ),
      )
      await vi.waitFor(() => expect(type()).not.toBe(before), { timeout: 10_000, interval: 20 })
      await writeFile(stub, 'CREATE NOTHING;')
      await vi.waitFor(() => expect(errors.at(-1)).toMatchObject({ path: 'stubs/vector.sql' }), {
        timeout: 10_000,
        interval: 20,
      })
    } finally {
      await runtime.close()
    }
  }, 60_000)

  it('has catalog facts that do not turn on a body', async () => {
    const facts = async (body: string) => {
      const stub = await readExtensionStub({
        name: 'odd',
        path: 'odd.sql',
        content: Buffer.from(`CREATE FUNCTION f() RETURNS int LANGUAGE sql IMMUTABLE AS '${body}';
CREATE VIEW v AS ${body} AS a;`),
      })
      const pg = await createFreshDatabase('plain')
      try {
        await installExtensionStubs(pg, [stub], [])
        await pg.exec(
          'CREATE EXTENSION odd; CREATE FUNCTION g() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$',
        )
        const { rows } = await pg.query<{ relation: boolean; oid: number }>(
          "SELECT classid = 'pg_class'::regclass AS relation, objid AS oid FROM pg_depend WHERE deptype = 'e' AND refobjid = (SELECT oid FROM pg_extension WHERE extname = 'odd')", // prettier-ignore
        )
        const oids = (relation: boolean) =>
          new Set(rows.filter((row) => row.relation === relation).map((row) => row.oid))
        const { functions, views } = await snapshotCatalog(pg, {
          functions: oids(false),
          relations: oids(true),
        })
        return {
          functions: functions.map(({ name, language, body: text }) => ({ name, language, text })),
          views: views.map(({ name, definition }) => ({ name, definition })),
        }
      } finally {
        await pg.close()
      }
    }
    const read = await facts('SELECT 1')
    expect(read).toEqual({
      functions: [
        { name: 'f', language: 'c', text: '' },
        { name: 'g', language: 'sql', text: ' SELECT 1 ' },
      ],
      views: [{ name: 'v', definition: '' }],
    })
    expect(await facts('SELECT NULL::int')).toEqual(read)
  }, 60_000)
})
