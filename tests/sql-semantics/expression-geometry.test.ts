import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../../src/project-runtime.js'
import { writeGoModule } from '../support/go-module.js'
import { buildTypescriptRuntime } from '../support/typescript-runtime.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { publicValueConstructors } from './public-value-constructors.js'
import { arraysOf, listsOf } from '../support/typescript-arrays.js'
import { compositeOf } from '../support/typescript-composites.js'

// Expression functions that take and answer geometric values, alone and in arrays, a record and a
// domain: they answer what the server does, with the values as they are, so only a function whose
// value a domain's check reads takes the settings; one that cannot fail answers no failure; and one
// that can fails as the server does.
const schema = `CREATE DOMAIN near AS point CONSTRAINT near_origin CHECK (VALUE <@ box '(10,10),(-10,-10)');
CREATE TYPE drawing AS (spot point, frame box, route path, ring circle);
`
type Make = Awaited<ReturnType<typeof publicValueConstructors>>
// Each expression over @v, its argument's literal in SQL, in TypeScript and in Go, and, where it is
// one, that it cannot fail.
const cases: readonly {
  name: string
  sql: string
  literal: string
  typescript: (make: Make) => unknown
  go: string
  sure?: true
}[] = [
  ['SamePoint', '@v::point', 'Point', '(0.30000000000000004,1e-320)', true],
  ['SameLseg', '@v::lseg', 'Lseg', '[(1,1),(0,0)]', true],
  ['SameBox', '@v::box', 'Box', '(0,3),(2,0)', true],
  ['SameLine', '@v::line', 'Line', '{1.1e-06,0,1}'],
  ['SamePath', '@v::path', 'Path', '[(0,0),(NaN,1)]'],
  ['SamePolygon', '@v::polygon', 'Polygon', '((0,0),(0,1),(1,0))'],
  ['SameCircle', '@v::circle', 'Circle', '<(-0,Infinity),0>'],
  ['Moved', "@v::point + point '(1,1)'", 'Point', '(1,2)'],
  ['Past', "@v::point * point '(1e308,0)'", 'Point', '(1e308,0)'],
  ['Across', "@v::point / point '(0,0)'", 'Point', '(1,2)'],
  ['Middle', '@@ @v::lseg', 'Lseg', '[(0,0),(3,4)]'],
  ['Sides', '@v::polygon::path', 'Polygon', '((0,0),(0,1),(1,0))'],
  ['Filled', '@v::path::polygon', 'Path', '((0,0),(0,1),(1,0))'],
  ['Unfilled', '@v::path::polygon', 'Path', '[(0,0),(0,1),(1,0)]'],
  ['Inverse', 'circle(point(@v::circle), -1)', 'Circle', '<(0,0),1>'],
  ['Around', '@v::box::circle', 'Box', '(3,4),(0,0)'],
  ['Kept', '@v::near', 'Point', '(1,1)'],
  ['Refused', '@v::near', 'Point', '(11,1)'],
].map(([name, sql, type, text, sure]) => ({
  name: name as string,
  sql: sql as string,
  literal: `'${text as string}'`,
  typescript: (make: Make) => make[(type as string).toLowerCase() as 'point'](text as string),
  go: `pgsid.MustParse${type as string}("${text as string}")`,
  ...(sure ? { sure: true as const } : {}),
}))
const contained: typeof cases = [
  {
    name: 'Spots',
    sql: '@v::point[]',
    literal: `ARRAY['(1,2)', '(NaN,-0)']`,
    typescript: (make) => [make.point('(1,2)'), make.point('(NaN,-0)')],
    go: 'pgsid.MustNewArray1([]pgsid.Null[pgsid.Point]{some(pgsid.NewPoint(1, 2)), some(pgsid.MustParsePoint("(NaN,-0)"))})',
  },
  {
    name: 'Frames',
    sql: '@v::box[]',
    literal: `ARRAY['(3,4),(1,2)', '(1,1),(0,0)']`,
    typescript: (make) => [make.box('(3,4),(1,2)'), make.box('(1,1),(0,0)')],
    go: 'pgsid.MustNewArray1([]pgsid.Null[pgsid.Box]{some(pgsid.MustParseBox("(3,4),(1,2)")), some(pgsid.MustParseBox("(1,1),(0,0)"))})',
  },
  {
    name: 'Ring',
    sql: '(@v::drawing).ring',
    literal: `ROW('(1,2)', '(3,4),(1,2)', '[(0,0)]', '<(1,2),3>')`,
    typescript: (make) =>
      compositeOf('public.drawing', ['spot', 'frame', 'route', 'ring'], {
        spot: make.point('(1,2)'),
        frame: make.box('(3,4),(1,2)'),
        route: make.path('[(0,0)]'),
        ring: make.circle('<(1,2),3>'),
      }),
    go: 'public.NewDrawing(public.DrawingFields{Spot: some(pgsid.NewPoint(1, 2)), Frame: some(pgsid.MustParseBox("(3,4),(1,2)")), Route: some(pgsid.MustParsePath("[(0,0)]")), Ring: some(pgsid.MustParseCircle("<(1,2),3>"))})',
  },
]
const all = [...cases, ...contained]
const checked = ['Kept', 'Refused']
// The domain a case's argument is of, with the type it is over.
const domains: Readonly<Record<string, readonly [domain: string, over: string]>> = {
  Kept: ['Near', 'Point'],
  Refused: ['Near', 'Point'],
}

