import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import {
  callableIdentity,
  readBuiltinCatalog,
  type OperatorMetadata,
} from '../../../src/postgres/builtins/catalog.js'
import {
  builtinBtreeComparisons,
  builtinCallables,
  builtinHashComparisons,
  builtinSqlFunction,
  builtinTypeComparison,
  functionMetadata,
  operatorMetadata,
} from '../../../src/postgres/builtins/inventory.js'
import { PG18_HASH_COMPARISONS } from '../../../src/postgres/builtins/hash-comparisons.generated.js'
import { PG18_SQL_FUNCTIONS } from '../../../src/postgres/builtins/sql-functions.generated.js'
import { snapshotCatalog } from '../../../src/catalog/snapshot.js'
import type { CatalogSnapshot, OperatorInfo } from '../../../src/catalog/types.js'
import { intField, walkNodes } from '../../support/planner-oracle/node-string.js'
import { runOracle } from '../../support/planner-oracle/run.js'

// The catalog facts the planner reads when it simplifies an expression and costs it, checked
// against the catalog they were read from: chosen signatures are asked of the live catalog by
// their own names, and the planner's use of a fact is asked of the plan it prints.

const operator = (name: string, left: string, right: string) =>
  `operator:${JSON.stringify(['pg_catalog', name])}(pg_catalog.${left},pg_catalog.${right})`
const fn = (name: string, ...args: string[]) =>
  `function:${JSON.stringify(['pg_catalog', name])}(${args.map((arg) => `pg_catalog.${arg}`).join(',')})`

async function procedureOid(pg: PGlite, identity: string): Promise<number> {
  const routine = functionMetadata(identity)
  const { rows } = await pg.query<{ oid: number }>(
    `SELECT (quote_ident($1) || '.' || quote_ident($2) || '(' || $3 || ')')::regprocedure::oid::int AS oid`,
    [routine.schema, routine.name, routine.args.join(',')],
  )
  return rows[0]!.oid
}

// The hash and negation functions the plan of `sql` gives its one `= ANY`/`<> ALL`, 0 for none.
async function saopFunctions(pg: PGlite, sql: string): Promise<{ hash: number; negation: number }> {
  const run = await runOracle(pg, sql)
  if (run.outcome !== 'rows') throw new Error(`${sql}: ${run.outcome}`)
  const saops = [...walkNodes(run.statement)].filter((node) => node.name === 'SCALARARRAYOPEXPR')
  expect(saops).toHaveLength(1)
  return { hash: intField(saops[0]!, 'hashfuncid'), negation: intField(saops[0]!, 'negfuncid') }
}

// The function both sides of the first complete hash row share, as a hashed `= ANY` needs.
function sharedHashFunction(
  rows: readonly { leftHash: string | null; rightHash: string | null }[],
) {
  const row = rows.find((entry) => entry.leftHash !== null && entry.rightHash !== null)
  return row !== undefined && row.leftHash === row.rightHash ? row.leftHash : null
}

async function plan(pg: PGlite, sql: string): Promise<string> {
  const { rows } = await pg.query<{ 'QUERY PLAN': string }>(`EXPLAIN (VERBOSE, COSTS OFF) ${sql}`)
  return rows.map((row) => row['QUERY PLAN']).join('\n')
}

const nine = (type: string) => `'{1,2,3,4,5,6,7,8,9}'::${type}[]`

