import { checkRustCallableNames } from '../../src/codegen/shared/check-rust-source.js'
import {
  builtinCallables,
  builtinCast,
  builtinMetadata,
} from '../../src/postgres/builtins/inventory.js'
import type { FunctionMetadata } from '../../src/postgres/builtins/catalog.js'
import type { BuiltinCallable } from '../../src/postgres/builtins/taxonomy.js'
import { quoted, userTypeNames, type Catalog, type SqlType } from './catalog.js'
import { constructs } from './constructs.js'
import { baseValues, userEnum } from './values.js'

// One step of an expression: what it is, the types of its operands as declared, and its SQL over
// operands. An operand is a type's key, or a pattern over the type T the step is applied to.
export type Step = {
  readonly kind: string
  readonly name: string
  readonly operands: readonly string[]
  readonly sql: (operands: readonly string[], spelled: (pattern: string) => string) => string
  // Whether what it does follows from the step it is made of: a function only an operator is
  // written for, called by its own name, or a cast to a type made of the cast's own.
  readonly derived: boolean
  // The function or operator of the catalog it calls.
  readonly callable?: BuiltinCallable
  // What a cast converts, element by element for an array: from one type to another by the
  // catalog's cast of the method, or through their text where `method` is `io`.
  readonly conversion?: Conversion
}

export type Conversion = {
  readonly source: string
  readonly target: string
  readonly method: 'f' | 'b' | 'i' | 'io'
}

const polymorphic: Readonly<Record<string, string>> = {
  anyelement: 'T',
  anynonarray: 'T',
  anyenum: 'T',
  anycompatible: 'T',
  anycompatiblenonarray: 'T',
  anyarray: 'T[]',
  anycompatiblearray: 'T[]',
  anyrange: 'range(T)',
  anycompatiblerange: 'range(T)',
  anymultirange: 'multirange(T)',
  anycompatiblemultirange: 'multirange(T)',
  any: 'any',
}
const patterns = new Set([...Object.values(polymorphic), 'composite(T)', 'record'])
export const isGeneric = (step: Step): boolean =>
  step.operands.some((operand) => patterns.has(operand) && operand !== 'record')

// The types a generic step is tried over where what it gives does not depend on them.
export const families = ['int4', 'text', 'numeric', userEnum]

// No column is of type record; one of this type stands for it.
export const anyRow = userTypeNames.composite('int4')

// The types a generic step is applied to: each base type, the types a user makes of the families,
// arrays of the families, and each domain with a length.
export function appliedTypes(samples: ReadonlyMap<string, readonly string[]>): string[] {
  const { domain, checked, composite, range, sized } = userTypeNames
  return [
    ...new Set([
      ...families,
      ...Object.keys(baseValues),
      ...families.flatMap((type) => [
        type + '[]',
        domain(type),
        checked(type),
        composite(type),
        range(type),
      ]),
      ...Object.keys(baseValues).map(sized),
    ]),
  ].filter((type) => samples.has(type))
}

