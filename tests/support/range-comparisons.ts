import { typescriptRuntimeModule } from './typescript-runtime.js'

const { settingRangeComparison } = (await import(
  typescriptRuntimeModule('evaluator/checkruntime/runtime')
)) as {
  settingRangeComparison: (code: number, defaultCollationIsC: boolean, utf8: boolean) => number
}

export type ComparisonSettings = {
  readonly defaultCollation?: 'C'
  readonly serverEncoding?: string
}

export const utf8C: ComparisonSettings = { defaultCollation: 'C', serverEncoding: 'UTF8' }

// The comparison the translated evaluator takes a range's generated code to mean under a server's
// settings, one absent being not known.
export const comparisonUnder = (code: number, settings: ComparisonSettings = {}): number =>
  settingRangeComparison(
    code,
    settings.defaultCollation === 'C',
    settings.serverEncoding === 'UTF8',
  )

export const supportUnder = <Support extends { comparison: number }>(
  support: Support,
  settings: ComparisonSettings = {},
): Support => ({ ...support, comparison: comparisonUnder(support.comparison, settings) })
