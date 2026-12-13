import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, rmdir, unlink } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import type {
  HeldOutput,
  ProjectArtifact,
  ProjectBuildEvent,
  ProjectBuildState,
  ProjectOutputChanges,
} from './project-build.js'

export type ArtifactWriteResult =
  | { kind: 'written'; artifact: ProjectArtifact }
  | { kind: 'unchanged'; artifact: ProjectArtifact }
  | { kind: 'removed'; artifact: ProjectArtifact }
  | { kind: 'missing'; artifact: ProjectArtifact }

export interface ArtifactWriteUpdate {
  results: readonly ArtifactWriteResult[]
  written: number
  unchanged: number
  removed: number
  missing: number
}

export async function applyProjectBuildEvents(
  events: readonly ProjectBuildEvent[],
): Promise<ArtifactWriteUpdate> {
  const results: ArtifactWriteResult[] = []
  for (const event of events) {
    if (event.kind === 'project-diagnostics-changed') continue
    if (event.kind === 'artifact-removed') {
      results.push(await removeArtifact(event.artifact))
      continue
    }
    results.push(await writeArtifact(event.artifact))
  }
  return {
    results,
    written: count(results, 'written'),
    unchanged: count(results, 'unchanged'),
    removed: count(results, 'removed'),
    missing: count(results, 'missing'),
  }
}

export interface ProjectOutputOptions {
  baseDirectory: string
  // Where the files written are recorded, so that a later build removes only files it wrote.
  manifestPath: string
}

// Writes what the build generated and removes what it generated before and no longer does. A file
// is removed only while the manifest or the previous build records it with the content it still
// holds; one changed since stays, and is reported.
export async function syncProjectOutputs(
  events: readonly ProjectBuildEvent[],
  state: ProjectBuildState,
  options: ProjectOutputOptions,
): Promise<ProjectOutputChanges> {
  await applyProjectBuildEvents(events.filter((event) => event.kind !== 'artifact-removed'))
  const baseDirectory = resolve(options.baseDirectory)
  const local = (path: string): string => displayPath(baseDirectory, path)
  const source = (path: string): string => (isAbsolute(path) ? local(path) : path)
  const held = new Set(
    state.held.map((output) =>
      outputKey({ target: output.target, sourcePath: source(output.sourcePath) }),
    ),
  )
  const owned = new Map<string, ManifestEntry>()
  for (const artifact of Object.values(state.artifacts))
    owned.set(resolve(artifact.path), {
      path: local(artifact.path),
      source: source(artifact.sourcePath),
      target: artifact.target,
      sha256: artifact.hash,
    })
  const stale = new Map<string, string>()
  for (const entry of await readManifest(options.manifestPath)) {
    const path = resolve(baseDirectory, entry.path)
    if (owned.has(path)) continue
    if (held.has(outputKey({ target: entry.target, sourcePath: entry.source })))
      owned.set(path, entry)
    else stale.set(path, entry.sha256)
  }
  for (const event of events)
    if (event.kind === 'artifact-removed' && !owned.has(resolve(event.artifact.path)))
      stale.set(resolve(event.artifact.path), event.artifact.hash)

  const removed: string[] = []
  const kept: string[] = []
  for (const [path, hash] of [...stale].sort(([left], [right]) => compareText(left, right))) {
    const content = await existingBytes(path)
    if (content === undefined) continue
    if (createHash('sha256').update(content).digest('hex') !== hash) {
      kept.push(local(path))
      continue
    }
    await unlink(path)
    await removeEmptyDirectories(dirname(path), baseDirectory)
    removed.push(local(path))
  }
  await writeManifest(
    options.manifestPath,
    [...owned.values()].sort((left, right) => compareText(left.path, right.path)),
  )
  return { removed, kept }
}

interface ManifestEntry {
  path: string
  source: string
  target: string
  sha256: string
}

const manifestSchema = z.object({
  files: z.array(
    z.object({ path: z.string(), source: z.string(), target: z.string(), sha256: z.string() }),
  ),
})

// A manifest that cannot be read proves nothing owned, so nothing is removed on its account.
const readManifest = async (path: string): Promise<readonly ManifestEntry[]> => {
  const content = await existingBytes(path)
  if (content === undefined) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(content.toString('utf8'))
  } catch {
    return []
  }
  const manifest = manifestSchema.safeParse(parsed)
  return manifest.success ? manifest.data.files : []
}

const writeManifest = async (path: string, files: readonly ManifestEntry[]): Promise<void> => {
  if (files.length === 0) {
    await unlinkIfPresent(path)
    await removeEmptyDirectories(dirname(path), dirname(dirname(path)))
    return
  }
  const content = `${JSON.stringify({ files }, null, 2)}\n`
  if ((await existingContent(path)) !== content) await writeAtomically(path, content)
}

// The directories a removed file leaves empty, up to the project's directory, which stays.
const removeEmptyDirectories = async (directory: string, baseDirectory: string): Promise<void> => {
  let current = directory
  while (isInside(baseDirectory, current)) {
    try {
      await rmdir(current)
    } catch (error) {
      if (error instanceof Error && 'code' in error) return
      throw error
    }
    current = dirname(current)
  }
}

const outputKey = (output: HeldOutput): string => `${output.target}\u0000${output.sourcePath}`

const isInside = (root: string, path: string): boolean => {
  const local = relative(root, path)
  return local !== '' && !local.startsWith('..') && !isAbsolute(local)
}

const displayPath = (baseDirectory: string, path: string): string => {
  const local = relative(baseDirectory, path)
  const shown = local.startsWith('..') || isAbsolute(local) ? resolve(path) : local
  return sep === '/' ? shown : shown.replaceAll(sep, '/')
}

const writeArtifact = async (artifact: ProjectArtifact): Promise<ArtifactWriteResult> => {
  if ((await existingContent(artifact.path)) === artifact.content) {
    return { kind: 'unchanged', artifact }
  }
  await writeAtomically(artifact.path, artifact.content)
  return { kind: 'written', artifact }
}

const writeAtomically = async (path: string, content: string): Promise<void> => {
  const directory = dirname(path)
  await mkdir(directory, { recursive: true })
  const temporaryPath = join(directory, `.${basename(path)}.${process.pid}.${randomUUID()}.tmp`)
  try {
    const file = await open(temporaryPath, 'wx')
    try {
      await file.writeFile(content, 'utf8')
      await file.sync()
    } finally {
      await file.close()
    }
    await rename(temporaryPath, path)
  } catch (error) {
    await unlinkIfPresent(temporaryPath)
    throw error
  }
}

const removeArtifact = async (artifact: ProjectArtifact): Promise<ArtifactWriteResult> => {
  try {
    await unlink(artifact.path)
    return { kind: 'removed', artifact }
  } catch (error) {
    if (isMissing(error)) return { kind: 'missing', artifact }
    throw error
  }
}

const existingContent = async (path: string): Promise<string | undefined> => {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (isMissing(error)) return undefined
    throw error
  }
}

const existingBytes = async (path: string): Promise<Buffer | undefined> => {
  try {
    return await readFile(path)
  } catch (error) {
    if (isMissing(error)) return undefined
    throw error
  }
}

const unlinkIfPresent = async (path: string): Promise<void> => {
  try {
    await unlink(path)
  } catch (error) {
    if (!isMissing(error)) throw error
  }
}

const isMissing = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && error.code === 'ENOENT'

const count = (
  results: readonly ArtifactWriteResult[],
  kind: ArtifactWriteResult['kind'],
): number => results.filter((result) => result.kind === kind).length
const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0
