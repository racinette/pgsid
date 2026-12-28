import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ZodTypeAny } from 'zod'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { goModuleText } from '../support/go-module.js'
import { comparableStates, emptyCatalogSnapshot } from '../../src/catalog/diff.js'
import { loadConfig, parseConfigString } from '../../src/config/loader.js'
import { createCodegenTargets } from '../../src/codegen/registry.js'
import { generatorVersion } from '../../src/codegen/shared/generator-version.js'
import { loadJsonSchemaDocuments } from '../../src/codegen/shared/json-schema-loader.js'
import { configSchema } from '../../src/config/schema.js'
import { ProjectRuntime } from '../../src/project-runtime.js'

// One project, built by one long-lived runtime through a change of each kind and back, and each
// state built again by a process of its own: every file the two write, and every diagnostic, are
// the same.

type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
type Inputs = { readonly config: { [key: string]: Json }; readonly files: Record<string, string> }
type Change = { readonly name: string; readonly apply: (inputs: Inputs) => Inputs }
// A change that is expected to leave every output as it was says so.
type Step = { readonly changes: readonly Change[]; readonly reaches?: false }

const core = `CREATE SCHEMA other;
CREATE SCHEMA spare;
CREATE TYPE spare.kind AS ENUM ('a', 'b');
CREATE TYPE state AS ENUM ('open', 'done');
CREATE TYPE other.area AS ENUM ('north', 'south');
CREATE TYPE grade AS ENUM ('low', 'high');
CREATE TYPE spare_enum AS ENUM ('x', 'y');
CREATE DOMAIN amount AS integer CHECK (VALUE > 0);
CREATE DOMAIN code AS text COLLATE "C" CHECK (VALUE <> '');
CREATE DOMAIN spare_domain AS integer CHECK (VALUE < 7);
CREATE TYPE pair AS (left_side integer, right_side text);
CREATE TYPE extent AS (low integer, high integer);
CREATE TYPE spare_pair AS (one integer, two integer);
CREATE TYPE span AS RANGE (subtype = integer);
CREATE TYPE grades AS RANGE (subtype = grade);
CREATE TYPE spare_range AS RANGE (subtype = numeric);
CREATE TYPE mark;
CREATE FUNCTION mark_in(cstring) RETURNS mark LANGUAGE internal IMMUTABLE STRICT AS 'textin';
CREATE FUNCTION mark_out(mark) RETURNS cstring LANGUAGE internal IMMUTABLE STRICT AS 'textout';
CREATE FUNCTION mark_recv(internal) RETURNS mark LANGUAGE internal IMMUTABLE STRICT AS 'textrecv';
CREATE FUNCTION mark_send(mark) RETURNS bytea LANGUAGE internal IMMUTABLE STRICT AS 'textsend';
CREATE TYPE mark (INPUT = mark_in, OUTPUT = mark_out, RECEIVE = mark_recv, SEND = mark_send, LIKE = text);
CREATE TYPE spare_mark;
CREATE FUNCTION spare_mark_in(cstring) RETURNS spare_mark LANGUAGE internal IMMUTABLE STRICT AS 'textin';
CREATE FUNCTION spare_mark_out(spare_mark) RETURNS cstring LANGUAGE internal IMMUTABLE STRICT AS 'textout';
CREATE FUNCTION spare_mark_recv(internal) RETURNS spare_mark LANGUAGE internal IMMUTABLE STRICT AS 'textrecv';
CREATE FUNCTION spare_mark_send(spare_mark) RETURNS bytea LANGUAGE internal IMMUTABLE STRICT AS 'textsend';
CREATE TYPE spare_mark (INPUT = spare_mark_in, OUTPUT = spare_mark_out, RECEIVE = spare_mark_recv, SEND = spare_mark_send, LIKE = text);
CREATE SEQUENCE serials START 5;
CREATE SEQUENCE spare_serials;
CREATE FUNCTION in_stock(size integer) RETURNS boolean LANGUAGE sql IMMUTABLE RETURN size > 10;
CREATE FUNCTION same_left(a pair, b pair) RETURNS boolean LANGUAGE sql IMMUTABLE
  RETURN a.left_side = b.left_side;
CREATE FUNCTION same_right(a pair, b pair) RETURNS boolean LANGUAGE sql IMMUTABLE
  RETURN a.right_side = b.right_side;
CREATE FUNCTION spare_function(n integer) RETURNS integer LANGUAGE sql IMMUTABLE RETURN n + 1;
-- @check VALUE IS NOT NULL OR n IS NULL
CREATE FUNCTION labelled(n integer) RETURNS text LANGUAGE sql AS 'SELECT nullif(n, 1)::text';
CREATE OPERATOR === (LEFTARG = pair, RIGHTARG = pair, FUNCTION = same_left);
CREATE OPERATOR ~~~ (LEFTARG = pair, RIGHTARG = pair, FUNCTION = same_right);
CREATE TABLE items (
  id integer PRIMARY KEY DEFAULT nextval('serials'),
  amount amount NOT NULL,
  state state NOT NULL,
  size integer NOT NULL CHECK (in_stock(size)),
  area other.area,
  note text COLLATE "C" CHECK (note < 'm'),
  title text CHECK (title < 'n'),
  coded text COLLATE "C" CHECK (coded < 'n'),
  tag code,
  part pair,
  bounds extent,
  during span,
  ranked grades,
  tags integer[],
  payload jsonb -- @json Payload
);
CREATE TABLE notes (body text NOT NULL CHECK (body <> ''));
CREATE EXTENSION gauge;
CREATE TABLE gauged (level level);
CREATE TABLE shadowed (a integer);
CREATE TABLE other.shadowed (b text);
CREATE INDEX items_note ON items (note);
CREATE INDEX items_spare ON items (size);
CREATE VIEW open_items AS SELECT id, note FROM items WHERE state = 'open';
CREATE VIEW spare_items AS SELECT id FROM items;
CREATE MATERIALIZED VIEW item_sizes AS SELECT id, size FROM items;
CREATE MATERIALIZED VIEW spare_sizes AS SELECT id FROM items;
`

