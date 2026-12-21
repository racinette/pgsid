import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { renderTypescriptSchemaCheckArtifacts } from '../../src/codegen/typescript/sql/catalog-checks.js'
import { checkTypescriptArtifacts } from '../../src/codegen/shared/check-rust-transpile.js'
import { internalCheckRows } from '../support/check-entries.js'
import type { CheckResult } from '../support/check-server-results.js'
import { evaluating, malformedInput } from './check-evaluations.js'
// PostgreSQL's own result for each CHECK of a table on one row, the values sent as a query sends
// them: bytea as bytes, everything else as its text, and null as SQL NULL.
async function serverResults(
  pg: PGlite,
  table: string,
  row: Record<string, string | Uint8Array | null>,
): Promise<Record<string, unknown>> {
  const { rows } = await pg.query<{ name: string; expression: string }>(
    `SELECT conname AS name, pg_get_expr(conbin, conrelid) AS expression FROM pg_constraint
      WHERE conrelid = $1::regclass AND contype = 'c'`,
    [table],
  )
  const columns = (
    await pg.query<{ name: string; type: string }>(
      `SELECT attname AS name, format_type(atttypid, atttypmod) AS type FROM pg_attribute
        WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped ORDER BY attnum`,
      [table],
    )
  ).rows
  const inputs = columns.map(({ name, type }, index) => `$${index + 1}::${type} AS ${name}`)
  const results: Record<string, unknown> = {}
  for (const { name, expression } of rows)
    try {
      const value = (
        await pg.query<{ result: boolean | null }>(
          `SELECT (${expression}) AS result FROM (SELECT ${inputs.join(', ')}) AS input`,
          columns.map(({ name }) => row[name] ?? null),
        )
      ).rows[0]!.result
      results[name] = { ok: true, value: value }
    } catch (error) {
      results[name] = {
        ok: false,
        error: expect.objectContaining({ kind: 'sql', code: (error as { code: string }).code }),
      }
    }
  return results
}
const failure = (code: string) => ({ kind: 'Error', value: { state: parseInt(code, 36) } })
describe('public OID payloads', () => {
  let pg: PGlite, directory: string
  beforeAll(async () => {
    pg = await PGlite.create()
    directory = await mkdtemp(join(tmpdir(), 'pgsid-oid-payload-'))
  })
  afterAll(async () => {
    if (pg && !pg.closed) await pg.close()
    if (directory) await rm(directory, { recursive: true, force: true })
  })
  it('validates SQL-coerced unsigned carriers and retains known stored literal comparisons in the public API', async () => {
    await pg.exec(`CREATE TABLE oid_payloads(amount oid,reference oid,expected bytea,
      CONSTRAINT wire CHECK(oidsend(amount)=expected),CONSTRAINT same CHECK(oideq(amount,reference)),
      CONSTRAINT present CHECK(amount IS NOT NULL),CONSTRAINT absent CHECK(amount IS NULL),
      CONSTRAINT price CHECK(amount >= '125'::oid))`)
    const catalog = await snapshotCatalog(pg),
      table = catalog.tables.find((t) => t.name === 'oid_payloads')!
    const bundle = renderTypescriptSchemaCheckArtifacts([table], catalog.domains),
      target = join(directory, 'public')
    await mkdir(target)
    await writeFile(join(target, 'package.json'), '{"type":"module"}\n')
    await writeFile(join(target, 'checks.ts'), bundle.checks)
    for (const artifact of checkTypescriptArtifacts(bundle.rustFiles!)) {
      const path = join(target, 'checks-rust', artifact.path)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, artifact.content)
    }
    await promisify(execFile)('node_modules/.bin/tsc', [
      '--strict',
      '--skipLibCheck',
      '--target',
      'es2022',
      '--module',
      'nodenext',
      '--moduleResolution',
      'nodenext',
      '--outDir',
      join(target, 'js'),
      join(target, 'checks.ts'),
    ]).catch((error: { stdout: string; stderr: string }) => {
      throw new Error(error.stdout + error.stderr, { cause: error })
    })
    const module = await import(pathToFileURL(join(target, 'js/checks.js')).href)
    const generated = evaluating(module)
    const runtime = await import(pathToFileURL(join(target, 'js/checks-rust/checks.js')).href)
    const internal = internalCheckRows(bundle.checks, runtime)
    type Result = CheckResult
    // Public oid values are unsigned 32-bit numbers.
    const expectedWire = Buffer.from('0000007d', 'hex')
    const evaluate = (
      amount: unknown,
      reference: unknown = 125,
      expected: unknown = expectedWire,
    ): Record<string, Result> =>
      Object.fromEntries(
        generated
          .evaluatePublicOidPayloadsChecks({ amount, reference, expected })
          .map((c: { constraint: string; result: Result }) => [c.constraint, c.result]),
      )
    // The same values sent to the server as text decide each check there.
    const server = (amount: number | null, reference = 125, expected = expectedWire) =>
      serverResults(pg, 'oid_payloads', {
        amount: amount === null ? null : String(amount),
        reference: String(reference),
        expected,
      })
    expect(evaluate(125)).toEqual({
      wire: { ok: true, value: true },
      same: { ok: true, value: true },
      present: { ok: true, value: true },
      absent: { ok: true, value: false },
      price: { ok: true, value: true },
    })
    expect(evaluate(125)).toEqual(await server(125))
    expect(evaluate(124).price).toEqual({ ok: true, value: false })
    expect(evaluate(124)).toEqual(await server(124))
    for (const value of [0, 4294967295]) {
      const bytes = Buffer.alloc(4)
      bytes.writeUInt32BE(value)
      expect(evaluate(value, value, bytes).wire).toEqual({ ok: true, value: true })
      expect(evaluate(value, value, bytes)).toEqual(await server(value, value, bytes))
    }
    for (const amount of [undefined])
      expect(Object.values(evaluate(amount))).toEqual(
        Array.from({ length: 5 }, () => ({
          ok: false,
          error: expect.objectContaining({ kind: 'database' }),
        })),
      )
    // A number is sent as its decimal text, which oid input reads wrapping a negative one around
    // and refusing one past its range; a fraction is no number a driver sends as an integer.
    for (const amount of [4294967296, -1, -2147483648, -4294967296])
      expect(evaluate(amount), String(amount)).toEqual(await server(amount))
    // Further below, PGlite's 32-bit strtoul wraps the number around, and PostgreSQL 18.1 on
    // x86-64 glibc, whose is 64 bits wide, refuses it: the reading follows that server.
    for (const amount of [-2147483649, -4294967295])
      for (const [name, result] of Object.entries(evaluate(amount)))
        expect(result, `${amount} ${name}`).toEqual({
          ok: false,
          error: expect.objectContaining({
            kind: 'sql',
            code: '22003',
            message: `value "${amount}" is out of range for type oid`,
          }),
        })
    expect(
      module.evaluatePublicOidPayloadsChecks({
        amount: 1.25,
        reference: 125,
        expected: expectedWire,
      }),
    ).toEqual(malformedInput('amount'))
    for (const amount of [
      '$1.25',
      '125',
      125n,
      { kind: 'Value', value: 125n },
      { kind: 'Value', value: 125 },
      { kind: 'Value', value: '125' },
      { kind: 'Value', value: 4294967296n },
      { kind: 'Value', value: -1n },
      { kind: 'Null' },
      { kind: 'Unknown' },
      failure('22003'),
    ])
      expect(() => evaluate(amount), String(amount)).toThrow(TypeError)
    expect(evaluate(null)).toEqual({
      wire: { ok: true, value: null },
      same: { ok: true, value: null },
      present: { ok: true, value: false },
      absent: { ok: true, value: true },
      price: { ok: true, value: null },
    })
    expect(evaluate(null)).toEqual(await server(null))
    // A NULL or failed operand handed to the evaluator directly: NULL propagates through every
    // strict comparison, and a failure fails every check that reads it.
    const rows = (amount: unknown) =>
      internal('public.oid_payloads', {
        amount,
        reference: { kind: 'Value', value: 125n },
        expected: runtime.makeByteaValue(expectedWire.toString('hex')),
      })
    expect(rows({ kind: 'Value', value: 125n })).toEqual({
      wire: { kind: 'True' },
      same: { kind: 'True' },
      present: { kind: 'True' },
      absent: { kind: 'False' },
      price: { kind: 'True' },
    })
    expect(rows({ kind: 'Null' })).toEqual({
      wire: { kind: 'Null' },
      same: { kind: 'Null' },
      present: { kind: 'False' },
      absent: { kind: 'True' },
      price: { kind: 'Null' },
    })
    expect(Object.values(rows(failure('22003')))).toEqual(
      Array.from({ length: 5 }, () => failure('22003')),
    )
  }, 120_000)
})
