import { expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import pg from 'pg'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  assembleWrittenCheckRust,
  type prepareCheckRustGroup,
} from '../../src/codegen/shared/check-rust-source.js'
import { checkRustEntryName } from '../../src/codegen/shared/check-rust-names.js'
import {
  runCheckParity,
  type Input,
  type Outcome,
  type Row,
} from '../../tools/check-rust/parity.js'
import { arrayElementFamily } from '../../src/codegen/shared/check-array-types.js'
import { builtinTypeComparison } from '../../src/postgres/builtins/inventory.js'
import {
  type RangeProfile,
  rangeProfileSupport,
  rangeTypeProfile,
} from '../../src/sql-semantics/range-profiles.js'
import { servePglite } from '../support/pglite-server.js'

// Each value is sent in binary as a parameter of its type, which the server reads with the type's
// receive function and writes back with its send function; the evaluator reads and writes the
// same bytes, so both give the same bytes, or the same error.
const schema = `CREATE TYPE mood AS ENUM ('calm', 'loud');
CREATE TYPE floatrange AS RANGE (subtype = float8);`

// The server's send function of each type, and the evaluator's calls of the type's receive and
// send functions on the bytes it is sent.
const conversions: Record<string, { type: string; send: string; rust: string }> = {
  mood: {
    type: 'mood',
    send: 'enum_send',
    rust: 'sql__pg_catalog__textsend__mgfj(enum_to_text(sql__pg_catalog__enum_recv__fen3(input, "calm\\0loud", 2, "mood", true, true), "calm\\0loud", 2))',
  },
}
const roundTrip = (type: string, send: string, receive: string, sent: string) => {
  conversions[type] = { type, send, rust: `${sent}(${receive}(input, true))` }
}
roundTrip(
  'point',
  'point_send',
  'sql__pg_catalog__point_recv__22ts',
  'sql__pg_catalog__point_send__kuoa',
)
roundTrip(
  'line',
  'line_send',
  'sql__pg_catalog__line_recv__jo5d',
  'sql__pg_catalog__line_send__b5ct',
)
roundTrip(
  'lseg',
  'lseg_send',
  'sql__pg_catalog__lseg_recv__bd0p',
  'sql__pg_catalog__lseg_send__kc2a',
)
roundTrip('box', 'box_send', 'sql__pg_catalog__box_recv__mvhd', 'sql__pg_catalog__box_send__gn94')
roundTrip(
  'path',
  'path_send',
  'sql__pg_catalog__path_recv__a948',
  'sql__pg_catalog__path_send__tszn',
)
roundTrip(
  'polygon',
  'poly_send',
  'sql__pg_catalog__poly_recv__fiyb',
  'sql__pg_catalog__poly_send__38c4',
)
roundTrip(
  'circle',
  'circle_send',
  'sql__pg_catalog__circle_recv__scps',
  'sql__pg_catalog__circle_send__ff2a',
)
roundTrip(
  'money',
  'cash_send',
  'sql__pg_catalog__cash_recv__fxiz',
  'sql__pg_catalog__cash_send__p2u1',
)
roundTrip(
  'pg_lsn',
  'pg_lsn_send',
  'sql__pg_catalog__pg_lsn_recv__680y',
  'sql__pg_catalog__pg_lsn_send__r284',
)
roundTrip('tid', 'tidsend', 'sql__pg_catalog__tidrecv__m0mn', 'sql__pg_catalog__tidsend__o4ql')
roundTrip('xid', 'xidsend', 'sql__pg_catalog__xidrecv__xgod', 'sql__pg_catalog__xidsend__ca8a')
roundTrip('cid', 'cidsend', 'sql__pg_catalog__cidrecv__zhgq', 'sql__pg_catalog__cidsend__7b3z')
roundTrip('xid8', 'xid8send', 'sql__pg_catalog__xid8recv__n63x', 'sql__pg_catalog__xid8send__iu1c')
roundTrip(
  'macaddr',
  'macaddr_send',
  'sql__pg_catalog__macaddr_recv__28ms',
  'sql__pg_catalog__macaddr_send__fk4p',
)
roundTrip(
  'macaddr8',
  'macaddr8_send',
  'sql__pg_catalog__macaddr8_recv__kzl1',
  'sql__pg_catalog__macaddr8_send__qten',
)
roundTrip(
  'inet',
  'inet_send',
  'sql__pg_catalog__inet_recv__3iwd',
  'sql__pg_catalog__inet_send__z9ng',
)
roundTrip(
  'cidr',
  'cidr_send',
  'sql__pg_catalog__cidr_recv__j4pq',
  'sql__pg_catalog__cidr_send__s007',
)
roundTrip(
  'regclass',
  'regclasssend',
  'sql__pg_catalog__regclassrecv__4miv',
  'sql__pg_catalog__regclasssend__c6c0',
)
roundTrip(
  'regtype',
  'regtypesend',
  'sql__pg_catalog__regtyperecv__renr',
  'sql__pg_catalog__regtypesend__42nl',
)
roundTrip(
  'pg_snapshot',
  'pg_snapshot_send',
  'sql__pg_catalog__pg_snapshot_recv__6omf',
  'sql__pg_catalog__pg_snapshot_send__ux8s',
)
roundTrip(
  'txid_snapshot',
  'txid_snapshot_send',
  'sql__pg_catalog__txid_snapshot_recv__8vzg',
  'sql__pg_catalog__txid_snapshot_send__bjde',
)
// A parameter is received with no type modifier, which a cast to bit would give it; its type is
// read from bit_send's argument instead.
conversions['bit'] = {
  type: 'bit',
  send: 'bit_send',
  rust: 'sql__pg_catalog__bit_send__1fyo(sql__pg_catalog__bit_recv__hulp(input, make_oid_value(1560i64), make_int4_value(-1), true))',
}
conversions['varbit'] = {
  type: 'varbit',
  send: 'varbit_send',
  rust: 'sql__pg_catalog__varbit_send__yt0j(sql__pg_catalog__varbit_recv__ulp5(input, make_oid_value(1562i64), make_int4_value(-1), true))',
}

