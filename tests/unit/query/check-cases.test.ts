import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { snapshotCatalog } from '../../../src/catalog/snapshot.js'
import { buildNullabilityCatalog } from '../../../src/query/catalog-adapter.js'
import {
  domainCheckLiterals,
  tableCheckCases,
  type CheckColumnCase,
  type TableCheckCases,
} from '../../../src/query/check-cases.js'
import type { CheckCaseCatalog } from '../../../src/query/types.js'

const DDL = `
  CREATE TYPE pay_kind AS ENUM ('paid', 'pending', 'refunded');
  CREATE TABLE statuses (status text NOT NULL CHECK (status IN ('a', 'b')), note varchar(10) CHECK (note IN ('x', 'y')));
  CREATE TABLE payments (kind pay_kind NOT NULL, paid_at date, CHECK ((kind = 'paid') = (paid_at IS NOT NULL)));
  CREATE TABLE members (kind pay_kind NOT NULL, since date,
    CHECK (CASE kind WHEN 'paid' THEN since IS NOT NULL WHEN 'pending' THEN since IS NULL ELSE NULL END));
  CREATE TABLE implied (kind pay_kind, paid_at date, CHECK (kind <> 'paid' OR paid_at IS NOT NULL));
  CREATE TABLE exactly_one (a int, b text, c date, CHECK (num_nonnulls(a, b, c) = 1));
  CREATE TABLE levels (level int CHECK (level IN (1, 2, 3)), big bigint CHECK (big = ANY (ARRAY[1, 2])), wide bigint CHECK (wide IN (-5, 7)),
    signed smallint NOT NULL CHECK (signed IN (-1, 1)));
  CREATE TABLE flags (flag boolean NOT NULL, note text, CHECK (flag OR note IS NULL));
  CREATE TABLE padded (code char(2) CHECK (code IN ('a')));
  CREATE TABLE later (status text);
  CREATE TABLE distinct_from (status text CHECK (status IS DISTINCT FROM 'z'), other text CHECK (other NOT IN ('q')));
  CREATE DOMAIN tier AS text CHECK (VALUE IN ('gold', 'silver'));
  CREATE DOMAIN gold_tier AS tier CHECK (VALUE <> 'silver');
  CREATE DOMAIN unpaid AS pay_kind CHECK (VALUE <> 'paid');
  CREATE DOMAIN step AS smallint NOT NULL CHECK (VALUE IN (-1, 1));
  CREATE TABLE tiered (level tier CHECK (level IN ('gold')));
  CREATE DOMAIN coded AS text;
  CREATE TABLE coded_values (value coded);
  INSERT INTO coded_values VALUES ('y');
  ALTER DOMAIN coded ADD CONSTRAINT one_code CHECK (VALUE IN ('x')) NOT VALID;
  CREATE TABLE opened (kind text NOT NULL, amount int,
    CHECK (CASE WHEN kind = 'card' THEN amount IS NOT NULL ELSE amount IS NULL END));
`

// Candidate values per column; every combination the server accepts must be covered.
const candidates: Record<string, Record<string, readonly (string | number | boolean | null)[]>> = {
  statuses: { status: ['a', 'b', 'c', null], note: ['x', 'y', 'z', null] },
  payments: { kind: ['paid', 'pending', 'refunded'], paid_at: ['2020-01-01', null] },
  members: { kind: ['paid', 'pending', 'refunded'], since: ['2020-01-01', null] },
  implied: { kind: ['paid', 'pending', null], paid_at: ['2020-01-01', null] },
  exactly_one: { a: [1, null], b: ['b', null], c: ['2020-01-01', null] },
  levels: {
    level: [1, 2, 3, 4, null],
    big: [1, 2, 3, null],
    wide: [-5, 5, 7, null],
    signed: [-1, 0, 1],
  },
  flags: { flag: [true, false], note: ['n', null] },
  padded: { code: ['a', 'a ', 'b', null] },
  later: { status: ['a', 'b', null] },
  distinct_from: { status: ['z', 'y', null], other: ['q', 'r', null] },
  opened: { kind: ['card', 'cash', 'x'], amount: [5, null] },
  tiered: { level: ['gold', 'silver', null] },
}

let pg: PGlite
let catalog: CheckCaseCatalog

beforeAll(async () => {
  pg = await PGlite.create()
  await pg.exec(DDL)
  await pg.exec(`INSERT INTO later VALUES ('b')`)
  await pg.exec(`ALTER TABLE later ADD CHECK (status IN ('a')) NOT VALID`)
  catalog = await buildNullabilityCatalog(await snapshotCatalog(pg))
})

