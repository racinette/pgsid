import { strictestDiagnostics } from '../support/strictest-typescript.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { domainMade } from '../support/typescript-domains.js'
import { buildProject } from '../support/declared-settings.js'
import { goElements } from '../support/go-arrays.js'
import { writeGoModule } from '../support/go-module.js'
import { evaluating } from './check-evaluations.js'
import { arrayOf } from '../support/typescript-arrays.js'

// Names that sort against declaration order: the server checks a table's CHECKs by name and a
// domain's base domain first, after the columns' domains in column order. An XPath number's text
// follows a session setting the project does not declare: that check stays undecided with every
// input given, and sorting last, it leaves nothing after it to report. The array of a domain whose
// CHECK parses text through a text search configuration is one the evaluator does not read, and
// the server reads every value before any check, so a value of it leaves every check of its row
// undecided, whether a check reads it or not: the
// ledger's rows give it NULL, and a check reading it has a table of its own. A domain of another
// schema has its type in that schema's module. A NOT NULL column of a nullable domain gives its value to the
// domain's checks made nullable, and an empty polygon is a value Go holds but no server input
// reads. A ratio of zero raises evaluating its domain's check.
// No table CHECK reads the ledger's tiny column, and the tallies table has no CHECK: the server
// still checks a value of either domain as it reads the parameter. A domain whose name needs
// quoting is the parameter's type all the same.
const schema = `CREATE SCHEMA other;
CREATE DOMAIN other.tiny AS integer CONSTRAINT tiny_bound CHECK (VALUE < 10);
CREATE DOMAIN nonzero AS integer CONSTRAINT z_nonzero CHECK (VALUE <> 0);
CREATE DOMAIN negative AS nonzero CONSTRAINT a_negative CHECK (VALUE < 0);
CREATE DOMAIN code AS varchar(3) CONSTRAINT code_words CHECK (length(to_tsvector('simple', VALUE)) >= 0);
CREATE TABLE ledger (
  id integer PRIMARY KEY,
  amount negative,
  label text,
  divisor integer,
  codes code[],
  n integer,
  tiny other.tiny,
  CONSTRAINT c_label CHECK (label <> ''),
  CONSTRAINT b_amount CHECK (amount < -5),
  CONSTRAINT d_divisor CHECK (10 / divisor > 0),
  CONSTRAINT x_half CHECK ((xpath('1 div ' || n, '<r/>'::xml))[1]::text = '0.5')
);
CREATE TABLE coded (codes code[], CONSTRAINT x_codes CHECK (cardinality(codes) > 0));
CREATE TABLE debts (amount negative NOT NULL, CONSTRAINT bounded CHECK (amount > -100));
CREATE TABLE shapes (area polygon, CONSTRAINT area_present CHECK (area IS NOT NULL));
CREATE DOMAIN ratio AS integer CONSTRAINT r_divides CHECK (10 / VALUE > 0);
CREATE TABLE ratios (r ratio, CONSTRAINT r_small CHECK (r < 100));
CREATE TABLE tallies (count negative, note text);
CREATE DOMAIN "Odd Dom" AS integer CONSTRAINT odd_positive CHECK (VALUE > 0);
CREATE TABLE odds (o "Odd Dom", CONSTRAINT o_small CHECK (o < 100));
`
const queries = `-- name: InsertLedger :exec
INSERT INTO ledger (id, amount, label, divisor) VALUES (@id, @amount, @label, @divisor);

-- name: InsertDebt :exec
INSERT INTO debts (amount) VALUES (@amount);

-- name: InsertRatio :exec
INSERT INTO ratios (r) VALUES (@r);

-- name: InsertTiny :exec
INSERT INTO ledger (id, tiny) VALUES (@id, @tiny);

-- name: InsertTally :exec
INSERT INTO tallies (count, note) VALUES (@count, @note);

-- name: InsertOdd :exec
INSERT INTO odds (o) VALUES (@o);
`

type Failure =
  | { kind: 'violation'; owner: string; constraint: string; domain?: string; relation?: string }
  | {
      kind: 'evaluation'
      owner: string
      constraint: string
      error: { kind: 'sql'; code: string; message: string }
    }
type Validation = { ok: true; value: undefined } | { ok: false; error: Failure }
type Checks = {
  evaluatePublicLedgerChecks(
    row: object,
  ): readonly { constraint: string; result: { ok: boolean; error?: { kind: string } } }[]
  validatePublicLedgerChecks(row: object): Validation
  validatePublicLedgerRow(row: object): Validation
  validatePublicNegativeDomainChecks(row: object): Validation
  evaluatePublicCodedChecks(row: object): readonly { constraint: string; read?: string }[]
}

const usage = `import {
  validatePublicLedgerChecks,
  validatePublicLedgerRow,
  type CheckValidationFailure,
} from './generated/schema/public/checks.js'
import * as pg from '@pgsid/runtime/pg'
import type { Result } from '@pgsid/runtime/queryable'
const id = pg.must(pg.int4(1)).value
const complete = { id, amount: null, label: null, divisor: null, codes: null, n: null, tiny: null }
validatePublicLedgerRow(complete)
// @ts-expect-error A complete row gives every column.
validatePublicLedgerRow({ id, amount: null, label: null, divisor: null, codes: null, n: null })
// @ts-expect-error A complete row gives each column a value or NULL.
validatePublicLedgerRow({ ...complete, label: undefined })
validatePublicLedgerChecks({ id })
const validated: Result<void, CheckValidationFailure> = validatePublicLedgerChecks({})
void validated
`

let root: string
let db: PGlite
let checks: Checks

// A domain's check of a call no target answers for leaves it without a constructor.
const uncheckedCode = expect.objectContaining({
  code: 'unchecked-domain',
  severity: 'info',
  message: `Domain public.code has no constructor, since its check "code_words" is left to the server: the evaluator does not support what it calls or reads. A query can make its value by a cast, such as $1::character varying::public.code, which cuts the value to the domain's length`,
})

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-check-validators-'))
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/ledger.sql'), queries)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
      schema: { outDir: generated/schema }
      queries:
        out:
          queries:
            types: generated/types
            runtime: generated/runtime
    go:
      schema: { outDir: generated/go/schema }
      queries:
        out:
          queries: generated/go/queries
