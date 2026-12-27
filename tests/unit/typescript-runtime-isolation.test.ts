import { execFileSync } from 'node:child_process'
import {
  cpSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, posix, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  typescriptEvaluator,
  typescriptEvaluatorSplit,
} from '../../src/codegen/typescript/evaluator-modules.js'
import {
  buildTypescriptRuntime,
  typescriptRuntimeDirectory,
} from '../support/typescript-runtime.js'

// What Node loads of the runtime package, unbundled, when a module is imported: a module that
// needs no evaluation loads none of the evaluator, and one that needs some loads the evaluator's
// modules that hold what it calls and what those reach, and no other. A bundler drops what is not
// called whatever the modules are, so only the modules Node itself loads show the division.
const repository = fileURLToPath(new URL('../../', import.meta.url))
const built = join(typescriptRuntimeDirectory, 'dist')
const goldens = join(repository, 'tests/fixtures/codegen/expected/typescript')

// Run in a process of its own, since a process loads a module once: it reports every module the
// import of its argument loads, in the order Node loads them.
const recorder = `import { register } from 'node:module'
import { MessageChannel, receiveMessageOnPort } from 'node:worker_threads'
const { port1, port2 } = new MessageChannel()
const hooks = 'let port\\n' +
  'export function initialize(data) { port = data.port }\\n' +
  'export async function load(url, context, next) { port.postMessage(url); return next(url, context) }\\n'
register('data:text/javascript,' + encodeURIComponent(hooks), { data: { port: port2 }, transferList: [port2] })
await import(process.argv[2])
const loaded = []
for (let message; (message = receiveMessageOnPort(port1)); ) loaded.push(message.message)
console.log(JSON.stringify(loaded))
`

let scratch: string
let project: string

// The files a module's import loads, as paths: the package's from its built directory, any other
// file from the given root, and a dependency by its specifier's URL.
function loaded(entry: string): { runtime: string[]; other: string[] } {
  const urls = JSON.parse(
    execFileSync(process.execPath, [join(scratch, 'recorder.mjs'), pathToFileURL(entry).href], {
      encoding: 'utf8',
    }),
  ) as string[]
  const runtime: string[] = []
  const other: string[] = []
  for (const url of urls) {
    if (!url.startsWith('file:')) continue
    const path = fileURLToPath(url)
    if (path.startsWith(`${built}/`)) runtime.push(relative(built, path))
    else if (path !== entry) other.push(path)
  }
  return { runtime: runtime.sort(), other }
}

