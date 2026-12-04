import { createEncoder, decode, UnrecordableValue, type Encoded } from './generation-codec.js'
import { generationEntry } from './generation-entries.js'
import { callFingerprinter, type CallFingerprint } from './generation-fingerprint.js'
import { loadBlob, type RecordedCall, type Store } from './generation-record.js'

// Replays recorded generation calls on the current tree, one at a time.
//
// The calls of a suite share their large arguments, such as a catalog, and a run hands each call the
// same object. A replay does too: an argument written apart is decoded once and given to every call
// that names it, for as long as each call leaves it as it was. A call that changes it, or returns
// something else because an earlier call did, differs from its record in its fingerprint, which holds
// the arguments as the call left them.

// What is kept for later calls, by length of text. Every full collection walks the objects kept, and the
// generator's work brings one about every few calls, so little more than the arguments of one
// suite is worth keeping. Frozen data is a translated runtime, longer than anything else.
const keptTexts = 1 << 24
const keptArguments = 1 << 22
const keptFrozen = 1 << 25

type RecentlyUsed<V> = {
  get(key: string): V | undefined
  set(key: string, value: V, length: number): void
  delete(key: string): void
}

// The most recently used values whose lengths stay within the limit.
function recentlyUsed<V>(limit: number): RecentlyUsed<V> {
  const kept = new Map<string, { value: V; length: number }>()
  let total = 0
  const remove = (key: string) => {
    total -= kept.get(key)?.length ?? 0
    kept.delete(key)
  }
  return {
    get(key) {
      const found = kept.get(key)
      if (!found) return undefined
      kept.delete(key)
      kept.set(key, found)
      return found.value
    },
    set(key, value, length) {
      remove(key)
      kept.set(key, { value, length })
      total += length
      for (const oldest of kept.keys()) {
        if (total <= limit || oldest === key) break
        remove(oldest)
      }
    },
    delete: remove,
  }
}

// The objects of a decoded unit by the ids its encoding gave them: in the order a walk first
// meets them.
function unitObjects(unit: unknown): object[] {
  const objects = new Set<object>()
  const walk = (value: unknown): void => {
    if (typeof value !== 'object' || value === null || objects.has(value)) return
    objects.add(value)
    if (value instanceof Map)
      for (const [key, entry] of value) {
        walk(key)
        walk(entry)
      }
    else if (value instanceof Set) for (const entry of value) walk(entry)
    else if (!(value instanceof Uint8Array)) for (const entry of Object.values(value)) walk(entry)
  }
  walk(unit)
  return [...objects]
}

const withPart = (encoded: Encoded[], index: number, part: Encoded): Encoded =>
  encoded.map((known, at) => (at === index ? part : known))

type Unit = { token: Encoded[]; value: object; objects?: object[] }