const gauge = `SET LOCAL pgsid.extension_version = '1.1';
CREATE TYPE level AS ENUM ('low', 'high');
`

// A function no migration makes, and the tables of a session.
const declaration = (returns: string) =>
  `CREATE FUNCTION made(n integer) RETURNS ${returns} LANGUAGE sql RETURN n;
CREATE TEMPORARY TABLE basket (id integer NOT NULL, item ${returns});
CREATE TEMPORARY TABLE spare_basket (id integer);
`

// A CHECK for each setting the evaluator reads.
const readings = `CREATE TABLE readings (
  stamp timestamptz CHECK (stamp::text <> '2020-01-01 00:00:00+00'),
  zoned timestamptz CHECK (zoned > '2020-01-01 00:00 EST'),
  day date CHECK (day::text <> '01/02/2020'),
  month text CHECK (to_char(day, 'TMMonth') <> month),
  gap interval CHECK (gap::text <> '1 day'),
  bytes bytea CHECK (bytes::text <> '\\x00'),
  ratio float8 CHECK (ratio::text <> '0.1'),
  angle float8 CHECK (sin(angle) < 2),
  growth float8 CHECK (exp(growth) < 1e300),
  price money CHECK (price > '1'::money),
  figure numeric CHECK (to_char(figure, '9D9') <> ''),
  label text CHECK (upper(label) <> 'X'),
  word text CHECK (word ~ '^[[:alpha:]]'),
  quoted text CHECK (quote_ident(quoted) <> 'a b'),
  named text CHECK (named::name <> 'n'),
  listed text CHECK (('{' || listed || '}')::text[] <> '{}'),
  doc text CHECK (doc::xml IS DOCUMENT),
  encoded bytea CHECK (xmlelement(name e, encoded)::text <> ''),
  path text CHECK ((xpath('number(1e5)', path::xml))[1]::text <> '')
);
`

const itemQueries = `-- name: AddItem :exec
INSERT INTO items (amount, state, size, area, note, title, coded, tag, part, bounds, during, ranked, tags, payload)
VALUES (@amount, @state, @size, @area, @note, @title, @coded, @tag, @part, @bounds, @during, @ranked, @tags, @payload);
-- name: ListItems :many
SELECT id, amount, state, size, area, note, title, coded, tag, part, bounds, during, ranked, tags, payload,
  part === part AS same
FROM items;
-- name: OpenItems :many
SELECT id, note FROM open_items;
-- name: Sizes :many
SELECT id, size FROM item_sizes;
-- name: NextSerial :one
SELECT nextval('serials') AS next;
-- name: Shadowed :many
SELECT * FROM shadowed;
-- name: Labelled :many
SELECT labelled(id) AS label, made(id) AS made FROM items;
-- name: Basket :many
SELECT id, item FROM basket;
`

const readingQueries = `-- name: Readings :many
SELECT * FROM readings;
`

const valueExpressions = `-- name: Large
SELECT @size::integer > 10;
-- name: Paid
SELECT @amount::amount;
-- name: Stamp
SELECT @at::timestamptz::text;
`

