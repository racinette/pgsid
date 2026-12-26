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

// Expression functions that take and answer network addresses, MAC addresses and bit strings, alone
// and in arrays, a range, a record and domains: they answer what the server does, with the values as
// they are, so only a function whose value a domain's check reads takes the settings; one that
// cannot fail answers no failure; and one that can fails as the server does.
const schema = `CREATE DOMAIN lan AS inet CONSTRAINT lan_private CHECK (VALUE << '10.0.0.0/8');
CREATE DOMAIN nibble AS bit(4);
CREATE TYPE inetrange AS RANGE (subtype = inet);
CREATE TYPE port AS (host inet, mac macaddr, mask varbit);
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
  ['SameHost', '@v::inet', 'Inet', '10.1.2.3/8', true],
  ['SameNet', '@v::cidr', 'Cidr', '10.0.0.0/8', true],
  ['SameMac', '@v::macaddr', 'Macaddr', '08:00:2b:01:02:03', true],
  ['SameMac8', '@v::macaddr8', 'Macaddr8', '08:00:2b:01:02:03:04:05', true],
  ['SameBits', '@v::varbit', 'Varbit', '010', true],
  ['SameNone', '@v::varbit', 'Varbit', '', true],
  ['Broad', 'broadcast(@v::inet)', 'Inet', '10.1.2.3/8'],
  ['Net', 'network(@v::inet)', 'Inet', '2001:db8::1/33'],
  ['Next', '@v::inet + 1', 'Inet', '10.0.0.255'],
  ['Past', '@v::inet + 1', 'Inet', '255.255.255.255'],
  ['Vendor', 'trunc(@v::macaddr)', 'Macaddr', '08:00:2b:01:02:03'],
  ['Wide', '@v::macaddr::macaddr8', 'Macaddr', '08:00:2b:01:02:03'],
  ['Narrow', '@v::macaddr8::macaddr', 'Macaddr8', '08:00:2b:01:02:03:04:05'],
  ['More', "@v::varbit || B'1'", 'Varbit', '01'],
  ['Masked', "@v::varbit & B'0110'", 'Varbit', '1100'],
  ['Unlike', "@v::varbit & B'0110'", 'Varbit', '110'],
  ['Fixed', '@v::bit(4)', 'Bit', '101'],
  ['Kept', '@v::lan', 'Inet', '10.0.0.1'],
  ['Refused', '@v::lan', 'Inet', '192.168.0.1'],
  ['Nibble', '@v::nibble', 'Bit', '0101'],
  ['Short', '@v::nibble', 'Bit', '01'],
  ['Shown', '@v::inet::text', 'Inet', '10.0.0.1'],
  ['Known', "host(@v::cidr) || ' ' || masklen(@v::cidr)", 'Cidr', '10.0.0.0/8'],
].map(([name, sql, type, text, sure]) => ({
  name: name as string,
  sql: sql as string,
  literal: `'${text as string}'`,
  typescript: (make: Make) => make[(type as string).toLowerCase() as 'inet'](text as string),
  go: `pgsid.MustParse${type as string}("${text as string}")`,
  ...(sure ? { sure: true as const } : {}),
}))
const contained: typeof cases = [
  {
    name: 'Hosts',
    sql: '@v::inet[]',
    literal: `ARRAY['10.0.0.1/8', '::1']`,
    typescript: (make) => [make.inet('10.0.0.1/8'), make.inet('::1')],
    go: 'pgsid.MustNewArray1([]pgsid.Null[pgsid.Inet]{some(pgsid.MustParseInet("10.0.0.1/8")), some(pgsid.MustParseInet("::1"))})',
  },
  {
    name: 'Masks',
    sql: "array_remove(@v::varbit[], B'01')",
    literal: `ARRAY['01', '1']::varbit[]`,
    typescript: (make) => [make.varbit('01'), make.varbit('1')],
    go: 'pgsid.MustNewArray1([]pgsid.Null[pgsid.Varbit]{some(pgsid.MustParseVarbit("01")), some(pgsid.MustParseVarbit("1"))})',
  },
  {
    name: 'Lowest',
    sql: 'lower(@v::inetrange)',
    literal: `inetrange('10.0.0.1', '10.0.0.9')`,
    typescript: (make) => ({
      empty: false,
      lower: { value: make.inet('10.0.0.1'), inclusive: true },
      upper: { value: make.inet('10.0.0.9'), inclusive: false },
    }),
    go: 'public.MustNewInetrange(pgsid.Inclusive(pgsid.MustParseInet("10.0.0.1")), pgsid.Exclusive(pgsid.MustParseInet("10.0.0.9")))',
  },
  {
    name: 'Card',
    sql: '(@v::port).mac',
    literal: `ROW('10.0.0.1', '08:00:2b:01:02:03', '01')`,
    typescript: (make) =>
      compositeOf('public.port', ['host', 'mac', 'mask'], {
        host: make.inet('10.0.0.1'),
        mac: make.macaddr('08:00:2b:01:02:03'),
        mask: make.varbit('01'),
      }),
    go: 'public.NewPort(public.PortFields{Host: some(pgsid.MustParseInet("10.0.0.1")), Mac: some(pgsid.MustParseMacaddr("08:00:2b:01:02:03")), Mask: some(pgsid.MustParseVarbit("01"))})',
  },
]
const all = [...cases, ...contained]
const checked = ['Kept', 'Refused']
// The domain a case's argument is of, with the type it is over.
const domains: Readonly<Record<string, readonly [domain: string, over: string]>> = {
  Kept: ['Lan', 'Inet'],
  Refused: ['Lan', 'Inet'],
  Nibble: ['Nibble', 'Bit'],
  Short: ['Nibble', 'Bit'],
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
  root = await mkdtemp(join(tmpdir(), 'pgsid-expression-addresses-'))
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
  await writeGoModule(root, 'example.com/expression-addresses')
  await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
}, 300_000)
afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true })
})

it('answers in TypeScript with the values as they are', async () => {
  const make = await publicValueConstructors()
  expect(answers).toEqual(expect.arrayContaining(['22003', '22026', '23514']))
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

	public "example.com/expression-addresses/generated/go/schema/public"
	"example.com/pgsidtest"
	"github.com/jackc/pgx/v5/pgtype"
	pgsid "github.com/racinette/pgsid/go"
)

var _ public.Port

func some[T any](value T) pgsid.Null[T] { return pgsid.Null[T]{V: value, Valid: true} }

// The values alone of what the wrappers and the arrays print.
var bare = strings.NewReplacer(",", " ", "{", "", "}", "", "[", "", "]", "", " true", "")

func TestAnswers(t *testing.T) {
	answered := func(name, want string, value any, err error) {
		got := bare.Replace(fmt.Sprint(value))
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
    // The constructor answers as the expression does of a value past it, but reads as a parameter is read the
    // bits that a cast fills.
    const domain = domains[name]
    const call = `${name}(${settled ? 'pgsid.Settings{}, ' : ''}${name}Params{V: some(${domain ? `pgsidtest.Sent[public.${domain[0]}](pgtype.${domain[1]}OID, "${literal.slice(1, -1)}")` : go})})`
    const want = `"${name}", ${JSON.stringify(answers[index])}`
    const made = domain
      ? `	{\n		value, err := public.New${domain[0]}(${go})\n		answered(${name === 'Short' ? '"Short", "22026"' : want}, value, err)\n	}\n`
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
