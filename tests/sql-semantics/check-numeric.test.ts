import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { expectUndecidedOrRejected } from './check-public-inputs.js'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import type { CatalogSnapshot, TableInfo } from '../../src/catalog/types.js'
import { lowerTableCheck, lowerDomainCheck } from '../../src/sql-semantics/catalog-checks.js'
import { prepareCheckRustGroup } from '../../src/codegen/shared/check-rust-source.js'
import {
  runCheckParity,
  type Input,
  type Outcome,
  type Row,
} from '../../tools/check-rust/parity.js'
import { renderTypescriptSchemaCheckArtifacts } from '../../src/codegen/typescript/sql/catalog-checks.js'
import { checkTypescriptArtifacts } from '../../src/codegen/shared/check-rust-transpile.js'
import { builtinCallables } from '../../src/postgres/builtins/inventory.js'
import { internalCheckRows } from '../support/check-entries.js'
import { publicValueConstructors } from './public-value-constructors.js'
import { evaluating } from './check-evaluations.js'

const expressions: Record<string, string> = {
  equal: 'a = b',
  unequal: 'a <> b',
  less: 'a < b',
  less_equal: 'a <= b',
  greater: 'a > b',
  greater_equal: 'a >= b',
  integral_literal: 'a > 0',
  fractional_literal: 'a <= 0.00000000000000000000001',
  exponent_literal: 'a = 12345e-4',
  large_literal: 'a > 9223372036854775808',
  bigint_literal: 'a >= 9007199254740993',
  negative_literal: 'a >= -123.4500',
  nan_literal: "a = 'NaN'::numeric",
  infinity_literal: "a < 'Infinity'::numeric",
  negative_infinity_literal: "a > '-Infinity'::numeric",
  simple_case: 'CASE a WHEN b THEN true ELSE false END',
  scalar_case: '(CASE WHEN flag THEN a ELSE b END) = b',
  coalesce: 'COALESCE(a,b) = b',
  scalar_literal: '(CASE WHEN flag THEN a ELSE 0 END) = b',
  scalar_null: '(CASE WHEN flag THEN a END) IS NULL',
  membership: 'a IN (b, NULL)',
  between: 'a BETWEEN b AND b',
  null_test: 'a IS NULL',
}
const domainExpressions: Record<string, string> = {
  equal: 'a = b',
  unequal: 'a <> b',
  less: 'a < b',
  less_equal: 'a <= b',
  greater: 'a > b',
  greater_equal: 'a >= b',
  relabel: 'a::numeric = b::numeric',
  nonnegative: 'a >= 0',
  nullable: 'a IS NULL OR a >= 0',
  scalar_case: '(CASE WHEN flag THEN a ELSE b END)::numeric = b',
}
for (const fn of builtinCallables())
  if (
    fn.kind === 'function' &&
    fn.args.length === 2 &&
    fn.args.every((type) => type === 'pg_catalog."numeric"') &&
    fn.result === 'pg_catalog.bool'
  )
    expressions['direct_' + fn.name] = `pg_catalog.${fn.name}(a,b)`
const values: (string | null)[] = [
  null,
  '-Infinity',
  '-9223372036854775808',
  '-123.4500',
  '-0.00000000000000000000001',
  '-0',
  '0.0000',
  '0.00000000000000000000001',
  '0.00000000000000000000002',
  '0.1',
  '0.10',
  '0.10000000000000000000001',
  '1',
  '1.2345',
  '123.45',
  '9007199254740992',
  '9007199254740993',
  '9223372036854775808',
  '1e131071',
  '1e-16383',
  '1e1000',
  '1e-1000',
  'Infinity',
  'NaN',
]
const value = (value: string | boolean | null): Input =>
  value === null ? { kind: 'Null' } : { kind: 'Value', value }
const outcome = (value: boolean | null): Outcome => ({
  kind: value === null ? 'Null' : value ? 'True' : 'False',
})