const initial: Inputs = {
  config: {
    migrations: [{ tool: 'sql', paths: ['migrations/*.sql'] }],
    jsonSchemas: ['schemas/*.json'],
    stubs: {
      extensions: { gauge: 'stubs/gauge.sql', dial: 'stubs/dial.sql' },
      schema: ['stubs/schema/*.sql'],
    },
    sql: {
      paths: ['queries/*.sql'],
      expressions: ['expressions/*.sql'],
      searchPath: ['public'],
      codegen: {
        typescript: {
          jsonSchemas: { types: 'ts/jsonschemas', runtime: 'ts/runtime/jsonschemas' },
          schema: { outDir: 'ts/schema' },
          queries: { out: { queries: { types: 'ts/queries', runtime: 'ts/runtime/queries' } } },
          expressions: {
            out: { expressions: { types: 'ts/expressions', runtime: 'ts/runtime/expressions' } },
          },
        },
        go: {
          jsonSchemas: { runtime: { validate: true } },
          schema: { outDir: 'go/schema' },
          queries: { out: { queries: 'go/queries' } },
          expressions: { out: { expressions: 'go/expressions' } },
        },
        rust: {
          schema: { outDir: 'rust/schema', module: 'crate::db' },
          queries: { out: { queries: 'rust/queries' } },
          expressions: { out: { expressions: 'rust/expressions' } },
        },
      },
    },
  },
  files: {
    'go.mod': goModuleText('example.com/app'),
    'Cargo.toml': `[package]\nname = "app"\nversion = "0.0.0"\n\n[dependencies]\npgsid = "${generatorVersion()}"\n`,
    'schemas/Payload.json': JSON.stringify({ type: 'object', properties: { label: {} } }),
    'others/Payload.json': JSON.stringify({
      type: 'object',
      properties: { label: { type: 'integer' } },
    }),
    'stubs/gauge.sql': gauge,
    'stubs/dial.sql': "CREATE TYPE dial AS ENUM ('left', 'right');",
    'stubs/fine.sql': gauge.replace("'high'", "'middle', 'high'"),
    'stubs/schema/made.sql': declaration('integer'),
    'stubs/other/made.sql': declaration('bigint'),
    'migrations/001.sql': core,
    'migrations/002.sql': readings,
    'queries/items.sql': itemQueries,
    'queries/readings.sql': readingQueries,
    'expressions/values.sql': valueExpressions,
    // A second file, so that the glob still matches one when the other is removed.
    'expressions/rounding.sql': '-- name: Rounded\nSELECT round(@x::numeric, 2);\n',
  },
}

const setting = (path: readonly string[], value: Json | undefined): Change => ({
  name: `${path.join('.')} ${value === undefined ? 'removed' : 'set'}`,
  apply: (inputs) => {
    const config = structuredClone(inputs.config)
    let node = config
    for (const key of path.slice(0, -1)) node = (node[key] ??= {}) as { [key: string]: Json }
    if (value === undefined) delete node[path.at(-1)!]
    else node[path.at(-1)!] = value
    return { ...inputs, config }
  },
})
const edit = (name: string, path: string, from: string, to: string): Change => ({
  name,
  apply: (inputs) => {
    const content = inputs.files[path]
    if (!content?.includes(from)) throw new Error(`${path} does not hold ${JSON.stringify(from)}`)
    return { ...inputs, files: { ...inputs.files, [path]: content.replace(from, to) } }
  },
})
const file = (name: string, path: string, content: string | undefined): Change => ({
  name,
  apply: (inputs) => {
    const files = { ...inputs.files }
    if (content === undefined) delete files[path]
    else files[path] = content
    return { ...inputs, files }
  },
})
// Each migration change adds its statements to one new migration, so that changes made together
// add theirs to the same one.
const migration = (name: string, sql: string): Change => ({
  name,
  apply: (inputs) => {
    const added = inputs.files['migrations/003.sql']
    return {
      ...inputs,
      files: { ...inputs.files, 'migrations/003.sql': added ? `${added}\n${sql}` : sql },
    }
  },
})
// Changes made at once, as one.
const together = (...changes: readonly Change[]): Change => ({
  name: changes.map((change) => change.name).join(' and '),
  apply: (inputs) => changes.reduce((state, change) => change.apply(state), inputs),
})

