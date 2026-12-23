import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { must } from '../../packages/runtime/src/pg/must.js'
import {
  typescriptRuntimeDirectory,
  typescriptRuntimeModule,
} from '../support/typescript-runtime.js'

// The public numeric against PostgreSQL itself: every operation over a fixed sweep of values,
// compared by exact output text or by SQLSTATE; and what a value read from a row does with the
// server's text.
type SqlError = { code: string; message: string }
type Result<T> = { ok: true; value: T } | { ok: false; error: SqlError }
type NumericResult = Result<Numeric>
type Numeric = {
  toString(): string
  toJSON(): string
  toNumber(): Result<number>
  toBigInt(): Result<bigint>
  readonly scale: number | null
  readonly isInteger: boolean
  add(other: Numeric): NumericResult
  sub(other: Numeric): NumericResult
  mul(other: Numeric): NumericResult
  div(other: Numeric): NumericResult
  mod(other: Numeric): NumericResult
  neg(): Numeric
  abs(): Numeric
  round(scale?: number): NumericResult
  trunc(scale?: number): NumericResult
  compare(other: Numeric): number
  equals(other: Numeric): boolean
  isIdentical(other: Numeric): boolean
  key(): string
  isNaN(): boolean
  isInfinite(): boolean
  sign(): number | null
}
type Module = {
  Numeric: new () => Numeric
  numeric(value: string | bigint): NumericResult
  numericFromFloat8(value: number): Numeric
  readonly nullNumeric: { readonly type: string; readonly value: null }
}
type Codec = {
  decodeNumeric(text: string | null): Numeric | null
  encodeNumeric(value: unknown, name: string): string | null
  isNumeric(value: unknown): value is Numeric
  wrapNumeric(value: Numeric): { kind: 'Value'; value: object }
  unwrapNumeric(payload: object): Numeric
}

const values = [
  '0',
  '1',
  '-1',
  '3',
  '7',
  '1.50',
  '-2.5',
  '0.1',
  '2.675',
  '0.000001',
  '-0.00500',
  '99999999999999999999.999',
  '123456789012345678901234567890.123456789',
  '1e20',
  '-1e-5',
  'NaN',
  'Infinity',
  '-Infinity',
]
const inputs = [
  ...values,
  ' 12 ',
  '+.5',
  '-0',
  '-0.000',
  '1_000',
  '0x1F',
  '1E+3',
  '1e',
  'abc',
  '',
  '1.2.3',
  'nan',
  '-inf',
  '1e100000',
]
const scales = [-3, -1, 0, 1, 2, 5]

let root: string
let db: PGlite
let one: Module
let codec: Codec
let typescript: { int4(value: number): Result<{ value: number }> }
let counted: Module & Codec
let counts: { parsed: number; formatted: number }

// A copy of the built package whose evaluator counts the numerics it reads from text and writes as
// text.
async function counting(directory: string): Promise<Module & Codec> {
  await cp(join(typescriptRuntimeDirectory, 'dist'), directory, { recursive: true })
  await writeFile(join(directory, 'package.json'), '{"type":"module"}\n')
  const count = async (file: string, call: string, name: string) => {
    const path = join(directory, 'evaluator/checkruntime', file)
    const source = await readFile(path, 'utf8')
    expect(source.split(call)).toHaveLength(2)
    await writeFile(path, source.replace(call, `${call} globalThis.pgsidNumericCounts.${name}++;`))
  }
  counts = { parsed: 0, formatted: 0 }
  Object.assign(globalThis, { pgsidNumericCounts: counts })
  await count('values.js', 'export function makeNumericValue(value) {', 'parsed')
  await count('numeric.js', 'export function numericText(value) {', 'formatted')
  return {
    ...((await import(join(directory, 'pg/numeric.js'))) as Module),
    ...((await import(join(directory, 'numeric-codec.js'))) as Codec),
  }
}

