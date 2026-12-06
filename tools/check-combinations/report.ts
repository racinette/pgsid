import { buckets, type Bucket } from './buckets.js'
import { unnamed, unnamedBy, type Tally } from './batch.js'
import { formName, operandForms, origins, type Reach } from './forms.js'
import type { NodeCoverage } from './nodes.js'
import type { Space } from './plan.js'
import type { Finding } from './shrink.js'
import { representativesAtMost } from './triples.js'
import { allRows, baseValues } from './values.js'

const compare = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0)

const table = (rows: readonly (readonly string[])[]): string[] => {
  const widths = rows[0]!.map((_, at) => Math.max(...rows.map((row) => row[at]!.length)))
  return rows.map((row) =>
    row
      .map((cell, at) => (at === 0 ? cell.padEnd(widths[at]!) : cell.padStart(widths[at]!)))
      .join('  ')
      .trimEnd(),
  )
}

const sum = (counts: ReadonlyMap<string, number>): number =>
  [...counts.values()].reduce((total, count) => total + count, 0)

// Cases by the row and the column a count's key gives.
function crossed(
  counts: Tally['counts'],
  rowOf: (kind: string, form: string) => string | null,
): Map<string, Map<string, number>> {
  const rows = new Map<string, Map<string, number>>()
  for (const [key, count] of Object.entries(counts)) {
    const [kind, form, bucket] = key.split('|') as [string, string, Bucket]
    const name = rowOf(kind, form)
    if (name === null) continue
    const row = rows.get(name) ?? new Map<string, number>()
    rows.set(name, row)
    row.set(bucket, (row.get(bucket) ?? 0) + count)
  }
  return rows
}

const short: Readonly<Record<Bucket, string>> = {
  agrees: 'agrees',
  'wrong value': 'value',
  'wrong error': 'error',
  'generator fault': 'fault',
  'undecided by the database': 'undecided',
  unsupported: 'unsupported',
  'refused by the server': 'refused',
  'over budget': 'budget',
}

const countTable = (
  name: string,
  rows: ReadonlyMap<string, ReadonlyMap<string, number>>,
): string[] =>
  table([
    [name, 'cases', ...buckets.map((bucket) => short[bucket])],
    ...[...rows].map(([row, counts]) => [
      row,
      String(sum(counts)),
      ...buckets.map((bucket) => String(counts.get(bucket) ?? 0)),
    ]),
  ])

const sorted = <Value>(rows: ReadonlyMap<string, Value>): Map<string, Value> =>
  new Map([...rows].sort(([left], [right]) => compare(left, right)))

const reasons = (tally: Tally, bucket: string, atMost: number): string[] => {
  const found = Object.entries(tally.reasons)
    .filter(([key]) => key.startsWith(bucket + '|'))
    .map(([key, count]) => [key.slice(bucket.length + 1), count] as const)
    .sort(([left, a], [right, b]) => b - a || compare(left, right))
  const rest = found.slice(atMost).reduce((total, [, count]) => total + count, 0)
  if (found.length === 0) return ['  none']
  return [
    ...found.slice(0, atMost).map(([why, count]) => `${String(count).padStart(9)}  ${why}`),
    ...(rest > 0
      ? [`${String(rest).padStart(9)}  for ${found.length - atMost} other reasons`]
      : []),
  ]
}

const reaches: Readonly<Record<Reach, string>> = {
  'every pair': 'every step and every pair',
  'pairs over constants': 'every step and the pairs also over constants',
  'single steps': 'every step, and no pair',
}

const untaken = ({ untaken: counts }: Tally): string[] => {
  const found = Object.entries(counts).sort(([left], [right]) => compare(left, right))
  if (found.length === 0) return ['  none']
  return found.map(([key, count]) => {
    const [form, type, why] = key.split('|') as [string, string, string]
    return `${String(count).padStart(9)}  ${form}, ${type}: ${why}`
  })
}

const levelNames = ['a step over values', 'a step over a step', 'a step over a step over a step']

// The titles of the report's sections, one for each depth the combinations are of.
export const reportTitles = [
  'Combinations of two steps compared with PostgreSQL',
  'Combinations of three steps, by kind, compared with PostgreSQL',
] as const

// The report with a section put in place of the one it has of that title, the others kept.
export function withSection(report: string, section: string): string {
  const title = section.slice(0, section.indexOf('\n'))
  const found = reportTitles
    .flatMap((name) => {
      const at = report.startsWith(name + '\n') ? 0 : report.indexOf('\n' + name + '\n') + 1
      return at < 0 || (at === 0 && !report.startsWith(name)) ? [] : [[name, at] as const]
    })
    .sort(([, left], [, right]) => left - right)
  const sections = new Map<string, string>(
    found.map(([name, at], index) => [
      name,
      report.slice(at, found[index + 1]?.[1] ?? report.length),
    ]),
  )
  sections.set(title, section)
  return reportTitles.flatMap((name) => sections.get(name) ?? []).join('')
}

