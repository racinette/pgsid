import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import type { CatalogSnapshot } from '../../src/catalog/types.js'
import { lowerTableCheck } from '../../src/sql-semantics/catalog-checks.js'

// Reading a table's CHECK gives one result whatever ran before it, and a defect met while reading
// it fails the read instead of leaving the check undecided.

const root = fileURLToPath(new URL('../..', import.meta.url))
const plain = (value: unknown): string =>
  JSON.stringify(value, (_, item: unknown) => (typeof item === 'bigint' ? `${item}n` : item))

let pg: PGlite
let catalog: CatalogSnapshot

beforeAll(async () => {
  pg = await PGlite.create()
  await pg.exec(`
    CREATE DOMAIN positive AS integer CHECK (VALUE > 0);
    CREATE TABLE item (
      quantity integer CONSTRAINT quantity_bounded CHECK (quantity BETWEEN 1 AND 99),
      code text CONSTRAINT code_shaped CHECK (upper(code) = code AND length(code) = 3),
      amount integer CONSTRAINT amount_positive CHECK (amount::positive < 1000)
    );
  `)
  catalog = await snapshotCatalog(pg)
}, 60_000)

afterAll(async () => {
  await pg.close()
})

const table = () => catalog.tables.find((item) => item.name === 'item')!
const constraint = (name: string) => table().constraints.find((item) => item.name === name)!
const lower = (name: string, read: ReturnType<typeof constraint> = constraint(name)) =>
  lowerTableCheck(
    table(),
    read,
    catalog.enums,
    catalog.domains,
    'stored',
    catalog.rangeTypes,
    catalog.compositeTypeGraph,
  )

describe('reading a table CHECK', () => {
  it('gives in a process that loaded nothing before the result it gives after other work', () => {
    const names = ['quantity_bounded', 'code_shaped', 'amount_positive']
    const input = plain({
      table: table(),
      domains: catalog.domains,
      enums: catalog.enums,
      rangeTypes: catalog.rangeTypes,
      compositeTypeGraph: catalog.compositeTypeGraph,
      names,
    })
    const script = `
      const input = JSON.parse(process.argv[1])
      const { lowerTableCheck } = await import(${JSON.stringify(`${root}src/sql-semantics/catalog-checks.ts`)})
      const plans = input.names.map((name) =>
        lowerTableCheck(
          input.table,
          input.table.constraints.find((item) => item.name === name),
          input.enums,
          input.domains,
          'stored',
          input.rangeTypes,
          input.compositeTypeGraph,
        ),
      )
      process.stdout.write(JSON.stringify(plans, (_, item) => (typeof item === 'bigint' ? item + 'n' : item)))
    `
    const fresh = execFileSync(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '--eval', script, input],
      { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 },
    )
    const here = names.map((name) => lower(name))
    expect(here.map((plan) => plan?.expression.kind)).not.toContain('uncertain')
    expect(fresh).toBe(plain(here))
  }, 120_000)

  it('fails on a defect met while reading the stored definition', () => {
    const defect = new Error('defect while reading')
    const broken = Object.defineProperty(
      { ...constraint('quantity_bounded') },
      'rowCoercionContext',
      {
        get: () => {
          throw defect
        },
      },
    )
    expect(() => lower('quantity_bounded', broken)).toThrow(defect)
  })

  it("fails on a defect met while reading a domain's CHECK the table's CHECK casts to", () => {
    const defect = new Error("defect while reading the domain's check")
    const domains = catalog.domains.map((domain) =>
      domain.name === 'positive'
        ? {
            ...domain,
            checks: domain.checks.map((check) =>
              Object.defineProperty({ ...check }, 'arrayConstants', {
                get: () => {
                  throw defect
                },
              }),
            ),
          }
        : domain,
    )
    expect(() =>
      lowerTableCheck(
        table(),
        constraint('amount_positive'),
        catalog.enums,
        domains,
        'stored',
        catalog.rangeTypes,
        catalog.compositeTypeGraph,
      ),
    ).toThrow(defect)
  })

  it('leaves undecided a CHECK the source writes that the parser rejects', () => {
    const plan = lowerTableCheck(
      table(),
      constraint('quantity_bounded'),
      catalog.enums,
      catalog.domains,
      'source',
      catalog.rangeTypes,
      catalog.compositeTypeGraph,
      'CHECK (quantity BETWEEN',
    )
    expect(plan?.expression).toEqual({ kind: 'uncertain' })
  })
})
