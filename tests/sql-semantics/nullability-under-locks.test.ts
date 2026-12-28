import { PGlite } from '@electric-sql/pglite'
import { Client } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { parseSql } from '../../src/ast.js'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { buildNullabilityCatalog } from '../../src/query/catalog-adapter.js'
import { inferQueryContract } from '../../src/query/nullability-walk.js'
import type { NullabilityCatalog } from '../../src/query/types.js'

// What a statement returns of a row that another transaction changes while it waits for the lock.
// PostgreSQL reads that row again and no other, so it can come back beside what no longer goes
// with it.

const serverUrl = process.env['PGSID_TEST_SERVER_URL']
const database = `pgsid_enc_probe_locks_${process.pid}`
const url = (name?: string): string => {
  const parsed = new URL(serverUrl!)
  if (name) parsed.pathname = `/${name}`
  return parsed.href
}

const AUTHOR = '(SELECT u.name FROM users u WHERE u.id = p.user_id)'
const JOINED = 'posts p LEFT JOIN users u ON u.id = p.user_id'
const SCHEMA = `
  CREATE TABLE users (id int PRIMARY KEY, name text NOT NULL);
  CREATE TABLE posts (
    id int PRIMARY KEY, user_id int NOT NULL REFERENCES users, note text,
    status text NOT NULL DEFAULT 'open', amount int,
    CHECK (status <> 'paid' OR amount IS NOT NULL));
  CREATE TABLE likes (
    id int PRIMARY KEY,
    post_id int NOT NULL REFERENCES posts ON UPDATE CASCADE ON DELETE CASCADE);
  CREATE VIEW authored AS SELECT p.id, p.user_id, ${AUTHOR} AS name FROM posts p;
  CREATE VIEW authored_locked AS SELECT p.id, p.user_id, ${AUTHOR} AS name FROM posts p FOR UPDATE;
  CREATE VIEW authored_noted AS SELECT p.id, p.user_id, ${AUTHOR} AS name FROM posts p;
  CREATE VIEW paid AS SELECT p.id, p.note FROM posts p WHERE p.status = 'paid';
  CREATE VIEW joined_locked AS SELECT p.user_id, u.name FROM ${JOINED} FOR SHARE OF p;
`

// What notes above the views say, which is so of every row read in one snapshot.
const NOTES: Record<string, string> = {
  authored_noted: 'name IS NOT NULL',
  paid: 'note IS NOT NULL',
}

// What the other transaction does before the statement starts; it commits once the statement waits.
const REPOINT = `INSERT INTO users VALUES (2, 'new'); UPDATE posts SET user_id = 2`
const RENUMBER = `${REPOINT}, id = 5`
const UNPAY = `UPDATE posts SET amount = NULL, status = 'open', note = NULL`

interface Case {
  name: string
  race?: string
  sql: string
  /** Whether each column is claimed to be NOT NULL. */
  claims: boolean[]
  returned: unknown[][]
  /** Whether the statement has to wait for the other transaction. */
  waits?: boolean
}

