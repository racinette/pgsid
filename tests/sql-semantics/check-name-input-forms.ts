import type { PGlite } from '@electric-sql/pglite'

export const nameInputForms = [''] as const
export const nameContextInputForms = [
  ' ',
  'Alpha',
  'Alpha.Beta',
  '"Quoted"',
  'é',
  'a'.repeat(63),
  'a'.repeat(64),
  'é'.repeat(64),
  '😀'.repeat(64),
] as const

// The most identifier bytes every server keeps whole: the server clips an identifier longer than
// its byte limit to that limit, and its initial catalog holds no two relation names in one
// namespace that would then collide, so its limit exceeds the longest prefix any two of them share.
export async function identifierBytesEveryServerKeeps(pg: PGlite): Promise<number> {
  const names = (
    await pg.query<{ name: string }>(
      "SELECT c.relname::text AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'pg_catalog'",
    )
  ).rows
    .map(({ name }) => Buffer.from(name, 'utf8'))
    .sort(Buffer.compare)
  // In byte order, the longest prefix any two names share is one two neighbours share.
  let shared = 0
  for (let index = 1; index < names.length; index++) {
    const [left, right] = [names[index - 1]!, names[index]!]
    let length = 0
    while (length < left.length && length < right.length && left[length] === right[length]) length++
    shared = Math.max(shared, length)
  }
  return shared + 1
}
