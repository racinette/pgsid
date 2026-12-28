// ---------------------------------------------------------------------------
// Saying a set of rows in few members. A row is a tuple of states, one per column; a member is a
// set of states per column and stands for every tuple of its product. The members of a cover stand
// together for exactly the tuples given, so a cover says as much as the list of the tuples does.
// ---------------------------------------------------------------------------

export type Tuple = readonly number[]
export type CoverMember = readonly ReadonlySet<number>[]

const keyOf = (tuple: Tuple): string => tuple.join(',')

export function distinctTuples(tuples: readonly Tuple[]): Tuple[] {
  return [...new Map(tuples.map((tuple) => [keyOf(tuple), tuple])).values()]
}

const project = (tuples: readonly Tuple[], positions: readonly number[]): Tuple[] =>
  distinctTuples(tuples.map((tuple) => positions.map((position) => tuple[position]!)))

/**
 * The columns split into sets that vary independently: the tuples are the product of what each set
 * takes. A column on its own is tied to none.
 */
export function independentColumns(tuples: readonly Tuple[], width: number): number[][] {
  let rest = Array.from({ length: width }, (_, index) => index)
  const size = (positions: readonly number[]) => project(tuples, positions).length
  const blocks: number[][] = []
  while (rest.length > 0) {
    // Grows from one column by those it is tied to, two at a time or through what is left out.
    let block = [rest[0]!]
    for (;;) {
      const others = rest.filter((column) => !block.includes(column))
      if (size(block) * size(others) === size(rest)) break
      const held = size(block)
      const tied = others.filter((column) => size([...block, column]) < held * size([column]))
      block = [...block, ...(tied.length > 0 ? tied : others)]
    }
    blocks.push(block.sort((left, right) => left - right))
    rest = rest.filter((column) => !block.includes(column))
  }
  return blocks
}

export interface CoverOptions {
  /** Whether no tuple is in two members. */
  disjoint: boolean
  /** Whether a member holding `states` in a column may hold `state` there too. */
  joins?: (states: ReadonlySet<number>, state: number) => boolean
}

/**
 * A cover of few members. Each is the widest found around the first tuple no earlier member holds,
 * so a member that leaves most columns open comes before the exceptions to it.
 */
export function cover(tuples: readonly Tuple[], options: CoverOptions): CoverMember[] {
  const all = distinctTuples(tuples)
  // Members around the tuples with the fewest neighbours are the ones a cover cannot do without.
  const orders = [all, [...all].reverse()]
  let best: CoverMember[] | undefined
  for (const order of orders) {
    const found = coverInOrder(order, options)
    if (!best || found.length < best.length) best = found
  }
  return best ?? []
}

function coverInOrder(order: readonly Tuple[], { disjoint, joins }: CoverOptions): CoverMember[] {
  const width = order[0]?.length ?? 0
  const states = Array.from({ length: width }, (_, column) => [
    ...new Set(order.map((tuple) => tuple[column]!)),
  ])
  const uncovered = new Map(order.map((tuple) => [keyOf(tuple), tuple]))
  const within: { has(key: string): boolean } = disjoint ? uncovered : new Set(uncovered.keys())
  const members: { member: Set<number>[]; keys: string[] }[] = []
  for (const tuple of order) {
    if (!uncovered.has(keyOf(tuple))) continue
    let widest: { member: Set<number>[]; keys: string[]; gain: number } | undefined
    for (let turn = 0; turn < width; turn++) {
      const member = tuple.map((state) => new Set([state]))
      let held: Tuple[] = [tuple]
      for (let step = 0; step < width; step++) {
        const column = (2 * width - 1 - turn - step) % width
        // The tuples of the member with one state in this column.
        const slice = held
        for (const state of states[column]!) {
          if (state === tuple[column] || (joins && !joins(member[column]!, state))) continue
          const added = slice.map((item) => item.map((own, at) => (at === column ? state : own)))
          if (!added.every((item) => within.has(keyOf(item)))) continue
          member[column]!.add(state)
          held = [...held, ...added]
        }
      }
      const keys = held.map(keyOf)
      const gain = keys.filter((key) => uncovered.has(key)).length
      if (!widest || gain > widest.gain) widest = { member, keys, gain }
    }
    for (const key of widest!.keys) uncovered.delete(key)
    members.push(widest!)
  }
  if (disjoint) return members.map(({ member }) => member)
  // A member whose every tuple another holds too adds nothing.
  const holders = new Map<string, number>()
  for (const { keys } of members)
    for (const key of keys) holders.set(key, (holders.get(key) ?? 0) + 1)
  return members
    .filter(({ keys }) => {
      if (!keys.every((key) => holders.get(key)! > 1)) return true
      for (const key of keys) holders.set(key, holders.get(key)! - 1)
      return false
    })
    .map(({ member }) => member)
}
