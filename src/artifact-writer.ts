import { randomUUID } from 'node:crypto'
import { constants, type Dirent } from 'node:fs'
import { lstat, mkdir, open, readdir, readFile, rename, rmdir, unlink } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  generatedHeaderLine,
  generatedLanguage,
  hasGeneratedHeader,
} from './codegen/generated-header.js'
import type {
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
  // The directories the targets write into; nothing outside them is removed.
  outputRoots: readonly string[]
}

// Writes what the build generated, then removes each regular file under an output directory that
// opens with pgsid's header for its kind, that the build did not generate and that no source held
// by an error owns, with the directories that leaves empty. A file without the header, such as one
// written by hand beside generated ones, and a symbolic link are never touched.
export async function syncProjectOutputs(
  events: readonly ProjectBuildEvent[],
  state: ProjectBuildState,
  options: ProjectOutputOptions,
): Promise<ProjectOutputChanges> {
  await applyProjectBuildEvents(events.filter((event) => event.kind !== 'artifact-removed'))
  const baseDirectory = resolve(options.baseDirectory)
  const generated = new Set(Object.keys(state.artifacts).map((path) => resolve(path)))
  const held = state.held.flatMap((output) => output.paths.map((path) => resolve(path)))
  const roots = [...new Set(options.outputRoots.map((root) => resolve(root)))].sort(compareText)
  const removed = new Set<string>()
  // Whether anything under the directory was removed.
  const sweep = async (directory: string): Promise<boolean> => {
    let swept = false
    for (const entry of await directoryEntries(directory)) {
      const path = join(directory, entry.name)
      if (held.some((root) => path === root || isInside(root, path))) continue
      if (entry.isDirectory()) {
        if (!(await sweep(path))) continue
        swept = true
        if (!roots.includes(path) && (await directoryEntries(path)).length === 0)
          await removeDirectory(path)
      } else if (entry.isFile() && !generated.has(path) && (await opensWithHeader(path))) {
        await unlinkIfPresent(path)
        removed.add(path)
        swept = true
      }
    }
    return swept
  }
  for (const root of roots) if ((await entryKind(root)) === 'directory') await sweep(root)
  return {
    removed: [...removed].sort(compareText).map((path) => displayPath(baseDirectory, path)),
  }
}

// Whether a file opens with pgsid's header for its kind, read without following a link.
const opensWithHeader = async (path: string): Promise<boolean> => {
  const language = generatedLanguage(path)
  if (!language) return false
  const expected = `${generatedHeaderLine(language)}\n`
  const buffer = Buffer.alloc(Buffer.byteLength(expected))
  let file
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  } catch (error) {
    if (isMissing(error) || isCode(error, 'ELOOP')) return false
    throw error
  }
  try {
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
    return hasGeneratedHeader(path, buffer.subarray(0, bytesRead).toString('utf8'))
  } finally {
    await file.close()
  }
}

const directoryEntries = async (directory: string): Promise<Dirent[]> => {
  try {
    return (await readdir(directory, { withFileTypes: true })).sort((left, right) =>
      compareText(left.name, right.name),
    )
  } catch (error) {
    if (isMissing(error) || isCode(error, 'ENOTDIR')) return []
    throw error
  }
}

const entryKind = async (path: string): Promise<'directory' | 'other' | undefined> => {
  try {
    return (await lstat(path)).isDirectory() ? 'directory' : 'other'
  } catch (error) {
    if (isMissing(error)) return undefined
    throw error
  }
}

// A directory another process filled again meanwhile stays.
const removeDirectory = async (path: string): Promise<void> => {
  try {
    await rmdir(path)
  } catch (error) {
    if (!isMissing(error) && !isCode(error, 'ENOTEMPTY') && !isCode(error, 'EEXIST')) throw error
  }
}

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

const unlinkIfPresent = async (path: string): Promise<void> => {
  try {
    await unlink(path)
  } catch (error) {
    if (!isMissing(error)) throw error
  }
}

const isMissing = (error: unknown): boolean => isCode(error, 'ENOENT')
const isCode = (error: unknown, code: string): boolean =>
  error instanceof Error && 'code' in error && error.code === code

const count = (
  results: readonly ArtifactWriteResult[],
  kind: ArtifactWriteResult['kind'],
): number => results.filter((result) => result.kind === kind).length
const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0