const typescript = ['sql', 'codegen', 'typescript']
const go = ['sql', 'codegen', 'go']
const rust = ['sql', 'codegen', 'rust']
// Each kind of catalog object added, altered and removed.
const catalog: Change[] = [
  migration(
    'tables',
    `CREATE TABLE extras (id integer PRIMARY KEY, label text NOT NULL);
ALTER TABLE items ADD COLUMN weight numeric(5,2) NOT NULL DEFAULT 1,
  ALTER COLUMN tags TYPE bigint[], ALTER COLUMN area SET NOT NULL;
DROP TABLE notes;`,
  ),
  migration(
    'CHECKs',
    `ALTER TABLE items ADD CONSTRAINT items_amount_cap CHECK (amount < 1000);
ALTER TABLE items DROP CONSTRAINT items_note_check;
ALTER TABLE items DROP CONSTRAINT items_size_check, ADD CONSTRAINT items_size_check CHECK (size > 20);`,
  ),
  migration(
    'collations',
    `CREATE COLLATION folded (provider = icu, locale = 'und', deterministic = false);
ALTER TABLE items ALTER COLUMN title TYPE text COLLATE folded,
  ALTER COLUMN coded TYPE text COLLATE "default";`,
  ),
  migration(
    'views',
    `CREATE VIEW done_items AS SELECT id FROM items WHERE state = 'done';
CREATE OR REPLACE VIEW open_items AS SELECT id, note, size FROM items WHERE state = 'open';
DROP VIEW spare_items;`,
  ),
  migration(
    'materialized views',
    `CREATE MATERIALIZED VIEW item_states AS SELECT id, state FROM items;
DROP MATERIALIZED VIEW item_sizes;
CREATE MATERIALIZED VIEW item_sizes AS SELECT id, size, amount FROM items;
DROP MATERIALIZED VIEW spare_sizes;`,
  ),
  migration(
    'indexes',
    `CREATE UNIQUE INDEX items_tag ON items (tag);
DROP INDEX items_note;
CREATE INDEX items_note ON items (note, size);
DROP INDEX items_spare;`,
  ),
  migration(
    'functions',
    `CREATE FUNCTION doubled(n integer) RETURNS integer LANGUAGE sql IMMUTABLE RETURN n * 2;
CREATE OR REPLACE FUNCTION in_stock(size integer) RETURNS boolean LANGUAGE sql IMMUTABLE STRICT
  RETURN size > 10;
DROP FUNCTION spare_function(integer);`,
  ),
  migration(
    'operators',
    `CREATE OPERATOR !== (LEFTARG = pair, RIGHTARG = pair, FUNCTION = same_right);
ALTER FUNCTION same_left(pair, pair) STRICT;
DROP OPERATOR ~~~ (pair, pair);`,
  ),
  migration(
    'enums',
    `CREATE TYPE mood AS ENUM ('calm', 'loud');
ALTER TYPE state ADD VALUE 'lost';
DROP TYPE spare_enum;`,
  ),
  migration(
    'domains',
    `CREATE DOMAIN ratio AS numeric CHECK (VALUE BETWEEN 0 AND 1);
ALTER DOMAIN amount ADD CONSTRAINT amount_cap CHECK (VALUE < 1000);
DROP DOMAIN spare_domain;`,
  ),
  migration(
    'composite types',
    `CREATE TYPE triple AS (x integer, y integer, z integer);
ALTER TYPE extent ADD ATTRIBUTE middle integer;
DROP TYPE spare_pair;`,
  ),
  // A range type's definition cannot be altered; what it holds of its subtype can.
  migration(
    'range types',
    `CREATE TYPE numbers AS RANGE (subtype = numeric);
ALTER TYPE grade ADD VALUE 'mid' BEFORE 'high';
DROP TYPE spare_range;`,
  ),
  migration(
    'sequences',
    `CREATE SEQUENCE counters;
ALTER SEQUENCE serials INCREMENT 2;
DROP SEQUENCE spare_serials;`,
  ),
  migration('extensions', 'DROP EXTENSION plpgsql;\nCREATE EXTENSION dial;'),
  migration(
    'base types',
    `CREATE TYPE token;
CREATE FUNCTION token_in(cstring) RETURNS token LANGUAGE internal IMMUTABLE STRICT AS 'textin';
CREATE FUNCTION token_out(token) RETURNS cstring LANGUAGE internal IMMUTABLE STRICT AS 'textout';
CREATE FUNCTION token_recv(internal) RETURNS token LANGUAGE internal IMMUTABLE STRICT AS 'textrecv';
CREATE FUNCTION token_send(token) RETURNS bytea LANGUAGE internal IMMUTABLE STRICT AS 'textsend';
CREATE TYPE token (INPUT = token_in, OUTPUT = token_out, RECEIVE = token_recv, SEND = token_send, LIKE = text);
ALTER TYPE mark SET (SEND = NONE);
DROP TYPE spare_mark CASCADE;`,
  ),
  migration(
    'schemas',
    `CREATE SCHEMA more;
CREATE ROLE keeper;
ALTER SCHEMA other OWNER TO keeper;
DROP SCHEMA spare CASCADE;`,
  ),
]

// Facts that evaluation inlines, changed where the object is first defined.
const history: Change[] = [
  edit('an enum label', 'migrations/001.sql', "('open', 'done')", "('open', 'done', 'lost')"),
  edit('a domain CHECK', 'migrations/001.sql', 'VALUE > 0', 'VALUE > 5'),
  edit('a routine body a CHECK calls', 'migrations/001.sql', 'size > 10', 'size > 20'),
  edit('a column collation', 'migrations/001.sql', 'note text COLLATE "C"', 'note text'),
  edit('a field type', 'migrations/001.sql', 'right_side text', 'right_side varchar(5)'),
  edit(
    'a range subtype',
    'migrations/001.sql',
    'RANGE (subtype = integer)',
    'RANGE (subtype = int8)',
  ),
]

