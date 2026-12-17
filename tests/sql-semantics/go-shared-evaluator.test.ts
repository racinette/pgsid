import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { renderGoEvaluators } from '../../src/codegen/go/evaluator.js'
import { buildProject } from '../../src/project-runtime.js'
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

// Every Go package beneath a directory with its top-level names and imports, read by Go's parser.
const listing = `package main

import (
	"encoding/json"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

type packageFacts struct {
	Names   []string
	Imports []string
}

func main() {
	facts := map[string]*packageFacts{}
	err := filepath.WalkDir(os.Args[1], func(path string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() || !strings.HasSuffix(path, ".go") {
			return err
		}
		file, err := parser.ParseFile(token.NewFileSet(), path, nil, parser.SkipObjectResolution)
		if err != nil {
			return err
		}
		directory, _ := filepath.Rel(os.Args[1], filepath.Dir(path))
		if facts[directory] == nil {
			facts[directory] = &packageFacts{Names: []string{}, Imports: []string{}}
		}
		found := facts[directory]
		for _, spec := range file.Imports {
			value, _ := strconv.Unquote(spec.Path.Value)
			found.Imports = append(found.Imports, value)
		}
		for _, declaration := range file.Decls {
			switch declaration := declaration.(type) {
			case *ast.FuncDecl:
				found.Names = append(found.Names, declaration.Name.Name)
			case *ast.GenDecl:
				for _, spec := range declaration.Specs {
					switch spec := spec.(type) {
					case *ast.TypeSpec:
						found.Names = append(found.Names, spec.Name.Name)
					case *ast.ValueSpec:
						for _, name := range spec.Names {
							found.Names = append(found.Names, name.Name)
						}
					}
				}
			}
		}
		return nil
	})
	if err != nil {
		panic(err)
	}
	if err := json.NewEncoder(os.Stdout).Encode(facts); err != nil {
		panic(err)
	}
}
`

let root: string
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-go-shared-evaluator-'))
  await mkdir(join(root, 'listing'))
  await writeFile(join(root, 'listing/main.go'), listing)
})
afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

const goPackages = async (directory: string) =>
  JSON.parse(await run('go', ['run', 'main.go', directory], join(root, 'listing'))) as Record<
    string,
    { Names: string[]; Imports: string[] }
  >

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
    'pgsid.yaml': `schema: schema.sql
sql:
  paths: [queries/*.sql, more/*.sql]
  expressions: [expressions/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    # What the server this runs against decides regular expressions and zone names by.
    checks:
      serverEncoding: UTF8
      timeZone: UTC
      timeZoneAbbreviations: Default
      maxIdentifierBytes: 63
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
  const built = await buildProject({ baseDirectory: project })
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
    evaluators: files
      .filter((path) => path.endsWith('/checkruntime/runtime.go'))
      .map((path) => dirname(dirname(path))),
    // Each package's translated checks, in a package of their own beneath it.
    checks: files.filter((path) => path.endsWith('/checkrust/checks.go')).map(dirname),
  }
}

it('shares one evaluator among packages whose checks use different parts of it', async () => {
  const { project, built, evaluators, checks } = await generate({
    schema,
    go: `      schema: { outDir: generated/schema }
      queries: { out: { queries: generated/queries } }
      expressions: { out: { expressions: generated/expressions } }
`,
  })
  // Each output root has its own, in an internal directory only that output's packages import.
  expect(evaluators).toEqual([
    'generated/expressions/internal/checkrust',
    'generated/queries/internal/checkrust',
    'generated/schema/internal/checkrust',
  ])
  expect(checks).toEqual([
    'generated/expressions/names/internal/checkrust',
    'generated/queries/internal/pgsidcheck/checkrust',
    'generated/schema/docs/internal/checkrust',
    'generated/schema/public/internal/checkrust',
    'generated/schema/times/internal/checkrust',
    'generated/schema/words/internal/checkrust',
  ])
  for (const evaluator of evaluators)
    expect(await run('gofmt', ['-l', evaluator], project), evaluator).toBe('')

  // The evaluator does not depend on the order its users come in.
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
	"strconv"
	"testing"
	"time"

	expressions "example.com/app/generated/expressions/names"
	"example.com/app/generated/schema/pgsid"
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
	value, err := time.Parse(time.RFC3339, text)
	if err != nil {
		panic(err)
	}
	return pgsid.TimestamptzOf(value)
}
func document(text string) pgsid.JSON[any] {
	value, err := pgsid.JSONText[any](text)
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
func TestAnswers(t *testing.T) {
	for _, item := range []struct{ name, answer, server string }{
${answers.join('\n')}
	} {
		if item.answer != item.server {
			t.Errorf("%s: the server accepts it: %s, the check: %s", item.name, item.server, item.answer)
		}
	}
	for name, short := range map[string]bool{"Ann": true, "Anna": false} {
		value, failure := expressions.IsShort(expressions.IsShortParams{Name: &name})
		if failure != nil || value == nil || *value != short {
			t.Errorf("IsShort %s: %v %v", name, value, failure)
		}
	}
}
`,
  )
  await run('go', ['test', '-mod=mod', '-count=1', './generated/queries/answers'], project)

  // Each part is there because a check uses it.
  const packages = await goPackages(join(project, 'generated/schema/internal/checkrust'))
  expect(Object.keys(packages).sort()).toEqual([
    'checkruntime',
    'langruntime',
    'pg_catalog',
    'regexengine',
  ])
  // With the integer check alone the evaluator is far smaller, and none of the regular expression
  // engine or of what only the other checks use is in it.
  const integer = await generate({
    go: `      schema: { outDir: generated/schema }
`,
  })
  const integerPackages = await goPackages(
    join(integer.project, 'generated/schema/internal/checkrust'),
  )
  expect(Object.keys(integerPackages).sort()).toEqual(['checkruntime', 'langruntime', 'pg_catalog'])
  const names = (found: typeof packages) =>
    new Set(Object.values(found).flatMap((item) => item.Names))
  const integerNames = names(integerPackages)
  expect([...integerNames].filter((name) => !names(packages).has(name))).toEqual([])
  expect(packages['regexengine']!.Names.filter((name) => integerNames.has(name))).toEqual([])
  expect(integerPackages['pg_catalog']!.Names).toHaveLength(1)
  expect(packages['pg_catalog']!.Names.length).toBeGreaterThan(100)
}, 600_000)