`,
  )
  await writeGoModule(root, 'example.com/pgsid-check-validators')
  const built = await buildProject({ baseDirectory: root })
  // The check left to the server is reported for each target.
  expect(built.state.diagnostics.map(({ diagnostic }) => diagnostic)).toEqual([
    uncheckedCode,
    uncheckedCode,
  ])
  checks = evaluating(await import(join(root, 'generated/schema/public/checks.ts'))) as Checks
  db = new PGlite()
  await db.exec(schema)
}, 300_000)
afterAll(async () => {
  await db?.close()
  await rm(root, { recursive: true, force: true })
})

// What the server answers for inserting the row: nothing, or the SQLSTATE and the constraint it
// names.
const server = async (
  row: Record<string, unknown>,
  table = 'ledger',
): Promise<{ code: string; constraint?: string } | null> => {
  const columns = Object.keys(row)
  await db.exec('BEGIN')
  try {
    await db.query(
      `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map((_, index) => `$${index + 1}`).join(', ')})`,
      columns.map((column) => {
        const value = row[column]
        return Array.isArray(value) ? `{${value.join(',')}}` : value
      }),
    )
    return null
  } catch (error) {
    const { code, constraint } = error as { code: string; constraint?: string }
    return constraint === undefined ? { code } : { code, constraint }
  } finally {
    await db.exec('ROLLBACK')
  }
}
// The server's answer as the validator gives it.
const answer = (validation: Validation): { code: string; constraint?: string } | null =>
  validation.ok
    ? null
    : validation.error.kind === 'violation'
      ? { code: '23514', constraint: validation.error.constraint }
      : { code: validation.error.error.code }

const complete = { id: 1, amount: -10, label: 'x', divisor: 1, codes: null, n: 2, tiny: 1 }

const cases: { row: Record<string, unknown>; expected: Validation }[] = [
  { row: complete, expected: { ok: true, value: undefined } },
  // Two table checks: the one first by name, though declared second.
  {
    row: { ...complete, amount: -3, label: '' },
    expected: {
      ok: false,
      error: {
        kind: 'violation',
        owner: 'public.ledger',
        constraint: 'b_amount',
        relation: 'ledger',
      },
    },
  },
  // A domain check and table checks: the column's domain first, and of it the base domain's
  // check, though its name sorts last.
  {
    row: { ...complete, amount: 0, label: '' },
    expected: {
      ok: false,
      error: {
        kind: 'violation',
        owner: 'public.nonzero',
        constraint: 'z_nonzero',
        domain: 'negative',
      },
    },
  },
  {
    row: { ...complete, amount: 5 },
    expected: {
      ok: false,
      error: {
        kind: 'violation',
        owner: 'public.negative',
        constraint: 'a_negative',
        domain: 'negative',
      },
    },
  },
  // Two domain columns: the first column's.
  {
    row: { ...complete, amount: 5, tiny: 20 },
    expected: {
      ok: false,
      error: {
        kind: 'violation',
        owner: 'public.negative',
        constraint: 'a_negative',
        domain: 'negative',
      },
    },
  },
  {
    row: { ...complete, tiny: 20 },
    expected: {
      ok: false,
      error: {
        kind: 'violation',
        owner: 'other.tiny',
        constraint: 'tiny_bound',
        domain: 'other.tiny',
      },
    },
  },
  {
    row: { ...complete, divisor: 0 },
    expected: {
      ok: false,
      error: {
        kind: 'evaluation',
        owner: 'public.ledger',
        constraint: 'd_divisor',
        error: { kind: 'sql', code: '22012', message: 'division by zero' },
      },
    },
  },
  // NULL passes a check.
  {
    row: { id: 1, amount: null, label: null, divisor: null, codes: null, n: null, tiny: null },
    expected: { ok: true, value: undefined },
  },
]

describe('generated CHECK validators', () => {
  it('give the first check the server reports', async () => {
    for (const { row, expected } of cases) {
      const validation = checks.validatePublicLedgerChecks(row)
      expect(validation, JSON.stringify(row)).toEqual(expected)
      expect(checks.validatePublicLedgerRow(row), JSON.stringify(row)).toEqual(expected)
      expect(answer(validation), JSON.stringify(row)).toEqual(await server(row))
    }
  })

  it('skip checks only the database or the server decides and still report later definite failures', async () => {
    const row = { ...complete, divisor: 0 }
    const undecided = Object.fromEntries(
      checks
        .evaluatePublicLedgerChecks(row)
        .filter(({ result }) => !result.ok)
        .map(({ constraint, result }) => [constraint, result.error!.kind]),
    )
    expect(undecided).toEqual({ x_half: 'database', d_divisor: 'sql' })
    expect(checks.evaluatePublicCodedChecks({ codes: arrayOf(['ab']) })).toMatchObject([
      {
        constraint: 'x_codes',
        read: 'codes',
        result: { ok: false, error: { kind: 'unsupported' } },
      },
    ])
    expect(
      checks.validatePublicLedgerChecks({ ...complete, codes: arrayOf(['ab']), amount: -3 }),
    ).toEqual({
      ok: false,
      error: {
        kind: 'violation',
        owner: 'public.ledger',
        constraint: 'b_amount',
        relation: 'ledger',
      },
    })
    expect(checks.validatePublicLedgerChecks(row)).toMatchObject({
      ok: false,
      error: { kind: 'evaluation', constraint: 'd_divisor' },
    })
    expect(answer(checks.validatePublicLedgerChecks(row))).toEqual(await server(row))
    // Omitted columns leave the checks reading them undecided; validators skip those so any
    // definite failure on supplied columns is still reported.
    expect(checks.validatePublicLedgerChecks({})).toEqual({ ok: true, value: undefined })
    expect(checks.validatePublicLedgerChecks({ label: '' })).toEqual({
      ok: false,
      error: {
        kind: 'violation',
        owner: 'public.ledger',
        constraint: 'c_label',
        relation: 'ledger',
      },
    })
    expect(checks.validatePublicLedgerChecks({ amount: -3, label: '' })).toEqual({
      ok: false,
      error: {
        kind: 'violation',
        owner: 'public.ledger',
        constraint: 'b_amount',
        relation: 'ledger',
      },
    })
    expect(
      answer(checks.validatePublicLedgerChecks({ id: 1, amount: -3, label: '', tiny: null })),
    ).toEqual(await server({ id: 1, amount: -3, label: '', tiny: null }))
    expect(
      checks.validatePublicLedgerChecks({ id: 1, amount: -10, label: '', tiny: null }),
    ).toEqual({
      ok: false,
      error: {
        kind: 'violation',
        owner: 'public.ledger',
        constraint: 'c_label',
        relation: 'ledger',
      },
    })
  })

  it("give a domain's first failing check, its base domain's first", async () => {
    for (const value of [0, 5, -1, null]) {
      const validation = checks.validatePublicNegativeDomainChecks({ value })
      const expected = await db.query('SELECT $1::negative', [value]).then(
        () => null,
        (error: { code: string; constraint?: string }) => ({
          code: error.code,
          constraint: error.constraint,
        }),
      )
      expect(answer(validation), String(value)).toEqual(expected)
    }
    expect(checks.validatePublicNegativeDomainChecks({ value: 0 })).toEqual({
      ok: false,
      error: {
        kind: 'violation',
        owner: 'public.nonzero',
        constraint: 'z_nonzero',
        domain: 'negative',
      },
    })
  })

  it('type a complete row and return a result the query runtime accepts', async () => {
    await writeFile(join(root, 'usage.ts'), usage)
    await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
    expect(strictestDiagnostics([join(root, 'usage.ts')])).toEqual([])
  }, 120_000)

  it("refuse a domain parameter's failing check where its value is made, and a row's before it is sent", async () => {
    const module = (await import(join(root, 'generated/runtime/ledger/InsertLedger.ts'))) as {
      insertLedger(
        db: unknown,
        params: Record<string, unknown>,
      ): Promise<{ ok: boolean; error?: { code?: string; constraint?: string; message?: string } }>
    }
    let calls = 0
    const queryable = {
      queryText: () => {
        calls++
        return Promise.resolve({ rows: [], fields: [] })
      },
    }
    const rejected = async (params: Record<string, unknown>) => {
      const result = await module.insertLedger(queryable, params)
      return result.ok ? null : result.error
    }
    // The message names the column's domain, though a base domain declares the check, as the
    // project's search path shows it.
    const types = (await import(join(root, 'generated/schema/public/types.ts'))) as object
    const refused = domainMade(types, 'negative', 0, {})
    const local = refused.ok ? null : refused.error
    expect(local).toMatchObject({
      code: '23514',
      constraint: 'z_nonzero',
      message: 'value for domain negative violates check constraint "z_nonzero"',
    })
    expect(await server({ id: 1, amount: 0, label: 'x', divisor: 1 })).toEqual({
      code: '23514',
      constraint: 'z_nonzero',
    })
    const sent = await db.query('INSERT INTO ledger (id, amount) VALUES ($1, $2)', [1, 0]).then(
      () => null,
      (error: Error) => error.message,
    )
    expect(sent).toBe(local!.message!.replace('public.', ''))
    // A table check's message names the relation unqualified, as the server's does.
    const table = await rejected({ id: 1, amount: -3, label: 'x', divisor: 1 })
    expect(table).toMatchObject({
      code: '23514',
      constraint: 'b_amount',
      message: 'new row for relation "ledger" violates check constraint "b_amount"',
    })
    expect(
      await db.query('INSERT INTO ledger (id, amount) VALUES ($1, $2)', [1, -3]).then(
        () => null,
        (error: Error) => error.message,
      ),
    ).toBe(table!.message)
    expect(await rejected({ id: 1, amount: -10, label: 'x', divisor: 0 })).toMatchObject({
      code: '22012',
      constraint: 'd_divisor',
      message: 'division by zero',
    })
    expect(calls).toBe(0)
  })

  it('refuse a failing value of a domain no table CHECK reads, one of a table without CHECKs, and one of a quoted name', async () => {
    type Run = (
      db: unknown,
      params: Record<string, unknown>,
    ) => Promise<{ ok: boolean; error?: { code?: string; constraint?: string; message?: string } }>
    const { insertTiny } = (await import(join(root, 'generated/runtime/ledger/InsertTiny.ts'))) as {
      insertTiny: Run
    }
    const { insertTally } = (await import(
      join(root, 'generated/runtime/ledger/InsertTally.ts')
    )) as { insertTally: Run }
    const { insertOdd } = (await import(join(root, 'generated/runtime/ledger/InsertOdd.ts'))) as {
      insertOdd: Run
    }
    let calls = 0
    const queryable = {
      queryText: () => {
        calls++
        return Promise.resolve({ rows: [], fields: [] })
      },
    }
    const rejected = async (run: Run, params: Record<string, unknown>) => {
      const result = await run(queryable, params)
      return result.ok ? null : result.error
    }
    // Each parameter takes what its domain's constructor made, which refuses the value.
    const own = (await import(join(root, 'generated/schema/public/types.ts'))) as object
    const other = (await import(join(root, 'generated/schema/other/types.ts'))) as object
    const refusal = (module: object, name: string, value: unknown) => {
      const made = domainMade(module, name, value, {})
      return made.ok ? null : made.error
    }
    expect(refusal(other, 'tiny', 10)).toMatchObject({
      code: '23514',
      constraint: 'tiny_bound',
      message: 'value for domain other.tiny violates check constraint "tiny_bound"',
    })
    expect(await server({ id: 1, tiny: 10 })).toEqual({ code: '23514', constraint: 'tiny_bound' })
    expect(refusal(own, 'negative', 0)).toMatchObject({
      code: '23514',
      constraint: 'z_nonzero',
      message: 'value for domain negative violates check constraint "z_nonzero"',
    })
    expect(await server({ count: 0, note: 'x' }, 'tallies')).toEqual({
      code: '23514',
      constraint: 'z_nonzero',
    })
    expect(refusal(own, 'oddDom', 0)).toMatchObject({
      code: '23514',
      constraint: 'odd_positive',
      message: 'value for domain "Odd Dom" violates check constraint "odd_positive"',
    })
    expect(await server({ o: 0 }, 'odds')).toEqual({ code: '23514', constraint: 'odd_positive' })
    expect(await rejected(insertOdd, { o: 200 })).toMatchObject({
      code: '23514',
      constraint: 'o_small',
      message: 'new row for relation "odds" violates check constraint "o_small"',
    })
    expect(await server({ o: 200 }, 'odds')).toEqual({ code: '23514', constraint: 'o_small' })
    expect(calls).toBe(0)
    expect(await rejected(insertTiny, { id: 1, tiny: 9 })).toBeNull()
    expect(await rejected(insertTally, { count: -3, note: 'x' })).toBeNull()
    expect(await rejected(insertOdd, { o: 5 })).toBeNull()
    expect(calls).toBe(3)
    // One forced past the constructor is sent, for the server to refuse.
    expect(await rejected(insertTiny, { id: 1, tiny: 10 })).toBeNull()
    expect(await rejected(insertTally, { count: 0, note: 'x' })).toBeNull()
    expect(await rejected(insertOdd, { o: 0 })).toBeNull()
    expect(calls).toBe(6)
  })
})

// A ledger row as a Go literal of the type given, each column a value or NULL: a check input's
// fields hold theirs as a pgsid.CheckValue of the column's base type, the table struct's hold them
// in its nullable field type.
const goLedger = (row: Record<string, unknown>, input: boolean): string => {
  // Each column's base type, whether the table struct holds it through a pointer, and its value.
  const types: Record<
    string,
    { base: string; pointer: boolean; value: (value: unknown) => string }
  > = {
    id: { base: 'int32', pointer: false, value: (value) => `int32(${String(value)})` },
    amount: {
      base: 'Negative',
      pointer: true,
      value: (value) => `pgsidtest.SentInteger[Negative](${String(value)})`,
    },
    label: { base: 'string', pointer: true, value: (value) => JSON.stringify(value) },
    divisor: { base: 'int32', pointer: true, value: (value) => `int32(${String(value)})` },
    codes: {
      base: 'pgsid.Array1[Code]',
      pointer: true,
      value: (value) =>
        `elements([]Code{${(value as string[]).map((code) => `pgsidtest.SentText[Code](${JSON.stringify(code)})`).join(', ')}})`,
    },
    n: { base: 'int32', pointer: true, value: (value) => `int32(${String(value)})` },
    tiny: {
      base: 'other.Tiny',
      pointer: true,
      value: (value) => `pgsidtest.SentInteger[other.Tiny](${String(value)})`,
    },
  }
  const fields = Object.entries(row).map(([name, value]) => {
    const { base, pointer, value: literal } = types[name]!
    const field = `${name[0]!.toUpperCase()}${name.slice(1)}`
    if (input)
      return `${field}: ${value === null ? `pgsid.NullCheckValue[${base}]()` : `pgsid.KnownCheckValue(${literal(value)})`}`
    const given = !pointer
      ? literal(value)
      : value === null
        ? `pgsid.Null[${base}]{}`
        : `pgsid.Null[${base}]{V: ${literal(value)}, Valid: true}`
    return `${field}: ${given}`
  })
  return `${input ? 'PublicLedgerCheckInput' : 'Ledger'}{${fields.join(', ')}}`
}

const goValidators = (rows: readonly Record<string, unknown>[]) => `package public

