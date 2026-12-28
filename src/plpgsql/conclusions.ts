import { quotedIdentifier } from '../catalog/type-lookup.js'
import type { ArgumentFact, Case, Nullness, Scalar } from './values.js'

/**
 * When a returned column is NULL. `arguments`: only where one of the arguments listed, by their
 * positions among all the function's arguments, is NULL in the call; `exact`: and always there.
 */
export type ReturnedNullness = Nullness

export interface ReturnedColumn {
  readonly name: string
  /** The column's type as the catalog snapshot prints it, or null where it is not known. */
  readonly type: string | null
}

/** One way for the function to return a row. */
export interface Outcome {
  /** Set for the NULLs a call of a STRICT function gives without running it. */
  readonly notRun?: true
  /** What this way tells of the call's arguments, by position. */
  readonly arguments: readonly { readonly argument: number; readonly is: ArgumentFact }[]
  readonly columns: readonly {
    readonly null: ReturnedNullness
    /** Every value the column may have where it is not NULL, as text, or null where not known. */
    readonly literals: readonly string[] | null
  }[]
}

/**
 * What holds of every row a function returns, the NULLs of a STRICT one that is not run among them.
 */
export interface FunctionConclusions {
  readonly columns: readonly ReturnedColumn[]
  /** Every returned row is of one of these ways; none where the function returns no row. */
  readonly outcomes: readonly Outcome[]
  /**
   * Conditions no returned row makes false, as a CHECK constraint is written: over the result's
   * columns by name, VALUE for the result of a function that returns one value, and the arguments
   * by name, `$n` for one without a name or with a column's.
   */
  readonly conditions: readonly string[]
}

type Literal = (text: string, type: string | null) => string

const present = (nullness: Nullness, argumentsNotNull: readonly boolean[]): boolean =>
  nullness.kind === 'never' ||
  (nullness.kind === 'arguments' && nullness.of.every((argument) => argumentsNotNull[argument]))

/** The columns not NULL in any row of a call, given which of its arguments are certainly not. */
export function columnsNotNull(
  conclusions: FunctionConclusions,
  argumentsNotNull: readonly boolean[],
): boolean[] {
  const possible = conclusions.outcomes.filter((outcome) =>
    outcome.arguments.every(({ argument, is }) => is !== 'null' || !argumentsNotNull[argument]),
  )
  return conclusions.columns.map((_, index) =>
    possible.every((outcome) => present(outcome.columns[index]!.null, argumentsNotNull)),
  )
}

/**
 * The columns that are NULL together: a group's discriminants are all NULL in one row or none is,
 * and where they are, its other columns are too.
 */
export function presenceGroupsOf(
  conclusions: FunctionConclusions,
): { columns: number[]; discriminants: number[] }[] {
  const { outcomes } = conclusions
  const indexes = conclusions.columns.map((_, index) => index)
  const kind = (outcome: Outcome, index: number) => outcome.columns[index]!.null.kind
  const byAbsence = new Map<string, number[]>()
  for (const index of indexes) {
    if (!outcomes.every((outcome) => ['never', 'always'].includes(kind(outcome, index)))) continue
    const absence = outcomes
      .map((outcome) => (kind(outcome, index) === 'always' ? '1' : '0'))
      .join('')
    if (absence.includes('1')) byAbsence.set(absence, [...(byAbsence.get(absence) ?? []), index])
  }
  return [...byAbsence.values()].flatMap((discriminants) => {
    const absent = outcomes.filter((outcome) => kind(outcome, discriminants[0]!) === 'always')
    const columns = indexes.filter((index) =>
      absent.every((outcome) => kind(outcome, index) === 'always'),
    )
    return columns.length < 2 ? [] : [{ columns, discriminants }]
  })
}

/**
 * The conclusions from the ways a body returns, each a case whose values are the row's columns.
 * `literal` writes a value of a type as SQL.
 */
