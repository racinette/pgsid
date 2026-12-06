import type { PGlite } from '@electric-sql/pglite'
import type { CheckExecutionContext } from '../../src/codegen/shared/check-rust-evaluator.js'
import { checkDatabaseHints } from '../../src/codegen/shared/check-diagnostics.js'
import {
  mergedRequirement,
  requirementMessage,
  type EvaluatedResult,
} from '../../src/query/expression-evaluation.js'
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
import { quoted } from './catalog.js'
import {
  formName,
  operandForms,
  origins,
  tellingRow,
  type Holder,
  type OperandForm,
  type Origin,
} from './forms.js'
import {
  askAlone,
  askRows,
  constantOf,
  createGiven,
  type Answer,
  type Column,
} from './questions.js'
import {
  compileEntries,
  outcomeOf,
  type Arguments,
  type Compiled,
  type Outcome,
} from './run-entries.js'

// An expression over columns: its SQL given its operands, each with the text it is compared by.
export type Question = {
  // Counted under this, and found again by it.
  readonly id: number
  readonly kind: string
  // The step it asks of, where it is one alone.
  readonly step: string | null
  // The steps it is made of, the outer first.
  readonly steps: string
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
  // Expressions a form is not asked in, as a type of their operands cannot take it, by
  // `form|type|why`.
  readonly untaken: Record<string, number>
  readonly wrong: Wrong[]
}

// Under `reasons`: the cases left to the database whose entry names nothing that decides them, by
// form.
export const unnamed = 'named by nothing'
// Under `reasons`: of those, the ones whose question's types are none whose text the database gives
// its meaning, by the call of the runtime that first gave the result left to the database, and by
// that call and the steps of the question.
export const unnamedBy = 'named by nothing, made by'

export const emptyTally = (): Tally => ({ counts: {}, reasons: {}, untaken: {}, wrong: [] })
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
  // What our side names as deciding a case left to the database; empty where it names nothing.
  readonly named: string
}

const compiledAtOnce = 250
const askedAtOnce = 50
const keyOf = (value: unknown): string =>
  JSON.stringify(value, (_, item: unknown) => (typeof item === 'bigint' ? `${item}n` : item))

// A server and what is kept from one batch to the next.
export type Session = {
  readonly pg: PGlite
  readonly context: CheckExecutionContext
  readonly values: Map<string, EvaluatedResult | undefined>
}

const codeOf = (cause: unknown): string => {
  const code = (cause as { code?: unknown } | null)?.code
  if (typeof code !== 'string') throw cause
  return code
}

// The column of a form's own that holds a column's values, or why its type cannot be held so.
export async function heldColumn(
  pg: PGlite,
  holder: Holder,
  column: Column,
): Promise<Column | string> {
  if (holder.made !== null)
    try {
      await pg.exec(holder.made(column.spelled))
    } catch (cause) {
      const code = codeOf(cause)
      // Made by an earlier batch.
      if (code !== '42710') return `SQLSTATE ${code}`
    }
  const refused = (await holder.refused?.(pg, column.spelled)) ?? null
  if (refused !== null) return refused
  return {
    name: column.name,
    spelled: holder.spelled(column.spelled),
    texts: column.texts,
    holds: { spelled: column.spelled, value: (constant) => holder.value(constant, column.spelled) },
  }
}

// The name of the routine a form makes of a question.
export const routineName = (form: OperandForm, question: Question): string =>
  `${form.name} ${question.id}`

export async function runQuestions(
  { pg, context, values }: Session,
  questions: readonly Question[],
  // The rows each question is asked over.
  rows: number,
  progress: Progress = () => {},
  observe: (seen: Observed) => void = () => {},
): Promise<Tally> {
  const made: string[] = []
  try {
    return await runMade({ pg, context, values }, questions, rows, progress, observe, made)
  } finally {
    // The CHECKs that call them go with them.
    if (made.length > 0)
      await pg.exec(made.map((routine) => `DROP FUNCTION IF EXISTS ${routine} CASCADE;`).join(''))
  }
}

