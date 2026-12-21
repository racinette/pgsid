import { expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { renderTypescriptSchemaCheckArtifacts } from '../../src/codegen/typescript/sql/catalog-checks.js'
import { renderGoSchemaCheckArtifacts } from '../../src/codegen/go/sql/catalog-checks.js'
import { checkTypescriptArtifacts } from '../../src/codegen/shared/check-rust-transpile.js'
import { parseConfigString } from '../../src/config/loader.js'
import { type CheckResult, resultValue } from '../support/check-server-results.js'
import {
  goCheckEntryTest,
  goCheckResultHelpers,
  writeGoCheckValues,
} from '../support/go-check-results.js'
import { checkEntryCalls } from '../support/check-entries.js'
import { evaluating } from './check-evaluations.js'
import { writeGoModule } from '../support/go-module.js'

const run = promisify(execFile)
const definitions = {
  positive: 'amount > 0',
  exact: 'amount > 9007199254740992',
  same: 'amount = other',
  mixed: 'amount > small',
  reversed: 'small < amount',
  limits: 'amount BETWEEN -9223372036854775808 AND 9223372036854775807',
  in_list: 'amount IN (0, 9007199254740993, NULL)',
  scalar_case: '(CASE WHEN flag THEN amount ELSE 0 END) > small',
  simple_case: 'CASE amount WHEN 0 THEN false WHEN 9007199254740993 THEN flag ELSE true END',
  null_test: 'amount IS NULL',
}
type Row = {
  amount?: bigint | null
  other?: bigint | null
  small?: number | null
  flag?: boolean | null
}
const rows: Row[] = [
  { amount: -9223372036854775808n, other: 0n, small: -2147483648, flag: true },
  { amount: 9223372036854775807n, other: 9223372036854775807n, small: 2147483647, flag: true },
  { amount: 9007199254740992n, other: 9007199254740993n, small: 1, flag: true },
  { amount: 9007199254740993n, other: 9007199254740992n, small: 1, flag: true },
  { amount: 0n, other: 0n, small: 0, flag: false },
  { amount: null, other: null, small: null, flag: null },
  {},
]

it('preserves exact int8 values through table and domain validators', async () => {
  const pg = await PGlite.create()
  const directory = await mkdtemp(join(tmpdir(), 'pgsid-int8-validator-'))
  try {
    await pg.exec(`CREATE DOMAIN public.positive_bigint AS bigint CONSTRAINT positive CHECK(VALUE > 0);
      CREATE TABLE public.int8_checks (amount bigint, other bigint, small int4, flag bool, ${Object.entries(
        definitions,
      )
        .map(([name, sql]) => `CONSTRAINT "${name}" CHECK (${sql})`)
        .join(', ')});
      CREATE TABLE int8_inputs (amount bigint, other bigint, small int4, flag bool)`)
    const catalog = await snapshotCatalog(pg)
    const table = catalog.tables.find((item) => item.name === 'int8_checks')!
    const domains = catalog.domains.filter((item) => item.name === 'positive_bigint')
    const expected: Record<string, boolean | null | undefined>[] = []
    for (const row of rows.slice(0, -1)) {
      await pg.exec('TRUNCATE int8_inputs')
      await pg.query('INSERT INTO int8_inputs VALUES ($1,$2,$3,$4)', [
        row.amount?.toString() ?? null,
        row.other?.toString() ?? null,
        row.small,
        row.flag,
      ])
      const result: Record<string, boolean | null | undefined> = {}
      for (const [name, sql] of Object.entries(definitions))
        result[name] = (
          await pg.query<{ value: boolean | null }>(`SELECT (${sql}) AS value FROM int8_inputs`)
        ).rows[0]!.value
      expected.push(result)
    }
    expected.push(Object.fromEntries(Object.keys(definitions).map((name) => [name, undefined])))
    const typescript = renderTypescriptSchemaCheckArtifacts([table], domains, domains, {})
    const go = renderGoSchemaCheckArtifacts(
      [table],
      'checks',
      domains,
      domains,
      catalog,
      parseConfigString(
        'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    go: {}\n',
      ),
      undefined,
      'int8-production',
    )
    // Every constraint is evaluated by a call into its evaluator entry; the Go module's own test
    // checks the same of the Go file.
    const entryConstraints = checkEntryCalls(typescript.checks).calls.map((call) => call.constraint)
    for (const name of Object.keys(definitions)) expect(entryConstraints).toContain(name)
    await writeFile(join(directory, 'package.json'), '{"type":"module"}\n')
    await writeFile(join(directory, 'checks.ts'), typescript.checks)
    if (typescript.rustFiles)
      for (const artifact of checkTypescriptArtifacts(typescript.rustFiles)) {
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
    ]).catch((error: { message: string; signal: string; stdout: string; stderr: string }) => {
      throw new Error(`${error.message} (${error.signal})\n${error.stdout}${error.stderr}`)
    })
    const generated = evaluating(await import(pathToFileURL(join(directory, 'js/checks.js')).href))
    for (const [index, row] of rows.entries()) {
      const result = generated.evaluatePublicInt8ChecksChecks(row) as {
        constraint: string
        result: CheckResult
      }[]
      expect(
        Object.fromEntries(
          result.map(({ constraint, result }) => [constraint, resultValue(result)]),
        ),
      ).toEqual(expected[index])
      const domainResult = generated.evaluatePublicPositiveBigintDomainChecks(
        Object.hasOwn(row, 'amount') ? { value: row.amount } : {},
      )
      const value =
        row.amount === undefined ? undefined : row.amount === null ? null : row.amount > 0n
      expect(domainResult[0].result).toEqual(
        value === undefined
          ? { ok: false, error: expect.objectContaining({ kind: 'database' }) }
          : { ok: true, value: value },
      )
    }
    // int8 values are bigints, as queries send them: neither their decimal text nor a
    // number, even a safe one, is an int8 value.
    for (const row of rows.slice(0, -1))
      for (const column of ['amount', 'other'] as const) {
        if (row[column] === null || row[column] === undefined) continue
        expect(() =>
          generated.evaluatePublicInt8ChecksChecks({
            ...row,
            [column]: row[column]!.toString(),
          }),
        ).toThrow(TypeError)
        if (column === 'amount')
          expect(() =>
            generated.evaluatePublicPositiveBigintDomainChecks({
              value: row.amount!.toString(),
            }),
          ).toThrow(TypeError)
      }
    for (const value of [
      42,
      '42',
      9007199254740992,
      NaN,
      Infinity,
      0.5,
      'invalid',
      '9223372036854775808',
      '-9223372036854775809',
      { kind: 'Value', value: 42n },
      { kind: 'Null' },
      { kind: 'Unknown' },
    ]) {
      expect(() => generated.evaluatePublicInt8ChecksChecks({ amount: value })).toThrow(TypeError)
      expect(() => generated.evaluatePublicPositiveBigintDomainChecks({ value })).toThrow(TypeError)
    }
    // A bigint outside int8 is sent as is, and int8 input rejects it with 22003.
    for (const value of [9223372036854775808n, -9223372036854775809n]) {
      for (const check of generated.evaluatePublicInt8ChecksChecks({ amount: value }))
        expect(check.result).toMatchObject({
          ok: false,
          error: expect.objectContaining({ kind: 'sql', code: '22003' }),
        })
      for (const check of generated.evaluatePublicPositiveBigintDomainChecks({ value }))
        expect(check.result).toMatchObject({
          ok: false,
          error: expect.objectContaining({ kind: 'sql', code: '22003' }),
        })
    }
    const positive = generated
      .evaluatePublicInt8ChecksChecks({ amount: 42n })
      .find((check: { constraint: string }) => check.constraint === 'positive')
    expect(positive.result).toEqual({ ok: true, value: true })

    await writeGoModule(directory, 'int8-production')
    await writeFile(join(directory, 'checks.go'), go.checks)
    await writeGoCheckValues(directory, 'int8-production', go.values)
    await writeFile(join(directory, 'check_results_test.go'), goCheckResultHelpers('checks'))
    await writeFile(
      join(directory, 'check_entries_test.go'),
      goCheckEntryTest('checks', Object.keys(definitions)),
    )
    if (go.rustFiles)
      for (const [name, source] of Object.entries(go.rustFiles)) {
        if (!source) continue
        const path = join(
          directory,
          'evaluator',
          name === 'checks'
            ? 'checks.go'
            : name === 'runtime'
              ? 'checkruntime/runtime.go'
              : name === 'language'
                ? 'langruntime/runtime.go'
                : name === 'regex'
                  ? 'regexengine/regex.go'
                  : 'pg_catalog/operations.go',
        )
        await mkdir(dirname(path), { recursive: true })
        await writeFile(path, source)
      }
    const goRows = rows.map(
      (row) =>
        'PublicInt8ChecksCheckInput{' +
        Object.entries(row)
          .map(([name, value]) => {
            const type = name === 'small' ? 'int32' : name === 'flag' ? 'bool' : 'int64'
            return `${name[0]!.toUpperCase() + name.slice(1)}: ${value === null ? `pgsid.NullCheckValue[${type}]()` : `pgsid.KnownCheckValue(${type}(${value}))`}`
          })
          .join(', ') +
        '}',
    )
    const assertions = expected.flatMap((row, index) =>
      Object.entries(row).map(
        ([name, value]) =>
          `if result := results[${index}]["${name}"]; ${value === undefined ? 'resultDecided(result)' : value === null ? 'resultKind(result) != "value" || resultValid(result)' : `resultKind(result) != "value" || !resultValid(result) || resultTrue(result) != ${value}`} {t.Fatalf("${index} ${name}: %+v",result)}`,
      ),
    )
    const domainRows = rows.map((row) =>
      row.amount === undefined
        ? 'PublicPositiveBigintCheckInput{}'
        : `PublicPositiveBigintCheckInput{Value: ${row.amount === null ? 'pgsid.NullCheckValue[int64]()' : `pgsid.KnownCheckValue(int64(${row.amount}))`}}`,
    )
    const domainAssertions = rows.map(
      (row, index) =>
        `if result := domainResults[${index}]; ${row.amount === undefined ? 'resultDecided(result)' : row.amount === null ? 'resultKind(result) != "value" || resultValid(result)' : `resultKind(result) != "value" || !resultValid(result) || resultTrue(result) != ${row.amount > 0n}`} {t.Fatalf("domain ${index}: %+v", result)}`,
    )
    await writeFile(
      join(directory, 'checks_test.go'),
      `package checks
import ("testing";pgsid "github.com/racinette/pgsid/go")
func TestInt8(t *testing.T){
rows:=[]PublicInt8ChecksCheckInput{${goRows.join(', ')}}
results:=[]map[string]pgsid.CheckEvaluation{}
for _,row:=range rows{values:=map[string]pgsid.CheckEvaluation{};for _,check:=range func() []pgsid.CheckEvaluation {r, e := EvaluatePublicInt8ChecksChecks(row); if e != nil {panic(e)}; return r}(){values[check.Constraint()]=check};results=append(results,values)}
${assertions.join('\n')}
domainRows:=[]PublicPositiveBigintCheckInput{${domainRows.join(', ')}}
domainResults:=[]pgsid.CheckEvaluation{}
for _,row:=range domainRows{domainResults=append(domainResults,func() []pgsid.CheckEvaluation {r, e := EvaluatePublicPositiveBigintDomainChecks(row); if e != nil {panic(e)}; return r}()[0])}
${domainAssertions.join('\n')}
}`,
    )
    await run('go', ['test', './...'], {
      cwd: directory,
      env: process.env,
    })
  } finally {
    await pg.close()
    await rm(directory, { recursive: true, force: true })
  }
}, 180_000)