afterAll(async () => {
  if (!pg.closed) await pg.close()
})

const covers = (item: CheckColumnCase, value: unknown): boolean =>
  value === null ? item.null : item.values === null || item.values.includes(String(value))

async function accepted(table: string): Promise<Record<string, unknown>[]> {
  const columns = Object.entries(candidates[table]!)
  const rows: Record<string, unknown>[] = [{}]
  for (const [name, values] of columns)
    rows.splice(
      0,
      rows.length,
      ...rows.flatMap((row) => values.map((v) => ({ ...row, [name]: v }))),
    )
  const result: Record<string, unknown>[] = []
  for (const row of rows) {
    await pg.exec('BEGIN')
    try {
      await pg.query(
        `INSERT INTO ${table} (${columns.map(([name]) => name).join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})`,
        columns.map(([name]) => row[name]),
      )
      result.push(row)
    } catch {
      // Rejected rows need no covering case.
    } finally {
      await pg.exec('ROLLBACK')
    }
  }
  return result
}

function expectSound(cases: TableCheckCases, rows: readonly Record<string, unknown>[]): void {
  for (const row of rows) {
    for (const [name, column] of cases.columns)
      expect(covers(column.summary, row[name]), `${name} of ${JSON.stringify(row)}`).toBe(true)
    for (const group of cases.groups)
      expect(
        group.cases.some((member) =>
          group.columns.every((name, index) => covers(member[index]!, row[name])),
        ),
        JSON.stringify(row),
      ).toBe(true)
  }
}

const literalsOf = (domain: string) =>
  domainCheckLiterals(catalog.resolveDomainCheckFacts('public', domain)!)
const summary = (cases: TableCheckCases) =>
  Object.fromEntries([...cases.columns].map(([name, column]) => [name, column.summary]))

const domainCandidates: Record<string, readonly (string | number | null)[]> = {
  tier: ['gold', 'silver', 'bronze', null],
  gold_tier: ['gold', 'silver', null],
  unpaid: ['paid', 'pending', 'refunded', null],
  step: [-1, 0, 1, null],
}

