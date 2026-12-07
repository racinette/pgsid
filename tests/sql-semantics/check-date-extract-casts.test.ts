import { expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { lowerTableCheck } from '../../src/sql-semantics/catalog-checks.js'
import { rustScalarOwnCanFail } from '../../src/codegen/shared/check-rust-validity.js'
import type { EvalExpression } from '../../src/sql-semantics/eval-expressions.js'

// The units extract_date takes, one spelling of each.
const units = [
  'day',
  'month',
  'quarter',
  'week',
  'dow',
  'isodow',
  'doy',
  'year',
  'decade',
  'century',
  'millennium',
  'julian',
  'isoyear',
  'epoch',
]
const integers = ['int2', 'int4', 'int8']
// The ends of the dates a value holds: the first and last day date_in takes, the local day of the
// least timestamp west of Greenwich, and the infinities.
const finiteEnds = [
  "'4714-11-24 BC'::date",
  "'5874897-12-31'::date",
  "('4714-11-24 00:00:00+00 BC'::timestamptz)::date",
]
const infiniteEnds = ["'-infinity'::date", "'infinity'::date"]

// The cast of numeric to an integer type over the extract, as the CHECK binds it.
function extractCast(value: unknown): EvalExpression | null {
  if (value === null || typeof value !== 'object') return null
  const node = value as EvalExpression
  if (
    node.kind === 'call' &&
    node.operands.length === 1 &&
    node.operands[0]!.kind === 'call' &&
    node.operands[0]!.call.signature?.includes('"extract"')
  )
    return node
  for (const item of Object.values(value)) {
    const found = extractCast(item)
    if (found !== null) return found
  }
  return null
}

// Whether the cast of a date field to an integer type can fail is proven from the dates a value
// holds: for CURRENT_DATE, a finite day, the finite ends; for a column, the infinities as well.
it('proves which casts of a date field to an integer type no date makes fail', async () => {
  const pg = await PGlite.create()
  try {
    await pg.exec("SET TimeZone = 'America/Los_Angeles'")
    const checks: { name: string; unit: string; type: string; finite: boolean }[] = []
    for (const unit of units)
      for (const type of integers)
        for (const finite of [true, false]) {
          const name = `extract_${unit}_${type}_${finite ? 'current' : 'column'}`
          checks.push({ name, unit, type, finite })
          await pg.exec(
            `CREATE TABLE ${name}(d date, CHECK (extract(${unit} from ${finite ? 'current_date' : 'd'})::${type} IS NOT NULL))`,
          )
        }
    const catalog = await snapshotCatalog(pg)
    const context = { maxIdentifierBytes: 63 } as const
    const fails = async (unit: string, type: string, date: string) =>
      pg.query(`SELECT extract(${unit} from ${date})::${type}`).then(
        () => false,
        () => true,
      )
    const proven: string[] = []
    for (const { name, unit, type, finite } of checks) {
      const table = catalog.tables.find((item) => item.name === name)!
      const plan = lowerTableCheck(
        table,
        { ...table.constraints[0]!, enforced: false },
        [],
        catalog.domains,
        'stored',
        [],
        undefined,
        undefined,
        context,
      )!
      const cast = extractCast(plan.expression)
      expect(cast, name).not.toBeNull()
      let serverFails = false
      for (const date of finite ? finiteEnds : [...finiteEnds, ...infiniteEnds])
        serverFails ||= await fails(unit, type, date)
      // A failure at an end is one the proof must allow; a unit with no failure at the ends is
      // one it takes as unable to fail.
      expect([name, rustScalarOwnCanFail(cast!, context)]).toEqual([name, serverFails])
      if (!serverFails) proven.push(name)
    }
    // The calendar positions through every type, and the monotonic units through the types
    // their finite range fits, from CURRENT_DATE only.
    expect(proven.filter((name) => name.endsWith('_column')).length).toBe(7 * 3)
    expect(proven.filter((name) => name.endsWith('_current')).sort()).toEqual(
      [
        ...['day', 'month', 'quarter', 'week', 'dow', 'isodow', 'doy'].flatMap((unit) =>
          integers.map((type) => `extract_${unit}_${type}_current`),
        ),
        ...['year', 'decade', 'century', 'julian', 'isoyear'].flatMap((unit) =>
          ['int4', 'int8'].map((type) => `extract_${unit}_${type}_current`),
        ),
        ...integers.map((type) => `extract_millennium_${type}_current`),
        'extract_epoch_int8_current',
      ].sort(),
    )
  } finally {
    await pg.close()
  }
}, 120_000)
