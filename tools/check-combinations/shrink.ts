import { findingBuckets, type FindingBucket } from './buckets.js'
import { runQuestions, type Question, type Session, type Wrong } from './batch.js'
import { literal, userTypeNames } from './catalog.js'
import { operandForms, origins, formName } from './forms.js'
import { leavesOfCombination, stepsOfInstance, type Combination, type Space } from './plan.js'
import { askAlone, type Answer, type Column } from './questions.js'
import { leafColumns, leafName } from './server.js'
import { questionOver } from './space-questions.js'
import { baseValues } from './values.js'

// A wrong case with the texts its operands had, in the order the combination takes them.
export type WrongCase = {
  readonly combination: Combination
  readonly texts: readonly (string | null)[]
  readonly wrong: Wrong
}

export type WrongStep = { readonly kind: string; readonly name: string; readonly result: string }

// The smallest part of a wrong case that is still wrong by itself.
export type Shrunk = {
  // The steps that are wrong, the outer one first.
  readonly steps: readonly WrongStep[]
  readonly form: string
  readonly bucket: FindingBucket
  readonly expression: string
  readonly server: string
  readonly ours: string
}

const stepsOf = ({ outer, inner, result }: Combination): WrongStep[] => [
  { kind: outer.step.kind, name: outer.step.name, result },
  ...(inner === null ? [] : stepsOfInstance(inner)).map(({ step, result: given }) => ({
    kind: step.kind,
    name: step.name,
    result: given,
  })),
]

export const asShrunk = ({ combination, wrong }: WrongCase): Shrunk => ({
  steps: stepsOf(combination),
  form: wrong.form,
  bucket: wrong.bucket,
  expression: wrong.expression,
  server: wrong.server,
  ours: wrong.ours,
})

// Which of a case's parts stands for it: the inner step by itself, else the outer one over what the
// server gives for the inner, else, of three steps, the outer one over the middle one over what the
// server gives for the inner one, else the whole. The sort of disagreement is the part's own: a
// wrong value below can be an error above.
export const smallest = (
  whole: WrongCase,
  inner: WrongCase | null,
  outer: WrongCase | null,
  between: WrongCase | null = null,
): WrongCase => inner ?? outer ?? between ?? whole

const operandFormOf = (form: string): string =>
  operandForms.find((operands) => origins.some((origin) => formName(origin, operands) === form))!
    .name

// A part of a case: the combination it is and its operands' texts, in the form the case is in.
export type Part = {
  readonly combination: Combination
  readonly texts: readonly (string | null)[]
  readonly form: string
}

// What shrinking asks of both sides: the parts of cases of two steps, the outer one over what the
// server gives for the inner where that is a value, and what is wrong of parts by themselves.
export type Asking = {
  readonly partsOf: (cases: readonly WrongCase[]) => Promise<
    readonly {
      readonly inner: Part
      readonly outer: Part | null
      // Of three steps: the outer one over the middle one over what the server gives for the
      // inner one.
      readonly between?: Part | null
    }[]
  >
  readonly wrongOf: (parts: readonly Part[]) => Promise<readonly (WrongCase | null)[]>
}

const alone = (outer: Combination['outer'], result: string): Combination => ({
  outer,
  slot: 0,
  inner: null,
  constants: true,
  result,
})

