import { PGlite } from '@electric-sql/pglite'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTypescriptRuntime } from '../support/typescript-runtime.js'

const repository = fileURLToPath(new URL('../../', import.meta.url))

// The package as it is published, compiled: its evaluator is generated, and the compiler checks
// each module this test names on its own below.
buildTypescriptRuntime()
type Loaded = any
const load = async (path: string): Promise<Loaded> =>
  import(pathToFileURL(join(repository, 'packages/runtime/dist', path)).href)
const { settings } = await load('index.js')
const pg = await load('pg/index.js')
const utf8 = {
  serverEncoding: pg.must(settings.serverEncoding('UTF8')),
  maxIdentifierBytes: pg.must(settings.maxIdentifierBytes(63)),
}
const codecs = await load('codecs.js')
const wraps = await load('wraps.js')

// The native values of the TypeScript package: what the constructors accept and refuse, with the
// server's error for the text it reads; the typed value; what the compiler admits; and the round
// trip of each type through a server as a parameter and a column.

const refused = (result: { ok: boolean; error?: { code: string; message: string } }) =>
  result.ok ? 'ok' : `${result.error!.code} ${result.error!.message}`
const held = (result: { ok: true; value: { value: unknown } } | { ok: false }) =>
  result.ok ? result.value.value : result

describe('the constructors of the native types', () => {
  it.each([
    [() => pg.int2(32767), 'ok'],
    [() => pg.int2(-32768), 'ok'],
    [() => pg.int2(32768), '22003 value "32768" is out of range for type smallint'],
    [() => pg.int2(-32769), '22003 value "-32769" is out of range for type smallint'],
    [() => pg.int2(1.5), '22P02 invalid input syntax for type smallint: "1.5"'],
    [() => pg.int2(NaN), '22P02 invalid input syntax for type smallint: "NaN"'],
    [() => pg.int4(2147483647), 'ok'],
    [() => pg.int4(-2147483648), 'ok'],
    [() => pg.int4(2147483648), '22003 value "2147483648" is out of range for type integer'],
    [() => pg.int4(1e21), '22003 value "1000000000000000000000" is out of range for type integer'],
    [() => pg.int4(Infinity), '22P02 invalid input syntax for type integer: "Infinity"'],
    [() => pg.int8(9223372036854775807n), 'ok'],
    [() => pg.int8(-9223372036854775808n), 'ok'],
    [
      () => pg.int8(9223372036854775808n),
      '22003 value "9223372036854775808" is out of range for type bigint',
    ],
    ...(['oid', 'xid', 'cid'] as const).flatMap((type) => [
      [() => pg[type](0), 'ok'] as const,
      [() => pg[type](4294967295), 'ok'] as const,
      [
        () => pg[type](4294967296),
        `22003 value "4294967296" is out of range for type ${type}`,
      ] as const,
      [() => pg[type](-1), `22003 value "-1" is out of range for type ${type}`] as const,
      [() => pg[type](1.5), `22P02 invalid input syntax for type ${type}: "1.5"`] as const,
    ]),
    [() => pg.xid8(0n), 'ok'],
    [() => pg.xid8(18446744073709551615n), 'ok'],
    [
      () => pg.xid8(18446744073709551616n),
      '22003 value "18446744073709551616" is out of range for type xid8',
    ],
    [() => pg.xid8(-1n), '22003 value "-1" is out of range for type xid8'],
    [() => pg.float4(3.4028235e38), 'ok'],
    [() => pg.float4(1e-45), 'ok'],
    [() => pg.float4(NaN), 'ok'],
    [() => pg.float4(-Infinity), 'ok'],
    [() => pg.float4(1e39), '22003 "1e+39" is out of range for type real'],
    [() => pg.float4(1e-46), '22003 "1e-46" is out of range for type real'],
  ] as const)('%#: refuses as the server reads the text', (call, expected) => {
    expect(refused(call() as never)).toBe(expected)
  })

  it('holds what the server reads', () => {
    expect(held(pg.float4(0.1))).toBe(0.10000000149011612)
    expect(Object.is(held(pg.float4(-0)), -0)).toBe(true)
    expect(held(pg.xid8(18446744073709551615n))).toBe(18446744073709551615n)
    expect(held(pg.oid(4294967295))).toBe(4294967295)
    expect(Object.is(held(pg.int4(-0)), 0)).toBe(true)
  })

  it('throws from must, and from a call given another primitive', () => {
    expect(() => pg.must(pg.int4(2147483648))).toThrow(
      'value "2147483648" is out of range for type integer',
    )
    expect(() => pg.int4('5' as never)).toThrow(TypeError)
    expect(() => pg.int8(5 as never)).toThrow(TypeError)
  })
})

