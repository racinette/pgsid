// What is known of the variables of a function body at one place of it.
//
// A state is a list of cases, each of which holds on some of the ways to that place; every way is
// in one of them. Two cases are joined into one that covers both, never dropped.

/**
 * When a value is NULL. `arguments`: only where one of the arguments listed, by position, was NULL
 * when the function was called; `exact`: and always there.
 */
export type Nullness =
  | { readonly kind: 'never' }
  | { readonly kind: 'always' }
  | { readonly kind: 'unknown' }
  | { readonly kind: 'arguments'; readonly of: readonly number[]; readonly exact: boolean }

export const NEVER: Nullness = { kind: 'never' }
export const ALWAYS: Nullness = { kind: 'always' }
export const UNKNOWN: Nullness = { kind: 'unknown' }

export interface Scalar {
  readonly nullness: Nullness
  /** The values it may have where it is not NULL, as text, or null where they are not known. */
  readonly literals: readonly string[] | null
}

/** A record: its fields in order, or null where even their names are not known. */
export interface Row {
  readonly fields:
    | readonly {
        readonly name: string
        /** The type as the catalog snapshot prints it, or null where it is not known. */
        readonly type: string | null
        readonly value: Scalar
      }[]
    | null
}

export type Value = Scalar | Row

export const isRow = (value: Value): value is Row => 'fields' in value

export const NULL_SCALAR: Scalar = { nullness: ALWAYS, literals: [] }
export const ANY_SCALAR: Scalar = { nullness: UNKNOWN, literals: null }
export const PRESENT_SCALAR: Scalar = { nullness: NEVER, literals: null }
export const ANY_ROW: Row = { fields: null }

export type ArgumentFact = 'null' | 'not-null'

export interface Case {
  readonly arguments: ReadonlyMap<number, ArgumentFact>
  readonly values: readonly Value[]
}

export type State = readonly Case[]

const MAX_LITERALS = 12
export const MAX_CASES = 8

const sameList = <T>(left: readonly T[], right: readonly T[]): boolean =>
  left.length === right.length && left.every((item, index) => item === right[index])

const union = <T extends string | number>(left: readonly T[], right: readonly T[]): readonly T[] =>
  [...new Set([...left, ...right])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))

const sameNullness = (left: Nullness, right: Nullness): boolean =>
  left.kind === right.kind &&
  (left.kind !== 'arguments' ||
    right.kind !== 'arguments' ||
    (left.exact === right.exact && sameList(left.of, right.of)))

export function joinNullness(left: Nullness, right: Nullness): Nullness {
  if (sameNullness(left, right)) return left
  const leftOf = left.kind === 'never' ? [] : left.kind === 'arguments' ? left.of : null
  const rightOf = right.kind === 'never' ? [] : right.kind === 'arguments' ? right.of : null
  return leftOf && rightOf
    ? { kind: 'arguments', of: union(leftOf, rightOf), exact: false }
    : UNKNOWN
}

export function joinLiterals(
  left: readonly string[] | null,
  right: readonly string[] | null,
): readonly string[] | null {
  if (!left || !right) return null
  const joined = union(left, right)
  return joined.length > MAX_LITERALS ? null : joined
}

export const joinScalars = (left: Scalar, right: Scalar): Scalar => ({
  nullness: joinNullness(left.nullness, right.nullness),
  literals: joinLiterals(left.literals, right.literals),
})

type Join = (left: Scalar, right: Scalar) => Scalar

const joinValues = (left: Value, right: Value, join: Join): Value => {
  if (!isRow(left) && !isRow(right)) return join(left, right)
  if (!isRow(left) || !isRow(right)) return ANY_ROW
  const from = left.fields
  const other = right.fields
  if (
    !from ||
    !other ||
    !sameList(
      from.map((f) => f.name),
      other.map((f) => f.name),
    )
  )
    return ANY_ROW
  return {
    fields: from.map((field, index) => ({
      name: field.name,
      type: field.type === other[index]!.type ? field.type : null,
      value: join(field.value, other[index]!.value),
    })),
  }
}

const sameScalar = (left: Scalar, right: Scalar): boolean =>
  sameNullness(left.nullness, right.nullness) &&
  (left.literals === right.literals ||
    (left.literals !== null && right.literals !== null && sameList(left.literals, right.literals)))

const sameValue = (left: Value, right: Value): boolean => {
  if (left === right) return true
  if (!isRow(left) || !isRow(right)) return !isRow(left) && !isRow(right) && sameScalar(left, right)
  if (!left.fields || !right.fields) return left.fields === right.fields
  return (
    left.fields.length === right.fields.length &&
    left.fields.every(
      (field, index) =>
        field.name === right.fields![index]!.name &&
        field.type === right.fields![index]!.type &&
        sameScalar(field.value, right.fields![index]!.value),
    )
  )
}

const sameCase = (left: Case, right: Case): boolean =>
  left.arguments.size === right.arguments.size &&
  [...left.arguments].every(([index, fact]) => right.arguments.get(index) === fact) &&
  left.values.every((value, index) => sameValue(value, right.values[index]!))

