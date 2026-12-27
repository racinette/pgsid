import { execFile, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildProject } from '../../src/project-runtime.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import {
  externalColumns,
  externalDatabase,
  externalFixture,
  externalTexts,
  keepExternalText,
  reportedExternalTypes,
  storedExternalText,
  unreadableFixture,
} from '../support/external-cases.js'
import { writeRustCrate } from '../support/rust-crate.js'

// The types pgsid knows nothing of, those of extensions among them: what a query reads of one is sent back as it
// was, alone and in every container, no program makes one, and one with no binary form is refused at generation.

const serverUrl = process.env['PGSID_TEST_SERVER_URL']
const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const cargoAvailable = spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status === 0
const database = externalDatabase('rust')
const urlOf = (name?: string): string => {
  const url = new URL(serverUrl!)
  if (name) url.pathname = `/${name}`
  return url.href
}
const over = async <T>(work: (client: Client) => Promise<T>, name?: string): Promise<T> => {
  const client = new Client({ connectionString: urlOf(name) })
  await client.connect()
  try {
    return await work(client)
  } finally {
    await client.end()
  }
}

const schema = `${externalFixture}${unreadableFixture}`
const pascal = (name: string): string => `${name[0]!.toUpperCase()}${name.slice(1)}`
const queries = `${externalColumns
  .map(
    (column) => `-- name: Get${pascal(column)} :one
${column === 'grid' ? '-- dimensions: v 2\n' : ''}SELECT ${column} AS v FROM app.items WHERE id = @id;
-- name: Put${pascal(column)} :one
${column === 'grid' ? '-- dimensions: @v 2\n-- dimensions: v 2\n' : ''}INSERT INTO app.items (id, ${column}) VALUES (@id, @v) RETURNING ${column} AS v;
`,
  )
  .join('')}-- name: CastC :one
SELECT @v::text::citext AS v;
-- name: CastP :one
SELECT @v::text::ext.ltree AS v;
-- name: CastPs :one
SELECT @v::text[]::ext.ltree[] AS v;
-- name: CastNote :one
SELECT ROW(1, @c::text::citext, @p::text::ext.ltree)::app.tagged AS v;
-- name: CastSeg :one
SELECT @v::text::seg::text AS v;
-- name: PutSeg :one
INSERT INTO app.segs (id, s) VALUES (@id, @v::text::seg) RETURNING s::text AS v;
-- name: PutWant :one
INSERT INTO app.wants (w, c) VALUES (@w, @c) RETURNING w AS v;
-- name: Trees :many
SELECT adbin AS v FROM pg_attrdef;
-- name: PutTree :one
SELECT @v::pg_node_tree AS v;
`

// The rows the texts of a column are kept in, and the ones a value read from each is sent to.
const kept = externalColumns.flatMap((column, at) =>
  externalTexts[column].map((text, index) => ({ column, text, id: at * 10 + index + 1 })),
)
const sentTo = (id: number): number => id + 400

