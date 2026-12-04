import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { callFingerprint } from '../../tools/check-rust/generation-fingerprint.js'
import {
  observe,
  runtimeCrates,
  storeSources,
  storeText,
  type Store,
  type SuiteRecord,
} from '../../tools/check-rust/generation-record.js'
import { runtimeJudge } from '../../tools/check-rust/runtime-items.js'
import { judgeSuite } from '../../tools/check-rust/suite-selection.js'

let stores = 0
const memoryStore = (): Store => {
  const files = new Map<string, Buffer>()
  const root = `memory-${stores++}`
  return {
    root,
    read: (path) => files.get(path),
    write: (path, data) => void files.set(path, Buffer.from(data)),
    remove: (path) => void files.delete(path),
  }
}

const values = `// Copyright fixture authors.

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Flag {
    Yes,
    No,
}

pub fn positive(value: i64) -> bool {
    let limit: i64 = 0i64;
    value > limit
}

// Unused by the checks.
pub fn negative(value: i64) -> bool {
    value < 0i64
}

pub fn flag_of(value: i64) -> Flag {
    if positive(value) {
        return Flag::Yes;
    }
    Flag::No
}
`

const checks = `pub fn evaluate_check_a(value: i64) -> bool {
    positive(value)
}

pub fn evaluate_check_b(value: i64) -> bool {
    flag_of(value) == Flag::Yes
}
`

const runtimeText = (source: string) =>
  JSON.stringify({
    schemaVersion: 1,
    modules: [
      {
        name: 'checkruntime',
        dependencies: [],
        files: [{ path: 'crates/fixture/src/values.rs', source }],
      },
    ],
  })

// A suite that carried the fixture runtime with its checks, as the recorder keeps it.
function recorded(store: Store, source: string): SuiteRecord {
  const runtime = JSON.parse(runtimeText(source)) as {
    modules: { name: string; files: { path: string; source: string }[] }[]
  }
  const carried = {
    schemaVersion: 1,
    modules: [
      ...runtime.modules,
      {
        name: 'checks',
        dependencies: ['checkruntime'],
        files: [{ path: 'checks/checks.rs', source: checks }],
      },
    ],
  }
  const result = callFingerprint(
    [],
    { value: carried },
    new Map([['crates/fixture/src/values.rs', source]]),
  )
  return {
    version: 5,
    suite: 'suite.ts',
    passed: true,
    roots: ['suite.ts'],
    tree: 'recorded',
    loaded: [],
    processModules: [],
    reads: {},
    insideReads: {},
    calls: [
      {
        entry: 'gen.ts#prepare',
        args: 'arguments',
        fingerprint: result.fingerprint,
        runtime: result.runtime,
        sources: storeSources(store, result.sources),
      },
    ],
    entries: ['gen.ts#prepare'],
    runtimeSources: storeText(store, runtimeText(source)),
    toolchain: {},
  }
}

function judged(edited: string, base = values) {
  const store = memoryStore()
  const record = recorded(store, base)
  const judge = runtimeJudge(store, runtimeText(edited))
  return {
    change: judge.change(record),
    changed: judge.variants(record, record.calls[0]!).map((variant) => variant.changed),
  }
}

const edit = (from: string, to: string) => {
  expect(values).toContain(from)
  return values.replace(from, to)
}

