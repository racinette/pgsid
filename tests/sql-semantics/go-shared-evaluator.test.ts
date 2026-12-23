import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { renderGoEvaluators } from '../../src/codegen/go/evaluator.js'
import { buildProject } from '../support/declared-settings.js'
import { goSettings } from '../support/expression-settings.js'
import { goEvaluatorUses } from '../support/go-evaluator.js'
import { writeGoModule } from '../support/go-module.js'

const run = async (command: string, args: string[], cwd: string): Promise<string> =>
  (
    await promisify(execFile)(command, args, { cwd, maxBuffer: 64 * 1024 * 1024 }).catch(
      (error: { stdout: string; stderr: string }) => {
        throw new Error(error.stdout + error.stderr, { cause: error })
      },
    )
  ).stdout

const schema = `CREATE SCHEMA words;
CREATE SCHEMA times;
CREATE SCHEMA docs;
CREATE TABLE counts (n integer NOT NULL CHECK (n > 0));
CREATE TABLE words.entries (word text NOT NULL CHECK (word COLLATE "C" ~ '^[a-z]+[0-9]$'));
CREATE TABLE times.events (at timestamptz NOT NULL CHECK (extract(hour FROM at AT TIME ZONE 'America/New_York') < 12));
CREATE TABLE docs.entries (doc jsonb NOT NULL CHECK (jsonb_path_exists(doc, '$.items[*] ? (@.size > 2)')));
`
const integerSchema = 'CREATE TABLE counts (n integer NOT NULL CHECK (n > 0));\n'
const addCount = '-- name: AddCount :exec\nINSERT INTO counts (n) VALUES (@n);\n'
const isShort = '-- name: IsShort\nSELECT length(@name::text) < 4 AS value;\n'

// Each table's values as the server reads them, with the Go value of the same text.
const values: Record<string, { column: string; type: string; go: string; texts: string[] }> = {
  counts: { column: 'n', type: 'integer', go: 'number(TEXT)', texts: ['1', '0', '-3'] },
  'words.entries': { column: 'word', type: 'text', go: 'TEXT', texts: ['ab1', 'ab', 'A1'] },
  // New York is five hours behind in winter and four in summer.
  'times.events': {
    column: 'at',
    type: 'timestamptz',
    go: 'instant(TEXT)',
    texts: ['2024-01-15T16:30:00Z', '2024-07-15T16:30:00Z', '2024-01-15T17:00:00Z'],
  },
  'docs.entries': {
    column: 'doc',
    type: 'jsonb',
    go: 'document(TEXT)',
    texts: ['{"items":[{"size":3}]}', '{"items":[{"size":1}]}', '{}'],
  },
}

let root: string
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-go-shared-evaluator-'))
})
afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

type Project = {
  schema?: string
  go: string
  // Each module's directory, by its path; a module may require another by its path.
  modules?: Record<string, { directory: string; requires?: string[] }>
}
let projects = 0
async function generate({ schema = integerSchema, go, modules }: Project) {
  const project = join(root, `project-${++projects}`)
  for (const [path, content] of Object.entries({
    'schema.sql': schema,
    'queries/counts.sql': addCount,
    'more/counts.sql': addCount,
    'expressions/names.sql': isShort,
    'pgsid.yaml': `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql, more/*.sql]
  expressions: [expressions/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    go:
${go}`,
  })) {
    await mkdir(dirname(join(project, path)), { recursive: true })
    await writeFile(join(project, path), content)
  }
  const placed = modules ?? { 'example.com/app': { directory: '.' } }
  for (const [path, { directory, requires = [] }] of Object.entries(placed)) {
    await mkdir(join(project, directory), { recursive: true })
    await writeGoModule(join(project, directory), path)
    for (const required of requires)
      await run(
        'go',
        [
          'mod',
          'edit',
          `-require=${required}@v0.0.0`,
          `-replace=${required}=${relative(join(project, directory), join(project, placed[required]!.directory))}`,
        ],
        join(project, directory),
      )
  }
  // What the server this runs against decides regular expressions and zone names by.
  const built = await buildProject({
    baseDirectory: project,
    settings: {
      serverEncoding: 'UTF8',
      timeZone: 'UTC',
      timeZoneAbbreviations: 'Default',
      maxIdentifierBytes: 63,
    },
  })
  expect(built.state.diagnostics).toEqual([])
  for (const { directory } of Object.values(placed)) {
    await run('go', ['build', '-mod=mod', './...'], join(project, directory))
    await run('go', ['vet', '-mod=mod', './...'], join(project, directory))
  }
  const files = (await readdir(project, { recursive: true }))
    .filter((path) => path.endsWith('.go'))
    .sort()
  return {
    project,
    built,
    // The evaluator's packages, wherever a project holds any.
    evaluators: files.filter((path) =>
      /(?:^|\/)(?:checkruntime|langruntime|pg_catalog|regexengine)\//u.test(path),
    ),
    // Each package's translated checks, in an internal package of their own beneath it.
    checks: files.filter((path) => path.endsWith('/evaluator/checks.go')).map(dirname),
  }
}