// Decodes the arguments of recorded calls, keeping the units among them while the calls leave them
// as they were.
function argumentReader(store: Store) {
  const texts = recentlyUsed<string>(keptTexts)
  const text = (key: string): string => {
    let found = texts.get(key)
    if (found === undefined) texts.set(key, (found = loadBlob(store, key)), found.length)
    return found
  }

  // Tells whether a call left an argument as it was, as the run told whether it met it again.
  const encoder = createEncoder()
  const unchanged = ({ token, value }: Unit): boolean => {
    try {
      const encoded = encoder.encode([value], [value])
      return JSON.stringify(encoded) === JSON.stringify(['a', 0, [token], 0])
    } catch (error) {
      if (error instanceof UnrecordableValue) return false
      throw error
    }
  }

  const frozen = recentlyUsed<Unit>(keptFrozen)
  const changeable = recentlyUsed<Unit>(keptArguments)
  const unitsOf = (token: Encoded[]) => (token[0] === 'J' ? frozen : changeable)
  const unitOf = (token: Encoded[], taken: ReadonlySet<Unit>): Unit => {
    const key = token[1] as string
    const units = unitsOf(token)
    const known = units.get(key)
    if (known && !taken.has(known)) return known
    const encoded = loadBlob(store, key)
    const unit: Unit = {
      token,
      value: decode(token, (name) => (name === key ? encoded : text(name))) as object,
    }
    // Two equal arguments of one call were two objects, of which one is kept.
    if (!known && unchanged(unit)) units.set(key, unit, encoded.length)
    return unit
  }

  return {
    encoder,
    read(key: string): { args: unknown[]; taken: Set<Unit> } {
      const taken = new Set<Unit>()
      const ordered: Unit[] = []
      // What stands in the encoding for each unit and each reference into one.
      const placed = new Map<string, unknown>()
      const place = (value: unknown): Encoded => {
        const name = `placed ${placed.size}`
        placed.set(name, value)
        return ['s', name]
      }
      const walk = (item: Encoded): Encoded => {
        if (!Array.isArray(item)) return item
        const pair = ([left, right]: [Encoded, Encoded]): Encoded => [walk(left), walk(right)]
        switch (item[0]) {
          case 'U':
          case 'J': {
            const unit = unitOf(item, taken)
            taken.add(unit)
            ordered.push(unit)
            return place(unit.value)
          }
          case 'R': {
            const unit = ordered[(item[1] as number) - 1]!
            return place((unit.objects ??= unitObjects(unit.value))[item[2] as number])
          }
          case 'a':
          case 'S':
            return withPart(item, 2, (item[2] as Encoded[]).map(walk))
          case 'm':
            return withPart(item, 2, (item[2] as [Encoded, Encoded][]).map(pair))
          case 'o':
            return withPart(item, 4, (item[4] as [Encoded, Encoded][]).map(pair))
          default:
            return item
        }
      }
      const encoded = walk(JSON.parse(loadBlob(store, key)) as Encoded)
      // A stand-in is decoded as a long string is, by its name.
      const named = (name: string) => (placed.has(name) ? placed.get(name) : text(name)) as string
      return { args: decode(encoded, named) as unknown[], taken }
    },
    // Drops the arguments a call changed.
    release(taken: ReadonlySet<Unit>): void {
      for (const unit of taken)
        if (!unchanged(unit)) unitsOf(unit.token).delete(unit.token[1] as string)
    },
  }
}

export type Replayer = (call: RecordedCall) => Promise<CallFingerprint>

export function generationReplayer(
  store: Store,
  // The maintained runtime sources of the current tree, by path.
  sources: ReadonlyMap<string, string>,
  load: (module: string) => Promise<Record<string, unknown>>,
): Replayer {
  // Calls of one entry point, and those that carried one runtime, follow one another, and other
  // calls share little with them.
  let reading: { entry: string; reader: ReturnType<typeof argumentReader> } | undefined
  let printing:
    | {
        reader: ReturnType<typeof argumentReader>
        runtime: object
        print: ReturnType<typeof callFingerprinter>
      }
    | undefined
  return async (call) => {
    const { entry, name } = generationEntry(call.entry)
    const module = await load(entry.module)
    if (reading?.entry !== call.entry)
      reading = { entry: call.entry, reader: argumentReader(store) }
    const { reader } = reading
    if (printing?.reader !== reader || printing.runtime !== call.runtime)
      printing = {
        reader,
        runtime: call.runtime,
        print: callFingerprinter(sources, call.runtime, reader.encoder),
      }
    const { print } = printing
    const { args, taken } = reader.read(call.args!)
    let outcome: { value: unknown } | { thrown: unknown }
    try {
      let value = (module[name] as (...a: unknown[]) => unknown)(...args)
      if (value instanceof Promise) value = await value
      outcome = { value: entry.shape ? entry.shape(value) : value }
    } catch (error) {
      outcome = { thrown: error }
    }
    try {
      return print(args, outcome)
    } finally {
      reader.release(taken)
    }
  }
}
