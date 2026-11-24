import { readdirSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { rustTextParameterValues } from '../../src/codegen/rust/expression.js'

const values = new URL('../../src/codegen/rust/assets/values/', import.meta.url)

it('sends as text exactly the values whose ToSql chooses the text format', () => {
  const sources = readdirSync(values)
    .filter((name) => name.endsWith('.rs'))
    .map((name) => readFileSync(new URL(name, values), 'utf8'))
  // The one ToSql choosing text is the macro's; every type it is invoked for is sent as text.
  expect(sources.join('\n').match(/Format::Text/gu)).toHaveLength(1)
  const invoked = sources.flatMap((source) =>
    [...source.matchAll(/^text_parameter!\((\w+), "\w+"\);$/gmu)].map((match) => match[1]),
  )
  expect(new Set(invoked)).toEqual(rustTextParameterValues)
})
