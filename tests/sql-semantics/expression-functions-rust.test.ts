import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../../src/project-runtime.js'
import { servePglite } from '../support/pglite-server.js'
import { writeRustCrate } from '../support/rust-crate.js'
import { pgliteSettings, rustSettings } from '../support/expression-settings.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'

// Every expression is generated twice: as an expression function, and as a query tokio-postgres
// runs on the server with the same Rust values. Each parameter is made by the server, casting the
// case's text to the parameter's type and reading it into the field's Rust type, unless the case
// writes the Rust value itself; so both sides send identical bytes and read the value into the
// same Rust type.
const schema = `CREATE DOMAIN positive AS integer CHECK (VALUE > 0);
CREATE TYPE pair AS (left_side integer, right_side text);
CREATE TYPE tagged AS (code varchar(3), n integer);
CREATE TYPE mood AS ENUM ('calm', 'loud');
CREATE DOMAIN calm_mood AS mood CHECK (VALUE = 'calm');
CREATE TYPE moody AS (m mood, n integer);
CREATE TYPE located AS (at point, ring circle);
CREATE TYPE flagged AS (f bit(3), v varbit(2));
CREATE TYPE floatrange AS RANGE (subtype = float8);
CREATE TYPE moodrange AS RANGE (subtype = mood);
CREATE DOMAIN positive_float AS float8 CHECK (VALUE > 0);
CREATE TYPE positiverange AS RANGE (subtype = positive_float);
CREATE DOMAIN short_text AS text CHECK (length(VALUE) < 4);
CREATE TYPE nest AS (p pair, items integer[], span int4range, tags short_text[]);
CREATE DOMAIN xml_doc AS xml;
CREATE DOMAIN unplannable AS text CHECK (length(VALUE) > 1 / 0);
CREATE DOMAIN doc AS tsvector;
CREATE TYPE searchable AS (v tsvector, q tsquery);
`
const expressions: Record<string, string> = {
  Discounted: '@price::numeric * (1 - @rate::numeric)',
  Rounded: 'round(@amount::numeric, @places::integer)',
  Sum: '@a::integer + @b::integer',
  Small: '@a::smallint * @b::smallint',
  Wide: '@a::bigint * @b::bigint',
  Quotient: '@a::integer / @b::integer',
  Ratio: '@a::double precision / @b::double precision',
  Single: '@a::real * 2',
  Inferred: '@a + 1',
  Positive: '@n::integer > 0',
  Both: '@a::boolean AND @b::boolean',
  Greeting: "'hello, ' || @name::text",
  Short: '@name::varchar(3)',
  Padded: '@code::char(3)',
  Named: '@name::name',
  Letter: '@letter::"char"',
  Length: 'length(@name::text)',
  Upper: 'upper(@name::text)',
  Ordered: '@a::text < @b::text',
  Parsed: '@text::text::integer',
  Checked: '@n::positive',
  Later: '@day::date + @days::integer',
  Clock: "@at::time + interval '90 minutes'",
  Zoned: "@at::timetz + interval '1 hour'",
  Stamp: "@at::timestamp + interval '1 hour'",
  Instant: '@at::timestamptz',
  Doubled: '@span::interval * 2',
  Same: '@id::uuid = @other::uuid',
  Document: '@doc::json',
  Field: "@doc::jsonb -> 'a'",
  Merged: '@doc::jsonb || @more::jsonb',
  // Failures raised inside the jsonpath executor and inside the setter of a jsonb path.
  Queried: 'jsonb_path_query_first(@doc::jsonb, @path::jsonpath)',
  Replaced: "jsonb_set(@doc::jsonb, '{a,b}', @v::jsonb)",
  Path: '@path::jsonpath',
  // Values tokio-postgres sends as their text, which the server converts before the input reads.
  Markup: '@doc::xml',
  // Text search values are sent in binary, alone and inside arrays, records and domains.
  Vector: '@v::tsvector',
  Searched: '@q::tsquery',
  Vectors: '@vs::tsvector[]',
  VectorDoc: '@d::doc',
  Search: '@s::searchable',
  QueryList: '@qs::tsquery[]',
  Hit: '@v::tsvector @@ @q::tsquery',
  Granted: '@a::aclitem = @a::aclitem',
  Matched: '@doc::jsonb @? @path::jsonpath',
  Bytes: 'length(@data::bytea)',
  Echoed: '@data::bytea',
  Identified: '@id::oid',
  Coalesced: 'coalesce(@a::integer, @b::integer, 0)',
  Picked: "CASE WHEN @n::integer > 0 THEN 'positive' ELSE 'other' END",
  Positional: '$1::integer - $2::integer',
  Member: '@n::integer IN (VALUES (1), (2), (@m::integer))',
  Existing: 'EXISTS (SELECT 1 WHERE @n::integer > 0)',
  Scalar: '(SELECT x * @n::integer FROM (VALUES (1), (2)) v(x) WHERE x > @m::integer)',
  Bounded: '@n::integer > ALL (VALUES (@a::integer), (@b::integer))',
  Gathered: 'ARRAY(SELECT x FROM (VALUES (@a::integer), (@b::integer)) v(x) WHERE x IS NOT NULL)',
  Listed: 'array[@a::integer, @b::integer]',
  Flat: 'array[[@a::integer, 2], [3, 4]]',
  Grid: 'array[[@a::integer, 2], [3, 4]]',
  Either: '@items::integer[]',
  Appended: '@items::integer[] || @item::integer',
  Counted: 'cardinality(@items::integer[])',
  Picked3: '(@words::text[])[3]',
  Unpaired: '(@p::pair).left_side + 1',
  Echoed2: '@p::pair',
  Coded: '(@t::tagged).code',
  Ranged: '@n::integer IN (SELECT generate_series(1, @m::integer))',
  Doubles: 'ARRAY(SELECT x * 2 FROM unnest(@items::integer[]) x WHERE x IS NOT NULL)',
  Totaled: '(SELECT sum(x) FROM unnest(@items::integer[]) x)',
  // Rows that tie under ORDER BY yet differ take the evaluator's order, which keeps them as read.
  Sorted: 'ARRAY(SELECT x FROM unnest(@items::integer[]) x ORDER BY x % 2)',
  Distinct: 'ARRAY(SELECT DISTINCT x FROM unnest(@items::integer[]) x ORDER BY x DESC)',
  // A UNION leaves its rows' order to the plan, and an expression function takes the evaluator's.
  United: '@n::integer IN (SELECT x FROM unnest(@items::integer[]) x UNION SELECT 0)',
  // A set-returning output no sort key names is expanded only for the sorted rows reached.
  Expanded:
    '(SELECT generate_series(1, 10 / x) FROM unnest(@items::integer[]) x ORDER BY x DESC LIMIT 1)',
  // DISTINCT over a constant keeps the first row, by the plan that stops there.
  Once: 'ARRAY(SELECT DISTINCT 1 FROM unnest(@items::integer[]) x WHERE 10 / x > 0)',
  // A WHERE equality that may leave the sort without keys.
  Pinned:
    '(SELECT 10 / x FROM unnest(@items::integer[]) x WHERE 10 / x > 0 AND x = 1 ORDER BY x LIMIT 1)',
  // DISTINCT a WHERE equality may make one row: a LIMIT 1 or a hash of every row, as cost picks.
  Equated: 'ARRAY(SELECT DISTINCT x FROM unnest(@items::integer[]) x WHERE 10 / x > 0 AND x = 1)',
  // A membership test the server may hash reads every row, as the evaluator's choice does; ALL
  // stops at the first row that decides it.
  Hashed: '@n::integer = ANY (SELECT 10 / x FROM unnest(@items::integer[]) x)',
  Excluded: '@n::integer NOT IN (SELECT 10 / x FROM unnest(@items::integer[]) x)',
  Unequal: '@n::integer <> ALL (SELECT 10 / x FROM unnest(@items::integer[]) x)',
  Spanned: 'array_length(@days::date[], 1)',
  Built: 'ROW(@n::integer, @name::text)::pair',
  // A parameter is no constant to the planner, so it computes the parts an argument would have
  // decided are never reached, and fails there whatever the arguments.
  Guarded: 'CASE WHEN @n::integer > 0 THEN 1 ELSE 1 / 0 END',
  Fallback: 'coalesce(@a::integer, 1 / 0)',
  // The server reads every parameter when it binds the statement, before it plans or runs it.
  Unread: 'CASE WHEN true THEN 1 ELSE @n::positive END',
  Unplanned: 'CASE WHEN @n::positive > 0 THEN 1 ELSE 1 / 0 END',
  // The planner computes a constant the database's collation decides, though a closed guard it
  // does not fold leaves the constant unread.
  Collated: "CASE WHEN ROW(1, 2) < ROW(1, 3) THEN @n::integer ELSE 1 / ('a' < 'B')::int END",
  // Boolean values the planner changes, sent as bytes: over literals the parser computes, and a
  // searched CASE, which binds otherwise as an operand of the rendering than as a root.
  FoldedWhen: 'CASE WHEN @n::integer > 0 THEN @m::integer = 1 + 1 END',
  LeapOr: "@day::date = '2024-02-29' OR false",
  PairAnd: "@items::integer[] = '{1,2}' AND true",
  AboveAnd: "@n::positive > '1' AND true",
  // A boolean the parser computes from a literal is a constant the planner reads.
  Truthy: "@a::boolean = 'true'",
  // An enum is received and sent as its label's text, which its labels give in their order.
  Label: '@mood::mood',
  Louder: "@mood::mood > 'calm'",
  Spelled: '@mood::mood::text',
  Moods: '@moods::mood[]',
  Calmed: "'calm' = ANY (@moods::mood[])",
  Kept: '@m::calm_mood',
  Moody: '(@r::moody).m',
  Whole: '@r::moody',
  // Geometric values are received as their float8 coordinates, which each receive function checks
  // as the server does, refusing a circle of a negative radius, which only the server makes.
  Spot: '@p::point',
  Moved: "@p::point + point '(1,1)'",
  Liner: '@l::line',
  Seg: '@s::lseg',
  Boxed: '@b::box',
  Traced: '@p::path',
  Shape: '@p::polygon',
  Ring: '@c::circle',
  Area: 'area(@b::box)',
  Spots: '@ps::point[]',
  Placed: '(@r::located).ring',
  // Scalars received as their fixed binary forms; a bit string's length is checked against a
  // record column's modifier, as bit_recv and varbit_recv check it.
  Priced: '@amount::money * 2',
  Bitted: "@b::varbit || B'1'",
  Flags: '@r::flagged',
  Logged: '@lsn::pg_lsn + 16',
  Located: '@t::tid',
  Transaction: '@x::xid',
  Command: '@c::cid',
  Full: '@x::xid8',
  Hardware: '@m::macaddr',
  Wide8: '@m::macaddr8',
  Host: '@a::inet',
  Network: '@a::cidr',
  Relation: '@r::regclass',
  Typed: '@r::regtype',
  Snap: '@s::pg_snapshot',
  // A range's bounds are received with the subtype's receive function and made into a range as
  // make_range makes one, canonical and in order; a multirange's members are received as ranges.
  Span: '@r::int4range',
  Holds: '@r::int4range @> @n::integer',
  Days: '@r::daterange',
  Amounts: '@r::numrange',
  Floats: '@r::floatrange',
  MoodSpan: '@r::moodrange',
  PositiveSpan: '@r::positiverange',
  Multi: '@m::int4multirange',
  // A multirange a schema declares, which postgres-types describes by its subtype.
  FloatMulti: '@fm::floatmultirange',
  Spans: '@rs::int4range[]',
  // An element of a domain is received as the domain's base type and then checked, each in turn.
  Positives: '@items::positive[]',
  Shorts: '@items::short_text[]',
  Pairs: '@ps::pair[]',
  Nested: '@n::nest',
  NestedSpan: '(@n::nest).span',
  // A refcursor is sent by textsend, which takes it as the text it is.
  Cursor: '@c::refcursor',
  Named2: '@t::text::refcursor',
  // A value tokio-postgres writes as its text is written so inside an array or a domain too, all
  // sent in binary, which the type's receive function reads: xml_recv reads XML's text, and
  // jsonpath_recv a path's behind its version byte.
  Docs: '@d::xml[]',
  Doc: '@d::xml_doc',
  Paths: '@p::jsonpath[]',
  Keys: '@v::int2vector',
  TypeIds: '@v::oidvector',
  Txids: '@s::txid_snapshot[]',
  Relations: '@r::regclass[]',
  // domain_recv plans the domain's checks before the base type's receive function reads a byte,
  // so a check whose planning fails fails every value, NULL and bytes textrecv refuses included,
  // and each element of an array, but no array without one.
  Unplannable: '@t::unplannable',
  Unplannables: '@t::unplannable[]',
  // Each parameter is read in turn, the second's domain planned once the first is read.
  UnplannableSecond: '@a::text || @t::unplannable',
}
// The array dimensions an entry declares beside its name, for its parameters and its value.
const declarations: Record<string, readonly string[]> = {
  Grid: ['value 2'],
  Either: ['@items [1, 2]', 'value [1, 2]'],
}
const source = (command: string) =>
  Object.entries(expressions)
    .map(
      ([name, expression]) =>
        `-- name: ${name}${command}\n${(declarations[name] ?? []).map((line) => `-- dimensions: ${line}\n`).join('')}SELECT ${expression} AS value;`,
    )
    .join('\n')

