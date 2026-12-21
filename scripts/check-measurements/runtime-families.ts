import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { build } from 'tsup'
import ts from 'typescript'
import { splitQualifiedName } from '../../src/catalog/qualified-name.js'
import { pruneGoEvaluator, shippedGoEvaluator } from '../../src/codegen/go/evaluator.js'
import { printRustSource } from '../../src/codegen/rust/ast.js'
import {
  pruneRustEvaluator,
  rustCheckInputItems,
  rustEvaluatorModules,
  rustExpressionSupport,
} from '../../src/codegen/rust/evaluator.js'
import { checkEvaluatorRuntime } from '../../src/codegen/shared/check-evaluator-assets.js'
import { checkRustCallableNames } from '../../src/codegen/shared/check-rust-source.js'
import { typescriptEvaluator } from '../../src/codegen/typescript/evaluator.js'
import { callableIdentity } from '../../src/postgres/builtins/catalog.js'
import {
  builtinCallables,
  builtinMetadata,
  builtinTypeComparisons,
  builtinTypeIOs,
  builtinTypeResolution,
  functionMetadata,
} from '../../src/postgres/builtins/inventory.js'
import { pruneDescribedCheckTypescript } from '../../tools/check-transpiler/typescript/prune.js'
import { typescriptRuntimeName } from '../../tools/check-transpiler/typescript/split.js'
import { familyParts, polymorphicTypes } from './runtime-family-surfaces.js'

// What each type family's surface reaches of the evaluator, per target, and how the families'
// closures overlap: the measurement a split of the evaluator into modules follows. It reads the
// built evaluator assets and writes one Markdown report.

type Target = 'typescript' | 'go' | 'rust'
const targets: readonly Target[] = ['typescript', 'go', 'rust']
type File = { path: string; content: string }

// One target's evaluator as a graph of top-level declarations. `rust` names the nodes a source
// item is translated to, by `module::name`; `source` is the Rust file a node comes from.
interface Graph {
  target: Target
  bytes: number[]
  references: number[][]
  source: (string | undefined)[]
  label: string[]
  rust: Map<string, number[]>
  // Declarations that are types alone, which leave no code where types are erased.
  typesOnly: Set<number>
  // The files the target's own pruner writes for what the nodes reach.
  emit(nodes: readonly number[]): File[]
}

const sum = (values: Iterable<number>): number => {
  let total = 0
  for (const value of values) total += value
  return total
}
const size = (files: readonly File[]): number =>
  sum(files.map((file) => Buffer.byteLength(file.content)))
const push = <K, V>(map: Map<K, V[]>, key: K, value: V): void => {
  const list = map.get(key)
  if (list) list.push(value)
  else map.set(key, [value])
}

const runtime = checkEvaluatorRuntime()
const sourceOf = new Map<string, string>(
  runtime.items.map((item) => {
    const { module, name, sourceFile } = item as unknown as {
      module: string
      name: string
      sourceFile: string
    }
    return [`${module}::${name}`, sourceFile] as const
  }),
)
const translatedLanguageRuntime = 'language runtime (written per target)'

const typescriptPaths: Readonly<Record<string, string>> = {
  regex_engine: 'regexengine/regex.ts',
  checkruntime: 'checkruntime/runtime.ts',
  pg_catalog: 'pg_catalog/operations.ts',
}

function typescriptGraph(): Graph {
  const files = typescriptEvaluator()
  const nodes = new Map<string, number>()
  const graph: Graph = {
    target: 'typescript',
    bytes: [],
    references: [],
    source: [],
    label: [],
    rust: new Map(),
    typesOnly: new Set(),
    emit: (roots) => {
      const named = new Map<string, string[]>()
      for (const node of roots) {
        const [path, name] = graph.label[node]!.split('\0') as [string, string]
        push(named, path, name)
      }
      return pruneDescribedCheckTypescript(
        files.map((file) => ({ ...file, header: '' })),
        [
          {
            prefix: './evaluator/',
            source: [...named]
              .map(
                ([path, names]) =>
                  `import { ${names.join(', ')} } from './evaluator/${path.replace(/\.ts$/u, '.js')}'\n`,
              )
              .join(''),
          },
        ],
      )
    },
  }
  const pending: [number, readonly (readonly [string, string])[]][] = []
  const code = new Set<number>()
  for (const file of files)
    for (const statement of file.statements) {
      if (statement.kind === 'import') continue
      if (statement.kind === 'export')
        throw new Error(`${file.path} re-exports names, which this measurement does not follow`)
      const key = `${file.path}\0${statement.name}`
      let node = nodes.get(key)
      if (node === undefined) {
        node = graph.bytes.length
        nodes.set(key, node)
        graph.bytes.push(0)
        graph.references.push([])
        graph.source.push(
          file.path.startsWith('langruntime/') ? translatedLanguageRuntime : undefined,
        )
        graph.label.push(key)
      }
      graph.bytes[node]! += Buffer.byteLength(statement.text)
      if (/^(?:export )?(?:type|interface)\b/u.test(statement.text)) graph.typesOnly.add(node)
      else code.add(node)
      pending.push([node, statement.references])
    }
  for (const node of code) graph.typesOnly.delete(node)
  const inFile = new Map<string, number[]>()
  for (const [key, node] of nodes) push(inFile, key.split('\0')[0]!, node)
  for (const [node, references] of pending)
    for (const [path, name] of references) {
      if (name === '*') graph.references[node]!.push(...(inFile.get(path) ?? []))
      else {
        const target = nodes.get(`${path}\0${name}`)
        if (target === undefined) throw new Error(`The TypeScript evaluator has no ${name}`)
        graph.references[node]!.push(target)
      }
    }
  const declarers = (
    runtime.typescriptFacts as unknown as { declarers: Readonly<Record<string, string>> }
  ).declarers
  for (const [declared, item] of Object.entries(declarers)) {
    const name = declared.startsWith('sqlPgCatalog') ? typescriptRuntimeName(declared) : declared
    const node =
      nodes.get(`${typescriptPaths[item.split('::')[0]!]}\0${name}`) ??
      [...Object.values(typescriptPaths)]
        .map((path) => nodes.get(`${path}\0${name}`))
        .find((found) => found !== undefined)
    if (node === undefined) continue
    push(graph.rust, item, node)
    graph.source[node] ??= sourceOf.get(item)
  }
  return graph
}

const goModule = 'pgsid.invalid/evaluator'

// The Go evaluator pruned by the pruner the numeric asset is built with, which reads Go source:
// the whole evaluator is written out once and each measurement prunes that.
function goPruner(directory: string): (roots: readonly string[]) => File[] {
  const evaluator = shippedGoEvaluator()
  const input = join(directory, 'go-in')
  for (const file of pruneGoEvaluator(
    evaluator,
    evaluator.evaluator.flatMap((item) => item.names),
    goModule,
  )) {
    mkdirSync(dirname(join(input, file.path)), { recursive: true })
    writeFileSync(join(input, file.path), file.content)
  }
  const binary = join(directory, 'go-prune')
  const go = process.env['PGSID_GO_BINARY'] ?? 'go'
  execFileSync(go, ['build', '-o', binary, '.'], {
    cwd: fileURLToPath(new URL('../../tools/go-prune/', import.meta.url)),
    stdio: ['ignore', 'inherit', 'inherit'],
  })
  let run = 0
  return (roots) => {
    const output = join(directory, `go-out-${run++}`)
    execFileSync(binary, ['-in', input, '-out', output, '-module', goModule, ...roots], {
      stdio: ['ignore', 'inherit', 'inherit'],
    })
    const files = readdirSync(output, { recursive: true, encoding: 'utf8' })
      .filter((path) => path.endsWith('.go'))
      .sort()
      .map((path) => ({ path, content: readFileSync(join(output, path), 'utf8') }))
    rmSync(output, { recursive: true, force: true })
    return files
  }
}

function goGraph(prune: (roots: readonly string[]) => File[]): Graph {
  const evaluator = shippedGoEvaluator()
  const declared = new Map<string, number>()
  evaluator.evaluator.forEach((item, node) => {
    for (const name of item.names) declared.set(name, node)
  })
  const graph: Graph = {
    target: 'go',
    bytes: evaluator.evaluator.map((item) => Buffer.byteLength(item.source)),
    references: evaluator.evaluator.map((item) =>
      item.references.map((name) => {
        const node = declared.get(name)
        if (node === undefined) throw new Error(`The Go evaluator has no ${name}`)
        return node
      }),
    ),
    source: evaluator.evaluator.map((item) =>
      item.package === 'langruntime' ? translatedLanguageRuntime : item.file,
    ),
    label: evaluator.evaluator.map((item) => `${item.package}.${item.names[0]}`),
    rust: new Map(),
    typesOnly: new Set(),
    emit: (roots) => prune(roots.map((node) => graph.label[node]!)),
  }
  const declarers = (evaluator.goFacts as { declarers: Readonly<Record<string, string>> }).declarers
  for (const [name, item] of Object.entries(declarers)) {
    const node = declared.get(name)
    if (node === undefined) continue
    if (!graph.rust.get(item)?.includes(node)) push(graph.rust, item, node)
    graph.source[node] ??= sourceOf.get(item)
  }
  return graph
}