const goBinary = process.env['PGSID_GO_BINARY'] ?? 'go'
const goAvailable = spawnSync(goBinary, ['version'], { encoding: 'utf8' }).status === 0

let root: string
// The server's text of each answer, an array's elements apart, or its error.
let answers: string[]

beforeAll(async () => {
  buildTypescriptRuntime()
  const db = await PGlite.create()
  try {
    await db.exec(schema)
    answers = []
    for (const { sql, literal } of all) {
      const value = sql.replaceAll('@v', literal)
      answers.push(
        await db
          .query<{ value: string }>(
            sql.includes('[]')
              ? `SELECT string_agg(format('%s', item), ' ' ORDER BY place) AS value
                  FROM unnest(${value}) WITH ORDINALITY AS items(item, place)`
              : `SELECT format('%s', ${value}) AS value`,
          )
          .then(
            ({ rows }) => rows[0]!.value,
            (error: { code: string }) => error.code,
          ),
      )
    }
  } finally {
    await db.close()
  }
  root = await mkdtemp(join(tmpdir(), 'pgsid-expression-geometry-'))
  await mkdir(join(root, 'expressions'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(
    join(root, 'expressions/held.sql'),
    all.map(({ name, sql }) => `-- name: ${name}\nSELECT ${sql};\n`).join('\n'),
  )
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  expressions: [expressions/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
      schema: { outDir: generated/schema }
      expressions:
        out:
          expressions: { types: generated/types, runtime: generated/runtime }
    go:
      schema: { outDir: generated/go/schema }
      expressions:
        out:
          expressions: generated/go/expressions
`,
  )
  await writeGoModule(root, 'example.com/expression-geometry')
  await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
}, 300_000)
afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true })
})

it('answers in TypeScript with the values as they are', async () => {
  const make = await publicValueConstructors()
  expect(answers).toEqual(expect.arrayContaining(['22003', '22012', '22023', '23514']))
  for (const [index, { name, typescript, sure }] of all.entries()) {
    const path = join(root, `generated/runtime/held/${name}.ts`)
    const source = await readFile(path, 'utf8')
    const settled = source.includes('settings: pgsidSettings.Settings')
    expect(settled, name).toBe(checked.includes(name))
    const module = (await import(path)) as Record<string, (...args: object[]) => unknown>
    const called = module[name[0]!.toLowerCase() + name.slice(1)]!
    const call = (params: object) => (settled ? called({}, params) : called(params))
    const answer = call(arraysOf({ v: typescript(make) })) as
      { ok: true; value: unknown } | { ok: false; error: { code: string } }
    const failing = answer !== null && Object.hasOwn(answer, 'ok')
    if (sure) expect(failing, name).toBe(false)
    const value = listsOf(!failing ? answer : answer.ok ? answer.value : answer.error.code)
    expect(Array.isArray(value) ? value.join(' ') : String(value), name).toBe(answers[index])
    const none = call({ v: null })
    expect(failing ? none : { ok: true, value: none }, name).toMatchObject({
      ok: true,
      value: null,
    })
  }
}, 120_000)

it.skipIf(!goAvailable)(
  'answers in Go with the values as they are',
  async () => {
    const sources = await Promise.all(
      all.map(({ name }) =>
        readFile(join(root, `generated/go/expressions/held/${name.toLowerCase()}.go`), 'utf8'),
      ),
    )
    await writeFile(
      join(root, 'generated/go/expressions/held/held_test.go'),
      `package held

import (
	"errors"
	"fmt"
	"strings"
	"testing"

	public "example.com/expression-geometry/generated/go/schema/public"
	"example.com/pgsidtest"
	"github.com/jackc/pgx/v5/pgtype"
	pgsid "github.com/racinette/pgsid/go"
)

var _ public.Drawing

func some[T any](value T) pgsid.Null[T] { return pgsid.Null[T]{V: value, Valid: true} }

// The values alone of what the wrappers and the slices print, whose own texts have brackets too.
func bare(value any) string {
	switch value := value.(type) {
	case pgsid.Null[pgsid.Array1[pgsid.Point]]:
		return joined(value.V)
	case pgsid.Null[pgsid.Array1[pgsid.Box]]:
		return joined(value.V)
	}
	text := fmt.Sprint(value)
	if inner, ok := strings.CutSuffix(text, " true}"); ok {
		return strings.TrimPrefix(inner, "{")
	}
	return text
}

func joined[T fmt.Stringer](array pgsid.Array1[T]) string {
	values := array.List()
	texts := make([]string, len(values))
	for index, value := range values {
		texts[index] = value.V.String()
	}
	return strings.Join(texts, " ")
}

func TestAnswers(t *testing.T) {
	answered := func(name, want string, value any, err error) {
		got := bare(value)
		var refused *pgsid.SQLError
		if errors.As(err, &refused) {
			got = refused.SQLState()
		} else if err != nil {
			t.Error(name, err)
		}
		if got != want {
			t.Errorf("%s: %q, the server %q", name, got, want)
		}
	}
${all
  .map(({ name, literal, go, sure }, index) => {
    const signature = new RegExp(`^func ${name}\\(.*$`, 'mu').exec(sources[index]!)![0]
    const settled = signature.includes('pgsid.Settings')
    expect(settled, name).toBe(checked.includes(name))
    const fallible = signature.includes(', err ')
    if (sure) expect(fallible, name).toBe(false)
    // The constructor answers as the expression does of a value past it.
    const domain = domains[name]
    const call = `${name}(${settled ? 'pgsid.Settings{}, ' : ''}${name}Params{V: some(${domain ? `pgsidtest.Sent[public.${domain[0]}](pgtype.${domain[1]}OID, "${literal.slice(1, -1)}")` : go})})`
    const want = `"${name}", ${JSON.stringify(answers[index])}`
    const made = domain
      ? `	{\n		value, err := public.New${domain[0]}(${go})\n		answered(${want}, value, err)\n	}\n`
      : ''
    return !fallible
      ? `${made}	answered(${want}, ${call}, nil)`
      : `${made}	{\n		value, err := ${call}\n		answered(${want}, value, err)\n	}`
  })
  .join('\n')}
}
`,
    )
    const result = await promisify(execFile)(
      goBinary,
      ['test', '-count=1', '-mod=readonly', './generated/...'],
      {
        cwd: root,
        env: {
          ...process.env,
          GOCACHE: join(sharedTempDirectory, 'pgsid-codegen-go-cache'),
          GOTOOLCHAIN: 'local',
        },
        timeout: 240_000,
      },
    ).catch((error: { stdout?: string; stderr?: string }) => {
      throw new Error(`Go tests failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
    })
    expect(result.stdout).toContain('ok')
  },
  300_000,
)
