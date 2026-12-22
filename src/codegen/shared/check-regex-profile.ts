export type RegexCharacterProfileFacts = {
  ranges: readonly number[]
  cases: readonly number[]
}

export function validRegexCharacterProfile(profile: RegexCharacterProfileFacts): boolean {
  if (!profile || !Array.isArray(profile.ranges) || !Array.isArray(profile.cases)) return false
  const { ranges, cases } = profile
  if (!ranges.length || ranges.length % 3 || cases.length % 3) return false
  let next = 0
  for (let i = 0; i < ranges.length; i += 3) {
    const first = ranges[i]!,
      last = ranges[i + 1]!,
      mask = ranges[i + 2]!
    if (
      !Number.isInteger(first) ||
      !Number.isInteger(last) ||
      !Number.isInteger(mask) ||
      first !== next ||
      last < first ||
      last > 0x10ffff ||
      mask < 0 ||
      mask >= 16384
    )
      return false
    next = last + 1
  }
  if (next !== 0x110000) return false
  let previous = -1
  for (let i = 0; i < cases.length; i += 3) {
    const point = cases[i]!,
      lower = cases[i + 1]!,
      upper = cases[i + 2]!
    if (
      ![point, lower, upper].every((n) => Number.isInteger(n) && n >= 0 && n <= 0x10ffff) ||
      point <= previous
    )
      return false
    previous = point
  }
  return true
}