export function asking(session: Session, space: Space): Asking {
  const spelled = (type: string): string => space.catalog.types.get(type)!.spelled
  return {
    async partsOf(cases) {
      const constants = (types: readonly string[], texts: readonly (string | null)[]) =>
        types.map((type, at) => {
          const text = texts[at]!
          return `${text === null ? 'NULL' : literal(text)}::${spelled(type)}`
        })
      const textOf = (value: string): string =>
        `CASE WHEN num_nulls(${value})=0 THEN format('%s',${value}) END`
      const pairs = cases.map(({ combination, texts, wrong }) => {
        const inner = combination.inner!
        const below = inner.within?.inner ?? null
        return {
          combination,
          texts,
          inner,
          form: wrong.form,
          value: inner.sql(constants(inner.types, texts)),
          below:
            below === null
              ? null
              : below.sql(constants(below.types, texts.slice(0, below.types.length))),
        }
      })
      const values = await askAlone(
        session.pg,
        pairs.flatMap(({ value, below }) => [
          textOf(value),
          ...(below === null ? [] : [textOf(below)]),
        ]),
      )
      let next = 0
      // A value the outer one is asked over, in place of what gives it.
      const usable = (
        value: Answer,
        type: string,
      ): value is Exclude<Answer, { kind: 'error' | 'large' }> =>
        value.kind !== 'error' && value.kind !== 'large' && space.samples.has(type)
      return pairs.map(({ combination, texts, inner, form, below }) => {
        const { outer, slot, result } = combination
        const value = values[next++]!
        const innermost = below === null ? null : values[next++]!
        const rest = texts.slice(inner.types.length)
        const within = inner.within
        const textOfValue = (answer: Exclude<Answer, { kind: 'error' | 'large' }>) =>
          answer.kind === 'null' ? null : answer.text
        return {
          inner: {
            combination:
              within === undefined
                ? alone(inner, inner.result)
                : { ...within, constants: true, result: inner.result },
            texts: texts.slice(0, inner.types.length),
            form,
          },
          outer: !usable(value, inner.result)
            ? null
            : {
                combination: alone(outer, result),
                texts: [...rest.slice(0, slot), textOfValue(value), ...rest.slice(slot)],
                form,
              },
          between:
            within === undefined || innermost === null || !usable(innermost, within.inner.result)
              ? null
              : (() => {
                  const others = texts.slice(within.inner.types.length, inner.types.length)
                  return {
                    combination: {
                      outer,
                      slot,
                      inner: { ...within.outer, result: inner.result },
                      constants: true,
                      result,
                    },
                    texts: [
                      ...others.slice(0, within.slot),
                      textOfValue(innermost),
                      ...others.slice(within.slot),
                      ...rest,
                    ],
                    form,
                  }
                })(),
        }
      })
    },
    // Each over a row of its own.
    async wrongOf(parts) {
      let columns = 0
      const questions = parts.map(({ combination, texts, form }, id): Question => {
        const own = leavesOfCombination(combination).map((leaf, at): Column => ({
          name: `x${columns++}`,
          spelled: spelled(leaf.type),
          texts: [texts[at]!],
        }))
        return { ...questionOver(space, id, combination, own), forms: [operandFormOf(form)] }
      })
      const { wrong } = await runQuestions(session, questions, 1)
      return parts.map(({ combination, texts, form }, id) => {
        const found = wrong.find((item) => item.id === id && item.form === form)
        return found === undefined ? null : { combination, texts, wrong: found }
      })
    },
  }
}

// How many cases are shrunk together: each brings columns of its own, all in one row.
const together = 60

export async function shrink(
  cases: readonly WrongCase[],
  { partsOf, wrongOf }: Asking,
  ended: (count: number) => void = () => {},
): Promise<Shrunk[]> {
  const shrunk: Shrunk[] = []
  for (let from = 0; from < cases.length; from += together) {
    const batch = cases.slice(from, from + together)
    const pairs = batch.filter(({ combination }) => combination.inner !== null)
    const parts = pairs.length > 0 ? await partsOf(pairs) : []
    const asked = parts.flatMap(({ inner, outer, between }) => [
      inner,
      ...(outer === null ? [] : [outer]),
      ...(between === null || between === undefined ? [] : [between]),
    ])
    const answers = asked.length > 0 ? await wrongOf(asked) : []
    let next = 0
    const chosen = new Map(
      pairs.map((item, at) => {
        const { outer, between } = parts[at]!
        const inner = answers[next++]!
        const above = outer === null ? null : answers[next++]!
        const across = between === null || between === undefined ? null : answers[next++]!
        return [item, smallest(item, inner, above, across)]
      }),
    )
    // A part of two steps is shrunk in its turn.
    const deeper = [...chosen].flatMap(([item, part]) =>
      part !== item && part.combination.inner !== null ? [part] : [],
    )
    const within = new Map<WrongCase, Shrunk>()
    if (deeper.length > 0)
      (await shrink(deeper, { partsOf, wrongOf })).forEach((item, at) =>
        within.set(deeper[at]!, item),
      )
    shrunk.push(
      ...batch.map((item) => {
        const part = chosen.get(item) ?? item
        return within.get(part) ?? asShrunk(part)
      }),
    )
    ended(Math.min(from + together, cases.length))
  }
  return shrunk
}

