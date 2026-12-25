import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { gzipSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  arrayForm,
  decodeArray,
  decodeTextArray,
  encodeArray,
} from '../../packages/runtime/src/array-codec.js'
import { arrayParts } from '../../packages/runtime/src/array.js'
import { decodeInt4, encodeInt4, encodeText } from '../../packages/runtime/src/codecs.js'
import type { ElementType, EqualElementType } from '../../packages/runtime/src/element-type.js'
import { makeInt4Value } from '../../packages/runtime/src/evaluator/checkruntime/values.js'
import * as pg from '../../packages/runtime/src/pg/index.js'
import * as settings from '../../packages/runtime/src/settings.js'
import { UnansweredError } from '../../packages/runtime/src/unanswered.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { placeTypescriptRuntime } from '../support/typescript-runtime.js'

// The arrays of the TypeScript package: what makes one, what it holds, how two compare, and how one is
// read from the server's text and sent.

const { must } = pg
const known: settings.Settings = {
  serverEncoding: must(settings.serverEncoding('UTF8')),
  arrayNulls: must(settings.arrayNulls(true)),
  xmlOption: must(settings.xmlOption('content')),
  moneyLocale: must(settings.moneyLocale('C')),
  identifierInput: must(
    settings.identifierInput({ binaryPrefix: true, bareHexPrefix: false, longBits: 64 }),
  ),
  maxIdentifierBytes: must(settings.maxIdentifierBytes(63)),
}
const ints = (list: readonly (number | null)[]) => must(pg.array(pg.int4Type, list))
const failure = (result: { readonly ok: boolean; readonly error?: unknown }): unknown => {
  if (result.ok) throw new Error('the call succeeded')
  return (result.error as { readonly code: string }).code
}

it('holds bytes that no one else can change', () => {
  const bytes = new Uint8Array([1, 2])
  const array = must(pg.array(pg.byteaType, [bytes]))
  bytes[0] = 9
  array.toList()[0]![0] = 9
  array.at(1)![0] = 9
  expect(String(array)).toBe(String.raw`{"\\x0102"}`)
  expect(array.at(1)).toEqual(new Uint8Array([1, 2]))
})

describe('an array made here', () => {
  it('holds a list of one dimension', () => {
    const value = ints([1, null, 3])
    expect(value.dimensions).toEqual([{ lower: 1, length: 3 }])
    expect(value.dimensionCount).toBe(1)
    expect(String(value)).toBe('{1,NULL,3}')
    expect(value.toList()).toEqual([1, null, 3])
    expect([value.at(1), value.at(2), value.at(3), value.at(0), value.at(4)]).toEqual([
      1,
      null,
      3,
      null,
      null,
    ])
    expect(JSON.stringify({ value })).toBe('{"value":"{1,NULL,3}"}')
    expect(() => Number(value)).toThrow(TypeError)
  })

  it('is empty where its lists have no element', () => {
    for (const value of [
      ints([]),
      must(pg.array(pg.int4Type, [[], []] as number[][])),
      must(pg.arrayOf(pg.int4Type, [{ lower: 1, length: 0 }], [])),
      must(
        pg.arrayOf(
          pg.int4Type,
          [
            { lower: 5, length: 0 },
            { lower: 2, length: 3 },
          ],
          [],
        ),
      ),
    ]) {
      expect(value.dimensionCount).toBe(0)
      expect(value.dimensions).toEqual([])
      expect(value.toList()).toEqual([])
      expect(String(value)).toBe('{}')
    }
  })

  it('has as many dimensions as its lists are nested', () => {
    const value: pg.PgArray<pg.Int4, 2> = must(
      pg.array(pg.int4Type, [
        [1, 2],
        [3, 4],
      ]),
    )
    expect(value.dimensions).toEqual([
      { lower: 1, length: 2 },
      { lower: 1, length: 2 },
    ])
    expect(String(value)).toBe('{{1,2},{3,4}}')
    expect(value.at(2, 1)).toBe(3)
    expect(value.toList()).toEqual([
      [1, 2],
      [3, 4],
    ])
    const six = must(pg.array(pg.int4Type, [[[[[[7]]]]]]))
    expect(String(six)).toBe('{{{{{{7}}}}}}')
    expect(six.at(1, 1, 1, 1, 1, 1)).toBe(7)
  })

  it('is refused as the server refuses it', () => {
    const ragged = pg.array(pg.int4Type, [[1, 2], [3]])
    expect(failure(ragged)).toBe('2202E')
    expect(() => must(ragged)).toThrow('matching dimensions')
    expect(failure(pg.array(pg.int4Type, [1, 2147483648]))).toBe('22003')
    const of = (dimensions: pg.ArrayDimensions, elements: number[]) =>
      failure(pg.arrayOf(pg.int4Type, dimensions, elements))
    expect(of([{ lower: 2147483647, length: 1 }], [1])).toBe('54000')
    expect(
      of(
        [
          { lower: 1, length: 2 },
          { lower: 1, length: 2 },
        ],
        [1, 2, 3],
      ),
    ).toBe('22023')
    expect(String(must(pg.arrayOf(pg.int4Type, [{ lower: 2147483646, length: 1 }], [1])))).toBe(
      '[2147483646:2147483646]={1}',
    )
  })

  it('keeps its lower bounds', () => {
    const value = must(pg.arrayOf(pg.int4Type, [{ lower: 0, length: 3 }], [1, null, 3]))
    expect(String(value)).toBe('[0:2]={1,NULL,3}')
    expect([value.at(0), value.at(3)]).toEqual([1, null])
    expect(value.toList()[0]).toBe(1)
  })

  it('takes settings where its element type reads one', () => {
    expect(() => pg.array({}, pg.textType, ['a'])).toThrow(UnansweredError)
    expect(String(must(pg.array(known, pg.textType, ['a b', 'NULL', null, '', 'a"\\'])))).toBe(
      '{"a b","NULL",NULL,"","a\\"\\\\"}',
    )
    // @ts-expect-error an array of text is given its settings
    expect(() => pg.array(pg.textType, ['a'])).toThrow(UnansweredError)
    // @ts-expect-error a typed value is no element
    expect(() => pg.array(pg.int4Type, [must(pg.int4(1))])).toThrow(TypeError)
  })

  it('refuses a NULL its element type refuses', () => {
    const required: ElementType<pg.Int4, number> = {
      ...pg.int4Type,
      checkNull: () => (pg.int4(2147483648) as unknown as { readonly error: never }).error,
    }
    expect(failure(pg.array(required, [1, null]))).toBe('22003')
  })
})

