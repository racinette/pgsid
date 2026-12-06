import type { PGlite } from '@electric-sql/pglite'
import { baseValues, userEnum, userValues } from './values.js'

// A type an expression can have: `key` names it in this tool, `spelled` in SQL, so that a cast to
// it adds no length of its own (`"bit"` is a bit string of any length and `bit` one bit).
export type SqlType = {
  readonly key: string
  readonly oid: number
  readonly spelled: string
  // As the builtin inventory names it.
  readonly identity: string
  readonly kind: 'base' | 'domain' | 'enum' | 'composite' | 'range' | 'multirange' | 'pseudo'
  readonly category: string
  // The element of an array, the base of a domain, the subtype of a range or multirange.
  readonly element: string | null
  readonly base: string | null
  readonly subtype: string | null
  // The multirange of a range.
  readonly multirange: string | null
  // Whether what its text means, or that of a part of it, is the session's or the catalog's to say.
  readonly contextual: boolean
  // Whether a value of it has a collation.
  readonly collatable: boolean
  // The volatility of its input and output functions.
  readonly io: { readonly input: Volatility; readonly output: Volatility }
  // The type with each length or precision it is tried with, as the server spells it.
  readonly sized: readonly string[]
}

export type Volatility = 'i' | 's' | 'v'

export type Cast = {
  readonly source: string
  readonly target: string
  readonly context: 'i' | 'a' | 'e'
  readonly method: 'f' | 'b' | 'i'
}

export type Catalog = {
  readonly types: ReadonlyMap<string, SqlType>
  readonly casts: readonly Cast[]
}

export const quoted = (name: string): string => '"' + name.replaceAll('"', '""') + '"'
export const literal = (text: string): string => "'" + text.replaceAll("'", "''") + "'"

// The type modifiers a type's lengths and precisions are tried with, as its modifier function
// reads them: shorter and longer than the sampled values, a scale, and an interval's fields and
// precision. One the function refuses is none of the type's.
const modifiers = ['{2}', '{5}', '{4,1}', '{32767,2}']

// The types a user makes of each base type: a domain, one whose CHECK refuses a value, one with a
// length, a composite with a field of it, or of the last, and where it is ordered and has none, a
// range.
export const userTypeNames = {
  domain: (type: string) => 'd_' + type,
  checked: (type: string) => 'k_' + type,
  sized: (type: string) => 'l_' + type,
  composite: (type: string) => 'c_' + type,
  range: (type: string) => 'r_' + type,
}

async function tried(pg: PGlite, sql: string): Promise<boolean> {
  try {
    await pg.exec(sql)
    return true
  } catch {
    return false
  }
}

// Every statement that made a type, so that another session, or a person, can make the same.
export async function createUserTypes(pg: PGlite): Promise<string[]> {
  const made: string[] = []
  const make = async (sql: string): Promise<void> => {
    if (await tried(pg, sql)) made.push(sql)
  }
  await make(`CREATE TYPE ${userEnum} AS ENUM (${userValues[userEnum]!.map(literal).join(',')})`)
  const ranged = new Set(
    (
      await pg.query<{ name: string }>(
        'SELECT t.typname::text name FROM pg_range r JOIN pg_type t ON t.oid=r.rngsubtype',
      )
    ).rows.map((row) => row.name),
  )
  for (const [type, samples] of Object.entries({ ...baseValues, ...userValues })) {
    const spelled = quoted(type)
    await make(`CREATE DOMAIN ${quoted(userTypeNames.domain(type))} AS ${spelled}`)
    await make(
      `CREATE DOMAIN ${quoted(userTypeNames.checked(type))} AS ${spelled} CHECK ((VALUE)::text <> ((${literal(samples[1]!)}::${spelled})::text))`,
    )
    await make(`CREATE TYPE ${quoted(userTypeNames.composite(type))} AS (f ${spelled}, g text)`)
    if (!ranged.has(type))
      await make(`CREATE TYPE ${quoted(userTypeNames.range(type))} AS RANGE (subtype = ${spelled})`)
    const [size] = await sizedSpellings(pg, type)
    if (size) {
      const name = userTypeNames.sized(type)
      await make(`CREATE DOMAIN ${quoted(name)} AS ${size}`)
      await make(
        `CREATE TYPE ${quoted(userTypeNames.composite(name))} AS (f ${quoted(name)}, g text)`,
      )
    }
  }
  return made
}