import (
	"encoding/json"
	"errors"
	"os"
	"reflect"
	"testing"

	"example.com/pgsidtest"
	pgsid "github.com/racinette/pgsid/go"
	other "example.com/pgsid-check-validators/generated/go/schema/other"
)

${goElements}
func ptr[T any](value T) *T { return &value }

// A validation as the TypeScript validators give it, to compare the two as JSON.
func plain(failure pgsid.CheckValidationFailure) map[string]any {
	var violation *pgsid.CheckViolation
	var evaluation *pgsid.CheckEvaluationFailure
	var sql *pgsid.SQLError
	switch {
	case failure == nil:
		return map[string]any{"ok": true}
	case errors.As(failure, &violation):
		return map[string]any{"ok": false, "error": map[string]any{"kind": "violation", "owner": violation.Owner(), "constraint": violation.Constraint()}}
	case errors.As(failure, &evaluation) && errors.As(failure, &sql):
		return map[string]any{"ok": false, "error": map[string]any{"kind": "evaluation", "owner": evaluation.Owner(), "constraint": evaluation.Constraint(), "error": map[string]any{"kind": "sql", "code": sql.SQLState(), "message": sql.Message()}}}
	}
	panic(failure)
}

// A failure's kind, told by its type.
func kind(failure pgsid.CheckFailure) string {
	var sql *pgsid.SQLError
	var database *pgsid.UndecidedDatabase
	var unsupported *pgsid.Unsupported
	switch {
	case errors.As(failure, &sql):
		return "sql"
	case errors.As(failure, &database):
		return "database"
	case errors.As(failure, &unsupported):
		return "unsupported"
	}
	return "value"
}

