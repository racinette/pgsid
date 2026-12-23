import { PGlite } from '@electric-sql/pglite'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTypescriptRuntime } from '../support/typescript-runtime.js'

const repository = fileURLToPath(new URL('../../', import.meta.url))

// The package as it is published, compiled.
buildTypescriptRuntime()
type Loaded = any
const load = async (path: string): Promise<Loaded> =>
  import(pathToFileURL(join(repository, 'packages/runtime/dist', path)).href)
const pg = await load('pg/index.js')
const uuidModule = await load('pg/uuid.js')
const codec = await load('uuid-codec.js')

// The TypeScript uuid: what its constructors read and refuse, each compared with the server's
// answer for the same text or bytes; its accessors; the values it generates, read by the server;
// and its round trip through a server as a parameter and a column.

const sample = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'
const sampleBytes = Uint8Array.of(
  0xa0,
  0xee,
  0xbc,
  0x99,
  0x9c,
  0x0b,
  0x4e,
  0xf8,
  0xbb,
  0x6d,
  0x6b,
  0xb9,
  0xbd,
  0x38,
  0x0a,
  0x11,
)
const zero = '00000000-0000-0000-0000-000000000000'
const ones = 'ffffffff-ffff-ffff-ffff-ffffffffffff'

type Result = { ok: true; value: { toString(): string } } | { ok: false; error: SqlError }
type SqlError = { code: string; message: string }
const outcome = (result: Result): string =>
  result.ok ? `ok ${result.value.toString()}` : `${result.error.code} ${result.error.message}`

let db: PGlite
beforeAll(async () => {
  db = await PGlite.create()
})
afterAll(async () => {
  await db?.close()
})
const server = async (sql: string, params: unknown[]): Promise<string> => {
  try {
    const result = await db.query<{ value: string | null }>(
      `SELECT (${sql})::text AS value`,
      params,
    )
    return `ok ${result.rows[0]!.value}`
  } catch (error) {
    const { code, message } = error as SqlError
    return `${code} ${message}`
  }
}

