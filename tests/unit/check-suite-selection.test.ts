import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  decode,
  encode,
  UnrecordableValue,
  type Encoded,
} from '../../tools/check-rust/generation-codec.js'
import {
  callFingerprint,
  type CallFingerprint,
} from '../../tools/check-rust/generation-fingerprint.js'
import type { RecordedCall, SuiteRecord } from '../../tools/check-rust/generation-record.js'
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
])
const entries = new Map([['gen.ts', new Set(['prepare'])]])
const hashes = {
  'suite.ts': 's1',
  'gen.ts': 'g1',
  'emit.ts': 'e1',
  'helper.ts': 'h1',
  'shared.ts': 'x1',
}
const call: RecordedCall = {
  entry: 'gen.ts#prepare',
  args: 'arguments',
  fingerprint: 'output-1',
  runtime: { 'crates/reached.rs': 'r1' },
  sources: [],
}
const record: SuiteRecord = {
  version: 2,
  suite: 'suite.ts',
  passed: true,
  roots: ['suite.ts'],
  tree: 'recorded',
  loaded: ['suite.ts', 'gen.ts', 'emit.ts', 'helper.ts', 'shared.ts'],
  reads: { 'package.json': 'f:p1', 'fixtures/data.sql': 'f:d1' },
  insideReads: { 'assets/sources.json': { observation: 'f:a1', modules: ['gen.ts'] } },
  calls: [call],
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
})
