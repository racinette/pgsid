import { buckets, type Bucket } from './buckets.js'
import { unnamed, type Tally } from './batch.js'
import { formName, operandForms, origins, type Reach } from './forms.js'
import type { NodeCoverage } from './nodes.js'
import type { Space } from './plan.js'
import type { Finding } from './shrink.js'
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

export function renderReport(
  space: Space,
  nodes: NodeCoverage,
  tally: Tally,
  findings: readonly Finding[],
  batches: { readonly run: number; readonly all: number },
): string {
  const single = space.combinations.filter((item) => item.inner === null).length
  const pairs = space.combinations.length - single
  const constant = space.combinations.filter((item) => item.constants).length - single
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
  const levels = crossed(tally.counts, (kind) =>
    kind.includes(' over ') ? 'a step over a step' : 'a step over values',
  )
  const outer = crossed(tally.counts, (kind) => kind.split(' over ')[0]!)
  const inner = crossed(tally.counts, (kind) => kind.split(' over ')[1] ?? null)
  return [
    'Combinations of two steps compared with PostgreSQL',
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
    ...operandForms.flatMap(({ name, reach, cut }) => [
      `  ${name}: ${reaches[reach]}${cut === undefined ? '' : ','}`,
      ...(cut === undefined ? [] : [`    as ${cut}`]),
    ]),
    `  ${batches.run} of ${batches.all} batches.`,
    '',
    'Expression nodes of the parser',
    '',
    `  constructed: ${nodes.constructed.join(', ')}`,
    `  refused in a CHECK: ${Object.entries(nodes.refused)
      .sort(([left], [right]) => compare(left, right))
      .map(([node, code]) => `${node} (${code})`)
      .join(', ')}`,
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
    ...countTable(
      'outer step',
      new Map([...sorted(outer)].map(([kind, counts]) => [`${kind} (${kinds.get(kind)})`, counts])),
    ),
    '',
    ...countTable('inner step', sorted(inner)),
    '',
  ].join('\n')
}

// The findings as entries of the file of them, each to be given its cause by hand.
export const renderFixtures = (findings: readonly Finding[]): string =>
  findings
    .map(({ steps, forms, representative }) => JSON.stringify({ ...representative, steps, forms }))
    .join('\n')
