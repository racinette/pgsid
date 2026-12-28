import { writeJsonSchemas } from '../support/json-schemas.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../support/declared-settings.js'
import { publicValueConstructors } from './public-value-constructors.js'
import { malformedInput } from './check-evaluations.js'
import { typescriptSettings } from '../support/expression-settings.js'
import { domainMade } from '../support/typescript-domains.js'
import { arrayOf } from '../support/typescript-arrays.js'

// A value its TypeScript type allows that no driver sends, such as a fractional integer, a lone
// surrogate in text, is returned as an error, as a Go value its type
// allows and the server cannot read is. A value its type rules out is still a type error. A domain column's parameter is a value the
// domain's constructor made. Where a mapping gives the column a JSON Schema's type, or no schema output is
// generated, it is none, and meets the domain's checks before the query is sent.
const schema = `CREATE DOMAIN positive AS integer CONSTRAINT positive_value CHECK (VALUE > 0);
CREATE DOMAIN grid AS integer[] CONSTRAINT grid_filled CHECK (cardinality(VALUE) > 0);
CREATE DOMAIN doc AS jsonb CONSTRAINT doc_sized CHECK (VALUE ? 'size');
CREATE TABLE items (
  id integer PRIMARY KEY,
  label text,
  note text,
  day date,
  clock time,
  span interval,
  area polygon,
  counts integer[],
  amount positive,
  cells grid,
  body doc, -- @json Body
  CONSTRAINT short_label CHECK (length(label) < 10),
  CONSTRAINT modern_day CHECK (day > '2000-01-01'),
  CONSTRAINT morning CHECK (clock < '12:00'),
  CONSTRAINT short_span CHECK (span < '1 day'),
  CONSTRAINT drawn CHECK (area IS NOT NULL),
  CONSTRAINT few_counts CHECK (cardinality(counts) < 3),
  CONSTRAINT some_amount CHECK (amount < 100),
  CONSTRAINT some_cells CHECK (cardinality(cells) < 10),
  CONSTRAINT small_body CHECK (length(body::text) < 100)
);
`
const queries = `-- name: InsertItem :exec
INSERT INTO items (id, label, amount, cells, body) VALUES (@id, @label, @amount, @cells, @body);

-- name: InsertDay :exec
INSERT INTO items (id, day, clock, span) VALUES (@id, @day, @clock, @span);

-- name: NoteItem :exec
UPDATE items SET note = @note WHERE id = @id;
`
const expressions = `-- name: Labelled
SELECT @label::text || '!';

-- name: Doubled
SELECT @amount::integer * 2;
`

type Outcome = { ok: boolean; value?: unknown; error?: Record<string, unknown> }
type Query = (db: unknown, params: Record<string, unknown>) => Promise<Outcome>

