import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { parseSql } from '../../../src/ast.js'
import { snapshotCatalog } from '../../../src/catalog/snapshot.js'
import { buildNullabilityCatalog } from '../../../src/query/catalog-adapter.js'
import { inferQueryContract } from '../../../src/query/nullability-walk.js'
import type { NullabilityCatalog } from '../../../src/query/types.js'

// A note on a view is of the rows read through it. Every view here has the note that `a` is not
// NULL, which no WHERE says and which is so of the rows of `item` below 100.

const VIEWS = {
  plain: 'SELECT id, s, a, b FROM item WHERE id < 100',
  checked: 'SELECT id, s, a, b FROM item WHERE id < 100 WITH CASCADED CHECK OPTION',
  over: 'SELECT id, s, a, b FROM bare WHERE id > 0',
  replaced: 'SELECT id, s, a, b FROM item WHERE id < 100',
} as const
// `above` has no note of its own, and shows the rows of a view that has one.
const WRITTEN = ['plain', 'checked', 'over', 'above'] as const

const WRITES: Record<string, (view: string) => string> = {
  INSERT: (view) => `INSERT INTO ${view} (id) VALUES (9) RETURNING a`,
  UPDATE: (view) => `UPDATE ${view} SET a = NULLIF(id, id) RETURNING a`,
  'the NEW row of UPDATE': (view) => `UPDATE ${view} SET a = NULLIF(id, id) RETURNING new.a`,
  'ON CONFLICT DO UPDATE': (view) =>
    `INSERT INTO ${view} (id, a) VALUES (1, 3)
     ON CONFLICT (id) DO UPDATE SET a = NULLIF(${view}.id, 1) RETURNING a`,
  'MERGE that inserts': (view) =>
    `MERGE INTO ${view} v USING (SELECT 9 AS id) s ON v.id = s.id
     WHEN NOT MATCHED THEN INSERT (id) VALUES (s.id) RETURNING v.a`,
  'MERGE that updates': (view) =>
    `MERGE INTO ${view} v USING (SELECT 1 AS id) s ON v.id = s.id
     WHEN MATCHED THEN UPDATE SET a = NULLIF(v.id, 1) RETURNING v.a`,
}

const READS: Record<string, (view: string) => string> = {
  SELECT: (view) => `SELECT a FROM ${view}`,
  'SELECT with a lock': (view) => `SELECT a FROM ${view} FOR UPDATE`,
  DELETE: (view) => `DELETE FROM ${view} RETURNING a`,
  'the OLD row of UPDATE': (view) => `UPDATE ${view} SET a = NULLIF(id, id) RETURNING old.a`,
  'a column that UPDATE leaves alone': (view) => `UPDATE ${view} SET s = 'q' RETURNING a`,
}

describe('the note of a view', () => {
  let pg: PGlite
  let catalog: NullabilityCatalog

  beforeAll(async () => {
    pg = await PGlite.create()
    await pg.exec(`
      CREATE TABLE item (id int PRIMARY KEY, s text, a int, b int);
      INSERT INTO item VALUES (1, 'open', 5, 6), (200, 'x', NULL, 1);
      CREATE VIEW bare AS SELECT id, s, a, b FROM item WHERE id < 100;
      ${Object.entries(VIEWS)
        .map(([name, query]) => `CREATE VIEW ${name} AS ${query};`)
        .join('\n')}
      CREATE VIEW above AS SELECT id, s, a, b FROM plain;
      CREATE FUNCTION nulls() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN NEW.a := NULL; RETURN NEW; END $$;
      CREATE TRIGGER nulls INSTEAD OF UPDATE ON replaced FOR EACH ROW EXECUTE FUNCTION nulls();
      CREATE VIEW over_replaced AS SELECT id, s, a, b FROM replaced;
    `)
    const snapshot = await snapshotCatalog(pg)
    for (const view of snapshot.views) if (view.name in VIEWS) view.claims = ['a IS NOT NULL']
    catalog = await buildNullabilityCatalog(snapshot)
  })

  afterAll(() => pg.close())

  const answer = async (sql: string): Promise<unknown> => {
    await pg.exec('BEGIN')
    try {
      const { rows } = await pg.query<unknown[]>(sql, [], { rowMode: 'array' })
      expect(rows).toHaveLength(1)
      return rows[0]![0]
    } finally {
      await pg.exec('ROLLBACK')
    }
  }
  const claim = async (sql: string): Promise<boolean> =>
    (await inferQueryContract((await parseSql(sql)).stmts![0]!.stmt!, catalog)).outputs[0]!.notNull

  describe.each(WRITTEN)('%s', (view) => {
    it.each(Object.entries(WRITES))('is not of the row written: %s', async (_, statement) => {
      expect(await answer(statement(view))).toBeNull()
      expect(await claim(statement(view))).toBe(false)
    })
    it.each(Object.entries(READS))('is of the row read: %s', async (_, statement) => {
      expect(await answer(statement(view))).toBe(5)
      expect(await claim(statement(view))).toBe(true)
    })
  })

  it.each([
    [
      'a row in conflict that the view does not show',
      `INSERT INTO plain (id, a) VALUES (200, 3) ON CONFLICT (id) DO UPDATE SET s = 'q' RETURNING a`,
    ],
    ['a row a trigger makes in place of the write', `UPDATE replaced SET s = 'q' RETURNING a`],
    ['and one of a view over that', `UPDATE over_replaced SET s = 'q' RETURNING a`],
  ])('is not of %s', async (_, sql) => {
    expect(await answer(sql)).toBeNull()
    expect(await claim(sql)).toBe(false)
  })

  it('is of the row that such a trigger was given', async () => {
    const sql = `UPDATE replaced SET s = 'q' RETURNING old.a`
    expect(await answer(sql)).toBe(5)
  })
})
