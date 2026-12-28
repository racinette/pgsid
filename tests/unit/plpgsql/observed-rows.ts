import type { PGlite } from '@electric-sql/pglite'
import { quotedIdentifier } from '../../../src/catalog/type-lookup.js'
import type { FunctionInfo } from '../../../src/catalog/types.js'
import type { FunctionConclusions, Outcome } from '../../../src/plpgsql/index.js'

export interface Observation {
  readonly calls: number
  readonly errors: number
  readonly rows: number
  /** For each column whether a row had NULL in it. */
  readonly nulls: boolean[]
  /** What a returned row made false. */
  readonly violations: string[]
}

export const inputs = (fn: FunctionInfo) =>
  fn.args.flatMap((arg, position) =>
    arg.mode === 'out' || arg.mode === 'table' ? [] : [{ ...arg, position }],
  )

const matches = (
  outcome: Outcome,
  values: readonly (string | null)[],
  argumentNull: ReadonlyMap<number, boolean>,
): boolean =>
  outcome.arguments.every(({ argument, is }) => argumentNull.get(argument) === (is === 'null')) &&
  outcome.columns.every((column, index) => {
    const value = values[index]!
    const { null: nullness, literals } = column
    if (value !== null && literals && !literals.includes(value)) return false
    if (nullness.kind === 'never') return value !== null
    if (nullness.kind === 'always') return value === null
    if (nullness.kind === 'unknown') return true
    const absent = nullness.of.some((argument) => argumentNull.get(argument))
    return nullness.exact ? (value === null) === absent : value !== null || absent
  })

/** Calls a function once and holds every row it returns against what is concluded of it. */
export async function observe(
  pg: PGlite,
  fn: FunctionInfo,
  conclusions: FunctionConclusions,
  args: readonly (string | null)[],
  into: Observation,
): Promise<Observation> {
  const parameters = inputs(fn)
  const single = conclusions.columns.length === 1
  const byValue = conclusions.conditions.some((condition) => /\bVALUE\b/u.test(condition))
  const names = conclusions.columns.map((column) =>
    single && byValue ? 'value' : quotedIdentifier(column.name || 'value'),
  )
  const given = parameters.map((arg, index) => {
    const value = args[index]!
    const text = value === null ? 'NULL' : `'${value.replaceAll("'", "''")}'`
    const type = arg.typeName === 'anyelement' ? 'text' : arg.typeName
    const named =
      arg.name && !names.includes(quotedIdentifier(arg.name)) ? quotedIdentifier(arg.name) : null
    return `${text}::${type} AS "$${arg.position + 1}"${named ? `, ${text}::${type} AS ${named}` : ''}`
  })
  const conditions = conclusions.conditions.map(
    (condition, index) =>
      `(${condition.replace(/\$(\d+)/gu, '"$$$1"')}) IS NOT FALSE AS "condition ${index}"`,
  )
  const sql =
    `SELECT ${[...names.map((name, index) => `r.${name}::text AS "column ${index}"`), ...conditions].join(', ')} ` +
    `FROM (SELECT ${given.length > 0 ? given.join(', ') : '1 AS none'}) AS a, ` +
    `LATERAL ${quotedIdentifier(fn.schema)}.${quotedIdentifier(fn.name)}(` +
    `${parameters.map((arg) => `a."$${arg.position + 1}"`).join(', ')}) AS r(${names.join(', ')})`
  let rows: Record<string, unknown>[]
  try {
    rows = (await pg.query<Record<string, unknown>>(sql)).rows
  } catch {
    return { ...into, calls: into.calls + 1, errors: into.errors + 1 }
  }
  const call = `${fn.name}(${args.map((arg) => arg ?? 'NULL').join(', ')})`
  const nulls = [...into.nulls]
  const violations = [...into.violations]
  const argumentNull = new Map(parameters.map((arg, index) => [arg.position, args[index] === null]))
  for (const row of rows) {
    const values = names.map((_, index) => row[`column ${index}`] as string | null)
    values.forEach((value, index) => {
      if (value === null) nulls[index] = true
    })
    if (!conclusions.outcomes.some((outcome) => matches(outcome, values, argumentNull)))
      violations.push(`${call} returned (${values.join(', ')}), of no outcome`)
    conclusions.conditions.forEach((condition, index) => {
      if (row[`condition ${index}`] !== true)
        violations.push(`${call} returned (${values.join(', ')}) against ${condition}`)
    })
  }
  return {
    calls: into.calls + 1,
    errors: into.errors,
    rows: into.rows + rows.length,
    nulls,
    violations,
  }
}

export const nothingObserved = (conclusions: FunctionConclusions): Observation => ({
  calls: 0,
  errors: 0,
  rows: 0,
  nulls: conclusions.columns.map(() => false),
  violations: [],
})

/** Up to `limit` of the ways to take one value of each list, spread over all of them. */
export function combinations<T>(lists: readonly (readonly T[])[], limit: number): T[][] {
  const total = lists.reduce((product, list) => product * list.length, 1)
  const taken = Math.min(total, limit)
  return Array.from({ length: taken }, (_, index) => {
    let rest = Math.floor((index * total) / taken)
    return lists.map((list) => {
      const value = list[rest % list.length]!
      rest = Math.floor(rest / list.length)
      return value
    })
  })
}
