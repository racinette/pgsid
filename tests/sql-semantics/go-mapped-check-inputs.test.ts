import { afterAll, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { buildProject } from '../support/declared-settings.js'
import { writeGoModule } from '../support/go-module.js'
import { goElements } from '../support/go-arrays.js'

// A type mapping gives a column's values another Go type than the one its CHECK input's converter
// is written for. pgx sends a Go string as text, which the type's input reads; how it sends any
// other type depends on the codecs the application registers, so the evaluator does not read it.
// Either way the CHECK validators compile, and name no value package type the package leaves out.
const schema = `CREATE DOMAIN pos AS numeric CHECK (VALUE > 0);
CREATE TYPE amount AS (value numeric, unit text);
CREATE TABLE mapped (
  id integer PRIMARY KEY,
  total numeric CHECK (total > 0),
  raw numeric CHECK (raw > 0),
  price pos,
  totals numeric[] CHECK (cardinality(totals) < 3),
  span numrange CHECK (NOT isempty(span)),
  cost amount CHECK ((cost).value > 0),
  day date CHECK (day > '2000-01-01'),
  stamp timestamp CHECK (stamp > '2000-01-01'),
  at timestamptz CHECK (at > '2000-01-01 00:00Z'),
  gap interval CHECK (gap > '1 day'),
  clock time CHECK (clock > '01:00'),
  zoned timetz CHECK (zoned > '01:00+00'),
  spot point CHECK (spot::text <> '(0,0)'),
  edge line CHECK (edge::text <> ''),
  part lseg CHECK (part::text <> ''),
  area box CHECK (area::text <> ''),
  route path CHECK (route::text <> ''),
  shape polygon CHECK (shape::text <> ''),
  ring circle CHECK (ring::text <> ''),
  tx xid CHECK (tx <> '0'::xid),
  item oid CHECK (item <> 0),
  flag "char" CHECK (flag <> 'x')
);
`
const queries = `-- name: AddMapped :exec
INSERT INTO mapped (id, total, raw, price, spot) VALUES (@id, @total, @raw, @price, @spot);
`
const columns: Record<string, string> = {
  raw: "'[]byte'",
  day: 'string',
  stamp: 'string',
  at: 'string',
  gap: 'string',
  clock: 'string',
  zoned: 'string',
  spot: 'string',
  edge: 'string',
  part: "'[]byte'",
  area: 'string',
  route: 'string',
  shape: 'string',
  ring: "'[]byte'",
  tx: 'int64',
  item: 'int64',
  flag: "'[]byte'",
}

const goTest = `package public

import (
	"encoding/json"
	"fmt"
	"os"
	"testing"

	"example.com/pgsidtest"
	pgsid "github.com/racinette/pgsid/go"
)

${goElements}
// One constraint's result for an input: true, false or NULL, or why it has none.
func result(t *testing.T, input PublicMappedCheckInput, constraint string) string {
	evaluations, err := EvaluatePublicMappedConstraints(input)
	if err != nil {
		t.Fatal(err)
	}
	for _, evaluation := range evaluations {
		if evaluation.Constraint() != constraint {
			continue
		}
		value, failure := evaluation.Result()
		switch failure := failure.(type) {
		case nil:
			if !value.Valid {
				return "null"
			}
			if value.V {
				return "true"
			}
			return "false"
		case *pgsid.Unsupported:
			return "unsupported"
		case *pgsid.SQLError:
			return failure.SQLState() + " " + failure.Message()
		default:
			t.Fatalf("%s: %T", constraint, failure)
		}
	}
	t.Fatalf("no result for %s", constraint)
	return ""
}

func text(value string) pgsid.CheckValue[string] { return pgsid.KnownCheckValue(value) }
func bytes(value string) pgsid.CheckValue[[]byte] { return pgsid.KnownCheckValue([]byte(value)) }

func TestMapped(t *testing.T) {
	id := pgsid.KnownCheckValue(int32(1))
	price := pgsidtest.SentText[Pos]("-1")
	refusedBy := func(value string) string {
		_, err := NewPos(pgsid.Settings{}, value)
		return fmt.Sprint(err)
	}
	day := "2001-01-01"
	tx, item := int64(1), int64(1)
	results := map[string]string{
		"total 5":    result(t, PublicMappedCheckInput{Id: id, Total: text("5")}, "mapped_total_check"),
		"total -1":   result(t, PublicMappedCheckInput{Id: id, Total: text("-1")}, "mapped_total_check"),
		"total abc":  result(t, PublicMappedCheckInput{Id: id, Total: text("abc")}, "mapped_total_check"),
		"total NULL": result(t, PublicMappedCheckInput{Id: id, Total: pgsid.NullCheckValue[string]()}, "mapped_total_check"),
		"raw":        result(t, PublicMappedCheckInput{Id: id, Raw: bytes("5")}, "mapped_raw_check"),
		"totals":     result(t, PublicMappedCheckInput{Id: id, Totals: pgsid.KnownCheckValue(elements([]string{"1"}))}, "mapped_totals_check"),
		"day":        result(t, PublicMappedCheckInput{Id: id, Day: pgsid.KnownCheckValue(day)}, "mapped_day_check"),
		"spot (1,2)": result(t, PublicMappedCheckInput{Id: id, Spot: text("(1,2)")}, "mapped_spot_check"),
		"spot (0,0)": result(t, PublicMappedCheckInput{Id: id, Spot: text(" ( 0 , 0 ) ")}, "mapped_spot_check"),
		"spot (0":    result(t, PublicMappedCheckInput{Id: id, Spot: text("(0")}, "mapped_spot_check"),
		"ring":       result(t, PublicMappedCheckInput{Id: id, Ring: bytes("<(0,0),1>")}, "mapped_ring_check"),
		"tx":         result(t, PublicMappedCheckInput{Id: id, Tx: pgsid.KnownCheckValue(tx)}, "mapped_tx_check"),
		"item":       result(t, PublicMappedCheckInput{Id: id, Item: pgsid.KnownCheckValue(item)}, "mapped_item_check"),
		"flag":       result(t, PublicMappedCheckInput{Id: id, Flag: bytes("x")}, "mapped_flag_check"),
	}
	// A domain column's value goes to its domain's checks in the domain's type.
	if failure := ValidatePublicMappedChecks(PublicMappedCheckInput{Id: id, Price: pgsid.KnownCheckValue(price)}); failure != nil {
		results["price"] = failure.Error()
	}
	results["new price"], results["new price abc"], results["new price 1"] = refusedBy("-1"), refusedBy("abc"), refusedBy("1")
	document, err := json.Marshal(results)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(os.Getenv("PGSID_MAPPED_RESULTS"), document, 0o600); err != nil {
		t.Fatal(err)
	}
}
`

const roots: string[] = []
afterAll(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

it('compiles and reads mapped values in Go CHECK validators and queries', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-go-mapped-checks-'))
  roots.push(root)
  await mkdir(join(root, 'queries'), { recursive: true })
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/mapped.sql'), queries)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  codegen:
    go:
      schema: { outDir: generated/schema }
      queries: { out: { queries: generated/queries } }
      mappings:
        pgType: { pg_catalog.numeric: string }
        column:
${Object.entries(columns)
  .map(([column, type]) => `          public.mapped.${column}: ${type}`)
  .join('\n')}
`,
  )
  await writeGoModule(root, 'example.com/mapped')
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  // Every numeric value is a Go string, so the package declares no numeric type.
  expect(existsSync(join(root, 'generated/schema/pgsid/numeric.go'))).toBe(false)
  await writeFile(join(root, 'generated/schema/public/mapped_test.go'), goTest)
  const env = {
    ...process.env,
    GOFLAGS: '-mod=mod',
    GOPROXY: 'off',
    GOTOOLCHAIN: 'local',
    PGSID_MAPPED_RESULTS: join(root, 'results.json'),
  }
  const go = process.env['PGSID_GO_BINARY'] ?? 'go'
  for (const args of [
    ['vet', './...'],
    ['test', '-count=1', './generated/schema/public/'],
  ])
    await promisify(execFile)(go, args, { cwd: root, env, timeout: 240_000 }).catch(
      (error: { stdout: string; stderr: string }) => {
        throw new Error(error.stdout + error.stderr, { cause: error })
      },
    )
  expect(JSON.parse(await readFile(env.PGSID_MAPPED_RESULTS, 'utf8'))).toEqual({
    // A Go string reaches numeric's and point's input as text.
    'total 5': 'true',
    'total -1': 'false',
    'total abc': '22P02 invalid input syntax for type numeric: "abc"',
    'total NULL': 'null',
    'spot (1,2)': 'true',
    'spot (0,0)': 'false',
    'spot (0': '22P02 invalid input syntax for type point: "(0"',
    price: 'value for domain pos violates check constraint "pos_check"',
    // The domain's constructor reads the text it is given too.
    'new price': 'value for domain pos violates check constraint "pos_check" (SQLSTATE 23514)',
    'new price abc': 'invalid input syntax for type numeric: "abc" (SQLSTATE 22P02)',
    'new price 1': '<nil>',
    // Any other type, the date and time types' text, which their input reads under the session's
    // settings, and a container's mapped parts are not read.
    raw: 'unsupported',
    totals: 'unsupported',
    day: 'unsupported',
    ring: 'unsupported',
    tx: 'unsupported',
    item: 'unsupported',
    flag: 'unsupported',
  })
}, 300_000)