// What the server gives as NULL in the row it read again, or wrote.
const BROKEN: Case[] = [
  ...['UPDATE', 'NO KEY UPDATE', 'SHARE'].map((strength) => ({
    name: `FOR ${strength} OF the referencing side of a join`,
    race: REPOINT,
    sql: `SELECT p.user_id, u.name FROM ${JOINED} FOR ${strength} OF p`,
    claims: [true, false],
    returned: [[2, null]],
  })),
  {
    name: 'FOR KEY SHARE, which waits where a key changes too',
    race: RENUMBER,
    sql: `SELECT p.user_id, u.name FROM ${JOINED} FOR KEY SHARE OF p`,
    claims: [true, false],
    returned: [[2, null]],
  },
  {
    name: 'a scalar subquery over a row locked without OF',
    race: REPOINT,
    sql: `SELECT p.user_id, ${AUTHOR} FROM posts p FOR UPDATE`,
    claims: [true, false],
    returned: [[2, null]],
  },
  {
    name: 'a lock inside a CTE',
    race: REPOINT,
    sql: `WITH l AS (SELECT p.user_id, ${AUTHOR} AS name FROM posts p FOR UPDATE) SELECT * FROM l`,
    claims: [true, false],
    returned: [[2, null]],
  },
  {
    name: 'a lock inside a subquery',
    race: REPOINT,
    sql: `SELECT * FROM (SELECT p.user_id, u.name FROM ${JOINED} FOR UPDATE OF p) s`,
    claims: [true, false],
    returned: [[2, null]],
  },
  {
    name: 'a lock on a subquery',
    race: REPOINT,
    sql: `SELECT * FROM (SELECT p.user_id, ${AUTHOR} AS name FROM posts p) s FOR UPDATE`,
    claims: [true, false],
    returned: [[2, null]],
  },
  {
    name: 'a lock on a view',
    race: REPOINT,
    sql: 'SELECT user_id, name FROM authored FOR UPDATE',
    claims: [true, false],
    returned: [[2, null]],
  },
  {
    name: 'a lock on a view with a note, which is of two tables',
    race: REPOINT,
    sql: 'SELECT user_id, name FROM authored_noted FOR UPDATE',
    claims: [true, false],
    returned: [[2, null]],
  },
  {
    name: 'the row of before of a view with a note, which is of two tables',
    race: REPOINT,
    sql: 'UPDATE authored_noted SET id = id RETURNING old.user_id, old.name',
    claims: [true, false],
    returned: [[2, null]],
  },
  {
    name: 'a lock in the body of a view',
    race: REPOINT,
    sql: 'SELECT user_id, name FROM authored_locked',
    claims: [true, false],
    returned: [[2, null]],
  },
  {
    name: 'a lock on a join in the body of a view',
    race: REPOINT,
    sql: 'SELECT user_id, name FROM joined_locked',
    claims: [true, false],
    returned: [[2, null]],
  },
  {
    name: 'an aggregate over locked rows',
    race: REPOINT,
    sql: `SELECT s.user_id, max(s.name) FROM
      (SELECT p.user_id, ${AUTHOR} AS name FROM posts p FOR UPDATE) s GROUP BY s.user_id`,
    claims: [true, false],
    returned: [[2, null]],
  },
  {
    name: 'a referenced row that is locked, and gone by then',
    race: 'UPDATE posts SET user_id = 3; DELETE FROM users WHERE id = 1',
    sql: 'SELECT (SELECT u.name FROM users u WHERE u.id = p.user_id FOR UPDATE) FROM posts p',
    claims: [false],
    returned: [[null]],
  },
  {
    name: 'a referenced row that is locked, and skipped',
    race: 'SELECT FROM users FOR UPDATE',
    sql: `SELECT (SELECT u.name FROM users u WHERE u.id = p.user_id FOR UPDATE SKIP LOCKED)
      FROM posts p`,
    claims: [false],
    returned: [[null]],
    waits: false,
  },
  {
    name: 'the locked row looked up in its own table',
    race: RENUMBER,
    sql: 'SELECT p.id, (SELECT q.status FROM posts q WHERE q.id = p.id) FROM posts p FOR UPDATE',
    claims: [true, false],
    returned: [[5, null]],
  },
  {
    name: 'two joins from a locked row',
    race: 'INSERT INTO posts VALUES (9, 1); UPDATE likes SET post_id = 9',
    sql: `SELECT l.post_id, p.status, u.name FROM likes l LEFT JOIN posts p ON p.id = l.post_id
      LEFT JOIN users u ON u.id = p.user_id FOR UPDATE OF l`,
    claims: [true, false, false],
    returned: [[9, null, null]],
  },
  {
    name: 'the target of an UPDATE',
    race: REPOINT,
    sql: `UPDATE posts p SET note = 'x' RETURNING p.user_id, ${AUTHOR}`,
    claims: [true, false],
    returned: [[2, null]],
  },
  {
    name: 'its OLD row',
    race: REPOINT,
    sql: `UPDATE posts p SET note = 'x'
      RETURNING old.user_id, (SELECT u.name FROM users u WHERE u.id = old.user_id)`,
    claims: [true, false],
    returned: [[2, null]],
  },
  {
    name: 'its SET expression',
    race: REPOINT,
    sql: `UPDATE posts p SET note = ${AUTHOR} RETURNING p.user_id, p.note`,
    claims: [true, false],
    returned: [[2, null]],
  },
  {
    name: 'an UPDATE through a view',
    race: REPOINT,
    sql: 'UPDATE authored SET id = id RETURNING user_id, name',
    claims: [true, false],
    returned: [[2, null]],
  },
  {
    name: 'the target of a DELETE',
    race: REPOINT,
    sql: `DELETE FROM posts p RETURNING p.user_id, ${AUTHOR}`,
    claims: [true, false],
    returned: [[2, null]],
  },
  {
    name: 'the target of a MERGE',
    race: REPOINT,
    sql: `MERGE INTO posts p USING (SELECT 1 AS id) s ON p.id = s.id
      WHEN MATCHED THEN UPDATE SET note = 'x' RETURNING p.user_id, ${AUTHOR}`,
    claims: [true, false],
    returned: [[2, null]],
  },
  {
    name: 'the row in conflict',
    race: REPOINT,
    sql: `INSERT INTO posts AS p (id, user_id) VALUES (1, 1)
      ON CONFLICT (id) DO UPDATE SET note = 'x' RETURNING p.user_id, ${AUTHOR}`,
    claims: [true, false],
    returned: [[2, null]],
  },
  {
    name: 'a row inserted for a user the snapshot has not seen',
    // The statement waits to learn whether the other's post 7 stays.
    race: `INSERT INTO users VALUES (2, 'new'); INSERT INTO posts VALUES (7, 1);
      DELETE FROM posts WHERE id = 7`,
    sql: `INSERT INTO posts AS p (id, user_id) VALUES (7, 2) RETURNING p.user_id, ${AUTHOR}`,
    claims: [true, false],
    returned: [[2, null]],
  },
  {
    name: 'a row inserted for a user of the same statement, without another connection',
    sql: `WITH n AS (INSERT INTO users VALUES (2, 'new') RETURNING id)
      INSERT INTO posts AS p (id, user_id) SELECT 7, id FROM n RETURNING p.user_id, ${AUTHOR}`,
    claims: [true, false],
    returned: [[2, null]],
  },
  {
    name: 'a row set to a user of the same statement, without another connection',
    sql: `WITH n AS (INSERT INTO users VALUES (2, 'new') RETURNING id)
      UPDATE posts p SET user_id = n.id FROM n RETURNING ${AUTHOR}`,
    claims: [false],
    returned: [[null]],
  },
  {
    name: 'the same where EXISTS tested the user it had before',
    sql: `WITH n AS (INSERT INTO users VALUES (2, 'new') RETURNING id)
      UPDATE posts p SET user_id = n.id FROM n
      WHERE EXISTS (SELECT FROM users u WHERE u.id = p.user_id) RETURNING ${AUTHOR}`,
    claims: [false],
    returned: [[null]],
  },
]