func TestValidators(t *testing.T) {
	rows := []PublicLedgerCheckInput{${rows.map((row) => goLedger(row, true)).join(', ')}}
	complete := []Ledger{${rows.map((row) => goLedger(row, false)).join(', ')}}
	var checks, completeRows []map[string]any
	for index := range rows {
		checks = append(checks, plain(ValidatePublicLedgerChecks(rows[index])))
		completeRows = append(completeRows, plain(ValidatePublicLedgerRow(complete[index])))
	}
	// Database and Unsupported checks pass on to a later SQL error.
	divided := rows[0]
	divided.Divisor = pgsid.KnownCheckValue(int32(0))
	evaluations, err := EvaluatePublicLedgerChecks(divided)
	if err != nil {
		t.Fatal(err)
	}
	undecided := map[string]string{}
	for _, evaluation := range evaluations {
		if _, failure := evaluation.Result(); failure != nil {
			undecided[evaluation.Constraint()] = kind(failure)
		}
	}
	domain := map[string]any{}
	for name, value := range map[string]*Negative{"0": ptr(pgsidtest.SentInteger[Negative](0)), "5": ptr(pgsidtest.SentInteger[Negative](5)), "-1": ptr(pgsidtest.SentInteger[Negative](-1)), "null": nil} {
		domain[name] = plain(ValidatePublicNegativeDomainChecks(PublicNegativeCheckInput{Value: pgsid.CheckValueOf(value)}))
	}
	debts := map[string]any{}
	for name, value := range map[string]Negative{"0": pgsidtest.SentInteger[Negative](0), "5": pgsidtest.SentInteger[Negative](5), "-3": MustNewNegative(-3), "-200": MustNewNegative(-200)} {
		debts[name] = plain(ValidatePublicDebtsChecks(PublicDebtsCheckInput{Amount: pgsid.KnownCheckValue(value)}))
		if row := plain(ValidatePublicDebtsRow(Debts{Amount: value})); !reflect.DeepEqual(row, debts[name]) {
			t.Fatalf("debts row %s: %v, %v", name, row, debts[name])
		}
	}
	document, err := json.Marshal(map[string]any{
		"checks":    checks,
		"rows":      completeRows,
		"undecided": undecided,
		"divided":   plain(ValidatePublicLedgerChecks(divided)),
		"omitted":   plain(ValidatePublicLedgerChecks(PublicLedgerCheckInput{})),
		"label":     plain(ValidatePublicLedgerChecks(PublicLedgerCheckInput{Id: pgsid.KnownCheckValue(int32(1)), Amount: pgsid.KnownCheckValue(pgsidtest.SentInteger[Negative](-10)), Label: pgsid.KnownCheckValue(""), Tiny: pgsid.NullCheckValue[other.Tiny]()})),
		"unread":    plain(ValidatePublicLedgerChecks(PublicLedgerCheckInput{Label: pgsid.KnownCheckValue("")})),
		"untiny":    plain(ValidatePublicLedgerChecks(PublicLedgerCheckInput{Amount: pgsid.KnownCheckValue(pgsidtest.SentInteger[Negative](-10)), Label: pgsid.KnownCheckValue("")})),
		"domain":    domain,
		"debts":     debts,
		// A violation's text names the domain a value is read as, or is the row's.
		"messages": map[string]string{
			"ledger amount": ValidatePublicLedgerChecks(PublicLedgerCheckInput{Amount: pgsid.KnownCheckValue(pgsidtest.SentInteger[Negative](0))}).Error(),
			"ledger tiny":   ValidatePublicLedgerChecks(PublicLedgerCheckInput{Amount: pgsid.NullCheckValue[Negative](), Tiny: pgsid.KnownCheckValue(pgsidtest.SentInteger[other.Tiny](20))}).Error(),
			"ledger label":  ValidatePublicLedgerChecks(PublicLedgerCheckInput{Id: pgsid.KnownCheckValue(int32(1)), Amount: pgsid.KnownCheckValue(pgsidtest.SentInteger[Negative](-10)), Label: pgsid.KnownCheckValue(""), Tiny: pgsid.NullCheckValue[other.Tiny]()}).Error(),
			"nonzero":       ValidatePublicNonzeroDomainChecks(PublicNonzeroCheckInput{Value: pgsid.KnownCheckValue(pgsidtest.SentInteger[Nonzero](0))}).Error(),
			"negative":      ValidatePublicNegativeDomainChecks(PublicNegativeCheckInput{Value: pgsid.KnownCheckValue(pgsidtest.SentInteger[Negative](0))}).Error(),
			"debts":         ValidatePublicDebtsChecks(PublicDebtsCheckInput{Amount: pgsid.KnownCheckValue(pgsidtest.SentInteger[Negative](0))}).Error(),
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(os.Getenv("PGSID_VALIDATIONS"), document, 0o600); err != nil {
		t.Fatal(err)
	}
}

// Success is an untyped nil, also once held as an error.
func TestSuccessIsNil(t *testing.T) {
	failure := ValidatePublicLedgerChecks(PublicLedgerCheckInput{})
	var err error = failure
	if failure != nil || err != nil {
		t.Fatalf("success: %#v", failure)
	}
	err = ValidatePublicNegativeDomainChecks(PublicNegativeCheckInput{Value: pgsid.KnownCheckValue(pgsidtest.SentInteger[Negative](-1))})
	if err != nil {
		t.Fatalf("domain success: %#v", err)
	}
}

// A value its Go type holds but the server cannot read fails with the error the server's input
// raises reading it as pgx sends it: poly_recv refuses a polygon without points.
func TestConversionFailure(t *testing.T) {
	failure := ValidatePublicShapesChecks(PublicShapesCheckInput{Area: pgsid.KnownCheckValue(pgsid.Polygon{})})
	var sql *pgsid.SQLError
	if !errors.As(failure, &sql) || sql.SQLState() != "22P03" || sql.Message() != \`invalid number of points in external "polygon" value\` {
		t.Fatalf("empty polygon: %#v", failure)
	}
	if failure := ValidatePublicShapesChecks(PublicShapesCheckInput{Area: pgsid.NullCheckValue[pgsid.Polygon]()}); plain(failure)["ok"] != false {
		t.Fatalf("NULL polygon: %#v", failure)
	}
}

// Every failure is made by its constructor, which refuses a value that would mean nothing.
func TestConstructors(t *testing.T) {
	for name, build := range map[string]func(){
		"violation owner":       func() { pgsid.NewCheckViolation("", "c", "m") },
		"violation constraint":  func() { pgsid.NewCheckViolation("public.t", "", "m") },
		"violation message":     func() { pgsid.NewCheckViolation("public.t", "c", "") },
		"evaluation owner":      func() { pgsid.NewCheckEvaluationFailure("", "c", pgsid.NewSQLError("22012", "division by zero")) },
		"evaluation constraint": func() { pgsid.NewCheckEvaluationFailure("public.t", "", pgsid.NewSQLError("22012", "division by zero")) },
		"evaluation error":      func() { pgsid.NewCheckEvaluationFailure("public.t", "c", nil) },
	} {
		func() {
			defer func() {
				if recover() == nil {
					t.Fatalf("%s: no panic", name)
				}
			}()
			build()
		}()
	}
	var failure pgsid.CheckValidationFailure = pgsid.NewConversionError(errors.New("refused"))
	if failure.Error() != "refused" {
		t.Fatal(failure)
	}
}
`

const goExecutor = `package ledger

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"testing"

	"example.com/pgsidtest"
	pgsid "github.com/racinette/pgsid/go"
	pgsidpgx "example.com/pgsid-check-validators/generated/go/queries/pgsid/pgx"
	other "example.com/pgsid-check-validators/generated/go/schema/other"
	public "example.com/pgsid-check-validators/generated/go/schema/public"
	"github.com/jackc/pgx/v5/pgconn"
)

type recordingDB struct {
	pgsidpgx.DBTX
	calls int
}

func (db *recordingDB) Exec(context.Context, string, ...any) (pgconn.CommandTag, error) {
	db.calls++
	return pgconn.NewCommandTag("INSERT 0 1"), nil
}

func ptr[T any](value T) *T { return &value }
func refused[T any](_ T, err error) error { return err }

// A rejection as a plain value: its type, SQLSTATE, message, and constraint where it names one.
func plain(err error) map[string]any {
	var sql *pgsid.SQLError
	var violation *pgsid.CheckViolation
	var evaluation *pgsid.CheckEvaluationFailure
	switch {
	case errors.As(err, &violation):
		return map[string]any{"type": "violation", "code": violation.SQLState(), "owner": violation.Owner(), "constraint": violation.Constraint(), "message": err.Error()}
	case errors.As(err, &evaluation) && errors.As(err, &sql):
		return map[string]any{"type": "evaluation", "code": evaluation.SQLState(), "owner": evaluation.Owner(), "constraint": evaluation.Constraint(), "message": err.Error(), "raised": sql.Message()}
	case errors.As(err, &sql):
		return map[string]any{"type": "sql", "code": sql.SQLState(), "message": sql.Message()}
	}
	return map[string]any{"type": "other", "message": err.Error()}
}

func TestPrevalidation(t *testing.T) {
	db := &recordingDB{}
	queries := New(db)
	ctx := context.Background()
	ledger := func(amount, divisor int32) error {
		return queries.InsertLedger(ctx, InsertLedgerParams{Id: 1, Amount: pgsid.NullFromPtr(ptr(public.MustNewNegative(amount))), Label: pgsid.NullFromPtr(ptr("x")), Divisor: pgsid.NullFromPtr(ptr(divisor))})
	}
	rejections := map[string]any{
		"domain":     plain(refused(public.NewNegative(0))),
		"table":      plain(ledger(-3, 1)),
		"evaluation": plain(ledger(-10, 0)),
		"debtTable":  plain(queries.InsertDebt(ctx, InsertDebtParams{Amount: public.MustNewNegative(-200)})),
		"ratio":      plain(refused(public.NewRatio(0))),
		"tiny":       plain(refused(other.NewTiny(10))),
		"odd":        plain(refused(public.NewOddDom(0))),
		"oddTable":   plain(queries.InsertOdd(ctx, InsertOddParams{O: pgsid.NullFromPtr(ptr(public.MustNewOddDom(200)))})),
	}
	if db.calls != 0 {
		t.Fatalf("a rejected write was sent: %d", db.calls)
	}
	if err := ledger(-10, 1); err != nil {
		t.Fatal(err)
	}
	if err := queries.InsertDebt(ctx, InsertDebtParams{Amount: public.MustNewNegative(-3)}); err != nil {
		t.Fatal(err)
	}
	if err := queries.InsertTiny(ctx, InsertTinyParams{Id: 1, Tiny: pgsid.NullFromPtr(ptr(other.MustNewTiny(9)))}); err != nil {
		t.Fatal(err)
	}
	if err := queries.InsertTally(ctx, InsertTallyParams{Count: pgsid.NullFromPtr(ptr(public.MustNewNegative(-3))), Note: pgsid.NullFromPtr(ptr("x"))}); err != nil {
		t.Fatal(err)
	}
	if err := queries.InsertOdd(ctx, InsertOddParams{O: pgsid.NullFromPtr(ptr(public.MustNewOddDom(5)))}); err != nil {
		t.Fatal(err)
	}
	if db.calls != 5 {
		t.Fatalf("calls: %d", db.calls)
	}
	// A value past its constructor is sent, for the server to refuse.
	zero := pgsidtest.SentInteger[public.Negative](0)
	for name, err := range map[string]error{
		"debt":  queries.InsertDebt(ctx, InsertDebtParams{Amount: zero}),
		"ratio": queries.InsertRatio(ctx, InsertRatioParams{R: pgsid.NullFromPtr(ptr(pgsidtest.SentInteger[public.Ratio](0)))}),
		"tiny":  queries.InsertTiny(ctx, InsertTinyParams{Id: 1, Tiny: pgsid.NullFromPtr(ptr(pgsidtest.SentInteger[other.Tiny](10)))}),
		"tally": queries.InsertTally(ctx, InsertTallyParams{Count: pgsid.NullFromPtr(&zero), Note: pgsid.NullFromPtr(ptr("x"))}),
		"odd":   queries.InsertOdd(ctx, InsertOddParams{O: pgsid.NullFromPtr(ptr(pgsidtest.SentInteger[public.OddDom](0)))}),
	} {
		if err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
	if db.calls != 10 {
		t.Fatalf("calls: %d", db.calls)
	}
	document, err := json.Marshal(rejections)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(os.Getenv("PGSID_PREVALIDATION"), document, 0o600); err != nil {
		t.Fatal(err)
	}
}
`

describe('generated Go CHECK validators', () => {
  type GoValidation = { ok: boolean; error?: Failure }
  let validations: {
    checks: GoValidation[]
    rows: GoValidation[]
    undecided: Record<string, string>
    divided: GoValidation
    omitted: GoValidation
    label: GoValidation
    unread: GoValidation
    untiny: GoValidation
    domain: Record<string, GoValidation>
    debts: Record<string, GoValidation>
    messages: Record<string, string>
  }
  let prevalidation: Record<
    string,
    { type: string; code?: string; constraint?: string; message: string; raised?: string }
  >
  // Validation success as Go gives it, which has no value, and a violation without the domain or
  // the relation its message names.
  const goExpected = (validation: Validation): GoValidation =>
    JSON.parse(JSON.stringify(validation), (key, value: unknown) =>
      key === 'domain' || key === 'relation' ? undefined : value,
    ) as GoValidation

  beforeAll(async () => {
    await writeFile(
      join(root, 'generated/go/schema/public/validators_test.go'),
      goValidators(cases.map(({ row }) => row)),
    )
    await writeFile(join(root, 'generated/go/queries/ledger/prevalidation_test.go'), goExecutor)
    const env = {
      ...process.env,
      PGSID_VALIDATIONS: join(root, 'validations.json'),
      PGSID_PREVALIDATION: join(root, 'prevalidation.json'),
    }
    await promisify(execFile)(
      process.env.PGSID_GO_BINARY ?? 'go',
      ['test', '-count=1', './generated/go/schema/public/', './generated/go/queries/ledger/'],
      { cwd: root, env },
    ).catch((error: { stdout: string; stderr: string }) => {
      throw new Error(error.stdout + error.stderr, { cause: error })
    })
    validations = JSON.parse(await readFile(env.PGSID_VALIDATIONS, 'utf8')) as typeof validations
    prevalidation = JSON.parse(
      await readFile(env.PGSID_PREVALIDATION, 'utf8'),
    ) as typeof prevalidation
  }, 600_000)

  it('give the first check the server reports', async () => {
    for (const [index, { row, expected }] of cases.entries()) {
      expect(validations.checks[index], JSON.stringify(row)).toEqual(goExpected(expected))
      expect(validations.rows[index], JSON.stringify(row)).toEqual(goExpected(expected))
      expect(answer(validations.checks[index] as Validation), JSON.stringify(row)).toEqual(
        await server(row),
      )
    }
  })

  it('skip checks only the database or the server decides and still report later definite failures', () => {
    expect(validations.undecided).toEqual({
      x_half: 'database',
      d_divisor: 'sql',
    })
    expect(validations.divided).toMatchObject({
      ok: false,
      error: { kind: 'evaluation', constraint: 'd_divisor' },
    })
    expect(validations.omitted).toEqual({ ok: true })
    expect(validations.unread).toEqual({
      ok: false,
      error: { kind: 'violation', owner: 'public.ledger', constraint: 'c_label' },
    })
    expect(validations.untiny).toEqual({
      ok: false,
      error: { kind: 'violation', owner: 'public.ledger', constraint: 'c_label' },
    })
    expect(validations.label).toEqual({
      ok: false,
      error: { kind: 'violation', owner: 'public.ledger', constraint: 'c_label' },
    })
  })

  it("give a domain's first failing check, its base domain's first", async () => {
    for (const value of [0, 5, -1, null]) {
      const expected = await db.query('SELECT $1::negative', [value]).then(
        () => null,
        (error: { code: string; constraint?: string }) => ({
          code: error.code,
          constraint: error.constraint,
        }),
      )
      expect(answer(validations.domain[String(value)] as Validation), String(value)).toEqual(
        expected,
      )
    }
    expect(validations.domain['0']).toEqual({
      ok: false,
      error: { kind: 'violation', owner: 'public.nonzero', constraint: 'z_nonzero' },
    })
  })

  it("give a NOT NULL column of a nullable domain to the domain's checks", async () => {
    for (const amount of [0, 5, -3, -200]) {
      expect(answer(validations.debts[String(amount)] as Validation), String(amount)).toEqual(
        await server({ amount }, 'debts'),
      )
    }
    expect(validations.debts['0']).toEqual({
      ok: false,
      error: { kind: 'violation', owner: 'public.nonzero', constraint: 'z_nonzero' },
    })
  })

  it("refuse a value that fails its domain's check as it is made, and a row its table's refuse unsent", async () => {
    // The error is the server's, whose message names the domain made as the project's search path shows it.
    expect(prevalidation.domain).toEqual({
      type: 'sql',
      code: '23514',
      message: 'value for domain negative violates check constraint "z_nonzero"',
    })
    const sent = await db.query('INSERT INTO ledger (id, amount) VALUES ($1, $2)', [1, 0]).then(
      () => null,
      (error: Error) => error.message,
    )
    expect(sent).toBe(prevalidation.domain!.message.replace('public.', ''))
    // A table check's message is the server's, naming the relation unqualified.
    expect(prevalidation.table).toEqual({
      type: 'violation',
      code: '23514',
      owner: 'public.ledger',
      constraint: 'b_amount',
      message: 'new row for relation "ledger" violates check constraint "b_amount"',
    })
    expect(
      await db.query('INSERT INTO ledger (id, amount) VALUES ($1, $2)', [1, -3]).then(
        () => null,
        (error: Error) => error.message,
      ),
    ).toBe(prevalidation.table!.message)
    expect(prevalidation.debtTable).toEqual({
      type: 'violation',
      code: '23514',
      owner: 'public.debts',
      constraint: 'bounded',
      message: 'new row for relation "debts" violates check constraint "bounded"',
    })
    expect(
      await db.query('INSERT INTO debts (amount) VALUES ($1)', [-200]).then(
        () => null,
        (error: Error) => error.message,
      ),
    ).toBe(prevalidation.debtTable!.message)
    expect(prevalidation.evaluation).toEqual({
      type: 'evaluation',
      code: '22012',
      owner: 'public.ledger',
      constraint: 'd_divisor',
      message: 'check constraint d_divisor evaluation failed: division by zero (SQLSTATE 22012)',
      raised: 'division by zero',
    })
    // A domain whose check raises refuses with the error raised.
    expect(prevalidation.ratio).toEqual({
      type: 'sql',
      code: '22012',
      message: 'division by zero',
    })
    expect(await server({ r: 0 }, 'ratios')).toEqual({ code: '22012' })
    // A domain of another schema.
    expect(prevalidation.tiny).toEqual({
      type: 'sql',
      code: '23514',
      message: 'value for domain other.tiny violates check constraint "tiny_bound"',
    })
    expect(await server({ id: 1, tiny: 10 })).toEqual({ code: '23514', constraint: 'tiny_bound' })
    // A domain whose name needs quoting.
    expect(prevalidation.odd).toEqual({
      type: 'sql',
      code: '23514',
      message: 'value for domain "Odd Dom" violates check constraint "odd_positive"',
    })
    expect(prevalidation.oddTable).toEqual({
      type: 'violation',
      code: '23514',
      owner: 'public.odds',
      constraint: 'o_small',
      message: 'new row for relation "odds" violates check constraint "o_small"',
    })
    expect(await server({ count: 0, note: 'x' }, 'tallies')).toEqual({
      code: '23514',
      constraint: 'z_nonzero',
    })
  })

  it('report a violation in the text the server gives the value it reads', async () => {
    expect(validations.messages).toEqual({
      'ledger amount': 'value for domain negative violates check constraint "z_nonzero"',
      'ledger tiny': 'value for domain other.tiny violates check constraint "tiny_bound"',
      'ledger label': 'new row for relation "ledger" violates check constraint "c_label"',
      nonzero: 'value for domain nonzero violates check constraint "z_nonzero"',
      negative: 'value for domain negative violates check constraint "z_nonzero"',
      debts: 'value for domain negative violates check constraint "z_nonzero"',
    })
    const read = (sql: string) =>
      db.query(sql).then(
        () => null,
        (error: Error) => error.message,
      )
    expect(await read('SELECT 0::nonzero')).toBe(
      validations.messages.nonzero!.replace('public.', ''),
    )
    expect(await read('SELECT 0::negative')).toBe(
      validations.messages.negative!.replace('public.', ''),
    )
    expect(await read(`INSERT INTO ledger (id, label) VALUES (1, '')`)).toBe(
      validations.messages['ledger label'],
    )
  })
})

// Under null structs a NOT NULL column of a nullable domain reaches the domain's checks in the
// domain's null wrapper.
const goStructs = `package ledger

import (
	"context"
	"errors"
	"testing"

	"example.com/pgsidtest"
	pgsid "github.com/racinette/pgsid/go"
	pgsidpgx "example.com/pgsid-check-validators/generated/go/queries/pgsid/pgx"
	public "example.com/pgsid-check-validators/generated/go/schema/public"
	"github.com/jackc/pgx/v5/pgconn"
)

type recordingDB struct {
	pgsidpgx.DBTX
	calls int
}

func (db *recordingDB) Exec(context.Context, string, ...any) (pgconn.CommandTag, error) {
	db.calls++
	return pgconn.NewCommandTag("INSERT 0 1"), nil
}

func TestNullStructs(t *testing.T) {
	db := &recordingDB{}
	queries := New(db)
	ctx := context.Background()
	message := "value for domain negative violates check constraint \\"z_nonzero\\""
	var violation *pgsid.CheckViolation
	var refused *pgsid.SQLError
	if _, err := public.NewNegative(0); !errors.As(err, &refused) || refused.SQLState() != "23514" || refused.Message() != message {
		t.Fatalf("domain: %v", err)
	}
	if failure := public.ValidatePublicLedgerRow(public.Ledger{Id: 1, Amount: pgsid.Null[public.Negative]{V: pgsidtest.SentInteger[public.Negative](0), Valid: true}}); !errors.As(failure, &violation) || violation.Owner() != "public.nonzero" || failure.Error() != message {
		t.Fatalf("ledger row: %v", failure)
	}
	if err := queries.InsertDebt(ctx, InsertDebtParams{Amount: public.MustNewNegative(-200)}); !errors.As(err, &violation) || violation.Constraint() != "bounded" {
		t.Fatalf("debt table: %v", err)
	}
	if failure := public.ValidatePublicDebtsRow(public.Debts{Amount: pgsidtest.SentInteger[public.Negative](5)}); !errors.As(failure, &violation) || violation.Owner() != "public.negative" || violation.Constraint() != "a_negative" {
		t.Fatalf("debt row: %v", failure)
	}
	if db.calls != 0 {
		t.Fatalf("a rejected write was sent: %d", db.calls)
	}
	if err := queries.InsertDebt(ctx, InsertDebtParams{Amount: public.MustNewNegative(-3)}); err != nil {
		t.Fatal(err)
	}
	if err := queries.InsertLedger(ctx, InsertLedgerParams{Id: 1}); err != nil {
		t.Fatal(err)
	}
	if db.calls != 2 {
		t.Fatalf("calls: %d", db.calls)
	}
}
`

describe('generated Go CHECK validators with null structs', () => {
  it("give a NOT NULL column of a nullable domain to the domain's checks", async () => {
    const structs = await mkdtemp(join(tmpdir(), 'pgsid-check-validators-structs-'))
    try {
      await mkdir(join(structs, 'queries'))
      await writeFile(join(structs, 'schema.sql'), schema)
      await writeFile(join(structs, 'queries/ledger.sql'), queries)
      await writeFile(
        join(structs, 'pgsid.yaml'),
        `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    go:
      schema: { outDir: generated/go/schema }
      queries:
        out:
          queries: generated/go/queries
`,
      )
      await writeGoModule(structs, 'example.com/pgsid-check-validators')
      const built = await buildProject({ baseDirectory: structs })
      expect(built.state.diagnostics.map(({ diagnostic }) => diagnostic)).toEqual([uncheckedCode])
      await writeFile(join(structs, 'generated/go/queries/ledger/structs_test.go'), goStructs)
      await promisify(execFile)(
        process.env.PGSID_GO_BINARY ?? 'go',
        ['test', '-count=1', './generated/go/queries/ledger/'],
        { cwd: structs },
      ).catch((error: { stdout: string; stderr: string }) => {
        throw new Error(error.stdout + error.stderr, { cause: error })
      })
    } finally {
      await rm(structs, { recursive: true, force: true })
    }
  }, 600_000)
})

// A domain parameter meets its domain's checks also where the table's checks cannot take it: its
// column mapped to another Go type, which the parameter is not, and no schema package, where the
// parameter is the domain's base type.
const goMapped = `package ledger

import (
	"context"
	"errors"
	"testing"

	"example.com/pgsidtest"
	pgsid "github.com/racinette/pgsid/go"
	pgsidpgx "example.com/pgsid-check-validators/generated/go/queries/pgsid/pgx"
	public "example.com/pgsid-check-validators/generated/go/schema/public"
	"github.com/jackc/pgx/v5/pgconn"
)

type recordingDB struct {
	pgsidpgx.DBTX
	calls int
}

func (db *recordingDB) Exec(context.Context, string, ...any) (pgconn.CommandTag, error) {
	db.calls++
	return pgconn.NewCommandTag("INSERT 0 1"), nil
}

func ptr[T any](value T) *T { return &value }

func TestMappedDomainColumn(t *testing.T) {
	db := &recordingDB{}
	queries := New(db)
	ctx := context.Background()
	// The schema's row holds the column as the type it is mapped to.
	var mapped *int64 = public.Ledger{}.Amount.Ptr()
	_ = mapped
	ledger := func(amount int64, label string) error {
		return queries.InsertLedger(ctx, InsertLedgerParams{Id: 1, Amount: pgsid.NullFromPtr(ptr(pgsidtest.SentInteger[public.Negative](amount))), Label: pgsid.NullFromPtr(ptr(label)), Divisor: pgsid.NullFromPtr(ptr(int32(1)))})
	}
	message := "value for domain negative violates check constraint \\"z_nonzero\\""
	var violation *pgsid.CheckViolation
	var refused *pgsid.SQLError
	if _, err := public.NewNegative(0); !errors.As(err, &refused) || refused.SQLState() != "23514" || refused.Message() != message {
		t.Fatalf("ledger domain: %v", err)
	}
	// The table's check of the mapped column is left to the database, so a row with no other
	// failure is sent, while a later definite check violation (c_label) still rejects unsent.
	if err := ledger(-3, "x"); err != nil {
		t.Fatal(err)
	}
	if err := ledger(-10, ""); !errors.As(err, &violation) || violation.Owner() != "public.ledger" || violation.Constraint() != "c_label" {
		t.Fatalf("ledger label: %v", err)
	}
	if db.calls != 1 {
		t.Fatalf("calls: %d", db.calls)
	}
}
`

const goQueryOnly = `package ledger

import (
	"context"
	"errors"
	"testing"

	pgsid "github.com/racinette/pgsid/go"
	pgsidpgx "example.com/pgsid-check-validators/generated/go/queries/pgsid/pgx"
	"github.com/jackc/pgx/v5/pgconn"
)

type recordingDB struct {
	pgsidpgx.DBTX
	calls int
}

func (db *recordingDB) Exec(context.Context, string, ...any) (pgconn.CommandTag, error) {
	db.calls++
	return pgconn.NewCommandTag("INSERT 0 1"), nil
}

func ptr[T any](value T) *T { return &value }

func TestQueryOnlyDomainColumn(t *testing.T) {
	db := &recordingDB{}
	queries := New(db)
	ctx := context.Background()
	ledger := func(amount int32) error {
		return queries.InsertLedger(ctx, InsertLedgerParams{Id: 1, Amount: pgsid.NullFromPtr(ptr(amount)), Label: pgsid.NullFromPtr(ptr("x")), Divisor: pgsid.NullFromPtr(ptr(int32(1)))})
	}
	message := "value for domain negative violates check constraint \\"z_nonzero\\""
	var violation *pgsid.CheckViolation
	var evaluation *pgsid.CheckEvaluationFailure
	if err := ledger(0); !errors.As(err, &violation) || violation.Owner() != "public.nonzero" || violation.Constraint() != "z_nonzero" || err.Error() != message {
		t.Fatalf("ledger domain: %v", err)
	}
	if err := ledger(-3); !errors.As(err, &violation) || violation.Constraint() != "b_amount" {
		t.Fatalf("ledger table: %v", err)
	}
	if err := queries.InsertDebt(ctx, InsertDebtParams{Amount: 0}); !errors.As(err, &violation) || violation.Owner() != "public.nonzero" || err.Error() != message {
		t.Fatalf("debt domain: %v", err)
	}
	if err := queries.InsertRatio(ctx, InsertRatioParams{R: pgsid.NullFromPtr(ptr(int32(0)))}); !errors.As(err, &evaluation) || evaluation.Owner() != "public.ratio" || evaluation.Constraint() != "r_divides" {
		t.Fatalf("ratio domain: %v", err)
	}
	if db.calls != 0 {
		t.Fatalf("a rejected write was sent: %d", db.calls)
	}
	if err := ledger(-10); err != nil {
		t.Fatal(err)
	}
	if err := queries.InsertDebt(ctx, InsertDebtParams{Amount: -3}); err != nil {
		t.Fatal(err)
	}
	if db.calls != 2 {
		t.Fatalf("calls: %d", db.calls)
	}
}
`

describe('generated Go domain parameter checks', () => {
  const run = async (codegen: string, test: string, reported: readonly unknown[]) => {
    const project = await mkdtemp(join(tmpdir(), 'pgsid-check-validators-domains-'))
    try {
      await mkdir(join(project, 'queries'))
      await writeFile(join(project, 'schema.sql'), schema)
      await writeFile(join(project, 'queries/ledger.sql'), queries)
      await writeFile(
        join(project, 'pgsid.yaml'),
        `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    go:
${codegen}      queries:
        out:
          queries: generated/go/queries
`,
      )
      await writeGoModule(project, 'example.com/pgsid-check-validators')
      const built = await buildProject({ baseDirectory: project })
      expect(built.state.diagnostics.map(({ diagnostic }) => diagnostic)).toEqual(reported)
      await writeFile(join(project, 'generated/go/queries/ledger/domains_test.go'), test)
      await promisify(execFile)(
        process.env.PGSID_GO_BINARY ?? 'go',
        ['test', '-count=1', './generated/go/queries/ledger/'],
        { cwd: project },
      ).catch((error: { stdout: string; stderr: string }) => {
        throw new Error(error.stdout + error.stderr, { cause: error })
      })
    } finally {
      await rm(project, { recursive: true, force: true })
    }
  }

  it('reject a failing domain parameter whose column is mapped to another type', async () => {
    await run(
      `      mappings:
        column:
          public.ledger.amount: int64
      schema: { outDir: generated/go/schema }
`,
      goMapped,
      [uncheckedCode],
    )
  }, 600_000)

  it('reject a failing domain parameter without schema output, given as its base type', async () => {
    await run('', goQueryOnly, [])
  }, 600_000)
})
