import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import type { CatalogSnapshot, TableInfo } from '../../src/catalog/types.js'
import { lowerTableCheck } from '../../src/sql-semantics/catalog-checks.js'
import { renderTypescriptSchemaCheckArtifacts } from '../support/declared-settings.js'
import { renderGoSchemaCheckArtifactsUnder } from '../support/declared-settings.js'
import { checkTypescriptArtifacts } from '../../src/codegen/shared/check-rust-transpile.js'
import { prepareCheckRust } from '../../src/codegen/shared/check-rust-source.js'
import { hasUncertain } from '../../scripts/check-measurements/expression-facts.js'
import { parseConfigString } from '../../src/config/loader.js'
import { importTypescriptChecks } from './check-production.js'
import { type CheckResult, resultCode, resultValue } from '../support/check-server-results.js'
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
  int4_in: 'amount IN (0, 1, NULL)',
  int4_not_in: 'amount NOT IN (0, 1, NULL)',
  text_in: "note IN ('a', '😀', NULL)",
  text_not_in: "note NOT IN ('a', '😀', NULL)",
  bool_in: 'flag IN (true, NULL)',
  bool_not_in: 'flag NOT IN (true, NULL)',
  lazy_in: 'amount IN (0, other + 1)',
  lazy_not_in: 'amount NOT IN (0, other + 1)',
  mixed: 'amount IN (other + 1, 0, 1)',
  eager_in: 'amount = ANY (ARRAY[0, other + 1])',
  eager_not_in: 'amount <> ALL (ARRAY[0, other + 1])',
  computed_subject: '(amount + 1) IN (0, 1)',
  nested: "CASE WHEN amount IN (0, 1) THEN flag ELSE note NOT IN ('a', '😀') END",
  scalar: '(amount IN (0, NULL)) IS NULL',
  between: 'amount BETWEEN other AND 1',
  not_between: 'amount NOT BETWEEN other AND 1',
  symmetric: 'amount BETWEEN SYMMETRIC other AND 1',
  not_symmetric: 'amount NOT BETWEEN SYMMETRIC other AND 1',
  lazy_between: 'amount BETWEEN 1 AND other + 1',
  lazy_not_between: 'amount NOT BETWEEN 1 AND other + 1',
  text_between: "note BETWEEN 'a' AND '😀'",
  bool_between: 'flag BETWEEN false AND true',
  between_scalar: '(amount BETWEEN other AND 1) IS NULL',
  between_nested:
    'CASE WHEN flag THEN amount BETWEEN other AND 1 ELSE amount NOT BETWEEN other AND 1 END',
}
type Row = {
  amount?: number | null
  other?: number | null
  flag?: boolean | null
  note?: string | null
}
type Outcome = boolean | null | undefined | '22003'
const rows: Row[] = [
  { amount: 0, other: 0, flag: true, note: 'a' },
  { amount: 2, other: 0, flag: false, note: 'z' },
  { amount: 2, other: 3, flag: true, note: 'z' },
  { amount: null, other: null, flag: null, note: null },
  { amount: 0, other: 2147483647, flag: true, note: '😀' },
  { amount: 2147483647, other: 0, flag: false, note: null },
  { amount: 0, note: 'a' },
]