type Outcome = { text: string } | { code: string }
async function server(sql: string, params: unknown[]): Promise<Outcome> {
  try {
    const result = await db.query<{ v: string | number | boolean }>(`SELECT (${sql}) AS v`, params)
    return { text: String(result.rows[0]!.v) }
  } catch (error) {
    return { code: (error as { code: string }).code }
  }
}
// A fallible operation returns its SQL error as a failed result; the others return the value.
function local(run: () => unknown): Outcome {
  try {
    const result = run()
    if (typeof result === 'object' && result !== null && 'ok' in result) {
      const outcome = result as Result<unknown>
      return outcome.ok ? { text: String(outcome.value) } : { code: outcome.error.code }
    }
    return { text: String(result) }
  } catch (error) {
    return { code: (error as { code?: string }).code ?? String(error) }
  }
}
// The sweep reads only texts PostgreSQL accepts, so a rejected one is a defect of the suite.
function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`numeric failed with ${result.error.code}`)
  return result.value
}

const shown = (result: Result<unknown>): string =>
  result.ok ? `ok ${String(result.value)}` : `${result.error.code} ${result.error.message}`

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-numeric-'))
  one = (await import(typescriptRuntimeModule('pg/numeric'))) as Module
  codec = (await import(typescriptRuntimeModule('numeric-codec'))) as Codec
  typescript = (await import(typescriptRuntimeModule('pg/integers'))) as typeof typescript
  counted = await counting(join(root, 'counted'))
  db = new PGlite()
}, 120_000)
afterAll(async () => {
  await db?.close()
  await rm(root, { recursive: true, force: true })
})

