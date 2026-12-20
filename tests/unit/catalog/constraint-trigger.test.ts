import { expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { snapshotCatalog } from '../../../src/catalog/snapshot.js'
import { buildNullabilityCatalog } from '../../../src/query/catalog-adapter.js'

it('reads a constraint trigger as a trigger and not as a constraint', async () => {
  const pg = await PGlite.create()
  try {
    await pg.exec(`
      CREATE TABLE orders (id int PRIMARY KEY, total int CHECK (total >= 0));
      CREATE FUNCTION check_total() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
      CREATE CONSTRAINT TRIGGER total_checked AFTER INSERT ON orders
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_total();`)
    const snapshot = await snapshotCatalog(pg)
    const orders = snapshot.tables.find((t) => t.name === 'orders')!
    expect(orders.constraints.map((c) => c.name).sort()).toEqual(
      expect.not.arrayContaining(['total_checked']),
    )
    expect(orders.constraints.some((c) => c.definition.startsWith('CHECK'))).toBe(true)
    await expect(
      buildNullabilityCatalog(snapshot, { searchPath: ['public'] }),
    ).resolves.toBeDefined()
  } finally {
    await pg.close()
  }
}, 30000)
