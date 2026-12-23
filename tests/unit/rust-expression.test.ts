import { readdirSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { rustTextParameterValues } from '../../src/codegen/rust/expression.js'

const values = new URL('../../crates/pgsid/src/', import.meta.url)

it('sends as text exactly the values whose ToSql chooses the text format', () => {
  const sources = readdirSync(values)
    .filter((name) => name.endsWith('.rs'))
    .map((name) => readFileSync(new URL(name, values), 'utf8'))
  // The ToSql choosing text are the macro's, whose every type is sent as text, and xml's own for the
  // type the client gives a parameter that is one; the client reads which was chosen.
  expect(sources.join('\n').match(/Format::Text/gu)).toHaveLength(3)
  for (const name of ['xml.rs', 'client.rs'])
    expect(readFileSync(new URL(name, values), 'utf8')).toContain('Format::Text')
  const invoked = sources.flatMap((source) =>
    [...source.matchAll(/^text_parameter!\((\w+), "\w+"\);$/gmu)].map((match) => match[1]),
  )
  expect(new Set([...invoked, 'Xml'])).toEqual(rustTextParameterValues)
})
