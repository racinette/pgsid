import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { parseSql } from '../../../src/ast.js'
import { snapshotCatalog } from '../../../src/catalog/snapshot.js'
import { buildNullabilityCatalog } from '../../../src/query/catalog-adapter.js'
import { inferQueryContract } from '../../../src/query/nullability-walk.js'
import {
  compareShapes,
  describeThrough,
  gateContract,
  type DescribeStatement,
  type DescribedShape,
  type GatedContract,
} from '../../../src/contract-gate.js'
import type { NullabilityCatalog, OutputNullability } from '../../../src/query/types.js'
import type { QueryContract } from '../../../src/query/nullability-walk.js'
import { parseFixtureDirectives } from './fixture-args.js'

// ---------------------------------------------------------------------------
// The arity-and-order gate.
//
// Two halves, and the second is the one that means anything.
//
// The LIVE half runs the gate over every fixture with a real PGlite
// description and asserts it agrees. That proves the gate is not a
// permanently-red alarm, and it proves `describeQuery` is a usable source:
// every statement in the corpus describes, DML with RETURNING and `$n`
// parameters included, and nothing executes.
//
// The MUTATION half is what tests the gate itself. A gate that agrees with
// everything is indistinguishable from no gate, so each shape of divergence
// is INJECTED into a real contract and the gate has to catch it — including
// the four ARITY-PRESERVING shapes from the adversarial sweeps, which are the
// reason a length check would not have done.
//
// The gate is a boundary assertion, not a precision feature. It is expected
// to be silent forever, and the day it is not is the day it earns four
// sweeps' worth of defects.
// ---------------------------------------------------------------------------

const FIXTURES_DIR = join(__dirname, 'fixtures')
const SCHEMA = readFileSync(join(FIXTURES_DIR, 'schema.sql'), 'utf8')

let pg: PGlite
let catalog: NullabilityCatalog
let describe_: DescribeStatement

beforeAll(async () => {
  pg = await PGlite.create()
  await pg.exec(SCHEMA)
  catalog = await buildNullabilityCatalog(await snapshotCatalog(pg), { searchPath: ['public'] })
  // The reference adapter, exactly as `DescribeStatement` documents it.
  describe_ = describeThrough(pg, (d) => ({
    columns: d.resultFields.map((f) => f.name),
    params: d.queryParams.length,
  }))
}, 120_000)

afterAll(async () => {
  if (pg && !pg.closed) await pg.close()
})

async function gate(sql: string, contract: QueryContract): Promise<GatedContract> {
  return gateContract(contract, await describe_(sql))
}

async function shapeOf(sql: string): Promise<DescribedShape> {
  const description = await describe_(sql)
  if (description.kind !== 'described') throw new Error(`${sql} was not described`)
  return description.shape
}

async function contractOf(sql: string): Promise<QueryContract> {
  return inferQueryContract((await parseSql(sql)).stmts![0]!.stmt!, catalog)
}

describe('the gate, live over the corpus', () => {
  it('agrees on every fixture, and every fixture describes', async () => {
    const files = readdirSync(FIXTURES_DIR)
      .filter((f) => f.endsWith('.sql') && f !== 'schema.sql')
      .sort()
    const disagreed: string[] = []
    let gated = 0
    for (const file of files) {
      const sql = readFileSync(join(FIXTURES_DIR, file), 'utf8')
      // The search-path axis belongs to the suites that implement it; a
      // catalog built on a different path would be gating a different
      // statement than the one it analysed.
      if (parseFixtureDirectives(sql).searchPath) continue
      let contract: QueryContract
      try {
        contract = await contractOf(sql)
      } catch {
        continue // a refused statement has no contract to gate
      }
      const result = await gate(sql, contract)
      gated++
      if (result.gate.kind !== 'agreed') disagreed.push(`${file}: ${JSON.stringify(result.gate)}`)
    }
    expect(gated).toBeGreaterThan(500)
    expect(
      disagreed,
      `The gate disagreed with PostgreSQL. Either the engine's shape is wrong ` +
        `for these statements — which is the whole point of the gate — or the ` +
        `gate is:\n  ${disagreed.join('\n  ')}`,
    ).toEqual([])
  }, 300_000)

  it('describing executes nothing', async () => {
    // A gate that ran the statement would fire triggers, advance sequences and
    // write rows for every DML query a consumer analysed. This is the reason
    // the callback is `describeQuery` and not `query`.
    await pg.exec(`CREATE TEMP SEQUENCE gate_probe_seq; CREATE TEMP TABLE gate_probe (v int);`)
    await shapeOf("INSERT INTO gate_probe VALUES (nextval('gate_probe_seq')) RETURNING v")
    await shapeOf("SELECT nextval('gate_probe_seq') AS n")
    const seq = await pg.query<{ v: string }>('SELECT last_value::text AS v FROM gate_probe_seq')
    const rows = await pg.query<{ c: number }>('SELECT count(*)::int AS c FROM gate_probe')
    expect(seq.rows[0]!.v).toBe('1')
    expect(rows.rows[0]!.c).toBe(0)
  })
})

