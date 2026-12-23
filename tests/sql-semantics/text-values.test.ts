import { execFile, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { collationC, collationPosix } from '../../packages/runtime/src/pg/collation.js'
import { must } from '../../packages/runtime/src/pg/must.js'
import * as values from '../../packages/runtime/src/pg/text.js'
import { SqlError } from '../../packages/runtime/src/queryable.js'
import * as settings from '../../packages/runtime/src/settings.js'
import { argumentCollation } from '../../packages/runtime/src/text-arguments.js'
import { UnansweredError } from '../../packages/runtime/src/unanswered.js'
import { wrapTextValue } from '../../packages/runtime/src/wraps.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { writeGoModule } from '../support/go-module.js'
import { writeRustCrate } from '../support/rust-crate.js'
import { buildTypescriptRuntime, typescriptRuntimeModule } from '../support/typescript-runtime.js'

// The text values of each target against servers of three encodings: which strings a constructor
// refuses and with which error, where a name is cut, what values made of them compare and
// concatenate to, and which collation a call of two has.
buildTypescriptRuntime()
type Operation = (...values: unknown[]) => { kind: string; value: string | number | boolean }
const load = async (module: string): Promise<Record<string, Operation>> =>
  import(typescriptRuntimeModule(`evaluator/pg_catalog/${module}`))
const { texteqAet8: texteq, textLtZinq: textLt } = await load('text')
const { bttextcmpPuxw: bttextcmp } = await load('text_order')
const { textcatS76e: textcat } = await load('text_search')

const go = process.env['PGSID_GO_BINARY'] ?? 'go'
const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const goAvailable = spawnSync(go, ['version']).status === 0
const cargoAvailable = spawnSync(cargo, ['--version']).status === 0
const serverUrl = process.env['PGSID_TEST_SERVER_URL']

const encodings = ['UTF8', 'LATIN1', 'SQL_ASCII'] as const
type Encoding = (typeof encodings)[number]
// A string is given as the bytes it is sent as, among which some are of no string of a target; an
// answer is null where the target has no such string.
interface Case {
  readonly op: 'make' | 'texteq' | 'textcat' | 'text_lt' | 'bttextcmp' | 'collation'
  readonly encoding: Encoding
  readonly type?: 'text' | 'varchar' | 'bpchar' | 'name'
  readonly a: string
  readonly b?: string
}
const hex = (value: string): string => Buffer.from(value, 'utf8').toString('hex')

const made = [
  ...[
    '',
    'a',
    'a ',
    'é',
    'ÿ',
    'Ā',
    '€',
    '\uffff',
    '\u{1f600}',
    'a\u0000b',
    '\u0000€',
    '€\u0000',
    'é€\u{1f600}',
  ].map(hex),
  // A lone surrogate, high, low and before a character that is none; bytes that are no UTF-8.
  '61eda080',
  'edbfbf62',
  'eda08061c3a9',
  'ff',
  '61e282',
  'c0af',
  'f4908080',
]
const names = [
  ...['a', 'é', '€'].flatMap((letter) => [31, 32, 63, 64].map((count) => letter.repeat(count))),
  ...[1, 2].flatMap((count) => ['é', '\u{1f600}'].map((of) => 'a'.repeat(count) + of.repeat(40))),
].map(hex)
const pairs = [
  ['é', 'é'],
  ['é', 'e'],
  ['z', 'é'],
  ['a', 'B'],
  ['', 'é'],
  ['ab', 'a'],
]
const cases: Case[] = encodings.flatMap((encoding) => [
  ...(['text', 'varchar', 'bpchar', 'name'] as const).flatMap((type) =>
    made.map((a): Case => ({ op: 'make', encoding, type, a })),
  ),
  ...names.map((a): Case => ({ op: 'make', encoding, type: 'name', a })),
  ...(['texteq', 'textcat', 'text_lt', 'bttextcmp'] as const).flatMap((op) =>
    [...pairs, ...(encoding === 'LATIN1' ? [] : [['\u{10000}', '\uffff']])].map(([a, b]): Case => ({
      op,
      encoding,
      a: hex(a!),
      b: hex(b!),
    })),
  ),
  ...['default', 'C', 'POSIX'].flatMap((a) =>
    ['default', 'C', 'POSIX'].map((b): Case => ({ op: 'collation', encoding, a, b })),
  ),
])

// A string of the bytes, where one encodes to them, a lone surrogate among them.
function string(bytes: string): string | null {
  const units = bytes.replaceAll(/ed[ab][0-9a-f]{3}/gu, '')
  const plain = Buffer.from(units, 'hex')
  if (!plain.equals(Buffer.from(plain.toString('utf8'), 'utf8'))) return null
  return [...bytes.matchAll(/(ed[ab][0-9a-f]{3})|((?:(?!ed[ab])[0-9a-f]{2})+)/gu)]
    .map(([, surrogate, rest]) => {
      if (surrogate === undefined) return Buffer.from(rest!, 'hex').toString('utf8')
      const code = Number.parseInt(surrogate, 16)
      return String.fromCharCode(0xd000 | ((code >> 2) & 0xfc0) | (code & 0x3f))
    })
    .join('')
}

function typescriptAnswer(item: Case): string | null {
  const known = {
    serverEncoding: must(settings.serverEncoding(item.encoding)),
    maxIdentifierBytes: must(settings.maxIdentifierBytes(63)),
  }
  if (item.op === 'collation') {
    const of = (name: string) =>
      name === 'default'
        ? must(values.text(known, 'a'))
        : must(values.text(known, 'a', name === 'C' ? collationC : collationPosix))
    return argumentCollation('string comparison', [of(item.a), of(item.b!)])!.name
  }
  const a = string(item.a)
  if (a === null) return null
  if (item.op === 'make') {
    const result = values[item.type!](known, a)
    return result.ok
      ? 'ok ' + hex(result.value.value)
      : `${result.error.code} ${result.error.message}`
  }
  const [left, right] = [a, string(item.b!)!].map((value) =>
    wrapTextValue(must(values.text(known, value))),
  )
  const { kind, value } = { texteq, textcat, text_lt: textLt, bttextcmp }[item.op]!(
    left,
    right,
    true,
    false,
  )
  if (kind !== 'Value') throw new Error(`${item.op} gives ${kind}`)
  if (typeof value === 'number') return String(Math.sign(value))
  return typeof value === 'string' ? hex(value) : String(value)
}
const typescriptAnswers = (): (string | null)[] =>
  cases.map((item) => {
    try {
      return typescriptAnswer(item)
    } catch (error) {
      if (error instanceof UnansweredError) return 'unanswered'
      if (error instanceof SqlError) return `${error.code} ${error.message}`
      throw error
    }
  })

// A server's answer. Bytes a server gives back are its encoding's; those that are no text are cut
// within a character, which no target can hold.
async function serverAnswer(client: pg.Client, item: Case): Promise<string> {
  const bytes = (value: string) => Buffer.from(value, 'hex')
  const read = (value: Buffer): string | undefined => {
    const text = value.toString(item.encoding === 'LATIN1' ? 'latin1' : 'utf8')
    return item.encoding === 'LATIN1' || Buffer.from(text, 'utf8').equals(value)
      ? hex(text)
      : undefined
  }
  const ask = async (sql: string, parameters: Buffer[]): Promise<Buffer | string> =>
    (await client.query<{ value: Buffer | string }>(sql, parameters)).rows[0]!.value
  const encoded = (expression: string) =>
    `SELECT convert_to(${expression}, getdatabaseencoding()) AS value`
  try {
    // The cast to text drops a bpchar's trailing spaces, so its own output is read.
    if (item.type === 'bpchar')
      return (
        'ok ' +
        (
          (await ask('SELECT bpcharsend($1::text::bpchar) AS value', [bytes(item.a)])) as Buffer
        ).toString('hex')
      )
    if (item.op === 'make') {
      const held = read(
        (await ask(encoded(`$1::text::${item.type}::text`), [bytes(item.a)])) as Buffer,
      )
      return held === undefined ? 'unanswered' : 'ok ' + held
    }
    if (item.op === 'textcat')
      return read(
        (await ask(encoded('textcat($1::text, $2::text)'), [
          bytes(item.a),
          bytes(item.b!),
        ])) as Buffer,
      )!
    if (item.op === 'collation') {
      const { rows } = await client.query<{ name: string }>(
        `SELECT one."${item.a}" < other."${item.b}" AS less,
           btrim(pg_collation_for(one."${item.a}" || other."${item.b}"), '"') AS name
         FROM collated AS one, collated AS other`,
      )
      return rows[0]!.name
    }
    const call = `${item.op}($1::text, $2::text)`
    return (await ask(`SELECT ${item.op === 'bttextcmp' ? `sign(${call})` : call}::text AS value`, [
      bytes(item.a),
      bytes(item.b!),
    ])) as string
  } catch (error) {
    const { code, message } = error as { code: string; message: string }
    return `${code} ${message}`
  }
}

let root: string
const programs: { name: string; answers: () => (string | null)[] }[] = []
const program = (name: string, binary: string) => ({
  name,
  answers: () => {
    const { status, stdout, stderr } = spawnSync(binary, [], {
      input: JSON.stringify(cases),
      encoding: 'utf8',
      maxBuffer: 1 << 24,
    })
    if (status !== 0) throw new Error(stderr)
    return JSON.parse(stdout) as (string | null)[]
  },
})
const build = (binary: string, args: string[], cwd: string, env = process.env) =>
  new Promise<void>((resolve, reject) => {
    execFile(binary, args, { cwd, env, maxBuffer: 1 << 24 }, (error, _stdout, stderr) =>
      error ? reject(new Error(stderr)) : resolve(),
    )
  })

describe.skipIf(serverUrl === undefined)('text values', () => {
  const suffix = randomBytes(4).toString('hex')
  const database = (encoding: Encoding) => `pgsid_enc_probe_${encoding.toLowerCase()}_${suffix}`
  const over = async <Value>(
    use: (client: pg.Client) => Promise<Value>,
    name?: string,
  ): Promise<Value> => {
    const url = new URL(serverUrl!)
    if (name !== undefined) url.pathname = `/${name}`
    const client = new pg.Client({ connectionString: url.href, client_encoding: 'UTF8' })
    await client.connect()
    try {
      return await use(client)
    } finally {
      await client.end()
    }
  }
  let answers: string[]

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'pgsid-text-values-'))
    const fixture = (name: string) => new URL(`../fixtures/text-values/${name}`, import.meta.url)
    if (goAvailable) {
      const directory = join(root, 'go')
      await writeGoModule(directory, 'example.com/textvalues')
      await copyFile(fixture('main.go'), join(directory, 'main.go'))
      await build(go, ['build', '-o', 'textvalues', '.'], directory)
      programs.push(program('Go', join(directory, 'textvalues')))
    }
    if (cargoAvailable) {
      const directory = join(root, 'rust')
      const target = join(sharedTempDirectory, 'pgsid-cargo-target')
      await writeRustCrate(directory, 'pgsid-text-values')
      await copyFile(fixture('main.rs'), join(directory, 'src/main.rs'))
      await build(cargo, ['build', '--offline', '--quiet'], directory, {
        ...process.env,
        CARGO_TARGET_DIR: target,
      })
      programs.push(program('Rust', join(target, 'debug/pgsid-text-values')))
    }
    answers = []
    for (const encoding of encodings) {
      await over((client) =>
        client.query(
          `CREATE DATABASE ${database(encoding)} ENCODING '${encoding}' LOCALE 'C' TEMPLATE template0`,
        ),
      )
      await over(async (client) => {
        await client.query(
          `CREATE TABLE collated ("default" text, "C" text COLLATE "C", "POSIX" text COLLATE "POSIX")`,
        )
        await client.query(`INSERT INTO collated VALUES ('a', 'a', 'a')`)
        for (const item of cases)
          if (item.encoding === encoding) answers.push(await serverAnswer(client, item))
      }, database(encoding))
    }
  }, 600_000)
  afterAll(async () => {
    await over(async (client) => {
      for (const encoding of encodings)
        await client.query(`DROP DATABASE IF EXISTS ${database(encoding)}`)
    })
    if (root) await rm(root, { recursive: true, force: true })
  })

  const disagreements = (given: (string | null)[]): unknown[] =>
    cases.flatMap((item, index) =>
      given[index] === null || given[index] === answers[index]
        ? []
        : [{ ...item, given: given[index], server: answers[index] }],
    )

  it('are what the server makes of the strings, in each target', () => {
    const own = typescriptAnswers()
    expect(disagreements(own)).toEqual([])
    // Four strings are no UTF-8, and three more hold a lone surrogate, which Rust has not either.
    const absent = (given: (string | null)[]) => given.filter((answer) => answer === null).length
    const each = 4 * encodings.length
    expect(absent(own)).toBe(4 * each)
    for (const { name, answers: given } of programs) {
      const all = given()
      expect(all, name).toHaveLength(cases.length)
      expect(disagreements(all), name).toEqual([])
      expect(absent(all), name).toBe(name === 'Rust' ? 7 * each : 0)
    }
  })

  it('meet every kind of answer', () => {
    for (const answer of [
      '22P05 character with byte sequence 0xe2 0x82 0xac in encoding "UTF8" has no equivalent in encoding "LATIN1"',
      '22021 invalid byte sequence for encoding "UTF8": 0x00',
      '22021 invalid byte sequence for encoding "UTF8": 0xed 0xa0 0x80',
      '42P22 could not determine which collation to use for string comparison',
      'unanswered',
    ])
      expect(answers).toContain(answer)
    const at = (op: Case['op'], encoding: Encoding, a: string, b: string) =>
      answers[
        cases.findIndex(
          (item) =>
            item.op === op && item.encoding === encoding && item.a === hex(a) && item.b === hex(b),
        )
      ]
    expect(at('text_lt', 'UTF8', '\u{10000}', '\uffff')).toBe('false')
    expect('\u{10000}' < '\uffff').toBe(true)
  })
})