// range_recv and multirange_recv, split as the generated code splits them: for int4range, whose
// bounds int4recv reads and whose constructor makes the range canonical, and for a range a schema
// declares over float8, which has no canonical function and whose multirange tokio-postgres knows
// only by name; each is written as its text, which the server's cast gives too. The support values
// are the ones generated code passes for the range's profile.
const floatSubtype = 'pg_catalog.float8' as const
const floatrangeProfile: RangeProfile = {
  ...rangeTypeProfile('pg_catalog.int4range')!,
  elementType: floatSubtype,
  subtype: floatSubtype,
  comparator: builtinTypeComparison(floatSubtype)!.comparator,
  canonical: null,
  captured: true,
}
const rangeSupportCall = (profile: RangeProfile) => {
  const support = rangeProfileSupport(profile)
  return `make_range_support(${support.comparison}, ${support.canonical})`
}
const rangeProbe = (
  probe: string,
  range: string,
  multirange: string,
  profile: RangeProfile,
  receive: string,
  element: string,
) => {
  const subtype = profile.elementType
  const family = arrayElementFamily(subtype)!
  const support = rangeSupportCall(profile)
  return `
fn ${probe}_receive_probe(input: ByteaValue) -> RangeValue {
 let plan = range_receive_start(input);
 let lower = ${receive}(range_receive_bound(&plan, false), false);
 let upper = ${receive}(range_receive_bound(&plan, true), false);
 let lower_element = range_receive_present(&plan, false, ${element}(lower));
 let upper_element = range_receive_present(&plan, true, ${element}(upper));
 let empty = range_from_profiled_bounds("${range}", "${subtype}", ${family}, true, false, false, ArrayElement::Null, ArrayElement::Null, ${support});
 let made = range_construct_with_support("${range}", "${subtype}", ${family}, lower_element.clone(), upper_element.clone(), range_receive_flags(&plan), ${support});
 range_receive_finish(plan, lower_element, upper_element, empty, made)
}
fn ${probe}_multirange_receive_probe(input: ByteaValue) -> MultirangeValue {
 let plan = multirange_receive_start(input);
 let cells = array_receive_cells(&plan);
 let mut members: Vec<ArrayElement> = Vec::new();
 let mut index: usize = 0;
 while index < cells.len() {
  members.push(array_element_from_range(${probe}_receive_probe(cells[index].clone())));
  index += 1;
 }
 let received = multirange_receive_finish(plan, members, "${range}");
 multirange_construct_array_with_support(received, "${multirange}", "${range}", "${subtype}", ${family}, ${support})
}
`
}
const rangeProbes =
  rangeProbe(
    'int4range',
    'pg_catalog.int4range',
    'pg_catalog.int4multirange',
    rangeTypeProfile('pg_catalog.int4range')!,
    'sql__pg_catalog__int4recv__hhzk',
    'array_element_from_int4',
  ) +
  rangeProbe(
    'floatrange',
    'public.floatrange',
    'public.floatmultirange',
    floatrangeProfile,
    'sql__pg_catalog__float8recv__2eo6',
    'array_element_from_float8',
  )