// What of the combinations of three steps a run asks: every how many batches of them, how many
// that is, and in which forms.
export type Asked = {
  readonly every: number
  readonly asked: number
  readonly forms: readonly string[]
  // The batches asked of those taken: from which, how many, and of how many.
  readonly window?: { readonly from: number; readonly batches: number; readonly of: number }
}

function whatWasRun(
  space: Space,
  batches: { readonly run: number; readonly all: number },
  nodes: NodeCoverage,
  asked: Asked,
): string[] {
  let single = 0,
    constant = 0
  for (let at = 0; at < space.combinations.length; at++) {
    const item = space.combinations.at(at)!
    if (item.inner === null) single++
    else if (item.constants) constant++
  }
  const pairs = space.combinations.length - single
  const forms = operandForms.flatMap(({ name, reach, cut }) => [
    `  ${name}: ${reaches[reach]}${cut === undefined ? '' : ','}`,
    ...(cut === undefined ? [] : [`    as ${cut}`]),
  ])
  const triples = space.triples
  if (triples !== undefined) {
    const one = triples.kinds.every(([, count]) => count === 1)
    const taken = asked.asked
    const left = operandForms.filter(
      (form) => form.reach !== 'single steps' && !asked.forms.includes(form.name),
    )
    return [
      reportTitles[1],
      '',
      `Written by: node --import tsx/esm tools/check-combinations/run.ts --levels 3${
        asked.every === 1 ? '' : ` --every ${asked.every}`
      }${left.length === 0 ? '' : ` --forms ${asked.forms.join(',')}`}${
        asked.window === undefined || asked.window.batches === asked.window.of
          ? ''
          : ` --from ${asked.window.from} --to ${asked.window.from + asked.window.batches}`
      }`,
      '',
      'What was run',
      '',
      `  ${triples.kinds.length} kinds of the ${space.steps.length} steps, each kind a combination of what the binder, the`,
      '  planner and the emitter tell steps apart by; they are listed at the end.',
      ...(one
        ? [
            '  One step stands for a kind: the first of its forms in the order of their SQL over their',
            '  types.',
          ]
        : [
            `  At most ${representativesAtMost} steps stand for a kind: its forms in the order of their SQL over their types,`,
            '  first each of a step and of types none before it is, then of types none before it is.',
          ]),
      `  ${triples.pairs} combinations of a middle kind over an inner kind whose types fit, with the slot`,
      '  of the middle step the inner one stands at.',
      `  ${space.combinations.length} combinations of an outer kind over them, each made once: of the ways the`,
      '  steps standing for the three kinds and the slots make it, the one at its number among all the',
      '  combinations, so that the slots take their turns.',
      ...(asked.every === 1
        ? ['  Every one of them is asked.']
        : [
            `  ${taken} of them asked: every ${asked.every}th batch of them in their order, which is by the`,
            "  inner step's form, so that a run is spread over the inner kinds;",
            ...(asked.window === undefined || asked.window.batches === asked.window.of
              ? []
              : [
                  `  of those ${asked.window.of} batches, the ${asked.window.batches} from the ${asked.window.from + 1}${
                    asked.window.from === 0 ? 'st' : 'th'
                  } on;`,
                ]),
            `  ${space.combinations.length - taken} are not asked.`,
          ]),
      `  Each over ${allRows} rows of values at most, as the pairs are; each combination is the one of its`,
      '  kinds, so that a form asked is asked over every one, as over a pair asked over constants:',
      ...operandForms.map(({ name, reach, cut }) =>
        reach === 'single steps'
          ? `  ${name}: not asked, as ${cut}`
          : left.some((form) => form.name === name)
            ? `  ${name}: not asked, for the length of the run`
            : `  ${name}: asked`,
      ),
      `  ${batches.run} of ${batches.all} batches.`,
    ]
  }
  return [
    reportTitles[0],
    '',
    'Written by: node --import tsx/esm tools/check-combinations/run.ts',
    '',
    'What was run',
    '',
    `  ${space.steps.length} steps, each over values: ${single} forms of them by the types of their operands.`,
    `  ${pairs} pairs of a step over a step. Where an operand is declared of exactly the type a step`,
    '  gives, every step giving it stands there. Where the operand is generic or the type is converted',
    '  to it, one step of each kind does over int4, text, numeric and an enum and a single step over',
    '  any other type; under a function only an operator is written for and a cast to an array, a',
    '  domain or a composite, and from them, one step of each kind.',
    `  ${space.omitted} pairs of the same steps and types are left out by that.`,
    `  Each over ${allRows} rows of values at most, of ${Object.keys(baseValues).length} base types and the domains, enums, ranges,`,
    '  composites and arrays made of them, as columns; every step and, of the pairs,',
    `  ${constant} also over constants in one row.`,
    ...forms,
    `  ${batches.run} of ${batches.all} batches.`,
    '',
    'Expression nodes of the parser',
    '',
    `  constructed: ${nodes.constructed.join(', ')}`,
    `  refused in a CHECK: ${Object.entries(nodes.refused)
      .sort(([left], [right]) => compare(left, right))
      .map(([node, code]) => `${node} (${code})`)
      .join(', ')}`,
  ]
}