describe('an array of a text', () => {
  it('reads it as the server reads a parameter', () => {
    const read = (text: string) => String(must(pg.parseArray(known, pg.int4Type, text)))
    expect(read(' { 1 , null,\t3 } ')).toBe('{1,NULL,3}')
    expect(read('[0:1]={1,2}')).toBe('[0:1]={1,2}')
    expect(read('{{1},{2}}')).toBe('{{1},{2}}')
    expect(read('{}')).toBe('{}')
    for (const text of ['{1', '{{1},{2,3}}', '{1}x', '{a}'])
      expect(failure(pg.parseArray(known, pg.int4Type, text)), text).toBe('22P02')
  })

  it('reads NULL without quotes by a setting', () => {
    const off = { ...known, arrayNulls: must(settings.arrayNulls(false)) }
    const read = (given: settings.Settings) =>
      must(pg.parseArray(given, pg.textType, '{1,NULL,3}')).toList()
    expect(read(known)).toEqual(['1', null, '3'])
    expect(read(off)).toEqual(['1', 'NULL', '3'])
    const { arrayNulls: _, ...unknown } = known
    expect(() => read(unknown)).toThrow(UnansweredError)
    expect(must(pg.parseArray(unknown, pg.int4Type, '{1,2}')).toList()).toEqual([1, 2])
  })
})

const equal = <T>(type: EqualElementType<T, never>, left: string, right: string) => {
  const [a, b] = [left, right].map((text) => must(pg.parseArray(known, type as never, text))) as [
    pg.PgArray<T, 1>,
    pg.PgArray<T, 1>,
  ]
  const answer = pg.arrayEquals(type, a, b)
  expect(pg.arrayKey(type, a) === pg.arrayKey(type, b), `${left} ${right}`).toBe(answer)
  return answer
}

