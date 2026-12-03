import { createHash } from 'node:crypto'

// Values passed to and returned from recorded generation calls, written as JSON that keeps what
// JSON alone loses: undefined against a missing property, bigints, non-finite numbers and -0, Maps,
// Sets, byte arrays, holes, prototype-less objects, frozen objects and arrays, and which places hold
// the same object. Decoding gives a value that the generator cannot tell from the recorded one;
// anything it could tell apart, such as a function or a class instance, is refused when encoding.
//
// A call's arguments are encoded each as a unit of its own when large enough and sharing no object
// with what precedes them: the unit is written apart and stands in the encoding by the hash of its
// text, so a run stores an argument many calls share once. A unit whose objects are all frozen
// arrays and plain objects, each met once and holding nothing JSON loses, is written as its JSON
// text. An encoder keeps the units it wrote by the argument's identity, and encodes an argument it
// meets again by comparing it with the unit instead of writing it anew; a unit whose every object
// is frozen cannot change and is not compared at all.

export type Encoded = null | boolean | number | string | Encoded[]

export class UnrecordableValue extends Error {}

// Strings at least this long are stored once, by hash, beside the records.
const blobThreshold = 1024

// Arguments holding fewer values than this are encoded in place.
const unitThreshold = 256

// Long strings whose hash an encoder keeps, by total length.
const hashedLengthLimit = 1 << 25

export const sha256 = (data: string | Uint8Array): string =>
  createHash('sha256').update(data).digest('hex')

export type EncodeOptions = {
  // Receives each long string, and each unit's text, under its hash; without it only the hash is
  // kept.
  blob?: (hash: string, text: string) => void
  // Replaces an object by a token, for parts of an output that are compared another way. It must
  // answer from the object's content alone, and hand what else it learns of the object to
  // `report` rather than keep it.
  replace?: (value: object, report: (effect: unknown) => void) => Encoded | undefined
  // Receives what `replace` reported, in encoding order, also when a unit is written by its hash.
  effect?: (effect: unknown) => void
  // An encoder without `replace` whose frozen units this one takes as its own where `replace`
  // keeps every object of the unit, which then encodes here as it does there.
  frozenFrom?: Encoder
}

export type Encoder = {
  // Encodes a value; each of `roots` found in it is a candidate unit.
  encode(value: unknown, roots?: readonly unknown[]): Encoded
  // The frozen unit written for a root, with its objects in id order.
  frozenUnit(root: object): { tag: string; hash: string; objects: readonly object[] } | undefined
}

type Unit = {
  // 'J' for a unit written as JSON text, 'U' for one written as an encoding.
  tag: 'U' | 'J'
  hash: string
  effects: unknown[]
  // The unit's encoding and its long strings in encoding order, compared with the argument when
  // it is met again; absent when every object of the unit is frozen.
  encoded?: Encoded
  strings?: string[]
  // The objects of a frozen unit in id order.
  objects?: readonly object[]
}

// A failure a nested value raised, with the path to it collected while it unwinds.
class Unrecordable {
  path = ''
  constructor(readonly reason: string) {}
}

const within = (error: unknown, step: string): unknown => {
  if (error instanceof Unrecordable) error.path = step + error.path
  return error
}

// Raised while writing or comparing a unit that holds an object met before it.
const shared = Symbol('shared')

// Objects of different units are told apart by their unit's ordinal times this.
const segmentSize = 2 ** 32

const plainPrototype = (value: object): 'plain' | 'null' | undefined => {
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype ? 'plain' : prototype === null ? 'null' : undefined
}

const arrayIndex = /^(?:0|[1-9]\d*)$/u

// The keys of an object in order, refusing symbol keys.
function ownKeys(item: object): string[] {
  const keys = Reflect.ownKeys(item)
  for (const key of keys)
    if (typeof key === 'symbol')
      throw new Unrecordable(': symbol-keyed properties cannot be recorded')
  return keys as string[]
}

