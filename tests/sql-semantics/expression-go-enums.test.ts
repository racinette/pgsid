import { afterAll, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { buildProject } from '../../src/project-runtime.js'
import { writeGoModule } from '../support/go-module.js'

// Without a Go schema output no package declares the catalog's enums, so the expressions'
// package declares the ones it names: a string type with a constant for each label, as a schema
// package does. A value that is no label reaches the enum's input function, which refuses it.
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

const project = async (
  nulls: 'pointers' | 'structs',
  files: { schema: string; expressions: string },
) => {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-go-enums-'))
  roots.push(root)
  await mkdir(join(root, 'expressions'))
  await writeFile(join(root, 'schema.sql'), files.schema)
  await writeFile(join(root, 'expressions/values.sql'), files.expressions)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `schema: schema.sql
sql:
  expressions: [expressions/*.sql]
  codegen:
    go:
      nulls: ${nulls}
      expressions:
        out:
          expressions: generated
`,
  )
  await writeGoModule(root, 'example.com/enums')
  return { root, built: await buildProject({ baseDirectory: root }) }
}

const build = async (nulls: 'pointers' | 'structs'): Promise<string> => {
  const { root, built } = await project(nulls, { schema, expressions })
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
  it('take and return the enum as a type the package declares', async () => {
    const root = await build('pointers')
    expect(await signatures(root)).toEqual([
      '\tM *Mood `db:"m"`',
      'func Label(params LabelParams) (value *Mood, err LabelFailure) {',
      '\tMs []Mood `db:"ms"`',
      'func Moods(params MoodsParams) (value []Mood, err MoodsFailure) {',
      '\tMs pgsid.Array1Or2[Mood] `db:"ms"`',
      'func Grid(params GridParams) (value pgsid.Array1Or2[Mood], err GridFailure) {',
      '\tM *Mood `db:"m"`',
      'func Louder(params LouderParams) (value *bool, err LouderFailure) {',
      '\tM *Mood `db:"m"`',
      'func Calmed(params CalmedParams) (value *Mood, err CalmedFailure) {',
      '\tS *Shade `db:"s"`',
      'func Shaded(params ShadedParams) (value *Shade, err ShadedFailure) {',
    ])
    const support = await readFile(join(root, 'generated/values/pgsid.go'), 'utf8')
    expect(support.split('\n').filter((line) => /^(type|const) [A-Z]/u.test(line))).toEqual([
      'type Shade string',
      'const ShadeDark Shade = "dark"',
      'type Mood string',
      'const MoodCalm Mood = "calm"',
      'const MoodLoud Mood = "loud"',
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

	"example.com/enums/generated/values"
)

func code(err error) string {
	var failure interface{ SQLState() string }
	if errors.As(err, &failure) {
		return failure.SQLState()
	}
	return fmt.Sprint(err)
}

func main() {
	loud, quiet := values.MoodLoud, values.Mood("quiet")
	if label, err := values.Label(values.LabelParams{M: &loud}); err == nil {
		fmt.Println(*label)
	}
	if _, err := values.Label(values.LabelParams{M: &quiet}); err != nil {
		fmt.Println(code(err))
	}
	if moods, err := values.Moods(values.MoodsParams{Ms: []values.Mood{values.MoodCalm, loud}}); err == nil {
		fmt.Println(moods)
	}
	if _, err := values.Moods(values.MoodsParams{Ms: []values.Mood{quiet}}); err != nil {
		fmt.Println(code(err))
	}
	if louder, err := values.Louder(values.LouderParams{M: &loud}); err == nil {
		fmt.Println(*louder)
	}
	if _, err := values.Calmed(values.CalmedParams{M: &loud}); err != nil {
		fmt.Println(code(err))
	}
}
`,
    )
    expect(await run('go', ['run', './cmd/probe'], root)).toBe(
      'loud\n22P02\n[calm loud]\n22P02\ntrue\n23514\n',
    )
  }, 300_000)

  it('report an enum and an expression of the package that generate one name', async () => {
    const { root, built } = await project('pointers', {
      schema: "CREATE TYPE label AS ENUM ('a');\n",
      expressions: '-- name: Label\nSELECT @l::label AS value;\n',
    })
    expect(built.state.diagnostics.map((item) => item.diagnostic)).toEqual([
      {
        code: 'generated-name-collision',
        severity: 'error',
        queryId: 'expressions/values.sql#Label',
        message:
          'declaration in Go expression package names "enum public.label" and "expression Label" both generate Label',
      },
    ])
    await expect(readFile(join(root, 'generated/values/label.go'))).rejects.toThrow()
  }, 300_000)

  it('wrap the declared enum in the null struct where nulls are structs', async () => {
    const root = await build('structs')
    expect((await signatures(root)).slice(0, 2)).toEqual([
      '\tM pgsid.Null[Mood] `db:"m"`',
      'func Label(params LabelParams) (value pgsid.Null[Mood], err LabelFailure) {',
    ])
  }, 300_000)
})
