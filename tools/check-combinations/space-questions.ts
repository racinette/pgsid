import type { Question } from './batch.js'
import { formsOver } from './forms.js'
import {
  combinationSql,
  growthLimits,
  leavesOfCombination,
  type Combination,
  type Space,
} from './plan.js'
import type { Column } from './questions.js'
import { leafColumns, leafName, type Leaf } from './server.js'

// The text a value is compared by: what a cast gives, or where that drops what the type's output
// writes, as it does for blank-padded text, the output of an array of it.
export function shown(space: Space, type: string, expression: string): string {
  let base = space.catalog.types.get(type)
  while (base?.base) base = space.catalog.types.get(base.base)
  return base?.key === 'bpchar' ? `(ARRAY[${expression}])::text` : `(${expression})::text`
}

// How a combination is counted: a step by itself, or one over another.
export const kindOfCombination = ({ outer, inner }: Combination): string =>
  inner === null ? `${outer.step.kind}` : `${outer.step.kind} over ${inner.step.kind}`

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
    contextual: [
      ...new Set(
        [...(inner?.types ?? []), ...outer.types, result]
          .filter((type) => space.catalog.types.get(type)?.contextual === true)
          .map((type) => rootOf(space, type)),
      ),
    ].sort(),
    columns,
    forms: formsOver(inner === null, combination.constants),
    sql: (operands) => shown(space, result, combinationSql(combination, operands)),
    ...(inner !== null && space.growing.has(`${slot} ${outer.id}`)
      ? {
          large: (operands: readonly string[]) =>
            `(${inner.sql(operands.slice(0, inner.types.length))}) BETWEEN ${growthLimits.join(' AND ')}`,
        }
      : {}),
  }
}

// The combinations at the positions as questions over shared columns, one for each leaf.
export function questionsOf(space: Space, positions: readonly number[]): Question[] {
  const leaves = positions.map((at) => leavesOfCombination(space.combinations[at]!))
  const columns = leafColumns(space.catalog, space.samples, leaves.flat())
  return positions.map((id, index) =>
    questionOver(
      space,
      id,
      space.combinations[id]!,
      leaves[index]!.map((leaf) => columns.get(leafName(leaf))!),
    ),
  )
}

// The combinations cut into batches, in order: as many as one compilation of the types they read
// is worth, and no more leaves than a row holds.
export function batchesOf(space: Space, size: number, leavesAtMost: number): number[][] {
  const batches: number[][] = []
  let leaves = new Set<string>()
  space.combinations.forEach((combination, at) => {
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
  })
  return batches
}
