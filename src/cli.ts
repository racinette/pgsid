import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { lineColumn, locateProjectDiagnostic, type ByteRange } from './diagnostic-location.js'
import {
  projectDiagnosticSeverity,
  type ProjectBuildState,
  type ProjectBuildUpdate,
  type ProjectDiagnostic,
} from './project-build.js'
import {
  buildProject,
  ProjectSchemaError,
  watchProject,
  type ProjectRuntime,
  type WatchProjectOptions,
} from './project-runtime.js'
import {
  argumentWithoutPassword,
  runStubCommand,
  type StubCommandOptions,
} from './extensions/stub-command.js'

export interface CliEnvironment {
  cwd?: string
  writeOutput?: (content: string) => void
  writeError?: (content: string) => void
  build?: typeof buildProject
  watch?: (options: WatchProjectOptions) => Promise<ProjectRuntime>
  waitForShutdown?: () => Promise<void>
  stub?: (options: StubCommandOptions) => Promise<string>
}

interface CliArguments {
  command: 'generate' | 'check' | 'watch' | 'stub'
  /** What the stub command is given. */
  stub?: { name: string; from: string; force: boolean }
  configPath?: string
  strict: boolean
  help: boolean
  version: boolean
}

class CliUsageError extends Error {}

const usage = `Usage: pgsid [generate|check|watch] [options]
       pgsid stub EXTENSION --from URL [--force]

Commands:
  generate          Build once, write the generated code and remove what it
                    no longer generates (default)
  check             Build once and report, writing nothing
  watch             Generate, and again whenever an input changes
  stub              Write stubs/EXTENSION.sql, which stands for an extension
                    pgsid does not have, from a database that has it

Options:
  -c, --config PATH Use a specific pgsid.yaml file
  --strict          Treat analysis warnings as errors
  --from URL        Read the stub from this database, changing nothing in it
  --force           Replace a stub that is there already
  -h, --help        Show this help
  -v, --version     Show the version
`

export async function runCli(
  argv: readonly string[],
  environment: CliEnvironment = {},
): Promise<number> {
  const writeOutput = environment.writeOutput ?? ((content) => process.stdout.write(content))
  const writeError = environment.writeError ?? ((content) => process.stderr.write(content))
  let args: CliArguments
  try {
    args = parseArguments(argv, environment.cwd ?? process.cwd())
  } catch (error) {
    writeError(`${errorMessage(error)}\n\n${usage}`)
    return 2
  }
  if (args.help) {
    writeOutput(usage)
    return 0
  }
  if (args.version) {
    writeOutput(`pgsid ${await packageVersion()}\n`)
    return 0
  }
  if (args.stub) {
    try {
      const run = environment.stub ?? runStubCommand
      writeOutput(await run({ ...args.stub, cwd: environment.cwd ?? process.cwd() }))
      return 0
    } catch (error) {
      writeError(`pgsid: ${errorMessage(error)}\n`)
      return 1
    }
  }
  const writes = args.command !== 'check'
  // Diagnostics go to standard output, also those of a migration that stops the build; a failure
  // the build reports no diagnostic for goes to standard error.
  const report = (error: unknown): void =>
    error instanceof ProjectSchemaError
      ? writeOutput(formatSchemaFailure(error, writes))
      : writeError(`pgsid: ${errorMessage(error)}\n`)

  const runtimeOptions = {
    ...(args.configPath
      ? { configPath: args.configPath }
      : { baseDirectory: environment.cwd ?? process.cwd() }),
    strict: args.strict,
  }
  let reportedError: unknown
  try {
    if (args.command !== 'watch') {
      const update = await (environment.build ?? buildProject)(
        args.command === 'check' ? { ...runtimeOptions, write: false } : runtimeOptions,
      )
      writeOutput(formatUpdate(update, args.strict, writes))
      return hasErrors(update, args.strict) ? 1 : 0
    }

    let failed = false
    const runtime = await (environment.watch ?? watchProject)({
      ...runtimeOptions,
      onUpdate: (update) => {
        failed = hasErrors(update, args.strict)
        writeOutput(formatUpdate(update, args.strict, writes))
      },
      onError: (error) => {
        failed = true
        reportedError = error
        report(error)
      },
    })
    try {
      await (environment.waitForShutdown ?? waitForShutdown)()
    } finally {
      await runtime.close()
    }
    return failed ? 1 : 0
  } catch (error) {
    if (error !== reportedError) report(error)
    return 1
  }
}