export function renderReport(
  space: Space,
  nodes: NodeCoverage,
  tally: Tally,
  findings: readonly Finding[],
  batches: { readonly run: number; readonly all: number },
  asked: Asked = {
    every: 1,
    asked: space.combinations.length,
    forms: operandForms.map((form) => form.name),
  },
): string {
  const kinds = new Map<string, number>()
  for (const step of space.steps) kinds.set(step.kind, (kinds.get(step.kind) ?? 0) + 1)
  const forms = new Map(
    [
      ...operandForms.flatMap((operands) => origins.map((origin) => formName(origin, operands))),
      '',
    ].map((form) => [form, form || 'before any form'] as const),
  )
  const byForm = crossed(tally.counts, (_, form) => forms.get(form)!)
  const all = crossed(tally.counts, () => 'all')
  const levels = crossed(tally.counts, (kind) => levelNames[kind.split(' over ').length - 1]!)
  const depth = space.triples === undefined ? 2 : 3
  const places =
    depth === 2 ? ['outer step', 'inner step'] : ['outer step', 'middle step', 'inner step']
  const steps = places.flatMap((name, at) => {
    const rows = sorted(crossed(tally.counts, (kind) => kind.split(' over ')[at] ?? null))
    return [
      ...countTable(
        name,
        at === 0
          ? new Map([...rows].map(([kind, counts]) => [`${kind} (${kinds.get(kind)})`, counts]))
          : rows,
      ),
      '',
    ]
  })
  return [
    ...whatWasRun(space, batches, nodes, asked),
    '',
    'Cases',
    '',
    ...countTable('form', new Map([...sorted(byForm), ...all])),
    '',
    ...countTable('level', sorted(levels)),
    '',
    'Findings, the worst first, each combination counted in every form it is wrong in',
    '',
    ...(findings.length === 0 ? ['  none'] : []),
    ...findings.flatMap((finding, at) => [
      `${at + 1}. ${finding.steps}: ${finding.sorts
        .map(([sort, count]) => `${sort} in ${count}`)
        .join(', ')} (${finding.forms.join('; ')})`,
      `   SELECT ${finding.representative.expression}`,
      `   server: ${finding.representative.server}`,
      `   ours:   ${finding.representative.ours}`,
    ]),
    '',
    'Left to the database, by what decides it',
    '',
    ...reasons(tally, 'undecided by the database', 60),
    '',
    'Left to the database by an entry that names nothing that decides it, by form',
    '',
    ...reasons(tally, unnamed, 60),
    '',
    'Of those over types whose text means what it does anywhere, by the call of the runtime that',
    'first gives a result left to the database, reading none',
    '',
    ...reasons(tally, unnamedBy, 60),
    '',
    'The same, by that call and the steps',
    '',
    ...reasons(tally, `${unnamedBy} in`, 80),
    '',
    'Unsupported, by the reason',
    '',
    ...reasons(tally, 'unsupported', 60),
    '',
    'Refused by the server before any form or in a form alone, by SQLSTATE; the others in a CHECK',
    'alone',
    '',
    ...reasons(tally, 'refused by the server', 60),
    '',
    'Not asked in a form, as a type of an operand cannot take it, by the form and the type',
    '',
    ...untaken(tally),
    '',
    'Over budget',
    '',
    ...reasons(tally, 'over budget', 60),
    '',
    ...steps,
    ...(space.triples === undefined
      ? []
      : [
          'Kinds, each with how many steps stand for it',
          '',
          ...space.triples.kinds.map(([kind, count]) => `  ${count}  ${kind}`),
          '',
        ]),
  ].join('\n')
}

// The findings as entries of the file of them, each to be given its cause by hand.
export const renderFixtures = (findings: readonly Finding[]): string =>
  findings
    .map(({ steps, forms, representative }) => JSON.stringify({ ...representative, steps, forms }))
    .join('\n')
