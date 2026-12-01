import {
  timestampHandledText as supportedText,
  timestampDeferredText as unsupportedText,
  ordinalUnknownText,
  eraUnknownText,
  numericTailUnknownText,
  clockTailUnknownText,
} from './check-temporal-input-forms.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import type { TableInfo } from '../../src/catalog/types.js'
import { lowerTableCheck } from '../../src/sql-semantics/catalog-checks.js'
import { prepareCheckRustGroup } from '../../src/codegen/shared/check-rust-source.js'
import { portableCheckAtoms } from '../../src/codegen/shared/check-atom-support.js'
import { renderTypescriptSchemaCheckArtifacts } from '../../src/codegen/typescript/sql/catalog-checks.js'
import { checkTypescriptArtifacts } from '../../src/codegen/shared/check-rust-transpile.js'
import { renderGoSchemaArtifacts } from '../../src/codegen/go/schema.js'
import { parseConfigString } from '../../src/config/loader.js'
import { renderGoCheckTests, type GoCheckCase } from './check-codegen.js'
import {
  runCheckParity,
  type Input,
  type Outcome,
  type Row,
} from '../../tools/check-rust/parity.js'

const expressions = {
  equal: 'raw::timestamp = anchor',
  greater: 'raw::pg_catalog."timestamp" > anchor',
  null_test: 'raw::timestamp IS NULL',
  between:
    "raw::timestamp BETWEEN TIMESTAMP '1999-12-31 23:59:59Z' AND TIMESTAMP '2000-02-29 00:00:00Z'",
  membership: "raw::timestamp IN (TIMESTAMP '2000-01-01 00:00:00+00', TIMESTAMP 'infinity', NULL)",
  lazy: 'CASE WHEN flag THEN true ELSE raw::timestamp = anchor END',
  regex_guard: `CASE WHEN (raw COLLATE "C") ~ '^skip$' THEN true ELSE raw::timestamp = anchor END`,
  scalar_case:
    "(CASE WHEN flag THEN raw::timestamp ELSE TIMESTAMP '2000-01-01 00:00:00+00' END) = anchor",
  text_case: "(CASE WHEN flag THEN raw ELSE '2000-01-01 00:00:00Z' END)::timestamp = anchor",
  literal: "anchor = ' 2000-1-1 00:00:00+00 ad '::timestamp",
  typed_text_literal: "anchor = ('2000-01-01 00:00:00Z'::text)::timestamp",
  bc_literal: "anchor >= TIMESTAMP '4714-11-24 00:00:00Z bc'",
  infinity_literal: "anchor < TIMESTAMP '+INFINITY'",
}
const input = (value: string | bigint | boolean | null): Input =>
  value === null ? { kind: 'Null' } : { kind: 'Value', value }
const outcome = (value: boolean | null): Outcome => ({
  kind: value === null ? 'Null' : value ? 'True' : 'False',
})
const run = promisify(execFile)

