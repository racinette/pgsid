import { PGlite } from '@electric-sql/pglite'
import { expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { renderTypescriptSchemaCheckArtifacts } from '../support/declared-settings.js'
import { renderGoSchemaArtifactsUnder } from '../support/declared-settings.js'
import { parseConfigString } from '../../src/config/loader.js'
import { checkTypescriptArtifacts } from '../../src/codegen/shared/check-rust-transpile.js'
import { internalCheckRows } from '../support/check-entries.js'
import type { CheckResult } from '../support/check-server-results.js'
import { goCheckResultHelpers } from '../support/go-check-results.js'
import { publicValueConstructors } from './public-value-constructors.js'
import { evaluating } from './check-evaluations.js'
import { writeGoModule } from '../support/go-module.js'

it('exposes precise reached XPath requirements through the stable public Go and TypeScript result shape', async () => {
  const pg = await PGlite.create(),
    root = await mkdtemp(join(tmpdir(), 'pgsid-xpath-diagnostic-payload-')),
    run = promisify(execFile)
  try {
    await pg.exec(`CREATE TABLE xpath_reason_payloads(v xml,path text,expected text,flag bool,bypass bool,
      CONSTRAINT matches CHECK(CASE WHEN bypass THEN true ELSE (xpath(path,v))[1]::text=expected END),
      CONSTRAINT shape CHECK(CASE WHEN bypass THEN true ELSE cardinality(xpath(path,v))=1 END),
      CONSTRAINT shape_flag CHECK(CASE WHEN bypass THEN true ELSE cardinality(xpath(path,v))=1 AND flag END),
      CONSTRAINT present CHECK(CASE WHEN bypass THEN true ELSE xpath_exists(path,v) END));
      CREATE TABLE xpath_prepared_payloads(source xml,gate bool,
      CONSTRAINT prepared_path CHECK(CASE WHEN gate THEN true ELSE xpath_exists('[','<r/>'::xml) END),
      CONSTRAINT runtime_path CHECK(CASE WHEN gate THEN true ELSE xpath_exists('[',source) END));`)

    const catalog = await snapshotCatalog(pg),
      options = {
        defaultCollation: 'C' as const,
        serverEncoding: 'UTF8' as const,
        xpathRecursionLimit: 5000,
        // Public XML is a value the server reads under the session's xmloption.
        xmlOption: 'content' as const,
      }
    expect((await pg.query<{ xmloption: string }>('SHOW xmloption')).rows[0]!.xmloption).toBe(
      'content',
    )
    const ts = renderTypescriptSchemaCheckArtifacts(
      catalog.tables,
      catalog.domains,
      catalog.domains,
      { executionContext: options },
    )
    const config = parseConfigString(
      'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    go:\n      schema: { outDir: schema }\n',
    )
    const go = renderGoSchemaArtifactsUnder({
      defaultCollation: 'C',
      serverEncoding: 'UTF8',
      xpathRecursionLimit: 5000,
    })(catalog, config, {}, join(root, 'schema'), 'xpathreason/schema')
    expect(go.diagnostics).toEqual([])
    const tsCalls = [...ts.checks.matchAll(/\b_checkRust\.(evaluateCheck\w+)\s*\(/gu)]
    const goCalls = go.artifacts.flatMap((artifact) => [
      ...artifact.content.matchAll(/\bevaluator\.(EvaluateCheck\w+)\s*\(/gu),
    ])
    // One call for each check, and one for the query prepared_path computes while planning.
    expect(tsCalls).toHaveLength(7)
    expect(goCalls).toHaveLength(7)
    for (const match of [...tsCalls, ...goCalls])
      expect(match[1]).toMatch(/DiagnosticH[a-z0-9]{4}$/u)
    await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
    await symlink(resolve('node_modules'), join(root, 'node_modules'), 'dir')
    await writeFile(join(root, 'checks.ts'), ts.checks)
    for (const artifact of checkTypescriptArtifacts(ts.rustFiles!)) {
      const path = join(root, 'checks-rust', artifact.path)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, artifact.content)
    }
    for (const artifact of go.artifacts) {
      await mkdir(dirname(artifact.path), { recursive: true })
      await writeFile(artifact.path, artifact.content)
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
    ]).catch((e: { stdout: string; stderr: string }) => {
      throw Error(e.stdout + e.stderr)
    })
    const generated = evaluating(await import(pathToFileURL(join(root, 'js/checks.js')).href))
    type Result = {
      owner: string
      constraint: string
      result: CheckResult
    }
    const evaluate = (row: unknown): Result[] =>
      generated.evaluatePublicXpathReasonPayloadsChecks(row)
    const runtime = await import(pathToFileURL(join(root, 'js/checks-rust/checks.js')).href)
    // Each check here returns its outcome with the reason it gives when undecided.
    const internal = internalCheckRows(ts.checks, runtime, { diagnostic: true })
    const { xml } = await publicValueConstructors()
    const base = {
      v: xml('<r/>'),
      path: '1 div 3',
      expected: '0.3333333333333333',
      flag: true,
      bypass: false,
    }
    type Sample = { name: string; row: Record<string, unknown>; unknown: Record<string, string> }
    const reference: unknown[] = []
    const samples: Sample[] = [
      { name: 'formatting', row: base, unknown: { matches: 'extraFloatDigits' } },
      {
        name: 'missing_flag',
        row: { ...base, flag: undefined },
        unknown: { matches: 'extraFloatDigits', shape_flag: '' },
      },
      { name: 'missing_expected', row: { ...base, expected: undefined }, unknown: { matches: '' } },
      {
        name: 'missing_xml',
        row: { ...base, v: undefined },
        unknown: { matches: '', shape: '', shape_flag: '', present: '' },
      },
      {
        name: 'power',
        row: { ...base, path: "number('1e23')" },
        unknown: {
          matches: 'xpathPowerOfTenBits',
          shape: 'xpathPowerOfTenBits',
          shape_flag: 'xpathPowerOfTenBits',
          present: 'xpathPowerOfTenBits',
        },
      },
      { name: 'bypass', row: { ...base, bypass: true }, unknown: {} },
    ]
    // Stored XML known only by its rendering is no public value; its checks name the storage
    // they need.
    const rendered = internal('public.xpath_reason_payloads', {
      v: { kind: 'RenderedText', value: '<?xml version="a"b"?><r/>' },
      path: runtime.makeTextValue('/'),
      expected: runtime.makeTextValue(base.expected),
      flag: runtime.makeBoolValue(true),
      bypass: runtime.makeBoolValue(false),
    }) as Record<string, { outcome: unknown; reason: unknown }>
    expect(Object.keys(rendered).sort()).toEqual(['matches', 'present', 'shape', 'shape_flag'])
    for (const [constraint, { outcome, reason }] of Object.entries(rendered)) {
      expect(outcome, constraint).toEqual({ kind: 'Unknown' })
      expect(runtime.checkRequirementMessage(reason), constraint).toMatchObject({
        kind: 'Value',
        value: expect.stringContaining('original XML storage'),
      })
    }
    reference.push({ name: 'rendered_storage', results: rendered })
    for (const v of [
      { kind: 'RenderedText', value: '<?xml version="a"b"?><r/>' },
      { kind: 'Value', value: '<r/>' },
    ])
      expect(() => evaluate({ ...base, v })).toThrow(TypeError)
    for (const sample of samples) {
      const results = evaluate(sample.row)
      for (const check of results) {
        if (check.constraint in sample.unknown) {
          expect(check.result, sample.name + '_' + check.constraint).toEqual({
            ok: false,
            error: expect.objectContaining({ kind: 'database' }),
          })
          expect(Object.keys(check).sort()).toEqual(['constraint', 'owner', 'relation', 'result'])
          const message = check.result.ok ? undefined : check.result.error.message
          expect(message).toBeTruthy()
          const specific = sample.unknown[check.constraint]!
          if (specific) expect(message).toContain(specific)
          else
            expect(message).not.toMatch(
              /extraFloatDigits|xpathPowerOfTenBits|original XML storage/u,
            )
        } else {
          expect(check.result, sample.name + '_' + check.constraint).toEqual({
            ok: true,
            value: true,
          })
        }
      }
      reference.push({ name: sample.name, results })
    }
    const preparedCases = [
      {
        name: 'missing',
        row: {},
        runtime: { ok: false, error: expect.objectContaining({ kind: 'database' }) },
      },
      { name: 'bypass', row: { gate: true }, runtime: { ok: true, value: true } },
      {
        name: 'reached',
        row: { gate: false, source: xml('<r/>') },
        runtime: { ok: false, error: expect.objectContaining({ kind: 'sql', code: '10608' }) },
      },
      {
        name: 'document',
        row: { gate: false, source: xml('plain') },
        runtime: { ok: false, error: expect.objectContaining({ kind: 'sql', code: '2200M' }) },
      },
      { name: 'null', row: { gate: null, source: null }, runtime: { ok: true, value: null } },
    ]
    for (const sample of preparedCases) {
      const results = generated.evaluatePublicXpathPreparedPayloadsChecks(sample.row) as Result[]
      expect(results.find((c) => c.constraint === 'prepared_path')!.result, sample.name).toEqual({
        ok: false,
        error: expect.objectContaining({ kind: 'sql', code: '10608' }),
      })
      expect(results.find((c) => c.constraint === 'runtime_path')!.result, sample.name).toEqual(
        sample.runtime,
      )
      // The constant path fails as the server prepares the constraint, before any row.
      if (sample.name !== 'missing')
        await expect(
          pg.query('INSERT INTO xpath_prepared_payloads VALUES($1::xml,$2::bool)', [
            sample.row.source == null ? sample.row.source : String(sample.row.source),
            sample.row.gate,
          ]),
          sample.name,
        ).rejects.toMatchObject({ code: '10608' })
      reference.push({ name: 'prepared_' + sample.name, results })
    }
    await writeGoModule(root, 'xpathreason')
    await writeFile(
      join(root, 'schema/public/check_results_test.go'),
      goCheckResultHelpers('public'),
    )
    await writeFile(
      join(root, 'schema/public/xpath_reason_test.go'),
      `package public
import("testing";"strings";runtime "github.com/racinette/pgsid/go/checkruntime")
func TestXPathReasons(t *testing.T){
 path:="1 div 3"; expected:="0.3333333333333333";flag:=true;bypass:=false
 base:=publicXpathReasonPayloadsCheckInput{V:checkKnownValue(runtime.MakeXmlValue("<r/>")),Path:checkKnownValue(path),Expected:checkKnownValue(expected),Flag:checkKnownValue(flag),Bypass:checkKnownValue(bypass)}
 for _,sample:=range []string{"formatting","missing_flag","missing_expected","missing_xml","power","rendered_storage","bypass"}{
  input:=base;wanted:=map[string]string{"matches":"extraFloatDigits"};path="1 div 3";bypass=false
  switch sample{
  case "missing_flag":input.Flag=checkOptional[bool]{};wanted["shape_flag"]=""
  case "missing_expected":input.Expected=checkOptional[string]{};wanted["matches"]=""
  case "missing_xml":input.V=checkOptional[runtime.XmlValue]{};wanted=map[string]string{"matches":"","shape":"","shape_flag":"","present":""}
  case "power":path="number('1e23')";wanted=map[string]string{"matches":"xpathPowerOfTenBits","shape":"xpathPowerOfTenBits","shape_flag":"xpathPowerOfTenBits","present":"xpathPowerOfTenBits"}
  case "rendered_storage":path="/";input.V=checkKnownValue(runtime.XmlValue{Kind:runtime.XmlValueRenderedText,RenderedText:"<?xml version=\\"a\\"b\\"?><r/>"});wanted=map[string]string{"matches":"original XML storage","shape":"original XML storage","shape_flag":"original XML storage","present":"original XML storage"}
  case "bypass":bypass=true;wanted=map[string]string{}
  }
  input.Path=checkKnownValue(path);input.Bypass=checkKnownValue(bypass)
  for _,check:=range func() []checkEvaluation {r, e := evaluatePublicXpathReasonPayloadsChecks(input); if e != nil {panic(e)}; return r}(){text,unknown:=wanted[check.Constraint()]
   if unknown {if resultDecided(check)||resultReason(check)==""{t.Fatal(sample,check)};if text!=""&&!strings.Contains(resultReason(check),text){t.Fatal(sample,check)};if text==""&&(strings.Contains(resultReason(check),"extraFloatDigits")||strings.Contains(resultReason(check),"xpathPowerOfTenBits")||strings.Contains(resultReason(check),"original XML storage")){t.Fatal("spurious reason",sample,check)}}else if !resultDecided(check)||!resultTrue(check)||resultReason(check)!=""{t.Fatal(sample,check)}
  }
 }
}
func TestPreparedXPath(t *testing.T){
 gate:=false
 for _,sample:=range []string{"missing","bypass","reached","document","null"}{
  input:=publicXpathPreparedPayloadsCheckInput{}
  switch sample {
  case "bypass":gate=true;input.Gate=checkKnownValue(gate)
  case "reached":gate=false;input.Gate=checkKnownValue(gate);input.Source=checkKnownValue(runtime.MakeXmlValue("<r/>"))
  case "document":gate=false;input.Gate=checkKnownValue(gate);input.Source=checkKnownValue(runtime.MakeXmlValue("plain"))
  case "null":input.Gate=checkNullValue[bool]();input.Source=checkKnownValue(runtime.XmlNull())
  }
  for _,check:=range func() []checkEvaluation {r, e := evaluatePublicXpathPreparedPayloadsChecks(input); if e != nil {panic(e)}; return r}(){r:=check
   if check.Constraint()=="prepared_path" {if !resultDecided(r)||resultCode(r)!="10608"{t.Fatal(sample,check)}}else{
    switch sample{
    case "missing":if resultDecided(r) {t.Fatal(sample,check)}
    case "bypass":if !resultDecided(r)||!resultValid(r)||!resultTrue(r)||resultCode(r)!=""{t.Fatal(sample,check)}
    case "reached":if !resultDecided(r)||resultCode(r)!="10608"{t.Fatal(sample,check)}
    case "document":if !resultDecided(r)||resultCode(r)!="2200M"{t.Fatal(sample,check)}
    case "null":if !resultDecided(r)||resultValid(r)||resultCode(r)!=""{t.Fatal(sample,check)}
    }
   }
  }
 }
}`,
    )
    await run('go', ['test', '-p', '1', '-mod=readonly', './schema/...'], {
      cwd: root,
      env: { ...process.env, GOTOOLCHAIN: 'local' },
    }).catch((e: { stdout: string; stderr: string }) => {
      throw Error(e.stdout + e.stderr)
    })
    await mkdir('artifacts/goal-checks/xml-xpath-diagnostics-active', { recursive: true })
    await writeFile(
      'artifacts/goal-checks/xml-xpath-diagnostics-active/payload-reference.json',
      JSON.stringify(reference, null, 2) + '\n',
    )
  } finally {
    await pg.close()
    await rm(root, { recursive: true, force: true })
  }
}, 600_000)
