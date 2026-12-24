import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { rustReadsText } from '../../src/codegen/rust/expression.js'

const runtime = (name: string): string =>
  readFileSync(new URL(`../../crates/pgsid/src/${name}`, import.meta.url), 'utf8')

it('reads as text exactly the types the runtime crate writes as text', () => {
  const [, listed] = /const TEXT_FORMS: &\[&str\] = &\[([^\]]*)\]/u.exec(runtime('text_form.rs'))!
  const marked = [...listed!.matchAll(/"(\w+)"/gu)].map((match) => match[1]!)
  expect(marked).toHaveLength(14)
  // A type marked for text, and aclitem, whose value has no other form.
  expect(runtime('aclitem.rs')).toContain('Format::Text')
  for (const name of [...marked, 'aclitem']) expect(rustReadsText(`pg_catalog.${name}`)).toBe(true)
  for (const name of ['jsonpath', '"json"', 'pg_lsn', 'refcursor', 'oid', 'text'])
    expect(rustReadsText(`pg_catalog.${name}`)).toBe(false)
})