// What one case says of a value, in terms of an argument the two cases differ in: NULL there and
// not NULL here is NULL exactly where the argument is.
const joinAcross =
  (argument: number): Join =>
  (absent, present) => {
    const literals = joinLiterals(absent.literals, present.literals)
    const of =
      present.nullness.kind === 'never'
        ? []
        : present.nullness.kind === 'arguments'
          ? present.nullness.of
          : null
    if (of === null || absent.nullness.kind === 'never') return joinScalars(absent, present)
    return {
      nullness: {
        kind: 'arguments',
        of: union(of, [argument]),
        exact:
          absent.nullness.kind === 'always' &&
          (of.length === 0 || (present.nullness.kind === 'arguments' && present.nullness.exact)),
      },
      literals,
    }
  }

export function joinCases(left: Case, right: Case): Case {
  const facts = new Map(
    [...left.arguments].filter(([at, fact]) => right.arguments.get(at) === fact),
  )
  const across = [...left.arguments].find(([at, fact]) => {
    const other = right.arguments.get(at)
    return other !== undefined && other !== fact
  })
  const [absent, present, join]: [Case, Case, Join] =
    across === undefined
      ? [left, right, joinScalars]
      : across[1] === 'null'
        ? [left, right, joinAcross(across[0])]
        : [right, left, joinAcross(across[0])]
  return {
    arguments: facts,
    values: absent.values.map((value, index) => joinValues(value, present.values[index]!, join)),
  }
}

const covers = (wide: Case, narrow: Case): boolean => {
  let read: Case | null = wide
  for (const [argument, fact] of narrow.arguments)
    if (read && !read.arguments.has(argument)) read = withArgument(read, argument, fact)
  return read !== null && sameCase(joinPlain(read, narrow), read)
}

// The join that a comparison is made with: a case covers another where joining adds nothing.
const joinPlain = (left: Case, right: Case): Case => ({
  arguments: new Map([...left.arguments].filter(([at, fact]) => right.arguments.get(at) === fact)),
  values: left.values.map((value, index) => joinValues(value, right.values[index]!, joinScalars)),
})

/** Whether every case of one state is within a case of the other. */
export const stateCovers = (wide: State, narrow: State): boolean =>
  narrow.every((item) => wide.some((other) => covers(other, item)))

const weight = (value: Scalar): number =>
  (value.nullness.kind === 'unknown' ? 0 : value.nullness.kind === 'arguments' ? 2 : 3) +
  (value.literals === null ? 0 : 1)

const knowledge = (item: Case): number =>
  item.arguments.size +
  item.values.reduce(
    (sum, value) =>
      sum +
      (isRow(value)
        ? (value.fields ?? []).reduce((inner, field) => inner + weight(field.value), 0)
        : weight(value)),
    0,
  )

/** One state for the ways of several, in at most `limit` cases. */
export function joinStates(states: readonly State[], limit = MAX_CASES): State {
  const cases: Case[] = []
  for (const item of states.flat()) {
    if (cases.some((other) => covers(other, item))) continue
    for (let i = cases.length - 1; i >= 0; i--) if (covers(item, cases[i]!)) cases.splice(i, 1)
    cases.push(item)
  }
  while (cases.length > limit) {
    let best: { left: number; right: number; joined: Case; loss: number } | null = null
    for (let left = 0; left < cases.length; left++)
      for (let right = left + 1; right < cases.length; right++) {
        const joined = joinCases(cases[left]!, cases[right]!)
        const loss = knowledge(cases[left]!) + knowledge(cases[right]!) - 2 * knowledge(joined)
        if (!best || loss < best.loss) best = { left, right, joined, loss }
      }
    cases.splice(best!.right, 1)
    cases[best!.left] = best!.joined
  }
  return cases
}

/**
 * The case with an argument known to have been NULL or not, and every value that says something of
 * that argument read again; null where the case has it otherwise.
 */
export function withArgument(item: Case, argument: number, fact: ArgumentFact): Case | null {
  const known = item.arguments.get(argument)
  if (known !== undefined) return known === fact ? item : null
  const settle: (value: Scalar) => Scalar = (value) => {
    const { nullness } = value
    if (nullness.kind !== 'arguments' || !nullness.of.includes(argument)) return value
    if (fact === 'null')
      return nullness.exact ? NULL_SCALAR : { nullness: UNKNOWN, literals: value.literals }
    const of = nullness.of.filter((index) => index !== argument)
    return {
      nullness: of.length === 0 ? NEVER : { kind: 'arguments', of, exact: nullness.exact },
      literals: value.literals,
    }
  }
  return {
    arguments: new Map(item.arguments).set(argument, fact),
    values: item.values.map((value) =>
      isRow(value)
        ? {
            fields:
              value.fields?.map((field) => ({ ...field, value: settle(field.value) })) ?? null,
          }
        : settle(value),
    ),
  }
}