// The value of a data property, refusing an accessor or a hidden property.
function dataValue(item: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(item, key)!
  if (!('value' in descriptor) || !descriptor.enumerable)
    throw new Unrecordable(`.${key}: accessor or hidden property`)
  return descriptor.value
}

// Whether an array has a property besides its elements and length. Present elements are counted
// by the caller, so the keys are filtered only when they say there is one.
function namedArrayProperties(item: unknown[], present: number): boolean {
  const keys = ownKeys(item)
  if (keys.length === present + 1) return false
  return keys.some((key) => key !== 'length' && !arrayIndex.test(key))
}

const isTag = (encoded: Encoded, tag: string): encoded is Encoded[] =>
  Array.isArray(encoded) && encoded[0] === tag

const sameEncoded = (left: Encoded, right: Encoded): boolean => {
  if (!Array.isArray(left) || !Array.isArray(right)) return left === right
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index++)
    if (!sameEncoded(left[index]!, right[index]!)) return false
  return true
}

const bytesKind = (item: Uint8Array): 'Buffer' | 'Uint8Array' | undefined =>
  Buffer.isBuffer(item)
    ? 'Buffer'
    : Object.getPrototypeOf(item) === Uint8Array.prototype
      ? 'Uint8Array'
      : undefined

const base64 = (item: Uint8Array): string =>
  Buffer.from(item.buffer, item.byteOffset, item.byteLength).toString('base64')

