import { expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { lowerTableCheck } from '../../src/sql-semantics/catalog-checks.js'
import { prepareCheckRustGroup } from '../../src/codegen/shared/check-rust-source.js'
import { rustArrayCastAlwaysValid } from '../../src/codegen/shared/check-rust-validity.js'
import type { EvalExpression } from '../../src/sql-semantics/eval-expressions.js'
import { runCheckParity, type Row, type Outcome } from '../../tools/check-rust/parity.js'

type ArrayCoerce = Extract<EvalExpression, { kind: 'array-coerce' }>
const arrayCoercions = (node: unknown): ArrayCoerce[] => {
  if (!node || typeof node !== 'object') return []
  const own = (node as { kind?: unknown }).kind === 'array-coerce' ? [node as ArrayCoerce] : []
  return [...own, ...Object.values(node).flatMap(arrayCoercions)]
}

it('rejects record text whose bit array field elements miss the field width', async () => {
  const pg = await PGlite.create(),
    root = await mkdtemp(join(tmpdir(), 'pgsid-composite-bit-array-'))
  try {
    await pg.exec(`CREATE TYPE fixed_bits AS(a bit(3)[],b text);
CREATE TYPE varying_bits AS(a varbit(3)[],b text);`)
    const forms: Record<string, { sql: string; inputs: string[] }> = {
      fixed_bits: {
        sql: '(payload::fixed_bits)::text IS NOT NULL',
        inputs: [
          '("{101}",x)',
          '("{1010}",x)',
          '("{10}",x)',
          '("{101,10}",x)',
          '("{NULL,101}",x)',
          '(,x)',
        ],
      },
      varying_bits: {
        sql: '(payload::varying_bits)::text IS NOT NULL',
        inputs: ['("{101}",x)', '("{10}",x)', '("{1010}",x)', '("{1,1010}",x)', '(,x)'],
      },
      integer_bits: {
        sql: '((payload::integer[])::bit(3)[])::text IS NOT NULL',
        inputs: ['{5}', '{-1,2147483647}', '{NULL,0}'],
      },
    }
    for (const [name, form] of Object.entries(forms))
      await pg.exec(`CREATE TABLE gate_${name}(payload text,CONSTRAINT valid CHECK(${form.sql}))`)
    const catalog = await snapshotCatalog(pg)
    const plans = Object.keys(forms).flatMap((name) => {
      const table = catalog.tables.find((t) => t.name === 'gate_' + name)!,
        c = table.constraints.find((c) => c.name === 'valid')!
      return (['source', 'stored'] as const).map((origin) => ({
        name: name + '_' + origin,
        expression: lowerTableCheck(
          table,
          c,
          catalog.enums,
          catalog.domains,
          origin,
          catalog.rangeTypes,
          catalog.compositeTypeGraph,
        )!.expression,
        identity: {
          schema: 'public',
          kind: 'table' as const,
          owner: table.name,
          constraint: origin,
        },
      }))
    })
    expect(
      Object.fromEntries(
        plans.map((plan) => [
          plan.name,
          arrayCoercions(plan.expression).map((node) => ({
            explicit: node.explicit,
            modifier: node.modifier,
            alwaysValid: rustArrayCastAlwaysValid(node),
          })),
        ]),
      ),
    ).toEqual({
      fixed_bits_source: [{ explicit: false, modifier: 3, alwaysValid: false }],
      fixed_bits_stored: [{ explicit: false, modifier: 3, alwaysValid: false }],
      varying_bits_source: [{ explicit: false, modifier: 3, alwaysValid: false }],
      varying_bits_stored: [{ explicit: false, modifier: 3, alwaysValid: false }],
      integer_bits_source: [{ explicit: true, modifier: 3, alwaysValid: true }],
      integer_bits_stored: [{ explicit: true, modifier: 3, alwaysValid: true }],
    })
    const group = prepareCheckRustGroup(plans, {
      defaultCollation: 'C',
      serverEncoding: 'UTF8',
      arrayNulls: true,
    })
    for (const [i, c] of group.checks.entries())
      expect(c.kind, plans[i]!.name + ': ' + JSON.stringify(c)).toBe('supported')
    const fixtures: { name: string; row: Row; expected: Outcome }[] = [],
      codes: Record<string, string | null> = {}
    for (const [name, form] of Object.entries(forms))
      for (const value of form.inputs) {
        let code: string | null = null
        try {
          await pg.query(`INSERT INTO gate_${name} VALUES($1)`, [value])
        } catch (e) {
          code = (e as { code: string }).code
        }
        codes[name + ' ' + value] = code
        const expected: Outcome = code
          ? { kind: 'Error', value: { state: parseInt(code, 36) } }
          : { kind: 'True' }
        for (const origin of ['source', 'stored'])
          fixtures.push({
            name: name + '_' + origin,
            row: { payload: { kind: 'Value', value } },
            expected,
          })
      }
    expect(codes).toEqual({
      'fixed_bits ("{101}",x)': null,
      'fixed_bits ("{1010}",x)': '22026',
      'fixed_bits ("{10}",x)': '22026',
      'fixed_bits ("{101,10}",x)': '22026',
      'fixed_bits ("{NULL,101}",x)': null,
      'fixed_bits (,x)': null,
      'varying_bits ("{101}",x)': null,
      'varying_bits ("{10}",x)': null,
      'varying_bits ("{1010}",x)': '22001',
      'varying_bits ("{1,1010}",x)': '22001',
      'varying_bits (,x)': null,
      'integer_bits {5}': null,
      'integer_bits {-1,2147483647}': null,
      'integer_bits {NULL,0}': null,
    })
    await runCheckParity(
      root,
      'compositebitarray',
      group,
      plans.map((p) => p.name),
      fixtures,
    )
  } finally {
    await pg.close()
    await rm(root, { recursive: true, force: true })
  }
}, 360_000)
