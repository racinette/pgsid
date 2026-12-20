import { afterAll, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { buildProject } from '../../src/project-runtime.js'
import { writeGoModule } from '../support/go-module.js'

// Without a Go schema output, an output's value package declares the catalog's enums and
// composites the output names, as a schema package declares them, so that its queries, the CHECK
// inputs beside their helpers and its expressions take one Go type for each.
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
CREATE TYPE pair AS (left_side integer, right_side mood);
CREATE TABLE feelings (
  id integer PRIMARY KEY,
  feeling mood NOT NULL CHECK (feeling <> 'loud'),
  both_sides pair CHECK ((both_sides).left_side > 0)
);
`
const queries = `-- name: Echo :one
SELECT @f::mood AS feeling, @fs::mood[] AS feelings, @p::pair AS both_sides;
-- name: AddFeeling :one
INSERT INTO feelings (id, feeling, both_sides) VALUES (@id, @feeling, @both_sides)
RETURNING feeling, both_sides;
`
const expressions = `-- name: Calmer
SELECT @m::mood < 'loud' AS value;
-- name: FirstMood
SELECT (@ms::mood[])[1] AS value;
-- name: PairLeft
SELECT (@p::pair).left_side AS value;
-- name: Bumped
SELECT ROW((@p::pair).left_side + 1, (@p::pair).right_side)::pair AS value;
`

const roots: string[] = []
afterAll(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

const project = async (files: Record<string, string>): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-go-value-types-'))
  roots.push(root)
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(root, path, '..'), { recursive: true })
    await writeFile(join(root, path), content)
  }
  await writeGoModule(root, 'example.com/shared')
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  await run('go', ['build', './...'], root)
  await run('go', ['vet', './...'], root)
  return root
}

// The lines of a Go file that declare a field or an exported function.
const signatures = async (path: string): Promise<string[]> =>
  (await readFile(path, 'utf8'))
    .split('\n')
    .filter((line) => /^func [A-Z]|^\t\w+ .*`db:/u.test(line))
    .map((line) => line.replace(/\s+/gu, ' ').trim())

