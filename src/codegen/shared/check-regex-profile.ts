import { createHash } from 'node:crypto'
import { rust, type RustItem } from '../rust/ast.js'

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

export function regexCharacterProfileDeclaration(profile: RegexCharacterProfileFacts): {
  name: string
  items: RustItem[]
} {
  const facts = validRegexCharacterProfile(profile)
    ? { ranges: profile.ranges, cases: profile.cases }
    : { ranges: [0], cases: [] }
  const key = createHash('sha256').update(JSON.stringify(facts)).digest('hex')
  const name = 'check_regex_profile_' + key
  const usize = rust.path('usize')
  const items = (['ranges', 'cases'] as const).flatMap((kind): RustItem[] => {
    const constant = name.toUpperCase() + '_' + kind.toUpperCase() + '_DATA'
    const data = rust.ident(constant)
    const values = rust.ident('values')
    const index = rust.ident('index')
    return [
      {
        kind: 'const',
        name: constant,
        type: rust.ref({ kind: 'slice', type: usize }),
        value: rust.ref_({ kind: 'array', items: facts[kind].map((value) => rust.number(value)) }),
      },
      {
        kind: 'fn',
        name: `${name}_${kind}`,
        parameters: [],
        result: rust.generic('Vec', usize),
        body: [
          rust.let(
            'values',
            rust.call(rust.expressionPath('Vec', 'new')),
            rust.generic('Vec', usize),
            true,
          ),
          rust.let('index', rust.number(0), usize, true),
          rust.while(
            { kind: 'binary', operator: '<', left: index, right: rust.method(data, 'len') },
            [
              rust.expression(
                rust.method(values, 'push', { kind: 'index', receiver: data, index }),
              ),
              rust.expression({
                kind: 'binary',
                operator: '+=',
                left: index,
                right: rust.number(1),
              }),
            ],
          ),
          rust.return(values),
        ],
      },
    ]
  })
  return { name, items }
}