describe('portable Rust CHECK numeric comparisons', () => {
  let pg: PGlite
  let directory: string
  let catalog: CatalogSnapshot
  let table: TableInfo
  beforeAll(async () => {
    pg = await PGlite.create()
    directory = await mkdtemp(join(tmpdir(), 'pgsid-check-numeric-'))
    await pg.exec(`CREATE DOMAIN exact_amount AS numeric CHECK (VALUE >= 0);
      CREATE DOMAIN nested_amount AS exact_amount;
      CREATE TABLE numeric_checks (a numeric, b numeric, flag bool,
      ${Object.entries(expressions)
        .map(([name, sql]) => `CONSTRAINT "${name}" CHECK (${sql})`)
        .join(',')});
      CREATE TABLE rounded_amounts (amount numeric(10,2));`)
    await pg.exec(`CREATE DOMAIN measured_amount AS numeric(10,3);
      CREATE DOMAIN nested_measurement AS measured_amount;
      CREATE TABLE domain_numeric_checks (a measured_amount, b nested_measurement, flag bool,
      ${Object.entries(domainExpressions)
        .map(([name, sql]) => `CONSTRAINT "${name}" CHECK (${sql})`)
        .join(',')});`)
    catalog = await snapshotCatalog(pg)
    table = catalog.tables.find((table) => table.name === 'numeric_checks')!
  })
  afterAll(async () => {
    if (pg && !pg.closed) await pg.close()
    if (directory) await rm(directory, { recursive: true, force: true })
  })
  const bind = (sql: string) =>
    lowerTableCheck(
      table,
      { name: 'probe', type: 'check', definition: `CHECK (${sql})` },
      [],
      catalog.domains,
    )!.expression

  it('matches PostgreSQL values, special values, branches, NULL, unknown, and errors in all three languages', async () => {
    const names = Object.keys(expressions)
    const domain = catalog.domains.find((domain) => domain.name === 'exact_amount')!
    const group = prepareCheckRustGroup([
      ...names.map((name) => ({
        expression: lowerTableCheck(
          table,
          table.constraints.find((c) => c.name === name)!,
          [],
          catalog.domains,
        )!.expression,
        identity: { schema: 'public', kind: 'table' as const, owner: table.name, constraint: name },
      })),
      {
        expression: lowerDomainCheck(domain, domain.checks[0]!)!.expression,
        identity: {
          schema: 'public',
          kind: 'domain',
          owner: domain.name,
          constraint: domain.checks[0]!.name,
        },
      },
    ])
    expect(group.checks.every((check) => check.kind === 'supported')).toBe(true)
    expect(group.evaluatorSource).toContain('NumericValue')
    // A decimal constant is read as numeric_in reads its text.
    expect(group.evaluatorSource).toContain('make_text_value("0")')
    expect(group.evaluatorSource).toContain('scalar_numeric_from_text(')
    const fixtures: { name: string; row: Row; expected: Outcome }[] = []
    for (const a of values)
      for (const b of values) {
        const row: Row = { a: value(a), b: value(b), flag: value(a !== null) }
        const result = (
          await pg.query<Record<string, boolean | null>>(
            `SELECT ${names.map((name) => `(${expressions[name]}) AS "${name}"`).join(',')} FROM (SELECT $1::numeric a, $2::numeric b, $3::bool flag) candidate`,
            [a, b, a !== null],
          )
        ).rows[0]!
        for (const name of names) fixtures.push({ name, row, expected: outcome(result[name]!) })
      }
    for (const a of values)
      fixtures.push({
        name: 'domain',
        row: { value: value(a) },
        expected: outcome(
          (await pg.query<{ value: boolean | null }>('SELECT $1::numeric >= 0 AS value', [a]))
            .rows[0]!.value,
        ),
      })
    for (const a of [
      ' +001.2300 ',
      '.5',
      '1.',
      '1_234.5_6e-2',
      '1e+1_0',
      'inf',
      '-inf',
      'nAn',
      '0e1073741823',
    ]) {
      const result = (
        await pg.query<{ value: boolean | null }>('SELECT $1::numeric = $2::numeric AS value', [
          a,
          a,
        ])
      ).rows[0]!.value
      fixtures.push({ name: 'equal', row: { a: value(a), b: value(a) }, expected: outcome(result) })
    }
    for (const a of [
      '',
      '+NaN',
      '-NaN',
      '1.2.3',
      '1e',
      '_1',
      '1_',
      '1._0',
      '1__0',
      '1e_2',
      '0x10',
      '1e131072',
      '1e-16384',
      '1e1073741824',
      '१२',
    ]) {
      // A malformed numeric value is no database fact.
      fixtures.push({
        name: 'equal',
        row: { a: value(a), b: value('0') },
        expected: { kind: 'Unimplemented' },
      })
      fixtures.push({
        name: 'null_test',
        row: { a: value(a) },
        expected: { kind: 'Unimplemented' },
      })
    }
    const error: Input = { kind: 'Error', value: { state: parseInt('22003', 36) } }
    fixtures.push(
      {
        name: 'equal',
        row: { a: { kind: 'Unknown' }, b: value('0') },
        expected: { kind: 'Unknown' },
      },
      // A NULL operand makes the strict comparison NULL whatever the other operand is.
      {
        name: 'equal',
        row: { a: { kind: 'Unknown' }, b: { kind: 'Null' } },
        expected: { kind: 'Null' },
      },
      { name: 'equal', row: { a: error, b: { kind: 'Unknown' } }, expected: error },
      { name: 'equal', row: { a: { kind: 'Null' }, b: error }, expected: error },
      {
        name: 'scalar_case',
        row: { a: error, b: value('0'), flag: value(false) },
        expected: { kind: 'True' },
      },
    )
    await runCheckParity(directory, 'numericchecks', group, [...names, 'domain'], fixtures)
  }, 120_000)

  it('unwraps numeric domain inputs, applies explicit precision and preserves constrained-domain coercions', async () => {
    const domainTable = catalog.tables.find((table) => table.name === 'domain_numeric_checks')!
    const names = Object.keys(domainExpressions)
    const plans = names.map((name) =>
      lowerTableCheck(
        domainTable,
        domainTable.constraints.find((constraint) => constraint.name === name)!,
        [],
        catalog.domains,
      )!,
    )
    expect(
      domainTable.constraints.find((constraint) => constraint.name === 'relabel')!.definition,
    ).toContain('::numeric')
    const group = prepareCheckRustGroup(
      plans.map((plan) => ({
        expression: plan.expression,
        identity: {
          schema: 'public',
          kind: 'table' as const,
          owner: domainTable.name,
          constraint: plan.name,
        },
      })),
    )
    expect(group.checks.every((check) => check.kind === 'supported')).toBe(true)
    const fixtures: { name: string; row: Row; expected: Outcome }[] = []
    for (const a of [null, '-0.001', '-0.0004', '0', '0.0004', '0.001', '9999999.999', 'NaN'])
      for (const b of [null, '-0.001', '0', '0.001', 'NaN']) {
        const candidate = (
          await pg.query<{ a: string | null; b: string | null }>(
            'SELECT ($1::measured_amount)::text AS a, ($2::nested_measurement)::text AS b',
            [a, b],
          )
        ).rows[0]!
        for (const flag of [true, false, null]) {
          const result = (
            await pg.query<Record<string, boolean | null>>(
              `SELECT ${names.map((name) => `(${domainExpressions[name]}) AS "${name}"`).join(',')} FROM (SELECT $1::measured_amount a, $2::nested_measurement b, $3::bool flag) candidate`,
              [a, b, flag],
            )
          ).rows[0]!
          for (const name of names)
            fixtures.push({
              name,
              row: { a: value(candidate.a), b: value(candidate.b), flag: value(flag) },
              expected: outcome(result[name]!),
            })
        }
      }
    const domainDirectory = join(directory, 'domains')
    await mkdir(domainDirectory)
    await runCheckParity(domainDirectory, 'numericdomains', group, names, fixtures)
    await pg.exec(`CREATE TABLE constrained_domain_numeric(a measured_amount,b nested_measurement,
      CONSTRAINT constrained CHECK(a::exact_amount=b))`)
    const constrainedCatalog = await snapshotCatalog(pg)
    const constrainedTable = constrainedCatalog.tables.find(
      (table) => table.name === 'constrained_domain_numeric',
    )!
    const constrainedPlans = (['source', 'stored'] as const).map((origin) => {
      const plan = lowerTableCheck(
        constrainedTable,
        origin === 'source'
          ? { name: 'constrained', type: 'check', definition: 'CHECK (a::exact_amount = b)' }
          : constrainedTable.constraints[0]!,
        [],
        constrainedCatalog.domains,
        origin,
      )!
      expect(plan.expression.kind).toBe('eval-scalar')
      return {
        expression: plan.expression,
        identity: {
          schema: constrainedTable.schema,
          kind: 'table' as const,
          owner: constrainedTable.name,
          constraint: 'constrained_' + origin,
        },
      }
    })
    const constrainedGroup = prepareCheckRustGroup(constrainedPlans)
    for (const check of constrainedGroup.checks) expect(check.kind).toBe('supported')
    const constrainedFixtures: { name: string; row: Row; expected: Outcome }[] = []
    const constrainedReferences = []
    const domainConstraint = constrainedCatalog.domains.find(
      (domain) => domain.name === 'exact_amount',
    )!.checks[0]!.name
    let constrainedInserts = 0
    const addConstrained = (row: Row, expected: Outcome) => {
      for (const origin of ['source', 'stored'])
        constrainedFixtures.push({ name: 'constrained_' + origin, row, expected })
    }
    for (const a of [null, '-0.001', '-0.0004', '0', '0.0004', '0.001', '9999999.999', 'NaN'])
      for (const b of [null, '-0.001', '0', '0.001', 'NaN']) {
        const candidate = (
          await pg.query<{ a: string | null; b: string | null }>(
            'SELECT ($1::measured_amount)::text a,($2::nested_measurement)::text b',
            [a, b],
          )
        ).rows[0]!
        let expected: Outcome
        try {
          const result = (
            await pg.query<{ result: boolean | null }>(
              'WITH q AS MATERIALIZED (SELECT $1::measured_amount a,$2::nested_measurement b) SELECT a::exact_amount=b result FROM q',
              [a, b],
            )
          ).rows[0]!.result
          expected = outcome(result)
        } catch (caught) {
          expect(caught).toMatchObject({ code: '23514', constraint: domainConstraint })
          expected = { kind: 'Error', value: { state: parseInt('23514', 36) } }
        }
        const insert = pg.query('INSERT INTO constrained_domain_numeric VALUES($1,$2)', [a, b])
        if (expected.kind === 'True' || expected.kind === 'Null') await insert
        else
          await expect(insert).rejects.toMatchObject({
            code: '23514',
            constraint: expected.kind === 'Error' ? domainConstraint : 'constrained',
          })
        constrainedInserts++
        constrainedReferences.push({ a, b, candidate, expected })
        addConstrained({ a: value(candidate.a), b: value(candidate.b) }, expected)
      }
    const missing: Input = { kind: 'Unknown' }
    const inputError: Input & Outcome = { kind: 'Error', value: { state: parseInt('22003', 36) } }
    // The domain cast on a runs before the strict comparison and can raise, so a NULL b decides
    // nothing while a NULL a, which the domain accepts, makes the comparison NULL.
    addConstrained({ a: missing, b: value(null) }, { kind: 'Unknown' })
    addConstrained({ a: value(null), b: missing }, { kind: 'Null' })
    addConstrained(
      { a: value('-0.001'), b: missing },
      { kind: 'Error', value: { state: parseInt('23514', 36) } },
    )
    addConstrained({ a: value('0'), b: missing }, { kind: 'Unknown' })
    addConstrained({ a: inputError, b: value(null) }, inputError)
    addConstrained({ a: value(null), b: inputError }, inputError)
    const constrainedDirectory = join(directory, 'constrained-domains')
    await mkdir(constrainedDirectory)
    await runCheckParity(
      constrainedDirectory,
      'constrainednumericdomains',
      constrainedGroup,
      constrainedPlans.map((plan) => plan.identity.constraint),
      constrainedFixtures,
    )
    expect(constrainedInserts).toBe(40)
    expect(constrainedFixtures).toHaveLength(92)
    const cast = lowerTableCheck(
      domainTable,
      { name: 'numeric_cast', type: 'check', definition: 'CHECK (a::int4 = 0)' },
      [],
      catalog.domains,
    )!
    expect(cast.expression.kind).toBe('eval-scalar')
    const precision = lowerTableCheck(
      domainTable,
      {
        name: 'numeric_precision',
        type: 'check',
        definition: 'CHECK (a::numeric(10,2) = a)',
      },
      [],
      catalog.domains,
    )!
    expect(JSON.stringify(precision.expression)).not.toContain('"kind":"uncertain"')
    const castPlans = [cast, precision]
    const castGroup = prepareCheckRustGroup(
      castPlans.map((plan) => ({
        expression: plan.expression,
        identity: {
          schema: domainTable.schema,
          kind: 'table' as const,
          owner: domainTable.name,
          constraint: plan.name,
        },
      })),
    )
    for (const check of castGroup.checks) expect(check.kind).toBe('supported')
    const castFixtures: { name: string; row: Row; expected: Outcome }[] = []
    for (const source of [null, '-1.5', '-0.5', '-0.001', '0', '0.001', '0.5', '1.5', 'NaN']) {
      const candidate = (
        await pg.query<{ a: string | null }>('SELECT ($1::measured_amount)::text AS a', [source])
      ).rows[0]!
      let expected: Outcome
      try {
        const result = (
          await pg.query<{ value: boolean | null }>(
            'SELECT ($1::measured_amount)::int4 = 0 AS value',
            [source],
          )
        ).rows[0]!.value
        expected = outcome(result)
      } catch (error) {
        const code = (error as { code: string }).code
        expect(code).toBe('0A000')
        expected = { kind: 'Error', value: { state: parseInt(code, 36) } }
      }
      castFixtures.push({ name: cast.name, row: { a: value(candidate.a) }, expected })
      const rounded = (
        await pg.query<{ value: boolean | null }>(
          'SELECT ($1::measured_amount)::numeric(10,2) = $1::measured_amount AS value',
          [source],
        )
      ).rows[0]!.value
      castFixtures.push({
        name: precision.name,
        row: { a: value(candidate.a) },
        expected: outcome(rounded),
      })
    }
    const castDirectory = join(directory, 'domain-cast')
    await mkdir(castDirectory)
    await runCheckParity(
      castDirectory,
      'numericdomaincast',
      castGroup,
      castPlans.map((plan) => plan.name),
      castFixtures,
    )
    await expect(pg.query("SELECT '-0.001'::measured_amount::exact_amount")).rejects.toThrow()
    await mkdir('artifacts/numeric-domain-context', { recursive: true })
    await writeFile(
      'artifacts/numeric-domain-context/constrained.json',
      JSON.stringify(
        {
          inserts: constrainedInserts,
          fixtures: constrainedFixtures.length,
          originalDomainFixtures: fixtures.length,
          originalCastFixtures: castFixtures.length,
          references: constrainedReferences,
        },
        null,
        2,
      ) + '\n',
    )
  }, 180_000)

  it('validates numeric values and wrappers at the production TypeScript boundary', async () => {
    const { numeric } = await publicValueConstructors()
    const output = renderTypescriptSchemaCheckArtifacts([table], catalog.domains, [])
    const publicDirectory = join(directory, 'public')
    await mkdir(publicDirectory, { recursive: true })
    await writeFile(join(publicDirectory, 'package.json'), '{"type":"module"}\n')
    await writeFile(join(publicDirectory, 'checks.ts'), output.checks)
    for (const artifact of checkTypescriptArtifacts(output.rustFiles!)) {
      const path = join(publicDirectory, 'checks-rust', artifact.path)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, artifact.content)
    }
    await promisify(execFile)('node_modules/.bin/tsc', [
      '--strict',
      '--skipLibCheck',
      '--target',
      'es2022',
      '--module',
      'nodenext',
      '--moduleResolution',
      'nodenext',
      '--outDir',
      join(publicDirectory, 'js'),
      join(publicDirectory, 'checks.ts'),
    ])
    const generated = evaluating(
      await import(pathToFileURL(join(publicDirectory, 'js/checks.js')).href),
    )
    const runtime = await import(
      pathToFileURL(join(publicDirectory, 'js/checks-rust/checks.js')).href
    )
    const internal = internalCheckRows(output.checks, runtime)
    const evaluation = (a: unknown, b: unknown) =>
      generated
        .evaluatePublicNumericChecksChecks({ a, b, flag: true })
        .find((check: { constraint: string }) => check.constraint === 'equal')
    const evaluate = (a: unknown, b: unknown) => evaluation(a, b).result
    const one = numeric('1')
    expect(evaluate(numeric('1.2300'), numeric('1.23'))).toEqual({ ok: true, value: true })
    expect(evaluate(numeric('9007199254740993'), numeric('9007199254740992'))).toEqual({
      ok: true,
      value: false,
    })
    expect(() =>
      evaluate({ kind: 'Value', value: '9007199254740993' }, numeric('9007199254740992')),
    ).toThrow(TypeError)
    // The evaluator entries take the runtime's own values, including failed operands, which no
    // public value expresses.
    const rows = (a: unknown, b: unknown = runtime.makeNumericValue('1')) =>
      internal('public.numeric_checks', { a, b, flag: runtime.makeBoolValue(true) })
    expect(
      rows(
        runtime.makeNumericValue('9007199254740993'),
        runtime.makeNumericValue('9007199254740992'),
      ).equal,
    ).toEqual({ kind: 'False' })
    expect(evaluate(null, one)).toEqual({ ok: true, value: null })
    expect(evaluate(undefined, one)).toEqual({
      ok: false,
      error: expect.objectContaining({ kind: 'database' }),
    })
    // A numeric is a numeric value, not its text or a lookalike.
    for (const a of ['1', '1.2300', { toString: () => '1' }])
      expect(() => evaluate(a, one), String(a)).toThrow(TypeError)
    for (const a of [
      0.1,
      1,
      1n,
      {},
      'invalid',
      { kind: 'Value', value: 'invalid' },
      { kind: 'Value', value: 1 },
    ])
      expectUndecidedOrRejected(() => evaluate(a, one))
    expect(evaluation(undefined, one)).toMatchObject({
      owner: 'public.numeric_checks',
      constraint: 'equal',
      result: {
        ok: false,
        error: expect.objectContaining({
          kind: 'database',
          message: expect.stringContaining('omitted input'),
        }),
      },
    })
    for (const [code, message] of [
      ['22003', 'numeric value out of range'],
      ['22007', 'invalid date/time format'],
      ['22008', 'date/time field value out of range'],
      ['22009', 'time zone displacement out of range'],
      ['22012', 'division by zero'],
      ['2201B', 'invalid regular expression'],
      ['22023', 'invalid parameter value'],
      ['XX000', 'internal error'],
    ]) {
      const failure = { kind: 'Error', value: { state: parseInt(code!, 36), message: '' } }
      expect(() => evaluation(failure, one)).toThrow(TypeError)
      const outcome = rows(failure).equal as { kind: string; value: { state: number } }
      expect(outcome).toEqual(failure)
      expect(outcome.value.state.toString(36).toUpperCase().padStart(5, '0')).toBe(code)
      expect(runtime.sqlErrorMessage(outcome.value).message).toBe(message)
    }
  }, 180_000)

  it('admits numeric precision coercion and arithmetic through catalog bindings', async () => {
    for (const [sql, expected] of [
      ['a::numeric(10,2) = b', true],
      ['(a + b) > 0', true],
      ["('1.234'::numeric(3,1)) = a", false],
    ] as const) {
      expect(
        (
          await pg.query<{ value: boolean }>(
            `SELECT ${sql} AS value FROM (SELECT 1.234::numeric a,1.23::numeric b) candidate`,
          )
        ).rows[0]!.value,
      ).toBe(expected)
      const expression = bind(sql)
      expect(JSON.stringify(expression)).not.toContain('"kind":"uncertain"')
      expect(
        prepareCheckRustGroup([
          {
            expression,
            identity: { schema: 'public', kind: 'table', owner: table.name, constraint: 'probe' },
          },
        ]).checks[0]!.kind,
      ).toBe('supported')
    }
  })
})
