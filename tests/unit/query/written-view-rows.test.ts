import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { parseSql } from '../../../src/ast.js'
import { snapshotCatalog } from '../../../src/catalog/snapshot.js'
import { buildNullabilityCatalog } from '../../../src/query/catalog-adapter.js'
import { inferQueryContract } from '../../../src/query/nullability-walk.js'
import type { NullabilityCatalog } from '../../../src/query/types.js'

// A row that is read through a view meets the WHERE of the view, and so does the OLD row of a write.
// The row that is written meets it only where a check option asks. Every view here shows the rows
// of `item` whose `a` is not NULL.

const OPTIONS = {
  none: '',
  local: 'WITH LOCAL CHECK OPTION',
  cascaded: 'WITH CASCADED CHECK OPTION',
} as const
const NAMES = Object.keys(OPTIONS) as (keyof typeof OPTIONS)[]
const NESTED = NAMES.flatMap((inner) => [
  { view: `in_${inner}`, asked: inner !== 'none' },
  ...NAMES.map((outer) => ({
    view: `${outer}_over_${inner}`,
    asked: inner !== 'none' || outer === 'cascaded',
  })),
])

const LEAVING: Record<string, (view: string) => string> = {
  INSERT: (view) => `INSERT INTO ${view} (id, a) VALUES (9, NULLIF(1, 1)) RETURNING a`,
  UPDATE: (view) => `UPDATE ${view} SET a = NULLIF(id, id) RETURNING a`,
  'UPDATE, NEW': (view) => `UPDATE ${view} SET a = NULLIF(id, id) RETURNING new.a`,
  'UPDATE, in a subquery': (view) =>
    `UPDATE ${view} SET a = NULLIF(id, id) RETURNING (SELECT ${view}.a)`,
  'ON CONFLICT DO UPDATE': (view) =>
    `INSERT INTO ${view} (id, a) VALUES (1, 3)
     ON CONFLICT (id) DO UPDATE SET a = NULLIF(${view}.id, 1) RETURNING a`,
  'MERGE that inserts': (view) =>
    `MERGE INTO ${view} v USING (SELECT 9 AS id) s ON v.id = s.id
     WHEN NOT MATCHED THEN INSERT (id, a) VALUES (s.id, NULLIF(1, 1)) RETURNING v.a`,
  'MERGE that updates': (view) =>
    `MERGE INTO ${view} v USING (SELECT 1 AS id) s ON v.id = s.id
     WHEN MATCHED THEN UPDATE SET a = NULLIF(v.id, 1) RETURNING v.a`,
}

const CASES: { name: string; sql: string; notNull: boolean; returned: unknown }[] = [
  {
    name: 'a column that an UPDATE leaves alone is that of the row read',
    sql: `UPDATE none_over_none SET s = 'q' RETURNING a`,
    notNull: true,
    returned: 5,
  },
  {
    name: 'and one that MERGE leaves alone',
    sql: `MERGE INTO in_none v USING (SELECT 1 AS id) s ON v.id = s.id
      WHEN MATCHED THEN UPDATE SET s = 'q' RETURNING v.a`,
    notNull: true,
    returned: 5,
  },
  {
    name: 'but not where MERGE may insert as well',
    sql: `MERGE INTO in_none v USING (SELECT 9 AS id) s ON v.id = s.id
      WHEN MATCHED THEN UPDATE SET s = 'q' WHEN NOT MATCHED THEN INSERT (id) VALUES (9) RETURNING v.a`,
    notNull: false,
    returned: null,
  },
  {
    name: 'the OLD row of an UPDATE',
    sql: 'UPDATE none_over_none SET a = NULL RETURNING old.a',
    notNull: true,
    returned: 5,
  },
  {
    name: 'the OLD row in a subquery',
    sql: 'UPDATE none_over_none SET a = NULL RETURNING (SELECT old.a)',
    notNull: true,
    returned: 5,
  },
  {
    name: 'the row a SET expression reads',
    sql: 'UPDATE renamed SET x = x + 1 RETURNING x',
    notNull: true,
    returned: 6,
  },
  {
    name: 'what a view computes of a column set and one left alone',
    sql: 'UPDATE computing SET b = 4 RETURNING total',
    notNull: true,
    returned: 9,
  },
  {
    name: 'and of one that may be set to NULL',
    sql: 'UPDATE computing SET b = NULLIF(id, id) RETURNING total',
    notNull: false,
    returned: null,
  },
  {
    name: 'the row of a DELETE',
    sql: 'DELETE FROM none_over_none RETURNING a',
    notNull: true,
    returned: 5,
  },
  {
    name: 'the row a MERGE deletes',
    sql: `MERGE INTO in_none v USING (SELECT 1 AS id) s ON v.id = s.id
      WHEN MATCHED THEN DELETE RETURNING v.a`,
    notNull: true,
    returned: 5,
  },
  {
    name: 'a row in conflict that the view does not show',
    sql: `INSERT INTO in_none (id, a) VALUES (2, 3) ON CONFLICT (id) DO UPDATE SET s = 'q' RETURNING a`,
    notNull: false,
    returned: null,
  },
  {
    name: 'what a SET expression reads of it',
    sql: `INSERT INTO in_none (id, a) VALUES (2, 3)
      ON CONFLICT (id) DO UPDATE SET a = in_none.a RETURNING a`,
    notNull: false,
    returned: null,
  },
  {
    name: 'a trigger on the table beneath, which no check option is there to refuse',
    sql: `UPDATE triggered SET s = 'q' RETURNING a`,
    notNull: false,
    returned: null,
  },
  {
    name: 'the OLD row before a trigger on the table beneath',
    sql: `UPDATE triggered SET s = 'q' RETURNING old.a`,
    notNull: true,
    returned: 5,
  },
  {
    name: 'a trigger in place of the write to a view beneath, which no check option asks',
    sql: `UPDATE over_replaced SET s = 'q' RETURNING a`,
    notNull: false,
    returned: null,
  },
  {
    name: 'what the outer view computes of its row',
    sql: `UPDATE over_replaced SET s = 'q' RETURNING a_or_0`,
    notNull: true,
    returned: 0,
  },
  {
    name: 'a view between such a trigger and a check option',
    sql: `UPDATE over_middle SET s = 'q' RETURNING a`,
    notNull: true,
    returned: 'refused',
  },
  {
    name: 'a view whose own body locks',
    sql: 'UPDATE locking SET a = NULLIF(id, id) RETURNING a',
    notNull: false,
    returned: null,
  },
]