describe('runtime item reach', () => {
  it('keeps a suite on an unchanged runtime', () => {
    expect(judged(values)).toEqual({ change: undefined, changed: [false] })
  })

  it('judges each runtime variant by the files it carries', () => {
    const other = 'crates/fixture/src/other.rs'
    const source = (text: string) => {
      const parsed = JSON.parse(runtimeText(values)) as { modules: { files: object[] }[] }
      parsed.modules[0]!.files.push({ path: other, source: text })
      return JSON.stringify(parsed)
    }
    const twice = 'pub fn twice(value: i64) -> i64 {\n    value + value\n}\n'
    const store = memoryStore()
    const narrow = recorded(store, values)
    const [graph] = narrow.calls[0]!.sources
    const [runtime, generated] = graph!
    const wide = [{ ...runtime!, files: [...runtime!.files, other] }, generated!]
    const hash = callFingerprint(
      [],
      { value: { path: other, source: twice } },
      new Map([[other, twice]]),
    ).runtime
    const record: SuiteRecord = {
      ...narrow,
      calls: [
        narrow.calls[0]!,
        {
          ...narrow.calls[0]!,
          runtime: { ...narrow.calls[0]!.runtime, ...hash },
          sources: [wide, graph!],
        },
      ],
      runtimeSources: storeText(store, source(twice)),
    }
    const judge = runtimeJudge(store, source(twice.replace('value + value', 'value * 2i64')))
    expect(judge.change(record)).toBe(undefined)
    const [first, second] = record.calls.map((call) => judge.variants(record, call))
    expect(first!.map((variant) => variant.changed)).toEqual([false])
    expect(second!.map((variant) => variant.changed)).toEqual([true, false])
    expect(second![1]!.key).toBe(first![0]!.key)
    expect(second![0]!.key).not.toBe(first![0]!.key)
    expect(judge.change({ ...record, calls: record.calls.slice(0, 1) })).toBe(undefined)
  })

  it('selects a suite whose generated sources do not parse once the runtime they carried changed', () => {
    const store = memoryStore()
    const record = recorded(store, values)
    const [graph] = record.calls[0]!.sources
    const unparsable = { path: 'checks/checks.rs', blob: storeText(store, 'fn (') }
    const call = {
      ...record.calls[0]!,
      sources: [[graph![0]!, { ...graph![1]!, files: [unparsable] }]],
    }
    const broken = { ...record, calls: [call] }
    expect(runtimeJudge(store, runtimeText(values)).change(broken)).toBe(undefined)
    expect(
      runtimeJudge(store, runtimeText(edit('value < 0i64', 'value <= 0i64'))).change(broken),
    ).toMatch(/^the carried generated sources do not parse: /u)
  })

  it('selects a suite when a function its checks reach changed', () => {
    expect(judged(edit('value > limit', 'value >= limit')).change).toBe('positive changed')
  })

  it('selects a suite when a type its checks reach changed its derives', () => {
    expect(
      judged(edit('#[derive(Clone, Copy, PartialEq, Eq)]', '#[derive(Clone, Copy, PartialEq)]'))
        .change,
    ).toBe('Flag changed')
  })

  it('keeps a suite when only an unreached function changed, and marks its variant', () => {
    expect(judged(edit('value < 0i64', 'value <= 0i64'))).toEqual({
      change: undefined,
      changed: [true],
    })
  })

  it('ignores a comment outside every item', () => {
    expect(judged(edit('// Unused by the checks.', '// Not used by any check.'))).toEqual({
      change: undefined,
      changed: [false],
    })
  })

  it('selects a suite when an added item takes a name its reach mentions', () => {
    expect(judged(values + '\npub const limit: i64 = 1i64;\n').change).toBe('limit was added')
    expect(
      judged(values + '\npub fn evaluateCheckA(value: i64) -> bool {\n    true\n}\n').change,
    ).toBe('evaluateCheckA was added')
  })

  it('keeps a suite when an added item takes no name its reach mentions', () => {
    expect(judged(values + '\npub fn unrelated(count: i64) -> i64 {\n    count\n}\n')).toEqual({
      change: undefined,
      changed: [true],
    })
  })

  it('selects a suite when a type is added under a primitive spelling', () => {
    expect(
      judged(values + '\n#[derive(Clone)]\npub struct f64 {\n    pub bits: i64,\n}\n').change,
    ).toBe('type f64 was added')
  })

  it('selects a suite when the runtime leaves the dialect, as a trait impl does', () => {
    expect(
      judged(values + '\nimpl Flag {\n    pub fn yes(&self) -> bool {\n        true\n    }\n}\n')
        .change,
    ).toMatch(/^the runtime is outside the CHECK transpiler: /u)
  })

  it('selects a suite only when a type its reach mentions stops being held in vectors', () => {
    const counted =
      values + '\npub fn count_flags(flags: Vec<Flag>) -> usize {\n    flags.len()\n}\n'
    expect(judged(counted)).toEqual({ change: undefined, changed: [true] })
    expect(judged(values, counted).change).toBe('the runtime no longer holds Flag in vectors')
  })

  it('selects a suite when an unreached item changes the value contract of a reached type', () => {
    expect(
      judged(values + '\npub fn sql__flag(flag: Flag) -> bool {\n    flag == Flag::Yes\n}\n')
        .change,
    ).toBe('the value contract of the runtime changed')
  })

  it('selects a suite when a carried file notice changed', () => {
    expect(judged(edit('Copyright fixture authors.', 'Copyright other authors.')).change).toBe(
      'a runtime file notice changed',
    )
  })

  it('selects a suite when the manifest of a crate it carried changed', async () => {
    const root = mkdtempSync(join(tmpdir(), 'pgsid-crates-'))
    try {
      mkdirSync(join(root, 'crates/fixture/src'), { recursive: true })
      writeFileSync(join(root, 'crates/fixture/Cargo.toml'), '[package]\nname = "fixture"\n')
      writeFileSync(join(root, 'crates/fixture/src/values.rs'), values)
      expect([...runtimeCrates(root, ['crates/fixture/src/values.rs', 'generated/x.rs'])]).toEqual([
        'crates/fixture',
      ])
      const manifest = 'crates/fixture/Cargo.toml'
      const record: SuiteRecord = {
        ...recorded(memoryStore(), values),
        reads: { [manifest]: observe(join(root, manifest)) },
      }
      writeFileSync(join(root, manifest), '[package]\nname = "fixture"\nedition = "2024"\n')
      const verdict = await judgeSuite('suite.ts', record, {
        graph: new Map([
          ['suite.ts', { edges: [], global: false, opaqueImports: 0, unresolved: [] }],
        ]),
        entries: new Map(),
        hashes: {},
        observe: (key) => observe(join(root, key)),
        toolchain: {},
        runtime: () => undefined,
        tree: () => ({}),
        replay: () => Promise.reject(new Error('no replay')),
        load: async () => {},
      })
      expect(verdict).toEqual({ selected: true, reason: `${manifest} changed` })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
