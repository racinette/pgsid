import { strictestDiagnostics } from '../support/strictest-typescript.js'
import { checkTypescriptArtifacts } from '../../src/codegen/shared/check-rust-transpile.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { parse } from 'libpg-query'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import ts from 'typescript'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import {
  catalogCheckGroups,
  lowerDomainCheck,
  lowerTableCheck,
} from '../../src/sql-semantics/catalog-checks.js'
import {
  renderTypescriptSchemaCheckArtifacts,
  typescriptCheckInputHelperNames,
} from '../../src/codegen/typescript/sql/catalog-checks.js'
import { renderGoSchemaCheckArtifacts } from '../../src/codegen/go/sql/catalog-checks.js'
import { goCheckInputHelperNames } from '../../src/codegen/go/sql/check-inputs.js'
import { goDeclarations } from '../support/go-declarations.js'
import { writeGoModule } from '../support/go-module.js'
import { importTypescriptChecks, writeGoChecks } from './check-production.js'
import {
  goCheckEntryTest,
  goCheckResultHelpers,
  writeGoCheckValues,
} from '../support/go-check-results.js'
import { checkEntryCalls } from '../support/check-entries.js'
import { createGoTypeContext } from '../../src/codegen/go/type-mapping.js'
import { renderTypescriptQueryArtifacts } from '../../src/codegen/typescript/query.js'
import { renderGoQueryArtifacts } from '../../src/codegen/go/query.js'
import { planCheckInputs, serverCheckGroups } from '../../src/codegen/shared/check-inputs.js'
import { portableCheckAtoms } from '../../src/codegen/shared/check-atom-support.js'
import { parseConfigString } from '../../src/config/loader.js'
import type { QueryAnalysisItem } from '../../src/query-analysis.js'
import type { WriteValueLineage } from '../../src/query/value-lineage.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { hasUncertain } from '../../scripts/check-measurements/expression-facts.js'
import { type CheckResult, resultValue } from '../support/check-server-results.js'
import { evaluating } from './check-evaluations.js'

const run = promisify(execFile)

const sourceFile = (source: string): ts.SourceFile =>
  ts.createSourceFile('source.ts', source, ts.ScriptTarget.ES2022, true)
// The functions a TypeScript source declares at its top level, and those it exports.
const declaredFunctions = (source: string, exported = false): string[] =>
  sourceFile(source).statements.flatMap((statement) =>
    ts.isFunctionDeclaration(statement) &&
    statement.name &&
    (!exported ||
      (statement.modifiers ?? []).some((item) => item.kind === ts.SyntaxKind.ExportKeyword))
      ? [statement.name.text]
      : [],
  )
// The module a TypeScript source imports each namespace from, by the namespace's name.
const namespaceImports = (source: string): Map<string, string> =>
  new Map(
    sourceFile(source).statements.flatMap((statement) => {
      const bindings = ts.isImportDeclaration(statement)
        ? statement.importClause?.namedBindings
        : undefined
      return bindings &&
        ts.isNamespaceImport(bindings) &&
        ts.isStringLiteral((statement as ts.ImportDeclaration).moduleSpecifier)
        ? [
            [
              bindings.name.text,
              ((statement as ts.ImportDeclaration).moduleSpecifier as ts.StringLiteral).text,
            ] as const,
          ]
        : []
    }),
  )

