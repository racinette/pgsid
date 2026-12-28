import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { parseSql } from '../../../src/ast.js'
import { snapshotCatalog } from '../../../src/catalog/snapshot.js'
import { buildNullabilityCatalog } from '../../../src/query/catalog-adapter.js'
import { inferQueryContract } from '../../../src/query/nullability-walk.js'
import type { NullabilityCatalog } from '../../../src/query/types.js'

type Claim = 'notNull' | 'alwaysNull' | 'nullable'

// WHERE and ON test the row before the write, RETURNING reports the row after it. `returned` is
// what PostgreSQL gives for the first column.
const CASES: { name: string; sql: string; claim: Claim; returned: unknown[] }[] = [
  {
    name: 'a set column of a view is not NULL by a CHECK the old row met',
    sql: `UPDATE inv_view SET status = 'paid', amount = id WHERE status = 'open' RETURNING amount`,
    claim: 'notNull',
    returned: [2],
  },
  {
    name: 'a set column of a view is not NOT NULL by a CHECK the old row met',
    sql: `UPDATE inv_view SET status = 'open', amount = NULL WHERE status = 'paid' RETURNING amount`,
    claim: 'alwaysNull',
    returned: [null],
  },
  {
    name: 'a set column of a view is not NOT NULL by the WHERE that found it',
    sql: `UPDATE inv_view SET status = note, amount = NULLIF(id, 1) WHERE amount IS NOT NULL
      RETURNING amount`,
    claim: 'nullable',
    returned: [null],
  },
  {
    name: 'the names of a view are not those of its table',
    sql: `UPDATE inv_renamed SET s = 'paid', m = i WHERE s = 'open' RETURNING m`,
    claim: 'notNull',
    returned: [2],
  },
  {
    name: 'a branch guard describes the new row of a view',
    sql: `UPDATE inv_view SET status = 'paid', amount = id WHERE status = 'open'
      RETURNING CASE WHEN status = 'paid' THEN amount END`,
    claim: 'notNull',
    returned: [2],
  },
  {
    name: 'MERGE into a view',
    sql: `MERGE INTO inv_view v USING pay p ON v.id = p.id AND v.status = 'open'
      WHEN MATCHED THEN UPDATE SET status = 'paid', amount = 7 RETURNING v.amount`,
    claim: 'notNull',
    returned: [7],
  },
  {
    name: 'a column the write leaves alone keeps what the old row proves, through a view',
    sql: `UPDATE inv_view SET status = lower(note) WHERE status = 'paid' RETURNING amount`,
    claim: 'notNull',
    returned: [10],
  },
  {
    name: 'a column the write leaves alone keeps what the old row proves of its NULL',
    sql: `UPDATE inv SET status = note WHERE status = 'open' RETURNING amount`,
    claim: 'alwaysNull',
    returned: [null],
  },
  {
    name: 'a generated column changes with the column it reads',
    sql: `UPDATE gen SET a = NULLIF(id, id) WHERE b IS NOT NULL
      RETURNING CASE WHEN b IS NULL THEN NULL ELSE 1 END`,
    claim: 'nullable',
    returned: [null],
  },
  {
    name: 'a generated column changes in MERGE as well',
    sql: `MERGE INTO gen USING pay p ON gen.id = p.id AND gen.b IS NOT NULL
      WHEN MATCHED THEN UPDATE SET a = NULL RETURNING gen.b`,
    claim: 'alwaysNull',
    returned: [null],
  },
  {
    name: 'a view may show the set column under a second name',
    sql: `UPDATE gen_view SET a = NULL WHERE again IS NOT NULL RETURNING again`,
    claim: 'nullable',
    returned: [null],
  },
  {
    name: 'a view may compute a column from the set one, below another view',
    sql: `UPDATE gen_outer SET x = NULL WHERE y IS NOT NULL RETURNING y`,
    claim: 'nullable',
    returned: [null],
  },
  {
    name: 'a computed column of a view that reads no set column keeps its WHERE',
    sql: `UPDATE gen_outer SET x = NULL WHERE z IS NOT NULL RETURNING z`,
    claim: 'notNull',
    returned: [2, 3],
  },
  {
    name: 'WHERE and a guard speak of two rows of the target, also for a column of another relation',
    sql: `UPDATE tag SET label = 'b' FROM pay p WHERE tag.label = 'a' OR p.state = 'paid'
      RETURNING CASE WHEN tag.label = 'b' THEN p.paid_at ELSE '2000-01-01' END`,
    claim: 'nullable',
    returned: [null],
  },
  {
    name: 'and for a column of a subquery',
    sql: `UPDATE tag SET label = 'b' FROM (SELECT state, paid_at FROM pay) p
      WHERE tag.label = 'a' OR p.state = 'paid'
      RETURNING CASE WHEN tag.label = 'b' THEN p.paid_at ELSE '2000-01-01' END`,
    claim: 'nullable',
    returned: [null],
  },
  {
    name: 'a condition on another relation holds whatever the target is set to',
    sql: `UPDATE tag SET label = 'b' FROM pay p WHERE tag.label = 'a' AND p.state = 'paid'
      RETURNING p.paid_at`,
    claim: 'notNull',
    returned: [new Date('2020-01-01')],
  },
  {
    name: 'a condition is read by the column it names under an alias column list',
    sql: `SELECT q.paid_at FROM (SELECT id, paid_at FROM pay) q JOIN blanks AS x(padded, plain) ON true
      WHERE x.plain = 'a' AND (x.plain = 'a ' OR q.paid_at IS NOT NULL) ORDER BY q.id`,
    claim: 'nullable',
    returned: [null, new Date('2020-01-01')],
  },
  {
    name: 'a write inside a SET expression has rows of its own',
    sql: `WITH u AS (
        UPDATE inv SET status = 'paid', amount = id WHERE status = 'open' RETURNING amount)
      UPDATE gen SET c = (SELECT amount FROM u) WHERE id = 1 RETURNING c`,
    claim: 'nullable',
    returned: [2],
  },
]

