import type { PGlite } from '@electric-sql/pglite'
import type { CheckExecutionContext } from '../../src/codegen/shared/check-rust-evaluator.js'
import { checkDatabaseHints } from '../../src/codegen/shared/check-diagnostics.js'
import type { EvaluatedResult } from '../../src/query/expression-evaluation.js'
import {
  answerText,
  bucketOf,
  isFinding,
  oursText,
  type Bucket,
  type FindingBucket,
  type Ours,
} from './buckets.js'
import { Lowerings, type Lowered } from './evaluate.js'
import { formName, operandForms, origins, tellingRow } from './forms.js'
import {
  askAlone,
  askRows,
  constantOf,
  createGiven,
  type Answer,
  type Column,
} from './questions.js'
import { compileEntries, outcomeOf, type Arguments, type Compiled } from './run-entries.js'

// An expression over columns: its SQL given its operands, each with the text it is compared by.
export type Question = {
  // Counted under this, and found again by it.
  readonly id: number
  readonly kind: string
  // The step it asks of, where it is one alone.
  readonly step: string | null
  // The types in it whose text the session or the catalog gives its meaning.
  readonly contextual: readonly string[]
  readonly columns: readonly Column[]
  readonly sql: (operands: readonly string[]) => string
  // Whether a row is too large to ask, given the operands.
  readonly large?: (operands: readonly string[]) => string
  // The forms it is asked in, all of them where none are named.
  readonly forms?: readonly string[]
}

export type Wrong = {
  readonly id: number
  readonly form: string
  readonly bucket: FindingBucket
  // How many of its rows are wrong so, and the one with the least text.
  readonly rows: number
  readonly row: number
  readonly expression: string
  readonly server: string
  readonly ours: string
}

export type Tally = {
  // Cases by `kind|form|bucket`.
  readonly counts: Record<string, number>
  // Cases by `bucket|why`, for the buckets that have one.
  readonly reasons: Record<string, number>
  readonly wrong: Wrong[]
}

export const emptyTally = (): Tally => ({ counts: {}, reasons: {}, wrong: [] })
const add = (counts: Record<string, number>, key: string, by: number): void => {
  counts[key] = (counts[key] ?? 0) + by
}

// What is being done and for which questions, told before it is begun, so that whoever waits knows
// what did not end. `seconds` is what it is given.
export type Progress = (phase: string, from: number, to: number, seconds: number) => void

// One case as it was decided.
export type Observed = {
  readonly id: number
  readonly form: string
  readonly row: number
  readonly server: Answer
  readonly ours: Ours
  readonly bucket: Bucket
}

const compiledAtOnce = 250
const keyOf = (value: unknown): string =>
  JSON.stringify(value, (_, item: unknown) => (typeof item === 'bigint' ? `${item}n` : item))

// A server and what is kept from one batch to the next.
export type Session = {
  readonly pg: PGlite
  readonly context: CheckExecutionContext
  readonly values: Map<string, EvaluatedResult | undefined>
}