// What no change can break: a condition tested again, a constraint on the row itself, or rows that
// are all of the snapshot.
const KEPT: Case[] = [
  {
    name: 'a view with a note that no lock reads',
    sql: 'SELECT user_id, name FROM authored_noted',
    claims: [true, true],
    returned: [[1, 'old']],
  },
  {
    name: "a lock on a view of one table with a note, whose row is the view's when read again",
    race: `UPDATE posts SET note = 'm'`,
    sql: 'SELECT id, note FROM paid FOR UPDATE',
    claims: [true, true],
    returned: [[1, 'm']],
  },
  {
    name: 'and whose row is gone from it by then',
    race: UNPAY,
    sql: 'SELECT id, note FROM paid FOR UPDATE',
    claims: [true, true],
    returned: [],
  },
  {
    name: 'an inner join',
    race: REPOINT,
    sql: `SELECT p.user_id, u.name FROM posts p JOIN users u ON u.id = p.user_id FOR UPDATE OF p`,
    claims: [true, true],
    returned: [],
  },
  {
    name: 'a WHERE',
    race: UNPAY,
    sql: 'SELECT note FROM posts WHERE note IS NOT NULL FOR UPDATE',
    claims: [true],
    returned: [],
  },
  {
    name: 'a WHERE outside a locked subquery',
    race: UNPAY,
    sql: 'SELECT note FROM (SELECT * FROM posts FOR UPDATE) s WHERE note IS NOT NULL',
    claims: [true],
    returned: [],
  },
  {
    name: 'a strict join condition',
    race: UNPAY,
    sql: 'SELECT p.amount FROM posts p JOIN users u ON u.id <= p.amount FOR UPDATE OF p',
    claims: [true],
    returned: [],
  },
  {
    name: 'a CHECK and a WHERE',
    race: UNPAY,
    sql: `SELECT amount FROM posts WHERE status = 'paid' FOR UPDATE`,
    claims: [true],
    returned: [],
  },
  {
    name: 'a CHECK and a branch',
    race: UNPAY,
    sql: `SELECT CASE WHEN status = 'paid' THEN amount ELSE 0 END FROM posts FOR UPDATE`,
    claims: [true],
    returned: [[0]],
  },
  {
    name: 'a key and the same key tested by EXISTS',
    race: REPOINT,
    sql: `SELECT ${AUTHOR} FROM posts p
      WHERE EXISTS (SELECT FROM users u WHERE u.id = p.user_id) FOR UPDATE`,
    claims: [true],
    returned: [],
  },
  {
    name: 'a join that does not read the locked row',
    race: REPOINT,
    sql: `SELECT p.user_id, a.name FROM posts p LEFT JOIN users a ON a.id = 1
      LEFT JOIN users b ON b.id = 1 WHERE b.name IS NOT NULL FOR UPDATE OF p`,
    claims: [true, true],
    returned: [[2, 'old']],
  },
  {
    name: 'a lock on another relation',
    race: `${REPOINT}; UPDATE likes SET id = 8`,
    sql: `SELECT l.id, p.user_id, ${AUTHOR} FROM posts p JOIN likes l ON l.post_id = p.id
      FOR UPDATE OF l`,
    claims: [true, true, true],
    returned: [[8, 1, 'old']],
  },
  {
    name: 'a lock on a CTE, which is none on what it reads',
    race: REPOINT,
    sql: `WITH l AS (SELECT p.user_id, ${AUTHOR} AS name FROM posts p) SELECT * FROM l FOR UPDATE`,
    claims: [true, true],
    returned: [[1, 'old']],
    waits: false,
  },
  {
    name: 'the FROM of an UPDATE',
    race: REPOINT,
    sql: `UPDATE posts t SET note = 'x' FROM ${JOINED} WHERE p.id = t.id
      RETURNING t.user_id, p.user_id, u.name, ${AUTHOR}`,
    claims: [true, true, true, true],
    returned: [[2, 1, 'old', 'old']],
  },
  {
    name: 'the USING of a DELETE',
    race: `${REPOINT}; UPDATE likes SET id = 8`,
    sql: `DELETE FROM likes l USING ${JOINED} WHERE p.id = l.post_id
      RETURNING l.id, p.user_id, u.name`,
    claims: [true, true, true],
    returned: [[8, 1, 'old']],
  },
  {
    name: 'the source of a MERGE',
    race: REPOINT,
    sql: `MERGE INTO posts t USING (SELECT p.id, u.name FROM ${JOINED}) s ON t.id = s.id
      WHEN MATCHED THEN UPDATE SET note = 'x' RETURNING t.user_id, s.name`,
    claims: [true, true],
    returned: [[2, 'old']],
  },
]