describe('TypeScript numeric', () => {
  it('reads input as numeric input does', async () => {
    for (const input of inputs)
      expect([input, local(() => one.numeric(input))]).toEqual([
        input,
        await server('$1::numeric::text', [input]),
      ])
    expect(value(one.numeric(-12345678901234567890n)).toString()).toBe('-12345678901234567890')
    expect(value(one.numeric(5n)).scale).toBe(0)
    expect(value(one.numeric(10n ** 131071n)).toString()).toHaveLength(131072)
    expect(shown(one.numeric(10n ** 131072n))).toBe('22003 value overflows numeric format')
    for (const wrong of [1, null, undefined, {}])
      expect(() => one.numeric(wrong as unknown as string)).toThrow(TypeError)
    expect(must(one.numeric(5n)).toString()).toBe('5')
    expect(() => must(one.numeric('x'))).toThrow('invalid input syntax for type numeric: "x"')
    expect(shown(one.numeric('1\0'))).toBe('22021 invalid byte sequence for encoding "UTF8": 0x00')
    expect(() => new one.Numeric()).toThrow(TypeError)
    expect(one.nullNumeric).toMatchObject({ type: 'numeric', value: null })
    expect(Object.isFrozen(one.nullNumeric)).toBe(true)
  })

  it('refuses what overflows or is malformed with the message of the server', async () => {
    for (const input of [
      '1e131071',
      '1e131072',
      `0.${'1'.repeat(16383)}`,
      `0.${'1'.repeat(16384)}`,
      `${'0'.repeat(1_100_000)}7`,
      '1 000',
      '0x',
      '1__0',
    ]) {
      const expected = await db.query<{ v: string }>('SELECT $1::numeric::text AS v', [input]).then(
        (result) => `ok ${result.rows[0]!.v}`,
        (error: SqlError) => `${error.code} ${error.message}`,
      )
      expect(shown(one.numeric(input))).toBe(expected)
    }
  }, 60_000)

  it('takes a double as the cast from float8 does', async () => {
    for (const double of [0.1 + 0.2, 123456789012345678, 1.5, -0, 5e-324, 1.7976931348623157e308]) {
      const read = await server('$1::float8::numeric::text', [double])
      expect({ text: one.numericFromFloat8(double).toString() }).toEqual(read)
    }
    expect(one.numericFromFloat8(0.1 + 0.2).toString()).toBe('0.3')
    expect(one.numericFromFloat8(123456789012345678).toString()).toBe('123456789012346000')
    for (const special of [NaN, Infinity, -Infinity])
      expect(one.numericFromFloat8(special).toString()).toBe(String(special))
    expect(() => one.numericFromFloat8('1' as unknown as number)).toThrow(TypeError)
  })

  it('computes and compares as PostgreSQL does', async () => {
    const binary = [
      ['add', '+'],
      ['sub', '-'],
      ['mul', '*'],
      ['div', '/'],
      ['mod', '%'],
    ] as const
    for (const left of values)
      for (const right of values) {
        const a = value(one.numeric(left))
        const b = value(one.numeric(right))
        for (const [method, operator] of binary)
          expect([left, method, right, local(() => a[method](b))]).toEqual([
            left,
            method,
            right,
            await server(`($1::numeric ${operator} $2::numeric)::text`, [left, right]),
          ])
        // Two values share a key exactly when the server has them equal.
        expect(a.key() === b.key()).toBe(a.equals(b))
        expect(a.isIdentical(b)).toBe(a.toString() === b.toString())
        expect([left, right, a.compare(b), a.equals(b)]).toEqual([
          left,
          right,
          Number(
            (
              (await server('numeric_cmp($1::numeric, $2::numeric)', [left, right])) as {
                text: string
              }
            ).text,
          ),
          ((await server('$1::numeric = $2::numeric', [left, right])) as { text: string }).text ===
            'true',
        ])
      }
    for (const text of values) {
      const a = value(one.numeric(text))
      const unary: [string, () => unknown, string][] = [
        ['neg', () => a.neg(), '(-$1::numeric)::text'],
        ['abs', () => a.abs(), 'abs($1::numeric)::text'],
        ['round', () => a.round(), 'round($1::numeric)::text'],
        ['trunc', () => a.trunc(), 'trunc($1::numeric)::text'],
        ['sign', () => a.sign() ?? NaN, 'sign($1::numeric)::float8::text'],
        ['scale', () => a.scale, 'scale($1::numeric)::text'],
        ['key', () => a.key(), 'trim_scale($1::numeric)::text'],
        ['isInteger', () => a.isInteger, '(scale(trim_scale($1::numeric)) IS NOT DISTINCT FROM 0)'],
        ...scales.flatMap((scale): [string, () => unknown, string][] => [
          [`round ${scale}`, () => a.round(scale), `round($1::numeric, ${scale})::text`],
          [`trunc ${scale}`, () => a.trunc(scale), `trunc($1::numeric, ${scale})::text`],
        ]),
      ]
      for (const [name, run, sql] of unary)
        expect([text, name, local(run)]).toEqual([text, name, await server(sql, [text])])
      expect(a.isNaN()).toBe(text === 'NaN')
      expect(a.isInfinite()).toBe(text.endsWith('Infinity'))
      expect({ text: String(value(a.toNumber())) }).toEqual({
        text: String(
          Number(((await server('$1::numeric::float8::text', [text])) as { text: string }).text),
        ),
      })
      // The operands are as they were.
      expect(a.toString()).toBe(value(one.numeric(text)).toString())
    }
  }, 120_000)

  it('converts out exactly or refuses', () => {
    const known = (text: string) => must(one.numeric(text))
    for (const text of ['1e400', '1e-400'])
      expect(shown(known(text).toNumber())).toBe(
        `22003 "${known(text).toString()}" is out of range for type double precision`,
      )
    expect(value(known('5.00').toBigInt())).toBe(5n)
    expect(value(known('-9223372036854775809').toBigInt())).toBe(-9223372036854775809n)
    expect(value(known('1e131071').toBigInt())).toBe(10n ** 131071n)
    expect(shown(known('2.5').toBigInt())).toBe(
      '22023 cannot convert a value with a fraction to bigint',
    )
    expect(shown(known('NaN').toBigInt())).toBe('0A000 cannot convert NaN to bigint')
    expect(shown(known('-Infinity').toBigInt())).toBe('0A000 cannot convert infinity to bigint')
    expect(['1.00', '1.50', 'NaN', 'Infinity'].map((text) => known(text).isInteger)).toEqual([
      true,
      false,
      false,
      false,
    ])
    expect(['1.50', 'NaN', 'Infinity'].map((text) => known(text).scale)).toEqual([2, null, null])
    expect(['-0.5', '0.00', 'Infinity', 'NaN'].map((text) => known(text).sign())).toEqual([
      -1,
      0,
      1,
      null,
    ])
    expect(['100.000', '0.00', '-0.0010', '1e3', '1.50'].map((text) => known(text).key())).toEqual([
      '100',
      '0',
      '-0.001',
      '1000',
      '1.5',
    ])
  })

  it('takes a scale as pg.int4 takes a number', () => {
    const price = must(one.numeric('1234.5678'))
    expect(shown(price.round(2))).toBe('ok 1234.57')
    expect(shown(price.trunc(2))).toBe('ok 1234.56')
    expect(shown(price.round())).toBe('ok 1235')
    for (const scale of [2.5, 2147483648, NaN]) {
      const refused = typescript.int4(scale)
      expect(refused.ok).toBe(false)
      expect(shown(price.round(scale))).toBe(shown(refused))
      expect(shown(price.trunc(scale))).toBe(shown(refused))
    }
    // A typed value is no number.
    const typed = (typescript.int4(2) as { value: unknown }).value as number
    expect(() => price.round(typed)).toThrow(TypeError)
    expect(shown(must(one.numeric('9'.repeat(131072))).round(-131071))).toBe(
      '22003 value overflows numeric format',
    )
  })

  it('keeps the exact text and refuses implicit arithmetic', () => {
    const price = value(one.numeric('19.90'))
    expect(price.toString()).toBe('19.90')
    expect(`${price}`).toBe('19.90')
    expect(JSON.stringify({ price })).toBe('{"price":"19.90"}')
    expect(price.toNumber()).toEqual({ ok: true, value: 19.9 })
    expect(() => (price as unknown as number) + 1).toThrow(TypeError)
    expect(() => (price as unknown as number) < 1).toThrow(TypeError)
    expect(() => price.add('1' as unknown as Numeric)).toThrow(TypeError)
    expect(Object.isFrozen(price)).toBe(true)
    expect(Object.keys(price)).toEqual([])
    // Only the constructors make a numeric.
    const forged = Object.create(one.Numeric.prototype as object) as Numeric
    expect(() => price.add(forged)).toThrow(TypeError)
    expect(() => codec.encodeNumeric({ toString: () => '1' }, 'price')).toThrow(TypeError)
  })

  it('keeps the text a row holds and reads it only when a value is needed', () => {
    for (const text of ['0', '0.00', '1.50', '-10000.5', 'NaN', 'Infinity', '-Infinity', '12x.5']) {
      const read = codec.decodeNumeric(text)!
      expect(read.toString()).toBe(text)
      expect(read.toJSON()).toBe(text)
      expect(codec.encodeNumeric(read, 'price')).toBe(text)
    }
    expect(codec.decodeNumeric(null)).toBeNull()
    expect(codec.encodeNumeric(null, 'price')).toBeNull()
    expect(codec.encodeNumeric(one.nullNumeric, 'price')).toBeNull()
    const one_ = must(one.numeric('1'))
    const uses: ((malformed: Numeric) => unknown)[] = [
      (malformed) => malformed.scale,
      (malformed) => malformed.equals(one_),
      (malformed) => one_.add(malformed),
      (malformed) => malformed.isNaN(),
      (malformed) => malformed.toNumber(),
      (malformed) => codec.wrapNumeric(malformed),
    ]
    for (const use of uses) expect(() => use(codec.decodeNumeric('12x.5')!)).toThrow(/numeric/u)
  })

  it('builds no payload to decode and encode, and one of each form after', () => {
    counts.parsed = counts.formatted = 0
    const read = counted.decodeNumeric('1.50')!
    counted.encodeNumeric(read, 'price')
    read.toJSON()
    expect(counts).toEqual({ parsed: 0, formatted: 0 })
    read.scale
    read.isInteger
    const wrapped = counted.wrapNumeric(read)
    expect(counts).toEqual({ parsed: 1, formatted: 0 })
    // The evaluator is given the payload the value holds, and a value made of one holds it.
    expect(counted.wrapNumeric(read).value).toBe(wrapped.value)
    expect(counted.wrapNumeric(counted.unwrapNumeric(wrapped.value)).value).toBe(wrapped.value)
    const sum = value(read.add(read))
    value(sum.mul(read)).compare(read)
    expect(counts).toEqual({ parsed: 1, formatted: 0 })
    expect(sum.toString()).toBe('3.00')
    counted.encodeNumeric(sum, 'price')
    expect(sum.toString()).toBe('3.00')
    expect(counts).toEqual({ parsed: 1, formatted: 1 })
  })
})
