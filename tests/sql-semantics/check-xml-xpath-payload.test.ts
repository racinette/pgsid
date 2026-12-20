import { PGlite } from '@electric-sql/pglite'
import { expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { renderTypescriptSchemaCheckArtifacts } from '../../src/codegen/typescript/sql/catalog-checks.js'
import { renderGoSchemaArtifacts } from '../../src/codegen/go/schema.js'
import { parseConfigString } from '../../src/config/loader.js'
import { checkTypescriptArtifacts } from '../../src/codegen/shared/check-rust-transpile.js'
import { internalCheckRows } from '../support/check-entries.js'
import type { CheckResult } from '../support/check-server-results.js'
import { goCheckResultHelpers } from '../support/go-check-results.js'
import { evaluating, malformedInput } from './check-evaluations.js'

it('evaluates public XPath XML payloads and recovers query-invariant rendered storage in Go and TypeScript', async () => {
  const pg = await PGlite.create(),
    root = await mkdtemp(join(tmpdir(), 'pgsid-xml-xpath-payload-')),
    run = promisify(execFile)
  const packet = 'artifacts/goal-checks/xml-xpath-sql-active'
  try {
    await pg.exec(`SET extra_float_digits=1;SET xmloption=CONTENT;
   CREATE TABLE xpath_payloads(v xml,path text,expected text,found bool,amount int,bypass bool,
    CONSTRAINT matches CHECK(CASE WHEN bypass THEN true ELSE (xpath(path,v))[1]::text IS NOT DISTINCT FROM expected END),
    CONSTRAINT present CHECK(CASE WHEN bypass THEN true ELSE xpath_exists(path,v) IS NOT DISTINCT FROM found END),
    CONSTRAINT size CHECK(CASE WHEN bypass THEN true ELSE cardinality(xpath(path,v)) IS NOT DISTINCT FROM amount END));`)
    const capturedPowers = await pg.exec(
      await readFile('tools/check-rust/xpath-power-context.sql', 'utf8'),
    )
    const xpathPowerOfTenBits = capturedPowers
      .flatMap((result) => result.rows)
      .find((row) => 'xpathPowerOfTenBits' in row)!['xpathPowerOfTenBits'] as string[]
    const catalog = await snapshotCatalog(pg),
      options = {
        defaultCollation: 'C' as const,
        serverEncoding: 'UTF8' as const,
        clientEncoding: 'UTF8' as const,
        extraFloatDigits: 1,
        xpathRecursionLimit: 5000,
        xpathPowerOfTenBits,
        // Public XML is text the server reads under the session's xmloption.
        xmlOption: 'content' as const,
      }
    const ts = renderTypescriptSchemaCheckArtifacts(
      catalog.tables,
      catalog.domains,
      catalog.domains,
      { executionContext: options },
    )
    const config = parseConfigString(
      'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    checks: { defaultCollation: C, serverEncoding: UTF8, clientEncoding: UTF8, extraFloatDigits: 1, xpathRecursionLimit: 5000, xpathPowerOfTenBits: ' +
        JSON.stringify(xpathPowerOfTenBits) +
        ' }\n    go:\n      schema: { outDir: schema }\n',
    )
    const go = renderGoSchemaArtifacts(
      catalog,
      config,
      {},
      join(root, 'schema'),
      'xpathpayload/schema',
    )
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
    const module = await import(pathToFileURL(join(root, 'js/checks.js')).href)
    const generated = evaluating(module)
    type Result = {
      constraint: string
      result: CheckResult
    }
    const evaluate = (row: unknown): Result[] => generated.evaluatePublicXpathPayloadsChecks(row)
    const runtime = await import(pathToFileURL(join(root, 'js/checks-rust/checks.js')).href)
    // A check that reports a reason returns it beside its outcome; only the outcome is compared.
    const internal = internalCheckRows(
      ts.checks,
      Object.fromEntries(
        Object.entries(runtime).map(([name, entry]) => [
          name,
          name.includes('Diagnostic')
            ? (...inputs: unknown[]) =>
                (entry as (...inputs: unknown[]) => { outcome: unknown })(...inputs).outcome
            : entry,
        ]),
      ),
      { diagnostic: true },
    )
    // Stored XML known only by its rendering is no public value; the evaluator entry takes it
    // directly.
    const stored = (row: {
      v: unknown
      path: string
      expected: string | null
      found: boolean | null
      amount: number | null
      bypass: boolean
    }) =>
      Object.values(
        internal('public.xpath_payloads', {
          v: row.v,
          path: runtime.makeTextValue(row.path),
          expected:
            row.expected === null ? runtime.textNull() : runtime.makeTextValue(row.expected),
          found: row.found === null ? runtime.boolNull() : runtime.makeBoolValue(row.found),
          amount: row.amount === null ? runtime.int4Null() : runtime.makeInt4Value(row.amount),
          bypass: runtime.makeBoolValue(row.bypass),
        }),
      ) as { kind: string; value?: { state: number } }[]
    const cases: {
      storage: string
      rendered: string
      path: string
      expected: string | null
      found: boolean | null
      amount: number | null
      error: string
      renderedUnknown: boolean
    }[] = []
    let inserts = 0
    for (const raw of [
      '<r a="&amp;"><x/>é😊</r>',
      '<?xml version="1.0" encoding=""?><r/>',
      "<?xml version='a\"b'?><r/>",
      '<?xml version="1.1" standalone="yes"?><r/>',
      '\n\n<r/>',
      'plain',
      '',
    ])
      for (const path of [
        '/',
        '/*',
        '//missing',
        'false()',
        '1 div 3',
        '',
        "number('1e23')",
        "number('1e-323')",
        "string(number('1e-23'))",
      ]) {
        const input = (
          await pg.query<{ storage: string; rendered: string }>(
            'SELECT v::text storage,v rendered FROM(SELECT $1::xml v)input',
            [raw],
          )
        ).rows[0]!
        let expected: string | null = null,
          found: boolean | null = null,
          amount: number | null = null,
          error = ''
        try {
          const result = (
            await pg.query<{ hex: string | null; found: boolean; amount: number }>(
              "SELECT encode(convert_to((xpath($1,$2::xml))[1]::text,'UTF8'),'hex')hex,xpath_exists($1,$2::xml)found,cardinality(xpath($1,$2::xml))amount",
              [path, input.storage],
            )
          ).rows[0]!
          expected = result.hex === null ? null : Buffer.from(result.hex, 'hex').toString('utf8')
          found = result.found
          amount = result.amount
        } catch (e) {
          error = (e as { code: string }).code
        }
        const record = {
          ...input,
          path,
          expected,
          found,
          amount,
          error,
          renderedUnknown: raw.includes("version='a\"b'") && path !== '',
        }
        cases.push(record)
        const native = pg.query('INSERT INTO xpath_payloads VALUES($1::xml,$2,$3,$4,$5,false)', [
          input.storage,
          path,
          expected,
          found,
          amount,
        ])
        if (error) await expect(native).rejects.toMatchObject({ code: error })
        else await native
        inserts++
        // The public value is the stored value's text, read through the input function.
        const row = { v: input.storage, path, expected, found, amount, bypass: false }
        for (const check of evaluate(row)) {
          const shown = JSON.stringify([row, check.constraint])
          if (error)
            expect(check.result, shown).toMatchObject({
              ok: false,
              error: expect.objectContaining({ kind: 'sql', code: error }),
            })
          else expect(check.result, shown).toEqual({ ok: true, value: true })
        }
        for (const check of evaluate({ ...row, bypass: true }))
          expect(check.result).toEqual({ ok: true, value: true })
        const renderedRow = { ...row, v: { kind: 'RenderedText', value: input.rendered } }
        for (const outcome of stored(renderedRow)) {
          if (record.renderedUnknown) expect(outcome).toEqual({ kind: 'Unknown' })
          else if (error)
            expect(outcome).toMatchObject({ kind: 'Error', value: { state: parseInt(error, 36) } })
          else expect(outcome).toEqual({ kind: 'True' })
        }
        for (const outcome of stored({ ...renderedRow, bypass: true }))
          expect(outcome).toEqual({ kind: 'True' })
      }
    const unsupplied = { path: '/*', expected: '<r/>', found: true, amount: 1, bypass: false }
    for (const check of evaluate(unsupplied))
      expect(check.result).toEqual({
        ok: false,
        error: expect.objectContaining({ kind: 'database' }),
      })
    for (const check of evaluate({ ...unsupplied, bypass: true }))
      expect(check.result).toEqual({ ok: true, value: true })
    for (const check of evaluate({ ...unsupplied, v: '<r/>' }))
      expect(check.result).toEqual({ ok: true, value: true })
    // The server refuses a NUL byte in the UTF8 session before it reads any check.
    await expect(
      pg.query('INSERT INTO xpath_payloads(v) VALUES ($1)', ['\0']),
    ).rejects.toMatchObject({ code: '22021' })
    for (const bypass of [false, true])
      for (const check of evaluate({ ...unsupplied, v: '\0', bypass }))
        expect(check.result).toEqual({
          ok: false,
          error: expect.objectContaining({ kind: 'sql', code: '22021' }),
        })
    for (const v of [
      { kind: 'Value', value: '<r/>' },
      { kind: 'RenderedText', value: '<r/>' },
      { kind: 'Value', value: '\0' },
      { kind: 'RenderedText', value: '\ud800' },
    ]) {
      const row = { v, path: '/*', expected: '<r/>', found: true, amount: 1, bypass: false }
      expect(() => evaluate(row)).toThrow(TypeError)
    }
    // UTF-8, which drivers send text in, has no lone surrogate.
    expect(
      module.evaluatePublicXpathPayloadsChecks({
        v: '\ud800',
        path: '/*',
        expected: '<r/>',
        found: true,
        amount: 1,
        bypass: false,
      }),
    ).toEqual(malformedInput('v'))
    for (const file of ['go.mod', 'go.sum'])
      await writeFile(
        join(root, file),
        (await readFile('tests/fixtures/codegen/project/' + file, 'utf8')).replace(
          /^module .+$/mu,
          'module xpathpayload',
        ),
      )
    await writeFile(
      join(root, 'schema/public/check_results_test.go'),
      goCheckResultHelpers('public'),
    )
    await writeFile(
      join(root, 'schema/public/xpath_payload_test.go'),
      `package public
import("testing";"encoding/json";runtime "xpathpayload/schema/public/internal/evaluator/checkruntime")
// A case's value, a nil one NULL.
func given[T any](value *T)checkOptional[T]{if value==nil{return checkNullValue[T]()};return checkKnownValue(*value)}
func TestXPathPayload(t *testing.T){
 var cases []struct{Storage,Rendered,Path string;Expected *string;Found *bool;Amount *int32;Error string;RenderedUnknown bool}
 if err:=json.Unmarshal([]byte(${JSON.stringify(JSON.stringify(cases))}),&cases);err!=nil{t.Fatal(err)}
 bypass:=false
 for _,c:=range cases{for _,rendered:=range []bool{false,true}{
  path:=c.Path;value:=runtime.MakeXmlValue(c.Storage);if rendered{value=runtime.XmlValue{Kind:runtime.XmlValueRenderedText,RenderedText:c.Rendered}}
  input:=publicXpathPayloadsCheckInput{V:checkKnownValue(value),Path:checkKnownValue(path),Expected:given(c.Expected),Found:given(c.Found),Amount:given(c.Amount),Bypass:checkKnownValue(bypass)}
  for _,check:=range func() []checkEvaluation {r, e := evaluatePublicXpathPayloadsChecks(input); if e != nil {panic(e)}; return r}(){r:=check
   if rendered&&c.RenderedUnknown{if resultDecided(r){t.Fatal("rendered source guessed",c,check)}}else if c.Error!=""{if !resultDecided(r)||resultCode(r)!=c.Error{t.Fatal("error lost",c,check)}}else{if !resultDecided(r)||!resultTrue(r){t.Fatal("query result lost",c,check)}}
  }
  bypass=true;input.Bypass=checkKnownValue(bypass);for _,check:=range func() []checkEvaluation {r, e := evaluatePublicXpathPayloadsChecks(input); if e != nil {panic(e)}; return r}(){if !resultDecided(check)||!resultTrue(check){t.Fatal("lazy query reached",c,check)}};bypass=false
 }}
}
`,
    )
    await run('go', ['test', '-p', '1', '-mod=readonly', './schema/...'], {
      cwd: root,
      env: { ...process.env, GOTOOLCHAIN: 'local' },
    }).catch((e: { stdout: string; stderr: string }) => {
      throw Error(e.stdout + e.stderr)
    })
    await mkdir(packet, { recursive: true })
    await writeFile(
      packet + '/payload-reference.json',
      JSON.stringify(
        {
          cases: cases.length,
          inserts,
          renderedUnknown: cases.filter((c) => c.renderedUnknown).length,
          records: cases,
        },
        null,
        2,
      ) + '\n',
    )
    console.info('XPath public payload parity', { cases: cases.length, inserts })
  } finally {
    await pg.close()
    await rm(root, { recursive: true, force: true })
  }
}, 300_000)