const main = `mod db;
mod queries {
    pub mod held;
}

use db::{app, ext, public};
use pgsid::{Bound, Client, Composite, PgArray, QueryError, Settings};
use queries::held::*;

fn code(error: &QueryError) -> String {
    match error {
        QueryError::Database(error) => error.code().map(|code| code.code().to_owned()).unwrap_or_else(|| error.to_string()),
        other => other.to_string(),
    }
}
async fn citext(client: &Client<tokio_postgres::Client>, text: &str) -> public::Citext {
    cast_c(client, &CastCParams { v: Some(text.to_owned()) }).await.unwrap().unwrap().v.unwrap()
}
async fn ltree(client: &Client<tokio_postgres::Client>, text: &str) -> ext::Ltree {
    cast_p(client, &CastPParams { v: Some(text.to_owned()) }).await.unwrap().unwrap().v.unwrap()
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let url = std::env::var("PGSID_EXTERNAL_URL").unwrap();
    let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls).await.unwrap();
    tokio::spawn(connection);
    let settings = Settings { array_nulls: Some(pgsid::ArrayNulls::new(true)), ..Settings::default() };
    let client = Client::connect(client, settings).await.unwrap();

    // What each column holds is sent back as it was read.
    macro_rules! held {
        ($get:ident $get_params:ident $put:ident $put_params:ident $($id:literal)*) => {
            $(
                let read = $get(&client, &$get_params { id: Some($id) }).await.unwrap().unwrap().v;
                let value = read.clone().unwrap();
                let sent = $put(&client, &$put_params { id: $id + 400, v: read }).await.unwrap_or_else(|error| panic!("{} {}: {error:?}", stringify!($put), $id));
                assert!(value.is_identical(&sent.unwrap().v.unwrap()), "{} {}", stringify!($put), $id);
            )*
            let sent = $put(&client, &$put_params { id: $id_of_null, v: None }).await.unwrap();
            assert!(sent.unwrap().v.is_none());
        };
    }
__HELD__

    // Two values are identical by what the server sent, which is not the equality of their type.
    let (upper, lower) = (citext(&client, "Ab").await, citext(&client, "ab").await);
    assert!(upper.is_identical(&citext(&client, "Ab").await) && !upper.is_identical(&lower));
    assert_eq!((upper.as_bytes(), format!("{upper:?}").as_str()), ("Ab".as_bytes(), "Citext(\\\\x4162)"));
    assert!(client.query("SELECT 1 WHERE $1::citext = $2::citext", &[&upper, &lower]).await.unwrap().len() == 1);

    // A cast in the query makes one of a text, and the server refuses a text that is none.
    let refused = cast_p(&client, &CastPParams { v: Some("a..b".to_owned()) }).await.unwrap_err();
    assert_eq!(code(&refused), "42601");
    let texts = PgArray::<String, 1>::text(client.settings(), vec![Some("a.b".to_owned()), None]).unwrap();
    let list = cast_ps(&client, &CastPsParams { v: Some(texts) }).await.unwrap().unwrap().v.unwrap().to_list();
    assert!(list[0].as_ref().unwrap().is_identical(&ltree(&client, "a.b").await) && list[1].is_none());
    let note = cast_note(&client, &CastNoteParams { c: Some("Ab".to_owned()), p: Some("a.b".to_owned()) }).await.unwrap().unwrap().v;
    assert!(note.c().unwrap().is_identical(&upper) && note.n() == Some(&1));

    // A container is made of values the server sent.
    let array = PgArray::new(vec![Some(upper.clone()), None, Some(lower.clone())]).unwrap();
    let sent = put_cs(&client, &PutCsParams { id: 900, v: Some(array.clone()) }).await.unwrap().unwrap().v.unwrap();
    assert!(sent.is_identical(&array));
    let made = app::Tagged::new(app::TaggedFields { n: Some(1), c: Some(upper.clone()), p: Some(ltree(&client, "a.b").await) });
    let sent = put_note(&client, &PutNoteParams { id: 901, v: Some(made.clone()) }).await.unwrap().unwrap().v.unwrap();
    assert!(sent.is_identical(&made) && sent.is_identical(&note));
    assert_eq!(format!("{made:?}").matches("4162").count(), 1);
    let span = app::Span::new(Bound::Included(lower.clone()), Bound::Unbounded);
    let sent = put_span(&client, &PutSpanParams { id: 902, v: Some(span.clone()) }).await.unwrap().unwrap().v.unwrap();
    assert!(sent.is_identical(&span));
    let falling = app::Span::new(Bound::Included(citext(&client, "z").await), Bound::Excluded(lower.clone()));
    assert_eq!(code(&put_span(&client, &PutSpanParams { id: 903, v: Some(falling) }).await.unwrap_err()), "22000");
    let route = app::Route::new(ltree(&client, "a.b").await);
    assert!(route.is_identical(&ltree(&client, "a.b").await));
    let sent = put_route(&client, &PutRouteParams { id: 904, v: Some(route.clone()) }).await.unwrap().unwrap().v.unwrap();
    assert!(sent.into_base().is_identical(&route));
    let wanted = put_want(&client, &PutWantParams { w: app::Wanted::new(upper.clone()), c: lower.clone() }).await.unwrap().unwrap().v;
    assert!(wanted.is_identical(&upper));

    // A check of one is left to the server.
    let refused = put_c(&client, &PutCParams { id: 905, v: Some(citext(&client, "X").await) }).await.unwrap_err();
    assert_eq!(code(&refused), "23514");
    let QueryError::Check(_) = put_c(&client, &PutCParams { id: 1000, v: Some(upper.clone()) }).await.unwrap_err() else {
        panic!("not refused here");
    };

    // The server has no binary form of a seg, whose text is read and written.
    let segment = cast_seg(&client, &CastSegParams { v: Some("1..2".to_owned()) }).await.unwrap().unwrap().v;
    assert_eq!(segment.as_deref(), Some("1 .. 2"));
    let segment = put_seg(&client, &PutSegParams { id: 1, v: Some("5".to_owned()) }).await.unwrap().unwrap().v;
    assert_eq!(segment.as_deref(), Some("5"));

    // One of the server's own is read, and the server takes none back.
    let tree = trees(&client).await.unwrap().remove(0).v.unwrap();
    assert!(tree.is_identical(&tree.clone()) && !tree.as_bytes().is_empty());
    assert_eq!(code(&put_tree(&client, &PutTreeParams { v: Some(tree) }).await.unwrap_err()), "0A000");
    println!("external types hold");
}
`

