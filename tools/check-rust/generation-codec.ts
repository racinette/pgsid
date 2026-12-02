import { createHash } from 'node:crypto'

// Values passed to and returned from recorded generation calls, written as JSON that keeps what
// JSON alone loses: undefined against a missing property, bigints, non-finite numbers and -0, Maps,
// Sets, byte arrays, holes, prototype-less objects, and which places hold the same object. Decoding
// gives a value that the generator cannot tell from the recorded one; anything it could tell apart,
// such as a function or a class instance, is refused when encoding.

export type Encoded = null | boolean | number | string | Encoded[]

export class UnrecordableValue extends Error {}

// Strings at least this long are stored once, by hash, beside the records.
const blobThreshold = 1024

export const sha256 = (data: string | Uint8Array): string =>
  createHash('sha256').update(data).digest('hex')

export type EncodeOptions = {
  // Receives each long string under its hash; without it only the hash is kept.
  blob?: (hash: string, text: string) => void
  // Replaces an object by a token, for parts of an output that are compared another way.
  replace?: (value: object) => Encoded | undefined
}

const plainPrototype = (value: object): 'plain' | 'null' | undefined => {
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype ? 'plain' : prototype === null ? 'null' : undefined
}

export function encode(value: unknown, options: EncodeOptions = {}): Encoded {
  const ids = new Map<object, number>()
  const walk = (item: unknown, at: string): Encoded => {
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
      case 'string': {
        if (item.length < blobThreshold) return item
        const hash = sha256(item)
        options.blob?.(hash, item)
        return ['s', hash]
      }
      case 'object': {
        if (item === null) return null
        const known = ids.get(item)
        if (known !== undefined) return ['r', known]
        const replaced = options.replace?.(item)
        if (replaced !== undefined) return replaced
        const id = ids.size
        ids.set(item, id)
        return walkObject(item, id, at)
      }
      default:
        throw new UnrecordableValue(`${at}: a ${typeof item} cannot be recorded`)
    }
  }
  const ownData = (
    item: object,
    at: string,
    skip: (key: string) => boolean,
  ): [string, Encoded][] => {
    if (Object.getOwnPropertySymbols(item).length)
      throw new UnrecordableValue(`${at}: symbol-keyed properties cannot be recorded`)
    const entries: [string, Encoded][] = []
    for (const key of Object.getOwnPropertyNames(item)) {
      if (skip(key)) continue
      const descriptor = Object.getOwnPropertyDescriptor(item, key)!
      if (!('value' in descriptor) || !descriptor.enumerable)
        throw new UnrecordableValue(`${at}.${key}: accessor or hidden property`)
      entries.push([key, walk(descriptor.value, `${at}.${key}`)])
    }
    return entries
  }
  const walkObject = (item: object, id: number, at: string): Encoded => {
    if (Array.isArray(item)) {
      if (Object.getPrototypeOf(item) !== Array.prototype)
        throw new UnrecordableValue(`${at}: array subclass`)
      const elements: Encoded[] = []
      for (let index = 0; index < item.length; index++)
        elements.push(index in item ? walk(item[index], `${at}[${index}]`) : ['h'])
      const extra = ownData(item, at, (key) => key === 'length' || /^(?:0|[1-9]\d*)$/u.test(key))
      if (extra.length) throw new UnrecordableValue(`${at}: array with named properties`)
      return ['a', id, elements]
    }
    if (item instanceof Map && Object.getPrototypeOf(item) === Map.prototype)
      return [
        'm',
        id,
        [...item].map(([key, entry], index) => [
          walk(key, `${at}<key ${index}>`),
          walk(entry, `${at}<${index}>`),
        ]),
      ]
    if (item instanceof Set && Object.getPrototypeOf(item) === Set.prototype)
      return ['S', id, [...item].map((entry, index) => walk(entry, `${at}<${index}>`))]
    if (item instanceof Uint8Array) {
      const kind = Buffer.isBuffer(item)
        ? 'Buffer'
        : Object.getPrototypeOf(item) === Uint8Array.prototype
          ? 'Uint8Array'
          : undefined
      if (!kind) throw new UnrecordableValue(`${at}: typed array subclass`)
      return [
        'y',
        id,
        kind,
        Buffer.from(item.buffer, item.byteOffset, item.byteLength).toString('base64'),
      ]
    }
    if (item instanceof Date && Object.getPrototypeOf(item) === Date.prototype)
      return ['d', id, walk(item.getTime(), at)]
    const prototype = plainPrototype(item)
    if (!prototype)
      throw new UnrecordableValue(
        `${at}: an instance of ${(item as { constructor?: { name?: string } }).constructor?.name ?? 'an unknown class'}`,
      )
    return [
      'o',
      id,
      prototype === 'null' ? 1 : 0,
      Object.isFrozen(item) ? 1 : 0,
      ownData(item, at, () => false),
    ]
  }
  return walk(value, '$')
}

export function decode(encoded: Encoded, blob: (hash: string) => string): unknown {
  const objects = new Map<number, unknown>()
  const walk = (item: Encoded): unknown => {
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
      case 'a': {
        const array: unknown[] = []
        objects.set(item[1] as number, array)
        const elements = item[2] as Encoded[]
        array.length = elements.length
        elements.forEach((element, index) => {
          if (!(Array.isArray(element) && element[0] === 'h')) array[index] = walk(element)
        })
        return array
      }
      case 'm': {
        const map = new Map()
        objects.set(item[1] as number, map)
        for (const [key, value] of item[2] as [Encoded, Encoded][]) map.set(walk(key), walk(value))
        return map
      }
      case 'S': {
        const set = new Set()
        objects.set(item[1] as number, set)
        for (const value of item[2] as Encoded[]) set.add(walk(value))
        return set
      }
      case 'y': {
        const bytes = Buffer.from(item[3] as string, 'base64')
        const value = item[2] === 'Buffer' ? bytes : new Uint8Array(bytes)
        objects.set(item[1] as number, value)
        return value
      }
      case 'd': {
        const date = new Date(walk(item[2]!) as number)
        objects.set(item[1] as number, date)
        return date
      }
      case 'o': {
        const object: Record<string, unknown> = item[2] === 1 ? Object.create(null) : {}
        objects.set(item[1] as number, object)
        for (const [key, value] of item[4] as [string, Encoded][]) object[key] = walk(value)
        if (item[3] === 1) Object.freeze(object)
        return object
      }
      default:
        throw new Error(`Unknown encoding tag ${String(tag)}`)
    }
  }
  return walk(encoded)
}

// The hash of an encoding, which two values share exactly when the generator cannot tell them
// apart.
export const fingerprint = (encoded: Encoded): string => sha256(JSON.stringify(encoded))