export function createEncoder(options: EncodeOptions = {}): Encoder {
  const units = new WeakMap<object, Unit>()
  // The keys of each frozen array and plain object walked, found to be data properties apart from
  // an array's elements and length: a frozen object keeps its properties, so they are read once.
  const frozenKeys = new WeakMap<object, readonly string[]>()
  // The encoding of each frozen array and plain object walked whose values are all primitives kept
  // in place: nothing in it can change, so a comparison meeting it against that same encoding is
  // done.
  const leaves = new WeakMap<object, Encoded>()
  const inPlace = (value: unknown): boolean =>
    value === null ||
    (typeof value !== 'object' &&
      typeof value !== 'function' &&
      !(typeof value === 'string' && value.length >= blobThreshold))
  // Each object of a unit whose objects are all frozen, with its id there. An object belongs to
  // one such unit at most.
  const members = new WeakMap<object, { unit: Unit; id: number }>()
  const hashes = new Map<string, string>()
  let hashedLength = 0
  const stringHash = (text: string): string => {
    let hash = hashes.get(text)
    if (hash === undefined) {
      hash = sha256(text)
      options.blob?.(hash, text)
      if (hashedLength + text.length > hashedLengthLimit) {
        hashes.clear()
        hashedLength = 0
      }
      hashes.set(text, hash)
      hashedLength += text.length
    }
    return hash
  }
  const applyEffects = (effects: readonly unknown[]) => {
    for (const effect of effects) options.effect?.(effect)
  }
  const makeFrozen = (root: object, unit: Unit, objects: readonly object[]): boolean => {
    if (objects.some((object) => members.has(object))) return false
    objects.forEach((object, id) => members.set(object, { unit, id }))
    unit.objects = objects
    units.set(root, unit)
    return true
  }
  // A frozen unit of `frozenFrom` taken as this encoder's: `replace` is asked of its objects in
  // the order a walk meets them, and must replace none.
  const takeFrozen = (root: object): Unit | undefined => {
    const base = options.frozenFrom?.frozenUnit(root)
    if (!base) return undefined
    const unit: Unit = { tag: base.tag as Unit['tag'], hash: base.hash, effects: [] }
    const report = (effect: unknown) => unit.effects.push(effect)
    for (const object of base.objects)
      if (options.replace?.(object, report) !== undefined) return undefined
    return makeFrozen(root, unit, base.objects) ? unit : undefined
  }

  function encode(value: unknown, roots: readonly unknown[] = []): Encoded {
    const rootSet = new Set<object>()
    for (const root of roots) if (typeof root === 'object' && root !== null) rootSet.add(root)
    // Every object encoded so far, by its unit's ordinal (0 outside units) and its id there.
    const seen = new Map<object, number>()
    const writtenFrozen = new Map<Unit, number>()
    let unitCount = 0
    // The unit being written: its ordinal, ids given, whether an object of another unit refuses
    // it, whether its objects are all frozen, and what it collected.
    let segment = 0
    let count = 0
    // Values walked, which a unit must reach to stand apart.
    let size = 0
    let strict = false
    let frozen = true
    let objects: object[] | undefined
    let effects: unknown[] | undefined
    let strings: string[] | undefined
    const report = (effect: unknown) => {
      if (effects) effects.push(effect)
      else options.effect?.(effect)
    }

    const walk = (item: unknown): Encoded => {
      size++
      switch (typeof item) {
        case 'undefined':
          return ['u']
        case 'boolean':
          return item
        case 'number':
          if (Object.is(item, -0)) return ['n', '-0']
          return Number.isFinite(item) ? item : ['n', String(item)]
        case 'bigint':
          return ['i', item.toString()]
        case 'string':
          if (item.length < blobThreshold) return item
          strings?.push(item)
          return ['s', stringHash(item)]
        case 'object': {
          if (item === null) return null
          const known = seen.get(item)
          if (known !== undefined) {
            const unit = Math.floor(known / segmentSize)
            if (unit === segment) return ['r', known % segmentSize]
            if (strict) throw shared
            return ['R', unit, known % segmentSize]
          }
          if (writtenFrozen.size) {
            const member = members.get(item)
            const memberUnit = member && writtenFrozen.get(member.unit)
            if (memberUnit !== undefined) {
              if (strict) throw shared
              return ['R', memberUnit, member!.id]
            }
          }
          if (segment === 0 && rootSet.has(item)) {
            const token = asUnit(item)
            if (token) return token
          }
          return fresh(item)
        }
        default:
          throw new Unrecordable(`: a ${typeof item} cannot be recorded`)
      }
    }

    const fresh = (item: object): Encoded => {
      const replaced = options.replace?.(item, report)
      if (replaced !== undefined) {
        // A token is read from the object's content, which may change.
        frozen = false
        return replaced
      }
      const id = count++
      seen.set(item, segment * segmentSize + id)
      objects?.push(item)
      return walkObject(item, id)
    }

    const walkObject = (item: object, id: number): Encoded => {
      if (Array.isArray(item)) {
        if (Object.getPrototypeOf(item) !== Array.prototype)
          throw new Unrecordable(': array subclass')
        const isFrozen = Object.isFrozen(item)
        if (!isFrozen) frozen = false
        const elements: Encoded[] = []
        let present = 0
        let leaf = isFrozen
        let index = 0
        try {
          for (; index < item.length; index++)
            if (index in item) {
              present++
              const element = item[index]
              leaf &&= inPlace(element)
              elements.push(walk(element))
            } else elements.push(['h'])
        } catch (error) {
          throw within(error, `[${index}]`)
        }
        if (!frozenKeys.has(item)) {
          if (namedArrayProperties(item, present))
            throw new Unrecordable(': array with named properties')
          if (isFrozen) frozenKeys.set(item, [])
        }
        const node: Encoded = ['a', id, elements, isFrozen ? 1 : 0]
        if (leaf) leaves.set(item, node)
        return node
      }
      if (item instanceof Map && Object.getPrototypeOf(item) === Map.prototype) {
        frozen = false
        const entries: Encoded[] = []
        let index = 0
        try {
          for (const [key, entry] of item) {
            entries.push([walk(key), walk(entry)])
            index++
          }
        } catch (error) {
          throw within(error, `<${index}>`)
        }
        return ['m', id, entries]
      }
      if (item instanceof Set && Object.getPrototypeOf(item) === Set.prototype) {
        frozen = false
        const entries: Encoded[] = []
        let index = 0
        try {
          for (const entry of item) {
            entries.push(walk(entry))
            index++
          }
        } catch (error) {
          throw within(error, `<${index}>`)
        }
        return ['S', id, entries]
      }
      if (item instanceof Uint8Array) {
        frozen = false
        const kind = bytesKind(item)
        if (!kind) throw new Unrecordable(': typed array subclass')
        return ['y', id, kind, base64(item)]
      }
      if (item instanceof Date && Object.getPrototypeOf(item) === Date.prototype) {
        frozen = false
        return ['d', id, walk(item.getTime())]
      }
      const prototype = plainPrototype(item)
      if (!prototype)
        throw new Unrecordable(
          `: an instance of ${(item as { constructor?: { name?: string } }).constructor?.name ?? 'an unknown class'}`,
        )
      const isFrozen = Object.isFrozen(item)
      if (!isFrozen) frozen = false
      const entries: Encoded[] = []
      const known = frozenKeys.get(item)
      const keys = known ?? ownKeys(item)
      let leaf = isFrozen
      for (const key of keys) {
        const entry = known ? (item as Record<string, unknown>)[key] : dataValue(item, key)
        leaf &&= inPlace(entry)
        try {
          entries.push([key, walk(entry)])
        } catch (error) {
          throw within(error, `.${key}`)
        }
      }
      if (isFrozen && !known) frozenKeys.set(item, keys)
      const node: Encoded = ['o', id, prototype === 'null' ? 1 : 0, isFrozen ? 1 : 0, entries]
      if (leaf) leaves.set(item, node)
      return node
    }

    // A root met for the first time in this value: its unit's token, or none when it is encoded
    // in place.
    const asUnit = (item: object): Encoded | undefined => {
      const ordinal = unitCount + 1
      const known = units.get(item) ?? takeFrozen(item)
      if (known && !known.encoded) {
        for (const object of seen.keys()) if (members.get(object)?.unit === known) return undefined
        unitCount = ordinal
        writtenFrozen.set(known, ordinal)
        applyEffects(known.effects)
        return [known.tag, known.hash]
      }
      if (known) {
        const verdict = compare(item, known, ordinal)
        if (verdict === 'shared') return undefined
        if (verdict === 'same') {
          unitCount = ordinal
          applyEffects(known.effects)
          return ['U', known.hash]
        }
      }
      const json = writeJson(item, ordinal)
      return json === 'encode' ? write(item, ordinal) : json
    }

    // A unit written as JSON text: its token, none when the root is encoded in place, or 'encode'
    // when it holds something JSON loses or an object that is not frozen.
    const writeJson = (item: object, ordinal: number): Encoded | undefined | 'encode' => {
      if ('toJSON' in Object.prototype || 'toJSON' in Array.prototype) return 'encode'
      const base = ordinal * segmentSize
      const written: object[] = []
      const found: unknown[] = []
      let values = 0
      let verdict: 'plain' | 'encode' | 'shared' = 'plain'
      const visit = (value: unknown): void => {
        if (verdict !== 'plain') return
        switch (typeof value) {
          case 'string':
          case 'boolean':
            return
          case 'number':
            if (!Number.isFinite(value) || Object.is(value, -0)) verdict = 'encode'
            return
          case 'object':
            break
          default:
            verdict = 'encode'
            return
        }
        if (value === null) return
        const known = seen.get(value)
        if (known !== undefined) {
          verdict = known < base ? 'shared' : 'encode'
          return
        }
        if (writtenFrozen.size) {
          const member = members.get(value)
          if (member && writtenFrozen.has(member.unit)) {
            verdict = 'shared'
            return
          }
        }
        if (
          !Object.isFrozen(value) ||
          options.replace?.(value, (effect) => found.push(effect)) !== undefined
        ) {
          verdict = 'encode'
          return
        }
        seen.set(value, base + written.length)
        written.push(value)
        if (Array.isArray(value)) {
          if (Object.getPrototypeOf(value) !== Array.prototype) verdict = 'encode'
          for (let index = 0; index < value.length && verdict === 'plain'; index++) {
            if (!(index in value)) verdict = 'encode'
            values++
            visit(value[index])
          }
          if (verdict === 'plain' && !frozenKeys.has(value)) {
            if (namedArrayProperties(value, value.length)) verdict = 'encode'
            else frozenKeys.set(value, [])
          }
          return
        }
        if (Object.getPrototypeOf(value) !== Object.prototype) {
          verdict = 'encode'
          return
        }
        const keys = frozenKeys.get(value) ?? ownKeys(value)
        for (const key of keys) {
          const descriptor = Object.getOwnPropertyDescriptor(value, key)!
          if (!('value' in descriptor) || !descriptor.enumerable) verdict = 'encode'
          if (verdict !== 'plain') return
          values++
          visit(descriptor.value)
        }
        frozenKeys.set(value, keys)
      }
      try {
        visit(item)
      } catch (error) {
        // An object the walk that encodes it refuses.
        if (!(error instanceof Unrecordable)) throw error
        verdict = 'encode'
      }
      if (verdict !== 'plain' || values < unitThreshold) {
        for (const object of written) seen.delete(object)
        return verdict === 'encode' ? 'encode' : undefined
      }
      const text = JSON.stringify(item)
      const unit: Unit = { tag: 'J', hash: sha256(text), effects: found }
      options.blob?.(unit.hash, text)
      if (makeFrozen(item, unit, written)) writtenFrozen.set(unit, ordinal)
      unitCount = ordinal
      applyEffects(unit.effects)
      return ['J', unit.hash]
    }

    const write = (item: object, ordinal: number): Encoded | undefined => {
      const outer = { segment, count, strict, frozen, objects, effects, strings }
      segment = ordinal
      count = 0
      const sizeBefore = size
      strict = true
      frozen = true
      objects = []
      effects = []
      strings = []
      let encoded: Encoded | undefined
      const written = { objects, effects, strings }
      try {
        encoded = fresh(item)
      } catch (error) {
        if (error !== shared) throw error
      }
      const allFrozen = frozen
      ;({ segment, count, strict, frozen, objects, effects, strings } = outer)
      if (encoded === undefined || size - sizeBefore < unitThreshold) {
        for (const object of written.objects) seen.delete(object)
        return undefined
      }
      const text = JSON.stringify(encoded)
      const unit: Unit = { tag: 'U', hash: sha256(text), effects: written.effects }
      options.blob?.(unit.hash, text)
      if (allFrozen && makeFrozen(item, unit, written.objects)) writtenFrozen.set(unit, ordinal)
      else {
        unit.encoded = encoded
        unit.strings = written.strings
        units.set(item, unit)
      }
      unitCount = ordinal
      applyEffects(unit.effects)
      return ['U', unit.hash]
    }

    // Whether a root encodes as its unit did, without writing it: the walk above, comparing each
    // part with the unit's encoding instead of building one.
    const compare = (item: object, unit: Unit, ordinal: number): 'same' | 'differs' | 'shared' => {
      // The unit's objects enter `seen` as they are met, and leave it again unless all match.
      const met: object[] = []
      const base = ordinal * segmentSize
      let stringIndex = 0
      const ignore = () => {}
      const check = (value: unknown, expected: Encoded): boolean => {
        switch (typeof value) {
          case 'undefined':
            return isTag(expected, 'u')
          case 'boolean':
            return expected === value
          case 'number':
            if (Object.is(value, -0)) return isTag(expected, 'n') && expected[1] === '-0'
            return Number.isFinite(value)
              ? expected === value
              : isTag(expected, 'n') && expected[1] === String(value)
          case 'bigint':
            return isTag(expected, 'i') && expected[1] === value.toString()
          case 'string':
            if (value.length < blobThreshold) return expected === value
            return isTag(expected, 's') && unit.strings![stringIndex++] === value
          case 'object': {
            if (value === null) return expected === null
            const known = seen.get(value)
            if (known !== undefined) {
              if (known < base) throw shared
              return isTag(expected, 'r') && expected[1] === known - base
            }
            if (writtenFrozen.size) {
              const member = members.get(value)
              if (member && writtenFrozen.has(member.unit)) throw shared
            }
            const replaced = options.replace?.(value, ignore)
            if (replaced !== undefined) return sameEncoded(replaced, expected)
            const id = met.length
            seen.set(value, base + id)
            met.push(value)
            return (
              Array.isArray(expected) &&
              expected[1] === id &&
              (leaves.get(value) === expected || checkObject(value, expected))
            )
          }
          default:
            return false
        }
      }
      const checkObject = (value: object, expected: Encoded[]): boolean => {
        const tag = expected[0]
        if (Array.isArray(value)) {
          if (tag !== 'a' || Object.getPrototypeOf(value) !== Array.prototype) return false
          const elements = expected[2] as Encoded[]
          if (expected[3] !== (Object.isFrozen(value) ? 1 : 0)) return false
          if (elements.length !== value.length) return false
          let present = 0
          for (let index = 0; index < value.length; index++)
            if (index in value) {
              present++
              if (!check(value[index], elements[index]!)) return false
            } else if (!isTag(elements[index]!, 'h')) return false
          if (frozenKeys.has(value)) return true
          if (namedArrayProperties(value, present)) return false
          if (expected[3] === 1) frozenKeys.set(value, [])
          return true
        }
        if (value instanceof Map && Object.getPrototypeOf(value) === Map.prototype) {
          const entries = expected[2] as Encoded[][]
          if (tag !== 'm' || entries.length !== value.size) return false
          let index = 0
          for (const [key, entry] of value) {
            const expectedEntry = entries[index++]!
            if (!check(key, expectedEntry[0]!) || !check(entry, expectedEntry[1]!)) return false
          }
          return true
        }
        if (value instanceof Set && Object.getPrototypeOf(value) === Set.prototype) {
          const entries = expected[2] as Encoded[]
          if (tag !== 'S' || entries.length !== value.size) return false
          let index = 0
          for (const entry of value) if (!check(entry, entries[index++]!)) return false
          return true
        }
        if (value instanceof Uint8Array) {
          const kind = bytesKind(value)
          return (
            tag === 'y' &&
            kind !== undefined &&
            expected[2] === kind &&
            expected[3] === base64(value)
          )
        }
        if (value instanceof Date && Object.getPrototypeOf(value) === Date.prototype)
          return tag === 'd' && check(value.getTime(), expected[2]!)
        const prototype = plainPrototype(value)
        if (!prototype || tag !== 'o') return false
        if (expected[2] !== (prototype === 'null' ? 1 : 0)) return false
        if (expected[3] !== (Object.isFrozen(value) ? 1 : 0)) return false
        const entries = expected[4] as [string, Encoded][]
        const known = frozenKeys.get(value)
        const keys = known ?? ownKeys(value)
        if (keys.length !== entries.length) return false
        for (let index = 0; index < keys.length; index++) {
          const key = keys[index]!
          const expectedEntry = entries[index]!
          if (key !== expectedEntry[0]) return false
          const entry = known ? (value as Record<string, unknown>)[key] : dataValue(value, key)
          if (!check(entry, expectedEntry[1])) return false
        }
        if (expected[3] === 1 && !known) frozenKeys.set(value, keys)
        return true
      }
      let verdict: 'same' | 'differs' | 'shared'
      try {
        verdict = check(item, unit.encoded!) ? 'same' : 'differs'
      } catch (error) {
        if (error === shared) verdict = 'shared'
        // The walk that writes the unit anew raises what the value cannot be recorded for.
        else if (error instanceof Unrecordable) verdict = 'differs'
        else throw error
      }
      if (verdict !== 'same') for (const object of met) seen.delete(object)
      return verdict
    }

    try {
      return walk(value)
    } catch (error) {
      if (error instanceof Unrecordable)
        throw new UnrecordableValue(`$${error.path}${error.reason}`)
      throw error
    }
  }

  return {
    encode,
    frozenUnit: (root) => {
      const unit = units.get(root)
      return unit?.objects && { tag: unit.tag, hash: unit.hash, objects: unit.objects }
    },
  }
}