// In a process of its own: the bundler's messages are not read right in a test's.
const bundled = (name: string, source: string): string => {
  writeFileSync(join(project, `${name}.js`), source)
  const bundler = pathToFileURL(join(repository, 'node_modules/tsup/dist/index.js')).href
  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { build } from ${JSON.stringify(bundler)}
await build({ entry: ['${name}.js'], outDir: 'bundled', format: 'esm', noExternal: [/./], outExtension: () => ({ js: '.mjs' }), config: false, silent: true })`,
    ],
    { cwd: project },
  )
  return readFileSync(join(project, 'bundled', `${name}.mjs`), 'utf8')
}

const evaluatorModules = (paths: readonly string[]): string[] =>
  paths.flatMap((path) =>
    path.startsWith('evaluator/') ? [path.slice('evaluator/'.length).replace(/\.js$/u, '.ts')] : [],
  )

// The modules of the evaluator and what each names of the others, from the declarations the
// package was written from: the graph the package's modules were divided by.
function moduleGraph(): { modules: Set<string>; reaches: (from: Iterable<string>) => Set<string> } {
  const split = typescriptEvaluatorSplit()
  const home = (path: string, name: string): string =>
    split.files.has(path) ? split.moduleOf(path, name)! : path
  const edges = new Map<string, Set<string>>()
  for (const file of typescriptEvaluator())
    for (const statement of file.statements) {
      if (statement.kind !== 'declaration') continue
      const from = home(file.path, statement.name)
      const targets = edges.get(from) ?? new Set()
      edges.set(from, targets)
      for (const [path, name] of statement.references) targets.add(home(path, name))
    }
  return {
    modules: new Set(edges.keys()),
    reaches: (from) => {
      const reached = new Set(from)
      const pending = [...reached]
      while (pending.length)
        for (const target of edges.get(pending.pop()!) ?? [])
          if (!reached.has(target)) {
            reached.add(target)
            pending.push(target)
          }
      return reached
    },
  }
}

// The files of the package a built module imports, as paths in the built directory.
function imports(path: string): string[] {
  const source = ts.createSourceFile(
    path,
    readFileSync(join(built, path), 'utf8'),
    ts.ScriptTarget.ES2022,
  )
  return source.statements.flatMap((statement) =>
    (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) &&
    statement.moduleSpecifier &&
    ts.isStringLiteral(statement.moduleSpecifier)
      ? [posix.join(posix.dirname(path), statement.moduleSpecifier.text)]
      : [],
  )
}

const builtModules = (): string[] =>
  readdirSync(built, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => relative(built, join(entry.parentPath, entry.name)))
    .sort()

// The modules that export every name of the evaluator or of the helpers. Nothing the generator
// writes and no other module of the package imports one, since it loads all it exports.
const whole = [
  'runtime.js',
  'evaluator/checkruntime/runtime.js',
  'evaluator/pg_catalog/operations.js',
]
const tables = [
  'evaluator/pg_catalog/timezone_tables.js',
  'evaluator/checkruntime/unicode_tables.js',
  'evaluator/regexengine/regex.js',
]

beforeAll(() => {
  buildTypescriptRuntime()
  scratch = mkdtempSync(join(tmpdir(), 'pgsid-isolation-'))
  writeFileSync(join(scratch, 'recorder.mjs'), recorder)
  // The golden project as JavaScript, each module compiled alone as a project without a bundler
  // compiles it, with the dependencies of this checkout.
  project = join(scratch, 'project')
  cpSync(goldens, project, { recursive: true })
  for (const entry of readdirSync(project, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.ts')) continue
    const path = join(entry.parentPath, entry.name)
    writeFileSync(
      path.replace(/\.ts$/u, '.js'),
      ts.transpileModule(readFileSync(path, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText,
    )
  }
  symlinkSync(join(repository, 'node_modules'), join(scratch, 'node_modules'))
})

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true })
})

describe('the modules of the package that need no evaluation', () => {
  it.each([
    ['queryable.js', ['queryable.js']],
    ['codecs.js', ['codecs.js', 'queryable.js']],
    [
      'array-codec.js',
      ['array-codec.js', 'array.js', 'codecs.js', 'composite.js', 'held-form.js', 'queryable.js'],
    ],
    [
      'composite-codec.js',
      [
        'array.js',
        'codecs.js',
        'composite-codec.js',
        'composite.js',
        'held-form.js',
        'queryable.js',
      ],
    ],
    [
      'range-codec.js',
      [
        'array.js',
        'codecs.js',
        'composite.js',
        'held-form.js',
        'queryable.js',
        'range-codec.js',
        'range.js',
      ],
    ],
    [
      'parameter-parts.js',
      ['array.js', 'composite.js', 'held-form.js', 'parameter-parts.js', 'range.js'],
    ],
    ['check-refinements.js', ['check-refinements.js']],
  ])('%s loads no module of the evaluator', (entry, expected) => {
    expect(loaded(join(built, entry)).runtime).toEqual(expected)
  })
})

const groups = ['boolean', 'integers', 'floats', 'text', 'bytes', 'identifiers']
// What a text value is made with: the conversion to the server's encoding, the settings that give
// it and the collation, whose parts are settings known to be valid, whether its order is implemented,
// and the error of one that is missing.
const textOwn = [
  'character-libraries.js',
  'pg/collation.js',
  'pg/must.js',
  'setting-arguments.js',
  'settings.js',
  'text-arguments.js',
  'text-encoding.js',
  'unanswered.js',
]

describe('the native values', () => {
  // A group's own modules: the group, the typed value's class, and for a group whose constructor
  // can refuse, the reading of the evaluator's refusal and the error it is.
  const own = (group: string): string[] =>
    loaded(join(built, `pg/${group}.js`)).runtime.filter((path) => !path.startsWith('evaluator/'))

  it.each(groups)(
    '%s loads no other group, and of the evaluator what its constructors reach',
    (group) => {
      const graph = moduleGraph()
      const { runtime } = loaded(join(built, `pg/${group}.js`))
      for (const other of groups.filter((item) => item !== group))
        expect(runtime).not.toContain(`pg/${other}.js`)
      expect(
        own(group).filter(
          (path) =>
            !['pg/typed.js', 'pg/refusal.js', 'queryable.js', `pg/${group}.js`].includes(path),
        ),
      ).toEqual(group === 'text' ? textOwn : [])
      const named = [`pg/${group}.js`, 'pg/refusal.js', ...textOwn].flatMap((path) =>
        runtime.includes(path) ? evaluatorModules(imports(path)) : [],
      )
      const reached = graph.reaches(named)
      expect(evaluatorModules(runtime).filter((path) => !reached.has(path))).toEqual([])
      for (const table of tables) expect(runtime).not.toContain(table)
      for (const module of whole) expect(runtime).not.toContain(module)
    },
  )

  it('needs no evaluator for the types that cannot refuse', () => {
    for (const group of ['boolean', 'bytes'])
      expect(loaded(join(built, `pg/${group}.js`)).runtime).toEqual(
        [`pg/${group}.js`, 'pg/typed.js'].sort(),
      )
  })

  it('are wrapped for the evaluator by a module that loads its values and the conversion of text alone', () => {
    const graph = moduleGraph()
    const { runtime } = loaded(join(built, 'wraps.js'))
    const own = ['pg/refusal.js', 'queryable.js', 'text-encoding.js', 'wraps.js']
    const reached = graph.reaches(own.flatMap((path) => evaluatorModules(imports(path))))
    expect(runtime.filter((path) => !path.startsWith('evaluator/'))).toEqual(own)
    expect(evaluatorModules(runtime).filter((path) => !reached.has(path))).toEqual([])
    expect(evaluatorModules(runtime).filter((path) => path.startsWith('pg_catalog/'))).toEqual([])
  })

  it('are all one module, which loads every group, the one table a timestamptz text needs and the engine of a path of regular expressions, and no part of the root', () => {
    const { runtime } = loaded(join(built, 'pg/index.js'))
    for (const group of [...groups, 'uuid', 'numeric']) expect(runtime).toContain(`pg/${group}.js`)
    const root = loaded(join(built, 'index.js')).runtime
    expect(root).toContain('settings.js')
    expect(root).toContain('version.js')
    for (const group of [...groups, 'uuid', 'numeric', 'index'])
      expect(root).not.toContain(`pg/${group}.js`)
    // A timestamptz read from any text by the settings reads a zone's rules; its value, which a
    // row holds, is of a module apart that reads none.
    const tablesOf = (path: string) =>
      tables.filter((table) => loaded(join(built, path)).runtime.includes(table))
    const zones = ['evaluator/pg_catalog/timezone_tables.js']
    expect(tablesOf('index.js')).toEqual([])
    // A path made of a text compiles its regular expressions, as the server does.
    const engine = ['evaluator/regexengine/regex.js']
    expect(tablesOf('pg/index.js')).toEqual([...zones, ...engine])
    expect(tablesOf('pg/jsonpath.js')).toEqual(engine)
    for (const path of ['pg/system.js', 'pg/oid-aliases.js', 'pg/aclitem.js'])
      expect(tablesOf(path), path).toEqual([])
    expect(tablesOf('pg/timestamptz.js')).toEqual(zones)
    for (const path of ['timestamptz.js', 'timestamptz-codec.js', 'pg/timestamp.js', 'pg/date.js'])
      expect(tablesOf(path), path).toEqual([])
    for (const module of whole) expect(runtime).not.toContain(module)
  })
})

describe("a schema's constants of its columns", () => {
  const columns = () => join(project, 'types/schema/public/columns.js')

  it('load the collations and the settings their parts are, and no module of the evaluator', () => {
    const { runtime, other } = loaded(columns())
    expect(runtime).toEqual([
      'character-libraries.js',
      'pg/collation.js',
      'pg/must.js',
      'settings.js',
    ])
    expect(other).toEqual([])
  })

  it('are dropped by a bundler where a program names none, and each apart from the others', () => {
    const index = JSON.stringify('./types/schema/public/columns.js')
    const unused = bundled('unused', `import * as all from ${index}\nconsole.log('done')\n`)
    expect(unused).toContain('done')
    expect(unused.length).toBeLessThan(200)
    const one = bundled(
      'one',
      `import { accounts } from ${index}\nconsole.log(accounts.display_name.collation.name)\n`,
    )
    expect(one).toContain('display_name')
    expect(one).not.toContain('en_US.utf8')
  })
})

describe("a schema's constants of its types", () => {
  it('are dropped by a bundler where a program names none, and each apart from the others', () => {
    const index = JSON.stringify('./types/schema/public/types.js')
    const unused = bundled('unused-types', `import * as all from ${index}\nconsole.log('done')\n`)
    expect(unused).toContain('done')
    expect(unused.length).toBeLessThan(200)
    const one = bundled(
      'one-type',
      `import { eventStateType } from ${index}\nconsole.log(eventStateType.check('ready', {}).ok)\n`,
    )
    expect(one).toContain('in-progress')
    expect(one).not.toContain('event_id')
    // Of the evaluator's functions, the reading of a label and the order of two.
    expect(
      [...one.matchAll(/^\/\/ .*\/evaluator\/pg_catalog\/(.*)\.js$/gmu)].map((match) => match[1]),
    ).toEqual(['enumeration', 'scalar_input'])
    const constants = bundled(
      'one-label',
      `import { eventState } from ${index}\nconsole.log(eventState.ready)\n`,
    )
    expect(constants).toContain('in-progress')
    expect(constants).not.toContain('evaluator/')
  })

  it("are the constructor of a domain with its own checks' evaluation alone", () => {
    const index = JSON.stringify('./types/schema/public/types.js')
    const made = bundled(
      'one-domain',
      `import { eventId } from ${index}\nconsole.log(eventId(1n).ok)\n`,
    )
    expect(made).toContain('event_id_check')
    for (const other of ['early_event_id', 'open_state', 'in-progress'])
      expect(made).not.toContain(other)
    // A query that is given a value of a domain and gives one back evaluates none of its checks.
    const queries = readdirSync(join(project, 'runtime/queries/events')).filter((name) =>
      name.endsWith('.js'),
    )
    const [reading] = queries.filter((name) => name === 'GetEvent.js')
    const read = bundled(
      'read-domain',
      `import { getEvent } from './runtime/queries/events/${reading}'\nconsole.log(getEvent)\n`,
    )
    expect(read).not.toContain('event_id_check')
    for (const name of queries)
      expect(
        [name, readFileSync(join(project, 'runtime/queries/events', name), 'utf8')].join(' '),
      ).not.toContain('DomainConstraints')
  })

  it('load of the package the element types they are made of', () => {
    const { runtime } = loaded(join(built, 'pg/element-types/integers.js'))
    expect(runtime.filter((path) => path.startsWith('pg/element-types/'))).toEqual([
      'pg/element-types/integers.js',
      'pg/element-types/reading.js',
    ])
    expect(runtime).not.toContain('pg/array.js')
  })
})

describe('the uuid', () => {
  // The uuid's own modules: its public module, the module of its class with what generated code
  // reads of it, the text wrap its constructor reads text through with the conversion that makes,
  // the typed NULL, and the refusal, the result that holds it and the value of one known good.
  const own = [
    'pg/must.js',
    'pg/refusal.js',
    'pg/results.js',
    'pg/typed.js',
    'pg/uuid.js',
    'queryable.js',
    'text-encoding.js',
    'uuid.js',
    'wraps.js',
  ]

  it('loads no native group, and of the evaluator what its functions reach', () => {
    const graph = moduleGraph()
    const { runtime } = loaded(join(built, 'pg/uuid.js'))
    for (const group of groups) expect(runtime).not.toContain(`pg/${group}.js`)
    expect(runtime.filter((path) => !path.startsWith('evaluator/'))).toEqual(own)
    const named = ['uuid.js', 'wraps.js', 'text-encoding.js', 'pg/refusal.js'].flatMap((path) =>
      evaluatorModules(imports(path)),
    )
    const reached = graph.reaches(named)
    expect(evaluatorModules(runtime).filter((path) => !reached.has(path))).toEqual([])
    // Its receive function is in the module of its output functions, apart from the other types'.
    expect(runtime).not.toContain('evaluator/pg_catalog/binary_receive.js')
    for (const table of tables) expect(runtime).not.toContain(table)
    for (const module of whole) expect(runtime).not.toContain(module)
  })

  it("has a codec that loads the uuid's class and the other codecs, and nothing more", () => {
    expect(loaded(join(built, 'uuid-codec.js')).runtime).toEqual(
      [
        // The typed NULL is the public module's alone.
        ...loaded(join(built, 'pg/uuid.js')).runtime.filter(
          (path) => !['pg/uuid.js', 'pg/typed.js'].includes(path),
        ),
        'codecs.js',
        'uuid-codec.js',
      ].sort(),
    )
  })
})

describe('the values kept as the server sent them', () => {
  // The evaluator's modules a program that reads a value and sends it on is bundled with.
  const reading = (name: string, module: string, codecs: readonly string[]): string[] => {
    const source = `import { ${codecs.flatMap((codec) => [`decode${codec}`, `encode${codec}`]).join(', ')} } from ${JSON.stringify(join(built, module))}
${codecs.map((codec) => `console.log(encode${codec}(decode${codec}(process.argv[2]), 'value'))`).join('\n')}\n`
    const bundle = bundled(name, source)
    for (const codec of codecs) expect(bundle).toContain(`function decode${codec}(`)
    return [...bundle.matchAll(/^\/\/ .*\/evaluator\/(.*)\.js$/gmu)].map((match) => match[1]!)
  }

  it.each([
    ['a path', 'jsonpath-codec.js', ['Jsonpath']],
    ['snapshots', 'snapshot-codec.js', ['PgSnapshot', 'TxidSnapshot']],
    ['an access privilege', 'aclitem-codec.js', ['Aclitem']],
    ["a cursor's name", 'refcursor-codec.js', ['Refcursor']],
  ])('%s: a program that reads and sends one bundles no parser', (_, module, codecs) => {
    const modules = reading(`reading-${module.replace('.js', '')}`, module, codecs)
    expect(modules.filter((path) => path.startsWith('pg_catalog/'))).toEqual([])
    expect(modules.filter((path) => path.startsWith('regexengine/'))).toEqual([])
  })
})

describe('the modules of the package that evaluate', () => {
  it('loads for a numeric the evaluator modules its functions reach, and no table', () => {
    const graph = moduleGraph()
    const { runtime } = loaded(join(built, 'pg/numeric.js'))
    // The numeric's own module, with the integer a scale is and what every value class rests on.
    expect(runtime.filter((path) => !path.startsWith('evaluator/'))).toEqual([
      'numeric.js',
      'pg/integers.js',
      'pg/must.js',
      'pg/numeric.js',
      'pg/refusal.js',
      'pg/results.js',
      'pg/typed.js',
      'queryable.js',
      'text-encoding.js',
      'wraps.js',
    ])
    const named = runtime
      .filter((path) => !path.startsWith('evaluator/'))
      .flatMap((path) => evaluatorModules(imports(path)))
    expect(named.length).toBeGreaterThan(0)
    const reached = graph.reaches(named)
    const evaluator = evaluatorModules(runtime)
    expect(evaluator.filter((path) => !reached.has(path))).toEqual([])
    for (const path of named) expect(evaluator).toContain(path)
    for (const table of tables) expect(runtime).not.toContain(table)
    for (const module of whole) expect(runtime).not.toContain(module)
    // What a numeric loads, as a share of every module of the package.
    const size = (paths: readonly string[]): number =>
      paths.reduce((total, path) => total + statSync(join(built, path)).size, 0)
    expect(
      size(runtime) / size(builtModules().filter((path) => !whole.includes(path))),
    ).toBeLessThan(0.25)
    // The numeric codec is the numeric's class and the other codecs, and nothing more.
    expect(loaded(join(built, 'numeric-codec.js')).runtime).toEqual(
      [
        ...runtime.filter((path) => path !== 'pg/numeric.js'),
        'codecs.js',
        'numeric-codec.js',
      ].sort(),
    )
  })

  it('loads for the functions of one source file what they reach, and no table they do not call', () => {
    const graph = moduleGraph()
    const { runtime } = loaded(join(built, 'evaluator/pg_catalog/uuid.js'))
    expect(evaluatorModules(runtime).sort()).toEqual(
      [...graph.reaches(['pg_catalog/uuid.ts'])].sort(),
    )
    for (const table of tables) expect(runtime).not.toContain(table)
    expect(runtime.filter((path) => path.startsWith('evaluator/pg_catalog/'))).toEqual([
      'evaluator/pg_catalog/uuid.js',
    ])
  })
})

describe('the evaluator as the package holds it', () => {
  it('is a module for each source file or cycle of them, importing as the declarations name', () => {
    const graph = moduleGraph()
    const modules = builtModules().filter((path) => path.startsWith('evaluator/'))
    const paths = modules.map((path) => path.slice('evaluator/'.length).replace(/\.js$/u, '.ts'))
    const files = typescriptEvaluator().map((file) => file.path)
    const divided = [...typescriptEvaluatorSplit().files]
    // Every module of the division is built, with each divided file's own module beside them.
    expect(paths.sort()).toEqual([...new Set([...graph.modules, ...files])].sort())
    for (const path of modules) {
      const own = path.slice('evaluator/'.length).replace(/\.js$/u, '.ts')
      if (divided.includes(own)) continue
      const reached = graph.reaches([own])
      // A module imports only what its declarations name, so loading it loads no more than they
      // reach: an import of a type alone is not in the built module.
      for (const target of evaluatorModules(imports(path))) expect(reached.has(target)).toBe(true)
    }
  })

  it('has no module that imports a module of every name', () => {
    for (const path of builtModules())
      for (const target of imports(path))
        expect([path, whole.includes(target)]).toEqual([path, false])
  })

  it('has no cycle among its modules', () => {
    const state = new Map<string, 'open' | 'done'>()
    const visit = (path: string, trail: readonly string[]): void => {
      if (state.get(path) === 'done') return
      if (state.get(path) === 'open')
        throw new Error(`The package's modules import in a cycle: ${[...trail, path].join(' -> ')}`)
      state.set(path, 'open')
      for (const target of imports(path)) visit(target, [...trail, path])
      state.set(path, 'done')
    }
    for (const path of builtModules()) visit(path, [])
  })

  it('keeps the time zone tables, the Unicode tables and the regular expression engine apart', () => {
    const importers = (table: string): string[] =>
      builtModules()
        .filter((path) => !whole.includes(path) && imports(path).includes(table))
        .map((path) => posix.basename(path, '.js'))
    for (const name of importers('evaluator/pg_catalog/timezone_tables.js'))
      expect(name).toMatch(/^timezone_/u)
    expect(importers('evaluator/checkruntime/unicode_tables.js')).toEqual(['unicode'])
    for (const name of importers('evaluator/regexengine/regex.js'))
      expect(name).toMatch(/^(?:regex|jsonpath)(?:_|$)/u)
  })
})

