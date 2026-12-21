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
import type { CheckExecutionContext } from '../../src/codegen/shared/check-rust-evaluator.js'
import type { CheckResult } from '../support/check-server-results.js'
import { goCheckResultHelpers } from '../support/go-check-results.js'
import { evaluating } from './check-evaluations.js'
import { writeGoModule } from '../support/go-module.js'

type Evaluation = {
  constraint: string
  result: CheckResult
}

const schema = `CREATE TABLE nul_text(t text,n name,ts text[],
  CONSTRAINT t_check CHECK(length(t)>0),
  CONSTRAINT n_check CHECK(length(n)>0),
  CONSTRAINT ts_check CHECK(cardinality(ts)>0));`

// Each declared session: what the client and server encodings are known to be.
const contexts: Record<string, CheckExecutionContext> = {
  utf8: { defaultCollation: 'C', clientEncoding: 'UTF8', serverEncoding: 'UTF8' },
  client: { defaultCollation: 'C', clientEncoding: 'UTF8' },
  undeclared: { defaultCollation: 'C' },
}
const nul = String.fromCharCode(0)
const texts = { ascii: 'a' + nul + 'b', wide: 'é' + nul, plain: 'é' } as const
const refused = { ok: false, error: expect.objectContaining({ kind: 'sql', code: '22021' }) }
const unknown = { ok: false, error: expect.objectContaining({ kind: 'database' }) }
const passed = { ok: true, value: true }
// The text a NUL byte makes the server refuse, by what is declared of the session. Text beyond
// ASCII converts as the encodings decide, unless both are declared UTF8.
const expected: Record<string, Record<keyof typeof texts, object>> = {
  utf8: { ascii: refused, wide: refused, plain: passed },
  client: { ascii: refused, wide: unknown, plain: unknown },
  undeclared: { ascii: unknown, wide: unknown, plain: unknown },
}