// PostgreSQL 18.1 computes a LATERAL item again from the new version of the row, and later ones
// keep the item of the old one, so what is returned is not asked.
const LATERAL: { name: string; sql: string; claims: boolean[] }[] = [
  {
    name: 'the argument of a strict function',
    sql: 'SELECT p.amount FROM posts p, generate_series(1, p.amount) FOR UPDATE OF p',
    claims: [false],
  },
  {
    name: 'an element of the row under a branch that tests the row',
    sql: `SELECT CASE WHEN p.note IS NOT NULL THEN x ELSE '' END
      FROM posts p, unnest(ARRAY[p.note]) x FOR UPDATE OF p`,
    claims: [false],
  },
  {
    name: 'an element of the row under a WHERE, which both versions passed',
    sql: 'SELECT x FROM posts p, unnest(ARRAY[p.note]) x WHERE p.note IS NOT NULL FOR UPDATE OF p',
    claims: [true],
  },
  {
    name: 'a grouped relation where another item found the row',
    sql: `SELECT c.n FROM posts p
      CROSS JOIN LATERAL (SELECT u.name FROM users u WHERE u.id = p.user_id) w
      LEFT JOIN (SELECT u.id, count(*) AS n FROM users u GROUP BY u.id) c ON c.id = p.user_id
      FOR UPDATE OF p`,
    claims: [false],
  },
]