describe('two arrays', () => {
  it('are equal as the server says', () => {
    expect(equal(pg.numericType as never, '{1.0}', '{1.00}')).toBe(true)
    expect(equal(pg.int4Type as never, '[0:1]={1,2}', '{1,2}')).toBe(false)
    expect(equal(pg.int4Type as never, '{1,2}', '{{1,2}}')).toBe(false)
    expect(equal(pg.int4Type as never, '{NULL}', '{NULL}')).toBe(true)
    expect(equal(pg.int4Type as never, '{}', '{}')).toBe(true)
    expect(equal(pg.float8Type as never, '{0,NaN}', '{-0,NaN}')).toBe(true)
    expect(equal(pg.bpcharType as never, '{"a  "}', '{a}')).toBe(true)
    expect(equal(pg.textType as never, '{"NULL"}', '{NULL}')).toBe(false)
    expect(equal(pg.intervalType as never, '{P1M}', '{P30D}')).toBe(true)
    expect(equal(pg.jsonbType as never, '{"{\\"a\\":1.0}"}', '{"{\\"a\\": 1.00}"}')).toBe(true)
    // @ts-expect-error a point has no equality
    expect(() => pg.arrayEquals(pg.pointType, pointArray, pointArray)).toThrow()
  })

  it('are identical where nothing tells them apart', () => {
    const [one, other] = ['1.0', '1.00'].map((text) =>
      must(pg.array(pg.numericType, [must(pg.numeric(text))])),
    ) as [pg.PgArray<pg.Numeric, 1>, pg.PgArray<pg.Numeric, 1>]
    expect(pg.arrayEquals(pg.numericType, one, other)).toBe(true)
    expect(one.isIdentical(other)).toBe(false)
    expect(one.isIdentical(must(pg.array(pg.numericType, [must(pg.numeric('1.0'))])))).toBe(true)
    expect(ints([1, null]).isIdentical(ints([1, null]))).toBe(true)
    expect(pointArray.isIdentical(pointArray)).toBe(true)
  })

  it('are ordered as the server orders them', () => {
    const order = (left: string, right: string) =>
      pg.arrayCompare(
        pg.int4Type,
        must(pg.parseArray(known, pg.int4Type, left)),
        must(pg.parseArray(known, pg.int4Type, right)),
      )
    expect(order('{1,2}', '{1,2,3}')).toBe(-1)
    expect(order('{NULL}', '{1}')).toBe(1)
    expect(order('{2}', '{1,9}')).toBe(1)
    expect(order('{1}', '{1}')).toBe(0)
    expect(order('{}', '{NULL}')).toBe(-1)
  })

  it('of text are compared by the collation they carry', () => {
    const under = (list: string[], collation?: pg.Collation, given = known) =>
      must(pg.array(given, pg.textType, list, collation))
    const [high, low] = ['\u{10000}', '\uFFFF'].map((text) => under([text], pg.collationC)) as [
      pg.PgArray<string, 1>,
      pg.PgArray<string, 1>,
    ]
    expect(pg.arrayCompare(pg.textType, high, low)).toBe(1)
    expect(pg.arrayEquals(pg.textType, high, low)).toBe(false)
    const german = pg.collation({ name: 'de_DE', isDefault: false, deterministic: true })
    expect(pg.arrayEquals(pg.textType, under(['a'], german), under(['a'], german))).toBe(true)
    expect(() => pg.arrayCompare(pg.textType, under(['a'], german), under(['b'], german))).toThrow(
      /de_DE|collation/u,
    )
    expect(() => pg.arrayEquals(pg.textType, under(['a'], german), high)).toThrow(
      'could not determine which collation',
    )
    const loose = pg.collation({ name: 'loose', isDefault: false, deterministic: false })
    expect(() => pg.arrayKey(pg.textType, under(['a'], loose))).toThrow(UnansweredError)
    const latin = { ...known, serverEncoding: must(settings.serverEncoding('LATIN1')) }
    expect(() => pg.arrayEquals(pg.textType, under(['a']), under(['a'], undefined, latin))).toThrow(
      UnansweredError,
    )
  })
})

const pointArray = must(pg.array(pg.pointType, [must(pg.parsePoint('(1,2)'))]))