it("serves packages whose checks use different parts of it from the runtime module's evaluator", async () => {
  const { project, built, evaluators, checks } = await generate({
    schema,
    go: `      schema: { outDir: generated/schema }
      queries: { out: { queries: generated/queries } }
      expressions: { out: { expressions: generated/expressions } }
`,
  })
  // No output holds an evaluator: each package's checks call the runtime module's.
  expect(evaluators).toEqual([])
  expect(checks).toEqual([
    'generated/expressions/names/internal/evaluator',
    'generated/queries/internal/pgsidcheck/evaluator',
    'generated/schema/docs/internal/evaluator',
    'generated/schema/public/internal/evaluator',
    'generated/schema/times/internal/evaluator',
    'generated/schema/words/internal/evaluator',
  ])
  for (const directory of checks)
    expect(await run('gofmt', ['-l', directory], project), directory).toBe('')

  // The translated checks do not depend on the order their users come in.
  const uses = goEvaluatorUses(built)
  expect(uses).toHaveLength(checks.length)
  const inPathOrder = (rendered: { path: string; content: string }[]) =>
    new Map(rendered.map((file) => [file.path, file.content] as const).sort())
  const rendered = inPathOrder(renderGoEvaluators(uses))
  expect(inPathOrder(renderGoEvaluators([...uses].reverse()))).toEqual(rendered)
  for (const [path, content] of rendered)
    expect(built.state.artifacts[path]?.content, path).toBe(content)

  // Each check's answer for each value is the server's, from the schema's package and from the
  // query helpers, which only a package beneath the queries' directory may import.
  const db = await PGlite.create()
  const cases: { name: string; go: string; accepted: boolean }[] = []
  try {
    await db.exec(`SET TIME ZONE 'UTC'; ${schema}`)
    for (const [table, { column, type, go, texts }] of Object.entries(values))
      for (const text of texts) {
        const accepted = await db
          .query(`INSERT INTO ${table} (${column}) VALUES ($1::text::${type})`, [text])
          .then(
            () => true,
            (error: { code?: string }) => {
              expect(error.code, `${table} ${text}`).toBe('23514')
              return false
            },
          )
        const name = `${table.includes('.') ? '' : 'public.'}${table}`
          .split('.')
          .map((part) => part[0]!.toUpperCase() + part.slice(1))
          .join('')
        const field = column[0]!.toUpperCase() + column.slice(1)
        cases.push({
          name: `${table} ${text}`,
          go: `answer(PACKAGE.Evaluate${name}Checks(PACKAGE.${name}CheckInput{${field}: pgsid.KnownCheckValue(${go.replace('TEXT', JSON.stringify(text))})}))`,
          accepted,
        })
      }
  } finally {
    await db.close()
  }
  expect(new Set(cases.map((item) => item.accepted)).size).toBe(2)
  const schemaPackages = ['public', 'words', 'times', 'docs']
  const answers = cases.flatMap(({ name, go, accepted }) =>
    ['helpers', schemaPackages[Object.keys(values).indexOf(name.split(' ')[0]!)]!].map(
      (owner) =>
        `{${JSON.stringify(`${owner}: ${name}`)}, ${go.replaceAll('PACKAGE', owner)}, ${JSON.stringify(String(accepted))}},`,
    ),
  )
  await mkdir(join(project, 'generated/queries/answers'))
  await writeFile(
    join(project, 'generated/queries/answers/answers_test.go'),
    `package answers

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	expressions "example.com/app/generated/expressions/names"
	pgsid "github.com/racinette/pgsid/go"
	helpers "example.com/app/generated/queries/internal/pgsidcheck"
	"example.com/app/generated/schema/docs"
	"example.com/app/generated/schema/public"
	"example.com/app/generated/schema/times"
	"example.com/app/generated/schema/words"
)

func number(text string) int32 {
	value, err := strconv.ParseInt(text, 10, 32)
	if err != nil {
		panic(err)
	}
	return int32(value)
}
func instant(text string) pgsid.Timestamptz {
	return pgsid.MustParseTimestamptz(text)
}
func document(text string) pgsid.JSONB[any] {
	value, err := pgsid.ParseJSONB[any](pgsid.Settings{ServerEncoding: pgsid.Null[pgsid.ServerEncoding]{V: pgsid.ServerEncodingUTF8, Valid: true}}, text)
	if err != nil {
		panic(err)
	}
	return value
}
// What the table's one check says: true or false, or why it has no answer.
func answer[E interface {
	Result() (pgsid.Null[bool], pgsid.CheckFailure)
}](evaluations []E, err error) string {
	if err != nil || len(evaluations) != 1 {
		return fmt.Sprint(len(evaluations), err)
	}
	value, failure := evaluations[0].Result()
	if failure != nil || !value.Valid {
		return fmt.Sprint(value, failure)
	}
	return strconv.FormatBool(value.V)
}
${goSettings('serverSettings', { serverEncoding: 'UTF8', clientEncoding: 'UTF8' })}
func TestAnswers(t *testing.T) {
	for _, item := range []struct{ name, answer, server string }{
${answers.join('\n')}
	} {
		if item.answer != item.server {
			t.Errorf("%s: the server accepts it: %s, the check: %s", item.name, item.server, item.answer)
		}
	}
	for name, short := range map[string]bool{"Ann": true, "Anna": false} {
		value, failure := expressions.IsShort(serverSettings(), expressions.IsShortParams{Name: pgsid.NullFromPtr(&name)})
		if failure != nil || !value.Valid || value.V != short {
			t.Errorf("IsShort %s: %v %v", name, value, failure)
		}
	}
}
func TestExportedApiHasNoEvaluatorTypes(t *testing.T) {
	fset := token.NewFileSet()
	err := filepath.WalkDir("../..", func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if entry.IsDir() {
			base := entry.Name()
			if base == "evaluator" || base == "internal" || base == "answers" {
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		file, err := parser.ParseFile(fset, path, nil, 0)
		if err != nil {
			return err
		}
		hidden := map[string]bool{}
		for _, imp := range file.Imports {
			target, err := strconv.Unquote(imp.Path.Value)
			if err != nil {
				return err
			}
			if strings.HasSuffix(target, "/evaluator") || strings.HasPrefix(target, "github.com/racinette/pgsid/go/") {
				name := filepath.Base(target)
				if imp.Name != nil {
					name = imp.Name.Name
				}
				hidden[name] = true
			}
		}
		if len(hidden) == 0 {
			return nil
		}
		checkExpr := func(owner string, node ast.Node) {
			if node == nil {
				return
			}
			ast.Inspect(node, func(n ast.Node) bool {
				sel, ok := n.(*ast.SelectorExpr)
				if !ok {
					return true
				}
				if id, ok := sel.X.(*ast.Ident); ok && hidden[id.Name] {
					t.Errorf("%s: exported %s exposes evaluator type %s.%s", path, owner, id.Name, sel.Sel.Name)
				}
				return true
			})
		}
		for _, decl := range file.Decls {
			switch d := decl.(type) {
			case *ast.FuncDecl:
				if d.Name.IsExported() {
					checkExpr(d.Name.Name, d.Type)
					if d.Recv != nil {
						checkExpr(d.Name.Name, d.Recv)
					}
				}
			case *ast.GenDecl:
				for _, spec := range d.Specs {
					switch s := spec.(type) {
					case *ast.TypeSpec:
						if s.Name.IsExported() {
							checkExpr(s.Name.Name, s.Type)
						}
					case *ast.ValueSpec:
						for _, name := range s.Names {
							if name.IsExported() && s.Type != nil {
								checkExpr(name.Name, s.Type)
							}
						}
					}
				}
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
`,
  )
  await run('go', ['test', '-mod=mod', '-count=1', './generated/queries/answers'], project)
}, 600_000)