describe.skipIf(!serverUrl)('claims about a row that is read again', () => {
  let admin: Client
  let other: Client
  let client: Client
  let backend: number
  let catalog: NullabilityCatalog

  beforeAll(async () => {
    const lite = await PGlite.create()
    await lite.exec(SCHEMA)
    const snapshot = await snapshotCatalog(lite)
    for (const view of snapshot.views) if (NOTES[view.name]) view.claims = [NOTES[view.name]!]
    catalog = await buildNullabilityCatalog(snapshot)
    await lite.close()
    admin = new Client({ connectionString: url() })
    await admin.connect()
    await admin.query(`CREATE DATABASE ${database}`)
    other = new Client({ connectionString: url(database) })
    client = new Client({ connectionString: url(database) })
    await Promise.all([other.connect(), client.connect()])
    await other.query(SCHEMA)
    backend = (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid
  })

  afterAll(async () => {
    await Promise.all([other?.end(), client?.end()])
    await admin?.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`)
    await admin?.end()
  })

  beforeEach(async () => {
    await other.query(`
      TRUNCATE users, posts, likes;
      INSERT INTO users VALUES (1, 'old'), (3, 'third');
      INSERT INTO posts VALUES (1, 1, 'n', 'paid', 7);
      INSERT INTO likes VALUES (1, 1)`)
  })

  const claimsOf = async (sql: string): Promise<boolean[]> =>
    (await inferQueryContract((await parseSql(sql)).stmts![0]!.stmt!, catalog)).outputs.map(
      (output) => output.notNull,
    )

  /** Run the statement against the other transaction, which commits once the statement waits or is done. */
  const race = async ({
    race: change,
    sql,
  }: Case): Promise<{ rows: unknown[][]; waited: boolean }> => {
    await other.query('BEGIN')
    let waited = false
    try {
      if (change) await other.query(change)
      let done = false
      const result = client.query<unknown[]>({ text: sql, rowMode: 'array' }).finally(() => {
        done = true
      })
      result.catch(() => {})
      while (!done && !waited) {
        const { rows } = await admin.query<{ waits: boolean }>(
          `SELECT wait_event_type = 'Lock' AS waits FROM pg_stat_activity WHERE pid = $1`,
          [backend],
        )
        waited = rows[0]?.waits === true
      }
      await other.query('COMMIT')
      return { rows: (await result).rows, waited }
    } catch (error) {
      await other.query('ROLLBACK')
      throw error
    }
  }

  describe.each([
    ['broken', BROKEN],
    ['kept', KEPT],
  ] as const)('%s', (_, cases) => {
    it.each(cases)('$name', async (item) => {
      const { rows, waited } = await race(item)
      expect(rows).toEqual(item.returned)
      expect(waited).toBe(item.waits ?? item.race !== undefined)
      expect(await claimsOf(item.sql)).toEqual(item.claims)
    })
  })

  it.each(LATERAL)('$name', async ({ sql, claims }) => {
    expect(await claimsOf(sql)).toEqual(claims)
  })
})
