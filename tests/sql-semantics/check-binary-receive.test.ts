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

// The server's send function of each type, and the evaluator's calls of the type's receive and
// send functions on the bytes it is sent.
const conversions: Record<string, { type: string; send: string; rust: string }> = {
  mood: {
    type: 'mood',
    send: 'enum_send',
    rust: 'sql__pg_catalog__textsend__mgfj(enum_to_text(sql__pg_catalog__enum_recv__fen3(input, "calm\\0loud", 2, "mood", true, true), "calm\\0loud", 2))',
  },
}
const roundTrip = (type: string, send: string, receive: string, sent: string) => {
  conversions[type] = { type, send, rust: `${sent}(${receive}(input))` }
}
roundTrip(
  'point',
  'point_send',
  'sql__pg_catalog__point_recv__22ts',
  'sql__pg_catalog__point_send__kuoa',
)
roundTrip(
  'line',
  'line_send',
  'sql__pg_catalog__line_recv__jo5d',
  'sql__pg_catalog__line_send__b5ct',
)
roundTrip(
  'lseg',
  'lseg_send',
  'sql__pg_catalog__lseg_recv__bd0p',
  'sql__pg_catalog__lseg_send__kc2a',
)
roundTrip('box', 'box_send', 'sql__pg_catalog__box_recv__mvhd', 'sql__pg_catalog__box_send__gn94')
roundTrip(
  'path',
  'path_send',
  'sql__pg_catalog__path_recv__a948',
  'sql__pg_catalog__path_send__tszn',
)
roundTrip(
  'polygon',
  'poly_send',
  'sql__pg_catalog__poly_recv__fiyb',
  'sql__pg_catalog__poly_send__38c4',
)
roundTrip(
  'circle',
  'circle_send',
  'sql__pg_catalog__circle_recv__scps',
  'sql__pg_catalog__circle_send__ff2a',
)

const bytes = (...parts: (string | number[] | Buffer)[]): Buffer =>
  Buffer.concat(
    parts.map((part) => (typeof part === 'string' ? Buffer.from(part, 'utf8') : Buffer.from(part))),
  )
// Big-endian integers and float8s, as the server's message primitives read them.
const int4 = (value: number): Buffer => {
  const buffer = Buffer.alloc(4)
  buffer.writeInt32BE(value)
  return buffer
}
const float8 = (...values: number[]): Buffer =>
  Buffer.concat(
    values.map((value) => {
      const buffer = Buffer.alloc(8)
      buffer.writeDoubleBE(value)
      return buffer
    }),
  )
// A NaN with payload bits of its own, which the bits as received keep.
const payloadNan = Buffer.from('7ff8000000000123', 'hex')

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
  ['point', float8(1.5, -2), 'received'],
  ['point', bytes(payloadNan, float8(-0)), 'received'],
  ['point', float8(1), '08P01'],
  ['point', bytes(float8(1, 2), [0]), '22P03'],
  ['line', float8(1, 2, 3), 'received'],
  ['line', float8(0, 0, 1), '22P03'],
  ['line', float8(1e-7, -1e-6, 1), '22P03'],
  ['line', float8(NaN, 0, 1), 'received'],
  ['line', float8(0, 0), '08P01'],
  ['line', bytes(float8(0, 1, 2), [0]), '22P03'],
  ['lseg', float8(1, 2, 3, 4), 'received'],
  ['lseg', float8(1, 2, 3), '08P01'],
  ['box', float8(1, 1, 2, 2), 'received'],
  ['box', float8(2, 1, 1, 2), 'received'],
  ['box', float8(NaN, 0, 1, NaN), 'received'],
  ['box', bytes(float8(2, 2, 1, 1), [0, 0]), '22P03'],
  ['path', bytes([1], int4(2), float8(1, 2, 3, 4)), 'received'],
  ['path', bytes([7], int4(1), float8(1, 2)), 'received'],
  ['path', bytes([0], int4(1), payloadNan, float8(2)), 'received'],
  ['path', bytes([0], int4(0)), '22P03'],
  ['path', bytes([0], int4(-1)), '22P03'],
  ['path', bytes([0], int4(134217726)), '22P03'],
  ['path', bytes([0], int4(67108863)), 'XX000'],
  ['path', bytes([0], int4(2), float8(1, 2)), '08P01'],
  ['path', bytes([0], [0, 0]), '08P01'],
  ['path', bytes(), '08P01'],
  ['path', bytes([0], int4(1), float8(1, 2), [0]), '22P03'],
  ['polygon', bytes(int4(3), float8(0, 0, 4, 0, 1, 3)), 'received'],
  ['polygon', bytes(int4(1), float8(NaN, 1)), 'received'],
  ['polygon', bytes(int4(0)), '22P03'],
  ['polygon', bytes(int4(134217725)), '22P03'],
  ['polygon', bytes(int4(67108862)), 'XX000'],
  ['polygon', bytes(int4(2), float8(0, 0, 1)), '08P01'],
  ['polygon', bytes(int4(1), float8(0, 0), [1]), '22P03'],
  ['circle', float8(1, 2, 3), 'received'],
  ['circle', float8(1, 2, -0), 'received'],
  ['circle', float8(1, 2, NaN), 'received'],
  ['circle', float8(1, 2, -1), '22P03'],
  ['circle', float8(1, -1), '08P01'],
  ['circle', bytes(float8(1, 2, 3), [0]), '22P03'],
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
      const { type, send } = conversions[name]!
      const received = await client
        .query<{ value: Buffer }>(`SELECT pg_catalog.${send}($1::${type}) AS value`, [sent])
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