export const encode = (value: unknown, options: EncodeOptions = {}): Encoded =>
  createEncoder(options).encode(value)

export function decode(encoded: Encoded, blob: (hash: string) => string): unknown {
  const segments: Map<number, unknown>[] = [new Map()]
  const walk = (item: Encoded, objects: Map<number, unknown>): unknown => {
    if (!Array.isArray(item)) return item
    const tag = item[0]
    switch (tag) {
      case 'u':
        return undefined
      case 'n':
        return item[1] === '-0' ? -0 : Number(item[1])
      case 'i':
        return BigInt(item[1] as string)
      case 's':
        return blob(item[1] as string)
      case 'r':
        if (!objects.has(item[1] as number)) throw new Error(`Undefined reference ${item[1]}`)
        return objects.get(item[1] as number)
      case 'R': {
        const unit = segments[item[1] as number]
        if (!unit?.has(item[2] as number))
          throw new Error(`Undefined reference ${item[1]}:${item[2]}`)
        return unit.get(item[2] as number)
      }
      case 'U': {
        const unit = new Map<number, unknown>()
        segments.push(unit)
        return walk(JSON.parse(blob(item[1] as string)) as Encoded, unit)
      }
      case 'J': {
        const unit = new Map<number, unknown>()
        segments.push(unit)
        const freeze = (value: unknown): void => {
          if (typeof value !== 'object' || value === null) return
          unit.set(unit.size, value)
          Object.values(value).forEach(freeze)
          Object.freeze(value)
        }
        const value: unknown = JSON.parse(blob(item[1] as string))
        freeze(value)
        return value
      }
      case 'a': {
        const array: unknown[] = []
        objects.set(item[1] as number, array)
        const elements = item[2] as Encoded[]
        array.length = elements.length
        elements.forEach((element, index) => {
          if (!(Array.isArray(element) && element[0] === 'h')) array[index] = walk(element, objects)
        })
        if (item[3] === 1) Object.freeze(array)
        return array
      }
      case 'm': {
        const map = new Map()
        objects.set(item[1] as number, map)
        for (const [key, value] of item[2] as [Encoded, Encoded][])
          map.set(walk(key, objects), walk(value, objects))
        return map
      }
      case 'S': {
        const set = new Set()
        objects.set(item[1] as number, set)
        for (const value of item[2] as Encoded[]) set.add(walk(value, objects))
        return set
      }
      case 'y': {
        const bytes = Buffer.from(item[3] as string, 'base64')
        const value = item[2] === 'Buffer' ? bytes : new Uint8Array(bytes)
        objects.set(item[1] as number, value)
        return value
      }
      case 'd': {
        const date = new Date(walk(item[2]!, objects) as number)
        objects.set(item[1] as number, date)
        return date
      }
      case 'o': {
        const object: Record<string, unknown> = item[2] === 1 ? Object.create(null) : {}
        objects.set(item[1] as number, object)
        for (const [key, value] of item[4] as [string, Encoded][])
          object[key] = walk(value, objects)
        if (item[3] === 1) Object.freeze(object)
        return object
      }
      default:
        throw new Error(`Unknown encoding tag ${String(tag)}`)
    }
  }
  return walk(encoded, segments[0]!)
}

// The hash of an encoding, which two values share exactly when the generator cannot tell them
// apart.
export const fingerprint = (encoded: Encoded): string => sha256(JSON.stringify(encoded))
