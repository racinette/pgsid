import { must } from '../../packages/runtime/src/pg/must.js'
import { textValueSuite } from './text-value-suite.js'
import { compositeOf } from '../support/typescript-composites.js'

// Lengths around a byte's, whose unused bits the server keeps at zero, the forms it reads digits
// in, and texts it refuses.
const texts = [
  '',
  '0',
  '1',
  '00',
  '01',
  '10',
  '0111',
  '1010',
  '1111111',
  '11111111',
  '111111110',
  '1000000000000001',
  'b101',
  'B',
  'xFf',
  'X1a0',
  'x',
  '2',
  '10 1',
  ' 1',
  '0x1',
  'xg',
  'b1é',
]
textValueSuite({
  name: 'bits',
  types: [
    { name: 'bit', sql: 'pg_catalog."bit"', module: 'pg/bits', type: 'Bit', texts },
    { name: 'varbit', module: 'pg/bits', type: 'Varbit', texts },
  ],
  schema: `CREATE DOMAIN flags AS varbit CONSTRAINT flags_set CHECK (VALUE > B'0');
CREATE TYPE bitspan AS RANGE (subtype = varbit);
CREATE TYPE mark AS (mask bit(3), loose varbit);
CREATE TABLE held (
  n int PRIMARY KEY,
  mask bit(4),
  loose varbit(6),
  wide varbit,
  many bit(2)[],
  span bitspan,
  kept flags,
  mark mark,
  CONSTRAINT held_mask CHECK ((mask & B'0001') = B'0000'),
  CONSTRAINT held_loose CHECK (length(loose) <> 5),
  CONSTRAINT held_wide CHECK (wide < B'1'),
  CONSTRAINT held_first CHECK (many[1] > B'00'),
  CONSTRAINT held_mark CHECK ((mark).mask <> B'000')
);
`,
  columns: {
    mask: {
      typescript: (pg) => must(pg['bit']!('1010')),
      go: 'pgsid.MustParseBit("1010")',
      rust: 'Bit::parse("1010").unwrap()',
    },
    loose: {
      typescript: (pg) => must(pg['varbit']!('101')),
      go: 'pgsid.MustParseVarbit("101")',
      rust: 'Varbit::parse("101").unwrap()',
    },
    wide: {
      typescript: (pg) => must(pg['varbit']!('0111111111')),
      go: 'pgsid.MustParseVarbit("0111111111")',
      rust: 'Varbit::parse("0111111111").unwrap()',
    },
    many: {
      typescript: (pg) => [must(pg['bit']!('01')), null, must(pg['bit']!('10'))],
      go: 'pgsid.MustNewArray1([]pgsid.Null[pgsid.Bit]{some(pgsid.MustParseBit("01")), {}, some(pgsid.MustParseBit("10"))})',
      rust: 'PgArray::new(vec![Some(Bit::parse("01").unwrap()), None, Some(Bit::parse("10").unwrap())]).unwrap()',
    },
    span: {
      typescript: (pg) => ({
        empty: false,
        lower: { value: must(pg['varbit']!('')), inclusive: true },
        upper: { value: must(pg['varbit']!('11')), inclusive: false },
      }),
      go: 'public.MustNewBitspan(pgsid.Inclusive(pgsid.MustParseVarbit("")), pgsid.Exclusive(pgsid.MustParseVarbit("11")))',
      rust: 'Bitspan::new(Bound::Included(Varbit::parse("").unwrap()), Bound::Excluded(Varbit::parse("11").unwrap())).unwrap()',
    },
    kept: {
      typescript: (pg) => must(pg['varbit']!('01')),
      go: 'public.MustNewFlags(pgsid.MustParseVarbit("01"))',
      rust: 'Flags::new(Varbit::parse("01").unwrap()).unwrap()',
      domain: 'Flags',
    },
    mark: {
      typescript: (pg) =>
        compositeOf('public.mark', ['mask', 'loose'], {
          mask: must(pg['bit']!('101')),
          loose: must(pg['varbit']!('')),
        }),
      go: 'public.MustNewMark(public.MarkFields{Mask: some(pgsid.MustParseBit("101")), Loose: some(pgsid.MustParseVarbit(""))})',
      rust: 'Mark::new(MarkFields { mask: Some(Bit::parse("101").unwrap()), loose: Some(Varbit::parse("").unwrap()) }).unwrap()',
    },
  },
  judged: [
    ['mask', 'Bit', '1010'],
    ['mask', 'Bit', '1011'],
    // The column's length is judged when a value is written, before any check.
    ['mask', 'Bit', '101'],
    ['mask', 'Bit', '10101'],
    ['loose', 'Varbit', ''],
    ['loose', 'Varbit', '10101'],
    ['loose', 'Varbit', '101010'],
    ['loose', 'Varbit', '1010101'],
    ['wide', 'Varbit', '0'],
    ['wide', 'Varbit', '1'],
    ['wide', 'Varbit', '01111111111111111111'],
    ['kept', 'Varbit', '00'],
    ['kept', 'Varbit', '0'],
    ['kept', 'Varbit', ''],
  ],
  mistaken: [
    ['a text is no bit', "export const text: InsertHeldParams = { ...row, mask: '1010' }"],
    [
      'a varbit is no bit',
      "export const loose: InsertHeldParams = { ...row, mask: pg.must(pg.varbit('1010')) }",
    ],
    [
      'nor a bit a varbit',
      "export const mask: InsertHeldParams = { ...row, wide: pg.must(pg.bit('1')) }",
    ],
    ['bits are booleans', 'pg.bitFromBools([1, 0])'],
  ],
  comparable: false,
  adapters: { checkRustBit: '_checkRustBits.wrap' },
})
