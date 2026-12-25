import type { Client } from 'pg'

// Domains over a type of each kind, with the texts their values are read from and what the server answers for
// each. The languages' suites hold the constructors of their generated code against it.

/** The types and the domains, each schema's domains after those they are over. */
export const domainFixture = `CREATE SCHEMA app;
CREATE TYPE app.ext;
CREATE FUNCTION app.ext_in(cstring) RETURNS app.ext IMMUTABLE STRICT LANGUAGE internal AS 'textin';
CREATE FUNCTION app.ext_out(app.ext) RETURNS cstring IMMUTABLE STRICT LANGUAGE internal AS 'textout';
CREATE TYPE app.ext (INPUT = app.ext_in, OUTPUT = app.ext_out, LIKE = text);
CREATE TYPE app.level AS ENUM ('low', 'mid', 'high');
CREATE TYPE app.pair AS (a int4, b text);
CREATE FUNCTION app.fine(text) RETURNS bool IMMUTABLE LANGUAGE plpgsql AS 'BEGIN RETURN $1 <> ''bad''; END';
CREATE DOMAIN app.email AS text CONSTRAINT base_ck CHECK (VALUE LIKE '%@%');
CREATE DOMAIN app.work_email AS app.email CONSTRAINT derived_ck CHECK (VALUE LIKE '%@corp.example');
CREATE DOMAIN app.lead_email AS app.work_email NOT NULL CONSTRAINT a_lead_ck CHECK (VALUE LIKE 'lead%');
CREATE DOMAIN app.username AS text;
CREATE DOMAIN app.given AS text NOT NULL;
CREATE DOMAIN app.given_again AS app.given;
CREATE DOMAIN app.code AS varchar(3);
CREATE DOMAIN app.sub_code AS app.code CHECK (length(VALUE) = 3);
CREATE DOMAIN app.padded AS char(4) CHECK (VALUE <> 'no');
CREATE DOMAIN app.amt AS numeric(5,2);
CREATE DOMAIN app.exact AS numeric(5,2) CHECK (VALUE = 1.24);
CREATE DOMAIN app.positive AS int4 CHECK (VALUE > 0);
CREATE DOMAIN app.ordered AS int4 CONSTRAINT b_first CHECK (VALUE > 10) CONSTRAINT a_second CHECK (VALUE > 20);
CREATE DOMAIN app.d1 AS int4 CONSTRAINT z_base CHECK (1/(VALUE-1) > -100);
CREATE DOMAIN app.d2 AS app.d1 CONSTRAINT a_derived CHECK (VALUE <> 1);
CREATE DOMAIN app.big AS int8 CHECK (VALUE <> 9007199254740993);
CREATE DOMAIN app.hi AS app.level CHECK (VALUE >= 'mid');
CREATE DOMAIN app.few AS int4[] CHECK (cardinality(VALUE) < 3);
CREATE DOMAIN app.codes AS varchar(3)[];
CREATE DOMAIN app.some_codes AS varchar(3)[] CHECK ('ab ' = ANY (VALUE));
CREATE DOMAIN app.span AS int4range CHECK (lower(VALUE) > 0);
CREATE DOMAIN app.place AS app.pair CHECK ((VALUE).a > 0);
CREATE DOMAIN app.doc AS jsonb CHECK (VALUE ? 'id');
CREATE DOMAIN app.label AS name CHECK (VALUE <> 'x');
CREATE DOMAIN app.plain_label AS name;
CREATE DOMAIN app.slug AS text COLLATE "C" CHECK (VALUE > 'a');
CREATE DOMAIN app.folded AS text CHECK (VALUE COLLATE "C" < 'b');
CREATE DOMAIN app.present AS text CHECK (VALUE IS NOT NULL);
CREATE DOMAIN app.present_last AS app.present NOT NULL;
CREATE DOMAIN app.filled AS text CHECK (coalesce(VALUE, 'x') <> 'x');
CREATE DOMAIN app.short AS text CONSTRAINT a_ck CHECK (length(VALUE) < 5) CONSTRAINT b_ck CHECK (VALUE <> 'é no');
CREATE DOMAIN app.short_last AS text CONSTRAINT a_ck CHECK (VALUE <> 'é no') CONSTRAINT b_ck CHECK (length(VALUE) < 3);
CREATE DOMAIN app.early AS timestamptz CHECK (extract(hour FROM VALUE) < 12);
CREATE DOMAIN app.early_last AS timestamptz CONSTRAINT a_ck CHECK (extract(hour FROM VALUE) < 12)
  CONSTRAINT b_ck CHECK (VALUE < '2030-01-01 00:00:00+00') CONSTRAINT c_ck CHECK (VALUE > '2000-01-01 00:00:00+00');
CREATE DOMAIN app.early_first AS app.early_last CHECK (extract(minute FROM VALUE) < 30);
CREATE DOMAIN app.finite AS timestamptz CONSTRAINT a_ck CHECK (VALUE <> 'infinity')
  CONSTRAINT b_ck CHECK (extract(hour FROM VALUE) < 12);
CREATE DOMAIN app.milli AS timestamptz(3);
CREATE DOMAIN app.planned AS varchar(3) CHECK (length(VALUE) > 1/0);
CREATE DOMAIN app.planned_count AS int4 CHECK (VALUE > 1/0);
CREATE DOMAIN app.count AS int4;
CREATE DOMAIN app.weight AS float4;
CREATE DOMAIN app.ratio AS float4 CHECK (VALUE <> 0.5 AND VALUE < 0.1::float4);
CREATE DOMAIN app.ref AS oid;
CREATE DOMAIN app.asked AS text CONSTRAINT a_ck CHECK (app.fine(VALUE)) CONSTRAINT b_ck CHECK (VALUE <> 'no');
CREATE DOMAIN app.only_asked AS text CHECK (app.fine(VALUE));
CREATE DOMAIN app.external AS app.ext;
CREATE DOMAIN app.external_checked AS app.ext CHECK (VALUE::text <> 'NO');
CREATE SCHEMA other;
CREATE DOMAIN other.email AS text CHECK (VALUE <> 'a@b.c');
CREATE DOMAIN other.near AS app.work_email CHECK (VALUE <> 'far@corp.example');
CREATE DOMAIN app.emails AS app.email[] CHECK (cardinality(VALUE) < 3);
`