export async function runQuestions(
  { pg, context, values }: Session,
  questions: readonly Question[],
  // The rows each question is asked over.
  rows: number,
  progress: Progress = () => {},
  observe: (seen: Observed) => void = () => {},
): Promise<Tally> {
  const tally = emptyTally()
  const columns = new Map(
    questions.flatMap((question) => question.columns).map((column) => [column.name, column]),
  )
  const all = questions.length
  progress('values', 0, all, 60)
  await createGiven(pg, [...columns.values()], rows)

  const overColumns: (readonly Answer[] | string)[] = []
  const askedAtOnce = 50
  for (let from = 0; from < all; from += askedAtOnce) {
    const asked = questions.slice(from, from + askedAtOnce)
    progress('the server, over rows', from, from + asked.length, 30)
    overColumns.push(
      ...(await askRows(
        pg,
        asked.map(({ sql, large, columns: own }) => {
          const operands = own.map((column) => `r.${column.name}`)
          return { sql: sql(operands), large: large ? large(operands) : 'false' }
        }),
      )),
    )
  }
  const taken: number[] = []
  overColumns.forEach((answers, at) => {
    if (typeof answers !== 'string') return taken.push(at)
    add(tally.counts, `${questions[at]!.kind}||refused by the server`, 1)
    add(tally.reasons, `refused by the server|${answers}`, 1)
    return undefined
  })
  // Rows of equal values are one case, and the first stands for them.
  const distinctRows = (question: Question): number[] => {
    const seen = new Set<string>()
    return [...Array(rows).keys()].filter((row) => {
      const key = keyOf(question.columns.map((column) => column.texts[row] ?? null))
      return !seen.has(key) && !!seen.add(key)
    })
  }

  const cases = operandForms.map((form) => {
    const asked = taken.filter(
      (at) =>
        (questions[at]!.forms?.includes(form.name) ?? true) &&
        (form.overRows || (overColumns[at] as Answer[]).some((answer) => answer.kind !== 'large')),
    )
    const telling = asked.map((at) =>
      form.overRows ? -1 : tellingRow(overColumns[at] as Answer[]),
    )
    return {
      form,
      asked,
      telling,
      expressions: asked.map((at, index) =>
        questions[at]!.sql(
          questions[at]!.columns.map((column) => form.operand(column, telling[index]!)),
        ),
      ),
      answers: [] as (readonly Answer[])[],
    }
  })
  for (const { form, asked, expressions, answers } of cases)
    for (let from = 0; from < asked.length; from += askedAtOnce) {
      const to = Math.min(from + askedAtOnce, asked.length)
      if (form.overRows) {
        answers.push(...asked.slice(from, to).map((at) => overColumns[at] as Answer[]))
        continue
      }
      progress('the server, alone', asked[from]!, asked[to - 1]! + 1, 30)
      answers.push(...(await askAlone(pg, expressions.slice(from, to))).map((answer) => [answer]))
    }

  progress('our lowering', 0, all, 400)
  const lowerings = await Lowerings.over(
    pg,
    context,
    [...columns.values()].map((column) => `${column.name} ${column.spelled}`),
    cases.flatMap((item) => item.expressions),
  )
  // The written ones first, a few at a time: what the lowering computes of them it has for the stored
  // ones, which are lowered all at once.
  const written = cases.map((item) => lowerings.written(item.expressions))
  const stored = lowerings.stored()
  let storedBefore = 0
  const lowered = cases.flatMap((item, index) => {
    const own = stored.slice(storedBefore, (storedBefore += item.asked.length))
    return origins.map((origin) => ({
      ...item,
      origin,
      entries: origin === 'written' ? written[index]! : own,
    }))
  })
  const given = givenValues(lowerings, [...columns.values()], values)

  // Equal trees are one entry: the stored form is mostly what was written.
  progress('our compilation', 0, all, 400)
  const positions = new Map<string, number>()
  const entries: Extract<Lowered, { entry: unknown }>[] = []
  const positionOf = (item: Lowered): number | null => {
    if (!('entry' in item)) return null
    const key = keyOf(item.entry)
    if (!positions.has(key)) {
      positions.set(key, entries.length)
      entries.push(item)
    }
    return positions.get(key)!
  }
  const indexed = lowered.map((group) => ({
    ...group,
    positions: group.entries.map(positionOf),
  }))
  const compiled: Compiled[] = entries.map((item) => {
    const outcome = item.computed === undefined ? null : outcomeOf(item.computed)
    return outcome === null
      ? { kind: 'threw', message: 'not compiled' }
      : { kind: 'entry', inputs: [], run: () => outcome }
  })
  const left = [...entries.keys()].filter((at) => entries[at]!.computed === undefined)
  for (let from = 0; from < left.length; from += compiledAtOnce) {
    const together = left.slice(from, from + compiledAtOnce)
    compileEntries(
      together.map((at) => entries[at]!.entry),
      context,
    ).forEach((entry, at) => (compiled[together[at]!] = entry))
  }

  // What each entry that left a result to the database names as deciding it.
  const deciding = new Map<number, string>()
  const decides = (position: number, item: Lowered): string => {
    if (!deciding.has(position))
      deciding.set(
        position,
        'entry' in item ? checkDatabaseHints(item.entry.expression, context).trim() : '',
      )
    return deciding.get(position)!
  }
  for (const {
    origin,
    form,
    asked,
    telling,
    expressions,
    answers,
    entries: own,
    positions: at,
  } of indexed) {
    own.forEach((item, position) => {
      const question = questions[asked[position]!]!
      const entry = at[position] === null ? null : compiled[at[position]!]!
      const found = new Map<FindingBucket, Wrong & { size: number }>()
      progress('our evaluation', asked[position]!, asked[position]! + 1, 20)
      for (const row of form.overRows ? distinctRows(question) : [0]) {
        const server = answers[position]![row]!
        const args = argumentsOf(entry, question, form.overRows ? row : null, given, server)
        const ours: Ours =
          server.kind === 'large' ? { kind: 'unknown' } : oursOf(item, entry, args, server)
        const bucket: Bucket = bucketOf(server, ours)
        add(tally.counts, `${question.kind}|${formName(origin, form)}|${bucket}`, 1)
        observe({
          id: question.id,
          form: formName(origin, form),
          row: form.overRows ? row : telling[position]!,
          server,
          ours,
          bucket,
        })
        if (bucket === 'undecided by the database')
          add(
            tally.reasons,
            `${bucket}|${
              decides(at[position]!, item) ||
              (question.contextual.length > 0
                ? `what the text of ${question.contextual.join(', ')} means`
                : `nothing is named, under ${question.step ?? question.kind}`)
            }`,
            1,
          )
        else if (bucket === 'unsupported')
          add(
            tally.reasons,
            `${bucket}|${reasonOf(ours)}, under ${question.step ?? question.kind}`,
            1,
          )
        else if (bucket === 'over budget') add(tally.reasons, `${bucket}|the length asked for`, 1)
        if (!isFinding(bucket)) continue
        const shownRow = form.overRows ? row : telling[position]!
        const size = question.columns.reduce(
          (sum, column) => sum + (column.texts[shownRow]?.length ?? 0),
          0,
        )
        const known = found.get(bucket)
        found.set(bucket, {
          ...(known && known.size <= size
            ? known
            : {
                id: question.id,
                form: formName(origin, form),
                bucket,
                row: shownRow,
                expression: form.overRows
                  ? question.sql(question.columns.map((column) => constantOf(column, row)))
                  : expressions[position]!,
                server: answerText(server),
                ours: oursText(ours),
                size,
              }),
          rows: (known?.rows ?? 0) + 1,
        })
      }
      for (const { size: _, ...wrong } of found.values()) tally.wrong.push(wrong)
    })
  }

  return tally
}