describe('the constructors', () => {
  it.each([
    sample,
    'A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11',
    'a0eebc999c0b4ef8bb6d6bb9bd380a11',
    '{a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11}',
    'a0ee-bc99-9c0b-4ef8-bb6d-6bb9-bd38-0a11',
    'a0eebc99-9c0b4ef8-bb6d6bb9-bd380a11',
    'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a1',
    '{a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
    'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11}',
    ' a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
    'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11-',
    'a-0eebc999c0b4ef8bb6d6bb9bd380a11',
    '',
    zero,
    ones,
  ])('reads %j as the server reads a uuid parameter', async (text) => {
    const expected = await server('$1::uuid', [text])
    expect(outcome(pg.uuid(text))).toBe(expected)
    if (expected.startsWith('ok')) expect(pg.must(pg.uuid(text)).toString()).toBe(expected.slice(3))
    else expect(() => pg.must(pg.uuid(text))).toThrow(expected.slice(6))
  })

  it('refuses a NUL as the server converts the text before uuid input reads it', () => {
    expect(outcome(pg.uuid(`${sample.slice(0, -1)}\0`))).toBe(
      '22021 invalid byte sequence for encoding "UTF8": 0x00',
    )
  })

  it('throws, naming the type, for a value that is no string or bytes', () => {
    expect(() => pg.uuid(5)).toThrow(TypeError)
    expect(() => pg.uuidFromBytes([1, 2])).toThrow(TypeError)
  })

  it('reads bytes as the server receives a uuid', () => {
    expect(pg.uuidFromBytes(sampleBytes).value.toString()).toBe(sample)
    for (const length of [0, 15, 17]) {
      const bytes = new Uint8Array(length)
      const expected =
        length < 16 ? '08P01 insufficient data left in message' : '22P03 invalid message format'
      expect(outcome(pg.uuidFromBytes(bytes))).toBe(expected)
      expect(() => pg.must(pg.uuidFromBytes(bytes))).toThrow(expected.slice(6))
    }
  })

  it('keeps its bytes apart from those it was made from and those it gives', () => {
    const source = sampleBytes.slice()
    const value = pg.must(pg.uuidFromBytes(source))
    source[0] = 0
    const given = value.toBytes()
    expect(given).toEqual(sampleBytes)
    given[1] = 0
    expect(value.toBytes()).toEqual(sampleBytes)
    expect(value.toString()).toBe(sample)
    for (const text of [zero, ones]) {
      const read = pg.must(pg.uuid(text))
      expect(read.toBytes()).toEqual(new Uint8Array(16).fill(text === zero ? 0 : 0xff))
      expect(pg.must(pg.uuidFromBytes(read.toBytes())).toString()).toBe(text)
    }
  })

  it.each([
    [zero, null],
    [ones, null],
    [sample, 4],
    ['a0eebc99-9c0b-4ef8-3b6d-6bb9bd380a11', null],
    ['a0eebc99-9c0b-fef8-bb6d-6bb9bd380a11', 15],
    ['018f4e9c-7a3b-7000-8000-000000000000', 7],
    ['c232ab00-9414-11ec-b3c8-9f6bdeced846', 1],
    ['00000000-0000-1000-8000-000000000000', 1],
    ['ffffffff-ffff-7fff-bfff-ffffffffffff', 7],
    ['ffffffff-ffff-1fff-bfff-ffffffffffff', 1],
  ])('gives the version of %s as uuid_extract_version does', async (text, version) => {
    expect(pg.must(pg.uuid(text)).version).toBe(version)
    expect(await server('uuid_extract_version($1::uuid)', [text])).toBe(
      version === null ? 'ok null' : `ok ${version}`,
    )
  })

  it('is a frozen value whose class nothing else constructs, and no number', () => {
    const value = pg.must(pg.uuid(sample))
    expect(value).toBeInstanceOf(pg.Uuid)
    expect(pg.Uuid).toBe(uuidModule.Uuid)
    expect(Object.isFrozen(value)).toBe(true)
    expect(Object.keys(value)).toEqual([])
    expect(() => new pg.Uuid(Symbol(), {})).toThrow(TypeError)
    expect(JSON.stringify({ id: value })).toBe(`{"id":"${sample}"}`)
    expect(`${value}`).toBe(sample)
    expect(String(value)).toBe(sample)
    expect(() => (value as unknown as number) + 1).toThrow(TypeError)
    expect(() => (value as unknown as number) - 1).toThrow(TypeError)
    expect(() => (value as unknown as number) < 1).toThrow(TypeError)
    expect(() => (value as unknown as number) > 1).toThrow(TypeError)
    expect(pg.nullUuid.type).toBe('uuid')
    expect(pg.nullUuid.value).toBe(null)
    expect(pg.nullUuid).toBeInstanceOf(pg.Typed)
    expect(Object.isFrozen(pg.nullUuid)).toBe(true)
  })
})

describe('the generated values', () => {
  it('are version 4 and distinct, as the server reads them', async () => {
    const values = Array.from({ length: 1000 }, () => pg.uuidV4())
    expect(new Set(values.map(String)).size).toBe(1000)
    for (const value of values) expect(value.version).toBe(4)
    expect(await server('uuid_extract_version($1::uuid)', [values[0]!.toString()])).toBe('ok 4')
  })

  it('are version 7, increasing, and of the time they are made, as the server reads them', async () => {
    const values = Array.from({ length: 2001 }, () => pg.uuidV7())
    for (let index = 1; index < values.length; index++) {
      expect(values[index]!.version).toBe(7)
      // Their bytes order as their text does, and the server orders uuids by their bytes.
      expect(values[index - 1]!.toString() < values[index]!.toString()).toBe(true)
    }
    const last = values[values.length - 1]!.toString()
    expect(await server('uuid_extract_version($1::uuid)', [last])).toBe('ok 7')
    expect(await server('$1::uuid < $2::uuid', [values[0]!.toString(), last])).toBe('ok true')
    const made = await server(
      'abs(extract(epoch from uuid_extract_timestamp($1::uuid)) * 1000 - $2::float8) < 1000',
      [last, Date.now()],
    )
    expect(made).toBe('ok true')
  })
})

