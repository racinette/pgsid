import type { Client } from 'pg'

// Range texts of each type a target's ranges are held against the server's by: which of them the server
// refuses and what it stores for the rest, and how it orders every two.

export const rangeFixture = `CREATE TYPE floatrange AS RANGE (subtype = float8);
CREATE TYPE int4r2 AS RANGE (subtype = int4);
CREATE TYPE textrange_c AS RANGE (subtype = text, collation = "C");
CREATE TYPE textrange_d AS RANGE (subtype = text);
CREATE TYPE textrange_u AS RANGE (subtype = text, collation = "en_US");
`

const temporal = (day: (n: number) => string): string[] => [
  `[${day(1)},${day(2)})`,
  `[${day(1)},${day(2)}]`,
  `(${day(1)},${day(2)}]`,
  `[${day(2)},${day(1)})`,
  `[${day(1)},${day(1)}]`,
  `(${day(1)},${day(1)}]`,
  `[${day(1)},infinity]`,
  `[${day(1)},infinity)`,
  `(-infinity,${day(1)}]`,
  '[-infinity,infinity]',
  `[${day(1)},)`,
  `(,${day(2)}]`,
  '(,)',
  'empty',
]

const integer = [
  '[1,5]',
  '[1,6)',
  '(0,5]',
  '(,5]',
  '(,6)',
  '[3,3)',
  '(3,4)',
  '[3,3]',
  '[5,1]',
  '[1,)',
  '(0,)',
  '(,)',
  'empty',
  ' [ 1 , 5 ] ',
  '[1,5',
  '[1,x)',
  '[1,2,3)',
]
const words = [
  '[a,b)',
  '[B,a]',
  '[b,a]',
  '[a,a]',
  '(a,a)',
  '[e,é]',
  '["",a)',
  '[,a)',
  '["a, b","c \\" d"]',
  '["NULL",)',
  'empty',
]

/** The texts read as each range type. */
export const rangeTexts: Readonly<Record<string, readonly string[]>> = {
  int4range: [
    ...integer,
    '[1,2147483647]',
    '[1,2147483647)',
    '(2147483647,)',
    '[-2147483648,2147483647)',
    '[1,2147483648)',
  ],
  int8range: [
    ...integer,
    '[1,9223372036854775807]',
    '(9223372036854775806,9223372036854775807)',
    '[-9223372036854775808,9223372036854775807)',
  ],
  numrange: [
    '[1,5]',
    '[1.0,5.00)',
    '[1,5)',
    '(1,5]',
    '(3,3]',
    '[3,3]',
    '[3.0,3.00]',
    '[2,1]',
    '[1,NaN]',
    '[1,Infinity]',
    '[1,)',
    '(,)',
    'empty',
  ],
  daterange: temporal((n) => `2026-01-0${n}`),
  tsrange: temporal((n) => `2026-01-0${n}T10:20:30.${n}`),
  tstzrange: [
    ...temporal((n) => `2026-01-0${n}T10:20:30+0${n}:00`),
    '[2026-01-01T00:00:00Z,2026-01-01T05:30:00+05:30]',
  ],
  floatrange: [
    '[-0,0]',
    '[0,-0]',
    '[1,NaN]',
    '[NaN,NaN]',
    '(1e-7,1e300)',
    '[-Infinity,Infinity]',
    '[2,1)',
    '(,)',
    'empty',
  ],
  int4r2: ['(3,4)', '[1,5]', '[1,6)', '(3,3)', '[5,1]', '(1,2147483647]', '(,)', 'empty'],
  textrange_c: words,
}

/** The texts read as each multirange type. */
export const multirangeTexts: Readonly<Record<string, readonly string[]>> = {
  int4multirange: [
    '{[5,7),[1,3),[2,4)}',
    '{[1,4),[5,7)}',
    '{[1,3),[3,5)}',
    '{empty,[1,2)}',
    '{}',
    '{empty}',
    '{(,3],[10,)}',
    ' { [1,2) , [4,5) } ',
    '{(,)}',
    '{[1,2)',
    '{[5,1)}',
    '{[1,2),}',
  ],
  nummultirange: [
    '{[1,3),(3,5)}',
    '{[1,3],(3,5)}',
    '{[1.0,2.0],[1.00,2.00]}',
    '{[1.0,2.0),[2.00,3)}',
    '{(1,2),[1,1]}',
    '{}',
  ],
  int4multirange2: ['{[1,2],[3,4]}', '{[1,3),[3,4]}', '{(1,2),(2,3)}'],
  textmultirange_c: ['{[a,b),[B,C]}', '{[a,b],[b,"é"]}', '{[a,c),["a b",d)}', '{}'],
}

export interface RangeAnswers {
  // The server's text of each of the type's texts, or the SQLSTATE that refuses it.
  readonly stored: readonly (
    { readonly text: string } | { readonly refused: string; readonly message: string }
  )[]
  // The server's order of every two that it takes, by their places among them.
  readonly order: readonly (readonly number[])[]
}

/** The name on the server of the types these cases call after it. */
export const serverRangeType = (type: string): string =>
  ({ int4multirange2: 'int4r2_multirange', textmultirange_c: 'textmultirange_c' })[type] ?? type

/** What the server makes of each text of a type, on a connection whose styles are the ones given. */
export async function rangeAnswers(
  client: Pick<Client, 'query'>,
  type: string,
  texts: readonly string[],
): Promise<RangeAnswers> {
  const name = serverRangeType(type)
  const stored: RangeAnswers['stored'][number][] = []
  for (const text of texts)
    stored.push(
      await client.query<{ text: string }>(`SELECT $1::${name}::text AS text`, [text]).then(
        ({ rows }) => ({ text: rows[0]!.text }),
        (error: { code: string; message: string }) => ({
          refused: error.code,
          message: error.message,
        }),
      ),
    )
  const taken = texts.filter((_, index) => 'text' in stored[index]!)
  const compare = type.includes('multirange') ? 'multirange_cmp' : 'range_cmp'
  const { rows } = await client.query<{ order: number }>(
    `SELECT sign(${compare}(a.text::${name}, b.text::${name}))::int AS order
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