describe('the typed value', () => {
  it('holds its type and its plain value, frozen', () => {
    const value = pg.must(pg.int4(5))
    expect([value.type, value.value, typeof value.value]).toEqual(['int4', 5, 'number'])
    expect(Object.isFrozen(value)).toBe(true)
    expect(Object.keys(value).sort()).toEqual(['type', 'value'])
    expect(value).toBeInstanceOf(pg.Typed)
  })

  it('is a NULL of its type, the same object on every read', () => {
    expect([pg.nullInt4.type, pg.nullInt4.value]).toEqual(['int4', null])
    expect(pg.nullInt4).toBe(pg.nullInt4)
    expect(pg.nullBytea.type).toBe('bytea')
  })

  it('is given directly by the types that cannot refuse, which check nothing', () => {
    for (const [value, type] of [
      [pg.float8(1.5), 'float8'],
      [pg.bool(true), 'bool'],
    ] as const)
      expect([value instanceof pg.Typed, value.type]).toEqual([true, type])
  })

  it('has a class for each type, which nothing else constructs', () => {
    const classes = [
      pg.must(pg.int2(1)),
      pg.must(pg.int4(1)),
      pg.must(pg.text(utf8, 'a')),
      pg.must(pg.oid(1)),
    ].map((value) => Object.getPrototypeOf(value) as object)
    expect(new Set(classes).size).toBe(4)
    const Construct = pg.Typed as unknown as new (...args: unknown[]) => unknown
    expect(() => new Construct(Symbol('x'), 'int4', 5)).toThrow(TypeError)
  })

  it('is sent as the value it holds, and its NULL as NULL', () => {
    expect(codecs.encodeInt4(pg.must(pg.int4(7)), 'n')).toBe('7')
    expect(codecs.encodeInt4(pg.nullInt4, 'n')).toBe(null)
    expect(codecs.encodeText(pg.must(pg.text(utf8, 'a')), 't')).toBe('a')
    expect(codecs.encodeXid8(pg.must(pg.xid8(18446744073709551615n)), 'x')).toBe(
      '18446744073709551615',
    )
  })
})

describe('the text wrap', () => {
  it('refuses a NUL and a lone surrogate with the error of their UTF-8 bytes, reading no setting', () => {
    const message = (value: string) => {
      const wrapped = wraps.wrapText(value)
      return wrapped.kind === 'Error' ? wrapped.value.message : wrapped.kind
    }
    expect(message('a\u0000b')).toBe('invalid byte sequence for encoding "UTF8": 0x00')
    expect(message('a\uD800')).toBe('invalid byte sequence for encoding "UTF8": 0xed 0xa0 0x80')
    expect(message('\u{10000}é')).toBe('Value')
    const name = wraps.wrapName('\u0000')
    expect(name.kind === 'Error' && name.value.state).toBe(3452617)
  })
})

describe('the compiler', () => {
  let scratch: string
  beforeAll(() => {
    scratch = mkdtempSync(join(tmpdir(), 'pgsid-native-types-'))
  })
  afterAll(() => rmSync(scratch, { recursive: true, force: true }))

  it('keeps the native types apart, and admits each parameter form', () => {
    const file = join(scratch, 'types.ts')
    writeFileSync(
      file,
      `import type { Settings } from ${JSON.stringify(join(repository, 'packages/runtime/dist/index.js'))}
import * as pg from ${JSON.stringify(join(repository, 'packages/runtime/dist/pg/index.js'))}
declare const int2: pg.Int2
declare const int4: pg.Int4
declare const oid: pg.Oid
type Domain = pg.Int4 & { readonly __brand: 'public.positive' }
declare const domain: Domain
declare function int4Parameter(value: pg.Int4 | pg.Typed<'int4', pg.Int4> | null | pg.Typed<'int4', null>): void
declare function float8Parameter(value: pg.Float8): void
// @ts-expect-error An int2 is no int4.
const a: pg.Int4 = int2
// @ts-expect-error An oid is no xid.
const b: pg.Xid = oid
// @ts-expect-error A bare number is no int4.
const c: pg.Int4 = 5
const d: number = int4
// @ts-expect-error Arithmetic on two int4 values is a number.
const e: pg.Int4 = int4 + int4
const f: pg.Int4 = domain
float8Parameter(1.5)
// @ts-expect-error An int4 is no float8.
float8Parameter(int4)
// @ts-expect-error A typed value is no number.
const g: number = pg.must(pg.int4(1))
// @ts-expect-error A typed int4 is no typed int2.
const h: pg.Typed<'int2', pg.Int2> = pg.must(pg.int4(1))
// @ts-expect-error The typed value has no public constructor.
new pg.Typed('int4', 5)
int4Parameter(int4)
int4Parameter(pg.must(pg.int4(7)))
int4Parameter(null)
int4Parameter(pg.nullInt4)
// @ts-expect-error A bare number is no int4 parameter.
int4Parameter(5)
// @ts-expect-error A typed int2 is no int4 parameter.
int4Parameter(pg.must(pg.int2(5)))
// @ts-expect-error A typed int8 is no int4 parameter.
int4Parameter(pg.must(pg.int8(5n)))
const result: { ok: true; value: pg.Typed<'int2', pg.Int2> } | { ok: false } = pg.int2(1)
declare const settings: Settings
const typedText: pg.Typed<'text', string> = pg.must(pg.text(settings, 'a'))
const varchar: pg.Typed<'varchar', string> = pg.must(pg.varchar(settings, 'a'))
// @ts-expect-error The constructor takes no null.
pg.text(settings, null)
// @ts-expect-error A typed text of another's making carries no encoding and no collation.
const bare: pg.Text = pg.nullText
// @ts-expect-error A typed varchar is no typed text.
const notText: pg.Typed<'text', string> = varchar
void [a, b, c, d, e, f, g, h, result, typedText, notText, bare]
`,
    )
    const program = ts.createProgram([file], {
      strict: true,
      noEmit: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      skipLibCheck: true,
      types: [],
    })
    const diagnostics = ts
      .getPreEmitDiagnostics(program)
      .filter((diagnostic) => diagnostic.file?.fileName === file)
      .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'))
    expect(diagnostics).toEqual([])
  }, 120_000)
})

