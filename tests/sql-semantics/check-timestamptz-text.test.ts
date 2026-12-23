import {
  timestamptzHandledText as supportedText,
  timestamptzDeferredText as unsupportedText,
  timestamptzAbbreviationText,
  ordinalUnknownText,
  eraUnknownText,
  numericTailUnknownText,
  clockTailUnknownText,
  zoneFileText,
} from './check-temporal-input-forms.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  checkDeclaredTemporalInput,
  platformAtoi,
  castTableDecides,
  zoneFiles,
} from './check-declared-temporal-input.js'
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
import { renderTypescriptSchemaCheckArtifacts } from '../support/declared-settings.js'
import { checkTypescriptArtifacts } from '../../src/codegen/shared/check-rust-transpile.js'
import { renderGoSchemaArtifacts } from '../support/declared-settings.js'
import { parseConfigString } from '../../src/config/loader.js'
import { renderGoCheckTests, type GoCheckCase } from './check-codegen.js'
import {
  runCheckParity,
  type Input,
  type Outcome,
  type Row,
} from '../../tools/check-rust/parity.js'
import { evaluating } from './check-evaluations.js'
import { publicValueConstructors } from './public-value-constructors.js'
import { writeGoModule } from '../support/go-module.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'

const expressions = {
  equal: 'raw::timestamptz = anchor',
  greater: 'raw::pg_catalog.timestamptz > anchor',
  null_test: 'raw::timestamptz IS NULL',
  between:
    "raw::timestamptz BETWEEN TIMESTAMPTZ '1999-12-31 23:59:59+00' AND TIMESTAMPTZ '2000-02-29 00:00:00+00'",
  membership:
    "raw::timestamptz IN (TIMESTAMPTZ '2000-01-01 00:00:00+00', TIMESTAMPTZ 'infinity', NULL)",
  lazy: 'CASE WHEN flag THEN true ELSE raw::timestamptz = anchor END',
  regex_guard: `CASE WHEN (raw COLLATE "C") ~ '^skip$' THEN true ELSE raw::timestamptz = anchor END`,
  scalar_case:
    "(CASE WHEN flag THEN raw::timestamptz ELSE TIMESTAMPTZ '2000-01-01 00:00:00+00' END) = anchor",
  text_case: "(CASE WHEN flag THEN raw ELSE '2000-01-01 00:00:00+00' END)::timestamptz = anchor",
  literal: "anchor = ' 2000-1-1 00:00:00+00 ad '::timestamptz",
  typed_text_literal: "anchor = ('2000-01-01 00:00:00+00'::text)::timestamptz",
  bc_literal: "anchor >= TIMESTAMPTZ '4714-11-24 00:00:00+00 bc'",
  infinity_literal: "anchor < TIMESTAMPTZ '+INFINITY'",
}
const input = (value: string | bigint | boolean | null): Input =>
  value === null ? { kind: 'Null' } : { kind: 'Value', value }
const outcome = (value: boolean | null): Outcome => ({
  kind: value === null ? 'Null' : value ? 'True' : 'False',
})
const run = promisify(execFile)

// The session's date order, the platform's atoi past int's range and what the session's zone
// and abbreviation table make of a word decide these; the rest read as the server reads them.
const undecidedText = [
  ...timestamptzAbbreviationText,
  '00-001',
  '7-001',
  '2000-01-01-BC',
  '2000-01-01 12:00 BCZ',
  '0 01 12:00',
  '2000 /01/01',
  '42949692960101 000000Z',
  '2000-01-01 junk',
  '2000-01-01T00:00:00ZBC',
  '2000-01-01T00:00:00ZAD',
]

