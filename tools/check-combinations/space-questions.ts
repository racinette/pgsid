import type { Question } from './batch.js'
import { formsOver } from './forms.js'
import {
  combinationSql,
  growthLimits,
  leavesOfCombination,
  stepsOfInstance,
  typesOfInstance,
  type Combination,
  type Instance,
  type Space,
} from './plan.js'
import type { Form } from './steps.js'
import type { Column } from './questions.js'
import { leafColumns, leafName, type Leaf } from './server.js'

// The text a value is compared by: what a cast gives, or where that drops what the type's output
// writes, as it does for blank-padded text, the output of an array of it.
export function shown(space: Space, type: string, expression: string): string {
  let base = space.catalog.types.get(type)
  while (base?.base) base = space.catalog.types.get(base.base)
  return base?.key === 'bpchar' ? `(ARRAY[${expression}])::text` : `(${expression})::text`
}

// How a combination is counted: a step by itself, or over another, or over one over another.
export const kindOfCombination = ({ outer, inner }: Combination): string =>
  [outer, ...(inner === null ? [] : stepsOfInstance(inner))]
    .map((instance) => instance.step.kind)
    .join(' over ')

// The type a type is made of, down to one made of none.
function rootOf(space: Space, key: string): string {
  const type = space.catalog.types.get(key)
  const part = type?.element ?? type?.base ?? type?.subtype ?? null
  return part === null ? key : rootOf(space, part)
}

export function questionOver(
  space: Space,
  id: number,
  combination: Combination,
  columns: readonly Column[],
): Question {
  const { inner, outer, slot, result } = combination
  return {
    id,
    kind: kindOfCombination(combination),
    step: inner === null ? outer.step.name : null,
    steps: [outer, ...(inner === null ? [] : stepsOfInstance(inner))]
      .map((instance) => instance.step.name)
      .join(' over '),
    contextual: [
      ...new Set(
        [...(inner === null ? [] : typesOfInstance(inner)), ...outer.types, result]
          .filter((type) => space.catalog.types.get(type)?.contextual === true)
          .map((type) => rootOf(space, type)),
      ),
    ].sort(),
    columns,
    forms: formsOver(inner === null, combination.constants),
    sql: (operands) => shown(space, result, combinationSql(combination, operands)),
    ...(inner === null ? {} : largeOver(space, outer, slot, inner)),
  }
}

// Where a step whose result is as long as an integer says stands over a step that gives the
// integer: rows where the integer is too large to ask, given the operands.
function largeOver(
  space: Space,
  outer: Form,
  slot: number,
  inner: Instance,
): { large?: (operands: readonly string[]) => string } {
  const conditions: ((operands: readonly string[]) => string)[] = []
  const within = inner.within
  if (within !== undefined) {
    const below = largeOver(space, within.outer, within.slot, within.inner).large
    if (below !== undefined) conditions.push(below)
  }
  if (space.growing.has(`${slot} ${outer.id}`))
    conditions.push(
      (operands) =>
        `(${inner.sql(operands.slice(0, inner.types.length))}) BETWEEN ${growthLimits.join(' AND ')}`,
    )
  if (conditions.length === 0) return {}
  const [only] = conditions
  return {
    large:
      conditions.length === 1
        ? only!
        : (operands) => conditions.map((condition) => `(${condition(operands)})`).join(' OR '),
  }
}

// The combinations at the positions as questions over shared columns, one for each leaf.
export function questionsOf(space: Space, positions: readonly number[]): Question[] {
  const leaves = positions.map((at) => leavesOfCombination(space.combinations.at(at)!))
  const columns = leafColumns(space.catalog, space.samples, leaves.flat())
  return positions.map((id, index) =>
    questionOver(
      space,
      id,
      space.combinations.at(id)!,
      leaves[index]!.map((leaf) => columns.get(leafName(leaf))!),
    ),
  )
}

// The combinations cut into batches, in order: as many as one compilation of the types they read
// is worth, and no more leaves than a row holds.
export function batchesOf(space: Space, size: number, leavesAtMost: number): number[][] {
  const batches: number[][] = []
  let leaves = new Set<string>()
  for (let at = 0; at < space.combinations.length; at++) {
    const combination = space.combinations.at(at)!
    const own = leavesOfCombination(combination).map((leaf: Leaf) => leafName(leaf))
    const batch = batches.at(-1)
    const together = new Set([...leaves, ...own])
    if (batch === undefined || batch.length >= size || together.size > leavesAtMost) {
      batches.push([at])
      leaves = new Set(own)
    } else {
      batch.push(at)
      leaves = together
    }
  }
  return batches
}
