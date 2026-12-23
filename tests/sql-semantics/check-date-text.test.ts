import {
  dateHandledText as supportedText,
  dateDeferredText as unsupportedText,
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
  equal: 'raw::date = anchor',
  greater: 'raw::pg_catalog.date > anchor',
  null_test: 'raw::date IS NULL',
  between: "raw::date BETWEEN DATE '1999-12-31' AND DATE '2000-02-29'",
  membership: "raw::date IN (DATE '2000-01-01', DATE 'infinity', NULL)",
  lazy: 'CASE WHEN flag THEN true ELSE raw::date = anchor END',
  scalar_case: "(CASE WHEN flag THEN raw::date ELSE DATE '2000-01-01' END) = anchor",
  text_case: "(CASE WHEN flag THEN raw ELSE '2000-01-01' END)::date = anchor",
  literal: "anchor = ' 2000-1-1 ad '::date",
  typed_text_literal: "anchor = ('2000-01-01'::text)::date",
  bc_literal: "anchor >= DATE '4714-11-24 bc'",
  infinity_literal: "anchor < DATE '+INFINITY'",
  julian_literal: "anchor = DATE 'JD2451545 BC'",
}
const input = (value: string | number | boolean | null): Input =>
  value === null ? { kind: 'Null' } : { kind: 'Value', value }
const outcome = (value: boolean | null): Outcome => ({
  kind: value === null ? 'Null' : value ? 'True' : 'False',
})
const run = promisify(execFile)

// The session's date order, the platform's atoi past int's range and what the session's
// abbreviation table makes of a word decide these; the rest read as the server reads them.
const undecidedText = [
  '00-001',
  '7-001',
  '2000-01-01 12:00 BCZ',
  '0 01 12:00',
  '42949692960101',
  '2000-01-01 junk',
  'J2451545 junk',
]

