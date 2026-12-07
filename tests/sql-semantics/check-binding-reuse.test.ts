import { expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import type { CatalogSnapshot } from '../../src/catalog/types.js'
import {
  catalogCheckGroups,
  type CatalogCheckGroup,
  type CatalogRoute,
} from '../../src/sql-semantics/catalog-checks.js'

const context = { defaultCollation: 'C', serverEncoding: 'UTF8' } as const

const groupsOf = (
  catalog: CatalogSnapshot,
  tables: CatalogSnapshot['tables'],
  selected: CatalogSnapshot['domains'],
): CatalogCheckGroup[] =>
  catalogCheckGroups(
    tables,
    catalog.domains,
    selected,
    catalog.enums,
    catalog.rangeTypes,
    catalog.compositeTypeGraph,
    context,
    catalog.functions,
    catalog.tables,
  )

// Every plan a group holds, its route's partition tests and checks among them, in route order.
const plansOf = (group: CatalogCheckGroup): unknown[] => {
  const route = (node: CatalogRoute | undefined): unknown[] =>
    node === undefined
      ? []
      : node.kind === 'leaf'
        ? node.checks.checks.map((check) => check.plan)
        : node.kind === 'level'
          ? [
              ...node.partitions.flatMap((partition) => [
                partition.accepts.plan,
                ...route(partition.route),
              ]),
              ...route(node.otherwise),
              ...(node.undecided?.checks.map((check) => check.plan) ?? []),
            ]
          : []
  return [...group.checks.map((check) => check.plan), ...route(group.routing)]
}

// A CHECK is bound and planned once against a catalog's objects: groups asked for again, of other
// tables and domains or in another order, hold the same plans, which are those a catalog read
// afresh gives.
it('binds and plans each CHECK once for every group of the same catalog', async () => {
  const pg = await PGlite.create()
  try {
    await pg.exec(`CREATE DOMAIN positive AS int4 CHECK (VALUE > 0);
CREATE DOMAIN small AS positive CHECK (VALUE < 100);
CREATE DOMAIN label AS text CHECK (VALUE <> '');
CREATE TABLE items (id int4 PRIMARY KEY, qty small, name label, price numeric,
  CONSTRAINT price_nonnegative CHECK (price >= 0), CONSTRAINT name_short CHECK (length(name) < 20));
CREATE TABLE events (at int4, kind text, CHECK (kind IN ('a', 'b'))) PARTITION BY RANGE (at);
CREATE TABLE events_low PARTITION OF events FOR VALUES FROM (0) TO (10);
CREATE TABLE events_high PARTITION OF events (CONSTRAINT high_kind CHECK (kind = 'b'))
  FOR VALUES FROM (10) TO (20);`)
    const catalog = await snapshotCatalog(pg)
    const table = (name: string) => catalog.tables.find((item) => item.name === name)!
    const domain = (name: string) => catalog.domains.find((item) => item.name === name)!
    const all = [table('items'), table('events')]
    const first = groupsOf(catalog, all, [domain('small'), domain('label')])
    expect(first.map((group) => group.name)).toEqual([
      'public_items',
      'public_events',
      'public_small',
      'public_label',
    ])
    expect(plansOf(first[1]!).length).toBeGreaterThan(2)

    const again = groupsOf(catalog, [table('events'), table('items')], [domain('label')])
    const byName = new Map(again.map((group) => [group.name, group]))
    for (const group of first.filter((item) => byName.has(item.name))) {
      const plans = plansOf(byName.get(group.name)!)
      expect(plans.length, group.name).toBe(plansOf(group).length)
      plansOf(group).forEach((plan, index) => expect(plans[index], group.name).toBe(plan))
    }
    const domains = groupsOf(catalog, [], [domain('label'), domain('small'), domain('positive')])
    expect(plansOf(domains[0]!)).toEqual(plansOf(first[3]!))
    plansOf(first[3]!).forEach((plan, index) => expect(plansOf(domains[0]!)[index]).toBe(plan))
    plansOf(first[2]!).forEach((plan, index) => expect(plansOf(domains[1]!)[index]).toBe(plan))

    const fresh = structuredClone(catalog)
    expect(
      groupsOf(
        fresh,
        ['items', 'events'].map((name) => fresh.tables.find((item) => item.name === name)!),
        ['small', 'label'].map((name) => fresh.domains.find((item) => item.name === name)!),
      ),
    ).toEqual(first)
  } finally {
    await pg.close()
  }
}, 60_000)