const files: Change[] = [
  file('a migration file added', 'migrations/004.sql', 'CREATE TABLE more_extras (id integer);'),
  file('a migration file removed', 'migrations/002.sql', undefined),
  edit(
    'a migration rewritten alike',
    'migrations/001.sql',
    'CREATE SCHEMA spare;',
    'CREATE  SCHEMA spare ;',
  ),
  file(
    'a query file added',
    'queries/extra.sql',
    '-- name: CountItems :one\nSELECT count(*) AS total FROM items;\n',
  ),
  file('a query file removed', 'queries/readings.sql', undefined),
  edit(
    'a query added',
    'queries/items.sql',
    '-- name: NextSerial',
    '-- name: AnyItem :one\nSELECT id FROM items LIMIT 1;\n-- name: NextSerial',
  ),
  edit(
    'a query changed',
    'queries/items.sql',
    'SELECT id, size FROM item_sizes;',
    'SELECT size, id FROM item_sizes;',
  ),
  edit(
    'a query rewritten alike',
    'queries/items.sql',
    'SELECT id, note FROM open_items;',
    'select id,  note\n  from open_items;',
  ),
  edit(
    'declared dimensions',
    'queries/items.sql',
    '-- name: AddItem :exec\n',
    '-- name: AddItem :exec\n-- dimensions: @tags 2\n',
  ),
  file(
    'an expression file added',
    'expressions/more.sql',
    '-- name: Doubled\nSELECT @n::integer * 2;\n',
  ),
  file('an expression file removed', 'expressions/values.sql', undefined),
  edit('an expression changed', 'expressions/values.sql', '@amount::amount', '@amount::amount = 3'),
  edit(
    'an expression rewritten alike',
    'expressions/values.sql',
    '@size::integer > 10',
    '@size::integer  >  10',
  ),
  edit('a JSON Schema file', 'schemas/Payload.json', '"label":{}', '"label":{"type":"string"}'),
  edit(
    'a note beside a column',
    'migrations/001.sql',
    'tags integer[],',
    'tags integer[], -- @check array_ndims(tags) = 2',
  ),
  edit(
    'a note of a function',
    'migrations/001.sql',
    '-- @check VALUE IS NOT NULL OR n IS NULL\n',
    '',
  ),
  edit(
    'a note of a view',
    'migrations/001.sql',
    'CREATE VIEW open',
    '-- @notnull note\nCREATE VIEW open',
  ),
  edit('a declaration', 'stubs/schema/made.sql', 'CREATE', '-- @notnull\nCREATE'),
  edit(
    'the tables of a session',
    'stubs/schema/made.sql',
    `item integer);
CREATE TEMPORARY TABLE spare_basket (id integer);`,
    `item bigint NOT NULL);
CREATE TEMPORARY TABLE extra_basket (id integer);`,
  ),
  edit('an extension stub', 'stubs/gauge.sql', "'1.1'", "'1.2'"),
  edit('a type of an extension stub', 'stubs/gauge.sql', "'low'", "'none', 'low'"),
  edit('the Go module path', 'go.mod', 'example.com/app', 'example.com/other'),
]
const named = (changes: readonly Change[], name: string): Change =>
  changes.find((change) => change.name === name)!

const settings: Change[] = [
  setting(['migrations'], [{ tool: 'sql', paths: ['migrations/001.sql'] }]),
  setting(['jsonSchemas'], ['others/*.json']),
  setting(['stubs', 'extensions'], { gauge: 'stubs/fine.sql' }),
  setting(['stubs', 'schema'], ['stubs/other/*.sql']),
  setting(['sql', 'paths'], ['queries/items.sql']),
  setting(['sql', 'expressions'], []),
  setting(['sql', 'searchPath'], ['other', 'public']),
  setting(['sql', 'analysis', 'nullability', 'materializedViews', 'default'], 'conservative'),
  setting([...typescript, 'jsonSchemas', 'types'], 'ts/schemas'),
  setting([...typescript, 'jsonSchemas', 'runtime'], {
    outDir: 'ts/runtime/jsonschemas',
    validate: false,
  }),
  setting([...typescript, 'schema', 'outDir'], 'ts/tables'),
  setting([...typescript, 'schema', 'zod'], true),
  setting([...typescript, 'queries', 'out', 'queries', 'types'], 'ts/statements'),
  setting([...typescript, 'queries', 'zod'], true),
  setting([...typescript, 'expressions', 'out', 'expressions', 'types'], 'ts/values'),
  setting([...go, 'jsonSchemas', 'runtime', 'validate'], false),
  setting([...go, 'schema', 'outDir'], 'go/tables'),
  setting([...go, 'schema', 'importPath'], 'example.com/elsewhere/schema'),
  setting([...go, 'schema', 'names'], { other: 'elsewhere' }),
  setting([...go, 'queries', 'out', 'queries'], 'go/statements'),
  setting([...go, 'expressions', 'out', 'expressions'], 'go/values'),
  setting([...rust, 'schema', 'outDir'], 'rust/tables'),
  setting([...rust, 'schema', 'module'], 'crate::database'),
  setting([...rust, 'schema', 'names'], { other: 'elsewhere' }),
  setting([...rust, 'queries', 'out', 'queries'], 'rust/statements'),
  setting([...rust, 'expressions', 'out', 'expressions'], 'rust/values'),
]
const within = (path: readonly string[]): Change[] =>
  settings.filter((change) => change.name.startsWith(`${path.join('.')}.`))