// The evaluator's modules holding what the roots reach, as the files of a module tree with a root
// declaring each.
function rustEvaluatorArtifacts(
  directory: string,
  roots: readonly string[],
): { path: string; content: string }[] {
  const modules = pruneRustEvaluator(roots)
  return [
    {
      path: join(directory, 'mod.rs'),
      content: modules.map((module) => `pub mod ${module.name};\n`).join(''),
    },
    ...modules.map((module) => ({
      path: join(directory, `${module.name}.rs`),
      content: module.source,
    })),
  ].map((file) => ({ ...file, content: printRustSource(file.content) }))
}

function rustGraph(): Graph {
  const modules = rustEvaluatorModules()
  const first = new Map<string, number>()
  const named = new Map<string, number[]>()
  const graph: Graph = {
    target: 'rust',
    bytes: [],
    references: [],
    source: [],
    label: [],
    rust: named,
    typesOnly: new Set(),
    emit: (roots) => rustEvaluatorArtifacts('evaluator', [...new Set(roots.map(label))]),
  }
  const label = (node: number): string => graph.label[node]!
  for (const module of modules) {
    first.set(module.name, graph.bytes.length)
    for (const item of module.items) {
      const key = `${module.name}::${item.name ?? ''}`
      if (item.name) push(named, key, graph.bytes.length)
      graph.bytes.push(Buffer.byteLength(item.text))
      graph.source.push(sourceOf.get(key))
      graph.label.push(key)
    }
  }
  for (const module of modules)
    module.items.forEach((item, index) => {
      graph.references[first.get(module.name)! + index] = [...item.names].flatMap((name) =>
        [module.name, ...module.dependencies].flatMap(
          (owner) => named.get(`${owner}::${name}`) ?? [],
        ),
      )
    })
  return graph
}

function closure(graph: Graph, roots: Iterable<number>): Uint8Array {
  const kept = new Uint8Array(graph.bytes.length)
  const pending = [...roots]
  while (pending.length) {
    const node = pending.pop()!
    if (kept[node]) continue
    kept[node] = 1
    for (const reference of graph.references[node]!) if (!kept[reference]) pending.push(reference)
  }
  return kept
}
const members = (set: Uint8Array): number[] => {
  const nodes: number[] = []
  set.forEach((kept, node) => {
    if (kept) nodes.push(node)
  })
  return nodes
}
const bytesOf = (graph: Graph, set: Uint8Array, only?: (node: number) => boolean): number =>
  sum(members(set).map((node) => (!only || only(node) ? graph.bytes[node]! : 0)))

// Which part of which family holds a type, `polymorphic` for a type that takes any family's
// value, and null for a type no value type exists for.
const partOfName = new Map(
  familyParts.flatMap((part) => part.types.map((type) => [type, part.part] as const)),
)
function partOfType(type: string): string | null {
  const { schema, name } = splitQualifiedName(type)
  if (schema !== 'pg_catalog') return null
  const explicit = partOfName.get(name)
  if (explicit) return explicit
  if (polymorphicTypes.has(name)) return 'polymorphic'
  const category = builtinTypeResolution(type)?.category
  if (category === 'A' || name === '_record') return 'arrays'
  if (category === 'R') return 'ranges'
  return null
}
const familyOfPart = new Map(familyParts.map((part) => [part.part, part.family] as const))

interface Signature {
  identity: string
  kind: 'function' | 'operator'
  name: string
  // The evaluator function, as `module::name`.
  item: string
  part: string
  // How the part was chosen: by the first argument, or, that being polymorphic or absent, by a
  // later argument or the result.
  chosenBy: 'first argument' | 'later argument' | 'result'
}

// The catalog callables a function library holds: operators and plain functions that are not
// volatile, that the evaluator implements, that are not a type's input or output, and whose
// every argument and result has a value type.
function librarySignatures(): { signatures: Signature[]; unplaced: string[] } {
  const implemented = checkRustCallableNames()
  const typeFunctions = new Set(
    builtinTypeIOs().flatMap((io) =>
      [io.input, io.output, io.send, io.receive, io.modifierInput].flatMap((name) => name ?? []),
    ),
  )
  const signatures: Signature[] = []
  const unplaced: string[] = []
  for (const callable of builtinCallables()) {
    if (callable.kind !== 'function' && callable.kind !== 'operator') continue
    if (callable.returnsSet) continue
    const identity = callableIdentity(callable)
    const implementation =
      callable.kind === 'operator' ? functionMetadata(callable.implementation) : callable
    if (implementation.volatility === 'v' || callable.volatility === 'v') continue
    if (!implemented.has(implementation.rustName)) continue
    if (typeFunctions.has(identity)) continue
    const parts = [...callable.args, callable.result].map(partOfType)
    if (parts.includes(null)) continue
    const own = parts.findIndex((part) => part !== 'polymorphic')
    if (own < 0) {
      unplaced.push(identity)
      continue
    }
    signatures.push({
      identity,
      kind: callable.kind,
      name: callable.name,
      item: `pg_catalog::${implementation.rustName}`,
      part: parts[own]!,
      chosenBy:
        own === parts.length - 1 &&
        callable.args.length < parts.length &&
        own >= callable.args.length
          ? 'result'
          : own === 0
            ? 'first argument'
            : 'later argument',
    })
  }
  return { signatures, unplaced }
}

// The evaluator's implementation of each type's input, output, send and receive, and of its default
// equality and ordering, by part.
function typeFunctionItems(): Map<string, Set<string>> {
  const implemented = checkRustCallableNames()
  const items = new Map<string, Set<string>>()
  for (const io of builtinTypeIOs()) {
    const part = partOfType(io.identity)
    if (!part || part === 'polymorphic') continue
    for (const identity of [io.input, io.output, io.send, io.receive]) {
      if (!identity) continue
      const { rustName } = functionMetadata(identity)
      if (!implemented.has(rustName)) continue
      if (!items.has(part)) items.set(part, new Set())
      items.get(part)!.add(`pg_catalog::${rustName}`)
    }
  }
  for (const comparison of builtinTypeComparisons()) {
    const part = partOfType(comparison.identity)
    if (!part || part === 'polymorphic') continue
    for (const identity of [comparison.equality, comparison.comparator]) {
      if (!identity) continue
      const callable = builtinMetadata(identity)
      const { rustName } =
        callable.kind === 'operator' ? functionMetadata(callable.implementation) : callable
      if (!implemented.has(rustName)) continue
      if (!items.has(part)) items.set(part, new Set())
      items.get(part)!.add(`pg_catalog::${rustName}`)
    }
  }
  return items
}

const itemNamed = (name: string): string => {
  const found = ['pg_catalog', 'checkruntime', 'regex_engine']
    .map((module) => `${module}::${name}`)
    .filter((item) => sourceOf.has(item))
  if (found.length !== 1)
    throw new Error(`The evaluator declares ${name} ${found.length} times; a surface names one`)
  return found[0]!
}

// A group of roots measured as one: a part, a family, or the signatures of one library name.
interface Group {
  name: string
  items: Set<string>
}

function nodesOf(graph: Graph, items: Iterable<string>): number[] {
  return [...items].flatMap((item) => {
    const nodes = graph.rust.get(item)
    if (!nodes) throw new Error(`The ${graph.target} evaluator has nothing translated from ${item}`)
    return nodes
  })
}

const percent = (part: number, whole: number, digits = 1): string =>
  whole ? `${((100 * part) / whole).toFixed(digits)}%` : 'n/a'
const kilobytes = (bytes: number): string => (bytes / 1000).toFixed(1)
// A column of numbers is set to the right, any other to the left.
const numeric = /^(?:[\d.,]+%?|n\/a|·|\d+\/\d+)?$/u
const table = (header: readonly string[], rows: readonly (readonly (string | number)[])[]) =>
  [
    `| ${header.join(' | ')} |`,
    `|${header
      .map((_, column) =>
        rows.every((row) => numeric.test(String(row[column] ?? ''))) ? '---:' : '---',
      )
      .join('|')}|`,
    ...rows.map((row) => `| ${row.join(' | ')} |`),
  ].join('\n')