export function concluded(
  columns: readonly ReturnedColumn[],
  cases: readonly Case[],
  options: {
    /** Those of the cases that are of a STRICT function that is not run. */
    readonly notRun: readonly Case[]
    readonly single: boolean
    readonly argumentNames: readonly string[]
    readonly literal: Literal
  },
): FunctionConclusions {
  const outcomes = cases.map((item): Outcome => ({
    ...(options.notRun.includes(item) ? { notRun: true as const } : {}),
    arguments: [...item.arguments]
      .sort(([left], [right]) => left - right)
      .map(([argument, is]) => ({ argument, is })),
    columns: item.values.map((value) => {
      const scalar = value as Scalar
      return { null: scalar.nullness, literals: scalar.literals }
    }),
  }))
  const names = columns.map((column) => (options.single ? 'VALUE' : quotedIdentifier(column.name)))
  const argumentName = (index: number) => {
    const name = options.argumentNames[index]
    // An INOUT parameter is a column of the result too, which the name stands for.
    return name && !columns.some((column) => column.name === name)
      ? quotedIdentifier(name)
      : `$${index + 1}`
  }
  const conditions = conditionsOf(columns, outcomes, names, argumentName, options.literal)
  return { columns, outcomes, conditions }
}

// What an outcome leaves possible of a column: NULL or not.
const maybeNull = (nullness: Nullness) => nullness.kind !== 'never'
const maybePresent = (nullness: Nullness) => nullness.kind !== 'always'