async function sizedSpellings(pg: PGlite, type: string): Promise<string[]> {
  const found: string[] = []
  const reader = (
    await pg.query<{ reader: string; oid: number }>(
      'SELECT typmodin::oid::regproc::text reader, oid::int oid FROM pg_type WHERE typmodin<>0 AND oid=$1::regtype',
      [quoted(type)],
    )
  ).rows[0]
  if (!reader) return found
  for (const modifier of modifiers)
    try {
      const { spelled } = (
        await pg.query<{ spelled: string }>(
          `SELECT format_type(${reader.oid},${reader.reader}(${literal(modifier)}::cstring[])) spelled`,
        )
      ).rows[0]!
      found.push(spelled)
    } catch {
      continue
    }
  return found
}

const kinds = {
  b: 'base',
  d: 'domain',
  e: 'enum',
  c: 'composite',
  r: 'range',
  m: 'multirange',
  p: 'pseudo',
} as const

export async function readCatalog(pg: PGlite): Promise<Catalog> {
  const { rows } = await pg.query<{
    oid: number
    name: string
    kind: keyof typeof kinds
    category: string
    element: number
    base: number
    subtype: number
    multirange: number
    contextual: boolean
    collatable: boolean
    input: Volatility
    output: Volatility
    fields: number[]
    modified: boolean
    identity: string
  }>(
    `SELECT t.oid::int oid, t.typname::text name, t.typtype::text kind,
            t.typcategory::text category,
            quote_ident(n.nspname)||'.'||quote_ident(t.typname) identity, (SELECT p.provolatile<>'i' FROM pg_proc p WHERE p.oid=t.typinput) contextual, t.typmodin<>0 modified,
            t.typcollation<>0 collatable,
            (SELECT p.provolatile::text FROM pg_proc p WHERE p.oid=t.typinput) input,
            (SELECT p.provolatile::text FROM pg_proc p WHERE p.oid=t.typoutput) output,
            ARRAY(SELECT a.atttypid::int FROM pg_attribute a
                   WHERE a.attrelid=t.typrelid AND a.attnum>0 AND NOT a.attisdropped) fields,
            coalesce((SELECT e.oid::int FROM pg_type e WHERE e.typarray=t.oid),0) element,
            t.typbasetype::int base, coalesce(r.rngsubtype,m.rngsubtype,0)::int subtype,
            coalesce(r.rngmultitypid,0)::int multirange
       FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
       LEFT JOIN pg_range r ON r.rngtypid=t.oid LEFT JOIN pg_range m ON m.rngmultitypid=t.oid
      WHERE n.nspname IN ('pg_catalog','public') AND t.typisdefined
        AND (t.typtype<>'c' OR EXISTS (SELECT FROM pg_class c WHERE c.oid=t.typrelid AND c.relkind='c'))
        AND NOT EXISTS (SELECT FROM pg_type e JOIN pg_class c ON c.oid=e.typrelid
                         WHERE e.typarray=t.oid AND c.relkind<>'c')
      ORDER BY t.oid`,
  )
  const byOid = new Map(rows.map((row) => [row.oid, row]))
  const keyOf = (oid: number): string | null => {
    const row = byOid.get(oid)
    if (!row) return null
    if (row.element === 0) return row.name
    const element = keyOf(row.element)
    return element === null ? null : element + '[]'
  }
  const contextual = (oid: number): boolean => {
    const row = byOid.get(oid)
    if (!row) return false
    const parts = [row.element, row.base, row.subtype, ...row.fields].filter((part) => part !== 0)
    return parts.length > 0 ? parts.some(contextual) : row.kind !== 'p' && row.contextual
  }
  const spelled = (oid: number): string => {
    const { element, name } = byOid.get(oid)!
    return element === 0 ? quoted(name) : `${spelled(element)}[]`
  }
  const types = new Map<string, SqlType>()
  for (const row of rows) {
    const key = keyOf(row.oid)
    if (key === null) continue
    const element = row.element === 0 ? null : keyOf(row.element)
    types.set(key, {
      key,
      oid: row.oid,
      spelled: spelled(row.oid),
      identity: row.identity,
      kind: kinds[row.kind],
      category: row.category,
      element,
      base: keyOf(row.base),
      subtype: keyOf(row.subtype),
      multirange: keyOf(row.multirange),
      contextual: contextual(row.oid),
      collatable: row.collatable,
      io: { input: row.input, output: row.output },
      sized: row.modified && row.element === 0 ? await sizedSpellings(pg, row.name) : [],
    })
  }
  const casts = (
    await pg.query<{
      source: number
      target: number
      context: Cast['context']
      method: Cast['method']
    }>(
      `SELECT castsource::int source, casttarget::int target, castcontext::text context, castmethod::text method
         FROM pg_cast ORDER BY castsource,casttarget`,
    )
  ).rows.flatMap(({ source, target, ...cast }) => {
    const from = keyOf(source),
      to = keyOf(target)
    return from === null || to === null ? [] : [{ source: from, target: to, ...cast }]
  })
  return { types, casts }
}
