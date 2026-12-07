import type { CheckExecutionContext } from '../../src/codegen/shared/check-rust-evaluator.js'
import type { Observed, Question } from './batch.js'
import { answerText, oursText } from './buckets.js'
import { formName, operandForms, origins } from './forms.js'

// An expression our side answered wrongly, or still does, with the server's answer. It is kept
// after it is mended and asked in every form it names.
export type CombinationFixture = {
  // What is wrong, or was, in a sentence.
  readonly cause: string
  // The expression over `$1`, `$2` and so on, which stand for the operands: a constant of the type
  // or a column of it, by the form.
  readonly expression: string
  readonly operands: readonly (readonly [type: string, text: string | null])[]
  // `value` and the text of it, `null`, or `error` and the SQLSTATE.
  readonly server: string
  // The types and functions it takes.
  readonly setup?: string
  // Where the session is not the one the others run in: how it is made so, and as it is declared.
  readonly settings?: { readonly sql: string; readonly context: CheckExecutionContext }
  // All of them where none are named.
  readonly forms?: readonly string[]
  // Known to be wrong: what our side answers today in each form that is.
  readonly open?: Readonly<Record<string, string>>
  // The forms where what `open` marks is TypeScript's alone, a value its platform cannot hold,
  // which Rust and Go hold and answer as the server does.
  readonly typescriptOnly?: readonly string[]
  // Where our side leaves the answer to the database: words of what it names as deciding it.
  readonly named?: string
}

export const everyForm: readonly string[] = operandForms.flatMap((operands) =>
  origins.map((origin) => formName(origin, operands)),
)

const placeholder = /\$(\d+)/gu

export const fixtureQuestion = (
  { expression, operands, forms }: CombinationFixture,
  id: number,
): Question => ({
  id,
  kind: 'fixture',
  step: null,
  steps: 'fixture',
  contextual: [],
  // The operand forms of the forms it names, which are all it is compared in.
  ...(forms === undefined
    ? {}
    : {
        forms: operandForms
          .filter((form) => origins.some((origin) => forms.includes(formName(origin, form))))
          .map((form) => form.name),
      }),
  columns: operands.map(([spelled, text], at) => ({
    name: `x${id}_${at}`,
    spelled,
    texts: [text],
  })),
  sql: (given) =>
    `(${expression.replace(placeholder, (_, at: string) => given[Number(at) - 1]!)})::text`,
})

// What the observed answers say against the entries: an answer the server does not give, one of
// ours that is neither the server's nor the one marked, and a mark on what agrees by now.
export function complaints(
  fixtures: readonly CombinationFixture[],
  observed: readonly Observed[],
): string[] {
  const found: string[] = []
  fixtures.forEach((fixture, id) => {
    const say = (form: string, what: string): void => {
      found.push(`${fixture.expression} (${form}): ${what}`)
    }
    const forms = fixture.forms ?? everyForm
    for (const form of Object.keys(fixture.open ?? {}))
      if (!forms.includes(form)) say(form, 'marked in a form it does not name')
    for (const form of forms) {
      const seen = observed.find((item) => item.id === id && item.form === form)
      if (seen === undefined) {
        say(form, 'not asked')
        continue
      }
      const server = answerText(seen.server),
        ours = oursText(seen.ours),
        marked = fixture.open?.[form]
      if (server !== fixture.server) say(form, `the server answers ${server}`)
      if (
        fixture.named !== undefined &&
        seen.bucket === 'undecided by the database' &&
        !seen.named.includes(fixture.named)
      )
        say(form, `names ${seen.named === '' ? 'nothing' : seen.named}, not ${fixture.named}`)
      if (seen.bucket === 'agrees') {
        if (marked !== undefined) say(form, 'marked as open, and agrees with the server')
      } else if (ours !== marked) say(form, `${ours}, not ${marked ?? fixture.server}`)
    }
  })
  return found
}

// What tells one fixture's settings from another's. A context key set to undefined takes back a
// setting the base context declares, so it differs from a key left out.
export const settingsKey = (settings: CombinationFixture['settings']): string =>
  JSON.stringify(settings ?? null, (_, value: unknown) =>
    value === undefined ? { undeclared: true } : value,
  )