// Functions, operators and casts of the server's catalog the evaluator implements, and the
// constructs. A function that takes or gives a type no expression can have is not one of them.
export function readSteps(catalog: Catalog): Step[] {
  const implemented = checkRustCallableNames()
  const keys = new Map([...catalog.types.values()].map((type) => [type.identity, type]))
  const operandOf = (identity: string): string | null => {
    const type = keys.get(identity)
    if (!type) return null
    const pattern = polymorphic[type.key]
    if (pattern !== undefined) return pattern
    return type.kind === 'pseudo' && type.key !== 'record' ? null : type.key
  }
  const operandsOf = (types: readonly string[]): string[] | null => {
    const found = types.map(operandOf)
    return found.every((type) => type !== null) ? found : null
  }
  const supported = (signature: string): boolean =>
    implemented.has((builtinMetadata(signature) as FunctionMetadata).rustName)
  const behind = new Set(
    builtinCallables().flatMap((item) => (item.kind === 'operator' ? [item.implementation] : [])),
  )
  const steps: Step[] = []
  for (const item of builtinCallables()) {
    if (item.schema !== 'pg_catalog' || item.returnsSet) continue
    const operands = operandsOf(item.args)
    if (operands === null) continue
    if (item.kind === 'operator') {
      if (!supported(item.implementation)) continue
      const name = item.name
      steps.push({
        kind: 'operator',
        name: `${name}(${operands.join(',')})`,
        operands,
        derived: false,
        callable: item,
        sql: ([left, right]) =>
          right === undefined ? `${name} (${left})` : `(${left}) ${name} (${right})`,
      })
    } else if (item.kind === 'function') {
      if (!implemented.has(item.rustName)) continue
      const name = `pg_catalog.${quoted(item.name)}`
      const signature = `function:${JSON.stringify([item.schema, item.name])}(${item.args.join(',')})`
      const derived = behind.has(signature)
      steps.push({
        kind: derived ? 'function behind an operator' : 'function',
        name: `${item.name}(${operands.join(',')})`,
        operands,
        derived,
        callable: item,
        sql: (given) => `${name}(${given.join(',')})`,
      })
    }
  }
  const cast = (
    kind: string,
    source: string,
    spelled: string,
    derived: boolean,
    conversion: Conversion,
  ): void => {
    steps.push({
      kind,
      name: `${source}::${spelled}`,
      operands: [source],
      derived,
      conversion,
      sql: ([operand]) => `(${operand})::${spelled}`,
    })
  }
  const bases = [...Object.keys(baseValues), userEnum]
  const casts = catalog.casts.filter(({ source, target, method }) => {
    const from = catalog.types.get(source),
      to = catalog.types.get(target)
    if (!from || !to || !bases.includes(source) || !bases.includes(target)) return false
    if (method !== 'f') return true
    const implementation = builtinCast(from.identity, to.identity)?.implementation
    return typeof implementation === 'string' && supported(implementation)
  })
  for (const source of bases)
    if (!casts.some((item) => item.source === source && item.target === source))
      casts.push({ source, target: source, context: 'e', method: 'b' })
  for (const { source, target, method } of casts) {
    const to = catalog.types.get(target)!
    const conversion: Conversion = { source, target, method }
    if (source !== target) {
      cast('cast', source, to.spelled, false, conversion)
      cast('array cast', source + '[]', `${to.spelled}[]`, true, conversion)
    }
    for (const spelled of to.sized) {
      cast('cast with a length', source, spelled, false, conversion)
      cast('array cast with a length', source + '[]', `${spelled}[]`, true, conversion)
    }
    for (const [kind, name] of [
      ['cast to a domain', userTypeNames.domain(target)],
      ['cast to a domain with a CHECK', userTypeNames.checked(target)],
      ['cast to a domain with a length', userTypeNames.sized(target)],
    ] as const) {
      if (!catalog.types.has(name)) continue
      cast(kind, source, quoted(name), true, conversion)
      cast('array ' + kind, source + '[]', `${quoted(name)}[]`, true, conversion)
    }
  }
  const direct = new Set(casts.map((item) => `${item.source} ${item.target}`))
  const io = (source: string, target: string): Conversion => ({ source, target, method: 'io' })
  for (const key of bases) {
    const type = catalog.types.get(key)
    if (!type || key === 'text') continue
    if (!direct.has(`${key} text`)) cast('cast to text', key, '"text"', false, io(key, 'text'))
    cast('cast to text', key + '[]', '"text"', true, io(key + '[]', 'text'))
    if (!direct.has(`text ${key}`)) {
      cast('cast from text', 'text', type.spelled, false, io('text', key))
      for (const spelled of type.sized)
        cast('cast from text with a length', 'text', spelled, false, io('text', key))
      cast('array cast from text', 'text[]', `${type.spelled}[]`, true, io('text', key))
    }
    cast('cast from text', 'text', `${type.spelled}[]`, true, io('text', key + '[]'))
    for (const name of [
      userTypeNames.domain(key),
      userTypeNames.composite(key),
      userTypeNames.range(key),
    ])
      if (catalog.types.has(name)) {
        cast('cast to text', name, '"text"', true, io(name, 'text'))
        cast('cast from text', 'text', quoted(name), true, io('text', name))
      }
  }
  for (const item of constructs)
    steps.push({
      kind: item.kind,
      name: item.kind,
      operands: item.operands,
      derived: false,
      sql: item.sql,
    })
  return steps
}

// What each pattern over T stands for, given T and, where the operand itself fixed it, the range.
type Binding = { readonly T: string; readonly range: string | null }

export class Typing {
  private readonly ranges = new Map<string, string>()
  private readonly implicit = new Map<string, Set<string>>()

  constructor(private readonly catalog: Catalog) {
    for (const type of catalog.types.values())
      if (type.kind === 'range' && type.subtype !== null && !this.ranges.has(type.subtype))
        this.ranges.set(type.subtype, type.key)
    for (const { source, target, context } of catalog.casts)
      if (context === 'i')
        this.implicit.set(source, (this.implicit.get(source) ?? new Set()).add(target))
  }