// A parameter as the server casts it from text, or as Rust source when the server would refuse
// the cast, such as a domain value its CHECK rejects.
type Parameter = string | null | { rust: string }
// The queries whose values are, or hold, values of no equality: geometric types, tsquery,
// xml and json.
const unequal: ReadonlySet<string> = new Set([
  'Shorts',
  'Unplannables',
  'Spans',
  'Pairs',
  'Path',
  'Paths',
  'Txids',
  'Relations',
  'Relation',
  'Typed',
  'Snap',
  'Cursor',
  'Named2',
  'Document',
  'Markup',
  'Docs',
  'Doc',
  'Searched',
  'Search',
  'QueryList',
  'Spot',
  'Moved',
  'Liner',
  'Seg',
  'Boxed',
  'Traced',
  'Shape',
  'Ring',
  'Spots',
  'Placed',
])
// The queries whose compared values carry the server's encoding, which a value read has of its client.
const encoded: ReadonlySet<string> = new Set(['Vector', 'Vectors', 'VectorDoc', 'Nested'])
const cases: [string, Parameter[]][] = [
  ['Discounted', ['100', '0.15']],
  ['Discounted', ['19.99', null]],
  ['Rounded', ['2.675', '2']],
  ['Rounded', ['NaN', '0']],
  ['Rounded', ['-Infinity', '0']],
  ['Sum', ['2', '40']],
  ['Sum', ['2147483647', '1']],
  ['Small', ['200', '200']],
  ['Wide', ['3037000500', '3037000500']],
  ['Quotient', ['7', '2']],
  ['Quotient', ['7', '0']],
  ['Quotient', ['-2147483648', '-1']],
  ['Ratio', ['1', '3']],
  ['Ratio', ['1', '0']],
  ['Single', ['1.5']],
  ['Single', ['3e38']],
  ['Inferred', ['41']],
  ['Positive', ['3']],
  ['Positive', ['-3']],
  ['Positive', [null]],
  ['Both', ['t', null]],
  ['Both', ['f', null]],
  ['Greeting', ['world']],
  ['Greeting', [{ rust: 'Some("nul\\0byte".to_owned())' }]],
  ['Short', ['abcdef']],
  ['Padded', ['ab']],
  ['Named', ['relation']],
  ['Named', ['x'.repeat(63)]],
  ['Named', [{ rust: `Some("${'x'.repeat(64)}".to_owned())` }]],
  ['Named', [{ rust: 'Some("nul\\0byte".to_owned())' }]],
  ['Letter', ['q']],
  ['Length', ['héllo']],
  ['Parsed', [' 42 ']],
  ['Parsed', ['forty-two']],
  ['Parsed', ['99999999999']],
  ['Checked', ['5']],
  ['Checked', [{ rust: 'Some(decoded(Type::INT4, &(-5i32).to_be_bytes()))' }]],
  ['Later', ['2024-02-28', '2']],
  ['Later', ['infinity', '2']],
  ['Clock', ['23:00:00']],
  ['Zoned', ['10:00:00+02']],
  ['Stamp', ['2000-01-01 00:00:00']],
  ['Instant', ['2024-06-01 12:00:00+00']],
  ['Doubled', ['1 mon 2 days 00:00:03']],
  ['Same', ['6f1c2c3e-8c4b-4b55-9f37-3f1d2c3b4a59', '6F1C2C3E-8C4B-4B55-9F37-3F1D2C3B4A59']],
  ['Document', ['{"b": 1,  "a": [true]}']],
  ['Field', ['{"a": [1, 2]}']],
  ['Merged', ['{"a": 1}', '{"b": 2}']],
  ['Queried', ['{"a": 1}', '$.a']],
  ['Queried', ['{"a": 1}', '$.a / 0']],
  ['Queried', ['{"a": "x"}', '$.a.datetime()']],
  ['Queried', ['[1, 2]', 'strict $[5]']],
  ['Queried', ['{"a": 1}', '$.a + "x"']],
  ['Replaced', ['{"a": {"b": 1}}', '2']],
  ['Replaced', ['1', '2']],
  ['Path', ['$.a[*] ? (@ > 1)']],
  ['Matched', ['{"a": [1, 2]}', '$.a[*] ? (@ > 1)']],
  ['Markup', ['<a>héllo</a>']],
  ['Markup', ['<?xml version="1.0"?><a>héllo</a>']],
  ['Vector', ['a héllo']],
  ['Searched', ['a & héllo']],
  ['Vectors', ['{"b a:2",NULL}']],
  ['VectorDoc', ['y x']],
  ['Search', ['("c:3A","c & !d")']],
  ['QueryList', ['{"a | b","x <-> y"}']],
  ['Hit', ['fat cat', 'cat']],
  ['Hit', ['fat cat', 'dog']],
  ['Granted', [{ rust: 'Some(db::pgsid::Aclitem::from_text(&settings, "=r/\\0postgres"))' }]],
  ['Bytes', ['\\x010203']],
  ['Echoed', ['\\x00ff']],
  ['Identified', ['4294967295']],
  ['Coalesced', [null, null]],
  ['Coalesced', [null, '7']],
  ['Picked', ['1']],
  ['Picked', [null]],
  ['Positional', ['5', '7']],
  ['Member', ['2', '5']],
  ['Member', ['5', null]],
  ['Existing', ['1']],
  ['Existing', [null]],
  ['Scalar', ['3', '1']],
  ['Scalar', ['3', '0']],
  ['Scalar', ['3', '5']],
  ['Scalar', ['2147483647', '1']],
  ['Bounded', ['3', '1', '2']],
  ['Bounded', ['2', '1', null]],
  ['Gathered', ['1', null]],
  ['Gathered', [null, null]],
  ['Listed', ['1', '2']],
  ['Listed', ['1', null]],
  ['Flat', ['1']],
  ['Grid', ['1']],
  ['Either', ['{1,2}']],
  ['Either', ['{{1},{2}}']],
  ['Appended', ['{1,2}', '3']],
  ['Appended', ['{}', '3']],
  ['Appended', [null, '3']],
  ['Counted', ['{1,NULL,3}']],
  ['Picked3', ['{a,NULL,héllo}']],
  ['Picked3', [{ rust: 'received(&[Some("a"), Some("b\\0")])' }]],
  ['Unpaired', ['(1,one)']],
  ['Unpaired', ['(,one)']],
  ['Unpaired', [null]],
  ['Echoed2', ['(5,"a b")']],
  [
    'Echoed2',
    [
      {
        rust: 'record("pair", vec![("left_side", Type::INT4, Some(&[0, 0, 0, 5])), ("right_side", Type::TEXT, Some(b"a\\0b"))])',
      },
    ],
  ],
  ['Coded', ['(abc,1)']],
  ['Ranged', ['3', '5']],
  ['Ranged', ['7', '5']],
  ['Ranged', ['3', null]],
  ['Doubles', ['{1,NULL,3}']],
  ['Doubles', ['{}']],
  ['Totaled', ['{1,NULL,3}']],
  ['Totaled', ['{}']],
  ['Sorted', ['{3,1,2,4}']],
  ['Distinct', ['{2,NULL,1,2,NULL}']],
  ['United', ['2', '{3,2,2}']],
  ['United', ['5', '{1,NULL}']],
  ['Expanded', ['{1,0}']],
  ['Once', ['{1,0}']],
  ['Pinned', ['{3,1}']],
  ['Hashed', ['5', '{2,1}']],
  ['Hashed', ['5', '{2,0}']],
  ['Hashed', ['10', '{2,1}']],
  ['Hashed', ['3', '{2,0}']],
  ['Hashed', ['3', '{2,NULL}']],
  ['Excluded', ['5', '{2,0}']],
  ['Excluded', ['3', '{2,NULL}']],
  ['Unequal', ['5', '{2,0}']],
  [
    'Coded',
    [
      {
        rust: 'record("tagged", vec![("code", Type::VARCHAR, Some(b"abcd")), ("n", Type::INT4, Some(&[0, 0, 0, 1]))])',
      },
    ],
  ],
  ['Spanned', ['{2024-01-01,infinity}']],
  ['Built', ['1', 'one']],
  ['Built', [null, 'one']],
  ['Guarded', ['1']],
  ['Fallback', ['5']],
  ['Unread', ['5']],
  ['Unread', [{ rust: 'Some(decoded(Type::INT4, &(-5i32).to_be_bytes()))' }]],
  ['Unplanned', ['5']],
  ['Pinned', ['{1,0}']],
  ['Equated', ['{1,0}']],
  ['Unplanned', [{ rust: 'Some(decoded(Type::INT4, &(-5i32).to_be_bytes()))' }]],
  ['FoldedWhen', ['1', '2']],
  ['FoldedWhen', ['1', '3']],
  ['FoldedWhen', ['-1', '2']],
  ['LeapOr', ['2024-02-29']],
  ['LeapOr', ['2024-03-01']],
  ['PairAnd', ['{1,2}']],
  ['PairAnd', ['{1,NULL}']],
  ['AboveAnd', ['2']],
  ['AboveAnd', [{ rust: 'Some(decoded(Type::INT4, &(-1i32).to_be_bytes()))' }]],
  ['Truthy', ['t']],
  ['Truthy', ['f']],
  ['Truthy', [null]],
  ['Label', ['calm']],
  ['Label', ['loud']],
  ['Label', [null]],
  ['Louder', ['loud']],
  ['Louder', ['calm']],
  ['Spelled', ['loud']],
  ['Moods', ['{loud,NULL,calm}']],
  ['Moods', ['{}']],
  ['Calmed', ['{loud,calm}']],
  ['Calmed', ['{loud,NULL}']],
  ['Kept', ['calm']],
  ['Moody', ['(loud,1)']],
  ['Moody', ['(,1)']],
  ['Whole', ['(calm,2)']],
  ['Spot', ['(1.5,-2)']],
  ['Moved', ['(1,2)']],
  ['Liner', ['{1,2,3}']],
  ['Seg', ['[(0,0),(1,1)]']],
  ['Boxed', ['(2,2),(0,0)']],
  [
    'Boxed',
    [
      {
        rust: 'Some(::pgsid::Box::new(::pgsid::Point::new(0.0, 3.0), ::pgsid::Point::new(2.0, 1.0)))',
      },
    ],
  ],
  ['Traced', ['[(0,0),(1,1)]']],
  ['Traced', ['((0,0),(1,1),(1,0))']],
  ['Shape', ['((0,0),(1,1),(1,0))']],
  ['Ring', ['<(0,0),2>']],
  [
    'Ring',
    [
      {
        rust: 'Some(::pgsid::unwrap::circle(::pgsid::evaluator::checkruntime::CirclePayload { x: 0, y: 0, radius: -4616189618054758400, wire_known: true }))',
      },
    ],
  ],
  ['Area', ['(2,2),(0,0)']],
  ['Spots', ['{"(1,2)",NULL}']],
  ['Placed', ['("(1,2)","<(0,0),1>")']],
  ['Priced', ['12.34']],
  ['Priced', ['-92233720368547758.08']],
  ['Bitted', ['101']],
  ['Flags', ['(101,11)']],
  [
    'Flags',
    [
      {
        rust: 'record("flagged", vec![("f", Type::BIT, Some(&[0, 0, 0, 2, 0x80])), ("v", Type::VARBIT, None)])',
      },
    ],
  ],
  [
    'Flags',
    [
      {
        rust: 'record("flagged", vec![("f", Type::BIT, None), ("v", Type::VARBIT, Some(&[0, 0, 0, 3, 0xa0]))])',
      },
    ],
  ],
  ['Logged', ['16/B374D848']],
  ['Located', ['(1,7)']],
  ['Transaction', ['4294967295']],
  ['Command', ['42']],
  ['Full', ['18446744073709551615']],
  ['Hardware', ['08:00:2b:01:02:03']],
  ['Wide8', ['08:00:2b:01:02:03:04:05']],
  ['Host', ['192.168.1.5/24']],
  ['Host', ['2001:db8::1/64']],
  ['Network', ['10.0.0.0/8']],
  ['Relation', ['pg_class']],
  ['Typed', ['integer']],
  ['Snap', ['10:20:12,15']],
  ['Span', ['[1,5)']],
  ['Span', ['(1,5]']],
  ['Span', ['empty']],
  ['Span', ['(,5]']],
  ['Span', ['[3,)']],
  ['Span', ['[3,3)']],
  ['Span', [null]],
  [
    'Span',
    [
      {
        rust: 'Some(received_range(Type::INT4_RANGE, &reversed()))',
      },
    ],
  ],
  [
    'Span',
    [
      {
        rust: 'Some(received_range(Type::INT4_RANGE, &span(16, &[&2147483647i32.to_be_bytes()])))',
      },
    ],
  ],
  ['Holds', ['[1,5)', '4']],
  ['Holds', ['[1,5)', '5']],
  ['Days', ['[2024-01-01,2024-01-05]']],
  ['Amounts', ['[1.5,2.5)']],
  ['Floats', ['[1.5,2.5)']],
  ['Floats', ['(-infinity,2.5]']],
  ['MoodSpan', ['[calm,loud]']],
  [
    'MoodSpan',
    [
      {
        rust: 'Some(received_range(declared("moodrange", Kind::Range(Type::TEXT)), &span(6, &[b"loud", b"calm"])))',
      },
    ],
  ],
  ['PositiveSpan', ['[1,2)']],
  [
    'PositiveSpan',
    [
      {
        rust: 'db::public::Positiverange::new(db::pgsid::Bound::Included(decoded(Type::FLOAT8, &(-1f64).to_be_bytes())), db::pgsid::Bound::Unbounded).ok()',
      },
    ],
  ],
  ['Multi', ['{[1,3),[2,5),[7,8]}']],
  ['Multi', ['{}']],
  ['FloatMulti', ['{[1.5,3),[2,5),(,-1]}']],
  ['FloatMulti', ['{(,),[2,3]}']],
  [
    'Multi',
    [
      {
        rust: 'Some(received_range(Type::INT4MULTI_RANGE, &spans(&[&[1], &reversed()])))',
      },
    ],
  ],
  ['Spans', ['{"[1,2)",NULL,empty}']],
  ['Positives', ['{1,NULL,3}']],
  [
    'Positives',
    [
      {
        rust: 'db::pgsid::PgArray::new(vec![Some(db::public::Positive::new(1).unwrap()), None, Some(decoded(Type::INT4, &(-2i32).to_be_bytes()))]).ok()',
      },
    ],
  ],
  ['Shorts', ['{ab,NULL,abc}']],
  [
    'Shorts',
    [
      {
        rust: 'received(&[Some("toolong"), Some("a\\0")])',
      },
    ],
  ],
  [
    'Shorts',
    [
      {
        rust: 'received(&[Some("ok"), Some("a\\0"), Some("toolong")])',
      },
    ],
  ],
  ['Pairs', ['{"(1,a)",NULL,"(,)"}']],
  ['Nested', ['("(1,a)","{1,2}","[1,3)","{ab}")']],
  ['NestedSpan', ['("(1,a)","{1,2}","(1,3]","{ab}")']],
  [
    'Nested',
    [
      {
        rust: 'Some(db::public::Nest::new(db::public::NestFields { p: None, items: None, span: None, tags: received(&[Some("long")]) }))',
      },
    ],
  ],
  ['Cursor', ['portal one']],
  ['Cursor', [{ rust: 'Some(db::pgsid::Refcursor::new("a\\0"))' }]],
  ['Named2', ['other']],
  ['Docs', ['{"<a>x</a>",NULL}']],
  ['Doc', ['<a>é</a>']],
  ['Paths', ['{$.a}']],
  ['Keys', ['1 -2']],
  ['TypeIds', ['23 4294967295']],
  ['Txids', ['{10:20:12}']],
  ['Relations', ['{pg_class,NULL}']],
  ['Unplannable', [{ rust: 'Some(decoded(Type::TEXT, b"abc"))' }]],
  ['Unplannable', [{ rust: 'Some(decoded(Type::TEXT, b"a\\0"))' }]],
  ['Unplannable', [{ rust: 'None' }]],
  ['Unplannables', [{ rust: 'received(&[Some("a\\0")])' }]],
  ['Unplannables', [{ rust: 'received(&[None])' }]],
  ['Unplannables', [{ rust: 'received(&[])' }]],
  [
    'UnplannableSecond',
    [{ rust: 'Some("a\\0".to_owned())' }, { rust: 'Some(decoded(Type::TEXT, b"ok"))' }],
  ],
]
// Values that depend on the database: the default collation's order and case mapping, and the
// bits of a NaN the server's floating-point hardware computes, which its binary form carries.
const undecided: [string, Parameter[]][] = [['Ratio', ['NaN', '1']]]
// Values the settings decide: the collation, the character type and the XML option,
// which reads XML in an array that is content but no document.
cases.push(
  ['Ordered', ['a', 'b']],
  ['Ordered', ['B', 'a']],
  ['Upper', ['h\u00e9llo']],
  ['Upper', ['straße']],
  ['Collated', ['1']],
  ['Docs', ['{"text <b/>"}']],
)
const chosen: [string, Parameter[], string][] = []

