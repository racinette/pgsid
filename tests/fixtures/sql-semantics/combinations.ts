import type { CombinationFixture } from '../../../tools/check-combinations/fixtures.js'
import { formsOf } from '../../../tools/check-combinations/forms.js'

const over = (...operands: string[]): string[] => formsOf(operands)

// The forms the entries found before fields, elements, domains and bodies were asked are in.
const first = over('columns', 'constants')

// The forms an expression is the body of a routine in.
const bodies = over(
  'string bodies',
  'atomic bodies',
  'immutable strict string bodies',
  'immutable strict atomic bodies',
)

const wrong = (ours: string, forms: readonly string[]): Record<string, string> =>
  Object.fromEntries(forms.map((form) => [form, ours]))

// Expressions that were answered wrongly and are right now. They stay so.
const mended: readonly CombinationFixture[] = [
  {
    cause:
      'A computed array constant kept no length where the cast’s own function takes none: every bit string came out as it was.',
    expression: '$1::bit(3)[]',
    operands: [['varbit[]', '{10}']],
    server: 'value {100}',
    forms: first,
  },
  {
    cause: 'The same for text elements, which the length cuts.',
    expression: '$1::varchar(2)[]',
    operands: [['text[]', '{abcd}']],
    server: 'value {ab}',
    forms: first,
  },
  {
    cause: 'The same for a cast by a function of one argument, whose text the length cuts.',
    expression: '$1::char(2)[]',
    operands: [['bool[]', '{t,f}']],
    server: 'value {tr,fa}',
    forms: first,
  },
  {
    cause: 'The same for a precision, which adds digits.',
    expression: '$1::numeric(4,1)[]',
    operands: [['int4[]', '{12,-3}']],
    server: 'value {12.0,-3.0}',
    forms: first,
  },
  {
    cause: 'The same for a precision an element has no room in: it was taken.',
    expression: '$1::numeric(4,1)[]',
    operands: [['int4[]', '{12345}']],
    server: 'error 22003',
    forms: first,
  },
  {
    cause: 'The same for the fractional seconds of a time.',
    expression: '$1::time(2)[]',
    operands: [['timestamp[]', '{"2001-02-03 12:34:56.123456"}']],
    server: 'value {12:34:56.12}',
    forms: first,
  },
  {
    cause: 'The same for those of an interval.',
    expression: '$1::interval(2)[]',
    operands: [['time[]', '{12:34:56.123456}']],
    server: 'value {12:34:56.12}',
    forms: first,
  },
  {
    cause:
      'A cast of an integer to a domain over bit(n) sized the one bit it gave, not the integer.',
    setup: 'CREATE DOMAIN two_bits AS bit(2)',
    expression: '$1::two_bits',
    operands: [['int4', '1']],
    server: 'value 01',
    forms: first,
  },
  {
    cause: 'The same for an array of the domain.',
    expression: '$1::two_bits[]',
    operands: [['int8[]', '{1,2}']],
    server: 'value {01,10}',
    forms: first,
  },
  {
    cause: 'The same for a field of a row cast to a composite.',
    setup: 'CREATE TYPE bits_row AS (a bit(2), b text)',
    expression: "(ROW($1,'x')::bits_row)",
    operands: [['int4', '1']],
    server: 'value (01,x)',
    forms: first,
  },
  {
    cause:
      'A stored row cast to a composite with a domain field raised on a value of another length: the coercion the stored text hides is explicit.',
    setup: 'CREATE TYPE two_bits_row AS (a two_bits, b text)',
    expression: "(ROW($1,'x')::two_bits_row)",
    operands: [['varbit', '1011']],
    server: 'value (10,x)',
    forms: first,
  },
  {
    cause: 'An operand that fails was computed beside one that is true whatever it gives.',
    expression: '$1 / 0 = 1 OR true',
    operands: [['int4', '1']],
    server: 'value true',
    forms: over('columns'),
  },
  {
    cause:
      'A part that reads no column is computed while the server plans, and its failure is every row’s, whichever branch is taken.',
    expression: 'CASE WHEN $1 > 0 THEN true ELSE 1 / 0 = 1 END',
    operands: [['int4', '1']],
    server: 'error 22012',
    forms: over('columns'),
  },
  {
    cause: 'A row comparison is not computed while the server plans, so both branches are.',
    expression: 'CASE WHEN ROW(1, 2) < ROW(1, 3) THEN $1 ELSE 1 / 0 END',
    operands: [['int4', '1']],
    server: 'error 22012',
    forms: first,
  },
  {
    cause:
      'A field taken from a row constructor replaced the row though their collations differ, so that the other field was not computed.',
    setup: 'CREATE TYPE labelled AS (a text, b int4)',
    expression: '(ROW($1 COLLATE "C", 1 / $2)::labelled).a',
    operands: [
      ['text', 'x'],
      ['int4', '0'],
    ],
    server: 'error 22012',
    forms: first,
  },
  {
    cause: 'A NULL test of a row asked the fields of a row inside it, which is there as a value.',
    expression: 'ROW($1, ROW($1, $1)) IS NULL',
    operands: [['int4', null]],
    server: 'value false',
    forms: first,
  },
  {
    cause:
      'The literals of an SQL function’s body are read when its call is planned, though no row reaches the call.',
    setup: `SET check_function_bodies = off;
      CREATE FUNCTION unreadable_date() RETURNS date LANGUAGE sql IMMUTABLE
        AS $$ SELECT '2000-13-01'::pg_catalog.date $$`,
    expression: 'CASE WHEN $1 THEN true ELSE unreadable_date() IS NOT NULL END',
    operands: [['bool', 't']],
    server: 'error 22008',
    forms: ['stored, columns'],
  },
  {
    cause:
      'The body of substring with an escape translates the escape first, which fails before a NULL subject makes the result NULL.',
    expression: 'substring($1, $2, $3)',
    operands: [
      ['text', null],
      ['text', 'a'],
      ['text', 'ab'],
    ],
    server: 'error 22025',
    forms: over('columns'),
  },
  {
    cause: 'A result that lands on the value an infinite timestamp is kept as was given as one.',
    expression: 'date_bin($1, $2, $3)',
    operands: [
      ['interval', '106751991 days 04:00:54.775807'],
      ['timestamp', '1999-12-31 23:59:59.999998'],
      ['timestamp', '1999-12-31 23:59:59.999999'],
    ],
    server: 'error 22008',
    forms: first,
  },
  {
    cause: 'After a sign a field of an ISO interval can be infinite, which is out of range.',
    expression: '$1::interval',
    operands: [['text', 'P-infD']],
    server: 'error 22015',
    forms: first,
  },
  {
    cause: 'A date with an era before it was refused.',
    expression: '$1::date',
    operands: [['text', 'AD 20000102']],
    server: 'value 2000-01-02',
    forms: first,
  },
  {
    cause: 'The same before a month in letters.',
    expression: '$1::date',
    operands: [['text', 'BC Jan 2 2000']],
    server: 'value 2000-01-02 BC',
    forms: first,
  },
  {
    cause: 'The same for a timestamp.',
    expression: '$1::timestamp',
    operands: [['text', 'BC 2000 01 02']],
    server: 'value 2000-01-02 00:00:00 BC',
    forms: first,
  },
  {
    cause: 'The same where the session reads the day first.',
    expression: '$1::date',
    operands: [['text', 'AD 01 02 2000']],
    server: 'value 2000-02-01',
    forms: first,
    settings: {
      sql: "SET DateStyle='ISO, DMY'",
      context: { dateStyle: { format: 'ISO', order: 'DMY' } },
    },
  },
  {
    cause: 'A date in one field with its parts delimited is refused after an era.',
    expression: '$1::date',
    operands: [['text', 'BC 2000-01-01']],
    server: 'error 22007',
    forms: first,
  },
  {
    cause: 'An hour alone after a date in fields is refused.',
    expression: '$1::timestamp',
    operands: [['text', '2000 01 12:']],
    server: 'error 22007',
    forms: first,
  },
  {
    cause: 'A fourth delimited field after a date is refused.',
    expression: '$1::date',
    operands: [['text', '2000-01-02-03']],
    server: 'error 22007',
    forms: first,
  },
  {
    cause:
      'The cast of blank-padded elements to xml drops their padding, which the cast of one value keeps.',
    expression: '$1::xml[]',
    operands: [['char(3)[]', '{b}']],
    server: 'value {"b  "}',
    forms: first,
  },
  {
    cause: 'The same for a cast to "char", which takes the first blank.',
    expression: '$1::"char"[]',
    operands: [['char(2)[]', '{" "}']],
    server: 'value {" "}',
    forms: first,
  },
  {
    cause:
      'The search finds an element by the type’s length and not by its place in the array, which the alignment of a time with a zone puts further on.',
    expression: 'width_bucket($1, $2)',
    operands: [
      ['timetz', '23:59:59-03:30'],
      ['timetz[]', '{12:34:56+02,00:00:00+00,23:59:59-03:30}'],
    ],
    server: 'value 2',
    forms: first,
  },
  {
    cause:
      'A domain’s length is not applied to an array that has the same one, though its elements are of another type.',
    expression: '$1::varbit(2)[]::two_bits[]',
    operands: [['bit[]', '{1}']],
    server: 'value {1}',
    forms: first,
  },
  {
    cause: 'The same for one value.',
    expression: '$1::varbit(2)::two_bits',
    operands: [['bit', '1']],
    server: 'value 1',
    forms: first,
  },
  {
    cause:
      'A call of a type’s name over a value of the type is no call: the function of that name, which takes another type, is not the one.',
    expression: 'ARRAY[pg_catalog.bpchar($1)]',
    operands: [['bpchar', 'a ']],
    server: 'value {"a "}',
    forms: first,
  },
  {
    cause:
      'A call of the function xml drops a blank-padded argument’s padding, as it takes text; only a cast to xml keeps it.',
    expression: 'pg_catalog.xml($1)',
    operands: [['bpchar', 'a ']],
    server: 'value a',
    forms: first,
  },
  {
    cause:
      'A call of a type’s name is a cast where one needs no function, so that an integer keeps its bits and is not read as the longer one the function of that name takes.',
    expression: 'pg_catalog.oid($1)',
    operands: [['int4', '-1']],
    server: 'value 4294967295',
    forms: first,
  },
  {
    cause: 'The subscripts of a container that is NULL are not computed.',
    expression: '($1)[COLLATION FOR ($2)]',
    operands: [
      ['jsonb', null],
      ['int4', '1'],
    ],
    server: 'null',
    forms: first,
  },
  {
    cause: 'An operand after one that decides is not computed while the server plans.',
    expression: '($1) AND ($2)::bool',
    operands: [
      ['bool', 'f'],
      ['text', 'b'],
    ],
    server: 'value false',
    forms: first,
  },
  {
    cause: 'The same of an OR.',
    expression: '($1) OR ($2)::bool',
    operands: [
      ['bool', 't'],
      ['text', 'b'],
    ],
    server: 'value true',
    forms: first,
  },
  {
    cause: 'No code can be made for a computed element that is looked for in a multirange.',
    setup: 'CREATE TYPE text_spans AS RANGE (subtype = text)',
    expression: "concat_ws('-', VARIADIC $1) <@ $2",
    operands: [
      ['int4[]', '{1}'],
      ['text_spans_multirange', '{[a,c]}'],
    ],
    server: 'value false',
    forms: first,
  },
  {
    cause: 'The same where the range is read from text.',
    expression: '$1 <@ $2::numrange',
    operands: [
      ['numeric', 'Infinity'],
      ['text', '(1,2)'],
    ],
    server: 'value false',
    forms: first,
  },
  {
    cause: 'The same of an enum.',
    setup:
      "CREATE TYPE mood AS ENUM ('ok', 'sad'); CREATE TYPE mood_spans AS RANGE (subtype = mood)",
    expression: 'enum_first($1) <@ $2',
    operands: [
      ['mood', 'sad'],
      ['mood_spans_multirange', '{[ok,sad]}'],
    ],
    server: 'value true',
    forms: first,
  },
  {
    cause: 'A unit after a time, with no number of its own, is passed over.',
    expression: '$1::interval',
    operands: [['text', '12:34:56.7891 day']],
    server: 'value 12:34:56.7891',
    forms: first,
  },
  {
    cause: 'A dot alone is zero.',
    expression: '$1::interval',
    operands: [['text', '.']],
    server: 'value 00:00:00',
    forms: first,
  },
  {
    cause: 'An interval written as a date is out of range, not unreadable.',
    expression: '$1::interval',
    operands: [['text', '1999-12-31']],
    server: 'error 22015',
    forms: first,
  },
  {
    cause:
      'A word joined by a slash is read as a zone’s name. Its field ends at the slash, and no zone file has a name with an empty part, so no file is found and the name is no rule either.',
    expression: '$1::time',
    operands: [['text', '>a/<b>a<']],
    server: 'error 22023',
    forms: first,
  },
  {
    cause: 'The same for a clock with a zone.',
    expression: '$1::timetz',
    operands: [['text', '>a/<b>a<']],
    server: 'error 22023',
    forms: first,
  },
  {
    cause:
      'The elements of an array are read as they come, before what follows the array is found to be more.',
    expression: '$1::date[]',
    operands: [['text', '{1}x']],
    server: 'error 22007',
    forms: first,
  },
  {
    cause: 'A signed number is a zone, and one past any zone is out of range, not unreadable.',
    expression: '$1::time',
    operands: [['text', '-32768']],
    server: 'error 22009',
    forms: first,
  },
  {
    cause: 'A signed number is a zone, and one past any zone is out of range, not unreadable.',
    expression: '$1::timetz',
    operands: [['text', '-32768']],
    server: 'error 22009',
    forms: first,
  },
  {
    cause: 'A quote before a zone makes the text unreadable.',
    expression: '$1::time',
    operands: [['text', "'-1'"]],
    server: 'error 22007',
    forms: first,
  },
  {
    cause: 'A quote before a zone makes the text unreadable.',
    expression: '$1::timetz',
    operands: [['text', "'-1'"]],
    server: 'error 22007',
    forms: first,
  },
  {
    cause: 'A date whose year has three digits can stand before a time.',
    expression: '$1::time',
    operands: [['text', '001-02-03 04:05:0']],
    server: 'value 04:05:00',
    forms: first,
  },
  {
    cause: 'A date whose year has three digits can stand before a time.',
    expression: '$1::timetz',
    operands: [['text', '001-02-03 04:05:0']],
    server: 'value 04:05:00+00',
    forms: first,
  },
  {
    cause: 'A number past what a field holds is out of range, not unreadable.',
    expression: '$1::time',
    operands: [['text', '9.007199254740992e+15']],
    server: 'error 22008',
    forms: first,
  },
  {
    cause: 'A number past what a field holds is out of range, not unreadable.',
    expression: '$1::timetz',
    operands: [['text', '9.007199254740992e+15']],
    server: 'error 22008',
    forms: first,
  },
  {
    cause: 'The same where a timestamp begins so.',
    expression: '$1::timestamp',
    operands: [['text', '11111111-1111-4111-8111-111111111111']],
    server: 'error 22008',
    forms: first,
  },
  {
    cause: 'The same where one with a zone does.',
    expression: '$1::timestamptz',
    operands: [['text', '11111111-1111-4111-8111-111111111111']],
    server: 'error 22008',
    forms: first,
  },
  {
    cause: 'The same where a date does.',
    expression: '$1::date',
    operands: [['text', '11111111-1111-4111-8111-111111111111']],
    server: 'error 22008',
    forms: first,
  },
  {
    cause: 'A number out of range is told before what follows it is found to be more.',
    expression: '$1::float4',
    operands: [['text', '1e99x']],
    server: 'error 22003',
    forms: first,
  },
  {
    cause: 'The same for a longer one.',
    expression: '$1::float8',
    operands: [['text', '1e999x']],
    server: 'error 22003',
    forms: first,
  },
  {
    cause:
      'Under a declared C.UTF-8 character type and its regex character profile, every regular expression function but substring was left to the database naming nothing: only substring read the profile. Each reads it now.',
    expression: 'regexp_count($1, $2)',
    operands: [
      ['text', 'aé1'],
      ['text', '[[:alpha:]]'],
    ],
    server: 'value 2',
    forms: first,
  },
  {
    cause: 'The same for regexp_match and regexp_split_to_array, which took only the C ctype.',
    expression: 'regexp_match($1, $2)',
    operands: [
      ['text', 'Éa'],
      ['text', '[[:upper:]]'],
    ],
    server: 'value {É}',
    forms: first,
  },
  {
    cause:
      'A call of btvarstrequalimage was left to the database naming nothing, though it reads only the call’s input collation, which an oid argument never gives: it raises 42P22 always.',
    expression: 'btvarstrequalimage($1)',
    operands: [['oid', '1']],
    server: 'error 42P22',
    forms: first,
  },
  {
    cause:
      'A regular expression under the database’s default collation, whose character type is not declared, was left to the database naming nothing. It names the setting that declares it now, also where a stored CHECK over constants alone is planned whole and keeps what it waits on.',
    expression: 'regexp_instr($1, $2)',
    operands: [
      ['text', 'abc'],
      ['text', 'b'],
    ],
    server: 'value 2',
    settings: {
      sql: 'SELECT',
      context: { defaultCtype: undefined, regexCharacterProfile: undefined },
    },
    forms: first,
    open: wrong('unknown', first),
    named: 'sql.codegen.checks.defaultCtype',
  },
  {
    cause:
      'The same for case mapping, initcap and ILIKE, which under a libc ctype other than C map one character at a time as the profile’s case table and classes state.',
    expression: 'initcap($1) || ($1 ILIKE $2)::text',
    operands: [
      ['text', 'éa ÉB'],
      ['text', 'ÉA é%'],
    ],
    server: 'value Éa Ébtrue',
    forms: first,
  },
  {
    cause:
      'oidvectortypes was left to the database naming nothing, though the names it gives are the catalog’s and the search path’s, which it names now.',
    expression: 'oidvectortypes($1)',
    operands: [['oidvector', '1 2']],
    server: 'value ???, ???',
    forms: first,
    open: wrong('unknown', first),
    named: 'Metadata name rendering',
  },
  {
    cause:
      'Sine, cosine and tangent of an argument of 2^20·π/2 or more were left to the database naming nothing under the declared fdlibm: its reduction of a large argument by the bits of 2/π was not ported. It is now.',
    expression: "sin($1)::text || ' ' || cot($2)::text",
    operands: [
      ['float8', '1e22'],
      ['float8', '4294967295'],
    ],
    server: 'value -0.8522008497671888 -1.747483801890237',
    forms: first,
  },
  {
    cause:
      'A float hash of NaN was left to the database naming nothing. hashfloat8 hashes the NaN the server was compiled with, whose bits its build and platform choose; that is named now.',
    expression: 'hashfloat8($1)',
    operands: [['float8', 'NaN']],
    server: 'value -1275764840',
    forms: first,
    open: wrong('unknown', first),
    named: 'float NaN',
  },
  {
    cause:
      'A hash of a "char" past ASCII was left to the database naming nothing. hashchar reads it as a C char, signed or not as the platform has it; that is named now.',
    expression: 'hashchar($1)',
    operands: [['"char"', '\\351']],
    server: 'value 101673994',
    forms: first,
    open: wrong('unknown', first),
    named: 'signed or unsigned char',
  },
  {
    cause:
      'The bytes array_send writes for an array of a built-in type were left to the database, the element type’s OID not being passed, though the catalog fixes it for a built-in type.',
    expression: 'position($2 in array_send($1))',
    operands: [
      ['bytea[]', '{abc}'],
      ['bytea', '\\x00000011'],
    ],
    server: 'value 9',
    forms: first,
  },
  {
    cause:
      'The bytes int2vectorsend and oidvectorsend write were left to the database: only their length was computed, though every element is known and the catalog fixes the element type’s OID.',
    expression: 'int2vectorsend($1)',
    operands: [['int2vector', '-1 2']],
    server: 'value \\x000000010000000000000015000000020000000000000002ffff000000020002',
    forms: first,
  },
  {
    cause:
      'A stored CHECK reading the current user was left to the database naming nothing. It names the session’s names now.',
    expression: 'CURRENT_USER < $1',
    operands: [['text', 'a']],
    server: 'value false',
    forms: over('columns', 'constants').filter((form) => form.startsWith('stored')),
    open: wrong(
      'unknown',
      over('columns', 'constants').filter((form) => form.startsWith('stored')),
    ),
    named: 'current user',
  },
  {
    cause:
      'A stored CHECK whose domain casts the reader could not match to its text, as under JSON_VALUE, which the binder does not take, was left to the database naming nothing. It is not taken now.',
    expression: "JSON_VALUE($1, '$.a' PASSING $2::combination_checked AS x)",
    operands: [
      ['jsonb', '{"a": 1}'],
      ['int4', '2'],
    ],
    server: 'value 1',
    setup: 'CREATE DOMAIN combination_checked AS int4 CHECK (VALUE <> 0)',
    forms: first,
    open: wrong('unsupported: the binder does not take it', first),
  },
  {
    cause:
      'A text padded to a computed length past the longest string JavaScript holds made the TypeScript evaluator throw, where Rust and Go hold it and the server builds it or runs out of memory. TypeScript leaves it to the database now, naming that. Over constants the generator, which computes them in TypeScript as the server plans, left every target to the database; each target now computes the constant first, as the server does while it plans, and runs the plan the server makes of what it comes to, so Rust and Go hold it there too.',
    expression: 'bpchar($1, $2, true) IS NULL',
    operands: [
      ['bpchar', 'a'],
      ['int4', '536870916'],
    ],
    server: 'value false',
    forms: first,
    open: wrong('unknown', first),
    typescriptOnly: first,
    named: 'longest string',
  },
  {
    cause:
      'A CHECK that calls a SQL function of the deployment’s over columns was left to the database naming nothing, and a written one was not bound: the binder took no call of a function that is not a builtin, and the body of one stored as a tree was not expanded, its collation not read from its conversion to text. The planner expands it now, as inline_function does. A body kept as text is parsed under the session’s search path when the function is called, which is the database’s, and named.',
    expression: '$1 + 1',
    operands: [['int4', '1']],
    server: 'value 2',
    forms: bodies,
    open: wrong(
      'unknown',
      bodies.filter((form) => form.includes('string')),
    ),
    named: 'search path',
  },
  {
    cause:
      'A SQL function the planner does not expand, here one declared strict whose body is not strict in every node, was left to the database. fmgr_sql runs its body at each call over the arguments, and a strict one gives NULL for a NULL argument without running it.',
    expression: 'COALESCE($1, 0) + 1',
    operands: [['int4', null]],
    server: 'null',
    forms: over('immutable strict atomic bodies'),
  },
  {
    cause:
      'The same for a function declared immutable whose body is stable, which the planner does not expand either: the body runs over the argument under the session’s settings.',
    expression: '$1',
    operands: [['timestamptz', '2001-02-03 04:05:06+00']],
    server: 'value 2001-02-03 04:05:06+00',
    forms: over('atomic bodies', 'immutable strict atomic bodies'),
  },
  {
    cause:
      'The text of a range of float8 whose bound is not a whole number from 1 to 9 was left to the database naming nothing, under a declared extra_float_digits: range_out calls float8out for each bound, which renders by that setting, and only the text of an array or a row of floats read it. A range’s does now.',
    setup: 'CREATE TYPE combination_float8_range AS RANGE (subtype = float8)',
    expression: 'range_union($1, $2)',
    operands: [
      ['combination_float8_range', '[1,2.5]'],
      ['combination_float8_range', 'empty'],
    ],
    server: 'value [1,2.5]',
    forms: first,
  },
  {
    cause: 'The same for a multirange of float4, whose multirange_out calls range_out.',
    setup: 'CREATE TYPE combination_float4_range AS RANGE (subtype = float4)',
    expression: 'multirange_union($1, $2)',
    operands: [
      ['combination_float4_multirange', '{[1,2.5]}'],
      ['combination_float4_multirange', '{}'],
    ],
    server: 'value {[1,2.5]}',
    forms: first,
  },
  {
    cause:
      'The same where extra_float_digits is not declared, here a session’s 0: the text is the database’s, and the setting is named.',
    expression: 'range_union($1, $2)',
    operands: [
      ['combination_float8_range', '[1,2.5]'],
      ['combination_float8_range', 'empty'],
    ],
    server: 'value [1,2.5]',
    settings: { sql: 'SET extra_float_digits = 0', context: { extraFloatDigits: undefined } },
    forms: first,
    open: wrong('unknown', first),
    named: 'sql.codegen.checks.extraFloatDigits',
  },
]