describe('rows written through a view', () => {
  let pg: PGlite
  let catalog: NullabilityCatalog

  beforeAll(async () => {
    pg = await PGlite.create()
    const nulls = `RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.a := NULL; RETURN NEW; END $$`
    await pg.exec(`
      CREATE TABLE item (id int PRIMARY KEY, s text NOT NULL DEFAULT 'open', a int);
      INSERT INTO item VALUES (1, 'open', 5), (2, 'x', NULL);
      ${NAMES.map(
        (inner) => `
        CREATE VIEW in_${inner} AS SELECT * FROM item WHERE a IS NOT NULL ${OPTIONS[inner]};
        ${NAMES.map(
          (outer) => `CREATE VIEW ${outer}_over_${inner} AS
            SELECT * FROM in_${inner} WHERE id > 0 ${OPTIONS[outer]};`,
        ).join('')}`,
      ).join('')}
      CREATE VIEW renamed AS SELECT i AS k, x FROM in_none AS n (i, t, x);
      CREATE TABLE pair (id int PRIMARY KEY, a int, b int);
      INSERT INTO pair VALUES (1, 5, 6);
      CREATE VIEW computing AS SELECT id, a, b, a + b AS total FROM pair
        WHERE a IS NOT NULL AND b IS NOT NULL;
      CREATE TABLE ruled (LIKE item);
      CREATE RULE elsewhere AS ON INSERT TO ruled DO INSTEAD
        INSERT INTO item VALUES (NEW.id, NEW.s, NULL) RETURNING *;
      CREATE VIEW over_ruled AS SELECT * FROM ruled WHERE a IS NOT NULL;
      CREATE VIEW locking AS SELECT * FROM item WHERE a IS NOT NULL FOR UPDATE;
      CREATE FUNCTION nulls() ${nulls};
      CREATE TABLE hooked (LIKE item);
      INSERT INTO hooked VALUES (1, 'open', 5);
      CREATE TRIGGER nulls BEFORE INSERT OR UPDATE ON hooked FOR EACH ROW EXECUTE FUNCTION nulls();
      CREATE VIEW triggered AS SELECT * FROM hooked WHERE a IS NOT NULL;
      CREATE VIEW replaced AS SELECT * FROM item WHERE a IS NOT NULL;
      CREATE TRIGGER nulls INSTEAD OF INSERT OR UPDATE ON replaced FOR EACH ROW EXECUTE FUNCTION nulls();
      CREATE VIEW over_replaced AS SELECT id, s, a, coalesce(a, 0) AS a_or_0 FROM replaced
        WHERE id > 0 WITH CASCADED CHECK OPTION;
      CREATE VIEW middle AS SELECT id, s, a FROM replaced WHERE a IS NOT NULL;
      CREATE VIEW over_middle WITH (check_option = CASCADED) AS SELECT * FROM middle;
    `)
    catalog = await buildNullabilityCatalog(await snapshotCatalog(pg))
  })

  afterAll(async () => {
    if (!pg.closed) await pg.close()
  })

  const answer = async (sql: string): Promise<unknown> => {
    await pg.exec('BEGIN')
    try {
      const { rows } = await pg.query<unknown[]>(sql, [], { rowMode: 'array' })
      expect(rows).toHaveLength(1)
      return rows[0]![0]
    } catch (error) {
      if (/violates check option/u.test(String(error))) return 'refused'
      throw error
    } finally {
      await pg.exec('ROLLBACK')
    }
  }
  const claim = async (sql: string): Promise<boolean> =>
    (await inferQueryContract((await parseSql(sql)).stmts![0]!.stmt!, catalog)).outputs[0]!.notNull

  describe.each(NESTED)('$view', ({ view, asked }) => {
    it.each(Object.entries(LEAVING))('%s', async (_, statement) => {
      const sql = statement(view)
      expect(await answer(sql)).toBe(asked ? 'refused' : null)
      expect(await claim(sql)).toBe(asked)
    })
  })

  it.each(CASES)('$name', async ({ sql, notNull, returned }) => {
    expect(await answer(sql)).toBe(returned)
    expect(await claim(sql)).toBe(notNull)
  })

  it('refuses a rule on the table beneath, which returns what it likes', async () => {
    const sql = `INSERT INTO over_ruled VALUES (9, 'x', 5) RETURNING a`
    expect(await answer(sql)).toBeNull()
    await expect(claim(sql)).rejects.toThrow('DO INSTEAD rule')
  })
})
