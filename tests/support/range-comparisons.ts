import type { RangeComparison } from '../../src/sql-semantics/range-profiles.js'
import { typescriptRuntimeModule } from './typescript-runtime.js'

const { settingRangeComparison } = (await import(
  typescriptRuntimeModule('evaluator/checkruntime/runtime')
)) as {
  settingRangeComparison: (code: number, codePointOrder: boolean, utf8: boolean) => number
}

export type ComparisonSettings = {
  readonly defaultCollation?: 'C'
  readonly serverEncoding?: string
}

export const utf8C: ComparisonSettings = { defaultCollation: 'C', serverEncoding: 'UTF8' }

// The comparison the translated evaluator takes a range's generated code to mean under a server's
// settings, one absent being not known.
export const comparisonUnder = (
  comparison: RangeComparison,
  settings: ComparisonSettings = {},
): number => {
  if (typeof comparison !== 'number') throw new Error(`The order is ${comparison.order}'s`)
  return settingRangeComparison(
    comparison,
    settings.defaultCollation === 'C',
    settings.serverEncoding === 'UTF8',
  )
}

export const supportUnder = <Support extends { comparison: RangeComparison }>(
  support: Support,
  settings?: ComparisonSettings,
): Omit<Support, 'comparison'> & { comparison: number } => ({
  ...support,
  comparison: comparisonUnder(support.comparison, settings),
})
