import { randomUUID } from 'node:crypto'
import { constants, type Dirent } from 'node:fs'
import { lstat, mkdir, open, readdir, readFile, rename, rmdir, unlink } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  type GeneratedLanguage,
  generatedHeaderLine,
  generatedLanguage,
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

// Writes the files the events add or change, then removes the ones they remove.
export async function applyProjectBuildEvents(
  events: readonly ProjectBuildEvent[],
): Promise<ArtifactWriteUpdate> {
  const results: ArtifactWriteResult[] = [...(await writeArtifacts(writtenBy(events)))]
  for (const event of events)
    if (event.kind === 'artifact-removed') results.push(await removeArtifact(event.artifact))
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
// opens with pgsid's header for its kind and that the build did not generate, with the directories
// that leaves empty; it lists those files, then those directories, each after the ones in it, ending
// with a slash. A file without the header, such as one written by hand beside generated ones,
// and a symbolic link are never touched. A build an error blocked writes and removes nothing.
//
// A process that dies while writing leaves the outputs as the writes left them: before the renames,
// unchanged beside its temporary files; among them, some files new and others old. The next build
// that is written repairs that, since it compares every file it generates with the disk, and its
// sweep removes the temporary files of a process that no longer runs. Those are not outputs, so
// `removed` does not list them.
export async function syncProjectOutputs(
  events: readonly ProjectBuildEvent[],
  state: ProjectBuildState,
  options: ProjectOutputOptions,
): Promise<ProjectOutputChanges> {
  if (state.blocked) return { removed: [] }
  await writeArtifacts(writtenBy(events))
  const baseDirectory = resolve(options.baseDirectory)
  const generated = new Set(Object.keys(state.artifacts).map((path) => resolve(path)))
  const roots = [...new Set(options.outputRoots.map((root) => resolve(root)))].sort(compareText)
  const removed = new Set<string>()
  // In the order they were removed, so each comes after the directories in it.
  const emptied: string[] = []
  // Whether anything under the directory was removed.
  const sweep = async (directory: string): Promise<boolean> => {
    let swept = false
    for (const entry of await directoryEntries(directory)) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) {
        const before = removed.size
        if (!(await sweep(path))) continue
        swept = true
        if (
          !roots.includes(path) &&
          (await directoryEntries(path)).length === 0 &&
          (await removeDirectory(path)) &&
          // A directory that held only abandoned temporary files held no output either.
          removed.size > before
        )
          emptied.push(path)
      } else if (entry.isFile() && !generated.has(path) && (await opensWithHeader(path))) {
        await unlinkIfPresent(path)
        removed.add(path)
        swept = true
      } else if (entry.isFile() && (await isAbandonedTemporary(path))) {
        await unlinkIfPresent(path)
        swept = true
      }
    }
    return swept
  }
  for (const root of roots) if ((await entryKind(root)) === 'directory') await sweep(root)
  return {
    removed: [
      ...[...removed].sort(compareText).map((path) => displayPath(baseDirectory, path)),
      ...emptied.map((path) => `${displayPath(baseDirectory, path)}/`),
    ],
  }
}

