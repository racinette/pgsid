import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import type { Node } from 'libpg-query'
import { parseSql } from '../../../src/ast.js'
import { snapshotCatalog } from '../../../src/catalog/snapshot.js'
import type { CatalogSnapshot } from '../../../src/catalog/types.js'
import { DatabaseError } from '../../../src/errors.js'
import { buildProject } from '../../../src/project-runtime.js'
import { buildNullabilityCatalog } from '../../../src/query/catalog-adapter.js'
import {
  bindBinaryExpressionFunction,
  bindExpressionFunction,
} from '../../../src/query/expression-functions.js'
import { inferNullability } from '../../../src/query/nullability-walk.js'
import type { SubtreeEvaluationCatalog } from '../../../src/query/subtree-evaluator.js'
import type { NullabilityCatalog, ResolveColumnTypes } from '../../../src/query/types.js'

// What a query's analysis reads from the server (stored definitions, the answers of PREPARE) and
// what it computes from them is either an expected outcome it names (a body the user wrote that
// does not parse, a probe the server refuses) or a defect, which fails the analysis instead of
// leaving a fact out or a question unanswered.
const injected = vi.hoisted(() => ({
  defect: new Error('injected analysis defect'),
  parsed: null as string | null,
  deparseAt: 0,
  deparses: 0,
  bindAt: 0,
  binds: 0,
}))
vi.mock('../../../src/ast.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../src/ast.js')>()
  return {
    ...original,
    parseSql: (sql: string) => {
      if (injected.parsed !== null && sql.includes(injected.parsed)) throw injected.defect
      return original.parseSql(sql)
    },
  }
})
vi.mock('../../../src/sql-parser.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../src/sql-parser.js')>()
  return {
    ...original,
    parseSync: (sql: string) => {
      if (injected.parsed !== null && sql.includes(injected.parsed)) throw injected.defect
      return original.parseSync(sql)
    },
  }
})
vi.mock('pgsql-deparser', async (importOriginal) => {
  const original = await importOriginal<typeof import('pgsql-deparser')>()
  return {
    ...original,
    deparseSync: (...args: Parameters<typeof original.deparseSync>) => {
      if (++injected.deparses === injected.deparseAt) throw injected.defect
      return original.deparseSync(...args)
    },
  }
})
vi.mock('../../../src/query/expression-evaluation.js', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('../../../src/query/expression-evaluation.js')>()
  const failing =
    <Args extends unknown[], Result>(run: (...args: Args) => Result) =>
    (...args: Args): Result => {
      if (++injected.binds === injected.bindAt) throw injected.defect
      return run(...args)
    }
  return {
    ...original,
    valueBinding: (...args: Parameters<typeof original.valueBinding>) => {
      const binding = original.valueBinding(...args)
      return {
        ...binding,
        bind: failing(binding.bind),
        bindWithFacts: failing(binding.bindWithFacts),
      }
    },
  }
})

const schema = `
  CREATE TABLE parts (
    id integer CONSTRAINT positive CHECK (id > 0),
    qty integer DEFAULT 7,
    twice integer GENERATED ALWAYS AS (qty * 2) STORED
  );
  CREATE TABLE ranged (k integer) PARTITION BY RANGE (k);
  CREATE TABLE ranged_low PARTITION OF ranged FOR VALUES FROM (0) TO (10);
  CREATE DOMAIN small AS integer CONSTRAINT under CHECK (VALUE < 100);
  CREATE VIEW part_ids AS SELECT id FROM parts;
  CREATE FUNCTION add_one(n integer DEFAULT 41) RETURNS integer LANGUAGE sql IMMUTABLE
    BEGIN ATOMIC SELECT n + 1; END;
  CREATE FUNCTION add_two(n integer) RETURNS integer LANGUAGE sql IMMUTABLE AS 'SELECT n + 2';
  SET check_function_bodies = off;
  CREATE FUNCTION misspelled() RETURNS integer LANGUAGE sql AS 'SELEC 1';
  RESET check_function_bodies;
  CREATE TABLE m (i integer NOT NULL, n numeric NOT NULL);
`

let pg: PGlite
let snapshot: CatalogSnapshot
let catalog: NullabilityCatalog & SubtreeEvaluationCatalog

beforeAll(async () => {
  pg = await PGlite.create()
  await pg.exec(schema)
  snapshot = await snapshotCatalog(pg)
  catalog = (await buildNullabilityCatalog(snapshot)) as NullabilityCatalog &
    SubtreeEvaluationCatalog
}, 60_000)
afterAll(async () => {
  await pg.close()
})

const statement = async (sql: string): Promise<Node> => (await parseSql(sql)).stmts![0]!.stmt!

describe('reading the catalog', () => {
  it('reads every stored definition, and leaves a body the parser rejects without a tree', () => {
    expect(catalog.viewAsts.has('public.part_ids')).toBe(true)
    expect([...catalog.fnBodyAsts.keys()].sort()).toEqual([
      'public.add_one(n integer)',
      'public.add_two(n integer)',
    ])
  })

  it.each([
    ["a table's CHECK", '_pgsid_check CHECK ((id > 0))'],
    ['a partition bound', 'k >= 0'],
    ["a domain's CHECK", 'ALTER DOMAIN _pgsid_dom'],
    ["a view's definition", 'FROM public.parts'],
    ["a column's default", 'SELECT 7'],
    ['a generation expression', 'SELECT (qty * 2)'],
    ["an argument's default", 'SELECT 41'],
    ["a function's definition", 'FUNCTION public.add_one'],
    ["a function's body", 'SELECT n + 2'],
  ])('fails where parsing %s meets a defect', async (_name, text) => {
    injected.parsed = text
    try {
      // What is read of a snapshot once is kept with it, so each case reads one of its own.
      await expect(buildNullabilityCatalog({ ...snapshot })).rejects.toThrow(injected.defect)
    } finally {
      injected.parsed = null
    }
  })
})

