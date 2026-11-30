import { afterAll, beforeAll, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { checkTypeModifierCoercion } from '../../src/codegen/shared/check-type-modifiers.js'

let pg: PGlite

beforeAll(async () => {
  pg = await PGlite.create()
}, 120_000)

afterAll(async () => {
  await pg?.close()
})

// The server's own catalog says which types have a length coercion: a pg_cast row from the type
// to itself with a function. coerce_type_typmod calls it, and relabels the value where there is
// none.
const types = async (coerced: boolean): Promise<string[]> =>
  (
    await pg.query<{ name: string }>(
      `SELECT 'pg_catalog.' || quote_ident(t.typname) AS name
         FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
        WHERE n.nspname = 'pg_catalog' AND t.typtype = 'b' AND t.typelem = 0
          AND EXISTS (SELECT 1 FROM pg_cast c
                       WHERE c.castsource = t.oid AND c.casttarget = t.oid AND c.castfunc <> 0) = $1
        ORDER BY 1`,
      [coerced],
    )
  ).rows.map((row) => row.name)

it('applies a length coercion where the server has one and keeps the value where it has none', async () => {
  const coerced = await types(true)
  expect(coerced.length).toBeGreaterThan(0)
  for (const type of coerced)
    expect(checkTypeModifierCoercion(type), type).toMatchObject({ kind: 'function' })
  const relabelled = await types(false)
  expect(relabelled.length).toBeGreaterThan(0)
  for (const type of relabelled)
    expect(checkTypeModifierCoercion(type), type).toEqual({ kind: 'relabel' })
  // A type of the deployment's own has casts this inventory does not hold.
  expect(checkTypeModifierCoercion('public.money_code')).toEqual({ kind: 'unsupported' })
})
