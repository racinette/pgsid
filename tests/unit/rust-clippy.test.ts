import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { rustCopyValues } from '../../src/codegen/rust/type-mapping.js'
import { buildProject } from '../../src/project-runtime.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { writeRustCrate } from '../support/rust-crate.js'

const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const clippyAvailable = spawnSync(cargo, ['clippy', '--version'], { encoding: 'utf8' }).status === 0

it('copies, rather than clones, exactly the values types that derive Copy', async () => {
  const directory = new URL('../../crates/pgsid/src/', import.meta.url)
  const derived = new Set<string>()
  for (const file of await readdir(directory)) {
    // The settings are no values of a column.
    if (file === 'settings.rs') continue
    const source = await readFile(new URL(file, directory), 'utf8')
    for (const match of source.matchAll(/#\[derive\(([^)]*)\)\]\s*pub (?:struct|enum) (\w+)/gu))
      // Nor are the fields a value's accessor gives, or the parts one is made from.
      if (
        match[1]!.split(',').some((item) => item.trim() === 'Copy') &&
        ![
          'TimeFields',
          'TimetzFields',
          'TimestampFields',
          'IntervalFields',
          'IntervalParts',
          'TsWeight',
          'TsqueryOperand',
          'TsvectorPosition',
          'ArrayDimension',
          // Or what an array knows of its elements, or asks of a domain.
          'TextKind',
          'Compared',
          'DomainNull',
          // Or what the variant of a value without a constant holds.
          'FromServer',
        ].includes(match[2]!)
      )
        derived.add(match[2]!)
  }
  expect([...rustCopyValues].sort()).toEqual([...derived].sort())
})

// Generated code a writing query, a table's CHECK input and a domain's reach for each kind of
// column: enums, domains whose CHECKs admit a set of literals, text and integer column literal
// sets, `Copy` values types, bytes, containers of declared dimensions and partitions. Clippy's default lints find nothing in it.
it.skipIf(!clippyAvailable)(
  'generates Rust that clippy finds nothing in',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-rust-clippy-'))
    try {
      await writeRustCrate(root, 'pgsid-rust-clippy')
      await mkdir(join(root, 'queries'))
      await mkdir(join(root, 'expressions'))
      await writeFile(
        join(root, 'schema.sql'),
        `CREATE TYPE mood AS ENUM ('sad', 'ok', 'happy');
CREATE DOMAIN positive AS integer CHECK (VALUE > 0);
CREATE DOMAIN code AS text CHECK (VALUE IN ('a', 'b'));
CREATE DOMAIN level AS integer CHECK (VALUE IN (1, 2, 3));
CREATE DOMAIN short_text AS varchar(10) CHECK (length(VALUE) > 1);
CREATE TYPE pair AS (left_side integer, right_side text);
CREATE TABLE people (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email text NOT NULL CHECK (email LIKE '%@%'),
  age integer CHECK (age >= 18),
  mood mood,
  score positive,
  kind code,
  born date,
  seen timestamptz,
  tags text[],
  span int4range,
  p pair,
  doc jsonb,
  amount numeric(10,2) CHECK (amount >= 0),
  ip inet,
  uid uuid
);
CREATE TABLE things (
  id serial PRIMARY KEY,
  status text NOT NULL CHECK (status IN ('new', 'done')),
  lvl level,
  lvl2 level NOT NULL DEFAULT 1,
  names short_text[],
  levels level[],
  r tsrange,
  m mood NOT NULL DEFAULT 'ok',
  t time,
  money_amount money,
  b bytea CHECK (length(b) > 0),
  grid int4[] CHECK (cardinality(grid) < 9),
  cube int4[],
  f float8 CHECK (f > 0),
  flag boolean CHECK (flag),
  nums int8[] CHECK (cardinality(nums) < 5),
  j json,
  c char(3),
  v varchar(5) CHECK (v <> '')
);
CREATE TABLE logs (id int, at date NOT NULL, note text) PARTITION BY RANGE (at);
CREATE TABLE logs_2024 PARTITION OF logs FOR VALUES FROM ('2024-01-01') TO ('2025-01-01');
CREATE TABLE accounts (id integer PRIMARY KEY, name text NOT NULL CHECK (name <> ''));
`,
      )
      await writeFile(
        join(root, 'queries/people.sql'),
        `-- name: CreatePerson :one
INSERT INTO people (email, age, mood, score, kind, born, seen, tags, span, p, doc, amount, ip, uid)
VALUES (@email, @age, @mood, @score, @kind, @born, @seen, @tags, @span, @p, @doc, @amount, @ip, @uid)
RETURNING *;

-- name: GetPerson :one
SELECT id, email, age, mood, CASE WHEN age > 30 THEN 'old' ELSE 'young' END AS bucket
FROM people WHERE id = @id;

-- name: SetAge :exec
UPDATE people SET age = @age WHERE id = @id;

-- name: DeleteMood :execrows
DELETE FROM people WHERE mood = @mood;

-- name: AddThing :one
INSERT INTO things (status, lvl, names, levels, r, m, t, money_amount, b, grid, cube, f, flag, nums, j, c, v)
VALUES (@status, @lvl, @names, @levels, @r, @m, @t, @money_amount, @b, @grid, @cube, @f, @flag, @nums, @j, @c, @v)
RETURNING *;

-- name: Things :many
SELECT id, status, lvl, m, CASE WHEN lvl = 1 THEN 'one' ELSE NULL END AS word FROM things;

-- name: SetLevel :execrows
UPDATE things SET lvl = @lvl, lvl2 = @lvl2, status = @status WHERE id = @id;

-- name: AddLog :exec
INSERT INTO logs (id, at, note) VALUES (@id, @at, @note);

-- name: AddAccount :exec
INSERT INTO accounts (id, name) VALUES (@id, @name);

-- name: Joined :many
SELECT t.id, p.id AS person_id, p.email FROM things t LEFT JOIN people p ON p.id = t.id;
`,
      )
      await writeFile(
        join(root, 'expressions/values.sql'),
        `-- name: AddOne
SELECT @x::int4 + 1;

-- name: Upper
SELECT upper(@s::text);

-- name: Later
SELECT @d::date + 1;
`,
      )
      await writeFile(
        join(root, 'pgsid.yaml'),
        `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  expressions: [expressions/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    rust:
      mappings:
        column:
          public.things.grid: { dimensions: [1, 2] }
          public.things.cube: { dimensions: 3 }
      schema: { outDir: src/db }
      queries:
        out:
          queries: src/queries
      expressions:
        out:
          expressions: src/expressions
`,
      )
      const built = await buildProject({ baseDirectory: root })
      expect(built.state.diagnostics).toEqual([])
      await writeFile(
        join(root, 'src/main.rs'),
        `mod db;
mod queries {
    pub mod people;
}
mod expressions {
    pub mod values;
}

fn main() {}
`,
      )
      await promisify(execFile)(cargo, ['clippy', '--offline', '--quiet', '--', '-D', 'warnings'], {
        cwd: root,
        env: { ...process.env, CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target') },
        timeout: 600_000,
        maxBuffer: 64 * 1024 * 1024,
      }).catch((error: { stdout?: string; stderr?: string }) => {
        throw new Error(`clippy found:\n${error.stdout}\n${error.stderr}`, { cause: error })
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
  700_000,
)