// A resolver like the server's: a probe the server refuses answers no types. Its `at`th call meets
// a defect.
const resolver = (at: number) => {
  let calls = 0
  const resolve: ResolveColumnTypes = async (sql) => {
    if (++calls === at) throw injected.defect
    const name = `probe_${calls}`
    try {
      await pg.exec(`PREPARE ${name} AS ${sql}`)
    } catch (error) {
      if (error instanceof DatabaseError) return []
      throw error
    }
    try {
      const result = await pg.query<{ types: string[] | null }>(
        'SELECT result_types::text[] AS types FROM pg_prepared_statements WHERE name = $1',
        [name],
      )
      return result.rows[0]!.types ?? []
    } finally {
      await pg.exec(`DEALLOCATE ${name}`)
    }
  }
  return { resolve, calls: () => calls }
}

// Each statement delegates types along one of the routes: a probe of the expression alone, one
// spliced into the statement's output, and one in the SELECT that owns the reference.
const delegated = [
  'SELECT abs(m.i + m.n) AS v FROM m',
  'SELECT abs(s.c) AS r FROM (SELECT count(*) AS c FROM m) s',
  'WITH RECURSIVE ct(id, depth) AS (SELECT m.i AS id, 0 AS depth FROM m UNION ALL ' +
    'SELECT c2.id, c2.depth + 1 FROM ct c2 WHERE c2.depth < 3) SELECT abs(ct.id) AS r FROM ct',
]

describe('delegating types to the server', () => {
  it.each(delegated)('fails wherever a probe of %j meets a defect', async (sql) => {
    const stmt = await statement(sql)
    const counted = resolver(0)
    await inferNullability(stmt, catalog, { resolveColumnTypes: counted.resolve })
    expect(counted.calls()).toBeGreaterThan(0)
    for (let at = 1; at <= counted.calls(); at++)
      await expect(
        inferNullability(stmt, catalog, { resolveColumnTypes: resolver(at).resolve }),
        `call ${at}`,
      ).rejects.toThrow(injected.defect)
  })

  it.each(delegated)('fails wherever rendering a probe of %j meets a defect', async (sql) => {
    const stmt = await statement(sql)
    injected.deparses = 0
    await inferNullability(stmt, catalog, { resolveColumnTypes: resolver(0).resolve })
    const deparses = injected.deparses
    expect(deparses).toBeGreaterThan(0)
    for (let at = 1; at <= deparses; at++) {
      injected.deparses = 0
      injected.deparseAt = at
      try {
        await expect(
          inferNullability(stmt, catalog, { resolveColumnTypes: resolver(0).resolve }),
          `deparse ${at}`,
        ).rejects.toThrow(injected.defect)
      } finally {
        injected.deparseAt = 0
      }
    }
  })

  it('fails where the pass that collects the questions meets a defect', async () => {
    // Every read of a table, counted; the `at`th fails. The pass collecting what to delegate reads
    // tables before the pass that answers.
    const failingAt = (at: number) => {
      let reads = 0
      const failing: NullabilityCatalog = {
        ...catalog,
        resolveTable: (...args) => {
          if (++reads === at) throw injected.defect
          return catalog.resolveTable(...args)
        },
      }
      return { failing, reads: () => reads }
    }
    const stmt = await statement(delegated[0]!)
    const counted = failingAt(0)
    await inferNullability(stmt, counted.failing, { resolveColumnTypes: resolver(0).resolve })
    expect(counted.reads()).toBeGreaterThan(1)
    for (let at = 1; at <= counted.reads(); at++)
      await expect(
        inferNullability(stmt, failingAt(at).failing, { resolveColumnTypes: resolver(0).resolve }),
        `read ${at}`,
      ).rejects.toThrow(injected.defect)
  })
})

describe('binding an expression function', () => {
  let root: string
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'pgsid-analysis-defects-'))
  })
  afterAll(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('fails wherever binding its value, rendering or parameters meets a defect', async () => {
    await mkdir(join(root, 'expressions'))
    await writeFile(join(root, 'schema.sql'), 'SELECT 1;\n')
    await writeFile(
      join(root, 'expressions/values.sql'),
      '-- name: Sum\nSELECT @a::integer + @b::integer AS value;\n',
    )
    await writeFile(
      join(root, 'pgsid.yaml'),
      'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  expressions: [expressions/*.sql]\n  typecheck: { plpgsql: false }\n',
    )
    const built = await buildProject({ baseDirectory: root })
    const analysis = Object.values(built.state.queryAnalysis.analyses).find(
      (item) => item.query.name === 'Sum',
    )!
    expect(analysis.expressionBindings?.text.kind).toBe('bound')
    expect(analysis.expressionBindings?.binary.kind).toBe('bound')
    const description = analysis.description!
    const stmt = analysis.query.definition.stmt
    const parameterTypes = description.parameterTypes
    for (const bindFunction of [
      () => bindExpressionFunction(stmt, parameterTypes, description, catalog),
      () => bindBinaryExpressionFunction(stmt, description, catalog),
    ]) {
      injected.binds = 0
      expect((await bindFunction()).kind).toBe('bound')
      const binds = injected.binds
      expect(binds).toBeGreaterThan(1)
      for (let at = 1; at <= binds; at++) {
        injected.binds = 0
        injected.bindAt = at
        try {
          await expect(bindFunction(), `bind ${at}`).rejects.toThrow(injected.defect)
        } finally {
          injected.bindAt = 0
        }
      }
    }
  })
})
