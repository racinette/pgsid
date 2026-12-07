import { PGlite } from '@electric-sql/pglite'
import { expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { renderTypescriptSchemaCheckArtifacts } from '../../src/codegen/typescript/sql/catalog-checks.js'
import { checkTypescriptArtifacts } from '../../src/codegen/shared/check-rust-transpile.js'
import type { CheckResult } from '../support/check-server-results.js'
import { evaluating } from './check-evaluations.js'

type Evaluation = {
  constraint: string
  result: CheckResult
}

const schema = `CREATE TABLE wide_ints(s int2,i int4,b int8,
  CONSTRAINT s_check CHECK(s>0),
  CONSTRAINT i_check CHECK(i>0),
  CONSTRAINT b_check CHECK(b>0));`

// node-postgres sends a number or bigint parameter as its decimal text, which the server's integer
// input reads.
it('fails a TypeScript integer outside its width with the server integer input error', async () => {
  const pg = await PGlite.create(),
    root = await mkdtemp(join(tmpdir(), 'pgsid-check-wide-ints-'))
  try {
    await pg.exec(schema)
    const catalog = await snapshotCatalog(pg)
    const ts = renderTypescriptSchemaCheckArtifacts(
      catalog.tables.filter((table) => table.name === 'wide_ints'),
      [],
      [],
      { executionContext: { defaultCollation: 'C', serverEncoding: 'UTF8' } },
    )
    await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
    await symlink(resolve('node_modules'), join(root, 'node_modules'), 'dir')
    await writeFile(join(root, 'checks.ts'), ts.checks)
    for (const artifact of checkTypescriptArtifacts(ts.rustFiles!)) {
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
    ]).catch((e: { stdout: string; stderr: string }) => {
      throw Error(e.stdout + e.stderr)
    })
    const generated = evaluating(await import(pathToFileURL(join(root, 'js/checks.js')).href))
    const local: Record<string, unknown> = {},
      server: Record<string, unknown> = {}
    for (const [column, values] of [
      ['s', [-32769, 32768, 32767]],
      ['i', [-2147483649, 2147483648, 2147483647]],
      ['b', [-(2n ** 63n) - 1n, 2n ** 63n, 2n ** 63n - 1n]],
    ] as const)
      for (const value of values) {
        const check = (
          generated.evaluatePublicWideIntsChecks({ [column]: value }) as Evaluation[]
        ).find((item) => item.constraint === column + '_check')!
        local[column + ' ' + value] =
          !check.result.ok && check.result.error.kind === 'sql'
            ? check.result.error.code + ' ' + check.result.error.message
            : check.result
        server[column + ' ' + value] = await pg
          .query(`INSERT INTO wide_ints(${column}) VALUES ($1)`, [value])
          .then(
            () => ({ ok: true, value: true }),
            (error: { code: string; message: string }) => error.code + ' ' + error.message,
          )
      }
    expect(local).toEqual(server)
    expect(Object.values(local).filter((result) => typeof result === 'string')).toHaveLength(6)
  } finally {
    await pg.close()
    await rm(root, { recursive: true, force: true })
  }
}, 300_000)
