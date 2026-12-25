import type { Client } from 'pg'

// Composite types and texts of their values, for the suites that hold a language's composites against the
// server's.

/** The types the cases are of. The names of one's attributes mean something in one language or another. */
export const compositeFixture = `CREATE SCHEMA app;
CREATE TYPE app.address AS (street text, city text);
CREATE TYPE app.label AS (street text, city text);
CREATE TYPE app.place AS (id int4, addr app.address, tags text[]);
CREATE TYPE app.m AS (s varchar(3), n numeric(5,2));
CREATE TYPE app.amt AS (n numeric, f float8);
CREATE TYPE app.geo AS (p point, n int4);
CREATE DOMAIN app.dnn AS int4 NOT NULL;
CREATE DOMAIN app.dck AS numeric(5,2) CHECK (VALUE IS NOT NULL AND VALUE > 1);
CREATE TYPE app.c AS (a app.dnn, b app.dck);
CREATE TYPE app.odd AS (
  "constructor" int4, "__proto__" int4, "toString" int4, "then" int4, "a.b" int4, "q""uo'te" int4,
  "2" int4, "1" int4, "equals" int4, "key" int4, "isIdentical" int4
);
CREATE TYPE app.raw AS (b bytea, d date, x xml, j jsonb, p jsonpath);
CREATE TYPE app.colls AS (a text COLLATE "C", b text[] COLLATE "C", c name, d text);
CREATE TYPE app.mods AS (
  v varchar(3)[], n numeric(5,2)[], t timestamp(0), tz timestamptz(1), ti time(0), tt timetz(0),
  b bit(3), vb varbit(3), i interval(0), h interval hour, c char(3)
);
CREATE TYPE app.times AS (z timestamptz, d date, i interval);
CREATE TYPE app.gone AS (a int4, b text, c int4);
ALTER TYPE app.gone DROP ATTRIBUTE b;
ALTER TYPE app.gone ADD ATTRIBUTE d text;
CREATE TYPE app.amt_range AS RANGE (subtype = app.amt);
CREATE TABLE app.tbl (a int4 NOT NULL CHECK (a > 0), s varchar(3));
`