describe('the gate, against injected divergence', () => {
  const SQL = 'SELECT p.id AS pid, p.sku AS sku, p.name AS name FROM products p'

  /** The real contract for SQL, with its outputs replaced. */
  async function withOutputs(outputs: OutputNullability[]): Promise<QueryContract> {
    return { ...(await contractOf(SQL)), outputs }
  }

  it('the control: untouched, it agrees and every claim survives', async () => {
    const contract = await contractOf(SQL)
    const result = await gate(SQL, contract)
    expect(result.gate).toEqual({ kind: 'agreed' })
    expect(result.outputs).toEqual(contract.outputs)
    expect(result.outputs.some((o) => o.notNull)).toBe(true)
  })

  it('a column too few', async () => {
    const contract = await withOutputs((await contractOf(SQL)).outputs.slice(0, 2))
    const result = await gate(SQL, contract)
    expect(result.gate.kind).toBe('column-arity')
  })

  it('a column too many', async () => {
    const outputs = (await contractOf(SQL)).outputs
    const contract = await withOutputs([...outputs, { name: 'ghost', notNull: true }])
    const result = await gate(SQL, contract)
    expect(result.gate.kind).toBe('column-arity')
  })

  it('a PERMUTATION — the shape a length check cannot see', async () => {
    // This is the sweeps' `MERGE RETURNING *` defect in miniature: right
    // count, wrong correspondence, and every flag past position 0 lands on
    // the wrong column.
    const outputs = (await contractOf(SQL)).outputs
    const contract = await withOutputs([outputs[1]!, outputs[0]!, outputs[2]!])
    const result = await gate(SQL, contract)
    expect(result.gate.kind).toBe('column-order')
    if (result.gate.kind === 'column-order') {
      expect(result.gate.at).toBe(0)
      expect(result.gate.engine).toEqual(['sku', 'pid', 'name'])
      expect(result.gate.database).toEqual(['pid', 'sku', 'name'])
    }
  })

  it('a RENAME at one position — `(p).*` reading the alias', async () => {
    // Arity-preserving too, and it reports the position rather than just the
    // fact: a consumer has to be able to say WHERE they diverged.
    const outputs = (await contractOf(SQL)).outputs
    const contract = await withOutputs([outputs[0]!, { ...outputs[1]!, name: 'p' }, outputs[2]!])
    const result = await gate(SQL, contract)
    expect(result.gate.kind).toBe('column-order')
    if (result.gate.kind === 'column-order') expect(result.gate.at).toBe(1)
  })

  it('a parameter count that disagrees', async () => {
    const base = await contractOf('SELECT p.id AS pid FROM products p WHERE p.sku = $1')
    const contract: QueryContract = { ...base, params: [] }
    const result = await gate('SELECT p.id AS pid FROM products p WHERE p.sku = $1', contract)
    expect(result.gate).toEqual({ kind: 'param-arity', engine: 0, database: 1 })
    expect(result.params).toEqual([{ number: 1, notNull: false }])
  })
})

describe('what a refused gate leaves behind', () => {
  const SQL = 'SELECT p.id AS pid, p.sku AS sku FROM products p'

  it('every column nullable, named by the DATABASE, with no claims left', async () => {
    // The names come from PostgreSQL because those are the names the
    // consumer's rows arrive under. Everything else goes: a presence group or
    // a rejection set is a claim about POSITIONS, and positions are what the
    // gate just refused to vouch for.
    const base = await contractOf(SQL)
    const contract: QueryContract = {
      ...base,
      outputs: [{ name: 'wrong', notNull: true }],
      paramRejectionSets: [[1, 2]],
      alwaysRaises: true,
    }
    const result = await gate(SQL, contract)
    expect(result.gate.kind).toBe('column-arity')
    expect(result.outputs).toEqual([
      { name: 'pid', notNull: false },
      { name: 'sku', notNull: false },
    ])
    expect(result.paramRejectionSets).toEqual([])
    expect(result.outputPresenceGroups).toEqual([])
    expect(result.alwaysRaises).toBe(false)
  })

  it("a statement PostgreSQL cannot describe keeps the engine's names and no claims", async () => {
    // PostgreSQL refusing the statement is the diagnostics contract's ERROR
    // case. There is no database answer to name the columns with, so the
    // engine's own names are all that is left — and not one of its claims may
    // be trusted, because nothing checked them.
    const base = await contractOf(SQL)
    const result = await gate('SELECT p.id AS pid, p.sku AS sku FROM missing p', base)
    expect(result.gate.kind).toBe('undescribed')
    if (result.gate.kind === 'undescribed') {
      expect(result.gate.detail).toContain('relation "missing" does not exist')
    }
    expect(result.outputs.map((o) => o.name)).toEqual(['pid', 'sku'])
    expect(result.outputs.every((o) => !o.notNull)).toBe(true)
  })
})

