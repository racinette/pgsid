import type { Client } from 'pg'

// A schema of types pgsid knows nothing of, for the three languages: those of extensions, and one a
// schema makes for itself, which has a type modifier and a delimiter of its own.

const code = `CREATE TYPE app.code;
CREATE FUNCTION app.code_in(cstring, oid, int4) RETURNS app.code LANGUAGE internal IMMUTABLE STRICT AS 'varcharin';
CREATE FUNCTION app.code_out(app.code) RETURNS cstring LANGUAGE internal IMMUTABLE STRICT AS 'varcharout';
CREATE FUNCTION app.code_recv(internal, oid, int4) RETURNS app.code LANGUAGE internal IMMUTABLE STRICT AS 'varcharrecv';
CREATE FUNCTION app.code_send(app.code) RETURNS bytea LANGUAGE internal IMMUTABLE STRICT AS 'varcharsend';
CREATE FUNCTION app.code_mod(cstring[]) RETURNS int4 LANGUAGE internal IMMUTABLE STRICT AS 'varchartypmodin';
CREATE TYPE app.code (
  INPUT = app.code_in, OUTPUT = app.code_out, RECEIVE = app.code_recv, SEND = app.code_send,
  TYPMOD_IN = app.code_mod, LIKE = varchar, DELIMITER = ':'
);
CREATE FUNCTION app.code_cut(app.code, int4, bool) RETURNS app.code LANGUAGE internal IMMUTABLE STRICT AS 'varchar';
CREATE CAST (app.code AS app.code) WITH FUNCTION app.code_cut(app.code, int4, bool) AS IMPLICIT;
`

export const externalFixture = `CREATE SCHEMA app;
CREATE SCHEMA ext;
CREATE EXTENSION citext;
CREATE EXTENSION ltree SCHEMA ext;
CREATE EXTENSION hstore;
CREATE EXTENSION cube;
CREATE EXTENSION seg;
CREATE EXTENSION isn;
${code}CREATE TYPE app.tagged AS (n int4, c citext, p ext.ltree);
CREATE TYPE app.span AS RANGE (subtype = citext, multirange_type_name = app.spans);
CREATE DOMAIN app.email AS citext CHECK (value LIKE '%@%');
CREATE DOMAIN app.route AS ext.ltree;
CREATE DOMAIN app.wanted AS citext NOT NULL;
CREATE DOMAIN app.routes AS ext.ltree[];
CREATE DOMAIN app.coded AS app.code(3);
CREATE TABLE app.items (
  id int4 PRIMARY KEY, c citext, p ext.ltree, h hstore, k cube, d app.code(4), cs citext[],
  ps ext.ltree[], ds app.code[], grid citext[], note app.tagged, notes app.tagged[], span app.span,
  spans app.spans, email app.email, route app.route, routes app.routes, coded app.coded,
  CONSTRAINT not_x CHECK (c <> 'x'), CONSTRAINT low CHECK (id < 1000)
);
CREATE TABLE app.wants (w app.wanted NOT NULL, c citext NOT NULL);
`

/** What has values of types with no send function, which Rust reads and sends nothing of. */
export const unreadableFixture = `CREATE TABLE app.segs (id int4 PRIMARY KEY, s seg, ss seg[], i isbn13);
CREATE DOMAIN app.length AS seg;
CREATE TYPE app.seg_range AS RANGE (subtype = seg);
CREATE TYPE app.measured AS (n int4, s seg);
`

export const externalDatabase = (language: string): string =>
  `pgsid_enc_probe_external_${language}_${process.pid}`

/** Texts the server reads for each column of the table, by the column. */
export const externalTexts = {
  c: ['Ab', '', 'a,"b"\\', 'NULL'],
  p: ['a.b', 'Top.Science'],
  h: ['a=>1, a=>2', '"x y"=>NULL'],
  k: ['(1,2),(3,4)', '5'],
  d: ['a:b', 'abcd'],
  cs: ['{Ab,NULL,"c,d"}', '{}', '[0:1]={a,b}'],
  ps: ['{a.b,NULL}'],
  ds: ['{"a:b":c:NULL}', '{a,b}'],
  grid: ['{{Ab,b},{NULL,d}}'],
  note: ['(1,Ab,a.b)', '(,,)', '(2,"a,b",)'],
  notes: ['{"(1,Ab,a.b)",NULL}'],
  span: ['[a,c)', 'empty', '(,"x,y"]'],
  spans: ['{[a,b),[c,d]}', '{}'],
  email: ['A@b'],
  route: ['a.b.c'],
  routes: ['{a.b,c}'],
  coded: ['abc'],
} as const
export type ExternalColumn = keyof typeof externalTexts
export const externalColumns = Object.keys(externalTexts) as ExternalColumn[]

/** The type of each column, as a cast names it. */
export const externalColumnTypes: Readonly<Record<ExternalColumn, string>> = {
  c: 'citext',
  p: 'ext.ltree',
  h: 'hstore',
  k: 'cube',
  d: 'app.code(4)',
  cs: 'citext[]',
  ps: 'ext.ltree[]',
  ds: 'app.code[]',
  grid: 'citext[]',
  note: 'app.tagged',
  notes: 'app.tagged[]',
  span: 'app.span',
  spans: 'app.spans',
  email: 'app.email',
  route: 'app.route',
  routes: 'app.routes',
  coded: 'app.coded',
}

/** The statement that keeps a text of a column in a row of its own. */
export const keepExternalText = (column: ExternalColumn): string =>
  `INSERT INTO app.items (id, ${column}) VALUES ($1, $2::text::${externalColumnTypes[column]})`

/** The text of a column of a row, as the server writes it. */
export const storedExternalText = async (
  client: Client,
  column: ExternalColumn,
  id: number,
): Promise<string | null> =>
  (
    await client.query<{ v: string | null }>(
      `SELECT ${column}::text AS v FROM app.items WHERE id = $1`,
      [id],
    )
  ).rows[0]!.v

/** The types the table and what is declared for it have values of. */
export const reportedExternalTypes = [
  'app.code',
  'ext.ltree',
  'public.citext',
  'public.cube',
  'public.hstore',
]