describe('the codec', () => {
  const roundTrip = async (value: unknown): Promise<unknown> => {
    const text = codec.encodeUuid(value, 'value')
    const result = await db.query<{ value: string | null }>(
      'SELECT $1::text::uuid AS value',
      [text],
      { parsers: { 2950: (value: string) => value } },
    )
    return codec.decodeUuid(result.rows[0]!.value)
  }

  it('sends a uuid as its text and reads the server text back into a uuid', async () => {
    const madeByServer = (await db.query<{ value: string }>('SELECT uuidv7()::text AS value'))
      .rows[0]!.value
    for (const text of [zero, ones, sample, madeByServer]) {
      const read = await roundTrip(pg.must(pg.uuid(text)))
      expect(read).toBeInstanceOf(pg.Uuid)
      expect(String(read)).toBe(text)
    }
    expect(await roundTrip(null)).toBe(null)
    expect(await roundTrip(pg.nullUuid)).toBe(null)
  })

  it('refuses to send a string, which only the constructor reads', () => {
    expect(() => codec.encodeUuid(sample, 'id')).toThrow(
      'Parameter id holds a malformed uuid value',
    )
  })

  it('wraps a uuid as the evaluator payload it holds, and unwraps it unchanged', () => {
    const value = pg.must(pg.uuid(sample))
    const wrapped = codec.wrapUuid(value)
    expect(wrapped.kind).toBe('Value')
    expect(codec.wrapUuid(value).value).toBe(wrapped.value)
    const unwrapped = codec.unwrapUuid(wrapped.value)
    expect(String(unwrapped)).toBe(sample)
    expect(codec.wrapUuid(unwrapped).value).toBe(wrapped.value)
    expect(codec.isUuid(value)).toBe(true)
    expect(codec.isUuid(sample)).toBe(false)
  })
})

describe('the compiler', () => {
  let scratch: string
  beforeAll(() => {
    scratch = mkdtempSync(join(tmpdir(), 'pgsid-uuid-types-'))
  })
  afterAll(() => rmSync(scratch, { recursive: true, force: true }))

  it('takes a uuid only from its constructors, and keeps it apart from text', () => {
    const file = join(scratch, 'types.ts')
    writeFileSync(
      file,
      `import * as pg from ${JSON.stringify(join(repository, 'packages/runtime/dist/pg/index.js'))}
import { Uuid, uuidFromBytes } from ${JSON.stringify(join(repository, 'packages/runtime/dist/pg/uuid.js'))}
declare function uuidParameter(value: pg.Uuid | null): void
const result = pg.uuid('a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11')
if (result.ok) uuidParameter(result.value)
else { const code: string = result.error.code; void code }
uuidParameter(pg.must(pg.uuid('')))
uuidParameter(pg.uuidV4())
uuidParameter(pg.uuidV7())
uuidParameter(pg.must(uuidFromBytes(new Uint8Array(16))))
uuidParameter(null)
// @ts-expect-error A string is no uuid parameter.
uuidParameter('a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11')
// @ts-expect-error The class has no public constructor.
new Uuid()
// @ts-expect-error A uuid is no string.
const text: string = pg.uuidV4()
const version: number | null = pg.uuidV4().version
const bytes: Uint8Array = pg.uuidV4().toBytes()
const typedNull: pg.Typed<'uuid', null> = pg.nullUuid
// @ts-expect-error The payload is private.
pg.uuidV4().payload
void [text, version, bytes, typedNull]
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