describe('describing through PGlite', () => {
  it('fails on a defect met describing the statement', async () => {
    const defect = new Error('injected describe defect')
    const failing = describeThrough({ describeQuery: () => Promise.reject(defect) }, () => ({
      columns: [],
      params: 0,
    }))
    await expect(failing('SELECT 1 AS one')).rejects.toBe(defect)
  })

  it('fails on a server error met reading the description, which is no refusal of the statement', async () => {
    const reading = describeThrough(pg, async (d) => {
      await pg.query('SELECT 1 / 0')
      return { columns: d.resultFields.map((f) => f.name), params: d.queryParams.length }
    })
    await expect(reading('SELECT 1 AS one')).rejects.toThrow('division by zero')
  })
})

describe('unaliased expressions', () => {
  it('carry the name PostgreSQL figures, so their positions compare', async () => {
    const sql =
      'SELECT 1 + 1, lower(p.name)::text, CASE WHEN true THEN 1 END, p.id AS pid FROM products p'
    const contract = await contractOf(sql)
    const described = await shapeOf(sql)
    expect(described.columns).toEqual(['?column?', 'lower', 'case', 'pid'])
    expect(contract.outputs.map((o) => o.name)).toEqual(described.columns)
    expect((await gate(sql, contract)).gate).toEqual({ kind: 'agreed' })
    // A wrongly figured name is a disagreement at its own position.
    const misnamed: QueryContract = {
      ...contract,
      outputs: [{ ...contract.outputs[0]!, name: 'sum' }, ...contract.outputs.slice(1)],
    }
    const result = await gate(sql, misnamed)
    expect(result.gate.kind).toBe('column-order')
    if (result.gate.kind === 'column-order') expect(result.gate.at).toBe(0)
  })
})

describe('the empty-name degradation', () => {
  // A scalar subquery over a star is named after the column the star expands
  // to, which only analysis knows: the walk leaves it empty.
  const sql = 'SELECT (SELECT * FROM (SELECT 1 AS one) AS s), p.id AS pid FROM products p'

  it('an analysis-named expression compares by arity only', async () => {
    const contract = await contractOf(sql)
    expect(contract.outputs.map((o) => o.name)).toEqual(['', 'pid'])
    const described = await shapeOf(sql)
    expect(described.columns).toEqual(['one', 'pid'])
    expect((await gate(sql, contract)).gate).toEqual({ kind: 'agreed' })
  })

  it('...and the position beside it is still compared', async () => {
    // The degradation is per-position, not per-statement: one unnamed column
    // must not switch the whole gate off.
    const base = await contractOf(sql)
    const contract: QueryContract = {
      ...base,
      outputs: [base.outputs[0]!, { name: 'elsewhere', notNull: false }],
    }
    const result = await gate(sql, contract)
    expect(result.gate.kind).toBe('column-order')
    if (result.gate.kind === 'column-order') expect(result.gate.at).toBe(1)
  })
})

describe('compareShapes, directly', () => {
  it('duplicate names are compared positionally, not matched', () => {
    // `SELECT a, a FROM t` is legal and the corpus contains it, so the gate
    // can never key one list against the other by name.
    expect(
      compareShapes({ columns: ['a', 'a'], params: 0 }, { columns: ['a', 'a'], params: 0 }),
    ).toEqual({ kind: 'agreed' })
    expect(
      compareShapes({ columns: ['a', 'b'], params: 0 }, { columns: ['b', 'a'], params: 0 }).kind,
    ).toBe('column-order')
  })

  it('the parameter check runs before the column checks', () => {
    // A parameter mismatch means the statement the engine analysed is not the
    // one the database described; reporting a column difference on top of
    // that would name a symptom instead of the cause.
    expect(
      compareShapes({ columns: ['a'], params: 0 }, { columns: ['b', 'c'], params: 1 }),
    ).toEqual({ kind: 'param-arity', engine: 0, database: 1 })
  })
})