function conditionsOf(
  columns: readonly ReturnedColumn[],
  outcomes: readonly Outcome[],
  names: readonly string[],
  argumentName: (index: number) => string,
  literal: Literal,
): string[] {
  if (outcomes.length === 0) return []
  const conditions: string[] = []
  const at = (outcome: Outcome, index: number) => outcome.columns[index]!
  const settled: boolean[] = []

  columns.forEach((column, index) => {
    const nullness = outcomes.map((outcome) => at(outcome, index).null)
    const name = names[index]!
    settled[index] = true
    if (nullness.every((item) => item.kind === 'never')) conditions.push(`${name} IS NOT NULL`)
    else if (nullness.every((item) => item.kind === 'always')) conditions.push(`${name} IS NULL`)
    else {
      settled[index] = false
      conditions.push(...argumentConditions(outcomes, index, name, argumentName))
    }
    const literals = outcomes.map((outcome) =>
      at(outcome, index).null.kind === 'always' ? [] : at(outcome, index).literals,
    )
    if (literals.every((item) => item !== null)) {
      const all = [...new Set(literals.flat())].sort()
      const whole = column.type === 'boolean' && all.length > 1
      if (all.length > 0 && !whole) conditions.push(isIn(name, all, column.type, literal))
    }
  })

  // Columns that are NULL together are one to the rest, by the first of them.
  const nullAt = (index: number) => outcomes.map((outcome) => at(outcome, index).null.kind).join()
  const together = new Map<string, number>()
  const alone = columns.flatMap((_, index) => {
    if (settled[index]) return []
    const absence = nullAt(index)
    const certain = /^(never|always|,)*$/u.test(absence)
    const first = certain ? together.get(absence) : undefined
    if (first !== undefined) {
      conditions.push(`(${names[first]!} IS NULL) = (${names[index]!} IS NULL)`)
      return []
    }
    if (certain) together.set(absence, index)
    return [index]
  })
  const patterns = patternsOf(outcomes, alone, names)
  if (patterns.condition !== null) conditions.push(patterns.condition)
  alone.forEach((left, place) => {
    for (const right of alone.slice(place + 1)) {
      if (patterns.whole.includes(left) && patterns.whole.includes(right)) continue
      const possible = (leftNull: boolean, rightNull: boolean) =>
        outcomes.some(
          (outcome) =>
            (leftNull ? maybeNull : maybePresent)(at(outcome, left).null) &&
            (rightNull ? maybeNull : maybePresent)(at(outcome, right).null),
        )
      const [a, b] = [names[left]!, names[right]!]
      const bothNull = possible(true, true)
      const neither = possible(false, false)
      if (!bothNull && !neither) conditions.push(`(${a} IS NULL) = (${b} IS NOT NULL)`)
      else {
        if (!bothNull) conditions.push(`${a} IS NOT NULL OR ${b} IS NOT NULL`)
        if (!neither) conditions.push(`${a} IS NULL OR ${b} IS NULL`)
        if (!possible(true, false)) conditions.push(`${a} IS NOT NULL OR ${b} IS NULL`)
        if (!possible(false, true)) conditions.push(`${a} IS NULL OR ${b} IS NOT NULL`)
      }
    }
  })

  // A column of known values that tells whether another is NULL, or which values it has.
  const valuesAt = (of: readonly Outcome[], index: number): readonly string[] | null => {
    const values = new Set<string>()
    for (const outcome of of) {
      const { null: nullness, literals } = at(outcome, index)
      if (nullness.kind === 'always') continue
      if (!literals) return null
      for (const value of literals) values.add(value)
    }
    return [...values].sort()
  }
  const tags = columns.map((_, index) =>
    outcomes.every((outcome) => at(outcome, index).null.kind === 'never')
      ? (valuesAt(outcomes, index) ?? [])
      : [],
  )
  columns.forEach((column, tag) => {
    const all = tags[tag]!
    if (all.length < 2) return
    const having = (value: string) =>
      outcomes.filter((outcome) => at(outcome, tag).literals!.includes(value))
    columns.forEach((other, index) => {
      // Of two such columns the first tells of the second all that the second tells of it.
      if (index === tag || (index < tag && tags[index]!.length > 1)) return
      const known = valuesAt(outcomes, index)
      const alike = new Map<string, { of: string[]; values: readonly string[] }>()
      for (const value of all) {
        const values = valuesAt(having(value), index)
        if (!values || values.length === 0 || values.length === known?.length) continue
        if (other.type === 'boolean' && values.length > 1) continue
        const key = JSON.stringify(values)
        const same = alike.get(key)
        if (same) same.of.push(value)
        else alike.set(key, { of: [value], values })
      }
      for (const { of, values } of alike.values())
        conditions.push(
          `NOT (${isIn(names[tag]!, of, column.type, literal)}) OR ${isIn(names[index]!, values, other.type, literal)}`,
        )
    })
    columns.forEach((_, index) => {
      if (index === tag || settled[index]) return
      const nullFor = all.filter((value) =>
        having(value).every((outcome) => at(outcome, index).null.kind === 'always'),
      )
      const presentFor = all.filter((value) =>
        having(value).every((outcome) => at(outcome, index).null.kind === 'never'),
      )
      const is = (list: readonly string[]) => isIn(names[tag]!, list, column.type, literal)
      const name = names[index]!
      if (presentFor.length > 0 && presentFor.length + nullFor.length === all.length) {
        conditions.push(`(${is(presentFor)}) = (${name} IS NOT NULL)`)
        return
      }
      if (presentFor.length > 0) conditions.push(`NOT (${is(presentFor)}) OR ${name} IS NOT NULL`)
      if (nullFor.length > 0) conditions.push(`NOT (${is(nullFor)}) OR ${name} IS NULL`)
    })
  })
  return conditions
}

const MAXIMUM_ENUMERATED = 10

/**
 * Which of three and more columns are NULL together, where the columns two by two do not say it:
 * the condition, and the columns of which it says all.
 */