// Whether a file opens with pgsid's header for its kind, read without following a link. The kind
// is that of the file the path names, or the one given for a temporary file.
const opensWithHeader = async (
  path: string,
  language: GeneratedLanguage | undefined = generatedLanguage(path),
): Promise<boolean> => {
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
    return buffer.subarray(0, bytesRead).toString('utf8') === expected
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

// A directory another process filled again meanwhile stays. Whether this call removed it.
const removeDirectory = async (path: string): Promise<boolean> => {
  try {
    await rmdir(path)
    return true
  } catch (error) {
    if (!isMissing(error) && !isCode(error, 'ENOTEMPTY') && !isCode(error, 'EEXIST')) throw error
    return false
  }
}

const displayPath = (baseDirectory: string, path: string): string => {
  const local = relative(baseDirectory, path)
  const shown = local.startsWith('..') || isAbsolute(local) ? resolve(path) : local
  return sep === '/' ? shown : shown.replaceAll(sep, '/')
}

const writtenBy = (events: readonly ProjectBuildEvent[]): ProjectArtifact[] =>
  events.flatMap((event) =>
    event.kind === 'artifact-added' || event.kind === 'artifact-changed' ? [event.artifact] : [],
  )

// Each file whose content differs from what it holds is written to a temporary file beside it, and
// all are renamed into place only once every one is written; a write that fails removes what the
// others wrote and the directories made for them, so the outputs stay as they were. The directories
// the renames went into, and those holding a directory it made, are synced before it returns, so
// the files it reports written stay so through a crash. A crash before that point leaves
// temporary files behind, and one among the renames some files new and others old.
const writeArtifacts = async (
  artifacts: readonly ProjectArtifact[],
): Promise<ArtifactWriteResult[]> => {
  const results: ArtifactWriteResult[] = []
  const staged: { path: string; temporaryPath: string }[] = []
  const made: string[] = []
  try {
    for (const artifact of artifacts) {
      if ((await existingContent(artifact.path)) === artifact.content) {
        results.push({ kind: 'unchanged', artifact })
        continue
      }
      made.push(...(await makeDirectory(dirname(artifact.path))))
      staged.push({
        path: artifact.path,
        temporaryPath: await writeTemporary(artifact.path, artifact.content),
      })
      results.push({ kind: 'written', artifact })
    }
  } catch (error) {
    for (const { temporaryPath } of staged) await unlinkIfPresent(temporaryPath)
    for (const directory of made.sort((left, right) => right.length - left.length))
      await removeDirectory(directory)
    throw error
  }
  for (const [index, { path, temporaryPath }] of staged.entries()) {
    try {
      await rename(temporaryPath, path)
    } catch (error) {
      for (const rest of staged.slice(index)) await unlinkIfPresent(rest.temporaryPath)
      throw error
    }
  }
  const changed = new Set([
    ...staged.map(({ path }) => dirname(path)),
    ...made.map((directory) => dirname(directory)),
  ])
  for (const directory of [...changed].sort(compareText)) await syncDirectory(directory)
  return results
}

// A directory cannot be opened for fsync on Windows, so there the renames are as durable as the
// filesystem makes them. Elsewhere a directory opened read-only can be synced, and the failures
// expected leave it as the filesystem keeps it: ENOENT, a directory another process removed since,
// with what was renamed into it; EACCES, one this user may write into but not read; EINVAL, a
// filesystem that cannot sync a directory. EISDIR and EPERM come only from opening a directory to
// write, which this does not, so they propagate like any other error.
const syncDirectory = async (directory: string): Promise<void> => {
  if (process.platform === 'win32') return
  let handle
  try {
    handle = await open(directory, constants.O_RDONLY)
  } catch (error) {
    if (isMissing(error) || isCode(error, 'EACCES')) return
    throw error
  }
  try {
    await handle.sync()
  } catch (error) {
    if (!isCode(error, 'EINVAL')) throw error
  } finally {
    await handle.close()
  }
}

// The directories made, the deepest last.
const makeDirectory = async (directory: string): Promise<string[]> => {
  const first = await mkdir(directory, { recursive: true })
  if (first === undefined) return []
  const made = [directory]
  for (let path = directory; path !== first; path = dirname(path)) made.push(dirname(path))
  return made.reverse()
}

// The name of the file a process stages a target's new content in before renaming it into place.
const temporaryName = (target: string, pid: number, id: string): string =>
  `.${target}.${pid}.${id}.tmp`

// process.kill takes a 32-bit signed pid and throws on anything larger.
const MAX_PID = 2 ** 31 - 1

const temporaryShape =
  /^\.(?<target>.+)\.(?<pid>[0-9]+)\.(?<id>[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.tmp$/u

// The kind of a temporary file's target and the process that staged it, only for a name
// temporaryName gives: a pid written with a leading zero, or too large to be one, is no such name.
const parseTemporaryName = (
  name: string,
): { language: GeneratedLanguage; pid: number } | undefined => {
  const groups = temporaryShape.exec(name)?.groups
  if (!groups?.target || !groups.pid || !groups.id) return undefined
  const pid = Number(groups.pid)
  const language = generatedLanguage(groups.target)
  if (pid < 1 || pid > MAX_PID || !language) return undefined
  if (temporaryName(groups.target, pid, groups.id) !== name) return undefined
  return { language, pid }
}

// A temporary file a pgsid process staged and never renamed, because it died: its name is one
// temporaryName gives, it opens with the header for its target's kind, and its process runs no
// longer. A pid reused by a later process keeps the file until that one exits.
const isAbandonedTemporary = async (path: string): Promise<boolean> => {
  const parsed = parseTemporaryName(basename(path))
  if (!parsed || isRunning(parsed.pid)) return false
  return opensWithHeader(path, parsed.language)
}

// Signal 0 checks that the process exists without signalling it: ESRCH says none does, and EPERM
// that one does under another user.
const isRunning = (pid: number): boolean => {
  if (pid === process.pid) return true
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (isCode(error, 'ESRCH')) return false
    if (isCode(error, 'EPERM')) return true
    throw error
  }
}

const writeTemporary = async (path: string, content: string): Promise<string> => {
  const temporaryPath = join(
    dirname(path),
    temporaryName(basename(path), process.pid, randomUUID()),
  )
  try {
    const file = await open(temporaryPath, 'wx')
    try {
      await file.writeFile(content, 'utf8')
      await file.sync()
    } finally {
      await file.close()
    }
    return temporaryPath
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