const build = async (sql: string, codegen: string) => {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-refused-inputs-'))
  await mkdir(join(root, 'queries'))
  await mkdir(join(root, 'expressions'))
  await writeJsonSchemas(root, { Body: { type: 'object' } })
  await writeFile(join(root, 'schema.sql'), sql)
  await writeFile(join(root, 'queries/items.sql'), queries)
  await writeFile(join(root, 'expressions/values.sql'), expressions)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
jsonSchemas: [schemas/*.json]
sql:
  paths: [queries/*.sql]
  expressions: [expressions/*.sql]
  codegen:
    typescript:
${codegen}      queries:
        zod: true
        out:
          queries: { types: generated/types, runtime: generated/runtime }
      expressions:
        out:
          expressions: { types: generated/expressions/types, runtime: generated/expressions/runtime }
`,
  )
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  return root
}

// A queryable that counts what is sent, so a refusal shows nothing reached the server.
const counted = () => {
  const sent = { count: 0 }
  return {
    sent,
    db: {
      queryText: () => {
        sent.count++
        return Promise.resolve({ rows: [], rowCount: 1 })
      },
    },
  }
}

// The jsonb value a query sends.
const json = async (value: unknown): Promise<unknown> =>
  (await publicValueConstructors()).jsonb(value)

let root: string
let unmapped: string
let db: PGlite
beforeAll(async () => {
  root = await build(
    schema,
    `      jsonSchemas: { types: generated/jsonschemas/types, runtime: generated/jsonschemas/runtime }
      schema: { outDir: generated/schema }
`,
  )
  unmapped = await build(schema.replace(' -- @json Body', ''), '')
  db = new PGlite()
  await db.exec(schema)
}, 600_000)
afterAll(async () => {
  await db?.close()
  for (const directory of [root, unmapped])
    if (directory) await rm(directory, { recursive: true, force: true })
})

describe('the schema-level CHECK API', () => {
  const load = async () =>
    (await import(join(root, 'generated/schema/public/checks.ts'))) as Record<
      string,
      (row: object) => { ok: boolean; value?: unknown; error?: unknown }
    >

  it('returns an input no driver sends as an error naming it', async () => {
    const checks = await load()
    for (const [input, value] of [
      ['label', 'a\ud800'],
      ['counts', arrayOf([1, 2.5])],
      ['amount', 1.5],
    ] as const) {
      expect(checks['evaluatePublicItemsChecks']!({ [input]: value }), input).toEqual(
        malformedInput(input),
      )
      expect(checks['validatePublicItemsChecks']!({ [input]: value }), input).toEqual(
        malformedInput(input),
      )
    }
    expect(checks['evaluatePublicPositiveDomainChecks']!({ value: 1.5 })).toEqual(
      malformedInput('value'),
    )
    // A value its type rules out is a type error, as before.
    for (const [input, value] of [
      ['label', 1],
      ['amount', '1'],
      ['day', new Date()],
      ['day', '2000-01-01'],
      ['clock', { microseconds: 0n }],
      ['clock', '00:00:00'],
      ['span', { months: 1, days: 0, microseconds: 0n }],
      ['span', 'P1M'],
      ['area', '((0,0))'],
      ['area', { points: [] }],
    ] as const)
      expect(() => checks['evaluatePublicItemsChecks']!({ [input]: value }), input).toThrow(
        TypeError,
      )
  })

  it("evaluates a table's domain columns first, in column order", async () => {
    const checks = await load()
    const evaluated = checks['evaluatePublicItemsChecks']!({
      amount: 0,
      cells: arrayOf([1]),
      body: await json({ size: 1 }),
    }) as { ok: true; value: { owner: string; constraint: string; result: unknown }[] }
    expect(evaluated.value.map(({ owner, constraint }) => `${owner} ${constraint}`)).toEqual([
      'public.positive positive_value',
      'public.grid grid_filled',
      'public.doc doc_sized',
      'public.items drawn',
      'public.items few_counts',
      'public.items modern_day',
      'public.items morning',
      'public.items short_label',
      'public.items short_span',
      'public.items small_body',
      'public.items some_amount',
      'public.items some_cells',
    ])
    expect(evaluated.value.slice(0, 3).map(({ result }) => result)).toEqual([
      { ok: true, value: false },
      { ok: true, value: true },
      { ok: true, value: true },
    ])
    expect(checks['validatePublicItemsChecks']!({ amount: 0 })).toEqual({
      ok: false,
      error: {
        kind: 'violation',
        owner: 'public.positive',
        constraint: 'positive_value',
        domain: 'positive',
      },
    })
  })
})

describe('generated queries', () => {
  it('return a parameter no driver sends as a conversion error, sending nothing', async () => {
    const { insertItem } = (await import(join(root, 'generated/runtime/items/InsertItem.ts'))) as {
      insertItem: Query
    }
    const { insertDay } = (await import(join(root, 'generated/runtime/items/InsertDay.ts'))) as {
      insertDay: Query
    }
    const { noteItem } = (await import(join(root, 'generated/runtime/items/NoteItem.ts'))) as {
      noteItem: Query
    }
    // A CHECK reads the label, but a value no driver sends fails as the parameter before any check
    // reads it, as the server reads each parameter before any check.
    const label = counted()
    expect(
      await insertItem(label.db, {
        id: 1,
        label: 'a\ud800',
        amount: 1,
        cells: arrayOf([1]),
        body: await json({ size: 1 }),
      }),
    ).toEqual({
      ok: false,
      error: expect.objectContaining({
        kind: 'conversion',
        message: 'Parameter label holds a malformed text value',
      }),
    })
    expect(label.sent.count).toBe(0)
    // No CHECK reads these, so the encoder refuses each value.
    for (const [params, message] of [
      [{ id: 1, note: 'a\ud800' }, 'Parameter note holds a malformed text value'],
      [{ id: 1.5, note: 'a' }, 'Parameter id holds a malformed integer value'],
    ] as const) {
      const note = counted()
      expect(await noteItem(note.db, params)).toEqual({
        ok: false,
        error: expect.objectContaining({ kind: 'conversion', message }),
      })
      expect(note.sent.count).toBe(0)
    }
    expect(label.sent.count).toBe(0)
    // A value its type rules out is still a type error.
    const day = counted()
    await expect(noteItem(counted().db, { id: '1', note: 'a' })).rejects.toThrow(TypeError)
    for (const typed of [
      { day: '2000-01-01' },
      { clock: { microseconds: 0n } },
      { span: { months: 1, days: 0, microseconds: 0n } },
    ])
      await expect(
        insertDay(day.db, { id: 1, day: null, clock: null, span: null, ...typed }),
      ).rejects.toThrow(TypeError)
    expect(day.sent.count).toBe(0)
  })

  it('reject a parameter that is no value of its domain before sending, mapped or without schema output', async () => {
    for (const directory of [root, unmapped]) {
      const { insertItem } = (await import(
        join(directory, 'generated/runtime/items/InsertItem.ts')
      )) as { insertItem: Query }
      const sized = await json({ size: 1 })
      for (const [params, domain, constraint] of [
        [{ amount: 0, cells: arrayOf([1]), body: sized }, 'positive', 'positive_value'],
        [{ amount: 1, cells: arrayOf([]), body: sized }, 'grid', 'grid_filled'],
        [{ amount: 1, cells: arrayOf([1]), body: await json({}) }, 'doc', 'doc_sized'],
      ] as const) {
        // The value of a parameter typed as its domain is one the domain's constructor made, and one forced past it
        // meets the row's own checks alone.
        if (directory === root && constraint !== 'doc_sized') {
          const types = (await import(join(root, 'generated/schema/public/types.ts'))) as object
          const value = domain === 'grid' ? params.cells : params.amount
          expect(domainMade(types, domain, value, {})).toEqual({
            ok: false,
            error: expect.objectContaining({
              code: '23514',
              constraint,
              message: `value for domain ${domain} violates check constraint "${constraint}"`,
            }),
          })
        }
        const local = counted()
        expect(
          await insertItem(local.db, { id: 1, label: 'a', ...params }),
          `${directory} ${constraint}`,
        ).toEqual({
          ok: false,
          error: expect.objectContaining(
            directory === root && constraint !== 'doc_sized'
              ? // The row's own check is evaluated over the forced value.
                { kind: 'sql', code: '23514', constraint: 'drawn' }
              : {
                  kind: 'sql',
                  code: '23514',
                  constraint,
                  message: `value for domain ${domain} violates check constraint "${constraint}"`,
                },
          ),
        })
        expect(local.sent.count).toBe(0)
        await db.exec('BEGIN')
        await expect(
          db.query(
            'INSERT INTO items (id, label, amount, cells, body) VALUES ($1, $2, $3, $4, $5)',
            [1, 'a', params.amount, String(params.cells), String(params.body)],
          ),
        ).rejects.toMatchObject({ code: '23514', constraint })
        await db.exec('ROLLBACK')
      }
      // The row's area, which the statement leaves NULL, fails the table's check named first.
      const rejected = counted()
      expect(
        await insertItem(rejected.db, {
          id: 1,
          label: 'a',
          amount: 1,
          cells: arrayOf([1]),
          body: sized,
        }),
      ).toEqual({
        ok: false,
        error: expect.objectContaining({ kind: 'sql', code: '23514', constraint: 'drawn' }),
      })
      expect(rejected.sent.count).toBe(0)
      await db.exec('BEGIN')
      await expect(
        db.query('INSERT INTO items (id, label, amount, cells, body) VALUES ($1, $2, $3, $4, $5)', [
          1,
          'a',
          1,
          '{1}',
          (sized as { text: string }).text,
        ]),
      ).rejects.toMatchObject({ code: '23514', constraint: 'drawn' })
      await db.exec('ROLLBACK')
    }
  })

  it('take only what the encoders send in their zod schemas', async () => {
    const schemas = {
      ...(await import(join(root, 'generated/runtime/items/InsertItem.ts'))),
      ...(await import(join(root, 'generated/runtime/items/InsertDay.ts'))),
    } as Record<string, { safeParse(value: unknown): { success: boolean } }>
    const item = {
      id: 1,
      label: 'a',
      amount: 1,
      cells: arrayOf([1]),
      body: await json({ size: 1 }),
    }
    expect(schemas['insertItemParamsSchema']!.safeParse(item).success).toBe(true)
    expect(
      schemas['insertItemParamsSchema']!.safeParse({ ...item, label: 'a\ud800' }).success,
    ).toBe(false)
    const { date } = await publicValueConstructors()
    const day = { id: 1, day: date('2000-01-02'), clock: null, span: null }
    expect(schemas['insertDayParamsSchema']!.safeParse(day).success).toBe(true)
    for (const malformed of ['2000-1-2', '2000-01-02'])
      expect(schemas['insertDayParamsSchema']!.safeParse({ ...day, day: malformed }).success).toBe(
        false,
      )
  })
})

describe('generated expression functions', () => {
  it('return a parameter no driver sends as a conversion error', async () => {
    const { labelled } = (await import(
      join(root, 'generated/expressions/runtime/values/Labelled.ts')
    )) as { labelled(settings: unknown, params: Record<string, unknown>): Outcome }
    const { doubled } = (await import(
      join(root, 'generated/expressions/runtime/values/Doubled.ts')
    )) as { doubled(params: Record<string, unknown>): Outcome }
    const known = await typescriptSettings({})
    expect(labelled(known, { label: 'a' })).toEqual({ ok: true, value: 'a!' })
    expect(labelled(known, { label: 'a\ud800' })).toEqual({
      ok: false,
      error: expect.objectContaining({
        kind: 'conversion',
        message: 'Parameter label holds a malformed text value',
      }),
    })
    expect(doubled({ amount: 2 })).toEqual({ ok: true, value: 4 })
    expect(doubled({ amount: 2.5 })).toEqual({
      ok: false,
      error: expect.objectContaining({
        kind: 'conversion',
        message: 'Parameter amount holds a malformed integer value',
      }),
    })
    expect(() => doubled({ amount: '2' })).toThrow(TypeError)
  })
})