describe('evidence and the row it speaks of', () => {
  let pg: PGlite
  let catalog: NullabilityCatalog

  beforeAll(async () => {
    pg = await PGlite.create()
    await pg.exec(`
      CREATE TABLE inv (
        id int PRIMARY KEY, status text NOT NULL, amount int, note text,
        CHECK (CASE WHEN status = 'paid' THEN amount IS NOT NULL ELSE amount IS NULL END));
      CREATE VIEW inv_view AS SELECT id, status, amount, note FROM inv;
      CREATE VIEW inv_renamed AS SELECT id AS i, status AS s, amount AS m FROM inv;
      CREATE TABLE pay (
        id int PRIMARY KEY, state text NOT NULL, paid_at date,
        CHECK (state <> 'paid' OR paid_at IS NOT NULL));
      CREATE TABLE blanks (plain text NOT NULL, padded char(3) NOT NULL);
      INSERT INTO blanks VALUES ('b', 'a');
      CREATE TABLE tag (label text NOT NULL);
      CREATE TABLE gen (
        id int PRIMARY KEY, a int, b int GENERATED ALWAYS AS (a) STORED, c int);
      CREATE VIEW gen_view AS SELECT id, a, a AS again FROM gen;
      CREATE VIEW gen_inner AS SELECT g.k AS id, g.l AS a, g.l + 1 AS a1, g.n + 1 AS c1
        FROM gen AS g(k, l, m, n);
      CREATE VIEW gen_outer AS SELECT id, a AS x, a1 AS y, c1 AS z FROM gen_inner;
      INSERT INTO inv VALUES (1, 'paid', 10, 'PAID'), (2, 'open', NULL, 'void');
      INSERT INTO pay VALUES (1, 'open', NULL), (2, 'paid', '2020-01-01');
      INSERT INTO tag VALUES ('a');
      INSERT INTO gen VALUES (1, 5, DEFAULT, 1), (2, NULL, DEFAULT, 2);
    `)
    catalog = await buildNullabilityCatalog(await snapshotCatalog(pg))
  })

  afterAll(async () => {
    if (!pg.closed) await pg.close()
  })

  it.each(CASES)('$name', async ({ sql, claim, returned }) => {
    const { outputs } = await inferQueryContract((await parseSql(sql)).stmts![0]!.stmt!, catalog)
    await pg.exec('BEGIN')
    try {
      const { rows } = await pg.query<unknown[]>(sql, [], { rowMode: 'array' })
      expect(rows.map((row) => row[0])).toEqual(returned)
    } finally {
      await pg.exec('ROLLBACK')
    }
    const [output] = outputs
    expect(output!.notNull ? 'notNull' : output!.alwaysNull ? 'alwaysNull' : 'nullable').toBe(claim)
  })
})
