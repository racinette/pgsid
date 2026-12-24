import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { gzipSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { decodeInt4 } from '../../packages/runtime/src/codecs.js'
import * as pg from '../../packages/runtime/src/pg/index.js'
import {
  decodeMultirange,
  decodeRange,
  encodeMultirange,
  encodeRange,
} from '../../packages/runtime/src/range-codec.js'
import { rangeForm } from '../../packages/runtime/src/range.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { placeTypescriptRuntime } from '../support/typescript-runtime.js'

// The ranges and multiranges of the TypeScript package: what makes one and refuses to, what it holds, how two
// compare, and what a program that uses one takes with it.

const { must } = pg
const failure = (result: { readonly ok: boolean; readonly error?: unknown }): unknown => {
  if (result.ok) throw new Error('the call succeeded')
  return (result.error as { readonly code: string }).code
}
const numeric = (text: string) => must(pg.numeric(text))
const numrange = (lower: string | null, upper: string | null, bounds?: pg.RangeBounds) =>
  must(
    pg.numrange(
      lower === null ? null : numeric(lower),
      upper === null ? null : numeric(upper),
      bounds,
    ),
  )
const day = (text: string) => must(pg.parseDate(text))
const ints = (lower: number | null, upper: number | null, bounds?: pg.RangeBounds) =>
  must(pg.int4range(lower, upper, bounds))

describe('a range', () => {
  it('is held in the form the server stores', () => {
    const range = ints(1, 5, '[]')
    expect(String(range)).toBe('[1,6)')
    expect([range.lower, range.lowerInclusive, range.upper, range.upperInclusive]).toEqual([
      1,
      true,
      6,
      false,
    ])
    expect(String(ints(1, 5))).toBe('[1,5)')
    expect(String(must(pg.int8range(1n, 5n, '(]')))).toBe('[2,6)')
    expect(String(must(pg.daterange(day('2026-01-01'), day('2026-01-31'), '[]')))).toBe(
      '[2026-01-01,2026-02-01)',
    )
    expect(String(must(pg.daterange(day('2026-01-01'), day('infinity'), '[]')))).toBe(
      '[2026-01-01,infinity]',
    )
    expect(String(numrange('1', '5', '[]'))).toBe('[1,5]')
    expect(String(numrange('1.0', '5.00'))).toBe('[1.0,5.00)')
    expect(JSON.stringify({ range })).toBe('{"range":"[1,6)"}')
    expect(() => Number(range)).toThrow(TypeError)
  })

  it('is empty where no value is in it', () => {
    for (const range of [ints(3, 3), numrange('3', '3', '(]'), ints(3, 4, '()'), pg.int4rangeEmpty])
      expect([
        String(range),
        range.isEmpty,
        range.lower,
        range.upper,
        range.lowerInclusive,
        range.upperInclusive,
      ]).toEqual(['empty', true, null, null, false, false])
    expect(numrange('3', '3', '[]').isEmpty).toBe(false)
  })

  it('is unbounded where a bound is null, which is no infinite bound', () => {
    const range = ints(null, 5, '[]')
    expect([String(range), range.lower, range.lowerInclusive, range.isEmpty]).toEqual([
      '(,6)',
      null,
      false,
      false,
    ])
    const infinite = must(
      pg.tsrange(must(pg.parseTimestamp('-infinity')), must(pg.parseTimestamp('infinity')), '[]'),
    )
    const unbounded = must(pg.tsrange(null, null))
    expect(String(infinite)).toBe('[-infinity,infinity]')
    expect(infinite.lower).not.toBeNull()
    expect(pg.rangeEquals(pg.tsrangeType, infinite, unbounded)).toBe(false)
    expect(pg.rangeKey(pg.tsrangeType, infinite)).toBe('["-infinity","infinity"]')
    expect(pg.rangeKey(pg.tsrangeType, unbounded)).toBe('(,)')
  })

  it('is refused as the server refuses it', () => {
    expect(failure(pg.int4range(5, 1, '[]'))).toBe('22000')
    expect(failure(pg.int4range(1, 2147483647, '[]'))).toBe('22003')
    expect(failure(pg.int4range(1, 2147483648))).toBe('22003')
    expect(failure(pg.daterange(day('2026-01-01'), must(pg.date(5874897, 12, 31)), '[]'))).toBe(
      '22008',
    )
    expect(failure(pg.int4range(1, 2, '[' as never))).toBe('42601')
    expect(() => must(pg.int4range(5, 1))).toThrow(
      'range lower bound must be less than or equal to range upper bound',
    )
    expect(failure(pg.parseInt4range('[1,5'))).toBe('22P02')
    expect(String(must(pg.parseInt4range(' [ 1 , 5 ] ')))).toBe('[1,6)')
    expect(failure(pg.parseInt4multirange('{[1,2)'))).toBe('22P02')
  })

  it('orders and names what is equal once', () => {
    const type = pg.numrangeType
    const [exact, plain] = [numrange('1.0', '5.00'), numrange('1', '5')]
    expect(pg.rangeEquals(pg.int4rangeType, ints(1, 5, '[]'), ints(1, 6))).toBe(true)
    expect(pg.rangeEquals(type, exact, plain)).toBe(true)
    expect(pg.rangeKey(type, exact)).toBe(pg.rangeKey(type, plain))
    expect(exact.isIdentical(plain)).toBe(false)
    expect(exact.isIdentical(numrange('1.0', '5.00'))).toBe(true)
    const [open, closed] = [numrange('1', '5', '(]'), numrange('1', '5', '[]')]
    expect(pg.rangeEquals(type, open, closed)).toBe(false)
    expect(pg.rangeKey(type, open)).toBe('("1","5"]')
    expect(pg.rangeCompare(type, pg.numrangeEmpty, numrange(null, null))).toBe(-1)
    expect(pg.rangeCompare(type, plain, closed)).toBe(-1)
    expect(pg.rangeKey(type, pg.numrangeEmpty)).toBe('empty')
  })

  it('cannot be changed', () => {
    const range = ints(1, 5)
    expect(Object.isFrozen(range)).toBe(true)
    expect(() => {
      ;(range as { lower: unknown }).lower = 9
    }).toThrow(TypeError)
    const multirange = pg.int4multirange([range])
    expect(Object.isFrozen(multirange)).toBe(true)
    expect(Object.isFrozen(multirange.ranges)).toBe(true)
  })
})

describe('a multirange', () => {
  it('holds its ranges sorted, merged and without empty ones', () => {
    const value = pg.int4multirange([ints(5, 7), ints(1, 3), ints(2, 4)])
    expect(String(value)).toBe('{[1,4),[5,7)}')
    expect(value.ranges.map(String)).toEqual(['[1,4)', '[5,7)'])
    expect(value.ranges[0]!.upper).toBe(4)
    expect(String(pg.nummultirange([numrange('1', '3'), numrange('3', '5', '()')]))).toBe(
      '{[1,3),(3,5)}',
    )
    expect(String(pg.nummultirange([numrange('1', '3', '[]'), numrange('3', '5', '()')]))).toBe(
      '{[1,5)}',
    )
    expect(String(pg.int4multirange([pg.int4rangeEmpty, ints(1, 2)]))).toBe('{[1,2)}')
    expect([String(pg.int4multirange([])), pg.int4multirange([]).isEmpty]).toEqual(['{}', true])
    expect(pg.multirangeKey(pg.int4multirangeType, value)).toBe('{["1","4"),["5","7")}')
    expect(JSON.stringify([value])).toBe('["{[1,4),[5,7)}"]')
  })

  it('takes ranges alone', () => {
    for (const items of [[{ empty: true }], [null], ['[1,2)'], [pg.int4multirange([])]])
      expect(() => pg.int4multirange(items as never)).toThrow(TypeError)
  })
})

describe('the text of a range', () => {
  const given = (lower: string, upper: string) => `["${lower}","${upper}")`
  it('is sent as it arrived where every session reads it alike', () => {
    const read = decodeRange('[1,5)', 'int4range', decodeInt4, {})
    const encode = (value: unknown) => String(value)
    expect(encodeRange(read, encode, 'a')).toBe('[1,5)')
    expect(encodeRange(ints(1, 5), encode, 'a')).toBe(given('1', '5'))
    const many = decodeMultirange('{[1,2),[4,)}', 'int4multirange', 'int4range', decodeInt4, {})
    expect(encodeMultirange(many, encode, 'a')).toBe('{[1,2),[4,)}')
  })
  it('that no server sends is malformed', () => {
    for (const text of ['[1,5', '[1,2,3)', 'EMPTY', '1,2', '[1,2)x', ''])
      expect(() => decodeRange(text, 'int4range', decodeInt4, {}), text).toThrow(
        'The server sent a malformed int4range',
      )
    for (const text of ['{[1,2)', '[1,2)', '{[1,2),}', '{[1,2)}x'])
      expect(
        () => decodeMultirange(text, 'int4multirange', 'int4range', decodeInt4, {}),
        text,
      ).toThrow(TypeError)
  })
})

it('keeps the evaluator’s form for one reader and its settings', () => {
  const value = ints(1, 5)
  let made = 0
  const form = (settings: unknown) =>
    rangeForm(value, 'reader', settings, () => {
      made++
      return { form: { kind: 'form' }, kept: true }
    })
  const under = {}
  expect(form(under)).toBe(form(under))
  expect(made).toBe(1)
  form({})
  expect(made).toBe(2)
})

describe('a bundle of a program', () => {
  let scratch: string
  beforeAll(async () => {
    scratch = await mkdtemp(join(sharedTempDirectory, 'pgsid-range-bundle-'))
    placeTypescriptRuntime(scratch)
  }, 120_000)
  afterAll(() => rm(scratch, { recursive: true, force: true }))

  const bundled = async (name: string, source: string) => {
    await writeFile(join(scratch, `${name}.js`), source)
    await promisify(execFile)(
      process.execPath,
      [
        fileURLToPath(new URL('../../node_modules/tsup/dist/cli-default.js', import.meta.url)),
        `${name}.js`,
        ...['--format', 'esm', '--target', 'es2022', '--metafile', '--no-splitting', '--no-config'],
        ...['--minify', '--out-dir', name],
      ],
      { cwd: scratch },
    )
    const { outputs } = JSON.parse(
      await readFile(join(scratch, name, 'metafile-esm.json'), 'utf8'),
    ) as { outputs: Record<string, { inputs: Record<string, { bytesInOutput: number }> }> }
    const modules = Object.values(outputs)
      .flatMap(({ inputs }) => Object.entries(inputs))
      .filter(([, { bytesInOutput }]) => bytesInOutput > 0)
      .flatMap(([path]) => path.split('packages/runtime/dist/')[1] ?? [])
      .sort()
    const bundle = await readFile(join(scratch, name, `${name}.mjs`))
    console.log(`${name}: ${bundle.length} bytes, ${gzipSync(bundle).length} compressed`)
    return { modules, bytes: bundle.length }
  }

  it.each([
    ['int4range', 'Range', "'int4range'"],
    ['int4multirange', 'Multirange', "'int4multirange', 'int4range'"],
  ])('that reads and sends an %s holds nothing of the evaluator', async (name, form, types) => {
    const { modules, bytes } = await bundled(
      name,
      `import { decode${form}, encode${form} } from '@pgsid/runtime/internal/range-codec'
import { decodeInt4, encodeInt4 } from '@pgsid/runtime/internal/codecs'
globalThis.read = (text) => decode${form}(text, ${types}, decodeInt4, {})
globalThis.send = (value) => encode${form}(value, encodeInt4, 'a')`,
    )
    expect(
      modules.filter((path) => path.startsWith('evaluator/') || path.startsWith('pg/')),
    ).toEqual([])
    expect(bytes).toBeLessThan(12_000)
  })

  it('that makes one range type holds no other subtype', async () => {
    const { modules } = await bundled(
      'made',
      `import { int4range, int4multirange } from '@pgsid/runtime/pg'
globalThis.make = (a, b) => int4range(a, b)
globalThis.many = (list) => int4multirange(list)`,
    )
    expect(modules).toContain('pg/integer-ranges.js')
    expect(modules).not.toContain('pg/timestamptz-ranges.js')
    await bundled(
      'compared',
      `import { int4rangeType, rangeEquals } from '@pgsid/runtime/pg'
globalThis.equal = (a, b) => rangeEquals(int4rangeType, a, b)`,
    )
  })
})
