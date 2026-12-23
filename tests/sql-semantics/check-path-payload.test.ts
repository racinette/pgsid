import { PGlite } from '@electric-sql/pglite'
import { expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { renderTypescriptSchemaCheckArtifacts } from '../support/declared-settings.js'
import { checkTypescriptArtifacts } from '../../src/codegen/shared/check-rust-transpile.js'
import { internalCheckRows } from '../support/check-entries.js'
import type { CheckResult } from '../support/check-server-results.js'
import { evaluating } from './check-evaluations.js'
import { publicValueConstructors } from './public-value-constructors.js'

it('validates SQL-coerced path point lists, partial states and binary precision through the public TypeScript API', async () => {
  const pg = await PGlite.create(),
    root = await mkdtemp(join(tmpdir(), 'pgsid-path-payload-'))
  try {
    await pg.exec(`CREATE TABLE path_payloads(route path,reference path,expected bytea,
      CONSTRAINT wire CHECK(path_send(route)=expected), CONSTRAINT cardinality CHECK(route=reference),
      CONSTRAINT present CHECK(route IS NOT NULL), CONSTRAINT absent CHECK(route IS NULL))`)
    const catalog = await snapshotCatalog(pg),
      table = catalog.tables.find((t) => t.name === 'path_payloads')!,
      bundle = renderTypescriptSchemaCheckArtifacts([table])
    await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
    await writeFile(join(root, 'checks.ts'), bundle.checks)
    for (const artifact of checkTypescriptArtifacts(bundle.rustFiles!)) {
      const path = join(root, 'checks-rust', artifact.path)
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
      join(root, 'js'),
      join(root, 'checks.ts'),
    ]).catch((caught: { stdout: string; stderr: string }) => {
      throw new Error(caught.stdout + caught.stderr, { cause: caught })
    })
    const module = await import(pathToFileURL(join(root, 'js/checks.js')).href)
    const generated = evaluating(module)
    const runtime = await import(pathToFileURL(join(root, 'js/checks-rust/checks.js')).href)
    const internal = internalCheckRows(bundle.checks, runtime)
    const { path } = await publicValueConstructors()
    const value = path('[(0,0),(3,4)]')
    const wire = (
      await pg.query<{ wire: Uint8Array }>("SELECT path_send('[(0,0),(3,4)]'::path) wire")
    ).rows[0]!.wire
    type Result = CheckResult
    const evaluate = (route: unknown, reference: unknown = value): Record<string, Result> =>
      Object.fromEntries(
        generated
          .evaluatePublicPathPayloadsChecks({ route, reference, expected: wire })
          .map((check: { constraint: string; result: Result }) => [check.constraint, check.result]),
      )
    const known = {
      wire: { ok: true, value: true },
      cardinality: { ok: true, value: true },
      present: { ok: true, value: true },
      absent: { ok: true, value: false },
    }
    expect(evaluate(value)).toEqual(known)
    expect(
      // Coordinates below the normal doubles are read back to their bits.
      evaluate(value, path('((4.9e-322,4.9e-322),(4.94e-322,4.94e-322))')),
    ).toEqual(known)
    expect(Object.values(evaluate(undefined))).toEqual(
      Array.from({ length: 4 }, () => ({
        ok: false,
        error: expect.objectContaining({ kind: 'database' }),
      })),
    )
    const payloadPoints = [
      { x: 0n, y: 0n, wireKnown: true },
      { x: 0x4008000000000000n, y: 0x4010000000000000n, wireKnown: true },
    ]
    for (const bad of [
      '[(0,0),(3,4)]',
      // The parts of a path are none without its constructor.
      { closed: false, points: [{ x: 0, y: 0 }] },
      { closed: false, points: [] },
      { kind: 'Value', value: { closed: false, points: payloadPoints } },
      { kind: 'Value', value: { closed: false, points: [] } },
      { kind: 'Value', value: { closed: 'false', points: payloadPoints } },
      { kind: 'Value', value: { closed: false, points: [null] } },
      { kind: 'Value', value: { closed: false, points: [{ x: 0, y: 0n }] } },
      { kind: 'Value', value: { closed: false, points: [{ x: 9223372036854775808n, y: 0n }] } },
      { kind: 'Value', value: { closed: false, points: [{ x: 0n, y: 0n, wireKnown: 'false' }] } },
      { kind: 'Unknown' },
      { kind: 'Null' },
      { kind: 'Error', value: { state: parseInt('22012', 36) } },
    ])
      expect(() => evaluate(bad)).toThrow(TypeError)
    expect(evaluate(null)).toEqual({
      wire: { ok: true, value: null },
      cardinality: { ok: true, value: null },
      present: { ok: true, value: false },
      absent: { ok: true, value: true },
    })
    expect(evaluate(path('[(0,0)]')).cardinality).toEqual({
      ok: true,
      value: false,
    })
    // States no public value expresses go to the evaluator entries directly: points whose wire
    // bits are unknown keep every result but the wire comparison, and an unknown or failed operand
    // leaves or fails every check that reads it.
    const internalValue = runtime.makePathValue({ closed: false, points: payloadPoints })
    const rows = (route: unknown, reference: unknown = internalValue) =>
      internal('public.path_payloads', {
        route,
        reference,
        expected: runtime.makeByteaValue(Buffer.from(wire).toString('hex')),
      })
    const internalKnown = {
      wire: { kind: 'True' },
      cardinality: { kind: 'True' },
      present: { kind: 'True' },
      absent: { kind: 'False' },
    }
    expect(rows(internalValue)).toEqual(internalKnown)
    expect(
      rows(
        runtime.makePathValue({
          closed: false,
          points: payloadPoints.map((p) => ({ ...p, wireKnown: false })),
        }),
      ),
    ).toEqual({ ...internalKnown, wire: { kind: 'Unknown' } })
    expect(Object.values(rows({ kind: 'Unknown' }))).toEqual(
      Array.from({ length: 4 }, () => ({ kind: 'Unknown' })),
    )
    expect(rows({ kind: 'Null' })).toEqual({
      wire: { kind: 'Null' },
      cardinality: { kind: 'Null' },
      present: { kind: 'False' },
      absent: { kind: 'True' },
    })
    const failed = { kind: 'Error', value: { state: parseInt('22012', 36) } }
    expect(Object.values(rows(failed))).toEqual(Array.from({ length: 4 }, () => failed))
    expect(runtime.makePathValue({ closed: false, points: [] }).kind).not.toBe('Value')
    expect(payloadPoints[1]!.x).toBe(0x4008000000000000n)
  } finally {
    await pg.close()
    await rm(root, { recursive: true, force: true })
  }
}, 300_000)