const javascript = (files: readonly File[]): File[] =>
  files.map((file) => ({
    path: file.path.replace(/\.ts$/u, '.js'),
    content: ts.transpileModule(file.content, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    }).outputText,
  }))

function writeFiles(directory: string, files: readonly File[]): void {
  for (const file of files) {
    mkdirSync(dirname(join(directory, file.path)), { recursive: true })
    writeFileSync(join(directory, file.path), file.content)
  }
}

// How long Node takes to load a module and what it imports, each run in a process of its own so
// that no run finds the modules loaded: the median over the runs, in milliseconds.
const loadRuns = 15
const loadOnce = (entry: string): number =>
  Number(
    execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `const start = performance.now(); await import(${JSON.stringify(entry)}); console.log(performance.now() - start)`,
      ],
      { encoding: 'utf8' },
    ),
  )
const median = (times: number[]): number =>
  times.sort((left, right) => left - right)[Math.floor(times.length / 2)]!
const loadTime = (entry: string): number =>
  median(Array.from({ length: loadRuns }, () => loadOnce(entry)))
// Several modules timed in turn, so that what else the machine is doing falls on each alike.
function loadTimesInTurn(entries: readonly string[]): number[] {
  const times = entries.map((): number[] => [])
  for (let run = 0; run < loadRuns; run++)
    entries.forEach((entry, index) => times[index]!.push(loadOnce(entry)))
  return times.map(median)
}

async function bundled(entry: string, directory: string, minify: boolean): Promise<Buffer> {
  const outDir = join(directory, `bundle-${minify ? 'min' : 'plain'}`)
  await build({
    entry: { bundle: entry },
    outDir,
    format: ['esm'],
    platform: 'node',
    target: 'es2022',
    bundle: true,
    splitting: false,
    minify,
    treeshake: true,
    dts: false,
    sourcemap: false,
    clean: true,
    silent: true,
    config: false,
  })
  return readFileSync(join(outDir, 'bundle.js'))
}

// A module importing the named exports of evaluator files beneath `prefix` and using each.
const importer = (prefix: string, used: ReadonlyMap<string, readonly string[]>): string =>
  [...used]
    .map(
      ([path, names], index) =>
        `import { ${names.map((name) => `${name} as n${index}_${name}`).join(', ')} } from '${prefix}${path.replace(/\.ts$/u, '.js')}'\n` +
        `export const used${index} = [${names.map((name) => `n${index}_${name}`).join(', ')}]\n`,
    )
    .join('')

const handWrittenStart = '<!-- hand-written: kept when the report is regenerated -->'
const handWrittenEnd = '<!-- end of hand-written -->'

// The shortest chain of mentions from one declaration to another through the declarations that
// may be passed, shown by its ends.
function chain(
  graph: Graph,
  from: number,
  to: number,
  display: (node: number) => string,
  passes: (node: number) => boolean = () => true,
): string {
  const before = new Map<number, number>([[from, from]])
  const pending = [from]
  for (let at = 0; at < pending.length && !before.has(to); at++)
    for (const reference of graph.references[pending[at]!]!)
      if (!before.has(reference)) {
        before.set(reference, pending[at]!)
        if (passes(reference)) pending.push(reference)
      }
  const path = [to]
  while (path[0] !== from) path.unshift(before.get(path[0]!)!)
  const shown = path.length > 4 ? [path[0]!, path[1]!, -1, path.at(-2)!, path.at(-1)!] : path
  return shown.map((node) => (node < 0 ? '…' : display(node))).join(' → ')
}

