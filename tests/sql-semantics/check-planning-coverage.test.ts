import { describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { tableCheckPlanning } from '../../src/sql-semantics/catalog-checks.js'
import type { EvalExpression } from '../../src/sql-semantics/eval-expressions.js'

// Planning a CHECK must not lose an answer the binding has: wherever the binding is supported,
// what the server's planner makes of it is told, but for the forms listed with the reason the
// simplification gives. The CHECKs between them reach every kind of bound node a CHECK can hold.

const setup = `
CREATE TYPE mood AS ENUM ('sad', 'ok', 'happy');
CREATE TYPE pair AS (x int, y text);
CREATE TYPE floatrange AS RANGE (subtype = float8);
CREATE DOMAIN posint AS int CHECK (VALUE > 0);
CREATE DOMAIN shorts AS varchar(3)[];
CREATE TABLE parent (a int);
CREATE TABLE child () INHERITS (parent);
CREATE TABLE grandchild () INHERITS (child);
`

const columns = `i int, t text, v varchar(5), b bool, n numeric, f float8, d int[], ta text[],
  p pair, m mood, r int4range, fr floatrange, j jsonb, x xml, u uuid, c child, ip inet,
  mac macaddr, bt bit(4), tm time, ts timestamp, ds posint, sh shorts, rc refcursor,
  lsn pg_lsn, q tsquery, ac aclitem, bx box, ov oidvector, g grandchild`

const checks: Readonly<Record<string, string>> = {
  call: 'abs(i) > 0',
  logic: 'i > 0 AND (b OR NOT b)',
  null_test: 'i IS NOT NULL',
  boolean_test: '(i > 0) IS NOT FALSE',
  distinct: 'i IS DISTINCT FROM 1',
  nullif: 'nullif(i, 1) IS NULL',
  coalesce: 'coalesce(i, 0) > 0',
  minmax: 'greatest(i, 1) > 0',
  case_searched: 'CASE WHEN i > 0 THEN 1 ELSE 2 END > 0',
  case_simple: 'CASE i WHEN 1 THEN true ELSE false END',
  case_array: 'CASE d WHEN ta::int[] THEN true ELSE false END',
  membership: 'i IN (1, 2, i)',
  quantifier: 'i = ANY (d)',
  session_value: "i > 0 OR CURRENT_DATE > DATE '2000-01-01'",
  subscript: 'd[1] > 0',
  subscript_collate: 'width_bucket((ta)[1] COLLATE "C", ta) > 0',
  array_literal: "d <> '{1,2}'",
  array_constructor: 'ARRAY[i, 1] IS NOT NULL',
  array_to_text: "d::text <> ''",
  text_to_array: 't::int[] IS NOT NULL',
  text_to_array_collate: '(t::text[] COLLATE "C") < (t::text[] COLLATE "C")',
  varchar_to_array: 'v::int[] IS NOT NULL',
  array_io: 'd::text[] IS NOT NULL',
  array_function: 'd::int8[] IS NOT NULL',
  array_binary: 'ta::varchar[] IS NOT NULL',
  array_modifier: 'd::numeric(5,2)[] IS NOT NULL',
  array_typmod: 'ta::varchar(3)[] IS NOT NULL',
  array_domain: 'd::posint[] IS NOT NULL',
  array_domain_text: 'ta::posint[] IS NOT NULL',
  domain_column: 'ds > 0',
  domain_cast: 'i::posint > 0',
  domain_array: 'cardinality(sh) >= 0',
  row_compare: 'ROW(i, 1) < ROW(2, 3)',
  row: 'ROW(i, t) IS NOT NULL',
  row_collate: 'ROW(i, t COLLATE "C") IS NOT NULL',
  row_named: 'ROW(i, t)::pair = p',
  field: '(p).x > 0',
  field_of_row: '(ROW(i, t)).f1 > 0',
  field_of_named_row: '(ROW(i, t)::pair).x > 0',
  whole_row: 'cover IS NOT NULL',
  composite_text: "p::text <> ''",
  text_to_composite: 't::pair IS NOT NULL',
  composite_null: 'p IS DISTINCT FROM NULL::pair',
  row_conversion: 'c::parent IS NOT NULL',
  enum_text: 't::mood IS NOT NULL',
  enum_literal: "'ok'::mood < m",
  range_text: 't::int4range IS NOT NULL',
  multirange_text: 't::int4multirange IS NOT NULL',
  captured_range: "fr <@ '[1,5)'::floatrange",
  captured_constructor: 'floatrange(f, f + 1) IS NOT NULL',
  xml_concat: 'xmlconcat(x, x) IS NOT NULL',
  xml_document: 'x IS DOCUMENT',
  xml_parse: 'xmlparse(content t) IS NOT NULL',
  xml_serialize: "xmlserialize(content x AS text) <> ''",
  xml_cast: 't::xml IS NOT NULL',
  xml_text: "x::text <> ''",
  text_to_bool: 't::bool',
  text_to_int: 't::int > 0',
  text_to_numeric: 't::numeric > 0',
  text_to_float: 't::float8 > 0',
  text_to_json: 't::jsonb IS NOT NULL',
  text_to_uuid: 't::uuid IS NOT NULL',
  uuid_text: "u::text <> ''",
  text_to_inet: 't::inet IS NOT NULL',
  text_to_mac: 't::macaddr IS NOT NULL',
  mac_text: "mac::text <> ''",
  text_to_bit: 't::bit(3) IS NOT NULL',
  bit_text: "bt::text <> ''",
  text_to_time: 't::time IS NOT NULL',
  time_text: "tm::text <> ''",
  text_to_interval: 't::interval IS NOT NULL',
  interval_literal: "interval '1 day' > interval '1 hour' AND i > 0",
  text_to_date: 't::date IS NOT NULL',
  text_to_timestamp: 't::timestamp IS NOT NULL',
  text_to_timestamptz: 't::timestamptz IS NOT NULL',
  text_to_bytea: 't::bytea IS NOT NULL',
  text_to_point: 't::point IS NOT NULL',
  text_to_vector: 't::int2vector IS NOT NULL',
  text_to_oid: 't::oid IS NOT NULL',
  text_to_money: 't::money IS NOT NULL',
  text_to_tsvector: 't::tsvector IS NOT NULL',
  refcursor_text: "rc::text <> ''",
  text_refcursor: 't::refcursor IS NOT NULL',
  io_text: "i::text <> ''",
  constant_folded: 'cardinality(ARRAY[hash_array(ARRAY[hashfloat8(1::float8)])]) = 1',
  scalar_logic: 'coalesce(b AND i > 0, true)',
  interval_modifier: "'1 day'::interval(2) > interval '1 hour' AND i > 0",
  range_array_constant: 'cardinality(\'{"[1,2)"}\'::floatrange[]) = 1 AND i > 0',
  row_equal: "ROW(i, t) = ROW(1, 'x')",
  row_distinct: "ROW(i, t) IS DISTINCT FROM ROW(1, 'x')",
  text_to_line: 't::line IS NOT NULL',
  text_to_lseg: 't::lseg IS NOT NULL',
  text_to_box: 't::box IS NOT NULL',
  text_to_path: 't::path IS NOT NULL',
  text_to_polygon: 't::polygon IS NOT NULL',
  text_to_circle: 't::circle IS NOT NULL',
  text_to_tsquery: 't::tsquery IS NOT NULL',
  text_to_aclitem: 't::aclitem IS NOT NULL',
  text_to_xid: 't::xid IS NOT NULL',
  text_to_xid8: 't::xid8 IS NOT NULL',
  text_to_cid: 't::cid IS NOT NULL',
  text_to_tid: 't::tid IS NOT NULL',
  text_to_pg_lsn: 't::pg_lsn IS NOT NULL',
  text_to_snapshot: 't::pg_snapshot IS NOT NULL',
  // The pass converts the innermost row to the outermost type directly.
  nested_conversion: '(g::child::parent) IS NOT NULL',
  // Expanding the SQL body of quote_literal binds its parameter as an enum of the deployment.
  body_over_deployment_type: 'quote_literal(m) IS NOT NULL',
}

// The forms of the CHECKs above whose planning is not told, with the reason the simplification
// gives.
const undecided: Readonly<Record<string, string>> = {}

// Forms the binding supports whose planning is not told, each with the reason.
const untold: Readonly<Record<string, { readonly sql: string; readonly detail: string }>> = {}

// The kinds of bound node no CHECK of this table reaches, with why.
const unreached: Readonly<Partial<Record<EvalExpression['kind'], string>>> = {
  sublink: 'PostgreSQL refuses a subquery in a CHECK',
  uncertain: "the binder's refusal, no node of PostgreSQL's",
  'range-constant': 'read from a stored range a container constant holds, not from a CHECK here',
  'multirange-constant':
    'read from a stored multirange a container constant holds, not from a CHECK here',
  'interval-literal': 'the binder writes the interval literals of these CHECKs as constants',
  'input-null-test': 'built for a column of a type the binder reads no value of',
  'routine-settings':
    "built for a kept call of a SQL function with SET clauses, no node of the binder's",
  'caller-settings':
    "built for a kept call of a SQL function with SET clauses, no node of the binder's",
}

// Every kind of bound node, so that a kind added without a CHECK here fails to compile.
const kinds: Readonly<Record<EvalExpression['kind'], true>> = {
  'session-value': true,
  'range-constant': true,
  'multirange-constant': true,
  'xml-constructor': true,
  'xml-operation': true,
  'text-to-composite': true,
  'composite-to-text': true,
  'composite-field': true,
  'composite-coerce': true,
  'composite-null': true,
  'composite-constructor': true,
  'captured-range-call': true,
  check: true,
  'routine-settings': true,
  'caller-settings': true,
  input: true,
  certain: true,
  uncertain: true,
  'domain-cast': true,
  'text-to-enum': true,
  'text-to-boolean': true,
  'boolean-logic': true,
  'array-quantifier': true,
  membership: true,
  'null-test': true,
  distinct: true,
  'input-null-test': true,
  nullif: true,
  coalesce: true,
  'array-subscript': true,
  'array-text-literal': true,
  'array-to-text': true,
  'text-to-array': true,
  'array-io-coerce': true,
  'array-coerce': true,
  'array-domain-coerce': true,
  'array-typmod': true,
  'array-constructor': true,
  'row-compare': true,
  minmax: true,
  'text-to-network': true,
  'text-to-mac': true,
  'refcursor-text-coercion': true,
  'mac-to-text': true,
  'io-to-text': true,
  'text-to-float': true,
  'text-to-integer': true,
  'text-to-numeric': true,
  'text-to-point': true,
  'text-to-line': true,
  'text-to-lseg': true,
  'text-to-money': true,
  'text-to-tsvector': true,
  'text-to-tsquery': true,
  'text-to-aclitem': true,
  'text-to-xid': true,
  'text-to-cid': true,
  'text-to-pg_lsn': true,
  'text-to-tid': true,
  'text-to-xid8': true,
  'text-to-snapshot': true,
  'text-to-json': true,
  'text-to-oid': true,
  'text-to-polygon': true,
  'text-to-path': true,
  'text-to-vector': true,
  'text-to-range': true,
  'text-to-multirange': true,
  'text-to-circle': true,
  'text-to-box': true,
  'text-to-uuid': true,
  'text-to-bytea': true,
  'uuid-to-text': true,
  'bit-to-text': true,
  'text-to-bit': true,
  'text-to-clock': true,
  'text-to-interval': true,
  'interval-literal': true,
  'clock-to-text': true,
  'text-to-date': true,
  'text-to-timestamp': true,
  'text-to-timestamptz': true,
  case: true,
  sublink: true,
  call: true,
}

// The kinds of bound value node in a tree, its templates included.
function boundKinds(node: unknown, found: Set<string>): Set<string> {
  if (node === null || typeof node !== 'object') return found
  if (Array.isArray(node)) {
    for (const item of node) boundKinds(item, found)
    return found
  }
  const kind = (node as { kind?: unknown }).kind
  if (typeof kind === 'string' && kind in kinds) found.add(kind)
  for (const value of Object.values(node)) boundKinds(value, found)
  return found
}

const unsupported = (node: unknown): boolean =>
  node !== null &&
  typeof node === 'object' &&
  ((node as { kind?: unknown }).kind === 'uncertain' || Object.values(node).some(unsupported))

describe('planning a CHECK', () => {
  it('tells what the server runs wherever the binding is supported', async () => {
    const pg = await PGlite.create()
    try {
      await pg.exec(setup)
      await pg.exec(
        `CREATE TABLE cover (${columns}, ${Object.entries(checks)
          .map(([name, sql]) => `CONSTRAINT "${name}" CHECK (${sql})`)
          .join(', ')})`,
      )
      const catalog = await snapshotCatalog(pg)
      const table = catalog.tables.find((item) => item.name === 'cover')!
      const lost: Record<string, string> = {}
      const reached = new Set<string>()
      for (const [name, sql] of Object.entries(checks))
        for (const origin of ['source', 'stored'] as const) {
          const constraint = table.constraints.find((item) => item.name === name)!
          const planning = tableCheckPlanning(
            table,
            constraint,
            catalog.enums,
            catalog.domains,
            origin,
            catalog.rangeTypes,
            catalog.compositeTypeGraph,
            origin === 'source' ? `CHECK (${sql})` : undefined,
          )!
          boundKinds(planning.bound, reached)
          if (unsupported(planning.bound)) continue
          if (planning.planned.kind === 'undecided')
            lost[`${name} ${origin}`] = planning.planned.detail
        }
      expect(lost).toEqual(
        Object.fromEntries(
          Object.entries(undecided).flatMap(([name, detail]) =>
            ['source', 'stored'].map((origin) => [`${name} ${origin}`, detail]),
          ),
        ),
      )
      expect(
        Object.keys(kinds)
          .filter((kind) => !reached.has(kind) && !(kind in unreached))
          .sort(),
      ).toEqual([])
      if (Object.keys(untold).length === 0) return
      await pg.exec(
        `CREATE TABLE untold (${columns}, ${Object.entries(untold)
          .map(([name, form]) => `CONSTRAINT "${name}" CHECK (${form.sql})`)
          .join(', ')})`,
      )
      const untoldTable = (await snapshotCatalog(pg)).tables.find((item) => item.name === 'untold')!
      for (const [name, form] of Object.entries(untold)) {
        const planning = tableCheckPlanning(
          untoldTable,
          untoldTable.constraints.find((item) => item.name === name)!,
          catalog.enums,
          catalog.domains,
          'source',
          catalog.rangeTypes,
          catalog.compositeTypeGraph,
          `CHECK (${form.sql})`,
        )!
        expect(unsupported(planning.bound), name).toBe(false)
        expect(planning.planned, name).toEqual({
          kind: 'undecided',
          reason: 'unsupported',
          detail: form.detail,
        })
      }
    } finally {
      await pg.close()
    }
  }, 120_000)
})
