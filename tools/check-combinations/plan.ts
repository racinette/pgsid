import type { PGlite } from '@electric-sql/pglite'
import type { CheckExecutionContext } from '../../src/codegen/shared/check-rust-evaluator.js'
import { literal, readCatalog, type Cast, type Catalog, type SqlType } from './catalog.js'
import { askAlone, askTypes, createGiven } from './questions.js'
import { leafColumns, leafName, readContext, sampleTexts, type Leaf } from './server.js'
import {
  anyRow,
  appliedTypes,
  declaredForms,
  families,
  formOver,
  isGeneric,
  readSteps,
  Typing,
  type Form,
  type Step,
} from './steps.js'

export type Instance = Form & { readonly result: string }

// The leaves of operands of the types, each of a type numbered on from those before it.
export function leavesOf(types: readonly string[], used = new Map<string, number>()): Leaf[] {
  return types.map((type) => {
    const position = used.get(type) ?? 0
    used.set(type, position + 1)
    return { type, position }
  })
}

// A step over operands that are values, or with one of them another step's result.
export type Combination = {
  readonly outer: Form
  readonly slot: number
  readonly inner: Instance | null
  // Whether it is asked over constants too.
  readonly constants: boolean
  // The type of the whole.
  readonly result: string
}

export const leavesOfCombination = ({ outer, slot, inner }: Combination): Leaf[] => {
  if (inner === null) return leavesOf(outer.types)
  const used = new Map<string, number>()
  const within = leavesOf(inner.types, used)
  return [
    ...within,
    ...leavesOf(
      outer.types.filter((_, at) => at !== slot),
      used,
    ),
  ]
}

export function combinationSql(
  { outer, slot, inner }: Combination,
  operands: readonly string[],
): string {
  if (inner === null) return outer.sql(operands)
  const rest = operands.slice(inner.types.length)
  const given = inner.sql(operands.slice(0, inner.types.length))
  return outer.sql([...rest.slice(0, slot), given, ...rest.slice(slot)])
}

export type Space = {
  readonly catalog: Catalog
  readonly samples: ReadonlyMap<string, readonly string[]>
  readonly steps: readonly Step[]
  readonly instances: readonly Instance[]
  readonly combinations: readonly Combination[]
  readonly growing: ReadonlySet<string>
  // How many pairs of the same steps and types no combination is made of.
  readonly omitted: number
}

// What the space is read from the server as: kept once, so that each process taking a part of it
// builds the same one.
export type ServerFacts = {
  readonly context: CheckExecutionContext
  readonly types: readonly SqlType[]
  readonly casts: readonly Cast[]
  readonly samples: readonly (readonly [string, readonly string[]])[]
  // The type of each form by its id, or the SQLSTATE the server refuses it with.
  readonly results: Readonly<Record<string, string>>
  // The steps whose result is as long as an integer operand says, as `slot id`.
  readonly growing: readonly string[]
}

const integers = new Set(['int2', 'int4', 'int8'])
// An operand that is this large, and not so large that the server refuses the length, makes a
// growing step write more than either side is given room for.
export const growthLimits = [100_000, 2 ** 30] as const

// Steps whose result's length follows an integer operand: told by two lengths far apart.
async function growingSteps(
  pg: PGlite,
  space: ServerFacts['samples'],
  forms: readonly Form[],
  types: ReadonlyMap<string, SqlType>,
): Promise<string[]> {
  const samples = new Map(space)
  const asked = forms.flatMap((form) =>
    form.types.flatMap((type, slot) =>
      integers.has(type) && !form.types.includes('record')
        ? [
            {
              id: `${slot} ${form.id}`,
              sql: (length: number) =>
                `octet_length((${form.sql(
                  form.types.map((other, at) =>
                    at === slot
                      ? String(length)
                      : `${literal(samples.get(other)![0]!)}::${types.get(other)!.spelled}`,
                  ),
                )})::text)`,
            },
          ]
        : [],
    ),
  )
  const [short, long] = [
    await askAlone(
      pg,
      asked.map((item) => item.sql(1_000)),
    ),
    await askAlone(
      pg,
      asked.map((item) => item.sql(5_000)),
    ),
  ]
  return asked.flatMap(({ id }, at) => {
    const [less, more] = [short[at]!, long[at]!]
    return less.kind === 'value' &&
      more.kind === 'value' &&
      Number(more.text) - Number(less.text) >= 1_000
      ? [id]
      : []
  })
}