describe('Rust text-to-date CHECK casts', () => {
  let pg: PGlite
  let directory: string
  let table: TableInfo
  beforeAll(async () => {
    pg = await PGlite.create()
    directory = await mkdtemp(join(tmpdir(), 'pgsid-check-date-text-'))
    await pg.exec(`CREATE TABLE date_text_checks (
      raw text, anchor date, flag bool,
      ${Object.entries(expressions)
        .map(([name, sql]) => `CONSTRAINT "${name}" CHECK (${sql})`)
        .join(',')}
    )`)
    table = (await snapshotCatalog(pg)).tables.find((table) => table.name === 'date_text_checks')!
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
    const cast = prepare('raw::date = anchor')
    expect(cast.checks[0]!.kind).toBe('supported')
    expect(cast.evaluatorSource).toContain('date_from_text_zone(input_raw.clone(),')
    expect(prepare("anchor = DATE '2000-01-01'").evaluatorSource).toContain(
      'date_from_constant_text(',
    )
    expect(prepare('raw::date IS NULL').checks[0]!.kind).toBe('supported')
    expect(prepare('flag::date IS NULL').evaluatorSource).not.toContain('date_from_text(')
    const expression = lowerTableCheck(table, {
      name: 'probe',
      type: 'check',
      definition: 'CHECK (raw::date IS NULL)',
    })!.expression
    expect(JSON.stringify(portableCheckAtoms(expression))).toContain('text-to-date')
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
    const byTableCast = castTableDecides(pg, 'date')
    const byTable = async (raw: string | null) =>
      raw !== null && (zoneFileText.includes(raw) || (await byTableCast(raw)))
    const reads = (name: string, flag: boolean) =>
      name === 'lazy'
        ? !flag
        : name === 'scalar_case' || name === 'text_case'
          ? flag
          : !name.endsWith('literal')
    const oracle = async (raw: string | null, flag: boolean) => {
      const row: Row = { raw: input(raw), anchor: input(0), flag: input(flag) }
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
              `SELECT (${sql}) AS value FROM (SELECT $1::text raw, DATE '2000-01-01' anchor, $2::bool flag) candidate`,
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
      'not a date',
      'λ',
      'epochbc',
      'epochad',
      'infinitybc',
      'J+1',
    ].filter((raw) => !undecidedText.includes(raw))
    for (const style of ['MDY', 'DMY', 'YMD']) {
      await pg.exec(`SET DateStyle = 'ISO, ${style}'`)
      for (const raw of supportedText) {
        await oracle(raw, false)
        await oracle(raw, true)
        if (raw !== null) {
          try {
            const hex = (
              await pg.query<{ binary: string }>(
                "SELECT encode(date_send($1::date), 'hex') AS binary",
                [raw],
              )
            ).rows[0]!.binary
            fixtures.push({
              name: 'equal',
              row: {
                raw: input(raw),
                anchor: input(Buffer.from(hex, 'hex').readInt32BE()),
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
        if (style === 'MDY') await pg.query('SELECT $1::date', [raw])
        for (const name of ['equal', 'greater', 'null_test', 'between', 'membership'])
          fixtures.push({
            name,
            row: { raw: input(raw), anchor: input(0), flag: input(false) },
            expected: { kind: 'Unknown' },
          })
      }
    }
    for (const raw of undecidedText)
      fixtures.push({
        name: 'null_test',
        row: { raw: input(raw), anchor: input(0), flag: input(false) },
        expected: { kind: 'Unknown' },
      })
    const error: Input = { kind: 'Error', value: { state: Number.parseInt('22012', 36) } }
    for (const raw of [{ kind: 'Unknown' } as Input, { kind: 'Null' } as Input, error]) {
      const row: Row = { raw, anchor: input(0), flag: input(false) }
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
    const unknowns = prepare("anchor = DATE 'today'")
    await mkdir(join(directory, 'literals'))
    await runCheckParity(
      join(directory, 'literals'),
      'datetextliterals',
      unknowns,
      ['probe'],
      [{ name: 'probe', row: { anchor: input(0) }, expected: { kind: 'Unknown' } }],
    )
    await runCheckParity(directory, 'datetext', group, names, fixtures)
  }, 900_000)

  it('decides where the session settings are declared what they leave open where they are not', async () => {
    await checkDeclaredTemporalInput(pg, directory, 'date', undecidedText, {
      '42949692960101': platformAtoi,
      '2000-01-01 12:00 BCZ': zoneFiles,
      '2000-01-01 junk': zoneFiles,
      'J2451545 junk': zoneFiles,
    })
  }, 240_000)

  it('checks real INSERTs through the generated Go and TypeScript public row APIs', async () => {
    await pg.exec(`CREATE TABLE date_text_rows (
      raw text, anchor date, skip bool,
      CONSTRAINT parsed_date CHECK (CASE WHEN skip THEN true ELSE raw::date >= anchor END)
    )`)
    const catalog = await snapshotCatalog(pg)
    const rows = catalog.tables.find((table) => table.name === 'date_text_rows')!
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
    const { evaluatePublicDateTextRowsChecks: evaluate } = evaluating(
      await import(pathToFileURL(join(root, 'js/checks.js')).href),
    )
    const anchor = (await publicValueConstructors()).date('2000-01-01')
    const cases: GoCheckCase[] = []
    const byTableCast = castTableDecides(pg, 'date')
    const byTable = async (raw: string | null) =>
      raw !== null && (zoneFileText.includes(raw) || (await byTableCast(raw)))
    for (const [raw, skip, code, stated] of [
      ['2000-01-01', false, null, { ok: true, value: true }],
      ['1999-12-31', false, '23514', { ok: true, value: false }],
      ['J2451545', false, null, { ok: true, value: true }],
      ['julian 2451544', false, '23514', { ok: true, value: false }],
      [
        'J2147483494',
        false,
        '22008',
        { ok: false, error: expect.objectContaining({ kind: 'sql', code: '22008' }) },
      ],
      [
        'J',
        false,
        '22007',
        { ok: false, error: expect.objectContaining({ kind: 'sql', code: '22007' }) },
      ],
      ['J2147483648', true, null, { ok: true, value: true }],
      [
        '1900-02-29',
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
      [null, false, null, { ok: true, value: null }],
      ['1900-02-29', true, null, { ok: true, value: true }],
      ['2000-001', false, null, { ok: true, value: true }],
      ['1999.365', false, '23514', { ok: true, value: false }],
      ['4801-001 BC', false, '23514', { ok: true, value: false }],
      [
        '2000-01',
        false,
        '22007',
        { ok: false, error: expect.objectContaining({ kind: 'sql', code: '22007' }) },
      ],
      ['2000-01', true, null, { ok: true, value: true }],
      ['2000-01-01 23:59:59.999999-15', false, null, { ok: true, value: true }],
      ['20000101 999999', false, null, { ok: true, value: true }],
      ['1999-12-31 24:00:00', false, '23514', { ok: true, value: false }],
      [
        '2000-01-01 25:00',
        false,
        '22008',
        { ok: false, error: expect.objectContaining({ kind: 'sql', code: '22008' }) },
      ],
      [
        '2000-13-01 00:00+16',
        false,
        '22009',
        { ok: false, error: expect.objectContaining({ kind: 'sql', code: '22009' }) },
      ],
      ['today', false, null, { ok: false, error: expect.objectContaining({ kind: 'database' }) }],
      // Shapes the temporal field rules decide, against real INSERTs.
      ['2000-01-01 e2', false, null, { ok: true, value: true }],
      [
        '2000-01-01 00:00+05 America/New_York',
        false,
        '22007',
        { ok: false, error: expect.objectContaining({ kind: 'sql', code: '22007' }) },
      ],
      ['BC 20000102', false, '23514', { ok: true, value: false }],
      [
        '2000-',
        false,
        '22007',
        { ok: false, error: expect.objectContaining({ kind: 'sql', code: '22007' }) },
      ],
      [
        '2000-01-01 today',
        false,
        '22007',
        { ok: false, error: expect.objectContaining({ kind: 'sql', code: '22007' }) },
      ],
      ['2000-01-01_', false, null, { ok: true, value: true }],
      ['2000-01-02 12:00.5', false, null, { ok: true, value: true }],
      [
        '12:00 2000-01-01',
        false,
        '22007',
        { ok: false, error: expect.objectContaining({ kind: 'sql', code: '22007' }) },
      ],
      ['+05 2000-01-02', false, null, { ok: true, value: true }],
      [
        '2000-02-30 today',
        false,
        '22007',
        { ok: false, error: expect.objectContaining({ kind: 'sql', code: '22007' }) },
      ],
      ['2000-01-01.', true, null, { ok: true, value: true }],
      [
        '12:00 today',
        false,
        null,
        { ok: false, error: expect.objectContaining({ kind: 'database' }) },
      ],
      [
        '2000-01-01 12:00:00:00',
        false,
        '22007',
        { ok: false, error: expect.objectContaining({ kind: 'sql', code: '22007' }) },
      ],
      [
        'Feb 30 2000 today',
        false,
        '22007',
        { ok: false, error: expect.objectContaining({ kind: 'sql', code: '22007' }) },
      ],
    ] as const) {
      await pg.exec('BEGIN')
      try {
        await pg.query("INSERT INTO date_text_rows VALUES ($1, DATE '2000-01-01', $2)", [raw, skip])
        expect(code).toBeNull()
      } catch (error) {
        expect((error as { code: string }).code).toBe(code)
      } finally {
        await pg.exec('ROLLBACK')
      }
      // No setting is declared here, so a word that may be an abbreviation leaves the row open.
      const result: GoCheckCase['results'][number]['result'] =
        !skip && (await byTable(raw))
          ? { ok: false, error: expect.objectContaining({ kind: 'database' }) }
          : stated
      const wrapped = { raw, anchor, skip }
      expect(evaluate(wrapped)[0].result).toEqual(result)
      cases.push({
        name: `${raw ?? 'NULL'}:${skip}`,
        table: rows,
        row: { raw, anchor: 0, skip },
        results: [{ constraint: 'parsed_date', result }],
      })
    }
    expect(evaluate({ anchor, skip: false })[0].result).toEqual({
      ok: false,
      error: expect.objectContaining({ kind: 'database' }),
    })
    expect(
      operations.dateFromTextZone(runtime.makeTextValue('2000-01-01'), 0, '', false, false),
    ).toEqual({
      kind: 'Value',
      value: 0,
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
      'datetextrows/schema',
    )
    expect(generated.diagnostics).toEqual([])
    for (const artifact of generated.artifacts) {
      await mkdir(dirname(artifact.path), { recursive: true })
      await writeFile(artifact.path, artifact.content)
    }
    await writeGoModule(goRoot, 'datetextrows')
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
