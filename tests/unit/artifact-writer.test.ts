import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { applyProjectBuildEvents, syncProjectOutputs } from '../../src/artifact-writer.js'
import {
  EMPTY_PROJECT_BUILD_STATE,
  type ProjectArtifact,
  type ProjectBuildEvent,
} from '../../src/project-build.js'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

const artifact = (path: string, content: string): ProjectArtifact => ({
  path,
  sourcePath: 'queries/example.sql',
  target: 'typescript',
  kind: 'types',
  content,
  hash: content,
})

describe('applyProjectBuildEvents', () => {
  it('writes atomically, skips equal content, and removes generated artifacts', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-artifact-writer-'))
    roots.push(root)
    const path = join(root, 'generated/nested/example.ts')
    const first = artifact(path, 'export type Value = string\n')
    const second = artifact(path, 'export type Value = number\n')

    const added = await applyProjectBuildEvents([{ kind: 'artifact-added', artifact: first }])
    expect(added).toMatchObject({ written: 1, unchanged: 0, removed: 0, missing: 0 })
    await expect(readFile(path, 'utf8')).resolves.toBe(first.content)
    expect(
      (await readdir(join(root, 'generated/nested'))).filter((name) => name.endsWith('.tmp')),
    ).toEqual([])

    const before = await stat(path)
    const unchanged = await applyProjectBuildEvents([
      { kind: 'artifact-changed', previous: first, artifact: first },
    ])
    expect(unchanged).toMatchObject({ written: 0, unchanged: 1 })
    expect((await stat(path)).mtimeMs).toBe(before.mtimeMs)

    const changed = await applyProjectBuildEvents([
      { kind: 'artifact-changed', previous: first, artifact: second },
    ])
    expect(changed).toMatchObject({ written: 1, unchanged: 0 })
    await expect(readFile(path, 'utf8')).resolves.toBe(second.content)

    const removed = await applyProjectBuildEvents([{ kind: 'artifact-removed', artifact: second }])
    expect(removed).toMatchObject({ removed: 1, missing: 0 })
    await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })

    const missing = await applyProjectBuildEvents([{ kind: 'artifact-removed', artifact: second }])
    expect(missing).toMatchObject({ removed: 0, missing: 1 })
  })

  it('ignores diagnostic events and replaces unrelated disk content', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-artifact-writer-'))
    roots.push(root)
    const path = join(root, 'generated.ts')
    const generated = artifact(path, 'generated\n')
    await writeFile(path, 'stale\n')
    const events: ProjectBuildEvent[] = [
      {
        kind: 'project-diagnostics-changed',
        previous: [],
        diagnostics: [],
      },
      { kind: 'artifact-added', artifact: generated },
    ]

    const update = await applyProjectBuildEvents(events)
    expect(update.results.map((result) => result.kind)).toEqual(['written'])
    await expect(readFile(path, 'utf8')).resolves.toBe('generated\n')
  })
})

describe('syncProjectOutputs', () => {
  const sha256 = (content: string): string => createHash('sha256').update(content).digest('hex')
  const entry = (path: string, content: string, source = 'queries/old.sql') => ({
    path,
    source,
    target: 'typescript',
    sha256: sha256(content),
  })

  it('removes only listed files it wrote, unless their source is held', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-artifact-writer-'))
    roots.push(root)
    const manifestPath = join(root, '.pgsid/pgsid.yaml.outputs.json')
    await mkdir(join(root, '.pgsid'))
    await mkdir(join(root, 'gen/old'), { recursive: true })
    await Promise.all([
      writeFile(join(root, 'gen/old/a.ts'), 'a\n'),
      writeFile(join(root, 'gen/old/held.ts'), 'held\n'),
      writeFile(join(root, 'gen/mine.ts'), 'mine\n'),
      writeFile(
        manifestPath,
        JSON.stringify({
          files: [
            entry('gen/old/a.ts', 'a\n'),
            entry('gen/old/held.ts', 'held\n', 'queries/broken.sql'),
            entry('gen/gone.ts', 'gone\n'),
          ],
        }),
      ),
    ])
    const current = {
      path: join(root, 'gen/new.ts'),
      sourcePath: 'queries/new.sql',
      target: 'typescript',
      kind: 'types',
      content: 'new\n',
      hash: sha256('new\n'),
    }

    const changes = await syncProjectOutputs(
      [{ kind: 'artifact-added', artifact: current }],
      {
        ...EMPTY_PROJECT_BUILD_STATE,
        artifacts: { [current.path]: current },
        held: [{ target: 'typescript', sourcePath: 'queries/broken.sql' }],
      },
      { baseDirectory: root, manifestPath },
    )

    expect(changes).toEqual({ removed: ['gen/old/a.ts'], kept: [] })
    expect((await readdir(join(root, 'gen'), { recursive: true })).sort()).toEqual([
      'mine.ts',
      'new.ts',
      'old',
      'old/held.ts',
    ])
    expect(JSON.parse(await readFile(manifestPath, 'utf8'))).toEqual({
      files: [
        entry('gen/new.ts', 'new\n', 'queries/new.sql'),
        entry('gen/old/held.ts', 'held\n', 'queries/broken.sql'),
      ],
    })
  })

  it('removes nothing on account of a manifest it cannot read, and drops it when empty', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-artifact-writer-'))
    roots.push(root)
    const manifestPath = join(root, '.pgsid/pgsid.yaml.outputs.json')
    await mkdir(join(root, '.pgsid'))
    await writeFile(join(root, 'a.ts'), 'a\n')
    await writeFile(manifestPath, '{"files": [{"path": "a.ts"')

    const options = { baseDirectory: root, manifestPath }
    expect(await syncProjectOutputs([], EMPTY_PROJECT_BUILD_STATE, options)).toEqual({
      removed: [],
      kept: [],
    })
    await expect(readFile(join(root, 'a.ts'), 'utf8')).resolves.toBe('a\n')
    expect(await readdir(root)).toEqual(['a.ts'])
  })
})