async function report(work: string, output: string): Promise<string> {
  const graphs: Record<Target, Graph> = {
    typescript: typescriptGraph(),
    go: goGraph(goPruner(work)),
    rust: rustGraph(),
  }
  const { signatures, unplaced } = librarySignatures()
  const typeFunctions = typeFunctionItems()
  // Roots: a family's whole surface, and its value surface, which leaves the library out.
  const valueItems = (part: (typeof familyParts)[number]): string[] => [
    ...part.surface.map(itemNamed),
    ...(typeFunctions.get(part.part) ?? []),
  ]
  const parts: Group[] = familyParts.map((part) => ({
    name: part.part,
    items: new Set([
      ...valueItems(part),
      ...signatures.filter((signature) => signature.part === part.part).map((s) => s.item),
    ]),
  }))
  const familyNames = [...new Set(familyParts.map((part) => part.family))]
  const grouped = (items: (part: (typeof familyParts)[number]) => Iterable<string>): Group[] =>
    familyNames.map((family) => ({
      name: family,
      items: new Set(
        familyParts.filter((part) => part.family === family).flatMap((part) => [...items(part)]),
      ),
    }))
  const families = grouped((part) => parts.find((group) => group.name === part.part)!.items)
  const valueSurfaces = new Map(grouped(valueItems).map((group) => [group.name, group]))
  const everything: Group = {
    name: 'all families',
    items: new Set(families.flatMap((family) => [...family.items])),
  }
  const owners = new Map<string, string[]>()
  for (const family of families) for (const item of family.items) push(owners, item, family.name)
  const sharedRoots = [...owners].filter(([, names]) => names.length > 1)

  const lines: string[] = []
  const say = (...blocks: string[]) => lines.push(...blocks.flatMap((block) => [block, '']))

  // Per target: the closure of each family, the core, and the whole.
  const closures = new Map<Target, Map<string, Uint8Array>>()
  const cores = new Map<Target, Uint8Array>()
  const emitted = new Map<string, number>()
  // A size is what the target's pruner writes; the sets above are this script's own reading of
  // the same declarations, so the two must agree but for the notices and imports a file begins
  // with.
  const furthest = new Map<Target, number>()
  const measure = (graph: Graph, name: string, nodes: readonly number[]): number => {
    const key = `${graph.target}\0${name}`
    if (!emitted.has(key)) {
      const written = nodes.length ? size(graph.emit(nodes)) : 0
      const reached = bytesOf(graph, closure(graph, nodes))
      const apart = Math.abs(written - reached)
      if (apart > 0.03 * written + 16000)
        throw new Error(
          `The ${graph.target} pruner writes ${written} bytes for ${name}, where its roots reach ${reached}`,
        )
      furthest.set(graph.target, Math.max(furthest.get(graph.target) ?? 0, apart))
      emitted.set(key, written)
    }
    return emitted.get(key)!
  }
  for (const target of targets) {
    const graph = graphs[target]
    const own = new Map<string, Uint8Array>()
    for (const group of [...families, everything])
      own.set(group.name, closure(graph, nodesOf(graph, group.items)))
    closures.set(target, own)
    const core = new Uint8Array(graph.bytes.length).fill(1)
    for (const family of families)
      own.get(family.name)!.forEach((kept, node) => {
        if (!kept) core[node] = 0
      })
    cores.set(target, core)
  }
  const allNodes = (target: Target): number[] => graphs[target].bytes.map((_, node) => node)
  const whole = (target: Target): number => measure(graphs[target], 'whole', allNodes(target))
  const typescript = graphs.typescript
  const typescriptClosures = closures.get('typescript')!
  const typescriptCore = cores.get('typescript')!
  const outsideCore = (node: number): boolean => !typescriptCore[node]
  const familyNodes = new Map(
    families.map((family) => [family.name, nodesOf(typescript, family.items)] as const),
  )
  // The family whose root a TypeScript declaration is, and whether the root is a function.
  const ownerOf = new Map<number, string>()
  const functionRoots = new Set<number>()
  for (const family of families)
    for (const item of family.items)
      for (const node of typescript.rust.get(item) ?? []) {
        if (!ownerOf.has(node)) ownerOf.set(node, family.name)
        if (!typescript.typesOnly.has(node)) functionRoots.add(node)
      }
  const rustNames = new Map<number, string>()
  for (const [item, nodes] of typescript.rust)
    for (const node of nodes) if (!rustNames.has(node)) rustNames.set(node, item.split('::')[1]!)
  // A declaration by its name in the evaluator's source; the copy or equality the translation
  // adds for a type, by its own name.
  const display = (node: number): string => {
    const own = typescript.label[node]!.split('\0')[1]!
    const source = rustNames.get(node)
    return `\`${source && !/^(?:copy|equal)[A-Z]/u.test(own) ? source : own}\``
  }
  const rootClosures = new Map<number, Uint8Array>()
  const rootClosure = (node: number): Uint8Array => {
    if (!rootClosures.has(node)) rootClosures.set(node, closure(typescript, [node]))
    return rootClosures.get(node)!
  }
  const ownFunctionRoots = (family: string): number[] =>
    [...new Set(familyNodes.get(family)!)].filter(
      (node) => ownerOf.get(node) === family && functionRoots.has(node),
    )

  say(
    '# Evaluator closures by type family',
    `Written by \`node --import tsx scripts/check-measurements/runtime-families.ts <path>\` (\`pnpm check-rust:measure-families\` writes it under \`artifacts/\`) from the built evaluator assets (\`pnpm check-rust:build-wasm\`). Every number below the hand-written part is measured by that command unless its line says estimated. Sizes are bytes of source text in UTF-8, shown in kB (1 kB = 1,000 bytes). Times are milliseconds on the machine that ran the command and change from run to run.`,
  )
  let kept = '\n\n'
  try {
    const existing = readFileSync(output, 'utf8')
    const start = existing.indexOf(handWrittenStart)
    const end = existing.indexOf(handWrittenEnd)
    if (start >= 0 && end > start) kept = existing.slice(start + handWrittenStart.length, end)
  } catch {
    // No earlier report: nothing to keep.
  }
  say(handWrittenStart + kept + handWrittenEnd)

  // Method.
  const chosen = (by: Signature['chosenBy']) =>
    signatures.filter((signature) => signature.chosenBy === by).length
  say(
    '## Method',
    `- **Roots.** A family's roots are (a) the evaluator items its family document names for its stored form, constructors, accessors, comparisons and wire form, listed in \`scripts/check-measurements/runtime-family-surfaces.ts\`; (b) the evaluator's implementation of the input, output, send and receive function of each of its types, and of each type's default equality operator and ordering function, from the type inventories; (c) the library signatures it holds. (a) and (b) together are the family's **value surface**. A library signature is a catalog operator or plain function that returns no set, is not volatile, is implemented by the evaluator, is not a type's input or output function, and whose arguments and result all have a value type. It belongs to the family of its first argument; where that is polymorphic, to the first later argument that is not, and then to the result.`,
    `- **Library signatures:** ${signatures.length} (${signatures.filter((s) => s.kind === 'operator').length} operators, ${signatures.filter((s) => s.kind === 'function').length} functions), calling ${new Set(signatures.map((s) => s.item)).size} distinct evaluator functions. Placed by the first argument: ${chosen('first argument')}; by a later argument because the first is polymorphic: ${chosen('later argument')}; by the result: ${chosen('result')}. Left out because every argument and the result are polymorphic: ${unplaced.length}. Evaluator items that are a root of more than one family: ${sharedRoots.length}${sharedRoots.length ? ` (${sharedRoots.map(([item, names]) => `\`${item.split('::')[1]}\`: ${names.join(', ')}`).join('; ')})` : ''}.`,
    `- **Closure.** Everything the roots reach through the names each top-level declaration mentions, which is how each target's pruner decides what a project is given. A mention of a type counts as a mention of a function does. Sets are computed on the declarations of the shipped assets (\`typescript.json.gz\`, \`go.json.gz\`, \`rust.json.gz\`).`,
    `- **Sizes.** The bytes each target's own pruner writes for the roots: \`pruneDescribedCheckTypescript\` (what \`checkTypescriptArtifacts\` prunes with), \`tools/go-prune\` over the whole Go evaluator written to disk, and \`rustEvaluatorArtifacts\`. JavaScript is the pruned TypeScript through \`ts.transpileModule\`, as the generator's own copy is built; gzip is at the default level.`,
    `- **Shared core.** The declarations in every family's closure. \`unknown-types\` has no evaluator surface, so it has no closure and is not a row below.`,
  )

  // Whole evaluator.
  const emittedWhole = new Map(
    targets.map((target) => [target, graphs[target].emit(allNodes(target))] as const),
  )
  const wholeJavascript = javascript(emittedWhole.get('typescript')!)
  const moduleBytes = (target: Target, path: string): number =>
    Buffer.byteLength(emittedWhole.get(target)!.find((file) => file.path === path)?.content ?? '')
  say(
    '## The whole evaluator',
    table(
      ['Target', 'Source text, kB', 'Declarations'],
      [
        ...targets.map((target) => [target, kilobytes(whole(target)), graphs[target].bytes.length]),
        ['JavaScript (from TypeScript)', kilobytes(size(wholeJavascript)), ''],
        [
          'JavaScript, gzip',
          kilobytes(sum(wholeJavascript.map((file) => gzipSync(file.content).length))),
          '',
        ],
      ],
    ),
    `These are what each pruner writes when given every declaration. The assets' own texts, \`gzip -dc <target>.txt.gz | wc -c\`: ${targets.map((target) => `${target} ${kilobytes(sum(graphs[target].bytes) + (target === 'rust' ? rustBesideEvaluator() : target === 'typescript' ? typescriptImports() : 0))} kB`).join(', ')}; the Rust text also holds the hand-written files generated Rust carries beside the evaluator.`,
    'Per translated module, kB:',
    table(
      ['Module', 'TypeScript', 'JavaScript', 'Go', 'Rust'],
      (
        [
          ['pg_catalog', 'pg_catalog/operations', 'evaluator/pg_catalog.rs'],
          ['checkruntime', 'checkruntime/runtime', 'evaluator/checkruntime.rs'],
          ['regex engine', 'regexengine/regex', 'evaluator/regex_engine.rs'],
          ['language runtime', 'langruntime/runtime', ''],
        ] as const
      ).map(([name, path, rustPath]) => [
        name,
        kilobytes(moduleBytes('typescript', `${path}.ts`)),
        kilobytes(
          Buffer.byteLength(
            wholeJavascript.find((file) => file.path === `${path}.js`)?.content ?? '',
          ),
        ),
        kilobytes(moduleBytes('go', `${path}.go`)),
        rustPath ? kilobytes(moduleBytes('rust', rustPath)) : 'n/a',
      ]),
    ),
  )

  // Family closures.
  const emittedJavascript = new Map<string, File[]>()
  const javascriptOf = (name: string, group: Group): File[] => {
    if (!emittedJavascript.has(name))
      emittedJavascript.set(name, javascript(typescript.emit(nodesOf(typescript, group.items))))
    return emittedJavascript.get(name)!
  }
  say(
    '## Closure of each family',
    'Roots are distinct evaluator items. A share is of the whole evaluator in that target.',
    table(
      [
        'Family',
        'Roots',
        'Library signatures',
        'TypeScript, kB',
        'share',
        'JavaScript, kB',
        'JS gzip, kB',
        'Go, kB',
        'share',
        'Rust, kB',
        'share',
      ],
      [...families, everything].map((family) => {
        const sizes = targets.map((target) =>
          measure(graphs[target], family.name, nodesOf(graphs[target], family.items)),
        )
        const scripts = javascriptOf(family.name, family)
        return [
          family.name,
          family.items.size,
          family === everything
            ? signatures.length
            : signatures.filter((s) => familyOfPart.get(s.part) === family.name).length,
          kilobytes(sizes[0]!),
          percent(sizes[0]!, whole('typescript')),
          kilobytes(size(scripts)),
          kilobytes(sum(scripts.map((file) => gzipSync(file.content).length))),
          kilobytes(sizes[1]!),
          percent(sizes[1]!, whole('go')),
          kilobytes(sizes[2]!),
          percent(sizes[2]!, whole('rust')),
        ]
      }),
    ),
  )

  // The value surface alone.
  const valueClosures = new Map(
    [...valueSurfaces].map(
      ([name, group]) => [name, closure(typescript, nodesOf(typescript, group.items))] as const,
    ),
  )
  const others = (family: string, held: Uint8Array, functionsOnly: boolean): string =>
    families
      .filter((other) => other.name !== family)
      .map((other) => ({
        name: other.name,
        count: new Set(
          familyNodes
            .get(other.name)!
            .filter(
              (node) =>
                held[node] &&
                ownerOf.get(node) === other.name &&
                functionRoots.has(node) === functionsOnly,
            ),
        ).size,
      }))
      .filter((other) => other.count)
      .map((other) => `${other.name} ${other.count}`)
      .join(', ') || 'none'
  say(
    '## Closure of each value surface alone',
    "What a family's value code reaches when the library is left out: its constructors, accessors, wrap, input, output, send and receive, and its default equality and ordering. The last two columns count the roots of other families the closure holds (TypeScript): functions it calls, and value types it mentions.",
    table(
      [
        'Family',
        'Roots',
        'TypeScript, kB',
        'share',
        'JavaScript, kB',
        'Go, kB',
        'Rust, kB',
        'Functions of other families',
        'Value types of other families',
      ],
      families.map((family) => {
        const group = valueSurfaces.get(family.name)!
        const sizes = targets.map((target) =>
          measure(graphs[target], `value ${family.name}`, nodesOf(graphs[target], group.items)),
        )
        return [
          family.name,
          group.items.size,
          kilobytes(sizes[0]!),
          percent(sizes[0]!, whole('typescript')),
          kilobytes(size(javascriptOf(`value ${family.name}`, group))),
          kilobytes(sizes[1]!),
          kilobytes(sizes[2]!),
          others(family.name, valueClosures.get(family.name)!, true),
          others(family.name, valueClosures.get(family.name)!, false),
        ]
      }),
    ),
    "Parts of the families that hold several kinds of type (TypeScript, kB; a part's roots are those of its own types only):",
    table(
      ['Family', 'Part', 'Roots', 'Whole surface, kB', 'share', 'Value surface, kB'],
      familyParts
        .filter((part) => part.family !== part.part)
        .map((part) => {
          const group = parts.find((candidate) => candidate.name === part.part)!
          const bytes = measure(typescript, `part ${part.part}`, nodesOf(typescript, group.items))
          return [
            part.family,
            part.part,
            group.items.size,
            kilobytes(bytes),
            percent(bytes, whole('typescript')),
            kilobytes(
              measure(typescript, `value part ${part.part}`, nodesOf(typescript, valueItems(part))),
            ),
          ]
        }),
    ),
  )

  // The shared core and the stop condition.
  const coreRows = targets.map((target) => {
    const core = members(cores.get(target)!)
    return { target, bytes: measure(graphs[target], 'core', core), declarations: core.length }
  })
  const coreSources = new Map<string, number>()
  for (const node of members(typescriptCore)) {
    const source = typescript.source[node] ?? 'unknown'
    coreSources.set(source, (coreSources.get(source) ?? 0) + typescript.bytes[node]!)
  }
  const worst = coreRows.reduce((left, right) =>
    left.bytes / whole(left.target) > right.bytes / whole(right.target) ? left : right,
  )
  const reachedBy = new Uint16Array(typescript.bytes.length)
  const reachedMask = new Uint32Array(typescript.bytes.length)
  families.forEach((family, index) =>
    typescriptClosures.get(family.name)!.forEach((keptNode, node) => {
      if (keptNode) {
        reachedBy[node]!++
        reachedMask[node]! |= 1 << index
      }
    }),
  )
  const atLeast = (count: number): number =>
    sum(typescript.bytes.filter((_, node) => reachedBy[node]! >= count))
  const declarationBytes = sum(typescript.bytes)
  const pieces = new Map<number, number>()
  reachedMask.forEach((mask, node) => {
    if (reachedBy[node]! > 1) pieces.set(mask, (pieces.get(mask) ?? 0) + typescript.bytes[node]!)
  })
  const namesIn = (mask: number): string => {
    const inside = families.filter((_, index) => mask & (1 << index)).map((family) => family.name)
    const missing = families.filter((_, index) => !(mask & (1 << index))).map((f) => f.name)
    return inside.length > families.length / 2
      ? `all but ${missing.join(', ') || 'none'}`
      : inside.join(', ')
  }
  say(
    '## Shared core and the stop condition',
    table(
      ['Target', 'Core, kB', 'Declarations', 'Share of the whole evaluator'],
      coreRows.map((row) => [
        row.target,
        kilobytes(row.bytes),
        row.declarations,
        percent(row.bytes, whole(row.target), 3),
      ]),
    ),
    `What the TypeScript core is made of, by source: ${[...coreSources]
      .sort((left, right) => right[1] - left[1])
      .map(
        ([source, bytes]) =>
          `\`${source.replace('crates/check-evaluator/src/', '')}\` ${kilobytes(bytes)} kB`,
      )
      .join(', ')}.`,
    `**Stop condition** ("the shared core is most of the evaluator, so that a split would save little"): **${worst.bytes / whole(worst.target) > 0.5 ? 'met' : 'not met'}.** The core is at most ${percent(worst.bytes, whole(worst.target), 3)} of the evaluator (${worst.target}, ${kilobytes(worst.bytes)} kB of ${kilobytes(whole(worst.target))} kB); "most" is read as more than half.`,
    `How widely code is shared (TypeScript, bytes of declarations reached by at least that many of the ${families.length} families; the last line is the core):`,
    table(
      ['Reached by at least', 'kB', 'Share of all declarations'],
      [1, 2, 3, 5, Math.ceil(families.length / 2), families.length - 2, families.length].map(
        (count) => [
          `${count} ${count === 1 ? 'family' : 'families'}`,
          kilobytes(atLeast(count)),
          percent(atLeast(count), declarationBytes),
        ],
      ),
    ),
    `Reached by no family: ${kilobytes(declarationBytes - atLeast(1))} kB (${percent(declarationBytes - atLeast(1), declarationBytes)}). That is what the library leaves out: aggregates, window and set-returning functions, volatile callables, and what only generated checks call.`,
    'The largest pieces of code that more than one family reaches, each the declarations reached by exactly that set of families (TypeScript):',
    table(
      ['Reached by exactly', 'kB'],
      [...pieces]
        .sort((left, right) => right[1] - left[1])
        .slice(0, 16)
        .map(([mask, bytes]) => [namesIn(mask), kilobytes(bytes)]),
    ),
  )

  // Components kept or dropped as units.
  const fromSource =
    (holds: (source: string) => boolean) =>
    (graph: Graph): Uint8Array =>
      Uint8Array.from(graph.source, (source) => (source !== undefined && holds(source) ? 1 : 0))
  // A component's declarations, and those a root must reach to count as reaching it.
  interface Component {
    name: string
    nodes: (graph: Graph) => Uint8Array
    marks?: (graph: Graph) => number[]
  }
  const components: readonly Component[] = [
    { name: 'time zone tables', nodes: fromSource((s) => s === 'generated/timezone_tables.rs') },
    {
      name: 'time zone code (`timezone*.rs`)',
      nodes: fromSource((source) => /\/timezone(?:_|\.rs$)/u.test(source)),
    },
    { name: 'Unicode tables', nodes: fromSource((s) => s === 'generated/unicode_tables.rs') },
    { name: 'regex engine', nodes: fromSource((s) => s === 'crates/regex-engine/src/lib.rs') },
    { name: 'language runtime', nodes: fromSource((s) => s === translatedLanguageRuntime) },
    {
      name: 'the container element (`ArrayElement`) and all it holds',
      nodes: (graph) => closure(graph, nodesOf(graph, ['checkruntime::ArrayElement'])),
      marks: (graph) => nodesOf(graph, ['checkruntime::ArrayElement']),
    },
  ]
  const rootsReaching = (family: string, component: Component): number[] => {
    const inside = component.marks?.(typescript) ?? members(component.nodes(typescript))
    return [...new Set(familyNodes.get(family)!)]
      .filter((node) => ownerOf.get(node) === family)
      .filter((node) => {
        const reached = rootClosure(node)
        return inside.some((member) => reached[member])
      })
  }
  const narrowest = (nodes: readonly number[], count: number): number[] =>
    [...nodes]
      .sort(
        (left, right) =>
          bytesOf(typescript, rootClosure(left)) - bytesOf(typescript, rootClosure(right)),
      )
      .slice(0, count)
  say(
    '## Components that are kept or dropped together',
    "Bytes of the declarations of each component, and the families whose closure holds any of it: the share of the component held, and how many of the family's own roots reach it (TypeScript).",
    table(
      ['Component', 'TypeScript, kB', 'Go, kB', 'Rust, kB', 'Reached by'],
      components.map((component) => {
        const inside = component.nodes(typescript)
        const total = bytesOf(typescript, inside)
        const reaching = families
          .map((family) => ({
            name: family.name,
            bytes: bytesOf(typescript, typescriptClosures.get(family.name)!, (n) => !!inside[n]),
            roots: rootsReaching(family.name, component).length,
            of: new Set(familyNodes.get(family.name)!.filter((n) => ownerOf.get(n) === family.name))
              .size,
          }))
          .filter((family) => family.roots > 0)
        return [
          component.name,
          kilobytes(total),
          kilobytes(bytesOf(graphs.go, component.nodes(graphs.go))),
          kilobytes(bytesOf(graphs.rust, component.nodes(graphs.rust))),
          reaching.length === families.length
            ? `every family, each holding ${percent(Math.min(...reaching.map((f) => f.bytes)), total)} to ${percent(Math.max(...reaching.map((f) => f.bytes)), total)} of it`
            : reaching
                .map((f) => `${f.name} ${percent(f.bytes, total)} (${f.roots} of ${f.of})`)
                .join(', ') || 'none',
        ]
      }),
    ),
    'The roots that reach the time zone tables and the regex engine with the least other code, three per family:',
    ...components
      .filter((c) => c.name === 'time zone tables' || c.name === 'regex engine')
      .map(
        (component) =>
          `- **${component.name}:** ${
            families
              .map((family) => ({
                name: family.name,
                roots: narrowest(rootsReaching(family.name, component), 3),
              }))
              .filter((family) => family.roots.length)
              .map((family) => `${family.name}: ${family.roots.map(display).join(', ')}`)
              .join('; ') || 'none'
          }.`,
      ),
  )

  // Dependency graph.
  const outside = (family: string): number =>
    bytesOf(typescript, typescriptClosures.get(family)!, outsideCore)
  const pair = (from: string, to: string): string => `${from}\0${to}`
  const overlapShare = new Map<string, number>()
  const enteredShare = new Map<string, number>()
  const enteredRoots = new Map<string, number[]>()
  for (const from of families)
    for (const to of families) {
      if (from === to) continue
      const left = typescriptClosures.get(from.name)!
      const right = typescriptClosures.get(to.name)!
      const total = outside(to.name)
      const roots = ownFunctionRoots(to.name).filter((node) => left[node] && outsideCore(node))
      enteredRoots.set(pair(from.name, to.name), roots)
      overlapShare.set(
        pair(from.name, to.name),
        total ? bytesOf(typescript, left, (node) => !!right[node] && outsideCore(node)) / total : 0,
      )
      enteredShare.set(
        pair(from.name, to.name),
        total ? bytesOf(typescript, closure(typescript, roots), outsideCore) / total : 0,
      )
    }
  const short = (name: string): string => (name.length > 7 ? `${name.slice(0, 6)}.` : name)
  say(
    '## Dependency graph between families',
    'Measured on TypeScript, the one target the split is required of, on the whole surface of each family, with the core taken out of every closure. Two numbers per ordered pair:',
    "- **overlap**: the share of the column family's closure that is also in the row family's closure. It counts code neither family owns, such as a parser both use, and code both reach through the container element.",
    "- **entered**: the share of the column family's closure that the row family reaches through the column family's own functions: its functions, and the copy and equality of its value types. This is the row family calling the column family.",
    "Each cell is `overlap/entered`, in percent of the column family's closure outside the core; a blank cell is under 0.5% for both.",
    table(
      ['row reaches column', ...families.map((family) => short(family.name))],
      families.map((from) => [
        from.name,
        ...families.map((to) => {
          if (from === to) return '·'
          const shared = overlapShare.get(pair(from.name, to.name))!
          const called = enteredShare.get(pair(from.name, to.name))!
          return shared < 0.005 && called < 0.005
            ? ''
            : `${Math.round(shared * 100)}/${Math.round(called * 100)}`
        }),
      ]),
    ),
  )

  const names = families.map((family) => family.name)
  const grouping = (edge: (from: string, to: string) => boolean): string[][] => {
    const reach = new Map(names.map((name) => [name, new Set([name])]))
    for (let changed = true; changed;) {
      changed = false
      for (const from of names)
        for (const to of names)
          if (from !== to && edge(from, to))
            for (const further of reach.get(to)!)
              if (!reach.get(from)!.has(further)) {
                reach.get(from)!.add(further)
                changed = true
              }
    }
    const modules: string[][] = []
    for (const name of names)
      if (!modules.some((module) => module.includes(name)))
        modules.push(
          names.filter((other) => reach.get(name)!.has(other) && reach.get(other)!.has(name)),
        )
    return modules
  }
  // Edges and cycles, between the value surface and the library of each family.
  interface Unit {
    name: string
    family: string
    nodes: number[]
    reached: Uint8Array
  }
  // What any value surface reaches is beneath every library, so a library function found there
  // is counted to its family's value surface: left in the library it would make the value
  // surface that calls it import the library.
  const beneath = closure(
    typescript,
    families.flatMap((family) => nodesOf(typescript, valueSurfaces.get(family.name)!.items)),
  )
  // Each root belongs to one unit: the value surface that names it, in the order of the families
  // where two do, and otherwise the family whose library holds it.
  const unitNodes = new Map<string, number[]>()
  const placed = new Set<number>()
  const place = (unit: string, nodes: Iterable<number>, only: (node: number) => boolean): void => {
    for (const node of nodes)
      if (!placed.has(node) && only(node)) {
        placed.add(node)
        push(unitNodes, unit, node)
      }
  }
  for (const family of families)
    place(family.name, nodesOf(typescript, valueSurfaces.get(family.name)!.items), () => true)
  const lowered = new Map<string, number[]>()
  for (const family of families) {
    const before = unitNodes.get(family.name)?.length ?? 0
    place(family.name, familyNodes.get(family.name)!, (node) => !!beneath[node])
    lowered.set(family.name, (unitNodes.get(family.name) ?? []).slice(before))
    place(`${family.name} library`, familyNodes.get(family.name)!, () => true)
  }
  const unitOf = new Map<number, string>()
  for (const [unit, nodes] of unitNodes) for (const node of nodes) unitOf.set(node, unit)
  // What a unit's roots reach without passing through another unit's root: the other units'
  // roots found are what the unit calls itself, not through a unit between them.
  const reachedDirectly = (unit: string, roots: readonly number[]): Uint8Array => {
    const kept = new Uint8Array(typescript.bytes.length)
    const pending = [...roots]
    while (pending.length) {
      const node = pending.pop()!
      if (kept[node]) continue
      kept[node] = 1
      if ((unitOf.get(node) ?? unit) !== unit) continue
      for (const reference of typescript.references[node]!)
        if (!kept[reference]) pending.push(reference)
    }
    return kept
  }
  const units: Unit[] = families.flatMap((family) =>
    [family.name, `${family.name} library`].flatMap((name) => {
      const nodes = unitNodes.get(name)
      return nodes
        ? [{ name, family: family.name, nodes, reached: reachedDirectly(name, nodes) }]
        : []
    }),
  )
  const callable = (unit: Unit): number[] =>
    unit.nodes.filter((node) => functionRoots.has(node) && outsideCore(node))
  const called = new Map<string, number[]>()
  for (const from of units)
    for (const to of units)
      if (from !== to)
        called.set(
          pair(from.name, to.name),
          callable(to).filter((node) => from.reached[node]),
        )
  const unitCalls = (from: Unit, to: Unit): boolean =>
    called.get(pair(from.name, to.name))!.length > 0
  const reachable = new Map(units.map((unit) => [unit, new Set([unit])]))
  for (let changed = true; changed;) {
    changed = false
    for (const from of units)
      for (const to of units)
        if (from !== to && unitCalls(from, to))
          for (const further of reachable.get(to)!)
            if (!reachable.get(from)!.has(further)) {
              reachable.get(from)!.add(further)
              changed = true
            }
  }
  const modules: Unit[][] = []
  for (const unit of units)
    if (!modules.some((module) => module.includes(unit)))
      modules.push(
        units.filter((other) => reachable.get(unit)!.has(other) && reachable.get(other)!.has(unit)),
      )
  const joined = modules.filter((module) => module.length > 1)
  const moduleName = (module: readonly Unit[]): string =>
    module.length > 1 ? `group ${joined.indexOf(module as Unit[]) + 1}` : module[0]!.name
  const moduleReached = new Map(
    modules.map(
      (module) =>
        [
          module,
          closure(
            typescript,
            module.flatMap((unit) => unit.nodes),
          ),
        ] as const,
    ),
  )
  // The modules a module imports, directly or through another.
  const imported = (module: Unit[]): Unit[][] =>
    modules.filter(
      (other) => other !== module && module.some((unit) => reachable.get(unit)!.has(other[0]!)),
    )
  const direct = (module: Unit[]): Unit[][] =>
    modules.filter(
      (other) => other !== module && module.some((from) => other.some((to) => unitCalls(from, to))),
    )
  // What a module reaches that no module it imports reaches: the code it would hold itself.
  const held = new Map(
    modules.map((module) => {
      const own = Uint8Array.from(moduleReached.get(module)!)
      for (const other of imported(module))
        moduleReached.get(other)!.forEach((kept, node) => {
          if (kept) own[node] = 0
        })
      return [module, own] as const
    }),
  )
  const holders = new Uint16Array(typescript.bytes.length)
  for (const own of held.values())
    own.forEach((kept, node) => {
      if (kept) holders[node]!++
    })
  const contested = Uint8Array.from(holders, (count) => (count > 1 ? 1 : 0))
  const contestedSources = new Map<string, number>()
  for (const node of members(contested)) {
    const source = typescript.source[node] ?? 'unknown'
    contestedSources.set(source, (contestedSources.get(source) ?? 0) + typescript.bytes[node]!)
  }
  const familyModules = grouping((from, to) => enteredRoots.get(pair(from, to))!.length > 0)
  say(
    '### Edges and the grouping they give',
    `A module imports another when any of its code calls any of the other's, so the edges here are exact, not shares. Each family is taken as two units, its value surface and its library, because the isolation target is stated for value modules and adapters separately. An edge runs from a unit to another where the first unit's closure holds code that is a root of the second: a function, or the copy or equality of a value type. A mention of a type alone is not an edge, since types leave no code in JavaScript. Units joined by a cycle of edges are one module; every other edge is an import.`,
    `A root belongs to one unit: the value surface that names it, and otherwise the library of the family that holds it. A library function that some family's value surface reaches is counted to its own family's value surface instead: it is beneath every library already, and left in the library it would make a value surface import a library. There are ${sum([...lowered.values()].map((nodes) => nodes.length))} such functions: ${
      [...lowered]
        .filter(([, nodes]) => nodes.length)
        .map(
          ([family, nodes]) =>
            `${family} ${nodes.length} (${narrowest(nodes, 4).map(display).join(', ')}${nodes.length > 4 ? ', …' : ''})`,
        )
        .join('; ') || 'none'
    }.`,
    `**${modules.length} modules from ${units.length} units; ${joined.length} of them join more than one unit.** Taking each family whole instead, the same rule gives ${familyModules.length} modules, the largest joining ${Math.max(...familyModules.map((module) => module.length))} of the ${families.length} families.`,
    joined
      .map(
        (module) => `- **${moduleName(module)}:** ${module.map((unit) => unit.name).join(', ')}.`,
      )
      .join('\n'),
    '"Held" is what a module reaches that no module it imports reaches: the code it would hold itself. "Loaded" is its closure, imports included.',
    table(
      ['Module', 'Imports directly', 'Held, TypeScript kB', 'Loaded, TypeScript kB'],
      modules.map((module) => [
        moduleName(module),
        direct(module).map(moduleName).join('; ') || 'none',
        kilobytes(bytesOf(typescript, held.get(module)!)),
        kilobytes(bytesOf(typescript, moduleReached.get(module)!)),
      ]),
    ),
    `Code held by more than one module, none of which imports another that holds it: ${kilobytes(bytesOf(typescript, contested))} kB. It is counted in each of them above, and in a split it needs a module of its own beneath them. By source: ${[
      ...contestedSources,
    ]
      .sort((left, right) => right[1] - left[1])
      .slice(0, 12)
      .map(
        ([source, bytes]) =>
          `\`${source.replace('crates/check-evaluator/src/', '')}\` ${kilobytes(bytes)}`,
      )
      .join(', ')}.`,
  )

  // What makes one unit call another: the roots of the first that reach a root of the second
  // without passing through a third unit's root.
  const directly = new Map<number, Uint8Array>()
  const causes = (from: Unit, to: Unit): string => {
    const targetsOf = called.get(pair(from.name, to.name))!
    const own = from.nodes.filter((node) => functionRoots.has(node))
    const reachedBy = (node: number): Uint8Array => {
      if (!directly.has(node)) directly.set(node, reachedDirectly(from.name, [node]))
      return directly.get(node)!
    }
    const callers = own.filter((node) => targetsOf.some((target) => reachedBy(node)[target]))
    const [caller] = narrowest(callers, 1)
    if (caller === undefined) return '0'
    const shortest = chain(
      typescript,
      caller,
      targetsOf.find((target) => reachedBy(caller)[target])!,
      display,
      (node) => (unitOf.get(node) ?? from.name) === from.name,
    )
    return `${callers.length} of ${own.length}${
      callers.length > 1 && callers.length <= 8 ? ` (${callers.map(display).join(', ')})` : ''
    }: ${shortest}`
  }
  const inside: string[][] = joined.flatMap((module) =>
    module.flatMap((from) =>
      module
        .filter((to) => to !== from && unitCalls(from, to))
        .map((to) => [moduleName(module), `${from.name} → ${to.name}`, causes(from, to)]),
    ),
  )
  say(
    '### Cycles and the items that cause them',
    `Every edge inside a group: ${inside.length} edges. The cause counts the roots of the first unit that reach a root of the second without passing through a third unit's root, and shows the one that does so with the least other code, as the chain of mentions from it to the second unit's root. Where eight roots or fewer cause an edge they are all named: moving those items would remove the edge.`,
    table(['Group', 'Edge', 'Roots of the first unit that cause it'], inside),
  )

  // Source files a family pulls in that hold another family's roots.
  const fileOwners = new Map<string, Map<string, number>>()
  for (const [node, owner] of ownerOf) {
    const source = typescript.source[node]
    if (!source) continue
    if (!fileOwners.has(source)) fileOwners.set(source, new Map())
    const totals = fileOwners.get(source)!
    totals.set(owner, (totals.get(owner) ?? 0) + typescript.bytes[node]!)
  }
  const fileUnits = new Map<string, Set<string>>()
  for (const [node, unit] of unitOf) {
    const source = typescript.source[node]
    if (!source) continue
    if (!fileUnits.has(source)) fileUnits.set(source, new Set())
    fileUnits.get(source)!.add(unit)
  }
  const mixed = [...fileUnits].filter(([, owning]) => owning.size > 1)
  const mixedFamilies = mixed.filter(
    ([, owning]) => new Set([...owning].map((unit) => unit.replace(/ library$/u, ''))).size > 1,
  )
  const ownerOfFile = (source: string): string | undefined => {
    const totals = fileOwners.get(source)
    return totals && [...totals].sort((left, right) => right[1] - left[1])[0]![0]
  }
  say(
    '### Source files pulled in from other families',
    `A source file is counted to the family whose roots hold most of the root bytes in it; a file holding no root is shared. Of the ${new Set(typescript.source.filter(Boolean)).size} sources, ${fileOwners.size} hold a root. Per family: the files of other families its closure takes anything from, and how much (TypeScript, kB). ${mixed.length} sources hold roots of more than one unit of the grouping above, ${mixedFamilies.length} of them roots of more than one family: a split made by listing whole source files in modules would have to divide those files first.`,
    table(
      ['Family', 'Own files', 'Shared files', "Other families' files", 'From those, kB', 'Largest'],
      families.map((family) => {
        const perFile = new Map<string, number>()
        for (const node of members(typescriptClosures.get(family.name)!)) {
          const source = typescript.source[node] ?? 'unknown'
          perFile.set(source, (perFile.get(source) ?? 0) + typescript.bytes[node]!)
        }
        const count = (owner: string | undefined): number =>
          [...perFile.keys()].filter((source) => ownerOfFile(source) === owner).length
        const foreign = [...perFile].filter(
          ([source]) => ![undefined, family.name].includes(ownerOfFile(source)),
        )
        const byOwner = new Map<string, number>()
        for (const [source, bytes] of foreign)
          byOwner.set(ownerOfFile(source)!, (byOwner.get(ownerOfFile(source)!) ?? 0) + bytes)
        return [
          family.name,
          count(family.name),
          count(undefined),
          foreign.length,
          kilobytes(sum(foreign.map(([, bytes]) => bytes))),
          [...byOwner]
            .sort((left, right) => right[1] - left[1])
            .slice(0, 4)
            .map(([owner, bytes]) => `${owner} ${kilobytes(bytes)}`)
            .join(', '),
        ]
      }),
    ),
  )

  // Overloaded names.
  const familiesOf = (list: readonly Signature[]): Set<string> =>
    new Set(list.map((signature) => familyOfPart.get(signature.part)!))
  const byName = new Map<string, Signature[]>()
  for (const signature of signatures) push(byName, `${signature.kind} ${signature.name}`, signature)
  const loadDirectory = join(work, 'load')
  const written = new Map<string, string>()
  const entryOf = (name: string, files: readonly File[]): string => {
    if (!written.has(name)) {
      const directory = join(loadDirectory, name.replaceAll(/[^a-z0-9-]/giu, '-'))
      writeFiles(directory, files)
      writeFileSync(
        join(directory, 'entry.mjs'),
        files.map((file) => `import './${file.path}'\n`).join(''),
      )
      written.set(name, join(directory, 'entry.mjs'))
    }
    return written.get(name)!
  }
  say(
    '## Overloaded library names',
    `One TypeScript function per SQL name dispatches over every signature of that name, so its module imports every family the name spans. ${byName.size} names cover the ${signatures.length} signatures; ${[...byName.values()].filter((list) => familiesOf(list).size > 1).length} of them span more than one family. The widest:`,
    table(
      ['Name', 'Signatures', 'Families'],
      [...byName]
        .map(([name, list]) => [`\`${name}\``, list.length, familiesOf(list).size] as const)
        .sort((left, right) => right[2] - left[2] || right[1] - left[1])
        .slice(0, 10),
    ),
    'Closure of the evaluator functions behind one name. The adapters and the dispatcher are not written yet and are not counted.',
    table(
      [
        'Name',
        'Signatures',
        'Families spanned',
        'TypeScript, kB',
        'share',
        'JavaScript, kB',
        'Go, kB',
        'Rust, kB',
        'Node load, ms',
      ],
      (
        [
          ['add', '+'],
          ['eq', '='],
        ] as const
      ).map(([word, symbol]) => {
        const list = byName.get(`operator ${symbol}`)!
        const group: Group = { name: `name ${word}`, items: new Set(list.map((s) => s.item)) }
        const sizes = targets.map((target) =>
          measure(graphs[target], group.name, nodesOf(graphs[target], group.items)),
        )
        return [
          `\`${word}\` (\`${symbol}\`)`,
          list.length,
          `${familiesOf(list).size}: ${[...familiesOf(list)].join(', ')}`,
          kilobytes(sizes[0]!),
          percent(sizes[0]!, whole('typescript')),
          kilobytes(size(javascriptOf(group.name, group))),
          kilobytes(sizes[1]!),
          kilobytes(sizes[2]!),
          loadTime(entryOf(group.name, javascriptOf(group.name, group))).toFixed(1),
        ]
      }),
    ),
  )

  // What a TypeScript user sees.
  const wholeEntry = entryOf('whole', wholeJavascript)
  const wholeLoad = loadTime(wholeEntry)
  writeFileSync(join(loadDirectory, 'empty.mjs'), 'export {}\n')
  const load = (name: string, group: Group): string =>
    loadTime(entryOf(name, javascriptOf(name, group))).toFixed(1)
  say(
    '## What a TypeScript user sees',
    `Node ${process.version}, ${process.platform} ${process.arch}. A load time is the median of ${loadRuns} runs, each a new process timing one \`await import()\` of the JavaScript files unbundled, so it includes reading, compiling and evaluating them and excludes Node's own start. An empty module takes ${loadTime(join(loadDirectory, 'empty.mjs')).toFixed(1)} ms by the same method.`,
    table(
      [
        'Imported, unbundled',
        'Value surface: JavaScript, kB',
        'load, ms',
        'Whole surface: JavaScript, kB',
        'load, ms',
      ],
      [
        ...families.map((family) => [
          family.name,
          kilobytes(size(javascriptOf(`value ${family.name}`, valueSurfaces.get(family.name)!))),
          load(`value ${family.name}`, valueSurfaces.get(family.name)!),
          kilobytes(size(javascriptOf(family.name, family))),
          load(family.name, family),
        ]),
        [
          'all families together',
          '',
          '',
          kilobytes(size(javascriptOf(everything.name, everything))),
          load(everything.name, everything),
        ],
        [
          'the whole evaluator, as one unsplit package loads it',
          '',
          '',
          kilobytes(size(wholeJavascript)),
          wholeLoad.toFixed(1),
        ],
      ],
    ),
  )

  // Bundles of an entry that imports only uuid.
  const uuid = families.find((family) => family.name === 'uuid')!
  const exportedFunction = (path: string, name: string): boolean =>
    typescriptEvaluator()
      .find((file) => file.path === path)!
      .statements.some(
        (statement) =>
          statement.kind === 'declaration' &&
          statement.name === name &&
          /^export function\b/u.test(statement.text),
      )
  const uuidExports = new Map<string, string[]>()
  for (const node of new Set(familyNodes.get(uuid.name)!)) {
    const [path, name] = typescript.label[node]!.split('\0') as [string, string]
    if (exportedFunction(path, name)) push(uuidExports, path, name)
  }
  const bundleRows: (string | number)[][] = []
  for (const [label, entry] of [
    ['from the whole evaluator, unsplit', wholeEntry],
    ['from the closure of uuid alone', entryOf(uuid.name, javascriptOf(uuid.name, uuid))],
  ] as const) {
    const importing = join(dirname(entry), 'uuid-entry.mjs')
    writeFileSync(importing, importer('./', uuidExports))
    const plain = await bundled(importing, work, false)
    const minified = await bundled(importing, work, true)
    bundleRows.push([
      label,
      kilobytes(plain.length),
      kilobytes(minified.length),
      kilobytes(gzipSync(minified).length),
      loadTime(importing).toFixed(1),
    ])
  }
  say(
    `An entry that imports only the ${[...uuidExports.values()].flat().length} exported functions among \`uuid\`'s roots, bundled by tsup (esbuild, tree shaking on, ESM for Node):`,
    table(
      [
        'Entry imports uuid',
        'Bundle, kB',
        'Minified, kB',
        'Minified gzip, kB',
        'Same entry unbundled: Node load, ms',
      ],
      bundleRows,
    ),
  )

  // The namespaces through a generated binding: nothing of them exists, so adapters are stood in.
  const adapterLines = signatures.flatMap((signature, index) => {
    const [path, name] = typescript.label[typescript.rust.get(signature.item)![0]!]!.split(
      '\0',
    ) as [string, string]
    return path === 'pg_catalog/operations.ts' && exportedFunction(path, name)
      ? [`export const adapter${index} = (...values) => operations.${name}(...values)\n`]
      : []
  })
  writeFileSync(
    join(dirname(wholeEntry), 'pgfn.mjs'),
    `import * as operations from './pg_catalog/operations.js'\nexport * from './checkruntime/runtime.js'\n${adapterLines.join('')}`,
  )
  const binding = join(dirname(wholeEntry), 'binding.mjs')
  writeFileSync(
    binding,
    `export * from './pgfn.mjs'\nexport const settings = Object.freeze({})\n${adapterLines
      .filter((_, index) => index % 6 === 0)
      .map((_, index) => `export const bound${index} = (...values) => [settings, values]\n`)
      .join('')}`,
  )
  const [wholeInTurn, bindingInTurn] = loadTimesInTurn([wholeEntry, binding])
  say(
    '### The `pg` and `pgfn` namespaces through a generated binding',
    `Neither namespace exists yet. **Measured:** the two namespaces together reach every family, so importing them unbundled loads at least the closure of all families together, and in an unsplit package the whole evaluator (both in the table above). **Estimated:** a stand-in for what is not written, one one-line adapter per library signature (${adapterLines.length} of them) in one module over the whole evaluator, and a binding module that re-exports it and adds a bound wrapper for one adapter in six. Timed in turn with the whole evaluator alone, the whole evaluator takes ${wholeInTurn!.toFixed(1)} ms and the stand-in binding ${bindingInTurn!.toFixed(1)} ms. The stand-in has no value classes, no dispatchers and no argument checks, so the real namespaces will take longer than this.`,
  )

  say(
    '## Not measured',
    '- The size of a compiled Go or Rust program that uses one family: the packages those programs would link do not exist yet. The Go and Rust columns above are source bytes after pruning, which bound what a linker keeps but are not binary sizes.',
    '- Load time and bundle size of the real `pg` and `pgfn` namespaces and of a real generated binding: see the estimate above.',
    '- Value classes, codecs, adapters and dispatchers: none is written, so no closure includes them. A closure here is evaluator code only.',
    '- Evaluator functions that stage 3 adds for a family (input functions a family document asks for that do not exist yet) are in no closure.',
  )
  say(
    '## Agreement between sizes and sets',
    `A size above is what the target's pruner writes; a set (the core, a share, an edge) is this command's own reading of the same declarations. For every measurement the two are compared, and the command fails where they are further apart than 3% of the size plus 16 kB. The furthest apart, in bytes: ${targets.map((target) => `${target} ${furthest.get(target) ?? 0}`).join(', ')}. The difference is the notices and imports a pruned file begins with and, in Go, the methods and constant groups \`tools/go-prune\` keeps whole.`,
  )
  return lines.join('\n')
}

// The texts of the Rust asset that are not the evaluator's own items.
function rustBesideEvaluator(): number {
  return (
    Buffer.byteLength(rustExpressionSupport().text) +
    sum(rustCheckInputItems().map((item) => Buffer.byteLength(item.text)))
  )
}

// The import statements of the TypeScript asset, which are no declaration.
function typescriptImports(): number {
  return sum(
    typescriptEvaluator().flatMap((file) =>
      file.statements.map((statement) =>
        statement.kind === 'import' ? Buffer.byteLength(statement.text) : 0,
      ),
    ),
  )
}

async function main(): Promise<void> {
  const output = resolve(process.argv[2] ?? 'artifacts/runtime-families/report.md')
  mkdirSync(dirname(output), { recursive: true })
  const work = mkdtempSync(join(tmpdir(), 'pgsid-runtime-families-'))
  try {
    writeFileSync(output, await report(work, output))
    console.info(output)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main()