const emails = [
  'a@b.c',
  'nope',
  'a@corp.example',
  'lead@corp.example',
  'far@corp.example',
  '',
  'é@',
]
const integers = ['-1', '0', '1', '2', '5', '15', '25']
const words = [
  '',
  'a',
  'ab',
  'ab ',
  'ab   ',
  'abc',
  'abcd',
  'é',
  'ééé',
  'éééé',
  'no',
  'x',
  'b',
  'B',
]

/** The texts of each domain, and the type beneath every domain it is over. */
export const domainCases = {
  'app.email': { bottom: 'text', texts: emails },
  'app.work_email': { bottom: 'text', texts: emails },
  'app.lead_email': { bottom: 'text', texts: emails },
  'app.username': { bottom: 'text', texts: words },
  'app.given': { bottom: 'text', texts: words },
  'app.given_again': { bottom: 'text', texts: words },
  'app.code': { bottom: 'varchar', texts: words },
  'app.sub_code': { bottom: 'varchar', texts: words },
  'app.padded': { bottom: 'bpchar', texts: words },
  'app.amt': {
    bottom: 'numeric',
    texts: ['1.005', '12345.6', '-999.99', '999.995', 'NaN', 'Infinity'],
  },
  'app.exact': { bottom: 'numeric', texts: ['1.2449', '1.24', '1.25', '1e9'] },
  'app.positive': { bottom: 'int4', texts: integers },
  'app.ordered': { bottom: 'int4', texts: integers },
  'app.d1': { bottom: 'int4', texts: integers },
  'app.d2': { bottom: 'int4', texts: integers },
  'app.big': { bottom: 'int8', texts: ['9007199254740992', '9007199254740993'] },
  'app.hi': { bottom: 'app.level', texts: ['low', 'mid', 'high'] },
  'app.few': {
    bottom: 'int4[]',
    texts: ['{}', '{1,2}', '{1,NULL,3}', '[3:4]={1,2}'],
  },
  'app.codes': { bottom: 'varchar[]', texts: ['{}', '{abc,"ab  ",NULL}', '{abcd}', '{é,ééé}'] },
  'app.some_codes': {
    bottom: 'varchar[]',
    texts: ['{}', '{"ab    ",abc}', '{abc}', '{"ab ",abcd}'],
  },
  'app.span': { bottom: 'int4range', texts: ['[1,5)', '(0,3]', '[0,5)', '(,5)', 'empty'] },
  'app.place': { bottom: 'app.pair', texts: ['(1,x)', '(0,x)', '(,x)', '(,)'] },
  'app.doc': { bottom: 'jsonb', texts: ['{"id": 1}', '{"no": 1}', '["id"]', '"id"', '3'] },
  'app.label': {
    bottom: 'name',
    texts: ['x', 'y', 'é', 'y'.repeat(63), 'y'.repeat(64), 'é'.repeat(40)],
  },
  'app.plain_label': { bottom: 'name', texts: ['x', 'é', 'y'.repeat(64)] },
  'app.slug': { bottom: 'text', texts: words },
  'app.folded': { bottom: 'text', texts: words },
  'app.present': { bottom: 'text', texts: words },
  'app.present_last': { bottom: 'text', texts: words },
  'app.filled': { bottom: 'text', texts: words },
  'app.short': { bottom: 'text', texts: ['abcd', 'abcde', 'é', 'éééé', 'ééééé', 'é no'] },
  'app.short_last': { bottom: 'text', texts: ['ab', 'abcde', 'é', 'ééé', 'é no'] },
  'app.early': {
    bottom: 'timestamptz',
    texts: ['2020-01-01T01:00:00Z', '2020-01-01T11:30:00Z', '2020-01-01T23:30:00Z'],
  },
  'app.early_last': {
    bottom: 'timestamptz',
    texts: ['2020-01-01T01:10:00Z', '2020-01-01T11:40:00Z', 'infinity', '-infinity'],
  },
  'app.early_first': {
    bottom: 'timestamptz',
    texts: ['2020-01-01T01:10:00Z', '2020-01-01T11:40:00Z', 'infinity', '-infinity'],
  },
  'app.finite': {
    bottom: 'timestamptz',
    texts: ['2020-01-01T01:10:00Z', '2020-01-01T11:40:00Z', 'infinity', '-infinity'],
  },
  'app.milli': { bottom: 'timestamptz', texts: ['2020-01-01T00:00:00.123456Z', 'infinity'] },
  'app.planned': { bottom: 'varchar', texts: ['abc', 'abcd'] },
  'app.planned_count': { bottom: 'int4', texts: ['1'] },
  'app.count': { bottom: 'int4', texts: integers },
  'app.weight': { bottom: 'float4', texts: ['0.1', '-0', 'NaN', 'Infinity'] },
  'app.ratio': { bottom: 'float4', texts: ['0.1', '0.5', '0.05', 'NaN'] },
  'app.ref': { bottom: 'oid', texts: ['1', '4294967295'] },
  'app.asked': { bottom: 'text', texts: ['ok', 'bad', 'no'] },
  'app.only_asked': { bottom: 'text', texts: ['ok', 'bad'] },
  'app.external': { bottom: 'app.ext', texts: ['ok', 'NO'] },
  'app.external_checked': { bottom: 'app.ext', texts: ['ok', 'NO'] },
  'other.email': { bottom: 'text', texts: emails },
  'other.near': { bottom: 'text', texts: emails },
} as const satisfies Record<string, { readonly bottom: string; readonly texts: readonly string[] }>
export type DomainName = keyof typeof domainCases
export const domainNames = Object.keys(domainCases) as DomainName[]

