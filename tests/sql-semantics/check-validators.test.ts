import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../../src/project-runtime.js'

// Names that sort against declaration order: the server checks a table's CHECKs by name and a
// domain's base domain first, after the columns' domains in column order. The array of a
// varchar(3) domain is one the evaluator does not read, and an XPath number's text follows a
// session setting the project does not declare: those two checks stay undecided with every input
// given. A domain of another schema has its type in that schema's module.
const schema = `CREATE SCHEMA other;
CREATE DOMAIN other.tiny AS integer CONSTRAINT tiny_bound CHECK (VALUE < 10);
CREATE DOMAIN nonzero AS integer CONSTRAINT z_nonzero CHECK (VALUE <> 0);
CREATE DOMAIN negative AS nonzero CONSTRAINT a_negative CHECK (VALUE < 0);
CREATE DOMAIN code AS varchar(3);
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
  CONSTRAINT a_codes CHECK (cardinality(codes) > 0),
  CONSTRAINT a_half CHECK ((xpath('1 div ' || n, '<r/>'::xml))[1]::text = '0.5')
);
`
const queries = `-- name: InsertLedger :exec
INSERT INTO ledger (id, amount, label, divisor) VALUES (@id, @amount, @label, @divisor);
`

type Failure =
  | { kind: 'violation'; owner: string; constraint: string }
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
}

const usage = `import {
  validatePublicLedgerChecks,
  validatePublicLedgerRow,
  type CheckValidationFailure,
} from './generated/schema/public/checks.js'
import type { Result } from './generated/runtime/ledger/pgsid/queryable.js'
const complete = { id: 1, amount: null, label: null, divisor: null, codes: null, n: null, tiny: null }
validatePublicLedgerRow(complete)
// @ts-expect-error A complete row gives every column.
validatePublicLedgerRow({ id: 1, amount: null, label: null, divisor: null, codes: null, n: null })
// @ts-expect-error A complete row gives each column a value or NULL.
validatePublicLedgerRow({ ...complete, label: undefined })
validatePublicLedgerChecks({ id: 1 })
const validated: Result<void, CheckValidationFailure> = validatePublicLedgerChecks({})
void validated
`

let root: string
let db: PGlite
let checks: Checks

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-check-validators-'))
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/ledger.sql'), queries)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `schema: schema.sql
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
`,
  )
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  checks = (await import(join(root, 'generated/schema/public/checks.ts'))) as Checks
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
): Promise<{ code: string; constraint?: string } | null> => {
  const columns = Object.keys(row)
  await db.exec('BEGIN')
  try {
    await db.query(
      `INSERT INTO ledger (${columns.join(', ')}) VALUES (${columns.map((_, index) => `$${index + 1}`).join(', ')})`,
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

const complete = { id: 1, amount: -10, label: 'x', divisor: 1, codes: ['ab'], n: 2, tiny: 1 }

describe('generated CHECK validators', () => {
  it('give the first check the server reports', async () => {
    const cases: { row: Record<string, unknown>; expected: Validation }[] = [
      { row: complete, expected: { ok: true, value: undefined } },
      // Two table checks: the one first by name, though declared second.
      {
        row: { ...complete, amount: -3, label: '' },
        expected: {
          ok: false,
          error: { kind: 'violation', owner: 'public.ledger', constraint: 'b_amount' },
        },
      },
      // A domain check and table checks: the column's domain first, and of it the base domain's
      // check, though its name sorts last.
      {
        row: { ...complete, amount: 0, label: '' },
        expected: {
          ok: false,
          error: { kind: 'violation', owner: 'public.nonzero', constraint: 'z_nonzero' },
        },
      },
      {
        row: { ...complete, amount: 5 },
        expected: {
          ok: false,
          error: { kind: 'violation', owner: 'public.negative', constraint: 'a_negative' },
        },
      },
      // Two domain columns: the first column's.
      {
        row: { ...complete, amount: 5, tiny: 20 },
        expected: {
          ok: false,
          error: { kind: 'violation', owner: 'public.negative', constraint: 'a_negative' },
        },
      },
      {
        row: { ...complete, tiny: 20 },
        expected: {
          ok: false,
          error: { kind: 'violation', owner: 'other.tiny', constraint: 'tiny_bound' },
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
    for (const { row, expected } of cases) {
      const validation = checks.validatePublicLedgerChecks(row)
      expect(validation, JSON.stringify(row)).toEqual(expected)
      expect(checks.validatePublicLedgerRow(row), JSON.stringify(row)).toEqual(expected)
      expect(answer(validation), JSON.stringify(row)).toEqual(await server(row))
    }
  })

  it('pass a check only the database or the server decides, and go on to the next', async () => {
    const row = { ...complete, divisor: 0 }
    const undecided = Object.fromEntries(
      checks
        .evaluatePublicLedgerChecks(row)
        .filter(({ result }) => !result.ok)
        .map(({ constraint, result }) => [constraint, result.error!.kind]),
    )
    expect(undecided).toEqual({ a_codes: 'unsupported', a_half: 'database', d_divisor: 'sql' })
    expect(checks.validatePublicLedgerChecks(row)).toMatchObject({
      ok: false,
      error: { kind: 'evaluation', constraint: 'd_divisor' },
    })
    expect(answer(checks.validatePublicLedgerChecks(row))).toEqual(await server(row))
    // Omitted columns leave the checks reading them to the database.
    expect(checks.validatePublicLedgerChecks({})).toEqual({ ok: true, value: undefined })
    expect(checks.validatePublicLedgerChecks({ label: '' })).toEqual({
      ok: false,
      error: { kind: 'violation', owner: 'public.ledger', constraint: 'c_label' },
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
      error: { kind: 'violation', owner: 'public.nonzero', constraint: 'z_nonzero' },
    })
  })

  it('type a complete row and return a result the query runtime accepts', async () => {
    await writeFile(join(root, 'usage.ts'), usage)
    await promisify(execFile)(
      process.execPath,
      [
        'node_modules/typescript/bin/tsc',
        '--strict',
        '--noEmit',
        '--skipLibCheck',
        '--target',
        'es2022',
        '--module',
        'nodenext',
        '--moduleResolution',
        'nodenext',
        join(root, 'usage.ts'),
      ],
      { cwd: process.cwd() },
    ).catch((error: { stdout: string; stderr: string }) => {
      throw new Error(error.stdout + error.stderr, { cause: error })
    })
  }, 120_000)

  it("reject a domain parameter's failing check before the query is sent", async () => {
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
    // The message names the column's domain, though a base domain declares the check, and
    // qualifies it, where the server's spelling follows the session's search_path.
    const local = await rejected({ id: 1, amount: 0, label: 'x', divisor: 1 })
    expect(local).toMatchObject({
      code: '23514',
      constraint: 'z_nonzero',
      message: 'value for domain public.negative violates check constraint "z_nonzero"',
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
    expect(await rejected({ id: 1, amount: -3, label: 'x', divisor: 1 })).toMatchObject({
      code: '23514',
      constraint: 'b_amount',
      message: 'new row violates check constraint "b_amount"',
    })
    expect(await rejected({ id: 1, amount: -10, label: 'x', divisor: 0 })).toMatchObject({
      code: '22012',
      constraint: 'd_divisor',
      message: 'division by zero',
    })
    expect(calls).toBe(0)
  })
})
