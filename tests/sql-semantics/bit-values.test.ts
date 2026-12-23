import { textValueSuite } from './text-value-suite.js'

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
      typescript: (pg) => pg['bit']!.must('1010'),
      go: 'pgsid.MustParseBit("1010")',
      rust: 'Bit::parse("1010").unwrap()',
    },
    loose: {
      typescript: (pg) => pg['varbit']!.must('101'),
      go: 'pgsid.MustParseVarbit("101")',
      rust: 'Varbit::parse("101").unwrap()',
    },
    wide: {
      typescript: (pg) => pg['varbit']!.must('0111111111'),
      go: 'pgsid.MustParseVarbit("0111111111")',
      rust: 'Varbit::parse("0111111111").unwrap()',
    },
    many: {
      typescript: (pg) => [pg['bit']!.must('01'), null, pg['bit']!.must('10')],
      go: '[]pgsid.Null[pgsid.Bit]{some(pgsid.MustParseBit("01")), {}, some(pgsid.MustParseBit("10"))}',
      rust: 'vec![Some(Bit::parse("01").unwrap()), None, Some(Bit::parse("10").unwrap())]',
    },
    span: {
      typescript: (pg) => ({
        empty: false,
        lower: { value: pg['varbit']!.must(''), inclusive: true },
        upper: { value: pg['varbit']!.must('11'), inclusive: false },
      }),
      go: 'pgsid.RangeOf(pgsid.Inclusive(pgsid.MustParseVarbit("")), pgsid.Exclusive(pgsid.MustParseVarbit("11")))',
      rust: 'Range::Bounds { lower: Bound::Included(Varbit::parse("").unwrap()), upper: Bound::Excluded(Varbit::parse("11").unwrap()) }',
    },
    kept: {
      typescript: (pg) => pg['varbit']!.must('01'),
      go: 'pgsid.MustParseVarbit("01")',
      rust: 'Flags(Varbit::parse("01").unwrap())',
      domain: 'Flags',
    },
    mark: {
      typescript: (pg) => ({ mask: pg['bit']!.must('101'), loose: pg['varbit']!.must('') }),
      go: 'public.Mark{Mask: some(pgsid.MustParseBit("101")), Loose: some(pgsid.MustParseVarbit(""))}',
      rust: 'Mark { mask: Some(Bit::parse("101").unwrap()), loose: Some(Varbit::parse("").unwrap()) }',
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
      "export const loose: InsertHeldParams = { ...row, mask: pg.varbit.must('1010') }",
    ],
    [
      'nor a bit a varbit',
      "export const mask: InsertHeldParams = { ...row, wide: pg.bit.must('1') }",
    ],
    ['bits are booleans', 'pg.bit.fromBools([1, 0])'],
  ],
  comparable: false,
  adapters: { checkRustBit: '_checkRustBits.wrap' },
})