type Given = ReadonlyMap<string, readonly (EvaluatedResult | undefined)[]>

// Each column's values as the evaluator reads its own literals of them, by row.
function givenValues(
  lowerings: Lowerings,
  columns: readonly Column[],
  // What the literals of earlier batches gave; a literal's value is its own.
  values: Map<string, EvaluatedResult | undefined>,
): Given {
  const literals = [
    ...new Set(columns.flatMap((column) => column.texts.map((_, row) => constantOf(column, row)))),
  ].filter((item) => !values.has(item))
  lowerings.values(literals).forEach((value, at) => values.set(literals[at]!, value))
  return new Map(
    columns.map((column) => [
      column.name,
      column.texts.map((_, row) => values.get(constantOf(column, row))),
    ]),
  )
}

// The values an entry reads, the expected text among them where it compares with it; null where
// the evaluator reads no value of one of them.
function argumentsOf(
  entry: Compiled | null,
  question: Question,
  row: number | null,
  given: Given,
  server: Answer,
): Arguments | null {
  if (entry === null || entry.kind !== 'entry') return null
  const args = new Map<string, EvaluatedResult>([
    ['expected', { kind: 'Value', value: server.kind === 'value' ? server.text : '' }],
  ])
  if (row !== null)
    for (const column of question.columns) {
      const value = given.get(column.name)?.[row]
      if (value !== undefined) args.set(column.name, value)
    }
  return entry.inputs.every((input) => args.has(input.name)) ? args : null
}

function oursOf(
  item: Lowered,
  entry: Compiled | null,
  args: Arguments | null,
  server: Answer,
): Ours {
  if (item.kind === 'unbound') return { kind: 'unsupported', reason: item.reason }
  if (item.kind === 'threw' || item.kind === 'refused') return item
  if (entry!.kind !== 'entry') return entry!
  if (args === null) return { kind: 'unsupported', reason: 'a value it reads' }
  const outcome = entry!.run(args)
  if (item.kind === 'value' || outcome.kind !== 'value') return outcome
  // A comparison tells whether the text is the server's, and no more.
  if (outcome.text === 'true' && server.kind === 'value') return server
  return { kind: 'value', text: server.kind === 'value' ? '(another)' : '(a value)' }
}

const reasonOf = (ours: Ours): string =>
  ours.kind === 'unsupported' ? ours.reason : 'the evaluator leaves the value out'
