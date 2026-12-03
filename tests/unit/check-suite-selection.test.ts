import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  createEncoder,
  decode,
  encode,
  UnrecordableValue,
  type Encoded,
} from '../../tools/check-rust/generation-codec.js'
import {
  callFingerprint,
  callFingerprinter,
  type CallFingerprint,
} from '../../tools/check-rust/generation-fingerprint.js'
import {
  pathObserver,
  type RecordedCall,
  type SuiteRecord,
} from '../../tools/check-rust/generation-record.js'
import {
  candidatePaths,
  observe,
  servesLoad,
  startedByPackage,
  tracedEnvironment,
  type TraceLine,
} from '../../tools/check-rust/process-reads.js'
import {
  moduleGraph,
  moduleImports,
  suiteBoundary,
  type ModuleGraph,
} from '../../tools/check-rust/suite-graph.js'
import { judgeSuite, type SelectionInputs } from '../../tools/check-rust/suite-selection.js'

const roundTrip = (value: unknown): unknown => {
  const blobs = new Map<string, string>()
  const encoded = encode(value, { blob: (key, text) => blobs.set(key, text) })
  return decode(JSON.parse(JSON.stringify(encoded)) as Encoded, (key) => blobs.get(key)!)
}

describe('recorded generation values', () => {
  it('keep what JSON loses', () => {
    const shared = { kind: 'input', name: 'value' }
    const value = {
      missing: undefined,
      big: -12345678901234567890n,
      numbers: [-0, NaN, Infinity, -Infinity, 1.5],
      map: new Map<unknown, unknown>([
        [1n, shared],
        ['b', new Set([1, 'x'])],
      ]),
      bytes: Buffer.from([0, 255]),
      plain: new Uint8Array([7]),
      bare: Object.assign(Object.create(null) as object, { a: 1 }),
      frozen: Object.freeze({ b: 2 }),
      frozenList: Object.freeze([1, 2]),
      long: 'x'.repeat(5000),
      left: shared,
      right: shared,
      holes: [1, , 3],
    }
    const copy = roundTrip(value) as typeof value
    expect(copy).toStrictEqual(value)
    expect('missing' in copy).toBe(true)
    expect(Object.is(copy.numbers[0], -0)).toBe(true)
    expect(copy.left).toBe(copy.right)
    expect(copy.map.get(1n)).toBe(copy.left)
    expect(Buffer.isBuffer(copy.bytes)).toBe(true)
    expect(Buffer.isBuffer(copy.plain)).toBe(false)
    expect(Object.getPrototypeOf(copy.bare)).toBe(null)
    expect(Object.isFrozen(copy.frozen)).toBe(true)
    expect(Object.isFrozen(copy.frozenList)).toBe(true)
    expect(Object.isFrozen(copy.numbers)).toBe(false)
    expect(1 in copy.holes).toBe(false)
  })

  it('keep cycles', () => {
    const node: { self?: unknown } = {}
    node.self = node
    const copy = roundTrip(node) as typeof node
    expect(copy.self).toBe(copy)
  })

  it('refuse what the generator could tell from a copy', () => {
    expect(() => encode({ run: () => 1 })).toThrow(UnrecordableValue)
    expect(() => encode(new (class Box {})())).toThrow(UnrecordableValue)
    expect(() => encode({ [Symbol('s')]: 1 })).toThrow(UnrecordableValue)
    expect(() =>
      encode(Object.defineProperty({}, 'lazy', { get: () => 1, enumerable: true })),
    ).toThrow(UnrecordableValue)
  })

  // A table of 100 columns holding a constraint, and the constraint itself: the shape of a lowering
  // call's arguments.
  const tableArguments = () => {
    const constraint = { name: 'positive', definition: 'CHECK (a > 0)' }
    const table = {
      name: 'items',
      columns: Array.from({ length: 100 }, (_, index) => ({ name: `c${index}`, notNull: false })),
      constraints: [constraint],
    }
    return { table, constraint, args: [table, constraint, { timeZone: 'UTC' }] as unknown[] }
  }

  it('write a large argument apart once, keeping what it shares with the others', () => {
    const blobs = new Map<string, string>()
    const encoder = createEncoder({ blob: (key, text) => blobs.set(key, text) })
    const { args } = tableArguments()
    const encoded = encoder.encode(args, args)
    expect(JSON.stringify(encoded)).not.toContain('c99')
    expect(blobs.size).toBe(1)
    const copy = decode(JSON.parse(JSON.stringify(encoded)) as Encoded, (key) => blobs.get(key)!)
    expect(copy).toStrictEqual(args)
    const [table, constraint] = copy as [{ constraints: unknown[] }, unknown]
    expect(table.constraints[0]).toBe(constraint)
    expect(encoder.encode(args, args)).toEqual(encoded)
    expect(blobs.size).toBe(1)
  })

  it('encode an argument met again as a fresh encoder would', () => {
    const { table, constraint, args } = tableArguments()
    const columns = table.columns as Record<string, unknown>[]
    const encoder = createEncoder()
    const steps: [string, () => void][] = [
      ['unchanged', () => {}],
      ['a nested value', () => (columns[3]!['notNull'] = true)],
      ['a property added', () => (columns[5]!['comment'] = 'x'.repeat(2000))],
      ['a long string replaced', () => (columns[5]!['comment'] = 'y'.repeat(2000))],
      ['a property removed', () => delete columns[5]!['comment']],
      ['a hole', () => delete columns[7]],
      ['an element shared within', () => (columns[7] = columns[8]!)],
      ['the argument frozen', () => Object.freeze(table)],
      ['an argument holding one of another', () => (args[2] = { column: columns[0] })],
      ['an argument that is part of another', () => (args[0] = columns)],
      ['arguments in another order', () => args.reverse()],
      ['too few objects to stand apart', () => columns.splice(2)],
      ['the constraint alone', () => args.splice(0, args.length, constraint)],
    ]
    for (const [step, change] of steps) {
      change()
      expect(encoder.encode(args, args), step).toEqual(createEncoder().encode(args, args))
    }
    columns.push(Object.defineProperty({}, 'lazy', { get: () => 1, enumerable: true }))
    expect(() => encoder.encode([columns], [columns])).toThrow(UnrecordableValue)
  })

  it('read the properties of a frozen object once, and those of another frozen object again', () => {
    const numbers = () => Array.from({ length: 300 }, (_, index) => index)
    const holder: Record<string, unknown> = {
      list: Object.freeze(numbers()),
      object: Object.freeze({ a: 1 }),
    }
    const encoder = createEncoder()
    for (const change of [
      () => {},
      () => {},
      () => (holder['list'] = Object.freeze(numbers())),
      () => (holder['object'] = Object.freeze({ a: 2 })),
    ]) {
      change()
      expect(encoder.encode([holder], [holder])).toEqual(createEncoder().encode([holder], [holder]))
    }
    for (const [key, value] of [
      ['list', Object.freeze(Object.assign(numbers(), { extra: true }))],
      ['object', Object.freeze(Object.defineProperty({}, 'a', { get: () => 1, enumerable: true }))],
    ] as const) {
      holder[key] = value
      expect(() => encoder.encode([holder], [holder])).toThrow(UnrecordableValue)
      expect(() => createEncoder().encode([holder], [holder])).toThrow(UnrecordableValue)
      delete holder[key]
      expect(encoder.encode([holder], [holder])).toEqual(createEncoder().encode([holder], [holder]))
    }
  })

  it('encode a frozen argument met again as a fresh encoder would', () => {
    const freeze = <T>(value: T): T => {
      if (typeof value === 'object' && value !== null) {
        Object.values(value).forEach(freeze)
        Object.freeze(value)
      }
      return value
    }
    // Frozen data JSON keeps, and frozen data with a value it loses.
    for (const [runtime, tag] of [
      [freeze({ items: Array.from({ length: 200 }, (_, index) => ({ index })) }), 'J'],
      [freeze({ items: Array.from({ length: 200 }, (_, index) => ({ index: index || -0 })) }), 'U'],
    ] as const) {
      const item = runtime.items[3]!
      const holder = { item, padding: Array.from({ length: 300 }, (_, index) => index) }
      const encoder = createEncoder()
      for (const args of [
        [runtime],
        [runtime, item],
        [holder],
        [runtime, holder],
        [runtime, holder],
        [item, runtime],
        [{ held: item }, runtime],
        [runtime.items, runtime],
        [runtime],
      ]) {
        const blobs = new Map<string, string>()
        const encoded = createEncoder({ blob: (key, text) => blobs.set(key, text) }).encode(
          args,
          args,
        )
        expect(encoder.encode(args, args)).toEqual(encoded)
        if (args.length === 1 && args[0] === runtime)
          expect(JSON.stringify(encoded)).toContain(`["${tag}",`)
        const copy = decode(encoded, (key) => blobs.get(key)!) as unknown[]
        expect(copy).toStrictEqual(args)
        if (args[1] === item) expect(copy[1]).toBe((copy[0] as typeof runtime).items[3])
        if (args.includes(runtime))
          expect(Object.isFrozen((copy[args.indexOf(runtime)] as typeof runtime).items)).toBe(true)
      }
    }
  })

  it('fingerprint the calls of a run as each would be alone', () => {
    const maintained = new Map([['crates/a.rs', 'fn a() {}']])
    const graph = {
      schemaVersion: 1,
      modules: [
        {
          name: 'checkruntime',
          dependencies: [],
          files: [{ path: 'crates/a.rs', source: 'fn a() {}' }],
        },
        { name: 'checks', dependencies: [], files: [{ path: 'checks.rs', source: 'fn c() {}' }] },
      ],
      padding: Array.from({ length: 200 }, (_, index) => ({ index })),
    }
    const freeze = <T>(value: T): T => {
      if (typeof value === 'object' && value !== null) {
        Object.values(value).forEach(freeze)
        Object.freeze(value)
      }
      return value
    }
    // A frozen graph carrying a maintained file, one carrying generated checks alone, and frozen
    // data no part of which is replaced.
    const frozenGraph = freeze(structuredClone(graph))
    const frozenChecks = freeze({ ...structuredClone(graph), modules: [graph.modules[1]] })
    const frozenData = freeze({ padding: structuredClone(graph.padding) })
    const { args } = tableArguments()
    // As a run records a call: its arguments first, by the encoder the fingerprinter takes frozen
    // units from.
    const encoder = createEncoder()
    const fingerprinter = callFingerprinter(maintained, {}, encoder)
    const calls: [unknown[], unknown][] = [
      [[graph], 1],
      [[graph, ...args], args[0]],
      [[graph], 1],
      [[frozenGraph], frozenGraph.modules[1]],
      [[frozenGraph], 2],
      [[graph, frozenGraph], 2],
      [[frozenChecks], 1],
      [[frozenChecks, frozenData], frozenData.padding[0]],
      [[frozenData, frozenChecks], 1],
    ]
    for (const [callArgs, value] of calls) {
      encoder.encode(callArgs, callArgs)
      expect(fingerprinter(callArgs, { value })).toEqual(
        callFingerprint(callArgs, { value }, maintained),
      )
    }
  })

  it('fingerprint a runtime file by its path only while it is the maintained file', () => {
    const output = { modules: [{ files: [{ path: 'crates/a.rs', source: 'fn a() {}' }] }] }
    const before = callFingerprint([], { value: output }, new Map([['crates/a.rs', 'fn a() {}']]))
    const edited = { modules: [{ files: [{ path: 'crates/a.rs', source: 'fn a() { 1 }' }] }] }
    const after = callFingerprint([], { value: edited }, new Map([['crates/a.rs', 'fn a() { 1 }']]))
    expect(after.fingerprint).toBe(before.fingerprint)
    expect(after.runtime['crates/a.rs']).not.toBe(before.runtime['crates/a.rs'])
    const changedByGenerator = callFingerprint(
      [],
      { value: edited },
      new Map([['crates/a.rs', 'fn a() {}']]),
    )
    expect(changedByGenerator.fingerprint).not.toBe(before.fingerprint)
  })

  it('let a replay stand the runtime its recorded arguments carried by path', () => {
    const graph = (source: string) => ({
      schemaVersion: 1,
      modules: [
        {
          name: 'checkruntime',
          dependencies: [],
          files: [{ path: 'crates/a.rs', source, kernels: true }],
        },
        { name: 'checks', dependencies: [], files: [{ path: 'checks.rs', source: 'fn c() {}' }] },
      ],
    })
    const recorded = callFingerprint(
      [graph('fn a() {}')],
      { value: 1 },
      new Map([['crates/a.rs', 'fn a() {}']]),
    )
    expect(recorded.sources).toEqual([
      [
        { name: 'checkruntime', dependencies: [], files: ['crates/a.rs'] },
        { name: 'checks', dependencies: [], files: [{ path: 'checks.rs', text: 'fn c() {}' }] },
      ],
    ])
    const current = new Map([['crates/a.rs', 'fn a() { 1 }']])
    expect(callFingerprint([graph('fn a() {}')], { value: 1 }, current).fingerprint).not.toBe(
      recorded.fingerprint,
    )
    expect(
      callFingerprint([graph('fn a() {}')], { value: 1 }, current, recorded.runtime).fingerprint,
    ).toBe(recorded.fingerprint)
    const flagless = { ...graph('fn a() {}'), modules: graph('fn a() {}').modules.slice(1) }
    flagless.modules.unshift({
      name: 'checkruntime',
      dependencies: [],
      files: [{ path: 'crates/a.rs', source: 'fn a() {}' } as never],
    })
    expect(
      callFingerprint([flagless], { value: 1 }, new Map([['crates/a.rs', 'fn a() {}']]))
        .fingerprint,
    ).not.toBe(recorded.fingerprint)
  })

  it('fingerprint what a call did to its arguments', () => {
    const argument = { items: [1] }
    const untouched = callFingerprint([argument], { value: 1 }, new Map())
    argument.items.push(2)
    expect(callFingerprint([argument], { value: 1 }, new Map()).fingerprint).not.toBe(
      untouched.fingerprint,
    )
  })
})