// The wrong cases of the space as the batches recorded them.
export const wrongCases = (space: Space, wrong: readonly Wrong[]): WrongCase[] =>
  wrong.map((item) => {
    const combination = space.combinations.at(item.id)!
    const leaves = leavesOfCombination(combination)
    const columns = leafColumns(space.catalog, space.samples, leaves)
    return {
      combination,
      texts: leaves.map((leaf) => columns.get(leafName(leaf))!.texts[item.row] ?? null),
      wrong: item,
    }
  })

// --- Grouping ---------------------------------------------------------------------------------

// One thing wrong, however many cases show it.
export type Finding = {
  readonly steps: string
  // How many combinations show each sort of disagreement, the worst first.
  readonly sorts: readonly (readonly [FindingBucket, number])[]
  readonly forms: readonly string[]
  // The shortest of the worst, as it can be pasted into psql.
  readonly representative: Shrunk
}

const severity = (bucket: FindingBucket): number => findingBuckets.indexOf(bucket)
const compare = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0)

// A domain reads what its base type does.
const basesOfDomains = new Map(
  Object.keys(baseValues).flatMap((type) =>
    [userTypeNames.domain(type), userTypeNames.checked(type), userTypeNames.sized(type)].map(
      (domain) => [domain, type] as const,
    ),
  ),
)

// A function or an operator is told by its name, as each is computed in its own way, and so is a
// cast, which a function does. A cast from text is what the type's input reads, whatever length
// follows it, and one way out of reading is another thing than the next: it is told by the answers
// too, and one to an array by what our side says alone, the rest being the element's. Any other
// step is told by its kind, which is handled as one whatever the types are.
const callables = new Set(['function', 'function behind an operator', 'operator'])
const told = ({ kind, name, result }: WrongStep, { server, ours }: Shrunk): string => {
  if (callables.has(kind)) return `${kind} ${name.slice(0, name.indexOf('('))}`
  if (kind === 'cast') return `${kind} ${name}`
  const word = (answer: string): string => (answer.startsWith('value') ? 'a value' : answer)
  if (!kind.includes('cast from text')) return kind
  return result.endsWith('[]')
    ? `cast from text to an array (${word(ours)} for another)`
    : `cast from text to ${basesOfDomains.get(result) ?? result} (${word(ours)} for ${word(server)})`
}

const grouped = <Item>(
  items: readonly Item[],
  keyOf: (item: Item) => string,
): Map<string, Item[]> => {
  const groups = new Map<string, Item[]>()
  for (const item of items) {
    const key = keyOf(item)
    const group = groups.get(key)
    if (group) group.push(item)
    else groups.set(key, [item])
  }
  return groups
}

// Where steps are wrong: over columns, or over constants alone, which the planner computes. One
// thing wrong is wrong in the same place, and two of one kind of step are often told apart by it.
const placeOf = (items: readonly Shrunk[]): string =>
  items.some((item) => item.form.endsWith('columns')) ? 'over columns' : 'over constants alone'

