import { expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import pg from 'pg'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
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
import { identifierBytesEveryServerKeeps } from './check-name-input-forms.js'

// Each name is sent in binary, as a driver sends a name parameter, and received by the server's
// namerecv; the evaluator receives the same bytes with the server's identifier limit declared, and
// without it.
it('receives a binary name as the server does in every target, without a declared limit within what every server keeps', async () => {
  const db = await PGlite.create(),
    root = await mkdtemp(join(tmpdir(), 'pgsid-name-receive-'))
  const server = await servePglite(db)
  const client = new pg.Client({
    host: '127.0.0.1',
    port: server.port,
    user: 'postgres',
    database: 'postgres',
  })
  try {
    await client.connect()
    const maxIdentifierBytes = (
      await db.query<{ maxIdentifierBytes: number }>(
        await readFile('tools/check-rust/identifier-context.sql', 'utf8'),
      )
    ).rows[0]!.maxIdentifierBytes
    const kept = await identifierBytesEveryServerKeeps(db)
    const keptAscii = 'a'.repeat(kept),
      keptUtf8 = 'é'.repeat(Math.floor(kept / 2)) + 'a'.repeat(kept % 2)
    const names = [
      '',
      'relation',
      keptAscii,
      keptAscii + 'a',
      keptUtf8,
      keptUtf8 + 'a',
      'a'.repeat(maxIdentifierBytes),
      'a'.repeat(maxIdentifierBytes + 1),
      '😀'.repeat(Math.floor(maxIdentifierBytes / 4) + 1),
      'a\u0000b',
    ]
    const entry = checkRustEntryName({
      schema: 'public',
      kind: 'table',
      owner: 'name_receive',
      constraint: 'matches',
    })
    const evaluatorSource = `pub fn ${entry}(input: ByteaValue, limit: Int4Value, expected: TextValue) -> CheckOutcome {
   let result = name_receive_probe(input,limit,expected); check_from_bool(result)
  }`
    const source = assembleWrittenCheckRust({
      source: evaluatorSource,
      callsTimezone: false,
      callables: [],
    })
    source.modules
      .find((m) => m.name === 'pg_catalog')!
      .files.find((f) => f.path.endsWith('/binary_receive.rs'))!.source += `
pub fn name_receive_probe(input: ByteaValue, limit: Int4Value, expected: TextValue) -> BoolValue {
 if let Int4Value::Value(bound) = limit {
  let received = sql__pg_catalog__namerecv__em4s(input,true,true,bound);
  return sql__pg_catalog__texteq__aet8(received,expected);
 };
 BoolValue::Unknown
}
`
    const group: ReturnType<typeof prepareCheckRustGroup> = {
      checks: [
        {
          kind: 'supported',
          entryName: entry,
          inputs: [
            { name: 'input', type: 'pg_catalog.bytea', rustName: 'input', rustType: 'ByteaValue' },
            { name: 'limit', type: 'pg_catalog.int4', rustName: 'limit', rustType: 'Int4Value' },
            {
              name: 'expected',
              type: 'pg_catalog.text',
              rustName: 'expected',
              rustType: 'TextValue',
            },
          ],
        },
      ],
      evaluatorSource,
      source,
      requiresRegex: false,
    }
    const value = (value: string | number): Input => ({ kind: 'Value', value })
    const fixtures: { name: string; row: Row; expected: Outcome }[] = []
    const observed: Record<string, string> = {}
    for (const name of names) {
      const bytes = Buffer.from(name, 'utf8')
      const received = await client
        .query<{ value: string }>('SELECT $1::name::text AS value', [bytes])
        .then(
          ({ rows }) => ({ value: rows[0]!.value }),
          (error: { code: string }) => ({ code: error.code }),
        )
      observed[name] = 'code' in received ? received.code : 'received'
      const outcome: Outcome =
        'code' in received
          ? { kind: 'Error', value: { state: parseInt(received.code, 36) } }
          : { kind: 'True' }
      const row = (limit: number): Row => ({
        input: value(bytes.toString('hex')),
        limit: value(limit),
        expected: value('code' in received ? '' : received.value),
      })
      fixtures.push({ name: 'matches', row: row(maxIdentifierBytes), expected: outcome })
      fixtures.push({
        name: 'matches',
        row: row(-1),
        expected: bytes.length > kept && !name.includes('\u0000') ? { kind: 'Unknown' } : outcome,
      })
    }
    // The server keeps every name up to its limit and refuses one byte more, and a NUL.
    expect(observed).toEqual({
      '': 'received',
      relation: 'received',
      [keptAscii]: 'received',
      [keptAscii + 'a']: 'received',
      [keptUtf8]: 'received',
      [keptUtf8 + 'a']: 'received',
      ['a'.repeat(maxIdentifierBytes)]: 'received',
      ['a'.repeat(maxIdentifierBytes + 1)]: '42622',
      ['😀'.repeat(Math.floor(maxIdentifierBytes / 4) + 1)]: '42622',
      'a\u0000b': '22021',
    })
    await runCheckParity(root, 'namereceive', group, ['matches'], fixtures)
  } finally {
    await client.end().catch(() => undefined)
    await server.close()
    await db.close()
    await rm(root, { recursive: true, force: true })
  }
}, 600_000)