describe('Rust text-to-timestamptz CHECK casts', () => {
  let pg: PGlite
  let directory: string
  let table: TableInfo
  beforeAll(async () => {
    pg = await PGlite.create()
    directory = await mkdtemp(join(tmpdir(), 'pgsid-check-timestamptz-text-'))
    await pg.exec(`CREATE TABLE timestamptz_text_checks (
      raw text, anchor timestamptz, flag bool,
      ${Object.entries(expressions)
        .map(([name, sql]) => `CONSTRAINT "${name}" CHECK (${sql})`)
        .join(',')}
    )`)
    table = (await snapshotCatalog(pg)).tables.find(
      (table) => table.name === 'timestamptz_text_checks',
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
    const cast = prepare('raw::timestamptz = anchor')
    expect(cast.checks[0]!.kind).toBe('supported')
    expect(cast.evaluatorSource).toContain('timestamptz_from_text_context(input_raw.clone(),')
    expect(prepare("anchor = TIMESTAMPTZ '2000-01-01 00:00:00+00'").evaluatorSource).toContain(
      'timestamptz_from_constant_text(',
    )
    expect(prepare('raw::timestamptz IS NULL').checks[0]!.kind).toBe('supported')
    expect(prepare('flag::timestamptz IS NULL').evaluatorSource).not.toContain(
      'timestamptz_from_text',
    )
    const expression = lowerTableCheck(table, {
      name: 'probe',
      type: 'check',
      definition: 'CHECK (raw::timestamptz IS NULL)',
    })!.expression
    expect(JSON.stringify(portableCheckAtoms(expression))).toContain('text-to-timestamptz')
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
    // Without the session's zone and abbreviation table declared, a word of the text may be an
    // abbreviation, which the checks that read the text then leave open.
    const byTableCast = castTableDecides(pg, 'timestamptz')
    const byTable = async (raw: string | null) =>
      raw !== null && (zoneFileText.includes(raw) || (await byTableCast(raw)))
    const reads = (name: string, flag: boolean) =>
      name === 'lazy'
        ? !flag
        : name === 'scalar_case' || name === 'text_case'
          ? flag
          : !name.endsWith('literal')
    const oracle = async (raw: string | null, flag: boolean) => {
      const row: Row = { raw: input(raw), anchor: input(0n), flag: input(flag) }
      const open = await byTable(raw)
      for (const [name, sql] of Object.entries(expressions)) {
        let expected: Outcome
        if (open && reads(name, flag)) {
          fixtures.push({ name, row, expected: { kind: 'Unknown' } })
          continue
        }
        try {
          const result = (
            await pg.query<{ value: boolean | null }>(
              `SELECT (${sql}) AS value FROM (SELECT $1::text raw, TIMESTAMPTZ '2000-01-01 00:00:00+00' anchor, $2::bool flag) candidate`,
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
    const settledText = [
      ...ordinalUnknownText,
      ...eraUnknownText,
      ...numericTailUnknownText,
      ...clockTailUnknownText,
      'not a timestamp',
      'λ',
      'infinitybc',
    ].filter((raw) => !undecidedText.includes(raw))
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
                "SELECT encode(timestamptz_send($1::timestamptz), 'hex') AS binary",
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
              expected: (await byTable(raw)) ? { kind: 'Unknown' } : { kind: 'True' },
            })
          } catch (error) {
            expect(['22007', '22008', '22009']).toContain((error as { code: string }).code)
          }
        }
      }
      for (const raw of settledText) {
        await oracle(raw, false)
        await oracle(raw, true)
      }
      for (const raw of unsupportedText) {
        if (style === 'MDY') await pg.query('SELECT $1::timestamptz', [raw])
        for (const name of ['equal', 'greater', 'null_test', 'between', 'membership'])
          fixtures.push({
            name,
            row: { raw: input(raw), anchor: input(0n), flag: input(false) },
            expected: { kind: 'Unknown' },
          })
      }
    }
    for (const raw of undecidedText)
      fixtures.push({
        name: 'null_test',
        row: { raw: input(raw), anchor: input(0n), flag: input(false) },
        expected: { kind: 'Unknown' },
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
        ['session_literal', "anchor = TIMESTAMPTZ 'now'"],
        ['precision_cast', 'raw::timestamptz(3) = anchor'],
        ['compact_literal', "anchor = TIMESTAMPTZ '000101 000000+00'"],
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
      'timestamptztextliterals',
      literals,
      ['session_literal', 'precision_cast', 'compact_literal'],
      ['session_literal', 'precision_cast', 'compact_literal'].map((name) => ({
        name,
        row: { anchor: input(0n), raw: input('2000-01-01 00:00:00.000001+00') },
        expected: { kind: name === 'session_literal' ? 'Unknown' : 'True' },
      })),
    )
    await runCheckParity(directory, 'timestamptztext', group, names, fixtures)
  }, 900_000)

  it('decides where the session settings are declared what they leave open where they are not', async () => {
    // With the text above, the zone abbreviations the other cases here spell as offsets.
    const abbreviated = [
      '000101 000000Z',
      '1900-02-29 00:00:00Z',
      '2000-001 00:00:00Z',
      '1999/365 235959.999999Z',
      '1999-12-31 23:59:59Z',
      '1999-12-31 23:59:59.999999Z',
      '2000-01-01 00:00:00.000001Z',
      '2000-01-01 00:00:00.0000005Z',
    ]
    const texts = [...new Set([...undecidedText, ...abbreviated])]
    await checkDeclaredTemporalInput(pg, directory, 'timestamptz', texts, {
      '42949692960101 000000Z': platformAtoi,
      '2000-01-01 12:00 BCZ': zoneFiles,
      '2000-01-01 junk': zoneFiles,
      '2000-01-01T00:00:00ZBC': zoneFiles,
      '2000-01-01T00:00:00ZAD': zoneFiles,
    })
  }, 240_000)

  it('checks real INSERTs through the generated Go and TypeScript public row APIs', async () => {
    await pg.exec(`CREATE TABLE timestamptz_text_rows (
      raw text, anchor timestamptz, skip bool,
      CONSTRAINT parsed_timestamp CHECK (CASE WHEN skip THEN true ELSE raw::timestamptz >= anchor END)
    )`)
    const catalog = await snapshotCatalog(pg)
    const rows = catalog.tables.find((table) => table.name === 'timestamptz_text_rows')!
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
    const runtime = await import(typescriptRuntimeModule('evaluator/checkruntime/runtime'))
    const operations = await import(typescriptRuntimeModule('evaluator/pg_catalog/operations'))
    const { evaluatePublicTimestamptzTextRowsChecks: evaluate } = evaluating(
      await import(pathToFileURL(join(root, 'js/checks.js')).href),
    )
    // The anchor the INSERTs write, as the public instant PostgreSQL reports for it.
    const anchor = (await publicValueConstructors()).timestamptz(
      BigInt(
        (
          await pg.query<{ micros: string }>(
            "SELECT (extract(epoch FROM TIMESTAMPTZ '2000-01-01 00:00:00+00') * 1000000)::int8::text AS micros",
          )
        ).rows[0]!.micros,
      ),
    )
    const cases: GoCheckCase[] = []
    const byTableRowCast = castTableDecides(pg, 'timestamptz')
    const byTableRow = async (raw: string | null) =>
      raw !== null && (zoneFileText.includes(raw) || (await byTableRowCast(raw)))
    for (const [raw, skip, code, stated] of [
      ['2000-01-01 00:00:00+00', false, null, { ok: true, value: true }],
      ['2000-01-01 01:00:00+01', false, null, { ok: true, value: true }],
      ['2000-01-01 00:00:00.000001+00', false, null, { ok: true, value: true }],
      ['1999-12-31 23:59:59+00', false, '23514', { ok: true, value: false }],
      ['1999-12-31 23:59:59.999999+00', false, '23514', { ok: true, value: false }],
      [
        '1900-02-29 00:00:00+00',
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
      ['2000-01-01 00:00:00.0000005+00', false, null, { ok: true, value: true }],
      [null, false, null, { ok: true, value: null }],
      ['1900-02-29 00:00:00+00', true, null, { ok: true, value: true }],
      ['2000-001 00:00:00+00', false, null, { ok: true, value: true }],
      ['1999/365 235959.999999+00', false, '23514', { ok: true, value: false }],
      [
        '2000-367 000000+16',
        false,
        '22007',
        { ok: false, error: expect.objectContaining({ kind: 'sql', code: '22007' }) },
      ],
      [
        '2000-002',
        false,
        null,
        { ok: false, error: expect.objectContaining({ kind: 'database' }) },
      ],
      ['2000-01-02+05', false, null, { ok: true, value: true }],
      ['1999-12-31+05', false, '23514', { ok: true, value: false }],
      ['2000-01-01 00:00:00 America/New_York', false, null, { ok: true, value: true }],
      // Shapes the temporal field rules decide, against real INSERTs.
      ['2000-01-01 00:00:00+00005', false, '23514', { ok: true, value: false }],
      ['+05 2000-01-01 06:00', false, null, { ok: true, value: true }],
      ['BC 20000102 00:00+00', false, '23514', { ok: true, value: false }],
      [
        '2000-01-01 12:00 now',
        false,
        '22007',
        { ok: false, error: expect.objectContaining({ kind: 'sql', code: '22007' }) },
      ],
      ['2000-01-01 00:00:00 -0015:59:59', false, null, { ok: true, value: true }],
    ] as const) {
      await pg.exec('BEGIN')
      try {
        await pg.query(
          "INSERT INTO timestamptz_text_rows VALUES ($1, TIMESTAMPTZ '2000-01-01 00:00:00+00', $2)",
          [raw, skip],
        )
        expect(code).toBeNull()
      } catch (error) {
        expect((error as { code: string }).code).toBe(code)
      } finally {
        await pg.exec('ROLLBACK')
      }
      // No setting is declared here, so a word that may be an abbreviation leaves the row open.
      const result: GoCheckCase['results'][number]['result'] =
        !skip && (await byTableRow(raw))
          ? { ok: false, error: expect.objectContaining({ kind: 'database' }) }
          : stated
      const wrapped = { raw, anchor, skip }
      expect(evaluate(wrapped)[0].result, String(raw)).toEqual(result)
      cases.push({
        name: `${raw ?? 'NULL'}:${skip}`,
        table: rows,
        row: { raw, anchor: 0n, skip },
        timestamptzColumns: ['anchor'],
        results: [{ constraint: 'parsed_timestamp', result }],
      })
    }
    expect(evaluate({ anchor, skip: false })[0].result).toEqual({
      ok: false,
      error: expect.objectContaining({ kind: 'database' }),
    })
    expect(
      operations.timestamptzFromTextZone(
        runtime.makeTextValue('2000-01-01 00:00:00+00'),
        0,
        false,
        false,
      ),
    ).toEqual({
      kind: 'Value',
      value: 0n,
    })
    const goRoot = join(root, 'go')
    await mkdir(goRoot)
    const generated = renderGoSchemaArtifacts(
      catalog,
      parseConfigString(
        'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    go:\n      schema: { outDir: schema }\n',
      ),
      {},
      join(goRoot, 'schema'),
      'timestamptztextrows/schema',
    )
    expect(generated.diagnostics).toEqual([])
    for (const artifact of generated.artifacts) {
      await mkdir(dirname(artifact.path), { recursive: true })
      await writeFile(artifact.path, artifact.content)
    }
    await writeGoModule(goRoot, 'timestamptztextrows')
    await writeFile(
      join(goRoot, 'go.sum'),
      await readFile('tests/fixtures/codegen/project/go.sum', 'utf8'),
    )
    await writeFile(
      join(goRoot, 'schema/public/checks_test.go'),
      renderGoCheckTests('public', cases, {
        values: 'github.com/racinette/pgsid/go',
        dateRuntime: 'github.com/racinette/pgsid/go/checkruntime',
      }),
    )
    await run('go', ['test', '-mod=mod', './...'], {
      cwd: goRoot,
      env: process.env,
    }).catch((error: { stdout: string; stderr: string }) => {
      throw new Error(error.stdout + error.stderr, { cause: error })
    })
  }, 900_000)
})