// Expressions that are answered wrongly today, each with what is answered.
const open: readonly CombinationFixture[] = [
  {
    cause:
      'A byte that is no character fails where the padding of the text made of it is dropped, though nothing is joined by that text. The runtime holds text as characters and does not compute that text; the join no longer answers past the delimiter it lacks.',
    expression: "array_to_string('{}'::int4[], pg_catalog.bpchar($1))",
    operands: [['"char"', '\\351']],
    server: 'error 22021',
    forms: over('columns'),
    open: wrong('unimplemented', over('columns')),
  },
  {
    cause:
      'The elements of an array are read before what follows it is found to be more, so the catalog, which has no such type here, decides between its error and the one of that text.',
    expression: '$1::regtype[]',
    operands: [['text', '{abc}x']],
    server: 'error 42704',
    forms: first,
    open: wrong('unknown', first),
  },
  {
    cause:
      'Each array of a constructor is cast before they are put together, so an element that is no text fails before their shapes are compared. The runtime holds text as characters and does not compute the cast of a byte that begins none; the shapes are no longer compared past it.',
    expression: 'ARRAY[$1, $2]::char(2)[]',
    operands: [
      ['"char"[]', '{\\\\351}'],
      ['"char"[]', '{}'],
    ],
    server: 'error 22021',
    forms: over('columns'),
    open: wrong('unimplemented', over('columns')),
  },
  {
    cause:
      'The generated code of a domain’s CHECK over a field of a stored row called a function the runtime lacks. It runs now, and the value is the database’s: the stored row holds a routine’s OID, which only the catalog gives.',
    setup:
      'CREATE TYPE regproc_row AS (a regproc, b text); CREATE DOMAIN checked_integer AS int8 CHECK (VALUE > 0)',
    expression: '($1).a::checked_integer',
    operands: [['regproc_row', '(pg_backend_pid,x)']],
    server: 'value 2026',
    forms: ['stored, constants'],
    open: wrong('unknown', ['stored, constants']),
  },
  {
    cause:
      'pg_tzset looks a name up as a file first, tzload dropping one colon, so a file the deployment’s zone directory may have under the name :1 decides it; only were there none would the leading colon refuse it.',
    expression: 'timezone($1, $2)',
    operands: [
      ['text', '::1'],
      ['timestamp', '2001-02-03 00:00:00'],
    ],
    server: 'error 22023',
    forms: first,
    open: wrong('unknown', first),
  },
  {
    cause: 'The same where the interval is added in the zone.',
    expression: 'date_add($1, $2, $3)',
    operands: [
      ['timestamptz', '2001-02-03 00:00:00+00'],
      ['interval', '1 day'],
      ['text', '::1'],
    ],
    server: 'error 22023',
    forms: first,
    open: wrong('unknown', first),
  },
  {
    cause: 'The same where it is subtracted.',
    expression: 'date_subtract($1, $2, $3)',
    operands: [
      ['timestamptz', '2001-02-03 00:00:00+00'],
      ['interval', '1 day'],
      ['text', '::1'],
    ],
    server: 'error 22023',
    forms: first,
    open: wrong('unknown', first),
  },
  {
    cause: 'The same where the time is truncated in the zone.',
    expression: 'date_trunc($1, $2, $3)',
    operands: [
      ['text', 'hour'],
      ['timestamptz', '2001-02-03 00:00:00+00'],
      ['text', '::1'],
    ],
    server: 'error 22023',
    forms: first,
    open: wrong('unknown', first),
  },
  {
    cause:
      'BETWEEN is the AND of two comparisons, and the planner simplifies the first before the second: over constants it computes the comparison of aclitem arrays inside the first, which fails as aclitem has no ordering. The written form answered false, the constant the AND folds to by its second comparison, though the comparison before it was left to run first. It runs now, and what the text of an aclitem means is the database’s: the roles it names. Found by three levels: the inner BETWEEN by itself, and the outer one over its value, agree.',
    expression: '($1) BETWEEN (($2) NOT BETWEEN ($3) AND ($4)) AND ($5)',
    operands: [
      ['bool', 't'],
      ['aclitem[]', '{}'],
      ['aclitem[]', '{=r*w/postgres}'],
      ['aclitem[]', '{postgres=r/postgres,=r*w/postgres,NULL,postgres=r/postgres}'],
      ['bool', 'f'],
    ],
    server: 'error 42883',
    forms: ['written, constants'],
    open: wrong('unknown', ['written, constants']),
  },
  {
    cause:
      'The same under NOT BETWEEN, the OR of two comparisons, which answered true by its second, a constant true.',
    expression: '($1) NOT BETWEEN (($2) NOT BETWEEN ($3) AND ($4)) AND ($5)',
    operands: [
      ['bool', 't'],
      ['aclitem[]', '{postgres=r/postgres,=r*w/postgres,NULL,postgres=r/postgres}'],
      ['aclitem[]', '{}'],
      ['aclitem[]', '{=r*w/postgres}'],
      ['bool', 'f'],
    ],
    server: 'error 42883',
    forms: ['written, constants'],
    open: wrong('unknown', ['written, constants']),
  },
  {
    cause:
      'A simple CASE whose WHEN is COLLATION FOR over an aclitem array, which fails as the array has no collation, made Rust the generator does not type: the constant test value was computed in a preparation under the guard of the aclitem constant left to run first, and compared outside it. It is carried to the comparison now, and what the text of an aclitem means is the database’s.',
    expression: "CASE $1 WHEN COLLATION FOR ($2) THEN 'same' ELSE 'other' END",
    operands: [
      ['text', 'abc'],
      ['aclitem[]', '{postgres=r/postgres,=r*w/postgres,NULL}'],
    ],
    server: 'error 42804',
    forms: ['written, constants'],
    open: wrong('unknown', ['written, constants']),
  },
]

export const combinationFixtures: readonly CombinationFixture[] = [...mended, ...open]