/** Numbers given for a value of a domain, some of them no value of the type beneath it. */
export const domainNumbers: readonly (readonly [
  name: DomainName,
  values: readonly (number | bigint)[],
])[] = [
  ['app.count', [5, -0, 3000000000, -2147483649, 1.5, NaN, Infinity]],
  ['app.positive', [5, 0, 3000000000, 1.5]],
  ['app.planned_count', [5, 3000000000, 1.5]],
  ['app.big', [5n, 9007199254740993n, 2n ** 63n]],
  ['app.weight', [0.1, 1e300, 1e-60, NaN, -Infinity]],
  ['app.ratio', [0.1, 0.05, 0.5, 1e300]],
  ['app.ref', [5, 4294967296, 1.5]],
]

/** The domains with a check that generation cannot translate, which have no constructor. */
export const untranslatedDomains: readonly DomainName[] = [
  'app.asked',
  'app.only_asked',
  'app.external_checked',
]
/** Those whose constructor gives the value itself, since it refuses none. */
export const directDomains: readonly DomainName[] = [
  'app.username',
  'app.given',
  'app.given_again',
  'app.external',
]

export interface DomainRefusal {
  readonly code: string
  readonly message: string
  readonly constraint: string | undefined
}
/** A refusal as the server's and a constructor's are compared: the server names the constraint of a violation alone. */
export const domainRefusal = ({ code, message, constraint }: DomainRefusal): DomainRefusal => ({
  code,
  message,
  constraint: code === '23514' ? constraint : undefined,
})
export type DomainAnswer = { readonly text: string | null } | DomainRefusal

/** What the server makes of a text, or a NULL, given for a parameter of a domain. */
export const domainAnswer = async (
  client: Pick<Client, 'query'>,
  name: DomainName,
  text: string | null,
): Promise<DomainAnswer> =>
  client
    .query<{ text: string | null }>({
      text: `SELECT $1::${name} AS text`,
      values: [text],
      types: { getTypeParser: () => (sent: string) => sent },
    })
    .then(({ rows }) => ({ text: rows[0]!.text }), domainRefusal)
