import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { expectUndecidedOrRejected } from './check-public-inputs.js'
import { PGlite } from '@electric-sql/pglite'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { parseConfigString } from '../../src/config/loader.js'
import { lowerTableCheck } from '../../src/sql-semantics/catalog-checks.js'
import { planCheckInputs } from '../../src/codegen/shared/check-inputs.js'
import { parseSql } from '../../src/ast.js'
import { emitCheckRustEvaluator } from '../../src/codegen/shared/check-rust-evaluator.js'
import { assembleCheckRust } from '../../src/codegen/shared/check-rust-source.js'
import { renderGoSchemaArtifacts } from '../support/declared-settings.js'
import { renderTypescriptSchemaCheckArtifacts } from '../support/declared-settings.js'
import { checkTypescriptArtifacts } from '../../src/codegen/shared/check-rust-transpile.js'
import { renderGoCheckTests, type GoCheckCase } from './check-codegen.js'
import { writeCheckRustSources } from '../../tools/check-rust/sources.js'
import { internalCheckRows, type InternalCheckRows } from '../support/check-entries.js'
import { publicValueConstructors, type PublicNumeric } from './public-value-constructors.js'
import { evaluating } from './check-evaluations.js'
import { writeGoModule } from '../support/go-module.js'
import { arraysOf } from '../support/typescript-arrays.js'

const run = promisify(execFile)
const portableItems = (value: unknown) =>
  Array.isArray(value)
    ? {
        kind: 'Value',
        value: {
          elementType: 'pg_catalog.int4',
          elementKind: 2,
          dimensions: value.length ? [{ lower: 1, length: value.length }] : [],
          elements: value.map((value: number | null) =>
            value === null ? { kind: 'Null' } : { kind: 'Int4', value },
          ),
        },
      }
    : value
const publicResult = (outcome: unknown) => {
  const { kind, value } = outcome as { kind: string; value?: { state: number } }
  if (kind === 'True' || kind === 'False' || kind === 'Null')
    return { ok: true, value: kind === 'Null' ? null : kind === 'True' }
  if (kind === 'Unknown') return { ok: false, error: expect.objectContaining({ kind: 'database' }) }
  if (kind === 'Unimplemented')
    return { ok: false, error: expect.objectContaining({ kind: 'unsupported' }) }
  return {
    ok: false,
    error: expect.objectContaining({
      kind: 'sql',
      code: value!.state.toString(36).toUpperCase().padStart(5, '0'),
    }),
  }
}
const fields = [
  { name: 'amount', type: 'numeric', literal: '12.50' },
  { name: 'day', type: 'date', literal: "'2026-01-02'" },
  { name: 'instant', type: 'timestamptz', literal: "'2026-01-02 03:04+00'" },
  { name: 'local_time', type: 'timestamp', literal: "'2026-01-02 03:04'" },
  { name: 'duration', type: 'interval', literal: "'1 hour'" },
  { name: 'clock', type: 'time', literal: "'12:00'" },
  { name: 'zoned_clock', type: 'timetz', literal: "'12:00+02'" },
  { name: 'domain_duration', type: 'public.nested_null_duration', literal: "'1 hour'" },
  { name: 'domain_clock', type: 'public.nested_null_clock', literal: "'12:00+02'" },
  { name: 'state', type: 'public.null_state', literal: "'ready'" },
  { name: 'identifier', type: 'uuid', literal: "'00000000-0000-0000-0000-000000000001'" },
  { name: 'items', type: 'int4[]', literal: 'ARRAY[1,2]' },
  { name: 'price', type: 'public.null_price', literal: '1.25' },
  { name: 'nested_price', type: 'public.nested_null_price', literal: '2.50' },
  { name: 'small', type: 'int2', literal: '0' },
  { name: 'floating', type: 'float8', literal: '0.0' },
  { name: 'label', type: 'varchar(8)', literal: "''" },
  { name: 'amount_nullness', type: 'boolean', literal: 'false' },
]