describe('Go enums and composites without a schema output', () => {
  it('take one type in queries, CHECK inputs and expressions', async () => {
    const root = await project({
      'schema.sql': schema,
      'queries/feelings.sql': queries,
      'expressions/values.sql': expressions,
      'pgsid.yaml': `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  expressions: [expressions/*.sql]
  codegen:
    go:
      queries:
        out:
          queries: generated
      expressions:
        out:
          expressions: generated
`,
    })
    const generated = join(root, 'generated')
    const declared = {
      echo: await signatures(join(generated, 'feelings/echo.go')),
      addFeeling: await signatures(join(generated, 'feelings/addfeeling.go')),
      expressions: (
        await Promise.all(
          ['calmer', 'firstmood', 'pairleft', 'bumped'].map((name) =>
            signatures(join(generated, `values/${name}.go`)),
          ),
        )
      ).flat(),
      checkInput: /^type PublicFeelingsCheckInput struct \{\n([^}]*)\}/mu
        .exec(await readFile(join(generated, 'internal/pgsidcheck/checks.go'), 'utf8'))![1]!
        .split('\n')
        .map((line) => line.replace(/\s+/gu, ' ').trim())
        .filter(Boolean),
    }
    expect(declared).toEqual({
      echo: [
        'F *pgsid.Mood `db:"f"`',
        'Fs []pgsid.Mood `db:"fs"`',
        'P *pgsid.Pair `db:"p"`',
        'Feeling *pgsid.Mood `db:"feeling"`',
        'Feelings []pgsid.Mood `db:"feelings"`',
        'BothSides *pgsid.Pair `db:"both_sides"`',
      ],
      addFeeling: [
        'Id int32 `db:"id"`',
        'Feeling pgsid.Mood `db:"feeling"`',
        'BothSides *pgsid.Pair `db:"both_sides"`',
        'Feeling pgsid.Mood `db:"feeling"`',
        'BothSides *pgsid.Pair `db:"both_sides"`',
      ],
      expressions: [
        'M *pgsid.Mood `db:"m"`',
        'func Calmer(params CalmerParams) (value *bool, err CalmerFailure) {',
        'Ms []pgsid.Mood `db:"ms"`',
        'func FirstMood(params FirstMoodParams) (value *pgsid.Mood, err FirstMoodFailure) {',
        'P *pgsid.Pair `db:"p"`',
        'func PairLeft(params PairLeftParams) (value *int32, err PairLeftFailure) {',
        'P *pgsid.Pair `db:"p"`',
        'func Bumped(params BumpedParams) (value pgsid.Pair, err BumpedFailure) {',
      ],
      checkInput: [
        'Id pgsid.CheckValue[int32]',
        'Feeling pgsid.CheckValue[pgsid.Mood]',
        'BothSides pgsid.CheckValue[pgsid.Pair]',
        'filled []string',
        'kept []string',
      ],
    })
    expect(
      Object.values(declared)
        .flat()
        .filter((line) => /\bany\b/u.test(line)),
    ).toEqual([])
    expect(await readFile(join(generated, 'pgsid/catalog.go'), 'utf8')).toBe(
      `// Code generated by pgsid. DO NOT EDIT.

package pgsid

type Mood string

const MoodCalm Mood = "calm"
const MoodLoud Mood = "loud"

type Pair struct {
\tLeftSide  *int32 \`db:"left_side"\`
\tRightSide *Mood  \`db:"right_side"\`
}
`,
    )

    // A query's row gives its values to the query's parameters, the table's CHECK input and the
    // expressions as they are. The CHECK helpers are internal to the queries' directory, so the
    // probe is beneath it.
    await mkdir(join(root, 'generated/cmd/probe'), { recursive: true })
    await writeFile(
      join(root, 'generated/cmd/probe/main.go'),
      `package main

import (
	"errors"
	"fmt"

	"example.com/shared/generated/feelings"
	"example.com/shared/generated/pgsid"
	"example.com/shared/generated/internal/pgsidcheck"
	"example.com/shared/generated/values"
)

func code(err error) string {
	var failure interface{ SQLState() string }
	if errors.As(err, &failure) {
		return failure.SQLState()
	}
	return fmt.Sprint(err)
}

func main() {
	calm, loud, one, zero := pgsid.MoodCalm, pgsid.MoodLoud, int32(1), int32(0)
	row := feelings.EchoRow{
		Feeling:   &calm,
		Feelings:  []pgsid.Mood{loud, calm},
		BothSides: &pgsid.Pair{LeftSide: &one, RightSide: &loud},
	}
	_ = feelings.EchoParams{F: row.Feeling, Fs: row.Feelings, P: row.BothSides}
	_ = feelings.AddFeelingParams{Id: one, Feeling: *row.Feeling, BothSides: row.BothSides}
	input := pgsidcheck.PublicFeelingsCheckInput{
		Id:        pgsid.KnownCheckValue(one),
		Feeling:   pgsid.KnownCheckValue(*row.Feeling),
		BothSides: pgsid.CheckValueOf(row.BothSides),
	}
	fmt.Println(pgsidcheck.ValidatePublicFeelingsChecks(input) == nil)
	input.Feeling = pgsid.KnownCheckValue(row.Feelings[0])
	fmt.Println(code(pgsidcheck.ValidatePublicFeelingsChecks(input)))
	input.Feeling = pgsid.KnownCheckValue(*row.Feeling)
	input.BothSides = pgsid.KnownCheckValue(pgsid.Pair{LeftSide: &zero, RightSide: row.Feeling})
	fmt.Println(code(pgsidcheck.ValidatePublicFeelingsChecks(input)))
	if calmer, err := values.Calmer(values.CalmerParams{M: row.Feeling}); err == nil {
		fmt.Println(*calmer)
	}
	if first, err := values.FirstMood(values.FirstMoodParams{Ms: row.Feelings}); err == nil {
		fmt.Println(*first)
	}
	if left, err := values.PairLeft(values.PairLeftParams{P: row.BothSides}); err == nil {
		fmt.Println(*left)
	}
	if bumped, err := values.Bumped(values.BumpedParams{P: row.BothSides}); err == nil {
		fmt.Println(*bumped.LeftSide, *bumped.RightSide)
	}
}
`,
    )
    expect(await run('go', ['run', './generated/cmd/probe'], root)).toBe(
      'true\n23514\n23514\ntrue\nloud\n1\n2 loud\n',
    )
  }, 300_000)

  it("declare in each output's value package the types it names, with those they name", async () => {
    const root = await project({
      'schema.sql': `${schema}CREATE TYPE stamped AS (at timestamptz, inner_pair pair, moods mood[]);
CREATE TABLE stamps (s stamped CHECK ((s).at IS NOT NULL));
`,
      'queries/stamps.sql': '-- name: Stamp :one\nSELECT @s::stamped AS s;\n',
      'expressions/values.sql': "-- name: Calmer\nSELECT @m::mood < 'loud' AS value;\n",
      'pgsid.yaml': `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  expressions: [expressions/*.sql]
  codegen:
    go:
      nulls: structs
      queries:
        out:
          queries: app/generated
      expressions:
        out:
          expressions: lib/generated
`,
    })
    const types = async (path: string) =>
      (await readFile(join(root, path), 'utf8'))
        .split('\n')
        .filter((line) => /^(type|const) |^\t\w+ /u.test(line))
        .map((line) => line.replace(/\s+/gu, ' ').trim())
    expect(await types('app/generated/pgsid/catalog.go')).toEqual([
      'type Mood string',
      'const MoodCalm Mood = "calm"',
      'const MoodLoud Mood = "loud"',
      'type Pair struct {',
      'LeftSide Null[int32] `db:"left_side"`',
      'RightSide Null[Mood] `db:"right_side"`',
      'type Stamped struct {',
      'At Null[Timestamptz] `db:"at"`',
      'InnerPair Null[Pair] `db:"inner_pair"`',
      'Moods Null[[]Null[Mood]] `db:"moods"`',
    ])
    expect(await types('lib/generated/pgsid/catalog.go')).toEqual([
      'type Mood string',
      'const MoodCalm Mood = "calm"',
      'const MoodLoud Mood = "loud"',
    ])
    expect(await signatures(join(root, 'app/generated/stamps/stamp.go'))).toEqual([
      'S pgsid.Null[pgsid.Stamped] `db:"s"`',
      'S pgsid.Null[pgsid.Stamped] `db:"s"`',
    ])
  }, 300_000)
})