/** Texts of each type, among them those the server refuses, by their fields, their quotes and their count. */
export const compositeTexts: Readonly<Record<string, readonly string[]>> = {
  'app.address': [
    '(a,b)',
    '(a,)',
    '(,)',
    '(,b)',
    '("",)',
    '("a b",)',
    '(a,B)',
    '(B,a)',
    '(NULL,null)',
    '("a ""b"", (c) \\\\ d"," lead")',
    ' ( a , b ) ',
    '("a"b"c",d)',
    '(a\\,b,c)',
    '(é,z)',
    '(z,é)',
    '(a)',
    '(a,b,c)',
    '(a,b',
    'a,b)',
    '(a,b)x',
    '("a,b)',
    '',
    '()',
  ],
  'app.place': [
    '(1,"(a,b)","{x,NULL}")',
    '(1,,)',
    '(1,"(,)",{})',
    '(1,"(,)","{}")',
    '(1,"(""a b"",)","{""a b""}")',
    '(2,"(a,)","{x,y}")',
    '(2,"(a,b)","{x}")',
    '(1,"(a)",)',
    '(1,,"{x")',
    '(x,,)',
    '(,"(a)",{)',
  ],
  'app.m': [
    '(abc,1.005)',
    '(abcd,1)',
    '("ab   ",1)',
    '(ab,1000)',
    '(abc,999.99)',
    '(,)',
    '(abcd,x)',
    '(éàü,1.0)',
    '(abc,1.01)',
    '(abc,NaN)',
  ],
  'app.amt': [
    '(1.0,0.0)',
    '(1.00,-0)',
    '(1,1)',
    '(,1)',
    '(1,)',
    '(,)',
    '(NaN,NaN)',
    '(NaN,Infinity)',
    '(Infinity,-Infinity)',
    '(-5e3,1e-300)',
  ],
  'app.geo': ['("(1,2)",3)', '(,)', '("(1,2",3)'],
  'app.c': ['(1,2)', '(,2)', '(1,)', '(1,1)', '(1,1.004)', '(1,1.005)', '(,x)', '(x,)', '(1,1000)'],
  'app.odd': ['(1,2,3,4,5,6,7,8,9,10,11)', '(,,,,,,,,,,)', '(1,2,3,4,5,6,7,8,9,10,)', '(1,2)'],
  'app.raw': [
    '("\\\\x00ff",2024-02-29,<a/>,"{""b"": 1, ""a"": [2]}","$.a[*]")',
    '(,,,,)',
    '(,2024-02-30,,,)',
    '(,,"<?xml version=""1.0""?><a>b</a>",1,)',
  ],
  'app.colls': [
    '(a,"{a,B}",n,d)',
    '(B,"{a,B}",n,d)',
    '(a,"{B,a}",n,d)',
    '(a,"{a,B}",N,d)',
    '(a,"{a,B}",n,D)',
    '(,,,)',
  ],
  'app.mods': [
    '("{abc,NULL}","{1.005,2}","2026-01-01T00:00:00.6","2026-01-01T00:00:00.66+00:00",01:02:03.5,01:02:03.5+01:00,101,1,PT1.5S,P1DT2H3M4S,a)',
    '(,,,,,,,,,,)',
    '({abcd},,,,,,,,,,)',
    '(,{1000},,,,,,,,,)',
    '(,,,,,,10,,,,)',
    '(,,,,,,,1010,,,)',
    '(,,,,,,,,,,abcd)',
    '(,,,,,,,,,,"a    ")',
    '("{""ab   ""}",,,,,,,,,,)',
  ],
  'app.times': [
    '("2026-01-01T00:00:00+00:00",2026-01-02,P1DT2H)',
    '("2026-07-01T12:00:00+02:00",infinity,P-1M)',
    '(infinity,,)',
  ],
  'app.gone': ['(1,2,c)', '(1,2)', '(1,b,2,c)', '(,,)'],
  'app.tbl': ['(1,abc)', '(,)', '(-5,)', '(1,abcd)', '(x,)'],
}

/** The types whose every field has an order. */
export const orderedComposites: readonly string[] = [
  'app.address',
  'app.place',
  'app.m',
  'app.amt',
  'app.c',
  'app.odd',
  'app.colls',
  'app.mods',
  'app.times',
  'app.gone',
  'app.tbl',
]

/** What the server makes of the texts of a type. */
export interface CompositeAnswers {
  readonly stored: readonly (
    { readonly text: string } | { readonly refused: string; readonly message: string }
  )[]
  // The server's order of every two that it takes, by their places among them, where the type has one.
  readonly order: readonly (readonly number[])[]
}

/** What the server makes of each text of a type, on a connection whose styles are the ones given. */
export async function compositeAnswers(
  client: Pick<Client, 'query'>,
  type: string,
  texts: readonly string[],
): Promise<CompositeAnswers> {
  const stored: CompositeAnswers['stored'][number][] = []
  for (const text of texts)
    stored.push(
      await client.query<{ text: string }>(`SELECT $1::${type}::text AS text`, [text]).then(
        ({ rows }) => ({ text: rows[0]!.text }),
        (error: { code: string; message: string }) => ({
          refused: error.code,
          message: error.message,
        }),
      ),
    )
  if (!orderedComposites.includes(type)) return { stored, order: [] }
  const taken = texts.filter((_, index) => 'text' in stored[index]!)
  const { rows } = await client.query<{ order: number }>(
    `SELECT CASE WHEN a.text::${type} = b.text::${type} THEN 0
                 WHEN a.text::${type} < b.text::${type} THEN -1 ELSE 1 END AS order
     FROM unnest($1::text[]) WITH ORDINALITY AS a(text, n)
     CROSS JOIN unnest($1::text[]) WITH ORDINALITY AS b(text, n) ORDER BY a.n, b.n`,
    [taken],
  )
  return {
    stored,
    order: taken.map((_, index) =>
      rows.slice(index * taken.length, (index + 1) * taken.length).map(({ order }) => order),
    ),
  }
}