describe('CHECK case derivation', () => {
  it('reads the literals a domain chain admits, covering every value the server accepts', async () => {
    for (const [domain, values] of Object.entries(domainCandidates)) {
      const literals = literalsOf(domain)
      expect(literals, domain).not.toBeNull()
      for (const value of values) {
        const accepted = await pg.query(`SELECT $1::${domain}`, [value]).then(
          () => true,
          () => false,
        )
        if (accepted && value !== null)
          expect(literals!.values, `${domain} ${value}`).toContain(String(value))
      }
    }
    expect(literalsOf('tier')).toEqual({
      kind: 'string',
      values: ['gold', 'silver'],
      written: ['gold', 'silver'],
    })
    expect(literalsOf('gold_tier')!.values).toEqual(['gold'])
    expect(literalsOf('unpaid')!.values).toEqual(['pending', 'refunded'])
    expect(literalsOf('step')).toEqual({
      kind: 'number',
      values: ['-1', '1'],
      written: ['-1', '1'],
    })
    // Stored values may predate a NOT VALID constraint: coded_values holds 'y'.
    expect(literalsOf('coded')).toBeNull()
  })

  it('covers every row the server accepts, for stored and written readings', async () => {
    for (const table of Object.keys(candidates)) {
      const rows = await accepted(table)
      expect(rows.length, table).toBeGreaterThan(0)
      expectSound(tableCheckCases(catalog, 'public', table, 'written'), rows)
      if (table !== 'later') expectSound(tableCheckCases(catalog, 'public', table, 'stored'), rows)
    }
  })

  it('reads literal sets from IN lists, ANY arrays and negative integers', () => {
    expect(summary(tableCheckCases(catalog, 'public', 'statuses', 'stored'))).toEqual({
      status: { null: false, values: ['a', 'b'] },
      note: { null: true, values: ['x', 'y'] },
    })
    expect(summary(tableCheckCases(catalog, 'public', 'levels', 'stored'))).toEqual({
      level: { null: true, values: ['1', '2', '3'] },
      big: { null: true, values: ['1', '2'] },
      // Stored as ('-5'::integer)::bigint.
      wide: { null: true, values: ['-5', '7'] },
      signed: { null: false, values: ['-1', '1'] },
    })
    // A domain column compares at its base type.
    expect(summary(tableCheckCases(catalog, 'public', 'tiered', 'stored'))).toEqual({
      level: { null: true, values: ['gold'] },
    })
  })

  it('splits rows into one member per discriminant value', () => {
    const paid = { null: false, values: ['paid'] }
    const date = { null: false, values: null }
    const none = { null: true, values: [] }
    const either = { null: true, values: null }
    const split = (table: string) =>
      tableCheckCases(catalog, 'public', table, 'stored').groups.map((group) => ({
        discriminant: group.discriminant,
        labels: group.labels,
        members: group.cases.map((member) =>
          Object.fromEntries(group.columns.map((name, index) => [name, member[index]])),
        ),
      }))
    // Values the CHECKs never mention behave alike and share one member.
    expect(split('payments')).toEqual([
      {
        discriminant: { column: 'kind' },
        labels: [
          { kind: 'value', value: 'paid' },
          { kind: 'other', values: ['pending', 'refunded'] },
        ],
        members: [
          { kind: paid, paid_at: date },
          { kind: { null: false, values: ['pending', 'refunded'] }, paid_at: none },
        ],
      },
    ])
    // A CASE without a matching branch is NULL, which a CHECK accepts.
    expect(split('members')).toEqual([
      {
        discriminant: { column: 'kind' },
        labels: [
          { kind: 'value', value: 'paid' },
          { kind: 'value', value: 'pending' },
          { kind: 'other', values: ['refunded'] },
        ],
        members: [
          { kind: paid, since: date },
          { kind: { null: false, values: ['pending'] }, since: none },
          { kind: { null: false, values: ['refunded'] }, since: either },
        ],
      },
    ])
    expect(split('implied')[0]!.labels).toEqual([
      { kind: 'value', value: 'paid' },
      { kind: 'other', values: ['pending', 'refunded'] },
      { kind: 'null' },
    ])
    expect(split('implied')[0]!.members[2]).toEqual({ kind: none, paid_at: either })
    // Which column is set tells num_nonnulls cases apart.
    expect(split('exactly_one')).toEqual([
      {
        discriminant: { nullness: true },
        labels: ['a', 'b', 'c'].map((column) => ({ kind: 'set', columns: [column] })),
        members: [
          { a: date, b: none, c: none },
          { a: none, b: date, c: none },
          { a: none, b: none, c: date },
        ],
      },
    ])
    expect(split('flags')).toEqual([
      {
        discriminant: { column: 'flag' },
        labels: [
          { kind: 'value', value: 'true' },
          { kind: 'value', value: 'false' },
        ],
        members: [
          { flag: { null: false, values: ['true'] }, note: either },
          { flag: { null: false, values: ['false'] }, note: none },
        ],
      },
    ])
    // An open text discriminant keeps its other values, which the card case excludes.
    expect(split('opened')).toEqual([
      {
        discriminant: { column: 'kind' },
        labels: [
          { kind: 'value', value: 'card' },
          { kind: 'other', values: null },
        ],
        members: [
          { kind: { null: false, values: ['card'] }, amount: date },
          { kind: date, amount: none },
        ],
      },
    ])
  })

  it('reads nothing it cannot decide exactly', () => {
    // bpchar compares after stripping trailing blanks: 'a ' passes as 'a'.
    expect(summary(tableCheckCases(catalog, 'public', 'padded', 'stored'))).toEqual({
      code: { null: true, values: null },
    })
    // A NOT VALID CHECK binds writes only: stored rows may predate it.
    expect(summary(tableCheckCases(catalog, 'public', 'later', 'stored'))).toEqual({})
    expect(summary(tableCheckCases(catalog, 'public', 'later', 'written'))).toEqual({
      status: { null: true, values: ['a'] },
    })
    expect(summary(tableCheckCases(catalog, 'public', 'distinct_from', 'stored'))).toEqual({
      status: { null: true, values: null },
      other: { null: true, values: null },
    })
  })
})

