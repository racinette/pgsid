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
  /** What this way tells of the call's arguments, by position. */
  readonly arguments: readonly { readonly argument: number; readonly is: ArgumentFact }[]
  readonly columns: readonly {
    readonly null: ReturnedNullness
    /** Every value the column may have where it is not NULL, as text, or null where not known. */
    readonly literals: readonly string[] | null
  }[]
}

/** What holds of every row a function returns. A STRICT one that is not run returns NULLs. */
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
    readonly single: boolean
    readonly argumentNames: readonly string[]
    readonly literal: Literal
  },
): FunctionConclusions {
  const outcomes = cases.map((item): Outcome => ({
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
  alone.forEach((left, place) => {
    for (const right of alone.slice(place + 1)) {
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

  // A column of known values that tells whether another is NULL.
  columns.forEach((column, tag) => {
    if (!outcomes.every((outcome) => at(outcome, tag).null.kind === 'never')) return
    const values = new Set<string>()
    for (const outcome of outcomes) {
      const { literals } = at(outcome, tag)
      if (!literals) return
      for (const value of literals) values.add(value)
    }
    if (values.size < 2) return
    columns.forEach((_, index) => {
      if (index === tag || settled[index]) return
      const having = (value: string) =>
        outcomes.filter((outcome) => at(outcome, tag).literals!.includes(value))
      const all = [...values].sort()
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
