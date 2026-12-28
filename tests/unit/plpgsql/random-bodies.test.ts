import { PGlite } from '@electric-sql/pglite'
import { expect, it } from 'vitest'
import { snapshotCatalog } from '../../../src/catalog/snapshot.js'
import { buildNullabilityCatalog } from '../../../src/query/catalog-adapter.js'
import { combinations, inputs, nothingObserved, observe } from './observed-rows.js'
import { RANDOM_SCHEMA, RANDOM_STATES, RandomBodies } from './random-bodies.js'

const VALUES: Record<string, readonly (string | null)[]> = {
  integer: [null, '0', '1', '2'],
  text: [null, 'a', 'b', '7'],
  'public.mood': [null, 'up', 'down'],
}

it.each([1, 2])(
  'random bodies return no row against what is concluded: seed %i',
  async (seed) => {
    const pg = new PGlite()
    await pg.exec(RANDOM_SCHEMA)
    const bodies = new RandomBodies(seed)
    const sources = new Map<string, string>()
    while (sources.size < 40) {
      const { name, sql } = bodies.function()
      // A body the server's parser refuses is none.
      const made = await pg.exec(sql).then(
        () => true,
        () => false,
      )
      if (made) sources.set(name, sql)
    }
    const snapshot = await snapshotCatalog(pg)
    const catalog = await buildNullabilityCatalog(snapshot)
    let rows = 0
    let conditions = 0
    for (const fn of snapshot.functions) {
      const source = sources.get(fn.name)
      const conclusions = source && catalog.resolveFunctionConclusions(fn)
      if (!conclusions) continue
      conditions += conclusions.conditions.length
      let seen = nothingObserved(conclusions)
      for (const state of RANDOM_STATES) {
        await pg.exec(`BEGIN; TRUNCATE t, u, q, quiet RESTART IDENTITY; ${state}; SAVEPOINT call`)
        for (const args of combinations(
          inputs(fn).map((arg) => VALUES[arg.typeName]!),
          12,
        )) {
          seen = await observe(pg, fn, conclusions, args, seen)
          await pg.exec('ROLLBACK TO SAVEPOINT call')
        }
        await pg.exec('ROLLBACK')
      }
      expect(seen.violations, source).toEqual([])
      rows += seen.rows
    }
    expect(rows).toBeGreaterThan(100)
    expect(conditions).toBeGreaterThan(5)
    await pg.close()
  },
  120_000,
)
