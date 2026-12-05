import { constantOf, type Answer, type Column } from './questions.js'

// The form the operands of an expression take. A form is how an operand is written over its
// column, whether the expression reads the rows or stands for one of them alone, and nothing else:
// a field, an element or a domain of the column is another `operand`.
export type OperandForm = {
  readonly name: string
  readonly operand: (column: Column, row: number) => string
  readonly overRows: boolean
}

export const operandForms: readonly OperandForm[] = [
  { name: 'columns', operand: (column) => column.name, overRows: true },
  { name: 'constants', operand: constantOf, overRows: false },
]

// Where our side reads the expression from: its text, or what the catalog stores of it.
export const origins = ['written', 'stored'] as const
export type Origin = (typeof origins)[number]
export const formName = (origin: Origin, operands: OperandForm): string =>
  `${origin}, ${operands.name}`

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