describe('a round trip through the server', () => {
  let db: PGlite
  beforeAll(async () => {
    db = await PGlite.create()
  })
  afterAll(async () => {
    await db.close()
  })

  const roundTrip = async (
    type: string,
    encode: (value: unknown, name: string) => unknown,
    decode: (text: string | null) => unknown,
    value: unknown,
  ): Promise<unknown> => {
    const text = encode(value, 'value')
    // The parameter is sent as text and read by the type's input; the column comes back as the
    // server writes it.
    const raw = (value: string) => value
    const result = await db.query<{ value: string | null }>(
      `SELECT $1::text::${type} AS value`,
      [text],
      {
        parsers: Object.fromEntries(
          [16, 17, 19, 20, 21, 23, 25, 26, 28, 29, 700, 701, 5069].map((oid) => [oid, raw]),
        ),
      },
    )
    return decode(result.rows[0]!.value)
  }

  it.each([
    ['int2', codecs.encodeInt2, codecs.decodeInt2, [-32768, -1, 0, 32767]],
    ['int4', codecs.encodeInt4, codecs.decodeInt4, [-2147483648, -1, 0, 2147483647]],
    [
      'int8',
      codecs.encodeInt8,
      codecs.decodeInt8,
      [-9223372036854775808n, -1n, 0n, 9223372036854775807n],
    ],
    ['oid', codecs.encodeOid, codecs.decodeOid, [0, 2147483648, 4294967295]],
    ['xid', codecs.encodeXid, codecs.decodeXid, [0, 2147483648, 4294967295]],
    ['cid', codecs.encodeCid, codecs.decodeCid, [0, 2147483648, 4294967295]],
    [
      'xid8',
      codecs.encodeXid8,
      codecs.decodeXid8,
      [0n, 9223372036854775808n, 18446744073709551615n],
    ],
    [
      'float4',
      codecs.encodeFloat4,
      codecs.decodeFloat4,
      [0, -0, 1e-45, 3.4028235e38, Infinity, -Infinity, NaN, 16777216].map(Math.fround),
    ],
    [
      'float8',
      codecs.encodeFloat,
      codecs.decodeFloat,
      [0, -0, 5e-324, 1.7976931348623157e308, 0.30000000000000004, Infinity, -Infinity, NaN],
    ],
    ['bool', codecs.encodeBool, codecs.decodeBool, [true, false]],
    ['text', codecs.encodeText, codecs.decodeText, ['', 'a\u{1F600}b']],
    ['name', codecs.encodeText, codecs.decodeText, ['n'.repeat(63)]],
    [
      'bytea',
      codecs.encodeBytea,
      codecs.decodeBytea,
      [
        new Uint8Array(),
        Uint8Array.of(0),
        Uint8Array.of(255),
        Uint8Array.from({ length: 256 }, (_, index) => index),
      ],
    ],
  ] as const)(
    '%s, as the plain value and as the typed value',
    async (type, encode, decode, values) => {
      const none = pg[`null${type[0]!.toUpperCase()}${type.slice(1)}`]
      expect(none).toBeInstanceOf(pg.Typed)
      for (const value of values) {
        expect(
          Object.is(await roundTrip(type, encode, decode, value), value) ||
            value instanceof Uint8Array,
        ).toBe(true)
        if (value instanceof Uint8Array)
          expect(await roundTrip(type, encode, decode, value)).toEqual(value)
        else {
          const typed =
            type === 'text' || type === 'name'
              ? pg.must(pg[type](utf8, value as string))
              : type === 'float8' || type === 'bool'
                ? pg[type](value)
                : pg.must(pg[type](value))
          expect(Object.is(await roundTrip(type, encode, decode, typed), value)).toBe(true)
        }
      }
      expect(await roundTrip(type, encode, decode, null)).toBe(null)
      expect(await roundTrip(type, encode, decode, none)).toBe(null)
    },
  )
})