const fields = (...names: readonly string[]): Change =>
  together(...names.map((name) => settings.find((change) => change.name.startsWith(`${name} `))!))

// Changes made together enter the build as one input: the statements of the migrations, the files
// of queries or expressions, one target's settings; and each alters an object
// or a field none of the others does.
const steps: Step[] = [
  ...[
    together(...catalog.slice(0, 3)),
    together(...catalog.slice(3, 6)),
    together(...catalog.slice(6, 9)),
    together(...catalog.slice(9, 13)),
    together(...catalog.slice(13)),
    together(...history.slice(0, 3)),
    together(...history.slice(3)),
    together(
      ...['a migration file added', 'a migration file removed'].map((name) => named(files, name)),
    ),
    together(
      ...['a query file added', 'a query file removed', 'declared dimensions'].map((name) =>
        named(files, name),
      ),
    ),
    together(...['a query added', 'a query changed'].map((name) => named(files, name))),
    named(files, 'a query rewritten alike'),
    together(
      ...['an expression file added', 'an expression changed'].map((name) => named(files, name)),
    ),
    named(files, 'an expression file removed'),
    together(...['a JSON Schema file', 'the Go module path'].map((name) => named(files, name))),
    together(
      ...['an extension stub', 'a type of an extension stub'].map((name) => named(files, name)),
    ),
    together(
      ...['a note beside a column', 'a note of a function', 'a note of a view'].map((name) =>
        named(files, name),
      ),
    ),
    together(...['a declaration', 'the tables of a session'].map((name) => named(files, name))),
    fields('stubs.extensions'),
    fields('stubs.schema'),
    fields('migrations'),
    fields('jsonSchemas'),
    fields('sql.paths', 'sql.expressions'),
    fields('sql.searchPath'),
    together(...within(['sql', 'analysis'])),
    together(...within(typescript)),
    together(...within(go)),
    together(...within(rust)),
  ].map((change) => ({ changes: [change] })),
  { changes: [named(files, 'a migration rewritten alike')], reaches: false },
  { changes: [named(files, 'an expression rewritten alike')], reaches: false },
  // Two changes in a row, each kept while the next is made.
  { changes: [together(...history.slice(0, 3)), fields('sql.codegen.go.schema.names')] },
  { changes: [fields('sql.searchPath'), together(...catalog.slice(9, 13))] },
  { changes: [named(files, 'a query rewritten alike'), named(files, 'a query added')] },
  { changes: [together(...within(go)), together(...within(typescript))] },
]

// The inputs before and after each change of a step, made in a row from the first inputs.
const transitions = (step: Step): { before: Inputs; after: Inputs }[] => {
  let inputs = initial
  return step.changes.map((change) => {
    const before = inputs
    inputs = change.apply(before)
    return { before, after: inputs }
  })
}
const made = steps.flatMap(transitions)

const project = fileURLToPath(new URL('../..', import.meta.url))
const inputPaths = (inputs: Inputs): string[] => [...Object.keys(inputs.files), 'pgsid.yaml']
const configText = (inputs: Inputs): string => JSON.stringify(inputs.config, null, 2)
const stateKey = (inputs: Inputs): string =>
  JSON.stringify([configText(inputs), Object.entries(inputs.files).sort()])

const writeInputs = async (root: string, inputs: Inputs, previous?: Inputs): Promise<void> => {
  for (const path of previous ? inputPaths(previous) : [])
    if (!inputPaths(inputs).includes(path)) await rm(join(root, path))
  const files: [string, string][] = [
    ...Object.entries(inputs.files),
    ['pgsid.yaml', configText(inputs)],
  ]
  for (const [path, content] of files) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), content)
  }
}

// Every file under the directory, by its path there, with the hash of its bytes.
const tree = async (root: string): Promise<Record<string, string>> => {
  const files: Record<string, string> = {}
  const walk = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) await walk(path)
      else
        files[relative(root, path)] = createHash('sha256')
          .update(await readFile(path))
          .digest('hex')
    }
  }
  await walk(root)
  return files
}

const json = (value: unknown, root: string): unknown =>
  JSON.parse(
    JSON.stringify(value, (_, item: unknown) =>
      typeof item === 'bigint' ? `${item}n` : item,
    ).replaceAll(root, '<root>'),
  )