async function described(
  pg: PGlite,
  catalog: Catalog,
  samples: ReadonlyMap<string, readonly string[]>,
  forms: readonly Form[],
): Promise<(number | string)[]> {
  const leavesAsked = (form: Form): Leaf[] =>
    leavesOf(form.types.map((type) => (type === 'record' ? anyRow : type)))
  const answers: (number | string)[] = []
  for (let from = 0; from < forms.length;) {
    const leaves = new Map<string, Leaf>()
    let to = from
    for (; to < forms.length && leaves.size < 1000 && to - from < 5000; to++)
      for (const leaf of leavesAsked(forms[to]!)) leaves.set(leafName(leaf), leaf)
    const columns = leafColumns(catalog, samples, leaves.values())
    await createGiven(pg, [...columns.values()], 0)
    answers.push(
      ...(await askTypes(
        pg,
        forms
          .slice(from, to)
          .map((form) =>
            form.sql(leavesAsked(form).map((leaf) => `r.${columns.get(leafName(leaf))!.name}`)),
          ),
      )),
    )
    from = to
  }
  return answers
}

const isCast = (step: Step): boolean => step.name.includes('::')
const refusal = /^[0-9A-Z]{5}$/u

export async function readServerFacts(pg: PGlite): Promise<ServerFacts> {
  const catalog = await readCatalog(pg)
  const samples = await sampleTexts(pg, catalog)
  const steps = readSteps(catalog)
  const typing = new Typing(catalog)
  const keys = new Map([...catalog.types.values()].map((type) => [type.oid, type.key]))
  const results: Record<string, string> = {}
  const ask = async (forms: readonly Form[]): Promise<void> => {
    const answers = await described(pg, catalog, samples, forms)
    forms.forEach(({ id }, at) => {
      const answer = answers[at]!
      results[id] = typeof answer === 'number' ? (keys.get(answer) ?? 'none') : answer
    })
  }
  const forms = declared(steps, typing, samples)
  await ask(forms)
  const outers = new Map(
    pairs(steps, withResults(forms, results), typing, samples).map(({ outer }) => [
      outer.id,
      outer,
    ]),
  )
  await ask([...outers.values()].filter(({ id }) => results[id] === undefined))
  const taken = withResults(
    [...new Map([...forms, ...outers.values()].map((form) => [form.id, form])).values()],
    results,
  )
  return {
    context: await readContext(pg),
    types: [...catalog.types.values()],
    casts: catalog.casts,
    samples: [...samples],
    results,
    growing: await growingSteps(pg, [...samples], taken, catalog.types),
  }
}

const declared = (
  steps: readonly Step[],
  typing: Typing,
  samples: ReadonlyMap<string, readonly string[]>,
): Form[] =>
  declaredForms(steps, typing, appliedTypes(samples)).filter((form) =>
    form.types.every((type) => samples.has(type)),
  )

const withResults = (forms: readonly Form[], results: ServerFacts['results']): Instance[] =>
  forms.flatMap((form) => {
    const result = results[form.id]!
    return refusal.test(result) || result === 'none' ? [] : [{ ...form, result }]
  })

// Those that take the same type next to each other, so that a batch reads columns of few.
function byFirstType(instances: readonly Instance[]): Instance[] {
  const groups = new Map<string, Instance[]>()
  for (const instance of instances) {
    const type = instance.types[0] ?? ''
    groups.set(type, [...(groups.get(type) ?? []), instance])
  }
  return [...groups.values()].flat()
}

