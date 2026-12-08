import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import {
  callableIdentity,
  readBtreeInRange,
  readBuiltinCatalog,
} from '../../src/postgres/builtins/catalog.js'
import { readBuiltinTypeComparisons } from '../../src/postgres/builtins/type-comparisons.js'
import { PG18_TYPE_COMPARISONS } from '../../src/postgres/builtins/type-comparisons.generated.js'
import {
  PG18_BUILTIN_GROUPS,
  PG18_BUILTINS_VERSION,
} from '../../src/postgres/builtins/groups.generated.js'
import { PG18_NUMERIC } from '../../src/postgres/builtins/numeric.generated.js'
import { PG18_AGGREGATES } from '../../src/postgres/builtins/aggregates.generated.js'
import { PG18_WINDOWS } from '../../src/postgres/builtins/windows.generated.js'
import {
  builtinCallables,
  builtinCast,
  builtinMetadata,
  operatorMetadata,
  functionMetadata,
  builtinBtreeComparisons,
  builtinTypeIO,
  builtinTypeComparison,
  builtinRangeType,
  builtinMultirangeType,
} from '../../src/postgres/builtins/inventory.js'
import { builtinDomain } from '../../src/postgres/builtins/taxonomy.js'
import { PG18_TYPE_NAMES } from '../../src/postgres/builtins/type-names.generated.js'
import { PG18_BUILTIN_CASTS } from '../../src/postgres/builtins/casts.generated.js'
import { PG18_TYPE_RESOLUTION } from '../../src/postgres/builtins/type-resolution.generated.js'
import { PG18_BTREE_COMPARISONS } from '../../src/postgres/builtins/btree-comparisons.generated.js'
import { PG18_BTREE_IN_RANGE } from '../../src/postgres/builtins/btree-in-range.generated.js'
import { PG18_TYPE_IO } from '../../src/postgres/builtins/type-io.generated.js'
import { PG18_RANGE_TYPES } from '../../src/postgres/builtins/type-ranges.generated.js'
import { emitCheckRustEvaluator } from '../../src/codegen/shared/check-rust-evaluator.js'
import { checkRustCallableNames } from '../../src/codegen/shared/check-rust-source.js'
import type { BuiltinCatalog } from '../../src/postgres/builtins/catalog.js'
import { functionNullability, operatorNullability } from '../../src/sql-semantics/nullability.js'

let pg: PGlite
let catalog: BuiltinCatalog

