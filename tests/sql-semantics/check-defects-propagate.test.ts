import { expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import ts from 'typescript'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { renderTypescriptSchemaCheckArtifacts } from '../support/declared-settings.js'
import { renderGoSchemaCheckArtifacts } from '../support/declared-settings.js'
import { checkTypescriptArtifacts } from '../../src/codegen/shared/check-rust-transpile.js'
import { parseConfigString } from '../../src/config/loader.js'
import { writeGoCheckValues } from '../support/go-check-results.js'
import { evaluating } from './check-evaluations.js'
import { writeGoModule } from '../support/go-module.js'
import { arrayOf } from '../support/typescript-arrays.js'

const run = promisify(execFile)

// A scalar read, an array read element by element, and a NULL test, which reads the value too.
const schema = `CREATE TABLE public.defects (n int4, ns int4[],
  CONSTRAINT n_positive CHECK (n > 0),
  CONSTRAINT ns_known CHECK (ns IS NOT NULL),
  CONSTRAINT ns_present CHECK (cardinality(ns) > 0));`

// A defect reached while a check is evaluated is never reported as the check's outcome, however
// much it looks like an error the server raises: it reaches the caller unchanged.
it('lets a defect raised inside a CHECK evaluation reach the caller in every target', async () => {
  const pg = await PGlite.create()
  const directory = await mkdtemp(join(tmpdir(), 'pgsid-check-defects-'))
  try {
    await pg.exec(schema)
    const catalog = await snapshotCatalog(pg)
    const tables = catalog.tables.filter((item) => item.name === 'defects')
    const typescript = renderTypescriptSchemaCheckArtifacts(tables, [], [], {})

    // The generated TypeScript catches nothing, and throws only a TypeError for a value its type
    // allows that no server input reads. Its switch over the evaluator's outcome has no throw after
    // it: the switch covers every outcome the evaluator's type holds, which compiling the checks
    // below under strict proves, as a function that can end without returning its result does not
    // compile.
    const file = ts.createSourceFile('checks.ts', typescript.checks, ts.ScriptTarget.ES2022, true)
    const throws: string[] = []
    let catches = 0
    const visit = (node: ts.Node): void => {
      if (ts.isCatchClause(node)) catches++
      if (ts.isThrowStatement(node)) {
        const thrown = node.expression
        throws.push(
          ts.isNewExpression(thrown) && ts.isIdentifier(thrown.expression)
            ? thrown.expression.text === 'Error' &&
              thrown.arguments?.[0] &&
              ts.isStringLiteral(thrown.arguments[0])
              ? `Error: ${thrown.arguments[0].text}`
              : thrown.expression.text
            : thrown.getText(file),
        )
      }
      ts.forEachChild(node, visit)
    }
    visit(file)
    expect(catches).toBe(0)
    expect(new Set(throws)).toEqual(new Set(['TypeError']))

    await writeFile(join(directory, 'package.json'), '{"type":"module"}\n')
    await writeFile(join(directory, 'checks.ts'), typescript.checks)
    for (const artifact of checkTypescriptArtifacts(typescript.rustFiles!)) {
      const path = join(directory, 'checks-rust', artifact.path)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, artifact.content)
    }
    await run('node', [
      'node_modules/typescript/bin/tsc',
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
    const generated = evaluating(
      await import(pathToFileURL(join(directory, 'js/checks.js')).href),
    ) as Record<string, (row: object) => unknown>
    // A defect carrying a SQLSTATE, raised by a getter the read reaches: on the column itself, and
    // on an array element.
    const defect = Object.assign(new Error('defect'), { code: '22012' })
    const raising = () => {
      throw defect
    }
    const element = () => {
      const elements = [0]
      const array = arrayOf(elements)
      Object.defineProperty(elements, 0, { get: raising, enumerable: true })
      return array
    }
    const rows: Record<string, object> = {
      scalar: Object.defineProperty({}, 'n', { get: raising, enumerable: true }),
      'array element': { ns: element() },
    }
    for (const [name, row] of Object.entries(rows))
      for (const entry of ['evaluatePublicDefectsChecks', 'validatePublicDefectsChecks']) {
        let caught: unknown = undefined
        try {
          generated[entry]!(row)
        } catch (error) {
          caught = error
        }
        expect(caught, `${entry} ${name}`).toBe(defect)
      }

    // Go: the decide steps recover nothing, so a panic inside a check's evaluation or a NULL test's
    // read reaches the caller as it was raised, even a value of the read fault type. The generated
    // file calls recover nowhere and panics only on an outcome the evaluator cannot give.
    const go = renderGoSchemaCheckArtifacts(
      tables,
      'checks',
      [],
      [],
      catalog,
      parseConfigString(
        'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    go: {}\n',
      ),
      undefined,
      'defects',
    )
    const goDirectory = join(directory, 'go')
    await mkdir(goDirectory, { recursive: true })
    await writeGoModule(goDirectory, 'defects')
    await writeFile(join(goDirectory, 'checks.go'), go.checks)
    await writeGoCheckValues(goDirectory, 'defects', go.values)
    for (const [name, source] of Object.entries(go.rustFiles ?? {})) {
      if (!source) continue
      const path = join(
        goDirectory,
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
    await writeFile(
      join(goDirectory, 'defects_test.go'),
      `package checks

import (
	"go/ast"
	"go/parser"
	"go/token"
	"testing"

	pgsid "github.com/racinette/pgsid/go"
	checkruntime "github.com/racinette/pgsid/go/checkruntime"
)

func raised(t *testing.T, name string, want any, run func()) {
	t.Helper()
	defer func() {
		if got := recover(); got != want {
			t.Errorf("%s: recovered %#v, want %#v", name, got, want)
		}
	}()
	run()
}

func TestDefectsPropagate(t *testing.T) {
	defect := pgsid.NewSQLError("22012", "division by zero")
	fault := &checkReadFault{input: "n", failure: checkruntime.MakeSqlError(${parseInt('22012', 36)})}
	for _, value := range []any{defect, fault} {
		raised(t, "evaluation", value, func() {
			checkRustEvaluate("public.defects", "n_positive", nil, "", nil, func() (checkruntime.CheckOutcome, *checkReadFault) { panic(value) })
		})
		raised(t, "NULL test", value, func() {
			checkRustNullnessRead(checkruntime.MakeBoolValue(false), func() *checkReadFault { panic(value) })
		})
	}
	file, err := parser.ParseFile(token.NewFileSet(), "checks.go", nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	ast.Inspect(file, func(node ast.Node) bool {
		call, ok := node.(*ast.CallExpr)
		if !ok {
			return true
		}
		name, ok := call.Fun.(*ast.Ident)
		if !ok {
			return true
		}
		switch name.Name {
		case "recover":
			t.Error("checks.go recovers a panic")
		case "panic":
			if message, ok := call.Args[0].(*ast.BasicLit); !ok || message.Value != "\\"invalid Rust CHECK outcome\\"" {
				t.Errorf("checks.go panics with %#v", call.Args[0])
			}
		}
		return true
	})
}
`,
    )
    await run('go', ['test', './...'], { cwd: goDirectory, env: process.env }).catch(
      (error: { stdout: string; stderr: string }) => {
        throw new Error(error.stdout + error.stderr, { cause: error })
      },
    )
  } finally {
    await pg.close()
    await rm(directory, { recursive: true, force: true })
  }
}, 240_000)
