import { expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { renderTypescriptSchemaCheckArtifacts } from '../support/declared-settings.js'
import { checkTypescriptArtifacts } from '../../src/codegen/shared/check-rust-transpile.js'
import { evaluating, malformedInput } from './check-evaluations.js'
import { madeOf, publicSystemConstructors } from './public-value-constructors.js'
it('validates SQL-coerced cursor names and defers invalid encodings without requiring live portals', async () => {
  const pg = await PGlite.create(),
    directory = await mkdtemp(join(tmpdir(), 'pgsid-refcursor-payload-'))
  try {
    await pg.exec(
      `CREATE DOMAIN cursor_value AS refcursor;CREATE DOMAIN nested_cursor_value AS cursor_value;CREATE TABLE cursor_payloads(amount nested_cursor_value,reference refcursor,expected bytea,recorded text COLLATE "C",CONSTRAINT wire CHECK(textsend(amount::text)=expected),CONSTRAINT same CHECK(amount::text COLLATE "C"=reference::text COLLATE "C"),CONSTRAINT rendered CHECK(amount::text COLLATE "C"=recorded),CONSTRAINT present CHECK(amount IS NOT NULL),CONSTRAINT absent CHECK(amount IS NULL))`,
    )
    const catalog = await snapshotCatalog(pg),
      table = catalog.tables.find((t) => t.name === 'cursor_payloads')!,
      bundle = renderTypescriptSchemaCheckArtifacts([table], catalog.domains)
    await writeFile(join(directory, 'package.json'), '{"type":"module"}\n')
    await writeFile(join(directory, 'checks.ts'), bundle.checks)
    for (const artifact of checkTypescriptArtifacts(bundle.rustFiles!)) {
      const path = join(directory, 'checks-rust', artifact.path)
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
      join(directory, 'js'),
      join(directory, 'checks.ts'),
    ]).catch(async (e: { stdout: string; stderr: string }) => {
      await cp(directory, 'artifacts/goal-checks/refcursor/public-generated', { recursive: true })
      throw new Error(e.stdout + e.stderr, { cause: e })
    })
    const module = await import(pathToFileURL(join(directory, 'js/checks.js')).href)
    const generated = evaluating(module)
    const { refcursor } = await publicSystemConstructors()
    const evaluate = (amount: unknown, reference: unknown = amount, recorded: unknown = amount) =>
      Object.fromEntries(
        generated
          .evaluatePublicCursorPayloadsChecks({
            amount: madeOf(refcursor)(amount),
            reference: madeOf(refcursor)(reference),
            recorded,
            expected: typeof amount === 'string' ? Buffer.from(amount, 'utf8') : null,
          })
          .map((c: { constraint: string; result: unknown }) => [c.constraint, c.result]),
      )
    for (const value of ['', 'alpha', 'a '.repeat(60)])
      expect(evaluate(value)).toEqual({
        wire: { ok: true, value: true },
        same: { ok: true, value: true },
        rendered: { ok: true, value: true },
        present: { ok: true, value: true },
        absent: { ok: true, value: false },
      })
    // Text beyond ASCII converts as the client and server encodings decide, neither declared here.
    const converted = {
      ok: false,
      error: expect.objectContaining({
        kind: 'database',
        waits: ['clientEncoding', 'serverEncoding'],
      }),
    }
    expect(evaluate('é😀')).toEqual({
      wire: converted,
      same: converted,
      rendered: converted,
      present: converted,
      absent: converted,
    })
    expect(evaluate('alpha', 'beta', 'beta').same).toEqual({ ok: true, value: false })
    expect(Object.values(evaluate(undefined, 'valid', 'valid'))).toEqual(
      Array.from({ length: 5 }, () => ({
        ok: false,
        error: expect.objectContaining({ kind: 'database' }),
      })),
    )
    for (const value of [123, {}])
      expect(() => evaluate(value, 'valid', 'valid')).toThrow(TypeError)
    // UTF-8, which drivers send text in, has no lone surrogate.
    for (const value of [refcursor('\ud800'), refcursor('\udc00')])
      expect(
        module.evaluatePublicCursorPayloadsChecks({
          amount: value,
          reference: refcursor('valid'),
          recorded: 'valid',
        }),
      ).toEqual(malformedInput('amount'))
    // A text is not a value.
    expect(() =>
      module.evaluatePublicCursorPayloadsChecks({
        amount: 'valid',
        reference: refcursor('valid'),
        recorded: 'valid',
      }),
    ).toThrow(TypeError)
    // Without a declared UTF8 client encoding, the session's encoding decides how a NUL is refused.
    expect(Object.values(evaluate('a\0b', 'valid', 'valid'))).toEqual(
      Array.from({ length: 5 }, () => ({
        ok: false,
        error: expect.objectContaining({ kind: 'database' }),
      })),
    )
    expect(evaluate(null)).toEqual({
      wire: { ok: true, value: null },
      same: { ok: true, value: null },
      rendered: { ok: true, value: null },
      present: { ok: true, value: false },
      absent: { ok: true, value: true },
    })
  } finally {
    await pg.close()
    await rm(directory, { recursive: true, force: true })
  }
}, 300_000)