const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const cargoAvailable = spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status === 0

let root: string
let db: PGlite
let server: Awaited<ReturnType<typeof servePglite>>

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-rust-expressions-'))
  db = await PGlite.create()
  await db.exec(schema)
  server = await servePglite(db)
}, 120_000)

afterAll(async () => {
  await server?.close()
  await db?.close()
  if (root) await rm(root, { recursive: true, force: true })
})

const rustString = (text: string): string => JSON.stringify(text)

it.skipIf(!cargoAvailable)(
  'computes in Rust what PostgreSQL computes from the bytes tokio-postgres sends, or its error',
  async () => {
    await writeRustCrate(root, 'pgsid-rust-expressions')
    await mkdir(join(root, 'queries'))
    await mkdir(join(root, 'expressions'))
    await writeFile(join(root, 'schema.sql'), schema)
    await writeFile(join(root, 'expressions/values.sql'), source(''))
    await writeFile(join(root, 'queries/values.sql'), source(' :one'))
    await writeFile(
      join(root, 'pgsid.yaml'),
      `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  expressions: [expressions/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    rust:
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
    expect(
      built.state.diagnostics.filter(
        (item) => 'severity' in item.diagnostic && item.diagnostic.severity === 'error',
      ),
    ).toEqual([])
    const analyses = Object.values(built.state.queryAnalysis.analyses).filter((analysis) =>
      analysis.query.path.startsWith('expressions/'),
    )
    const shapes = new Map(
      analyses.map((analysis) => [
        analysis.query.name,
        {
          types: analysis.description?.parameterTypes ?? [],
          fields: analysis.contract.params.map(
            (_, index) =>
              analysis.query.definition.parameters.find((item) => item.index === index + 1)?.name ??
              `param_${index + 1}`,
          ),
        },
      ]),
    )
    const snake = (name: string) => name.replace(/(?<!^)([A-Z])/gu, '_$1').toLowerCase()
    const generatedRust = await readFile(join(root, 'src/expressions/values.rs'), 'utf8')
    const isRustFallible = (name: string) =>
      new RegExp(`pub fn ${snake(name)}\\([^{]*\\) -> ::core::result::Result<`, 'u').test(
        generatedRust,
      )
    const takesSettings = (name: string) =>
      new RegExp(`pub fn ${snake(name)}\\(settings: `, 'u').test(generatedRust)
    const block = (name: string, parameters: Parameter[], check: string): string => {
      const shape = shapes.get(name)!
      const fields = shape.fields.map((field, index) => {
        const parameter = parameters[index]!
        const type = shape.types[index]!
        const read = `param(&client, ${typeof parameter === 'string' ? `Some(${rustString(parameter)})` : 'None'}, ${rustString(type)}).await`
        const value =
          typeof parameter === 'object' && parameter !== null
            ? parameter.rust
            : /tsvector|tsquery|xml|searchable|\bdoc\b/u.test(type)
              ? `client.carried(${read})`
              : read
        return `${snake(field)}: ${value}`
      })
      const params = fields.length ? `e::${name}Params { ${fields.join(', ')} }` : null
      const given = [takesSettings(name) ? '&settings' : null, params ? '&params' : null]
      const rawCall = `e::${snake(name)}(${given.filter(Boolean).join(', ')})`
      const call = isRustFallible(name)
        ? `${rawCall}.map_err(ExpressionError::from)`
        : `Ok::<_, ExpressionError>(${rawCall})`
      const sent = shape.fields.map((field) => `&params.${snake(field)}`).join(', ')
      return `    {
${params ? `        let params = ${params};\n` : ''}        ${check}
    }`
        .replace('CALL', call)
        .replace('SQL', `q::${snake(name).toUpperCase()}_SQL`)
        .replace('SENT', sent)
        .replace('FUNCTION', rustString(name))
        .replace('NAME', rustString(`${name} ${JSON.stringify(parameters)}`))
    }
    const settings = await pgliteSettings(db)
    const main = `mod db;
mod expressions {
    pub mod values;
}
mod queries {
    pub mod values;
}

use db::pgsid::{Client, ExpressionError, CarriesSettings, QueryError};
use expressions::values as e;
use postgres_types::{Field, FromSqlOwned, Kind, ToSql, Type};
use queries::values as q;

// The comparisons run their SQL directly, through the client, which looks up the multirange the
// schema declares as a generated query looks it up.
async fn param<T: FromSqlOwned>(client: &Client<&tokio_postgres::Client>, text: Option<&str>, ty: &str) -> T {
    let row = client
        .query_one(&format!("SELECT CAST($1::text AS {ty})"), &[&text])
        .await
        .unwrap_or_else(|error| panic!("{ty} {text:?}: {error}"));
    client.read_column(&row, 0).await.unwrap_or_else(|error| panic!("{ty} {text:?}: {error:?}"))
}

// Why a value failed to read: the conversion's own error.
fn cause(error: QueryError) -> Option<String> {
    match error {
        QueryError::Database(error) => std::error::Error::source(&error).map(|cause| cause.to_string()),
        QueryError::Column { error, .. } => Some(error.to_string()),
        _ => None,
    }
}

// A value left to the database panics, naming the expression and the reason.
fn unanswered(name: &str, function: &str, call: impl FnOnce(), failures: &mut Vec<String>) {
    let want = format!("pgsid: {function} is unanswered: The value depends on the database or the session.");
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(call)) {
        Err(panic) if panic.downcast_ref::<String>() == Some(&want) => {}
        Err(panic) => failures.push(format!("{name}: panicked with {:?}", panic.downcast_ref::<String>())),
        Ok(()) => failures.push(format!("{name}: decided")),
    }
}

// A geometric type, a tsquery, xml or json has no equality, and what it shows holds every part.
fn shown<V: std::fmt::Debug>(ours: &V, theirs: &V) -> bool {
    format!("{ours:?}") == format!("{theirs:?}")
}

// A value read, with the encoding of its server.
fn alike<V: Clone + PartialEq + CarriesSettings>(theirs: &V, ours: &V) -> bool {
    pgsid::server_encoding::carried(&pgsid::Settings { server_encoding: Some(pgsid::ServerEncoding::Utf8), ..Default::default() }, theirs.clone()) == *ours
}

// An array of text as a server sends it, whose text no constructor has refused.
fn received<V: FromSqlOwned + CarriesSettings>(texts: &[Option<&str>]) -> Option<V> {
    let mut raw: Vec<u8> = [i32::from(!texts.is_empty()), 1, 25].into_iter().flat_map(i32::to_be_bytes).collect();
    if !texts.is_empty() {
        raw.extend([texts.len() as i32, 1].into_iter().flat_map(i32::to_be_bytes));
    }
    for text in texts {
        raw.extend(text.map_or(-1, |text| text.len() as i32).to_be_bytes());
        raw.extend(text.unwrap_or_default().as_bytes());
    }
    let value = V::from_sql(&tokio_postgres::types::Type::TEXT_ARRAY, &raw).unwrap();
    Some(pgsid::server_encoding::carried(&pgsid::Settings { server_encoding: Some(pgsid::ServerEncoding::Utf8), ..Default::default() }, value))
}

// A value of a domain as a server would send it, which its constructor may refuse.
fn decoded<V: FromSqlOwned>(ty: Type, raw: &[u8]) -> V {
    V::from_sql(&ty, raw).unwrap()
}

// A range or multirange as a server would send it, of bounds no constructor takes.
fn received_range<V: FromSqlOwned>(ty: Type, raw: &[u8]) -> V {
    V::from_sql(&ty, raw).unwrap()
}
fn declared(name: &str, kind: Kind) -> Type {
    Type::new(name.to_owned(), 90_000, kind, "public".to_owned())
}
fn span(flags: u8, bounds: &[&[u8]]) -> Vec<u8> {
    let sized = bounds.iter().flat_map(|bound| [&(bound.len() as i32).to_be_bytes(), *bound].concat());
    std::iter::once(flags).chain(sized).collect()
}
fn reversed() -> Vec<u8> {
    span(6, &[&5i32.to_be_bytes(), &1i32.to_be_bytes()])
}
fn spans(ranges: &[&[u8]]) -> Vec<u8> {
    let sized = ranges.iter().flat_map(|range| [&(range.len() as i32).to_be_bytes(), *range].concat());
    (ranges.len() as i32).to_be_bytes().into_iter().chain(sized).collect()
}

// A composite as a server would send it, of fields its constructor refuses.
fn record<V: FromSqlOwned + CarriesSettings>(name: &str, fields: Vec<(&str, Type, Option<&[u8]>)>) -> Option<V> {
    let mut raw = (fields.len() as i32).to_be_bytes().to_vec();
    for (_, ty, value) in &fields {
        raw.extend(ty.oid().to_be_bytes());
        raw.extend(value.map_or(-1, |value| value.len() as i32).to_be_bytes());
        raw.extend(value.unwrap_or_default());
    }
    let fields = fields.into_iter().map(|(name, ty, _)| Field::new(name.to_owned(), ty)).collect();
    let value = V::from_sql(&declared(name, Kind::Composite(fields)), &raw).unwrap();
    Some(pgsid::server_encoding::carried(&pgsid::Settings { server_encoding: Some(pgsid::ServerEncoding::Utf8), ..Default::default() }, value))
}
// What the constructor of a composite refuses, and what the server does of the same fields.
async fn refused<V: std::fmt::Debug>(client: &Client<&tokio_postgres::Client>, made: Result<V, pgsid::SqlError>, sql: &str, failures: &mut Vec<String>) {
    let ours = made.map_err(|error| (error.code().to_owned(), error.message().to_owned()));
    let theirs = client.query_one(sql, &[]).await.unwrap_err();
    let theirs = theirs.as_db_error().map(|error| (error.code().code().to_owned(), error.message().to_owned()));
    if ours.as_ref().err() != theirs.as_ref() {
        failures.push(format!("{sql}: made {ours:?}, the server gave {theirs:?}"));
    }
}

async fn compare<V: FromSqlOwned + std::fmt::Debug>(
    client: &Client<&tokio_postgres::Client>,
    name: &str,
    sql: &str,
    params: &[&(dyn ToSql + Sync)],
    ours: Result<V, ExpressionError>,
    same: fn(&V, &V) -> bool,
    failures: &mut Vec<String>,
    outcomes: &mut [u32; 3],
) {
    let theirs = client.query_one(sql, params).await;
    match (ours, theirs) {
        (Ok(value), Ok(row)) => {
            outcomes[0] += 1;
            match client.read_column::<_, V>(&row, 0).await {
                Ok(expected) if same(&expected, &value) => {}
                expected => failures.push(format!("{name}: got {value:?}, the server gave {expected:?}")),
            }
        }
        // Text the server refuses comes with its message, which names the bytes refused.
        (Err(ExpressionError::Sql(ours)), Err(error))
            if error.code().map(|state| state.code()) == Some(ours.code())
                && (ours.code() != "22021"
                    || error.as_db_error().map(|error| error.message()) == Some(ours.message())) =>
        {
            outcomes[1] += 1;
        }
        // A value its Rust type cannot hold fails as reading the server's value into that type fails.
        (Err(ExpressionError::Conversion(error)), Ok(row))
            if client.read_column::<_, V>(&row, 0).await.err().and_then(cause) == Some(error.to_string()) =>
        {
            outcomes[2] += 1;
        }
        // A value its ToSql refuses is refused as the query's parameter is, before it is sent.
        (Err(ExpressionError::Conversion(error)), Err(theirs))
            if theirs.as_db_error().is_none()
                && std::error::Error::source(&theirs).map(|cause| cause.to_string()) == Some(error.to_string()) =>
        {
            outcomes[2] += 1;
        }
        (ours, theirs) => failures.push(format!("{name}: got {ours:?}, the server gave {theirs:?}")),
    }
}

#[tokio::main]
async fn main() {
    let url = std::env::var("PGSID_RUST_TEST_DATABASE_URL").unwrap();
    let (connected, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls).await.unwrap();
    tokio::spawn(connection);
    let client = Client::connect(&connected, pgsid::Settings::default()).await.unwrap();
    // A generated function holds for every argument, so it takes the plan made without the
    // arguments' values: the server's generic plan, where a parameter is never a constant.
    client.batch_execute("SET plan_cache_mode = force_generic_plan").await.unwrap();
    let settings = ${rustSettings(settings)};
    let mut failures = Vec::new();
    let mut outcomes = [0u32; 3];
    // Check narrowed Rust return types directly: infallible positive + closed per-code QuotientError.
    let pos: Option<bool> = e::positive(&e::PositiveParams { n: Some(3) });
    assert_eq!(pos, Some(true));
    let q_err = e::quotient(&e::QuotientParams { a: Some(1), b: Some(0) }).unwrap_err();
    assert!(matches!(q_err, e::QuotientError::Sql { code: e::QuotientSqlCode::Code22012, .. }));
    // The values of domains the sweep decodes are refused as they are made.
    refused(&client, db::public::Positive::new(-5), "SELECT '-5'::positive", &mut failures).await;
    refused(&client, db::public::CalmMood::parse("loud"), "SELECT 'loud'::calm_mood", &mut failures).await;
    let unlisted = <db::public::CalmMood as tokio_postgres::types::FromSql>::from_sql(&Type::TEXT, b"loud").unwrap_err();
    assert!(unlisted.to_string().starts_with("\\"loud\\" is not a value the CHECKs of public.calm_mood admitted"), "{unlisted}");
    refused(&client, db::public::PositiveFloat::new(-1.0), "SELECT '-1'::positive_float", &mut failures).await;
    refused(&client, db::public::ShortText::new(&settings, "toolong".to_owned()), "SELECT 'toolong'::short_text", &mut failures).await;
    refused(&client, db::public::Unplannable::new("abc".to_owned()), "SELECT 'abc'::unplannable", &mut failures).await;
    // The composites of the sweep whose fields the server refuses are refused as they are made.
    let bits = |bits: &[bool]| (db::pgsid::Bit::from_bools(bits).ok(), db::pgsid::Varbit::from_bools(bits).ok());
    let nul = db::public::Pair::new(&settings, db::public::PairFields { left_side: Some(5), right_side: Some("a\\0b".to_owned()) }).unwrap_err();
    assert_eq!((nul.code(), nul.message()), ("22021", "invalid byte sequence for encoding \\"UTF8\\": 0x00"));
    let long = db::public::Tagged::new(&settings, db::public::TaggedFields { code: Some("abcd".to_owned()), n: Some(1) });
    refused(&client, long, "SELECT '(abcd,1)'::tagged", &mut failures).await;
    refused(&client, db::public::Flagged::new(db::public::FlaggedFields { f: bits(&[true, false]).0, v: None }), "SELECT '(10,)'::flagged", &mut failures).await;
    refused(&client, db::public::Flagged::new(db::public::FlaggedFields { f: None, v: bits(&[true, false, true]).1 }), "SELECT '(,101)'::flagged", &mut failures).await;
    // The sweep covers both values and the errors PostgreSQL raises, by SQLSTATE.
${cases.map(([name, parameters]) => block(name, parameters, `compare(&client, NAME, SQL, &[SENT], CALL, ${unequal.has(name) ? 'shown' : encoded.has(name) ? 'alike' : 'PartialEq::eq'}, &mut failures, &mut outcomes).await;`)).join('\n')}
${undecided.map(([name, parameters]) => block(name, parameters, 'unanswered(NAME, FUNCTION, || drop(CALL), &mut failures);')).join('\n')}
${chosen.map(([name, parameters, code]) => block(name, parameters, `if !matches!(CALL, Err(ExpressionError::Sql(ref error)) if error.code() == ${rustString(code)}) { failures.push(format!("{}: not the chosen plan's answer", NAME)); }`)).join('\n')}
    for failure in &failures {
        eprintln!("{failure}");
    }
    println!("outcomes {} {} {}", outcomes[0], outcomes[1], outcomes[2]);
    if !failures.is_empty() {
        std::process::exit(1);
    }
}
`
    await writeFile(join(root, 'src', 'main.rs'), main)
    const result = await promisify(execFile)(cargo, ['run', '--offline', '--quiet'], {
      cwd: root,
      env: {
        ...process.env,
        CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target'),
        PGSID_RUST_TEST_DATABASE_URL: `postgres://postgres@127.0.0.1:${server.port}/postgres?sslmode=disable`,
      },
      timeout: 900_000,
      maxBuffer: 64 * 1024 * 1024,
    }).catch((error: { stdout?: string; stderr?: string }) => {
      throw new Error(`Rust run failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
    })
    // The sweep covers both values and the errors PostgreSQL raises, by SQLSTATE.
    expect(result.stdout).toContain('outcomes 202 53 1')

    // The generated modules compile with no warning, and clippy's default lints find nothing in
    // them.
    const generatedWarnings = (stdout: string) =>
      stdout
        .split('\n')
        .filter(Boolean)
        .map(
          (line) =>
            JSON.parse(line) as {
              reason: string
              message?: { level: string; rendered: string; spans: { file_name: string }[] }
            },
        )
        .flatMap((record) =>
          record.reason === 'compiler-message' &&
          record.message!.level === 'warning' &&
          record.message!.spans.some((span) => !span.file_name.endsWith('main.rs'))
            ? [record.message!.rendered]
            : [],
        )
    for (const command of ['build', 'clippy']) {
      if (spawnSync(cargo, [command, '--version'], { encoding: 'utf8' }).status !== 0) continue
      const checked = await promisify(execFile)(
        cargo,
        [command, '--offline', '--message-format', 'json'],
        {
          cwd: root,
          env: {
            ...process.env,
            CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target'),
          },
          timeout: 900_000,
          maxBuffer: 256 * 1024 * 1024,
        },
      )
      expect(generatedWarnings(checked.stdout)).toEqual([])
    }

    // Handling an unreachable SQLSTATE or failure arm in Rust fails to compile.
    const badChecks: [string, string, string][] = [
      [
        'unreachable SQLSTATE Code23514 on QuotientSqlCode',
        `mod db;\nmod expressions { pub mod values; }\nfn bad(e: expressions::values::QuotientError) {\n    if let expressions::values::QuotientError::Sql { code: expressions::values::QuotientSqlCode::Code23514, .. } = e {}\n}\nfn main() {}\n`,
        '`Code23514` found for enum `QuotientSqlCode`',
      ],
      [
        'an arm for a value left to the database on RatioError',
        `mod db;\nmod expressions { pub mod values; }\nfn bad(e: expressions::values::RatioError) {\n    if let expressions::values::RatioError::Database { .. } = e {}\n}\nfn main() {}\n`,
        '`Database` found for enum `RatioError`',
      ],
      [
        'unreachable SQLSTATE Code22012 on SumSqlCode',
        `mod db;\nmod expressions { pub mod values; }\nfn bad(e: expressions::values::SumError) {\n    if let expressions::values::SumError::Sql { code: expressions::values::SumSqlCode::Code22012, .. } = e {}\n}\nfn main() {}\n`,
        '`Code22012` found for enum `SumSqlCode`',
      ],
    ]
    for (const [label, sourceCode, message] of badChecks) {
      await writeFile(join(root, 'src', 'main.rs'), sourceCode)
      const failed = await promisify(execFile)(cargo, ['check', '--offline', '--quiet'], {
        cwd: root,
        env: { ...process.env, CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target') },
      }).then(
        () => 'compiled',
        (error: { stderr: string }) => error.stderr,
      )
      expect(failed, `expected Rust compile error for: ${label}`).toContain(message)
    }
  },
  1_000_000,
)