describe('catalog CHECK lowering', () => {
  let pg: PGlite

  beforeAll(async () => {
    pg = await PGlite.create()
    await parse('SELECT 1')
    await pg.exec(`CREATE TABLE public.regulated (
      id bigint PRIMARY KEY,
      last_name text,
      email text COLLATE "C",
      pattern text,
      plain text,
      amount integer,
      enabled boolean,
      CONSTRAINT id_positive CHECK (id > 0),
      CONSTRAINT email_format CHECK (email ~ '^a+$'),
      CONSTRAINT dynamic_format CHECK (email ~ pattern),
      CONSTRAINT with_unknown CHECK ((email ~ '^a+$') AND amount > 0),
      CONSTRAINT amount_plus CHECK (amount + 1 > 0),
      CONSTRAINT amount_minus CHECK (amount - 1 >= 0),
      CONSTRAINT email_length CHECK (length(email) > 0),
      CONSTRAINT email_excluded CHECK (email <> 'forbidden'),
      CONSTRAINT enabled_equal CHECK (enabled = true),
      CONSTRAINT enabled_unequal CHECK (enabled <> false),
      CONSTRAINT enabled_less CHECK (enabled < true),
      CONSTRAINT enabled_guard CHECK (enabled IS NOT NULL),
      CONSTRAINT ordinary_equality CHECK (plain = 'a'),
      CONSTRAINT catalog_privilege CHECK (has_table_privilege(plain, 'SELECT'))
    )`)
    await pg.exec(`CREATE DOMAIN public.handle AS text COLLATE "C"
      CONSTRAINT handle_format CHECK (VALUE ~ '^a+$')`)
    await pg.exec(`CREATE TABLE public.case_rust (
      amount integer,
      flag boolean,
      note text COLLATE "C",
      CONSTRAINT negative_floor CHECK (amount > -1),
      CONSTRAINT minimum_floor CHECK (amount >= -2147483648),
      CONSTRAINT conditional_check CHECK (
        CASE WHEN flag THEN amount + 1 > 0 ELSE note IS NULL END
      ),
      CONSTRAINT simple_int4 CHECK (CASE amount WHEN 0 THEN flag IS NULL WHEN 1 THEN note IS NULL ELSE amount > 0 END),
      CONSTRAINT simple_bool CHECK (CASE flag WHEN true THEN amount > 0 WHEN false THEN note IS NULL END),
      CONSTRAINT simple_text CHECK (CASE note WHEN 'a' THEN true ELSE note IS NULL END),
      CONSTRAINT scalar_int4 CHECK ((CASE WHEN flag THEN amount + 1 ELSE 0 END) > 0),
      CONSTRAINT scalar_text CHECK ((CASE WHEN flag THEN note ELSE 'a' END) = 'a'),
      CONSTRAINT scalar_bool CHECK ((CASE WHEN amount > 0 THEN flag ELSE true END) = true),
      CONSTRAINT scalar_no_else CHECK ((CASE WHEN flag THEN amount END) IS NULL)
    )`)
    await pg.exec(`CREATE DOMAIN public.short_handle AS public.handle
      CONSTRAINT short_handle_format CHECK (VALUE ~ '^a{1,3}$')`)
    await pg.exec(`CREATE TABLE public.logged (
      plain text,
      CONSTRAINT logfile_unknown CHECK (pg_current_logfile(plain) IS NULL)
    )`)
    await pg.exec(`CREATE TABLE public.logged_empty (
      CONSTRAINT logfile_empty_unknown CHECK (pg_current_logfile() IS NULL)
    )`)
  })

  afterAll(async () => pg.close())

  it('runs supported and undecided checks through generated validators', async () => {
    const catalog = await snapshotCatalog(pg)
    const table = catalog.tables.find(
      (item) => item.schema === 'public' && item.name === 'regulated',
    )!
    const caseTable = catalog.tables.find(
      (item) => item.schema === 'public' && item.name === 'case_rust',
    )!
    const typescript = renderTypescriptSchemaCheckArtifacts([table, caseTable])
    const go = renderGoSchemaCheckArtifacts(
      [table, caseTable],
      'mixed',
      [],
      [],
      catalog,
      parseConfigString(
        'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    go: {}\n',
      ),
      undefined,
      'check-rust-production',
    )
    expect(typescript.rust).not.toBeNull()
    expect(go.rust).not.toBeNull()
    // Each named check is evaluated by a call into its evaluator entry: in TypeScript by the
    // generated source's syntax tree, in Go by a test the Go module below runs over its own.
    const entryCalls = checkEntryCalls(typescript.checks).calls
    const entryConstraints = entryCalls.map((call) => call.constraint)
    expect(entryCalls.map((call) => call.adapter)).toContain('checkRustEvaluate')
    // An entry is a function the translated evaluator's checks module exports, read through the
    // namespace the checks import that module as.
    const evaluatorChecks = checkTypescriptArtifacts(typescript.rustFiles!).find(
      (artifact) => artifact.path === 'checks.ts',
    )!.content
    const entries = new Set(declaredFunctions(evaluatorChecks, true))
    expect(namespaceImports(typescript.checks).get('_checkRust')).toBe('./checks-rust/checks.js')
    for (const call of entryCalls) {
      expect(
        ts.isIdentifier(call.entry.expression) && call.entry.expression.text,
        call.constraint,
      ).toBe('_checkRust')
      expect(entries.has(call.entry.name.text), call.constraint).toBe(true)
    }
    const simple = [
      'simple_int4',
      'simple_bool',
      'simple_text',
      'scalar_int4',
      'scalar_text',
      'scalar_bool',
      'scalar_no_else',
    ]
    for (const name of [
      'email_length',
      'amount_plus',
      'enabled_equal',
      'enabled_less',
      'negative_floor',
      'minimum_floor',
      'conditional_check',
      ...simple,
      'id_positive',
    ])
      expect(entryConstraints).toContain(name)
    const goEntryConstraints = ['email_length', 'amount_minus', 'enabled_unequal', ...simple]

    const directory = await mkdtemp(join(tmpdir(), 'pgsid-check-rust-production-'))
    try {
      await writeFile(join(directory, 'package.json'), '{"type":"module"}\n')
      await writeFile(join(directory, 'checks.ts'), typescript.checks)
      for (const artifact of checkTypescriptArtifacts(typescript.rustFiles!)) {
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
        join(directory, 'checks-rust/checks.ts'),
      ])
      const generated = evaluating(
        await import(pathToFileURL(join(directory, 'js', 'checks.js')).href),
      )
      const result = generated.evaluatePublicRegulatedChecks({ email: 'b', amount: 1 }) as {
        constraint: string
        result: CheckResult
      }[]
      // In the order the server meets them: the check whose planning is undecided here first.
      expect(result.map((item) => item.constraint)).toEqual(
        serverCheckGroups([table], [], [])[0]!.checks.map((item) => item.plan.name),
      )
      expect(result.find((item) => item.constraint === 'email_format')?.result).toEqual({
        ok: true,
        value: false,
      })
      expect(result.find((item) => item.constraint === 'email_length')?.result).toEqual({
        ok: true,
        value: true,
      })
      for (const name of ['amount_plus', 'amount_minus']) {
        expect(result.find((item) => item.constraint === name)?.result).toEqual({
          ok: true,
          value: true,
        })
      }
      for (const amount of [2147483647, -2147483648]) {
        const evaluated = generated.evaluatePublicRegulatedChecks({ amount })
        expect(evaluated).toHaveLength(result.length)
        expect(evaluated).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              result: {
                ok: false,
                error: expect.objectContaining({
                  kind: 'sql',
                  code: '22003',
                  message: expect.any(String),
                }),
              },
            }),
          ]),
        )
      }
      const enabledTrue = generated.evaluatePublicRegulatedChecks({
        enabled: true,
      }) as typeof result
      const enabledFalse = generated.evaluatePublicRegulatedChecks({
        enabled: false,
      }) as typeof result
      for (const name of ['enabled_equal', 'enabled_unequal']) {
        expect(enabledTrue.find((item) => item.constraint === name)?.result).toEqual({
          ok: true,
          value: true,
        })
        expect(enabledFalse.find((item) => item.constraint === name)?.result).toEqual({
          ok: true,
          value: false,
        })
      }
      expect(enabledTrue.find((item) => item.constraint === 'enabled_less')?.result).toEqual({
        ok: true,
        value: false,
      })
      expect(enabledFalse.find((item) => item.constraint === 'enabled_less')?.result).toEqual({
        ok: true,
        value: true,
      })
      expect(enabledTrue.find((item) => item.constraint === 'id_positive')?.result).toEqual({
        ok: false,
        error: expect.objectContaining({ kind: 'database' }),
      })
      expect(
        (generated.evaluatePublicRegulatedChecks({ enabled: null }) as typeof result).find(
          (item) => item.constraint === 'enabled_equal',
        )?.result,
      ).toEqual({ ok: true, value: null })
      expect(
        (generated.evaluatePublicRegulatedChecks({ email: '' }) as typeof result).find(
          (item) => item.constraint === 'email_length',
        )?.result,
      ).toEqual({ ok: true, value: false })
      // Text beyond ASCII converts between encodings neither of which is declared here.
      expect(
        (generated.evaluatePublicRegulatedChecks({ email: '😀' }) as typeof result).find(
          (item) => item.constraint === 'email_length',
        )?.result,
      ).toEqual({
        ok: false,
        error: {
          kind: 'database',
          waits: ['sql.codegen.checks.clientEncoding', 'sql.codegen.checks.serverEncoding'],
          message:
            'How the server converts the text given for email depends on the client and server encodings, which are not declared UTF8.',
        },
      })
      expect(result.find((item) => item.constraint === 'id_positive')?.result).toEqual({
        ok: false,
        error: expect.objectContaining({ kind: 'database' }),
      })
      const nullEmail = generated.evaluatePublicRegulatedChecks({ email: null }) as typeof result
      expect(nullEmail.find((item) => item.constraint === 'email_format')?.result).toEqual({
        ok: true,
        value: null,
      })
      expect(() =>
        generated.evaluatePublicRegulatedChecks({ email: 'a', amount: 2147483648n }),
      ).toThrow(TypeError)
      expect(generated.evaluatePublicRegulatedChecks({ email: 'a', pattern: '(' })).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            result: {
              ok: false,
              error: expect.objectContaining({
                kind: 'sql',
                code: '2201B',
                message: 'invalid regular expression',
              }),
            },
          }),
        ]),
      )
      const conditional = generated.evaluatePublicCaseRustChecks({
        amount: -2,
        flag: false,
        note: null,
      }) as typeof result
      expect(conditional.find((item) => item.constraint === 'negative_floor')?.result).toEqual({
        ok: true,
        value: false,
      })
      expect(conditional.find((item) => item.constraint === 'minimum_floor')?.result).toEqual({
        ok: true,
        value: true,
      })
      expect(conditional.find((item) => item.constraint === 'conditional_check')?.result).toEqual({
        ok: true,
        value: true,
      })
      const lazyCase = generated.evaluatePublicCaseRustChecks({
        amount: 2147483647,
        flag: false,
        note: null,
      }) as typeof result
      expect(lazyCase.find((item) => item.constraint === 'conditional_check')?.result).toEqual({
        ok: true,
        value: true,
      })
      expect(
        generated.evaluatePublicCaseRustChecks({ amount: 2147483647, flag: true, note: null }),
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            constraint: 'conditional_check',
            result: {
              ok: false,
              error: expect.objectContaining({
                kind: 'sql',
                code: '22003',
                message: 'integer out of range',
              }),
            },
          }),
        ]),
      )

      for (const [name, expected] of Object.entries({
        simple_int4: false,
        simple_bool: true,
        simple_text: true,
        scalar_int4: false,
        scalar_text: true,
        scalar_bool: true,
        scalar_no_else: true,
      })) {
        expect(conditional.find((item) => item.constraint === name)?.result).toEqual({
          ok: true,
          value: expected,
        })
      }
      const partialCase = generated.evaluatePublicCaseRustChecks({
        amount: 1,
        flag: true,
      }) as typeof result
      expect(partialCase.find((item) => item.constraint === 'simple_int4')?.result).toEqual({
        ok: false,
        error: expect.objectContaining({ kind: 'database' }),
      })
      expect(partialCase.find((item) => item.constraint === 'scalar_text')?.result).toEqual({
        ok: false,
        error: expect.objectContaining({ kind: 'database' }),
      })
      const nullGuard = generated.evaluatePublicCaseRustChecks({
        amount: 0,
        flag: null,
        note: null,
      }) as typeof result
      expect(nullGuard.find((item) => item.constraint === 'simple_bool')?.result).toEqual({
        ok: true,
        value: null,
      })
      expect(nullGuard.find((item) => item.constraint === 'scalar_no_else')?.result).toEqual({
        ok: true,
        value: true,
      })

      await writeFile(join(directory, 'go.mod'), 'module check-rust-production\n\ngo 1.24\n')
      await writeFile(join(directory, 'checks.go'), go.checks)
      await writeGoCheckValues(directory, 'check-rust-production', go.values)
      await writeFile(join(directory, 'check_results_test.go'), goCheckResultHelpers('mixed'))
      await writeFile(
        join(directory, 'check_entries_test.go'),
        goCheckEntryTest('mixed', goEntryConstraints),
      )
      await mkdir(join(directory, 'evaluator', 'pg_catalog'), { recursive: true })
      await mkdir(join(directory, 'evaluator', 'regexengine'), { recursive: true })
      await mkdir(join(directory, 'evaluator', 'checkruntime'), { recursive: true })
      await mkdir(join(directory, 'evaluator', 'langruntime'), { recursive: true })
      await writeFile(
        join(directory, 'evaluator', 'checkruntime', 'runtime.go'),
        go.rustFiles!.runtime,
      )
      await writeFile(
        join(directory, 'evaluator', 'langruntime', 'runtime.go'),
        go.rustFiles!.language,
      )
      await writeFile(join(directory, 'evaluator', 'checks.go'), go.rustFiles!.checks)
      await writeFile(
        join(directory, 'evaluator', 'pg_catalog', 'operations.go'),
        go.rustFiles!.operations,
      )
      if (go.rustFiles!.regex)
        await writeFile(
          join(directory, 'evaluator', 'regexengine', 'regex.go'),
          go.rustFiles!.regex,
        )
      await writeFile(
        join(directory, 'checks_test.go'),
        `package mixed
import (
  "testing"
  checkruntime "check-rust-production/evaluator/checkruntime"
  pgsid "check-rust-production/pgsid"
)
func TestMixedChecks(t *testing.T) {
  checks := func() []pgsid.CheckEvaluation {r, e := EvaluatePublicRegulatedChecks(PublicRegulatedCheckInput{Email: pgsid.KnownCheckValue("b"), Amount: pgsid.KnownCheckValue(int32(1)), Enabled: pgsid.KnownCheckValue(true)}); if e != nil {panic(e)}; return r}()
  results := map[string]pgsid.CheckEvaluation{}
  for _, check := range checks { results[check.Constraint()] = check }
  if result := results["email_format"]; resultKind(result) != "value" || !resultValid(result) || resultTrue(result) { t.Fatalf("Rust CHECK: %+v", result) }
  if result := results["email_length"]; resultKind(result) != "value" || !resultValid(result) || !resultTrue(result) { t.Fatalf("length CHECK: %+v", result) }
  for _, name := range []string{"amount_plus", "amount_minus"} { if result := results[name]; resultKind(result) != "value" || !resultValid(result) || !resultTrue(result) { t.Fatalf("arithmetic CHECK %s: %+v", name, result) } }
  maxRows := func() []pgsid.CheckEvaluation {r, e := EvaluatePublicRegulatedChecks(PublicRegulatedCheckInput{Amount: pgsid.KnownCheckValue(int32(2147483647))}); if e != nil {panic(e)}; return r}()
  for _, check := range maxRows { if check.Constraint() == "amount_plus" && resultCode(check) != "22003" { t.Fatalf("addition overflow: %+v", check) } }
  minRows := func() []pgsid.CheckEvaluation {r, e := EvaluatePublicRegulatedChecks(PublicRegulatedCheckInput{Amount: pgsid.KnownCheckValue(int32(-2147483648))}); if e != nil {panic(e)}; return r}()
  for _, check := range minRows { if check.Constraint() == "amount_minus" && resultCode(check) != "22003" { t.Fatalf("subtraction overflow: %+v", check) } }
  for _, name := range []string{"enabled_equal", "enabled_unequal"} { if result := results[name]; resultKind(result) != "value" || !resultValid(result) || !resultTrue(result) { t.Fatalf("boolean CHECK %s: %+v", name, result) } }
  if result := results["enabled_less"]; resultKind(result) != "value" || !resultValid(result) || resultTrue(result) { t.Fatalf("boolean ordering CHECK: %+v", result) }
  if result := results["id_positive"]; resultKind(result) != "database" || resultReason(result) != "The check reads the omitted input id." || len(resultWaits(result)) != 0 { t.Fatalf("missing input: %+v", result) }
  empty := func() []pgsid.CheckEvaluation {r, e := EvaluatePublicRegulatedChecks(PublicRegulatedCheckInput{Email: pgsid.KnownCheckValue("")}); if e != nil {panic(e)}; return r}()
  for _, check := range empty { if check.Constraint() == "email_length" && (resultKind(check) != "value" || !resultValid(check) || resultTrue(check)) { t.Fatalf("empty length: %+v", check) } }
  knownId := func() []pgsid.CheckEvaluation {r, e := EvaluatePublicRegulatedChecks(PublicRegulatedCheckInput{Id: pgsid.KnownCheckValue(int64(1))}); if e != nil {panic(e)}; return r}()
  for _, check := range knownId { if check.Constraint() == "id_positive" && (resultKind(check) != "value" || !resultValid(check) || !resultTrue(check)) { t.Fatalf("fallback CHECK: %+v", check) } }
  if _, ok := checkRustInt4(checkKnownValue(int64(2147483648))); ok { t.Fatal("int4 range accepted") }
  if value, ok := checkRustInt4(checkKnownValue(int64(2147483647))); !ok || value.Kind != checkruntime.Int4ValueValue { t.Fatalf("int4 maximum: %+v", value) }
  if value, _, _ := checkRustText(checkNullValue[string](), false, ""); value.Kind != checkruntime.TextValueNull { t.Fatalf("SQL null: %+v", value) }
  incoming, _ := checkRustInt4(checkKnownValue(sqlInteger{Error: "22003"}))
  if incoming.Kind != checkruntime.Int4ValueError { t.Fatalf("input error: %+v", incoming) }
  _, outgoing := checkRustOutcome(checkruntime.CheckOutcome{Kind: checkruntime.CheckOutcomeError, Error: incoming.Error}, nil, "", "", false, nil)
  if sql, ok := outgoing.(interface{ SQLState() string }); !ok || sql.SQLState() != "22003" { t.Fatalf("SQLSTATE round trip: %+v", outgoing) }
  caseRows := func() []pgsid.CheckEvaluation {r, e := EvaluatePublicCaseRustChecks(PublicCaseRustCheckInput{Amount: pgsid.KnownCheckValue(int32(-2)), Flag: pgsid.KnownCheckValue(false), Note: pgsid.NullCheckValue[string]()}); if e != nil {panic(e)}; return r}()
  caseResults := map[string]pgsid.CheckEvaluation{}
  for _, check := range caseRows { caseResults[check.Constraint()] = check }
  if value := caseResults["negative_floor"]; resultKind(value) != "value" || !resultValid(value) || resultTrue(value) { t.Fatalf("negative literal: %+v", value) }
  if value := caseResults["minimum_floor"]; resultKind(value) != "value" || !resultValid(value) || !resultTrue(value) { t.Fatalf("minimum literal: %+v", value) }
  if value := caseResults["conditional_check"]; resultKind(value) != "value" || !resultValid(value) || !resultTrue(value) { t.Fatalf("CASE fallback arm: %+v", value) }
  for name, expected := range map[string]bool{"simple_int4": false, "simple_bool": true, "simple_text": true, "scalar_int4": false, "scalar_text": true, "scalar_bool": true, "scalar_no_else": true} {
    if value := caseResults[name]; resultKind(value) != "value" || !resultValid(value) || resultTrue(value) != expected { t.Fatalf("%s: %+v", name, value) }
  }
  partialCases := func() []pgsid.CheckEvaluation {r, e := EvaluatePublicCaseRustChecks(PublicCaseRustCheckInput{Amount: pgsid.KnownCheckValue(int32(1)), Flag: pgsid.KnownCheckValue(true)}); if e != nil {panic(e)}; return r}()
  for _, check := range partialCases { if (check.Constraint() == "simple_int4" || check.Constraint() == "scalar_text") && resultDecided(check) { t.Fatalf("missing CASE input %s: %+v", check.Constraint(), check) } }
  nullCases := func() []pgsid.CheckEvaluation {r, e := EvaluatePublicCaseRustChecks(PublicCaseRustCheckInput{Amount: pgsid.KnownCheckValue(int32(0)), Flag: pgsid.NullCheckValue[bool](), Note: pgsid.NullCheckValue[string]()}); if e != nil {panic(e)}; return r}()
  for _, check := range nullCases { if check.Constraint() == "simple_bool" && (resultKind(check) != "value" || resultValid(check)) { t.Fatalf("NULL simple CASE: %+v", check) } }
  lazyCase := func() []pgsid.CheckEvaluation {r, e := EvaluatePublicCaseRustChecks(PublicCaseRustCheckInput{Amount: pgsid.KnownCheckValue(int32(2147483647)), Flag: pgsid.KnownCheckValue(false), Note: pgsid.NullCheckValue[string]()}); if e != nil {panic(e)}; return r}()
  for _, check := range lazyCase { if check.Constraint() == "conditional_check" && (resultKind(check) != "value" || !resultValid(check) || !resultTrue(check)) { t.Fatalf("lazy CASE: %+v", check) } }
  selectedCase := func() []pgsid.CheckEvaluation {r, e := EvaluatePublicCaseRustChecks(PublicCaseRustCheckInput{Amount: pgsid.KnownCheckValue(int32(2147483647)), Flag: pgsid.KnownCheckValue(true), Note: pgsid.NullCheckValue[string]()}); if e != nil {panic(e)}; return r}()
  for _, check := range selectedCase { if check.Constraint() == "conditional_check" && resultCode(check) != "22003" { t.Fatalf("selected CASE overflow: %+v", check) } }
}`,
      )
      await run(process.env.PGSID_GO_BINARY ?? 'go', ['test', '.'], {
        cwd: directory,
        env: process.env,
      }).catch((error: { stdout: string; stderr: string }) => {
        throw new Error(error.stdout + error.stderr, { cause: error })
      })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }, 300_000)

  it('binds existing numeric atoms alongside regex checks', async () => {
    const catalog = await snapshotCatalog(pg)
    const table = catalog.tables.find(
      (item) => item.schema === 'public' && item.name === 'regulated',
    )!
    const plans = new Map(
      table.constraints
        .filter((constraint) => constraint.type === 'check')
        .map((constraint) => [constraint.name, lowerTableCheck(table, constraint)]),
    )
    expect(plans.get('email_format')?.inputs).toEqual(['email'])
    expect(plans.get('dynamic_format')?.inputs).toEqual(['email', 'pattern'])
    expect(plans.get('email_length')?.expression).toMatchObject({
      kind: 'eval-scalar',
      expression: {
        kind: 'call',
        call: { kind: 'operator' },
        operands: [{ kind: 'call', call: { kind: 'function' } }, { kind: 'certain' }],
      },
    })
    expect(plans.get('email_excluded')?.expression).toMatchObject({
      kind: 'eval-scalar',
      expression: { kind: 'call', call: { kind: 'operator' } },
    })
    expect(plans.get('enabled_guard')?.expression).toMatchObject({
      kind: 'eval-scalar',
      expression: { kind: 'null-test', operand: { kind: 'input', name: 'enabled' } },
    })
    // A strict call the database computes is NULL where its operand is, and the database's value
    // otherwise.
    expect(plans.get('catalog_privilege')?.expression).toEqual({
      kind: 'eval-scalar',
      expression: {
        kind: 'case',
        type: 'pg_catalog.bool',
        branches: [
          {
            when: {
              kind: 'null-test',
              type: 'pg_catalog.bool',
              negated: false,
              datum: true,
              operand: { kind: 'input', type: 'pg_catalog.text', name: 'plain' },
            },
            then: {
              kind: 'certain',
              expression: { kind: 'boolean', type: 'pg_catalog.bool', value: null },
            },
          },
        ],
        otherwise: {
          kind: 'uncertain',
          type: 'pg_catalog.bool',
          reason: 'context',
          preparation: 'runtime',
        },
      },
    })
    expect(plans.get('catalog_privilege')?.inputs).toEqual(['plain'])
    expect(plans.get('ordinary_equality')?.expression).toMatchObject({
      kind: 'eval-scalar',
      expression: { kind: 'call', call: { collation: 'deterministic' } },
    })
    // A user collation named C is a catalog definition, not the builtin C behavior.
    const foreignC = lowerTableCheck(table, {
      name: 'foreign_c_collation',
      type: 'check',
      definition: `CHECK ((email COLLATE public."C") ~ '^a+$')`,
    })!.expression
    expect(foreignC.kind).toBe('eval-scalar')
    expect(hasUncertain(foreignC)).toBe(false)
    expect(plans.get('with_unknown')?.expression).toMatchObject({
      kind: 'eval-boolean-logic',
      operation: 'and',
      operands: [
        { kind: 'eval-scalar', expression: { kind: 'call', call: { kind: 'operator' } } },
        { kind: 'eval-scalar' },
      ],
    })
    const domain = catalog.domains.find((item) => item.name === 'handle')!
    expect(domain.collationIsC).toBe(true)
    expect(lowerDomainCheck(domain, domain.checks[0]!)?.expression).toMatchObject({
      kind: 'eval-scalar',
      expression: {
        kind: 'call',
        call: { kind: 'operator' },
        operands: [{ kind: 'input', name: 'value' }, { kind: 'certain' }],
      },
    })
    const nested = catalog.domains.find((item) => item.name === 'short_handle')!
    const group = catalogCheckGroups([], catalog.domains, [nested])[0]!
    // The server checks a base domain's constraints first: 'b'::short_handle fails handle_format.
    await expect(pg.query(`SELECT 'b'::short_handle`)).rejects.toThrow('"handle_format"')
    expect(group.checks.map((item) => [item.owner, item.plan.name])).toEqual([
      ['public.handle', 'handle_format'],
      ['public.short_handle', 'short_handle_format'],
    ])
    // The outer CHECK's VALUE is of the base domain, which its stored form relabels to text.
    expect(group.checks.filter((item) => hasUncertain(item.plan.expression))).toEqual([])
  })

  it('preserves CASE behavior and a single scrutinee read in generated validators', async () => {
    const catalog = await snapshotCatalog(pg)
    const caseTable = catalog.tables.find((item) => item.name === 'case_rust')!
    const table = {
      ...caseTable,
      constraints: [
        ...caseTable.constraints.filter(
          (item) => item.name.startsWith('simple_') || item.name.startsWith('scalar_'),
        ),
        {
          ...caseTable.constraints[0]!,
          name: 'simple_once',
          type: 'check' as const,
          definition:
            'CHECK (CASE amount + 1 WHEN 0 THEN true WHEN 1 THEN false ELSE flag IS NULL END)',
        },
      ],
    }
    const rows = [
      { amount: -2, flag: false, note: null },
      { amount: 0, flag: null, note: 'a' },
      { amount: 1, flag: true, note: null },
      { amount: 1, flag: true },
      { flag: false, note: 'a' },
    ]
    const expected = [
      {
        simple_int4: false,
        simple_bool: true,
        simple_text: true,
        scalar_int4: false,
        scalar_text: true,
        scalar_bool: true,
        scalar_no_else: true,
        simple_once: false,
      },
      {
        simple_int4: true,
        simple_bool: null,
        simple_text: true,
        scalar_int4: false,
        scalar_text: true,
        scalar_bool: true,
        scalar_no_else: true,
        simple_once: false,
      },
      {
        simple_int4: true,
        simple_bool: true,
        simple_text: true,
        scalar_int4: true,
        scalar_text: null,
        scalar_bool: true,
        scalar_no_else: false,
        simple_once: false,
      },
      {
        simple_int4: undefined,
        simple_bool: true,
        simple_text: undefined,
        scalar_int4: true,
        scalar_text: undefined,
        scalar_bool: true,
        scalar_no_else: false,
        simple_once: false,
      },
      {
        simple_int4: undefined,
        simple_bool: false,
        simple_text: true,
        scalar_int4: false,
        scalar_text: true,
        scalar_bool: undefined,
        scalar_no_else: true,
        simple_once: undefined,
      },
    ]
    const directory = await mkdtemp(join(tmpdir(), 'pgsid-case-checks-'))
    try {
      const generated = await importTypescriptChecks(
        join(directory, 'typescript'),
        renderTypescriptSchemaCheckArtifacts([table]),
      )
      const evaluate = generated.evaluatePublicCaseRustChecks as (
        row: Record<string, unknown>,
      ) => { constraint: string; result: CheckResult }[]
      for (const [index, row] of rows.entries()) {
        expect(
          Object.fromEntries(
            evaluate(row).map((item) => [item.constraint, resultValue(item.result)]),
          ),
        ).toEqual(expected[index])
      }
      const once = await importTypescriptChecks(
        join(directory, 'once'),
        renderTypescriptSchemaCheckArtifacts([
          {
            ...table,
            constraints: table.constraints.filter((item) => item.name === 'simple_once'),
          },
        ]),
      )
      const evaluateOnce = once.evaluatePublicCaseRustChecks as typeof evaluate
      let reads = 0
      const input = {
        flag: false,
        get amount() {
          reads++
          return 0
        },
      }
      expect(evaluateOnce(input)[0]!.result).toEqual({ ok: true, value: false })
      expect(reads).toBe(1)
      const goDirectory = join(directory, 'go')
      const goCases = renderGoSchemaCheckArtifacts(
        [table],
        'cases',
        [],
        [],
        catalog,
        parseConfigString(
          'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    go: {}\n',
        ),
        undefined,
        'case-checks',
      )
      await writeGoChecks(goDirectory, goCases)
      await writeGoCheckValues(goDirectory, 'case-checks', goCases.values)
      const goRows = rows.map(
        (row) =>
          'PublicCaseRustCheckInput{' +
          Object.entries(row)
            .map(([name, value]) => {
              const field = name[0]!.toUpperCase() + name.slice(1)
              const type = name === 'amount' ? 'int32' : name === 'flag' ? 'bool' : 'string'
              return `${field}: ${value === null ? `pgsid.NullCheckValue[${type}]()` : `pgsid.KnownCheckValue(${type}(${JSON.stringify(value)}))`}`
            })
            .join(', ') +
          '}',
      )
      const assertions = expected.flatMap((row, index) =>
        Object.entries(row).map(
          ([name, value]) =>
            `if result := results[${index}]["${name}"]; ${value === undefined ? 'resultDecided(result)' : value === null ? 'resultKind(result) != "value" || resultValid(result)' : `resultKind(result) != "value" || !resultValid(result) || resultTrue(result) != ${value}`} {t.Fatalf("${index} ${name}: %+v", result)}`,
        ),
      )
      await writeFile(join(goDirectory, 'go.mod'), 'module case-checks\n\ngo 1.24\n')
      await writeFile(join(goDirectory, 'check_results_test.go'), goCheckResultHelpers('cases'))
      await writeFile(
        join(goDirectory, 'checks_test.go'),
        `package cases\nimport (\n"testing"\npgsid "case-checks/pgsid"\n)\nfunc TestCases(t *testing.T) {\nrows := []PublicCaseRustCheckInput{${goRows.join(', ')}}\nresults := []map[string]pgsid.CheckEvaluation{}\nfor _, row := range rows {values := map[string]pgsid.CheckEvaluation{}; for _, check := range func() []pgsid.CheckEvaluation {r, e := EvaluatePublicCaseRustChecks(row); if e != nil {panic(e)}; return r}() {values[check.Constraint()] = check}; results = append(results, values)}\n${assertions.join('\n')}\n}`,
      )
      await run('go', ['test', '.'], {
        cwd: goDirectory,
        env: process.env,
      }).catch((error: { stdout: string; stderr: string }) => {
        throw new Error(error.stdout + error.stderr, { cause: error })
      })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }, 180_000)

  it('keeps a parsed but unavailable atom uncertain at the codegen boundary', async () => {
    const catalog = await snapshotCatalog(pg)
    const table = catalog.tables.find((item) => item.name === 'regulated')!
    const plan = lowerTableCheck(table, {
      name: 'session_check',
      type: 'check',
      definition: 'CHECK (pg_catalog.pg_backend_pid() > 0)',
    })!
    expect(plan.expression).toMatchObject({ kind: 'eval-scalar', expression: { kind: 'call' } })
    expect(portableCheckAtoms(plan.expression)).toMatchObject({
      kind: 'eval-scalar',
      expression: {
        kind: 'call',
        operands: [{ kind: 'uncertain' }, { kind: 'certain' }],
      },
    })
  })

  it('omits input codecs when a CHECK cannot be evaluated locally', async () => {
    const catalog = await snapshotCatalog(pg)
    const table = catalog.tables.find((item) => item.name === 'regulated')!
    // The database computes the whole CHECK over its column: pg_current_logfile is neither strict
    // nor immutable, so no operand tells its value.
    expect(
      (
        await pg.query(
          `SELECT proisstrict AS strict, provolatile AS volatility FROM pg_catalog.pg_proc
           WHERE oid = 'pg_catalog.pg_current_logfile(text)'::pg_catalog.regprocedure`,
        )
      ).rows,
    ).toEqual([{ strict: false, volatility: 'v' }])
    const logged = catalog.tables.find((item) => item.name === 'logged')!
    const plan = lowerTableCheck(
      logged,
      logged.constraints.find((item) => item.name === 'logfile_unknown')!,
    )!
    expect(plan.expression).toEqual({
      kind: 'uncertain',
      preparation: 'runtime',
      reason: 'context',
    })
    expect(plan.inputs).toEqual(['plain'])
    // A table whose CHECK cannot be evaluated locally and whose columns are not read by the
    // evaluator emits no input codecs in TypeScript or Go.
    const unsupported = catalog.tables.find((item) => item.name === 'logged_empty')!
    const typescriptInputs = (source: string) =>
      declaredFunctions(source).filter((name) => typescriptCheckInputHelperNames.includes(name))
    expect(typescriptInputs(renderTypescriptSchemaCheckArtifacts([unsupported]).checks)).toEqual([])
    // The checks of the whole table read their inputs through those helpers.
    expect(typescriptInputs(renderTypescriptSchemaCheckArtifacts([table]).checks)).not.toEqual([])
    const goChecks = (tables: readonly (typeof table)[]) =>
      renderGoSchemaCheckArtifacts(
        tables,
        'main',
        [],
        [],
        catalog,
        parseConfigString(
          'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    go: {}\n',
        ),
        undefined,
        'unsupported-checks',
      ).checks
    const [unsupportedGo, wholeGo] = await goDeclarations([
      goChecks([unsupported]),
      goChecks([table]),
    ])
    const goInputs = (declared: { functions: string[] }) =>
      declared.functions.filter((name) => goCheckInputHelperNames.includes(name))
    expect(goInputs(unsupportedGo!)).toEqual([])
    expect(unsupportedGo!.imports).not.toContain('reflect')
    expect(goInputs(wholeGo!)).not.toEqual([])
  })

  it('runs a catalog regex predicate in generated TypeScript and Go', async () => {
    const catalog = await snapshotCatalog(pg)
    const regulated = catalog.tables.find(
      (item) => item.schema === 'public' && item.name === 'regulated',
    )!
    const table = {
      ...regulated,
      constraints: regulated.constraints.filter((item) => item.name === 'email_format'),
    }
    const directory = await mkdtemp(join(tmpdir(), 'pgsid-catalog-check-'))
    try {
      const generated = await importTypescriptChecks(
        join(directory, 'typescript'),
        renderTypescriptSchemaCheckArtifacts([table]),
      )
      const evaluate = generated.evaluatePublicRegulatedChecks as (
        row: Record<string, unknown>,
      ) => { result: CheckResult }[]
      const tsResults = ['a', 'b', null].map((email) => evaluate({ email })[0]!.result)
      expect(tsResults).toEqual([
        { ok: true, value: true },
        { ok: true, value: false },
        { ok: true, value: null },
      ])

      const goDirectory = join(directory, 'go')
      const goCatalog = renderGoSchemaCheckArtifacts(
        [table],
        'main',
        [],
        [],
        catalog,
        parseConfigString(
          'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    go: {}\n',
        ),
        undefined,
        'catalog-check',
      )
      await writeGoChecks(goDirectory, goCatalog)
      await writeGoCheckValues(goDirectory, 'catalog-check', goCatalog.values)
      await writeFile(join(goDirectory, 'check_results.go'), goCheckResultHelpers('main'))
      await writeFile(join(goDirectory, 'go.mod'), 'module catalog-check\n\ngo 1.24\n')
      await writeFile(
        join(goDirectory, 'main.go'),
        `package main
import ("encoding/json"; "os"; pgsid "catalog-check/pgsid")
func main() {
  rows := []PublicRegulatedCheckInput{
    {Email: pgsid.KnownCheckValue("a")},
    {Email: pgsid.KnownCheckValue("b")},
    {Email: pgsid.NullCheckValue[string]()},
  }
  results := []map[string]any{}
  for _, row := range rows {
    checks, err := EvaluatePublicRegulatedChecks(row)
    if err != nil { panic(err) }
    results = append(results, resultPlain(checks[0]))
  }
  if err := json.NewEncoder(os.Stdout).Encode(results); err != nil { panic(err) }
}
`,
      )
      const { stdout } = await run(process.env.PGSID_GO_BINARY ?? 'go', ['run', '.'], {
        cwd: goDirectory,
        env: { ...process.env, GOCACHE: join(sharedTempDirectory, 'pgsid-sql-semantics-go-cache') },
      })
      expect(JSON.parse(stdout)).toEqual(tsResults)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }, 180_000)

  it('keeps absent entity fields uncertain in both generated targets', async () => {
    const catalog = await snapshotCatalog(pg)
    const table = catalog.tables.find(
      (item) => item.schema === 'public' && item.name === 'regulated',
    )!
    const directory = await mkdtemp(join(tmpdir(), 'pgsid-entity-check-'))
    try {
      const generated = await importTypescriptChecks(
        join(directory, 'typescript'),
        renderTypescriptSchemaCheckArtifacts([table]),
      )
      const evaluateExtra = generated.evaluatePublicRegulatedChecks as (
        row: Record<string, unknown>,
      ) => { constraint: string; result: CheckResult }[]
      const tsResults = [
        {},
        { email: null },
        { email: 'b' },
        { email: 'a' },
        { email: 'a', amount: -1 },
        { email: 'a', amount: 1 },
        { email: '' },
      ].map(evaluateExtra)
      expect(
        tsResults.map((row) => row.find((item) => item.constraint === 'email_format')?.result),
      ).toEqual([
        { ok: false, error: expect.objectContaining({ kind: 'database' }) },
        { ok: true, value: null },
        { ok: true, value: false },
        { ok: true, value: true },
        { ok: true, value: true },
        { ok: true, value: true },
        { ok: true, value: false },
      ])
      expect(
        tsResults.map((row) => row.find((item) => item.constraint === 'with_unknown')?.result),
      ).toEqual([
        { ok: false, error: expect.objectContaining({ kind: 'database' }) },
        { ok: false, error: expect.objectContaining({ kind: 'database' }) },
        { ok: true, value: false },
        { ok: false, error: expect.objectContaining({ kind: 'database' }) },
        { ok: true, value: false },
        { ok: true, value: true },
        { ok: true, value: false },
      ])
      expect(tsResults.at(-1)?.find((item) => item.constraint === 'email_length')?.result).toEqual({
        ok: true,
        value: false,
      })
      expect(evaluateExtra({}).find((item) => item.constraint === 'enabled_guard')?.result).toEqual(
        { ok: false, error: expect.objectContaining({ kind: 'database' }) },
      )
      expect(
        evaluateExtra({ enabled: null }).find((item) => item.constraint === 'enabled_guard')
          ?.result,
      ).toEqual({ ok: true, value: false })
      expect(
        evaluateExtra({ enabled: true }).find((item) => item.constraint === 'enabled_guard')
          ?.result,
      ).toEqual({ ok: true, value: true })
      expect(
        evaluateExtra({ id: -1n }).find((item) => item.constraint === 'id_positive')?.result,
      ).toEqual({ ok: true, value: false })

      const go = renderGoSchemaCheckArtifacts(
        [table],
        'main',
        [],
        [],
        catalog,
        parseConfigString(
          'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    go: {}\n',
        ),
        undefined,
        'entity-check',
      )
      const [entityDeclarations] = await goDeclarations([go.checks])
      expect(entityDeclarations!.structs['PublicRegulatedCheckInput']).toMatchObject({
        Id: 'pgsid.CheckValue[int64]',
        LastName: 'pgsid.CheckValue[string]',
      })
      const goSource = `package main
import ("encoding/json"; "os"; pgsid "entity-check/pgsid")
func main() {
  rows := []PublicRegulatedCheckInput{
    {},
    {Email: pgsid.NullCheckValue[string]()},
    {Email: pgsid.KnownCheckValue("b")},
    {Email: pgsid.KnownCheckValue("a")},
    {Email: pgsid.KnownCheckValue("a"), Amount: pgsid.KnownCheckValue(int32(-1))},
    {Email: pgsid.KnownCheckValue("a"), Amount: pgsid.KnownCheckValue(int32(1))},
    {Email: pgsid.KnownCheckValue("")},
  }
  results := [][]map[string]any{}
  for _, row := range rows {
    checks := []map[string]any{}
    for _, check := range func() []pgsid.CheckEvaluation {r, e := EvaluatePublicRegulatedChecks(row); if e != nil {panic(e)}; return r}() {
      checks = append(checks, map[string]any{"constraint": check.Constraint(), "result": resultPlain(check)})
    }
    results = append(results, checks)
  }
  if err := json.NewEncoder(os.Stdout).Encode(results); err != nil { panic(err) }
  failures := []bool{}
  for _, input := range []PublicRegulatedCheckInput{{}, {Email: pgsid.KnownCheckValue("b")}, {Email: pgsid.KnownCheckValue("a")}, {Email: pgsid.NullCheckValue[string]()}, {Id: pgsid.KnownCheckValue(int64(-1))}, {Id: pgsid.KnownCheckValue(int64(1)), Amount: pgsid.KnownCheckValue(int32(-1))}} {
    failures = append(failures, ValidatePublicRegulatedChecks(input) != nil)
  }
  if err := json.NewEncoder(os.Stdout).Encode(failures); err != nil { panic(err) }
}
`
      await writeGoChecks(directory, go)
      await writeGoCheckValues(directory, 'entity-check', go.values)
      await writeFile(join(directory, 'check_results.go'), goCheckResultHelpers('main'))
      await writeFile(join(directory, 'go.mod'), 'module entity-check\n\ngo 1.24\n')
      await writeFile(join(directory, 'main.go'), goSource)
      const { stdout } = await run(process.env.PGSID_GO_BINARY ?? 'go', ['run', '.'], {
        cwd: directory,
        env: { ...process.env, GOCACHE: join(sharedTempDirectory, 'pgsid-sql-semantics-go-cache') },
      })
      const [goLine, failuresLine] = stdout.trim().split('\n')
      const goResults = JSON.parse(goLine!) as { constraint: string; result: unknown }[][]
      // Each result is the TypeScript one, an undecided one with the same reason and waits.
      for (const constraint of ['email_format', 'with_unknown', 'email_length'])
        expect(
          goResults.map((row) => row.find((item) => item.constraint === constraint)?.result),
        ).toEqual(
          tsResults.map((row) => row.find((item) => item.constraint === constraint)?.result),
        )
      // Undecided checks on omitted columns are skipped so definite failures on supplied columns
      // (bad email, negative id, negative amount) are still reported.
      expect(JSON.parse(failuresLine!)).toEqual([false, true, false, false, true, true])
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }, 180_000)

  it('types partial Go fields with the configured SQL null representation', async () => {
    const catalog = await snapshotCatalog(pg)
    const table = catalog.tables.find((item) => item.name === 'regulated')!
    const config = parseConfigString(
      'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    go:\n      nulls: structs\n',
    )
    const context = createGoTypeContext('example.com/typed', config, catalog, 'public')
    const checks = renderGoSchemaCheckArtifacts(
      [table],
      'main',
      [],
      [],
      catalog,
      config,
      context,
      'example.com/typed',
    )
    const handle = catalog.domains.find((item) => item.name === 'handle')!
    const standalone = renderGoSchemaCheckArtifacts(
      [],
      'main',
      catalog.domains,
      [handle],
      catalog,
      parseConfigString(
        'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    go: {}\n',
      ),
      undefined,
      'example.com/typed/standalone',
    )
    const standaloneStructs = renderGoSchemaCheckArtifacts(
      [],
      'main',
      catalog.domains,
      [handle],
      catalog,
      config,
      {
        importPath: 'example.com/typed/pgsid/pgx',
        nullsImportPath: 'example.com/typed/pgsid',
      },
      'example.com/typed/standalone',
    )
    const [typedDeclarations, standaloneDeclarations, standaloneStructDeclarations] =
      await goDeclarations([checks.checks, standalone.checks, standaloneStructs.checks])
    expect(typedDeclarations!.structs['PublicRegulatedCheckInput']).toMatchObject({
      Id: 'pgsid.CheckValue[int64]',
      LastName: 'pgsid.CheckValue[string]',
    })
    expect(standaloneDeclarations!.structs['PublicHandleCheckInput']).toEqual({
      Value: 'pgsid.CheckValue[string]',
    })
    expect(standaloneStructDeclarations!.structs['PublicHandleCheckInput']).toEqual({
      Value: 'pgsid.CheckValue[string]',
    })
    const directory = await mkdtemp(join(tmpdir(), 'pgsid-typed-check-'))
    try {
      await mkdir(join(directory, 'pgsid'))
      await mkdir(join(directory, 'standalone'))
      await writeFile(join(directory, 'go.mod'), 'module example.com/typed\n\ngo 1.24\n')
      await writeGoCheckValues(
        directory,
        'example.com/typed',
        new Set([...checks.values, ...standaloneStructs.values]),
      )
      await writeGoChecks(directory, checks)
      await writeGoChecks(join(directory, 'standalone'), standaloneStructs)
      await writeFile(join(directory, 'main.go'), 'package main\nfunc main() {}\n')
      await writeFile(
        join(directory, 'checks_test.go'),
        `package main
import (
  "testing"
  pgsid "example.com/typed/pgsid"
)
func TestPartialCheckInputs(t *testing.T) {
  validate := ValidatePublicRegulatedChecks
  if err := validate(PublicRegulatedCheckInput{}); err != nil { t.Fatal(err) }
  nullEmail := PublicRegulatedCheckInput{Email: pgsid.NullCheckValue[string]()}
  if err := validate(nullEmail); err != nil { t.Fatal(err) }
  badEmail := PublicRegulatedCheckInput{Email: pgsid.KnownCheckValue("b")}
  if err := validate(badEmail); err == nil { t.Fatal("expected CHECK failure for bad email") }
  negative := PublicRegulatedCheckInput{Id: pgsid.KnownCheckValue(int64(1)), Amount: pgsid.KnownCheckValue(int32(-1))}
  if err := validate(negative); err == nil { t.Fatal("expected CHECK failure") }
}
`,
      )
      await run(process.env.PGSID_GO_BINARY ?? 'go', ['test', './...'], {
        cwd: directory,
        env: { ...process.env, GOCACHE: join(sharedTempDirectory, 'pgsid-sql-semantics-go-cache') },
      })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }, 180_000)

  it('validates known INSERT inputs before generated query execution', async () => {
    const catalog = await snapshotCatalog(pg)
    const sql = 'INSERT INTO public.regulated (email, amount) VALUES ($1, $2)'
    const statement = (await parse(sql)).stmts?.[0]?.stmt
    expect(statement).toBeDefined()
    const target = { schema: 'public', relation: 'regulated', column: 'email' }
    const writes: WriteValueLineage[] = [
      {
        target,
        source: 'insert',
        partial: false,
        value: { kind: 'parameter', number: 1, resolvedType: 'text' },
      },
      {
        target: { ...target, column: 'amount' },
        source: 'insert',
        partial: false,
        value: { kind: 'parameter', number: 2, resolvedType: 'integer' },
      },
    ]
    const plans = planCheckInputs(statement!, writes, catalog, ['text', 'integer'])
    expect(plans).toHaveLength(1)
    expect(
      plans[0]!.columns
        .map(({ name, parameter }) => ({ name, parameter }))
        .sort((left, right) => left.parameter - right.parameter),
    ).toEqual([
      { name: 'email', parameter: 1 },
      { name: 'amount', parameter: 2 },
    ])
    const item = {
      query: {
        id: 'checks.sql#InsertRegulated',
        path: 'checks.sql',
        name: 'InsertRegulated',
        routes: [],
        analysisHash: 'insert',
        semanticHash: 'insert',
        definition: {
          name: 'InsertRegulated',
          command: 'exec',
          hash: 'insert',
          sql,
          stmt: statement,
          parameters: [
            { name: 'email', index: 1, occurrences: [] },
            { name: 'amount', index: 2, occurrences: [] },
          ],
          replacements: [],
          dimensions: { parameters: new Map(), columns: new Map() },
          annotationStart: 0,
          annotationEnd: 0,
          sourceStart: 0,
          sourceEnd: sql.length,
        },
      },
      description: { columns: [], columnTypes: [], params: 2, parameterTypes: ['text', 'integer'] },
      contract: {
        outputs: [],
        params: [
          { number: 1, notNull: false },
          { number: 2, notNull: false },
        ],
        paramRejectionSets: [],
        outputPresenceGroups: [],
        alwaysRaises: false,
      },
      contractGate: { kind: 'agreed' },
      rawLineage: null,
      writeLineage: writes,
      lineageGate: { kind: 'agreed' },
      dependencies: [],
      diagnostics: [],
      cacheKey: 'insert',
      resultHash: 'insert',
    } as QueryAnalysisItem
    const config = parseConfigString(
      'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    typescript: {}\n    go: {}\n',
    )
    const typescript = renderTypescriptQueryArtifacts([item], config, {}, { catalog })
    expect(typescript.diagnostics).toEqual([])
    const compiled = ts.transpileModule(typescript.runtime!, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
      reportDiagnostics: true,
    })
    expect(compiled.diagnostics).toEqual([])
    const typesDirectory = await mkdtemp(join(tmpdir(), 'pgsid-check-ts-'))
    try {
      const runtimePath = join(typesDirectory, 'query.ts')
      const typesPath = join(typesDirectory, 'types.d.ts')
      await writeFile(runtimePath, typescript.runtime!)
      await writeFile(typesPath, typescript.types!)
      for (const artifact of checkTypescriptArtifacts(typescript.checkRustFiles!)) {
        const path = join(typesDirectory, 'checks-rust', artifact.path)
        await mkdir(dirname(path), { recursive: true })
        await writeFile(path, artifact.content)
      }
      const program = ts.createProgram([runtimePath, typesPath], {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.NodeNext,
        moduleResolution: ts.ModuleResolutionKind.NodeNext,
        strict: true,
        noEmit: true,
        types: [],
      })
      expect(
        ts
          .getPreEmitDiagnostics(program)
          .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')),
      ).toEqual([])
      await writeFile(join(typesDirectory, 'package.json'), '{"type":"module"}\n')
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
        join(typesDirectory, 'js'),
        runtimePath,
        typesPath,
      ])
      const module = {
        exports: (await import(
          pathToFileURL(join(typesDirectory, 'js', 'query.js')).href
        )) as Record<string, (...args: unknown[]) => Promise<unknown>>,
      }
      let queries = 0
      const db = {
        queryText: async () => {
          queries++
          return { rows: [], rowCount: 1 }
        },
      }
      // The statement leaves the primary key, which has no default, NULL: the server refuses that
      // before any check, whatever the values given, so each row is refused unsent. A value whose
      // reading fails is refused first.
      const nullId = {
        ok: false,
        error: {
          kind: 'sql',
          code: '23502',
          message: 'null value in column "id" of relation "regulated" violates not-null constraint',
          owner: 'public.regulated',
        },
      }
      for (const row of [
        { email: 'b', amount: 1 },
        { email: 'a', amount: -1 },
        { email: 'a', amount: 2147483647 },
        { email: 'a', amount: 1 },
        { email: null, amount: 1 },
      ])
        expect(await module.exports['insertRegulated']!(db, row)).toMatchObject(nullId)
      expect(queries).toBe(0)
    } finally {
      await rm(typesDirectory, { recursive: true, force: true })
    }

    const rustQuery = renderTypescriptQueryArtifacts(
      [item],
      config,
      {},
      {
        catalog,
        checkRustModuleSpecifier: './query.check-rust/checks.js',
      },
    )
    expect(rustQuery.checkRust).not.toBeNull()
    expect([...namespaceImports(rustQuery.runtime!).values()]).toContain(
      './query.check-rust/checks.js',
    )
    const rustDirectory = await mkdtemp(join(tmpdir(), 'pgsid-query-rust-ts-'))
    try {
      await writeFile(join(rustDirectory, 'package.json'), '{"type":"module"}\n')
      await writeFile(join(rustDirectory, 'query.ts'), rustQuery.runtime!)
      for (const artifact of checkTypescriptArtifacts(rustQuery.checkRustFiles!)) {
        const path = join(rustDirectory, 'query.check-rust', artifact.path)
        await mkdir(dirname(path), { recursive: true })
        await writeFile(path, artifact.content)
      }
      await writeFile(join(rustDirectory, 'types.d.ts'), rustQuery.types!)
      expect(
        strictestDiagnostics([
          join(rustDirectory, 'query.ts'),
          join(rustDirectory, 'query.check-rust/checks.ts'),
          join(rustDirectory, 'types.d.ts'),
        ]),
      ).toEqual([])
    } finally {
      await rm(rustDirectory, { recursive: true, force: true })
    }

    const goQuery = renderGoQueryArtifacts([item], config, {}, catalog, 'checks', undefined, {
      executor: true,
      helperImportPath: 'example.com/checks/pgsid/pgx',
    })
    expect(goQuery.diagnostics).toEqual([])
    const [queryDeclarations] = await goDeclarations([goQuery.types!])
    expect(queryDeclarations!.qualified).toContain('pgsidcheck.ReadPublicRegulatedChecks')
    const directory = await mkdtemp(join(tmpdir(), 'pgsid-query-check-'))
    try {
      // The checks the output's statements read their parameters through, beside the helpers.
      const helperDir = join(directory, 'internal', 'pgsidcheck')
      await mkdir(helperDir, { recursive: true })
      await writeGoModule(directory, 'example.com/checks')
      // The queries' check package, as the Go target renders it: with the parameters' reading,
      // and its results in the value package above the helpers.
      const goSupport = renderGoSchemaCheckArtifacts(
        [plans[0]!.table],
        'pgsidcheck',
        [],
        [],
        catalog,
        config,
        undefined,
        'example.com/checks/internal/pgsidcheck',
        false,
        [],
        'example.com/checks/pgsid',
        undefined,
        true,
      )
      expect(goSupport.rust).not.toBeNull()
      await writeFile(join(helperDir, 'checks.go'), goSupport.checks)
      await writeGoCheckValues(directory, 'example.com/checks', goSupport.values)
      await mkdir(join(helperDir, 'evaluator', 'pg_catalog'), { recursive: true })
      await mkdir(join(helperDir, 'evaluator', 'regexengine'), { recursive: true })
      await mkdir(join(helperDir, 'evaluator', 'checkruntime'), { recursive: true })
      await mkdir(join(helperDir, 'evaluator', 'langruntime'), { recursive: true })
      await writeFile(
        join(helperDir, 'evaluator', 'checkruntime', 'runtime.go'),
        goSupport.rustFiles!.runtime,
      )
      await writeFile(
        join(helperDir, 'evaluator', 'langruntime', 'runtime.go'),
        goSupport.rustFiles!.language,
      )
      await writeFile(join(helperDir, 'evaluator', 'checks.go'), goSupport.rustFiles!.checks)
      await writeFile(
        join(helperDir, 'evaluator', 'pg_catalog', 'operations.go'),
        goSupport.rustFiles!.operations,
      )
      if (goSupport.rustFiles!.regex)
        await writeFile(
          join(helperDir, 'evaluator', 'regexengine', 'regex.go'),
          goSupport.rustFiles!.regex,
        )
      await writeFile(join(directory, 'query.go'), goQuery.types!)
      await writeFile(
        join(directory, 'query_test.go'),
        `package checks
import (
  "context"
  "testing"
  pgsid "example.com/checks/pgsid"
)
type fakeDB struct { calls int }
func (db *fakeDB) Exec(context.Context, string, ...any) (struct{}, error) {
  db.calls++
  return struct{}{}, nil
}
type Queries struct { db *fakeDB }
func TestCheckBeforeExec(t *testing.T) {
  db := &fakeDB{}
  queries := &Queries{db: db}
  bad := "b"
  positive := int32(1)
  // The statement leaves the primary key NULL, which the server refuses before any check.
  good := "a"
  negative := int32(-1)
  for _, params := range []InsertRegulatedParams{{Email: &bad, Amount: &positive}, {Email: &good, Amount: &negative}, {Email: &good, Amount: &positive}, {}} {
    err := queries.InsertRegulated(context.Background(), params)
    if null, ok := err.(*pgsid.NotNullViolation); !ok || null.SQLState() != "23502" || null.Column() != "id" || null.Error() != "null value in column \\"id\\" of relation \\"regulated\\" violates not-null constraint" {
      t.Fatalf("params %v: %T %v", params, err, err)
    }
  }
  if db.calls != 0 { t.Fatalf("calls: %d", db.calls) }
}
`,
      )
      await run(process.env.PGSID_GO_BINARY ?? 'go', ['test', './...'], {
        cwd: directory,
        env: { ...process.env, GOCACHE: join(sharedTempDirectory, 'pgsid-sql-semantics-go-cache') },
      })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }, 300_000)
})