// The session's xmloption, which PGlite leaves at content.
conversions['tsvector'] = {
  type: 'tsvector',
  send: 'tsvectorsend',
  rust: 'sql__pg_catalog__tsvectorsend__37x7(sql__pg_catalog__tsvectorrecv__c6pt(input, true, true, true), true)',
}
conversions['tsquery'] = {
  type: 'tsquery',
  send: 'tsquerysend',
  rust: 'sql__pg_catalog__tsquerysend__0660(sql__pg_catalog__tsqueryrecv__ryrp(input, true, true, true), true)',
}
conversions['xml'] = {
  type: 'xml',
  send: 'textsend',
  rust: 'text_wire_context(xml_to_text(sql__pg_catalog__xml_recv__zw7t(input, 2, true)), true)',
}
conversions['jsonpath'] = {
  type: 'jsonpath',
  send: 'jsonpath_send',
  rust: 'jsonpath_send_context(sql__pg_catalog__jsonpath_recv__kcwy(input, false, true, true), true)',
}
conversions['int4range'] = {
  type: 'int4range',
  send: 'textsend',
  rust: 'sql__pg_catalog__textsend__mgfj(range_to_text(int4range_receive_probe(input)))',
}
conversions['int4multirange'] = {
  type: 'int4multirange',
  send: 'textsend',
  rust: 'sql__pg_catalog__textsend__mgfj(multirange_to_text(int4range_multirange_receive_probe(input)))',
}
conversions['floatmultirange'] = {
  type: 'floatmultirange',
  send: 'textsend',
  rust: 'sql__pg_catalog__textsend__mgfj(multirange_to_text(floatrange_multirange_receive_probe(input)))',
}

const bytes = (...parts: (string | number[] | Buffer)[]): Buffer =>
  Buffer.concat(
    parts.map((part) => (typeof part === 'string' ? Buffer.from(part, 'utf8') : Buffer.from(part))),
  )
// Big-endian integers and float8s, as the server's message primitives read them.
const int4 = (value: number): Buffer => {
  const buffer = Buffer.alloc(4)
  buffer.writeInt32BE(value)
  return buffer
}
const float8 = (...values: number[]): Buffer =>
  Buffer.concat(
    values.map((value) => {
      const buffer = Buffer.alloc(8)
      buffer.writeDoubleBE(value)
      return buffer
    }),
  )
const int2 = (...values: number[]): Buffer =>
  Buffer.concat(
    values.map((value) => {
      const buffer = Buffer.alloc(2)
      buffer.writeUInt16BE(value)
      return buffer
    }),
  )
// A lexeme or operand as pq_getmsgstring reads it, ended by a NUL.
const cstring = (text: string): Buffer => bytes(text, [0])
// A tsvector entry: its lexeme, then its positions, each a weight in the top two bits.
const entry = (text: string, ...positions: number[]): Buffer =>
  bytes(cstring(text), int2(positions.length), int2(...positions))
// tsquery items: an operand with its weight bitmap and prefix flag, and an operator.
const operand = (text: string, weight = 0, prefix = 0): Buffer =>
  bytes([1, weight, prefix], cstring(text))
const operator = (code: number, distance?: number): Buffer =>
  bytes([2, code], distance === undefined ? [] : int2(distance))
const int8 = (...values: bigint[]): Buffer =>
  Buffer.concat(
    values.map((value) => {
      const buffer = Buffer.alloc(8)
      buffer.writeBigInt64BE(value)
      return buffer
    }),
  )
// A NaN with payload bits of its own, which the bits as received keep.
const payloadNan = Buffer.from('7ff8000000000123', 'hex')

