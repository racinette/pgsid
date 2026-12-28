import { createHash } from 'node:crypto'
import fg from 'fast-glob'
import picomatch from 'picomatch'
import { functionIdentity } from './postgres/composite-types.js'
import { createFreshDatabase } from './postgres/fresh-database.js'
import {
  installExtensionStubs,
  ExtensionStubError,
  readExtensionStub,
  type ExtensionStub,
} from './extensions/stub-file.js'
import type { ExtensionStubSource } from './errors.js'
import { shippedExtensions } from './postgres/shipped-extensions.js'
import { readFile } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import type { DescribeQueryResult, PGlite } from '@electric-sql/pglite'
import { syncProjectOutputs } from './artifact-writer.js'
import { snapshotCatalog } from './catalog/snapshot.js'
import { describeThrough, type DescribedShape, type DescribedType } from './contract-gate.js'
import { printQualifiedName } from './catalog/qualified-name.js'
import type { CatalogSnapshot, FunctionInfo } from './catalog/types.js'
import { assertRuntimeVersions } from './codegen/runtime-version.js'
import { createCodegenTargets } from './codegen/registry.js'
import {
  discoverJsonSchemas,
  loadJsonSchemaDocuments,
} from './codegen/shared/json-schema-loader.js'
import { ConfigError, findConfigPath, parseConfigString } from './config/loader.js'
import {
  deploymentTypeHolder,
  roleDependentNames,
  snapshotTypeName,
} from './catalog/type-lookup.js'
import type { Config } from './config/schema.js'
import { DatabaseError, type SqlDiagnostic } from './errors.js'
import {
  displayPath,
  discoverMigrationFiles,
  discoverSchemaStubs,
  migrationDirectories,
  migrationUpSection,
  type DiscoveredMigrationFile,
} from './migration-discovery.js'
import type { JsonNote, PlacedClaim } from './notes/note-book.js'
import { ProjectBuildCoordinator, type ProjectBuildRequest } from './project-coordinator.js'
import {
  type ProjectBuildState,
  type ProjectBuildUpdate,
  type ProjectSchemaDiagnostic,
} from './project-build.js'
import {
  ProjectBuildWatcher,
  type ProjectBuildWatcherOptions,
  type WatchTree,
} from './project-watcher.js'
import { buildNullabilityCatalog } from './query/catalog-adapter.js'
import type { Contradiction } from './query/claims.js'
import { noteContradictions } from './note-contradictions.js'
import { createExpressionEvaluator } from './query/expression-evaluation.js'
import type { QueryAnalysisCatalog } from './query-analysis.js'
import type { CheckCaseCatalog } from './query/types.js'
import { discoverQueryFiles } from './query-discovery.js'
import { loadQuerySources } from './query-source-loader.js'
import { analyzeSchemaRelations, type SchemaRelationAnalyses } from './schema-analysis.js'
import { SchemaBuilder } from './schema-builder.js'

export interface ProjectRuntimeOptions {
  baseDirectory?: string
  configPath?: string
  // False builds and reports without writing or removing a file.
  write?: boolean
  // Query analysis's warnings are errors, which keep the build's files from being written.
  strict?: boolean
}

export interface ProjectRuntimeWatchOptions {
  debounceMs?: number
  onUpdate?: ProjectBuildWatcherOptions['onUpdate']
  onError?: ProjectBuildWatcherOptions['onError']
  allowInitialError?: boolean
}

export interface WatchProjectOptions extends ProjectRuntimeOptions, ProjectRuntimeWatchOptions {}

export class ProjectSchemaError extends Error {
  constructor(
    public readonly path: string,
    public readonly diagnostics: readonly SqlDiagnostic[],
    public readonly content?: Buffer,
    kind: 'migration' | 'extension stub' | 'schema stub' = 'migration',
  ) {
    super(
      `Could not apply ${kind} ${JSON.stringify(path)}: ${diagnostics.map((item) => item.message).join('; ')}`,
    )
    this.name = 'ProjectSchemaError'
  }
}

// What one acquisition read: the files it read or looked for, and what the schema, query and
// expression globs named, which a file added or removed anywhere can change.
interface BuildInputs {
  files: Set<string>
  discovery?: { config: Config; found: string }
}

interface LoadedMigration extends DiscoveredMigrationFile {
  content: Buffer
  hash: string
}