// What is wrong, not the text that shows it. A step wrong by itself is one thing. Of steps wrong
// only together, one that is also wrong by itself in the same place is that, over values its own do
// not show it with; else the one wrong with most others is what the cases share, the outer one
// first where as many, and the others are told by their kind: one, where they are of one kind, or
// any.
export function groupFindings(shrunk: readonly Shrunk[]): Finding[] {
  const partners = new Map<string, Set<string>>()
  // Each step's place among them, told with the step.
  const shared = (item: Shrunk): string[] =>
    item.steps.map(
      (step, at) =>
        `${at > 0 ? 'over ' : ''}${told(step, item)}${at < item.steps.length - 1 ? ' over' : ''}`,
    )
  const add = (key: string, partner: string): void => {
    partners.set(key, (partners.get(key) ?? new Set()).add(partner))
  }
  const pairs = shrunk.filter((item) => item.steps.length > 1)
  for (const item of pairs)
    shared(item).forEach((key, at) =>
      add(
        key,
        item.steps
          .filter((_, other) => other !== at)
          .map((step) => step.name)
          .join(' / '),
      ),
    )
  const same = grouped(shrunk, (item) => item.steps.map((step) => step.name).join(' over '))
  const places = new Map(
    [...same].flatMap(([, items]) => items.map((item) => [item, placeOf(items)] as const)),
  )
  const alone = new Set(
    shrunk.flatMap((item) =>
      item.steps.length === 1 && item.bucket !== 'generator fault'
        ? [`${told(item.steps[0]!, item)}|${places.get(item)!}`]
        : [],
    ),
  )
  const keyOf = (item: Shrunk): string => {
    const place = places.get(item)!
    // What the generator or its code threw is told by what it says, wherever it was met.
    if (item.bucket === 'generator fault') return `${item.ours}|`
    const by = item.steps
      .map((step) => `${told(step, item)}|${place}`)
      .find((key) => alone.has(key))
    if (by !== undefined) return by
    const keys = shared(item)
    const most = Math.max(...keys.map((key) => partners.get(key)!.size))
    // Steps as many as these, as the others are told by their kinds at the same places.
    return `${keys.find((key) => partners.get(key)!.size === most)!}|${place}|${keys.length}`
  }
  return [...grouped(shrunk, keyOf)]
    .map(([key, items]): Finding => {
      const sorts = [...grouped(items, (item) => item.bucket)]
        .map(([bucket, of]) => [bucket as FindingBucket, of.length] as const)
        .sort(([left], [right]) => severity(left) - severity(right))
      const representative = items
        .filter((item) => item.bucket === sorts[0]![0])
        .reduce((best, item) =>
          item.expression.length < best.expression.length ||
          (item.expression.length === best.expression.length && item.expression < best.expression)
            ? item
            : best,
        )
      const name = key.slice(0, key.indexOf('|'))
      const place = shared(items[0]!).indexOf(name)
      const lone = alone.has(key) || items[0]!.bucket === 'generator fault'
      const kindsAt = (at: number): string => {
        const others = [...new Set(items.map(({ steps }) => steps[at]!.kind))]
        return others.length === 1 ? others[0]! : `steps of ${others.length} kinds`
      }
      const kindsOf = (positions: readonly number[]): string =>
        positions.map(kindsAt).join(' over ')
      const count = items[0]!.steps.length
      const before = [...Array(Math.max(place, 0)).keys()]
      const after = [...Array(count).keys()].filter((at) => at > place)
      return {
        steps: lone
          ? name
          : [
              ...(before.length > 0 ? [kindsOf(before)] : []),
              name,
              ...(after.length > 0 ? [kindsOf(after)] : []),
            ].join(' '),
        sorts,
        forms: [...new Set(items.map((item) => item.form))].sort(compare),
        representative,
      }
    })
    .sort(
      (left, right) =>
        severity(left.sorts[0]![0]) - severity(right.sorts[0]![0]) ||
        right.sorts[0]![1] - left.sorts[0]![1] ||
        compare(left.steps, right.steps),
    )
}