// A text of an element of each type, and the text of the array of it and a NULL.
const samples: readonly (readonly [string, string, string?])[] = [
  ['aclitemType', '=r/10'],
  ['bitType', '101'],
  ['varbitType', '101'],
  ['boolType', 't'],
  ['byteaType', '\\x00ff', '"\\\\x00ff"'],
  ['dateType', '2024-02-29'],
  ['float4Type', '1.5'],
  ['float8Type', '1e+300'],
  ['pointType', '(1,2)', '"(1,2)"'],
  ['lineType', '{1,2,3}', '"{1,2,3}"'],
  ['lsegType', '[(1,2),(3,4)]', '"[(1,2),(3,4)]"'],
  ['boxType', '(3,4),(1,2)', '(3,4),(1,2)'],
  ['pathType', '((1,2),(3,4))', '"((1,2),(3,4))"'],
  ['polygonType', '((1,2),(3,4))', '"((1,2),(3,4))"'],
  ['circleType', '<(1,2),3>', '"<(1,2),3>"'],
  ['cidType', '7'],
  ['oidType', '4294967295'],
  ['xidType', '7'],
  ['xid8Type', '18446744073709551615'],
  ['int2Type', '-7'],
  ['int4Type', '-7'],
  ['int8Type', '9223372036854775807'],
  ['intervalType', 'P1Y2M'],
  ['jsonpathType', '$."a"', '"$.\\"a\\""'],
  ['jsonType', '{"a": 1}', '"{\\"a\\": 1}"'],
  ['jsonbType', '{"a": 1}', '"{\\"a\\": 1}"'],
  ['macaddrType', '08:00:2b:01:02:03'],
  ['macaddr8Type', '08:00:2b:01:02:03:04:05'],
  ['moneyType', '$1.50', '150'],
  ['cidrType', '10.0.0.0/8'],
  ['inetType', '10.0.0.1'],
  ['numericType', '1.50'],
  ...[
    'regclass',
    'regcollation',
    'regconfig',
    'regdictionary',
    'regnamespace',
    'regoper',
    'regoperator',
    'regproc',
    'regprocedure',
    'regrole',
    'regtype',
  ].map((name) => [`${name}Type`, '16384'] as const),
  ['charType', 'a'],
  ['pgLsnType', '16/B374D848'],
  ['tidType', '(1,2)', '"(1,2)"'],
  ['refcursorType', 'c1'],
  ['pgSnapshotType', '10:20:10,14', '"10:20:10,14"'],
  ['txidSnapshotType', '10:20:10,14', '"10:20:10,14"'],
  ['int2vectorType', '1 2', '"1 2"'],
  ['oidvectorType', '1 2', '"1 2"'],
  ['tsqueryType', "'a' & 'b'", "\"'a' & 'b'\""],
  ['tsvectorType', "'a':1 'b'", "\"'a':1 'b'\""],
  ['bpcharType', 'a ', '"a "'],
  ['nameType', 'a'],
  ['textType', 'a'],
  ['varcharType', 'a'],
  ['timestampType', '2024-02-29T01:02:03.000000'],
  ['timestamptzType', '2024-02-29T01:02:03.000000Z'],
  ['timeType', '01:02:03.000000'],
  ['timetzType', '01:02:03.000000+02:00'],
  ['uuidType', '00000000-0000-0000-0000-000000000001'],
  ['xmlType', '<a/>'],
]

describe('the element types', () => {
  const types = pg as unknown as Record<string, ElementType<unknown>>

  it('are one for each built-in type', () => {
    expect(
      Object.keys(pg)
        .filter((name) => name.endsWith('Type') && typeof types[name] === 'object')
        .filter((name) => !name.endsWith('rangeType'))
        .sort(),
    ).toEqual(samples.map(([name]) => name).sort())
  })

  it.each(samples.map(([name, text, printed]) => [name, text, printed ?? ''] as const))(
    '%s reads, prints and hands to the evaluator an element',
    (name, text, printed) => {
      const type = types[name]!
      const value = must(type.parse(text, known))
      const array = must(pg.array(known, type, [value, null])) as pg.PgArray<unknown, 1>
      const plain = printed || text
      expect(String(array)).toBe(`{${plain}${type.delimiter}NULL}`)
      // An amount's own text is its count of the least unit, which money input reads otherwise.
      if (name === 'moneyType') return
      const again = must(pg.parseArray(known, type, String(array)))
      expect(String(again)).toBe(String(array))
      expect(array.isIdentical(again as never)).toBe(true)
      if ('equals' in type && !('collated' in type)) {
        const equality = type as EqualElementType<unknown>
        expect(['Null', 'Error', 'Unimplemented']).not.toContain(equality.wrap(value).kind)
        expect(pg.arrayEquals(equality, array, again)).toBe(true)
        expect(pg.arrayKey(equality, array)).toBe(pg.arrayKey(equality, again))
      }
      if ('compare' in type && !('collated' in type))
        expect(pg.arrayCompare(type as never, array, again)).toBe(0)
    },
  )
})