describe('CHECK list and range validators', () => {
  let pg: PGlite
  let catalog: CatalogSnapshot
  let table: TableInfo
  const expected: Record<string, Outcome>[] = []
  beforeAll(async () => {
    pg = await PGlite.create()
    await pg.exec(
      `CREATE TABLE public.predicate_checks (amount int4, other int4, flag bool, note text COLLATE "C", ${Object.entries(
        definitions,
      )
        .map(([name, sql]) => `CONSTRAINT "${name}" CHECK (${sql})`)
        .join(', ')})`,
    )
    await pg.exec(
      'CREATE TABLE predicate_inputs (amount int4, other int4, flag bool, note text COLLATE "C")',
    )
    catalog = await snapshotCatalog(pg)
    table = catalog.tables.find((item) => item.name === 'predicate_checks')!
    for (const row of rows.slice(0, -1)) {
      await pg.exec('TRUNCATE predicate_inputs')
      await pg.query('INSERT INTO predicate_inputs VALUES ($1,$2,$3,$4)', [
        row.amount,
        row.other,
        row.flag,
        row.note,
      ])
      const results: Record<string, Outcome> = {}
      for (const [name, sql] of Object.entries(definitions)) {
        try {
          results[name] = (
            await pg.query<{ value: boolean | null }>(
              `SELECT (${sql}) AS value FROM predicate_inputs`,
            )
          ).rows[0]!.value
        } catch (error) {
          expect(error).toMatchObject({ code: '22003' })
          results[name] = '22003'
        }
      }
      expected.push(results)
    }
    expected.push({
      int4_in: true,
      int4_not_in: false,
      text_in: true,
      text_not_in: false,
      bool_in: undefined,
      bool_not_in: undefined,
      lazy_in: true,
      lazy_not_in: false,
      mixed: true,
      eager_in: undefined,
      eager_not_in: undefined,
      computed_subject: true,
      nested: undefined,
      scalar: false,
      between: undefined,
      not_between: undefined,
      symmetric: undefined,
      not_symmetric: undefined,
      lazy_between: false,
      lazy_not_between: true,
      text_between: true,
      bool_between: undefined,
      between_scalar: undefined,
      between_nested: undefined,
    })
  })
  afterAll(async () => pg.close())

  it('runs PostgreSQL list and range semantics through validators', async () => {
    // PGlite's session converts text between UTF8 encodings, which text beyond ASCII depends on.
    const typescript = renderTypescriptSchemaCheckArtifacts([table], [], [], {
      executionContext: { clientEncoding: 'UTF8', serverEncoding: 'UTF8' },
    })
    const go = renderGoSchemaCheckArtifactsUnder({
      clientEncoding: 'UTF8',
      serverEncoding: 'UTF8',
    })(
      [table],
      'checks',
      [],
      [],
      catalog,
      parseConfigString(
        'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    go: {}\n',
      ),
      undefined,
      'predicate-production',
    )
    // Every constraint is evaluated by a call into its evaluator entry; the Go module's own test
    // checks the same of the Go file.
    const entryConstraints = checkEntryCalls(typescript.checks).calls.map((call) => call.constraint)
    for (const name of Object.keys(definitions)) expect(entryConstraints).toContain(name)
    const directory = await mkdtemp(join(tmpdir(), 'pgsid-predicate-validator-'))
    try {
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
      ])
      const generated = evaluating(
        await import(pathToFileURL(join(directory, 'js/checks.js')).href),
      )
      for (const [index, row] of rows.entries()) {
        const results = generated.evaluatePublicPredicateChecksChecks(row) as {
          constraint: string
          result: CheckResult
        }[]
        expect(
          Object.fromEntries(
            results.map(({ constraint, result }) => [
              constraint,
              resultCode(result) ?? resultValue(result),
            ]),
          ),
        ).toEqual(expected[index])
      }
      await writeGoModule(directory, 'predicate-production')
      await writeFile(join(directory, 'checks.go'), go.checks)
      await writeGoCheckValues(directory, 'predicate-production', go.values)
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
          'PublicPredicateChecksCheckInput{' +
          Object.entries(row)
            .map(([name, value]) => {
              const field = name[0]!.toUpperCase() + name.slice(1)
              const type = name === 'flag' ? 'bool' : name === 'note' ? 'string' : 'int32'
              return `${field}: ${value === null ? `pgsid.NullCheckValue[${type}]()` : `pgsid.KnownCheckValue(${type}(${JSON.stringify(value)}))`}`
            })
            .join(', ') +
          '}',
      )
      const assertions = expected.flatMap((row, index) =>
        Object.entries(row).map(
          ([name, value]) =>
            `if result${value === null ? ', ok' : ''} := results[${index}]["${name}"]; ${value === '22003' ? '!resultDecided(result) || resultCode(result) != "22003"' : value === undefined ? 'resultDecided(result)' : value === null ? '!ok || resultKind(result) != "value" || resultValid(result)' : `resultKind(result) != "value" || !resultValid(result) || resultTrue(result) != ${value}`} {t.Fatalf("${index} ${name}: %+v", result)}`,
        ),
      )
      await writeFile(
        join(directory, 'checks_test.go'),
        `package checks\nimport (\n"testing"\npgsid "github.com/racinette/pgsid/go"\n)\nfunc TestPredicates(t *testing.T) {\nrows := []PublicPredicateChecksCheckInput{${goRows.join(', ')}}\nresults := []map[string]pgsid.CheckEvaluation{}\nfor _, row := range rows {values := map[string]pgsid.CheckEvaluation{}; for _, check := range func() []pgsid.CheckEvaluation {r, e := EvaluatePublicPredicateChecksChecks(row); if e != nil {panic(e)}; return r}() {values[check.Constraint()] = check}; results = append(results,values)}\n${assertions.join('\n')}\n}`,
      )
      await run('go', ['test', './...'], {
        cwd: directory,
        env: process.env,
      })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }, 180_000)

  it('binds the membership subject once in generated validators', async () => {
    const single = {
      ...table,
      constraints: table.constraints.filter((item) => item.name === 'computed_subject'),
    }
    const directory = await mkdtemp(join(tmpdir(), 'pgsid-membership-subject-'))
    try {
      const evaluate = (
        await importTypescriptChecks(directory, renderTypescriptSchemaCheckArtifacts([single]))
      ).evaluatePublicPredicateChecksChecks as (row: Row) => { result: CheckResult }[]
      let reads = 0
      expect(
        evaluate({
          get amount() {
            reads++
            return 0
          },
        })[0]!.result,
      ).toEqual({ ok: true, value: true })
      expect(reads).toBe(1)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }, 180_000)

  it('preserves PostgreSQL range expansion and repeated subject evaluation', async () => {
    for (const [sql, expanded] of [
      ['amount BETWEEN other AND 1', 'amount >= other AND amount <= 1'],
      ['amount NOT BETWEEN other AND 1', 'amount < other OR amount > 1'],
      [
        'amount BETWEEN SYMMETRIC other AND 1',
        '(amount >= other AND amount <= 1) OR (amount >= 1 AND amount <= other)',
      ],
      [
        'amount NOT BETWEEN SYMMETRIC other AND 1',
        '(amount < other OR amount > 1) AND (amount < 1 OR amount > other)',
      ],
    ]) {
      const bind = (sql: string) =>
        lowerTableCheck(table, { name: 'range', type: 'check', definition: `CHECK (${sql})` })!
          .expression
      expect(bind(sql!)).toEqual({
        kind: 'eval-scalar',
        expression: { kind: 'check', type: 'pg_catalog.bool', expression: bind(expanded!) },
      })
    }
    const single = {
      ...table,
      constraints: [
        {
          ...table.constraints[0]!,
          name: 'range',
          type: 'check' as const,
          definition: 'CHECK ((amount + 1) BETWEEN other AND 1)',
        },
      ],
    }
    const directory = await mkdtemp(join(tmpdir(), 'pgsid-range-subject-'))
    try {
      const evaluate = (
        await importTypescriptChecks(directory, renderTypescriptSchemaCheckArtifacts([single]))
      ).evaluatePublicPredicateChecksChecks as (row: Row) => { result: CheckResult }[]
      // The expansion evaluates the subject again, but a supplied value is read once.
      for (const [amount, expected, expectedReads] of [
        [0, true, 1],
        [-2, false, 1],
      ] as const) {
        let reads = 0
        expect(
          evaluate({
            other: 0,
            get amount() {
              reads++
              return amount
            },
          })[0]!.result,
        ).toEqual({ ok: true, value: expected })
        expect(reads).toBe(expectedReads)
      }
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }, 180_000)

  it('preserves existing type and collation boundaries for ranges', () => {
    const host = {
      columns: [
        ...table.columns,
        { name: 'plain', typeName: 'text', collationByCodePoint: false },
        { name: 'tiny', typeName: 'smallint', collationByCodePoint: false },
      ],
    }
    for (const [sql, expanded] of [
      ["plain BETWEEN 'a' AND 'z'", "plain >= 'a' AND plain <= 'z'"],
      ['tiny BETWEEN 0 AND 1', 'tiny >= 0 AND tiny <= 1'],
    ]) {
      const bind = (sql: string) =>
        lowerTableCheck(host, { name: 'unsupported', type: 'check', definition: `CHECK (${sql})` })!
          .expression
      expect(bind(sql!)).toEqual({
        kind: 'eval-scalar',
        expression: { kind: 'check', type: 'pg_catalog.bool', expression: bind(expanded!) },
      })
      expect(hasUncertain(bind(sql!))).toBe(false)
      expect(prepareCheckRust(bind(sql!)).kind).toBe('supported')
    }
  })

  it('binds array expressions and general quantifiers while keeping invalid or unavailable forms uncertain', () => {
    const host = {
      columns: [
        ...table.columns,
        { name: 'plain', typeName: 'text', collationByCodePoint: false },
        { name: 'items', typeName: 'integer[]', collationByCodePoint: false },
      ],
    }
    for (const sql of [
      'amount = ANY (items)',
      "amount = ANY ('{0,1}'::int4[])",
      'amount = ANY (ARRAY[]::int4[])',
      'amount = ANY (NULL::int4[])',
      'amount = ANY (ARRAY[[0,1],[2,3]])',
      'amount > ANY (ARRAY[0,1])',
      'amount = ALL (ARRAY[0,1])',
    ]) {
      const expression = lowerTableCheck(host, {
        name: 'array',
        type: 'check',
        definition: `CHECK (${sql})`,
      })!.expression
      expect(expression).toMatchObject({
        kind: 'eval-scalar',
        expression: { kind: 'array-quantifier' },
      })
      expect(prepareCheckRust(expression).kind).toBe('supported')
    }
    // Equality under a collation other than C answers NULL and leaves the rest to the provider.
    const collated = lowerTableCheck(host, {
      name: 'collated',
      type: 'check',
      definition: "CHECK(plain IN ('a','b'))",
    })!.expression
    expect(collated.kind).toBe('eval-scalar')
    expect(hasUncertain(collated)).toBe(false)
    for (const [sql, expected] of [
      ['amount = ANY(plain)', { kind: 'uncertain' }],
      ['amount + ANY(items)', { kind: 'uncertain' }],
      ['amount OPERATOR(other.=) ANY(items)', { kind: 'uncertain' }],
    ] as const) {
      expect(
        lowerTableCheck(host, { name: 'unsupported', type: 'check', definition: `CHECK(${sql})` })
          ?.expression,
        sql,
      ).toEqual(expected)
    }
  })
})