function patternsOf(
  outcomes: readonly Outcome[],
  alone: readonly number[],
  names: readonly string[],
): { condition: string | null; whole: readonly number[] } {
  const nothing = { condition: null, whole: [] }
  const columns = alone.filter((index) =>
    outcomes.every((outcome) => ['never', 'always'].includes(outcome.columns[index]!.null.kind)),
  )
  const width = columns.length
  if (width < 3) return nothing
  const present = new Map(
    outcomes.map((outcome) => {
      const pattern = columns.map((index) => outcome.columns[index]!.null.kind === 'never')
      return [pattern.map(Number).join(''), pattern] as const
    }),
  )
  const patterns = [...present.values()]
  const inPairs = (pattern: readonly boolean[]) =>
    pattern.every((left, i) =>
      pattern.every((right, j) => patterns.some((each) => each[i] === left && each[j] === right)),
    )
  if (width <= MAXIMUM_ENUMERATED) {
    let admitted = 0
    for (let bits = 0; bits < 2 ** width; bits++)
      if (inPairs(columns.map((_, index) => (bits & (1 << index)) !== 0))) admitted++
    if (admitted === patterns.length) return nothing
  }
  const counts = [...new Set(patterns.map((pattern) => pattern.filter(Boolean).length))].sort(
    (left, right) => left - right,
  )
  const choose = (of: number): number => (of === 0 ? 1 : (choose(of - 1) * (width - of + 1)) / of)
  if (counts.reduce((sum, count) => sum + choose(count), 0) === patterns.length) {
    const count = `num_nonnulls(${columns.map((index) => names[index]!).join(', ')})`
    return {
      condition:
        counts.length === 1 ? `${count} = ${counts[0]!}` : `${count} IN (${counts.join(', ')})`,
      whole: columns,
    }
  }
  const written = patterns.map((pattern) =>
    pattern
      .map((there, at) => `${names[columns[at]!]!} IS ${there ? 'NOT NULL' : 'NULL'}`)
      .join(' AND '),
  )
  return { condition: written.map((each) => `(${each})`).join(' OR '), whole: columns }
}

const isIn = (
  name: string,
  values: readonly string[],
  type: string | null,
  literal: Literal,
): string =>
  values.length === 1
    ? `${name} = ${literal(values[0]!, type)}`
    : `${name} IN (${values.map((value) => literal(value, type)).join(', ')})`

// Where the column is NULL only in calls that have a NULL among some arguments.
function argumentConditions(
  outcomes: readonly Outcome[],
  index: number,
  name: string,
  argumentName: (index: number) => string,
): string[] {
  const conditions: string[] = []
  // For each way to a NULL, the arguments of which one is NULL, or each of which is.
  const ways = outcomes.flatMap((outcome) => {
    const { null: nullness } = outcome.columns[index]!
    if (nullness.kind === 'never') return []
    const absent = outcome.arguments.filter(({ is }) => is === 'null')
    const some = nullness.kind === 'arguments' ? nullness.of : []
    const each = [...absent.map(({ argument }) => argument), ...(some.length === 1 ? some : [])]
    return [{ some, each: [...new Set(each)] }]
  })
  const shared = (ways[0]?.each ?? []).filter((argument) =>
    ways.every((way) => way.each.includes(argument)),
  )
  if (shared.length > 1)
    return shared.map((argument) => `${name} IS NOT NULL OR ${argumentName(argument)} IS NULL`)
  if (ways.some((way) => way.some.length === 0 && way.each.length === 0)) return conditions
  const some = [
    ...new Set(ways.flatMap((way) => (way.some.length > 0 ? way.some : way.each.slice(0, 1)))),
  ].sort((left, right) => left - right)
  // The other half: no way gives a value where one of those arguments is NULL.
  const exact = outcomes.every((outcome) => {
    const { null: nullness } = outcome.columns[index]!
    if (nullness.kind === 'always') return true
    return some.every(
      (argument) =>
        (nullness.kind === 'arguments' && nullness.exact && nullness.of.includes(argument)) ||
        outcome.arguments.some((fact) => fact.argument === argument && fact.is === 'not-null'),
    )
  })
  const absent = some.map((argument) => `${argumentName(argument)} IS NULL`).join(' OR ')
  if (exact) conditions.push(`(${name} IS NULL) = (${absent})`)
  else conditions.push(`${name} IS NOT NULL OR ${absent}`)
  return conditions
}
