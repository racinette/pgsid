import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import type { Node } from 'libpg-query'
import { parseSql } from '../../../src/ast.js'
import { snapshotCatalog } from '../../../src/catalog/snapshot.js'
import type { CatalogSnapshot } from '../../../src/catalog/types.js'
import { buildNullabilityCatalog } from '../../../src/query/catalog-adapter.js'
import { createExpressionEvaluator } from '../../../src/query/expression-evaluation.js'

// Every user routine here raises when called, so executing an expression tells which candidate
// PostgreSQL selected. The evaluator must answer exactly the expressions whose selection stays
// on pg_catalog: answering one a user routine wins is unsound, and refusing one it does not is
// the precision this check exists to keep.
const SCHEMA = `
  CREATE TYPE mood AS ENUM ('sad', 'ok');
  CREATE DOMAIN email AS text;
  CREATE FUNCTION chosen() RETURNS int LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'user chosen'; END $$;
  CREATE FUNCTION scale(boolean) RETURNS int LANGUAGE sql AS $$ SELECT chosen() $$;
  CREATE FUNCTION length(email) RETURNS int LANGUAGE sql AS $$ SELECT chosen() $$;
  CREATE FUNCTION abs(bigint) RETURNS bigint LANGUAGE sql AS $$ SELECT chosen()::bigint $$;
  CREATE FUNCTION round(integer) RETURNS int LANGUAGE sql AS $$ SELECT chosen() $$;
  CREATE FUNCTION min_scale(numeric) RETURNS int LANGUAGE sql AS $$ SELECT chosen() $$;
  CREATE FUNCTION upper(mood) RETURNS text LANGUAGE sql AS $$ SELECT chosen()::text $$;
  CREATE FUNCTION bool_or_chosen(boolean, boolean) RETURNS boolean LANGUAGE sql AS $$ SELECT chosen() > 0 $$;
  CREATE OPERATOR || (LEFTARG = boolean, RIGHTARG = boolean, FUNCTION = bool_or_chosen);
  CREATE FUNCTION text_plus(text, text) RETURNS text LANGUAGE sql AS $$ SELECT chosen()::text $$;
  CREATE OPERATOR + (LEFTARG = text, RIGHTARG = text, FUNCTION = text_plus);
  CREATE FUNCTION length(varchar) RETURNS int LANGUAGE sql AS $$ SELECT chosen() $$;
  CREATE FUNCTION mod_chosen(bigint, integer) RETURNS bigint LANGUAGE sql AS $$ SELECT chosen()::bigint $$;
  CREATE OPERATOR % (LEFTARG = bigint, RIGHTARG = integer, FUNCTION = mod_chosen);
`

const EXPRESSIONS = [
  'scale(8.41)',
  "length('abc')",
  "length('abc'::text)",
  'abs(-5)',
  "abs('-5')",
  'abs(-5::bigint)',
  'round(5)',
  'round(5.5)',
  "min_scale('NaN'::numeric)",
  "'a' || 'b'",
  "'a' || 'b' || 'c'",
  'true || false',
  "'a' + 'b'",
  '1 + 2',
  "'a'::text + 'b'",
  '5 BETWEEN 1 AND 9',
  "CASE 1 WHEN 2 THEN 'x' ELSE 'y' END",
  "nullif('a', 'b')",
  "'abc' LIKE 'a%'",
  "length('abc'::varchar)",
  '5::bigint % 3',
  '5::bigint % 3::bigint',
]

let pg: PGlite
let snapshot: CatalogSnapshot

beforeAll(async () => {
  pg = await PGlite.create()
  await pg.exec(SCHEMA)
  snapshot = await snapshotCatalog(pg)
}, 60_000)

afterAll(async () => {
  if (!pg.closed) await pg.close()
})

async function selected(sql: string, path: string): Promise<'builtin' | 'user' | 'error'> {
  await pg.exec(`SET search_path = ${path}`)
  try {
    await pg.query(`SELECT (${sql}) IS NULL`)
    return 'builtin'
  } catch (error) {
    return String((error as Error).message).includes('user chosen') ? 'user' : 'error'
  }
}

async function answered(sql: string, path: readonly string[]): Promise<boolean> {
  const catalog = await buildNullabilityCatalog(snapshot, { searchPath: path })
  const node = (
    (await parseSql(`SELECT ${sql}`)).stmts![0]!.stmt as {
      SelectStmt: { targetList: { ResTarget: { val: Node } }[] }
    }
  ).SelectStmt.targetList[0]!.ResTarget.val
  const answers = await createExpressionEvaluator().evaluateClosed(
    { List: { items: [node] } } as unknown as Node,
    catalog,
  )
  return answers.has(node)
}

describe('routine selection with user candidates on the path', () => {
  for (const path of [['public'], ['public', 'pg_catalog']]) {
    it(`answers exactly what PostgreSQL resolves to pg_catalog under ${path.join(', ')}`, async () => {
      const verdicts: string[] = []
      for (const sql of EXPRESSIONS) {
        const postgres = await selected(sql, path.join(', '))
        const ours = await answered(sql, path)
        verdicts.push(`${sql}: postgres ${postgres}, evaluator ${ours ? 'answers' : 'refuses'}`)
        if (postgres !== 'builtin') expect(ours, sql).toBe(false)
      }
      const expected = await Promise.all(
        EXPRESSIONS.map(async (sql) => {
          const postgres = await selected(sql, path.join(', '))
          return `${sql}: postgres ${postgres}, evaluator ${postgres === 'builtin' ? 'answers' : 'refuses'}`
        }),
      )
      expect(verdicts).toEqual(expected)
    })
  }
})
