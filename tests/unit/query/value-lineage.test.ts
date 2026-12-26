import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseSql } from '../../../src/ast.js'
import { compareShapes } from '../../../src/contract-gate.js'
import { snapshotCatalog } from '../../../src/catalog/snapshot.js'
import { buildNullabilityCatalog } from '../../../src/query/catalog-adapter.js'
import {
  analyzeValueLineage,
  traceValueLineage,
  type OutputValueLineage,
  type ResolvedOperatorIdentity,
  type ValueLineage,
} from '../../../src/query/value-lineage.js'

const fixtureDir = fileURLToPath(new URL('value-lineage', import.meta.url))

const column = (name: string, resolvedType: string, relation = 'events'): ValueLineage => ({
  kind: 'column',
  column: { schema: 'public', relation, column: name },
  resolvedType,
})

const literal = (
  value: string | number | boolean | null,
  resolvedType: string | null,
): ValueLineage => ({ kind: 'literal', value, resolvedType })

const identity = (
  name: string,
  leftType: string,
  rightType: string,
  resultType: string,
): ResolvedOperatorIdentity => ({
  schema: 'pg_catalog',
  name,
  leftType,
  rightType,
  resultType,
})

const operation = (name: string, inputs: ValueLineage[], resolvedType: string): ValueLineage => ({
  kind: 'transform',
  operation: {
    kind: 'operator',
    operator: { name },
    resolution: identity(name, inputs[0]!.resolvedType!, inputs[1]!.resolvedType!, resolvedType),
  },
  inputs,
  resolvedType,
})

const jsonAccess = (
  path: (string | number)[],
  result: 'json' | 'text',
  syntax: 'operator' | 'function' | 'subscript',
  input: ValueLineage = column('payload', 'jsonb'),
  operator?: ResolvedOperatorIdentity,
): ValueLineage => ({
  kind: 'transform',
  operation: {
    kind: 'json-access',
    path,
    result,
    syntax,
    ...(operator ? { operator } : {}),
  },
  inputs: [input],
  resolvedType: result === 'text' ? 'text' : input.resolvedType,
})