interface SchemaGeneration {
  key: string
  pg: PGlite
  snapshot: CatalogSnapshot
  diagnostics: readonly ProjectSchemaDiagnostic[]
  jsonNotes: readonly JsonNote[]
  claims: readonly PlacedClaim[]
  /** The claims of notes that the bodies of their functions or views prove false. */
  contradictions: readonly ProjectSchemaDiagnostic[]
  /** A diagnostic with the file it is in. */
  placed: (diagnostic: SqlDiagnostic) => ProjectSchemaDiagnostic
  catalogKey?: string
  catalog?: QueryAnalysisCatalog & CheckCaseCatalog
  /** The functions the catalog has met that take too much work to follow. */
  pastLimit: Set<FunctionInfo>
  relationAnalysisKey?: string
  relationAnalyses?: SchemaRelationAnalyses
  typeNames: Map<number, string>
  types: Map<number, DescribedType>
  delegateCounter: number
}

export class ProjectRuntime {
  readonly baseDirectory: string
  readonly configPath: string
  readonly #coordinator: ProjectBuildCoordinator
  readonly #strict: boolean
  readonly #fileOverlays = new Map<string, Buffer>()
  #generation: SchemaGeneration | undefined
  #watcher: ProjectBuildWatcher | undefined
  #ignoredRoots: readonly string[] = []
  // The inputs of the last acquisition that finished, and of the one under way.
  #inputs: BuildInputs = { files: new Set() }
  #reading: BuildInputs | undefined
  // The directories the globs of the last config that loaded can match in.
  #trees: readonly WatchTree[] = []
  #discoveryRunning: Promise<unknown> | undefined
  #discoveryQueued: Promise<boolean> | undefined
  #closed = false