describe('builtin planner facts', () => {
  let pg: PGlite

  beforeAll(async () => {
    pg = await PGlite.create()
    await pg.exec(`CREATE TABLE t (a int4, b text);
      CREATE TYPE hashable AS (x int4, y text);
      CREATE TYPE unhashable AS (x int4, y money);
      CREATE TABLE th (r hashable); CREATE TABLE tu (r unhashable);`)
  })
  afterAll(async () => {
    await pg.close()
  })

  it('reads the same hash rows and SQL routines from a fresh catalog', async () => {
    const pristine = await PGlite.create()
    try {
      const catalog = await readBuiltinCatalog(pristine)
      expect(catalog.hashComparisons).toEqual(PG18_HASH_COMPARISONS)
      expect(
        Object.fromEntries(catalog.sqlFunctions.map((routine) => [routine.identity, routine])),
      ).toEqual(PG18_SQL_FUNCTIONS)
    } finally {
      await pristine.close()
    }
  })

  it("names each chosen operator's negator as the catalog does", async () => {
    const cases = [
      [
        '=(int4,int4)',
        operator('=', 'int4', 'int4'),
        operator('<>', 'int4', 'int4'),
        '<>(integer,integer)',
      ],
      [
        '<(int4,int4)',
        operator('<', 'int4', 'int4'),
        operator('>=', 'int4', 'int4'),
        '>=(integer,integer)',
      ],
      [
        '=(int4,int8)',
        operator('=', 'int4', 'int8'),
        operator('<>', 'int4', 'int8'),
        '<>(integer,bigint)',
      ],
      [
        '~(text,text)',
        operator('~', 'text', 'text'),
        operator('!~', 'text', 'text'),
        '!~(text,text)',
      ],
      [
        '~=(point,point)',
        operator('~=', 'point', 'point'),
        operator('<>', 'point', 'point'),
        '<>(point,point)',
      ],
      ['+(int4,int4)', operator('+', 'int4', 'int4'), null, null],
    ] as const
    for (const [regoperator, identity, negator, live] of cases) {
      expect(operatorMetadata(identity).negator).toBe(negator)
      const { rows } = await pg.query<{ negator: string | null }>(
        `SELECT CASE WHEN oprnegate <> 0 THEN oprnegate::regoperator::text END AS negator
         FROM pg_operator WHERE oid = $1::regoperator`,
        [regoperator],
      )
      expect(rows[0]!.negator).toBe(live)
    }
  })

  it('pairs every builtin negator with its own negator', () => {
    const operators = builtinCallables().filter(
      (callable): callable is OperatorMetadata => callable.kind === 'operator',
    )
    const negated = operators.filter((callable) => callable.negator !== null)
    expect(negated.length).toBeGreaterThan(0)
    for (const callable of negated)
      expect(operatorMetadata(callable.negator!).negator).toBe(callableIdentity(callable))
  })

  it('carries procost for chosen functions', async () => {
    const cases = [
      ['md5(text)', fn('md5', 'text'), 1],
      ['col_description(oid,int4)', fn('col_description', 'oid', 'int4'), 100],
      ['ts_match_tt(text,text)', fn('ts_match_tt', 'text', 'text'), 100],
      [
        'pg_logical_slot_get_changes(name,pg_lsn,int4,text[])',
        fn('pg_logical_slot_get_changes', 'name', 'pg_lsn', 'int4', '_text'),
        1000,
      ],
    ] as const
    for (const [regprocedure, identity, cost] of cases) {
      expect(functionMetadata(identity).cost).toBe(cost)
      const { rows } = await pg.query<{ procost: number }>(
        'SELECT procost FROM pg_proc WHERE oid = $1::regprocedure',
        [regprocedure],
      )
      expect(rows[0]!.procost).toBe(cost)
    }
  })

  it('names the planner support function of exactly the routines the catalog gives one', async () => {
    const { rows } = await pg.query<{ routine: string; support: string }>(
      `SELECT p.oid::regprocedure::text AS routine, p.prosupport::regprocedure::text AS support
       FROM pg_proc p WHERE p.prosupport <> 0 AND p.pronamespace = 'pg_catalog'::regnamespace
       ORDER BY 1`,
    )
    const captured = builtinCallables().filter(
      (callable) => callable.kind !== 'operator' && callable.plannerSupport !== undefined,
    )
    expect(captured).toHaveLength(rows.length)
    for (const [regprocedure, identity, support] of [
      [
        'varchar(varchar,int4,bool)',
        'function:["pg_catalog","varchar"](pg_catalog."varchar",pg_catalog.int4,pg_catalog.bool)',
        fn('varchar_support', 'internal'),
      ],
      [
        'elem_contained_by_range(anyelement,anyrange)',
        fn('elem_contained_by_range', 'anyelement', 'anyrange'),
        fn('elem_contained_by_range_support', 'internal'),
      ],
      ['textlike(text,text)', fn('textlike', 'text', 'text'), fn('textlike_support', 'internal')],
    ] as const) {
      expect(functionMetadata(identity).plannerSupport).toBe(support)
      const live = await pg.query<{ support: string }>(
        'SELECT prosupport::regprocedure::text AS support FROM pg_proc WHERE oid = $1::regprocedure',
        [regprocedure],
      )
      expect(live.rows[0]!.support).toBe(`${functionMetadata(support).name}(internal)`)
    }
    expect(functionMetadata(fn('bpchar', 'bpchar', 'int4', 'bool')).plannerSupport).toBeUndefined()
  })

  it("reaches an operator's cost through the function that implements it", async () => {
    for (const [regoperator, identity] of [
      ['@@(text,text)', operator('@@', 'text', 'text')],
      ['=(int4,int4)', operator('=', 'int4', 'int4')],
    ] as const) {
      const { rows } = await pg.query<{ procost: number }>(
        `SELECT p.procost FROM pg_operator o JOIN pg_proc p ON p.oid = o.oprcode
         WHERE o.oid = $1::regoperator`,
        [regoperator],
      )
      expect(functionMetadata(operatorMetadata(identity).implementation).cost).toBe(
        rows[0]!.procost,
      )
    }
    expect(
      functionMetadata(operatorMetadata(operator('@@', 'text', 'text')).implementation),
    ).toMatchObject({ name: 'ts_match_tt', cost: 100 })
  })

  it('flags hash and merge support of chosen operators as the catalog does', async () => {
    for (const [regoperator, identity, flag] of [
      ['=(int4,int4)', operator('=', 'int4', 'int4'), true],
      ['=(anyarray,anyarray)', operator('=', 'anyarray', 'anyarray'), true],
      ['<(int4,int4)', operator('<', 'int4', 'int4'), false],
      ['~=(point,point)', operator('~=', 'point', 'point'), false],
    ] as const) {
      const metadata = operatorMetadata(identity)
      expect([metadata.canHash, metadata.canMerge]).toEqual([flag, flag])
      const { rows } = await pg.query<{ oprcanhash: boolean; oprcanmerge: boolean }>(
        'SELECT oprcanhash, oprcanmerge FROM pg_operator WHERE oid = $1::regoperator',
        [regoperator],
      )
      expect(rows[0]).toEqual({ oprcanhash: flag, oprcanmerge: flag })
    }
  })

  it('flags exactly the builtin operators that a hash or B-tree equality row holds', () => {
    for (const callable of builtinCallables()) {
      if (callable.kind !== 'operator') continue
      const identity = callableIdentity(callable)
      expect(callable.canHash).toBe(builtinHashComparisons(identity).length > 0)
      expect(callable.canMerge).toBe(
        builtinBtreeComparisons(identity).some((row) => row.strategy === 3),
      )
    }
  })

  it("records each side's hash function for same-type and cross-type equality", () => {
    expect(builtinHashComparisons(operator('=', 'int4', 'int4'))).toEqual([
      {
        operator: operator('=', 'int4', 'int4'),
        family: 'pg_catalog.integer_ops',
        leftHash: fn('hashint4', 'int4'),
        rightHash: fn('hashint4', 'int4'),
      },
    ])
    expect(builtinHashComparisons(operator('=', 'int4', 'int8'))).toEqual([
      {
        operator: operator('=', 'int4', 'int8'),
        family: 'pg_catalog.integer_ops',
        leftHash: fn('hashint4', 'int4'),
        rightHash: fn('hashint8', 'int8'),
      },
    ])
    expect(builtinHashComparisons(operator('<', 'int4', 'int4'))).toEqual([])
  })

  it('hashes a constant = ANY exactly when both sides of the row share a hash function', async () => {
    for (const [sql, identity] of [
      [`SELECT 1 FROM t WHERE a = ANY (${nine('int4')})`, operator('=', 'int4', 'int4')],
      [`SELECT 1 FROM t WHERE a = ANY (${nine('int8')})`, operator('=', 'int4', 'int8')],
      [`SELECT 1 FROM t WHERE b = ANY (${nine('text')})`, operator('=', 'text', 'text')],
    ] as const) {
      const expected = sharedHashFunction(builtinHashComparisons(identity))
      const { hash, negation } = await saopFunctions(pg, sql)
      expect(hash).toBe(expected === null ? 0 : await procedureOid(pg, expected))
      expect(negation).toBe(0)
    }
    // Eight elements are below the planner's threshold whatever the catalog says.
    expect(
      (await saopFunctions(pg, `SELECT 1 FROM t WHERE a = ANY ('{1,2,3,4,5,6,7,8}'::int4[])`)).hash,
    ).toBe(0)
  })

  it("hashes <> ALL through the negator's hash rows and calls the negator", async () => {
    const negator = operatorMetadata(operator('<>', 'int4', 'int4')).negator!
    expect(negator).toBe(operator('=', 'int4', 'int4'))
    expect(builtinHashComparisons(operator('<>', 'int4', 'int4'))).toEqual([])
    const { hash, negation } = await saopFunctions(
      pg,
      `SELECT 1 FROM t WHERE a <> ALL (${nine('int4')})`,
    )
    expect(hash).toBe(await procedureOid(pg, sharedHashFunction(builtinHashComparisons(negator))!))
    expect(negation).toBe(await procedureOid(pg, operatorMetadata(negator).implementation))
  })

  it("leaves a composite's hashing to its field types when the rows are the same", async () => {
    const record = operator('=', 'record', 'record')
    expect(sharedHashFunction(builtinHashComparisons(record))).toBe(fn('hash_record', 'record'))
    expect(builtinTypeComparison('pg_catalog.text')?.hash).not.toBeNull()
    expect(builtinTypeComparison('pg_catalog.money')?.hash).toBeNull()
    const values = (type: string) =>
      `'{${Array.from({ length: 9 }, (_, index) => `"(${index},1)"`).join(',')}}'::${type}[]`
    expect(
      (await saopFunctions(pg, `SELECT 1 FROM th WHERE r = ANY (${values('hashable')})`)).hash,
    ).toBe(await procedureOid(pg, fn('hash_record', 'record')))
    expect(
      (await saopFunctions(pg, `SELECT 1 FROM tu WHERE r = ANY (${values('unhashable')})`)).hash,
    ).toBe(0)
  })

  it('captures the attributes inlining reads for chosen SQL routines as the catalog has them', async () => {
    const cases = [
      ['lpad(text,int4)', fn('lpad', 'text', 'int4')],
      ['anytextcat(anynonarray,text)', fn('anytextcat', 'anynonarray', 'text')],
      ['ts_debug(text)', fn('ts_debug', 'text')],
    ] as const
    for (const [regprocedure, identity] of cases) {
      const captured = builtinSqlFunction(identity)!
      const metadata = functionMetadata(identity)
      const { rows } = await pg.query<{
        prosrc: string
        prosecdef: boolean
        proconfig: string[] | null
        proacl: string[] | null
        proisstrict: boolean
        provolatile: string
        proretset: boolean
        procost: number
      }>(
        `SELECT prosrc, prosecdef, proconfig, proacl::text[] AS proacl, proisstrict, provolatile,
           proretset, procost FROM pg_proc WHERE oid = $1::regprocedure`,
        [regprocedure],
      )
      const live = rows[0]!
      expect(captured).toEqual({
        identity,
        source: live.prosrc,
        definition: captured.definition,
        securityDefiner: live.prosecdef,
        config: live.proconfig,
        acl: live.proacl,
      })
      expect(metadata).toMatchObject({
        sqlBody: true,
        strict: live.proisstrict,
        volatility: live.provolatile,
        returnsSet: live.proretset,
        cost: live.procost,
      })
    }
    expect(builtinSqlFunction(fn('lpad', 'text', 'int4'))).toMatchObject({
      source: '',
      securityDefiner: false,
      config: null,
      acl: null,
    })
    expect(builtinSqlFunction(fn('lpad', 'text', 'int4'))!.definition).toContain(
      "RETURN lpad($1, $2, ' '::text)",
    )
    expect(builtinSqlFunction(fn('anytextcat', 'anynonarray', 'text'))!.source).toBe(
      'select $1::pg_catalog.text operator(pg_catalog.||) $2',
    )
    expect(functionMetadata(fn('ts_debug', 'text'))).toMatchObject({
      returnsSet: true,
      result: 'pg_catalog.record',
    })
    expect(builtinSqlFunction(fn('length', 'text'))).toBeNull()
  })

  it('reads a body for exactly the routines the inventory marks as SQL', async () => {
    const marked = builtinCallables()
      .filter((callable) => callable.kind !== 'operator' && callable.sqlBody === true)
      .map(callableIdentity)
      .sort()
    expect(Object.keys(PG18_SQL_FUNCTIONS).sort()).toEqual(marked)
    const { rows } = await pg.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
       WHERE l.lanname = 'sql' AND p.pronamespace = 'pg_catalog'::regnamespace`,
    )
    expect(marked).toHaveLength(rows[0]!.count)
  })

  it('renders the same bodies whatever path and transaction the session is in', async () => {
    await pg.exec(`CREATE FUNCTION public.lpad(text, int4, text) RETURNS text LANGUAGE sql
      AS 'SELECT $1'; SET search_path = public, pg_catalog`)
    try {
      const sql = (catalog: Awaited<ReturnType<typeof readBuiltinCatalog>>) =>
        Object.fromEntries(catalog.sqlFunctions.map((routine) => [routine.identity, routine]))
      expect(sql(await readBuiltinCatalog(pg))).toEqual(PG18_SQL_FUNCTIONS)
      await pg.exec('BEGIN; CREATE TABLE pending (a int4)')
      expect(sql(await readBuiltinCatalog(pg))).toEqual(PG18_SQL_FUNCTIONS)
      const { rows } = await pg.query<{ path: string; pending: boolean }>(
        `SELECT current_setting('search_path') AS path,
           to_regclass('public.pending') IS NOT NULL AS pending`,
      )
      expect(rows[0]).toEqual({ path: 'public, pg_catalog', pending: true })
      await pg.exec('ROLLBACK')
    } finally {
      await pg.exec('RESET search_path; DROP FUNCTION public.lpad(text, int4, text)')
    }
  })

  it('expands a call of an SQL routine into the body it captured', async () => {
    const run = await runOracle(pg, 'SELECT lpad(b, 3) FROM t')
    if (run.outcome !== 'rows') throw new Error(run.outcome)
    const calls = [...walkNodes(run.statement)].filter((node) => node.name === 'FUNCEXPR')
    expect(calls.map((node) => intField(node, 'funcid'))).toEqual([
      await procedureOid(pg, fn('lpad', 'text', 'int4', 'text')),
    ])
  })
})

const userSchema = `
CREATE OPERATOR public.=#= (leftarg = int4, rightarg = int4, function = int4eq, HASHES, MERGES, NEGATOR = <#>);
CREATE OPERATOR public.<#> (leftarg = int4, rightarg = int4, function = int4ne);
CREATE OPERATOR public.<#< (leftarg = int4, rightarg = int4, function = int4lt);
CREATE OPERATOR public.=== (leftarg = int4, rightarg = int4, function = int4eq);
CREATE OPERATOR public.==== (leftarg = int4, rightarg = int4, function = int4eq, HASHES, MERGES);
CREATE FUNCTION public.costly_eq(int4, int4) RETURNS bool LANGUAGE sql IMMUTABLE STRICT COST 50
  AS 'SELECT $1 = $2';
CREATE OPERATOR public.~~~ (leftarg = int4, rightarg = int4, function = public.costly_eq);
CREATE OPERATOR FAMILY public.ordered USING btree;
ALTER OPERATOR FAMILY public.ordered USING btree ADD OPERATOR 1 public.<#< (int4, int4),
  OPERATOR 3 public.=#= (int4, int4), FUNCTION 1 btint4cmp(int4, int4);
CREATE OPERATOR FAMILY public.ordered_unflagged USING btree;
ALTER OPERATOR FAMILY public.ordered_unflagged USING btree ADD OPERATOR 3 public.=== (int4, int4);
CREATE OPERATOR FAMILY public.hashed USING hash;
ALTER OPERATOR FAMILY public.hashed USING hash ADD OPERATOR 1 public.=#= (int4, int4),
  FUNCTION 1 hashint4(int4);
CREATE OPERATOR FAMILY public.hashed_unflagged USING hash;
ALTER OPERATOR FAMILY public.hashed_unflagged USING hash ADD OPERATOR 1 public.=== (int4, int4),
  FUNCTION 1 hashint4(int4);
CREATE OPERATOR FAMILY public.hashed_builtin USING hash;
ALTER OPERATOR FAMILY public.hashed_builtin USING hash ADD OPERATOR 1 pg_catalog.= (int4, int8);
CREATE FUNCTION public.configured() RETURNS int4 LANGUAGE sql SET search_path = public AS 'SELECT 1';
REVOKE EXECUTE ON FUNCTION public.configured() FROM PUBLIC;
CREATE FUNCTION public.plain() RETURNS int4 LANGUAGE sql AS 'SELECT 1';
CREATE FUNCTION public.supported(varchar, int4, bool) RETURNS varchar LANGUAGE sql
  SUPPORT pg_catalog.varchar_support AS 'SELECT $1';
CREATE TABLE t1 (a int4);
CREATE TABLE t2 (b int4);
`

const userOperator = (name: string) =>
  `operator:${JSON.stringify(['public', name])}(pg_catalog.int4,pg_catalog.int4)`

describe('user planner facts', () => {
  let pg: PGlite
  let snapshot: CatalogSnapshot
  const find = (name: string): OperatorInfo => {
    const found = snapshot.operators.filter((entry) => entry.name === name)
    expect(found).toHaveLength(1)
    return found[0]!
  }

  beforeAll(async () => {
    pg = await PGlite.create()
    await pg.exec(userSchema)
    snapshot = await snapshotCatalog(pg)
  })
  afterAll(async () => {
    await pg.close()
  })

  it('captures identity, negator, cost and flags of each user operator as the catalog has them', async () => {
    const expected = {
      '=#=': { negator: userOperator('<#>'), cost: 1, canHash: true, canMerge: true },
      '<#>': { negator: null, cost: 1, canHash: false, canMerge: false },
      '<#<': { negator: null, cost: 1, canHash: false, canMerge: false },
      '===': { negator: null, cost: 1, canHash: false, canMerge: false },
      '====': { negator: null, cost: 1, canHash: true, canMerge: true },
      '~~~': { negator: null, cost: 50, canHash: false, canMerge: false },
    } as const
    expect(snapshot.operators.map((entry) => entry.name).sort()).toEqual(
      Object.keys(expected).sort(),
    )
    for (const [name, facts] of Object.entries(expected)) {
      expect(find(name)).toMatchObject({ identity: userOperator(name), ...facts })
      const { rows } = await pg.query<{
        negator: string | null
        procost: number
        oprcanhash: boolean
        oprcanmerge: boolean
      }>(
        `SELECT CASE WHEN o.oprnegate <> 0 THEN o.oprnegate::regoperator::text END AS negator,
           p.procost, o.oprcanhash, o.oprcanmerge
         FROM pg_operator o JOIN pg_proc p ON p.oid = o.oprcode
         WHERE o.oid = ('public.' || $1 || '(int4,int4)')::regoperator`,
        [name],
      )
      expect(rows[0]).toEqual({
        negator: facts.negator === null ? null : '<#>(integer,integer)',
        procost: facts.cost,
        oprcanhash: facts.canHash,
        oprcanmerge: facts.canMerge,
      })
    }
  })

  it('pushes NOT into the negator the operator names, and only that one', async () => {
    expect(await plan(pg, 'SELECT a FROM t1 WHERE NOT (a OPERATOR(public.=#=) 1)')).toContain(
      'Filter: (t1.a <#> 1)',
    )
    expect(await plan(pg, 'SELECT a FROM t1 WHERE NOT (a OPERATOR(public.<#>) 1)')).toContain(
      'Filter: (NOT (t1.a <#> 1))',
    )
  })

  it("charges a user operator its implementing function's procost", async () => {
    await pg.exec('ALTER FUNCTION public.costly_eq(int4, int4) COST 70')
    try {
      const changed = await snapshotCatalog(pg)
      expect(changed.operators.find((entry) => entry.name === '~~~')?.cost).toBe(70)
      expect(changed.functions.find((entry) => entry.name === 'costly_eq')?.cost).toBe(70)
    } finally {
      await pg.exec('ALTER FUNCTION public.costly_eq(int4, int4) COST 50')
    }
  })

  it('captures the family rows of user operators and user families, and no builtin row', async () => {
    expect(snapshot.operatorBtreeComparisons).toEqual([
      {
        operator: userOperator('<#<'),
        family: 'public.ordered',
        strategy: 1,
        comparator: fn('btint4cmp', 'int4', 'int4'),
      },
      {
        operator: userOperator('=#='),
        family: 'public.ordered',
        strategy: 3,
        comparator: fn('btint4cmp', 'int4', 'int4'),
      },
      {
        operator: userOperator('==='),
        family: 'public.ordered_unflagged',
        strategy: 3,
        comparator: null,
      },
    ])
    expect(snapshot.operatorHashComparisons).toEqual([
      {
        operator: operator('=', 'int4', 'int8'),
        family: 'public.hashed_builtin',
        leftHash: null,
        rightHash: null,
      },
      {
        operator: userOperator('=#='),
        family: 'public.hashed',
        leftHash: fn('hashint4', 'int4'),
        rightHash: fn('hashint4', 'int4'),
      },
      {
        operator: userOperator('==='),
        family: 'public.hashed_unflagged',
        leftHash: fn('hashint4', 'int4'),
        rightHash: fn('hashint4', 'int4'),
      },
    ])
    const { rows } = await pg.query<{ method: string; count: number }>(
      `SELECT m.amname AS method, count(*)::int AS count
       FROM pg_amop a JOIN pg_am m ON m.oid = a.amopmethod
       JOIN pg_operator o ON o.oid = a.amopopr JOIN pg_opfamily f ON f.oid = a.amopfamily
       WHERE o.oprnamespace = 'public'::regnamespace OR f.opfnamespace = 'public'::regnamespace
       GROUP BY 1 ORDER BY 1`,
    )
    expect(rows).toEqual([
      { method: 'btree', count: 3 },
      { method: 'hash', count: 3 },
    ])
  })

  it('hashes = ANY over a user operator by its family rows, not by its HASHES flag', async () => {
    const hashint4 = await procedureOid(pg, fn('hashint4', 'int4'))
    for (const [name, hashed] of [
      ['=#=', true],
      ['===', true],
      ['====', false],
    ] as const) {
      const rows = snapshot.operatorHashComparisons.filter(
        (row) => row.operator === userOperator(name),
      )
      expect(sharedHashFunction(rows) !== null).toBe(hashed)
      expect(
        (
          await saopFunctions(
            pg,
            `SELECT 1 FROM t1 WHERE a OPERATOR(public.${name}) ANY (${nine('int4')})`,
          )
        ).hash,
      ).toBe(hashed ? hashint4 : 0)
    }
  })

  it('merge-joins on a user operator only with MERGES and a B-tree equality row', async () => {
    await pg.exec('SET enable_hashjoin = off; SET enable_nestloop = off')
    try {
      for (const [name, merged] of [
        ['=#=', true],
        ['===', false],
        ['====', false],
      ] as const) {
        const info = find(name)
        const equality = snapshot.operatorBtreeComparisons.some(
          (row) => row.operator === info.identity && row.strategy === 3,
        )
        expect(info.canMerge && equality).toBe(merged)
        expect(
          (await plan(pg, `SELECT * FROM t1 JOIN t2 ON a OPERATOR(public.${name}) b`)).includes(
            'Merge Join',
          ),
        ).toBe(merged)
      }
    } finally {
      await pg.exec('RESET enable_hashjoin; RESET enable_nestloop')
    }
  })

  it("captures a routine's identity and planner support function as the catalog has them", async () => {
    const supported = snapshot.functions.find((entry) => entry.name === 'supported')!
    const plain = snapshot.functions.find((entry) => entry.name === 'plain')!
    expect(supported.identity).toBe(
      'function:["public","supported"](pg_catalog."varchar",pg_catalog.int4,pg_catalog.bool)',
    )
    expect(supported.support).toBe(fn('varchar_support', 'internal'))
    expect([plain.identity, plain.support]).toEqual(['function:["public","plain"]()', null])
    const { rows } = await pg.query<{ support: string }>(
      `SELECT prosupport::regprocedure::text AS support FROM pg_proc
       WHERE oid = 'public.supported(varchar, int4, bool)'::regprocedure`,
    )
    expect(rows[0]!.support).toBe('varchar_support(internal)')
  })

  it("captures a routine's settings and privileges, null where it has the defaults", async () => {
    const configured = snapshot.functions.find((entry) => entry.name === 'configured')!
    const plain = snapshot.functions.find((entry) => entry.name === 'plain')!
    const { rows } = await pg.query<{ proconfig: string[] | null; proacl: string[] | null }>(
      `SELECT proconfig, proacl::text[] AS proacl FROM pg_proc
       WHERE oid = 'public.configured()'::regprocedure`,
    )
    expect(configured.config).toEqual(['search_path=public'])
    expect(configured.config).toEqual(rows[0]!.proconfig)
    expect(configured.acl).toEqual(rows[0]!.proacl)
    expect(configured.acl).not.toContainEqual(expect.stringMatching(/^=/))
    expect([plain.config, plain.acl]).toEqual([null, null])
  })
})
