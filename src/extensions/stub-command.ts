import { access, mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { findConfigPath, loadConfig } from '../config/loader.js'
import { extensionNameProblem } from './extension-name.js'
import { ExtensionNotInstalledError, writeExtensionStub } from './stub-writer.js'

export interface StubCommandOptions {
  readonly name: string
  /** The URL of a database that has the extension. */
  readonly from: string
  readonly force: boolean
  readonly cwd: string
}

/** A stub that is not written, with what the user can do about it. */
export class StubCommandError extends Error {}

/** Writes the stub of an extension from a database that has it, and says where. */
export async function runStubCommand(options: StubCommandOptions): Promise<string> {
  const { name, from, cwd } = options
  const problem = extensionNameProblem(name)
  if (problem !== null) throw new StubCommandError(problem)
  if (!/^postgres(?:ql)?:\/\//u.test(from) || !URL.canParse(from))
    throw new StubCommandError('--from takes the URL of a database, postgres://user@host/database')
  const path = `stubs/${name}.sql`
  const target = resolve(cwd, path)
  const taken = `${path} is there already, and may hold changes made by hand; --force replaces it`
  if (!options.force && (await exists(target))) throw new StubCommandError(taken)
  const text = await readStub(name, from)
  await mkdir(dirname(target), { recursive: true })
  try {
    await writeFile(target, text, { flag: options.force ? 'w' : 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new StubCommandError(taken)
    throw error
  }
  const written = `pgsid: wrote ${path}\n`
  if (configured(name, cwd) === target) return written
  const entry = /^\w+$/u.test(name) ? name : JSON.stringify(name)
  return `${written}To use it, add to the configuration:\nstubs:\n  extensions:\n    ${entry}: ${path}\n`
}

// The file the configuration names for the extension. One that is not there or not valid names none, which is for the
// build to tell.
const configured = (name: string, cwd: string): string | null => {
  try {
    const configPath = findConfigPath(cwd)
    const { extensions } = loadConfig({ configPath }).stubs
    return Object.hasOwn(extensions, name) ? resolve(dirname(configPath), extensions[name]!) : null
  } catch {
    return null
  }
}

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  )

const readStub = async (name: string, from: string): Promise<string> => {
  // Only this command speaks to a server, so nothing else loads the driver.
  const { default: pg } = await import('pg')
  const client = new pg.Client({ connectionString: from })
  // An error between two queries is met again by the next one.
  client.on('error', () => undefined)
  try {
    await client.connect()
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    return await writeExtensionStub(
      async <Row>(sql: string, parameters?: readonly unknown[]) =>
        (await client.query(sql, parameters && [...parameters])).rows as Row[],
      name,
    )
  } catch (error) {
    if (error instanceof ExtensionNotInstalledError) throw new StubCommandError(error.message)
    // A driver's message may quote what it was given. An AggregateError of the addresses tried has
    // none of its own.
    const { message, code } = error as { message?: string; code?: string }
    throw new StubCommandError(
      `The database could not be read: ${withoutPassword(message || code || String(error), from)}`,
    )
  } finally {
    await client.end().catch(() => undefined)
  }
}

const withoutPassword = (text: string, from: string): string => {
  const url = new URL(from)
  const written = [url.password, url.searchParams.get('password') ?? '']
  const secrets = written.flatMap((password) => [password, decoded(password)])
  return [from, ...secrets]
    .filter((secret) => secret !== '')
    .reduce((masked, secret) => masked.replaceAll(secret, '***'), text)
}

const decoded = (text: string): string => {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

/** An argument as a message may repeat it: a URL without its password. */
export const argumentWithoutPassword = (argument: string): string =>
  argument.replace(/(:\/\/[^:@/\s]*):.*@/u, '$1:***@').replace(/(password=)[^&\s]*/giu, '$1***')
