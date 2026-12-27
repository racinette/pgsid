import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import type { CatalogSnapshot } from '../../src/catalog/types.js'
import { domainSets, valueNames } from '../../src/codegen/shared/literal-sets.js'
import {
  expectedRefusals,
  expectedSets,
  literalSetFixture,
  literalTexts,
} from '../support/literal-set-cases.js'

// Which domains are a set of literals, against the values the server takes for each.
let db: PGlite
let catalog: CatalogSnapshot
beforeAll(async () => {
  db = new PGlite()
  await db.exec(literalSetFixture)
  catalog = await snapshotCatalog(db)
}, 120_000)
afterAll(async () => {
  await db.close()
})

describe('names of values', () => {
  it('number a name that a value before has', () => {
    expect(valueNames(['A', 'A', 'B', 'A'])).toEqual(['A', 'A2', 'B', 'A3'])
    expect(valueNames(['A2', 'A', 'A'])).toEqual(['A2', 'A', 'A3'])
  })

  it('stay as they are when a value is added after the others', () => {
    const names = ['A', 'A', 'A2', 'A', 'A22', 'A3', 'B', 'A2']
    for (let count = 1; count <= names.length; count++)
      expect(valueNames(names.slice(0, count))).toEqual(valueNames(names).slice(0, count))
    expect(new Set(valueNames(names)).size).toBe(names.length)
  })
})

describe('literal sets', () => {
  it('are the domains that hold one of a fixed list of values', () => {
    const sets = domainSets(catalog)
    expect(
      Object.fromEntries(
        catalog.domains.map(({ name, oid }) => [
          name,
          sets.get(oid)?.members.map(({ value, constant }) => (constant ? '' : '~') + value) ??
            null,
        ]),
      ),
    ).toEqual(expectedSets)
  })

  it('tell without evaluating a check what refuses a value, where the checks are the list alone', () => {
    const sets = domainSets(catalog)
    expect(
      Object.fromEntries(
        catalog.domains.flatMap(({ name, oid }) => {
          const refusals = sets.get(oid)?.refusals
          if (!refusals) return []
          const { usual, named, null: ofNull } = refusals
          return [
            [
              name,
              [
                usual.constraint,
                ...named.map(({ value, check }) => `${value}: ${check.constraint}`),
                ...(ofNull ? [`NULL: ${ofNull.constraint}`] : []),
              ],
            ],
          ]
        }),
      ),
    ).toEqual(expectedRefusals)
  })

  it('hold what the server takes, and the server takes each constant', async () => {
    for (const domain of catalog.domains) {
      const set = domainSets(catalog).get(domain.oid)
      if (!set) continue
      const members = new Map(set.members.map(({ value, constant }) => [value, constant]))
      for (const text of new Set([...literalTexts, ...members.keys()])) {
        const taken = await db
          .query<{ text: string }>(`SELECT $1::text::app.${domain.name}::text AS text`, [text])
          .then(
            ({ rows }) => rows[0]!.text,
            () => null,
          )
        if (taken !== null) expect([...members.keys()], `${domain.name} ${text}`).toContain(taken)
        if (members.get(text)) expect(taken, `${domain.name} ${text}`).toBe(text)
      }
    }
  })
})