const project = (queriesOut: string): string => `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    rust:
      schema: { outDir: src/db }
      queries: { out: { queries: ${queriesOut} } }
`

// What the compiler refuses of a program, by the code of its error.
const mistakes: Record<string, [string, string]> = {
  'a text for a value': ['E0308', 'let _: Citext = String::new();'],
  'another type for a parameter': [
    'E0308',
    'fn f(v: Ltree) -> PutCParams { PutCParams { id: 1, v: Some(v) } }',
  ],
  'a text for a parameter': ['E0308', 'let _ = PutCParams { id: 1, v: Some(String::new()) };'],
  'a value of a text': ['E0277', 'let _ = "a".parse::<Ltree>();'],
  'a constructor': ['E0423', 'let _ = Citext(todo!());'],
  'the equality of two': ['E0369', 'fn f(a: Citext, b: Citext) -> bool { a == b }'],
  'the equality of two arrays': [
    'E0369',
    'fn f(a: PgArray<Citext, 1>, b: PgArray<Citext, 1>) -> bool { a == b }',
  ],
  'the equality of two composites': ['E0369', 'fn f(a: Tagged, b: Tagged) -> bool { a == b }'],
  'the text of one': ['E0599', 'fn f(a: Citext) -> String { a.to_string() }'],
  'the text of a domain': ['E0599', 'fn f(a: Route) -> String { a.to_string() }'],
  'the text of a composite': ['E0599', 'fn f(a: Tagged) -> String { a.to_string() }'],
  'the text of an array': ['E0599', 'fn f(a: PgArray<Citext, 1>) -> String { a.to_string() }'],
  'an array of texts': [
    'E0599',
    'let _ = PgArray::<Citext, 1>::parse_with_settings(&pgsid::Settings::default(), "{}");',
  ],
  'a domain left to the server': ['E0599', 'fn f(a: Citext) -> Email { Email::new(a) }'],
}

