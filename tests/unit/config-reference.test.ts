import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { configSchema } from '../../src/config/schema.js'

// The user-facing reference documents each key under a heading naming its path, with a line of
// facts after it. A map's own keys are written `<name>`, an array's elements `[]`. An object whose
// keys depend on one of them has a heading for each value of that key, `path.key: value`.
const references = [
  'docs/configuration.md',
  'docs/configuration-checks.md',
  'docs/configuration-typescript.md',
  'docs/configuration-go.md',
  'docs/configuration-go-mappings.md',
  'docs/configuration-rust.md',
]

interface Key {
  required: boolean
  defaults: unknown[]
  values: Set<string>
  numbers: Set<number>
}

const unwrap = (
  schema: z.ZodTypeAny,
): { inner: z.ZodTypeAny; optional: boolean; defaults: unknown[] } => {
  let optional = false
  const defaults: unknown[] = []
  for (;;) {
    if (schema instanceof z.ZodOptional) {
      optional = true
      schema = schema._def.innerType
    } else if (schema instanceof z.ZodDefault) {
      defaults.push(schema._def.defaultValue())
      schema = schema._def.innerType
    } else if (schema instanceof z.ZodEffects) schema = schema._def.schema
    else return { inner: schema, optional, defaults }
  }
}

// The literal values and the bounds a key's schema states, through unions and array elements.
const facts = (schema: z.ZodTypeAny, key: Key): void => {
  const { inner } = unwrap(schema)
  if (inner instanceof z.ZodEnum) for (const value of inner._def.values) key.values.add(value)
  else if (inner instanceof z.ZodLiteral) key.values.add(String(inner._def.value))
  else if (inner instanceof z.ZodUnion)
    for (const option of inner._def.options as z.ZodTypeAny[]) facts(option, key)
  else if (inner instanceof z.ZodArray) {
    if (inner._def.exactLength) key.numbers.add(inner._def.exactLength.value)
    facts(inner._def.type, key)
  } else if (inner instanceof z.ZodNumber) {
    for (const check of inner._def.checks)
      if (check.kind === 'min') key.numbers.add(check.inclusive ? check.value : check.value + 1)
      else if (check.kind === 'max')
        key.numbers.add(check.inclusive ? check.value : check.value - 1)
  } else if (inner instanceof z.ZodString) {
    for (const check of inner._def.checks) if (check.kind === 'max') key.numbers.add(check.value)
  }
}

const schemaKeys = (): Map<string, Key> => {
  const keys = new Map<string, Key>()
  const add = (path: string, schema: z.ZodTypeAny, required: boolean): void => {
    const key = keys.get(path) ?? {
      required,
      defaults: [],
      values: new Set<string>(),
      numbers: new Set<number>(),
    }
    key.defaults.push(...unwrap(schema).defaults)
    facts(schema, key)
    keys.set(path, key)
  }
  const walk = (schema: z.ZodTypeAny, path: string): void => {
    const { inner } = unwrap(schema)
    if (inner instanceof z.ZodObject) {
      for (const [name, child] of Object.entries(inner.shape as Record<string, z.ZodTypeAny>)) {
        const childPath = path ? `${path}.${name}` : name
        const { optional, defaults } = unwrap(child)
        add(childPath, child, !optional && defaults.length === 0)
        walk(child, childPath)
      }
    } else if (inner instanceof z.ZodDiscriminatedUnion) {
      const discriminator = inner._def.discriminator as string
      for (const option of inner._def.options as z.AnyZodObject[]) {
        const shape = option.shape as Record<string, z.ZodTypeAny>
        const { inner: literal } = unwrap(shape[discriminator]!)
        if (!(literal instanceof z.ZodLiteral))
          throw new Error(`${path}.${discriminator} is not a literal in every variant`)
        // The line of facts under a variant names the other keys it takes.
        keys.set(`${path}.${discriminator}: ${String(literal._def.value)}`, {
          required: false,
          defaults: [],
          values: new Set(Object.keys(shape).filter((name) => name !== discriminator)),
          numbers: new Set(),
        })
      }
    } else if (inner instanceof z.ZodUnion) {
      for (const option of inner._def.options as z.ZodTypeAny[]) walk(option, path)
    } else if (inner instanceof z.ZodArray) {
      walk(inner._def.type, `${path}[]`)
    } else if (inner instanceof z.ZodRecord) {
      // A map of JSON values is a document, not configuration.
      if (unwrap(inner._def.valueType).inner instanceof z.ZodLazy) return
      add(`${path}.<>`, inner._def.valueType, false)
      walk(inner._def.valueType, `${path}.<>`)
    }
  }
  walk(configSchema, '')
  return keys
}

const documentedKeys = (): Map<string, { file: string; facts: string }> => {
  const keys = new Map<string, { file: string; facts: string }>()
  for (const file of references) {
    const lines = readFileSync(file, 'utf8').split('\n')
    for (const [index, line] of lines.entries()) {
      const heading = /^### `([^`]+)`$/u.exec(line)
      if (!heading) continue
      const path = heading[1]!.replace(/<[^>]+>/gu, '<>')
      expect(keys.has(path), `${path} is documented twice`).toBe(false)
      const factsLine = lines.slice(index + 1).find((item) => item.trim() !== '') ?? ''
      keys.set(path, { file, facts: factsLine })
    }
  }
  return keys
}

const yamlValue = (value: unknown): string =>
  Array.isArray(value) ? `[${value.map(yamlValue).join(', ')}]` : String(value)

describe('the configuration reference', () => {
  const schema = schemaKeys()
  const documented = documentedKeys()

  it('documents every key of the config schema and no other', () => {
    expect([...documented.keys()].sort()).toEqual([...schema.keys()].sort())
  })

  it('states each key’s default, allowed values, bounds and whether it is required', () => {
    for (const [path, key] of schema) {
      const entry = documented.get(path)
      if (!entry) continue
      const where = `${path} in ${entry.file}`
      if (key.required) expect(entry.facts, where).toMatch(/\bRequired\b/u)
      for (const value of key.defaults)
        if (typeof value !== 'object' || Array.isArray(value))
          expect(entry.facts, where).toContain(`Default: \`${yamlValue(value)}\``)
      for (const value of key.values) expect(entry.facts, where).toContain(`\`${value}\``)
      const stated = new Set(
        (entry.facts.match(/-?\b(?:0x[0-9a-f]+|\d+)\b/giu) ?? []).map((item) =>
          item.startsWith('-') ? -Number(item.slice(1)) : Number(item),
        ),
      )
      for (const number of key.numbers) expect(stated.has(number), `${where}: ${number}`).toBe(true)
    }
  })
})