describe('CHECK input nullness', () => {
  let pg: PGlite
  let directory: string
  let cases: GoCheckCase[]
  let evaluate: (row: object) => GoCheckCase['results']
  let internal: InternalCheckRows
  let runtime: Record<string, (...inputs: unknown[]) => unknown>
  let numeric: (value: string) => PublicNumeric
  let uuid: (text: string) => unknown
  let date: (text: string) => unknown
  let time: (microseconds: bigint) => unknown
  let timetz: (microseconds: bigint, offsetSeconds: number) => unknown
  let timestamp: Awaited<ReturnType<typeof publicValueConstructors>>['timestamp']
  let timestamptz: typeof timestamp
  let interval: Awaited<ReturnType<typeof publicValueConstructors>>['interval']

  beforeAll(async () => {
    pg = await PGlite.create()
    directory = await mkdtemp(join(tmpdir(), 'pgsid-check-nullness-'))
    await symlink(resolve('node_modules'), join(directory, 'node_modules'), 'dir')
    await pg.exec(`
      CREATE TYPE public.null_state AS ENUM ('ready', 'done');
      CREATE TYPE public.null_pair AS (a integer, b integer);
      CREATE DOMAIN public.null_price AS numeric;
      CREATE DOMAIN public.nested_null_price AS public.null_price;
      CREATE DOMAIN public.null_pair_domain AS public.null_pair;
      CREATE DOMAIN public.null_duration AS interval;
      CREATE DOMAIN public.nested_null_duration AS public.null_duration;
      CREATE DOMAIN public.null_clock AS timetz;
      CREATE DOMAIN public.nested_null_clock AS public.null_clock;
      CREATE TABLE public.null_inputs (
        ${fields.map((field) => `${field.name} ${field.type}`).join(',')},
        pair public.null_pair,
        pair_domain public.null_pair_domain,
        ${fields
          .flatMap((field) => [
            `CONSTRAINT ${field.name}_null CHECK (${field.name} IS NULL)`,
            `CONSTRAINT ${field.name}_present CHECK (${field.name} IS NOT NULL)`,
          ])
          .join(',')},
        CONSTRAINT pair_null CHECK (pair IS NULL),
        CONSTRAINT pair_present CHECK (pair IS NOT NULL),
        CONSTRAINT pair_domain_null CHECK (pair_domain IS NULL),
        CONSTRAINT dispatch_evidence CHECK (instant IS NULL OR local_time IS NOT NULL),
        CONSTRAINT amount_comparison CHECK (amount > 0),
        CONSTRAINT nullness_name_collision CHECK (amount IS NULL OR amount_nullness),
        CONSTRAINT conditional_presence CHECK (CASE WHEN amount IS NULL THEN true ELSE day IS NOT NULL END)
      )
    `)
    const catalog = await snapshotCatalog(pg)
    const table = catalog.tables.find((table) => table.name === 'null_inputs')!
    for (const column of table.columns)
      expect(column.isRowType, column.name).toBe(['pair', 'pair_domain'].includes(column.name))
    expect(catalog.domains.find((domain) => domain.name === 'nested_null_price')?.isRowType).toBe(
      false,
    )
    expect(catalog.domains.find((domain) => domain.name === 'null_pair_domain')?.isRowType).toBe(
      true,
    )

    const present = (
      await pg.query<Record<string, unknown>>(
        `SELECT ${fields.map((field) => `(${field.literal})::${field.type} AS ${field.name}`).join(',')}`,
      )
    ).rows[0]!
    const rows: { name: string; row: Record<string, unknown>; nullViaValue?: boolean }[] = [
      { name: 'absent', row: {} },
      {
        name: 'undefined',
        row: Object.fromEntries(fields.map((field) => [field.name, undefined])),
      },
      { name: 'NULL', row: Object.fromEntries(fields.map((field) => [field.name, null])) },
      {
        name: 'NULL via value',
        row: Object.fromEntries(fields.map((field) => [field.name, null])),
        nullViaValue: true,
      },
      { name: 'present', row: present },
      { name: 'dispatch_without_local_time', row: { ...present, local_time: null } },
      { name: 'missing_unused_branch', row: { amount: null } },
      { name: 'missing_selected_branch', row: { amount: present['amount'] } },
    ]
    cases = []
    for (const { name, row, nullViaValue } of rows) {
      const results: GoCheckCase['results'] = []
      for (const constraint of table.constraints.filter(
        (constraint) => constraint.type === 'check',
      )) {
        const plan = lowerTableCheck(table, constraint, [], catalog.domains)!
        const unsupported = ['pair_null', 'pair_present', 'pair_domain_null'].includes(
          constraint.name,
        )
        const parameters = plan.inputs.map((column) => row[column])
        const missing = parameters.some((value) => value === undefined)
        const shortCircuit =
          ['conditional_presence', 'nullness_name_collision'].includes(constraint.name) &&
          row['amount'] === null
        // Row nullness of a composite is not evaluated, while a missing input is unsupplied.
        if (unsupported) {
          results.push({
            constraint: constraint.name,
            result: { ok: false, error: expect.objectContaining({ kind: 'unsupported' }) },
          })
          continue
        }
        if (missing && !shortCircuit) {
          results.push({
            constraint: constraint.name,
            result: { ok: false, error: expect.objectContaining({ kind: 'database' }) },
          })
          continue
        }
        const projection = table.columns.map((column) => {
          const index = plan.inputs.indexOf(column.name)
          return `${index < 0 ? 'NULL' : '$' + (index + 1)}::${column.typeName} AS ${column.name}`
        })
        const sql = `SELECT ${constraint.definition.slice(6)} AS result FROM (SELECT ${projection.join(',')}) candidate`
        const oracle = (
          await pg.query<{ result: boolean }>(
            sql,
            parameters.map((value) => value ?? null),
          )
        ).rows[0]!
        results.push({
          constraint: constraint.name,
          result: { ok: true, value: oracle.result },
        })
      }
      cases.push({ name, table, row, nullViaValue, results })
    }

    // Generated as project builds generate it, with the catalog's enum labels.
    const ts = renderTypescriptSchemaCheckArtifacts([table], catalog.domains, catalog.domains, {
      enums: catalog.enums,
    })
    await writeFile(join(directory, 'package.json'), '{"type":"module"}\n')
    await writeFile(join(directory, 'checks.ts'), ts.checks)
    for (const artifact of checkTypescriptArtifacts(ts.rustFiles!)) {
      const path = join(directory, 'checks-rust', artifact.path)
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
      join(directory, 'js'),
      join(directory, 'checks.ts'),
    ]).catch((error: { stdout: string; stderr: string }) => {
      throw new Error(error.stdout + error.stderr, { cause: error })
    })
    const generated = evaluating(await import(pathToFileURL(join(directory, 'js/checks.js')).href))
    evaluate = (row) => generated.evaluatePublicNullInputsChecks(arraysOf(row))
    runtime = await import(pathToFileURL(join(directory, 'js/checks-rust/checks.js')).href)
    internal = internalCheckRows(ts.checks, runtime)
    ;({ numeric, uuid, date, time, timetz, timestamp, timestamptz, interval } =
      await publicValueConstructors())

    for (const nulls of ['structs']) {
      const root = join(directory, nulls)
      await mkdir(root)
      const config = parseConfigString(
        `migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    go:\n      schema: { outDir: schema }\n`,
      )
      const go = renderGoSchemaArtifacts(
        catalog,
        config,
        {},
        join(root, 'schema'),
        'nullchecks/schema',
      )
      expect(go.diagnostics).toEqual([])
      for (const artifact of go.artifacts) {
        await mkdir(dirname(artifact.path), { recursive: true })
        await writeFile(artifact.path, artifact.content)
      }
      await writeGoModule(root, 'nullchecks')
      await writeFile(
        join(root, 'go.sum'),
        await readFile('tests/fixtures/codegen/project/go.sum', 'utf8'),
      )
      await writeFile(
        join(root, 'schema/public/checks_test.go'),
        renderGoCheckTests(
          'public',
          cases.map((item) => ({
            ...item,
            // The schema's Go checks know the composite types, so a row and a domain over one
            // are read and their nullness evaluated, as a project build's TypeScript checks do:
            // with neither column ever given, each check reads an omitted input.
            results: item.results.map(({ constraint, result }) => {
              const input = new Map([
                ['pair_null', 'pair'],
                ['pair_present', 'pair'],
                ['pair_domain_null', 'pair_domain'],
              ]).get(constraint)
              return {
                constraint,
                result: input
                  ? {
                      ok: false,
                      error: {
                        kind: 'database',
                        waits: [],
                        message: `The check reads the omitted input ${input}.`,
                      },
                    }
                  : result,
              }
            }),
            row: {
              ...item.row,
              ...(Object.hasOwn(item.row, 'items')
                ? { items: portableItems(item.row['items']) }
                : {}),
              ...(item.row['day'] instanceof Date
                ? { day: item.row['day'].toISOString().slice(0, 10) }
                : {}),
              ...Object.fromEntries(
                ['instant', 'local_time'].flatMap((name) => {
                  const value = item.row[name]
                  return value instanceof Date
                    ? [[name, BigInt(value.getTime() - Date.UTC(2000, 0, 1)) * 1000n]]
                    : []
                }),
              ),
              ...Object.fromEntries(
                ['duration', 'domain_duration', 'clock', 'zoned_clock', 'domain_clock'].flatMap(
                  (name) => {
                    if (item.row[name] === undefined || item.row[name] === null) return []
                    const payload = name.includes('duration')
                      ? { months: 0, days: 0, time: 3_600_000_000n }
                      : name === 'clock'
                        ? 43_200_000_000n
                        : { time: 43_200_000_000n, zone: -7200 }
                    return [[name, payload]]
                  },
                ),
              ),
            },
            numericColumns: ['amount', 'price', 'nested_price'],
            uuidColumns: ['identifier'],
            arrayColumns: ['items'],
            intervalColumns: ['duration', 'domain_duration'],
            timeColumns: ['clock'],
            timetzColumns: ['zoned_clock', 'domain_clock'],
          })),
          {
            values: 'github.com/racinette/pgsid/go',
            dateRuntime: 'github.com/racinette/pgsid/go/checkruntime',
          },
        ),
      )
      await run('go', ['test', '-mod=mod', './...'], {
        cwd: root,
        env: process.env,
      }).catch((error: { stdout: string; stderr: string }) => {
        throw new Error(error.stdout + error.stderr, { cause: error })
      })
    }

    const native = join(directory, 'native')
    await mkdir(native)
    const constraint = table.constraints.find((constraint) => constraint.name === 'amount_present')!
    const evaluator = emitCheckRustEvaluator(
      lowerTableCheck(table, constraint, [], catalog.domains)!.expression,
    )
    writeCheckRustSources(
      join(native, 'evaluator.rs'),
      assembleCheckRust({
        items: evaluator.items,
        callables: evaluator.callables,
        requiresRegex: evaluator.requiresRegex,
        sharedDeclarations: evaluator.sharedDeclarations,
      }),
    )
    await writeFile(
      join(native, 'test.rs'),
      `include!("evaluator.rs");
#[test]
fn nullness() {
    assert!(evaluate_check(NumericValue::Unknown) == CheckOutcome::Unknown);
    assert!(evaluate_check(NumericValue::Null) == CheckOutcome::False);
    assert!(evaluate_check(make_numeric_value("12.50")) == CheckOutcome::True);
    let error = SqlError { state: 1, message: String::new() };
    assert!(evaluate_check(NumericValue::Error(error.clone())) == CheckOutcome::Error(error));
}
`,
    )
    await run('rustc', [
      '--edition=2021',
      '--test',
      join(native, 'test.rs'),
      '-o',
      join(native, 'test'),
    ])
    await run(join(native, 'test'))

    const statement = (await parseSql('INSERT INTO public.null_inputs (amount) VALUES ($1)'))
      .stmts![0]!.stmt!
    const writes = [
      {
        target: { schema: 'public', relation: 'null_inputs', column: 'amount' },
        source: 'insert' as const,
        partial: false,
        value: { kind: 'parameter' as const, number: 1, resolvedType: 'numeric' },
      },
    ]
    expect(planCheckInputs(statement, writes, catalog, ['numeric'])[0]!.columns).toEqual([
      { name: 'amount', parameter: 1 },
    ])
    expect(planCheckInputs(statement, writes, catalog, ['date'])).toEqual([])
  }, 120_000)

  afterAll(async () => {
    if (pg && !pg.closed) await pg.close()
    if (directory) await rm(directory, { recursive: true, force: true })
  })

  for (const name of [
    'absent',
    'undefined',
    'NULL',
    'NULL via value',
    'present',
    'dispatch_without_local_time',
    'missing_unused_branch',
    'missing_selected_branch',
  ])
    it(name, () => {
      const item = cases.find((item) => item.name === name)!
      // Public values: the shapes generated queries read and write; an int4[] value is its array.
      const portable = { ...item.row }
      const day = portable['day']
      if (day instanceof Date) portable['day'] = date(day.toISOString().slice(0, 10))
      const instant = portable['instant']
      if (instant instanceof Date)
        portable['instant'] = timestamptz(BigInt(instant.getTime()) * 1000n)
      // The driver read the unzoned timestamp as local time; its wall clock is the public value.
      const local = portable['local_time']
      if (local instanceof Date)
        portable['local_time'] = timestamp(
          BigInt(local.getTime() - local.getTimezoneOffset() * 60_000) * 1000n,
        )
      for (const name of ['amount', 'price', 'nested_price'])
        if (typeof portable[name] === 'string') portable[name] = numeric(portable[name])
      if (typeof portable['identifier'] === 'string')
        portable['identifier'] = uuid(portable['identifier'])
      for (const name of ['duration', 'domain_duration', 'clock', 'zoned_clock', 'domain_clock']) {
        if (portable[name] === undefined || portable[name] === null) continue
        portable[name] = name.includes('duration')
          ? interval(0, 0, 3_600_000_000n)
          : name === 'clock'
            ? time(43_200_000_000n)
            : timetz(43_200_000_000n, 7200)
      }
      if (item.nullViaValue) {
        // SQL NULL is the public null; the payload that used to carry it is no public value. The
        // evaluator entries take it directly and decide every check as the public null does.
        for (const name of [
          'amount',
          'day',
          'instant',
          'local_time',
          'duration',
          'domain_duration',
          'clock',
          'zoned_clock',
          'domain_clock',
          'price',
          'nested_price',
          'floating',
        ])
          expect(() => evaluate({ ...portable, [name]: { kind: 'Null' } }), name).toThrow(TypeError)
        // A check that only tests for NULL still reads the value, so a wrong shape is a type error.
        for (const [name, wrong] of [
          ['identifier', 5],
          ['items', 'x'],
          ['items', 5],
          ['small', '0'],
          ['small', 0n],
          ['label', 5],
          ['amount_nullness', 'false'],
        ] as const)
          for (const value of [{ kind: 'Null' }, wrong])
            expect(
              () => evaluate({ ...portable, [name]: value }),
              `${name} ${JSON.stringify(value, (_, item) => (typeof item === 'bigint' ? `${item}n` : item))}`,
            ).toThrow(TypeError)
        for (const value of [{ kind: 'Null' }, 5])
          expect
            .soft(() => evaluate({ ...portable, state: value }), `state ${JSON.stringify(value)}`)
            .toThrow(TypeError)
        const nulls = Object.fromEntries(fields.map((field) => [field.name, { kind: 'Null' }]))
        const outcomes = internal('public.null_inputs', nulls)
        expect(
          item.results.map(({ constraint }) => ({
            constraint,
            result: publicResult(outcomes[constraint]),
          })),
        ).toEqual(item.results)
      }
      const results = evaluate(portable).map(({ constraint, result }) => ({ constraint, result }))
      // Rendered without the composite types, the checks of the composite columns are not bound,
      // but no part of them is computed while the server plans them: they keep their place among
      // the verdicts.
      expect(results).toEqual(item.results)
    })

  it('preserves clock and interval payload states and rejects malformed known payloads', () => {
    const zone = [{ kind: 'Value', value: { time: 0n, zone: 2147483648 } }]
    const months = [{ kind: 'Value', value: { time: 0n, months: 2147483648, days: 0 } }]
    const malformed: Record<string, object[]> = {
      clock: [{ microseconds: -1 }, { kind: 'Value', value: -1n }],
      zoned_clock: zone,
      domain_clock: zone,
      duration: months,
      domain_duration: months,
    }
    // Unknown and failed operands are no public values; the evaluator entries take them directly.
    const unknown = Object.fromEntries(fields.map((field) => [field.name, { kind: 'Unknown' }]))
    const failure = { kind: 'Error', value: { state: parseInt('22012', 36) } }
    for (const [name, invalid] of Object.entries(malformed)) {
      const pair = (input: unknown) =>
        evaluate({ [name]: input })
          .filter((item) => [name + '_null', name + '_present'].includes(item.constraint))
          .map((item) => item.result)
      const entries = (input: unknown) => {
        const outcomes = internal('public.null_inputs', { ...unknown, [name]: input })
        return [outcomes[name + '_null'], outcomes[name + '_present']]
      }
      expect(pair(null), name).toEqual([
        { ok: true, value: true },
        { ok: true, value: false },
      ])
      expect(entries({ kind: 'Null' }), name).toEqual([{ kind: 'True' }, { kind: 'False' }])
      expect(pair(undefined), name).toEqual([
        { ok: false, error: expect.objectContaining({ kind: 'database' }) },
        { ok: false, error: expect.objectContaining({ kind: 'database' }) },
      ])
      expect(entries({ kind: 'Unknown' }), name).toEqual([{ kind: 'Unknown' }, { kind: 'Unknown' }])
      for (const input of invalid)
        expectUndecidedOrRejected(() => evaluate({ [name]: input }), name, [
          name + '_null',
          name + '_present',
        ])
      expect(entries(failure), name).toEqual([failure, failure])
      for (const payload of [{ kind: 'Null' }, { kind: 'Unknown' }, failure])
        expect(() => evaluate({ [name]: payload }), name).toThrow(TypeError)
    }
    // The fields of a zoned time are no value of it.
    for (const name of ['zoned_clock', 'domain_clock'])
      expect(() => evaluate({ [name]: { microseconds: 0n, offsetSeconds: 0 } }), name).toThrow(
        TypeError,
      )
    // Nor are an interval's counts.
    for (const name of ['duration', 'domain_duration'])
      expect(() => evaluate({ [name]: { months: 1, days: 0, microseconds: 0n } }), name).toThrow(
        TypeError,
      )
  })

  it('keeps composite row NULL semantics distinct from scalar nullness', async () => {
    expect(
      (
        await pg.query(
          'SELECT ROW(NULL, 1)::public.null_pair IS NULL AS is_null, ROW(NULL, 1)::public.null_pair IS NOT NULL AS is_present',
        )
      ).rows,
    ).toEqual([{ is_null: false, is_present: false }])
  })
})
