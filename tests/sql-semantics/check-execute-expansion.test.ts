import { afterAll, beforeAll, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import type { CatalogSnapshot } from '../../src/catalog/types.js'
import { serverCheckGroups } from '../../src/codegen/shared/check-inputs.js'

// ExecInitAgg checks EXECUTE on an aggregate's support functions as the aggregate's owner, not
// the session's user. picky's transition function is revoked from PUBLIC once picky exists, so
// its owner, maker, may no longer execute it; summed calls picky in a body kept as text.
// inline_function expands a SQL function only where the session's user may execute it: writer
// may execute positive, which PUBLIC may not, and maker may not.
const schema = `CREATE ROLE maker;
CREATE ROLE writer;
GRANT CREATE ON SCHEMA public TO maker;
CREATE FUNCTION public.pick(integer, integer) RETURNS integer LANGUAGE sql IMMUTABLE
  AS 'SELECT coalesce($1, 0) + $2';
SET ROLE maker;
CREATE AGGREGATE public.picky(integer) (SFUNC = public.pick, STYPE = integer);
RESET ROLE;
REVOKE EXECUTE ON FUNCTION public.pick(integer, integer) FROM PUBLIC;
CREATE FUNCTION public.summed(integer) RETURNS integer LANGUAGE sql STABLE
  AS 'SELECT public.picky(x) FROM (VALUES ($1)) v(x)';
CREATE TABLE public.totals (n integer, CONSTRAINT summed_check CHECK (public.summed(n) > 0));
CREATE FUNCTION public.positive(integer) RETURNS boolean LANGUAGE sql IMMUTABLE
  RETURN $1 > 0;
REVOKE EXECUTE ON FUNCTION public.positive(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.positive(integer) TO writer;
CREATE TABLE public.signs (n integer, CONSTRAINT positive_check CHECK (public.positive(n)));
GRANT INSERT ON public.totals, public.signs TO writer, maker;
`

let pg: PGlite
let catalog: CatalogSnapshot

beforeAll(async () => {
  pg = await PGlite.create()
  await pg.exec(schema)
  catalog = await snapshotCatalog(pg)
}, 120_000)
afterAll(async () => pg?.close())

it("checks an aggregate's support functions as its owner", async () => {
  await pg.exec('BEGIN; SET LOCAL ROLE writer')
  const message = await pg.query('INSERT INTO public.totals VALUES (1)').then(
    () => 'accepted',
    (error: { code: string; message: string }) => `${error.code} ${error.message}`,
  )
  await pg.exec('ROLLBACK')
  expect(message).toBe('42501 permission denied for function pick')
  const check = catalog.tables
    .find((table) => table.name === 'totals')!
    .constraints.find((constraint) => constraint.name === 'summed_check')!
  expect(check.execution?.functions).toContainEqual(
    expect.objectContaining({ function: 'pick', runsAs: 'maker' }),
  )
  const requirement = check.execution!.functions.find((item) => item.runsAs === 'maker')!
  expect(requirement.refused).toContain('maker')
})

it('expands a SQL function the declared role may execute', async () => {
  const server = async (role: string) => {
    await pg.exec(`BEGIN; SET LOCAL ROLE ${role}`)
    try {
      return await pg.query('INSERT INTO public.signs VALUES (0)').then(
        () => 'accepted',
        (error: { code: string; message: string }) => `${error.code} ${error.message}`,
      )
    } finally {
      await pg.exec('ROLLBACK')
    }
  }
  expect(await server('writer')).toBe(
    '23514 new row for relation "signs" violates check constraint "positive_check"',
  )
  expect(await server('maker')).toBe('42501 permission denied for function positive')
  const plan = (role: string) =>
    serverCheckGroups(
      catalog.tables.filter((table) => table.name === 'signs'),
      catalog.domains,
      [],
      [],
      [],
      undefined,
      { role },
      catalog.functions,
    )[0]!.checks[0]!.plan
  expect(plan('writer').expression).toMatchObject({ kind: 'eval-scalar' })
  expect(plan('maker').expression).toMatchObject({ kind: 'uncertain' })
})