describe('module imports', () => {
  it('take the names an import binds at run time', () => {
    const { imports } = moduleImports(
      'a.ts',
      `import type { T } from './types.js'
import { type U, entry } from './entry.js'
import { type V } from './only-types.js'
import * as all from './namespace.js'
import './effect.js'
export { helper } from './helper.js'
export type { W } from './w.js'
const later = () => import('./later.js')`,
    )
    expect(imports).toEqual([
      { specifier: './entry.js', names: ['entry'] },
      { specifier: './namespace.js', names: 'all' },
      { specifier: './effect.js', names: 'all' },
      { specifier: './helper.js', names: ['helper'] },
      { specifier: './later.js', names: 'all' },
    ])
  })

  it('mark a module that reads the environment or writes a global', () => {
    expect(moduleImports('a.ts', `const flag = process.env['X']`).global).toBe(true)
    expect(moduleImports('a.ts', `;(globalThis as any).cache = 1`).global).toBe(true)
    expect(moduleImports('a.ts', `const run = (p: typeof process) => p`).global).toBe(false)
    expect(moduleImports('a.ts', `const wasm = (globalThis as any).WebAssembly`).global).toBe(false)
    expect(moduleImports('a.ts', `const id = process.pid`).global).toBe(false)
    expect(moduleImports('a.ts', `const of = (x: unknown) => x; of(process)`).global).toBe(true)
  })

  it('count an import whose specifier is computed', () => {
    expect(moduleImports('a.ts', 'const m = await import(name)').opaqueImports).toBe(1)
  })

  it('resolve through the compiler, leaving a missing module unresolved', () => {
    const root = mkdtempSync(join(tmpdir(), 'pgsid-suite-graph-'))
    try {
      writeFileSync(
        join(root, 'suite.ts'),
        `import { entry } from './entry.js'\nimport './gone.js'`,
      )
      writeFileSync(join(root, 'entry.ts'), `export const entry = () => 1`)
      const graph = moduleGraph(root, ['suite.ts'])
      expect(graph.get('suite.ts')).toEqual({
        edges: [{ target: 'entry.ts', names: ['entry'] }],
        global: false,
        opaqueImports: 0,
        unresolved: ['./gone.js'],
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

// suite.ts imports the entry function of gen.ts and a helper; gen.ts uses emit.ts and shared.ts,
// and the helper uses shared.ts too.
const module = (edges: [string, readonly string[] | 'all'][], global = false) => ({
  edges: edges.map(([target, names]) => ({ target, names })),
  global,
  opaqueImports: 0,
  unresolved: [],
})
const graph: ModuleGraph = new Map([
  [
    'suite.ts',
    module([
      ['gen.ts', ['prepare']],
      ['helper.ts', 'all'],
    ]),
  ],
  [
    'gen.ts',
    module([
      ['emit.ts', ['emit']],
      ['shared.ts', ['name']],
    ]),
  ],
  ['emit.ts', module([])],
  ['helper.ts', module([['shared.ts', ['name']]])],
  ['shared.ts', module([])],
  ['tool.ts', module([['gen.ts', ['prepare']]])],
])
const entries = new Map([['gen.ts', new Set(['prepare'])]])
const hashes = {
  'suite.ts': 's1',
  'gen.ts': 'g1',
  'emit.ts': 'e1',
  'helper.ts': 'h1',
  'shared.ts': 'x1',
  'tool.ts': 't1',
}
const call: RecordedCall = {
  entry: 'gen.ts#prepare',
  args: 'arguments',
  fingerprint: 'output-1',
  runtime: { 'crates/reached.rs': 'r1' },
  sources: [],
}
const record: SuiteRecord = {
  version: 5,
  suite: 'suite.ts',
  passed: true,
  roots: ['suite.ts'],
  tree: 'recorded',
  loaded: ['suite.ts', 'gen.ts', 'emit.ts', 'helper.ts', 'shared.ts'],
  processModules: [],
  reads: { 'package.json': 'f:p1', 'fixtures/data.sql': 'f:d1' },
  insideReads: { 'assets/sources.json': { observation: 'f:a1', modules: ['gen.ts'] } },
  calls: [call],
  entries: ['gen.ts#prepare'],
  toolchain: { node: 'v1', rustc: 'r1' },
}

function inputs(changes: {
  hashes?: Record<string, string>
  observations?: Record<string, string>
  toolchain?: Record<string, string>
  runtime?: string
  replay?: Partial<CallFingerprint>
  load?: () => Promise<void>
}): SelectionInputs & { replays: RecordedCall[] } {
  const replays: RecordedCall[] = []
  const observations: Record<string, string> = {
    'package.json': 'f:p1',
    'fixtures/data.sql': 'f:d1',
    'assets/sources.json': 'f:a1',
    ...changes.observations,
  }
  return {
    replays,
    graph,
    entries,
    hashes: { ...hashes, ...changes.hashes },
    observe: (key) => observations[key] ?? 'missing',
    toolchain: { node: 'v1', rustc: 'r1', ...changes.toolchain },
    runtime: () => changes.runtime,
    tree: (id) => (id === 'recorded' ? hashes : undefined),
    replay: async (replayed) => {
      replays.push(replayed)
      return {
        fingerprint: 'output-1',
        runtime: call.runtime,
        sources: call.sources as [],
        ...changes.replay,
      }
    },
    load: changes.load ?? (async () => {}),
  }
}

describe('suite selection', () => {
  it('splits the closure at the recorded entry points', () => {
    const boundary = suiteBoundary(graph, ['suite.ts'], entries)
    expect([...boundary.outside].sort()).toEqual(['helper.ts', 'shared.ts', 'suite.ts'])
    expect([...boundary.closure].sort()).toEqual([
      'emit.ts',
      'gen.ts',
      'helper.ts',
      'shared.ts',
      'suite.ts',
    ])
  })

  it('keeps a suite nothing it depended on has changed for, without replaying', async () => {
    const given = inputs({})
    expect(await judgeSuite('suite.ts', record, given)).toEqual({ selected: false, replayed: 0 })
    expect(given.replays).toEqual([])
  })

  it('selects a suite whose generation output changed', async () => {
    const given = inputs({ hashes: { 'emit.ts': 'e2' }, replay: { fingerprint: 'output-2' } })
    expect(await judgeSuite('suite.ts', record, given)).toEqual({
      selected: true,
      reason: 'gen.ts#prepare output changed',
    })
  })

  it('keeps a suite whose generation output is unchanged after a generator change', async () => {
    const given = inputs({ hashes: { 'emit.ts': 'e2' } })
    expect(await judgeSuite('suite.ts', record, given)).toEqual({ selected: false, replayed: 1 })
    expect(given.replays).toEqual([call])
  })

  it('replays a call when what it read changed', async () => {
    const given = inputs({ observations: { 'assets/sources.json': 'f:a2' } })
    expect(await judgeSuite('suite.ts', record, given)).toEqual({ selected: false, replayed: 1 })
  })

  it('selects a suite whose last run failed or that has no record', async () => {
    expect(await judgeSuite('suite.ts', { ...record, passed: false }, inputs({}))).toMatchObject({
      selected: true,
    })
    expect(await judgeSuite('suite.ts', undefined, inputs({}))).toMatchObject({ selected: true })
  })

  it('selects a suite when a module its own code imports changed', async () => {
    for (const path of ['suite.ts', 'helper.ts', 'shared.ts'])
      expect(await judgeSuite('suite.ts', record, inputs({ hashes: { [path]: 'new' } }))).toEqual({
        selected: true,
        reason: `${path} changed`,
      })
  })

  it('selects a suite when the toolchain or a global input changed', async () => {
    expect(await judgeSuite('suite.ts', record, inputs({ toolchain: { rustc: 'r2' } }))).toEqual({
      selected: true,
      reason: 'rustc version changed',
    })
    expect(
      await judgeSuite('suite.ts', record, inputs({ observations: { 'package.json': 'f:p2' } })),
    ).toEqual({ selected: true, reason: 'package.json changed' })
  })

  it('selects a suite when a file it read changed', async () => {
    expect(
      await judgeSuite(
        'suite.ts',
        record,
        inputs({ observations: { 'fixtures/data.sql': 'missing' } }),
      ),
    ).toEqual({ selected: true, reason: 'fixtures/data.sql changed' })
  })

  it('selects a suite when its carried runtime changed where its checks reach', async () => {
    expect(await judgeSuite('suite.ts', record, inputs({ runtime: 'positive changed' }))).toEqual({
      selected: true,
      reason: 'positive changed',
    })
  })

  it('treats the code of a call it could not record as the suite own', async () => {
    const opaque: SuiteRecord = {
      ...record,
      calls: [{ entry: 'gen.ts#prepare', opaque: 'an instance of Box', runtime: {}, sources: [] }],
    }
    expect(await judgeSuite('suite.ts', opaque, inputs({ hashes: { 'emit.ts': 'e2' } }))).toEqual({
      selected: true,
      reason: 'emit.ts changed',
    })
  })

  it('selects a suite whose run did not record an entry point now recorded', async () => {
    const given = { ...inputs({}), entries: new Map([['gen.ts', new Set(['prepare', 'other'])]]) }
    expect(await judgeSuite('suite.ts', record, given)).toEqual({
      selected: true,
      reason: 'the run did not record calls of gen.ts#other',
    })
    const fewer = { ...record, entries: ['gen.ts#other', 'gen.ts#prepare'] }
    expect(await judgeSuite('suite.ts', fewer, inputs({}))).toEqual({
      selected: false,
      replayed: 0,
    })
  })

  it('selects a suite whose entry module no longer loads', async () => {
    const given = inputs({
      hashes: { 'emit.ts': 'e2' },
      load: async () => {
        throw new SyntaxError('Unexpected token')
      },
    })
    expect(await judgeSuite('suite.ts', record, given)).toEqual({
      selected: true,
      reason: 'gen.ts fails to load: Unexpected token',
    })
  })

  it('selects a suite that loaded a module no import reaches when it changed', async () => {
    const loaded: SuiteRecord = { ...record, loaded: [...record.loaded, 'generated.ts'] }
    const given = inputs({ hashes: { 'generated.ts': 'new' } })
    expect(await judgeSuite('suite.ts', loaded, given)).toEqual({
      selected: true,
      reason: 'generated.ts changed',
    })
  })

  it('selects a suite when a module a process it started loads changed, entry modules included', async () => {
    const launching: SuiteRecord = { ...record, processModules: ['tool.ts'] }
    expect(await judgeSuite('suite.ts', launching, inputs({}))).toEqual({
      selected: false,
      replayed: 0,
    })
    for (const path of ['tool.ts', 'gen.ts', 'emit.ts', 'shared.ts'])
      expect(
        await judgeSuite('suite.ts', launching, inputs({ hashes: { [path]: 'new' } })),
      ).toEqual({ selected: true, reason: `${path} changed` })
  })

  it('selects a suite whose last run could not be recorded', async () => {
    const problem = 'a package started a process or thread, whose reads its arguments do not name'
    expect(await judgeSuite('suite.ts', { ...record, problem }, inputs({}))).toEqual({
      selected: true,
      reason: `the last run could not be recorded: ${problem}`,
    })
  })
})

describe('paths a run reads', () => {
  it('are hashed again unless they are as they were a second after their last change', () => {
    // Times in milliseconds; a file's change time is when its content was last set.
    let now = 10_000
    const files = new Map<string, { content: string; changed: number }>()
    let reads = 0
    const file = (path: string) => {
      const found = files.get(path)
      if (!found) throw new Error(`ENOENT: ${path}`)
      return found
    }
    const fs = {
      statSync: (path: string) => {
        const { content, changed } = file(path)
        const time = BigInt(changed) * 1_000_000n
        return {
          isFile: () => true,
          isDirectory: () => false,
          ...{ dev: 1n, ino: 1n, mode: 0o100644n, size: BigInt(content.length) },
          ...{ mtimeNs: time, ctimeNs: time },
        }
      },
      readFileSync: (path: string) => {
        reads++
        return Buffer.from(file(path).content)
      },
      readdirSync: () => [],
      lstatSync: () => {
        throw new Error('not a tree')
      },
    } as unknown as Parameters<typeof pathObserver>[0]
    const observePath = pathObserver(fs, () => now)
    const hashOf = (content: string) =>
      observe('x', {
        statSync: () => ({ isFile: () => true }),
        readFileSync: () => Buffer.from(content),
      } as never)
    const steps: [string, () => void, string | undefined, number][] = [
      ['first read', () => files.set('a', { content: 'one', changed: 1_000 }), 'one', 1],
      ['unchanged', () => {}, 'one', 1],
      ['rewritten', () => files.set('a', { content: 'two', changed: 10_000 }), 'two', 2],
      ['changed less than a second ago', () => (now = 10_500), 'two', 3],
      ['settled', () => (now = 11_000), 'two', 4],
      ['settled and unchanged', () => {}, 'two', 4],
      ['removed', () => files.delete('a'), undefined, 4],
    ]
    for (const [step, change, content, hashed] of steps) {
      change()
      expect(observePath('a'), step).toBe(content === undefined ? 'missing' : hashOf(content))
      expect(reads, step).toBe(hashed)
    }
  })
})

describe('processes a run starts', () => {
  it('take the paths their arguments name, words and option values included', () => {
    expect(candidatePaths('tsx')).toEqual(['tsx'])
    expect(candidatePaths('go test ./...')).toEqual(['go', 'test', './...'])
    expect(candidatePaths('-o')).toEqual([])
    expect(candidatePaths('--import=file:///tree/preload.ts')).toEqual(['/tree/preload.ts'])
    expect(candidatePaths('--out-dir=dist')).toEqual(['dist'])
  })

  it('tell a process a package started by the first caller outside the watch', () => {
    const stack = (...frames: string[]) => ['Error', ...frames].join('\n')
    const watchFile = fileURLToPath(
      new URL('../../tools/check-rust/process-reads.ts', import.meta.url),
    )
    const watch = `    at spawn (${watchFile}:10:1)`
    expect(
      startedByPackage(
        stack(watch, '    at node:internal/util:1:1', '    at run (/tree/tests/suite.test.ts:1:1)'),
        [],
      ),
    ).toBe(false)
    expect(
      startedByPackage(
        stack(watch, '    at ensure (file:///tree/node_modules/esbuild/lib/main.js:1:1)'),
        [],
      ),
    ).toBe(true)
    expect(
      startedByPackage(
        stack(
          '    at wrapper (/tree/tools/recorder.ts:1:1)',
          '    at version (/tree/tools/recorder.ts:2:1)',
          '    at hook (/tree/node_modules/vitest/dist/runner.js:1:1)',
        ),
        ['/tree/tools/recorder.ts'],
      ),
    ).toBe(true)
  })

  it('tell a process that serves a module load by the loader in its stack or its environment', () => {
    const loading = [
      'Error',
      '    at transformSync (/tree/node_modules/esbuild/lib/main.js:1:1)',
      '    at load (file:///tree/node_modules/tsx/dist/register.mjs:1:1)',
      '    at nextStep (node:internal/modules/customization_hooks:189:26)',
    ].join('\n')
    expect(servesLoad(loading, {})).toBe(true)
    expect(servesLoad('Error\n    at build (/tree/node_modules/tsup/dist/index.js:1:1)', {})).toBe(
      false,
    )
    expect(servesLoad('Error', { PGSID_PROCESS_READS_LOAD: '1' })).toBe(true)
  })

  it('report what a process reads and starts, and what the processes it starts read', () => {
    const tree = mkdtempSync(join(tmpdir(), 'pgsid-process-reads-tree-'))
    const traces = mkdtempSync(join(tmpdir(), 'pgsid-process-reads-traces-'))
    try {
      mkdirSync(join(tree, 'dir/sub'), { recursive: true })
      writeFileSync(join(tree, 'data.txt'), 'data')
      writeFileSync(join(tree, 'dir/a.txt'), 'a')
      writeFileSync(join(tree, 'dir/sub/b.txt'), 'b')
      writeFileSync(join(tree, 'module.mjs'), 'export const value = 1\n')
      writeFileSync(
        join(tree, 'child.mjs'),
        "import { readFileSync } from 'node:fs'\nreadFileSync(new URL('./dir/a.txt', import.meta.url))\n",
      )
      writeFileSync(
        join(tree, 'script.mjs'),
        [
          "import './module.mjs'",
          "import { readdirSync, readFileSync } from 'node:fs'",
          "import { execFileSync } from 'node:child_process'",
          "import { fileURLToPath } from 'node:url'",
          "readFileSync(new URL('./data.txt', import.meta.url))",
          "readdirSync(new URL('./dir', import.meta.url), { recursive: true })",
          "execFileSync(process.execPath, [fileURLToPath(new URL('./child.mjs', import.meta.url))])",
          '',
        ].join('\n'),
      )
      execFileSync(process.execPath, [join(tree, 'script.mjs')], {
        env: tracedEnvironment(process.env, [{ root: tree, directory: traces }]),
      })
      const lines = readdirSync(traces).flatMap((name) =>
        readFileSync(join(traces, name), 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line) as TraceLine),
      )
      const reads = Object.fromEntries(
        lines.flatMap((line) => ('read' in line ? [[line.read, line.observation]] : [])),
      )
      expect(reads).toEqual({
        'script.mjs': observe(join(tree, 'script.mjs')),
        'module.mjs': observe(join(tree, 'module.mjs')),
        'data.txt': observe(join(tree, 'data.txt')),
        'tree:dir': observe(join(tree, 'dir'), undefined, true),
        'tree:child.mjs': observe(join(tree, 'child.mjs')),
        'child.mjs': observe(join(tree, 'child.mjs')),
        'dir/a.txt': observe(join(tree, 'dir/a.txt')),
      })
      expect(lines.filter((line) => 'launch' in line)).toEqual([
        { launch: { paths: [join(tree, 'child.mjs')], cwd: process.cwd(), package: false } },
      ])
      expect(lines.some((line) => 'unfollowed' in line)).toBe(false)
    } finally {
      rmSync(tree, { recursive: true, force: true })
      rmSync(traces, { recursive: true, force: true })
    }
  })
})
