import type { PGlite } from '@electric-sql/pglite'
import { literal, quoted } from './catalog.js'
import { constantOf, type Answer, type Column } from './questions.js'

// A column of another type that holds a value of the operand's type, the operand being read out of
// it: its type, by the spelling of the operand's, and what makes that type.
export type Holder = {
  readonly spelled: (spelled: string) => string
  // The statement that makes the type, where the catalog does not have it already.
  readonly made: ((spelled: string) => string) | null
  // A value of the column, of a constant of the operand's type.
  readonly value: (constant: string, spelled: string) => string
  // Why the type cannot be held so, asked of the server, where the statement that makes the
  // holding type does not tell: null where it can.
  readonly refused?: (pg: PGlite, spelled: string) => Promise<string | null>
}

// A routine whose body is the expression, called with the columns.
export type Body = {
  readonly made: (name: string, types: readonly string[], expression: string) => string
}

// The form the operands of an expression take: how an operand is written over its column, given the
// column's reference, whether the expression reads the rows or stands for one of them alone, the
// column it reads in place of one of the operand's type, and the routine whose body it is.
export type OperandForm = {
  readonly name: string
  readonly operand: (column: Column, row: number, reference: string) => string
  readonly overRows: boolean
  readonly holder?: Holder
  readonly body?: Body
  readonly reach: Reach
  // Why it is asked over fewer combinations than every one.
  readonly cut?: string
}

// The name a type made for a form takes, of the spelling of the type it holds.
const madeName = (what: string, spelled: string): string => {
  const name = `${what} of ${spelled}`
  // A longer name would be cut by the server, and two types could meet under one.
  if (new TextEncoder().encode(name).length > 63) throw new Error(`No name for the ${name}`)
  return quoted(name)
}

// How a routine is declared: as a user gets it saying nothing, and as one is commonly written for a
// CHECK. Whether the planner puts its body in place of the call is then a question of the body: its
// volatility, its strictness, how often it reads each parameter.
const declarations = [
  { name: '', declared: 'RETURNS text LANGUAGE sql' },
  { name: 'immutable strict ', declared: 'RETURNS text LANGUAGE sql IMMUTABLE STRICT' },
] as const
const signature = (name: string, types: readonly string[]): string =>
  `${quoted(name)}(${types.join(',')})`

// Which combinations a form is asked over: every one, the steps by themselves and the pairs that are
// asked over constants too, or the steps by themselves alone.
export type Reach = 'every pair' | 'pairs over constants' | 'single steps'

const representative =
  'a pair asked over constants stands for the pairs of its kind and types, which a form that reads another column changes alike'

export const operandForms: readonly OperandForm[] = [
  {
    name: 'columns',
    operand: (_, __, reference) => reference,
    overRows: true,
    reach: 'every pair',
  },
  {
    name: 'constants',
    operand: constantOf,
    overRows: false,
    reach: 'pairs over constants',
    cut: 'the planner computes constants as it computes them in every pair of the kind',
  },
  {
    name: 'fields',
    operand: (_, __, reference) => `(${reference}).f`,
    overRows: true,
    holder: {
      spelled: (spelled) => madeName('row', spelled),
      made: (spelled) => `CREATE TYPE ${madeName('row', spelled)} AS (f ${spelled})`,
      value: (constant, spelled) => `ROW(${constant})::${madeName('row', spelled)}`,
    },
    reach: 'pairs over constants',
    cut: representative,
  },
  {
    name: 'elements',
    operand: (_, __, reference) => `(${reference})[1]`,
    overRows: true,
    holder: {
      spelled: (spelled) => `${spelled}[]`,
      made: null,
      value: (constant, spelled) => `ARRAY[${constant}]::${spelled}[]`,
      // An array of an array is the array itself: only a type that has an array type of its own
      // is an element.
      refused: async (pg, spelled) =>
        (
          await pg.query<{ none: boolean }>(
            `SELECT typarray = 0 AS none FROM pg_type WHERE oid = ${literal(spelled)}::regtype`,
          )
        ).rows[0]!.none
          ? 'it has no array type'
          : null,
    },
    reach: 'pairs over constants',
    cut: representative,
  },
  {
    name: 'domains',
    operand: (_, __, reference) => reference,
    overRows: true,
    holder: {
      spelled: (spelled) => madeName('domain', spelled),
      made: (spelled) => `CREATE DOMAIN ${madeName('domain', spelled)} AS ${spelled}`,
      value: (constant, spelled) => `(${constant})::${madeName('domain', spelled)}`,
    },
    reach: 'pairs over constants',
    cut: representative,
  },
  ...declarations.flatMap(({ name, declared }): OperandForm[] => [
    {
      name: `${name}string bodies`,
      operand: (_, __, reference) => reference,
      overRows: true,
      body: {
        made: (routine, types, expression) =>
          `CREATE FUNCTION ${signature(routine, types)} ${declared} AS ${literal(`SELECT ${expression}`)}`,
      },
      reach: 'single steps',
      cut: 'our side takes no call of a user’s SQL function over columns, so no pair tells more than its steps do',
    },
    {
      name: `${name}atomic bodies`,
      operand: (_, __, reference) => reference,
      overRows: true,
      body: {
        made: (routine, types, expression) =>
          `CREATE FUNCTION ${signature(routine, types)} ${declared} BEGIN ATOMIC SELECT ${expression}; END`,
      },
      reach: 'single steps',
      cut: 'our side takes no call of a user’s SQL function over columns, so no pair tells more than its steps do',
    },
  ]),
]

// The forms a combination is asked in: of a step by itself, or of one over another, and whether
// that pair is asked over constants.
export const formsOver = (single: boolean, constants: boolean): string[] =>
  operandForms
    .filter(
      ({ reach }) =>
        single || reach === 'every pair' || (reach === 'pairs over constants' && constants),
    )
    .map((form) => form.name)

// Where our side reads the expression from: its text, or what the catalog stores of it.
export const origins = ['written', 'stored'] as const
export type Origin = (typeof origins)[number]
export const formName = (origin: Origin, operands: OperandForm): string =>
  `${origin}, ${operands.name}`

// The names of the forms of the operand forms named, as each origin reads them.
export const formsOf = (operands: readonly string[]): string[] =>
  operandForms
    .filter((form) => operands.includes(form.name))
    .flatMap((form) => origins.map((origin) => formName(origin, form)))

// The row that stands for the others where an expression is of constants: the one that tells most,
// so a value before an error and an empty or NULL result last.
export function tellingRow(answers: readonly Answer[]): number {
  const rank = (answer: Answer): number => {
    if (answer.kind === 'large') return 4
    if (answer.kind === 'null') return 3
    if (answer.kind === 'error') return 1
    return answer.text === '' ? 2 : 0
  }
  return answers.reduce(
    (best, answer, row) => (rank(answer) < rank(answers[best]!) ? row : best),
    0,
  )
}