const parseArguments = (argv: readonly string[], cwd: string): CliArguments => {
  let command: CliArguments['command'] = 'generate'
  let commandSeen = false
  let configPath: string | undefined
  let strict = false
  let help = false
  let version = false
  let extension: string | undefined
  let from: string | undefined
  let force = false

  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]!
    if (command === 'stub' && extension === undefined && !argument.startsWith('-')) {
      extension = argument
    } else if (
      argument === 'generate' ||
      argument === 'check' ||
      argument === 'watch' ||
      argument === 'stub'
    ) {
      if (commandSeen) throw new CliUsageError(`Unexpected command ${JSON.stringify(argument)}`)
      command = argument
      commandSeen = true
    } else if (argument === '-h' || argument === '--help') {
      help = true
    } else if (argument === '-v' || argument === '--version') {
      version = true
    } else if (argument === '--strict') {
      strict = true
    } else if (argument === '-c' || argument === '--config') {
      const value = argv[++index]
      if (!value || value.startsWith('-')) {
        throw new CliUsageError(`${argument} requires a path`)
      }
      if (configPath) throw new CliUsageError('The config path was specified more than once')
      configPath = resolve(cwd, value)
    } else if (argument.startsWith('--config=')) {
      const value = argument.slice('--config='.length)
      if (!value) throw new CliUsageError('--config requires a path')
      if (configPath) throw new CliUsageError('The config path was specified more than once')
      configPath = resolve(cwd, value)
    } else if (argument === '--force') {
      force = true
    } else if (argument === '--from' || argument.startsWith('--from=')) {
      const value = argument === '--from' ? argv[++index] : argument.slice('--from='.length)
      if (!value || value.startsWith('-')) throw new CliUsageError('--from requires a URL')
      if (from !== undefined) throw new CliUsageError('--from was specified more than once')
      from = value
    } else {
      throw new CliUsageError(
        `Unknown argument ${JSON.stringify(argumentWithoutPassword(argument))}`,
      )
    }
  }
  if (help || version) return { command, strict, help, version }
  if (command !== 'stub') {
    if (from !== undefined || force)
      throw new CliUsageError(`${force ? '--force' : '--from'} is an option of the stub command`)
    return { command, configPath, strict, help, version }
  }
  if (configPath !== undefined || strict)
    throw new CliUsageError(`${strict ? '--strict' : '--config'} is no option of the stub command`)
  if (extension === undefined) throw new CliUsageError('stub requires the name of an extension')
  if (from === undefined) throw new CliUsageError('stub requires --from, the URL of a database')
  return { command, stub: { name: extension, from, force }, strict, help, version }
}

// The source module and the bundle each sit one directory below the package root. A manifest
// that cannot be read or has no version is a broken install, so that throws.
const packageVersion = async (): Promise<string> => {
  const manifest = await readFile(new URL('../package.json', import.meta.url), 'utf8')
  const { version } = JSON.parse(manifest) as { version?: unknown }
  if (typeof version !== 'string') throw new Error('pgsid: package.json has no version')
  return version
}

const formatUpdate = (update: ProjectBuildUpdate, strict: boolean, writes: boolean): string => {
  const diagnostics = update.state.diagnostics.map((diagnostic) =>
    formatDiagnostic(diagnostic, update.state, strict),
  )
  const severities = update.state.diagnostics.map((diagnostic) =>
    projectDiagnosticSeverity(diagnostic, strict),
  )
  const outputs = (update.outputs?.removed ?? []).map((path) => `pgsid: removed ${path}\n`)
  if (diagnostics.length === 0) return `${outputs.join('')}pgsid: check passed\n`
  return `${diagnostics.join('\n')}\n${outputs.join('')}${summary(severities)}${writes && update.state.blocked ? notWritten : ''}`
}

const notWritten = 'pgsid: no files were written\n'

const summary = (severities: readonly ('error' | 'warning' | 'info')[]): string => {
  const count = (severity: string): number => severities.filter((item) => item === severity).length
  return `pgsid: ${count('error')} error(s), ${count('warning')} warning(s), ${count('info')} info\n`
}

const formatDiagnostic = (
  item: ProjectDiagnostic,
  state: ProjectBuildState,
  strict: boolean,
): string => {
  const severity = projectDiagnosticSeverity(item, strict)
  const location = locateProjectDiagnostic(item, state)
  const place =
    location.path === null
      ? 'queryId' in item
        ? item.queryId
        : '<schema>'
      : `${location.path}${position(location.content, location.range)}`
  const code = item.source === 'schema' ? (item.diagnostic.code ?? 'schema') : item.diagnostic.code
  const query = location.queryName === undefined ? '' : `query ${location.queryName}: `
  return `${place}: ${severity} ${code}: ${query}${item.diagnostic.message}`
}

// `:line:column` where the diagnostic has a range and the build kept the bytes it read.
const position = (content: Buffer | undefined, range: ByteRange | null): string => {
  if (!content || !range) return ''
  const { line, column } = lineColumn(content, range.start)
  return `:${line}:${column}`
}

const hasErrors = (update: ProjectBuildUpdate, strict: boolean): boolean =>
  update.state.diagnostics.some((diagnostic) => isError(diagnostic, strict))

const isError = (item: ProjectDiagnostic, strict: boolean): boolean =>
  projectDiagnosticSeverity(item, strict) === 'error'

const formatSchemaFailure = (error: ProjectSchemaError, writes: boolean): string => {
  const lines = error.diagnostics.map(
    (diagnostic) =>
      `${error.path}${position(error.content, diagnostic.range)}: error ${diagnostic.code ?? 'schema'}: ${diagnostic.message}\n`,
  )
  return `${lines.join('')}${summary(error.diagnostics.map(() => 'error'))}${writes ? notWritten : ''}`
}

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

const waitForShutdown = (): Promise<void> =>
  new Promise((done) => {
    const finish = (): void => {
      process.off('SIGINT', finish)
      process.off('SIGTERM', finish)
      done()
    }
    process.once('SIGINT', finish)
    process.once('SIGTERM', finish)
  })