describe('generated modules', () => {
  const runtimeSpecifiers = (directory: string): Map<string, string[]> => {
    const found = new Map<string, string[]>()
    for (const entry of readdirSync(directory, { withFileTypes: true, recursive: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.ts')) continue
      const path = join(entry.parentPath, entry.name)
      for (const match of readFileSync(path, 'utf8').matchAll(/"(@pgsid\/runtime[^"]*)"/gu))
        found.set(match[1]!, [...(found.get(match[1]!) ?? []), path])
    }
    return found
  }

  it('name no module of every name, in any golden project', () => {
    const specifiers = runtimeSpecifiers(join(repository, 'tests/fixtures'))
    expect(specifiers.size).toBeGreaterThan(0)
    for (const module of whole)
      expect(
        specifiers.get(`@pgsid/runtime/internal/${module.replace(/\.js$/u, '')}`),
      ).toBeUndefined()
  })

  it("load for a query that evaluates nothing the query support, zod's acceptance and its columns' codecs alone", () => {
    const entry = join(project, 'runtime/queries/events/GetEvent.js')
    expect(readFileSync(entry, 'utf8')).toContain('decodeTimestamptz')
    const codecs = ['timestamptz-codec.js', 'json-codec.js', 'enum-codec.js'].flatMap(
      (path) => loaded(join(built, path)).runtime,
    )
    expect(codecs).toEqual(expect.arrayContaining(['codecs.js', 'queryable.js']))
    // The payload's JSON Schema is checked by a module that reads no document's text.
    const schema = loaded(join(built, 'json-schema.js')).runtime
    expect(schema).not.toContain('json-text.js')
    expect(loaded(entry).runtime).toEqual(
      [...new Set(['check-refinements.js', ...codecs, ...schema])].sort(),
    )
  })

  it("load for the version module the package's root and nothing beyond it", () => {
    expect(loaded(join(project, 'types/schema/pgsid/version.js')).runtime).toEqual(
      loaded(join(built, 'index.js')).runtime,
    )
  })

  it('load for an expression the evaluator modules its project evaluations name and reach', () => {
    const graph = moduleGraph()
    const entry = join(project, 'runtime/expressions/values/RoundedScore.js')
    const { runtime, other } = loaded(entry)
    const named = other
      .filter((path) => path.startsWith(`${project}/`))
      .concat(entry)
      .flatMap((path) =>
        [
          ...readFileSync(path, 'utf8').matchAll(
            /"@pgsid\/runtime\/internal\/evaluator\/([^"]+)"/gu,
          ),
        ].map((match) => `${match[1]!}.ts`),
      )
    expect(named.length).toBeGreaterThan(0)
    const numeric = graph.reaches(evaluatorModules(imports('numeric.js')))
    const reached = graph.reaches(named)
    for (const path of evaluatorModules(runtime))
      expect([path, reached.has(path) || numeric.has(path)]).toEqual([path, true])
    for (const module of whole) expect(runtime).not.toContain(module)
    expect(runtime).not.toContain('evaluator/regexengine/regex.js')
  })
})