const expected: Record<string, OutputValueLineage[]> = {
  'operator-precedence': [
    {
      name: 'value',
      value: operation(
        '+',
        [
          literal(2, 'integer'),
          operation('*', [literal(2, 'integer'), literal(2, 'integer')], 'integer'),
        ],
        'integer',
      ),
    },
  ],
  'nested-json-access': [
    {
      name: 'actor_id',
      value: jsonAccess(
        ['actor', 'id'],
        'text',
        'operator',
        column('payload', 'jsonb'),
        identity('->>', 'jsonb', 'text', 'text'),
      ),
    },
  ],
  'join-using-inner': [
    {
      name: 'value',
      value: jsonAccess(
        ['id'],
        'text',
        'operator',
        column('payload', 'jsonb'),
        identity('->>', 'jsonb', 'text', 'text'),
      ),
    },
  ],
  'join-using-left': [
    {
      name: 'value',
      value: jsonAccess(
        ['id'],
        'text',
        'operator',
        column('payload', 'jsonb'),
        identity('->>', 'jsonb', 'text', 'text'),
      ),
    },
  ],
  'join-using-right': [
    {
      name: 'value',
      value: jsonAccess(
        ['id'],
        'text',
        'operator',
        column('payload', 'jsonb', 'event_copies'),
        identity('->>', 'jsonb', 'text', 'text'),
      ),
    },
  ],
  'join-using-full': [
    {
      name: 'value',
      value: jsonAccess(
        ['id'],
        'text',
        'operator',
        {
          kind: 'transform',
          operation: { kind: 'choice', form: 'coalesce' },
          inputs: [column('payload', 'jsonb'), column('payload', 'jsonb', 'event_copies')],
          resolvedType: 'jsonb',
        },
        identity('->>', 'jsonb', 'text', 'text'),
      ),
    },
  ],
  'json-path-and-cast': [
    {
      name: 'actor_id',
      value: {
        kind: 'transform',
        operation: { kind: 'cast', target: { schema: 'pg_catalog', name: 'int8' } },
        inputs: [
          jsonAccess(
            ['actor', 'id'],
            'text',
            'operator',
            column('payload', 'jsonb'),
            identity('#>>', 'jsonb', 'text[]', 'text'),
          ),
        ],
        resolvedType: 'bigint',
      },
    },
  ],
  'json-subscripting': [
    {
      name: 'actor_id',
      value: jsonAccess(['actor', 'id'], 'json', 'subscript'),
    },
  ],
  'json-extract-functions': [
    {
      name: 'actor_id',
      value: jsonAccess(
        ['actor', 'profile', 'id'],
        'text',
        'operator',
        column('payload', 'jsonb'),
        identity('->>', 'jsonb', 'text', 'text'),
      ),
    },
    {
      name: 'numeric_actor_id',
      value: {
        kind: 'transform',
        operation: { kind: 'cast', target: { schema: 'pg_catalog', name: 'int8' } },
        inputs: [jsonAccess(['actor', 'id'], 'text', 'function', column('payload', 'jsonb'))],
        resolvedType: 'bigint',
      },
    },
    {
      name: 'field_actor_id',
      value: jsonAccess(['actor', 'id'], 'text', 'function', column('payload', 'jsonb')),
    },
    {
      name: 'first_sku',
      value: jsonAccess(
        ['items', 0, 'sku'],
        'text',
        'operator',
        column('payload', 'jsonb'),
        identity('->>', 'jsonb', 'text', 'text'),
      ),
    },
    {
      name: 'first_item_text',
      value: jsonAccess(['items', 0], 'text', 'function', column('payload', 'jsonb')),
    },
  ],
  'jsonpath-uninterpreted': [
    {
      name: 'actor_id',
      value: {
        kind: 'transform',
        operation: {
          kind: 'function',
          function: { name: 'jsonb_path_query_first' },
          resolution: {
            schema: 'pg_catalog',
            name: 'jsonb_path_query_first',
            argTypes: ['jsonb', 'jsonpath', 'jsonb', 'boolean'],
            resultType: 'jsonb',
            variadic: false,
          },
        },
        inputs: [column('payload', 'jsonb'), literal('$.actor.id', null)],
        resolvedType: 'jsonb',
      },
    },
  ],
  'cte-reexport': [
    {
      name: 'actor_id',
      value: jsonAccess(
        ['actor', 'id'],
        'text',
        'operator',
        column('payload', 'jsonb'),
        identity('->>', 'jsonb', 'text', 'text'),
      ),
    },
  ],
  'view-chain': [
    {
      name: 'actor_id',
      value: jsonAccess(
        ['actor', 'id'],
        'text',
        'operator',
        column('payload', 'jsonb'),
        identity('->>', 'jsonb', 'text', 'text'),
      ),
    },
  ],
  'materialized-view': [
    {
      name: 'actor',
      value: jsonAccess(
        ['actor'],
        'json',
        'operator',
        column('payload', 'jsonb'),
        identity('->', 'jsonb', 'text', 'jsonb'),
      ),
    },
  ],
  choices: [
    {
      name: 'available_payload',
      value: {
        kind: 'transform',
        operation: { kind: 'choice', form: 'coalesce' },
        inputs: [column('payload', 'jsonb'), column('fallback_payload', 'jsonb')],
        resolvedType: 'jsonb',
      },
    },
    {
      name: 'selected_payload',
      value: {
        kind: 'transform',
        operation: { kind: 'choice', form: 'case' },
        inputs: [column('archived_payload', 'jsonb'), column('payload', 'jsonb')],
        resolvedType: 'jsonb',
      },
    },
  ],
  'dynamic-json-path': [
    {
      name: 'selected_value',
      value: operation('->', [column('payload', 'jsonb'), column('key', 'text')], 'jsonb'),
    },
  ],
  'deep-cte-chain': [
    {
      name: 'actor_id',
      value: {
        kind: 'transform',
        operation: { kind: 'cast', target: { schema: 'pg_catalog', name: 'int8' } },
        inputs: [
          jsonAccess(
            ['actor', 'id'],
            'text',
            'operator',
            column('payload', 'jsonb'),
            identity('->>', 'jsonb', 'text', 'text'),
          ),
        ],
        resolvedType: 'bigint',
      },
    },
  ],
  'nested-derived-tables': [
    {
      name: 'actor_id',
      value: jsonAccess(
        ['actor', 'id'],
        'text',
        'operator',
        column('payload', 'jsonb'),
        identity('->>', 'jsonb', 'text', 'text'),
      ),
    },
  ],
  'nested-with-scope': [
    {
      name: 'actor_name',
      value: jsonAccess(
        ['actor', 'profile', 'name'],
        'text',
        'operator',
        column('payload', 'jsonb'),
        identity('->>', 'jsonb', 'text', 'text'),
      ),
    },
  ],
  'cte-alias-choice': [
    {
      name: 'actor_id',
      value: jsonAccess(
        ['actor', 'id'],
        'text',
        'operator',
        {
          kind: 'transform',
          operation: { kind: 'choice', form: 'coalesce' },
          inputs: [column('payload', 'jsonb'), column('fallback_payload', 'jsonb')],
          resolvedType: 'jsonb',
        },
        identity('->>', 'jsonb', 'text', 'text'),
      ),
    },
  ],
  'cte-shadowing': [
    {
      name: 'actor_id',
      value: jsonAccess(
        ['id'],
        'text',
        'operator',
        column('fallback_payload', 'jsonb'),
        identity('->>', 'jsonb', 'text', 'text'),
      ),
    },
  ],
  'cte-set-operation': [
    {
      name: 'actor_id',
      value: jsonAccess(
        ['actor', 'id'],
        'text',
        'operator',
        {
          kind: 'transform',
          operation: { kind: 'choice', form: 'union' },
          inputs: [column('payload', 'jsonb'), column('fallback_payload', 'jsonb')],
          resolvedType: 'jsonb',
        },
        identity('->>', 'jsonb', 'text', 'text'),
      ),
    },
  ],
  'set-operation-with': [
    {
      name: 'document',
      value: {
        kind: 'transform',
        operation: { kind: 'choice', form: 'union' },
        inputs: [column('payload', 'jsonb'), column('archived_payload', 'jsonb')],
        resolvedType: 'jsonb',
      },
    },
  ],
  'recursive-cte': [
    {
      name: 'document',
      value: {
        kind: 'transform',
        operation: { kind: 'choice', form: 'union' },
        inputs: [
          column('payload', 'jsonb'),
          jsonAccess(
            ['parent'],
            'json',
            'operator',
            { kind: 'unknown', resolvedType: 'jsonb' },
            identity('->', 'jsonb', 'text', 'jsonb'),
          ),
        ],
        resolvedType: 'jsonb',
      },
    },
  ],
  'function-in-from': [
    {
      name: 'document',
      value: {
        kind: 'transform',
        operation: { kind: 'opaque', nodeType: 'RangeFunction' },
        inputs: [
          {
            kind: 'transform',
            operation: {
              kind: 'function',
              function: { name: 'jsonb_array_elements' },
              resolution: null,
            },
            inputs: [column('payload', 'jsonb')],
            resolvedType: 'jsonb',
          },
        ],
        resolvedType: 'jsonb',
      },
    },
  ],
  'lateral-correlated': [
    {
      name: 'actor_id',
      value: jsonAccess(
        ['actor', 'id'],
        'text',
        'operator',
        column('payload', 'jsonb'),
        identity('->>', 'jsonb', 'text', 'text'),
      ),
    },
  ],
  'scalar-subquery': [
    {
      name: 'actor_id',
      value: jsonAccess(
        ['actor', 'id'],
        'text',
        'operator',
        column('payload', 'jsonb'),
        identity('->>', 'jsonb', 'text', 'text'),
      ),
    },
  ],
  'function-wrapper': [
    {
      name: 'actor_name',
      value: {
        kind: 'transform',
        operation: {
          kind: 'function',
          function: { name: 'lower' },
          resolution: {
            schema: 'pg_catalog',
            name: 'lower',
            argTypes: ['text'],
            resultType: 'text',
            variadic: false,
          },
        },
        inputs: [
          jsonAccess(
            ['actor', 'name'],
            'text',
            'operator',
            column('payload', 'jsonb'),
            identity('#>>', 'jsonb', 'text[]', 'text'),
          ),
        ],
        resolvedType: 'text',
      },
    },
  ],
  'opaque-wrapper': [
    {
      name: 'payload_missing',
      value: {
        kind: 'transform',
        operation: { kind: 'opaque', nodeType: 'NullTest' },
        inputs: [column('payload', 'jsonb')],
        resolvedType: null,
      },
    },
  ],
}

