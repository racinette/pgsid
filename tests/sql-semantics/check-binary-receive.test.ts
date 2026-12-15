import { expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import pg from 'pg'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  assembleWrittenCheckRust,
  type prepareCheckRustGroup,
} from '../../src/codegen/shared/check-rust-source.js'
import { checkRustEntryName } from '../../src/codegen/shared/check-rust-names.js'
import {
  runCheckParity,
  type Input,
  type Outcome,
  type Row,
} from '../../tools/check-rust/parity.js'
import { servePglite } from '../support/pglite-server.js'

// Each value is sent in binary as a parameter of its type, which the server reads with the type's
// receive function and writes back with its send function; the evaluator reads and writes the
// same bytes, so both give the same bytes, or the same error.
const schema = `CREATE TYPE mood AS ENUM ('calm', 'loud');`

// The evaluator's calls each type makes of the bytes it receives, to the bytes it sends.
const conversions: Record<string, { type: string; rust: string }> = {
  mood: {
    type: 'mood',
    rust: 'sql__pg_catalog__textsend__mgfj(enum_to_text(sql__pg_catalog__enum_recv__fen3(input, "calm\\0loud", 2, "mood", true, true), "calm\\0loud", 2))',
  },
}

const bytes = (...parts: (string | number[])[]): Buffer =>
  Buffer.concat(
    parts.map((part) => (typeof part === 'string' ? Buffer.from(part, 'utf8') : Buffer.from(part))),
  )

// Each conversion with the bytes sent to it, well formed or not.
const cases: [string, Buffer, string][] = [
  ['mood', bytes('calm'), 'received'],
  ['mood', bytes('loud'), 'received'],
  ['mood', bytes('quiet'), '22P02'],
  ['mood', bytes(''), '22P02'],
  ['mood', bytes('Calm'), '22P02'],
  ['mood', bytes('calm', [0]), '22021'],
  ['mood', bytes([0xff]), '22021'],
  ['mood', bytes('x'.repeat(70)), '22P02'],
]

it('receives each binary value as the server does in every target', async () => {
  const db = await PGlite.create(),
    root = await mkdtemp(join(tmpdir(), 'pgsid-binary-receive-'))
  await db.exec(schema)
  const server = await servePglite(db)
  const client = new pg.Client({
    host: '127.0.0.1',
    port: server.port,
    user: 'postgres',
    database: 'postgres',
  })
  try {
    await client.connect()
    const names = Object.keys(conversions)
    const entries = names.map((name) =>
      checkRustEntryName({
        schema: 'public',
        kind: 'table',
        owner: 'binary_receive',
        constraint: name,
      }),
    )
    const evaluatorSource = entries
      .map(
        (
          entry,
          index,
        ) => `pub fn ${entry}(input: ByteaValue, expected: ByteaValue) -> CheckOutcome {
   let result = binary_receive_probe_${index}(input,expected); check_from_bool(result)
  }`,
      )
      .join('\n')
    const source = assembleWrittenCheckRust({
      source: evaluatorSource,
      callsTimezone: false,
      callables: [],
    })
    source.modules
      .find((m) => m.name === 'pg_catalog')!
      .files.find((f) => f.path.endsWith('/binary_receive.rs'))!.source += names
      .map(
        (name, index) => `
pub fn binary_receive_probe_${index}(input: ByteaValue, expected: ByteaValue) -> BoolValue {
 let sent = ${conversions[name]!.rust};
 sql__pg_catalog__byteaeq__z0yh(sent,expected)
}
`,
      )
      .join('')
    const group: ReturnType<typeof prepareCheckRustGroup> = {
      checks: entries.map((entryName) => ({
        kind: 'supported',
        entryName,
        inputs: [
          { name: 'input', type: 'pg_catalog.bytea', rustName: 'input', rustType: 'ByteaValue' },
          {
            name: 'expected',
            type: 'pg_catalog.bytea',
            rustName: 'expected',
            rustType: 'ByteaValue',
          },
        ],
      })),
      evaluatorSource,
      source,
      requiresRegex: false,
    }
    const value = (value: string): Input => ({ kind: 'Value', value })
    const fixtures: { name: string; row: Row; expected: Outcome }[] = []
    const observed: string[] = []
    for (const [name, sent] of cases) {
      const { type } = conversions[name]!
      const received = await client
        .query<{ value: Buffer }>(`SELECT pg_catalog.${sendName(type)}($1::${type}) AS value`, [
          sent,
        ])
        .then(
          ({ rows }) => ({ value: rows[0]!.value }),
          (error: { code: string }) => ({ code: error.code }),
        )
      observed.push('code' in received ? received.code : 'received')
      fixtures.push({
        name,
        row: {
          input: value(sent.toString('hex')),
          expected: value('code' in received ? '' : received.value.toString('hex')),
        },
        expected:
          'code' in received
            ? { kind: 'Error', value: { state: parseInt(received.code, 36) } }
            : { kind: 'True' },
      })
    }
    // The server refuses each malformed value, and with the SQLSTATE the evaluator gives it.
    expect(observed).toEqual(cases.map(([, , outcome]) => outcome))
    await runCheckParity(root, 'binaryreceive', group, names, fixtures)
  } finally {
    await client.end().catch(() => undefined)
    await server.close()
    await db.close()
    await rm(root, { recursive: true, force: true })
  }
}, 900_000)

const sendName = (type: string): string => (type === 'mood' ? 'enum_send' : `${type}_send`)
