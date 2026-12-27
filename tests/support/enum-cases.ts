import type { Client } from 'pg'

// Enum types and texts of their labels, for the suites that hold a language's enums against the server's.

/** A label as long as the server lets one be. */
export const longestLabel = 'x'.repeat(63)

/** The labels of each type, in the type's order. */
export const enumLabels = {
  'app.level': ['low', 'mid', 'high'],
  'app.mood': ['low', 'sad'],
  'app.backward': ['b', 'a'],
  'app.none': [],
  'app.one': [''],
  'app.odd': [
    'a "quote"',
    '',
    'toString',
    '__proto__',
    'constructor',
    'with space',
    "it's",
    'back\\slash',
    longestLabel,
    'self',
    '1st',
    'compare',
    'parse',
    'NULL',
    '{a,b}',
    'case',
  ],
  // Labels with no letter or digit, each alone, since in some languages they come to one name.
  'app.accented': ['é'],
  'app.sign': ['('],
  // Labels that come to one name in some languages, and one with the name such a label is given.
  'app.clash': ['a', 'a!', 'a2', 'A', 'self', 'Self', '+', '-'],
  // The name of a type of another schema.
  level: ['mid', 'low', 'other'],
} as const satisfies Record<string, readonly string[]>
export type EnumName = keyof typeof enumLabels
export const enumNames = Object.keys(enumLabels) as EnumName[]

const literal = (text: string): string => `'${text.replaceAll("'", "''")}'`

/** The types, and those that hold one: a range, a domain and a composite. */
export const enumFixture = `CREATE SCHEMA app;
${enumNames
  .map((name) => `CREATE TYPE ${name} AS ENUM (${enumLabels[name].map(literal).join(', ')});`)
  .join('\n')}
CREATE TYPE app.level_range AS RANGE (subtype = app.level);
CREATE DOMAIN app.least AS app.level CHECK (VALUE >= 'mid');
CREATE TYPE app.pair AS (one app.level, many app.level[]);
`

/** Texts each type is read from: its labels, and what is none. */
export const enumTexts = (name: EnumName): readonly string[] => [
  ...new Set([
    ...enumLabels[name],
    'low',
    'LOW',
    ' low',
    'low ',
    'nope',
    '',
    'é',
    'a "b"',
    'hasOwnProperty',
    `${longestLabel}x`,
  ]),
]

export type EnumAnswer = 'read' | { readonly code: string; readonly message: string }

/** What the server makes of each text of a type. */
export const enumAnswers = async (client: Client, name: EnumName): Promise<EnumAnswer[]> => {
  const answers: EnumAnswer[] = []
  for (const text of enumTexts(name))
    answers.push(
      await client.query(`SELECT $1::${name}`, [text]).then(
        () => 'read' as const,
        ({ code, message }: { code: string; message: string }) => ({ code, message }),
      ),
    )
  return answers
}

/** The server's order of each two labels of a type, by its labels' order. */
export const enumOrder = async (client: Client, name: EnumName): Promise<number[][]> => {
  const { rows } = await client.query<{ row: number[] }>(
    `SELECT array_agg(enum_cmp(l, r) ORDER BY r) AS row
       FROM unnest(enum_range(NULL::${name})) l, unnest(enum_range(NULL::${name})) r GROUP BY l ORDER BY l`,
  )
  return rows.map(({ row }) => row.map(Math.sign))
}

/** Labels a type is given after its code was generated, one of them between two it had. */
export const addedLabels = `ALTER TYPE app.level ADD VALUE 'lowmid' BEFORE 'mid';
ALTER TYPE app.level ADD VALUE 'top';
`