// Each conversion with the bytes sent to it, well formed or not, the server's outcome and, where the
// platform decides it, Unknown, which the evaluator gives instead.
const cases: [string, Buffer, string, 'Unknown'?][] = [
  ['mood', bytes('calm'), 'received'],
  ['mood', bytes('loud'), 'received'],
  ['mood', bytes('quiet'), '22P02'],
  ['mood', bytes(''), '22P02'],
  ['mood', bytes('Calm'), '22P02'],
  ['mood', bytes('calm', [0]), '22021'],
  ['mood', bytes([0xff]), '22021'],
  ['mood', bytes('x'.repeat(70)), '22P02'],
  ['point', float8(1.5, -2), 'received'],
  ['point', bytes(payloadNan, float8(-0)), 'received'],
  ['point', float8(1), '08P01'],
  ['point', bytes(float8(1, 2), [0]), '22P03'],
  ['line', float8(1, 2, 3), 'received'],
  ['line', float8(0, 0, 1), '22P03'],
  ['line', float8(1e-7, -1e-6, 1), '22P03'],
  ['line', float8(NaN, 0, 1), 'received'],
  ['line', float8(0, 0), '08P01'],
  ['line', bytes(float8(0, 1, 2), [0]), '22P03'],
  ['lseg', float8(1, 2, 3, 4), 'received'],
  ['lseg', float8(1, 2, 3), '08P01'],
  ['box', float8(1, 1, 2, 2), 'received'],
  ['box', float8(2, 1, 1, 2), 'received'],
  ['box', float8(NaN, 0, 1, NaN), 'received'],
  ['box', bytes(float8(2, 2, 1, 1), [0, 0]), '22P03'],
  ['path', bytes([1], int4(2), float8(1, 2, 3, 4)), 'received'],
  ['path', bytes([7], int4(1), float8(1, 2)), 'received'],
  ['path', bytes([0], int4(1), payloadNan, float8(2)), 'received'],
  ['path', bytes([0], int4(0)), '22P03'],
  ['path', bytes([0], int4(-1)), '22P03'],
  ['path', bytes([0], int4(134217726)), '22P03'],
  ['path', bytes([0], int4(67108863)), 'XX000'],
  ['path', bytes([0], int4(2), float8(1, 2)), '08P01'],
  ['path', bytes([0], [0, 0]), '08P01'],
  ['path', bytes(), '08P01'],
  ['path', bytes([0], int4(1), float8(1, 2), [0]), '22P03'],
  ['polygon', bytes(int4(3), float8(0, 0, 4, 0, 1, 3)), 'received'],
  ['polygon', bytes(int4(1), float8(NaN, 1)), 'received'],
  ['polygon', bytes(int4(0)), '22P03'],
  ['polygon', bytes(int4(134217725)), '22P03'],
  ['polygon', bytes(int4(67108862)), 'XX000'],
  ['polygon', bytes(int4(2), float8(0, 0, 1)), '08P01'],
  ['polygon', bytes(int4(1), float8(0, 0), [1]), '22P03'],
  ['circle', float8(1, 2, 3), 'received'],
  ['circle', float8(1, 2, -0), 'received'],
  ['circle', float8(1, 2, NaN), 'received'],
  ['circle', float8(1, 2, -1), '22P03'],
  ['circle', float8(1, -1), '08P01'],
  ['circle', bytes(float8(1, 2, 3), [0]), '22P03'],
  ['money', int8(123456n), 'received'],
  ['money', int8(-9223372036854775808n), 'received'],
  ['money', bytes([0, 0, 0, 0, 0, 0, 1]), '08P01'],
  ['money', bytes(int8(1n), [0]), '22P03'],
  ['pg_lsn', int8(-1n), 'received'],
  ['pg_lsn', int4(1), '08P01'],
  ['pg_lsn', bytes(int8(1n), [0]), '22P03'],
  ['bit', bytes(int4(3), [0b10100000]), 'received'],
  ['bit', bytes(int4(3), [0b10111111]), 'received'],
  ['bit', bytes(int4(0)), 'received'],
  ['bit', bytes(int4(9), [0xff, 0x80]), 'received'],
  ['bit', bytes(int4(-1)), '22P03'],
  ['bit', bytes(int4(2147483641)), '22P03'],
  ['bit', bytes(int4(1000), [0xff]), '08P01'],
  ['bit', bytes(int4(3), [0, 0]), '22P03'],
  ['bit', bytes([0, 0, 0]), '08P01'],
  ['varbit', bytes(int4(12), [0xab, 0xcd]), 'received'],
  ['varbit', bytes(int4(-5)), '22P03'],
  ['varbit', bytes(int4(17), [0xab, 0xcd]), '08P01'],
  ['tid', bytes([0, 0, 1, 0, 0, 7]), 'received'],
  ['tid', bytes([0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), 'received'],
  ['tid', int4(1), '08P01'],
  ['tid', bytes([0, 0, 1, 0, 0, 7, 0]), '22P03'],
  ['xid', bytes([0xff, 0xff, 0xff, 0xff]), 'received'],
  ['xid', bytes([0, 1, 2]), '08P01'],
  ['cid', int4(42), 'received'],
  ['cid', bytes(int4(42), [0]), '22P03'],
  ['xid8', int8(-2n), 'received'],
  ['xid8', int4(1), '08P01'],
  ['macaddr', bytes([0x08, 0x00, 0x2b, 0x01, 0x02, 0x03]), 'received'],
  ['macaddr', bytes([1, 2, 3, 4, 5]), '08P01'],
  ['macaddr', bytes([1, 2, 3, 4, 5, 6, 7]), '22P03'],
  ['macaddr8', bytes([1, 2, 3, 4, 5, 6, 7, 8]), 'received'],
  ['macaddr8', bytes([1, 2, 3, 4, 5, 6]), 'received'],
  ['macaddr8', bytes([1, 2, 3, 4, 5, 6, 7]), '08P01'],
  ['macaddr8', bytes([1, 2, 3, 4, 5, 6, 7, 8, 9]), '22P03'],
  ['inet', bytes([2, 24, 0, 4, 192, 168, 1, 5]), 'received'],
  ['inet', bytes([3, 64, 1, 16], [0x20, 0x01, 0x0d, 0xb8], Buffer.alloc(11), [1]), 'received'],
  ['inet', bytes([1, 24, 0, 4, 192, 168, 1, 5]), '22P03'],
  ['inet', bytes([2, 33, 0, 4, 192, 168, 1, 5]), '22P03'],
  ['inet', bytes([3, 129, 0, 16], Buffer.alloc(16)), '22P03'],
  ['inet', bytes([2, 24, 0, 16, 192, 168, 1, 5]), '22P03'],
  ['inet', bytes([2, 24, 0, 4, 192, 168]), '08P01'],
  ['inet', bytes([2, 24, 0]), '08P01'],
  ['inet', bytes([2, 24, 0, 4, 192, 168, 1, 5, 0]), '22P03'],
  ['cidr', bytes([2, 24, 1, 4, 192, 168, 1, 0]), 'received'],
  ['cidr', bytes([2, 24, 0, 4, 192, 168, 1, 5]), '22P03'],
  ['cidr', bytes([3, 0, 1, 16], Buffer.alloc(16)), 'received'],
  ['regclass', int4(1259), 'received'],
  ['regtype', bytes([0xff, 0xff, 0xff, 0xff]), 'received'],
  ['regtype', bytes([0, 0]), '08P01'],
  ['pg_snapshot', bytes(int4(2), int8(10n, 20n, 12n, 15n)), 'received'],
  ['pg_snapshot', bytes(int4(4), int8(10n, 20n, 12n, 12n, 15n, 20n)), 'received'],
  ['pg_snapshot', bytes(int4(0), int8(-5n, -2n)), 'received'],
  ['pg_snapshot', bytes(int4(1), int8(10n, 20n, 25n)), '22P03'],
  ['pg_snapshot', bytes(int4(1), int8(10n, 20n, 5n)), '22P03'],
  ['pg_snapshot', bytes(int4(2), int8(10n, 20n, 15n, 12n)), '22P03'],
  ['pg_snapshot', bytes(int4(0), int8(0n, 20n)), '22P03'],
  ['pg_snapshot', bytes(int4(0), int8(20n, 10n)), '22P03'],
  ['pg_snapshot', bytes(int4(0), int8(-1n, 10n)), '22P03'],
  ['pg_snapshot', bytes(int4(-1)), '22P03'],
  ['pg_snapshot', bytes(int4(134217725)), '22P03'],
  ['pg_snapshot', bytes(int4(0), int8(10n)), '08P01'],
  ['pg_snapshot', bytes(int4(2), int8(10n, 20n, 12n)), '08P01'],
  ['pg_snapshot', bytes(int4(0), int8(10n, 20n), [0]), '22P03'],
  ['txid_snapshot', bytes(int4(1), int8(10n, 20n, 15n)), 'received'],
  ['int4range', bytes([2 | 4], int4(4), int4(1), int4(4), int4(5)), 'received'],
  ['int4range', bytes([0], int4(4), int4(1), int4(4), int4(5)), 'received'],
  ['int4range', bytes([1]), 'received'],
  ['int4range', bytes([1 | 2], int4(4), int4(1)), '08P01'],
  ['int4range', bytes([8 | 4], int4(4), int4(5)), 'received'],
  ['int4range', bytes([0x20 | 0x40 | 2]), '08P01'],
  ['int4range', bytes([0xff]), 'received'],
  ['int4range', bytes([2], int4(4), int4(1), int4(4), int4(1)), 'received'],
  ['int4range', bytes([2 | 4], int4(4), int4(5), int4(4), int4(1)), '22000'],
  ['int4range', bytes([2 | 4], int4(5), int4(1), [9], int4(4), int4(5)), 'received'],
  ['int4range', bytes([2 | 4], int4(3), [0, 0, 1], int4(4), int4(5)), '08P01'],
  ['int4range', bytes([2 | 4], int4(4), int4(1), int4(-1)), '08P01'],
  ['int4range', bytes([2 | 4], int4(4), int4(1), int4(9), int4(5)), '08P01'],
  ['int4range', bytes([2 | 4], int4(4), int4(1), int4(4), int4(5), [0]), '08P01'],
  ['int4range', bytes([2 | 4], int4(4), int4(1), int4(4), int4(2147483647)), '22003'],
  ['int4range', bytes(), '08P01'],
  [
    'int4multirange',
    bytes(
      int4(2),
      int4(17),
      [2],
      int4(4),
      int4(5),
      int4(4),
      int4(8),
      int4(17),
      [2],
      int4(4),
      int4(1),
      int4(4),
      int4(6),
    ),
    'received',
  ],
  ['int4multirange', bytes(int4(0)), 'received'],
  // A multirange a schema declares, its ranges' bounds read by float8recv and ordered and merged
  // without a canonical function.
  [
    'floatmultirange',
    bytes(
      int4(3),
      int4(25),
      [2],
      int4(8),
      float8(5.5),
      int4(8),
      float8(8),
      int4(13),
      [2 | 8],
      int4(8),
      float8(7),
      int4(1),
      [1],
    ),
    'received',
  ],
  [
    'floatmultirange',
    bytes(int4(1), int4(25), [2 | 4], int4(8), float8(1), int4(8), float8(1)),
    'received',
  ],
  [
    'floatmultirange',
    bytes(int4(1), int4(25), [2], int4(8), float8(1), int4(8), float8(1)),
    'received',
  ],
  [
    'floatmultirange',
    bytes(int4(1), int4(25), [2], int4(8), float8(2), int4(8), float8(1)),
    '22000',
  ],
  ['floatmultirange', bytes(int4(1), int4(21), [2], int4(8), float8(2), int4(4), int4(1)), '08P01'],
  [
    'floatmultirange',
    bytes(int4(1), int4(25), [2], int4(8), float8(NaN), int4(8), float8(1)),
    '22000',
  ],
  ['floatmultirange', bytes(int4(1), int4(13), [8 | 2], int4(8), float8(-Infinity)), 'received'],
  ['int4multirange', bytes(int4(1), int4(1), [1]), 'received'],
  ['int4multirange', bytes(int4(-1)), '54000'],
  // Eight-byte pointers make an allocation past MaxAllocSize, four-byte ones one within it, which
  // PGlite's are.
  ['int4multirange', bytes(int4(134217728)), '08P01', 'Unknown'],
  ['int4multirange', bytes(int4(268435456)), 'XX000'],
  ['int4multirange', bytes(int4(2), int4(1), [1]), '08P01'],
  ['int4multirange', bytes(int4(1), int4(2), [1, 0]), '08P01'],
  ['int4multirange', bytes(int4(1), int4(1), [1], [0]), '08P01'],
  ['int4multirange', bytes(int4(1), int4(17), [6], int4(4), int4(5), int4(4), int4(1)), '22000'],
  [
    'int4multirange',
    bytes(int4(2), int4(17), [6], int4(4), int4(5), int4(4), int4(1), int4(9)),
    '22000',
  ],
  ['int4multirange', bytes(int4(1)), '08P01'],
  ['xml', bytes('<a>x</a>'), 'received'],
  ['xml', bytes('text <b/> more'), 'received'],
  ['xml', bytes('<a>'), '2200N'],
  ['xml', bytes('<?xml version="1.0" encoding="UTF-8"?><a/>'), 'received'],
  ['xml', bytes("<?xml version='1.0' encoding='utf8'?><a/>"), 'received'],
  ['xml', bytes('<?xml version="1.0" encoding="nonsense"?><a/>'), '22023'],
  ['xml', bytes('<?xml version="1.0"encoding="nonsense"?><a/>'), '2200N'],
  ['xml', bytes('<?xml-stylesheet href="a"?><a/>'), 'received'],
  ['xml', bytes('<a>é</a>'), 'received'],
  ['xml', bytes('<a/>', [0], 'junk'), '22021'],
  ['xml', bytes('<a>', [0], '</a>'), '2200N'],
  ['xml', bytes('<a>', [0xff], '</a>'), '2200N'],
  ['xml', bytes(), 'received'],
  ['jsonpath', bytes([1], '$.a[*] ? (@ > 1)'), 'received'],
  ['jsonpath', bytes('$.a'), 'XX000'],
  ['jsonpath', bytes([1], '$.a['), '42601'],
  ['jsonpath', bytes([1], '$.a', [0]), '22021'],
  ['jsonpath', bytes(), '08P01'],
  ['tsvector', bytes(int4(2), entry('a'), entry('b', 1, (3 << 14) | 3)), 'received'],
  ['tsvector', bytes(int4(2), entry('b'), entry('a', 2)), 'received'],
  ['tsvector', bytes(int4(3), entry('b', 1), entry('a'), entry('b', 2)), 'received'],
  [
    'tsvector',
    bytes(
      int4(9),
      entry('h', 1),
      entry('c'),
      entry('h', 2),
      entry('a', 4),
      entry('h', 3),
      entry('é'),
      entry('b', (1 << 14) | 5),
      entry('c', 6),
      entry('a'),
    ),
    'received',
  ],
  ['tsvector', bytes(int4(0)), 'received'],
  ['tsvector', bytes(int4(-1)), 'XX000'],
  ['tsvector', bytes(int4(1048576)), 'XX000'],
  ['tsvector', bytes(int4(1), entry('')), 'XX000'],
  ['tsvector', bytes(int4(1), entry('x'.repeat(2048))), 'XX000'],
  ['tsvector', bytes(int4(1), entry('x'.repeat(2047))), 'received'],
  ['tsvector', bytes(int4(1), cstring('a'), int2(257)), 'XX000'],
  ['tsvector', bytes(int4(1), entry('a', 3, 2)), 'XX000'],
  ['tsvector', bytes(int4(1), entry('a', 3, (2 << 14) | 3)), 'XX000'],
  ['tsvector', bytes(int4(1), cstring('a'), int2(2), int2(1)), '08P01'],
  ['tsvector', bytes(int4(1), 'a'), '08P01'],
  ['tsvector', bytes(int4(1), bytes([0xff]), [0], int2(0)), '22021'],
  ['tsvector', bytes(int4(1), entry('a'), [0]), '22P03'],
  ['tsvector', bytes('a b'), '08P01'],
  ['tsquery', bytes(int4(3), operator(2), operand('b'), operand('a')), 'received'],
  ['tsquery', bytes(int4(2), operator(1), operand('a', 15, 1)), 'received'],
  ['tsquery', bytes(int4(3), operator(4, 2), operand('b'), operand('a')), 'received'],
  ['tsquery', bytes(int4(3), operator(4, 65535), operand('b'), operand('a')), 'received'],
  [
    'tsquery',
    bytes(
      int4(6),
      operator(2),
      operator(1),
      operand('c'),
      operator(3),
      operand('b'),
      operand('é', 2),
    ),
    'received',
  ],
  ['tsquery', bytes(int4(0)), 'XX000'],
  ['tsquery', bytes(int4(2), operand('a'), operand('b')), 'XX000'],
  ['tsquery', bytes(int4(2), operator(2), operand('a')), 'XX000'],
  ['tsquery', bytes(int4(2), operand('a'), operator(2)), 'XX000'],
  ['tsquery', bytes(int4(3), operator(7), operand('b'), operand('a')), 'XX000'],
  ['tsquery', bytes(int4(1), [3]), 'XX000'],
  ['tsquery', bytes(int4(1), [0xff]), 'XX000'],
  ['tsquery', bytes(int4(1), operand('a', 16)), 'XX000'],
  ['tsquery', bytes(int4(1), operand('x'.repeat(2048))), 'XX000'],
  ['tsquery', bytes(int4(89478486)), 'XX000'],
  ['tsquery', bytes(int4(89478485)), 'XX000'],
  ['tsquery', bytes(int4(1), [1, 0, 0], 'a'), '08P01'],
  ['tsquery', bytes(int4(1), [1, 0]), '08P01'],
  ['tsquery', bytes(int4(1), [1, 0, 0], [0xff], [0]), '22021'],
  ['tsquery', bytes(int4(1), operand('a'), [0]), '22P03'],
  ['tsquery', bytes('a & b'), 'XX000'],
]

it('receives each binary value as the server does in every target', async () => {
  const db = await PGlite.create(),
    root = await mkdtemp(join(tmpdir(), 'pgsid-binary-receive-'))
  await db.exec(schema)
  const server = await servePglite(db)
  const client = new pg.Client({
    host: '127.0.0.1',
    port: server.port,
    user: 'postgres',
    database: 'postgres',
  })
  try {
    await client.connect()
    const names = Object.keys(conversions)
    const entries = names.map((name) =>
      checkRustEntryName({
        schema: 'public',
        kind: 'table',
        owner: 'binary_receive',
        constraint: name,
      }),
    )
    const evaluatorSource = entries
      .map(
        (
          entry,
          index,
        ) => `pub fn ${entry}(input: ByteaValue, expected: ByteaValue) -> CheckOutcome {
   let result = binary_receive_probe_${index}(input,expected); check_from_bool(result)
  }`,
      )
      .join('\n')
    const source = assembleWrittenCheckRust({
      source: evaluatorSource,
      callsTimezone: false,
      callables: [],
      requiresRegex: true,
    })
    source.modules
      .find((m) => m.name === 'pg_catalog')!
      .files.find((f) => f.path.endsWith('/binary_receive.rs'))!.source +=
      names
        .map(
          (name, index) => `
pub fn binary_receive_probe_${index}(input: ByteaValue, expected: ByteaValue) -> BoolValue {
 let sent = ${conversions[name]!.rust};
 sql__pg_catalog__byteaeq__z0yh(sent,expected)
}
`,
        )
        .join('') + rangeProbes
    const group: ReturnType<typeof prepareCheckRustGroup> = {
      checks: entries.map((entryName) => ({
        kind: 'supported',
        entryName,
        inputs: [
          { name: 'input', type: 'pg_catalog.bytea', rustName: 'input', rustType: 'ByteaValue' },
          {
            name: 'expected',
            type: 'pg_catalog.bytea',
            rustName: 'expected',
            rustType: 'ByteaValue',
          },
        ],
      })),
      evaluatorSource,
      source,
      requiresRegex: true,
    }
    const value = (value: string): Input => ({ kind: 'Value', value })
    const fixtures: { name: string; row: Row; expected: Outcome }[] = []
    const observed: string[] = []
    for (const [name, sent, , platform] of cases) {
      const { type, send } = conversions[name]!
      const received = await client
        .query<{ value: Buffer }>(
          `SELECT pg_catalog.${send}(${type === 'bit' ? '$1' : `$1::${type}`}${send === 'textsend' ? '::text' : ''}) AS value`,
          [sent],
        )
        .then(
          ({ rows }) => ({ value: rows[0]!.value }),
          (error: { code: string }) => ({ code: error.code }),
        )
      observed.push('code' in received ? received.code : 'received')
      fixtures.push({
        name,
        row: {
          input: value(sent.toString('hex')),
          expected: value('code' in received ? '' : received.value.toString('hex')),
        },
        expected: platform
          ? { kind: platform }
          : 'code' in received
            ? { kind: 'Error', value: { state: parseInt(received.code, 36) } }
            : { kind: 'True' },
      })
    }
    // The server refuses each malformed value, and with the SQLSTATE the evaluator gives it.
    expect(observed).toEqual(cases.map(([, , outcome]) => outcome))
    await runCheckParity(root, 'binaryreceive', group, names, fixtures)
  } finally {
    await client.end().catch(() => undefined)
    await server.close()
    await db.close()
    await rm(root, { recursive: true, force: true })
  }
}, 900_000)
