import { execFile } from 'node:child_process'
import { cp, mkdtemp, readdir, readFile, rm, stat, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import {
  freshDatabaseArchive,
  freshDatabaseKey,
  freshDatabaseOriginFile,
  type FreshDatabaseOrigin,
} from '../../src/postgres/fresh-database.js'
import { placeGoRuntimeIn } from '../support/go-module.js'

const run = promisify(execFile)
const repository = fileURLToPath(new URL('../../', import.meta.url))
const fixtureRoot = join(repository, 'tests/fixtures/codegen')

// The bundle resolves assets beside itself rather than beside its sources, so a file the
// bundle lacks fails only here, never in a suite that imports the sources. The prebuilt databases
// and built-in catalogs are checked by name, since the command runs without them where they are
// missing.
it('generates the codegen project golden from the built command', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-built-cli-'))
  try {
    await symlink(join(repository, 'node_modules'), join(root, 'node_modules'))
    await run('node', ['node_modules/tsup/dist/cli-default.js', '--out-dir', join(root, 'dist')], {
      cwd: repository,
    })
    expect((await readdir(join(root, 'dist'))).filter((name) => name.endsWith('.map'))).toEqual([])
    // The go tool builds every package under a module's directory, node_modules included, but
    // skips a directory whose name begins with "_", so the Go runtime files sit only in `_go`.
    const goFiles = (await walk(join(root, 'dist')))
      .map((path) => relative(join(root, 'dist'), path).split(sep).join('/'))
      .filter((path) => path.endsWith('.go'))
    expect(goFiles).not.toEqual([])
    expect(goFiles.filter((path) => !path.startsWith('_go/'))).toEqual([])
    // The translated evaluator's text in TypeScript and in Go is what the runtime packages are
    // written from; a generator names its declarations and writes none of them.
    expect(
      (await readdir(join(root, 'dist/check-evaluation'))).filter((name) =>
        name.endsWith('.txt.gz'),
      ),
    ).toEqual(['rust.txt.gz'])
    const bundled = await readdir(join(root, 'dist/fresh-database'))
    expect(bundled.sort()).toEqual(
      (await readdir(join(repository, 'src/codegen/go/assets/fresh-database'))).sort(),
    )
    expect(bundled.filter((name) => name.startsWith('builtin-catalog-'))).not.toEqual([])
    const origin = JSON.parse(
      await readFile(join(root, 'dist/fresh-database', freshDatabaseOriginFile), 'utf8'),
    ) as FreshDatabaseOrigin
    expect(origin).toEqual({ ...freshDatabaseKey(), postgres: expect.any(String) })
    expect(
      (await stat(join(root, 'dist/fresh-database', freshDatabaseArchive))).size,
    ).toBeGreaterThan(0)
    await cp(join(fixtureRoot, 'project'), join(root, 'project'), { recursive: true })
    await placeGoRuntimeIn(join(root, 'project'))
    const { stdout } = await run('node', [join(root, 'dist/bin.js'), 'generate'], {
      cwd: join(root, 'project'),
    }).catch((error: { stdout: string; stderr: string }) => {
      throw new Error(error.stdout + error.stderr, { cause: error })
    })
    expect(stdout).toContain('check passed')
    expect(await fileTree(join(root, 'project/generated'))).toEqual(
      await fileTree(join(fixtureRoot, 'expected')),
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 600_000)

const fileTree = async (root: string): Promise<Record<string, string>> => {
  const files = await walk(root)
  return Object.fromEntries(
    await Promise.all(
      files.map(async (path) => [
        relative(root, path).split(sep).join('/'),
        await readFile(path, 'utf8'),
      ]),
    ),
  )
}

const walk = async (root: string): Promise<string[]> => {
  const entries = await readdir(root, { withFileTypes: true })
  const nested = await Promise.all(
    entries.map((entry) => {
      const path = join(root, entry.name)
      return entry.isDirectory() ? walk(path) : Promise.resolve([path])
    }),
  )
  return nested.flat().sort()
}