type Built = {
  files: Record<string, string>
  diagnostics: unknown
  sections: Record<string, Record<string, unknown>>
}

const differing = (left: Record<string, string>, right: Record<string, string>): string[] =>
  [...new Set([...Object.keys(left), ...Object.keys(right)])]
    .filter((path) => left[path] !== right[path])
    .sort()

const freshBuild = async (root: string, inputs: Inputs): Promise<Built> => {
  await writeInputs(root, inputs)
  const { output, errors, code } = await new Promise<{
    output: string
    errors: string
    code: number | null
  }>((resolve) => {
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', 'tests/support/fresh-project-build.ts', root],
      { cwd: project, stdio: ['ignore', 'pipe', 'pipe'] },
    )
    let output = ''
    let errors = ''
    child.stdout.on('data', (data: Buffer) => (output += data))
    child.stderr.on('data', (data: Buffer) => (errors += data))
    child.on('close', (code) => resolve({ output, errors, code }))
  })
  if (code !== 0) throw new Error(`The fresh build of ${root} failed:\n${errors}`)
  const reported = json(JSON.parse(output), root) as Omit<Built, 'files'>
  return { ...reported, files: await tree(root) }
}

// The sections of a snapshot whose entities are compared between two catalogs: the kinds of object
// migrations make.
const catalogSections = (): string[] => {
  const read = new Set<string>()
  comparableStates(
    new Proxy(emptyCatalogSnapshot(), {
      get: (target, key) => {
        read.add(String(key))
        return target[key as keyof typeof target]
      },
    }),
  )
  return [...read].sort()
}

// Each field of the configuration, by its path, and whether its value is always the same.
const configFields = (
  schema: ZodTypeAny,
  path: readonly string[] = [],
): { path: readonly string[]; fixed: boolean }[] => {
  const definition = schema._def as {
    typeName: string
    innerType?: ZodTypeAny
    schema?: ZodTypeAny
    shape?: () => Record<string, ZodTypeAny>
    values?: readonly unknown[]
  }
  if (definition.typeName === 'ZodObject')
    return Object.entries(definition.shape!()).flatMap(([key, item]) =>
      configFields(item, [...path, key]),
    )
  if (definition.typeName === 'ZodEffects') return configFields(definition.schema!, path)
  if (definition.typeName === 'ZodOptional') return configFields(definition.innerType!, path)
  if (definition.typeName === 'ZodDefault') {
    const inner = definition.innerType!._def as { typeName: string; values?: readonly unknown[] }
    // A default that is the type's only value.
    if (inner.typeName === 'ZodEnum' && inner.values!.length === 1) return [{ path, fixed: true }]
    return configFields(definition.innerType!, path)
  }
  return [{ path, fixed: false }]
}

const fieldValue = (config: unknown, path: readonly string[]): string =>
  JSON.stringify(
    path.reduce<unknown>(
      (node, key) => (node as Record<string, unknown> | undefined)?.[key],
      config,
    ),
  ) ?? ''