  type(key: string): SqlType | undefined {
    return this.catalog.types.get(key)
  }

  // The type a pattern stands for; null where there is none.
  resolve(pattern: string, { T, range }: Binding): string | null {
    if (pattern === 'T') return T
    if (pattern === 'T[]') return this.type(T + '[]') ? T + '[]' : null
    if (pattern === 'composite(T)' || pattern === 'composite(sized(T))') {
      const name = userTypeNames.composite(pattern === 'composite(T)' ? T : userTypeNames.sized(T))
      return this.type(name) ? name : null
    }
    const own = range ?? this.ranges.get(T) ?? null
    if (pattern === 'range(T)') return own
    if (pattern === 'multirange(T)') return own === null ? null : this.type(own)!.multirange
    if (pattern === 'any') return 'text'
    if (pattern === 'record') return anyRow
    return pattern
  }

  // What T is where an operand of the pattern has the type.
  bind(pattern: string, key: string): Binding | null {
    const type = this.type(key)
    if (!type) return null
    if (pattern === 'T') return { T: key, range: null }
    if (pattern === 'any') return { T: 'int4', range: null }
    if (pattern === 'record')
      return type.kind === 'composite' || key === 'record' ? { T: 'int4', range: null } : null
    if (pattern === 'T[]') return type.element === null ? null : { T: type.element, range: null }
    if (pattern === 'composite(T)') {
      const T = Object.keys({ ...baseValues, [userEnum]: 1 }).find(
        (name) => userTypeNames.composite(name) === key,
      )
      return T === undefined ? null : { T, range: null }
    }
    if (pattern === 'range(T)')
      return type.kind === 'range' ? { T: type.subtype!, range: key } : null
    if (pattern === 'multirange(T)') {
      if (type.kind !== 'multirange') return null
      const range = [...this.catalog.types.values()].find((item) => item.multirange === key)!
      return { T: type.subtype!, range: range.key }
    }
    return null
  }

  // Whether the server converts a value of the type to the declared one by itself.
  accepts(declared: string, key: string): boolean {
    if (declared === key) return true
    const type = this.type(key)
    if (!type) return false
    if (type.base !== null) return this.accepts(declared, type.base)
    if (this.implicit.get(key)?.has(declared)) return true
    const element = this.type(declared)?.element
    return (
      typeof element === 'string' && type.element !== null && this.accepts(element, type.element)
    )
  }
}

// A step's types with every pattern resolved; null where one stands for no type.
function typed(step: Step, typing: Typing, binding: Binding): string[] | null {
  const types = step.operands.map((operand) =>
    patterns.has(operand) ? typing.resolve(operand, binding) : operand,
  )
  return types.every((type) => type !== null) ? types : null
}

export type Form = {
  readonly id: string
  // The type a generic step is applied to.
  readonly applied: string | null
  readonly step: Step
  readonly types: readonly string[]
  readonly sql: (operands: readonly string[]) => string
}

function form(step: Step, types: readonly string[], typing: Typing, binding: Binding): Form {
  const spelled = (pattern: string): string =>
    typing.type(typing.resolve(pattern, binding) ?? '')?.spelled ?? 'none'
  const sql = (operands: readonly string[]): string => step.sql(operands, spelled)
  return {
    id: sql(types.map((type) => `<${type}>`)),
    applied: isGeneric(step) ? binding.T : null,
    step,
    types,
    sql,
  }
}

// Each step over operands of its own types: what it is declared over, and a generic one over a
// few families, or over every type where what it gives is of that type.
export function declaredForms(
  steps: readonly Step[],
  typing: Typing,
  every: readonly string[],
): Form[] {
  const forms = new Map<string, Form>()
  for (const step of steps) {
    const choices = isGeneric(step) ? [...new Set([...families, ...every])] : ['int4']
    for (const T of choices) {
      const binding = { T, range: null }
      const types = typed(step, typing, binding)
      if (types === null) continue
      const made = form(step, types, typing, binding)
      if (!forms.has(made.id)) forms.set(made.id, made)
    }
  }
  return [...forms.values()]
}

// The step with the operand at `slot` of the type, the others of the types that go with it.
export function formOver(step: Step, slot: number, key: string, typing: Typing): Form | null {
  const declared = step.operands[slot]!
  const binding = patterns.has(declared)
    ? typing.bind(declared, key)
    : typing.accepts(declared, key)
      ? { T: 'int4', range: null }
      : null
  if (binding === null) return null
  const types = typed(step, typing, binding)
  if (types === null) return null
  types[slot] = key
  return form(step, types, typing, binding)
}