async function runMade(
  { pg, context, values }: Session,
  questions: readonly Question[],
  rows: number,
  progress: Progress,
  observe: (seen: Observed) => void,
  // The routines made, by signature.
  made: string[],
): Promise<Tally> {
  const tally = emptyTally()
  const columns = new Map(
    questions.flatMap((question) => question.columns).map((column) => [column.name, column]),
  )
  const all = questions.length
  progress('values', 0, all, 60)
  await createGiven(pg, [...columns.values()], rows)

  // The server's answers over the rows of `given` as it stands, for the questions at the positions;
  // a SQLSTATE where it does not take one.
  const askOver = async (
    positions: readonly number[],
    asked: (question: Question) => { readonly sql: string; readonly large: string },
  ): Promise<(readonly Answer[] | string)[]> => {
    const answers: (readonly Answer[] | string)[] = []
    for (let from = 0; from < positions.length; from += askedAtOnce) {
      const part = positions.slice(from, from + askedAtOnce)
      progress('the server, over rows', part[0]!, part.at(-1)! + 1, 30)
      answers.push(
        ...(await askRows(
          pg,
          part.map((at) => asked(questions[at]!)),
        )),
      )
    }
    return answers
  }
  const plainly = (question: Question, operands: readonly string[]) => ({
    sql: question.sql(operands),
    large: question.large ? question.large(operands) : 'false',
  })
  const references = (question: Question): string[] =>
    question.columns.map((column) => `r.${column.name}`)
  const overColumns = await askOver([...questions.keys()], (question) =>
    plainly(question, references(question)),
  )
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
  // A question the server does not take in a form, though it takes it over the columns, in each
  // origin.
  const refusedIn = (form: OperandForm, question: Question, why: string): void => {
    for (const origin of origins)
      add(tally.counts, `${question.kind}|${formName(origin, form)}|refused by the server`, 1)
    add(
      tally.reasons,
      `refused by the server|${why}, ${form.name}, under ${question.step ?? question.kind}`,
      2,
    )
  }

  // The columns of a form that reads others, by the name of the column of the operand's type.
  const held = new Map<OperandForm, Map<string, Column | string>>()
  progress('the types of the forms', 0, all, 120)
  for (const form of operandForms) {
    if (form.holder === undefined) continue
    const own = new Map<string, Column | string>()
    for (const column of columns.values())
      own.set(column.name, await heldColumn(pg, form.holder, column))
    held.set(form, own)
  }

  const cases = []
  for (const form of operandForms) {
    const own = held.get(form)
    const asked = taken.filter((at) => {
      const question = questions[at]!
      if (!(question.forms?.includes(form.name) ?? true)) return false
      if (
        !form.overRows &&
        (overColumns[at] as Answer[]).every((answer) => answer.kind === 'large')
      )
        return false
      const untaken =
        own && question.columns.find((column) => typeof own.get(column.name) === 'string')
      if (untaken === undefined) return true
      add(tally.untaken, `${form.name}|${untaken.spelled}|${own!.get(untaken.name) as string}`, 1)
      return false
    })
    const telling = asked.map((at) =>
      form.overRows ? -1 : tellingRow(overColumns[at] as Answer[]),
    )
    const operandsOf = (question: Question, row: number, reference: (column: Column) => string) =>
      question.columns.map((column) =>
        form.operand(own ? (own.get(column.name) as Column) : column, row, reference(column)),
      )
    const answers: (readonly Answer[] | string)[] = []
    let expressions: string[]
    if (form.body !== undefined) {
      const body = form.body
      const params = (question: Question): string[] => question.columns.map((_, at) => `$${at + 1}`)
      const called = (question: Question, operands: readonly string[]): string =>
        `${quoted(routineName(form, question))}(${operands.join(',')})`
      for (const at of asked) {
        const question = questions[at]!
        progress('the bodies', at, at + 1, 30)
        const types = question.columns.map((column) => column.spelled)
        try {
          await pg.exec(
            body.made(routineName(form, question), types, question.sql(params(question))),
          )
          made.push(`${quoted(routineName(form, question))}(${types.join(',')})`)
        } catch (cause) {
          answers[at] = `${codeOf(cause)} making the body`
        }
      }
      const making = asked.filter((at) => answers[at] === undefined)
      const over = await askOver(making, (question) => ({
        sql: called(question, references(question)),
        large: question.large ? question.large(references(question)) : 'false',
      }))
      making.forEach((at, index) => (answers[at] = over[index]!))
      expressions = asked.map((at) =>
        called(
          questions[at]!,
          questions[at]!.columns.map((column) => column.name),
        ),
      )
    } else {
      expressions = asked.map((at, index) =>
        questions[at]!.sql(operandsOf(questions[at]!, telling[index]!, (column) => column.name)),
      )
      if (own === undefined) {
        if (form.overRows) for (const at of asked) answers[at] = overColumns[at]!
      } else if (asked.length > 0) {
        progress('values', 0, all, 60)
        await createGiven(
          pg,
          [...own.values()].filter((column): column is Column => typeof column !== 'string'),
          rows,
        )
        const over = await askOver(asked, (question) =>
          plainly(
            question,
            operandsOf(question, -1, (column) => `r.${column.name}`),
          ),
        )
        asked.forEach((at, index) => (answers[at] = over[index]!))
      }
    }
    cases.push({ form, own, asked, telling, expressions, answers })
  }
  // Those the server answers alone.
  for (const { form, asked, expressions, answers } of cases) {
    if (form.overRows) continue
    for (let from = 0; from < asked.length; from += askedAtOnce) {
      const to = Math.min(from + askedAtOnce, asked.length)
      progress('the server, alone', asked[from]!, asked[to - 1]! + 1, 30)
      ;(await askAlone(pg, expressions.slice(from, to))).forEach(
        (answer, index) => (answers[asked[from + index]!] = [answer]),
      )
    }
  }
  // What the server takes in no form but this one is refused in it.
  const answered = cases.map((item) => {
    const kept = item.asked.flatMap((at, index) => {
      const answer = item.answers[at]!
      if (typeof answer !== 'string') return [index]
      refusedIn(item.form, questions[at]!, answer)
      return []
    })
    return {
      ...item,
      asked: kept.map((index) => item.asked[index]!),
      telling: kept.map((index) => item.telling[index]!),
      expressions: kept.map((index) => item.expressions[index]!),
      answers: kept.map((index) => item.answers[item.asked[index]!] as readonly Answer[]),
    }
  })

  // Our side, a set of forms at a time, so that no more is held than one set needs: the forms that
  // read the columns of the operands' types, each that reads others, and each that makes a routine.
  const setOf = (item: (typeof answered)[number]): unknown =>
    item.own ?? (item.form.body === undefined ? null : item.form)
  // A set no expression is asked in has nothing to lower.
  for (const set of new Set(answered.filter((item) => item.asked.length > 0).map(setOf))) {
    const group = answered.filter((item) => setOf(item) === set)
    const own = group[0]!.own
    const lowered: (Omit<(typeof answered)[number], 'own'> & {
      readonly origin: Origin
      readonly entries: readonly Lowered[]
      readonly given: Given
    })[] = []
    const read = own
      ? [...own.values()].filter((column): column is Column => typeof column !== 'string')
      : [...columns.values()]
    progress('our lowering', 0, all, 400)
    const lowerings = await Lowerings.over(
      pg,
      context,
      read.map((column) => `${column.name} ${column.spelled}`),
      group.flatMap((item) => item.expressions),
    )
    // The written ones first, a few at a time: what the lowering computes of them it has for the
    // stored ones, which are lowered all at once.
    const written = group.map((item) => lowerings.written(item.expressions))
    const stored = lowerings.stored()
    const given = givenValues(lowerings, read, values)
    let storedBefore = 0
    group.forEach(({ own: _, ...item }, index) => {
      const storedOwn = stored.slice(storedBefore, (storedBefore += item.asked.length))
      for (const origin of origins)
        lowered.push({
          ...item,
          origin,
          entries: origin === 'written' ? written[index]! : storedOwn,
          given,
        })
    })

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
    const indexed = lowered.map((item) => ({
      ...item,
      positions: item.entries.map(positionOf),
    }))
    // What the lowering computed is taken as it is, but for a result left to the database: that
    // is compiled too, so that the call that leaves it so can be found, and is put down to the
    // lowering where it cannot be compiled.
    const outcomes = entries.map((item) =>
      item.computed === undefined ? null : outcomeOf(item.computed),
    )
    const traceable = (outcome: Outcome | null): boolean =>
      outcome === null || outcome.kind === 'unknown' || outcome.kind === 'present'
    const compiled: Compiled[] = outcomes.map((outcome) =>
      outcome === null
        ? { kind: 'threw', message: 'not compiled' }
        : { kind: 'entry', inputs: [], run: () => outcome, cause: () => 'the lowering' },
    )
    const left = [...entries.keys()].filter((at) => traceable(outcomes[at]!))
    for (let from = 0; from < left.length; from += compiledAtOnce) {
      const together = left.slice(from, from + compiledAtOnce)
      compileEntries(
        together.map((at) => entries[at]!.entry),
        context,
      ).forEach((entry, at) => {
        const outcome = outcomes[together[at]!]!
        if (outcome === null) compiled[together[at]!] = entry
        else if (entry.kind === 'entry')
          compiled[together[at]!] = {
            kind: 'entry',
            inputs: [],
            // An unknown the lowering computed is named as the compiled entry's run names it.
            run: (args) => {
              if (outcome.kind !== 'unknown') return outcome
              if (!entry.inputs.every((input) => args.has(input.name))) return outcome
              const again = entry.run(args)
              return again.kind === 'unknown' ? again : outcome
            },
            cause: (args) =>
              entry.inputs.every((input) => args.has(input.name)) ? entry.cause(args) : null,
          }
      })
    }

    // What each entry that left a result to the database names as deciding it.
    const deciding = new Map<number, string>()
    const decides = (position: number, item: Lowered): string => {
      if (!deciding.has(position))
        deciding.set(
          position,
          'entry' in item
            ? [
                requirementMessage(mergedRequirement(requirementCodes(item.entry.expression))),
                checkDatabaseHints(item.entry.expression, context).trim(),
              ]
                .filter((named) => named !== '')
                .join(' ')
            : '',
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
      given,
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
          const named =
            bucket !== 'undecided by the database'
              ? ''
              : ours.kind === 'unknown' && ours.named !== undefined
                ? ours.named
                : decides(at[position]!, item)
          observe({
            id: question.id,
            form: formName(origin, form),
            row: form.overRows ? row : telling[position]!,
            server,
            ours,
            bucket,
            named,
          })
          if (bucket === 'undecided by the database') {
            if (named === '') add(tally.reasons, `${unnamed}|${formName(origin, form)}`, 1)
            if (named === '' && question.contextual.length === 0) {
              const cause =
                entry?.kind === 'entry' && args !== null
                  ? (entry.cause(args) ?? 'a value it reads')
                  : 'no entry'
              add(tally.reasons, `${unnamedBy}|${cause}`, 1)
              add(tally.reasons, `${unnamedBy} in|${cause}, in ${question.steps}`, 1)
            }
            add(
              tally.reasons,
              `${bucket}|${
                named ||
                (question.contextual.length > 0
                  ? `what the text of ${question.contextual.join(', ')} means`
                  : `nothing is named, under ${question.step ?? question.kind}`)
              }`,
              1,
            )
          } else if (bucket === 'unsupported')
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

// The requirement codes an expression's unknowns keep, which its diagnostics name.
function requirementCodes(value: unknown): number[] {
  if (!value || typeof value !== 'object') return []
  const { kind, requirement } = value as { kind?: unknown; requirement?: unknown }
  return [
    ...(kind === 'uncertain' && typeof requirement === 'number' && requirement > 0
      ? [requirement]
      : []),
    ...Object.values(value).flatMap(requirementCodes),
  ]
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