export function buildSpace(facts: ServerFacts): Space {
  const catalog = {
    types: new Map(facts.types.map((type) => [type.key, type])),
    casts: facts.casts,
  }
  const samples = new Map(facts.samples)
  const steps = readSteps(catalog)
  const typing = new Typing(catalog)
  const instances = byFirstType(withResults(declared(steps, typing, samples), facts.results))
  const stands = pairs(steps, instances, typing, samples).flatMap((stand) =>
    withResults([stand.outer], facts.results).map(({ result }) => ({ ...stand, result })),
  )
  return {
    catalog,
    samples,
    steps,
    instances,
    growing: new Set(facts.growing),
    combinations: [
      ...instances.map((outer) => ({
        outer,
        slot: 0,
        inner: null,
        constants: true,
        result: outer.result,
      })),
      ...stands.flatMap(({ outer, slot, inner, result }) =>
        inner.map((item) => ({
          outer,
          slot,
          inner: item.instance,
          constants: item.constants,
          result,
        })),
      ),
    ],
    omitted: stands.reduce((total, item) => total + item.omitted, 0),
  }
}

// The steps that stand at an operand of a form, and how many more give its type.
type Stand = {
  readonly outer: Form
  readonly slot: number
  readonly inner: readonly { readonly instance: Instance; readonly constants: boolean }[]
  readonly omitted: number
}

// Which steps stand over which. Where an operand is declared of exactly the type a step gives,
// every step giving it stands there. Elsewhere what counts is how the operand's type is converted
// or resolved and what kind of step gives it, so one step of each kind stands there, and for a
// generic step or an implicit conversion over a type outside the families a single one does. A
// step that follows from another is told by its kind as well, over every type and under any step.
// The first of a kind is asked over constants too, but where a single one stands for all.
function pairs(
  steps: readonly Step[],
  instances: readonly Instance[],
  typing: Typing,
  samples: ReadonlyMap<string, readonly string[]>,
): Stand[] {
  const every = new Map<string, Instance[]>(),
    ofKinds = new Map<string, Map<string, Instance>>(),
    gives = new Map<string, number>()
  // The first of a kind stands for it, so one over values both sides read, and over families, comes
  // before the others.
  const rank = ({ types }: Instance): number =>
    types.some((type) => typing.type(type)!.contextual)
      ? 2
      : types.every((type) => families.includes(type))
        ? 0
        : 1
  for (const instance of [...instances].sort((left, right) => rank(left) - rank(right))) {
    const { applied, result, step } = instance
    // What a generic step gives is told by the families where it is not of the type applied to.
    if (
      applied !== null &&
      !families.includes(applied) &&
      result !== applied &&
      result !== applied + '[]' &&
      result + '[]' !== applied
    )
      continue
    gives.set(result, (gives.get(result) ?? 0) + 1)
    const kinds = ofKinds.get(result) ?? new Map<string, Instance>()
    ofKinds.set(result, kinds)
    if (!kinds.has(step.kind)) kinds.set(step.kind, instance)
    if (!step.derived) every.set(result, [...(every.get(result) ?? []), instance])
  }
  const stands: Stand[] = []
  const seen = new Set<string>()
  // By the type in between, so that those next to each other read columns of the same types.
  for (const [key, kinds] of ofKinds)
    for (const step of steps)
      step.operands.forEach((declared, slot) => {
        const outer = formOver(step, slot, key, typing)
        if (outer === null) return
        const exact = declared === key
        // A cast of a type the operand converts to is a cast of its own.
        if (isCast(step) && !exact && typing.type(key)!.base !== declared) return
        if (
          !outer.types.every((type, at) => samples.has(type) || (at === slot && key === 'record'))
        )
          return
        const id = `${slot} ${outer.id}`
        if (seen.has(id)) return
        seen.add(id)
        const one = isGeneric(step) && declared !== 'any' ? outer.applied! : key
        const producers =
          exact && !step.derived
            ? (every.get(key) ?? [...kinds.values()])
            : exact || families.includes(one)
              ? [...kinds.values()]
              : [...kinds.values()].slice(0, 1)
        const representative = exact || families.includes(one)
        stands.push({
          outer,
          slot,
          inner: producers.map((instance) => ({
            instance,
            constants: representative && kinds.get(instance.step.kind) === instance,
          })),
          omitted: gives.get(key)! - producers.length,
        })
      })
  return stands
}