const refusedQueries: Record<string, [string, string]> = {
  'a column': [
    'SELECT s FROM app.segs;',
    'Column "s" of Refused holds a value of type public.seg, which the server has no binary output for, and tokio-postgres reads every column in binary. Read its text, as in s::text',
  ],
  'a column inside an array': ['SELECT ss FROM app.segs;', 'as in ss::text'],
  'a column inside a record': [
    'SELECT ROW(1, s)::app.measured AS "The one" FROM app.segs;',
    'Column "The one" of Refused holds a value of type public.seg, which the server has no binary output for, and tokio-postgres reads every column in binary. Read its text, as in "The one"::text',
  ],
  'a column inside a row': ['SELECT x FROM app.segs x;', 'as in x::text'],
  'a column of a domain': ['SELECT s::app.length AS d FROM app.segs;', 'as in d::text'],
  'a column inside a range': ['SELECT app.seg_range(s, NULL) AS r FROM app.segs;', 'as in r::text'],
  'a column of the server': ['SELECT NULL::gtsvector AS g;', 'holds a value of type gtsvector'],
  'a parameter': [
    'INSERT INTO app.segs (id, s) VALUES (1, @s);',
    'Parameter $1 of Refused holds a value of type public.seg, which tokio-postgres sends in binary, and the server has no binary input for it. Send a text, as in $1::text::public.seg',
  ],
  'a parameter of a domain': ['SELECT @d::app.length::text AS d;', '$1::text::app.length'],
}