it('refuses text holding a NUL byte as the server does in every target, where the session decides it', async () => {
  const pg = await PGlite.create(),
    root = await mkdtemp(join(tmpdir(), 'pgsid-check-input-refusals-')),
    run = promisify(execFile)
  try {
    await pg.exec(schema)
    const catalog = await snapshotCatalog(pg)
    const nulTable = catalog.tables.filter((table) => table.name === 'nul_text')
    // The server, a UTF8 one in a UTF8 session, refuses every NUL with one message.
    const serverMessages: Record<string, string> = {}
    for (const [name, value] of Object.entries(texts))
      for (const [column, sent] of [
        ['t', value],
        ['n', value],
        ['ts', '{ok,"' + value + '"}'],
      ] as const)
        serverMessages[name + ' ' + column] = await pg
          .query(`INSERT INTO nul_text(${column}) VALUES ($1)`, [sent])
          .then(
            () => 'stored',
            (error: { code: string; message: string }) => error.code + ' ' + error.message,
          )
    const refusal = '22021 invalid byte sequence for encoding "UTF8": 0x00'
    expect(serverMessages).toEqual({
      'ascii t': refusal,
      'ascii n': refusal,
      'ascii ts': refusal,
      'wide t': refusal,
      'wide n': refusal,
      'wide ts': refusal,
      'plain t': 'stored',
      'plain n': 'stored',
      'plain ts': 'stored',
    })
    await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
    await symlink(resolve('node_modules'), join(root, 'node_modules'), 'dir')
    const goPackages: string[] = []
    for (const [label, context] of Object.entries(contexts)) {
      const ts = renderTypescriptSchemaCheckArtifacts(nulTable, [], [], {
        executionContext: context,
      })
      const directory = join(root, 'ts', label)
      await mkdir(directory, { recursive: true })
      await writeFile(join(directory, 'checks.ts'), ts.checks)
      for (const artifact of checkTypescriptArtifacts(ts.rustFiles!)) {
        const path = join(directory, 'checks-rust', artifact.path)
        await mkdir(dirname(path), { recursive: true })
        await writeFile(path, artifact.content)
      }
      const entries = Object.entries(context)
        .map(([key, value]) => `${key}: ${value}`)
        .join(', ')
      const go = renderGoSchemaArtifacts(
        { ...catalog, tables: nulTable },
        parseConfigString(
          `migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    checks: { ${entries} }\n    go:\n      schema: { outDir: ${label} }\n`,
        ),
        {},
        join(root, 'go', label),
        `inputrefusals/${label}`,
      )
      expect(go.diagnostics).toEqual([])
      for (const artifact of go.artifacts) {
        await mkdir(dirname(artifact.path), { recursive: true })
        await writeFile(artifact.path, artifact.content)
      }
      goPackages.push(label)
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
      '--rootDir',
      join(root, 'ts'),
      '--outDir',
      join(root, 'js'),
      ...Object.keys(contexts).map((label) => join(root, 'ts', label, 'checks.ts')),
    ]).catch((e: { stdout: string; stderr: string }) => {
      throw Error(e.stdout + e.stderr)
    })
    const typescript: Record<string, unknown> = {}
    for (const label of Object.keys(contexts)) {
      const generated = evaluating(
        await import(pathToFileURL(join(root, 'js', label, 'checks.js')).href),
      )
      for (const [name, value] of Object.entries(texts)) {
        const results = generated.evaluatePublicNulTextChecks({
          t: value,
          n: value,
          ts: ['ok', value],
        }) as Evaluation[]
        for (const check of results) {
          typescript[`${label} ${name} ${check.constraint}`] = check.result
          // A refused text carries the server's own message.
          if (!check.result.ok && check.result.error.kind === 'sql')
            expect(check.result.error.message, label + ' ' + name).toBe(refusal.slice(6))
        }
      }
    }
    const want = (label: string): Record<string, unknown> =>
      Object.fromEntries(
        Object.entries(texts).flatMap(([name]) =>
          ['n_check', 't_check', 'ts_check'].map((constraint) => [
            `${label} ${name} ${constraint}`,
            expected[label]![name as keyof typeof texts],
          ]),
        ),
      )
    const all = Object.fromEntries(
      Object.keys(contexts).flatMap((label) => Object.entries(want(label))),
    )
    expect(typescript).toEqual(all)
    await writeGoModule(join(root, 'go'), 'inputrefusals')
    const out = join(root, 'go-results')
    await mkdir(out, { recursive: true })
    for (const label of goPackages)
      await writeFile(
        join(root, 'go', label, 'public', 'check_results_test.go'),
        goCheckResultHelpers('public'),
      )
    for (const label of goPackages)
      await writeFile(
        join(root, 'go', label, 'public', 'refusals_test.go'),
        `package public
import ("encoding/json";"os";"path/filepath";"testing";pgsid "github.com/racinette/pgsid/go")

func elements[T any](values []T) []pgsid.Null[T] {
	out := make([]pgsid.Null[T], len(values))
	for index, value := range values {
		out[index] = pgsid.Null[T]{V: value, Valid: true}
	}
	return out
}
func TestRefusals(t *testing.T) {
  results := map[string]map[string]any{}
  for name, value := range map[string]string{"ascii": "a\\x00b", "wide": "\\u00e9\\x00", "plain": "\\u00e9"} {
    text, other := value, "ok"
    checks, err := EvaluatePublicNulTextChecks(PublicNulTextCheckInput{T: pgsid.KnownCheckValue(text), N: pgsid.KnownCheckValue(text), Ts: pgsid.KnownCheckValue(elements([]string{other, text}))})
    if err != nil { t.Fatal(name, err) }
    for _, check := range checks {
      // Each result in the shape of the TypeScript one it is compared with.
      result := map[string]any{"ok": false, "error": map[string]any{"kind": "database"}}
      if resultKind(check) == "unsupported" { result["error"] = map[string]any{"kind": "unsupported"} }
      if resultDecided(check) && resultCode(check) != "" { result["error"] = map[string]any{"kind": "sql", "code": resultCode(check)} } else if resultDecided(check) { result = map[string]any{"ok": true, "value": resultTrue(check)} }
      results["${label} "+name+" "+check.Constraint()] = result
    }
  }
  encoded, _ := json.Marshal(results)
  if err := os.WriteFile(filepath.Join(os.Getenv("REFUSALS_OUT"), "${label}.json"), encoded, 0o644); err != nil { t.Fatal(err) }
}
`,
      )
    await run('go', ['test', '-count=1', '-p', '1', '-mod=readonly', './...'], {
      cwd: join(root, 'go'),
      env: { ...process.env, GOTOOLCHAIN: 'local', REFUSALS_OUT: out },
    }).catch((e: { stdout: string; stderr: string }) => {
      throw Error(e.stdout + e.stderr)
    })
    const goResults: Record<string, unknown> = {}
    for (const label of goPackages)
      Object.assign(goResults, JSON.parse(await readFile(join(out, label + '.json'), 'utf8')))
    expect(goResults).toEqual(all)
  } finally {
    await pg.close()
    await rm(root, { recursive: true, force: true })
  }
}, 600_000)