describe('an array the server sent', () => {
  let read = 0
  const element = (item: string | null) => {
    read++
    return decodeInt4(item)
  }
  const decode = (text: string, dimensions = [1, 2]) =>
    decodeArray(text, 'int4', element, dimensions, 'the setting')!

  it('is read when asked for and sent untouched', () => {
    read = 0
    for (const text of ['{10,20,30}', '[0:2]={10,20,30}', '[-2:-1][5:6]={{1,2},{3,4}}', '{}']) {
      const value = decode(text)
      expect(encodeArray(value, encodeInt4, [1, 2], 'a', {})).toBe(text)
      expect(read, text).toBe(0)
      expect(String(value)).toBe(text)
      read = 0
    }
    expect(decode('[0:2]={10,20,30}').at(0)).toBe(10)
    expect(() => decode('{{1,2}}', [1])).toThrow('the setting')
  })

  it('tells NULL from its text in quotes', () => {
    const value = decodeTextArray('{"NULL",NULL,"a\\"b"}', 'text', [1], 'the setting', known)!
    expect(value.toList()).toEqual(['NULL', null, 'a"b'])
    expect(encodeArray(value, encodeText, [1], 'a', known)).toBe('{"NULL",NULL,"a\\"b"}')
    expect(encodeArray(value, encodeText, [1], 'a', {})).toEqual({
      refused: expect.stringContaining('arrayNulls') as string,
    })
    const quoted = decodeTextArray('{"NULL"}', 'text', [1], 'the setting')!
    expect(encodeArray(quoted, encodeText, [1], 'a', {})).toBe('{"NULL"}')
  })

  it('is a fault of its text only once it is read', () => {
    const value = decode('{1,2')
    expect(encodeArray(value, encodeInt4, [1], 'a')).toBe('{1,2')
    expect(() => value.toList()).toThrow('int4[]')
  })

  it('separates boxes by a semicolon', () => {
    const boxes = must(
      pg.array(pg.boxType, [must(pg.parseBox('(1,1),(0,0)')), must(pg.parseBox('(2,2),(1,1)'))]),
    )
    expect(String(boxes)).toBe('{(1,1),(0,0);(2,2),(1,1)}')
  })

  it('keeps the evaluator’s form for one reader and its settings', () => {
    const value = ints([1])
    let made = 0
    const form = (settings: unknown) =>
      arrayForm(value, 'reader', settings, () => {
        made++
        return { form: makeInt4Value(arrayParts(value).elements.length), kept: true }
      })
    const under = {}
    expect(form(under)).toBe(form(under))
    expect(made).toBe(1)
    form({})
    expect(made).toBe(2)
  })
})

describe('a bundle of a program that reads and sends arrays', () => {
  let scratch: string
  beforeAll(async () => {
    scratch = await mkdtemp(join(sharedTempDirectory, 'pgsid-array-bundle-'))
    placeTypescriptRuntime(scratch)
  }, 120_000)
  afterAll(() => rm(scratch, { recursive: true, force: true }))

  it.each([
    [
      'int4',
      `import { decodeArray, encodeArray } from '@pgsid/runtime/internal/array-codec'
import { decodeInt4, encodeInt4 } from '@pgsid/runtime/internal/codecs'
globalThis.echo = (text) => encodeArray(decodeArray(text, 'int4', decodeInt4, [1], 's'), encodeInt4, [1], 'a', {})
globalThis.list = (text) => decodeArray(text, 'int4', decodeInt4, [1], 's').toList()`,
    ],
    [
      'text',
      `import { decodeTextArray, encodeArray } from '@pgsid/runtime/internal/array-codec'
import { encodeText } from '@pgsid/runtime/internal/codecs'
globalThis.echo = (text) => encodeArray(decodeTextArray(text, 'text', [1], 's', {}), encodeText, [1], 'a', {})
globalThis.list = (text) => decodeTextArray(text, 'text', [1], 's', {}).toList()`,
    ],
  ])('of %s holds nothing of the evaluator', async (name, source) => {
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
    // An array asks of an element whether it is a composite, by what those are registered in.
    expect(modules).toEqual(['array-codec.js', 'array.js', 'codecs.js', 'composite.js'])
    const bundle = await readFile(join(scratch, name, `${name}.mjs`))
    console.log(`${name}[]: ${bundle.length} bytes, ${gzipSync(bundle).length} compressed`)
    expect(bundle.length).toBeLessThan(10_000)
  })
})