// Six nullable columns under a CHECK over which of them are NULL: the unions admit the rows the
// server takes and no other, in the number of members written beside it.
const all = 'p1, p2, p3, p4, p5, p6'
const COUNTED: readonly (readonly [check: string, members: readonly number[]])[] = [
  [`num_nulls(${all}) IN (0, 6)`, [2]],
  [`num_nonnulls(${all}) IN (0, 6)`, [2]],
  [`num_nulls(${all}) NOT IN (1, 2, 3, 4, 5)`, [2]],
  [`num_nulls(${all}) NOT BETWEEN 1 AND 5`, [2]],
  [`num_nulls(${all}) = ANY (ARRAY[0, 6])`, [2]],
  [`num_nulls(${all}) = 1`, [6]],
  [`1 = num_nonnulls(${all})`, [6]],
  [`num_nulls(${all}) = 1::bigint`, [6]],
  [`num_nulls(${all}) < 6`, [6]],
  [`num_nonnulls(${all}) > 0`, [6]],
  [`num_nulls(${all}) <> 0`, [6]],
  [`num_nulls(${all}) IS DISTINCT FROM 0`, [6]],
  [`num_nulls(${all}) <= 1`, [7]],
  [`num_nulls(${all}) >= 5`, [7]],
  [`num_nulls(${all}) < ANY (ARRAY[1, 2])`, [7]],
  [`num_nulls(${all}) = 3`, [20]],
  [`num_nulls(${all}) BETWEEN 2 AND 4`, [22]],
  [`num_nulls(${all}) >= ALL (ARRAY[1, 4])`, [15]],
  [`num_nulls(${all}) >= 0`, []],
  ['num_nulls(p1, p2) = num_nulls(p3, p4)', [6]],
  ['num_nulls(p1, p2) < num_nonnulls(p3, p4, p5)', [10]],
  ['num_nulls(p1, p2) IN (0, 2) AND num_nulls(p3, p4, p5) IN (0, 3)', [2, 2]],
  ['(p1 IS NULL) = (p2 IS NULL) AND (p2 IS NULL) = (p3 IS NULL)', [2]],
  [`NOT (num_nulls(${all}) > 0 AND num_nonnulls(${all}) > 0)`, [2]],
  ['(num_nulls(p1, p2) = 0) = (p3 IS NULL)', [4]],
]

describe('unions over which columns are NULL', () => {
  const names = all.split(', ')
  const rows = Array.from({ length: 2 ** names.length }, (_, bits) =>
    Object.fromEntries(names.map((name, index) => [name, bits & (1 << index) ? 'x' : null])),
  )
  const columnsOf = (columns: readonly string[]) => columns.map((name) => `${name} text`).join(', ')
  let counted: CheckCaseCatalog

  beforeAll(async () => {
    const wide = Array.from({ length: 14 }, (_, index) => `w${index}`)
    await pg.exec(
      [
        `CREATE TABLE every_row (${columnsOf(names)});`,
        ...COUNTED.map(
          ([check], index) =>
            `CREATE TABLE counted_${index} (${columnsOf(names)}, CHECK (${check}));`,
        ),
        `CREATE TABLE too_wide (${columnsOf(wide)}, CHECK (num_nulls(${wide.join(', ')}) < 14));`,
        `CREATE TABLE untied (${columnsOf(wide)}, ${wide
          .slice(1)
          .map(
            (column) =>
              `CHECK (CASE WHEN ${wide[0]} = 'x' THEN true ELSE lower(${column}) = 'x' END)`,
          )
          .join(', ')}, CHECK (num_nulls(${wide[1]}, ${wide[2]}) IN (0, 2)));`,
      ].join('\n'),
    )
    for (const row of rows)
      await pg.query(
        `INSERT INTO every_row VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`,
        Object.values(row),
      )
    counted = await buildNullabilityCatalog(await snapshotCatalog(pg))
  })

  it.each(COUNTED.map(([check, members], index) => ({ check, members, index })))(
    '$check',
    async ({ check, members, index }) => {
      const cases = tableCheckCases(counted, 'public', `counted_${index}`, 'stored')
      expect(cases.unread).toEqual([])
      expect(cases.groups.map((group) => group.cases.length)).toEqual(members)
      const taken = new Set(
        (
          await pg.query<Record<string, unknown>>(
            `SELECT * FROM every_row WHERE (${check}) IS NOT FALSE`,
          )
        ).rows.map((row) => JSON.stringify(row)),
      )
      for (const row of rows) {
        const holding = cases.groups.map(
          (group) =>
            group.cases.filter((member) =>
              group.columns.every((name, at) => covers(member[at]!, row[name])),
            ).length,
        )
        expect(
          holding.every((count) => count > 0),
          JSON.stringify(row),
        ).toBe(taken.has(JSON.stringify(row)))
        // A row read is of one member.
        expect(Math.max(0, ...holding)).toBeLessThanOrEqual(1)
      }
    },
  )

  it('names the columns whose combinations are too many to read', () => {
    const { groups, unread } = tableCheckCases(counted, 'public', 'too_wide', 'stored')
    expect(groups).toEqual([])
    expect(unread).toHaveLength(1)
    expect(unread[0]).toHaveLength(14)
  })

  it('ties no columns by a CHECK that excludes nothing', () => {
    const { groups, unread } = tableCheckCases(counted, 'public', 'untied', 'stored')
    expect(unread).toEqual([])
    expect(groups.map(({ columns }) => columns)).toEqual([['w1', 'w2']])
  })
})