describe.skipIf(!serverUrl || !cargoAvailable)('external types in Rust', () => {
  let root: string
  let reported: { code: string; severity?: string; message: string }[]
  const run = (...args: string[]): Promise<{ stdout: string; stderr: string; failed: boolean }> =>
    promisify(execFile)(cargo, args, {
      cwd: root,
      env: {
        ...process.env,
        CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target'),
        PGSID_EXTERNAL_URL: urlOf(database),
      },
      timeout: 900_000,
      maxBuffer: 64 * 1024 * 1024,
    }).then(
      (output) => ({ ...output, failed: false }),
      (error: { stdout?: string; stderr?: string }) => ({
        stdout: error.stdout ?? '',
        stderr: error.stderr ?? '',
        failed: true,
      }),
    )
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'pgsid-rust-external-'))
    await over((client) => client.query(`CREATE DATABASE ${database} TEMPLATE template0`))
    await over(async (client) => {
      await client.query(schema)
      for (const { column, text, id } of kept)
        await client.query(keepExternalText(column), [id, text])
      await client.query('CREATE TABLE app.defaults (n int4 DEFAULT 1)')
    }, database)
    await writeRustCrate(root, 'pgsid-rust-external')
    await mkdir(join(root, 'queries'))
    await writeFile(join(root, 'schema.sql'), schema)
    await writeFile(join(root, 'queries/held.sql'), queries)
    await writeFile(join(root, 'pgsid.yaml'), project('src/queries'))
    const built = await buildProject({ baseDirectory: root })
    reported = built.state.diagnostics.map(
      ({ diagnostic }) => diagnostic as (typeof reported)[number],
    )
    const held = externalColumns.map((column) => {
      const name = pascal(column)
      const ids = kept.filter((item) => item.column === column).map(({ id }) => id)
      return `    held!(get_${column} Get${name}Params put_${column} Put${name}Params ${externalColumns.indexOf(column) + 800}; ${ids.join(' ')});`
    })
    await writeFile(
      join(root, 'src/main.rs'),
      main
        .replace(
          '$put_params:ident $($id:literal)*',
          '$put_params:ident $id_of_null:literal; $($id:literal)*',
        )
        .replace('__HELD__', () => held.join('\n')),
    )
  }, 300_000)
  afterAll(async () => {
    await over((client) => client.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`))
    if (root) await rm(root, { recursive: true, force: true })
  })

  it('reports each type once, with the cast that makes a value of it', () => {
    const types = reported.filter(({ code }) => code === 'external-type')
    expect(types.map(({ message }) => /^Type (\S+)/u.exec(message)![1])).toEqual([
      ...reportedExternalTypes,
      'public.isbn13',
      'public.seg',
      'pg_node_tree',
    ])
    expect(new Set(types.map(({ severity }) => severity))).toEqual(new Set(['info']))
    expect(reported.filter(({ severity }) => severity === 'error')).toEqual([])
  })

  it('reads, sends and holds the values of each type', async () => {
    const result = await run('run', '--offline', '--quiet')
    if (result.failed) throw new Error(`Rust run failed:\n${result.stdout}\n${result.stderr}`)
    expect(result.stdout).toContain('external types hold')
    expect(result.stderr).not.toContain('warning')
    await over(async (client) => {
      for (const { column, id } of kept)
        expect([column, await storedExternalText(client, column, sentTo(id))]).toEqual([
          column,
          await storedExternalText(client, column, id),
        ])
    }, database)
    if (spawnSync(cargo, ['clippy', '--version'], { encoding: 'utf8' }).status === 0)
      expect(await run('clippy', '--offline', '--quiet')).toMatchObject({
        stderr: '',
        failed: false,
      })
  }, 1_000_000)

  it('declares each type in the module of its schema', async () => {
    expect(await readFile(join(root, 'src/db/public.rs'), 'utf8')).toContain('pub struct Citext(')
    expect(await readFile(join(root, 'src/db/ext.rs'), 'utf8')).toContain('pub struct Ltree(')
  })

  it('lets the compiler refuse a text, another type and an operator', async () => {
    await mkdir(join(root, 'examples'))
    const program = (body: string) => `#![allow(unused)]
#[path = "../src/db/mod.rs"]
mod db;
#[path = "../src/queries/held.rs"]
mod held;
use db::{app::{Email, Route, Tagged}, ext::Ltree, public::Citext};
use held::PutCParams;
use pgsid::PgArray;
fn used() {
    ${body}
}
fn main() {}
`
    const written = Object.values(mistakes).map(([, body], index) => [`mistake${index}`, body])
    const right = 'fn f(v: Citext) -> PutCParams { PutCParams { id: 1, v: Some(v) } }'
    for (const [name, body] of [...written, ['right', right]])
      await writeFile(join(root, 'examples', `${name}.rs`), program(body!))
    expect(await run('check', '--offline', '--quiet', '--example', 'right')).toMatchObject({
      stderr: '',
      failed: false,
    })
    for (const [index, [title, [code]]] of Object.entries(mistakes).entries()) {
      const { stderr } = await run('check', '--offline', '--quiet', '--example', `mistake${index}`)
      expect([title, ...new Set(stderr.match(/(?<=^error\[)E\d+/gmu))]).toEqual([title, code])
    }
  }, 600_000)
})

describe('types without a binary form in Rust', () => {
  let root: string
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'pgsid-rust-unreadable-'))
  })
  afterAll(async () => {
    if (root) await rm(root, { recursive: true, force: true })
  })

  it.each(Object.entries(refusedQueries))(
    'refuses %s at generation, writing nothing',
    async (label, [sql, message]) => {
      const directory = join(root, label.replaceAll(' ', '-'))
      await writeRustCrate(directory, 'pgsid-rust-unreadable')
      await mkdir(join(directory, 'queries'))
      await writeFile(join(directory, 'schema.sql'), schema)
      await writeFile(join(directory, 'queries/q.sql'), `-- name: Refused :many\n${sql}\n`)
      await writeFile(join(directory, 'pgsid.yaml'), project('src/queries'))
      const built = await buildProject({ baseDirectory: directory })
      expect(
        built.state.diagnostics.flatMap(({ diagnostic }) =>
          'severity' in diagnostic && diagnostic.severity === 'error' ? [diagnostic] : [],
        ),
      ).toEqual([
        expect.objectContaining({
          code: 'invalid-type-mapping',
          message: expect.stringContaining(message),
        }),
      ])
      expect(existsSync(join(directory, 'src/queries'))).toBe(false)
    },
    120_000,
  )
})