describe('PostgreSQL builtin inventory', () => {
  beforeAll(async () => {
    pg = await PGlite.create()
    catalog = await readBuiltinCatalog(pg)
  })
  afterAll(async () => {
    await pg.close()
  })

  it('matches every callable in the pinned catalog', () => {
    expect(catalog.serverVersion).toBe(PG18_BUILTINS_VERSION)
    const metadata = [
      ...catalog.functions.map((row) => row.metadata),
      ...catalog.operators.map((row) => row.metadata),
    ]
    const entries = metadata.map((row) => [callableIdentity(row), row])
    expect(new Set(entries.map(([key]) => key)).size).toBe(entries.length)
    expect(Object.fromEntries(entries)).toEqual(
      Object.fromEntries(builtinCallables().map((row) => [callableIdentity(row), row])),
    )
    const signatures = PG18_BUILTIN_GROUPS.flatMap((group) => Object.keys(group.inventory))
    expect(signatures.length).toBe(metadata.length)
    expect(new Set(signatures).size).toBe(metadata.length)
    expect(PG18_BUILTIN_GROUPS).toHaveLength(19)
    for (const { domain, inventory } of PG18_BUILTIN_GROUPS) {
      for (const [signature, row] of Object.entries(inventory)) {
        expect(signature).toBe(callableIdentity(row))
        expect(builtinDomain(row, PG18_TYPE_NAMES)).toBe(domain)
      }
    }
  })

  it('matches server-selected default comparison classes without retaining temporary probes or OIDs', async () => {
    const comparisons = await readBuiltinTypeComparisons(pg)
    expect(new Set(comparisons.map((entry) => entry.identity)).size).toBe(comparisons.length)
    expect(Object.fromEntries(comparisons.map((entry) => [entry.identity, entry]))).toEqual(
      PG18_TYPE_COMPARISONS,
    )
    for (const entry of comparisons) {
      expect(builtinTypeComparison(entry.identity)).toEqual(entry)
      if (entry.equality) expect(builtinMetadata(entry.equality).kind).toBe('operator')
      if (entry.comparator)
        expect(functionMetadata(entry.comparator).result).toBe('pg_catalog.int4')
    }
    expect(builtinTypeComparison('pg_catalog.anyarray')).toMatchObject({
      btreeClass: 'pg_catalog.array_ops',
      hashClass: 'pg_catalog.array_ops',
      equality: 'operator:["pg_catalog","="](pg_catalog.anyarray,pg_catalog.anyarray)',
      comparator: 'function:["pg_catalog","btarraycmp"](pg_catalog.anyarray,pg_catalog.anyarray)',
    })
    expect(builtinTypeComparison('pg_catalog.regclass')).toMatchObject({
      btreeClass: 'pg_catalog.oid_ops',
    })
    expect(builtinTypeComparison('pg_catalog.xid')).toMatchObject({
      btreeClass: null,
      hashClass: 'pg_catalog.xid_ops',
      comparator: null,
    })
    expect(builtinTypeComparison('pg_catalog.point')).toMatchObject({
      equality: null,
      comparator: null,
    })
    expect(
      (
        await pg.query<{ clean: boolean }>(
          "SELECT to_regclass('pg_temp._pgsid_type_comparison_probe') IS NULL AS clean",
        )
      ).rows[0]!.clean,
    ).toBe(true)
  })

  it('matches catalog type categories and preferred coercion targets', () => {
    expect(new Set(catalog.types.map((type) => type.identity)).size).toBe(catalog.types.length)
    expect(Object.fromEntries(catalog.types.map((type) => [type.identity, type]))).toEqual(
      PG18_TYPE_RESOLUTION,
    )
    for (const [identity, oid, category, preferred, length, alignment, subscript] of [
      ['pg_catalog.text', 25, 'S', true, -1, 'i', null],
      ['pg_catalog.bpchar', 1042, 'S', false, -1, 'i', null],
      ['pg_catalog.name', 19, 'S', false, 64, 'c', 'raw_array_subscript_handler'],
      ['pg_catalog.float8', 701, 'N', true, 8, 'd', null],
      ['pg_catalog."numeric"', 1700, 'N', false, -1, 'i', null],
      ['pg_catalog.point', 600, 'G', false, 16, 'd', 'raw_array_subscript_handler'],
      ['pg_catalog.int2vector', 22, 'A', false, -1, 'i', 'array_subscript_handler'],
      ['pg_catalog._int4', 1007, 'A', false, -1, 'i', 'array_subscript_handler'],
      ['pg_catalog.jsonb', 3802, 'U', false, -1, 'i', 'jsonb_subscript_handler'],
    ] as const)
      expect(catalog.types.find((type) => type.identity === identity)).toEqual({
        identity,
        oid,
        category,
        preferred,
        length,
        alignment,
        subscript,
      })
  })

  it('matches range subtypes, multiranges and exact catalog support identities', () => {
    expect(Object.fromEntries(catalog.rangeTypes.map((range) => [range.identity, range]))).toEqual(
      PG18_RANGE_TYPES,
    )
    expect(catalog.rangeTypes).toHaveLength(6)
    for (const range of catalog.rangeTypes) {
      expect(builtinRangeType(range.identity)).toEqual(range)
      expect(builtinMultirangeType(range.multirange)).toEqual(range)
      expect(builtinRangeType(range.multirange)).toBeNull()
      expect(builtinMultirangeType(range.identity)).toBeNull()
      expect(catalog.types.find((type) => type.identity === range.array)?.category).toBe('A')
      expect(catalog.types.find((type) => type.identity === range.multirangeArray)?.category).toBe(
        'A',
      )
      expect(functionMetadata(range.comparator!).result).toBe('pg_catalog.int4')
      if (range.canonical) expect(functionMetadata(range.canonical).result).toBe(range.identity)
      if (range.subtypeDiff)
        expect(functionMetadata(range.subtypeDiff).result).toBe('pg_catalog.float8')
      expect(
        Object.values(range).every((value) => value === null || typeof value === 'string'),
      ).toBe(true)
    }
    expect(builtinRangeType('public.int4range')).toBeNull()
    expect(builtinRangeType('constructor')).toBeNull()
    expect(builtinRangeType('toString')).toBeNull()
    expect(builtinMultirangeType('public.int4multirange')).toBeNull()
    expect(builtinRangeType('pg_catalog.int4range')).toMatchObject({
      subtype: 'pg_catalog.int4',
      multirange: 'pg_catalog.int4multirange',
      subtypeClass: 'pg_catalog.int4_ops',
      comparator: 'function:["pg_catalog","btint4cmp"](pg_catalog.int4,pg_catalog.int4)',
      canonical: 'function:["pg_catalog","int4range_canonical"](pg_catalog.int4range)',
      collation: null,
    })
    expect(builtinRangeType('pg_catalog.numrange')).toMatchObject({
      subtype: 'pg_catalog."numeric"',
      canonical: null,
    })
  })

  it('matches B-tree families, strategies and underlying comparison functions', () => {
    expect(catalog.btreeComparisons).toEqual(PG18_BTREE_COMPARISONS)
    for (const entry of catalog.btreeComparisons) {
      expect(builtinMetadata(entry.operator).kind).toBe('operator')
      if (entry.comparator !== null) {
        const comparator = functionMetadata(entry.comparator)
        expect(comparator.result).toBe('pg_catalog.int4')
        expect(comparator.strict).toBe(true)
      }
      expect(builtinBtreeComparisons(entry.operator)).toContainEqual(entry)
    }
    const mixed = builtinBtreeComparisons(
      'operator:["pg_catalog","<"](pg_catalog.int2,pg_catalog.int4)',
    )
    expect(mixed).toEqual([
      {
        operator: 'operator:["pg_catalog","<"](pg_catalog.int2,pg_catalog.int4)',
        family: 'pg_catalog.integer_ops',
        strategy: 1,
        comparator: 'function:["pg_catalog","btint24cmp"](pg_catalog.int2,pg_catalog.int4)',
      },
    ])
  })

  it('matches B-tree operator classes and the in_range functions of their families', async () => {
    const inRange = await readBtreeInRange(pg)
    expect(Object.fromEntries(inRange.map((entry) => [entry.opclass, entry]))).toEqual(
      PG18_BTREE_IN_RANGE,
    )
    for (const entry of inRange)
      for (const { right, support } of entry.inRange)
        expect(functionMetadata(support).args.slice(0, 3)).toEqual([
          entry.input,
          entry.input,
          right,
        ])
    // Every default B-tree class a type comparison names is among them.
    for (const comparison of Object.values(PG18_TYPE_COMPARISONS))
      if (comparison.btreeClass !== null)
        expect(inRange.map((entry) => entry.opclass)).toContain(comparison.btreeClass)
  })

  it('matches type input/output identities independently of explicit cast links', () => {
    expect(new Set(catalog.typeIO.map((io) => io.identity)).size).toBe(catalog.typeIO.length)
    expect(Object.fromEntries(catalog.typeIO.map((io) => [io.identity, io]))).toEqual(PG18_TYPE_IO)
    for (const io of catalog.typeIO) {
      expect(builtinTypeIO(io.identity)).toEqual(io)
      for (const identity of [io.input, io.output])
        if (identity !== null) expect(functionMetadata(identity).kind).toBe('function')
    }
    for (const type of ['int2', 'int4', 'int8']) {
      const identity = `pg_catalog.${type}`
      expect(builtinCast(identity, 'pg_catalog.text')).toBeNull()
      expect(builtinTypeIO(identity)?.output).toBe(
        `function:["pg_catalog","${type}out"](${identity})`,
      )
    }
    expect(builtinTypeIO('public.missing')).toBeNull()
  })

  // The binder takes an array type's modifier input as its element type's.
  it('gives every builtin array type its element type modifier input', async () => {
    const pairs = await pg.query<{ element: string; array: string }>(
      `SELECT quote_ident(n.nspname) || '.' || quote_ident(e.typname) AS element,
        quote_ident(n.nspname) || '.' || quote_ident(a.typname) AS array
      FROM pg_type e JOIN pg_type a ON a.oid = e.typarray
      JOIN pg_namespace n ON n.oid = e.typnamespace AND n.oid = a.typnamespace
      WHERE n.nspname = 'pg_catalog'`,
    )
    expect(pairs.rows.length).toBeGreaterThan(0)
    for (const { element, array } of pairs.rows)
      expect(builtinTypeIO(array)?.modifierInput, array).toBe(builtinTypeIO(element)?.modifierInput)
  })

  it('uses the pinned catalog conversion functions for numeric casts', async () => {
    const result = await pg.query<{
      source: string
      target: string
      function: string
      method: string
      context: string
    }>(`
      SELECT 'pg_catalog.' || quote_ident(source.typname) AS source,
        'pg_catalog.' || quote_ident(target.typname) AS target,
        p.proname AS function, c.castmethod AS method, c.castcontext AS context
      FROM pg_cast c
      JOIN pg_type source ON source.oid = c.castsource
      JOIN pg_type target ON target.oid = c.casttarget
      JOIN pg_proc p ON p.oid = c.castfunc
      WHERE c.castsource IN ('int2'::regtype, 'int4'::regtype, 'int8'::regtype, 'numeric'::regtype, 'float4'::regtype, 'float8'::regtype)
        AND c.casttarget IN ('int2'::regtype, 'int4'::regtype, 'int8'::regtype, 'numeric'::regtype, 'float4'::regtype, 'float8'::regtype)
        AND c.castsource <> c.casttarget
    `)
    const castOrder = [
      'pg_catalog.int2',
      'pg_catalog.int4',
      'pg_catalog.int8',
      'pg_catalog."numeric"',
      'pg_catalog.float4',
      'pg_catalog.float8',
    ]
    expect(result.rows).toHaveLength(30)
    for (const row of result.rows) {
      const signature = `function:${JSON.stringify(['pg_catalog', row.function])}(${row.source})`
      const metadata = functionMetadata(signature)
      expect(metadata.kind).toBe('function')
      expect(metadata.args).toEqual([row.source])
      expect(metadata.result).toBe(row.target)
      expect(row.method).toBe('f')
      expect(row.context).toBe(
        castOrder.indexOf(row.source) < castOrder.indexOf(row.target) ? 'i' : 'a',
      )
    }
  })

  it('matches every cast link and resolves its underlying function identity', () => {
    expect(
      Object.fromEntries(
        catalog.casts.map((cast) => [JSON.stringify([cast.source, cast.target]), cast]),
      ),
    ).toEqual(PG18_BUILTIN_CASTS)
    for (const cast of catalog.casts) {
      expect(builtinCast(cast.source, cast.target)).toEqual(cast)
      if (cast.implementation !== null)
        expect(functionMetadata(cast.implementation).kind).toBe('function')
    }
    expect(builtinCast('public.other', 'pg_catalog.int4')).toBeNull()
  })

  it('keeps overloads, unary operators, and callable kinds distinct', () => {
    const int4Add = PG18_NUMERIC['operator:["pg_catalog","+"](pg_catalog.int4,pg_catalog.int4)']
    const int8Add = PG18_NUMERIC['operator:["pg_catalog","+"](pg_catalog.int8,pg_catalog.int8)']
    const int4Plus = PG18_NUMERIC['operator:["pg_catalog","+"](,pg_catalog.int4)']
    expect(int4Add.result).toBe('pg_catalog.int4')
    expect(int8Add.result).toBe('pg_catalog.int8')
    expect(int4Plus.args).toEqual(['pg_catalog.int4'])
    expect(callableIdentity(int4Plus)).not.toBe(callableIdentity(int4Add))
    expect(PG18_NUMERIC['function:["pg_catalog","abs"](pg_catalog.int8)'].strict).toBe(true)
    expect(PG18_AGGREGATES['aggregate:["pg_catalog","sum"](pg_catalog.int8)'].kind).toBe(
      'aggregate',
    )
    expect(PG18_WINDOWS['window:["pg_catalog","row_number"]()'].kind).toBe('window')
  })

  it('rejects unknown signatures and incorrect callable kinds at lookup', () => {
    expect(() => builtinMetadata('missing')).toThrow('Unknown builtin signature')
    expect(() => operatorMetadata('function:["pg_catalog","abs"](pg_catalog.int8)')).toThrow(
      'Not an operator signature',
    )
    expect(() =>
      functionMetadata('operator:["pg_catalog","+"](pg_catalog.int8,pg_catalog.int8)'),
    ).toThrow('Not a function signature')
  })

  it('classifies NULL behavior using the same overload identities as evaluation', () => {
    expect(
      operatorNullability('operator:["pg_catalog","+"](pg_catalog.int8,pg_catalog.int8)'),
    ).toEqual({ strict: true, nonNullInputs: 'total' })
    expect(
      operatorNullability('operator:["pg_catalog","+"](pg_catalog.path,pg_catalog.path)'),
    ).toEqual({ strict: true, nonNullInputs: 'can-return-null' })
    expect(
      operatorNullability(
        'operator:["pg_catalog","||"](pg_catalog.anycompatiblearray,pg_catalog.anycompatiblearray)',
      ).strict,
    ).toBe(false)
    expect(functionNullability('function:["pg_catalog","abs"](pg_catalog.int8)')).toEqual({
      strict: true,
      nonNullInputs: 'total',
    })
  })

  it('carries exact catalog types to the evaluator callables they name', () => {
    const add = 'operator:["pg_catalog","+"](pg_catalog.int8,pg_catalog.int8)'
    const operator = PG18_NUMERIC[add]
    expect(operator).toMatchObject({
      kind: 'operator',
      args: ['pg_catalog.int8', 'pg_catalog.int8'],
      result: 'pg_catalog.int8',
    })
    const implementation = builtinMetadata(operator.implementation)
    if (implementation.kind !== 'function') throw new Error(operator.implementation)
    expect(implementation).toMatchObject({ args: operator.args, result: operator.result })
    expect(checkRustCallableNames()).toContain(implementation.rustName)
    const evaluator = emitCheckRustEvaluator({
      kind: 'eval-scalar',
      expression: {
        kind: 'null-test',
        type: 'pg_catalog.bool',
        negated: false,
        operand: {
          kind: 'call',
          call: { kind: 'operator', signature: add, type: 'pg_catalog.int8' },
          operands: [
            { kind: 'input', type: 'pg_catalog.int8', name: 'left' },
            { kind: 'input', type: 'pg_catalog.int8', name: 'right' },
          ],
        },
      },
    })
    expect(evaluator.callables).toContain(implementation.rustName)
    // An overload of another family, a function named as an operator and an unknown overload are
    // not the operator.
    expect(PG18_NUMERIC).not.toHaveProperty(
      'operator:["pg_catalog","+"](pg_catalog.date,pg_catalog.int4)',
    )
    expect(() => builtinMetadata('operator:["pg_catalog","abs"](pg_catalog.int8)')).toThrow()
    expect(() => builtinMetadata('operator:["pg_catalog","missing"]()')).toThrow()
  })
})