describe('Rust text-to-timestamp CHECK casts', () => {
  let pg: PGlite
  let directory: string
  let table: TableInfo
  beforeAll(async () => {
    pg = await PGlite.create()
    directory = await mkdtemp(join(tmpdir(), 'pgsid-check-timestamp-text-'))
    await pg.exec(`CREATE TABLE timestamp_text_checks (
      raw text, anchor timestamp, flag bool,
      ${Object.entries(expressions)
        .map(([name, sql]) => `CONSTRAINT "${name}" CHECK (${sql})`)
        .join(',')}
    )`)
    table = (await snapshotCatalog(pg)).tables.find(
      (table) => table.name === 'timestamp_text_checks',
    )!
  })
  afterAll(async () => {
    if (pg && !pg.closed) await pg.close()
    if (directory) await rm(directory, { recursive: true, force: true })
  })
  const prepare = (sql: string) =>
    prepareCheckRustGroup([
      {
        expression: lowerTableCheck(table, {
          name: 'probe',
          type: 'check',
          definition: `CHECK (${sql})`,
        })!.expression,
        identity: { schema: 'public', kind: 'table', owner: table.name, constraint: 'probe' },
      },
    ])

  it('emits casts and literals through the same shared Rust parser', () => {
    const cast = prepare('raw::timestamp = anchor')
    expect(cast.checks[0]!.kind).toBe('supported')
    expect(cast.evaluatorSource).toContain('timestamp_from_text_zone(input_raw.clone(),')
    expect(prepare("anchor = TIMESTAMP '2000-01-01 00:00:00+00'").evaluatorSource).toContain(
      'timestamp_from_text(',
    )
    expect(prepare('raw::timestamp IS NULL').checks[0]!.kind).toBe('supported')
    expect(prepare('flag::timestamp IS NULL').evaluatorSource).not.toContain('timestamp_from_text(')
    expect(prepare('anchor::timestamptz = anchor').evaluatorSource).not.toContain(
      'timestamp_from_text(',
    )
    const expression = lowerTableCheck(table, {
      name: 'probe',
      type: 'check',
      definition: 'CHECK (raw::timestamp IS NULL)',
    })!.expression
    expect(JSON.stringify(portableCheckAtoms(expression))).toContain('text-to-timestamp')
  })

  it('matches PGlite in Rust and both targets, preserving unknowns, errors, and lazy branches', async () => {
    const names = Object.keys(expressions)
    const group = prepareCheckRustGroup(
      names.map((name) => ({
        expression: lowerTableCheck(
          table,
          table.constraints.find((constraint) => constraint.name === name)!,
        )!.expression,
        identity: { schema: 'public', kind: 'table', owner: table.name, constraint: name },
      })),
    )
    for (const [index, check] of group.checks.entries())
      expect(check.kind, names[index]).toBe('supported')
    const fixtures: { name: string; row: Row; expected: Outcome }[] = []
    const oracle = async (raw: string | null, flag: boolean) => {
      const row: Row = { raw: input(raw), anchor: input(0n), flag: input(flag) }
      for (const [name, sql] of Object.entries(expressions)) {
        let expected: Outcome
        try {
          const result = (
            await pg.query<{ value: boolean | null }>(
              `SELECT (${sql}) AS value FROM (SELECT $1::text raw, TIMESTAMP '2000-01-01 00:00:00+00' anchor, $2::bool flag) candidate`,
              [raw, flag],
            )
          ).rows[0]!.value
          expected = outcome(result)
        } catch (error) {
          expected = {
            kind: 'Error',
            value: { state: Number.parseInt((error as { code: string }).code, 36) },
          }
        }
        fixtures.push({ name, row, expected })
      }
    }
    for (const [style, zone] of [
      ['MDY', 'UTC'],
      ['DMY', 'America/New_York'],
      ['YMD', 'Asia/Kathmandu'],
    ]) {
      await pg.exec(`SET DateStyle = 'ISO, ${style}'; SET TimeZone = '${zone}'`)
      for (const raw of supportedText) {
        await oracle(raw, false)
        await oracle(raw, true)
        if (raw !== null) {
          try {
            const hex = (
              await pg.query<{ binary: string }>(
                "SELECT encode(timestamp_send($1::timestamp), 'hex') AS binary",
                [raw],
              )
            ).rows[0]!.binary
            fixtures.push({
              name: 'equal',
              row: {
                raw: input(raw),
                anchor: input(Buffer.from(hex, 'hex').readBigInt64BE()),
                flag: input(false),
              },
              expected: { kind: 'True' },
            })
          } catch (error) {
            expect(['22007', '22008', '22009']).toContain((error as { code: string }).code)
          }
        }
      }
      for (const raw of unsupportedText) {
        if (style === 'MDY') await pg.query('SELECT $1::timestamp', [raw])
        for (const name of ['equal', 'greater', 'null_test', 'between', 'membership'])
          fixtures.push({
            name,
            row: { raw: input(raw), anchor: input(0n), flag: input(false) },
            expected: { kind: 'Unknown' },
          })
      }
    }
    for (const raw of [
      ...ordinalUnknownText,
      ...eraUnknownText,
      ...numericTailUnknownText,
      ...clockTailUnknownText,
      '42949692960101 000000Z',
      'not a timestamp',
      '2000-01-01 junk',
      'λ',
      '2000-01-01T00:00:00ZBC',
      '2000-01-01T00:00:00ZAD',
      'infinitybc',
    ])
      fixtures.push({
        name: 'null_test',
        row: { raw: input(raw), anchor: input(0n), flag: input(false) },
        // A word the grammar does not claim is looked up in the session's zone abbreviations; the
        // other spellings are parser gaps.
        expected: {
          kind: [
            'not a timestamp',
            '2000-01-01 junk',
            'infinitybc',
            '2000-01-01 12:00 BCZ',
          ].includes(raw)
            ? 'Unknown'
            : 'Unimplemented',
        },
      })
    const error: Input = { kind: 'Error', value: { state: Number.parseInt('22012', 36) } }
    for (const raw of [{ kind: 'Unknown' } as Input, { kind: 'Null' } as Input, error]) {
      const row: Row = { raw, anchor: input(0n), flag: input(false) }
      fixtures.push({
        name: 'equal',
        row,
        expected: raw.kind === 'Null' ? { kind: 'Null' } : (raw as Outcome),
      })
      fixtures.push({
        name: 'null_test',
        row,
        expected: raw.kind === 'Null' ? { kind: 'True' } : (raw as Outcome),
      })
      fixtures.push({
        name: 'lazy',
        row: { ...row, flag: input(true) },
        expected: { kind: 'True' },
      })
      fixtures.push({
        name: 'scalar_case',
        row: { ...row, flag: input(false) },
        expected: { kind: 'True' },
      })
    }
    fixtures.push({
      name: 'equal',
      row: { raw: error, anchor: { kind: 'Unknown' }, flag: input(false) },
      expected: error,
    })
    fixtures.push({
      name: 'equal',
      row: { raw: { kind: 'Unknown' }, anchor: { kind: 'Null' }, flag: input(false) },
      expected: { kind: 'Unknown' },
    })
    fixtures.push({
      name: 'regex_guard',
      row: { raw: input('skip'), anchor: input(0n), flag: input(false) },
      expected: { kind: 'True' },
    })
    const literals = prepareCheckRustGroup(
      [
        ['session_literal', "anchor = TIMESTAMP 'now'"],
        ['precision_cast', 'raw::timestamp(3) = anchor'],
        ['compact_literal', "anchor = TIMESTAMP '000101 000000Z'"],
      ].map(([name, sql]) => ({
        expression: lowerTableCheck(table, {
          name: name!,
          type: 'check',
          definition: `CHECK (${sql})`,
        })!.expression,
        identity: { schema: 'public', kind: 'table', owner: table.name, constraint: name! },
      })),
    )
    await mkdir(join(directory, 'literals'))
    await runCheckParity(
      join(directory, 'literals'),
      'timestamptextliterals',
      literals,
      ['session_literal', 'precision_cast', 'compact_literal'],
      ['session_literal', 'precision_cast', 'compact_literal'].map((name) => ({
        name,
        row: { anchor: input(0n), raw: input('2000-01-01 00:00:00.000001Z') },
        expected: { kind: name === 'session_literal' ? 'Unknown' : 'True' },
      })),
    )
    await runCheckParity(directory, 'timestamptext', group, names, fixtures)
  }, 300_000)

  it('checks real INSERTs through the generated Go and TypeScript public row APIs', async () => {
    await pg.exec(`CREATE TABLE timestamp_text_rows (
      raw text, anchor timestamp, skip bool,
      CONSTRAINT parsed_timestamp CHECK (CASE WHEN skip THEN true ELSE raw::timestamp >= anchor END)
    )`)
    const catalog = await snapshotCatalog(pg)
    const rows = catalog.tables.find((table) => table.name === 'timestamp_text_rows')!
    const root = join(directory, 'public-api')
    await mkdir(root)
    await writeFile(join(root, 'package.json'), '{"type":"module"}')
    const ts = renderTypescriptSchemaCheckArtifacts([rows], catalog.domains)
    await writeFile(join(root, 'checks.ts'), ts.checks)
    for (const artifact of checkTypescriptArtifacts(ts.rustFiles!)) {
      const path = join(root, 'checks-rust', artifact.path)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, artifact.content)
    }
    await run('node_modules/.bin/tsc', [
      '--strict',
      '--skipLibCheck',
      '--target',
      'es2022',
      '--module',
      'nodenext',
      '--moduleResolution',
      'nodenext',
      '--outDir',
      join(root, 'js'),
      join(root, 'checks.ts'),
    ])
    const runtime = await import(
      pathToFileURL(join(root, 'js/checks-rust/checkruntime/runtime.js')).href
    )
    const { evaluatePublicTimestampTextRowsChecks: evaluate } = await import(
      pathToFileURL(join(root, 'js/checks.js')).href
    )
    // The anchor the INSERTs write, as the public wall-clock reading PostgreSQL reports for it.
    const anchor = {
      localMicroseconds: BigInt(
        (
          await pg.query<{ micros: string }>(
            "SELECT (extract(epoch FROM TIMESTAMP '2000-01-01 00:00:00+00') * 1000000)::int8::text AS micros",
          )
        ).rows[0]!.micros,
      ),
    }
    const cases: GoCheckCase[] = []
    for (const [raw, skip, code, result] of [
      ['2000-01-01', false, null, { ok: true, value: true }],
      ['1999-12-31', false, '23514', { ok: true, value: false }],
      ['2000-01-01 00:00:00', false, null, { ok: true, value: true }],
      ['2000-01-01 00:00:00Z', false, null, { ok: true, value: true }],
      ['1999-12-31 23:00:00-01', false, '23514', { ok: true, value: false }],
      ['2000-01-01 01:00:00+01', false, null, { ok: true, value: true }],
      ['2000-01-01 00:00:00.000001Z', false, null, { ok: true, value: true }],
      ['1999-12-31 23:59:59Z', false, '23514', { ok: true, value: false }],
      ['1999-12-31 23:59:59.999999Z', false, '23514', { ok: true, value: false }],
      [
        '1900-02-29 00:00:00Z',
        false,
        '22008',
        { ok: false, error: expect.objectContaining({ kind: 'sql', code: '22008' }) },
      ],
      [
        '',
        false,
        '22007',
        { ok: false, error: expect.objectContaining({ kind: 'sql', code: '22007' }) },
      ],
      [
        '2000-01-01 00:00:00+16',
        false,
        '22009',
        { ok: false, error: expect.objectContaining({ kind: 'sql', code: '22009' }) },
      ],
      ['2000-01-01 00:00:00.0000005Z', false, null, { ok: true, value: true }],
      [null, false, null, { ok: true, value: null }],
      ['1900-02-29 00:00:00Z', true, null, { ok: true, value: true }],
      ['2000.001T000000Z', false, null, { ok: true, value: true }],
      ['1999 365 23:59:59Z', false, '23514', { ok: true, value: false }],
      [
        '2000-01 12:00',
        false,
        '22007',
        { ok: false, error: expect.objectContaining({ kind: 'sql', code: '22007' }) },
      ],
      [
        '0000-366 000000+16',
        false,
        '22009',
        { ok: false, error: expect.objectContaining({ kind: 'sql', code: '22009' }) },
      ],
      ['2000-01-01 00:00:00 America/New_York', false, null, { ok: true, value: true }],
      [
        '2000-01-01 00:00:00 utc',
        false,
        null,
        { ok: false, error: expect.objectContaining({ kind: 'database' }) },
      ],
      // Shapes the temporal field rules decide, against real INSERTs.
      ['2000-01-01 12:00.5', false, null, { ok: true, value: true }],
      ['1999-12-31 23:59:59.', false, '23514', { ok: true, value: false }],
      ['BC 20000102', false, '23514', { ok: true, value: false }],
      [
        '2000-01-01 00:00 UTC e2',
        false,
        '22007',
        { ok: false, error: expect.objectContaining({ kind: 'sql', code: '22007' }) },
      ],
      ['2000-01-01 00:00:00+00005', false, null, { ok: true, value: true }],
      ['J2451545Tue', false, null, { ok: true, value: true }],
      ['12:00 20000102', false, null, { ok: true, value: true }],
      [
        '2000-01-01 25:00 today',
        false,
        '22008',
        { ok: false, error: expect.objectContaining({ kind: 'sql', code: '22008' }) },
      ],
      [
        '2000-01-01 1230 allballs',
        false,
        '22007',
        { ok: false, error: expect.objectContaining({ kind: 'sql', code: '22007' }) },
      ],
      ['2000-01-01 12:00 13:00', true, null, { ok: true, value: true }],
      ['2000-01-01 at 12:00', false, null, { ok: true, value: true }],
      [
        '2000-01-01 12:00 BC AD',
        false,
        '22007',
        { ok: false, error: expect.objectContaining({ kind: 'sql', code: '22007' }) },
      ],
    ] as const) {
      await pg.exec('BEGIN')
      try {
        await pg.query(
          "INSERT INTO timestamp_text_rows VALUES ($1, TIMESTAMP '2000-01-01 00:00:00+00', $2)",
          [raw, skip],
        )
        expect(code).toBeNull()
      } catch (error) {
        expect((error as { code: string }).code).toBe(code)
      } finally {
        await pg.exec('ROLLBACK')
      }
      const wrapped = { raw, anchor, skip }
      expect(evaluate(wrapped)[0].result, String(raw)).toEqual(result)
      cases.push({
        name: `${raw ?? 'NULL'}:${skip}`,
        table: rows,
        row: { raw, anchor: 0n, skip },
        timestampColumns: ['anchor'],
        results: [{ constraint: 'parsed_timestamp', result }],
      })
    }
    expect(evaluate({ anchor, skip: false })[0].result).toEqual({
      ok: false,
      error: expect.objectContaining({ kind: 'database' }),
    })
    expect(runtime.timestampFromText(runtime.makeTextValue('2000-01-01 00:00:00Z'))).toEqual({
      kind: 'Value',
      value: 0n,
    })
    const goRoot = join(root, 'go')
    await mkdir(goRoot)
    const generated = renderGoSchemaArtifacts(
      catalog,
      parseConfigString(
        'schema: schema.sql\nsql:\n  codegen:\n    go:\n      schema: { outDir: schema }\n',
      ),
      {},
      join(goRoot, 'schema'),
      'timestamptextrows/schema',
    )
    expect(generated.diagnostics).toEqual([])
    for (const artifact of generated.artifacts) {
      await mkdir(dirname(artifact.path), { recursive: true })
      await writeFile(artifact.path, artifact.content)
    }
    await writeFile(
      join(goRoot, 'go.mod'),
      'module timestamptextrows\n\ngo 1.25\n\nrequire github.com/jackc/pgx/v5 v5.10.0\n',
    )
    await writeFile(
      join(goRoot, 'go.sum'),
      await readFile('tests/fixtures/codegen/project/go.sum', 'utf8'),
    )
    await writeFile(
      join(goRoot, 'schema/public/checks_test.go'),
      renderGoCheckTests('public', cases, {
        values: 'timestamptextrows/pgsid',
        dateRuntime: 'timestamptextrows/schema/public/checkrust/checkruntime',
      }),
    )
    await run('go', ['test', '-mod=mod', './...'], {
      cwd: goRoot,
      env: process.env,
    }).catch((error: { stdout: string; stderr: string }) => {
      throw new Error(error.stdout + error.stderr, { cause: error })
    })
  }, 300_000)
})
