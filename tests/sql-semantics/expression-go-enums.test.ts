import { afterAll, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { buildProject } from '../../src/project-runtime.js'
import { goSettings } from '../support/expression-settings.js'
import { writeGoModule } from '../support/go-module.js'

// Without a Go schema output the output's value package declares the catalog's enums its
// expressions name: a type with a value for each label and a reader, as a schema package does. A text that
// is no label is refused where it is read, and the zero value, which is none, where it is sent.
const run = async (command: string, args: string[], cwd: string): Promise<string> =>
  (
    await promisify(execFile)(command, args, {
      cwd,
      env: { ...process.env, GOFLAGS: '-mod=mod', GOPROXY: 'off' },
      maxBuffer: 64 * 1024 * 1024,
    }).catch((error: { stdout: string; stderr: string }) => {
      throw new Error(error.stdout + error.stderr, { cause: error })
    })
  ).stdout

const schema = `CREATE TYPE mood AS ENUM ('calm', 'loud');
CREATE DOMAIN calm_mood AS mood CHECK (VALUE = 'calm');
CREATE SCHEMA other;
CREATE TYPE other.shade AS ENUM ('dark');
CREATE TYPE pair AS (left_side integer, right_side mood);
`
const expressions = `-- name: Label
SELECT @m::mood AS value;
-- name: Moods
SELECT @ms::mood[] AS value;
-- name: Grid
-- dimensions: @ms [1, 2]
-- dimensions: value [1, 2]
SELECT @ms::mood[] AS value;
-- name: Louder
SELECT @m::mood > 'calm' AS value;
-- name: Calmed
SELECT @m::calm_mood AS value;
-- name: Shaded
SELECT @s::other.shade AS value;
`

const roots: string[] = []
afterAll(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

const project = async (files: { schema: string; expressions: string }) => {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-go-enums-'))
  roots.push(root)
  await mkdir(join(root, 'expressions'))
  await writeFile(join(root, 'schema.sql'), files.schema)
  await writeFile(join(root, 'expressions/values.sql'), files.expressions)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  expressions: [expressions/*.sql]
  codegen:
    go:
      expressions:
        out:
          expressions: generated
`,
  )
  await writeGoModule(root, 'example.com/enums')
  return { root, built: await buildProject({ baseDirectory: root }) }
}

const build = async (): Promise<string> => {
  const { root, built } = await project({ schema, expressions })
  expect(built.state.diagnostics).toEqual([])
  await run('go', ['build', './...'], root)
  await run('go', ['vet', './...'], root)
  return root
}

const signatures = async (root: string): Promise<string[]> => {
  const directory = join(root, 'generated/values')
  const lines: string[] = []
  for (const file of ['label', 'moods', 'grid', 'louder', 'calmed', 'shaded']) {
    const content = await readFile(join(directory, `${file}.go`), 'utf8')
    lines.push(...content.split('\n').filter((line) => /^func [A-Z]|^\t\w+ .*`db:/u.test(line)))
  }
  return lines
}

describe('Go expressions over an enum without a schema output', () => {
  it("take and return the enum as a type the project's own package declares", async () => {
    const root = await build()
    expect(await signatures(root)).toEqual([
      '\tM pgsid.Null[pgsiddb.Mood] `db:"m"`',
      'func Label(settings pgsid.Settings, params LabelParams) (value pgsid.Null[pgsiddb.Mood], err LabelFailure) {',
      '\tMs pgsid.Null[pgsid.Array1[pgsiddb.Mood]] `db:"ms"`',
      'func Moods(settings pgsid.Settings, params MoodsParams) (value pgsid.Null[pgsid.Array1[pgsiddb.Mood]], err MoodsFailure) {',
      '\tMs pgsid.Null[pgsid.Array1Or2[pgsiddb.Mood]] `db:"ms"`',
      'func Grid(settings pgsid.Settings, params GridParams) (value pgsid.Null[pgsid.Array1Or2[pgsiddb.Mood]], err GridFailure) {',
      '\tM pgsid.Null[pgsiddb.Mood] `db:"m"`',
      'func Louder(settings pgsid.Settings, params LouderParams) (value pgsid.Null[bool], err LouderFailure) {',
      '\tM pgsid.Null[pgsiddb.Mood] `db:"m"`',
      'func Calmed(settings pgsid.Settings, params CalmedParams) (value pgsid.Null[pgsiddb.Mood], err CalmedFailure) {',
      '\tS pgsid.Null[pgsiddb.Shade] `db:"s"`',
      'func Shaded(settings pgsid.Settings, params ShadedParams) (value pgsid.Null[pgsiddb.Shade], err ShadedFailure) {',
    ])
    const support = await readFile(join(root, 'generated/pgsid/db/catalog.go'), 'utf8')
    expect(support.split('\n').filter((line) => /^(type|var|func) [A-Z]/u.test(line))).toEqual([
      'type Shade struct {',
      'var ShadeDark = pgsid.EnumLabel[Shade](1)',
      'func ParseShade(text string) (Shade, error) {',
      'func MustParseShade(text string) Shade {',
      'type Mood struct {',
      'var MoodCalm = pgsid.EnumLabel[Mood](1)',
      'var MoodLoud = pgsid.EnumLabel[Mood](2)',
      'func ParseMood(text string) (Mood, error) {',
      'func MustParseMood(text string) Mood {',
    ])

    // A label is the value; a value that is no label fails as the server's input function fails
    // it, and one the domain's CHECK rejects fails that.
    await mkdir(join(root, 'cmd/probe'), { recursive: true })
    await writeFile(
      join(root, 'cmd/probe/main.go'),
      `package main

import (
	"errors"
	"fmt"
	"strings"

	pgsiddb "example.com/enums/generated/pgsid/db"
	"example.com/enums/generated/values"
	pgsid "github.com/racinette/pgsid/go"
)

${goSettings('serverSettings', {
  serverEncoding: 'UTF8',
  clientEncoding: 'UTF8',
  arrayNulls: true,
  quoteAllIdentifiers: false,
})}
func moods(labels ...pgsiddb.Mood) pgsid.Null[pgsid.Array1[pgsiddb.Mood]] {
	elements := make([]pgsid.Null[pgsiddb.Mood], len(labels))
	for index, label := range labels {
		elements[index] = pgsid.NullFromPtr(&label)
	}
	array := pgsid.MustNewArray1(elements)
	return pgsid.NullFromPtr(&array)
}

// An array of a value that is no label fails where it is made.
func refused(label pgsiddb.Mood) error {
	_, err := pgsid.NewArray1([]pgsid.Null[pgsiddb.Mood]{pgsid.NullFromPtr(&label)})
	return err
}

func code(err error) string {
	var failure interface{ SQLState() string }
	if errors.As(err, &failure) {
		return failure.SQLState()
	}
	text := fmt.Sprint(err)
	return text[strings.LastIndex(text, "pgsid: "):]
}

func main() {
	loud, none := pgsiddb.MoodLoud, pgsiddb.Mood{}
	_, unread := pgsiddb.ParseMood("quiet")
	fmt.Println(code(unread))
	if label, err := values.Label(serverSettings(), values.LabelParams{M: pgsid.NullFromPtr(&loud)}); err == nil {
		fmt.Println(label.V)
	}
	if _, err := values.Label(serverSettings(), values.LabelParams{M: pgsid.NullFromPtr(&none)}); err != nil {
		fmt.Println(code(err))
	}
	if listed, err := values.Moods(serverSettings(), values.MoodsParams{Ms: moods(pgsiddb.MoodCalm, loud)}); err == nil {
		fmt.Println(listed.V, listed.V.List())
	}
	fmt.Println(code(refused(none)))
	if louder, err := values.Louder(serverSettings(), values.LouderParams{M: pgsid.NullFromPtr(&loud)}); err == nil {
		fmt.Println(louder.V)
	}
	if _, err := values.Calmed(serverSettings(), values.CalmedParams{M: pgsid.NullFromPtr(&loud)}); err != nil {
		fmt.Println(code(err))
	}
}
`,
    )
    expect(await run('go', ['run', './cmd/probe'], root)).toBe(
      '22P02\nloud\npgsid: the zero value of public.mood is none of its labels\n{calm,loud} [{calm true} {loud true}]\npgsid: the zero value of public.mood is none of its labels\ntrue\n23514\n',
    )
  }, 300_000)

  it('report enums of two schemas that generate one name', async () => {
    const { built } = await project({
      schema:
        "CREATE TYPE mood AS ENUM ('a');\nCREATE SCHEMA other;\nCREATE TYPE other.mood AS ENUM ('b');\n",
      expressions:
        '-- name: Here\nSELECT @m::mood AS value;\n-- name: There\nSELECT @o::other.mood AS value;\n',
    })
    expect(built.state.diagnostics.map((item) => item.diagnostic)).toEqual([
      {
        code: 'generated-name-collision',
        severity: 'error',
        queryId: 'generated/pgsid/db',
        message:
          'declaration in the project\'s Go package names "enum other.mood" and "enum public.mood" both generate Mood',
      },
    ])
  }, 300_000)

  it('keep no name of the array dimension checks from an expression', async () => {
    const { root, built } = await project({
      schema: "CREATE TYPE mood AS ENUM ('a');\n",
      expressions:
        '-- name: ArrayTarget\n-- dimensions: @ms [1, 2]\nSELECT @ms::mood[] AS value;\n',
    })
    expect(built.state.diagnostics).toEqual([])
    await run('go', ['vet', './...'], root)
  }, 300_000)
})