describe('a project built again in one process after a change of each kind', () => {
  let root: string
  let runtime: ProjectRuntime
  const fresh = new Map<string, Promise<Built>>()
  const built = (inputs: Inputs): Promise<Built> => fresh.get(stateKey(inputs))!

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'pgsid-rebuild-kinds-'))
    // Every state the steps reach, in the order they reach it, each built by a process of its own
    // in a directory of its own, a few at once, ahead of the runtime that reaches it.
    const states = [initial, ...made.map(({ after }) => after)]
    const queue = states.filter(
      (inputs, index) =>
        states.findIndex((other) => stateKey(other) === stateKey(inputs)) === index,
    )
    let started = 0
    const waiting: (() => void)[] = []
    const slot = async (): Promise<void> => {
      if (started >= 4) await new Promise<void>((resolve) => waiting.push(resolve))
      started++
    }
    queue.forEach((inputs, index) => {
      const promise = (async () => {
        await slot()
        try {
          return await freshBuild(join(root, `fresh-${index}`), inputs)
        } finally {
          started--
          waiting.shift()?.()
        }
      })()
      promise.catch(() => {})
      fresh.set(stateKey(inputs), promise)
    })

    await writeInputs(join(root, 'live'), initial)
    runtime = new ProjectRuntime({ baseDirectory: join(root, 'live') })
  }, 120_000)

  afterAll(async () => {
    await runtime?.close()
    if (root) await rm(root, { recursive: true, force: true })
  })

  // The inputs the runtime's directory holds, which a step that fails part way leaves behind.
  let current = initial
  const live = async (
    inputs: Inputs,
  ): Promise<
    Built & {
      comparable: (path: string) => boolean
      blocked: boolean
      // The files before the build, without its inputs and those it replaced.
      before: Record<string, string>
    }
  > => {
    const directory = join(root, 'live')
    const replaced = [...inputPaths(current), ...inputPaths(inputs)]
    const before = Object.fromEntries(
      Object.entries(await tree(directory)).filter(([path]) => !replaced.includes(path)),
    )
    await writeInputs(directory, inputs, current)
    current = inputs
    const update = await runtime.build()
    const config = loadConfig({ configPath: join(directory, 'pgsid.yaml') })
    const roots = createCodegenTargets(
      config,
      await loadJsonSchemaDocuments(config, { baseDirectory: directory }),
      { baseDirectory: directory },
    ).flatMap((target) => target.outputRoots)
    const within = (path: string): boolean =>
      roots.some((parent) => {
        const local = relative(parent, join(directory, path))
        return local === '' || (!local.startsWith('..') && !isAbsolute(local))
      })
    return {
      files: await tree(directory),
      diagnostics: json(update.state.diagnostics, directory),
      sections: {},
      // What a new process writes too: the inputs and what lies in the output directories. A
      // change of config leaves the files of a directory that is no output directory any more,
      // which are not pgsid's to remove.
      comparable: (path) => inputPaths(inputs).includes(path) || within(path),
      blocked: update.state.blocked,
      before,
    }
  }
  const same = async (inputs: Inputs): Promise<void> => {
    const [rebuilt, again] = await Promise.all([live(inputs), built(inputs)])
    const comparable = (files: Record<string, string>) =>
      Object.fromEntries(Object.entries(files).filter(([path]) => rebuilt.comparable(path)))
    const outputs = (files: Record<string, string>, paths: readonly string[]) =>
      Object.fromEntries(Object.entries(files).filter(([path]) => !paths.includes(path)))
    if (rebuilt.blocked) {
      // A build with an error writes and removes nothing, in a new process too.
      expect(outputs(again.files, inputPaths(inputs))).toEqual({})
      expect(differing(outputs(rebuilt.files, inputPaths(inputs)), rebuilt.before)).toEqual([])
    } else expect(differing(comparable(rebuilt.files), comparable(again.files))).toEqual([])
    expect(rebuilt.diagnostics).toEqual(again.diagnostics)
  }

  it('gives what a new process gives at first', async () => {
    await same(initial)
    const first = await built(initial)
    expect(Object.keys(first.files).length).toBeGreaterThan(100)
    // One query exchanges money, whose text depends on the session's monetary locale.
    expect(first.diagnostics).toEqual([
      expect.objectContaining({
        diagnostic: expect.objectContaining({ code: 'money-locale', severity: 'info' }),
      }),
    ])
  }, 300_000)

  for (const step of steps) {
    it(`gives what a new process gives after ${step.changes.map((change) => change.name).join(', then ')}, and after it is undone`, async () => {
      const made = transitions(step)
      for (const { before, after: inputs } of made) {
        await same(inputs)
        // The change reaches what is written, so a kept part of the build that missed it would show.
        const [left, right] = await Promise.all([built(before), built(inputs)])
        const outputs = (files: Record<string, string>) =>
          Object.fromEntries(
            Object.entries(files).filter(
              ([path]) => !inputPaths(before).includes(path) && !inputPaths(inputs).includes(path),
            ),
          )
        expect(
          differing(outputs(left.files), outputs(right.files)).length > 0 ||
            JSON.stringify(left.diagnostics) !== JSON.stringify(right.diagnostics),
        ).toBe(step.reaches ?? true)
      }
      await same(initial)
    }, 600_000)
  }

  it('makes each kind of catalog object added, altered and removed', async () => {
    const actions = new Set<string>()
    for (const { before, after } of made) {
      const [left, right] = await Promise.all([built(before), built(after)])
      for (const section of Object.keys(right.sections)) {
        const old = left.sections[section] ?? {}
        const now = right.sections[section]!
        for (const id of Object.keys(now))
          if (!(id in old)) actions.add(`${section} added`)
          else if (JSON.stringify(old[id]) !== JSON.stringify(now[id]))
            actions.add(`${section} altered`)
        for (const id of Object.keys(old)) if (!(id in now)) actions.add(`${section} removed`)
      }
    }
    const required = catalogSections().flatMap((section) =>
      ['added', 'altered', 'removed'].map((action) => `${section} ${action}`),
    )
    expect(required.filter((action) => !actions.has(action))).toEqual([])
  }, 300_000)

  it('changes each field of the configuration that can hold more than one value', () => {
    const changed = new Set<string>()
    const fields = configFields(configSchema)
    for (const { before, after } of made) {
      const [left, right] = [before, after].map((inputs) => parseConfigString(configText(inputs)))
      for (const { path } of fields)
        if (fieldValue(left, path) !== fieldValue(right, path)) changed.add(path.join('.'))
    }
    expect(
      fields
        .filter((field) => !field.fixed && !changed.has(field.path.join('.')))
        .map((field) => field.path.join('.')),
    ).toEqual([])
  })
})