describe('value lineage', () => {
  let pg: PGlite
  let catalog: Awaited<ReturnType<typeof buildNullabilityCatalog>>
  let shadowingCatalog: Awaited<ReturnType<typeof buildNullabilityCatalog>>

  beforeAll(async () => {
    pg = await PGlite.create()
    await pg.exec(readFileSync(join(fixtureDir, 'schema.sql'), 'utf8'))
    const snapshot = await snapshotCatalog(pg)
    catalog = await buildNullabilityCatalog(snapshot, { searchPath: ['public'] })
    shadowingCatalog = await buildNullabilityCatalog(snapshot, {
      searchPath: ['public', 'pg_catalog'],
    })
  })

  afterAll(async () => {
    if (!pg.closed) await pg.close()
  })

  const fixtureNames = readdirSync(fixtureDir)
    .filter((name) => name.endsWith('.sql') && name !== 'schema.sql')
    .map((name) => basename(name, '.sql'))
    .sort()

  it('keeps the corpus and its independently written contracts in lockstep', () => {
    expect(fixtureNames).toEqual(Object.keys(expected).sort())
  })

  for (const name of fixtureNames) {
    it(`preserves ${name}`, async () => {
      const sql = readFileSync(join(fixtureDir, `${name}.sql`), 'utf8')
      const described = await pg.describeQuery(sql)
      const parsed = await parseSql(sql)
      const statement = parsed.stmts?.[0]?.stmt
      expect(statement).toBeDefined()
      expect(described.resultFields.map((field) => field.name)).toEqual(
        expected[name]!.map((output) => output.name),
      )
      expect(analyzeValueLineage(statement!, catalog)).toEqual(expected[name])
    })
  }

  it('names an unaliased expression as PostgreSQL does, so the shape gate compares it', async () => {
    const sql = "SELECT 'x'::text AS kept, ARRAY[1], 1 + 1, 'calm'::text"
    const statement = (await parseSql(sql)).stmts![0]!.stmt!
    const names = traceValueLineage(statement, catalog).map((output) => output.name)
    const described = await pg.describeQuery(sql)
    expect(names).toEqual(described.resultFields.map((field) => field.name))
    expect(names).toEqual(['kept', 'array', '?column?', 'text'])
    expect(compareShapes({ columns: names, params: 0 }, { columns: names, params: 0 })).toEqual({
      kind: 'agreed',
    })
  })

  it('claims no type for a choice that PostgreSQL types otherwise', async () => {
    // `numeric * integer` resolves only through an implicit cast, so its arm has no claimed type.
    const queries = [
      'SELECT coalesce(1.5 * 1000, 0) AS chosen',
      'SELECT coalesce(1.5 * 1000, 0) + 0 AS chosen',
      'SELECT CASE WHEN archived THEN 1.5 * 1000 ELSE 0 END AS chosen FROM public.events',
      'SELECT 1.5 * 1000 AS chosen UNION ALL SELECT 0',
      'SELECT column1 AS chosen FROM (VALUES (1.5 * 1000), (0)) v',
      'SELECT coalesce(id, NULL) AS chosen FROM public.events',
      "SELECT coalesce(key, 'none') AS chosen FROM public.events",
    ]
    const claims: (string | null)[] = []
    for (const sql of queries) {
      const statement = (await parseSql(sql)).stmts![0]!.stmt!
      const claimed = analyzeValueLineage(statement, catalog)[0]!.value.resolvedType
      const oid = (await pg.describeQuery(sql)).resultFields[0]!.dataTypeID
      const { rows } = await pg.query<{ type: string }>('SELECT format_type($1, NULL) AS type', [
        oid,
      ])
      expect([sql, claimed ?? rows[0]!.type]).toEqual([sql, rows[0]!.type])
      claims.push(claimed)
    }
    expect(claims).toEqual([null, null, null, null, null, 'bigint', 'text'])
  })

  it('traces a statement past a CTE it cannot trace only while no output reads the CTE', async () => {
    const cte =
      "WITH rows AS (SELECT j.v FROM JSON_TABLE('[1]'::jsonb, '$[*]' COLUMNS (v int PATH '$')) AS j)"
    const unread = `${cte} SELECT payload FROM public.events`
    const read = `${cte} SELECT v FROM rows`
    await pg.describeQuery(unread)
    await pg.describeQuery(read)
    expect(analyzeValueLineage((await parseSql(unread)).stmts![0]!.stmt!, catalog)).toEqual([
      { name: 'payload', value: column('payload', 'jsonb') },
    ])
    const reading = (await parseSql(read)).stmts![0]!.stmt!
    expect(() => analyzeValueLineage(reading, catalog)).toThrow(
      'Unsupported value-lineage shape: JsonTable',
    )
  })

  it('binds a function in FROM by the columns PostgreSQL gives it', async () => {
    const db = await PGlite.create()
    try {
      await db.exec(readFileSync(join(fixtureDir, 'schema.sql'), 'utf8'))
      await db.exec(`
        CREATE TYPE public.pair AS (a integer, b text);
        CREATE FUNCTION public.pairs_of(n integer) RETURNS SETOF public.pair
          LANGUAGE sql AS $$ SELECT n, 'x' $$;
        CREATE FUNCTION public.counted(n integer) RETURNS TABLE(n integer, label text)
          LANGUAGE sql AS $$ SELECT n, 'x' $$;
        CREATE FUNCTION public.ov(t text) RETURNS SETOF public.pair
          LANGUAGE sql AS $$ SELECT 1, t $$;
        CREATE FUNCTION public.ov(i integer) RETURNS TABLE(a integer, b integer, c integer)
          LANGUAGE sql AS $$ SELECT i, i, i $$;
        CREATE FUNCTION public.anon(OUT integer, OUT text) LANGUAGE sql AS $$ SELECT 1, 'x' $$;
      `)
      const functionCatalog = await buildNullabilityCatalog(await snapshotCatalog(db), {
        searchPath: ['public'],
      })
      const trace = async (sql: string) => {
        const described = (await db.describeQuery(sql)).resultFields.map((field) => field.name)
        const statement = (await parseSql(sql)).stmts![0]!.stmt!
        try {
          return [sql, described, analyzeValueLineage(statement, functionCatalog)] as const
        } catch (error) {
          return [sql, described, (error as Error).message] as const
        }
      }
      const traced = [
        "SELECT * FROM jsonb_each('{}'::jsonb)",
        'SELECT * FROM generate_series(1, 2)',
        'SELECT * FROM generate_series(1, 2) AS g',
        'SELECT * FROM generate_series(1, 2) AS g(n)',
        "SELECT * FROM unnest('{1}'::integer[], '{a}'::text[])",
        "SELECT * FROM unnest('{1}'::integer[], '{a}'::text[]) AS u",
        "SELECT * FROM unnest('{1}'::integer[]) WITH ORDINALITY AS u",
        'SELECT * FROM unnest(\'{"(1,a)"}\'::public.pair[])',
        "SELECT * FROM unnest('a b'::tsvector)",
        'SELECT * FROM public.pairs_of(1)',
        'SELECT * FROM public.counted(1) AS c(x)',
        "SELECT * FROM ROWS FROM (generate_series(1, 2), jsonb_each('{}'::jsonb))",
        "SELECT * FROM jsonb_populate_record(NULL::public.pair, '{}')",
        "SELECT * FROM jsonb_to_record('{}') AS r(x integer, y text)",
        'SELECT * FROM public.counted(1) NATURAL JOIN public.counted(2) AS d',
        'SELECT e.id, k.* FROM public.events AS e, jsonb_each(e.payload) AS k',
      ]
      const claimed: unknown[] = []
      const expectedNames: unknown[] = []
      for (const sql of traced) {
        const [, described, outputs] = await trace(sql)
        claimed.push([sql, typeof outputs === 'string' ? outputs : outputs.map((o) => o.name)])
        expectedNames.push([sql, described])
      }
      expect(claimed).toEqual(expectedNames)
      // jsonb_each declares a column `key`, which events also has.
      const [, , shadowed] = await trace(
        'SELECT (SELECT key FROM jsonb_each(payload) LIMIT 1) AS member FROM public.events',
      )
      expect(shadowed).toMatchObject([
        { name: 'member', value: { kind: 'transform', operation: { nodeType: 'RangeFunction' } } },
      ])
      // Overloads that disagree, OUT parameters PostgreSQL numbers, and an operand that is no
      // array leave the columns to the query's own names.
      for (const sql of [
        'SELECT * FROM public.ov(1)',
        'SELECT * FROM public.anon()',
        "SELECT * FROM unnest('{[1,2]}'::int4multirange)",
      ]) {
        expect((await trace(sql))[2]).toBe(
          'Unsupported value-lineage shape: star-over-partial-relation',
        )
      }
      const [, , named] = await trace('SELECT x FROM public.ov(1) AS o(x)')
      expect(typeof named === 'string' ? named : named.map((output) => output.name)).toEqual(['x'])
    } finally {
      await db.close()
    }
  })

  it('does not call a same-spelled user operator JSON access', async () => {
    const sql = readFileSync(join(fixtureDir, 'nested-json-access.sql'), 'utf8')
    const statement = (await parseSql(sql)).stmts![0]!.stmt!
    const output = analyzeValueLineage(statement, shadowingCatalog)[0]!.value

    expect(output).toMatchObject({
      operation: { kind: 'json-access', path: ['id'], result: 'text' },
      inputs: [
        {
          operation: {
            kind: 'operator',
            resolution: { schema: 'public', name: '->', resultType: 'jsonb' },
          },
          inputs: [column('payload', 'jsonb'), literal('actor', null)],
        },
      ],
    })
  })

  it('traces nested JSON operators as the calls that were written', async () => {
    const sql = readFileSync(join(fixtureDir, 'nested-json-access.sql'), 'utf8')
    const statement = (await parseSql(sql)).stmts![0]!.stmt!

    expect(traceValueLineage(statement, catalog)[0]!.value).toMatchObject({
      operation: {
        kind: 'operator',
        operator: { name: '->>' },
        resolution: { schema: 'pg_catalog', name: '->>' },
      },
      inputs: [
        {
          operation: {
            kind: 'operator',
            operator: { name: '->' },
            resolution: { schema: 'pg_catalog', name: '->' },
          },
          inputs: [column('payload', 'jsonb'), literal('actor', null)],
        },
        literal('id', null),
      ],
    })
  })

  it('traces calls through nested view definitions before interpreting their paths', async () => {
    const statement = (await parseSql('SELECT actor_id FROM event_actor_ids')).stmts![0]!.stmt!
    const outer = traceValueLineage(statement, catalog)[0]!.value

    expect(outer).toMatchObject({
      kind: 'transform',
      operation: { kind: 'operator', operator: { name: '->>' } },
    })
    if (outer.kind !== 'transform') throw new Error('expected the outer view operation')
    expect(outer.inputs[0]).toMatchObject({
      kind: 'transform',
      operation: { kind: 'operator', operator: { name: '->' } },
    })
    const inner = outer.inputs[0]!
    if (inner.kind !== 'transform') throw new Error('expected the inner view operation')
    expect(inner.inputs[0]).toEqual(column('payload', 'jsonb'))
  })

  it('traces extraction functions before interpreting their paths', async () => {
    const sql = readFileSync(join(fixtureDir, 'json-extract-functions.sql'), 'utf8')
    const statement = (await parseSql(sql)).stmts![0]!.stmt!
    const outputs = traceValueLineage(statement, catalog)

    expect(outputs[0]!.value).toMatchObject({
      operation: { kind: 'operator', operator: { name: '->>' } },
      inputs: [
        {
          operation: {
            kind: 'function',
            function: { name: 'jsonb_extract_path' },
            resolution: { schema: 'pg_catalog', name: 'jsonb_extract_path', variadic: true },
          },
          inputs: [column('payload', 'jsonb'), literal('actor', null), literal('profile', null)],
        },
        literal('id', null),
      ],
    })
  })

  it('traces JSON subscripts and their individual index expressions', async () => {
    const sql = readFileSync(join(fixtureDir, 'json-subscripting.sql'), 'utf8')
    const statement = (await parseSql(sql)).stmts![0]!.stmt!

    expect(traceValueLineage(statement, catalog)[0]!.value).toEqual({
      kind: 'transform',
      operation: { kind: 'subscript' },
      inputs: [column('payload', 'jsonb'), literal('actor', null), literal('id', null)],
      resolvedType: 'jsonb',
    })
  })

  it('does not interpret a shadowing extraction function as pg_catalog JSON access', async () => {
    const sql = readFileSync(join(fixtureDir, 'json-extract-functions.sql'), 'utf8')
    const statement = (await parseSql(sql)).stmts![0]!.stmt!
    const value = analyzeValueLineage(statement, shadowingCatalog)[0]!.value

    expect(value).toMatchObject({
      operation: { kind: 'json-access', path: ['id'], result: 'text' },
      inputs: [
        {
          operation: {
            kind: 'function',
            resolution: { schema: 'public', name: 'jsonb_extract_path' },
          },
        },
      ],
    })
  })

  it('leaves an unknown-literal call unresolved when several path overloads survive', async () => {
    const statement = (await parseSql("SELECT length('x') AS value")).stmts![0]!.stmt!

    expect(traceValueLineage(statement, catalog)[0]!.value).toEqual({
      kind: 'transform',
      operation: { kind: 'function', function: { name: 'length' }, resolution: null },
      inputs: [literal('x', null)],
      resolvedType: null,
    })
  })
})