describe('places the evaluator in every output layout', () => {
  const schemaOut = '      schema: { outDir: generated/schema }\n'
  const cases: (Project & { name: string; evaluators: string[]; checks: string[] })[] = [
    {
      name: 'a schema alone',
      go: schemaOut,
      evaluators: ['generated/schema/internal/checkrust'],
      checks: ['generated/schema/public/internal/checkrust'],
    },
    {
      name: 'queries alone',
      go: '      queries: { out: { queries: generated/queries } }\n',
      evaluators: ['generated/queries/internal/checkrust'],
      checks: ['generated/queries/internal/pgsidcheck/checkrust'],
    },
    {
      name: 'expressions alone',
      go: '      expressions: { out: { expressions: generated/expressions } }\n',
      evaluators: ['generated/expressions/internal/checkrust'],
      checks: ['generated/expressions/names/internal/checkrust'],
    },
    {
      name: 'a schema and queries in trees of their own',
      go: `      schema: { outDir: db/schema }
      queries: { out: { queries: app/queries } }
`,
      evaluators: ['app/queries/internal/checkrust', 'db/schema/internal/checkrust'],
      checks: ['app/queries/internal/pgsidcheck/checkrust', 'db/schema/public/internal/checkrust'],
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
      evaluators: [
        'app/more/internal/checkrust',
        'app/queries/internal/checkrust',
        'db/schema/internal/checkrust',
      ],
      checks: [
        'app/more/internal/pgsidcheck/checkrust',
        'app/queries/internal/pgsidcheck/checkrust',
        'db/schema/public/internal/checkrust',
      ],
    },
    {
      name: 'queries and expressions in one directory',
      go: `      queries: { out: { queries: generated } }
      expressions: { out: { expressions: generated } }
`,
      evaluators: ['generated/internal/checkrust'],
      checks: ['generated/internal/pgsidcheck/checkrust', 'generated/names/internal/checkrust'],
    },
    {
      name: 'queries and expressions in directories of one module',
      go: `      queries: { out: { queries: generated/queries, more: generated/more } }
      expressions: { out: { expressions: generated/expressions } }
`,
      evaluators: [
        'generated/expressions/internal/checkrust',
        'generated/more/internal/checkrust',
        'generated/queries/internal/checkrust',
      ],
      checks: [
        'generated/expressions/names/internal/checkrust',
        'generated/more/internal/pgsidcheck/checkrust',
        'generated/queries/internal/pgsidcheck/checkrust',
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
      evaluators: [
        'app/more/internal/checkrust',
        'app/queries/internal/checkrust',
        'lib/expressions/internal/checkrust',
      ],
      checks: [
        'app/more/internal/pgsidcheck/checkrust',
        'app/queries/internal/pgsidcheck/checkrust',
        'lib/expressions/names/internal/checkrust',
      ],
    },
    {
      name: 'queries hidden in internal directories',
      go: `      queries: { out: { queries: a/internal/queries, more: b/internal/more } }
`,
      evaluators: ['a/internal/queries/internal/checkrust', 'b/internal/more/internal/checkrust'],
      checks: [
        'a/internal/queries/internal/pgsidcheck/checkrust',
        'b/internal/more/internal/pgsidcheck/checkrust',
      ],
    },
    {
      name: 'queries hidden in an internal directory beside expressions that are not',
      go: `      queries: { out: { queries: a/internal/queries } }
      expressions: { out: { expressions: b/expressions } }
`,
      evaluators: ['a/internal/queries/internal/checkrust', 'b/expressions/internal/checkrust'],
      checks: [
        'a/internal/queries/internal/pgsidcheck/checkrust',
        'b/expressions/names/internal/checkrust',
      ],
    },
  ]
  it.each(cases)(
    '$name',
    async ({ evaluators, checks, ...project }) => {
      const generated = await generate(project)
      expect(generated.evaluators).toEqual(evaluators)
      expect(generated.checks).toEqual(checks)
    },
    300_000,
  )
})
