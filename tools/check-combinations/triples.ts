import { kindOf } from './kinds.js'
import {
  resultOver,
  spaceBase,
  tripleWidth,
  type Instance,
  type ServerFacts,
  type Triples,
} from './plan.js'
import type { Form, Step } from './steps.js'

// How many steps stand for a kind.
export const representativesAtMost = 1

// The steps that stand for each kind: its instances in the order of their SQL over their types,
// first each that is of a step and of types none before it is, then of types none before it is,
// then any, up to a few; so a kind is spread over its steps and over the types they take.
export function representatives(
  instances: readonly Instance[],
  kindOfStep: (step: Step) => string,
  atMost = representativesAtMost,
): Map<string, Instance[]> {
  const byKind = new Map<string, Instance[]>()
  for (const instance of [...instances].sort((left, right) =>
    left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
  )) {
    const kind = kindOfStep(instance.step)
    byKind.set(kind, [...(byKind.get(kind) ?? []), instance])
  }
  const chosen = new Map<string, Instance[]>()
  for (const [kind, all] of [...byKind].sort(([left], [right]) => (left < right ? -1 : 1))) {
    const taken: Instance[] = []
    const steps = new Set<Step>(),
      types = new Set<string>()
    const typesOf = (instance: Instance): string => [...instance.types, instance.result].join(' ')
    const passes: ((instance: Instance) => boolean)[] = [
      (instance) => !steps.has(instance.step) && !types.has(typesOf(instance)),
      (instance) => !types.has(typesOf(instance)),
      () => true,
    ]
    for (const pass of passes)
      for (const instance of all) {
        if (taken.length >= atMost || taken.includes(instance) || !pass(instance)) continue
        taken.push(instance)
        steps.add(instance.step)
        types.add(typesOf(instance))
      }
    chosen.set(kind, taken)
  }
  return chosen
}

// The combinations of three steps, one for each combination of kinds whose types fit, or the forms
// whose types the server is still to be asked for before they are told.
export function tripleTable(facts: ServerFacts): Triples | { readonly missing: readonly Form[] } {
  const { catalog, samples, steps, typing, instances } = spaceBase(facts)
  const kinds = new Map(steps.map((step) => [step, kindOf(step, catalog)]))
  const chosen = representatives(instances, (step) => kinds.get(step)!)
  const stepAt = new Map(steps.map((step, at) => [step, at]))
  const instanceAt = new Map(instances.map((instance, at) => [instance, at]))
  // The steps of a kind that take an operand, each with its slots.
  const standing = [...chosen].map(
    ([kind, list]) =>
      [
        kind,
        [...new Set(list.map((instance) => instance.step))].flatMap((step) =>
          step.operands.map((_, slot) => ({ step, slot })),
        ),
      ] as const,
  )
  const missing = new Map<string, Form>()
  const over = (step: Step, slot: number, key: string): string | null => {
    const found = resultOver(step, slot, key, typing, samples, facts.results)
    if (found === null) return null
    if (facts.results[found.form.id] === undefined) missing.set(found.form.id, found.form)
    return found.result
  }
  // The middle step over the inner one, for each pair of kinds.
  type Below = { readonly middle: number; readonly within: number; readonly inner: number }
  const below = new Map<string, (Below & { readonly result: string })[]>()
  for (const [middleKind, places] of standing)
    for (const [innerKind, inner] of chosen)
      for (const instance of inner)
        for (const { step, slot } of places) {
          const result = over(step, slot, instance.result)
          if (result === null) continue
          const key = `${middleKind}\n${innerKind}`
          below.set(key, [
            ...(below.get(key) ?? []),
            {
              middle: stepAt.get(step)!,
              within: slot,
              inner: instanceAt.get(instance)!,
              result,
            },
          ])
        }
  if (missing.size > 0) return { missing: [...missing.values()] }
  // The outer steps of each kind over each type the middle ones give.
  const above = new Map<string, Map<string, { readonly outer: number; readonly slot: number }[]>>()
  for (const type of new Set([...below.values()].flat().map((item) => item.result))) {
    const kinds = new Map<string, { readonly outer: number; readonly slot: number }[]>()
    for (const [kind, places] of standing)
      for (const { step, slot } of places)
        if (over(step, slot, type) !== null)
          kinds.set(kind, [...(kinds.get(kind) ?? []), { outer: stepAt.get(step)!, slot }])
    above.set(type, kinds)
  }
  if (missing.size > 0) return { missing: [...missing.values()] }
  // Of the ways a combination of kinds is made, the one at its number among all of them, so the
  // steps that stand for each kind take their turns.
  const rows: number[] = []
  let number = 0
  for (const [outerKind] of standing)
    for (const ways of below.values()) {
      const made = ways.flatMap((way) =>
        (above.get(way.result)!.get(outerKind) ?? []).map((outer) => ({ ...outer, ...way })),
      )
      if (made.length === 0) continue
      const { outer, slot, middle, within, inner } = made[number++ % made.length]!
      rows.push(outer, slot, middle, within, inner)
    }
  // Those over the same types next to each other, so that a batch reads columns of few.
  const order = [...Array(rows.length / tripleWidth).keys()].sort(
    (left, right) => rows[left * tripleWidth + 4]! - rows[right * tripleWidth + 4]! || left - right,
  )
  return {
    rows: order.flatMap((at) => rows.slice(at * tripleWidth, (at + 1) * tripleWidth)),
    kinds: [...chosen].map(([kind, list]) => [kind, list.length] as const),
    pairs: below.size,
  }
}
