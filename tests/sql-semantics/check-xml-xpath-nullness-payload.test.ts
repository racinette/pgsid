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
import { goCheckResultHelpers } from '../support/go-check-results.js'
import {
  differingChecks,
  serverCheckResults,
  type CheckResult,
} from '../support/check-server-results.js'
import { publicValueConstructors } from './public-value-constructors.js'
import { evaluating } from './check-evaluations.js'
import { writeGoModule } from '../support/go-module.js'
import { listedArraysOf } from '../support/typescript-arrays.js'
import { compositesOf } from '../support/typescript-composites.js'

it('preserves validated partial XML knowledge through public scalars, arrays and records', async () => {
  const pg = await PGlite.create(),
    root = await mkdtemp(join(tmpdir(), 'pgsid-xpath-nullness-payload-')),
    run = promisify(execFile)
  try {
    await pg.exec(`CREATE TYPE xml_null_packet AS(x xml,xs xml[]);
      CREATE TABLE xml_null_payloads(x xml,xs xml[],r xml_null_packet,expected text,bad text,
      CONSTRAINT scalar_null CHECK(x IS NULL),
      CONSTRAINT text_null CHECK((x::text) IS NULL),
      CONSTRAINT document CHECK(x IS DOCUMENT),
      CONSTRAINT array_null CHECK(xs[1] IS NULL),
      CONSTRAINT record_null CHECK((r).x IS NULL),
      CONSTRAINT nested_null CHECK((r).xs[1] IS NULL),
      CONSTRAINT scalar_bytes CHECK(x::text=expected),
      CONSTRAINT array_bytes CHECK(xs[1]::text=expected),
      CONSTRAINT record_bytes CHECK((r).x::text=expected),
      CONSTRAINT coalesced_null CHECK(COALESCE(x,XMLPARSE(DOCUMENT bad)) IS NULL));`)
    const catalog = await snapshotCatalog(pg),
      options = {
        defaultCollation: 'C' as const,
        serverEncoding: 'UTF8' as const,
        xmlOption: 'content' as const,
      }
    const ts = renderTypescriptSchemaCheckArtifacts(
      catalog.tables,
      catalog.domains,
      catalog.domains,
      { executionContext: options, compositeTypeGraph: catalog.compositeTypeGraph },
    )
    const config = parseConfigString(
      'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    go:\n      schema: { outDir: schema }\n',
    )
    const go = renderGoSchemaArtifactsUnder({
      defaultCollation: 'C',
      serverEncoding: 'UTF8',
      xmlOption: 'content',
    })(catalog, config, {}, join(root, 'schema'), 'xmlnull/schema')
    expect(go.diagnostics).toEqual([])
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
    const runtime = await import(pathToFileURL(join(root, 'js/checks-rust/checks.js')).href)
    const internal = internalCheckRows(ts.checks, runtime)
    type Result = {
      constraint: string
      result: CheckResult
    }
    const evaluate = (input: unknown): Result[] =>
      generated.evaluatePublicXmlNullPayloadsChecks(
        listedArraysOf(input, [], compositesOf({ 'public.xml_null_packet': ['x', 'xs'] })),
      )
    const quoted = (value: string) => `"${value.replace(/["\\]/gu, (c) => '\\' + c)}"`
    const arrayText = (value: string | null) => `{${value === null ? 'NULL' : quoted(value)}}`
    const { xml } = await publicValueConstructors()
    // Each public value decides what PostgreSQL decides for it.
    const mismatches: ReturnType<typeof differingChecks> = []
    for (const [x, expected] of [
      ['<a/>', '<a/>'],
      ['plain text', 'plain text'],
      ['<a/><b/>', '0.3333333333333333'],
      [null, '0.3333333333333333'],
    ] as const) {
      const value = x === null ? null : xml(x)
      const results = evaluate({
        x: value,
        xs: [value],
        r: { x: value, xs: [value] },
        expected,
        bad: '<broken',
      })
      expect(results).toHaveLength(10)
      for (const check of results)
        if (!check.result.ok) expect(check.result.error.message).toBeTruthy()
      mismatches.push(
        ...differingChecks(
          JSON.stringify(x),
          Object.fromEntries(results.map((check) => [check.constraint, check.result])),
          await serverCheckResults(pg, 'xml_null_payloads', {
            x,
            xs: arrayText(x),
            r: `(${x === null ? '' : quoted(x)},${quoted(arrayText(x))})`,
            expected,
            bad: '<broken',
          }),
        ),
      )
    }
    expect(mismatches).toEqual([])
    // A value known only to be present, and possibly whether it is a document, is no public value;
    // the evaluator entries take it directly.
    const reference: unknown[] = []
    const outcome = (result: { kind: string }) =>
      result.kind === 'True' || result.kind === 'False'
        ? { ok: true, value: result.kind === 'True' }
        : ['Unknown', 'Unimplemented'].includes(result.kind)
          ? { ok: false, error: expect.objectContaining({ kind: 'database' }) }
          : result
    const stored = (x: unknown) => {
      const cell = runtime.arrayElementFromXml(x)
      const xs = runtime.makeArrayValue({
        elementType: 'pg_catalog.xml',
        elementKind: 45,
        dimensions: [{ lower: 1, length: 1 }],
        elements: [cell],
        nullBitmap: { kind: 'Value', value: false },
      })
      return internal('public.xml_null_payloads', {
        x,
        xs,
        r: runtime.makeCompositeValue({
          typeName: 'public.xml_null_packet',
          fields: [cell, runtime.arrayElementFromArray(xs)],
        }),
        expected: runtime.makeTextValue('0.3333333333333333'),
        bad: runtime.makeTextValue('<broken'),
      })
    }
    for (const document of [
      { kind: 'Value', value: false },
      { kind: 'Value', value: true },
      { kind: 'Unknown' },
    ]) {
      const results = Object.entries(stored(runtime.makeXmlNonNull(document)))
      expect(results).toHaveLength(10)
      for (const [constraint, result] of results) {
        const unknown =
          constraint.endsWith('_bytes') ||
          (constraint === 'document' && document.kind === 'Unknown')
        expect(outcome(result as { kind: string }), constraint).toEqual(
          unknown
            ? { ok: false, error: expect.objectContaining({ kind: 'database' }) }
            : { ok: true, value: constraint === 'document' ? document.value : false },
        )
      }
      reference.push({ document, results: Object.fromEntries(results) })
    }
    // Knowledge that is no boolean, or a present value that is a document but not content, is not
    // XML the server could hold, so what reads it decides nothing.
    for (const [document, content] of [
      [{ kind: 'Null' }, { kind: 'Unknown' }],
      [{ kind: 'Error', value: { state: 1 } }, { kind: 'Unknown' }],
      [
        { kind: 'Value', value: true },
        { kind: 'Value', value: false },
      ],
      [{ kind: 'Unknown' }, { kind: 'Null' }],
      [{ kind: 'Unknown' }, { kind: 'Error', value: { state: 1 } }],
    ])
      for (const [constraint, result] of Object.entries(
        stored(runtime.makeXmlKnowledge(document, content)),
      ))
        expect(outcome(result as { kind: string }), constraint).toEqual({
          ok: false,
          error: expect.objectContaining({ kind: 'database' }),
        })
    // The former payload shapes are not public values.
    const invalid: unknown[] = [
      {},
      null,
      { document: null },
      { document: { kind: 'Null' } },
      { document: { kind: 'Error', value: { state: 1 } } },
      { document: { kind: 'Value', value: 'false' } },
      { document: { kind: 'alien' } },
      { document: { kind: 'Value', value: false } },
      { document: { kind: 'Value', value: true } },
      { document: { kind: 'Unknown' } },
    ]
    invalid.push(
      { document: { kind: 'Value', value: true }, content: { kind: 'Value', value: false } },
      { document: { kind: 'Unknown' }, content: { kind: 'Null' } },
      { document: { kind: 'Unknown' }, content: { kind: 'Error', value: { state: 1 } } },
      { document: { kind: 'Unknown' }, content: { kind: 'Value', value: 'true' } },
    )
    for (const value of invalid) {
      for (const input of [
        { x: { kind: 'NonNull', value } },
        { xs: [{ kind: 'XmlNonNull', value }] },
        { r: { x: { kind: 'XmlNonNull', value } } },
        {
          xs: {
            kind: 'Value',
            value: {
              elementType: 'pg_catalog.xml',
              elementKind: 45,
              dimensions: [{ lower: 1, length: 1 }],
              elements: [{ kind: 'XmlNonNull', value }],
              nullBitmap: { kind: 'Value', value: false },
            },
          },
        },
      ])
        expect(
          () => evaluate({ x: null, xs: null, r: null, expected: null, bad: null, ...input }),
          JSON.stringify({ value, input }),
        ).toThrow(TypeError)
    }
    await writeGoModule(root, 'xmlnull')
    await writeFile(
      join(root, 'schema/public/check_results_test.go'),
      goCheckResultHelpers('public'),
    )
    await writeFile(
      join(root, 'schema/public/xml_null_test.go'),
      `package public
import("testing";"strings";runtime "github.com/racinette/pgsid/go/checkruntime")
func TestXmlKnowledge(t *testing.T){
 expected:="0.3333333333333333";bad:="<broken"
 for _,document:=range []runtime.BoolValue{{Kind:runtime.BoolValueValue,Value:false},{Kind:runtime.BoolValueValue,Value:true},{Kind:runtime.BoolValueUnknown},{Kind:runtime.BoolValueNull},{Kind:runtime.BoolValueError,Error:runtime.MakeSqlError(1)},{Kind:runtime.BoolValueKind(99)}} {
  knowledge:=runtime.XmlKnowledge{Document:document}
  cell:=runtime.ArrayElement{Kind:runtime.ArrayElementXmlNonNull,XmlNonNull:knowledge}
  array:=runtime.ArrayValue{Kind:runtime.ArrayValueValue,Value:runtime.ArrayPayload{ElementType:"pg_catalog.xml",ElementKind:45,Dimensions:[]runtime.ArrayDimension{{Lower:1,Length:1}},Elements:[]runtime.ArrayElement{cell},NullBitmap:runtime.BoolValue{Kind:runtime.BoolValueValue,Value:false}}}
  record:=runtime.CompositeValue{Kind:runtime.CompositeValueValue,Value:runtime.CompositePayload{TypeName:"public.xml_null_packet",Fields:[]runtime.ArrayElement{cell,{Kind:runtime.ArrayElementArray,Array:array.Value}}}}
  input:=publicXmlNullPayloadsCheckInput{X:checkKnownValue(runtime.XmlValue{Kind:runtime.XmlValueNonNull,NonNull:knowledge}),Xs:checkKnownValue(array),R:checkKnownValue(record),Expected:checkKnownValue(expected),Bad:checkKnownValue(bad)}
  invalid:=document.Kind!=runtime.BoolValueUnknown&&document.Kind!=runtime.BoolValueValue
  checks,e:=evaluatePublicXmlNullPayloadsChecks(input)
  if e!=nil{if !invalid{t.Fatal(document,e)};continue}
  if len(checks)!=10{t.Fatal(checks)}
  for _,check:=range checks{
   unknown:=invalid||strings.HasSuffix(check.Constraint(),"_bytes")||check.Constraint()=="document"&&document.Kind==runtime.BoolValueUnknown
   if unknown {if resultDecided(check)||resultReason(check)==""{t.Fatal(document,check)}} else {want:=check.Constraint()=="document"&&document.Value;if !resultDecided(check)||!resultValid(check)||resultTrue(check)!=want||resultCode(check)!=""||resultReason(check)!=""{t.Fatal(document,check)}}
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
    await mkdir('artifacts/goal-checks/xml-xpath-nullness-active', { recursive: true })
    await writeFile(
      'artifacts/goal-checks/xml-xpath-nullness-active/payload-reference.json',
      JSON.stringify(reference, null, 2) + '\n',
    )
  } finally {
    await pg.close()
    await rm(root, { recursive: true, force: true })
  }
}, 600_000)
