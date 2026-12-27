import { expect, it } from 'vitest'
import { bindProbe } from '../../../scripts/check-measurements/probes.js'

it('retains source collation on functional name casts and rejects explicit conflicts', () => {
  for (const typeName of ['pg_catalog.text', 'pg_catalog."varchar"', 'pg_catalog.bpchar']) {
    const c = [
        {
          name: 'value',
          typeName,
          collationByCodePoint: true,
          collationDeterministic: true,
          collationIsDefault: false,
        },
      ],
      other = [
        { ...c[0]!, collationByCodePoint: false, collation: { schema: 'public', name: 'other' } },
      ]
    for (const operation of ['=', '<', 'IS NOT DISTINCT FROM'])
      expect(
        bindProbe(`value::name ${operation} value::name`, c).fullyBound,
        typeName + ' ' + operation,
      ).toBe(true)
    // A declared non-C ordering binds; only its rows without a NULL wait on the provider.
    expect(bindProbe('value::name<value::name', other).fullyBound).toBe(true)
    expect(
      bindProbe('(value COLLATE "C")::name=(value COLLATE "ucs_basic")::name', c).fullyBound,
    ).toBe(false)
    expect(
      bindProbe('((value COLLATE "ucs_basic")::name COLLATE "C")<value::name', c).fullyBound,
    ).toBe(true)
  }
})
