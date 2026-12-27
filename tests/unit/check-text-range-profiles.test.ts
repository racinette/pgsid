import { comparisonUnder, supportUnder, utf8C } from '../support/range-comparisons.js'
import { expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import {
  capturedRangeType,
  rangeTypeProfile,
  rangeProfileSupport,
} from '../../src/sql-semantics/range-profiles.js'
import { customRangeProfiles } from '../sql-semantics/check-custom-range-fixtures.js'
import { textRangeSchema } from '../sql-semantics/check-text-range-fixtures.js'

it('admits captured text bounds and selects comparison only from captured C collation and comparator facts', async () => {
  const pg = await PGlite.create()
  try {
    await pg.exec(textRangeSchema)
    const catalog = await snapshotCatalog(pg),
      profiles = customRangeProfiles(catalog)
    expect(profiles).toHaveLength(3)
    for (const profile of profiles) {
      expect(profile.elementType).toBe('pg_catalog.text')
      // C orders text by its code points under any encoding, known or not.
      const { comparison } = rangeProfileSupport(profile)
      const unknown = profile.name === 'default_words' ? 0 : 8
      expect(comparisonUnder(comparison)).toBe(unknown)
      expect(comparisonUnder(comparison, { serverEncoding: 'UTF8' })).toBe(unknown)
      for (const encoding of [{}, { serverEncoding: 'LATIN1' }, { serverEncoding: 'SQL_ASCII' }])
        expect(comparisonUnder(comparison, { ...encoding, defaultCollation: 'C' })).toBe(8)
      expect(supportUnder(rangeProfileSupport(profile), utf8C)).toEqual({
        comparison: 8,
        canonical: 1,
      })
      for (const change of [
        { collationByCodePoint: false, collationIsDefault: false },
        { collationByCodePoint: null, collationIsDefault: null },
        { comparator: 'function:["private","compare"](pg_catalog.text,pg_catalog.text)' },
        { comparator: null },
      ])
        expect(
          comparisonUnder(rangeProfileSupport({ ...profile, ...change }).comparison, utf8C),
        ).toBe(0)
      // Another locale of the C library orders text by code point under some libraries.
      expect(
        rangeProfileSupport({
          ...profile,
          collationByCodePoint: false,
          collationIsDefault: false,
          collationOrder: 'en_US.UTF-8',
        }).comparison,
      ).toEqual({ code: 1009, order: 'en_US.UTF-8' })
      if (profile.name !== 'bound_words')
        expect(capturedRangeType(profile, 'pg_catalog.int4')).toBeNull()
    }
    const profile = profiles.find((p) => p.name === 'words')!
    expect(rangeTypeProfile(profile.rangeType)).toMatchObject({
      identity: '"Text.Range".words',
      elementType: 'pg_catalog.text',
      collationByCodePoint: true,
    })
    expect(
      capturedRangeType(
        { ...profile, elementType: 'pg_catalog.int4' } as typeof profile,
        'pg_catalog.int4',
      ),
    ).toBeNull()
  } finally {
    await pg.close()
  }
}, 30_000)