describe('writes each package its checks and no evaluator in every output layout', () => {
  const schemaOut = '      schema: { outDir: generated/schema }\n'
  const cases: (Project & { name: string; checks: string[] })[] = [
    {
      name: 'a schema alone',
      go: schemaOut,
      checks: ['generated/schema/public/internal/evaluator'],
    },
    {
      name: 'queries alone',
      go: '      queries: { out: { queries: generated/queries } }\n',
      checks: ['generated/queries/internal/pgsidcheck/evaluator'],
    },
    {
      name: 'expressions alone',
      go: '      expressions: { out: { expressions: generated/expressions } }\n',
      checks: ['generated/expressions/names/internal/evaluator'],
    },
    {
      name: 'a schema and queries in trees of their own',
      go: `      schema: { outDir: db/schema }
      queries: { out: { queries: app/queries } }
`,
      checks: ['app/queries/internal/pgsidcheck/evaluator', 'db/schema/public/internal/evaluator'],
    },
    {
      name: 'a schema and queries in modules of their own',
      go: `      schema: { outDir: db/schema }
      queries: { out: { queries: app/queries, more: app/more } }
`,
      modules: {
        'example.com/db': { directory: 'db' },
        'example.com/app': { directory: 'app', requires: ['example.com/db'] },
      },
      checks: [
        'app/more/internal/pgsidcheck/evaluator',
        'app/queries/internal/pgsidcheck/evaluator',
        'db/schema/public/internal/evaluator',
      ],
    },
    {
      name: 'queries and expressions in one directory',
      go: `      queries: { out: { queries: generated } }
      expressions: { out: { expressions: generated } }
`,
      checks: ['generated/internal/pgsidcheck/evaluator', 'generated/names/internal/evaluator'],
    },
    {
      name: 'queries and expressions in directories of one module',
      go: `      queries: { out: { queries: generated/queries, more: generated/more } }
      expressions: { out: { expressions: generated/expressions } }
`,
      checks: [
        'generated/expressions/names/internal/evaluator',
        'generated/more/internal/pgsidcheck/evaluator',
        'generated/queries/internal/pgsidcheck/evaluator',
      ],
    },
    {
      name: 'queries and expressions in modules of their own',
      go: `      queries: { out: { queries: app/queries, more: app/more } }
      expressions: { out: { expressions: lib/expressions } }
`,
      modules: {
        'example.com/app': { directory: 'app' },
        'example.com/lib': { directory: 'lib' },
      },
      checks: [
        'app/more/internal/pgsidcheck/evaluator',
        'app/queries/internal/pgsidcheck/evaluator',
        'lib/expressions/names/internal/evaluator',
      ],
    },
    {
      name: 'queries hidden in internal directories',
      go: `      queries: { out: { queries: a/internal/queries, more: b/internal/more } }
`,
      checks: [
        'a/internal/queries/internal/pgsidcheck/evaluator',
        'b/internal/more/internal/pgsidcheck/evaluator',
      ],
    },
    {
      name: 'queries hidden in an internal directory beside expressions that are not',
      go: `      queries: { out: { queries: a/internal/queries } }
      expressions: { out: { expressions: b/expressions } }
`,
      checks: [
        'a/internal/queries/internal/pgsidcheck/evaluator',
        'b/expressions/names/internal/evaluator',
      ],
    },
  ]
  it.each(cases)(
    '$name',
    async ({ checks, ...project }) => {
      const generated = await generate(project)
      expect(generated.evaluators).toEqual([])
      expect(generated.checks).toEqual(checks)
    },
    300_000,
  )
})