  constructor(options: ProjectRuntimeOptions = {}) {
    if (options.baseDirectory) {
      this.baseDirectory = resolve(options.baseDirectory)
      this.configPath = resolve(
        this.baseDirectory,
        options.configPath ?? findConfigPath(this.baseDirectory),
      )
    } else if (options.configPath) {
      this.configPath = resolve(options.configPath)
      this.baseDirectory = dirname(this.configPath)
    } else {
      this.baseDirectory = resolve(process.cwd())
      this.configPath = resolve(findConfigPath(this.baseDirectory))
    }
    this.#strict = options.strict ?? false
    const baseDirectory = this.baseDirectory
    this.#coordinator = new ProjectBuildCoordinator({
      apply:
        options.write === false
          ? async () => undefined
          : (events, state, build) =>
              syncProjectOutputs(events, state, {
                baseDirectory,
                outputRoots: build.targets.flatMap((target) => target.outputRoots),
              }),
    })
  }

  get state(): ProjectBuildState {
    return this.#coordinator.state
  }

  async build(): Promise<ProjectBuildUpdate> {
    if (this.#closed) throw new Error('Project runtime is closed')
    if (this.#watcher) throw new Error('Project runtime is already watching')
    return this.#coordinator.submit(await this.#acquire())
  }

  async watch(options: ProjectRuntimeWatchOptions = {}): Promise<ProjectBuildWatcher> {
    if (this.#closed) throw new Error('Project runtime is closed')
    if (this.#watcher) return this.#watcher
    const watcher = await ProjectBuildWatcher.start({
      watched: { trees: [], files: [this.configPath] },
      ignored: (path) => this.#ignore(path),
      acquire: (watcher) => this.#acquire(watcher),
      coordinator: this.#coordinator,
      debounceMs: options.debounceMs,
      onUpdate: options.onUpdate,
      onError: options.onError,
      allowInitialError: options.allowInitialError,
      affects: (event, path) => this.#affects(event, path),
    })
    this.#watcher = watcher
    return watcher
  }

  // Whether the build under way or the last one read the file, whose unsaved text an overlay gives.
  reads(path: string): boolean {
    return this.#isInput(resolve(this.baseDirectory, path))
  }

  invalidate(): void {
    this.#watcher?.invalidate()
  }

  setFileOverlay(path: string, content: string | Buffer | undefined): void {
    const absolutePath = resolve(this.baseDirectory, path)
    if (content === undefined) this.#fileOverlays.delete(absolutePath)
    else
      this.#fileOverlays.set(
        absolutePath,
        Buffer.isBuffer(content) ? Buffer.from(content) : Buffer.from(content, 'utf8'),
      )
    this.invalidate()
  }

  async drain(): Promise<void> {
    await this.#watcher?.drain()
    await this.#coordinator.drain()
  }

  async close(): Promise<void> {
    if (this.#closed) return
    this.#closed = true
    await this.#watcher?.close()
    if (this.#generation && !this.#generation.pg.closed) await this.#generation.pg.close()
  }

  // A watched acquisition watches the directories its config's globs can match in before it runs
  // them, and the files it read once it is done.
  async #acquire(watcher?: ProjectBuildWatcher): Promise<ProjectBuildRequest> {
    const inputs: BuildInputs = { files: new Set([this.configPath]) }
    this.#reading = inputs
    try {
      return await this.#acquireReading(inputs, watcher)
    } finally {
      if (this.#reading === inputs) this.#reading = undefined
      this.#inputs = inputs
      await watcher?.watch({ trees: this.#trees, files: [...inputs.files] })
    }
  }

  async #acquireReading(
    inputs: BuildInputs,
    watcher: ProjectBuildWatcher | undefined,
  ): Promise<ProjectBuildRequest> {
    const read = (path: string): Promise<Buffer> => {
      inputs.files.add(resolve(path))
      return this.#read(path)
    }
    const config = parseConfigString(
      (await read(this.configPath)).toString('utf8'),
      this.configPath,
    )
    this.#trees = globTrees(config, this.baseDirectory)
    await watcher?.watch({
      trees: this.#trees,
      files: [...new Set([...this.#inputs.files, ...inputs.files])],
    })
    inputs.discovery = { config, found: await discoveredFiles(config, this.baseDirectory) }
    const migrations = await loadMigrations(config, this.baseDirectory, read)
    const stubs = await loadExtensionStubs(config, this.baseDirectory, read)
    const declarations = await Promise.all(
      (await discoverSchemaStubs(config, this.baseDirectory)).map(
        async ({ path, absolutePath }) => ({
          path,
          content: await read(absolutePath),
        }),
      ),
    )
    const schemaKey = hash(
      stableJson([
        migrations.map((migration) => [migration.path, migration.hash]),
        stubs.map((stub) => [stub.name, stub.path, hash(stub.content)]),
        declarations.map((file) => [file.path, hash(file.content)]),
      ]),
    )
    if (this.#generation?.key !== schemaKey) {
      const candidate = await buildGeneration(migrations, stubs, declarations, schemaKey)
      const previous = this.#generation
      this.#generation = candidate
      if (previous && !previous.pg.closed) await previous.pg.close()
    }
    const generation = this.#generation!
    validateRoleSchemaNames(config, generation.snapshot)
    validateSchemaNames(config, generation.snapshot, this.configPath)
    const catalogKey = hash(
      stableJson([
        schemaKey,
        config.sql.searchPath,
        config.sql.analysis.nullability.materializedViews,
      ]),
    )
    await setSearchPath(generation.pg, config.sql.searchPath)
    if (generation.catalogKey !== catalogKey) {
      // The server's messages print a domain as the project's search path shows it.
      await namePrintedDomains(generation)
      const pastLimit = new Set<FunctionInfo>()
      generation.pastLimit = pastLimit
      const contradicted = new Map<FunctionInfo, Contradiction[]>()
      generation.catalog = await buildNullabilityCatalog(generation.snapshot, {
        searchPath: config.sql.searchPath,
        pastLimit: (fn) => pastLimit.add(fn),
        contradicted: (fn, contradiction) =>
          contradicted.set(fn, [...(contradicted.get(fn) ?? []), contradiction]),
      })
      generation.contradictions = (
        await noteContradictions(
          generation.snapshot,
          generation.catalog,
          generation.claims,
          contradicted,
          {
            evaluate: createExpressionEvaluator(),
            materializedViews: config.sql.analysis.nullability.materializedViews,
          },
        )
      ).map(generation.placed)
      generation.catalogKey = catalogKey
      // A type is named as the search path reaches it.
      generation.typeNames.clear()
    }
    const documents = await loadJsonSchemaDocuments(config, {
      baseDirectory: this.baseDirectory,
      readFile: read,
    })
    const unknownSchemas = unknownJsonSchemas(generation, documents)
    // A schema that is not there is reported, and stands as one that takes everything.
    const schemas = {
      ...Object.fromEntries(generation.jsonNotes.map(({ name }) => [name, true])),
      ...documents,
    }
    const targets = createCodegenTargets(config, schemas, {
      baseDirectory: this.baseDirectory,
      catalog: generation.snapshot,
      checkCases: generation.catalog!,
    })
    this.#ignoredRoots = targets.flatMap((target) => target.outputRoots)
    for (const path of targets.flatMap((target) => target.manifests ?? [])) inputs.files.add(path)
    // Before anything is rendered or written: the runtime package each output's project has.
    for (const path of assertRuntimeVersions(targets)) inputs.files.add(path)
    const walkOptions = {
      evaluate: createExpressionEvaluator(),
      materializedViews: config.sql.analysis.nullability.materializedViews,
      // The server prints the types under the search path; the walk reads them as the snapshot
      // prints them.
      resolveColumnTypes: async (sql: string) =>
        (await resolveColumnTypes(generation, sql)).map((type) =>
          snapshotTypeName(type, config.sql.searchPath, deploymentTypeHolder(generation.snapshot)),
        ),
    }
    const relationAnalysisKey = hash(
      stableJson([
        catalogKey,
        config.sql.analysis.nullability.materializedViews,
        targets.some((target) => target.renderSchema),
      ]),
    )
    if (
      targets.some((target) => target.renderSchema) &&
      generation.relationAnalysisKey !== relationAnalysisKey
    ) {
      generation.relationAnalyses = await analyzeSchemaRelations(
        generation.snapshot,
        generation.catalog!,
        walkOptions,
      )
      generation.relationAnalysisKey = relationAnalysisKey
    }
    const sources = await loadQuerySources(config, {
      baseDirectory: this.baseDirectory,
      targets,
      readFile: read,
    })
    return {
      sources,
      options: {
        targets,
        strict: this.#strict,
        schemaDiagnostics: () => [
          ...generation.diagnostics,
          ...unknownSchemas,
          ...generation.contradictions,
          ...[...generation.pastLimit].map(pastLimitDiagnostic),
        ],
        schema: targets.some((target) => target.renderSchema)
          ? {
              catalog: generation.snapshot,
              relations: generation.relationAnalyses!,
              key: relationAnalysisKey,
              sourcePath: this.configPath,
            }
          : undefined,
        analysis: {
          schemaKey,
          analysisKey: 'query-analysis-v7',
          catalog: generation.catalog!,
          searchPath: config.sql.searchPath,
          describe: describeThrough(generation.pg, (described) =>
            describedShape(generation, described),
          ),
          walkOptions,
        },
      },
    }
  }

  // A change to a file a build read, or an added or removed file that changes what the globs name.
  #affects(event: string, path: string): boolean | Promise<boolean> {
    const absolutePath = resolve(path)
    if (this.#isInput(absolutePath)) return true
    return event !== 'change' && this.#discoveryChanged()
  }

  #isInput(absolutePath: string): boolean {
    return this.#inputs.files.has(absolutePath) || (this.#reading?.files.has(absolutePath) ?? false)
  }

  // One check answers every event that arrives before it starts, so a burst of new files, such as
  // a compiler's output, runs the globs about twice rather than once a file.
  #discoveryChanged(): Promise<boolean> {
    this.#discoveryQueued ??= (async () => {
      await this.#discoveryRunning?.catch(() => undefined)
      this.#discoveryQueued = undefined
      const recorded = (this.#reading ?? this.#inputs).discovery
      if (!recorded) return false
      const running = discoveredFiles(recorded.config, this.baseDirectory)
      this.#discoveryRunning = running
      const found = await running
      return found !== (this.#reading ?? this.#inputs).discovery?.found
    })()
    return this.#discoveryQueued
  }

  #ignore(path: string): boolean {
    const absolutePath = resolve(path)
    return !this.#isInput(absolutePath) && this.#skipped(absolutePath)
  }

  #skipped(absolutePath: string): boolean {
    const local = normalizePath(relative(this.baseDirectory, absolutePath))
    if (local === '.git' || local.startsWith('.git/')) return true
    if (local === 'node_modules' || local.startsWith('node_modules/')) return true
    return this.#ignoredRoots.some((root) => within(root, absolutePath))
  }

  #read(path: string): Promise<Buffer> {
    const content = this.#fileOverlays.get(resolve(path))
    return content ? Promise.resolve(Buffer.from(content)) : readFile(path)
  }
}

// `$user` in the search path names the schema called as the connecting role, which is the
// session's to tell. Where a schema the migrations create could be that schema and would change
// what a name means, the project cannot be analysed without guessing the role.
const validateRoleSchemaNames = (config: Config, snapshot: CatalogSnapshot): void => {
  const names = roleDependentNames(config.sql.searchPath, snapshot)
  const listed = (kind: string, items: readonly string[]) =>
    items.length === 0 ? [] : [`${kind} ${items.map((name) => JSON.stringify(name)).join(', ')}`]
  const parts = [
    ...listed('type', names.types),
    ...listed('relation', names.relations),
    ...listed('function or operator', names.routines),
  ]
  if (parts.length > 0)
    throw new ConfigError(
      `sql.searchPath names $user, the schema called as the connecting role, and these names would then mean objects of a schema the migrations create, so what they mean depends on the role: ${parts.join('; ')}; name the schemas in sql.searchPath instead`,
    )
}

// The schemas the config names, each of which must be one of the database.
const validateSchemaNames = (
  config: Config,
  snapshot: CatalogSnapshot,
  configPath: string,
): void => {
  const schemas = new Set(snapshot.schemas.map((schema) => schema.name))
  const problems = (['go', 'rust'] as const).flatMap((target) =>
    Object.keys(config.sql.codegen?.[target]?.schema?.names ?? {})
      .filter((key) => !schemas.has(key))
      .map((key) => `  at sql.codegen.${target}.schema.names.${key}: names no schema`),
  )
  if (problems.length)
    throw new ConfigError(`Invalid config in ${configPath}:\n${problems.join('\n')}`)
}

export async function buildProject(
  options: ProjectRuntimeOptions = {},
): Promise<ProjectBuildUpdate> {
  const runtime = new ProjectRuntime(options)
  try {
    return await runtime.build()
  } finally {
    await runtime.close()
  }
}

export async function watchProject(options: WatchProjectOptions = {}): Promise<ProjectRuntime> {
  const runtime = new ProjectRuntime(options)
  try {
    await runtime.watch(options)
    return runtime
  } catch (error) {
    await runtime.close()
    throw error
  }
}

// The files the config's globs name, or why they name none, as the build's own
// discovery finds them.
const discoveredFiles = async (config: Config, baseDirectory: string): Promise<string> => {
  const found = await Promise.allSettled([
    discoverMigrationFiles(config, { baseDirectory }),
    discoverQueryFiles(config, { baseDirectory, targets: [] }),
    discoverSchemaStubs(config, baseDirectory),
    discoverJsonSchemas(config, baseDirectory).then((paths) =>
      paths.map((absolutePath) => ({ absolutePath })),
    ),
  ])
  return JSON.stringify(
    found.map((result) =>
      result.status === 'fulfilled'
        ? result.value.map((file: { absolutePath: string }) => file.absolutePath).sort(compareText)
        : result.reason instanceof Error
          ? result.reason.message
          : String(result.reason),
    ),
  )
}

// The directories the migration sources read, and those the config's globs
// can match in, each glob's watched as deep as its pattern reaches below the static base fast-glob
// starts its walk from.
const globTrees = (config: Config, baseDirectory: string): WatchTree[] => [
  ...config.migrations.flatMap((source) =>
    migrationDirectories(source, baseDirectory).map((directory) => ({ directory, depth: 0 })),
  ),
  ...[
    ...config.migrations.flatMap((source) => (source.tool === 'sql' ? source.paths : [])),
    ...config.sql.paths,
    ...config.sql.expressions,
    ...config.stubs.schema,
    ...config.jsonSchemas,
  ]
    .filter((entry) => !entry.startsWith('!'))
    .flatMap((entry) =>
      fg.generateTasks([entry]).flatMap((task) =>
        task.patterns.map((pattern) => {
          const directory = resolve(baseDirectory, task.base)
          const rest =
            task.base === '.'
              ? pattern
              : pattern.startsWith(`${task.base}/`)
                ? pattern.slice(task.base.length + 1)
                : undefined
          // A part holding a slash is an extended glob that can match across levels.
          const parts = rest === undefined ? undefined : picomatch.scan(rest, { parts: true }).parts
          return parts?.every((part) => !part.includes('**') && !part.includes('/'))
            ? { directory, depth: Math.max(parts.length, 1) - 1 }
            : { directory }
        }),
      ),
    ),
]

const loadMigrations = async (
  config: Config,
  baseDirectory: string,
  read: (path: string) => Promise<Buffer> = readFile,
): Promise<readonly LoadedMigration[]> => {
  const discovered = await discoverMigrationFiles(config, { baseDirectory })
  return Promise.all(
    discovered.map(async (migration) => {
      const content = migrationUpSection(
        migration.tool,
        await read(migration.absolutePath),
        migration.path,
      )
      return { ...migration, content, hash: hash(content) }
    }),
  )
}

// The server's own words tell to install the extension beside the server, which is not the one a
// project runs its queries on.
const unavailableExtension = ({ message }: SqlDiagnostic): Partial<SqlDiagnostic> => {
  const name = /^extension "(.*)" is not available$/u.exec(message)?.[1]
  return name === undefined
    ? {}
    : {
        message: `${message} in the database pgsid analyzes a project with, which is PGlite with the extensions it is shipped with. Declare it by a stub in the configuration, stubs: { extensions: { ${/^\w+$/u.test(name) ? name : JSON.stringify(name)}: stubs/${name}.sql } }, a file that pgsid stub ${name} --from <url> writes from a database that has it`,
        hint: undefined,
      }
}

const loadExtensionStubs = (
  config: Config,
  baseDirectory: string,
  read: (path: string) => Promise<Buffer>,
): Promise<ExtensionStubSource[]> =>
  Promise.all(
    Object.entries(config.stubs.extensions).map(async ([name, stub]) => {
      const absolutePath = resolve(baseDirectory, stub)
      const path = displayPath(baseDirectory, absolutePath)
      try {
        return { name, path, content: await read(absolutePath) }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        throw new Error(
          `There is no file ${path}, the stub of extension "${name}"; pgsid stub ${name} --from <url> writes stubs/${name}.sql from a database that has the extension`,
        )
      }
    }),
  )

const readStubs = async (sources: readonly ExtensionStubSource[]): Promise<ExtensionStub[]> => {
  try {
    return await Promise.all(sources.map(readExtensionStub))
  } catch (error) {
    if (!(error instanceof ExtensionStubError)) throw error
    throw new ProjectSchemaError(
      error.stub.path,
      error.diagnostics,
      error.stub.content,
      'extension stub',
    )
  }
}

const buildGeneration = async (
  migrations: readonly LoadedMigration[],
  stubSources: readonly ExtensionStubSource[],
  declarations: readonly { path: string; content: Buffer }[],
  key: string,
): Promise<SchemaGeneration> => {
  const stubs = await readStubs(stubSources)
  const contents = migrations.map((migration) => migration.content)
  const files = [...migrations, ...declarations]
  const pg = await createFreshDatabase('plpgsql-check', await shippedExtensions(contents, stubs))
  try {
    await installExtensionStubs(pg, stubs, contents)
    const builder = new SchemaBuilder({ stubs, pathOf: (index) => files[index]!.path })
    await builder.snapshotBeforeMigrations(pg)
    for (const migration of migrations) {
      const result = await builder.applyMigration(pg, migration.content, migration.index)
      if (!result.success) {
        const stub = result.diagnostics.find((diagnostic) => diagnostic.stub)?.stub
        if (stub)
          throw new ProjectSchemaError(
            stub.path,
            result.diagnostics,
            stub.content,
            'extension stub',
          )
        throw new ProjectSchemaError(
          migration.path,
          result.diagnostics.map((diagnostic) => ({
            ...diagnostic,
            ...unavailableExtension(diagnostic),
            migrationIndex: migration.index,
          })),
          migration.content,
        )
      }
    }
    for (const [index, file] of declarations.entries()) {
      const result = await builder.applyDeclarations(pg, file.content, migrations.length + index)
      if (!result.success)
        throw new ProjectSchemaError(file.path, result.diagnostics, file.content, 'schema stub')
    }
    const placed = (diagnostic: SqlDiagnostic): ProjectSchemaDiagnostic => {
      const { stub, migrationIndex } = diagnostic
      const file = stub ?? (migrationIndex === undefined ? undefined : files[migrationIndex])
      return { path: file?.path ?? null, ...(file ? { content: file.content } : {}), diagnostic }
    }
    const diagnostics = (await builder.validate(pg)).map(placed)
    const noted = builder.noted!
    return {
      key,
      pg,
      snapshot: await snapshotCatalog(pg, builder.stubObjects, noted.facts),
      diagnostics,
      jsonNotes: noted.json,
      claims: noted.claims,
      contradictions: [],
      placed,
      pastLimit: new Set(),
      typeNames: new Map(),
      types: new Map(),
      delegateCounter: 0,
    }
  } catch (error) {
    await pg.close()
    throw error
  }
}

// The `@json` notes that name no schema of the config.
const unknownJsonSchemas = (
  generation: SchemaGeneration,
  schemas: Readonly<Record<string, unknown>>,
): readonly ProjectSchemaDiagnostic[] => {
  const names = Object.keys(schemas)
  const unknown = generation.jsonNotes.filter(({ name }) => !Object.hasOwn(schemas, name))
  return unknown.map(({ name, column, at }) => {
    const message = `@json of column ${column}: there is no JSON Schema ${JSON.stringify(name)}; ${
      names.length
        ? `the files of jsonSchemas in the config are named ${names.join(', ')}`
        : 'jsonSchemas in the config names no file'
    }`
    return generation.placed({
      ...at,
      message,
      code: 'note',
      severity: 'error',
      hint: undefined,
      detail: undefined,
      original: { source: 'internal', error: new Error(message) },
    })
  })
}

const pastLimitDiagnostic = (fn: FunctionInfo): ProjectSchemaDiagnostic => ({
  path: null,
  diagnostic: {
    message: `function ${printQualifiedName([fn.schema, fn.name])}(${fn.argTypes}) takes more work to follow than one function is given, so what its body says of NULL is not all in the types of its results`,
    code: undefined,
    severity: 'warning',
    hint: undefined,
    detail: undefined,
    range: null,
    original: { source: 'internal', error: new Error('a body past the limit of the analysis') },
  },
})

const describedShape = async (
  generation: SchemaGeneration,
  described: DescribeQueryResult,
): Promise<DescribedShape> => {
  const columnTypeOids = described.resultFields.map((field) => field.dataTypeID)
  const parameterTypeOids = described.queryParams.map((parameter) => parameter.dataTypeID)
  return {
    columns: described.resultFields.map((field) => field.name),
    columnTypes: await Promise.all(columnTypeOids.map((oid) => typeName(generation, oid))),
    params: described.queryParams.length,
    parameterTypes: await Promise.all(parameterTypeOids.map((oid) => typeName(generation, oid))),
    columnTypeOids,
    parameterTypeOids,
    types: await reachedTypes(generation, [...columnTypeOids, ...parameterTypeOids]),
  }
}

// Every type the OIDs reach through elements, domain bases, fields, subtypes and multiranges'
// ranges, each after the types it is built from.
const reachedTypes = async (
  generation: SchemaGeneration,
  oids: readonly number[],
): Promise<DescribedType[]> => {
  const missing = [...new Set(oids)].filter((oid) => !generation.types.has(oid))
  while (missing.length) {
    const result = await generation.pg.query<{
      oid: number
      name: string
      typtype: string
      element: number
      base: number
      subtype: number | null
      range: number | null
      fields: { name: string; type: number }[] | null
      labels: string[] | null
      receive: string | null
      send: string | null
    }>(
      `SELECT t.oid::int AS oid, format('%I.%I', n.nspname, t.typname) AS name, t.typtype::text AS typtype,
         CASE WHEN t.typcategory = 'A' THEN t.typelem::int ELSE 0 END AS element,
         t.typbasetype::int AS base,
         (SELECT r.rngsubtype::int FROM pg_catalog.pg_range r WHERE r.rngtypid = t.oid) AS subtype,
         (SELECT r.rngtypid::int FROM pg_catalog.pg_range r WHERE r.rngmultitypid = t.oid) AS range,
         (SELECT json_agg(json_build_object('name', a.attname, 'type', a.atttypid::int) ORDER BY a.attnum)
            FROM pg_catalog.pg_attribute a
            WHERE t.typtype = 'c' AND a.attrelid = t.typrelid AND a.attnum > 0 AND NOT a.attisdropped) AS fields,
         CASE WHEN t.typtype = 'e' THEN ARRAY(SELECT e.enumlabel FROM pg_catalog.pg_enum e
           WHERE e.enumtypid = t.oid ORDER BY e.enumsortorder) END AS labels,
         ${functionIdentity('t.typreceive')} AS receive, ${functionIdentity('t.typsend')} AS send
       FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
       WHERE t.oid = ANY($1::oid[])`,
      [missing.splice(0)],
    )
    for (const row of result.rows) {
      const identity = { oid: row.oid, name: row.name, receive: row.receive, send: row.send }
      // An array is the type of category A with an element; other types with an element, such as
      // point over its coordinates, are base types.
      const described: DescribedType =
        row.element !== 0
          ? { ...identity, kind: 'array', element: row.element }
          : row.typtype === 'e'
            ? { ...identity, kind: 'enum', labels: row.labels ?? [] }
            : row.typtype === 'd'
              ? { ...identity, kind: 'domain', base: row.base }
              : row.typtype === 'c'
                ? { ...identity, kind: 'composite', fields: row.fields ?? [] }
                : row.typtype === 'r' && row.subtype !== null
                  ? { ...identity, kind: 'range', subtype: row.subtype }
                  : row.typtype === 'm' && row.range !== null
                    ? { ...identity, kind: 'multirange', range: row.range }
                    : row.typtype === 'b'
                      ? { ...identity, kind: 'base' }
                      : { ...identity, kind: 'pseudo' }
      generation.types.set(row.oid, described)
      for (const next of dependencies(described))
        if (!generation.types.has(next) && !missing.includes(next)) missing.push(next)
    }
  }
  const ordered: DescribedType[] = []
  const placed = new Set<number>()
  const place = (oid: number): void => {
    if (placed.has(oid)) return
    placed.add(oid)
    const described = generation.types.get(oid)
    if (!described) return
    for (const next of dependencies(described)) place(next)
    ordered.push(described)
  }
  for (const oid of oids) place(oid)
  return ordered
}

const dependencies = (type: DescribedType): number[] =>
  type.kind === 'array'
    ? [type.element]
    : type.kind === 'domain'
      ? [type.base]
      : type.kind === 'composite'
        ? type.fields.map((field) => field.type)
        : type.kind === 'range'
          ? [type.subtype]
          : type.kind === 'multirange'
            ? [type.range]
            : []

const typeName = async (generation: SchemaGeneration, oid: number): Promise<string> => {
  const cached = generation.typeNames.get(oid)
  if (cached) return cached
  const result = await generation.pg.query<{ name: string }>(
    'SELECT format_type($1::oid, NULL) AS name',
    [oid],
  )
  const name = result.rows[0]!.name
  generation.typeNames.set(oid, name)
  return name
}

const resolveColumnTypes = async (generation: SchemaGeneration, sql: string): Promise<string[]> => {
  const name = `pgsid_types_${generation.delegateCounter++}`
  try {
    await generation.pg.exec(`PREPARE ${name} AS ${sql}`)
  } catch (error) {
    // The server's refusal of the probe, an error with its SQLSTATE, answers no types.
    if (error instanceof DatabaseError) return []
    throw error
  }
  try {
    // A statement that returns no rows has no result types.
    const result = await generation.pg.query<{ types: string[] | null }>(
      `SELECT result_types::text[] AS types FROM pg_prepared_statements WHERE name = $1`,
      [name],
    )
    return result.rows[0]!.types ?? []
  } finally {
    await generation.pg.exec(`DEALLOCATE ${name}`)
  }
}

const namePrintedDomains = async (generation: SchemaGeneration): Promise<void> => {
  const saved = (
    await generation.pg.query<{ quote: string }>(
      "SELECT current_setting('quote_all_identifiers') AS quote",
    )
  ).rows[0]!.quote
  if (saved !== 'off')
    await generation.pg.query("SELECT set_config('quote_all_identifiers', 'off', false)")
  try {
    const result = await generation.pg.query<{ oid: number; name: string }>(
      "SELECT t.oid::int AS oid, format_type(t.oid, NULL) AS name FROM pg_catalog.pg_type t WHERE t.typtype = 'd'",
    )
    const names = new Map(result.rows.map((row) => [row.oid, row.name]))
    for (const domain of generation.snapshot.domains) domain.printedName = names.get(domain.oid)
  } finally {
    if (saved !== 'off')
      await generation.pg.query("SELECT set_config('quote_all_identifiers', $1, false)", [saved])
  }
}

const setSearchPath = async (pg: PGlite, searchPath: readonly string[]): Promise<void> => {
  const value = searchPath.map((name) => `"${name.replaceAll('"', '""')}"`).join(', ')
  await pg.query("SELECT set_config('search_path', $1, false)", [value])
}

const within = (root: string, path: string): boolean => {
  const local = relative(root, path)
  return local === '' || (!local.startsWith('..') && !isAbsolute(local))
}

const stableJson = (value: unknown): string => JSON.stringify(canonical(value))
const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => compareText(left, right))
        .map(([key, item]) => [key, canonical(item)]),
    )
  }
  return value
}

const hash = (content: string | Buffer): string =>
  createHash('sha256').update(content).digest('hex')
const normalizePath = (path: string): string => (sep === '/' ? path : path.replaceAll(sep, '/'))
const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0
